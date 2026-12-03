import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeHttp, median } from "./httpAnalysis";

type Route = { status: number; location?: string; headers?: Record<string, string> };

function fake(routes: Record<string, Route | "throw">) {
  const calls: string[] = [];
  const f = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (!r || r === "throw") throw new Error("network down");
    return new Response("", { status: r.status, headers: { ...(r.headers ?? {}), ...(r.location ? { location: r.location } : {}) } });
  }) as typeof fetch;
  return { f, calls };
}
const allow = async () => true;
const cert = async () => ({ authorized: true, authorizationError: null, validTo: "2027-01-01T00:00:00.000Z", daysLeft: 54, issuer: "Test CA" });
const run = (url: string, routes: Record<string, Route | "throw">) => {
  const { f, calls } = fake(routes);
  return analyzeHttp(url, { fetchImpl: f, allowUrl: allow, certImpl: cert, now: () => new Date("2026-11-08T00:00:00Z") }).then((r) => ({ r, calls }));
};

describe("analyzeHttp", () => {
  it("records the redirect chain, the final headers, latency samples, the http:// behaviour and the certificate", async () => {
    const { r } = await run("https://a.test/", {
      "https://a.test/": { status: 301, location: "https://www.a.test/" },
      "https://www.a.test/": { status: 200, headers: { "content-type": "text/html", "content-encoding": "br", "cache-control": "max-age=60", "x-robots-tag": "noindex", server: "nginx", "content-length": "5000" } },
      "http://www.a.test/": { status: 301, location: "https://www.a.test/" },
    });
    assert.equal(r.chainOutcome, "ok");
    assert.equal(r.redirectCount, 1);
    assert.deepEqual(r.chain.map((h) => h.status), [301, 200]);
    assert.equal(r.finalUrl, "https://www.a.test/");
    assert.equal(r.finalStatus, 200);
    assert.equal(r.contentType, "text/html");
    assert.equal(r.contentEncoding, "br");
    assert.equal(r.cacheControl, "max-age=60");
    assert.equal(r.xRobotsTag, "noindex");
    assert.equal(r.contentLength, 5000);
    assert.equal(r.latencySamplesMs.length, 3);
    assert.deepEqual(r.httpProbe, { reached: true, firstStatus: 301, firstLocation: "https://www.a.test/", reachedHttps: true, finalStatus: 301 });
    assert.equal(r.cert?.authorized, true);
  });

  it("detects a redirect loop instead of following it forever", async () => {
    const { r, calls } = await run("https://a.test/a", {
      "https://a.test/a": { status: 302, location: "https://a.test/b" },
      "https://a.test/b": { status: 302, location: "https://a.test/a" },
    });
    assert.equal(r.chainOutcome, "loop");
    assert.equal(r.finalStatus, null);
    assert.ok(calls.filter((c) => c === "https://a.test/a").length === 1);
  });

  it("stops a very long chain", async () => {
    const routes: Record<string, Route> = {};
    for (let i = 0; i < 20; i++) routes[`https://a.test/${i}`] = { status: 302, location: `https://a.test/${i + 1}` };
    const { r } = await run("https://a.test/0", routes);
    assert.equal(r.chainOutcome, "too_many");
  });

  it("reports an http:// page that answers 200 without redirecting", async () => {
    const { r } = await run("https://a.test/", { "https://a.test/": { status: 200 }, "http://a.test/": { status: 200 } });
    assert.equal(r.httpProbe?.reachedHttps, false);
    assert.equal(r.httpProbe?.finalStatus, 200);
  });

  it("a closed port 80 is recorded as not reached, never as a failure of the site", async () => {
    const { r } = await run("https://a.test/", { "https://a.test/": { status: 200 }, "http://a.test/": "throw" });
    assert.equal(r.httpProbe?.reached, false);
  });

  it("never requests an address the allow hook refuses", async () => {
    const { f, calls } = fake({ "https://a.test/": { status: 302, location: "http://169.254.169.254/latest" } });
    const r = await analyzeHttp("https://a.test/", { fetchImpl: f, allowUrl: async (u) => !u.includes("169.254"), certImpl: cert });
    assert.ok(!calls.some((c) => c.includes("169.254")));
    assert.equal(r.chainOutcome, "blocked");
  });

  it("network failure never throws and is not a clean result", async () => {
    const { r } = await run("https://a.test/", {});
    assert.equal(r.chainOutcome, "error");
    assert.equal(r.finalStatus, null);
  });

  it("median is stable", () => {
    assert.equal(median([300, 100, 200]), 200);
    assert.equal(median([]), null);
  });

  it("probes one made-up path on the final origin, records the first answer, then follows its redirect to see where it ends", async () => {
    const { r, calls } = await run("https://a.test/", {
      "https://a.test/": { status: 200, headers: { "content-type": "text/html" } },
      "http://a.test/": { status: 301, location: "https://a.test/" },
      "https://a.test/zyntlox-404-probe-7f3a9c/": { status: 302, location: "https://a.test/" },
    });
    assert.deepEqual(r.notFoundProbe, { url: "https://a.test/zyntlox-404-probe-7f3a9c/", outcome: "ok", status: 302, location: "https://a.test/", followed: { finalStatus: 200, finalUrl: "https://a.test/", hops: 1 } });
    assert.equal(calls.filter((c) => c.includes("zyntlox-404-probe")).length, 1);
  });

  it("reports an unreachable probe as an error, not as a status", async () => {
    const { r } = await run("https://a.test/", {
      "https://a.test/": { status: 200, headers: { "content-type": "text/html" } },
      "http://a.test/": { status: 301, location: "https://a.test/" },
      "https://a.test/zyntlox-404-probe-7f3a9c/": "throw",
    });
    assert.equal(r.notFoundProbe?.status, null);
    assert.notEqual(r.notFoundProbe?.outcome, "ok");
  });
});
