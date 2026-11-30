# zyntlox-audit

A deterministic check of whether a website can be reached, read and cited by AI search and answer engines, from the terminal. This repository is a released snapshot: **ZGI 2.7, CLI 0.1.0**. The audit at zyntlox.com may include newer tests, so results can differ.

It reads a site's `robots.txt`, `/llms.txt`, structured data and page text, and computes a **ZGI score (0–100)** with a fixed, versioned method. It also sends one request per AI crawler user agent to show how the server answers (status, time, redirects). Every check has a stable ID and shows its evidence. **No AI model writes any score or finding**, so the same site state gives the same result.

## Run it

Needs Node.js 20 or newer. It is not published on npm; run it from this repository:

```
git clone <this repository>
cd zyntlox-audit
npm install
npm run build
node dist/cli.js https://example.com
```

## Options

```
--json             Print the result as JSON
--min-score <n>    Exit with code 1 if the score is below n
--no-probe         Skip the simulated per-crawler requests (robots.txt only)
--no-color         Disable colors
```

Exit codes: `0` ok · `1` score below `--min-score` · `2` could not audit (site unreachable, page blocked the request, or `robots.txt` could not be read).

## How the score works

Every test has a weight, a severity and a result (pass, warn, fail, inconclusive, not applicable, not tested). Only tests that apply and ran are scored; the rest appear in a separate coverage figure and are never counted as passed. Category scores add up to the ZGI. The definition, test IDs and the parts that are judgement calls rather than measurements are in [docs/zgi-methodology.md](docs/zgi-methodology.md). `robots.txt` is evaluated per RFC 9309.

## Limits

- Crawler results show what `robots.txt` allows. They do not show that any AI engine visits or cites a site, and they do not detect every firewall or CDN block.
- The per-crawler requests are simulated: they show how a server answers a request that looks like the crawler, not that the real crawler visits or is treated the same.
- The page is fetched without running JavaScript, so structured data or text added by scripts is not seen.
- A good score means a site is technically readable. It is not a promise of rankings, traffic or citations.

## License

Functional Source License, Version 1.1, MIT Future License (FSL-1.1-MIT). This is source-available, not open source: use for any purpose except a competing commercial product or service is permitted, and each release becomes available under the MIT License two years after it is published. See [LICENSE](LICENSE). The Zyntlox name and marks are not licensed.

Questions and corrections: hello@zyntlox.com
