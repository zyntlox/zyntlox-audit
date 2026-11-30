import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { classifyProbe, probeCrawlers } from "./crawlerProbe";
import { CRAWLER_REGISTRY } from "./crawlerRegistry";

describe("registry integrity", () => {
  it("every entry is documented, dated and unique", () => {
    const tokens = new Set(CRAWLER_REGISTRY.map((c) => c.token));
    assert.equal(tokens.size, CRAWLER_REGISTRY.length);
    for (const c of CRAWLER_REGISTRY) {
      assert.match(c.docsUrl, /^https:\/\//);
      assert.match(c.lastVerified, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(c.purpose.length > 10);
      if (c.kind === "crawler") assert.ok(c.userAgent && c.userAgent.toLowerCase().includes(c.token.split("-")[0].toLowerCase()));
      else assert.equal(c.userAgent, null);
    }
  });
  it("keeps the distinctions the roadmap requires", () => {
    const by = (t: string) => CRAWLER_REGISTRY.find((c) => c.token === t)!;
    assert.equal(by("Google-Extended").kind, "control_token"); // not a crawler
    assert.equal(by("ChatGPT-User").robotsBehavior, "may_ignore_user_initiated");
    assert.ok(by("Claude-User") && by("Claude-SearchBot") && by("ClaudeBot"));
    assert.ok(by("GPTBot").category === "training" && by("OAI-SearchBot").category === "search");
  });
});

const raw = (status: number | null, extra: Partial<{ redirects: { url: string; status: number }[]; cdnHints: string[]; error: string }> = {}) => ({
  status, ms: 5, redirects: [], finalUrl: "https://x.test/", cdnHints: [], ...extra,
});

describe("classifyProbe", () => {
  const base = { kind: "crawler" as const, robotsState: "allowed" as const };
  it("2xx = Accessible", () => assert.equal(classifyProbe({ ...base, bot: raw(200), controlStatus: 200 }).status, "Accessible"));
  it("2xx after redirects = Redirected", () =>
    assert.equal(classifyProbe({ ...base, bot: raw(200, { redirects: [{ url: "http://x.test/", status: 301 }] }), controlStatus: 200 }).status, "Redirected"));
  it("403 for the bot but 200 for a browser = Blocked by server/CDN, naming the CDN header", () => {
    const r = classifyProbe({ ...base, bot: raw(403, { cdnHints: ["Cloudflare (cf-ray)"] }), controlStatus: 200 });
    assert.equal(r.status, "Blocked by server/CDN");
    assert.match(r.evidence, /HTTP 403.*HTTP 200.*Cloudflare/);
  });
  it("403 for everyone is a plain HTTP error, NOT a crawler block", () =>
    assert.equal(classifyProbe({ ...base, bot: raw(403), controlStatus: 403 }).status, "HTTP error"));
  it("403 with a failed control request cannot be confirmed as a block", () =>
    assert.equal(classifyProbe({ ...base, bot: raw(403), controlStatus: null }).status, "Inconclusive"));
  it("500 and 404 are HTTP errors", () => {
    assert.equal(classifyProbe({ ...base, bot: raw(500), controlStatus: 200 }).status, "HTTP error");
    assert.equal(classifyProbe({ ...base, bot: raw(404), controlStatus: 404 }).status, "HTTP error");
  });
  it("network failure is Inconclusive", () =>
    assert.equal(classifyProbe({ ...base, bot: raw(null, { error: "Request timed out." }), controlStatus: 200 }).status, "Inconclusive"));
  it("robots.txt disallow wins, and the HTTP result is still shown", () => {
    const r = classifyProbe({ kind: "crawler", robotsState: "blocked", bot: raw(200), controlStatus: 200 });
    assert.equal(r.status, "Blocked by robots.txt");
    assert.match(r.evidence, /HTTP 200/);
  });
  it("control tokens are Not tested", () =>
    assert.equal(classifyProbe({ kind: "control_token", robotsState: "allowed", bot: null, controlStatus: 200 }).status, "Not tested"));
});

describe("probeCrawlers against a real local server", () => {
  let server: http.Server;
  let base = "";
  const seen: string[] = [];
  before(async () => {
    server = http.createServer((req, res) => {
      const ua = String(req.headers["user-agent"] ?? "");
      seen.push(ua);
      if (req.url === "/loop") { res.statusCode = 302; res.setHeader("location", "/loop"); return res.end(); }
      if (req.url === "/old") { res.statusCode = 301; res.setHeader("location", "/"); return res.end(); }
      if (ua.includes("GPTBot")) { res.statusCode = 403; res.setHeader("cf-ray", "abc"); return res.end("blocked"); }
      if (ua.includes("PerplexityBot")) { res.statusCode = 503; return res.end(); }
      res.end("<html>ok</html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  const robots = { status: 200, rawText: "User-agent: ClaudeBot\nDisallow: /\n" };
  const find = (ps: Awaited<ReturnType<typeof probeCrawlers>>, t: string) => ps.find((p) => p.token === t)!;

  it("sends each crawler's own user agent plus one browser control, and classifies per bot", async () => {
    seen.length = 0;
    const ps = await probeCrawlers(`${base}/`, robots);
    assert.equal(ps.length, CRAWLER_REGISTRY.length);
    assert.ok(seen.some((u) => u.includes("GPTBot")) && seen.some((u) => u.includes("Windows NT")));

    assert.equal(find(ps, "GPTBot").status, "Blocked by server/CDN");
    assert.deepEqual(find(ps, "GPTBot").cdnHints, ["Cloudflare (cf-ray)"]);
    assert.equal(find(ps, "GPTBot").robots.state, "allowed");
    assert.equal(find(ps, "ClaudeBot").status, "Blocked by robots.txt");
    assert.equal(find(ps, "PerplexityBot").status, "HTTP error"); // 503 is not a refusal status
    assert.equal(find(ps, "Googlebot").status, "Accessible");
    assert.equal(find(ps, "Google-Extended").status, "Not tested");
    assert.equal(find(ps, "Google-Extended").httpStatus, null);
    const g = find(ps, "Bingbot");
    assert.equal(g.controlStatus, 200);
    assert.ok(g.responseMs !== null && g.testedAt.endsWith("Z"));
  });

  it("follows redirects and records them", async () => {
    const p = find(await probeCrawlers(`${base}/old`, robots), "Googlebot");
    assert.equal(p.status, "Redirected");
    assert.equal(p.redirects[0].status, 301);
  });

  it("a redirect loop is Inconclusive, not a hang", async () => {
    const p = find(await probeCrawlers(`${base}/loop`, robots, { maxRedirects: 3 }), "Googlebot");
    assert.equal(p.status, "Inconclusive");
    assert.match(p.evidence, /redirects/);
  });

  it("refuses redirect hops the safety check rejects", async () => {
    const p = find(await probeCrawlers(`${base}/old`, robots, { allowUrl: (u) => !u.endsWith("/") || u.endsWith("/old") }), "Googlebot");
    assert.equal(p.status, "Inconclusive");
    assert.match(p.evidence, /safety check/);
  });

  it("an unreadable robots.txt is reported as unknown, never folded into 'allowed'", async () => {
    const p = find(await probeCrawlers(`${base}/`, { status: 503, rawText: null }), "Googlebot");
    assert.equal(p.robots.state, "inconclusive");
    assert.match(p.evidence, /robots.txt permission is unknown/);
  });
});
