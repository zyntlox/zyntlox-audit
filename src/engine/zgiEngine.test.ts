import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeZgiMathematicalAudit, CrawlerDataUnavailableError } from "./zgiEngine";
import type { ForensicData } from "./types";

function forensic(robotsStatus: number, robotsText: string | null, over: Partial<ForensicData> = {}): ForensicData {
  return {
    server: { status: 200, tlsProtocol: "TLS 1.3", headers: {} },
    robots: { status: robotsStatus, rawText: robotsText, sitemapsFound: ["https://example.test/sitemap.xml"] },
    llmsTxt: { status: 404, rawText: null },
    schemas: [{ "@type": "FAQPage" }],
    ...over,
  };
}

const ONE_STAT = "Results in 60 seconds, up to 50% faster.";
const check = (r: ReturnType<typeof computeZgiMathematicalAudit>, id: string) => r.checks.find((c) => c.id === id);

describe("computeZgiMathematicalAudit — crawler access via the RFC 9309 parser", () => {
  it("regression: the zyntlox.com-like input (all bots allowed, no Org, FAQ only, 1 stat, sitemap, no llms.txt) scores 53 under ZGI v3.0 (no simulated requests run)", () => {
    const r = computeZgiMathematicalAudit(
      "https://example.test/",
      forensic(200, "User-agent: *\nAllow: /\nSitemap: https://example.test/sitemap.xml\n"),
      ONE_STAT
    );
    // crawler 30 + entity 0 (FAQPage is informational since v2.8, so nothing in the entity category passes) + context 20×1 (llms.txt is informational, so only the sitemap is scored) + citability 15×0.2 = 53
    assert.equal(r.geoScore, 53);
    assert.equal(r.pillars.crawlerAccess.score, 30);
    assert.equal(r.formulaVersion, "3.7");
  });

  it("grouped Disallow blocks both training bots, with the exact line as evidence, without moving the score (a policy choice)", () => {
    const r = computeZgiMathematicalAudit(
      "https://example.test/",
      forensic(200, "User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n"),
      ONE_STAT
    );
    assert.equal(check(r, "gpt_bot")?.state, "fail");
    assert.equal(check(r, "gpt_bot")?.status, "warn"); // Informational: shown, not counted against the site
    assert.equal(check(r, "claude_bot")?.severity, "Informational");
    assert.match(check(r, "gpt_bot")?.finding ?? "", /line 3/);
    assert.equal(check(r, "oai_search")?.status, "pass");
    assert.equal(r.geoScore, 53);
  });

  it("a bot blocked only from /admin is NOT reported as blocked", () => {
    const r = computeZgiMathematicalAudit(
      "https://example.test/",
      forensic(200, "User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /admin\n"),
      ONE_STAT
    );
    assert.equal(check(r, "gpt_bot")?.status, "pass");
    assert.equal(check(r, "claude_bot")?.state, "fail"); // inherits the wildcard
    assert.equal(check(r, "googlebot")?.status ?? check(r, "google_bot")?.status, "fail"); // a scored bot, now blocked
    assert.ok(r.geoScore < 52);
  });

  it("a missing robots.txt (404) is a pass with an honest explanation", () => {
    const r = computeZgiMathematicalAudit("https://example.test/", forensic(404, null), ONE_STAT);
    assert.equal(check(r, "gpt_bot")?.status, "pass");
    assert.match(check(r, "gpt_bot")?.finding ?? "", /HTTP 404/);
  });

  it("an unreadable robots.txt refuses to produce a score instead of reporting everything allowed", () => {
    for (const status of [500, 503, 429]) {
      assert.throws(
        () => computeZgiMathematicalAudit("https://example.test/", forensic(status, null), ONE_STAT),
        CrawlerDataUnavailableError
      );
    }
  });

  it("no forensic data at all (scraper unavailable) also refuses to score", () => {
    assert.throws(() => computeZgiMathematicalAudit("https://example.test/", null, ONE_STAT), CrawlerDataUnavailableError);
    assert.throws(() => computeZgiMathematicalAudit("https://example.test/", undefined, ONE_STAT), CrawlerDataUnavailableError);
  });
});

describe("computeZgiMathematicalAudit — the TLS check reads the data (it used to always pass)", () => {
  const robots = "User-agent: *\nAllow: /\n";
  const tls = (r: ReturnType<typeof computeZgiMathematicalAudit>) => r.checks.find((c) => c.id === "server_tls")!;

  it("passes, with the real protocol, when the fetcher reported TLS 1.2/1.3", () => {
    const r = computeZgiMathematicalAudit("https://example.test/", forensic(200, robots), ONE_STAT);
    assert.equal(tls(r).status, "pass");
    assert.ok(tls(r).scoreImpact > 0);
    assert.match(tls(r).finding, /TLS 1\.3/);
  });

  it("does NOT pass, and does not invent 'TLS 1.3', when the protocol is unknown", () => {
    const r = computeZgiMathematicalAudit(
      "https://example.test/",
      forensic(200, robots, { server: { status: 200, tlsProtocol: null, headers: {} } }),
      ONE_STAT
    );
    assert.equal(tls(r).state, "inconclusive");
    assert.equal(tls(r).scoreImpact, 0);
    assert.doesNotMatch(tls(r).finding, /TLS 1\.3/);
    assert.match(tls(r).finding, /not reported/i);
    // inconclusive is left out of the score instead of being counted as a failure or a pass
    assert.equal(r.scoring!.tests.find((t) => t.key === "server_tls")!.maxPoints, 0);
  });

  it("fails for a plain-HTTP URL with no TLS", () => {
    const r = computeZgiMathematicalAudit(
      "http://example.test/",
      forensic(200, robots, { server: { status: 200, tlsProtocol: null, headers: {} } }),
      ONE_STAT
    );
    assert.equal(tls(r).status, "fail");
    assert.equal(tls(r).scoreImpact, 0);
  });

  it("warns on an old protocol", () => {
    const r = computeZgiMathematicalAudit(
      "https://example.test/",
      forensic(200, robots, { server: { status: 200, tlsProtocol: "TLS 1.0", headers: {} } }),
      ONE_STAT
    );
    assert.equal(tls(r).status, "warn");
  });
});

describe("llms.txt is checked but never scored; static pages do not fail on scripts-only data", () => {
  const robotsOk = "User-agent: *\nAllow: /\nSitemap: https://example.test/sitemap.xml\n";

  it("a site WITH llms.txt and a site WITHOUT it get the same score; the check is still shown", () => {
    const base = { ...forensic(200, robotsOk) };
    const without = computeZgiMathematicalAudit("https://example.test/", { ...base, llmsTxt: { status: 404, rawText: null } }, ONE_STAT);
    const withIt = computeZgiMathematicalAudit("https://example.test/", { ...base, llmsTxt: { status: 200, rawText: "# x" } }, ONE_STAT);
    assert.equal(without.geoScore, withIt.geoScore);
    const c = check(without, "llms_txt");
    assert.equal(c?.severity, "Informational");
    assert.equal(c?.maxScore, 0);
    assert.equal(c?.status, "warn");
    assert.equal(c?.emerging, true); // shown in its own "Emerging signals" section
    assert.equal(check(without, "sitemap_declared")?.emerging, false);
    assert.equal(check(withIt, "llms_txt")?.state, "pass");
  });

  it("static fetch (scripts not run): missing Organization/FAQ data is inconclusive, not a failure", () => {
    const none = { ...forensic(200, robotsOk), schemas: [] };
    const r = computeZgiMathematicalAudit("https://example.test/", none, ONE_STAT, null, false);
    assert.equal(check(r, "schema_org")?.state, "inconclusive");
    assert.equal(check(r, "faq_schema")?.state, "inconclusive");
    const rendered = computeZgiMathematicalAudit("https://example.test/", none, ONE_STAT, null, true);
    assert.equal(check(rendered, "schema_org")?.state, "fail");
  });

  it("static fetch: structured data that IS in the served HTML still counts as a pass", () => {
    const f = { ...forensic(200, robotsOk), schemas: [{ "@type": "Organization", name: "Acme" }] };
    const r = computeZgiMathematicalAudit("https://example.test/", f, ONE_STAT, null, false);
    assert.equal(check(r, "schema_org")?.state, "pass");
  });
});
