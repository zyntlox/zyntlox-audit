# Scanner (many domains, one process)

`scripts/scan.ts` audits tens of thousands to millions of domains. The older `scripts/batch-audit.ts` starts one process per site, which suits 100-200 hand-picked sites but not this.

```
npx tsx scripts/scan.ts --list tranco.csv --mode light --out data --scanner github --date 2026-12-20 --shard 0/20 --concurrency 200
```

| Option | Meaning |
|---|---|
| `--list` | One domain per line, or `rank,domain` (Tranco format). `www.` is dropped, duplicates are removed. |
| `--mode light` | The command line's own audit of the start page (`--max-pages 1`), robots.txt obeyed for our crawler, simulated crawler requests on. |
| `--mode delta` | Three requests: robots.txt first (nothing else is requested if it disallows our crawler or cannot be read), then the start page and /llms.txt. No simulated requests. Keeps the robots.txt and llms.txt text, per-crawler verdicts, Content-Signal/Content-Usage lines, sitemap addresses, selected response headers and timings, and facts read from the start page's HTML (title, description, language, canonical, meta robots, Open Graph, heading and link counts, readable text size, JSON-LD types). The HTML itself is not kept. |
| `--no-retry` | Skip the second try for network failures (see below). |
| `--scanner` | `github`, `aws` or `local`. Written into every row, because the same site can answer differently to different IP ranges. |
| `--shard i/n` | Take every n-th domain starting at i, so n jobs can split one list. |
| `--deep-rank N --deep-pages M` | Light mode: domains ranked 1..N get M pages instead of `--pages` (for example `--pages 3 --deep-rank 10000 --deep-pages 10`: the top 10,000 get 10 pages, the rest 3). Off by default. |
| `--pages` | Light mode only: pages per domain, the start page included (default 1, at most 50). Delta mode always reads only the start page. |
| `--concurrency` | Domains in flight at once (default 50, at most 500). Each domain is one host, so no host gets parallel requests. |
| `--chunk` | Records per output file (default 500). |
| `--limit` | Only the first N domains of the shard (for a benchmark). |

## Output
`<out>/<date>/<mode>/chunk-<shard>-<n>.ndjson.gz` holds one full record per domain (the evidence). `summary-<shard>.csv` holds one row per domain. A summary row is written only after its chunk is on disk, so a stopped run resumes with no gaps: run the same command again and finished domains are skipped.

Statuses: `ok`, `blocked_by_robots` (robots.txt was read and disallows our crawler; nothing else was requested), `robots_unavailable` (robots.txt could not be read: network error, timeout or HTTP 5xx; RFC 9309 treats that as closed), `unreachable` (the start page was refused or failed; this includes servers that refuse datacenter IP addresses), `error`.

## Time limits
Per request: the website's short limits (not the command line's 120 s). Per domain: 90 s in light mode, 30 s in delta mode.

## Measured so far
On a local test page (no network wait): 200 audits, 50 at a time, in one process: 42 audits/s, 0.011 CPU-seconds per audit, 209 MB resident. Real sites have bigger pages and real network delay, so this only shows that CPU is not the limit. The real figure comes from a 1,000-domain run on the target machine.

## Depth policy (decided by the owner)
The top ~1-2M domains (tier A) get 10 pages per light scan; everything else gets 1 or 2. Rough cost of depth, per domain (estimate): 1 page ≈ 35 requests, 10 pages ≈ 80, 50 pages ≈ 280, 500 pages ≈ 2,500.

## Retry pass and attempts
After the main pass, every domain whose request failed on the network (`failure` = `network`: timeout, connection error, an audit that gave no answer) is tried once more, at a quarter of the concurrency. The retry is written as a new row with `attempt` 2; per domain the highest attempt is the one that counts. A refusal (`failure` = `http`, for example HTTP 403) is not retried. Running the same command again does nothing more once every domain has its final row.
