import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildFindings } from "./zgiFindings";
import { explanationFor } from "./zgiExplanations";
import { TEST_CATALOG } from "./zgiTests";
import { computeZgiMathematicalAudit } from "./zgiEngine";
import type { CrawlerProbe, ForensicData } from "./types";

const NOW = () => new Date("2026-11-08T10:00:00Z");
const forensic = (robots: string, over: Partial<ForensicData> = {}): ForensicData => ({
  server: { status: 200, tlsProtocol: "TLS 1.3", headers: {} },
  robots: { status: 200, rawText: robots, sitemapsFound: [] },
  llmsTxt: { status: 404, rawText: null },
  schemas: [],
  ...over,
});
const probe = (token: string, status: CrawlerProbe["status"], http: number): CrawlerProbe => ({
  crawlerId: token.toLowerCase(), provider: "x", name: token, token, requestedUrl: "https://example.test/", userAgent: "ua", userAgentSource: "pattern",
  robots: { state: "allowed", evidence: "" }, httpStatus: http, responseMs: 5, redirects: [], finalUrl: null, controlStatus: 200, cdnHints: ["Cloudflare (cf-ray)"],
  status, evidence: "refused", testedAt: "2026-11-08T09:59:00Z",
});

describe("explanation library", () => {
  it("every test is fully documented: what, why, implications, verify, how to reproduce, and a failure meaning and title", () => {
    for (const def of TEST_CATALOG) {
      const e = explanationFor(def);
      for (const f of [e.whatWasTested, e.whyItMatters, e.geoImplications, e.whatToVerify, e.verificationMethod]) assert.ok(f.length > 15, `${def.id}`);
      assert.ok((e.meaning.fail ?? "").length > 10, `${def.id} fail meaning`);
      assert.ok((e.title.fail ?? "").length > 5, `${def.id} fail title`);
      assert.ok(e.limitations && e.limitations.length > 10, `${def.id} limitations`);
    }
  });
  it("states things the provider documents as possibilities, not guarantees", () => {
    const text = TEST_CATALOG.map((d) => JSON.stringify(explanationFor(d))).join(" ").toLowerCase();
    assert.doesNotMatch(text, /guarantee(s|d)? (citation|ranking)/);
    assert.match(explanationFor(TEST_CATALOG.find((d) => d.token === "ChatGPT-User")!).geoImplications, /may not apply/);
  });
});

describe("buildFindings", () => {
  const audit = computeZgiMathematicalAudit(
    "https://example.test/",
    forensic("User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /\n"),
    "Save 40% today.",
    [probe("OAI-SearchBot", "Blocked by robots.txt", 200), probe("Googlebot", "Blocked by server/CDN", 403)]
  );
  const f = (id: string) => audit.findings!.find((x) => x.id === id)!;

  it("creates a finding for every non-passing test and none for passed tests", () => {
    const ids = audit.findings!.map((x) => x.id);
    assert.ok(ids.includes("GEO-102-OAI-SEARCHBOT"));
    assert.ok(!ids.includes("GEO-108-BINGBOT")); // passed
    assert.ok(audit.findings!.every((x) => x.testResult !== "pass" && x.testResult !== "not_applicable"));
  });

  it("has every roadmap field, with no empty placeholders", () => {
    for (const x of audit.findings!) {
      for (const v of [x.id, x.title, x.category, x.severity, x.affectedUrl, x.testResult, x.expected, x.observed, x.geoImplications, x.verificationMethod,
        x.explanation.whatWasTested, x.explanation.whyItMatters, x.explanation.whatTheResultMeans, x.explanation.whatToVerify]) {
        assert.ok(v && v.length > 0, `${x.id} has an empty field`);
      }
      assert.ok(x.evidence.length >= 1);
      assert.doesNotMatch(JSON.stringify(x), /\{origin\}|\{url\}|\{host\}/); // placeholders were filled
    }
  });

  it("shows the roadmap's evidence for a blocked crawler: test, URL, HTTP response, rule, result, timestamp", () => {
    const x = f("GEO-102-OAI-SEARCHBOT");
    assert.equal(x.severity, "High");
    const e = x.evidence[0];
    assert.equal(e.test, "robots.txt evaluation for OAI-SearchBot");
    assert.equal(e.requestedUrl, "https://example.test/robots.txt");
    assert.equal(e.httpResponse, "HTTP 200");
    assert.match(e.matchedRule ?? "", /Disallow: \/ \(line 2/);
    assert.equal(e.result, "fail");
    assert.match(e.timestamp, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(x.evidence[1].test, "OAI-SearchBot access simulation");
    assert.match(x.verificationMethod, /curl -s https:\/\/example\.test\/robots\.txt/);
  });

  it("a blocked training crawler is an Informational finding that costs no points", () => {
    const x = f("GEO-101-GPTBOT");
    assert.equal(x.severity, "Informational");
    assert.equal(x.pointsLost, 0);
    assert.match(x.explanation.whyItMatters, /train/);
  });

  it("a server/CDN refusal becomes a finding with the per-crawler HTTP evidence and the CDN-aware limit", () => {
    const x = f("GEO-120-SIMULATED-ACCESS");
    assert.equal(x.severity, "High");
    assert.ok(x.evidence.some((e) => /Googlebot access simulation/.test(e.test) && /HTTP 403 \(browser control: HTTP 200\)/.test(e.httpResponse ?? "")));
    assert.match(x.limitations ?? "", /simulation/);
  });

  it("partial credit is worded as partial, not as 'none found' (the Stage 4 wording bug)", () => {
    const x = f("GEO-401-STAT-DENSITY");
    assert.equal(x.testResult, "warn");
    assert.equal(x.title, "Few quantitative figures in page text");
    assert.doesNotMatch(x.explanation.whatTheResultMeans, /No quantitative figures/);
    assert.ok(!audit.criticalFlaws.some((p) => /contains no quantitative/.test(p.issue)));
  });

  it("orders by predefined severity, then points lost", () => {
    const rank = ["Critical", "High", "Medium", "Low", "Informational"];
    const sev = audit.findings!.map((x) => rank.indexOf(x.severity));
    assert.deepEqual(sev, [...sev].sort((a, b) => a - b));
  });

  it("priority fixes are the scored findings only (Informational ones are excluded)", () => {
    assert.ok(audit.criticalFlaws.length > 0);
    assert.ok(audit.criticalFlaws.every((p) => !p.issue.includes("GEO-101-GPTBOT")));
  });

  it("is deterministic for the same inputs and clock", () => {
    const a = buildFindings(audit.scoring!, { pageUrl: "https://example.test/", robotsStatus: 200, llmsStatus: 404, probes: null, now: NOW });
    const b = buildFindings(audit.scoring!, { pageUrl: "https://example.test/", robotsStatus: 200, llmsStatus: 404, probes: null, now: NOW });
    assert.deepEqual(a, b);
  });
});
