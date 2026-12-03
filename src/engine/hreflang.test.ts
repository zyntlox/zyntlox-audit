import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseHreflang } from "./hreflang";
import { parseHtmlFacts } from "./htmlFacts";
import { analyzePageStructure } from "./pageStructure";

const PAGE = "https://example.com/en/";

test("no annotations gives null", () => {
  assert.equal(analyseHreflang([], PAGE), null);
});

test("a correct set passes: well-formed codes, self-reference, x-default", () => {
  const r = analyseHreflang(
    [
      { lang: "en", href: "https://example.com/en/" },
      { lang: "de", href: "https://example.com/de/" },
      { lang: "fr-CA", href: "/fr-ca/" },
      { lang: "x-default", href: "https://example.com/" },
    ],
    PAGE
  )!;
  assert.deepEqual(r.invalid, []);
  assert.deepEqual(r.reservedRegion, []);
  assert.equal(r.selfReference, true);
  assert.equal(r.xDefault, true);
  assert.deepEqual(r.conflicts, []);
});

test("self-reference ignores a trailing slash, the fragment, a www prefix and case", () => {
  const r = analyseHreflang([{ lang: "en", href: "https://WWW.example.com/en#top" }, { lang: "de", href: "/de/" }], PAGE)!;
  assert.equal(r.selfReference, true);
});

test("the canonical URL counts as this page", () => {
  const r = analyseHreflang([{ lang: "en", href: "https://example.com/en-us/" }], PAGE, ["https://example.com/en-us/"])!;
  assert.equal(r.selfReference, true);
});

test("malformed codes, a missing self-reference and reserved regions are reported", () => {
  const r = analyseHreflang(
    [
      { lang: "english", href: "/en/" },
      { lang: "us", href: "/us/" },
      { lang: "en-UK", href: "/uk/" },
      { lang: "de-EU", href: "/eu/" },
      { lang: "fr_FR", href: "/fr/" },
    ],
    "https://example.com/other/"
  )!;
  assert.deepEqual(r.invalid.sort(), ["english", "fr_FR"].sort());
  assert.deepEqual(r.reservedRegion.sort(), ["de-EU", "en-UK"].sort());
  assert.equal(r.selfReference, false);
});

test("one code pointing to two different URLs is a conflict; the same URL twice is not", () => {
  const conflict = analyseHreflang([{ lang: "en", href: "/a/" }, { lang: "EN", href: "/b/" }], PAGE)!;
  assert.deepEqual(conflict.conflicts, ["en"]);
  const dup = analyseHreflang([{ lang: "en", href: "/a/" }, { lang: "en", href: "/a" }], PAGE)!;
  assert.deepEqual(dup.conflicts, []);
});

test("annotations are read from the page HTML, and only rel=alternate links count", () => {
  const html = `<head>
    <link rel="alternate" hreflang="en" href="https://example.com/en/">
    <link rel="alternate" hreflang="de" href="https://example.com/de/">
    <link rel="alternate" type="application/rss+xml" href="/feed.xml">
    <link rel="canonical" hreflang="fr" href="https://example.com/fr/">
  </head><body><h1>Hi</h1></body>`;
  assert.deepEqual(parseHtmlFacts(html).hreflang, [
    { lang: "en", href: "https://example.com/en/" },
    { lang: "de", href: "https://example.com/de/" },
  ]);
  const s = analyzePageStructure(html, PAGE)!;
  assert.equal(s.hreflang?.count, 2);
  assert.equal(s.hreflang?.selfReference, true);
  assert.equal(analyzePageStructure("<body><h1>Hi</h1></body>", PAGE)!.hreflang, null);
});
