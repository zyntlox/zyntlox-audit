import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeSchemas } from "./schemaAnalysis";

describe("analyzeSchemas", () => {
  it("not measured -> null; no blocks -> zero counts", () => {
    assert.equal(analyzeSchemas(null), null);
    const a = analyzeSchemas([])!;
    assert.equal(a.blocks, 0);
    assert.deepEqual(a.types, []);
  });
  it("reads a flat Organization and a @graph, with type counts and properties", () => {
    const a = analyzeSchemas([
      { "@type": "Organization", "@id": "https://a.test/#org", name: "Acme", url: "https://a.test/", logo: { "@type": "ImageObject", url: "https://a.test/l.png" }, sameAs: ["https://x.com/a", "https://linkedin.com/a"] },
      { "@graph": [{ "@type": "WebSite", name: "Acme" }, { "@type": ["Article", "NewsArticle"] }, { "@type": "BreadcrumbList" }] },
    ])!;
    assert.equal(a.blocks, 2);
    assert.equal(a.hasWebSite, true);
    assert.equal(a.organizations.length, 1);
    assert.deepEqual(a.organizations[0], { name: "Acme", url: "https://a.test/", logo: "https://a.test/l.png", id: "https://a.test/#org", sameAsCount: 2 });
    assert.ok(a.types.some((t) => t.type === "NewsArticle"));
    assert.equal(a.distinctOrganizations, 1);
  });
  it("counts invalid blocks from the collector's error marker", () => {
    const a = analyzeSchemas([{ error: "Invalid JSON-LD syntax" }, { "@type": "WebSite" }])!;
    assert.equal(a.blocks, 2);
    assert.equal(a.invalidBlocks, 1);
  });
  it("the same organization mentioned twice (publisher inside an Article) is one entity; a different one is two", () => {
    const one = analyzeSchemas([{ "@type": "Organization", name: "Acme" }, { "@type": "Article", publisher: { "@type": "Organization", name: "Acme" } }])!;
    assert.equal(one.organizations.length, 2);
    assert.equal(one.distinctOrganizations, 1);
    const two = analyzeSchemas([{ "@type": "Organization", name: "Acme" }, { "@type": "LocalBusiness", name: "Acme Cafe" }])!;
    assert.equal(two.distinctOrganizations, 2);
  });
  it("tolerates cycles and deep nesting without hanging", () => {
    const a: Record<string, unknown> = { "@type": "Organization", name: "A" };
    a.publisher = a;
    assert.ok(analyzeSchemas([a]));
  });
});

describe("article authors", () => {
  it("reads an inline author, a plain-string author and an author referenced by @id", () => {
    const r = analyzeSchemas([
      { "@context": "https://schema.org", "@graph": [
        { "@type": "BlogPosting", headline: "One", author: { "@type": "Person", name: "Sara Khan", url: "https://a.test/sara", sameAs: ["https://x.com/sara"] } },
        { "@type": "Article", headline: "Two", author: "Ali Raza" },
        { "@type": "NewsArticle", headline: "Three", author: { "@id": "https://a.test/#ahmed" } },
        { "@type": "Person", "@id": "https://a.test/#ahmed", name: "Ahmed", sameAs: ["https://linkedin.com/in/ahmed"] },
      ] },
    ])!;
    assert.equal(r.articles.length, 3);
    assert.deepEqual(r.articles[0].authors, [{ name: "Sara Khan", url: "https://a.test/sara", sameAsCount: 1 }]);
    assert.deepEqual(r.articles[1].authors, [{ name: "Ali Raza", url: null, sameAsCount: 0 }]);
    assert.deepEqual(r.articles[2].authors, [{ name: "Ahmed", url: null, sameAsCount: 1 }]);
  });
  it("gives no articles for a page without article data", () => {
    assert.equal(analyzeSchemas([{ "@type": "Organization", name: "A" }])!.articles.length, 0);
  });
});

import { graphReferences } from "./schemaAnalysis";
describe("graphReferences (ZGI 3.5)", () => {
  const page = "https://site.com/post";
  it("resolves a publisher reference defined in another block", () => {
    const blocks = [
      { "@context": "https://schema.org", "@type": "Article", headline: "H", publisher: { "@id": "https://site.com/#org" } },
      { "@context": "https://schema.org", "@type": "Organization", "@id": "https://site.com/#org", name: "Site" },
    ];
    assert.deepEqual(graphReferences(blocks, page), { references: 1, unresolved: [] });
  });
  it("reports a same-site reference that nothing defines", () => {
    const blocks = [{ "@type": "Article", publisher: { "@id": "https://site.com" } }, { "@type": "Organization", "@id": "https://site.com/#org", name: "Site" }];
    assert.deepEqual(graphReferences(blocks, page), { references: 1, unresolved: ["https://site.com"] });
  });
  it("resolves inside @graph and ignores other hosts and fragment-only ids", () => {
    const blocks = [{ "@graph": [{ "@type": "WebPage", isPartOf: { "@id": "https://site.com/#website" }, about: { "@id": "https://www.wikidata.org/entity/Q1" }, author: { "@id": "#me" } }, { "@type": "WebSite", "@id": "https://site.com/#website", name: "S" }] }];
    assert.deepEqual(graphReferences(blocks, page), { references: 1, unresolved: [] });
  });
  it("is silent without a page URL", () => assert.deepEqual(graphReferences([{ "@type": "Article", publisher: { "@id": "https://site.com" } }], null), { references: 0, unresolved: [] }));
});

describe("analyzeSchemas: WebSite and BreadcrumbList (ZGI 3.7)", () => {
  it("reads WebSite name and url, and breadcrumb items inside a @graph", () => {
    const s = analyzeSchemas([{ "@context": "https://schema.org", "@graph": [
      { "@type": "WebSite", name: "Acme", url: "https://a.com" },
      { "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: "https://a.com" },
        { "@type": "ListItem", position: 2, item: { "@id": "https://a.com/x", name: "X" } },
        { "@type": "ListItem", name: "No position" },
      ] },
    ] }]);
    assert.deepEqual(s?.websites, [{ name: "Acme", url: "https://a.com" }]);
    assert.deepEqual(s?.breadcrumbs?.[0].items, [
      { position: "1", name: "Home", hasItem: true },
      { position: "2", name: "X", hasItem: true },
      { position: null, name: "No position", hasItem: false },
    ]);
  });
});
