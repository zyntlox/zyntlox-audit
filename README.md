<h1 align="center">zyntlox-audit</h1>

<p align="center">
  <b>Can AI search engines reach and read your website?</b><br>
  A deterministic, evidence-based check, run from your terminal.
</p>

<p align="center">
  <img alt="License: FSL-1.1-MIT" src="https://img.shields.io/badge/license-FSL--1.1--MIT-blue">
  <img alt="ZGI 3.7" src="https://img.shields.io/badge/ZGI-3.7-5b5bd6">
  <img alt="Node 20 or newer" src="https://img.shields.io/badge/node-%E2%89%A520-3c873a">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6">
  <img alt="No AI model in the audit" src="https://img.shields.io/badge/AI%20in%20the%20audit-none-lightgrey">
</p>

---

**zyntlox-audit** reads a website the way a crawler would: `robots.txt`, the server's response, `/llms.txt`, the sitemap, structured data and page text. It then computes a **ZGI score (0–100)** with a fixed, versioned method. Every result has a stable test ID and shows the evidence behind it (for a blocked bot, the exact `robots.txt` line). **No AI model writes any score or finding**, so the same site state gives the same result every time.

> This repository is a released snapshot: **ZGI 3.7, CLI 0.4.0**. The audit at [zyntlox.com](https://zyntlox.com) may include newer tests, so results can differ.

## At a glance

| | |
|---|---|
| Tests | 120 (26 scored, 94 reported without a score) |
| Categories | Crawler access · Entity graph · Machine context · Citability |
| Simulated crawler requests | 29 |
| Runtime dependencies | none (Node.js built-ins only; `--browser` optionally uses `playwright-core`) |
| Where requests go | the site you audit; nothing is sent to Zyntlox |
| AI in the audit | none |

## Example

Output for a small local test site (`acme.test` stands in for it; trimmed):

```text
Zyntlox GEO audit  ·  ZGI v3.7
http://acme.test/

  ZGI score  85 / 100
  Coverage   100%  (24 of 24 scored tests · 21 passed · 2 warnings · 1 failed · 0 not verified)

CATEGORY SCORES
  Crawler access   93%  (27.9 of 30.0 points)
  Entity graph     97%  (33.9 of 35.0 points)
  Machine context  100%  (20.0 of 20.0 points)
  Citability       20%  (3.0 of 15.0 points)

CRAWLER ACCESS (excerpt)
  ✓ GEO-106-GOOGLEBOT  Googlebot (Search & AI Indexing)  [Critical, 4.1/4.1 pts]
      Allow: / (line 5, inherited from User-agent: *)
  ! GEO-101-GPTBOT  OpenAI GPTBot (model training)  [Informational, not scored]
      Disallow: / (line 2, under User-agent: GPTBot)
  ✓ GEO-120-SIMULATED-ACCESS  Simulated crawler requests (search & retrieval bots)  [High, 3.1/3.1 pts]
      6 crawler request(s) answered like a browser.

…
  ✗ GEO-501-TLS  TLS / HTTPS  [Medium, 0/2.1 pts]
      The page was requested over plain HTTP; no TLS handshake took place.
  ! GEO-401-STAT-DENSITY  Quantitative figures in page text  [Low, 3/15 pts]
      1 quantitative figure(s) found in the page text (full credit at 5).
```

## What it checks

| Category | Weight | Covers |
|---|---:|---|
| Crawler access | 30 | what `robots.txt` permits for search and retrieval crawlers, simulated crawler requests, TLS, redirect chain, page response, canonical, `noindex` |
| Entity graph | 35 | structured data (JSON-LD), including Organization, `sameAs` and FAQPage |
| Machine context | 20 | sitemap (directive, validity, URL health, `lastmod`), title, description, headings, page structure, internal links |
| Citability | 15 | concrete, quotable figures in the page text |

Tests that cannot be verified from outside are left out of the score and shown as *not verified*. Signals that no official documentation backs (for example `/llms.txt`) are reported but never scored. The full list, with weights, severities and the reasoning, is in [docs/zgi-methodology.md](docs/zgi-methodology.md).

## Run it

Needs Node.js 20 or newer. Run it straight from npm:

```bash
npx zyntlox-audit https://example.com
```

Or build it from this repository:

```bash
git clone https://github.com/zyntlox/zyntlox-audit.git
cd zyntlox-audit
npm install
npm run build
node dist/cli.js https://example.com
```

### Options

```text
--json             Print the result as JSON
--min-score <n>    Exit with code 1 if the ZGI score is below n (for CI)
--no-probe         Skip the simulated per-crawler requests (robots.txt only)
--probe-all        Send the simulated per-crawler requests (about 30 per URL) for EVERY crawled page,
                   not just the start page. Many requests: use with a small --max-pages or on your own site.
--respect-robots   Obey robots.txt for our crawler (ZyntloxAudit): a page it disallows is not requested
                   and not crawled. Use this when auditing sites that are not yours.
--no-simulate      Do not send the simulated per-crawler requests (the ones that carry other crawlers' user agents).
--browser          Also run the page in your own Chrome (needs playwright-core): rendered text and the
                   browser's accessibility tree. Without it those tests are reported as not verified.
--max-pages <n>    Pages to crawl and test, the start page included (default 500, at most 10000).
--no-color         Disable colors
-h, --help         Show help
-v, --version      Show version
```

Exit codes: `0` ok · `1` score below `--min-score` · `2` could not audit (site unreachable, page blocked the request, or `robots.txt` could not be read).

### How many pages

`--max-pages <n>` sets how many pages the crawl reads, the start page included. The default is 500 and the largest value is 10,000. Every crawled page gets the page-level checks, and `--max-pages 1` tests only the start page. A larger limit takes longer: the crawl stops after 30 minutes even if the limit was not reached. A limit is a sample of the site, not the whole of it. The command line has no short request time limits: a slow server is given up to 120 seconds per request.

### Auditing a site that is not yours

By default the crawl does not apply the site's `robots.txt` `Disallow` rules to our own requests. Pass `--respect-robots` when you audit a site you do not run: the tool then identifies as `ZyntloxAudit`, follows [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309), and reports how many pages it skipped. The simulated per-crawler requests carry other crawlers' user agents; leave them out with `--no-simulate` if you do not want to send them.

### Use in GitHub Actions

`--min-score <n>` makes the command exit with code 1 when the score is below `n`, so a CI job fails on a drop. This workflow audits a staging or preview URL on every pull request:

```yaml
name: Zyntlox audit
on:
  workflow_dispatch:
  pull_request:
permissions:
  contents: read
jobs:
  audit:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/checkout@v4
        with:
          repository: zyntlox/zyntlox-audit
          ref: main   # or a commit SHA, to keep results stable
          path: zyntlox-audit
      - name: Build
        working-directory: zyntlox-audit
        run: |
          npm ci || npm install
          npm run build
      - name: Audit
        run: node zyntlox-audit/dist/cli.js "https://staging.example.com" --min-score 60 --max-pages 25 --no-color
```

Audit a URL that is already online, and pick a threshold from what the site scores today.

## How the score works

1. Every test returns one of six states: pass, warn (partial credit), fail, inconclusive, not applicable, not tested.
2. Only tests with a weight above zero that apply and produced pass, warn or fail are scored. The rest appear in a separate coverage figure and are never counted as passed.
3. Category score = Σ(test weight × credit) ÷ Σ(test weight) over the scored tests.
4. ZGI = Σ(category weight × category score).
5. The points in a report add up to the score.

## Built with

- **TypeScript** (strict mode), **Node.js 20+**, no runtime dependencies.
- **esbuild** bundles the CLI into one file; **tsx** and the built-in `node:test` runner run **373 unit tests** (`npm test`); `npm run typecheck` runs the compiler.
- `robots.txt` is evaluated per [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309). Sitemaps follow the sitemaps.org protocol; structured data is read from JSON-LD.
- Every scored test cites an official source in the methodology document. Where a provider's documentation does not state an effect, the explanation says so instead of guessing.

## Project layout

```text
src/
  engine/   the audit itself: test catalog, scoring, robots.txt parser,
            crawler probes, HTTP, sitemap, crawl and structured-data analysis
  cli/      the terminal program: fetches the page, runs the engine, prints the report
docs/
  zgi-methodology.md   the calculation, every test, and what the score does not say
```

The engine is made of pure functions over collected data, so each test can be checked with plain inputs and outputs. That is how the unit tests work.

## Limits

- Crawler results show what `robots.txt` allows. They do not show that any AI engine visits or cites a site, and they do not detect every firewall or CDN rule (for example rules that check a provider's IP ranges).
- The per-crawler requests are simulated: they show how a server answers a request that carries the crawler's user agent, not that the real crawler visits or is treated the same.
- The page is fetched without running JavaScript unless you pass `--browser`, so structured data or text added by scripts is not seen by default.
- A high score means a site is technically readable. It is not a promise of rankings, traffic or citations.

## Releases

Public releases are snapshots of the engine at a chosen ZGI version, not a live mirror of development. See [CHANGELOG.md](CHANGELOG.md) for what each release contains and [RELEASING.md](RELEASING.md) for how they are made.

## Security and feedback

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md). For corrections to a test, a source or a result, write to hello@zyntlox.com with the URL and the test ID.

## License

[Functional Source License, Version 1.1, MIT Future License](LICENSE) (FSL-1.1-MIT). This is source-available, not open source: use for any purpose except a competing commercial product or service is permitted, and each release becomes available under the MIT License two years after it is published. The Zyntlox name and marks are not licensed.
