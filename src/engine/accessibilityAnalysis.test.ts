import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeTree, analyzeMarkup, analyzeAccessibility, type AxNode, type AxTree } from "./accessibilityAnalysis";

let i = 0;
const n = (role: string, name: string, props: AxNode["props"] = {}): AxNode => ({ id: String(++i), parent: null, role, name, nameFrom: null, props });
const tree = (nodes: AxNode[]): AxTree => ({ nodes, total: nodes.length, ignored: 0, truncated: false });

describe("analyzeTree", () => {
  it("counts unnamed buttons, links and fields", () => {
    const t = analyzeTree(tree([n("button", ""), n("button", "Buy"), n("link", ""), n("textbox", ""), n("textbox", "Search"), n("checkbox", "Agree")]))!;
    assert.deepEqual(t.buttons, { total: 2, unnamed: 1 });
    assert.deepEqual(t.links, { total: 1, unnamed: 1 });
    assert.deepEqual(t.fields, { total: 3, unnamed: 1 });
  });
  it("finds generic names on buttons and links", () => {
    const t = analyzeTree(tree([n("link", "Click here"), n("button", "Read more."), n("link", "Pricing")]))!;
    assert.equal(t.genericNames.count, 2);
  });
  it("counts main landmarks and heading skips", () => {
    const t = analyzeTree(tree([n("main", ""), n("main", ""), n("heading", "A", { level: 1 }), n("heading", "B", { level: 3 }), n("heading", "C", { level: 2 })]))!;
    assert.equal(t.main, 2);
    assert.equal(t.headings.skips, 1);
  });
  it("flags one link name that points to different URLs, ignoring #fragments", () => {
    const t = analyzeTree(tree([n("link", "Read", { url: "https://x.com/a" }), n("link", "Read", { url: "https://x.com/b" }), n("link", "Home", { url: "https://x.com/#a" }), n("link", "Home", { url: "https://x.com/#b" })]))!;
    assert.equal(t.duplicateLinkNames.count, 1);
  });
  it("ignores zero-width characters in names (word joiners are invisible)", () => {
    const t = analyzeTree(tree([n("link", "Read the guide\u2060\u2060", { url: "https://x.com/a" }), n("link", "read the guide", { url: "https://x.com/b" }), n("button", "\u200b")]))!;
    assert.equal(t.duplicateLinkNames.count, 1);
    assert.equal(t.buttons.unnamed, 1);
  });
  it("counts unnamed dialogs; null tree gives null", () => {
    assert.deepEqual(analyzeTree(tree([n("dialog", ""), n("alertdialog", "Sure?")]))!.dialogs, { total: 2, unnamed: 1 });
    assert.equal(analyzeTree(null), null);
  });
});

describe("analyzeMarkup", () => {
  it("flags aria-hidden on a focusable element but not on a tabindex=-1 one", () => {
    const m = analyzeMarkup(`<a href="/x" aria-hidden="true">x</a><button aria-hidden="true" tabindex="-1">y</button><div aria-hidden="true"></div><button disabled aria-hidden="true">z</button>`)!;
    assert.equal(m.ariaHiddenFocusable.count, 1);
  });
  it("flags aria-labelledby / aria-describedby ids that do not exist", () => {
    const m = analyzeMarkup(`<h2 id="t">T</h2><div aria-labelledby="t missing" aria-describedby="nope"></div>`)!;
    assert.equal(m.brokenAriaRefs.count, 2);
  });
  it("flags invalid roles, accepts valid, fallback and doc-* roles", () => {
    const m = analyzeMarkup(`<div role="button"></div><div role="btn"></div><div role="foo button"></div><div role="doc-toc"></div><div role="clickable"></div>`)!;
    assert.equal(m.invalidRoles.count, 2);
  });
  it("flags onclick on a non-interactive element without a role", () => {
    const m = analyzeMarkup(`<div onclick="x()">Buy</div><button onclick="x()">ok</button><span role="button" onclick="x()">k</span>`)!;
    assert.equal(m.clickWithoutRole.count, 1);
  });
  it("ignores markup inside scripts and comments; empty html gives null", () => {
    const m = analyzeMarkup(`<script>var s = '<div onclick="x()">';</script><!-- <div role="zzz"> --><p>hi</p>`)!;
    assert.equal(m.clickWithoutRole.count, 0);
    assert.equal(m.invalidRoles.count, 0);
    assert.equal(analyzeMarkup("  "), null);
  });
  it("handles > inside quoted attribute values", () => {
    const m = analyzeMarkup(`<div title="a > b" onclick="x()">t</div>`)!;
    assert.equal(m.clickWithoutRole.count, 1);
  });
});

describe("analyzeAccessibility", () => {
  it("returns null only when neither source exists", () => {
    assert.equal(analyzeAccessibility(null, null), null);
    assert.equal(analyzeAccessibility(null, "<p>x</p>")!.tree, null);
  });
});
