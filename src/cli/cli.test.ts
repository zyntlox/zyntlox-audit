import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { collect, extractJsonLd, htmlToText, parseSitemaps } from "./collect";
import { parseArgs, render } from "./cli";
import { computeZgiMathematicalAudit, CrawlerDataUnavailableError } from "../engine/zgiEngine";

const PAGE = `<html><head><script type="application/ld+json">{"@type":"Organization","sameAs":["https://x.test/a"]}</script>
<script>var x = "50%"</script></head><body><h1>Acme</h1><p>Cut costs by 40%, save $1200 and reach 12,000 users.</p></body></html>`;

function fakeFetch(routes: Record<string, { status: number; body?: string } | "throw">): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    const path = new URL(url).pathname;
    const r = routes[path];
    if (!r || r === "throw") throw new Error("network");
    const res = new Response(r.body ?? "", { status: r.status });
    Object.defineProperty(res, "url", { value: url });
    return res;
  }) as typeof fetch;
}
const tls = async () => "TLS 1.3";

describe("collect", () => {
  it("gathers robots, llms.txt, schemas and page text from plain fetches", async () => {
    const r = await collect("acme.test", {
      tlsProtocol: tls,
      fetchImpl: fakeFetch({
        "/": { status: 200, body: PAGE },
        "/robots.txt": { status: 200, body: "User-agent: *\nAllow: /\nSitemap: https://acme.test/s.xml\n" },
        "/llms.txt": { status: 404 },
      }),
    });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.forensic.robots.sitemapsFound[0], "https://acme.test/s.xml");
    assert.equal(r.forensic.llmsTxt.status, 404);
    assert.equal(r.forensic.server.tlsProtocol, "TLS 1.3");
    assert.equal(r.forensic.schemas.length, 1);
    assert.doesNotMatch(r.text, /var x/); // script content is not page text

    const audit = computeZgiMathematicalAudit(r.finalUrl, r.forensic, r.text);
    assert.equal(audit.checks.find((c) => c.id === "schema_org")!.status, "pass");
    assert.equal(audit.scoring!.tests.find((t) => t.key === "stats_density")!.credit, 0.6); // 3 figures of 5
  });

  it("an unreachable robots.txt makes the audit refuse to score (never 'allowed')", async () => {
    const r = await collect("https://acme.test/", {
      tlsProtocol: tls,
      fetchImpl: fakeFetch({ "/": { status: 200, body: PAGE }, "/robots.txt": "throw", "/llms.txt": { status: 404 } }),
    });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.forensic.robots.status, 0);
    assert.throws(() => computeZgiMathematicalAudit(r.finalUrl, r.forensic, r.text), CrawlerDataUnavailableError);
  });

  it("a page that blocks us (403) is an error, not an empty audit", async () => {
    const r = await collect("https://acme.test/", { tlsProtocol: tls, fetchImpl: fakeFetch({ "/": { status: 403 } }) });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /HTTP 403/);
  });

  it("rejects an invalid URL", async () => {
    assert.equal((await collect("http://", {})).ok, false);
  });
});

describe("helpers", () => {
  it("extractJsonLd flags invalid JSON instead of dropping it", () => {
    assert.equal(extractJsonLd(`<script type="application/ld+json">{bad</script>`).length, 1);
  });
  it("htmlToText drops scripts and tags", () => assert.equal(htmlToText("<script>a</script><p>Hi <b>there</b></p>"), "Hi there"));
  it("parseSitemaps is case-insensitive", () => assert.deepEqual(parseSitemaps("SITEMAP: https://a/b.xml"), ["https://a/b.xml"]));
});

describe("parseArgs", () => {
  it("parses url and options", () => {
    const a = parseArgs(["example.com", "--json", "--min-score", "80"]);
    assert.deepEqual([a.url, a.json, a.minScore], ["example.com", true, 80]);
  });
  it("rejects bad --min-score, unknown options and two URLs", () => {
    assert.ok(parseArgs(["x", "--min-score", "abc"]).error);
    assert.ok(parseArgs(["x", "--min-score", "101"]).error);
    assert.ok(parseArgs(["--nope"]).error);
    assert.ok(parseArgs(["a", "b"]).error);
  });
  it("color only on a TTY and without NO_COLOR", () => {
    assert.equal(parseArgs(["x"], true, {}).color, true);
    assert.equal(parseArgs(["x"], true, { NO_COLOR: "1" }).color, false);
    assert.equal(parseArgs(["x"], false, {}).color, false);
  });
});

describe("render", () => {
  it("prints score, test ids and evidence without color codes when color is off", async () => {
    const r = await collect("https://acme.test/", {
      tlsProtocol: tls,
      fetchImpl: fakeFetch({ "/": { status: 200, body: PAGE }, "/robots.txt": { status: 200, body: "User-agent: GPTBot\nDisallow: /\n" }, "/llms.txt": { status: 404 } }),
    });
    assert.ok(r.ok);
    if (!r.ok) return;
    const out = render(computeZgiMathematicalAudit(r.finalUrl, r.forensic, r.text), r.finalUrl, r.notes, false);
    assert.match(out, /ZGI score\s+\d+ \/ 100/);
    assert.match(out, /GEO-101-GPTBOT/);
    assert.match(out, /line 2/);
    assert.doesNotMatch(out, /\x1b\[/);
  });
});

describe("parseArgs --max-pages", () => {
  it("accepts 1 to 10000 and rejects the rest", () => {
    assert.equal(parseArgs(["a.com", "--max-pages", "10"]).maxPages, 10);
    assert.match(parseArgs(["a.com", "--max-pages", "0"]).error ?? "", /--max-pages/);
    assert.match(parseArgs(["a.com", "--max-pages", "10001"]).error ?? "", /--max-pages/);
    assert.match(parseArgs(["a.com", "--max-pages", "x"]).error ?? "", /--max-pages/);
    assert.equal(parseArgs(["a.com", "--max-pages", "500"]).maxPages, 500);
    assert.equal(parseArgs(["a.com"]).maxPages, undefined);
  });
});

describe("parseArgs --probe-all", () => {
  it("is off by default and on with the flag", () => {
    assert.equal(parseArgs(["a.com"]).probeAll, false);
    assert.equal(parseArgs(["a.com", "--probe-all"]).probeAll, true);
  });
});

import { existsSync, readFileSync } from "node:fs";
import { CLI_VERSION } from "./cli";
describe("CLI version", () => {
  it("package.json and the CLI report the same version", () => {
    // The package file sits one folder above src/ here and two above src/cli/ in the public layout.
    const file = ["../package.json", "../../package.json"].map((p) => new URL(p, import.meta.url)).find((u) => existsSync(u));
    assert.ok(file, "package.json not found");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).version, CLI_VERSION);
  });
});
