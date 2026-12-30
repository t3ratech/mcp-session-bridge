/**
 * Standalone browser mode — the free tier of the Session Bridge.
 *
 * When the T3rnel Browser extension is not installed, the MCP server launches
 * and drives its own dedicated browser over the Chrome DevTools Protocol: a
 * persistent profile under ~/.t3rnel/session-bridge/browser-profile that the
 * user logs into once, the same model Playwright MCP and chrome-devtools-mcp
 * use. Chrome 136+ refuses remote debugging on the default profile, so a
 * dedicated profile is not a choice but a requirement — and it is exactly why
 * the extension path (your real, everyday, already-logged-in browser) remains
 * the extension-backed capability.
 *
 * Zero dependencies: HTTP endpoints over node:http, CDP over the minimal
 * WebSocket client in ws.js.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { connectWebSocket } from "./ws.js";

const CDP_CALL_TIMEOUT_MS = 30000;
const CDP_PORT_BUDGET_MS = 45_000;
const MAX_PAGE_TEXT = 50000;

/** `os` and `exists` are injectable so each platform's search order is testable anywhere. */
export function defaultBrowserPath(env = process.env, os = platform(), exists = existsSync) {
  if (env.T3RNEL_SESSION_BROWSER) return env.T3RNEL_SESSION_BROWSER;
  const candidates = {
    linux: [
      "/opt/chrome-for-testing/chrome-linux64/chrome",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/brave-browser",
      "/usr/bin/microsoft-edge",
    ],
    darwin: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ],
    win32: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
  }[os] ?? [];
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

/** The last line of browser stderr that says something, ignoring routine noise. */
export function lastMeaningfulLine(stderr) {
  const noise = /WARNING:|Gtk-Message|xapp-gtk3-module|^\s*$|DevTools listening|GPU |gcm\/engine|TensorFlow Lite/i;
  const lines = String(stderr).split("\n").filter((line) => line.trim() && !noise.test(line));
  return lines.length ? lines[lines.length - 1].trim() : "";
}

/**
 * Turns a browser that died on startup into a message naming the cause and the fix.
 *
 * The sandbox case is called out by name because it is the one that bites on ordinary
 * Ubuntu: Chrome for Testing ships no SUID sandbox helper, and the distro's AppArmor
 * policy denies the unprivileged user namespaces it would otherwise fall back on. The
 * remedy offered is a different browser rather than `--no-sandbox`, because this browser
 * renders untrusted pages during research and the sandbox is what contains them.
 */
export function explainBrowserExit(browserPath, code, stderr) {
  const detail = lastMeaningfulLine(stderr);
  if (/No usable sandbox/i.test(stderr)) {
    return (
      `${browserPath} cannot start: no usable sandbox on this system. ` +
      "This build ships no SUID sandbox helper and the distribution denies unprivileged user namespaces. " +
      "Point T3RNEL_SESSION_BROWSER at a packaged browser that brings its own sandbox " +
      "(for example /opt/google/chrome/chrome), which is safer than disabling it — " +
      "the standalone browser renders untrusted pages."
    );
  }
  if (/error while loading shared libraries|cannot open shared object/i.test(stderr)) {
    return `${browserPath} is missing a shared library: ${detail}`;
  }
  if (/cannot open display|Missing X server/i.test(stderr)) {
    return (
      `${browserPath} could not open a display. Start one with scripts/virtual-display.sh, ` +
      "or set T3RNEL_SESSION_DISPLAY to a running X display."
    );
  }
  return (
    `Standalone browser exited before exposing a CDP port (code: ${code})` +
    (detail ? `: ${detail}` : "")
  );
}

/**
 * The X display to run headful on, when one is configured.
 *
 * Absent, the browser follows `headless`. Present, it takes precedence: a caller that has
 * gone to the trouble of providing a display wants a real browser on it.
 */
export function defaultDisplay(env = process.env) {
  const value = (env.T3RNEL_SESSION_DISPLAY ?? "").trim();
  return value === "" ? null : value;
}

export function defaultProfileDir(env = process.env) {
  return env.T3RNEL_SESSION_PROFILE ?? join(homedir(), ".t3rnel", "session-bridge", "browser-profile");
}

const KEY_DEFINITIONS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  Delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  Home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  End: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
};

export const SNAPSHOT_JS = `(() => {
  document.querySelectorAll("[data-t3rnel-ref]").forEach((el) => el.removeAttribute("data-t3rnel-ref"));
  const flat = (s) => (s || "").replace(/\\s+/g, " ").trim().slice(0, 120);
  // What a picture inside a link or button says: the first image alt, label or SVG title.
  const pictureOf = (el) =>
    Array.from(el.querySelectorAll?.("img[alt], [aria-label], svg > title") || [])
      .map((p) => flat(p.getAttribute("alt") || p.getAttribute("aria-label") || p.textContent))
      .find(Boolean) || "";
  // The accessible name: aria-label, aria-labelledby, <label>, the picture it holds, then title.
  const labelOf = (el) =>
    flat(el.getAttribute("aria-label")) ||
    flat((el.getAttribute("aria-labelledby") || "").split(" ").map((id) => (id && document.getElementById(id)?.textContent) || "").join(" ")) ||
    flat(Array.from(el.labels || []).map((l) => l.textContent).join(" ")) ||
    (flat(el.innerText) ? "" : pictureOf(el)) ||
    flat(el.getAttribute("title"));
  // Custom widgets (and every Flutter chip, checkbox, tab and switch) are only a role.
  const interactive = document.querySelectorAll("a, button, input, select, textarea, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='switch'], [role='tab'], [role='menuitem'], [role='option'], [role='combobox'], [onclick]");
  const elements = [];
  let n = 0;
  for (const el of interactive) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const ref = "e" + (++n);
    el.setAttribute("data-t3rnel-ref", ref);
    const tag = el.tagName.toLowerCase();
    // A typed password must never leave the page inside a snapshot.
    const value = el.type === "password" ? "" : el.value;
    const item = { ref: "@" + ref, tag, text: (el.innerText || value || el.getAttribute("aria-label") || "").slice(0, 120), label: labelOf(el) };
    if (tag === "input" || tag === "textarea") Object.assign(item, { inputType: el.type, placeholder: el.placeholder || "" });
    // State, so a click that only opened a menu or ticked a box does not look like nothing.
    const state = [];
    const expanded = el.getAttribute("aria-expanded");
    if (expanded) state.push(expanded === "true" ? "expanded" : "collapsed");
    const popup = el.getAttribute("aria-haspopup");
    if (popup && popup !== "false") state.push("opens a menu");
    if (["checkbox", "radio"].includes(el.type) || ["checkbox", "radio", "switch"].includes(el.getAttribute("role"))) {
      state.push(el.checked || el.getAttribute("aria-checked") === "true" ? "checked" : "unchecked");
    }
    if (el.disabled || el.getAttribute("aria-disabled") === "true") {
      state.push("disabled");
      item.disabled = true;
    }
    if (state.length) item.state = state.join(", ");
    elements.push(item);
    if (n >= 200) break;
  }
  return { url: location.href, title: document.title, elements };
})()`;

/**
 * A ref is `@eN` on the wire and `eN` in the attribute.
 *
 * The extension emits and matches `@eN`; standalone emitted a bare `eN` and then
 * matched whatever it was handed literally. So an agent that had read the docs — which
 * say `@e12` — or that had ever run against the extension, built
 * `[data-t3rnel-ref='@e12']`, matched nothing, and got "Element not found" for a ref
 * the snapshot had just given it. Both forms are accepted here so neither habit breaks.
 */
const refAttr = (ref) => String(ref).replace(/^@/, "");

const FIND_ELEMENT_JS = (selector, ref) => `(() => {
  const el = ${ref != null ? `document.querySelector(${JSON.stringify(`[data-t3rnel-ref='${refAttr(ref)}']`)})` : `document.querySelector(${JSON.stringify(selector ?? "")})`};
  if (!el) throw new Error(${JSON.stringify(`Element not found: ${ref ?? selector}`)});
  el.scrollIntoView({ block: "center", inline: "center" });
  const rect = el.getBoundingClientRect();
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
})()`;

const FILL_JS = (selector, ref, value) => `(() => {
  const el = ${ref != null ? `document.querySelector(${JSON.stringify(`[data-t3rnel-ref='${refAttr(ref)}']`)})` : `document.querySelector(${JSON.stringify(selector ?? "")})`};
  if (!el) throw new Error(${JSON.stringify(`Element not found: ${ref ?? selector}`)});
  el.focus();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, ${JSON.stringify(value)}); else el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;

/**
 * Choosing from a dropdown, which `FILL_JS` cannot do.
 *
 * That setter comes from `HTMLInputElement.prototype`, so assigning through it does
 * nothing to a `<select>` — and a required dropdown is common enough on real forms that
 * standalone mode could fill every text field of a submission and still never submit it.
 * Matches by value, then by visible text, then by index, so a caller can use whichever
 * the page makes visible.
 */
const SELECT_JS = (selector, ref, { value, text, index }) => `(() => {
  const el = ${ref != null ? `document.querySelector(${JSON.stringify(`[data-t3rnel-ref='${refAttr(ref)}']`)})` : `document.querySelector(${JSON.stringify(selector ?? "")})`};
  if (!el) throw new Error(${JSON.stringify(`Element not found: ${ref ?? selector}`)});
  if (el.tagName !== "SELECT") throw new Error(${JSON.stringify(`target is not a <select>: ${ref ?? selector}`)});
  const options = Array.from(el.options);
  const wantValue = ${JSON.stringify(value ?? null)};
  const wantText = ${JSON.stringify(text ?? null)};
  const wantIndex = ${JSON.stringify(index ?? null)};
  let chosen = null;
  if (wantValue !== null) chosen = options.find((o) => o.value === wantValue) ?? null;
  if (!chosen && wantText !== null) {
    const needle = String(wantText).trim().toLowerCase();
    chosen = options.find((o) => (o.textContent || "").trim().toLowerCase() === needle)
      ?? options.find((o) => (o.textContent || "").trim().toLowerCase().includes(needle)) ?? null;
  }
  if (!chosen && wantIndex !== null && options[wantIndex]) chosen = options[wantIndex];
  if (!chosen) {
    throw new Error("no option matched; available: " + options.map((o) => o.value + "=" + (o.textContent || "").trim()).join(", ").slice(0, 300));
  }
  el.value = chosen.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { selected: true, value: chosen.value, text: (chosen.textContent || "").trim() };
})()`;

const READ_PAGE_JS = `(() => {
  const text = (document.body ? document.body.innerText : document.documentElement.innerText) || "";
  return { url: location.href, title: document.title, text: text.slice(0, ${MAX_PAGE_TEXT}), truncated: text.length > ${MAX_PAGE_TEXT} };
})()`;

/**
 * WebMCP discovery and invocation, evaluated in the page's own context.
 *
 * `document.modelContext` is the API surface; `navigator.modelContext` is probed
 * as well because shipped builds have disagreed about which host carries it.
 * Both snippets are async IIFEs — `evalIn` is called with `awaitPromise`.
 */
const WEBMCP_MODEL_CONTEXT = `const mc = (typeof document !== "undefined" && document.modelContext) || (typeof navigator !== "undefined" && navigator.modelContext) || null;`;

const WEBMCP_LIST_JS = `(async () => {
  ${WEBMCP_MODEL_CONTEXT}
  if (!mc || typeof mc.getTools !== "function") {
    return { supported: false, tools: [], detail: "document.modelContext.getTools is not exposed — this browser or page does not offer WebMCP" };
  }
  try {
    const tools = await mc.getTools();
    return {
      supported: true,
      tools: (tools ?? []).map((t) => ({
        name: t && t.name,
        description: t && typeof t.description === "string" ? t.description : "",
        inputSchema: t && t.inputSchema ? t.inputSchema : null
      }))
    };
  } catch (error) {
    return { supported: true, tools: [], detail: error instanceof Error ? error.message : String(error) };
  }
})()`;

const webmcpCallExpression = (name, toolArgs) => `(async () => {
  ${WEBMCP_MODEL_CONTEXT}
  if (!mc) return { error: "WebMCP is not exposed on this page (no document.modelContext)" };
  const names = typeof mc.getTools === "function" ? await mc.getTools() : [];
  const tool = (names ?? []).find((t) => t && t.name === ${JSON.stringify(name)});
  if (!tool) {
    return { error: "WebMCP tool not found: " + ${JSON.stringify(name)}, available: (names ?? []).map((t) => t && t.name).filter(Boolean) };
  }
  const exec = typeof tool.execute === "function" ? tool.execute.bind(tool)
    : typeof tool.call === "function" ? tool.call.bind(tool) : null;
  if (!exec) return { error: "WebMCP tool " + ${JSON.stringify(name)} + " exposes no execute/call method" };
  try {
    const value = await exec(${JSON.stringify(toolArgs)});
    return { result: value === undefined ? null : value };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
})()`;

export class StandaloneBrowser {
  /**
   * @param {object} [options]
   * @param {string} [options.display] An X display such as ":99". When set the browser
   *   runs *headful* on that display rather than headless — see the note on `launch`.
   */
  /**
   * `portBudgetMs` and `callTimeoutMs` are the two waits a slow machine needs to be
   * generous with; they are options so a test can drive their failure paths in
   * milliseconds instead of the better part of a minute.
   */
  constructor({ browserPath = defaultBrowserPath(), profileDir = defaultProfileDir(), headless = false, display = defaultDisplay(), portBudgetMs = CDP_PORT_BUDGET_MS, callTimeoutMs = CDP_CALL_TIMEOUT_MS } = {}) {
    this.portBudgetMs = portBudgetMs;
    this.callTimeoutMs = callTimeoutMs;
    this.browserPath = browserPath;
    this.profileDir = profileDir;
    this.headless = headless;
    this.display = display;
    this.process = null;
    this.port = null;
    this.sessions = new Map(); // targetId -> { ws, nextId, pending, loadListeners }
    this.tabIds = new Map(); // numeric tab id -> CDP target id
    this.nextTabId = 1;
  }

  async ensureStarted() {
    if (this.port && this.process && !this.process.killed) return;
    if (!this.browserPath) {
      throw new Error(
        "No browser found for standalone mode. Install Chrome/Chromium/Brave/Edge, or set T3RNEL_SESSION_BROWSER to its binary. " +
          "For your real logged-in browser, install the T3rnel Browser extension instead."
      );
    }
    mkdirSync(this.profileDir, { recursive: true });
    const portFile = join(this.profileDir, "DevToolsActivePort");
    if (existsSync(portFile)) {
      // A previous run may have left a live browser on this profile.
      const port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
      if (port && (await this.probe(port))) {
        this.port = port;
        return;
      }
    }
    const args = [
      "--remote-debugging-port=0",
      `--user-data-dir=${this.profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-session-crashed-bubble",
    ];
    /**
     * A virtual display beats headless wherever a session is involved.
     *
     * Headless is a different browser to anti-bot systems, and it is the shape they look
     * for — the sites worth researching are exactly the ones that block it. Running the
     * ordinary browser against an X display with no monitor attached is not a
     * work-alike: it *is* the normal browser, so it is not detected as headless, and it
     * keeps the extension, the profile and the sessions that come with them.
     *
     * `--load-extension` is not an alternative here. Chrome removed it (measured against
     * Chrome 152: the flag is accepted and the extension is not loaded, and
     * `--disable-features=DisableLoadExtensionCommandLineSwitch` no longer restores it),
     * so an extension reaches this browser through enterprise policy or not at all.
     */
    if (this.display) {
      // Headful on the given display. Headless would defeat the point.
    } else if (this.headless) {
      args.push("--headless=new");
    }
    args.push("about:blank");
    const env = this.display ? { ...process.env, DISPLAY: this.display } : process.env;
    this.process = spawn(this.browserPath, args, { stdio: ["ignore", "ignore", "pipe"], env });
    /*
     * Chrome's stderr is the only place it says why it would not start, and the reasons
     * are things a caller can act on: a missing sandbox, an absent shared library, a
     * display it cannot open. Discarding it turns every one of those into the same
     * uninformative "exited before exposing a CDP port". Keep a bounded tail.
     */
    let stderrTail = "";
    this.process.stderr.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
    });
    let earlyExit = null;
    this.process.on("error", (error) => {
      earlyExit = new Error(`Cannot start standalone browser: ${error.message}`);
    });
    this.process.on("exit", (code) => {
      this.port = null;
      this.process = null;
      for (const session of this.sessions.values()) session.ws.close();
      this.sessions.clear();
      earlyExit = new Error(explainBrowserExit(this.browserPath, code, stderrTail));
    });
    /**
     * Fifteen seconds assumed a browser that starts in ~1s. On a machine running
     * the full gate the same cold start passed that mark and read as a hang, so
     * the budget is generous here and the real failure signal stays `earlyExit`:
     * a browser that cannot start still dies fast, while a slow one gets its
     * honest chance.
     */
    const started = Date.now();
    while (Date.now() - started < this.portBudgetMs) {
      if (earlyExit) throw earlyExit;
      if (existsSync(portFile)) {
        const port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
        if (port && (await this.probe(port))) {
          this.port = port;
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(
      `Standalone browser did not expose a CDP port within ${this.portBudgetMs / 1000}s (binary: ${this.browserPath})` +
        (stderrTail.trim() ? `\n${lastMeaningfulLine(stderrTail)}` : "")
    );
  }

  async probe(port) {
    try {
      await this.httpJson("/json/version", "GET", port);
      return true;
    } catch {
      return false;
    }
  }

  async httpJson(path, method = "GET", port = this.port) {
    return new Promise((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port, path, method, timeout: 5000 }, (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => {
          if (response.statusCode >= 400) {
            reject(new Error(`CDP HTTP ${response.statusCode} for ${path}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error(`CDP HTTP ${path} returned non-JSON`));
          }
        });
      });
      request.on("error", reject);
      request.on("timeout", () => request.destroy(new Error(`CDP HTTP ${path} timed out`)));
      request.end();
    });
  }

  /** Rebuild the numeric-tab-id map from live targets, preserving assignments. */
  async syncTabs() {
    const targets = (await this.httpJson("/json/list")).filter((target) => target.type === "page");
    const live = new Set(targets.map((target) => target.id));
    for (const [tabId, targetId] of this.tabIds) {
      if (!live.has(targetId)) this.tabIds.delete(tabId);
    }
    for (const target of targets) {
      if (![...this.tabIds.values()].includes(target.id)) {
        this.tabIds.set(this.nextTabId++, target.id);
      }
    }
    return targets;
  }

  targetFor(tabId) {
    if (tabId != null) {
      const targetId = this.tabIds.get(tabId);
      if (!targetId) throw new Error(`No tab with id ${tabId} — call session_list_tabs for live ids`);
      return targetId;
    }
    const first = this.tabIds.entries().next().value;
    if (!first) throw new Error("No open tab — call session_navigate with newTab first");
    return first[1];
  }

  async session(targetId) {
    let session = this.sessions.get(targetId);
    if (session) return session;
    const targets = await this.httpJson("/json/list");
    const target = targets.find((entry) => entry.id === targetId);
    if (!target) throw new Error("Tab went away — call session_list_tabs for live ids");
    const pending = new Map();
    const loadListeners = new Set();
    const ws = await connectWebSocket(target.webSocketDebuggerUrl, {
      onMessage: (text) => {
        const message = JSON.parse(text);
        if (message.method === "Page.loadEventFired") {
          for (const listener of loadListeners) listener();
          return;
        }
        if (message.id == null) return;
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new Error(`CDP error: ${message.error.message}`));
        else entry.resolve(message.result);
      },
      onClose: () => {
        this.sessions.delete(targetId);
        for (const entry of pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error("CDP connection to the tab closed"));
        }
        pending.clear();
      },
    });
    session = { ws, nextId: 1, pending, loadListeners };
    this.sessions.set(targetId, session);
    await this.cdp(targetId, "Page.enable");
    await this.cdp(targetId, "Runtime.enable");
    // Pages act as focused although their window is not the active one: without it, focus
    // events never fire in a background window and apps that rely on them ignore typing.
    // A browser too old to know the command still works as before.
    await this.cdp(targetId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    return session;
  }

  async cdp(targetId, method, params = {}) {
    const session = await this.session(targetId);
    const id = session.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error(`CDP call ${method} timed out`));
      }, this.callTimeoutMs);
      session.pending.set(id, { resolve, reject, timer });
      session.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /**
   * Browser-level CDP session (the /json/version webSocketDebuggerUrl).
   * Needed for commands that are not page-scoped: Browser.grantPermissions
   * and Network.clearBrowserCookies. Lazily connected, one per browser.
   */
  async browserSession() {
    if (this.browserWsSession) return this.browserWsSession;
    await this.ensureStarted();
    const version = await this.httpJson("/json/version");
    if (!version.webSocketDebuggerUrl) {
      throw new Error("Browser did not expose a browser-level CDP websocket");
    }
    const pending = new Map();
    let nextId = 1;
    const ws = await connectWebSocket(version.webSocketDebuggerUrl, {
      onMessage: (text) => {
        const message = JSON.parse(text);
        if (message.id == null) return;
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new Error(`CDP browser error: ${message.error.message}`));
        else entry.resolve(message.result);
      },
      onClose: () => {
        this.browserWsSession = null;
        for (const entry of pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error("Browser-level CDP connection closed"));
        }
        pending.clear();
      },
    });
    this.browserWsSession = {
      ws,
      send: (method, params = {}) =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`CDP browser call ${method} timed out`));
          }, this.callTimeoutMs);
          pending.set(id, { resolve, reject, timer });
          ws.send(JSON.stringify({ id, method, params }));
        }),
    };
    return this.browserWsSession;
  }

  async browserCdp(method, params = {}) {
    const session = await this.browserSession();
    return session.send(method, params);
  }

  async evalIn(targetId, expression, awaitPromise = false) {
    const result = await this.cdp(targetId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "Evaluation failed");
    }
    return result.result?.value;
  }

  async close() {
    for (const session of this.sessions.values()) session.ws.close();
    this.sessions.clear();
    if (this.process && !this.process.killed) this.process.kill();
  }
}

const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

/**
 * Executes one session_* tool against the standalone browser. Mirrors the
 * extension's browser_* semantics so an MCP client sees the same surface on
 * both transports; capabilities that need the extension say so by name.
 */
export async function executeStandaloneTool(browser, name, args = {}) {
  await browser.ensureStarted();
  await browser.syncTabs();

  switch (name) {
    case "session_health": {
      const version = await browser.httpJson("/json/version");
      return text({ ok: true, mode: "standalone", browser: version.Browser, profileDir: browser.profileDir });
    }
    case "session_list_tabs": {
      const targets = await browser.syncTabs();
      const tabs = [...browser.tabIds.entries()].map(([tabId, targetId]) => {
        const target = targets.find((entry) => entry.id === targetId);
        return { id: tabId, title: target?.title ?? "", url: target?.url ?? "" };
      });
      return text(tabs);
    }
    case "session_navigate": {
      if (args.newTab) {
        const target = await browser.httpJson(`/json/new?${encodeURIComponent(args.url)}`, "PUT");
        const tabId = browser.nextTabId++;
        browser.tabIds.set(tabId, target.id);
        // The id is the point of opening a tab: every later call names it. Callers written
        // against the extension read `tab.id` and got nothing here ("returned no tab id").
        return text({ navigated: args.url, newTab: true, tab: { id: tabId } });
      }
      const targetId = browser.targetFor(args.tabId);
      await browser.cdp(targetId, "Page.navigate", { url: args.url });
      return text({ navigated: args.url });
    }
    case "session_read_page": {
      return text(await browser.evalIn(browser.targetFor(args.tabId), READ_PAGE_JS));
    }
    case "session_snapshot": {
      return text(await browser.evalIn(browser.targetFor(args.tabId), SNAPSHOT_JS));
    }
    case "session_click": {
      const targetId = browser.targetFor(args.tabId);
      const point = await browser.evalIn(targetId, FIND_ELEMENT_JS(args.selector, args.ref));
      await browser.cdp(targetId, "Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
      await browser.cdp(targetId, "Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
      return text({ clicked: args.ref ?? args.selector });
    }
    case "session_select": {
      const chosen = await browser.evalIn(
        browser.targetFor(args.tabId),
        SELECT_JS(args.selector, args.ref, { value: args.value, text: args.text, index: args.index })
      );
      return text(chosen);
    }
    case "session_fill": {
      await browser.evalIn(browser.targetFor(args.tabId), FILL_JS(args.selector, args.ref, args.value ?? ""));
      return text({ filled: args.ref ?? args.selector });
    }
    case "session_type": {
      const targetId = browser.targetFor(args.tabId);
      if (args.selector || args.ref) {
        await browser.evalIn(targetId, `document.querySelector(${JSON.stringify(args.selector ?? `[data-t3rnel-ref='${refAttr(args.ref)}']`)})?.focus()`);
      }
      await browser.cdp(targetId, "Input.insertText", { text: args.text ?? "" });
      return text({ typed: (args.text ?? "").length });
    }
    case "session_press": {
      const definition = KEY_DEFINITIONS[args.key];
      if (!definition) throw new Error(`Unsupported key "${args.key}" — supported: ${Object.keys(KEY_DEFINITIONS).join(", ")}`);
      const targetId = browser.targetFor(args.tabId);
      await browser.cdp(targetId, "Input.dispatchKeyEvent", { type: definition.text ? "keyDown" : "rawKeyDown", ...definition });
      await browser.cdp(targetId, "Input.dispatchKeyEvent", { type: "keyUp", ...definition, text: undefined });
      return text({ pressed: args.key });
    }
    case "session_evaluate": {
      // `code`, matching the declared schema. This read `args.expression` — a name no
      // caller could send, because `validateArguments` rejects unknown properties — so
      // every standalone evaluation ran the literal string "undefined" and returned it.
      // The tool looked like it worked and had never worked at all.
      const value = await browser.evalIn(browser.targetFor(args.tabId), args.code, true);
      return text(value === undefined ? "undefined" : typeof value === "string" ? value : JSON.stringify(value));
    }
    case "session_webmcp_list": {
      const value = await browser.evalIn(browser.targetFor(args.tabId), WEBMCP_LIST_JS, true);
      return text(value ?? { supported: false, tools: [] });
    }
    case "session_webmcp_call": {
      const value = await browser.evalIn(
        browser.targetFor(args.tabId),
        webmcpCallExpression(args.name, args.arguments ?? {}),
        true
      );
      return text(value ?? { error: "the WebMCP call returned nothing" });
    }
    case "session_screenshot": {
      const targetId = browser.targetFor(args.tabId);
      const format = args.format === "jpeg" ? "jpeg" : "png";
      const params = { format };
      if (format === "jpeg" && typeof args.quality === "number") params.quality = Math.max(0, Math.min(100, args.quality));
      const shot = await browser.cdp(targetId, "Page.captureScreenshot", params);
      return text(`data:image/${format};base64,${shot.data}`);
    }
    case "session_wait": {
      const targetId = browser.targetFor(args.tabId);
      // `timeoutMs`, matching the declared schema. Reading `args.timeout` meant a caller
      // asking for thirty seconds silently got ten, then an error naming a timeout they
      // never chose.
      const timeoutMs = args.timeoutMs ?? 10000;
      const deadline = Date.now() + timeoutMs;
      if (args.condition === "load") {
        const session = await browser.session(targetId);
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms waiting for load`)), timeoutMs);
          session.loadListeners.add(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        return text({ condition: "load", waited: true });
      }
      if (args.condition === "url") {
        while (Date.now() < deadline) {
          const url = await browser.evalIn(targetId, "location.href");
          if (typeof url === "string" && url.includes(args.value ?? "")) return text({ condition: "url", url });
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        throw new Error(`Timed out after ${timeoutMs}ms waiting for URL containing "${args.value}"`);
      }
      if (args.condition === "selector") {
        while (Date.now() < deadline) {
          const found = await browser.evalIn(targetId, `!!document.querySelector(${JSON.stringify(args.value ?? "")})`);
          if (found) return text({ condition: "selector", found: args.value });
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        throw new Error(`Timed out after ${timeoutMs}ms waiting for selector "${args.value}"`);
      }
      throw new Error(`Unknown wait condition "${args.condition}" — expected load, url, or selector`);
    }
    // ---------------------------------------------------------------
    // Emulation & environment controls — all native CDP, no extension.
    // ---------------------------------------------------------------
    case "session_set_viewport": {
      const targetId = browser.targetFor(args.tabId);
      const params = {
        width: args.width,
        height: args.height,
        deviceScaleFactor: args.deviceScaleFactor ?? 1,
        mobile: args.mobile === true,
      };
      await browser.cdp(targetId, "Emulation.setDeviceMetricsOverride", params);
      await browser.cdp(targetId, "Emulation.setTouchEmulationEnabled", {
        enabled: args.mobile === true,
        maxTouchPoints: args.mobile === true ? 5 : 1,
      });
      return text({ viewport: { width: args.width, height: args.height, deviceScaleFactor: params.deviceScaleFactor, mobile: params.mobile } });
    }
    case "session_set_geolocation": {
      const targetId = browser.targetFor(args.tabId);
      if (args.enable === false) {
        await browser.cdp(targetId, "Emulation.setGeolocationOverride", {});
        return text({ geolocation: "cleared" });
      }
      if (typeof args.latitude !== "number" || typeof args.longitude !== "number") {
        throw new Error("session_set_geolocation needs numeric latitude and longitude (or enable=false to clear)");
      }
      const origin = await browser.evalIn(targetId, "location.origin");
      if (typeof origin === "string" && origin.startsWith("http")) {
        await browser.browserCdp("Browser.grantPermissions", {
          permissions: ["geolocation"],
          origin,
        }).catch(() => {});
      }
      await browser.cdp(targetId, "Emulation.setGeolocationOverride", {
        latitude: args.latitude,
        longitude: args.longitude,
        accuracy: args.accuracy ?? 150,
      });
      return text({ geolocation: { latitude: args.latitude, longitude: args.longitude, accuracy: args.accuracy ?? 150 } });
    }
    case "session_set_network_condition": {
      const targetId = browser.targetFor(args.tabId);
      // Throughput values are bytes/second for CDP; the presets mirror the
      // conditions web.dev and Chrome DevTools use for throttling profiles.
      const PRESETS = {
        offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
        "slow-3g": { offline: false, latency: 500, downloadThroughput: 50 * 1024, uploadThroughput: 50 * 1024 },
        "fast-3g": { offline: false, latency: 150, downloadThroughput: 180 * 1024, uploadThroughput: 90 * 1024 },
        "4g": { offline: false, latency: 170, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 },
        none: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
      };
      const preset = PRESETS[args.profile ?? "none"];
      if (!preset) throw new Error(`Unknown network profile "${args.profile}" — expected offline, slow-3g, fast-3g, 4g, or none`);
      const params = { ...preset };
      if (args.offline === true) params.offline = true;
      if (typeof args.latencyMs === "number") params.latency = args.latencyMs;
      if (typeof args.throughputKbps === "number") {
        const bytes = (args.throughputKbps * 1024) / 8;
        params.downloadThroughput = bytes;
        params.uploadThroughput = bytes;
      }
      await browser.cdp(targetId, "Network.enable");
      await browser.cdp(targetId, "Network.emulateNetworkConditions", params);
      return text({ network: { profile: args.profile ?? "none", latency: params.latency, offline: params.offline } });
    }
    case "session_set_extra_headers": {
      const targetId = browser.targetFor(args.tabId);
      const REFUSED = new Set(["authorization", "proxy-authorization", "cookie", "host", "content-length", "connection"]);
      const headers = {};
      for (const [name, value] of Object.entries(args.headers ?? {})) {
        if (REFUSED.has(name.toLowerCase())) {
          throw new Error(`Header "${name}" cannot be injected — credentials and transport headers are refused`);
        }
        headers[name] = String(value);
      }
      await browser.cdp(targetId, "Network.enable");
      await browser.cdp(targetId, "Network.setExtraHTTPHeaders", { headers });
      return text({ headers: Object.keys(headers) });
    }
    case "session_clear_extra_headers": {
      const targetId = browser.targetFor(args.tabId);
      await browser.cdp(targetId, "Network.enable");
      await browser.cdp(targetId, "Network.setExtraHTTPHeaders", { headers: {} });
      return text({ headers: "cleared" });
    }
    case "session_emulate_media": {
      const targetId = browser.targetFor(args.tabId);
      const features = args.features ?? {};
      const FEATURE_NAMES = new Set(["prefers-color-scheme", "prefers-reduced-motion", "color-gamut", "forced-colors"]);
      const mapped = [];
      for (const [name, value] of Object.entries(features)) {
        if (name === "media") continue;
        if (!FEATURE_NAMES.has(name)) {
          throw new Error(`Unknown media feature "${name}" — expected one of ${[...FEATURE_NAMES].join(", ")}`);
        }
        mapped.push({ name, value: String(value) });
      }
      const params = { features: mapped };
      if (typeof features.media === "string") params.media = features.media;
      await browser.cdp(targetId, "Emulation.setEmulatedMedia", params);
      return text({ media: params });
    }
    case "session_set_user_agent": {
      const targetId = browser.targetFor(args.tabId);
      if (!args.userAgent) {
        await browser.cdp(targetId, "Emulation.setUserAgentOverride", {});
        return text({ userAgent: "cleared" });
      }
      const params = { userAgent: args.userAgent };
      if (args.acceptLanguage) params.acceptLanguage = args.acceptLanguage;
      if (args.platform) params.platform = args.platform;
      await browser.cdp(targetId, "Emulation.setUserAgentOverride", params);
      return text({ userAgent: args.userAgent });
    }
    case "session_set_cookie": {
      const targetId = browser.targetFor(args.tabId);
      const origin = await browser.evalIn(targetId, "location.origin");
      if (typeof origin !== "string" || !origin.startsWith("http")) {
        throw new Error("session_set_cookie needs a page loaded over http(s)");
      }
      const params = {
        name: args.name,
        value: args.value,
        path: args.path ?? "/",
        secure: args.secure === true,
        httpOnly: args.httpOnly === true,
      };
      if (args.domain) params.domain = args.domain;
      else params.url = origin;
      if (args.sameSite) params.sameSite = args.sameSite;
      if (typeof args.expires === "number") params.expires = args.expires;
      const result = await browser.cdp(targetId, "Network.setCookie", params);
      if (result.success === false) throw new Error("CDP refused to set the cookie");
      return text({ cookie: { name: args.name, domain: args.domain ?? new URL(origin).hostname, path: params.path } });
    }
    case "session_clear_cookies": {
      if ((args.scope ?? "browser") === "browser") {
        await browser.browserCdp("Network.clearBrowserCookies");
        return text({ cookies: "cleared", scope: "browser" });
      }
      const targetId = browser.targetFor(args.tabId);
      // Tab scope can only clear non-HttpOnly cookies for the current
      // domain via document.cookie; HttpOnly entries need browser scope.
      await browser.evalIn(targetId, `(() => {
        for (const pair of document.cookie.split(";")) {
          const name = pair.split("=")[0].trim();
          if (name) document.cookie = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
        }
        return document.cookie;
      })()`, true);
      return text({ cookies: "cleared", scope: "tab", note: "HttpOnly cookies require scope=browser" });
    }
    case "session_set_zoom": {
      const targetId = browser.targetFor(args.tabId);
      await browser.cdp(targetId, "Emulation.setPageScaleFactor", { pageScaleFactor: args.level });
      return text({ zoom: args.level });
    }
    case "session_login":
      throw new Error(
        "session_login requires the T3rnel Browser extension with Pro — its encrypted credential vault lives in the extension. " +
          "The standalone browser has no vault; log in once manually in the standalone profile instead, and the session persists."
      );
    default:
      throw new Error(`Tool ${name} is not available in standalone mode`);
  }
}
