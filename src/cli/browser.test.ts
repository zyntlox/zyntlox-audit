import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderWithLocalBrowser } from "./browser";
import { parseArgs } from "./cli";

const fakePage = (html: string) => ({
  goto: async () => ({ status: () => 200 }),
  waitForTimeout: async () => {},
  content: async () => html,
  url: () => "https://example.com/",
  context: () => ({ newCDPSession: async () => ({ send: async () => ({ nodes: [{ nodeId: "1", role: { value: "button" }, name: { value: "Buy" } }, { nodeId: "2", ignored: true }] }) }) }),
});

describe("--browser", () => {
  it("parses the flag and defaults to off", () => {
    assert.equal(parseArgs(["https://a.test"]).browser, false);
    assert.equal(parseArgs(["https://a.test", "--browser"]).browser, true);
  });
  it("explains what is missing when playwright-core is not installed", async () => {
    const r = await renderWithLocalBrowser("https://example.com/", { chromium: null });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.reason, /playwright-core/);
  });
  it("returns rendered HTML and a compact accessibility tree from a launched browser", async () => {
    let closed = false;
    const chromium = { launch: async () => ({ newPage: async () => fakePage("<html>ok</html>"), version: () => "130.0", close: async () => { closed = true; } }) };
    const r = await renderWithLocalBrowser("https://example.com/", { chromium: chromium as never });
    assert.equal(r.ok, true);
    if (r.ok) { assert.equal(r.html, "<html>ok</html>"); assert.equal(r.axTree.nodes.length, 1); assert.equal(r.axTree.ignored, 1); assert.equal(r.browserVersion, "130.0"); }
    assert.equal(closed, true);
  });
  it("falls back to bundled Chromium when system Chrome cannot start, and reports a total failure", async () => {
    const calls: unknown[] = [];
    const chromium = { launch: async (o: Record<string, unknown>) => { calls.push(o); if (o.channel) throw new Error("no chrome"); return { newPage: async () => fakePage("x"), version: () => "1", close: async () => {} }; } };
    assert.equal((await renderWithLocalBrowser("https://example.com/", { chromium: chromium as never })).ok, true);
    assert.equal(calls.length, 2);
    const broken = { launch: async () => { throw new Error("nope\nstack"); } };
    const r = await renderWithLocalBrowser("https://example.com/", { chromium: broken as never });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.reason, /Could not start Chrome \(nope\)/);
  });
});
