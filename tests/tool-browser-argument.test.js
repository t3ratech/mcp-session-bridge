import { describe, it } from "node:test";
import assert from "node:assert";
import { SESSION_TOOLS, toWireTool, BROWSER_ARGUMENT } from "../src/tools.js";

/**
 * A caller must be able to say which browser serves a call. The bridge routes on a
 * `browser` argument, but schemas are additionalProperties:false, so a host that
 * validates against the published schema can only send it if every tool lists it.
 */
describe("the per-call browser argument", () => {
  it("is published on every tool the bridge lists", () => {
    for (const tool of SESSION_TOOLS.map(toWireTool)) {
      assert.deepStrictEqual(tool.inputSchema.properties.browser, BROWSER_ARGUMENT, tool.name);
      assert.strictEqual(tool.inputSchema.additionalProperties === false || tool.inputSchema.additionalProperties === undefined, true, tool.name);
      assert.ok(!(tool.inputSchema.required ?? []).includes("browser"), `${tool.name}: browser stays optional`);
    }
  });

  it("does not leak the internal requireOneOf keyword", () => {
    for (const tool of SESSION_TOOLS.map(toWireTool)) assert.ok(!("requireOneOf" in tool.inputSchema), tool.name);
  });
});
