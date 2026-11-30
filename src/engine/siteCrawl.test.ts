import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildCrawlReport, classifyPageType, clampCrawlPages, crawlFacts, crawlSite, duplicateGroups, extractInternalLinks, makeCrawlSeed, shortUrl, variantKey } from "./siteCrawl";
import { scoreAudit, Observations } from "./zgiScoring";

const page = (links: string[], head = "", body = "x ".repeat(80)) =>
  `<html><head><title>T</title>${head}</head><body>${links.map((l) => `<a href="${l}">link text</a>`).join("")}<p>${body}</p></body></html>`;

const site = (routes: Record<string, { status?: number; html?: string; location?: string; type?: string; headers?: Record<string, string> }>) =>
  (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    const r = routes[u.pathname + u.search];
    if (!r) return new Response("nf", { status: 404, headers: { "content-type": "text/html" } });
    const headers: Record<string, string> = { "content-type": r.type ?? "text/html", ...(r.location ? { location: r.location } : {}), ...(r.headers ?? {}) };
    return new Response(r.html ?? "", { status: r.status ?? 200, headers });
  }) as unknown as typeof fetch;

const base = "https://a.test/";
const run = (routes: Parameters<typeof site>[0], html: string, extra = {}) =>
  crawlSite(makeCrawlSeed(html, base), { fetchImpl: site(routes), allowUrl: async () => true, ...extra });

describe("extractInternalLinks / variantKey / duplicateGroups", () => {
  it("does not treat the root URL with and without a slash as two spellings", () => {
    assert.deepEqual(duplicateGroups(["https://www.a.test", "https://www.a.test/", "https://www.a.test/#top"]), []);
    assert.equal(duplicateGroups(["https://a.test/x", "https://www.a.test/x"]).length, 1);
  });
  it("keeps same-site page links only, resolves relatives, drops fragments and files", () => {
    const html = page(["/a", "b#top", "https://www.a.test/c", "https://other.test/x", "mailto:x@y", "#top", "/logo.png", "javascript:void(0)", "/a"]);
    assert.deepEqual(extractInternalLinks(html, "https://a.test/dir/"), ["https://a.test/a", "https://a.test/dir/b", "https://www.a.test/c"]);
  });
  it("ignores links inside scripts and comments", () => {
    assert.deepEqual(extractInternalLinks(`<script>var x='<a href="/s">';</script><!-- <a href="/c"> --><a href="/real">r</a>`, base), ["https://a.test/real"]);
  });
  it("normalises www, slash, index.html and tracking parameters", () => {
    const k = variantKey("https://a.test/x");
    assert.equal(variantKey("https://www.a.test/x/"), k);
    assert.equal(variantKey("http://a.test/x/index.html"), k);
    assert.equal(variantKey("https://a.test/x?utm_source=n"), k);
    assert.notEqual(variantKey("https://a.test/x?id=2"), k);
    assert.notEqual(variantKey("https://a.test/y"), k);
  });
  it("groups only real variants", () => {
    const g = duplicateGroups(["https://a.test/x", "https://a.test/x/", "https://a.test/y", "https://a.test/x"]);
    assert.equal(g.length, 1);
    assert.deepEqual(g[0].urls, ["https://a.test/x", "https://a.test/x/"]);
  });
});

describe("crawlSite", () => {
  it("fetches linked pages and records status, redirect and canonical", async () => {
    const c = await run(
      {
        "/ok": { html: page([], '<link rel="canonical" href="https://a.test/ok">') },
        "/moved": { status: 301, location: "/ok" },
        "/gone": { status: 404 },
        "/other": { html: page([], '<link rel="canonical" href="https://elsewhere.test/o">') },
      },
      page(["/ok", "/moved", "/gone", "/other"])
    );
    const f = crawlFacts(c);
    assert.equal(c.fetched, 4);
    assert.equal(c.truncated, false);
    assert.deepEqual(f.broken.map((p) => p.url), ["https://a.test/gone"]);
    assert.deepEqual(f.redirecting.map((p) => [p.url, p.location]), [["https://a.test/moved", "https://a.test/ok"]]);
    assert.equal(f.canonical.self, 1);
    assert.equal(f.canonical.otherSite.length, 1);
    assert.equal(f.canonical.missing, 1 /* the start page has none */);
  });
  it("does not fetch the same URL twice and does not fetch the start page", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (u: string | URL | Request) => {
      seen.push(String(u));
      return new Response(page(["/a", "/"]), { status: 200, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
    await crawlSite(makeCrawlSeed(page(["/a", "/b"]), base), { fetchImpl, allowUrl: async () => true });
    assert.deepEqual(seen.sort(), ["https://a.test/a", "https://a.test/b"]);
  });
  it("stops at the page limit and says so", async () => {
    const links = Array.from({ length: 10 }, (_, i) => `/p${i}`);
    const routes = Object.fromEntries(links.map((l) => [l, { html: page([]) }]));
    const c = await run(routes, page(links), { maxFetch: 4 });
    assert.equal(c.fetched, 4);
    assert.equal(c.truncated, true);
  });
  it("stops at the time budget and says so", async () => {
    const slow = (async () => {
      await new Promise((r) => setTimeout(r, 30));
      return new Response(page([]), { status: 200, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
    const links = Array.from({ length: 30 }, (_, i) => `/p${i}`);
    const c = await crawlSite(makeCrawlSeed(page(links), base), { fetchImpl: slow, allowUrl: async () => true, timeBudgetMs: 60 });
    assert.equal(c.truncated, true);
    assert.ok(c.fetched < 30);
  });
  it("never fetches an address the safety check refuses", async () => {
    let calls = 0;
    const c = await crawlSite(makeCrawlSeed(page(["/a"]), base), { fetchImpl: (async () => { calls++; return new Response("x"); }) as unknown as typeof fetch, allowUrl: async () => false });
    assert.equal(calls, 0);
    assert.equal(c.pages[1].status, 0);
  });
  it("treats network errors as no answer, never as broken", async () => {
    const c = await crawlSite(makeCrawlSeed(page(["/a"]), base), { fetchImpl: (async () => { throw new Error("boom"); }) as unknown as typeof fetch, allowUrl: async () => true });
    const f = crawlFacts(c);
    assert.equal(f.broken.length, 0);
    assert.equal(f.unclear, 1);
  });
  it("treats 403 and 5xx as unclear, not broken", async () => {
    const f = crawlFacts(await run({ "/a": { status: 403 }, "/b": { status: 503 } }, page(["/a", "/b"])));
    assert.equal(f.broken.length, 0);
    assert.equal(f.unclear, 2);
  });
  it("reads noindex from the meta tag and the X-Robots-Tag header", async () => {
    const f = crawlFacts(await run({ "/m": { html: page([], '<meta name="robots" content="noindex,follow">') }, "/h": { html: page([]), headers: { "x-robots-tag": "noindex" } }, "/n": { html: page([]) } }, page(["/m", "/h", "/n"])));
    assert.deepEqual(f.noindexPages.map((p) => p.url).sort(), ["https://a.test/h", "https://a.test/m"]);
  });
  it("skips non-HTML responses without reading them as pages", async () => {
    const c = await run({ "/data": { html: "{}", type: "application/json" } }, page(["/data"]));
    assert.equal(c.pages[1].isHtml, false);
  });
  it("follows a same-site redirect target", async () => {
    const c = await run({ "/old": { status: 301, location: "/new" }, "/new": { html: page([]) } }, page(["/old"]));
    assert.ok(c.pages.some((p) => p.url === "https://a.test/new" && p.status === 200));
  });
});

// ---------------------------------------------------------------- scoring of the crawl tests

const obs = (o: Partial<Observations>): Observations => ({
  robots: {}, sitemapCount: null, firstSitemap: null, probes: null, tlsProtocol: null, servedOverHttp: false,
  hasOrganization: false, hasSameAs: false, hasFaq: false, statFigures: 0, llmsStatus: null, ...o,
});
const stateOf = (o: Observations, id: string) => scoreAudit(o).tests.find((t) => t.id === id)!;
const sitemapWith = (locs: string[]): Observations["sitemap"] => ({
  source: "robots", sitemapUrl: "https://a.test/sitemap.xml", httpStatus: 200, kind: "urlset", xmlValid: true, xmlErrors: [], truncated: false,
  urlCount: locs.length, childSitemaps: 0, childrenRead: 0, childrenFailed: 0, limitExceeded: false, lastmodTotal: 0, lastmodInvalid: 0,
  offHostUrls: 0, locs, sample: [], testedAt: "2026-01-01T00:00:00.000Z",
});

describe("crawl tests in the ZGI", () => {
  it("are never scored", () => {
    for (const t of scoreAudit(obs({})).tests.filter((x) => x.id.startsWith("GEO-80"))) {
      assert.equal(t.weight, 0);
      assert.equal(t.state, "not_tested");
    }
  });
  it("report broken links, redirects, duplicates and canonical differences", async () => {
    const crawl = await run(
      { "/gone": { status: 404 }, "/moved": { status: 301, location: "/ok" }, "/ok": { html: page([], '<link rel="canonical" href="https://a.test/elsewhere">') }, "/dup/": { html: page([]) } },
      page(["/gone", "/moved", "/ok", "/dup", "/dup/"])
    );
    const o = obs({ crawl });
    assert.equal(stateOf(o, "GEO-801-INTERNAL-LINKS").state, "fail");
    assert.equal(stateOf(o, "GEO-802-INTERNAL-REDIRECTS").state, "fail");
    assert.equal(stateOf(o, "GEO-803-CANONICAL-CONSISTENCY").state, "fail");
    assert.equal(stateOf(o, "GEO-804-DUPLICATE-URLS").state, "fail");
    assert.match(stateOf(o, "GEO-801-INTERNAL-LINKS").evidence, /a\.test\/gone/);
  });
  it("pass on a clean site", async () => {
    const crawl = await run({ "/a": { html: page([], '<link rel="canonical" href="https://a.test/a">') } }, page(["/a"], '<link rel="canonical" href="https://a.test/">'));
    const o = obs({ crawl });
    for (const id of ["GEO-801-INTERNAL-LINKS", "GEO-802-INTERNAL-REDIRECTS", "GEO-803-CANONICAL-CONSISTENCY", "GEO-804-DUPLICATE-URLS"]) assert.equal(stateOf(o, id).state, "pass", id);
  });
  it("find orphan sitemap pages only after a complete crawl", async () => {
    const complete = await run({ "/a": { html: page([]) } }, page(["/a"]));
    const o = obs({ crawl: complete, sitemap: sitemapWith(["https://a.test/a", "https://a.test/lost"]) });
    const t = stateOf(o, "GEO-805-ORPHAN-PAGES");
    assert.equal(t.state, "fail");
    assert.match(t.evidence, /1 of 2/);
    assert.match(t.evidence, /lost/);

    const partial = await run(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/p${i}`, { html: page([]) }])), page(Array.from({ length: 6 }, (_, i) => `/p${i}`)), { maxFetch: 2 });
    assert.equal(stateOf(obs({ crawl: partial, sitemap: sitemapWith(["https://a.test/lost"]) }), "GEO-805-ORPHAN-PAGES").state, "inconclusive");
  });
  it("does not call a page an orphan when pages show no text without scripts", async () => {
    const crawl = await run({ "/a": { html: "<html><body><div id=root></div></body></html>" } }, page(["/a"]));
    assert.equal(stateOf(obs({ crawl, sitemap: sitemapWith(["https://a.test/lost"]) }), "GEO-805-ORPHAN-PAGES").state, "inconclusive");
  });
  it("count a trailing-slash difference as the same page, not an orphan", async () => {
    const crawl = await run({ "/a": { html: page([]) } }, page(["/a"]));
    assert.equal(stateOf(obs({ crawl, sitemap: sitemapWith(["https://www.a.test/a/"]) }), "GEO-805-ORPHAN-PAGES").state, "pass");
  });
  it("are not applicable without a readable sitemap", async () => {
    const crawl = await run({}, page([]));
    assert.equal(stateOf(obs({ crawl, sitemap: null }), "GEO-805-ORPHAN-PAGES").state, "not_applicable");
    assert.equal(stateOf(obs({ crawl, sitemap: null }), "GEO-806-SITEMAP-INDEXABLE").state, "not_applicable");
  });
  it("flag noindex pages that the sitemap lists", async () => {
    const crawl = await run({ "/hidden": { html: page([], '<meta name="robots" content="noindex">') }, "/open": { html: page([]) } }, page(["/hidden", "/open"]));
    const t = stateOf(obs({ crawl, sitemap: sitemapWith(["https://a.test/hidden", "https://a.test/open"]) }), "GEO-806-SITEMAP-INDEXABLE");
    assert.equal(t.state, "fail");
    assert.match(t.evidence, /1 of 2/);
  });
  it("find duplicates between a link and the sitemap", async () => {
    const crawl = await run({ "/a": { html: page([]) } }, page(["/a"]));
    assert.equal(stateOf(obs({ crawl, sitemap: sitemapWith(["https://a.test/a/"]) }), "GEO-804-DUPLICATE-URLS").state, "fail");
  });
});

describe("crawl hygiene", () => {
  it("leaves out login, logout, cart, checkout and account links", () => {
    const html = `<a href="/ok">a</a><a href="/logout">x</a><a href="/account/login">x</a><a href="/cart">x</a><a href="/checkout">x</a><a href="/customer_authentication/redirect?locale=en">x</a><a href="/wp-login.php">x</a><a href="/blog/account-types">y</a>`;
    assert.deepEqual(extractInternalLinks(html, "https://a.test/").map((u) => new URL(u).pathname), ["/ok", "/blog/account-types"]);
  });
  it("shortens long URLs for display only", () => {
    assert.equal(shortUrl("https://a.test/x?y=1"), "https://a.test/x?y=1");
    const long = "https://shopify.com/1674/account?buyer_flags=" + "a".repeat(300);
    assert.equal(shortUrl(long), "https://shopify.com/1674/account?…");
  });
});

describe("page types, limits and the crawl report", () => {
  it("classifies page types from the URL path only", () => {
    const t = classifyPageType;
    assert.equal(t("https://a.test/"), "home");
    assert.equal(t("https://a.test/en/"), "home");
    assert.equal(t("https://a.test/blogs"), "blog");
    assert.equal(t("https://a.test/blog/my-post"), "blog");
    assert.equal(t("https://a.test/2024/05/post"), "blog");
    assert.equal(t("https://a.test/products/shirt"), "product");
    assert.equal(t("https://a.test/collections/all"), "collection");
    assert.equal(t("https://a.test/en/about-us"), "about");
    assert.equal(t("https://a.test/contact-us"), "contact");
    assert.equal(t("https://a.test/pricing"), "pricing");
    assert.equal(t("https://a.test/privacy-policy"), "legal");
    assert.equal(t("https://a.test/docs/getting-started"), "docs");
    assert.equal(t("https://a.test/services/web"), "service");
    assert.equal(t("https://a.test/automotive-saas-platform"), "other");
  });
  it("clamps the page limit: start page counts, default 24 fetches, at most 50 pages", () => {
    assert.equal(clampCrawlPages(undefined), 24);
    assert.equal(clampCrawlPages("abc"), 24);
    assert.equal(clampCrawlPages(25), 24);
    assert.equal(clampCrawlPages(10), 9);
    assert.equal(clampCrawlPages(500), 49);
    assert.equal(clampCrawlPages(1), 0);
    assert.equal(clampCrawlPages(-5), 0);
    assert.equal(clampCrawlPages("50"), 49);
  });
  it("tests only as many pages as asked for", async () => {
    const pages = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`/p${i}`, { html: page([]) }]));
    const c = await run(pages, page(Array.from({ length: 8 }, (_, i) => `/p${i}`)), { maxFetch: clampCrawlPages(4) });
    assert.equal(c.fetched, 3);
    assert.equal(c.truncated, true);
    const r = buildCrawlReport(c);
    assert.equal(r.limitPages, 4);
    assert.equal(r.summary.tested, 4);
    assert.equal(r.summary.discovered, 9);
    assert.equal(r.summary.notTested, 5);
  });
  it("builds one row per URL issue with type, status, test id and evidence", async () => {
    const c = await run(
      { "/blog/gone": { status: 404 }, "/products/moved": { status: 301, location: "/products/new" }, "/products/new": { html: page([], '<link rel="canonical" href="https://a.test/products/other">') }, "/busy": { status: 429 } },
      page(["/blog/gone", "/products/moved", "/products/new", "/busy"])
    );
    const r = buildCrawlReport(c);
    const by = (id: string) => r.rows.filter((x) => x.testId === id);
    assert.equal(by("GEO-801-INTERNAL-LINKS").length, 2); // the 404 and the 429 (reported as no usable answer)
    const gone = r.rows.find((x) => x.url.endsWith("/blog/gone"))!;
    assert.equal(gone.pageType, "blog");
    assert.equal(gone.status, 404);
    assert.match(gone.evidence, /HTTP 404/);
    const mv = by("GEO-802-INTERNAL-REDIRECTS")[0];
    assert.equal(mv.pageType, "product");
    assert.match(mv.evidence, /301 -> https:\/\/a\.test\/products\/new/);
    assert.equal(by("GEO-803-CANONICAL-CONSISTENCY").some((x) => x.issue === "Canonical names a different page"), true);
    assert.equal(r.summary.notFound, 1);
    assert.equal(r.summary.unclear, 1);
    assert.equal(r.summary.redirected, 1);
    assert.equal(r.byType.find((t) => t.type === "product")!.tested, 2);
    const busy = r.rows.find((x) => x.url.endsWith("/busy"))!;
    assert.match(busy.issue, /not counted as broken/);
  });
  it("fetches a few links to a different host spelling first, so redirects are seen within the limit", async () => {
    const order: string[] = [];
    const fetchImpl = (async (u: string) => {
      order.push(u);
      return new Response(u.startsWith("https://www.") ? "" : page([]), { status: u.startsWith("https://www.") ? 301 : 200, headers: u.startsWith("https://www.") ? { location: u.replace("https://www.", "https://") } : { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
    const seed = makeCrawlSeed(page(["/a", "/b", "/c", "https://www.a.test/x"]), "https://a.test/");
    const c = await crawlSite(seed, { fetchImpl, allowUrl: async () => true, maxFetch: 2 });
    assert.equal(order[0], "https://www.a.test/x");
    assert.equal(crawlFacts(c).redirecting.length, 1);
  });
});
