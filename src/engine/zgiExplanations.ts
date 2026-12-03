import type { TestState } from "./types";
import { TestDef } from "./zgiTests";
import { STRUCTURE_EXPLANATIONS, withDefaultStates } from "./zgiExplanationsStructure";
import { CRAWL_EXPLANATIONS } from "./zgiExplanationsCrawl";
import { RETRIEVAL_EXPLANATIONS } from "./zgiExplanationsRetrieval";

/**
 * Explanation library (roadmap Stage 5). Written and maintained as product documentation: nothing
 * here is generated at audit time. Each test explains what was tested, why it matters, what each
 * result means, and what to verify. Anything not stated in a provider's documentation is worded as a
 * possibility, not as a fact.
 */

export interface Explanation {
  whatWasTested: string;
  whyItMatters: string;
  geoImplications: string;
  whatToVerify: string;
  /** Command or tool the reader can use to reproduce the observation. {origin} {url} {host} {ua} are filled in. */
  verificationMethod: string;
  meaning: Partial<Record<TestState, string>>;
  title: Partial<Record<TestState, string>>;
  limitations: string | null;
}

const ROBOTS_VERIFY = "Run `curl -s {origin}/robots.txt` and find the group whose User-agent line matches the token (or `*` if none does). Check that no Disallow rule covers `/`, remembering that the longest matching rule wins and Allow wins a tie (RFC 9309).";
const ROBOTS_LIMIT = "robots.txt is a request that well-behaved crawlers honour; it is not an access control, and it does not show whether the crawler visits the site.";

function robots(def: TestDef, why: string, geo: string, extraMeaning = ""): Explanation {
  const t = def.token!;
  return {
    whatWasTested: `The site's robots.txt was parsed per RFC 9309 and evaluated for the ${t} user-agent token against the site root (/).`,
    whyItMatters: why,
    geoImplications: geo,
    whatToVerify: `That the robots.txt group applying to ${t} does not disallow "/".`,
    verificationMethod: ROBOTS_VERIFY,
    meaning: {
      fail: `robots.txt disallows ${t} from fetching "/". A crawler that honours robots.txt will not fetch the site's pages.${extraMeaning}`,
      pass: `robots.txt permits ${t} to fetch "/".`,
    },
    title: { fail: `${t} is disallowed in robots.txt` },
    limitations: ROBOTS_LIMIT,
  };
}

export function explanationFor(def: TestDef): Explanation {
  const structured = STRUCTURE_EXPLANATIONS[def.id] ?? CRAWL_EXPLANATIONS[def.id] ?? RETRIEVAL_EXPLANATIONS[def.id];
  if (structured) return withDefaultStates(structured, def.name);
  if (def.token) {
    switch (def.token) {
      case "Googlebot":
        return robots(def, "Googlebot is Google's search crawler. Pages it cannot crawl are generally not indexed by Google Search.", "Google's AI search features draw on its search index, so a site Googlebot cannot crawl has little chance of being used there.");
      case "OAI-SearchBot":
        return robots(def, "OpenAI documents OAI-SearchBot as the crawler that surfaces websites in ChatGPT's search features, controlled separately from GPTBot.", "A site that disallows it is not eligible to appear in ChatGPT search results, per OpenAI's documentation.");
      case "Bingbot":
        return robots(def, "Bingbot is Microsoft's crawler for Bing Search.", "Bing's index also feeds Microsoft Copilot answers, so blocking Bingbot can limit visibility there.");
      case "PerplexityBot":
        return robots(def, "Perplexity documents PerplexityBot as the crawler that surfaces and links websites in Perplexity search results.", "A site that disallows it is not eligible to be linked in Perplexity search results, per Perplexity's documentation.");
      case "Claude-SearchBot":
        return robots(def, "Anthropic documents Claude-SearchBot as the crawler that improves the quality of Claude's search results.", "A site that disallows it may be left out of Claude's search results.");
      case "ChatGPT-User":
        return robots(def, "ChatGPT-User fetches a page when a ChatGPT user or a custom GPT asks for it.", "OpenAI states robots.txt rules may not apply to these user-initiated requests, so this test shows the site's stated preference, not a guarantee.", " OpenAI says robots.txt may not apply to this fetcher.");
      case "Applebot":
        return robots(def, "Apple documents Applebot as its web crawler: its data powers search features in Apple products and may also help train Apple's generative AI models.", "A site that disallows Applebot is not crawled for Apple's search features. Apple documents Applebot-Extended as the separate control for AI training. " + "This check is informational and does not change the score.");
      case "Applebot-Extended":
        return {
          ...robots(def, "Applebot-Extended is a robots.txt control token that tells Apple whether content Applebot has crawled may be used to train Apple's general-purpose foundation models.", "Apple states that Applebot-Extended does not crawl webpages and that pages which disallow it can still appear in search results, so disallowing it is an AI-training opt-out, not a visibility problem. This check is informational and does not change the score."),
          title: { fail: "Applebot-Extended (training) is disallowed in robots.txt" },
          limitations: "Applebot-Extended sends no requests of its own, so only the robots.txt rule can be tested.",
        };
      case "DuckAssistBot":
        return robots(def, "DuckDuckGo documents DuckAssistBot as a crawler that fetches pages in real time for its AI-assisted answers, which cite their sources.", "DuckDuckGo says a site can opt out by disallowing DuckAssistBot, that the change takes effect after 72 hours, that it does not affect organic search rankings and that the data is not used to train AI models. This check is informational and does not change the score.");
      case "Perplexity-User":
        return robots(def, "Perplexity-User fetches a page when a Perplexity user asks a question that needs it.", "Perplexity states that, since a user requested the fetch, this fetcher generally ignores robots.txt rules, so this test shows the site's stated preference, not a guarantee. This check is informational and does not change the score.");
      case "Google-Agent":
        return robots(def, "Google documents Google-Agent as a user-triggered fetcher used by agents on Google infrastructure to browse the web and act on a user's request.", "Google says that, since a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules, so this test shows the site's stated preference, not a guarantee. This check is informational and does not change the score.");
      case "Google-GeminiNotebook":
        return robots(def, "Google documents Google-GeminiNotebook as a user-triggered fetcher that requests individual URLs users add as sources for Gemini Notebook projects. It replaces the former token Google-NotebookLM.", "Google says that, since a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules, so this test shows the site's stated preference, not a guarantee. This check is informational and does not change the score.");
      case "Google-Pinpoint":
        return robots(def, "Google documents Google-Pinpoint as a user-triggered fetcher that requests URLs Pinpoint users add to their document collections.", "Google says that, since a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules, so this test shows the site's stated preference, not a guarantee. This check is informational and does not change the score.");
      case "Google-Read-Aloud":
        return robots(def, "Google documents Google-Read-Aloud as a user-triggered fetcher that fetches a page on a user's request and reads it aloud with text-to-speech.", "Google says that, since a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules, so this test shows the site's stated preference, not a guarantee. This check is informational and does not change the score.");
      case "Meta-WebIndexer":
        return robots(def, "Meta documents Meta-WebIndexer as a crawler that analyzes web content to improve Meta AI search results.", "Meta states that allowing it helps Meta AI cite and link to the content; a site that disallows it opts out of that indexing. This check is informational and does not change the score.");
      case "Meta-ExternalAgent":
        return robots(def, "Meta documents Meta-ExternalAgent as a crawler that gathers web content to train foundation AI models or to improve products by indexing content directly.", "A site that disallows it opts out of this crawler. Meta documents robots.txt control for it. This check is informational and does not change the score.");
      case "Meta-ExternalFetcher":
        return robots(def, "Meta-ExternalFetcher fetches individual links at a user's request, supporting agentic AI features.", "Meta states that this crawler may bypass robots.txt rules, so this test shows the site's stated preference, not a guarantee. This check is informational and does not change the score.");
      case "Amzn-SearchBot":
        return robots(def, "Amazon documents Amzn-SearchBot as the crawler that powers search experiences in Amazon products, such as Alexa.", "Amazon states that it follows robots.txt, does not crawl content for generative AI training, and that setting changes can take about 24 hours. This check is informational and does not change the score.");
      case "Amzn-User":
        return robots(def, "Amzn-User fetches live web information when a user's action needs it, such as answering an Alexa question.", "Amazon states that Amzn-User may not follow all robots.txt directives because user-initiated actions can bypass them, so this test shows the site's stated preference, not a guarantee. This check is informational and does not change the score.");
      case "Amazonbot":
        return robots(def, "Amazon documents Amazonbot as its crawler, used to improve Amazon's products and services.", "Amazon says content it crawls may also be used to train its AI models; a site that disallows Amazonbot opts out of that crawler. This check is informational and does not change the score.");
      case "CCBot":
        return robots(def, "CCBot is Common Crawl's web crawler. Common Crawl publishes a public archive of the web that many AI developers use as training data.", "Common Crawl documents blocking CCBot with a robots.txt rule. It also warns that other crawlers pretend to be CCBot, so a server-log hit on that name is not proof. This check is informational and does not change the score.");
      case "GoogleOther":
        return robots(def, "Google documents GoogleOther as a generic crawler that product teams use to fetch publicly accessible content, such as one-off research crawls. It does not affect any specific product.", "Google says GoogleOther does not affect Search. Disallowing it opts the site out of those generic crawls. This check is informational and does not change the score.");
      case "Google-CloudVertexBot":
        return robots(def, "Google documents Google-CloudVertexBot as a crawler that fetches content when site owners request it, to build Vertex AI Agents.", "Google says it has no effect on Search or other products. A site that disallows it cannot have its content crawled for Vertex AI Agents. This check is informational and does not change the score.");
      case "Storebot-Google":
        return robots(def, "Google documents Storebot-Google as the crawler for all Google Shopping surfaces, such as the Shopping tab in Search.", "A site that disallows it is not crawled for Google Shopping. This check is informational and does not change the score.");
      case "Googlebot-Image":
        return robots(def, "Google documents Googlebot-Image as the crawler for images, logos and favicons used in Google Images, Discover, Video mode and Search features that show them. It follows Googlebot's rules when it has none of its own.", "Disallowing it keeps images out of those Google features. This check is informational and does not change the score.");
      case "Googlebot-Video":
        return robots(def, "Google documents Googlebot-Video as the crawler for video-related Search features and other video-dependent products. It follows Googlebot's rules when it has none of its own.", "Disallowing it keeps videos out of those Google features. This check is informational and does not change the score.");
      case "YandexBot":
        return robots(def, "Yandex documents YandexBot as its main indexing robot.", "A site that disallows YandexBot is not indexed by Yandex Search. Yandex also says that some of its other robots may ignore rules written for User-agent: Yandex. This check is informational and does not change the score.");
      case "Claude-User":
        return robots(def, "Claude-User retrieves a page when a Claude user asks a question that needs it.", "A site that disallows it may not be retrievable when a Claude user asks about it.");
      case "GPTBot":
        return { ...robots(def, "GPTBot is OpenAI's crawler for content that may be used to train its models.", "Blocking GPTBot opts out of training use. It is a policy choice and does not affect eligibility for ChatGPT search, which is governed by OAI-SearchBot."), title: { fail: "GPTBot (training) is disallowed in robots.txt" } };
      case "ClaudeBot":
        return { ...robots(def, "ClaudeBot is Anthropic's crawler for content that may contribute to model training.", "Blocking ClaudeBot opts out of training use. It is a policy choice and is separate from Claude-SearchBot, which governs search."), title: { fail: "ClaudeBot (training) is disallowed in robots.txt" } };
      case "Google-Extended":
        return {
          ...robots(def, "Google-Extended is a robots.txt control token, not a crawler: it tells Google whether content it crawls may be used for Gemini training and grounding.", "Google states it does not affect inclusion in Google Search. Disallowing it is an opt-out, not a visibility problem."),
          title: { fail: "Google-Extended is disallowed in robots.txt" },
          limitations: "Google-Extended sends no requests of its own, so only the robots.txt rule can be tested.",
        };
    }
  }

  switch (def.id) {
    case "GEO-120-SIMULATED-ACCESS":
      return {
        whatWasTested: "The page was requested once per scored crawler user-agent string and once with a normal browser user agent, and the answers were compared.",
        whyItMatters: "A site can allow a crawler in robots.txt and still refuse it at the server, CDN or firewall (commonly with HTTP 403 or 429).",
        geoImplications: "If a CDN refuses AI and search crawler user agents, those engines may be unable to fetch the site even though robots.txt allows them.",
        whatToVerify: "That the server returns the same status to crawler user agents as to browsers, and that any bot-protection rule lets legitimate crawlers through (providers publish IP ranges for this).",
        verificationMethod: "Run `curl -I -A \"<crawler user-agent>\" {url}` and compare the status with `curl -I {url}`. Check CDN or WAF bot-protection settings and logs.",
        meaning: {
          fail: "Every considered crawler user agent was refused while a browser was served.",
          warn: "Some crawler user agents were refused while a browser was served.",
          inconclusive: "The requests did not give a decisive answer (timeouts, errors, or errors that browsers received too).",
          not_tested: "The simulated requests were not run for this audit.",
        },
        title: { fail: "Server refuses crawler user agents", warn: "Server refuses some crawler user agents", inconclusive: "Simulated crawler access was inconclusive", not_tested: "Simulated crawler access was not tested" },
        limitations: "This is a simulation using the crawlers' user-agent strings from our servers. Real crawlers come from published IP ranges that a firewall may treat differently, so it does not prove what the real crawler experiences.",
      };
    case "GEO-501-TLS":
      return {
        whatWasTested: "The TLS protocol negotiated between the fetcher and the site, and whether the page was requested over HTTPS.",
        whyItMatters: "Modern clients, including crawlers, expect HTTPS with current TLS. Plain HTTP or very old protocols can be refused or flagged.",
        geoImplications: "A site that is not served over modern HTTPS may be treated as less trustworthy or be skipped by some fetchers. No AI engine publishes a rule that ties citation to TLS version.",
        whatToVerify: "That the site is reachable over HTTPS and negotiates TLS 1.2 or 1.3.",
        verificationMethod: "Run `openssl s_client -connect {host}:443 -tls1_3` or use a public TLS test such as SSL Labs.",
        meaning: {
          fail: "The page was requested over plain HTTP, so no TLS handshake took place.",
          warn: "The site negotiated a TLS protocol older than 1.2.",
          inconclusive: "The fetcher did not report the TLS protocol, so it could not be verified.",
        },
        title: { fail: "Page is served over plain HTTP", warn: "Older TLS protocol in use", inconclusive: "TLS protocol could not be verified" },
        limitations: "Only the protocol seen from our fetcher is reported; certificate validity and cipher strength are not tested.",
      };
    case "GEO-301-ORG-SCHEMA":
      return {
        whatWasTested: "The page's JSON-LD was searched for an Organization or Corporation entity.",
        whyItMatters: "Structured data lets a machine read who is behind a site without inferring it from prose.",
        geoImplications: "An explicit Organization entity gives search and answer systems a declared identity to associate with the site. This test checks presence only; no engine guarantees that markup leads to citations or rankings.",
        whatToVerify: "That valid JSON-LD with an Organization (or Corporation) type is present in the page HTML as served.",
        verificationMethod: "Paste the URL into Google's Rich Results Test or validator.schema.org and look for an Organization item; or search the page source for `\"@type\": \"Organization\"`.",
        meaning: { fail: "No Organization or Corporation entity was found in the page's JSON-LD." },
        title: { fail: "No Organization structured data" },
        limitations: "The page is read without running scripts in the command-line tool; markup injected by JavaScript may be missed there. A match is a text match on the JSON-LD, not a full schema validation.",
      };
    case "GEO-302-SAMEAS":
      return {
        whatWasTested: "The JSON-LD was searched for sameAs references that link the entity to its profiles elsewhere.",
        whyItMatters: "sameAs links tie one entity to the same entity on other sites (for example a company profile), which helps systems recognise they are the same thing.",
        geoImplications: "It helps entity disambiguation. It is one signal among many and does not guarantee recognition.",
        whatToVerify: "That the Organization entity lists its public profile URLs under sameAs.",
        verificationMethod: "Search the page's JSON-LD for `sameAs` and confirm it holds absolute URLs to real profiles.",
        meaning: { fail: "An Organization entity exists but carries no sameAs reference." },
        title: { fail: "Organization entity has no sameAs links" },
        limitations: "Only the presence of sameAs is tested, not whether its URLs are valid or authoritative.",
      };
    case "GEO-303-FAQ-SCHEMA":
      return {
        whatWasTested: "The JSON-LD was searched for FAQPage markup.",
        whyItMatters: "FAQPage markup states questions and answers in machine-readable form.",
        geoImplications: "This check is informational and does not change the score. Google retired FAQ rich results in Search on 7 May 2026 and says no special structured data is needed for its generative AI features, so a missing FAQPage is not a defect. FAQ markup may still help other tools read the page, but no AI engine documents that.",
        whatToVerify: "That pages with real question-and-answer content mark them up as FAQPage.",
        verificationMethod: "Use Google's Rich Results Test or validator.schema.org on the page.",
        meaning: { fail: "No FAQPage markup was found." },
        title: { fail: "No FAQPage structured data" },
        limitations: "A page without FAQs is not defective, and existing FAQ markup does no harm according to Google. The test is shown for information only.",
      };
    case "GEO-201-LLMS-TXT":
      return {
        whatWasTested: "A request for /llms.txt at the site root.",
        whyItMatters: "llms.txt is a proposed convention for giving language models a concise, curated description of a site.",
        geoImplications: "This check is informational and does not change the score. No major AI engine (OpenAI, Google, Anthropic, Perplexity) has confirmed that it reads llms.txt, and Google's guide for generative AI features says Google Search ignores it, so its effect on visibility is unproven. It is reported because it is a published convention for machine-readable context that may matter in future.",
        whatToVerify: "That {origin}/llms.txt returns HTTP 200 with useful content.",
        verificationMethod: "Run `curl -I {origin}/llms.txt` and check for HTTP 200.",
        meaning: { fail: "/llms.txt did not return HTTP 200." },
        title: { fail: "/llms.txt is not published" },
        limitations: "Only the file's existence is tested, not its content or whether any engine reads it.",
      };
    case "GEO-207-LLMS-LINKS":
      return {
        whatWasTested: "The links written inside /llms.txt were extracted, and up to 10 of those on the audited site were requested once each.",
        whyItMatters: "An llms.txt file is a curated list of pages for language models. If its links lead to removed pages, the file points readers to nothing.",
        geoImplications: "This check is informational and does not change the score. No major AI engine has confirmed that it reads llms.txt, and Google says it ignores it. Keeping the file accurate costs little if you choose to publish it.",
        whatToVerify: "That every link in /llms.txt opens the page you intend, and that moved pages are listed at their new address.",
        verificationMethod: "Open {origin}/llms.txt, click each link, or run `curl -I` on a few of them.",
        meaning: {
          fail: "Some sampled links in /llms.txt returned 404 or 410.",
          inconclusive: "None of the sampled links could be confirmed (blocked, slow or refused requests).",
          not_tested: "/llms.txt was not checked in this audit.",
        },
        title: { fail: "Some links in /llms.txt are broken", not_tested: "Links in /llms.txt were not checked" },
        limitations: "A sample of at most 10 on-site links is requested, not every link. Only 404 and 410 count as broken; 403, 429, 5xx and timeouts are reported as unclear. Links to other sites are counted but not requested.",
      };
    case "GEO-208-MARKDOWN-NEGOTIATION":
      return {
        whatWasTested: "One request for the page with the header Accept: text/markdown, then the response's Content-Type and Vary headers.",
        whyItMatters: "Cloudflare documents a feature (Markdown for Agents) where a client that sends Accept: text/markdown receives a Markdown version of the same page, with Vary including Accept so caches keep the versions apart.",
        geoImplications: "This check is informational and does not change the score. Cloudflare is the only source that documents this behaviour; none of the AI providers Zyntlox tracks documents that its crawlers request Markdown.",
        whatToVerify: "If you enable Markdown negotiation, that the Markdown matches the page's real content and that Vary: Accept is sent.",
        verificationMethod: "Run `curl -sI -H \"Accept: text/markdown\" {origin}/` and look for Content-Type: text/markdown and a Vary header that includes Accept.",
        meaning: {
          fail: "The page did not return Markdown for an Accept: text/markdown request (or returned it without Vary: Accept).",
          inconclusive: "The page did not return HTTP 200 for the Markdown request, so negotiation could not be judged.",
          not_tested: "The Markdown request could not be made in this audit.",
        },
        title: { fail: "No Markdown version through content negotiation", not_tested: "Markdown negotiation was not checked" },
        limitations: "Only the audited page is requested, once. A site may offer Markdown on other paths or through a different mechanism, such as a .md address.",
      };
    case "GEO-209-CONTENT-SIGNAL":
      return {
        whatWasTested: "robots.txt was read for Content-Signal lines, such as Content-Signal: search=yes, ai-train=no.",
        whyItMatters: "Cloudflare published Content-Signal in September 2025 as a way to state in robots.txt whether content may be used for search, for real-time AI input (grounding) and for AI training.",
        geoImplications: "This check is informational and does not change the score. It is a Cloudflare convention released under CC0, not an adopted standard, and no AI provider Zyntlox tracks has confirmed that it honours it.",
        whatToVerify: "That the signals (search, ai-input, ai-train) match what you actually want, and that each is written as name=yes or name=no.",
        verificationMethod: "Open {origin}/robots.txt and look for a Content-Signal line inside a User-agent group.",
        meaning: { fail: "robots.txt has no valid Content-Signal line.", not_applicable: "robots.txt could not be read.", not_tested: "robots.txt was not checked." },
        title: { fail: "No Content-Signal in robots.txt", not_tested: "Content-Signal was not checked" },
        limitations: "Only the presence and syntax of the line are checked, not whether any crawler obeys it. A site on Cloudflare's managed robots.txt may have the line added for it.",
      };
    case "GEO-210-CONTENT-USAGE":
      return {
        whatWasTested: "robots.txt was read for Content-Usage lines, such as Content-Usage: train-ai=n.",
        whyItMatters: "The IETF AI Preferences working group is drafting a Content-Usage rule for robots.txt (and a Content-Usage HTTP header) so sites can state preferences for AI uses of their content.",
        geoImplications: "This check is informational and does not change the score. The rule is defined in an Internet-Draft, which is a work in progress and may change, and Zyntlox has not found a provider that documents honouring it.",
        whatToVerify: "That any Content-Usage line follows the current draft's syntax and states the preference you intend.",
        verificationMethod: "Open {origin}/robots.txt and look for a Content-Usage line inside a User-agent group.",
        meaning: { fail: "robots.txt has no Content-Usage line.", not_applicable: "robots.txt could not be read.", not_tested: "robots.txt was not checked." },
        title: { fail: "No Content-Usage in robots.txt", not_tested: "Content-Usage was not checked" },
        limitations: "Only the presence of the line is checked, not its values. The Content-Usage HTTP response header from the same draft is not checked.",
      };
    case "GEO-211-API-CATALOG":
      return {
        whatWasTested: "A request for /.well-known/api-catalog, reading the HTTP status and Content-Type.",
        whyItMatters: "RFC 9727 defines /.well-known/api-catalog as a standard place to publish a machine-readable list of a site's public APIs, as a Linkset (application/linkset+json).",
        geoImplications: "This check is informational and does not change the score. Most sites have no public API, so its absence is normal. It matters only if you want software, including agents, to find your APIs.",
        whatToVerify: "If you publish APIs, that /.well-known/api-catalog returns a Linkset with media type application/linkset+json.",
        verificationMethod: "Run `curl -sI -H \"Accept: application/linkset+json\" {origin}/.well-known/api-catalog`.",
        meaning: { fail: "No API catalog is published at /.well-known/api-catalog, or it is served with another media type.", inconclusive: "The address answered with a status that may come from a firewall.", not_tested: "The request could not be made." },
        title: { fail: "No API catalog at /.well-known/api-catalog", not_tested: "The API catalog was not checked" },
        limitations: "Only the address and media type are checked, not the catalog's content.",
      };
    case "GEO-202-SITEMAP-DIRECTIVE":
      return {
        whatWasTested: "robots.txt was searched for Sitemap: lines.",
        whyItMatters: "A Sitemap line tells every crawler where the site's list of URLs is, without guessing.",
        geoImplications: "It helps crawlers discover pages. A sitemap can also be submitted directly to search engines, so its absence here does not mean no sitemap exists.",
        whatToVerify: "That robots.txt contains a `Sitemap:` line with an absolute URL that returns a valid sitemap.",
        verificationMethod: "Run `curl -s {origin}/robots.txt | grep -i sitemap`.",
        meaning: { fail: "robots.txt has no Sitemap: line." },
        title: { fail: "No Sitemap declared in robots.txt" },
        limitations: "Only the directive is tested, not whether the sitemap is valid.",
      };
    case "GEO-203-SITEMAP-VALID":
      return {
        whatWasTested: "The first sitemap declared in robots.txt (or /sitemap.xml when none is declared) was fetched, its XML structure checked, and its URLs counted. For a sitemap index, up to 3 child sitemaps were read.",
        whyItMatters: "A sitemap is a list of URLs a site wants crawled. A file that cannot be fetched or parsed gives crawlers nothing to work from.",
        geoImplications: "Search engines, including those whose indexes feed AI search features, use sitemaps to discover URLs. A broken sitemap does not stop crawling, but it removes a discovery aid. Whether a given AI engine reads sitemaps is not documented for every engine.",
        whatToVerify: "That the sitemap URL returns HTTP 200, is well-formed XML, and lists the pages you want crawled.",
        verificationMethod: "Run `curl -sI {url}` to confirm HTTP 200, and open the file in a browser or an XML validator such as xmllint (`xmllint --noout sitemap.xml`).",
        meaning: {
          fail: "The sitemap did not return HTTP 200, is not well-formed, has an unexpected root element, or lists no URLs.",
          warn: "The sitemap is readable but exceeds the 50,000-URL limit of the sitemap protocol; split it with a sitemap index.",
          inconclusive: "The sitemap could not be fetched or was too large to read in full, so its validity is unknown.",
          not_tested: "The sitemap analysis was not run for this audit.",
        },
        title: { fail: "The sitemap is missing, unreadable or malformed", warn: "The sitemap exceeds the 50,000-URL limit", inconclusive: "The sitemap could not be checked", not_tested: "The sitemap was not analysed" },
        limitations: "This is a structural check, not validation against the sitemaps.org schema. Only the first declared sitemap and up to 3 children of an index are read.",
      };
    case "GEO-204-SITEMAP-URLS":
      return {
        whatWasTested: "Up to 10 evenly spaced URLs from the sitemap on the site's own host were requested without following redirects.",
        whyItMatters: "A sitemap should list the final, working address of each page. Redirecting or missing URLs waste crawl effort and signal an outdated sitemap.",
        geoImplications: "Crawlers that read the sitemap may spend requests on redirected or missing URLs instead of live pages. The effect on AI visibility is indirect and not quantified by any provider.",
        whatToVerify: "That each URL in the sitemap returns HTTP 200 directly, and that redirected URLs are replaced by their destination.",
        verificationMethod: "Run `curl -sI <url>` on a listed URL and check for HTTP 200 without a Location header.",
        meaning: {
          fail: "Every decisive sampled URL redirected or returned 404/410.",
          warn: "Some sampled URLs redirected or returned 404/410.",
          inconclusive: "None of the sampled URLs gave a decisive answer (for example because the server refused or timed out).",
          not_tested: "The sitemap analysis was not run for this audit.",
        },
        title: { fail: "Sitemap URLs redirect or do not exist", warn: "Some sitemap URLs redirect or do not exist", inconclusive: "Sitemap URLs could not be verified", not_tested: "Sitemap URLs were not checked" },
        limitations: "Only a sample is checked, not every URL. 403, 429, 5xx and timeouts are shown as unclear and are not scored, because they do not prove a URL is broken.",
      };
    case "GEO-205-SITEMAP-LASTMOD":
      return {
        whatWasTested: "Every <lastmod> value in the sitemap was checked against the W3C Datetime format required by the sitemap protocol.",
        whyItMatters: "Google documents that it uses lastmod when it is consistently and verifiably accurate. Values that are not valid dates cannot be used at all.",
        geoImplications: "Valid dates let a crawler decide which pages changed. This test checks the format only, not whether the dates are accurate.",
        whatToVerify: "That every <lastmod> is a valid date such as 2026-11-08 or 2026-11-08T10:30:00+05:00.",
        verificationMethod: "Open the sitemap and compare a few <lastmod> values with the format YYYY-MM-DD or a full ISO 8601 timestamp with a time zone.",
        meaning: {
          fail: "No lastmod value was a valid W3C Datetime.",
          warn: "Some lastmod values were not valid W3C Datetime.",
          not_tested: "The sitemap analysis was not run for this audit.",
        },
        title: { fail: "Sitemap lastmod dates are not valid", warn: "Some sitemap lastmod dates are not valid", not_tested: "Sitemap lastmod dates were not checked" },
        limitations: "Only the format is checked. The test cannot tell whether a date matches when the page actually changed.",
      };
    case "GEO-206-SITEMAP-LASTMOD-PLAUSIBLE":
      return {
        whatWasTested: "The valid <lastmod> values in the sitemap were checked for dates more than a day in the future, and for one identical day on every URL (judged only when at least 5 valid values exist).",
        whyItMatters: "Google documents that it uses lastmod only if it is consistently and verifiably accurate, and that it should reflect the last significant update. A date in the future, or the same date copied onto every page, cannot be accurate.",
        geoImplications: "This check is informational and does not change the score. Accurate dates help crawlers decide which pages changed. Google documents lastmod for its own search; other providers' use of it is not documented here.",
        whatToVerify: "That each lastmod is the date the page's content last changed in a way that matters, not the date the sitemap was generated.",
        verificationMethod: "Open the sitemap, compare a few lastmod values with the pages' real update dates, and check the dates are not later than today.",
        meaning: {
          fail: "Some lastmod values look inaccurate: they are in the future, or every URL shares one date.",
          inconclusive: "The sitemap could not be read well enough to judge its lastmod values.",
          not_tested: "The sitemap analysis was not run for this audit.",
        },
        title: { fail: "Some sitemap lastmod dates look inaccurate", not_tested: "Sitemap lastmod plausibility was not checked" },
        limitations: "Only impossible patterns are caught. A plausible date that is wrong is not detected, and the 5-value threshold for 'every URL has the same day' is a Zyntlox judgement. A site that really published everything on one day would be flagged.",
      };
    case "GEO-502-TLS-CERT":
      return {
        whatWasTested: "The certificate the site presents over HTTPS was read and checked for trust and expiry.",
        whyItMatters: "Browsers and well-behaved crawlers refuse or warn about certificates that are untrusted or expired.",
        geoImplications: "A crawler that cannot establish a trusted HTTPS connection may not fetch the page at all. How each AI crawler treats certificate errors is not documented for every provider.",
        whatToVerify: "That the certificate is issued by a trusted authority, matches the domain and is not close to expiry.",
        verificationMethod: "Run `openssl s_client -connect {host}:443 -servername {host} </dev/null 2>/dev/null | openssl x509 -noout -dates -issuer`.",
        meaning: {
          fail: "The certificate is not trusted or has expired.",
          warn: "The certificate is valid but expires in under 14 days.",
          inconclusive: "The certificate could not be read, so its validity is unknown.",
          not_tested: "The HTTP analysis was not run for this audit.",
        },
        title: { fail: "The TLS certificate is invalid or expired", warn: "The TLS certificate expires soon", inconclusive: "The TLS certificate could not be checked", not_tested: "The TLS certificate was not checked" },
        limitations: "Our server validates the certificate against its own trusted authorities, which can differ slightly from a given crawler's. Only the leaf certificate's expiry is read.",
      };
    case "GEO-503-HTTPS-REDIRECT":
      return {
        whatWasTested: "The plain http:// address was requested and up to 4 redirects were followed to see whether it ends on https://.",
        whyItMatters: "If both http and https versions answer, crawlers and users may reach either; a permanent redirect states which one is the real site.",
        geoImplications: "Duplicate http and https versions can split signals between two addresses. A permanent redirect (301/308) is the standard way to consolidate them.",
        whatToVerify: "That http://{host}/ redirects with HTTP 301 or 308 to the https:// address.",
        verificationMethod: "Run `curl -sI http://{host}/` and check for a 301 or 308 status with a Location header that starts with https://.",
        meaning: {
          fail: "The http:// address serves the page without redirecting to HTTPS.",
          warn: "http:// reaches HTTPS through a temporary redirect (302, 303 or 307).",
          inconclusive: "http:// ended without a clear answer, so the redirect could not be judged.",
          not_tested: "The HTTP analysis was not run for this audit.",
        },
        title: { fail: "Plain HTTP is not redirected to HTTPS", warn: "Plain HTTP uses a temporary redirect to HTTPS", inconclusive: "The HTTP to HTTPS redirect could not be judged", not_tested: "The HTTP to HTTPS redirect was not checked" },
        limitations: "A site that does not answer on port 80 at all is treated as HTTPS-only and is not penalised. Browsers can also upgrade to HTTPS on their own (HSTS), which this request does not see.",
      };
    case "GEO-504-REDIRECT-CHAIN":
      return {
        whatWasTested: "The redirects from the submitted URL were followed (up to 8 hops) and counted, looking for loops.",
        whyItMatters: "Every redirect is an extra request, crawlers limit how many redirects they will follow, and a loop can never be resolved.",
        geoImplications: "Long chains slow fetching and can make a crawler give up before reaching the page. One redirect (for example to the www address) is normal.",
        whatToVerify: "That the page is reached with at most one redirect and no loop.",
        verificationMethod: "Run `curl -sIL -o /dev/null -w \"%{num_redirects} redirects, final %{url_effective}\\n\" {url}`.",
        meaning: {
          fail: "The page is reached through 3 or more redirects, or a redirect loop.",
          warn: "The page is reached through 2 redirects.",
          inconclusive: "The redirect chain could not be followed to the end.",
          not_tested: "The HTTP analysis was not run for this audit.",
        },
        title: { fail: "Long or looping redirect chain", warn: "Two redirects before the page", inconclusive: "The redirect chain could not be followed", not_tested: "The redirect chain was not checked" },
        limitations: "Only the chain from the submitted URL is followed. A different entry URL (for example http:// or a trailing-slash variant) may redirect differently.",
      };
    case "GEO-505-PAGE-RESPONSE":
      return {
        whatWasTested: "The page was requested with an ordinary browser user-agent and the final response's status and content type were inspected.",
        whyItMatters: "A page that errors, or that is not HTML, cannot be read as a web page by any crawler.",
        geoImplications: "This is server accessibility for everyone. Whether a particular AI crawler is treated differently is the separate simulated-access test.",
        whatToVerify: "That the final response is HTTP 200 with a text/html content type.",
        verificationMethod: "Run `curl -sI {url}` and check the status line and Content-Type.",
        meaning: {
          fail: "The final response is an HTTP error.",
          warn: "The response succeeded but is not an HTML content type.",
          inconclusive: "The server refused or did not answer our request, so the result is unclear.",
          not_tested: "The HTTP analysis was not run for this audit.",
        },
        title: { fail: "The page returns an error", warn: "The page is not served as HTML", inconclusive: "The page response could not be judged", not_tested: "The page response was not checked" },
        limitations: "403 and 429 answers are shown as inconclusive because they may be a protection system refusing our request rather than a fault. This is one request from one location.",
      };
    case "GEO-506-RESPONSE-TIME":
      return {
        whatWasTested: "The time to response headers (time to first byte) was measured on three requests to the final URL.",
        whyItMatters: "A server that is slow to start responding makes every fetch slower for users and crawlers alike.",
        geoImplications: "This check is informational and does not change the score. No AI provider documents a speed threshold for including a site. Slow responses may cause crawlers to time out or fetch less. The thresholds used here (800 ms and 1,800 ms) follow web.dev's guidance for time to first byte and are a judgement call.",
        whatToVerify: "That the server starts responding in under 800 ms.",
        verificationMethod: "Run `curl -s -o /dev/null -w \"%{time_starttransfer}\\n\" {url}` a few times.",
        meaning: {
          fail: "The median time to first byte is over 1,800 ms.",
          warn: "The median time to first byte is between 800 and 1,800 ms.",
          inconclusive: "No timing could be measured.",
          not_tested: "The HTTP analysis was not run for this audit.",
        },
        title: { fail: "The server is very slow to respond", warn: "The server is slow to respond", inconclusive: "Response time could not be measured", not_tested: "Response time was not measured" },
        limitations: "Measured from our data centre, not from a visitor's location, and with only three samples at one moment. It includes DNS-free connection and TLS time for a fresh request.",
      };
    case "GEO-507-COMPRESSION":
      return {
        whatWasTested: "The Content-Encoding header of the HTML response was read, after advertising support for gzip and br.",
        whyItMatters: "Compressed HTML is much smaller to transfer.",
        geoImplications: "This check is informational and does not change the score. This is an efficiency measure. No AI provider documents a requirement for compression.",
        whatToVerify: "That the HTML is served with Content-Encoding gzip, br or zstd.",
        verificationMethod: "Run `curl -sI -H \"Accept-Encoding: gzip, br\" {url}` and look for a Content-Encoding header.",
        meaning: {
          fail: "The HTML response is not compressed.",
          not_tested: "The HTTP analysis was not run for this audit.",
        },
        title: { fail: "HTML is served uncompressed", not_tested: "Compression was not checked" },
        limitations: "Only the HTML response is checked, not scripts, styles or images. Responses under 1 KB or of unknown size are not judged.",
      };
    case "GEO-508-CACHE-HEADERS":
      return {
        whatWasTested: "The response headers were checked for Cache-Control, ETag or Last-Modified.",
        whyItMatters: "Cache headers let browsers and crawlers avoid re-downloading unchanged pages.",
        geoImplications: "This check is informational and does not change the score. Informational only: no AI provider documents any effect of cache headers on visibility or citation, so this check never changes the score.",
        whatToVerify: "That the response carries Cache-Control, ETag or Last-Modified.",
        verificationMethod: "Run `curl -sI {url}` and look for those headers.",
        meaning: {
          fail: "The response carries no cache headers.",
          not_tested: "The HTTP analysis was not run for this audit.",
        },
        title: { fail: "No cache headers on the response", not_tested: "Cache headers were not checked" },
        limitations: "Whether the caching policy is appropriate for the site is not judged.",
      };
    case "GEO-602-INITIAL-HTML":
      return {
        whatWasTested: "The readable text in the HTML exactly as the server sends it was counted and, when a browser rendering of the page was available, compared with the text after scripts ran. The served HTML was also searched for an empty app container or an \"enable JavaScript\" notice.",
        whyItMatters: "A crawler that does not run scripts sees only the served HTML. If the page's content is added by JavaScript, such a crawler may see an almost empty page.",
        geoImplications: "This check is informational and does not change the score. Google documents that it renders JavaScript. No major AI provider documents whether its crawler runs scripts, so a JavaScript-rendered site is not assumed to be invisible to AI; the result shows how much of the content a crawler would get without running scripts. Server-side rendering or pre-rendering is the usual way to put content in the served HTML.",
        whatToVerify: "That the page's main text appears when you view the page source (not the inspected DOM) or when you request the page with JavaScript disabled.",
        verificationMethod: "Run `curl -s {url}` and look for the page's main headings and paragraphs in the output, or open the page with JavaScript disabled in your browser's developer settings.",
        meaning: {
          fail: "Most of the page's readable text is not in the HTML the server sends; it appears only after scripts run.",
          warn: "A part of the page's readable text is added by scripts and is not in the HTML the server sends.",
          inconclusive: "Little text is in the served HTML and no browser rendering was available to tell whether the page is small or depends on scripts.",
          not_tested: "The server's own HTML was not available to measure.",
        },
        title: { fail: "Most content is added by JavaScript", warn: "Some content is added by JavaScript", inconclusive: "Content availability without JavaScript is unclear", not_tested: "Content in the server's HTML was not measured" },
        limitations: "It measures the amount of text, not which text. Content shown only after a click or scroll is not tested. The browser rendering is taken once, at the time of the audit; the CLI has no browser, so it can only judge the served HTML.",
      };
    case "GEO-601-PAGE-WEIGHT":
      return {
        whatWasTested: "The page HTML was split by fixed rules into readable text, HTML tags and whitespace, inline scripts, inline styles, inline SVG, JSON-LD and comments. Each part was measured in characters and its tokens estimated as characters divided by 4.",
        whyItMatters: "An AI agent that reads a raw page pays for every character it loads into its context window. A page that is mostly scripts and markup leaves little room for the actual content, and may be cut off when it exceeds the window.",
        geoImplications: "This check is informational and does not change the score. No AI provider documents a page-size threshold, and many AI tools extract the text before the model sees it, so the HTML figure is the cost of an agent that reads the raw page, not a measured bill. Smaller, cleaner pages are cheaper to read; whether that changes visibility or citation is not documented.",
        whatToVerify: "How much of the page HTML is readable text, and whether large inline scripts, styles or SVG graphics could be moved to external files.",
        verificationMethod: "Run `curl -s {url} | wc -c` for the size in bytes, and compare with the length of the text you can select on the page. Paste the HTML into a tokenizer such as OpenAI's tokenizer page for a model-specific count.",
        meaning: { fail: "The page HTML was not available, so its weight could not be measured.", not_tested: "The page HTML was not available to measure." },
        title: { fail: "Page weight could not be measured", not_tested: "Page weight was not measured" },
        limitations: "The token figure is an estimate (characters / 4); real tokenizers differ by model and language, and markup usually costs more tokens per character than prose. In the web report the HTML is the page after scripts ran (rendered) when the browser scraper was used, and the served HTML otherwise; the CLI always measures the served HTML.",
      };
    case "GEO-401-STAT-DENSITY":
      return {
        whatWasTested: "The page text was scanned for percentages, dollar amounts and numbers with thousands separators.",
        whyItMatters: "Concrete figures are easy to quote and to check, so answer engines can attribute them.",
        geoImplications: "Pages with specific, sourced figures may be easier to cite than pages with only general claims. This test is a rough proxy: it counts figures, not their accuracy or originality.",
        whatToVerify: "That the page states specific, accurate figures where they are relevant.",
        verificationMethod: "Read the page text and count the quantitative claims; the audit counts matches of %, $ amounts and comma-separated numbers.",
        meaning: { fail: "No quantitative figures were found in the page text.", warn: "Some quantitative figures were found, fewer than the 5 that earn full credit." },
        title: { fail: "No quantitative figures in page text", warn: "Few quantitative figures in page text" },
        limitations: "It counts patterns, not meaning, and does not measure information gain. Do not add numbers just to raise the score.",
      };
  }
  return {
    whatWasTested: def.description, whyItMatters: "", geoImplications: "", whatToVerify: def.expected, verificationMethod: "",
    meaning: {}, title: {}, limitations: null,
  };
}
