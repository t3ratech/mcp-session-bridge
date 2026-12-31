/**
 * The tool list stays installable however many tools the connected extension publishes.
 *
 * Google Antigravity refuses to install a server whose `tools/list` exceeds 100 entries.
 * Extension 1.2.0 — the build every store still serves while 1.3.0 is in review —
 * publishes 100 tools, and the bridge adds `session_install`, so the merged list is 101.
 * Bridge 1.2.1 capped it; that fix was published to npm without being committed, and the
 * 1.3.0 source had lost it, so 1.3.0 paired with any 1.2.0 extension would have been
 * refused again.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STANDALONE_TOOLS } from "../src/tools.js";
import { connectWebSocket } from "../src/ws.js";
import { extensionSrcRoot } from "./_t3rnel-root.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 47963;

/** An extension tool list of `count` tools, ending with the two the cap drops first. */
function extensionTools(count) {
  const named = Array.from({ length: count - 2 }, (_, i) => `browser_fixture_${String(i).padStart(3, "0")}`);
  return [...named, "browser_md_diff", "browser_check_spelling"].map((name) => ({
    name, description: "fixture", inputSchema: { type: "object", properties: {} },
  }));
}

describe("the tool list never exceeds the 100-tool ceiling clients enforce", () => {
  let home;
  let proc;
  let extension;
  let published = [];
  let next = 1;
  const waiting = new Map();
  const notices = [];

  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => reject(new Error(`[timed out after 10000ms] ${method}`)), 10_000);
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message); });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });

  const until = async (predicate, what, ms = 5000) => {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`[timed out after ${ms}ms] ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  const connectExtension = async (tools) => {
    published = tools;
    extension?.close();
    const before = notices.length;
    extension = await connectWebSocket(`ws://127.0.0.1:${PORT}/session`, {
      timeoutMs: 4000,
      onMessage: (text) => {
        const message = JSON.parse(text);
        if (message.method === "tools/list") {
          extension.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: published } }));
        }
      },
    });
    extension.send(JSON.stringify({ type: "t3rnel.bridge.ready" }));
    await until(() => notices.length > before || published.length > 0, "the extension never connected");
    await new Promise((r) => setTimeout(r, 200));
  };

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "t3rnel-ceiling-"));
    proc = spawn(process.execPath, [join(root, "src", "server.js")], {
      env: { ...process.env, HOME: home, T3RNEL_SESSION_MODE: "auto", T3RNEL_SESSION_PORT: String(PORT), T3RNEL_SESSION_HEADLESS: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffer = "";
    proc.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line.trim()) continue;
        const message = JSON.parse(line);
        if (message.method === "notifications/tools/list_changed") notices.push(message);
        if (message.id !== undefined) waiting.get(message.id)?.(message);
      }
    });
    await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ceiling-test", version: "1" } });
  });

  after(async () => {
    extension?.close();
    // The server still writes under its home until it has exited.
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, "exit");
      proc.kill("SIGTERM");
      await exited;
    }
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test("without an extension the list is exactly the tools that run without one", async () => {
    const names = (await call("tools/list")).result.tools.map((t) => t.name);
    assert.deepEqual(names, STANDALONE_TOOLS.map((t) => t.name), "a tool that can only refuse was advertised");
  });

  test("an extension publishing 100 tools (1.2.0) still yields an installable list of at most 100", async () => {
    await connectExtension(extensionTools(100));
    const names = (await call("tools/list")).result.tools.map((t) => t.name);
    assert.ok(names.length <= 100, `tools/list has ${names.length} entries; clients refuse more than 100`);
    assert.ok(names.includes("session_install"), "the bridge's own install tool was dropped instead");
    assert.ok(!names.includes("session_md_diff") && !names.includes("session_check_spelling"),
      "the cap dropped tools other than the two lowest-value ones");
    assert.ok(names.includes("session_fixture_000"), "the extension's other tools are missing");
  });

  test("an extension publishing more than 100 tools itself still yields at most 100, core verbs kept", async () => {
    const core = ["browser_navigate", "browser_click", "browser_snapshot"].map((name) => ({
      name, description: "fixture", inputSchema: { type: "object", properties: {} },
    }));
    await connectExtension([...core, ...extensionTools(107)]);
    const names = (await call("tools/list")).result.tools.map((t) => t.name);
    assert.equal(names.length, 100, `tools/list has ${names.length} entries; clients refuse more than 100`);
    for (const kept of ["session_install", "session_read_url", "session_navigate", "session_click", "session_snapshot", "session_fixture_000"]) {
      assert.ok(names.includes(kept), `${kept} was unlisted`);
    }
    assert.ok(!names.includes("session_fixture_104"), "the cap unlisted from the front instead of the end");
  });

  test("T3rnel Browser 1.5.0 (107 tools) loses exactly the named helpers and lists exactly 100", async () => {
    const helpers = ["md_diff", "check_spelling", "viewport_set", "timetravel_export", "react_inspect", "react_highlight",
      "shadow_compare", "visual_diff", "screenshot_history"];
    const fixtures = extensionTools(100).slice(0, 98);
    await connectExtension([...fixtures, ...helpers.map((h) => ({ ...fixtures[0], name: `browser_${h}` }))]);
    const names = (await call("tools/list")).result.tools.map((t) => t.name);
    assert.equal(names.length, 100);
    assert.deepEqual(names.filter((n) => helpers.includes(n.replace("session_", ""))), [], "a named helper stayed listed");
    assert.equal(names.filter((n) => n.startsWith("session_fixture_")).length, 98, "a tool outside the named helpers was unlisted");
  });

  test("the current extension's tools: the named helpers go and every other tool stays listed", async () => {
    const source = readFileSync(join(extensionSrcRoot(), "browser-tools.ts"), "utf8");
    const gate = readFileSync(join(extensionSrcRoot(), "approval-gate.ts"), "utf8");
    const quoted = (text) => [...text.matchAll(/"(browser_[a-z0-9_]+)"/g)].map((m) => m[1]);
    const listStart = source.indexOf("export const BROWSER_TOOL_NAMES");
    const registry = quoted(source.slice(listStart, source.indexOf("] as const", listStart)));
    const gateStart = gate.indexOf("MCP_INTERNAL_ONLY = new Set");
    const internal = new Set(quoted(gate.slice(gateStart, gate.indexOf("]", gateStart))));
    const published = registry.filter((name) => !internal.has(name));
    const fixture = { description: "fixture", inputSchema: { type: "object", properties: {} } };
    await connectExtension(published.map((name) => ({ ...fixture, name })));
    const names = (await call("tools/list")).result.tools.map((t) => t.name);

    assert.equal(names.length, 100);
    const unlisted = published.map((n) => n.replace("browser_", "session_")).filter((n) => !names.includes(n));
    const helpers = ["viewport_set", "timetravel_export", "react_inspect", "react_highlight", "shadow_compare",
      "visual_diff", "screenshot_history", "color_sample", "color_palette", "scroll_guard_status", "inspect_mode",
      "inspect_status", "codegen_status", "firewall_get_policy", "debugger_status", "license_activate",
      "record_events"].map((h) => `session_${h}`);
    assert.deepEqual(unlisted.sort(), helpers.sort());
  });

  test("an extension under the ceiling (1.3.0 publishes 94) loses nothing", async () => {
    await connectExtension(extensionTools(94));
    const names = (await call("tools/list")).result.tools.map((t) => t.name);
    assert.equal(names.length, 96, "a list under the ceiling was trimmed"); // 94 + session_install + session_read_url
    assert.ok(names.includes("session_md_diff") && names.includes("session_check_spelling"));
  });
});
