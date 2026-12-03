import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Observations, scoreAudit, ZGI_VERSION } from "./zgiScoring";
import { CATEGORIES, TEST_CATALOG } from "./zgiTests";
import { CRAWLER_REGISTRY, crawlerByToken } from "./crawlerRegistry";
import type { CrawlerProbe } from "./types";
import type { SitemapAnalysis } from "./sitemapAnalysis";
import type { HttpAnalysis } from "./httpAnalysis";
import { analyzePageWeight } from "./pageWeight";
import type { ContentAccess } from "./contentAccess";
import type { PageStructure } from "./pageStructure";
import type { SchemaAnalysis } from "./schemaAnalysis";

const allowAll = () => Object.fromEntries(CRAWLER_REGISTRY.map((c) => [c.token, { state: "allowed" as const, evidence: "Allow: / (line 2)" }]));

const probe = (token: string, status: CrawlerProbe["status"], over: Partial<CrawlerProbe> = {}): CrawlerProbe => ({
  crawlerId: token.toLowerCase(), provider: "x", name: token, token, requestedUrl: "https://x.test/", userAgent: "ua", userAgentSource: "pattern",
  robots: { state: "allowed", evidence: "" }, httpStatus: status === "Accessible" ? 200 : 403, responseMs: 5, redirects: [], finalUrl: null,
  controlStatus: 200, cdnHints: [], status, evidence: "", testedAt: "2026-11-07T00:00:00Z", ...over,
});
const scoredBotTokens = TEST_CATALOG.filter((t) => t.token && t.weight > 0).map((t) => t.token!);
const goodProbes = () => scoredBotTokens.map((t) => probe(t, "Accessible"));

const goodSitemap = (over: Partial<SitemapAnalysis> = {}): SitemapAnalysis => ({
  source: "robots", sitemapUrl: "https://x.test/s.xml", httpStatus: 200, kind: "urlset", xmlValid: true, xmlErrors: [], truncated: false,
  urlCount: 20, childSitemaps: 0, childrenRead: 0, childrenFailed: 0, limitExceeded: false, lastmodTotal: 20, lastmodInvalid: 0, offHostUrls: 0,
  sample: Array.from({ length: 10 }, (_, i) => ({ url: `https://x.test/p${i}`, status: "ok" as const, httpStatus: 200, location: null, testedAt: "2026-11-08T00:00:00Z" })),
  testedAt: "2026-11-08T00:00:00Z", ...over,
});

const goodHttp = (over: Partial<HttpAnalysis> = {}): HttpAnalysis => ({
  testedAt: "2026-11-08T00:00:00Z", startUrl: "https://x.test/", chain: [{ url: "https://x.test/", status: 200, location: null, ms: 120 }], chainOutcome: "ok",
  redirectCount: 0, finalUrl: "https://x.test/", finalStatus: 200, contentType: "text/html; charset=utf-8", contentEncoding: "br", contentLength: 40000,
  cacheControl: "max-age=60", etag: null, lastModified: null, xRobotsTag: null, server: "nginx", latencySamplesMs: [120, 110, 130],
  httpProbe: { reached: true, firstStatus: 301, firstLocation: "https://x.test/", reachedHttps: true, finalStatus: 200 },
  cert: { authorized: true, authorizationError: null, validTo: "2027-01-01T00:00:00.000Z", daysLeft: 54, issuer: "Test CA" },
  notFoundProbe: { url: "https://x.test/zyntlox-404-probe-7f3a9c/", outcome: "ok", status: 404, location: null }, ...over,
});

const goodStructure = (over: Partial<PageStructure> = {}): PageStructure => ({
  title: "Acme: widgets", metaDescription: "We make widgets.", lang: "en", ogSiteName: "Acme", ogTitle: "Acme", metaRobots: null,
  canonical: { href: "https://x.test/", resolved: "https://x.test/", sameAsPage: true, sameHost: true },
  h1Count: 1, h1Text: ["Acme widgets"], headingCount: 5, emptyHeadings: 0, headingSkips: 0,
  images: { total: 4, withAltAttribute: 4, emptyAlt: 1 }, semantic: { main: true, article: false, nav: true, header: true, footer: true, section: true },
  links: { total: 30, internal: 25, external: 5, genericText: 0, emptyText: 0 }, aboutLink: "https://x.test/about", contactLink: "https://x.test/contact",
  readableChars: 6000, wordCount: 1000,
  textBlocks: { sectionCount: 6, longest: [{ words: 180, heading: "About" }] },
  afterH1: { found: true, words: 40, text: "Acme makes widgets for people who need good widgets." }, ...over,
});
const goodSchema = (over: Partial<SchemaAnalysis> = {}): SchemaAnalysis => ({
  blocks: 2, invalidBlocks: 0, types: [{ type: "Organization", count: 1 }, { type: "WebSite", count: 1 }],
  organizations: [{ name: "Acme", url: "https://x.test/", logo: "https://x.test/logo.png", id: "https://x.test/#org", sameAsCount: 3 }],
  hasWebSite: true, articles: [], distinctOrganizations: 1, ...over,
});

const perfect = (): Observations => ({
  robots: allowAll(), sitemapCount: 1, firstSitemap: "https://x.test/s.xml", probes: goodProbes(), tlsProtocol: "TLS 1.3", servedOverHttp: false,
  hasOrganization: true, hasSameAs: true, hasFaq: true, statFigures: 9, llmsStatus: 200, sitemap: goodSitemap(), http: goodHttp(), structure: goodStructure(), schema: goodSchema(),
});

describe("catalog integrity", () => {
  it("category weights sum to 100", () => assert.equal(CATEGORIES.reduce((s, c) => s + c.weight, 0), 100));
  it("test ids are unique, stable-formatted, and fully defined", () => {
    assert.equal(new Set(TEST_CATALOG.map((t) => t.id)).size, TEST_CATALOG.length);
    for (const t of TEST_CATALOG) {
      assert.match(t.id, /^GEO-\d{3}-[A-Z0-9-]+$/);
      for (const f of [t.description, t.expected, t.passCondition, t.failCondition, t.applicability, t.evidence, t.failureText]) assert.ok(f.length > 10, t.id);
      assert.ok(CATEGORIES.some((c) => c.key === t.category));
      assert.equal(t.weight === 0, t.severity === "Informational", `${t.id}: weight 0 iff Informational`);
    }
  });
});

describe("scoreAudit", () => {
  it("is versioned and a perfect site scores exactly 100 with full coverage", () => {
    const r = scoreAudit(perfect());
    assert.equal(r.formulaVersion, ZGI_VERSION);
    assert.equal(r.score, 100);
    assert.equal(r.coverage.percent, 100);
    assert.equal(r.complete, true);
  });

  it("test points add up to the score (no hidden component)", () => {
    for (const o of [perfect(), { ...perfect(), hasOrganization: false, statFigures: 2 }, { ...perfect(), llmsStatus: 404, probes: null }]) {
      const r = scoreAudit(o);
      assert.ok(Math.abs(r.tests.reduce((s, t) => s + t.points, 0) - r.score) <= 0.5);
      assert.ok(Math.abs(r.tests.reduce((s, t) => s + t.maxPoints, 0) - 100) < 1e-9);
    }
  });

  it("training bots and the control token are reported but never move the score", () => {
    const o = perfect();
    for (const t of ["GPTBot", "ClaudeBot", "Google-Extended"]) o.robots[t] = { state: "blocked", evidence: "Disallow: /" };
    const r = scoreAudit(o);
    assert.equal(r.score, 100);
    assert.equal(r.tests.find((t) => t.id === "GEO-101-GPTBOT")!.state, "fail");
  });

  it("blocking Googlebot costs the most of any single bot", () => {
    const cost = (token: string) => {
      const o = perfect();
      o.robots[token] = { state: "blocked", evidence: "Disallow: /" };
      return 100 - scoreAudit(o).score;
    };
    assert.ok(cost("Googlebot") > cost("OAI-SearchBot"));
    assert.ok(cost("OAI-SearchBot") > cost("ChatGPT-User"));
    // ChatGPT-User is informational since v2.8: OpenAI says robots.txt may not apply to user-initiated fetches.
    assert.equal(cost("ChatGPT-User"), 0);
  });

  it("sameAs is not applicable without an Organization entity (no double penalty), and leaves the denominator", () => {
    const r = scoreAudit({ ...perfect(), hasOrganization: false, hasSameAs: false });
    const sameAs = r.tests.find((t) => t.id === "GEO-302-SAMEAS")!;
    assert.equal(sameAs.state, "not_applicable");
    assert.equal(sameAs.maxPoints, 0);
    assert.equal(r.coverage.notApplicable, 1);
    // with an Organization but no sameAs, it does count
    const r2 = scoreAudit({ ...perfect(), hasSameAs: false });
    assert.equal(r2.tests.find((t) => t.id === "GEO-302-SAMEAS")!.state, "fail");
  });

  it("untested and inconclusive checks are not treated as passed, and lower coverage", () => {
    const r = scoreAudit({ ...perfect(), probes: null, tlsProtocol: null });
    assert.equal(r.tests.find((t) => t.id === "GEO-120-SIMULATED-ACCESS")!.state, "not_tested");
    assert.equal(r.tests.find((t) => t.id === "GEO-501-TLS")!.state, "inconclusive");
    assert.equal(r.complete, false);
    assert.equal(r.coverage.notTested, 1);
    assert.equal(r.coverage.inconclusive, 1);
    assert.ok(r.coverage.percent < 100);
    assert.equal(r.tests.find((t) => t.id === "GEO-120-SIMULATED-ACCESS")!.points, 0);
  });

  it("a crawler blocked by robots.txt is not penalised a second time by the simulated-access test", () => {
    const o = perfect();
    o.robots["OAI-SearchBot"] = { state: "blocked", evidence: "Disallow: /" };
    o.probes = scoredBotTokens.map((t) =>
      t === "OAI-SearchBot" ? probe(t, "Blocked by server/CDN", { robots: { state: "blocked", evidence: "Disallow: /" } }) : probe(t, "Accessible")
    );
    const sim = scoreAudit(o).tests.find((t) => t.id === "GEO-120-SIMULATED-ACCESS")!;
    assert.equal(sim.state, "pass");
    assert.equal(sim.credit, 1);
  });

  it("a CDN refusing a search crawler lowers credit in proportion, with the evidence", () => {
    const o = perfect();
    o.probes = scoredBotTokens.map((t, i) => (i === 0 ? probe(t, "Blocked by server/CDN") : probe(t, "Accessible")));
    const sim = scoreAudit(o).tests.find((t) => t.id === "GEO-120-SIMULATED-ACCESS")!;
    assert.equal(sim.state, "warn");
    assert.equal(sim.credit, 1 - 1 / scoredBotTokens.length);
    assert.match(sim.evidence, /refused while a browser was served/);
  });

  it("an HTTP error that is not crawler-specific is excluded, not counted as a block", () => {
    const o = perfect();
    o.probes = scoredBotTokens.map((t, i) => (i === 0 ? probe(t, "HTTP error", { httpStatus: 500 }) : probe(t, "Accessible")));
    const sim = scoreAudit(o).tests.find((t) => t.id === "GEO-120-SIMULATED-ACCESS")!;
    assert.equal(sim.state, "pass");
    assert.match(sim.evidence, /Not counted/);
  });

  it("citability credit is linear: 1 figure = 0.2, 5+ = 1", () => {
    const credit = (n: number) => scoreAudit({ ...perfect(), statFigures: n }).tests.find((t) => t.id === "GEO-401-STAT-DENSITY")!.credit;
    assert.equal(credit(0), 0);
    assert.equal(credit(1), 0.2);
    assert.equal(credit(50), 1);
  });

  it("plain HTTP fails TLS; an old protocol earns half credit", () => {
    const tls = (o: Partial<Observations>) => scoreAudit({ ...perfect(), ...o }).tests.find((t) => t.id === "GEO-501-TLS")!;
    assert.equal(tls({ servedOverHttp: true, tlsProtocol: null }).state, "fail");
    assert.equal(tls({ tlsProtocol: "TLS 1.0" }).credit, 0.5);
  });

  it("is reproducible: the same observations give identical output", () => {
    assert.deepEqual(scoreAudit(perfect()), scoreAudit(perfect()));
  });
});

describe("sitemap tests (GEO-203/204/205)", () => {
  const t = (o: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...o }).tests.find((x) => x.id === id)!;
  const bad = (n: number, status: "redirected" | "broken" | "unclear") =>
    goodSitemap().sample.map((s, i) => (i < n ? { ...s, status, httpStatus: status === "redirected" ? 301 : status === "broken" ? 404 : 403 } : s));

  it("a healthy sitemap passes all three", () => {
    for (const id of ["GEO-203-SITEMAP-VALID", "GEO-204-SITEMAP-URLS", "GEO-205-SITEMAP-LASTMOD"]) assert.equal(t({}, id).state, "pass", id);
  });
  it("not run -> not tested (never a pass)", () => {
    for (const id of ["GEO-203-SITEMAP-VALID", "GEO-204-SITEMAP-URLS", "GEO-205-SITEMAP-LASTMOD"]) assert.equal(t({ sitemap: null }, id).state, "not_tested", id);
  });
  it("no sitemap declared and none at /sitemap.xml: not applicable here (GEO-202 counts the absence once)", () => {
    const o = { sitemap: goodSitemap({ source: "default", httpStatus: 404, kind: null, xmlValid: null, urlCount: 0, sample: [] }) };
    assert.equal(t(o, "GEO-203-SITEMAP-VALID").state, "not_applicable");
    assert.equal(t(o, "GEO-204-SITEMAP-URLS").state, "not_applicable");
  });
  it("a DECLARED sitemap that 404s fails; a network failure is inconclusive", () => {
    assert.equal(t({ sitemap: goodSitemap({ httpStatus: 404, kind: null, xmlValid: null, urlCount: 0, sample: [] }) }, "GEO-203-SITEMAP-VALID").state, "fail");
    assert.equal(t({ sitemap: goodSitemap({ httpStatus: 0, kind: null, xmlValid: null, urlCount: 0, sample: [] }) }, "GEO-203-SITEMAP-VALID").state, "inconclusive");
  });
  it("a sitemap index whose children all failed to fetch is inconclusive, not a fail", () => {
    const r = t({ sitemap: goodSitemap({ kind: "index", urlCount: 0, childSitemaps: 3, childrenRead: 0, childrenFailed: 3, sample: [] }) }, "GEO-203-SITEMAP-VALID");
    assert.equal(r.state, "inconclusive");
    assert.equal(r.credit, null);
  });
  it("malformed XML fails with the first problem as evidence", () => {
    const r = t({ sitemap: goodSitemap({ xmlValid: false, xmlErrors: ["Unescaped '&' in text (use &amp;)"] }) }, "GEO-203-SITEMAP-VALID");
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /Unescaped/);
  });
  it("URL health credit is the share of decisive answers that are OK; unclear answers are not counted as broken", () => {
    const r = t({ sitemap: goodSitemap({ sample: bad(4, "redirected") }) }, "GEO-204-SITEMAP-URLS");
    assert.equal(r.state, "warn");
    assert.equal(r.credit, 0.6);
    const u = t({ sitemap: goodSitemap({ sample: bad(10, "unclear") }) }, "GEO-204-SITEMAP-URLS");
    assert.equal(u.state, "inconclusive");
    const half = t({ sitemap: goodSitemap({ sample: bad(5, "unclear") }) }, "GEO-204-SITEMAP-URLS");
    assert.equal(half.state, "pass"); // the 5 decisive ones are all OK
    assert.equal(t({ sitemap: goodSitemap({ sample: bad(10, "broken") }) }, "GEO-204-SITEMAP-URLS").state, "fail");
  });
  it("lastmod is optional: absent -> not applicable; invalid values reduce credit", () => {
    assert.equal(t({ sitemap: goodSitemap({ lastmodTotal: 0 }) }, "GEO-205-SITEMAP-LASTMOD").state, "not_applicable");
    const r = t({ sitemap: goodSitemap({ lastmodInvalid: 5 }) }, "GEO-205-SITEMAP-LASTMOD");
    assert.equal(r.state, "warn");
    assert.equal(r.credit, 0.75);
  });
});

describe("HTTP and server tests (GEO-502 to 508)", () => {
  const t = (http: HttpAnalysis | null, id: string, extra: Partial<Observations> = {}) => scoreAudit({ ...perfect(), http, ...extra }).tests.find((x) => x.id === id)!;
  const ids = ["GEO-502-TLS-CERT", "GEO-503-HTTPS-REDIRECT", "GEO-504-REDIRECT-CHAIN", "GEO-505-PAGE-RESPONSE", "GEO-506-RESPONSE-TIME", "GEO-507-COMPRESSION", "GEO-508-CACHE-HEADERS"];

  it("a healthy site passes all seven; not run -> not tested", () => {
    for (const id of ids) assert.equal(t(goodHttp(), id).state, "pass", id);
    for (const id of ids) assert.equal(t(null, id).state, "not_tested", id);
  });
  it("response time, compression and cache headers are informational: they can warn or fail but never cost points", () => {
    const slow = t(goodHttp({ latencySamplesMs: [3000, 3100, 2900] }), "GEO-506-RESPONSE-TIME");
    assert.equal(slow.state, "fail");
    assert.equal(slow.maxPoints, 0);
    assert.equal(t(goodHttp({ contentEncoding: null }), "GEO-507-COMPRESSION").state, "fail");
    assert.equal(t(goodHttp({ cacheControl: null }), "GEO-508-CACHE-HEADERS").state, "fail");
    const bad = scoreAudit({ ...perfect(), http: goodHttp({ latencySamplesMs: [3000], contentEncoding: null, cacheControl: null }) });
    assert.equal(bad.score, 100);
  });
  it("certificate: untrusted or expired fails, soon-to-expire warns, unreadable is inconclusive", () => {
    const cert = (c: Partial<NonNullable<HttpAnalysis["cert"]>> | null) => t(goodHttp({ cert: c === null ? null : { ...goodHttp().cert!, ...c } }), "GEO-502-TLS-CERT");
    assert.equal(cert({ authorized: false, authorizationError: "CERT_HAS_EXPIRED" }).state, "fail");
    assert.equal(cert({ daysLeft: -3 }).state, "fail");
    assert.equal(cert({ daysLeft: 5 }).state, "warn");
    assert.equal(cert(null).state, "inconclusive");
  });
  it("HTTPS redirect: 301/308 pass, temporary warns, plain 200 fails, closed port 80 is not penalised", () => {
    const p = (o: Partial<NonNullable<HttpAnalysis["httpProbe"]>>) => t(goodHttp({ httpProbe: { ...goodHttp().httpProbe!, ...o } }), "GEO-503-HTTPS-REDIRECT");
    assert.equal(p({}).state, "pass");
    assert.equal(p({ firstStatus: 302 }).state, "warn");
    assert.equal(p({ reachedHttps: false, firstStatus: 200, firstLocation: null, finalStatus: 200 }).state, "fail");
    assert.equal(p({ reached: false }).state, "not_applicable");
    assert.equal(p({ reachedHttps: false, firstStatus: 403, firstLocation: null, finalStatus: 403 }).state, "inconclusive");
  });
  it("redirect chain: 0-1 pass, 2 warn, 3+ fail, loop fails, timeout is inconclusive", () => {
    const c = (o: Partial<HttpAnalysis>) => t(goodHttp(o), "GEO-504-REDIRECT-CHAIN").state;
    assert.equal(c({ redirectCount: 1 }), "pass");
    assert.equal(c({ redirectCount: 2 }), "warn");
    assert.equal(c({ redirectCount: 3 }), "fail");
    assert.equal(c({ chainOutcome: "loop" }), "fail");
    assert.equal(c({ chainOutcome: "timeout" }), "inconclusive");
  });
  it("page response: 403/429 are inconclusive (not proof the site is down), 404/500 fail, non-HTML warns", () => {
    const r = (o: Partial<HttpAnalysis>) => t(goodHttp(o), "GEO-505-PAGE-RESPONSE").state;
    assert.equal(r({ finalStatus: 403 }), "inconclusive");
    assert.equal(r({ finalStatus: 429 }), "inconclusive");
    assert.equal(r({ finalStatus: 404 }), "fail");
    assert.equal(r({ finalStatus: 500 }), "fail");
    assert.equal(r({ contentType: "application/json" }), "warn");
  });
  it("a page served over plain HTTP: the certificate test does not apply", () => {
    assert.equal(t(goodHttp({ finalUrl: "http://x.test/" }), "GEO-502-TLS-CERT", { servedOverHttp: true }).state, "not_applicable");
  });
});

describe("page weight (GEO-601) is informational", () => {
  const html = `<html><head><script>${"x".repeat(4000)}</script></head><body><p>${"word ".repeat(100)}</p></body></html>`;
  const find = (r: ReturnType<typeof scoreAudit>) => r.tests.find((x) => x.id === "GEO-601-PAGE-WEIGHT")!;
  it("shows an estimate with the text share, and never changes the score", () => {
    const withW = scoreAudit({ ...perfect(), pageWeight: analyzePageWeight(html, "served") });
    const without = scoreAudit({ ...perfect(), pageWeight: null });
    assert.equal(find(withW).state, "pass");
    assert.match(find(withW).evidence, /served HTML ≈ [\d,k]+ tokens \(estimate\); readable text ≈ [\d,k]+ tokens, \d+% of the HTML/);
    assert.equal(find(withW).maxPoints, 0);
    assert.equal(find(without).state, "not_tested");
    assert.equal(withW.score, without.score);
    assert.equal(withW.coverage.percent, without.coverage.percent);
  });
});

describe("content in the server's HTML (GEO-602) is informational", () => {
  const ca = (o: Partial<ContentAccess> = {}): ContentAccess => ({ servedTextChars: 5000, renderedTextChars: 5200, servedShare: 0.96, shellMarker: null, noscriptChars: 0, ...o });
  const t = (c: ContentAccess | null) => scoreAudit({ ...perfect(), contentAccess: c }).tests.find((x) => x.id === "GEO-602-INITIAL-HTML")!;
  it("passes when most text is served; warns or fails as more is added by scripts", () => {
    assert.equal(t(ca()).state, "pass");
    assert.equal(t(ca({ servedShare: 0.3, servedTextChars: 1500 })).state, "warn");
    assert.equal(t(ca({ servedShare: 0.02, servedTextChars: 100, shellMarker: "an empty app container" })).state, "fail");
  });
  it("without a rendering to compare, a small or shell-like page is inconclusive, never a failure", () => {
    assert.equal(t(ca({ renderedTextChars: null, servedShare: null, servedTextChars: 60 })).state, "inconclusive");
    assert.equal(t(ca({ renderedTextChars: null, servedShare: null, servedTextChars: 4000, shellMarker: "an empty app container" })).state, "inconclusive");
    assert.equal(t(ca({ renderedTextChars: null, servedShare: null, servedTextChars: 4000 })).state, "pass");
  });
  it("not measured -> not tested; it never changes the score", () => {
    assert.equal(t(null).state, "not_tested");
    assert.equal(t(null).maxPoints, 0);
    assert.equal(scoreAudit({ ...perfect(), contentAccess: ca({ servedShare: 0.01, servedTextChars: 10 }) }).score, 100);
  });
});

describe("structure, schema and entity tests (GEO-304..308, 604, 605, 702..711)", () => {
  const run = (o: Partial<Observations>) => scoreAudit({ ...perfect(), ...o });
  const t = (o: Partial<Observations>, id: string) => run(o).tests.find((x) => x.id === id)!;
  const NEW = ["GEO-304-JSONLD-VALID", "GEO-305-ORG-PROPERTIES", "GEO-306-ENTITY-ID", "GEO-307-ENTITY-CONSISTENCY", "GEO-308-SCHEMA-TYPES", "GEO-604-CANONICAL", "GEO-605-NOINDEX", "GEO-702-TITLE", "GEO-703-META-DESC", "GEO-704-H1", "GEO-705-HEADINGS", "GEO-706-IMAGE-ALT", "GEO-707-SEMANTIC-HTML", "GEO-708-LINK-TEXT", "GEO-709-CONTENT-LENGTH", "GEO-710-ABOUT-CONTACT", "GEO-711-BRAND-CONSISTENCY"];

  it("a well-built page passes every one", () => {
    for (const id of NEW) assert.equal(t({}, id).state, "pass", id);
  });
  it("not measured -> not tested (never a pass)", () => {
    for (const id of NEW) assert.equal(t({ structure: null, schema: null }, id).state, "not_tested", id);
  });
  it("informational tests never cost points, however bad the page", () => {
    const worst = run({
      structure: goodStructure({ headingCount: 0, images: { total: 3, withAltAttribute: 0, emptyAlt: 0 }, semantic: { main: false, article: false, nav: false, header: false, footer: false, section: false }, links: { total: 9, internal: 9, external: 0, genericText: 5, emptyText: 2 }, wordCount: 20, aboutLink: null, contactLink: null, ogSiteName: null, title: "Other", h1Text: ["Other"] }),
      schema: goodSchema({ organizations: [{ name: "Acme", url: null, logo: null, id: null, sameAsCount: 0 }, { name: "Beta", url: null, logo: null, id: null, sameAsCount: 0 }], distinctOrganizations: 2 }),
    });
    for (const id of ["GEO-306-ENTITY-ID", "GEO-307-ENTITY-CONSISTENCY", "GEO-705-HEADINGS", "GEO-706-IMAGE-ALT", "GEO-707-SEMANTIC-HTML", "GEO-708-LINK-TEXT", "GEO-709-CONTENT-LENGTH", "GEO-710-ABOUT-CONTACT", "GEO-711-BRAND-CONSISTENCY"]) {
      const r = worst.tests.find((x) => x.id === id)!;
      assert.equal(r.maxPoints, 0, id);
      assert.equal(r.state, "fail", id);
    }
  });
  it("JSON-LD: invalid blocks reduce credit; none at all is not applicable (GEO-301 counts it)", () => {
    assert.equal(t({ schema: goodSchema({ invalidBlocks: 1 }) }, "GEO-304-JSONLD-VALID").credit, 0.5);
    assert.equal(t({ schema: goodSchema({ invalidBlocks: 2 }) }, "GEO-304-JSONLD-VALID").state, "fail");
    assert.equal(t({ schema: goodSchema({ blocks: 0, types: [], organizations: [], distinctOrganizations: 0 }) }, "GEO-304-JSONLD-VALID").state, "not_applicable");
    assert.equal(t({ schema: goodSchema({ blocks: 0, types: [], organizations: [], distinctOrganizations: 0 }) }, "GEO-305-ORG-PROPERTIES").state, "not_applicable");
  });
  it("Organization properties: credit is the share of name/url/logo present", () => {
    const r = t({ schema: goodSchema({ organizations: [{ name: "Acme", url: "https://x.test/", logo: null, id: null, sameAsCount: 0 }] }) }, "GEO-305-ORG-PROPERTIES");
    assert.equal(r.state, "warn");
    assert.ok(Math.abs(r.credit! - 2 / 3) < 1e-9);
    assert.match(r.evidence, /missing: logo/);
  });
  it("canonical: self passes, missing/different-page is partial, another site fails", () => {
    const c = (canonical: PageStructure["canonical"]) => t({ structure: goodStructure({ canonical }) }, "GEO-604-CANONICAL");
    assert.equal(c(null).credit, 0.5);
    assert.equal(c({ href: "/other", resolved: "https://x.test/other", sameAsPage: false, sameHost: true }).state, "warn");
    assert.equal(c({ href: "https://y.test/", resolved: "https://y.test/", sameAsPage: false, sameHost: false }).state, "fail");
  });
  it("noindex: found in the meta tag or the header fails; the evidence says when the header was not measured", () => {
    assert.equal(t({ structure: goodStructure({ metaRobots: "noindex, follow" }) }, "GEO-605-NOINDEX").state, "fail");
    assert.equal(t({ http: goodHttp({ xRobotsTag: "googlebot: noindex" }) }, "GEO-605-NOINDEX").state, "fail");
    assert.equal(t({ structure: goodStructure({ metaRobots: "index, follow" }) }, "GEO-605-NOINDEX").state, "pass");
    assert.match(t({ http: null }, "GEO-605-NOINDEX").evidence, /not measured/);
    assert.ok(t({}, "GEO-605-NOINDEX").maxPoints > 0); // weight 3: the heaviest of the new scored tests
  });
  it("title, description and H1", () => {
    assert.equal(t({ structure: goodStructure({ title: null }) }, "GEO-702-TITLE").state, "fail");
    assert.equal(t({ structure: goodStructure({ metaDescription: null }) }, "GEO-703-META-DESC").state, "fail");
    assert.equal(t({ structure: goodStructure({ h1Count: 0, h1Text: [] }) }, "GEO-704-H1").state, "fail");
    const emptyH1 = t({ structure: goodStructure({ h1Count: 0, h1Text: [], emptyH1Count: 1 }) }, "GEO-704-H1");
    assert.equal(emptyH1.state, "fail");
    assert.match(emptyH1.evidence, /empty/);
    assert.equal(t({ structure: goodStructure({ h1Count: 3 }) }, "GEO-704-H1").credit, 0.5);
  });
  it("brand consistency is not applicable without an Organization name", () => {
    assert.equal(t({ schema: goodSchema({ organizations: [] }) }, "GEO-711-BRAND-CONSISTENCY").state, "not_applicable");
  });
  it("a bad page loses the scored points only (never the informational ones)", () => {
    const bad = run({ structure: goodStructure({ title: null, metaDescription: null, h1Count: 0, h1Text: [], metaRobots: "noindex" }) });
    assert.ok(bad.score < 100);
    assert.ok(bad.score > 70);
  });
});

// ---------------------------------------------------------------- ZGI 2.6 retrieval-structure, author and query-URL tests

import { queryUrlFacts } from "./siteCrawl";
import type { SiteCrawl } from "./siteCrawl";

describe("ZGI 2.6 informational tests", () => {
  const t = (o: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...o }).tests.find((x) => x.id === id)!;
  const ids = ["GEO-712-TEXT-BLOCKS", "GEO-713-ANSWER-AFTER-H1", "GEO-309-AUTHOR-PERSON", "GEO-807-QUERY-LINKS"];

  it("never carry weight", () => {
    for (const id of ids) assert.equal(t({}, id).weight, 0, id);
    assert.equal(scoreAudit(perfect()).score, 100);
  });
  it("GEO-712 reports long stretches of text and passes short ones", () => {
    assert.equal(t({}, "GEO-712-TEXT-BLOCKS").state, "pass");
    const r = t({ structure: goodStructure({ textBlocks: { sectionCount: 3, longest: [{ words: 640, heading: "Services" }, { words: 90, heading: null }] } }) }, "GEO-712-TEXT-BLOCKS");
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /640 words, under "Services"/);
    assert.equal(t({ structure: goodStructure({ textBlocks: { sectionCount: 0, longest: [] } }) }, "GEO-712-TEXT-BLOCKS").state, "not_applicable");
  });
  it("GEO-713 judges the paragraph after the H1 and is not applicable without an H1", () => {
    assert.equal(t({}, "GEO-713-ANSWER-AFTER-H1").state, "pass");
    assert.equal(t({ structure: goodStructure({ afterH1: { found: true, words: 8, text: "Welcome to our site." } }) }, "GEO-713-ANSWER-AFTER-H1").state, "fail");
    assert.equal(t({ structure: goodStructure({ afterH1: { found: false, words: 0, text: "" } }) }, "GEO-713-ANSWER-AFTER-H1").state, "fail");
    assert.equal(t({ structure: goodStructure({ afterH1: null }) }, "GEO-713-ANSWER-AFTER-H1").state, "not_applicable");
  });
  it("GEO-309 applies only to pages with article data", () => {
    assert.equal(t({}, "GEO-309-AUTHOR-PERSON").state, "not_applicable");
    const art = (authors: { name: string | null; url: string | null; sameAsCount: number }[]) => ({ schema: goodSchema({ articles: [{ type: "BlogPosting", headline: "Hello", authors }] }) });
    assert.equal(t(art([{ name: "Sara Khan", url: "https://x.test/sara", sameAsCount: 0 }]), "GEO-309-AUTHOR-PERSON").state, "pass");
    assert.equal(t(art([{ name: "Sara Khan", url: null, sameAsCount: 2 }]), "GEO-309-AUTHOR-PERSON").state, "pass");
    assert.equal(t(art([{ name: "Sara Khan", url: null, sameAsCount: 0 }]), "GEO-309-AUTHOR-PERSON").state, "warn");
    assert.equal(t(art([]), "GEO-309-AUTHOR-PERSON").state, "fail");
    assert.equal(t(art([{ name: null, url: null, sameAsCount: 0 }]), "GEO-309-AUTHOR-PERSON").state, "fail");
  });
  it("GEO-807 counts query-parameter URLs and ignores tracking parameters", () => {
    const page = (url: string, canonical: string | null) => ({ url, pageType: "other" as const, status: 200, location: null, isHtml: true, canonical, noindex: false, title: null, readableChars: 500, linkedFrom: null, referrers: 1 });
    const mk = (urls: string[], pages: ReturnType<typeof page>[] = []): SiteCrawl => ({ startUrl: "https://s.test/", pages, fetched: pages.length, limit: 24, truncated: false, discovered: urls.length, discoveredKeys: [], discoveredUrls: urls, testedAt: "2026-01-01T00:00:00.000Z" });
    const clean = mk(["https://s.test/", "https://s.test/a", "https://s.test/b?utm_source=x"]);
    assert.equal(t({ crawl: clean }, "GEO-807-QUERY-LINKS").state, "pass");
    const trap = mk(
      ["https://s.test/", "https://s.test/shop", ...Array.from({ length: 6 }, (_, i) => `https://s.test/shop?color=c${i}&size=l`)],
      [page("https://s.test/shop?color=c0&size=l", "https://s.test/shop"), page("https://s.test/shop?color=c1&size=l", null)]
    );
    const r = t({ crawl: trap }, "GEO-807-QUERY-LINKS");
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /6 of 8 internal URL/);
    assert.match(r.evidence, /color \(6\)/);
    assert.match(r.evidence, /1 declare a canonical URL without parameters/);
    assert.match(r.evidence, /1 have no canonical/);
    // a few parameter URLs are noted but do not fail
    assert.equal(t({ crawl: mk(["https://s.test/", "https://s.test/a", "https://s.test/b?page=2"]) }, "GEO-807-QUERY-LINKS").state, "pass");
    assert.equal(t({ crawl: null }, "GEO-807-QUERY-LINKS").state, "not_tested");
    assert.equal(queryUrlFacts(trap).canonicalClean, 1);
  });
});

// ---------------------------------------------------------------- ZGI 2.7 tests: robots.txt size and snippet controls
describe("ZGI 2.7 informational tests", () => {
  const run = (over: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...over }).tests.find((x) => x.id === id)!;

  it("GEO-606 flags nosnippet and max-snippet:0 in the meta tag or the header, and ignores other crawlers' directives", () => {
    const id = "GEO-606-SNIPPET-CONTROLS";
    assert.equal(run({ structure: goodStructure({ metaRobots: "index, nosnippet" }) }, id).state, "fail");
    assert.equal(run({ structure: goodStructure({ metaRobots: "max-snippet: 0" }) }, id).state, "fail");
    assert.equal(run({ http: goodHttp({ xRobotsTag: "googlebot: nosnippet" }) }, id).state, "fail");
    assert.equal(run({ http: goodHttp({ xRobotsTag: "bingbot: nosnippet" }) }, id).state, "pass");
    assert.equal(run({ structure: goodStructure({ metaRobots: "max-snippet:50" }) }, id).state, "pass");
    assert.equal(run({ structure: goodStructure({ metaRobots: "index, follow" }) }, id).state, "pass");
    assert.equal(run({ structure: null }, id).state, "not_tested");
    assert.match(run({ http: null }, id).evidence, /not measured/);
  });

  it("GEO-606 and GEO-509 never change the score", () => {
    for (const id of ["GEO-606-SNIPPET-CONTROLS", "GEO-509-ROBOTS-SIZE"]) {
      const def = TEST_CATALOG.find((t) => t.id === id)!;
      assert.equal(def.weight, 0);
      assert.equal(def.severity, "Informational");
    }
    const clean = scoreAudit(perfect());
    const bad = scoreAudit({ ...perfect(), structure: goodStructure({ metaRobots: "nosnippet" }), robotsStatus: 200, robotsBytes: 600 * 1024 });
    assert.equal(bad.score, clean.score);
  });

  it("GEO-509 measures the robots.txt size against Google's 500 KiB limit", () => {
    const id = "GEO-509-ROBOTS-SIZE";
    assert.equal(run({ robotsStatus: 200, robotsBytes: 2048 }, id).state, "pass");
    assert.equal(run({ robotsStatus: 200, robotsBytes: 500 * 1024 }, id).state, "pass");
    assert.equal(run({ robotsStatus: 200, robotsBytes: 500 * 1024 + 1 }, id).state, "fail");
    assert.equal(run({ robotsStatus: 404, robotsBytes: null }, id).state, "not_applicable");
    assert.equal(run({ robotsStatus: 503, robotsBytes: null }, id).state, "not_tested");
    assert.equal(run({}, id).state, "not_tested");
  });
});

describe("ZGI 2.7 hreflang test", () => {
  const run = (structure: ReturnType<typeof goodStructure> | null) => scoreAudit({ ...perfect(), structure }).tests.find((x) => x.id === "GEO-607-HREFLANG")!;
  const ok = { count: 2, invalid: [], reservedRegion: [], selfReference: true, xDefault: true, conflicts: [] };

  it("is not applicable without annotations, not tested without HTML, and never changes the score", () => {
    assert.equal(run(goodStructure({ hreflang: null })).state, "not_applicable");
    assert.equal(run(null).state, "not_tested");
    const def = TEST_CATALOG.find((t) => t.id === "GEO-607-HREFLANG")!;
    assert.equal(def.weight, 0);
    assert.equal(scoreAudit({ ...perfect(), structure: goodStructure({ hreflang: { ...ok, invalid: ["english"], selfReference: false } }) }).score, scoreAudit(perfect()).score);
  });

  it("passes a clean set and explains each kind of problem", () => {
    assert.equal(run(goodStructure({ hreflang: ok })).state, "pass");
    const bad = run(goodStructure({ hreflang: { ...ok, invalid: ["english"], reservedRegion: ["en-UK"], selfReference: false, conflicts: ["de"] } }));
    assert.equal(bad.state, "fail");
    for (const word of ["malformed", "Google ignores", "does not list itself", "different URLs"]) assert.match(bad.evidence, new RegExp(word));
  });
});

describe("ZGI 2.7 404-handling test (GEO-510)", () => {
  const id = "GEO-510-404-HANDLING";
  const probe = (status: number | null, outcome: "ok" | "blocked" | "timeout" | "error" = "ok", location: string | null = null) =>
    scoreAudit({ ...perfect(), http: goodHttp({ notFoundProbe: { url: "https://x.test/p/", outcome, status, location } }) }).tests.find((x) => x.id === id)!;

  it("passes 404 and 410, fails a soft 404 (200) and a redirect", () => {
    assert.equal(probe(404).state, "pass");
    assert.equal(probe(410).state, "pass");
    assert.equal(probe(200).state, "fail");
    assert.match(probe(200).evidence, /soft 404/);
    const r = probe(302, "ok", "https://x.test/");
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /redirected to https:\/\/x\.test\//);
  });

  it("a redirect to the probed address itself (slash, cookie) is inconclusive, not a soft 404", () => {
    assert.equal(probe(301, "ok", "https://x.test/p").state, "inconclusive");
    assert.equal(probe(301, "ok", "/p/?a=1").state, "inconclusive");
    assert.match(probe(301, "ok", "https://x.test/p").evidence, /same address/);
    assert.equal(probe(301, "ok", "https://x.test/other").state, "fail");
  });

  it("treats firewall-type answers as inconclusive and a failed probe or missing analysis as not tested", () => {
    for (const s of [401, 403, 429, 500, 503, 400]) assert.equal(probe(s).state, "inconclusive");
    assert.equal(probe(null, "timeout").state, "not_tested");
    assert.equal(probe(null, "blocked").state, "not_tested");
    assert.equal(scoreAudit({ ...perfect(), http: null }).tests.find((x) => x.id === id)!.state, "not_tested");
    assert.equal(scoreAudit({ ...perfect(), http: goodHttp({ notFoundProbe: null }) }).tests.find((x) => x.id === id)!.state, "not_tested");
  });

  it("is informational and never changes the score", () => {
    const def = TEST_CATALOG.find((t) => t.id === id)!;
    assert.equal(def.weight, 0);
    assert.equal(def.severity, "Informational");
    assert.equal(probe(200).credit ?? 0, 0);
    assert.equal(scoreAudit({ ...perfect(), http: goodHttp({ notFoundProbe: { url: "u", outcome: "ok", status: 200, location: null } }) }).score, scoreAudit({ ...perfect(), http: goodHttp() }).score);
  });
});

describe("ZGI 2.8 informational tests (GEO-511, 512, 513, 608, 808)", () => {
  const run = (over: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...over }).tests.find((x) => x.id === id)!;
  const page = (url: string, title: string | null, over: Record<string, unknown> = {}) => ({ url, pageType: "other", status: 200, location: null, isHtml: true, canonical: null, noindex: false, title, readableChars: 100, linkedFrom: null, referrers: 0, ...over });

  it("all five are informational and never move the score", () => {
    for (const id of ["GEO-511-ROBOTS-AVAILABLE", "GEO-512-ROBOTS-CRAWL-DELAY", "GEO-513-SITEMAP-ABSOLUTE", "GEO-608-VIEWPORT", "GEO-808-DUPLICATE-TITLES"]) {
      const d = TEST_CATALOG.find((x) => x.id === id)!;
      assert.equal(d.weight, 0);
      assert.equal(d.severity, "Informational");
    }
    assert.equal(scoreAudit({ ...perfect(), robotsStatus: 503, robotsText: "Crawl-delay: 10\nSitemap: /s.xml" }).score, scoreAudit(perfect()).score);
  });

  it("GEO-511 fails on 5xx only", () => {
    const id = "GEO-511-ROBOTS-AVAILABLE";
    assert.equal(run({ robotsStatus: 503 }, id).state, "fail");
    assert.equal(run({ robotsStatus: 200 }, id).state, "pass");
    assert.equal(run({ robotsStatus: 404 }, id).state, "pass");
    assert.equal(run({ robotsStatus: null }, id).state, "not_tested");
  });

  it("GEO-512 counts Crawl-delay lines in any group and ignores no-file cases", () => {
    const id = "GEO-512-ROBOTS-CRAWL-DELAY";
    assert.equal(run({ robotsStatus: 200, robotsText: "User-agent: *\nCrawl-delay: 10\n" }, id).state, "fail");
    assert.equal(run({ robotsStatus: 200, robotsText: "User-agent: *\nDisallow:\n# crawl-delay is not used\n" }, id).state, "pass");
    assert.equal(run({ robotsStatus: 404, robotsText: null }, id).state, "not_applicable");
    assert.equal(run({ robotsStatus: null, robotsText: null }, id).state, "not_tested");
  });

  it("GEO-513 flags relative Sitemap lines", () => {
    const id = "GEO-513-SITEMAP-ABSOLUTE";
    assert.equal(run({ robotsStatus: 200, robotsText: "Sitemap: https://a.test/s.xml\n" }, id).state, "pass");
    assert.equal(run({ robotsStatus: 200, robotsText: "Sitemap: https://a.test/s.xml\nSitemap: /s2.xml\n" }, id).state, "fail");
    assert.equal(run({ robotsStatus: 200, robotsText: "User-agent: *\n" }, id).state, "not_applicable");
  });

  it("GEO-608 reads the viewport from the structure", () => {
    const id = "GEO-608-VIEWPORT";
    assert.equal(run({ structure: goodStructure({ viewport: "width=device-width, initial-scale=1" }) }, id).state, "pass");
    assert.equal(run({ structure: goodStructure({ viewport: null }) }, id).state, "fail");
    assert.equal(run({ structure: null }, id).state, "not_tested");
  });

  it("GEO-808 finds repeated titles among crawled HTML pages, ignoring case and spacing", () => {
    const id = "GEO-808-DUPLICATE-TITLES";
    const crawl = (pages: ReturnType<typeof page>[]) => ({ startUrl: "https://a.test/", pages, fetched: pages.length, limit: 24, truncated: false, discovered: pages.length, discoveredKeys: [], discoveredUrls: pages.map((p) => p.url), testedAt: "2026-01-01T00:00:00.000Z" }) as never;
    assert.equal(run({ crawl: crawl([page("https://a.test/", "Acme"), page("https://a.test/x", "About Acme")]) }, id).state, "pass");
    const dup = run({ crawl: crawl([page("https://a.test/", "Acme  Widgets"), page("https://a.test/x", "acme widgets"), page("https://a.test/y", "Other")]) }, id);
    assert.equal(dup.state, "fail");
    assert.match(dup.evidence, /on 2 pages/);
    assert.equal(run({ crawl: crawl([page("https://a.test/", "Acme"), page("https://a.test/x", null)]) }, id).state, "not_applicable");
    assert.equal(run({ crawl: crawl([page("https://a.test/", "Acme", { status: 404 }), page("https://a.test/x", "Acme", { status: 404 })]) }, id).state, "not_applicable");
    assert.equal(run({ crawl: null }, id).state, "not_tested");
  });
});

describe("ZGI 3.0 accessibility tests (informational)", () => {
  const AX = ["GEO-901-AX-BUTTON-NAMES", "GEO-902-AX-LINK-NAMES", "GEO-903-AX-FORM-LABELS", "GEO-904-AX-GENERIC-NAMES", "GEO-905-AX-MAIN-LANDMARK", "GEO-906-AX-HEADING-LEVELS", "GEO-907-AX-DUPLICATE-NAMES", "GEO-908-AX-DIALOGS", "GEO-910-ARIA-HIDDEN-FOCUSABLE", "GEO-911-ARIA-BROKEN-REFS", "GEO-912-ARIA-INVALID-ROLES", "GEO-913-ARIA-CLICK-NO-ROLE"];
  const tree = (over: Record<string, unknown> = {}) => ({
    nodes: 10, truncated: false, buttons: { total: 2, unnamed: 0 }, links: { total: 3, unnamed: 0 }, fields: { total: 1, unnamed: 0 },
    genericNames: { count: 0, examples: [] }, genericLinks: 0, main: 1, landmarks: { navigation: 1, banner: 1, contentinfo: 1 },
    headings: { total: 3, unnamed: 0, skips: 0 }, duplicateLinkNames: { count: 0, examples: [] }, dialogs: { total: 0, unnamed: 0 }, ...over,
  });
  const none = { count: 0, examples: [] as string[] };
  const markup = (over: Record<string, unknown> = {}) => ({ ariaHiddenFocusable: none, brokenAriaRefs: none, invalidRoles: none, clickWithoutRole: none, ...over });
  const run = (accessibility: Observations["accessibility"], id: string) => scoreAudit({ ...perfect(), accessibility }).tests.find((x) => x.id === id)!;

  it("all twelve exist, are informational and never move the score", () => {
    for (const id of AX) { const d = TEST_CATALOG.find((x) => x.id === id)!; assert.equal(d.weight, 0); assert.equal(d.severity, "Informational"); }
    const bad = { tree: tree({ buttons: { total: 2, unnamed: 2 }, main: 0 }), markup: markup({ invalidRoles: { count: 1, examples: ["<div role=\"x\">"] } }) };
    assert.equal(scoreAudit({ ...perfect(), accessibility: bad as never }).score, scoreAudit(perfect()).score);
  });
  it("without the tree or HTML every test is not_tested", () => {
    for (const id of AX) assert.equal(run(null, id).state, "not_tested", id);
    assert.equal(run({ tree: null, markup: markup() } as never, "GEO-901-AX-BUTTON-NAMES").state, "not_tested");
    assert.equal(run({ tree: null, markup: markup() } as never, "GEO-911-ARIA-BROKEN-REFS").state, "pass");
  });
  it("a clean page passes (or is not applicable where there is nothing to test)", () => {
    for (const id of AX) assert.ok(["pass", "not_applicable"].includes(run({ tree: tree(), markup: markup() } as never, id).state), id);
  });
  it("names: unnamed buttons, links and fields fail with counts", () => {
    const r = run({ tree: tree({ buttons: { total: 4, unnamed: 1 } }), markup: markup() } as never, "GEO-901-AX-BUTTON-NAMES");
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /1 of 4 buttons/);
    assert.equal(run({ tree: tree({ links: { total: 0, unnamed: 0 } }), markup: markup() } as never, "GEO-902-AX-LINK-NAMES").state, "not_applicable");
  });
  it("main landmark: zero or two fail, one passes", () => {
    assert.equal(run({ tree: tree({ main: 0 }), markup: markup() } as never, "GEO-905-AX-MAIN-LANDMARK").state, "fail");
    assert.equal(run({ tree: tree({ main: 2 }), markup: markup() } as never, "GEO-905-AX-MAIN-LANDMARK").state, "fail");
    assert.equal(run({ tree: tree(), markup: markup() } as never, "GEO-905-AX-MAIN-LANDMARK").state, "pass");
  });
  it("markup tests fail with examples", () => {
    const r = run({ tree: null, markup: markup({ brokenAriaRefs: { count: 1, examples: ["<div> aria-labelledby=\"x\""] } }) } as never, "GEO-911-ARIA-BROKEN-REFS");
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /aria-labelledby="x"/);
  });
});

describe("ZGI 3.1: more crawlers and sitemap lastmod plausibility (informational)", () => {
  const NEW = ["GEO-115-META-WEBINDEXER", "GEO-116-META-EXTERNALAGENT", "GEO-117-META-EXTERNALFETCHER", "GEO-118-AMZN-SEARCHBOT", "GEO-119-AMZN-USER", "GEO-120-AMAZONBOT", "GEO-121-CCBOT", "GEO-111-APPLEBOT", "GEO-112-APPLEBOT-EXTENDED", "GEO-113-DUCKASSISTBOT", "GEO-114-PERPLEXITY-USER", "GEO-206-SITEMAP-LASTMOD-PLAUSIBLE"];
  it("all twelve exist, are informational and never move the score", () => {
    for (const id of NEW) { const d = TEST_CATALOG.find((x) => x.id === id)!; assert.ok(d, id); assert.equal(d.weight, 0); assert.equal(d.severity, "Informational"); }
  });
  it("every new crawler token is in the crawler registry", () => {
    for (const tok of ["Applebot", "Applebot-Extended", "DuckAssistBot", "Perplexity-User", "Meta-WebIndexer", "Meta-ExternalAgent", "Meta-ExternalFetcher", "Amzn-SearchBot", "Amzn-User", "Amazonbot", "CCBot"]) assert.ok(crawlerByToken(tok), tok);
    assert.equal(crawlerByToken("Applebot-Extended")!.kind, "control_token");
    assert.equal(crawlerByToken("Perplexity-User")!.robotsBehavior, "may_ignore_user_initiated");
  });
  const lm = (over: Record<string, unknown>) => scoreAudit({ ...perfect(), sitemap: goodSitemap(over as never) }).tests.find((x) => x.id === "GEO-206-SITEMAP-LASTMOD-PLAUSIBLE")!;
  it("passes when dates are valid, spread out and not in the future", () => {
    assert.equal(lm({ lastmodTotal: 20, lastmodInvalid: 0, lastmodValid: 20, lastmodFuture: 0, lastmodDistinctDays: 7 }).state, "pass");
  });
  it("fails on future dates", () => {
    const r = lm({ lastmodTotal: 20, lastmodInvalid: 0, lastmodValid: 20, lastmodFuture: 3, lastmodDistinctDays: 7 });
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /3 lastmod value\(s\) are in the future/);
  });
  it("fails when every URL carries one date, but only from 5 values", () => {
    assert.equal(lm({ lastmodTotal: 50, lastmodInvalid: 0, lastmodValid: 50, lastmodFuture: 0, lastmodDistinctDays: 1 }).state, "fail");
    assert.equal(lm({ lastmodTotal: 3, lastmodInvalid: 0, lastmodValid: 3, lastmodFuture: 0, lastmodDistinctDays: 1 }).state, "pass");
  });
  it("is not applicable without lastmod values", () => {
    assert.equal(lm({ lastmodTotal: 0, lastmodInvalid: 0, lastmodValid: 0 }).state, "not_applicable");
  });
});

describe("GEO-708 uses the accessibility tree when there is one", () => {
  const id = "GEO-708-LINK-TEXT";
  const structure = { links: { total: 190, internal: 157, external: 33, genericText: 4, emptyText: 30 } };
  const run = (accessibility: Observations["accessibility"]) => scoreAudit({ ...perfect(), structure: { ...perfect().structure!, ...structure } as never, accessibility }).tests.find((x) => x.id === id)!;
  const tree = (links: { total: number; unnamed: number }, genericLinks = 0) => ({ tree: {
    nodes: 1, truncated: false, buttons: { total: 0, unnamed: 0 }, links, fields: { total: 0, unnamed: 0 }, genericNames: { count: 0, examples: [] }, genericLinks, main: 1,
    landmarks: { navigation: 0, banner: 0, contentinfo: 0 }, headings: { total: 0, unnamed: 0, skips: 0 }, duplicateLinkNames: { count: 0, examples: [] }, dialogs: { total: 0, unnamed: 0 } }, markup: null }) as never;
  it("names from the tree win over empty HTML text", () => {
    const r = run(tree({ total: 167, unnamed: 0 }));
    assert.equal(r.state, "pass");
    assert.match(r.evidence, /167 links in the browser's accessibility tree/);
  });
  it("fails on unnamed or generic links in the tree", () => {
    const r = run(tree({ total: 10, unnamed: 2 }, 1));
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /1 with a generic name, 2 with no name/);
  });
  it("without the tree it reads the HTML as before", () => {
    const r = run(null);
    assert.equal(r.state, "fail");
    assert.match(r.evidence, /4 with generic text, 30 with no text/);
  });
});

describe("ZGI 3.3: llms.txt link health and Markdown negotiation (informational, emerging)", () => {
  const run = (o: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...o }).tests.find((x) => x.id === id)!;
  const sr = (status: "ok" | "broken" | "unclear" | "redirected", p: string) => ({ url: `https://example.com${p}`, status, httpStatus: status === "ok" ? 200 : null, location: null, testedAt: "2026-11-28T00:00:00Z" });
  const llms = (sample: ReturnType<typeof sr>[], linkCount = sample.length) => ({ linkCount, onHostCount: sample.length, offHostCount: 0, sample, testedAt: "2026-11-28T00:00:00Z" });
  it("both are emerging, informational and weight 0", () => {
    for (const id of ["GEO-207-LLMS-LINKS", "GEO-208-MARKDOWN-NEGOTIATION"]) {
      const d = TEST_CATALOG.find((x) => x.id === id)!;
      assert.ok(d); assert.equal(d.weight, 0); assert.equal(d.severity, "Informational"); assert.equal(d.emerging, true);
    }
  });
  it("links: pass, fail on 404, inconclusive when nothing confirmed, not applicable without a file", () => {
    assert.equal(run({ llms: llms([sr("ok", "/a"), sr("redirected", "/b")]) }, "GEO-207-LLMS-LINKS").state, "pass");
    const f = run({ llms: llms([sr("ok", "/a"), sr("broken", "/gone")]) }, "GEO-207-LLMS-LINKS");
    assert.equal(f.state, "fail"); assert.match(f.evidence, /\/gone/);
    assert.equal(run({ llms: llms([sr("unclear", "/a")]) }, "GEO-207-LLMS-LINKS").state, "inconclusive");
    assert.equal(run({ llmsStatus: 404, llms: null }, "GEO-207-LLMS-LINKS").state, "not_applicable");
    assert.equal(run({ llms: llms([], 3) }, "GEO-207-LLMS-LINKS").state, "not_applicable");
    assert.equal(run({ llms: null }, "GEO-207-LLMS-LINKS").state, "not_tested");
  });
  const md = (o: object) => ({ httpStatus: 200, contentType: "text/markdown", markdown: true, varyAccept: true, testedAt: "x", ...o });
  it("markdown: pass, fail on html, fail without Vary, inconclusive on non-200, not tested when null", () => {
    assert.equal(run({ mdNeg: md({}) }, "GEO-208-MARKDOWN-NEGOTIATION").state, "pass");
    assert.equal(run({ mdNeg: md({ markdown: false, contentType: "text/html", varyAccept: null }) }, "GEO-208-MARKDOWN-NEGOTIATION").state, "fail");
    assert.equal(run({ mdNeg: md({ varyAccept: false }) }, "GEO-208-MARKDOWN-NEGOTIATION").state, "fail");
    assert.equal(run({ mdNeg: md({ httpStatus: 403, markdown: false, varyAccept: null }) }, "GEO-208-MARKDOWN-NEGOTIATION").state, "inconclusive");
    assert.equal(run({ mdNeg: null }, "GEO-208-MARKDOWN-NEGOTIATION").state, "not_tested");
  });
  it("adding them does not change the score", () => {
    const base = scoreAudit(perfect()).score;
    assert.equal(scoreAudit({ ...perfect(), llms: llms([sr("broken", "/x")]), mdNeg: md({ markdown: false, varyAccept: null }) }).score, base);
  });
});

describe("ZGI 3.4: firewall block-page guard and 404 probe redirect hops", () => {
  const blocked = (status: number) => scoreAudit({ ...perfect(), hasOrganization: false, statFigures: 0, http: goodHttp({ finalStatus: status, finalUrl: "https://x.test/" }) });
  it("a 403 on the page makes body tests inconclusive and leaves them out of the score", () => {
    const r = blocked(403);
    for (const id of ["GEO-301-ORG-SCHEMA", "GEO-401-STAT-DENSITY", "GEO-704-H1", "GEO-702-TITLE", "GEO-604-CANONICAL", "GEO-901-AX-BUTTON-NAMES"]) {
      const x = r.tests.find((t) => t.id === id)!;
      assert.equal(x.state, "inconclusive", id);
      assert.equal(x.maxPoints, 0, id);
      assert.match(x.evidence, /block page/);
    }
    // site-level tests keep their result
    const ok = blocked(200);
    for (const id of ["GEO-511-ROBOTS-AVAILABLE", "GEO-202-SITEMAP-DIRECTIVE", "GEO-203-SITEMAP-VALID"]) assert.equal(r.tests.find((t) => t.id === id)!.state, ok.tests.find((t) => t.id === id)!.state, id);
    assert.equal(r.tests.find((t) => t.id === "GEO-505-PAGE-RESPONSE")!.state, "inconclusive");
  });
  it("the same observations on a 200 page still fail the entity test (no guard)", () => {
    assert.equal(blocked(200).tests.find((t) => t.id === "GEO-301-ORG-SCHEMA")!.state, "fail");
  });
  it("429 and 401 are guarded too; 404 and 500 are not", () => {
    assert.equal(blocked(429).tests.find((t) => t.id === "GEO-301-ORG-SCHEMA")!.state, "inconclusive");
    assert.equal(blocked(401).tests.find((t) => t.id === "GEO-301-ORG-SCHEMA")!.state, "inconclusive");
    assert.equal(blocked(500).tests.find((t) => t.id === "GEO-301-ORG-SCHEMA")!.state, "fail");
  });
  const nf = (status: number, finalStatus: number | null) =>
    scoreAudit({ ...perfect(), http: goodHttp({ notFoundProbe: { url: "https://x.test/p", outcome: "ok", status, location: "https://x.test/p/", followed: { finalStatus, finalUrl: "https://x.test/p/", hops: 1 } } }) }).tests.find((x) => x.id === "GEO-510-404-HANDLING")!;
  it("GEO-510 follows the redirect: 301 then 404 passes, 301 then 200 is a soft 404, unresolved stays inconclusive", () => {
    assert.equal(nf(301, 404).state, "pass");
    assert.equal(nf(301, 200).state, "fail");
    assert.equal(nf(301, null).state, "inconclusive");
    assert.equal(nf(301, 403).state, "inconclusive");
  });
});

describe("ZGI 3.5: more crawlers, Content-Signal/Usage, API catalog, main-content share, graph references (informational)", () => {
  const run = (o: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...o }).tests.find((x) => x.id === id)!;
  const NEW = ["GEO-122-GOOGLEOTHER", "GEO-123-GOOGLE-CLOUDVERTEXBOT", "GEO-124-STOREBOT-GOOGLE", "GEO-125-GOOGLEBOT-IMAGE", "GEO-126-GOOGLEBOT-VIDEO", "GEO-127-YANDEXBOT", "GEO-209-CONTENT-SIGNAL", "GEO-210-CONTENT-USAGE", "GEO-211-API-CATALOG", "GEO-714-MAIN-CONTENT-SHARE", "GEO-310-JSONLD-GRAPH-REFS"];
  it("all eleven exist, are informational with weight 0, and the catalog had 111 tests at 3.5/3.6 (120 from 3.7)", () => {
    for (const id of NEW) { const d = TEST_CATALOG.find((x) => x.id === id)!; assert.ok(d, id); assert.equal(d.weight, 0, id); assert.equal(d.severity, "Informational", id); }
    assert.ok(TEST_CATALOG.length >= 111);
  });
  it("every new crawler token is in the registry", () => {
    for (const tok of ["GoogleOther", "Google-CloudVertexBot", "Storebot-Google", "Googlebot-Image", "Googlebot-Video", "YandexBot"]) assert.ok(crawlerByToken(tok), tok);
  });
  it("adding them does not change the score", () => {
    const base = scoreAudit(perfect()).score;
    assert.equal(scoreAudit({ ...perfect(), robotsText: "User-agent: *\nDisallow: /", apiCatalog: { httpStatus: 404, contentType: null, linkset: false, testedAt: "x" } }).tests.find((t) => t.id === "GEO-211-API-CATALOG")!.state, "fail");
    assert.equal(scoreAudit(perfect()).score, base);
  });
  it("Content-Signal: pass on a valid line, fail when absent or malformed, not applicable without robots.txt", () => {
    assert.equal(run({ robotsText: "User-agent: *\nContent-Signal: search=yes, ai-train=no\nAllow: /" }, "GEO-209-CONTENT-SIGNAL").state, "pass");
    assert.equal(run({ robotsText: "User-agent: *\nAllow: /" }, "GEO-209-CONTENT-SIGNAL").state, "fail");
    assert.equal(run({ robotsText: "Content-Signal: ai-train=maybe" }, "GEO-209-CONTENT-SIGNAL").state, "fail");
    assert.equal(run({ robotsText: null }, "GEO-209-CONTENT-SIGNAL").state, "not_applicable");
  });
  it("Content-Usage: pass on a line, fail when absent", () => {
    assert.equal(run({ robotsText: "User-agent: *\nContent-Usage: train-ai=n" }, "GEO-210-CONTENT-USAGE").state, "pass");
    assert.equal(run({ robotsText: "User-agent: *\nAllow: /" }, "GEO-210-CONTENT-USAGE").state, "fail");
  });
  const ac = (httpStatus: number, contentType: string | null, linkset: boolean) => ({ apiCatalog: { httpStatus, contentType, linkset, testedAt: "x" } });
  it("API catalog: pass linkset, fail 404 or wrong type, inconclusive 403, not tested when null", () => {
    assert.equal(run(ac(200, "application/linkset+json", true), "GEO-211-API-CATALOG").state, "pass");
    assert.equal(run(ac(404, null, false), "GEO-211-API-CATALOG").state, "fail");
    assert.equal(run(ac(200, "text/html", false), "GEO-211-API-CATALOG").state, "fail");
    assert.equal(run(ac(403, null, false), "GEO-211-API-CATALOG").state, "inconclusive");
    assert.equal(run({ apiCatalog: null }, "GEO-211-API-CATALOG").state, "not_tested");
  });
  it("Main-content share: pass, fail, not applicable without main/article or with too little text", () => {
    const st = (c: { mainWords: number; boilerplateWords: number; usedTag: "main" | "article" | null }) => ({ structure: goodStructure({ contentShare: c }) });
    assert.equal(run(st({ mainWords: 300, boilerplateWords: 80, usedTag: "main" }), "GEO-714-MAIN-CONTENT-SHARE").state, "pass");
    const f = run(st({ mainWords: 40, boilerplateWords: 400, usedTag: "main" }), "GEO-714-MAIN-CONTENT-SHARE");
    assert.equal(f.state, "fail"); assert.match(f.evidence, /40 words/);
    assert.equal(run(st({ mainWords: 0, boilerplateWords: 0, usedTag: null }), "GEO-714-MAIN-CONTENT-SHARE").state, "not_applicable");
    assert.equal(run(st({ mainWords: 10, boilerplateWords: 10, usedTag: "main" }), "GEO-714-MAIN-CONTENT-SHARE").state, "not_applicable");
  });
  it("Graph references: pass, fail with the id named, not applicable without references", () => {
    const g = (graph: { references: number; unresolved: string[] }) => ({ schema: goodSchema({ graph }) });
    assert.equal(run(g({ references: 2, unresolved: [] }), "GEO-310-JSONLD-GRAPH-REFS").state, "pass");
    const f = run(g({ references: 2, unresolved: ["https://x.test"] }), "GEO-310-JSONLD-GRAPH-REFS");
    assert.equal(f.state, "fail"); assert.match(f.evidence, /https:\/\/x\.test/);
    assert.equal(run(g({ references: 0, unresolved: [] }), "GEO-310-JSONLD-GRAPH-REFS").state, "not_applicable");
  });
  it("a refused page (403) makes the new body tests inconclusive too", () => {
    const r = scoreAudit({ ...perfect(), http: goodHttp({ finalStatus: 403 }) });
    for (const id of ["GEO-714-MAIN-CONTENT-SHARE", "GEO-310-JSONLD-GRAPH-REFS"]) assert.equal(r.tests.find((t) => t.id === id)!.state, "inconclusive", id);
  });
});

describe("ZGI 3.6: four user-triggered Google fetchers, charset, data-nosnippet, html lang, article dates (informational)", () => {
  const run = (o: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...o }).tests.find((x) => x.id === id)!;
  const st = (markup: object, lang: string | null = "en") => ({ structure: goodStructure({ lang, markup: { charset: { count: 1, value: "utf-8", withinFirst1024Bytes: true }, dataNosnippet: { total: 0, invalid: [] }, ...markup } }) });
  it("all eight exist, informational, weight 0", () => {
    for (const id of ["GEO-128-GOOGLE-AGENT", "GEO-129-GOOGLE-GEMINI-NOTEBOOK", "GEO-130-GOOGLE-PINPOINT", "GEO-131-GOOGLE-READ-ALOUD", "GEO-609-CHARSET", "GEO-610-DATA-NOSNIPPET", "GEO-611-HTML-LANG", "GEO-311-ARTICLE-DATES"]) {
      const d = TEST_CATALOG.find((x) => x.id.startsWith(id.slice(0, 7)) && (x.id === id || x.id.startsWith(id.slice(0, 7))))!;
      assert.ok(d, id); assert.equal(d.weight, 0, id); assert.equal(d.severity, "Informational", id);
    }
    assert.ok(TEST_CATALOG.length >= 111);
    for (const tok of ["Google-Agent", "Google-GeminiNotebook", "Google-Pinpoint", "Google-Read-Aloud"]) assert.equal(crawlerByToken(tok)!.robotsBehavior, "may_ignore_user_initiated", tok);
  });
  it("html lang: pass, fail when missing or malformed", () => {
    assert.equal(run(st({}, "en-GB"), "GEO-611-HTML-LANG").state, "pass");
    assert.equal(run(st({}, null), "GEO-611-HTML-LANG").state, "fail");
    assert.equal(run(st({}, "english!"), "GEO-611-HTML-LANG").state, "fail");
  });
  it("charset: header or meta passes; late meta, none, mismatch fail; non-UTF-8 warns", () => {
    const h = (contentType: string | null) => goodHttp({ contentType });
    assert.equal(run({ ...st({}), http: h("text/html") }, "GEO-609-CHARSET").state, "pass");
    assert.equal(run({ ...st({ charset: { count: 0, value: null, withinFirst1024Bytes: null } }), http: h("text/html; charset=UTF-8") }, "GEO-609-CHARSET").state, "pass");
    assert.equal(run({ ...st({ charset: { count: 0, value: null, withinFirst1024Bytes: null } }), http: h("text/html") }, "GEO-609-CHARSET").state, "fail");
    assert.equal(run({ ...st({ charset: { count: 1, value: "utf-8", withinFirst1024Bytes: false } }), http: h("text/html") }, "GEO-609-CHARSET").state, "fail");
    assert.equal(run({ ...st({}), http: h("text/html; charset=iso-8859-1") }, "GEO-609-CHARSET").state, "fail");
    assert.equal(run({ ...st({ charset: { count: 1, value: "iso-8859-1", withinFirst1024Bytes: true } }), http: h("text/html") }, "GEO-609-CHARSET").state, "warn");
  });
  it("data-nosnippet: not applicable when unused, pass on valid tags, fail on others", () => {
    assert.equal(run(st({}), "GEO-610-DATA-NOSNIPPET").state, "not_applicable");
    assert.equal(run(st({ dataNosnippet: { total: 2, invalid: [] } }), "GEO-610-DATA-NOSNIPPET").state, "pass");
    const f = run(st({ dataNosnippet: { total: 3, invalid: ["p"] } }), "GEO-610-DATA-NOSNIPPET");
    assert.equal(f.state, "fail"); assert.match(f.evidence, /<p>/);
  });
  const art = (datePublished: string | null, dateModified: string | null = null) => ({ schema: goodSchema({ articles: [{ type: "Article", headline: "H", authors: [{ name: "A", url: null, sameAsCount: 0 }], datePublished, dateModified }] }) });
  it("article dates: pass, fail on missing or non-ISO, warn on time without zone or earlier modified, NA without articles", () => {
    assert.equal(run(art("2026-11-29"), "GEO-311-ARTICLE-DATES").state, "pass");
    assert.equal(run(art("2026-11-29T10:00:00+05:00", "2026-11-30T09:00:00Z"), "GEO-311-ARTICLE-DATES").state, "pass");
    assert.equal(run(art(null), "GEO-311-ARTICLE-DATES").state, "fail");
    assert.equal(run(art("29 November 2026"), "GEO-311-ARTICLE-DATES").state, "fail");
    assert.equal(run(art("2026-11-29T10:00:00"), "GEO-311-ARTICLE-DATES").state, "warn");
    assert.equal(run(art("2026-11-29", "2026-11-01"), "GEO-311-ARTICLE-DATES").state, "warn");
    assert.equal(run({ schema: goodSchema({ articles: [] }) }, "GEO-311-ARTICLE-DATES").state, "not_applicable");
  });
  it("a refused page (403) makes charset, data-nosnippet, lang and article dates inconclusive", () => {
    const r = scoreAudit({ ...perfect(), http: goodHttp({ finalStatus: 403 }) });
    for (const id of ["GEO-609-CHARSET", "GEO-610-DATA-NOSNIPPET", "GEO-611-HTML-LANG", "GEO-311-ARTICLE-DATES"]) assert.equal(r.tests.find((t) => t.id === id)!.state, "inconclusive", id);
  });
  it("none of them changes the score", () => {
    const base = scoreAudit(perfect()).score;
    assert.equal(scoreAudit({ ...perfect(), ...st({ dataNosnippet: { total: 1, invalid: ["p"] } }, null) }).score, base);
  });
});

describe("ZGI 3.7: nine tests from official sources (informational)", () => {
  const run = (o: Partial<Observations>, id: string) => scoreAudit({ ...perfect(), ...o }).tests.find((x) => x.id === id)!;
  const meta = (metaRobots: string | null) => ({ structure: goodStructure({ metaRobots }) });
  const mk = (over: object) => ({ structure: goodStructure({ markup: { charset: { count: 1, value: "utf-8", withinFirst1024Bytes: true }, dataNosnippet: { total: 0, invalid: [] }, ...over } }) });
  const IDS = ["GEO-612-CANONICAL-ABSOLUTE", "GEO-613-ROBOTS-META-VALID", "GEO-614-UNAVAILABLE-AFTER", "GEO-615-ROBOTS-CONFLICT", "GEO-616-CRAWLABLE-LINKS", "GEO-617-OPEN-GRAPH", "GEO-618-TITLE-SINGLE", "GEO-312-WEBSITE-SCHEMA", "GEO-313-BREADCRUMB"];

  it("all nine exist, informational, weight 0; the catalog has 120 tests", () => {
    for (const id of IDS) {
      const d = TEST_CATALOG.find((x) => x.id === id)!;
      assert.ok(d, id); assert.equal(d.weight, 0, id); assert.equal(d.severity, "Informational", id);
    }
    assert.equal(TEST_CATALOG.length, 120);
  });
  it("canonical: full address passes, relative or // fails, none is not applicable", () => {
    const c = (href: string | null) => ({ structure: goodStructure({ canonical: href === null ? null : { href, resolved: href, sameAsPage: true, sameHost: true } }) });
    assert.equal(run(c("https://a.com/x"), "GEO-612-CANONICAL-ABSOLUTE").state, "pass");
    assert.equal(run(c("/x"), "GEO-612-CANONICAL-ABSOLUTE").state, "fail");
    assert.equal(run(c("//a.com/x"), "GEO-612-CANONICAL-ABSOLUTE").state, "fail");
    assert.equal(run(c(null), "GEO-612-CANONICAL-ABSOLUTE").state, "not_applicable");
  });
  it("robots meta: documented passes, typo or bad value fails, ignored or unlisted warns, none is not applicable", () => {
    const t = (v: string | null) => run(meta(v), "GEO-613-ROBOTS-META-VALID");
    assert.equal(t("noindex, nofollow, max-snippet:-1, max-image-preview:large").state, "pass");
    assert.equal(t("noindx").state, "fail");
    assert.equal(t("max-image-preview:huge").state, "fail");
    assert.equal(t("noarchive").state, "warn");
    assert.equal(t("index, follow").state, "warn");
    assert.equal(t(null).state, "not_applicable");
  });
  it("unavailable_after: a readable date passes, an unreadable one fails, absent is not applicable", () => {
    const t = (v: string | null) => run(meta(v), "GEO-614-UNAVAILABLE-AFTER");
    assert.equal(t("noindex, unavailable_after: 2027-01-01T15:00:00+00:00").state, "pass");
    assert.equal(t("unavailable_after: Fri, 01 Jan 2027 15:00:00 GMT, nosnippet").state, "pass");
    assert.equal(t("unavailable_after: soon").state, "fail");
    assert.equal(t("noindex").state, "not_applicable");
  });
  it("meta vs X-Robots-Tag: same restrictions pass, different fail, one source only is not applicable", () => {
    const t = (m: string | null, h: string | null) => run({ ...meta(m), http: goodHttp({ xRobotsTag: h }) }, "GEO-615-ROBOTS-CONFLICT");
    assert.equal(t("noindex", "noindex").state, "pass");
    assert.equal(t("none", "noindex, nofollow").state, "pass");
    assert.equal(t("all", "noindex").state, "fail");
    assert.equal(t("noindex", "googlebot: noindex, otherbot: nosnippet").state, "pass");
    assert.equal(t("noindex", null).state, "not_applicable");
    assert.equal(t(null, "noindex").state, "not_applicable");
  });
  it("links: real hrefs pass, script-only or javascript: fail, no anchors is not applicable", () => {
    const a = (over: object) => mk({ anchors: { total: 5, scriptOnly: 0, javascriptHref: 0, samples: [], ...over } });
    assert.equal(run(a({}), "GEO-616-CRAWLABLE-LINKS").state, "pass");
    assert.equal(run(a({ scriptOnly: 2, samples: ["<a onclick=\"go()\">"] }), "GEO-616-CRAWLABLE-LINKS").state, "fail");
    assert.equal(run(a({ javascriptHref: 1 }), "GEO-616-CRAWLABLE-LINKS").state, "fail");
    assert.equal(run(a({ total: 0 }), "GEO-616-CRAWLABLE-LINKS").state, "not_applicable");
  });
  it("Open Graph: all four pass, missing fails and names what is missing", () => {
    assert.equal(run(mk({ openGraph: ["title", "type", "image", "url", "description"] }), "GEO-617-OPEN-GRAPH").state, "pass");
    const f = run(mk({ openGraph: ["title", "url"] }), "GEO-617-OPEN-GRAPH");
    assert.equal(f.state, "fail"); assert.match(f.evidence, /og:type, og:image/);
    assert.equal(run(mk({ openGraph: [] }), "GEO-617-OPEN-GRAPH").state, "fail");
  });
  it("title: one passes, several fail, none is not applicable", () => {
    assert.equal(run(mk({ titleCount: 1 }), "GEO-618-TITLE-SINGLE").state, "pass");
    assert.equal(run(mk({ titleCount: 2 }), "GEO-618-TITLE-SINGLE").state, "fail");
    assert.equal(run(mk({ titleCount: 0 }), "GEO-618-TITLE-SINGLE").state, "not_applicable");
  });
  it("WebSite: complete passes on the home page, incomplete or missing fails, other pages are not applicable", () => {
    const w = (url: string, websites: { name: string | null; url: string | null }[]) => ({ pageUrl: url, schema: goodSchema({ websites }) });
    assert.equal(run(w("https://a.com/", [{ name: "A", url: "https://a.com/" }]), "GEO-312-WEBSITE-SCHEMA").state, "pass");
    assert.equal(run(w("https://a.com/", [{ name: "A", url: null }]), "GEO-312-WEBSITE-SCHEMA").state, "fail");
    assert.equal(run(w("https://a.com/", []), "GEO-312-WEBSITE-SCHEMA").state, "fail");
    assert.equal(run(w("https://a.com/blog/x", []), "GEO-312-WEBSITE-SCHEMA").state, "not_applicable");
    assert.equal(run({ pageUrl: null, schema: goodSchema({ websites: [] }) }, "GEO-312-WEBSITE-SCHEMA").state, "not_tested");
  });
  it("breadcrumbs: complete passes, short or incomplete fails, none is not applicable", () => {
    const b = (items: { position: string | null; name: string | null; hasItem: boolean }[]) => ({ schema: goodSchema({ breadcrumbs: [{ items }] }) });
    const full = [{ position: "1", name: "Home", hasItem: true }, { position: "2", name: "X", hasItem: false }];
    assert.equal(run(b(full), "GEO-313-BREADCRUMB").state, "pass");
    assert.equal(run(b([full[0]]), "GEO-313-BREADCRUMB").state, "fail");
    assert.equal(run(b([{ position: "1", name: "Home", hasItem: false }, full[1]]), "GEO-313-BREADCRUMB").state, "fail");
    assert.equal(run(b([{ position: null, name: "Home", hasItem: true }, full[1]]), "GEO-313-BREADCRUMB").state, "fail");
    assert.equal(run({ schema: goodSchema({ breadcrumbs: [] }) }, "GEO-313-BREADCRUMB").state, "not_applicable");
  });
  it("a refused page (403) makes all nine inconclusive, and none of them changes the score", () => {
    const r = scoreAudit({ ...perfect(), http: goodHttp({ finalStatus: 403 }) });
    for (const id of IDS) assert.equal(r.tests.find((t) => t.id === id)!.state, "inconclusive", id);
    const base = scoreAudit(perfect()).score;
    assert.equal(scoreAudit({ ...perfect(), ...mk({ titleCount: 3, openGraph: [], anchors: { total: 2, scriptOnly: 2, javascriptHref: 0, samples: [] } }), ...meta("noindx") }).score, base);
  });
});
