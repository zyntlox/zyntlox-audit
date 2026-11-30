# Changelog

Each public release is a snapshot of the engine at one ZGI version. The history of the scoring method itself is in [docs/zgi-methodology.md](docs/zgi-methodology.md).

## ZGI 2.7, CLI 0.1.0 (first public release)

- The audit engine: 59 tests (28 scored), the scoring calculation, a `robots.txt` parser (RFC 9309), simulated per-crawler requests, HTTP and TLS checks, sitemap analysis, a multi-page crawl and structured-data analysis.
- The terminal program `zyntlox-audit` with `--json`, `--min-score`, `--no-probe`, `--max-pages` and `--no-color`.
- New in ZGI 2.7 (both informational, no score change): `robots.txt` size against the 500 KiB limit, and `nosnippet` / `max-snippet:0` in the meta tag or `X-Robots-Tag` header. Crawler-access checks that are not crawlers (TLS, redirects, headers) are no longer counted as bots in comparisons.
