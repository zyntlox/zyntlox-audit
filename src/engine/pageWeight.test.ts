import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzePageWeight, estimateTokens, formatTokens } from "./pageWeight";

const PAGE = `<!doctype html><html><head><title>Acme</title>
<style>body{margin:0}</style>
<script type="application/ld+json">{"@type":"Organization","name":"Acme"}</script>
<script>console.log("analytics")</script>
</head><body><!-- note --><svg width="10"><path d="M0 0"/></svg><h1>Hello world</h1><p>Plain readable text here.</p></body></html>`;

describe("analyzePageWeight", () => {
  const w = analyzePageWeight(PAGE, "served")!;

  it("parts add up to the whole page: nothing is double counted or lost", () => {
    const sum = w.parts.reduce((s, p) => s + p.chars, 0);
    assert.equal(sum, w.htmlChars);
    assert.ok(Math.abs(w.parts.reduce((s, p) => s + p.share, 0) - 1) < 1e-9);
  });
  it("classifies scripts, styles, JSON-LD, SVG and comments separately", () => {
    const get = (k: string) => w.parts.find((p) => p.key === k)!.chars;
    assert.ok(get("scripts") > 0 && get("scripts") < 80);
    assert.ok(get("json_ld") > 40);
    assert.ok(get("styles") > 0);
    assert.ok(get("svg") > 0);
    assert.equal(get("comments"), "<!-- note -->".length);
  });
  it("readable text excludes scripts, styles, JSON-LD and markup", () => {
    assert.equal(w.textChars, "Acme Hello world Plain readable text here.".length);
    assert.ok(w.textShare < 0.3);
  });
  it("token estimate is characters / 4, rounded up; window share uses 128k", () => {
    assert.equal(estimateTokens(9), 3);
    assert.equal(w.htmlTokens, Math.ceil(PAGE.length / 4));
    assert.equal(w.windowShare, w.htmlTokens / 128_000);
  });
  it("counts bytes separately from characters for non-Latin text", () => {
    const u = analyzePageWeight("<p>پاکستان</p>", "served")!;
    assert.ok(u.htmlBytes > u.htmlChars);
  });
  it("empty input is not a measurement", () => {
    assert.equal(analyzePageWeight("", "served"), null);
    assert.equal(analyzePageWeight("   ", "rendered"), null);
  });
  it("formats token counts", () => {
    assert.equal(formatTokens(1800), "1,800");
    assert.equal(formatTokens(45200), "45k");
  });
});
