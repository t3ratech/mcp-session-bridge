import { describe, it, afterEach } from "node:test";
import assert from "node:assert";
import { startExtensionWebSocket } from "../src/ws-server.js";
import { connectWebSocket } from "../src/ws.js";

/**
 * Several browsers carrying the extension at once.
 *
 * Chrome and Brave both run the store extension on a machine that uses both, and a copy
 * that only runs in private windows connects fine but sees no windows. Each test connects
 * fake browsers the way the extension does (connect, send ready, answer tools/call) and
 * checks which of them a call lands in.
 */

const servers = [];
const sockets = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const server of servers.splice(0)) server.close();
});

const logged = [];
async function start(overrides = {}) {
  logged.length = 0;
  const server = await startExtensionWebSocket({
    basePort: 0,
    version: "test",
    clientName: "test-client",
    log: (line) => logged.push(line),
    probeTimeoutMs: 2000,
    ...overrides,
  });
  servers.push(server);
  return server;
}

const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

/**
 * A fake browser. `onProbe` answers browser_list_tabs (return undefined to stay silent);
 * every other tool answers with the browser's name, so a test can see where a call landed.
 * `brands`, when given, is what browser_evaluate reports as userAgentData.brands — the
 * signal the browser-preference probe reads.
 */
async function browser(server, name, onProbe, brands, overrides = {}) {
  const seen = [];
  const ws = await connectWebSocket(`ws://127.0.0.1:${server.port}/session`, {
    timeoutMs: 4000,
    onMessage: (raw) => {
      const message = JSON.parse(raw);
      if (message.method !== "tools/call") return;
      seen.push(message.params.name);
      const tool = message.params.name;
      const answer = tool === "browser_list_tabs" ? onProbe()
        : tool === "browser_evaluate" && brands ? text({ result: brands })
        : overrides[tool] ? overrides[tool]()
        : text(`answered by ${name}`);
      if (answer !== undefined) ws.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: answer }));
    },
  });
  sockets.push(ws);
  ws.send(JSON.stringify({ type: "t3rnel.bridge.ready" }));
  // The server records ready on the frame's arrival; give it that moment.
  await new Promise((resolve) => setTimeout(resolve, 60));
  return { ws, seen, probes: () => seen.filter((tool) => tool === "browser_list_tabs").length };
}

const call = (server, tool = "browser_navigate", options) =>
  server.call({ jsonrpc: "2.0", method: "tools/call", params: { name: tool, arguments: {} } }, 5000, options);
const who = async (server, tool, options) => (await call(server, tool, options)).content[0].text;

const TABS = [{ id: 1, title: "a page", url: "https://example.test/" }];

describe("a call with several browsers connected", () => {
  it("goes to the browser that can see tabs, not the one that connected first", async () => {
    const server = await start();
    await browser(server, "blind", () => text([]));
    await browser(server, "sighted", () => text(TABS));
    assert.strictEqual(await who(server), "answered by sighted");
  });

  it("holds that choice: later calls do not probe again", async () => {
    const server = await start();
    const blind = await browser(server, "blind", () => text([]));
    const sighted = await browser(server, "sighted", () => text(TABS));
    await who(server);
    await who(server);
    await who(server);
    assert.strictEqual(blind.probes(), 1);
    assert.strictEqual(sighted.probes(), 1);
    assert.strictEqual(sighted.seen.filter((tool) => tool === "browser_navigate").length, 3);
  });

  it("uses the only browser connected without probing it", async () => {
    const server = await start();
    const only = await browser(server, "only", () => text(TABS));
    assert.strictEqual(await who(server), "answered by only");
    assert.strictEqual(only.probes(), 0);
  });

  it("does not wait on a lone browser that never answers a probe", async () => {
    const server = await start({ probeTimeoutMs: 60_000 });
    await browser(server, "old extension", () => undefined);
    const started = Date.now();
    assert.strictEqual(await who(server), "answered by old extension");
    assert.ok(Date.now() - started < 1500, "a single browser was probed");
  });

  it("falls back to the first browser when none of them can see a tab", async () => {
    const server = await start();
    await browser(server, "first", () => text([]));
    await browser(server, "second", () => text([]));
    assert.strictEqual(await who(server), "answered by first");
  });

  it("probes again on the next call after a fallback, in case a browser has opened a window", async () => {
    const server = await start();
    let open = false;
    const first = await browser(server, "first", () => text(open ? TABS : []));
    await browser(server, "second", () => text([]));
    assert.strictEqual(await who(server), "answered by first");
    open = true;
    assert.strictEqual(await who(server), "answered by first");
    assert.strictEqual(first.probes(), 2);
  });

  it("treats an answer that is not JSON as no tabs and moves on to the next browser", async () => {
    const server = await start();
    await browser(server, "garbled", () => text("not json at all"));
    await browser(server, "sighted", () => text(TABS));
    assert.strictEqual(await who(server), "answered by sighted");
    assert.ok(logged.some((line) => /-> non-array tabs/.test(line)), logged.join("\n"));
  });

  it("accepts a list that arrives as the result itself, not wrapped in text content", async () => {
    const server = await start();
    await browser(server, "blind", () => text([]));
    await browser(server, "bare", () => TABS);
    assert.strictEqual(await who(server), "answered by bare");
  });

  it("treats an answer with no content as no tabs", async () => {
    const server = await start();
    await browser(server, "empty", () => ({}));
    await browser(server, "sighted", () => text(TABS));
    assert.strictEqual(await who(server), "answered by sighted");
  });

  it("skips a browser that does not answer the probe, without waiting for it forever", async () => {
    const server = await start({ probeTimeoutMs: 120 });
    await browser(server, "silent", () => undefined);
    await browser(server, "sighted", () => text(TABS));
    const started = Date.now();
    assert.strictEqual(await who(server), "answered by sighted");
    assert.ok(Date.now() - started < 1500, "the call waited far longer than the probe timeout");
    assert.ok(logged.some((line) => /failed: probe timeout/.test(line)), logged.join("\n"));
  });

  it("probes again when the pinned browser goes away", async () => {
    const server = await start();
    await browser(server, "blind", () => text([]));
    const pinned = await browser(server, "pinned", () => text(TABS));
    assert.strictEqual(await who(server), "answered by pinned");
    pinned.ws.close();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await browser(server, "newcomer", () => text(TABS));
    assert.strictEqual(await who(server), "answered by newcomer");
  });

  it("goes to the one browser left when the pinned one leaves, without probing it again", async () => {
    const server = await start();
    const blind = await browser(server, "blind", () => text([]));
    const pinned = await browser(server, "pinned", () => text(TABS));
    await who(server);
    pinned.ws.close();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.strictEqual(await who(server), "answered by blind");
    assert.strictEqual(blind.probes(), 1);
  });

  it("logs a count of tabs and never a title or an address", async () => {
    const server = await start();
    await browser(server, "blind", () => text([]));
    await browser(server, "sighted", () => text(TABS));
    await who(server);
    const probeLines = logged.filter((line) => line.includes("probe conn"));
    assert.ok(probeLines.length >= 1);
    for (const line of probeLines) {
      assert.ok(!line.includes("a page") && !line.includes("example.test"), line);
    }
    assert.ok(probeLines.some((line) => /-> 1 tabs$/.test(line)), probeLines.join("\n"));
  });

  it("refuses by name when no browser has approved the bridge", async () => {
    const server = await start();
    await assert.rejects(() => call(server), /has not approved this bridge yet/);
  });
});

describe("a preferred browser is configured", () => {
  const CHROME_BRANDS = ["Chromium", "Google Chrome", "Not(A:Brand"];
  const BRAVE_BRANDS = ["Brave", "Chromium", "Not(A:Brand"];

  it("routes to the named browser even when another connected first", async () => {
    const server = await start({ env: { T3RNEL_SESSION_BROWSER_NAME: "chrome" } });
    await browser(server, "brave", () => text(TABS), BRAVE_BRANDS);
    await browser(server, "chrome", () => text(TABS), CHROME_BRANDS);
    assert.strictEqual(await who(server), "answered by chrome");
  });

  it("does not let the shared Chromium brand satisfy a chrome preference", async () => {
    const server = await start({ env: { T3RNEL_SESSION_BROWSER_NAME: "chrome" } });
    await browser(server, "brave", () => text(TABS), BRAVE_BRANDS);
    await browser(server, "sighted", () => text(TABS), ["Chromium", "Not(A:Brand"]);
    // Neither reports Google Chrome: the tab probe decides, first with tabs wins.
    assert.strictEqual(await who(server), "answered by brave");
  });

  it("reads the preference from the T3RNEL_SESSION_BROWSER basename", async () => {
    const server = await start({ env: { T3RNEL_SESSION_BROWSER: "/opt/google/chrome/chrome" } });
    await browser(server, "brave", () => text(TABS), BRAVE_BRANDS);
    await browser(server, "chrome", () => text(TABS), CHROME_BRANDS);
    assert.strictEqual(await who(server), "answered by chrome");
  });

  it("falls back to the tab probe when no connected browser matches", async () => {
    const server = await start({ env: { T3RNEL_SESSION_BROWSER_NAME: "edge" } });
    await browser(server, "blind-brave", () => text([]), BRAVE_BRANDS);
    await browser(server, "chrome", () => text(TABS), CHROME_BRANDS);
    assert.strictEqual(await who(server), "answered by chrome");
  });

  it("opens and closes its own probe tab when no open tab can be scripted", async () => {
    const server = await start({ env: { T3RNEL_SESSION_BROWSER_NAME: "edge" } });
    const brave = await browser(
      server, "brave",
      () => text([{ id: 1, title: "n", url: "chrome://newtab/" }]),
      BRAVE_BRANDS,
      { browser_navigate: () => text({ id: 42, title: "probe", url: "https://example.com/" }) },
    );
    await browser(server, "chrome", () => text(TABS), CHROME_BRANDS);
    await who(server);
    assert.ok(brave.seen.includes("browser_navigate"), "expected a probe-tab navigate");
    assert.ok(brave.seen.includes("browser_evaluate"), "expected a brands read on the probe tab");
    assert.ok(brave.seen.includes("browser_close_tab"), "expected the probe tab to close");
  });

  it("honours a per-call browser over the env preference", async () => {
    const server = await start({ env: { T3RNEL_SESSION_BROWSER_NAME: "brave" } });
    await browser(server, "brave", () => text(TABS), BRAVE_BRANDS);
    await browser(server, "chrome", () => text(TABS), CHROME_BRANDS);
    assert.strictEqual(await who(server, "browser_navigate", { browser: "chrome" }), "answered by chrome");
    // And the pin does not leak: the next unopinionated call follows the env again.
    assert.strictEqual(await who(server), "answered by brave");
  });

  it("refuses a per-call browser that is not connected, naming the ones that are", async () => {
    const server = await start({ env: { T3RNEL_SESSION_BROWSER_NAME: "brave" } });
    const brave = await browser(server, "brave", () => text(TABS), BRAVE_BRANDS);
    await assert.rejects(
      who(server, "browser_navigate", { browser: "chrome" }),
      (error) => /chrome is not connected/.test(error.message) && /connected: brave/.test(error.message)
    );
    assert.ok(!brave.seen.includes("browser_navigate"), "the call must not run in brave instead");
  });

  it("routes a per-call browser when no env preference is configured", async () => {
    const server = await start({ env: {} });
    await browser(server, "brave", () => text(TABS), BRAVE_BRANDS);
    await browser(server, "chrome", () => text(TABS), CHROME_BRANDS);
    assert.strictEqual(await who(server, "browser_navigate", { browser: "brave" }), "answered by brave");
    assert.strictEqual(await who(server), "answered by brave"); // pin holds for unopinionated calls
  });
});
