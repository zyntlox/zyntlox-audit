import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { collect, robotsVerdict } from "./collect";
import { parseArgs } from "./cli";
import { crawlSite, makeCrawlSeed } from "../engine/siteCrawl";

describe("robotsVerdict (RFC 9309)", () => {
  it("evaluates a readable robots.txt for our token, falling back to *", () => {
    const t = "User-agent: *\nDisallow: /private/\n";
    assert.equal(robotsVerdict(200, t, "/blog/a").allowed, true);
    const v = robotsVerdict(200, t, "/private/x");
    assert.equal(v.allowed, false);
    assert.match(v.rule ?? "", /disallow: \/private\//i);
  });
  it("uses our own group when present", () => {
    const t = "User-agent: *\nAllow: /\n\nUser-agent: ZyntloxAudit\nDisallow: /\n";
    assert.equal(robotsVerdict(200, t, "/").allowed, false);
  });
  it("4xx means no rules; 5xx or unreachable means closed", () => {
    assert.equal(robotsVerdict(404, null, "/").allowed, true);
    assert.equal(robotsVerdict(503, null, "/").allowed, false);
    assert.equal(robotsVerdict(0, null, "/").allowed, false);
  });
});

describe("--respect-robots", () => {
  const fakeFetch = (robots: string | null, status = 200) =>
    (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith("/robots.txt")) return robots === null ? new Response("", { status: 404 }) : new Response(robots, { status });
      return new Response("<html><head><title>t</title></head><body><h1>x</h1><p>text text text</p></body></html>", { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;

  it("does not request the page when robots.txt disallows it, and says why", async () => {
    let pageRequested = false;
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith("/robots.txt")) pageRequested = true;
      return fakeFetch("User-agent: *\nDisallow: /\n")(input, init);
    }) as typeof fetch;
    const r = await collect("https://site.test/", { respectRobots: true, fetchImpl: f, tlsProtocol: async () => null });
    assert.equal(r.ok, false);
    assert.equal(pageRequested, false);
    if (!r.ok) assert.match(r.blockedByRobots?.rule ?? "", /disallow: \//i);
  });

  it("fetches normally when allowed, and by default ignores robots.txt", async () => {
    const ok = await collect("https://site.test/", { respectRobots: true, fetchImpl: fakeFetch("User-agent: *\nAllow: /\n"), tlsProtocol: async () => null });
    assert.equal(ok.ok, true);
    const off = await collect("https://site.test/", { fetchImpl: fakeFetch("User-agent: *\nDisallow: /\n"), tlsProtocol: async () => null });
    assert.equal(off.ok, true);
  });

  it("the crawl leaves skipped URLs unfetched and counts them", async () => {
    const html = '<html><body><a href="/a">a</a><a href="/private/b">b</a><a href="/private/c">c</a></body></html>';
    const seen: string[] = [];
    const f = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response("<html><body>ok</body></html>", { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const crawl = await crawlSite(makeCrawlSeed(html, "https://site.test/"), { fetchImpl: f, allowUrl: async () => true, skipUrl: (u) => u.includes("/private/") });
    assert.equal(crawl.skippedByRobots, 2);
    assert.ok(seen.some((u) => u.endsWith("/a")));
    assert.ok(!seen.some((u) => u.includes("/private/")));
  });

  it("parses --respect-robots and --no-simulate", () => {
    const a = parseArgs(["https://x.test", "--respect-robots", "--no-simulate"]);
    assert.equal(a.respectRobots, true);
    assert.equal(a.simulate, false);
    const d = parseArgs(["https://x.test"]);
    assert.equal(d.respectRobots, false);
    assert.equal(d.simulate, true);
  });
});
