# Changelog

Each public release is a snapshot of the engine at one ZGI version. The history of the scoring method itself is in [docs/zgi-methodology.md](docs/zgi-methodology.md).

## ZGI 3.7, CLI 0.4.0

- 120 tests (26 scored, 94 reported without a score), up from 59. The new tests are informational: they are measured and shown, never scored. The history of the scoring method is in [docs/zgi-methodology.md](docs/zgi-methodology.md).
- Simulated per-crawler requests now cover 29 crawlers.
- `--max-pages` now defaults to 500 and accepts up to 10,000.
- New options: `--respect-robots` (obey `robots.txt` for our crawler `ZyntloxAudit`, per RFC 9309), `--no-simulate`, `--probe-all` and `--browser` (rendered text and accessibility tree through your own Chrome, needs `playwright-core`).
- The command line no longer uses short request time limits; a request may take up to 120 seconds.
- Output piped through a shell is no longer cut at 64 KiB.

## ZGI 2.7, CLI 0.1.0 (first public release)

- The audit engine: 59 tests (28 scored), the scoring calculation, a `robots.txt` parser (RFC 9309), simulated per-crawler requests, HTTP and TLS checks, sitemap analysis, a multi-page crawl and structured-data analysis.
- The terminal program `zyntlox-audit` with `--json`, `--min-score`, `--no-probe`, `--max-pages` and `--no-color`.
- New in ZGI 2.7 (both informational, no score change): `robots.txt` size against the 500 KiB limit, and `nosnippet` / `max-snippet:0` in the meta tag or `X-Robots-Tag` header. Crawler-access checks that are not crawlers (TLS, redirects, headers) are no longer counted as bots in comparisons.
