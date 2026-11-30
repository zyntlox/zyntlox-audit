<h1 align="center">zyntlox-audit</h1>

<p align="center">
  <b>Can AI search engines reach and read your website?</b><br>
  Source code of the Zyntlox audit engine: a deterministic, evidence-based check.
</p>

<p align="center">
  <img alt="License: FSL-1.1-MIT" src="https://img.shields.io/badge/license-FSL--1.1--MIT-blue">
  <img alt="ZGI 2.7" src="https://img.shields.io/badge/ZGI-2.7-5b5bd6">
  <img alt="Node 20 or newer" src="https://img.shields.io/badge/node-%E2%89%A520-3c873a">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6">
  <img alt="No AI model in the audit" src="https://img.shields.io/badge/AI%20in%20the%20audit-none-lightgrey">
</p>

---

This repository is the **source code** of the Zyntlox audit engine. It reads a website the way a crawler would: `robots.txt`, the server's response, `/llms.txt`, the sitemap, structured data and page text. It then computes a **ZGI score (0–100)** with a fixed, versioned method. Every result has a stable test ID and shows the evidence behind it (for a blocked bot, the exact `robots.txt` line). **No AI model writes any score or finding**, so the same site state gives the same result every time.

> This is a released snapshot of the source code (**ZGI 2.7**). A small command-line runner (v0.1.0) is included so you can try the engine from a terminal. The audit at [zyntlox.com](https://zyntlox.com) may include newer tests, so results can differ.

## At a glance

| | |
|---|---|
| Tests | 59 (28 scored, 31 reported without a score) |
| Categories | Crawler access · Entity graph · Machine context · Citability |
| Simulated crawler requests | 10 |
| Runtime dependencies | none (Node.js built-ins only) |
| Where requests go | the site you audit; nothing is sent to Zyntlox |
| AI in the audit | none |

## Example

Output for a small local test site (`acme.test` stands in for it; trimmed, the grade label is left out here). The score describes how technically readable the site is for AI crawlers. It does not mean the site is or will be cited by any AI engine:

```text
Zyntlox GEO audit  ·  ZGI v2.7
http://acme.test/

  ZGI score  85 / 100
  Coverage   96%  (25 of 26 scored tests · 22 passed · 2 warnings · 1 failed · 1 not verified)

CATEGORY SCORES
  Crawler access   93%  (28.0 of 30.0 points)
  Entity graph     97%  (33.9 of 35.0 points)
  Machine context  100%  (20.0 of 20.0 points)

CRAWLER ACCESS (excerpt)
  ✓ GEO-106-GOOGLEBOT  Googlebot (Search & AI Indexing)  [Critical, 4/4 pts]
      Allow: / (line 5, inherited from User-agent: *)
  ! GEO-101-GPTBOT  OpenAI GPTBot (model training)  [Informational, not scored]
      Disallow: / (line 2, under User-agent: GPTBot)
  ✓ GEO-120-SIMULATED-ACCESS  Simulated crawler requests (search & retrieval bots)  [High, 3/3 pts]
      7 crawler request(s) answered like a browser.

…
  ✗ GEO-501-TLS  TLS / HTTPS  [Medium, 0/2 pts]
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

## Try it

Needs Node.js 20 or newer. It is not published on npm; run it from this repository:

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
--min-score <n>    Exit with code 1 if the ZGI score is below n
--no-probe         Skip the simulated per-crawler requests (robots.txt only)
--max-pages <n>    Pages to check in the site crawl, the start page included (default 25, at most 50)
--no-color         Disable colors
-h, --help         Show help
-v, --version      Show version
```

Exit codes: `0` ok · `1` score below `--min-score` · `2` could not audit (site unreachable, page blocked the request, or `robots.txt` could not be read).

## How the score works

1. Every test returns one of six states: pass, warn (partial credit), fail, inconclusive, not applicable, not tested.
2. Only tests with a weight above zero that apply and produced pass, warn or fail are scored. The rest appear in a separate coverage figure and are never counted as passed.
3. Category score = Σ(test weight × credit) ÷ Σ(test weight) over the scored tests.
4. ZGI = Σ(category weight × category score).
5. The points in a report add up to the score.

## Built with

- **TypeScript** (strict mode), **Node.js 20+**, no runtime dependencies.
- **esbuild** bundles the CLI into one file; **tsx** and the built-in `node:test` runner run **227 unit tests** (`npm test`); `npm run typecheck` runs the compiler.
- `robots.txt` is evaluated per [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309). Sitemaps follow the sitemaps.org protocol; structured data is read from JSON-LD.
- Every scored test cites an official source in the methodology document. Where a provider's documentation does not state an effect, the explanation says so instead of guessing.

## Project layout

```text
src/
  engine/   the audit itself: test catalog, scoring, robots.txt parser,
            crawler probes, HTTP, sitemap, crawl and structured-data analysis
  cli/      a small command-line runner: fetches the page, runs the engine, prints the report
docs/
  zgi-methodology.md   the calculation, every test, and what the score does not say
```

The engine is made of pure functions over collected data, so each test can be checked with plain inputs and outputs. That is how the unit tests work.

## Limits

- Crawler results show what `robots.txt` allows. They do not show that any AI engine visits or cites a site, and they do not detect every firewall or CDN rule (for example rules that check a provider's IP ranges).
- The per-crawler requests are simulated: they show how a server answers a request that carries the crawler's user agent, not that the real crawler visits or is treated the same.
- The page is fetched without running JavaScript, so structured data or text added by scripts is not seen.
- A high score means a site is technically readable. It is not a promise of rankings, traffic or citations.

## Releases

Public releases are snapshots of the engine at a chosen ZGI version, not a live mirror of development. See [CHANGELOG.md](CHANGELOG.md) for what each release contains and [RELEASING.md](RELEASING.md) for how they are made.

## Security and feedback

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md). For corrections to a test, a source or a result, write to hello@zyntlox.com with the URL and the test ID.

## License

[Functional Source License, Version 1.1, MIT Future License](LICENSE) (FSL-1.1-MIT). This is source-available, not open source: use for any purpose except a competing commercial product or service is permitted, and each release becomes available under the MIT License two years after it is published. The Zyntlox name and marks are not licensed.
