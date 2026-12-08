import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { isUndiciAssertion, doneDomains, failureClass, latestRows, parseDomainList, reclassify, parseScanArgs, parseShard, runScan, scanDelta, summaryRow, SUMMARY_HEADER, type DomainEntry, type ScanOptions, type ScanRecord } from "./scan";

const rec = (d: DomainEntry, over: Partial<ScanRecord> = {}): ScanRecord => ({
  domain: d.domain, rank: d.rank, date: "2026-12-20", mode: "light", scanner: "github", zgiVersion: "3.7", cliVersion: "0.4.0", status: "ok", durationMs: 1500, attempt: 1, ...over,
});

describe("domain list", () => {
  it("reads domain and rank,domain lines, lowercases, drops duplicates and reports bad lines", () => {
    const { domains, errors } = parseDomainList("# top\n1,Google.com\n2,https://www.Example.org/path\nexample.org\nnot a domain\n3,a,b\n");
    assert.deepEqual(domains, [{ domain: "google.com", rank: 1 }, { domain: "example.org", rank: 2 }]);
    assert.equal(errors.length, 2);
  });
});

describe("options", () => {
  it("parses shard and refuses nonsense", () => {
    assert.deepEqual(parseShard("2/20"), { index: 2, count: 20 });
    assert.equal(parseShard("20/20"), null);
    assert.equal(parseShard("x"), null);
  });
  it("applies defaults and validates", () => {
    const o = parseScanArgs(["--list", "d.txt", "--mode", "delta", "--scanner", "aws", "--shard", "1/4", "--concurrency", "80"], "2026-12-20") as ScanOptions;
    assert.equal(o.mode, "delta"); assert.equal(o.scanner, "aws"); assert.equal(o.concurrency, 80); assert.equal(o.date, "2026-12-20");
    assert.equal((parseScanArgs(["--list", "d.txt"], "2026-12-20") as ScanOptions).pages, 1);
    assert.equal((parseScanArgs(["--list", "d.txt", "--pages", "10"], "2026-12-20") as ScanOptions).pages, 10);
    assert.ok("error" in (parseScanArgs(["--list", "d.txt", "--pages", "51"]) as { error: string }));
    assert.ok("error" in parseScanArgs([], "2026-12-20"));
    assert.ok("error" in (parseScanArgs(["--list", "x", "--mode", "deep"]) as { error: string }));
    assert.ok("error" in (parseScanArgs(["--list", "x", "--concurrency", "9999"]) as { error: string }));
  });
});

describe("summary rows", () => {
  it("light rows carry the pillars and the bots; refused sites keep an empty score", () => {
    const ok = rec({ domain: "a.com", rank: 5 }, {
      result: { score: 91, pagesTested: 1, categories: [{ label: "Crawler access", score: 100 }, { label: "Entity graph", score: null }, { label: "Machine context", score: 80 }, { label: "Citability", score: 40 }], crawlerProbes: [{ token: "GPTBot", robots: { state: "blocked" }, status: "Accessible" }] },
    });
    const cols = summaryRow(ok).split(",");
    assert.equal(cols.length, SUMMARY_HEADER.split(",").length);
    assert.deepEqual(cols.slice(0, 8), ["a.com", "5", "ok", "91", "100", "", "80", "40"]);
    assert.equal(cols[8], "GPTBot");
    const refused = summaryRow(rec({ domain: "b.com", rank: null }, { status: "unreachable", error: "HTTP 403" })).split(",");
    assert.deepEqual(refused.slice(0, 4), ["b.com", "", "unreachable", ""]);
  });
  it("delta rows carry the robots verdicts and the hash", () => {
    const r = rec({ domain: "c.com", rank: 9 }, { mode: "delta", result: { botsBlockedByRobots: ["GPTBot", "CCBot"], robotsStatus: 200, robotsSha256: "abc", llmsTxtStatus: 404 } });
    const cols = summaryRow(r).split(",");
    assert.equal(cols.length, SUMMARY_HEADER.split(",").length);
    assert.equal(cols[8], "GPTBot;CCBot"); assert.equal(cols[10], "200"); assert.equal(cols[11], "abc");
  });
});

describe("runScan", () => {
  const base = (out: string, over: Partial<ScanOptions> = {}): ScanOptions => ({ list: "x", out, date: "2026-12-20", mode: "light", scanner: "github", concurrency: 3, shard: { index: 0, count: 1 }, limit: 0, chunk: 2, pages: 1, retry: false, ...over });
  const list: DomainEntry[] = Array.from({ length: 7 }, (_, i) => ({ domain: `d${i}.com`, rank: i + 1 }));

  it("writes chunks then summary rows, and a second run skips what is done", async () => {
    const out = mkdtempSync(join(tmpdir(), "scan-"));
    let calls = 0;
    const fake = async (d: DomainEntry) => { calls++; return rec(d, { result: { score: 80, categories: [] } }); };
    await runScan(list, base(out), fake, () => {});
    assert.equal(calls, 7);
    const dir = join(out, "2026-12-20", "light");
    const chunks = readdirSync(dir).filter((f) => f.endsWith(".ndjson.gz"));
    assert.equal(chunks.length, 4); // 2+2+2+1
    const lines = chunks.flatMap((c) => gunzipSync(readFileSync(join(dir, c))).toString().trim().split("\n"));
    assert.equal(lines.length, 7);
    assert.equal(doneDomains(dir).size, 7);
    await runScan(list, base(out), fake, () => {});
    assert.equal(calls, 7);
  });

  it("a shard only takes its own domains", async () => {
    const out = mkdtempSync(join(tmpdir(), "scan-"));
    const seen: string[] = [];
    await runScan(list, base(out, { shard: { index: 1, count: 3 } }), async (d) => { seen.push(d.domain); return rec(d); }, () => {});
    assert.deepEqual(seen.sort(), ["d1.com", "d4.com"]);
  });

  it("--limit caps the shard", async () => {
    const out = mkdtempSync(join(tmpdir(), "scan-"));
    const seen: string[] = [];
    await runScan(list, base(out, { limit: 3 }), async (d) => { seen.push(d.domain); return rec(d); }, () => {});
    assert.equal(seen.length, 3);
  });
});

describe("delta scan", () => {
  const O = { date: "2026-12-20", scanner: "local" as const };
  const page = `<!doctype html><html lang="en"><head><title>Example</title><meta name="description" content="An example."><link rel="canonical" href="https://example.com/"><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Ex"},{"@type":"WebSite"}]}</script></head><body><main><h1>Hi</h1><p>Hello there, this is the page.</p></main></body></html>`;
  const site = (robots: string | number, log: string[] = []) => (async (url: string | URL | Request) => {
    const u = String(url);
    log.push(u);
    if (u.endsWith("/robots.txt")) return typeof robots === "number" ? new Response("", { status: robots }) : new Response(robots, { status: 200 });
    if (u.endsWith("/llms.txt")) return new Response("# Example\n> docs", { status: 200 });
    return new Response(page, { status: 200, headers: { server: "nginx", "content-type": "text/html" } });
  }) as typeof fetch;

  it("keeps robots.txt, llms.txt, headers and what the start page says about itself", async () => {
    const robots = "User-agent: GPTBot\nDisallow: /\nContent-Signal: ai-train=no, search=yes\nSitemap: https://example.com/sitemap.xml\n";
    const r = await scanDelta({ domain: "example.com", rank: 1 }, O, { fetchImpl: site(robots) });
    assert.equal(r.status, "ok");
    const res = r.result as Record<string, any>;
    assert.ok(res.botsBlockedByRobots.includes("GPTBot")); assert.ok(!res.botsBlockedByRobots.includes("ClaudeBot"));
    assert.equal(res.robotsTxt, robots); assert.match(res.robotsSha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(res.contentSignal, ["ai-train=no, search=yes"]);
    assert.deepEqual(res.sitemaps, ["https://example.com/sitemap.xml"]);
    assert.equal(res.llmsTxtStatus, 200); assert.equal(res.llmsTxt, "# Example\n> docs");
    assert.equal(res.headers.server, "nginx");
    assert.equal(res.page.title, "Example"); assert.equal(res.page.lang, "en");
    assert.deepEqual(res.page.jsonLdTypes, ["Organization", "WebSite"]);
    assert.ok(res.page.wordCount > 0);
  });

  it("reads robots.txt first and requests nothing else when it disallows our crawler", async () => {
    const log: string[] = [];
    const r = await scanDelta({ domain: "closed.com", rank: 2 }, O, { fetchImpl: site("User-agent: *\nDisallow: /\n", log) });
    assert.equal(r.status, "blocked_by_robots");
    assert.equal(log.length, 1);
    assert.ok(log[0].endsWith("/robots.txt"));
  });

  it("an unreadable robots.txt is robots_unavailable, and a network failure is worth another try", async () => {
    const log: string[] = [];
    const r5 = await scanDelta({ domain: "five.com", rank: 3 }, O, { fetchImpl: site(503, log) });
    assert.equal(r5.status, "robots_unavailable"); assert.equal(log.length, 1); assert.equal(failureClass(r5), "http");
    const down = await scanDelta({ domain: "down.invalid", rank: null }, O, { fetchImpl: (async () => { throw new Error("boom"); }) as typeof fetch });
    assert.equal(down.status, "robots_unavailable"); assert.equal(failureClass(down), "network");
  });

  it("a 404 robots.txt means no rules; an unreachable start page is reported with its llms.txt status", async () => {
    const fetchImpl = (async (url: string | URL | Request) => String(url).endsWith("/robots.txt") ? new Response("", { status: 404 }) : String(url).endsWith("/llms.txt") ? new Response("", { status: 404 }) : new Response("no", { status: 403 })) as typeof fetch;
    const r = await scanDelta({ domain: "refuse.com", rank: 4 }, O, { fetchImpl });
    assert.equal(r.status, "unreachable"); assert.equal(failureClass(r), "http");
    assert.equal((r.result as Record<string, unknown>).llmsTxtStatus, 404);
  });
});

describe("retry pass", () => {
  it("retries only network failures, once, at a quarter of the concurrency, and the second row wins", async () => {
    const out = mkdtempSync(join(tmpdir(), "scan-"));
    const o: ScanOptions = { list: "x", out, date: "2026-12-20", mode: "delta", scanner: "github", concurrency: 8, shard: { index: 0, count: 1 }, limit: 0, chunk: 100, pages: 1, retry: true };
    const list: DomainEntry[] = ["a.com", "b.com", "c.com", "d.com"].map((domain, i) => ({ domain, rank: i + 1 }));
    const tries = new Map<string, number>();
    let live = 0, peakRetry = 0, inRetry = false;
    const fake = async (d: DomainEntry) => {
      tries.set(d.domain, (tries.get(d.domain) ?? 0) + 1);
      const second = tries.get(d.domain)! > 1;
      if (second) { inRetry = true; live++; peakRetry = Math.max(peakRetry, live); await new Promise((r) => setTimeout(r, 5)); live--; }
      if (d.domain === "a.com") return rec(d, { mode: "delta", status: "robots_unavailable", result: { robotsStatus: 0 } });          // network, recovers
      if (d.domain === "b.com") return rec(d, { mode: "delta", status: "unreachable", error: "The page returned HTTP 403." });          // refusal, not retried
      if (d.domain === "c.com") return rec(d, { mode: "delta", status: second ? "ok" : "error", ...(second ? {} : { error: "no answer" }) });
      return rec(d, { mode: "delta", status: "ok" });
    };
    await runScan(list, o, async (d) => { const r = await fake(d); return r.domain === "a.com" && (tries.get("a.com") ?? 0) > 1 ? { ...r, status: "ok" as const, result: { robotsStatus: 200 } } : r; }, () => {});
    assert.equal(tries.get("a.com"), 2); assert.equal(tries.get("c.com"), 2);
    assert.equal(tries.get("b.com"), 1); assert.equal(tries.get("d.com"), 1);
    assert.ok(inRetry && peakRetry <= 2);
    const dir = join(out, "2026-12-20", "delta");
    const latest = latestRows(dir);
    assert.equal(latest.get("a.com")?.attempt, 2); assert.equal(latest.get("a.com")?.failure, "");
    assert.equal(latest.get("b.com")?.attempt, 1); assert.equal(latest.get("b.com")?.failure, "http");
    // a second run changes nothing: nothing is left to retry
    await runScan(list, o, async (d) => { tries.set(d.domain, 99); return rec(d); }, () => {});
    assert.equal(tries.get("a.com"), 2);
  });
});

describe("robots status", () => {
  it("keeps 'robots.txt could not be read' apart from 'robots.txt disallows us'", () => {
    const d = { domain: "a.com", rank: 1 };
    const no = rec(d, { status: "blocked_by_robots", result: { blockedByRobots: { rule: "robots.txt unavailable (HTTP network error)", robotsStatus: 0 } } });
    assert.equal(reclassify(no).status, "robots_unavailable");
    const yes = rec(d, { status: "blocked_by_robots", result: { blockedByRobots: { rule: "Disallow: / (line 2, inherited from User-agent: *)", robotsStatus: 200 } } });
    assert.equal(reclassify(yes).status, "blocked_by_robots");
    assert.equal(reclassify(rec(d)).status, "ok");
    const cols = summaryRow(no).split(",");
    assert.equal(cols[10], "0");
  });
});

describe("depth by rank", () => {
  it("parses --deep-rank/--deep-pages and needs both", () => {
    const base = ["--list", "l.txt"];
    const o = parseScanArgs([...base, "--pages", "3", "--deep-rank", "10000", "--deep-pages", "10"]);
    assert.ok(!("error" in o));
    if (!("error" in o)) { assert.equal(o.deepRank, 10000); assert.equal(o.deepPages, 10); assert.equal(o.pages, 3); }
    assert.ok("error" in parseScanArgs([...base, "--deep-rank", "10000"]));
    assert.ok("error" in parseScanArgs([...base, "--deep-pages", "99"]));
  });
  it("top-ranked domains get the deep page count, the rest the normal one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deep-"));
    const seen: Record<string, number> = {};
    const fake = async (d: { domain: string; rank: number | null }, o: { pages: number }) => {
      seen[d.domain] = o.pages;
      return { domain: d.domain, rank: d.rank, date: "2026-12-14", mode: "light", scanner: "local", zgiVersion: "x", cliVersion: "x", attempt: 1, status: "ok", durationMs: 1, result: {} } as never;
    };
    const o = parseScanArgs(["--list", "l", "--out", dir, "--date", "2026-12-14", "--pages", "3", "--deep-rank", "100", "--deep-pages", "10"]);
    assert.ok(!("error" in o));
    if ("error" in o) return;
    await runScan([{ domain: "big.com", rank: 5 }, { domain: "small.com", rank: 5000 }, { domain: "none.com", rank: null }], o, fake as never, () => {});
    assert.deepEqual(seen, { "big.com": 10, "small.com": 3, "none.com": 3 });
  });
});

describe("crash guard", () => {
  it("recognises the undici parser assertion and nothing else", () => {
    const a = Object.assign(new Error("false == true"), { code: "ERR_ASSERTION", stack: "AssertionError [ERR_ASSERTION]: false == true\n    at Parser.finish (node:internal/deps/undici/undici:6229:9)" });
    assert.ok(isUndiciAssertion(a));
    assert.ok(!isUndiciAssertion(Object.assign(new Error("x"), { code: "ERR_ASSERTION", stack: "at somewhere/else.ts:1" })));
    assert.ok(!isUndiciAssertion(new Error("boom")));
    assert.ok(!isUndiciAssertion(null));
  });
});
