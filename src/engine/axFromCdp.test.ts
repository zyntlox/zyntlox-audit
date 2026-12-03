import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compactAxTree, AX_MAX_NODES } from "./axFromCdp";

const v = (value: unknown) => ({ type: "x", value });
describe("compactAxTree", () => {
  it("drops ignored nodes and text fragments, keeps role, name, parent and selected props", () => {
    const t = compactAxTree([
      { nodeId: "1", role: v("RootWebArea"), name: v("Home") },
      { nodeId: "2", parentId: "1", role: v("button"), name: { value: "  Buy   now ", sources: [{ type: "contents", value: { value: "Buy now" } }] }, properties: [{ name: "focusable", value: v(true) }, { name: "disabled", value: v(false) }, { name: "other", value: v(1) }] },
      { nodeId: "3", parentId: "2", role: v("StaticText"), name: v("Buy now") },
      { nodeId: "4", parentId: "1", ignored: true, role: v("none") },
    ]);
    assert.equal(t.total, 4);
    assert.equal(t.ignored, 1);
    assert.equal(t.nodes.length, 2);
    assert.deepEqual(t.nodes[1], { id: "2", parent: "1", role: "button", name: "Buy now", nameFrom: "contents", props: { focusable: true } });
    assert.equal(t.truncated, false);
  });
  it("truncates past the node limit and survives garbage input", () => {
    const many = Array.from({ length: AX_MAX_NODES + 5 }, (_, i) => ({ nodeId: String(i), role: v("link"), name: v("a") }));
    const t = compactAxTree(many);
    assert.equal(t.nodes.length, AX_MAX_NODES);
    assert.equal(t.truncated, true);
    assert.deepEqual(compactAxTree(null), { nodes: [], total: 0, ignored: 0, truncated: false });
  });
});
