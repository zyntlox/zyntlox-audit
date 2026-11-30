import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Observations, scoreAudit, ZGI_VERSION } from "./zgiScoring";
import { CATEGORIES, TEST_CATALOG } from "./zgiTests";
import { CRAWLER_REGISTRY } from "./crawlerRegistry";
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
  cert: { authorized: true, authorizationError: null, validTo: "2027-01-01T00:00:00.000Z", daysLeft: 54, issuer: "Test CA" }, ...over,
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
    assert.ok(cost("ChatGPT-User") > 0);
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
