# ZGI methodology — v2.0

ZGI (Zyntlox Generative Index) is a 0–100 score for how reachable and machine-readable a site is for AI search and answer engines. It is computed by fixed arithmetic from test results. No AI model writes any score or finding.

Code: `src/engine/zgiTests.ts` (the test catalog), `src/engine/zgiScoring.ts` (scoring). Tests: `src/engine/zgiScoring.test.ts`.

## The calculation

1. Every test returns one of six states: **pass**, **warn** (partial credit), **fail**, **inconclusive** (could not be determined), **not applicable**, **not tested**.
2. A test is **scored** only if it has weight > 0, applies to the site, and produced pass, warn or fail. Inconclusive, not-tested and not-applicable tests are left out of the denominator and shown in coverage. They are never counted as passed.
3. Inside a category: `category score = Σ(test weight × credit) ÷ Σ(test weight)` over the scored tests. Credit is 1 for pass, 0 for fail, and a fraction for warn.
4. `ZGI = Σ(category weight × category score)`. If a whole category has no scorable test, the other categories are renormalised to 100.
5. Each test's points = its share of the category weight × its credit. The points shown in a report add up to the ZGI score.

## Categories (weights are product decisions)

| Category | Weight | What it covers |
|---|---|---|
| Crawler access | 30 | robots.txt permission for search/retrieval crawlers, the simulated-request test, TLS, TLS certificate, HTTP-to-HTTPS redirect, redirect chain, page response (response time, compression and cache headers are reported, not scored) |
| Entity graph | 35 | Organization, sameAs, FAQPage structured data |
| Machine context | 20 | Sitemap directive, sitemap validity, URL health, lastmod (/llms.txt is reported, not scored) |
| Citability | 15 | Quantitative figures in page text |

A site that does nothing but leave crawlers allowed earns most of the Crawler access category. That is intentional: access is the precondition, not the whole score.

## Tests

| ID | Test | Severity if failed | Weight |
|---|---|---|---|
| GEO-106-GOOGLEBOT | Googlebot allowed | Critical | 4 |
| GEO-102-OAI-SEARCHBOT | OAI-SearchBot allowed | High | 3 |
| GEO-108-BINGBOT | Bingbot allowed | High | 3 |
| GEO-109-PERPLEXITYBOT | PerplexityBot allowed | High | 2 |
| GEO-105-CLAUDE-SEARCHBOT | Claude-SearchBot allowed | High | 2 |
| GEO-103-CHATGPT-USER | ChatGPT-User allowed | Medium | 1 |
| GEO-110-CLAUDE-USER | Claude-User allowed | Medium | 1 |
| GEO-120-SIMULATED-ACCESS | Simulated crawler requests | High | 3 |
| GEO-501-TLS | TLS 1.2/1.3 | Medium | 2 |
| GEO-101-GPTBOT | GPTBot (training) | Informational | 0 |
| GEO-104-CLAUDEBOT | ClaudeBot (training) | Informational | 0 |
| GEO-107-GOOGLE-EXTENDED | Google-Extended (control token) | Informational | 0 |
| GEO-301-ORG-SCHEMA | Organization structured data | Medium | 5 |
| GEO-302-SAMEAS | sameAs links | Low | 3 |
| GEO-303-FAQ-SCHEMA | FAQPage structured data | Low | 1 |
| GEO-201-LLMS-TXT | /llms.txt | Informational | 0 |
| GEO-202-SITEMAP-DIRECTIVE | Sitemap in robots.txt | Medium | 2 |
| GEO-203-SITEMAP-VALID | Sitemap retrievable and well-formed | Medium | 2 |
| GEO-204-SITEMAP-URLS | Sampled sitemap URLs healthy | Medium | 2 |
| GEO-205-SITEMAP-LASTMOD | Sitemap lastmod dates valid | Low | 1 |
| GEO-502-TLS-CERT | TLS certificate validity | Medium | 2 |
| GEO-503-HTTPS-REDIRECT | http:// redirects to https:// | Medium | 2 |
| GEO-504-REDIRECT-CHAIN | Redirect chain length | Medium | 2 |
| GEO-505-PAGE-RESPONSE | Page responds successfully with HTML | High | 3 |
| GEO-506-RESPONSE-TIME | Response time (time to first byte) | Informational | 0 |
| GEO-507-COMPRESSION | Response compression | Informational | 0 |
| GEO-508-CACHE-HEADERS | Cache headers present | Informational | 0 |
| GEO-304-JSONLD-VALID | Structured data (JSON-LD) is valid | Medium | 2 |
| GEO-305-ORG-PROPERTIES | Organization data names the organization (name, url, logo) | Low | 1 |
| GEO-306-ENTITY-ID | Organization has a stable @id | Informational | 0 |
| GEO-307-ENTITY-CONSISTENCY | Single consistent Organization entity | Informational | 0 |
| GEO-308-SCHEMA-TYPES | Structured data types present | Informational | 0 |
| GEO-604-CANONICAL | Canonical URL declared and consistent | Low | 1 |
| GEO-605-NOINDEX | Page is not marked noindex (meta tag and X-Robots-Tag) | High | 3 |
| GEO-702-TITLE | Page has a title | Medium | 2 |
| GEO-703-META-DESC | Page has a meta description | Low | 1 |
| GEO-704-H1 | Page has one main heading (H1) | Low | 1 |
| GEO-705-HEADINGS | Heading hierarchy is sound | Informational | 0 |
| GEO-706-IMAGE-ALT | Images have alt attributes | Informational | 0 |
| GEO-707-SEMANTIC-HTML | Semantic HTML elements used | Informational | 0 |
| GEO-708-LINK-TEXT | Links have descriptive text | Informational | 0 |
| GEO-709-CONTENT-LENGTH | Amount of readable text | Informational | 0 |
| GEO-710-ABOUT-CONTACT | About and Contact pages are linked | Informational | 0 |
| GEO-711-BRAND-CONSISTENCY | Brand name appears consistently | Informational | 0 |
| GEO-801-INTERNAL-LINKS | Internal links lead to pages that exist | Informational | 0 |
| GEO-802-INTERNAL-REDIRECTS | Internal links do not redirect | Informational | 0 |
| GEO-803-CANONICAL-CONSISTENCY | Canonical URLs are consistent across crawled pages | Informational | 0 |
| GEO-804-DUPLICATE-URLS | A page is not reachable under several URL spellings | Informational | 0 |
| GEO-805-ORPHAN-PAGES | Sitemap pages are linked from the site | Informational | 0 |
| GEO-806-SITEMAP-INDEXABLE | Sitemap pages are not marked noindex | Informational | 0 |
| GEO-309-AUTHOR-PERSON | Articles declare an author | Informational | 0 |
| GEO-712-TEXT-BLOCKS | Text is divided by headings | Informational | 0 |
| GEO-713-ANSWER-AFTER-H1 | A short summary follows the main heading | Informational | 0 |
| GEO-807-QUERY-LINKS | Internal links avoid query-parameter URLs | Informational | 0 |
| GEO-602-INITIAL-HTML | Content present in the server's HTML | Informational | 0 |
| GEO-601-PAGE-WEIGHT | Page weight for AI (estimated tokens) | Informational | 0 |
| GEO-401-STAT-DENSITY | Figures in page text | Low | 1 |

The full definition of each test (description, expected condition, pass and failure condition, applicability rule, evidence requirement) lives in `zgiTests.ts` and is the source of truth. Severity is fixed per test; no model decides it, and a missing feature is not automatically Critical.

### Choices worth knowing

- **Site Crawl section (not scored).** The report lists how many internal URLs the crawl found, how many it tested, how many it did not test (page limit or time budget), and how many answered OK, redirected, were not found (404 or 410) or gave no usable answer (blocked, refused, server error, timeout; never counted as broken). It lists every tested page with its type and HTTP status, and one row per URL issue (URL, page type, HTTP status, issue, severity, evidence, test id, timestamp), which can be exported as CSV. When the site has more pages than were tested, the section says it is a sample and not a full-site audit. The number of pages to check is chosen by the user (10, 25 or 50 on the web form, `--max-pages 1` to `50` in the command-line tool, start page included, 25 by default) and is capped at 50 so the audit cannot be used as a bulk fetcher. **Page type** is guessed from the first path segment of the URL only (for example `/blog/`, `/products/`, `/en/about`); an address that gives no hint is shown as Other, and no page content is read for it.
- **Retrieval-structure, author and query-URL tests (GEO-309, 712, 713, 807)** are **informational (weight 0)**. GEO-712 (running text under a heading, 300 words; lists, tables, forms, selects and buttons are left out because they are already structure, so a country picker is not counted) and GEO-713 (a 20 to 100 word paragraph after the H1) use limits that are Zyntlox judgements: no search engine or AI provider publishes how it splits a page into passages or which opening it prefers, so a page is never marked down for them, and the evidence quotes the numbers so a reader can disagree. GEO-309 applies only to pages with Article, BlogPosting or NewsArticle structured data; Google's article guidance lists the author's name and url as recommended properties, and a `sameAs` link is accepted as a profile link. It reads an inline author, a plain name, or a reference by `@id` to a Person on the same page. GEO-807 counts internal URLs with query parameters found by the bounded crawl (tracking parameters such as utm_* are ignored) and reports whether the canonical of the fetched ones declares a URL without parameters; Google documents that faceted navigation can create very many URLs. It fails (shown as a warning) at 5 or more such URLs making up 20% or more of those seen, which is a judgement call, and it counts a sample of the site's links, not the number of URLs a crawler could reach.
- **Multi-page crawl tests (GEO-801 to 806)** use a small, bounded crawl: from the analysed page it follows same-site links breadth-first, at most 24 pages and 12 seconds, fetching each without a browser (so links that scripts add are not seen) and without applying robots.txt Disallow rules. Redirecting links are recorded, not followed. Account and session paths (login, logout, cart, checkout, account, customer_authentication, wp-login, wp-admin) are left out: they are not content pages, and a logout link must never be requested. Long URLs are shortened in the evidence text only. All six are **informational (weight 0)**: they describe real site-hygiene problems, but no AI provider documents them as factors. Only 404 and 410 count as "not found"; 403, 429, 5xx, timeouts and network errors are *unclear* and never counted as broken. Orphan detection (GEO-805) compares the sitemap with the links the crawl saw, so it is reported only when the crawl finished the whole site and the pages show text without scripts; otherwise it is *inconclusive*. URL spellings that differ only by `www`, a trailing slash, `index.html`, a fragment or tracking parameters (utm_*, gclid, fbclid and similar) are treated as the same page, so they are never called orphans, but a page found under two spellings is reported by GEO-804. A crawl of a large site is a sample, and the evidence says so.
- **Structure, structured-data and entity tests (GEO-304 to 308, 604, 605, 702 to 711).** The rule for what is scored is the same everywhere: a test carries weight only when a search engine documents the thing (noindex is dropped from Google Search; canonical, title, meta description, H1 and valid JSON-LD are covered by Google's documentation) or it is a validity check on something the site itself published (JSON-LD that does not parse). Everything else (heading hierarchy, image alt, semantic elements, link text, content length, About/Contact links, brand consistency, @id, entity consistency, schema types) is **informational**: measured and shown, never scored, because no major AI provider documents it as a factor. Missing Organization data is counted once, by GEO-301; the Organization-property tests are not applicable without an Organization. `noindex` is the heaviest of the new tests (High, weight 3) because Google documents that such a page is removed from Search; the X-Robots-Tag header is read when the HTTP analysis measured it, and the evidence says when it was not. The 150-word mark in GEO-709 and the generic-link phrase list in GEO-708 are judgement calls, which is another reason both are informational. Orphan pages, duplicate URL variations and redirecting internal links are measured by the multi-page crawl tests (GEO-801 to 806).
- **Content in the server's HTML (GEO-602)** counts the readable text (scripts, styles, SVG and noscript removed) in the HTML exactly as the server sends it and, when a browser rendering is available, compares it with the rendered page; 50% or more already served passes, 10 to 50% warns, below 10% fails (judgement calls). It also looks for an empty app container or an "enable JavaScript" notice. It is **informational (weight 0)**: Google documents that it renders JavaScript and no major AI provider documents whether its crawler does, so a JavaScript-rendered site is not assumed to be inaccessible. With no browser rendering (the CLI, or when the scraper is unavailable) the test can only judge the served HTML and a small or shell-like page is reported as *inconclusive*, never as a failure. In the web report, the server's HTML is fetched separately from the browser scrape, so both versions are shown.
- **Page weight for AI (GEO-601)** splits the page HTML by fixed rules into readable text, tags and whitespace, inline scripts, inline styles, inline SVG, JSON-LD and comments, and estimates tokens as characters / 4. It is **informational (weight 0)**: no AI provider documents a size limit, many AI tools turn HTML into text before the model sees it (so the HTML figure is the cost of an agent reading the raw page, not a measured bill), and real tokenizers differ by model and language. In the web report the HTML is the rendered page (after scripts ran) when the browser scraper was used, otherwise the served HTML; the CLI measures the served HTML.
- **HTTP and server tests (GEO-502 to 508)** use real requests made with an ordinary browser user-agent, so they describe what the *server* does for anyone; what a specific crawler's user-agent receives is the separate simulated-access test (GEO-120). A 403 or 429 here is *inconclusive*, never proof the site is down. Redirects are followed by hand, hop by hop, with a loop check and a limit of 8. A site whose port 80 does not answer is not penalised for HTTPS redirection. Response time (measured from our server, three samples, median), compression and cache headers are **informational (weight 0)**: no AI engine documents them as factors, so they are measured and shown but never change the score. The chain thresholds (0-1 redirect passes, 2 warns, 3 or more fail) are a judgement call; Google documents that Googlebot follows up to 10 hops but advises keeping chains short.
- **Sitemap tests (GEO-203 to 205)** read the first sitemap declared in robots.txt, or /sitemap.xml when none is declared, and up to 3 children of a sitemap index. XML validity is a structural check, not validation against the sitemaps.org schema. URL health requests up to 10 evenly spaced same-site URLs **without following redirects**: 2xx is healthy, a redirect or 404/410 is not, and 403, 429, 5xx and timeouts are shown as *unclear* and left out of the score because they do not prove a URL is broken. A site with no sitemap at all is counted once, by GEO-202. Canonical-URL consistency is not part of this module yet; it needs page-level data (Stage 3).
- **Training crawlers and Google-Extended have weight 0.** Blocking GPTBot, ClaudeBot or Google-Extended opts a site out of model training. That is a legitimate policy choice and does not make the site less visible in search, so it is reported but never lowers the score. Google states Google-Extended does not affect Search.
- **ChatGPT-User** is user-initiated and OpenAI says robots.txt may not apply to it; it has a low weight.
- **sameAs is not applicable without an Organization entity.** The missing entity is already counted by GEO-301; counting sameAs too would penalise one cause twice.
- **The simulated-access test excludes crawlers already blocked by robots.txt** (same reason), and excludes HTTP errors that are not crawler-specific and inconclusive requests (listed in the evidence). Only a refusal the normal browser did not receive counts as a block. It is a simulation: it does not prove the real crawler is treated the same.
- **Figures (GEO-401)** earn credit n ÷ 5, up to 1. A rough proxy for quotable data, not a measure of information gain.
- **/llms.txt is checked but never scored (weight 0).** No major AI engine has confirmed that it reads llms.txt, so a site is not penalised for lacking it. It stays in the report because it is a published convention that may matter later; if an engine documents its use, the weight can be raised and the version bumped.
- **Pages fetched without running scripts** (the fallback when the browser scrape is slow or unavailable) cannot see structured data that scripts add. In that mode, "no Organization/FAQ data found" is reported as inconclusive, not as a failure. Data present in the served HTML still counts.
- The weights, severities and the "5 figures" threshold are judgement calls, not measurements.

## Simulated crawler access (evidence)

Each audit sends one request per crawler with that crawler's user-agent string, plus one browser-agent control request, and records status, response time, redirect chain, CDN headers and the control status. Statuses: Accessible, Redirected, Blocked by robots.txt, Blocked by server/CDN, HTTP error, Inconclusive, Not tested. The provider registry (`src/engine/crawlerRegistry.ts`) holds each crawler's token, purpose, user agent, documentation URL, IP-range URL and verification date; a user agent marked `pattern` was not available as an exact string in the provider's documentation.

## Findings

Every test that does not pass cleanly (fail, warn, inconclusive, not tested) produces a finding with: identifier (the test ID), title, category, severity, affected URL, test result, expected and observed condition, evidence (test, requested URL, HTTP response, matched robots.txt directive, result, timestamp), a technical explanation (what was tested, why it matters, what the result means, what to verify), GEO implications, a verification method you can run yourself, and the known limits of the test. Passed and not-applicable tests produce none.

Severity is fixed per test (see the table above), never chosen by a model. The explanation text is a written library (`src/engine/zgiExplanations.ts`); nothing in a finding is generated at audit time. Where a provider's documentation does not state an effect, the text says "may" or states the limit instead of asserting it.

## Coverage and completeness

Coverage = tested ÷ applicable scored tests, shown next to the score. If any applicable test could not be verified, the report is marked incomplete and the score reflects only the tests that ran. If robots.txt itself cannot be read, no score is produced.

## What the score does not say

Crawler access is what robots.txt permits, plus a simulation. It does not show that any engine visits, indexes or cites the site, and it does not detect firewall rules that check provider IP ranges. Structured data does not guarantee citations or rankings.

## Grades

Labels on score bands: ≥80 AI-Dominant, ≥60 AI-Ready, 1–59 At Risk, 0 Invisible to AI.

## Changelog

- **2.6** — retrieval-structure and author tests: text between headings (GEO-712), summary paragraph after the H1 (GEO-713), article authors (GEO-309), query-parameter URLs in the crawl (GEO-807). All informational (weight 0), so no score changes.
- **2.5** — multi-page crawl: broken and redirecting internal links, canonical consistency, duplicate URL spellings, orphan sitemap pages, noindex pages in the sitemap (all informational, weight 0, so no score changes). Wording fixes: entity names, cache-header evidence, check counts.
- **2.4** — structured-data validity and Organization properties, canonical, noindex, title, meta description and H1 (scored); entity, heading, image, semantic, link, content-length and About/Contact signals (informational).
- **2.3 (addendum)** — adds GEO-602 content in the server's HTML (informational). Weight 0, so no score changes.
- **2.3 (addendum)** — adds GEO-601 page weight (informational). It has weight 0, so no score changes.
- **2.3** — HTTP and server analysis: certificate validity, HTTP-to-HTTPS redirect, redirect chain, page response (scored); response time, compression, cache headers (informational).
- **2.2** — sitemap analysis: validity (GEO-203), sampled URL health (GEO-204), lastmod format (GEO-205), all in Machine context.
- **2.1** — /llms.txt is informational (weight 0): checked and reported, never scored. Static-fetch audits report missing script-added structured data as inconclusive.
- **2.0** — per-test weights, severity, applicability and coverage; category scores; simulated-access test; training crawlers and Google-Extended unscored. Replaces the v1 multiplier formula. Scores are not comparable with v1.
- **1.1** — added Claude-User to the tested bots.
- **1.0** — first versioned formula.

## Versioning

Any change to a weight, severity, test, threshold or bot list bumps `ZGI_VERSION` and this file. Reports carry `formulaVersion` so a score can always be traced to the formula that produced it.
