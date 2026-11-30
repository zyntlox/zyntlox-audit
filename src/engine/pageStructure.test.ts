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
