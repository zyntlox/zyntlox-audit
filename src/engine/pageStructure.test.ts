import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzePageStructure } from "./pageStructure";

const PAGE = `<!doctype html><html lang="en"><head>
<title>Acme | Widgets</title>
<meta name="description" content="We make widgets.">
<meta property="og:site_name" content="Acme">
<meta name="robots" content="noindex, follow">
<link rel="canonical" href="/home/">
<script>var x = "<h1>not a heading</h1>"</script>
</head><body>
<header><nav><a href="/about-us">About us</a> <a href="/contact">Contact</a> <a href="https://other.test/x">click here</a> <a href="/p"><img src="a.png" alt="Logo"></a> <a href="/q"></a></nav></header>
<main><h1>Widgets for everyone</h1><h2>Why</h2><h4>Skipped a level</h4><h3></h3>
<p>${"word ".repeat(200)}</p><img src="a.png" alt="A"><img src="b.png" alt=""><img src="c.png"></main>
<footer><a href="mailto:a@b.c">mail</a><a href="#top">top</a><a href="javascript:void(0)">x</a></footer></body></html>`;

describe("analyzePageStructure", () => {
  const s = analyzePageStructure(PAGE, "https://www.acme.test/home")!;

  it("reads title, description, language, site name and robots meta", () => {
    assert.equal(s.title, "Acme | Widgets");
    assert.equal(s.metaDescription, "We make widgets.");
    assert.equal(s.lang, "en");
    assert.equal(s.ogSiteName, "Acme");
    assert.match(s.metaRobots ?? "", /noindex/);
  });
  it("resolves the canonical against the page and compares ignoring the trailing slash and www", () => {
    assert.equal(s.canonical?.resolved, "https://www.acme.test/home/");
    assert.equal(s.canonical?.sameAsPage, true);
    assert.equal(s.canonical?.sameHost, true);
    const other = analyzePageStructure(`<link rel="canonical" href="https://elsewhere.test/">`, "https://acme.test/")!;
    assert.equal(other.canonical?.sameHost, false);
  });
  it("headings: ignores script text, counts empty headings and skipped levels", () => {
    assert.equal(s.h1Count, 1);
    assert.deepEqual(s.h1Text, ["Widgets for everyone"]);
    assert.equal(s.headingCount, 4);
    assert.equal(s.emptyHeadings, 1);
    assert.equal(s.headingSkips, 1); // h2 -> h4
  });
  it("images: alt attribute present, empty alt counted as decorative", () => {
    assert.deepEqual(s.images, { total: 4, withAltAttribute: 3, emptyAlt: 1 });
  });
  it("semantic elements", () => {
    assert.deepEqual(s.semantic, { main: true, article: false, nav: true, header: true, footer: true, section: false });
  });
  it("links: skips mailto, anchors and javascript; classifies internal/external, generic and empty text", () => {
    assert.equal(s.links.total, 5);
    assert.equal(s.links.internal, 4);
    assert.equal(s.links.external, 1);
    assert.equal(s.links.genericText, 1);
    assert.equal(s.links.emptyText, 1); // the empty <a>; the image link has alt text
  });
  it("finds About and Contact links by path or text", () => {
    assert.equal(s.aboutLink, "https://www.acme.test/about-us");
    assert.equal(s.contactLink, "https://www.acme.test/contact");
  });
  it("counts words of readable text only", () => {
    assert.ok(s.wordCount > 200 && s.wordCount < 230);
  });
  it("empty input is not a measurement", () => assert.equal(analyzePageStructure("  ", "https://a.test/"), null));
});

describe("text blocks and the paragraph after the H1", () => {
  const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");
  it("finds the longest stretch between headings and skips nav and footer", () => {
    const html = `<html><body><nav><p>${words(500)}</p></nav><h1>Title</h1><p>${words(30)}</p><h2>Long part</h2><p>${words(400)}</p><h2>Short</h2><p>${words(20)}</p><footer>${words(900)}</footer></body></html>`;
    const s = analyzePageStructure(html, "https://a.test/")!;
    assert.equal(s.textBlocks.longest[0].words, 400);
    assert.equal(s.textBlocks.longest[0].heading, "Long part");
    assert.equal(s.textBlocks.sectionCount, 3);
  });
  it("reads the first paragraph after the H1, not one after the next heading", () => {
    const a = analyzePageStructure(`<body><h1>T</h1><p>${words(45)}</p><h2>x</h2><p>later</p></body>`, "https://a.test/")!;
    assert.equal(a.afterH1?.words, 45);
    const b = analyzePageStructure(`<body><h1>T</h1><div>no paragraph</div><h2>x</h2><p>${words(40)}</p></body>`, "https://a.test/")!;
    assert.equal(b.afterH1?.found, false);
    const c = analyzePageStructure(`<body><h2>x</h2><p>${words(40)}</p></body>`, "https://a.test/")!;
    assert.equal(c.afterH1, null);
  });
});

describe("text blocks ignore lists, selects and forms", () => {
  const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");
  it("does not count a long country picker or bullet list as running text", () => {
    const html = `<body><h1>T</h1><p>${words(30)}</p><h2>Country/Region</h2><ul>${Array.from({ length: 300 }, (_, i) => `<li>Country ${i}</li>`).join("")}</ul><select>${Array.from({ length: 200 }, () => "<option>Land</option>").join("")}</select><p>${words(50)}</p></body>`;
    const s = analyzePageStructure(html, "https://a.test/")!;
    assert.equal(s.textBlocks.longest[0].words, 50);
  });
});

describe("empty H1", () => { it("an empty H1 does not count as a main heading", () => {
  const empty = analyzePageStructure(`<body><h1></h1><p>Some text here.</p></body>`, "https://a.test/")!;
  assert.equal(empty.h1Count, 0);
  assert.equal(empty.emptyH1Count, 1);
  const blank = analyzePageStructure(`<body><h1>   <span></span> </h1></body>`, "https://a.test/")!;
  assert.equal(blank.h1Count, 0);
  const mixed = analyzePageStructure(`<body><h1></h1><h1>Real title</h1></body>`, "https://a.test/")!;
  assert.equal(mixed.h1Count, 1);
  assert.equal(mixed.emptyH1Count, 1);
  const none = analyzePageStructure(`<body><p>No heading at all.</p></body>`, "https://a.test/")!;
  assert.equal(none.emptyH1Count, 0);
});
});

import { measureContentShare } from "./pageStructure";
describe("measureContentShare (ZGI 3.5)", () => {
  const w = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
  it("counts main words against nav/header/footer/aside outside it", () => {
    const html = `<html><body><header>${w(10)}</header><nav>${w(30)}</nav><main><p>${w(100)}</p></main><aside>${w(5)}</aside><footer>${w(20)}</footer></body></html>`;
    assert.deepEqual(measureContentShare(html), { mainWords: 100, boilerplateWords: 65, usedTag: "main" });
  });
  it("falls back to article, and reports no region without either", () => {
    assert.equal(measureContentShare(`<body><nav>${w(5)}</nav><article>${w(40)}</article></body>`).usedTag, "article");
    assert.equal(measureContentShare(`<body><div>${w(40)}</div></body>`).usedTag, null);
  });
  it("does not count a nav that sits inside main as furniture", () => {
    const r = measureContentShare(`<body><main><nav>${w(10)}</nav><p>${w(20)}</p></main></body>`);
    assert.equal(r.mainWords, 30);
    assert.equal(r.boilerplateWords, 0);
  });
});

import { readMarkupDeclarations } from "./pageStructure";
describe("readMarkupDeclarations (ZGI 3.6)", () => {
  it("finds meta charset and measures its byte position", () => {
    const early = readMarkupDeclarations(`<!doctype html><html><head><meta charset="utf-8"><title>x</title></head></html>`);
    assert.deepEqual(early.charset, { count: 1, value: "utf-8", withinFirst1024Bytes: true });
    const late = readMarkupDeclarations(`<html><head><!-- ${"x".repeat(1100)} --><meta charset="UTF-8"></head></html>`);
    assert.equal(late.charset.withinFirst1024Bytes, false);
    assert.equal(readMarkupDeclarations(`<html><head><title>x</title></head></html>`).charset.value, null);
  });
  it("reads the http-equiv form", () => {
    assert.equal(readMarkupDeclarations(`<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">`).charset.value, "iso-8859-1");
  });
  it("counts data-nosnippet and lists unsupported tags", () => {
    const r = readMarkupDeclarations(`<span data-nosnippet>a</span><div data-nosnippet="true">b</div><section data-nosnippet>c</section><p data-nosnippet>d</p><mytag data-nosnippet>e</mytag><div class="data-nosnippet-x">f</div>`);
    assert.equal(r.dataNosnippet.total, 5);
    assert.deepEqual(r.dataNosnippet.invalid.sort(), ["mytag", "p"]);
  });
});

describe("readMarkupDeclarations (ZGI 3.7)", () => {
  it("counts titles outside SVG, Open Graph tags with a value, and script-driven links", () => {
    const m = readMarkupDeclarations('<html><head><title>A</title><meta property="og:title" content="X"><meta property="og:image" content=""><meta property="og:url" content=\'u\'></head><body><svg><title>icon</title></svg><a href="/a">a</a><a onclick="go()">b</a><a role="link">c</a><a href="javascript:x()">d</a><a id="top"></a><script>var s="<title>x</title><a onclick=1>";</script></body></html>');
    assert.equal(m.titleCount, 1);
    assert.deepEqual(m.openGraph, ["title", "url"]);
    assert.equal(m.anchors?.total, 5);
    assert.equal(m.anchors?.scriptOnly, 2);
    assert.equal(m.anchors?.javascriptHref, 1);
    assert.equal(m.anchors?.samples.length, 3);
  });
  it("does not mistake <abbr> or <article> for an anchor", () => {
    assert.equal(readMarkupDeclarations("<abbr>x</abbr><article>y</article>").anchors?.total, 0);
  });
});
