import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeContentAccess } from "./contentAccess";

const prose = (n: number) => "<p>" + "word ".repeat(n) + "</p>";
const full = `<html><body><h1>Title</h1>${prose(300)}</body></html>`;
const shell = `<html><body><div id="root"></div><script src="/app.js"></script><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`;

describe("analyzeContentAccess", () => {
  it("a server-rendered page: served and rendered text match", () => {
    const a = analyzeContentAccess({ servedHtml: full, renderedHtml: full })!;
    assert.equal(a.servedShare, 1);
    assert.equal(a.shellMarker, null);
  });
  it("a client-rendered shell: almost nothing in the served HTML, plenty after rendering", () => {
    const a = analyzeContentAccess({ servedHtml: shell, renderedHtml: full })!;
    assert.ok(a.servedShare! < 0.05);
    assert.match(a.shellMarker ?? "", /app container|JavaScript/);
    assert.ok(a.noscriptChars > 10);
  });
  it("scripts, styles, SVG and noscript text do not count as readable content", () => {
    const a = analyzeContentAccess({ servedHtml: `<script>${"x".repeat(5000)}</script><style>a{}</style><svg><text>hidden</text></svg><noscript>fallback text</noscript><p>Hi</p>`, renderedHtml: null })!;
    assert.equal(a.servedTextChars, 2);
  });
  it("with no rendering, the share is unknown rather than guessed", () => {
    const a = analyzeContentAccess({ servedHtml: full, renderedHtml: null })!;
    assert.equal(a.servedShare, null);
    assert.equal(a.renderedTextChars, null);
  });
  it("served share is capped at 1 when the server sends more text than the rendered page keeps", () => {
    const a = analyzeContentAccess({ servedHtml: full, renderedHtml: `<p>short</p>` })!;
    assert.equal(a.servedShare, 1);
  });
  it("nothing to measure -> null", () => assert.equal(analyzeContentAccess({ servedHtml: null, renderedHtml: null }), null));
});
