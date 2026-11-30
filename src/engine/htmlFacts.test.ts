import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasNoindex, parseHtmlFacts, toSeoFacts, viewportBlocksZoom } from "./htmlFacts";

const FULL = `<!doctype html>
<html lang="en-GB">
<head>
  <title> Acme &amp; Sons — Plumbing in Leeds </title>
  <meta name="description" content="Emergency plumbers in Leeds, 24/7.">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="https://acme.test/">
  <link rel="shortcut icon" href="/f.ico">
  <meta property="og:title" content="Acme">
  <meta property="og:description" content="Plumbers">
  <meta property="og:image" content="https://acme.test/og.png">
</head>
<body><h1>Plumbing</h1><img src="/a.png" alt="A van"><img src="/b.png" alt=""><img src="/c.png"></body></html>`;

describe("parseHtmlFacts", () => {
  it("reads every fact from a normal page", () => {
    const f = parseHtmlFacts(FULL);
    assert.equal(f.title, "Acme & Sons — Plumbing in Leeds");
    assert.equal(f.metaDescription, "Emergency plumbers in Leeds, 24/7.");
    assert.equal(f.viewportContent, "width=device-width, initial-scale=1");
    assert.equal(f.canonicalHref, "https://acme.test/");
    assert.equal(f.robotsMeta, "index, follow");
    assert.equal(f.lang, "en-GB");
    assert.equal(f.faviconDeclared, true);
    assert.equal(f.h1Count, 1);
    assert.equal(f.ogTitle, "Acme");
    assert.equal(f.ogImage, "https://acme.test/og.png");
  });

  it("a bare document yields unknowns and zeros, never invented passes", () => {
    const f = parseHtmlFacts("<html><head></head><body><p>hi</p></body></html>");
    assert.equal(f.title, null);
    assert.equal(f.viewportContent, null);
    assert.equal(f.canonicalHref, null);
    assert.equal(f.faviconDeclared, false);
    assert.equal(f.h1Count, 0);
    assert.equal(f.lang, null);
    assert.equal(f.ogTitle, null);
    assert.equal(f.robotsMeta, null);
  });

  it("distinguishes a missing alt attribute from an empty one", () => {
    const f = parseHtmlFacts(`<img src="a" alt="x"><img src="b" alt=""><img src="c">`);
    assert.deepEqual(
      f.images.map((i) => [i.hasAltAttribute, i.alt]),
      [[true, "x"], [true, ""], [false, null]]
    );
  });

  it("handles single quotes, unquoted values, any attribute order, and '>' inside a value", () => {
    const f = parseHtmlFacts(
      `<meta content='a > b' name=description><link href=/c rel=canonical><META NAME="Viewport" CONTENT="width=device-width">`
    );
    assert.equal(f.metaDescription, "a > b");
    assert.equal(f.canonicalHref, "/c");
    assert.equal(f.viewportContent, "width=device-width");
  });

  it("ignores markup inside comments, scripts, styles and noscript", () => {
    const f = parseHtmlFacts(
      `<!-- <meta name="viewport" content="x"><h1>no</h1> -->
       <script>document.write('<h1>x</h1><img src="y">')</script>
       <style>h1{}</style><noscript><h1>nojs</h1></noscript><h1>real</h1>`
    );
    assert.equal(f.h1Count, 1);
    assert.equal(f.viewportContent, null);
    assert.equal(f.images.length, 0);
  });

  it("counts multiple H1s", () => {
    assert.equal(parseHtmlFacts("<h1>a</h1><h1 class=x>b</h1><h10>c</h10>").h1Count, 2);
  });

  it("recognises the favicon rel variants but not an unrelated link", () => {
    assert.equal(parseHtmlFacts(`<link rel="icon" href="/i">`).faviconDeclared, true);
    assert.equal(parseHtmlFacts(`<link rel="apple-touch-icon" href="/i">`).faviconDeclared, true);
    assert.equal(parseHtmlFacts(`<link rel="stylesheet" href="/s.css">`).faviconDeclared, false);
  });

  it("combines robots and googlebot meta tags", () => {
    const f = parseHtmlFacts(`<meta name="robots" content="index"><meta name="googlebot" content="noindex">`);
    assert.equal(hasNoindex(f.robotsMeta), true);
  });

  it("an empty <title> is treated as no title", () => {
    assert.equal(parseHtmlFacts("<title>  </title>").title, null);
  });
});

describe("hasNoindex", () => {
  it("detects noindex and none, and not index/follow", () => {
    assert.equal(hasNoindex("noindex, nofollow"), true);
    assert.equal(hasNoindex("NONE"), true);
    assert.equal(hasNoindex("index, follow"), false);
    assert.equal(hasNoindex("noindexed-section"), false);
    assert.equal(hasNoindex(null), false);
  });
});

describe("viewportBlocksZoom", () => {
  it("flags user-scalable=no/0 and maximum-scale <= 1 only", () => {
    assert.equal(viewportBlocksZoom("width=device-width, user-scalable=no"), true);
    assert.equal(viewportBlocksZoom("width=device-width, user-scalable=0"), true);
    assert.equal(viewportBlocksZoom("width=device-width, maximum-scale=1"), true);
    assert.equal(viewportBlocksZoom("width=device-width, maximum-scale=5"), false);
    assert.equal(viewportBlocksZoom("width=device-width, initial-scale=1"), false);
    assert.equal(viewportBlocksZoom(null), false);
  });
});

describe("toSeoFacts", () => {
  it("maps markup to the facts seoAudit consumes", () => {
    const s = toSeoFacts(parseHtmlFacts(FULL), { hasHttps: true, isVerified: true });
    assert.equal(s.viewportPresent, true);
    assert.equal(s.canonicalPresent, true);
    assert.equal(s.canonicalUrl, "https://acme.test/");
    assert.equal(s.faviconPresent, true);
    assert.equal(s.isNoindex, false);
    assert.equal(s.h1Count, 1);
    assert.equal(s.langAttribute, "en-GB");
    assert.equal(s.domImages?.length, 3);
    assert.equal(s.domImages?.[0].naturalWidth, -1); // unknown, not "loaded"
  });

  it("a noindex page with nothing else is reported as such (was always 'not noindex' before)", () => {
    const s = toSeoFacts(parseHtmlFacts(`<html><head><meta name="robots" content="noindex"></head></html>`), {
      hasHttps: true,
      isVerified: true,
    });
    assert.equal(s.isNoindex, true);
    assert.equal(s.viewportPresent, false);
    assert.equal(s.canonicalPresent, false);
    assert.equal(s.faviconPresent, false);
    assert.equal(s.langAttribute, null);
  });

  it("flags scaffold-default titles and descriptions as generic", () => {
    const s = toSeoFacts(
      parseHtmlFacts(`<title>Create Next App</title><meta name="description" content="Generated by create next app">`),
      { hasHttps: true, isVerified: true }
    );
    assert.equal(s.titleIsGeneric, true);
    assert.equal(s.metaDescriptionIsGeneric, true);
    assert.equal(toSeoFacts(parseHtmlFacts(`<title>Acme Plumbing Leeds</title>`), { hasHttps: true, isVerified: true }).titleIsGeneric, false);
  });
});
