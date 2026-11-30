import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeSitemaps, checkXml, evenSample, isValidLastmod, parseSitemapXml } from "./sitemapAnalysis";

const urlset = (urls: string[], lastmod?: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
    .map((u) => `<url><loc>${u}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`)
    .join("")}</urlset>`;

describe("checkXml / parseSitemapXml", () => {
  it("accepts a well-formed urlset and extracts loc and lastmod", () => {
    const p = parseSitemapXml(urlset(["https://a.test/1", "https://a.test/2?x=1&amp;y=2"], "2026-11-08"));
    assert.equal(p.kind, "urlset");
    assert.deepEqual(p.xmlErrors, []);
    assert.deepEqual(p.urls.map((u) => u.loc), ["https://a.test/1", "https://a.test/2?x=1&y=2"]);
    assert.equal(p.urls[0].lastmod, "2026-11-08");
  });
  it("reads a sitemap index", () => {
    const p = parseSitemapXml(`<sitemapindex xmlns="x"><sitemap><loc>https://a.test/s1.xml</loc></sitemap><sitemap><loc>https://a.test/s2.xml</loc></sitemap></sitemapindex>`);
    assert.equal(p.kind, "index");
    assert.equal(p.children.length, 2);
  });
  it("flags the common real-world faults", () => {
    assert.match(checkXml(`<urlset><url><loc>https://a.test/?a=1&b=2</loc></url></urlset>`).errors[0], /Unescaped/);
    assert.match(checkXml(`<urlset><url><loc>x</loc></urlset>`).errors[0], /does not match/);
    assert.match(checkXml(`<urlset><url><loc>x</loc></url>`).errors.join(), /Unclosed/);
    assert.match(checkXml(`<html><body>Not found</body></html>`).errors.join() + parseSitemapXml("<html><body>x</body></html>").xmlErrors.join(), /neither <urlset> nor <sitemapindex>/);
    assert.ok(checkXml("").errors.length > 0);
  });
  it("ignores comments, CDATA and the XML declaration", () => {
    assert.deepEqual(checkXml(`<?xml version="1.0"?><!-- hi & bye --><urlset><url><loc><![CDATA[https://a.test/?a=1&b=2]]></loc></url></urlset>`).errors, []);
  });
});

describe("lastmod and sampling", () => {
  it("validates W3C Datetime", () => {
    for (const ok of ["2026", "2026-11", "2026-11-08", "2026-11-08T10:30:00+05:00", "2026-11-08T10:30:00Z", "2026-11-08T10:30:00.123Z"]) assert.ok(isValidLastmod(ok), ok);
    for (const bad of ["", "08/11/2026", "2026-13-01", "2026-11-31x", "yesterday", "2026-11-08 10:30", "2026-11-08T10:30:00"]) assert.ok(!isValidLastmod(bad), bad);
  });
  it("evenSample is deterministic and spans the list", () => {
    const items = Array.from({ length: 100 }, (_, i) => i);
    assert.deepEqual(evenSample(items, 5), [0, 20, 40, 60, 80]);
    assert.deepEqual(evenSample([1, 2], 5), [1, 2]);
  });
});

function fakeFetch(routes: Record<string, { status: number; body?: string; location?: string }>) {
  const calls: string[] = [];
  const f = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (!r) throw new Error("network down: " + url);
    return new Response(r.body ?? "", { status: r.status, headers: r.location ? { location: r.location } : {} });
  }) as typeof fetch;
  return { f, calls };
}
const allow = async () => true;

describe("analyzeSitemaps", () => {
  it("reads a declared sitemap, counts URLs and lastmod, and samples same-host URLs without following redirects", async () => {
    const urls = Array.from({ length: 30 }, (_, i) => `https://a.test/p${i}`);
    const { f, calls } = fakeFetch({
      "https://a.test/sitemap.xml": { status: 200, body: urlset([...urls, "https://other.test/x"], "2026-11-08") },
      ...Object.fromEntries(urls.map((u, i) => [u, i === 0 ? { status: 301, location: "https://a.test/new" } : i === 3 ? { status: 404 } : i === 6 ? { status: 503 } : { status: 200 }])),
    });
    const r = await analyzeSitemaps("https://a.test", ["https://a.test/sitemap.xml"], { fetchImpl: f, allowUrl: allow, now: () => new Date("2026-11-08T00:00:00Z") });
    assert.equal(r.source, "robots");
    assert.equal(r.httpStatus, 200);
    assert.equal(r.kind, "urlset");
    assert.equal(r.xmlValid, true);
    assert.equal(r.urlCount, 31);
    assert.equal(r.offHostUrls, 1);
    assert.equal(r.lastmodTotal, 31);
    assert.equal(r.lastmodInvalid, 0);
    assert.equal(r.sample.length, 10);
    assert.ok(r.sample.every((s) => s.url.startsWith("https://a.test/")));
    assert.ok(!calls.includes("https://other.test/x"), "off-host URLs are never requested");
    const first = r.sample.find((s) => s.url === "https://a.test/p0")!;
    assert.equal(first.status, "redirected");
    assert.equal(first.location, "https://a.test/new");
    assert.equal(r.sample.find((s) => s.url === "https://a.test/p3")!.status, "broken");
    assert.equal(r.sample.find((s) => s.url === "https://a.test/p6")!.status, "unclear"); // 503 proves nothing
  });

  it("tries /sitemap.xml when none is declared, and reports source 'default'", async () => {
    const { f } = fakeFetch({ "https://a.test/sitemap.xml": { status: 404 } });
    const r = await analyzeSitemaps("https://a.test", [], { fetchImpl: f, allowUrl: allow });
    assert.equal(r.source, "default");
    assert.equal(r.httpStatus, 404);
    assert.equal(r.sample.length, 0);
  });

  it("a network failure is status 0 (inconclusive), never a clean result", async () => {
    const { f } = fakeFetch({});
    const r = await analyzeSitemaps("https://a.test", ["https://a.test/s.xml"], { fetchImpl: f, allowUrl: allow });
    assert.equal(r.httpStatus, 0);
    assert.equal(r.xmlValid, null);
  });

  it("an HTML 'not found' page served with 200 is reported as an invalid sitemap", async () => {
    const { f } = fakeFetch({ "https://a.test/s.xml": { status: 200, body: "<html><body>Not found</body></html>" } });
    const r = await analyzeSitemaps("https://a.test", ["https://a.test/s.xml"], { fetchImpl: f, allowUrl: allow });
    assert.equal(r.kind, "unknown");
    assert.equal(r.xmlValid, false);
  });

  it("follows at most 3 children of an index and records unreadable ones", async () => {
    const kids = [1, 2, 3, 4, 5].map((i) => `https://a.test/s${i}.xml`);
    const { f, calls } = fakeFetch({
      "https://a.test/index.xml": { status: 200, body: `<sitemapindex>${kids.map((k) => `<sitemap><loc>${k}</loc></sitemap>`).join("")}</sitemapindex>` },
      [kids[0]]: { status: 200, body: urlset(["https://a.test/a"]) },
      [kids[1]]: { status: 500 },
      [kids[2]]: { status: 200, body: urlset(["https://a.test/b"]) },
      "https://a.test/a": { status: 200 },
      "https://a.test/b": { status: 200 },
    });
    const r = await analyzeSitemaps("https://a.test", ["https://a.test/index.xml"], { fetchImpl: f, allowUrl: allow });
    assert.equal(r.kind, "index");
    assert.equal(r.childSitemaps, 5);
    assert.equal(r.childrenRead, 2);
    assert.equal(r.childrenFailed, 1);
    assert.equal(r.urlCount, 2);
    assert.ok(!calls.includes(kids[3]));
  });

  it("never requests an address the allow hook refuses (a robots.txt-supplied internal sitemap URL)", async () => {
    const { f, calls } = fakeFetch({ "http://169.254.169.254/sitemap.xml": { status: 200, body: urlset(["https://a.test/x"]) } });
    const r = await analyzeSitemaps("https://a.test", ["http://169.254.169.254/sitemap.xml"], { fetchImpl: f, allowUrl: async (u) => !u.includes("169.254") });
    assert.equal(calls.length, 0);
    assert.equal(r.httpStatus, 0);
  });
});
