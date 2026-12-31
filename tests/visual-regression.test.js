/** The CI visual regression check, against a real headless browser where one is installed. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StandaloneBrowser, defaultBrowserPath } from "../src/cdp.js";
import { parseTargets, run, summaryTable } from "../visual-regression/run.mjs";

describe("parseTargets", () => {
  it("reads named and unnamed lines and skips blanks and comments", () => {
    assert.deepEqual(parseTargets("home https://a.test/\n\n# later\nhttps://a.test/pricing\n"), [
      { name: "home", url: "https://a.test/" },
      { name: "a-test-pricing", url: "https://a.test/pricing" },
    ]);
  });

  it("never lets a name leave the baseline folder", () => {
    assert.equal(parseTargets("../../etc/passwd https://a.test/")[0].name, "etc-passwd");
  });

  it("refuses an empty list and two pages with one name", () => {
    assert.throws(() => parseTargets("  \n"), /no URLs/);
    assert.throws(() => parseTargets("a https://a.test/\na https://b.test/"), /both named/);
  });
});

describe("a real comparison", { skip: defaultBrowserPath() ? false : "no browser installed" }, () => {
  const root = mkdtempSync(join(tmpdir(), "t3rnel-visual-test-"));
  const dirs = { baselineDir: join(root, "baselines"), outputDir: join(root, "out") };
  const page = (colour) => `data:text/html,<body style="margin:0"><div style="height:200px;background:${colour}"></div>`;
  const options = (colour, extra = {}) => ({ ...dirs, targets: [{ name: "box", url: page(colour) }], width: 300, height: 200, waitMs: 50, ...extra });
  let browser;

  before(() => {
    browser = new StandaloneBrowser({ headless: true, display: "", profileDir: join(root, "profile") });
  });

  after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("reports a page with no baseline, then records one", async () => {
    assert.equal((await run(options("blue"), browser))[0].status, "new");
    assert.equal((await run(options("blue", { update: true }), browser))[0].status, "updated");
    assert.ok(existsSync(join(dirs.baselineDir, "box.png")));
  });

  it("passes the same page and fails a changed one with a diff picture", async () => {
    const same = (await run(options("blue"), browser))[0];
    assert.equal(same.status, "pass");
    assert.equal(same.diffPercent, 0);
    const changed = (await run(options("red"), browser))[0];
    assert.equal(changed.status, "changed");
    assert.ok(changed.diffPercent > 90, `${changed.diffPercent}% changed`);
    assert.ok(existsSync(join(dirs.outputDir, "box.diff.png")));
    assert.match(summaryTable([same, changed]), /\| box \| changed \|/);
  });
});
