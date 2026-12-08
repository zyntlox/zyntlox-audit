import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyze, readTable } from "./analyze";

const H = "domain,rank,status,score,crawler_access,entity_graph,machine_context,citability,bots_blocked_by_robots,bots_blocked_by_server,robots_status,seconds,scan_date,mode,zgi_version,scanner,failure,attempt";
const row = (d: string, rank: number, st: string, score: string, blocked = "", server = "", ent = "50") => `${d},${rank},${st},${score},80,${ent},40,20,${blocked},${server},200,3,2026-12-07,light,3.7,github,,1`;

describe("analyze", () => {
  const t = [H, row("a.com", 5, "ok", "90", "GPTBot;CCBot"), row("b.com", 50, "ok", "30", "GPTBot", "ClaudeBot", ""), row("c.com", 20000, "ok", "60"), row("d.com", 30, "blocked_by_robots", ""), row("e.com", 40, "unreachable", "")].join("\n");
  const out = analyze(readTable(t));
  it("counts statuses and says what each share is of", () => {
    assert.match(out, /\| ok \| 3 \| 60\.0% \|/);
    assert.match(out, /\| blocked_by_robots \| 1 \| 20\.0% \|/);
    assert.match(out, /audited sites, n = 3/);
  });
  it("per-token shares are of audited sites", () => {
    assert.match(out, /\| GPTBot \| 2 \| 66\.7% \|/);
    assert.match(out, /\| CCBot \| 1 \| 33\.3% \|/);
    assert.match(out, /At least one crawler token disallowed in robots\.txt: \*\*66\.7%\*\*/);
  });
  it("entity pillar empty is not counted as zero", () => {
    assert.match(out, /entity_graph \| 50 \| 66\.7% of audited/);
  });
  it("rank bands", () => {
    assert.match(out, /\| 1 to 10,000 \| 2 \| 100\.0% \|/);
    assert.match(out, /\| 10,001 to 100,000 \| 1 \| 0\.0% \|/);
  });
  it("server refusals are labelled as simulated", () => {
    assert.match(out, /simulated crawler request was refused[^.]*: 33\.3%/);
  });
  it("an empty table does not crash", () => assert.ok(analyze(readTable(H + "\n")).includes("0 domains")));
});
