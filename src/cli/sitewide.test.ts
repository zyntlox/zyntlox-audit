import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzePageHtml, auditPage, pageExtras, summarizeSite, PAGE_LEVEL_TEST } from "./sitewide";
import { crawlSite, makeCrawlSeed } from "../engine/siteCrawl";
import { renderPages } from "./cli";
import type { ForensicData } from "../engine/types";

const forensic: ForensicData = {
  server: { status: 200, tlsProtocol: "TLS 1.3", headers: {} },
  robots: { status: 200, rawText: "User-agent: *\nAllow: /\n", sitemapsFound: [] },
  llmsTxt: { status: 404, rawText: null },
  schemas: [],
};
const page = (title: string, body: string, lang = ' lang="en"') => `<!doctype html><html${lang}><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

describe("per-page audit", () => {
  it("each page is scored on its own content", () => {
    const good = auditPage(analyzePageHtml("https://a.test/good", page("Good", "<p>" + "word ".repeat(200) + "</p>")), {}, forensic, null)!;
    const bad = auditPage(analyzePageHtml("https://a.test/bad", page("Bad", "<p>x</p>", "")), {}, forensic, null)!;
    assert.ok(good && bad);
    assert.ok(bad.all.find((t) => t.testId === "GEO-611-HTML-LANG")!.state === "fail");
    assert.ok(good.all.find((t) => t.testId === "GEO-611-HTML-LANG")!.state === "pass");
  });
  it("summarises which page-level tests fail on how many pages, ignoring site-level tests", () => {
    const a = auditPage(analyzePageHtml("https://a.test/1", page("A", "<p>x</p>", "")), {}, forensic, null)!;
    const b = auditPage(analyzePageHtml("https://a.test/2", page("B", "<p>x</p>", "")), {}, forensic, null)!;
    const c = auditPage(analyzePageHtml("https://a.test/3", page("C", "<p>x</p>")), {}, forensic, null)!;
    const rows = summarizeSite([a, b, c].map((x) => ({ url: x.page.url, all: x.all })));
    const lang = rows.find((r) => r.testId === "GEO-611-HTML-LANG")!;
    assert.equal(lang.pagesFailed, 2);
    assert.equal(lang.pagesPassed, 1);
    assert.ok(rows.every((r) => PAGE_LEVEL_TEST.test(r.testId)));
  });
  it("the crawl hands every fetched HTML page to onPage, and a delay is honoured", async () => {
    const site: Record<string, string> = {
      "https://a.test/": page("Home", '<a href="/about">a</a><a href="/contact">c</a>'),
      "https://a.test/about": page("About", ""),
      "https://a.test/contact": page("Contact", "", ""),
    };
    const fetchImpl = (async (u: string) => (site[u] ? new Response(site[u], { status: 200, headers: { "content-type": "text/html" } }) : new Response("", { status: 404 }))) as unknown as typeof fetch;
    const seen: string[] = [];
    const crawl = await crawlSite(makeCrawlSeed(site["https://a.test/"], "https://a.test/"), { fetchImpl, allowUrl: async () => true, maxFetch: 10, concurrency: 2, delayMs: 1, onPage: ({ url }) => { seen.push(url); } });
    assert.deepEqual(seen.sort(), ["https://a.test/about", "https://a.test/contact"]);
    assert.equal(crawl.fetched, 2);
  });
  it("renderPages is empty for one page and lists issues and pages otherwise", () => {
    assert.equal(renderPages([], [], 1, false), "");
    const a = auditPage(analyzePageHtml("https://a.test/1", page("A", "<p>x</p>", "")), {}, forensic, null)!;
    const out = renderPages([a.page], summarizeSite([{ url: a.page.url, all: a.all }]), 2, false);
    assert.match(out, /ALL PAGES/);
    assert.match(out, /GEO-611-HTML-LANG/);
    assert.match(out, /https:\/\/a\.test\/1/);
  });
  it("retries a 429 with backoff and keeps the page; without retries it records 429", async () => {
    let calls = 0;
    const html = page("Slow", "");
    const mk = () => (async (u: string) => {
      if (u === "https://a.test/slow") { calls++; return calls < 3 ? new Response("", { status: 429, headers: { "retry-after": "0" } }) : new Response(html, { status: 200, headers: { "content-type": "text/html" } }); }
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const seed = makeCrawlSeed('<a href="/slow">s</a>', "https://a.test/");
    const withRetry = await crawlSite(seed, { fetchImpl: mk(), allowUrl: async () => true, maxFetch: 5, retries: 3, backoffBaseMs: 1 });
    assert.equal(withRetry.pages.find((p) => p.url === "https://a.test/slow")!.status, 200);
    calls = 0;
    const without = await crawlSite(seed, { fetchImpl: mk(), allowUrl: async () => true, maxFetch: 5 });
    assert.equal(without.pages.find((p) => p.url === "https://a.test/slow")!.status, 429);
  });
  it("maxDiscovered raises the number of URLs remembered", async () => {
    const links = Array.from({ length: 6000 }, (_, i) => `<a href="/x${i}">x</a>`).join("");
    const seed = makeCrawlSeed(links, "https://a.test/");
    const fetchImpl = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    const small = await crawlSite(seed, { fetchImpl, allowUrl: async () => true, maxFetch: 0 });
    const big = await crawlSite(seed, { fetchImpl, allowUrl: async () => true, maxFetch: 0, maxDiscovered: 10_000 });
    assert.equal(small.discovered, 5000);
    assert.equal(big.discovered, 6001);
  });
  it("per-page results keep only page-level tests and evidence only for warnings and failures", () => {
    const r = auditPage(analyzePageHtml("https://a.test/1", page("A", "<p>x</p>", "")), {}, forensic, null)!;
    assert.ok(r.all.every((t) => PAGE_LEVEL_TEST.test(t.testId)));
    assert.ok(r.all.filter((t) => t.state === "pass").every((t) => t.evidence === ""));
    assert.ok(r.all.filter((t) => t.state === "fail").every((t) => t.evidence.length > 0));
  });
});

describe("pageExtras", () => {
  it("never hands the whole crawl to a page (keeps big crawls linear)", () => {
    const fake = { startUrl: "https://a.test/", pages: [], fetched: 0, limit: 0, truncated: false, discovered: 0, discoveredKeys: [], discoveredUrls: [], testedAt: "" };
    const inputs = analyzePageHtml("https://a.test/1", page("A", ""));
    assert.equal(pageExtras(inputs, { crawl: fake }).crawl, null);
  });
});
