#!/usr/bin/env node
/**
 * Visual regression check for CI: screenshot each page in a headless browser, compare it
 * with the committed baseline, and fail when more pixels differ than the threshold allows.
 * The comparison runs in the browser itself, so there is nothing to install.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { StandaloneBrowser, executeStandaloneTool } from "../src/cdp.js";

/** One target per line: `name url`, or a URL on its own, which is named after itself. */
export function parseTargets(input) {
  const targets = [];
  for (const line of String(input ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))) {
    const named = line.match(/^(\S+)\s+((?:https?|file|data):.*)$/);
    const url = named ? named[2] : line;
    const given = named ? named[1] : url.replace(/^[a-z]+:\/*/i, "");
    // The name becomes a file name, so nothing in it may leave the baseline folder.
    const name = given.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "page";
    if (targets.some((t) => t.name === name)) throw new Error(`two targets are both named "${name}"; give each line its own name`);
    targets.push({ name, url });
  }
  if (!targets.length) throw new Error("no URLs to check: give one per line in `urls`");
  return targets;
}

/** Runs inside the page: how many pixels differ, and a picture marking them in red. */
export function compareExpression(before, after, tolerance) {
  return `(async (a, b, tolerance) => {
    const load = (src) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("a screenshot could not be decoded"));
      image.src = src;
    });
    const [first, second] = [await load(a), await load(b)];
    const width = Math.max(first.width, second.width);
    const height = Math.max(first.height, second.height);
    const pixels = (image) => {
      const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, width, height).data;
    };
    const [x, y] = [pixels(first), pixels(second)];
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.drawImage(second, 0, 0);
    const marked = context.getImageData(0, 0, width, height);
    let changed = 0;
    for (let i = 0; i < x.length; i += 4) {
      // Outside either image the alpha is 0, so a page that grew or shrank counts as changed there.
      if (Math.abs(x[i] - y[i]) > tolerance || Math.abs(x[i + 1] - y[i + 1]) > tolerance ||
          Math.abs(x[i + 2] - y[i + 2]) > tolerance || Math.abs(x[i + 3] - y[i + 3]) > tolerance) {
        changed++;
        marked.data.set([255, 0, 64, 255], i);
      }
    }
    context.putImageData(marked, 0, 0);
    return { diffPercent: (changed / (width * height)) * 100, diff: changed ? canvas.toDataURL("image/png") : null };
  })(${JSON.stringify(before)}, ${JSON.stringify(after)}, ${Number(tolerance)})`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const png = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");

async function capture(browser, tabId, url, { waitMs, loadTimeoutMs }) {
  const target = browser.targetFor(tabId);
  const navigation = await browser.cdp(target, "Page.navigate", { url });
  if (navigation.errorText) throw new Error(`${url} did not load: ${navigation.errorText}`);
  const deadline = Date.now() + loadTimeoutMs;
  while ((await browser.evalIn(target, "document.readyState")) !== "complete") {
    if (Date.now() > deadline) throw new Error(`${url} was still loading after ${loadTimeoutMs} ms`);
    await sleep(100);
  }
  // A moving page differs from itself, so animations and the text cursor are stopped first.
  await browser.evalIn(target, `document.documentElement.insertAdjacentHTML("beforeend",
    "<style>*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}</style>"),
    document.fonts.ready.then(() => true)`, true);
  await sleep(waitMs);
  const shot = await browser.cdp(target, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  return `data:image/png;base64,${shot.data}`;
}

/**
 * Checks every target. `update` writes new baselines instead of comparing.
 * Returns one result per target: `pass`, `changed`, `new` (no baseline yet) or `updated`.
 */
export async function run(options, browser) {
  const { targets, baselineDir, outputDir, threshold = 0.1, tolerance = 8, width = 1280, height = 720, waitMs = 500, loadTimeoutMs = 30000, update = false } = options;
  mkdirSync(baselineDir, { recursive: true });
  mkdirSync(outputDir, { recursive: true });
  const opened = await executeStandaloneTool(browser, "session_navigate", { url: "about:blank", newTab: true });
  const tabId = JSON.parse(opened.content[0].text).tab.id;
  await executeStandaloneTool(browser, "session_set_viewport", { tabId, width, height });

  const results = [];
  for (const { name, url } of targets) {
    const baseline = join(baselineDir, `${name}.png`);
    const current = await capture(browser, tabId, url, { waitMs, loadTimeoutMs });
    if (update) {
      writeFileSync(baseline, png(current));
      results.push({ name, url, status: "updated" });
      continue;
    }
    writeFileSync(join(outputDir, `${name}.png`), png(current));
    if (!existsSync(baseline)) {
      results.push({ name, url, status: "new" });
      continue;
    }
    const before = `data:image/png;base64,${readFileSync(baseline).toString("base64")}`;
    await browser.cdp(browser.targetFor(tabId), "Page.navigate", { url: "about:blank" });
    const { diffPercent, diff } = await browser.evalIn(browser.targetFor(tabId), compareExpression(before, current, tolerance), true);
    if (diff) writeFileSync(join(outputDir, `${name}.diff.png`), png(diff));
    results.push({ name, url, status: diffPercent > threshold ? "changed" : "pass", diffPercent });
  }
  return results;
}

export function summaryTable(results) {
  const rows = results.map((r) => `| ${r.name} | ${r.status} | ${r.diffPercent === undefined ? "–" : `${r.diffPercent.toFixed(3)}%`} |`);
  return ["| Page | Result | Pixels changed |", "|---|---|---|", ...rows].join("\n");
}

async function main(env) {
  const number = (name, fallback) => {
    const raw = (env[name] ?? "").trim();
    const value = raw === "" ? fallback : Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number of 0 or more, got "${raw}"`);
    return value;
  };
  const options = {
    targets: parseTargets(env.INPUT_URLS),
    baselineDir: env.INPUT_BASELINE_DIR || ".visual-baselines",
    outputDir: env.INPUT_OUTPUT_DIR || "visual-regression-results",
    threshold: number("INPUT_THRESHOLD", 0.1),
    tolerance: number("INPUT_TOLERANCE", 8),
    width: number("INPUT_WIDTH", 1280),
    height: number("INPUT_HEIGHT", 720),
    waitMs: number("INPUT_WAIT_MS", 500),
    update: env.INPUT_UPDATE === "true",
  };
  const profileDir = mkdtempSync(join(tmpdir(), "t3rnel-visual-"));
  const browser = new StandaloneBrowser({ headless: true, display: "", profileDir });
  try {
    const results = await run(options, browser);
    const table = summaryTable(results);
    console.log(table);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${table}\n`);
    const failed = results.filter((r) => r.status === "changed" || r.status === "new");
    if (!failed.length) return 0;
    console.error(`${failed.length} page(s) failed. A "new" page has no baseline: run once with update: true and commit ${options.baselineDir}.`);
    return 1;
  } finally {
    await browser.close();
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).then((code) => process.exit(code), (error) => {
    console.error(error.message);
    process.exit(2);
  });
}
