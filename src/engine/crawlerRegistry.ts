/**
 * Provider registry for AI and search crawlers (roadmap Stage 1).
 *
 * Everything here is taken from the providers' own documentation, checked on LAST_VERIFIED.
 * Two honesty flags matter:
 *  - `userAgentSource`: "official_docs" means the string follows an example printed in the provider's
 *    docs; "pattern" means the exact string was not available to us and is built from the provider's
 *    published token and product-page convention. The token is what servers and robots.txt match on.
 *    Providers change version numbers, so the version in a string may lag the real crawler.
 *  - `robotsBehavior`: user-initiated fetchers (ChatGPT-User) may ignore robots.txt by design, so a
 *    robots.txt "block" is not guaranteed to stop them.
 *
 * To add a provider, add an entry. Nothing else in the audit engine needs to change.
 */

export const REGISTRY_LAST_VERIFIED = "2026-11-28";

export type CrawlerKind = "crawler" | "control_token";
export type CrawlerCategory = "training" | "search" | "user_action" | "search_and_ai_features" | "control";

export interface CrawlerEntry {
  id: string;
  provider: "OpenAI" | "Anthropic" | "Google" | "Microsoft" | "Perplexity" | "Apple" | "DuckDuckGo" | "Meta" | "Amazon" | "Common Crawl" | "Yandex";
  name: string;
  /** Token matched in robots.txt `User-agent:` lines. */
  token: string;
  kind: CrawlerKind;
  category: CrawlerCategory;
  purpose: string;
  robotsBehavior: "honors" | "may_ignore_user_initiated";
  /** String sent in the simulated-access test. Null for control tokens (no HTTP request exists). */
  userAgent: string | null;
  userAgentSource: "official_docs" | "pattern" | null;
  docsUrl: string;
  /** Provider-published IP ranges, for verifying genuine crawler traffic in server logs. */
  ipRangesUrl: string | null;
  verifyUrl: string | null;
  lastVerified: string;
  note?: string;
}

const CHROME = "Chrome/130.0.0.0 Safari/537.36";

export const CRAWLER_REGISTRY: CrawlerEntry[] = [
  {
    id: "gptbot", provider: "OpenAI", name: "GPTBot", token: "GPTBot", kind: "crawler", category: "training",
    purpose: "Crawls content that may be used to train OpenAI's generative AI foundation models.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot",
    userAgentSource: "official_docs",
    docsUrl: "https://developers.openai.com/api/docs/bots", ipRangesUrl: "https://openai.com/gptbot.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "oai-searchbot", provider: "OpenAI", name: "OAI-SearchBot", token: "OAI-SearchBot", kind: "crawler", category: "search",
    purpose: "Surfaces websites in ChatGPT's search features. Controls search eligibility, separately from GPTBot.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot",
    userAgentSource: "pattern",
    docsUrl: "https://developers.openai.com/api/docs/bots", ipRangesUrl: "https://openai.com/searchbot.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "chatgpt-user", provider: "OpenAI", name: "ChatGPT-User", token: "ChatGPT-User", kind: "crawler", category: "user_action",
    purpose: "Fetches a page when a ChatGPT user or Custom GPT action asks for it. Not an automatic crawler.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
    userAgentSource: "official_docs",
    docsUrl: "https://developers.openai.com/api/docs/bots", ipRangesUrl: "https://openai.com/chatgpt-user.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "OpenAI says robots.txt rules may not apply to ChatGPT-User because users trigger the requests.",
  },
  {
    id: "claudebot", provider: "Anthropic", name: "ClaudeBot", token: "ClaudeBot", kind: "crawler", category: "training",
    purpose: "Collects web content that could contribute to model training.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
    userAgentSource: "pattern",
    docsUrl: "https://support.claude.com/en/articles/8896518-claudebot", ipRangesUrl: "https://claude.com/crawling/bots.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "claude-searchbot", provider: "Anthropic", name: "Claude-SearchBot", token: "Claude-SearchBot", kind: "crawler", category: "search",
    purpose: "Navigates the web to improve the quality of Claude search results.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +searchbot@anthropic.com)",
    userAgentSource: "pattern",
    docsUrl: "https://support.claude.com/en/articles/8896518-claudebot", ipRangesUrl: "https://claude.com/crawling/bots.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "claude-user", provider: "Anthropic", name: "Claude-User", token: "Claude-User", kind: "crawler", category: "user_action",
    purpose: "Retrieves a page when a Claude user asks a question that needs it. User-initiated.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)",
    userAgentSource: "pattern",
    docsUrl: "https://support.claude.com/en/articles/8896518-claudebot", ipRangesUrl: "https://claude.com/crawling/bots.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "googlebot", provider: "Google", name: "Googlebot", token: "Googlebot", kind: "crawler", category: "search_and_ai_features",
    purpose: "Google Search crawler; its index also serves Google's AI search features.",
    robotsBehavior: "honors",
    userAgent: `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) ${CHROME}`,
    userAgentSource: "official_docs",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers",
    ipRangesUrl: "https://developers.google.com/static/crawling/ipranges/common-crawlers.json",
    verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Google documents the Chrome version in this string as a changing placeholder.",
  },
  {
    id: "google-extended", provider: "Google", name: "Google-Extended", token: "Google-Extended", kind: "control_token", category: "control",
    purpose: "robots.txt control token: whether content Google crawls may be used to train and ground Gemini models.",
    robotsBehavior: "honors",
    userAgent: null, userAgentSource: null,
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers", ipRangesUrl: null, verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Google: it has no separate HTTP user agent, and it does not affect inclusion in Google Search or act as a ranking signal.",
  },
  {
    id: "bingbot", provider: "Microsoft", name: "Bingbot", token: "Bingbot", kind: "crawler", category: "search_and_ai_features",
    purpose: "Bing's crawler; discovers and indexes pages for Bing Search, which also feeds Copilot.",
    robotsBehavior: "honors",
    userAgent: `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) ${CHROME}`,
    userAgentSource: "pattern",
    docsUrl: "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0", ipRangesUrl: null,
    verifyUrl: "https://www.bing.com/toolbox/verify-bingbot",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Microsoft's own crawler page could not be fetched when this entry was verified; the string and purpose come from a secondary source that cites Bing's verify tool. Re-verify against Microsoft's documentation.",
  },
  {
    id: "perplexitybot", provider: "Perplexity", name: "PerplexityBot", token: "PerplexityBot", kind: "crawler", category: "search",
    purpose: "Surfaces and links websites in Perplexity search results. Perplexity states it is not used to crawl content for foundation models.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
    userAgentSource: "official_docs",
    docsUrl: "https://docs.perplexity.ai/docs/resources/perplexity-crawlers", ipRangesUrl: "https://www.perplexity.ai/perplexitybot.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "perplexity-user", provider: "Perplexity", name: "Perplexity-User", token: "Perplexity-User", kind: "crawler", category: "user_action",
    purpose: "Visits a page when a Perplexity user asks a question that needs it. User-initiated; Perplexity says it is not used for crawling or for training.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: "Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)",
    userAgentSource: "pattern",
    docsUrl: "https://docs.perplexity.ai/docs/resources/perplexity-crawlers", ipRangesUrl: "https://www.perplexity.ai/perplexity-user.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Perplexity says that since a user requested the fetch, this fetcher generally ignores robots.txt rules.",
  },
  {
    id: "duckassistbot", provider: "DuckDuckGo", name: "DuckAssistBot", token: "DuckAssistBot", kind: "crawler", category: "search",
    purpose: "Crawls pages in real time for DuckDuckGo's AI-assisted answers, which cite their sources. DuckDuckGo says the data is not used to train AI models.",
    robotsBehavior: "honors",
    userAgent: "DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)",
    userAgentSource: "official_docs",
    docsUrl: "https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot", ipRangesUrl: "https://duckduckgo.com/duckassistbot.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "DuckDuckGo says a robots.txt change takes effect after 72 hours and that opting out does not affect organic search rankings.",
  },
  {
    id: "applebot", provider: "Apple", name: "Applebot", token: "Applebot", kind: "crawler", category: "search",
    purpose: "Apple's crawler. Its data powers search features in Apple products and may also help train Apple's generative AI models.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)",
    userAgentSource: "pattern",
    docsUrl: "https://support.apple.com/en-us/HT6619", ipRangesUrl: null, verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Apple says Applebot traffic is generally identified by reverse DNS in the *.applebot.apple.com domain.",
  },
  {
    id: "applebot-extended", provider: "Apple", name: "Applebot-Extended", token: "Applebot-Extended", kind: "control_token", category: "control",
    purpose: "robots.txt control token: whether content Applebot has crawled may be used to train Apple's general-purpose foundation models.",
    robotsBehavior: "honors",
    userAgent: null, userAgentSource: null,
    docsUrl: "https://support.apple.com/en-us/HT6619", ipRangesUrl: null, verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Apple: Applebot-Extended does not crawl webpages, and pages that disallow it can still be included in search results.",
  },
  {
    id: "meta-webindexer", provider: "Meta", name: "Meta-WebIndexer", token: "Meta-WebIndexer", kind: "crawler", category: "search",
    purpose: "Analyzes web content to improve Meta AI search results. Meta says allowing it helps Meta AI cite and link to your content.",
    robotsBehavior: "honors",
    userAgent: "meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    userAgentSource: "official_docs",
    docsUrl: "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers", ipRangesUrl: null, verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "meta-externalagent", provider: "Meta", name: "Meta-ExternalAgent", token: "Meta-ExternalAgent", kind: "crawler", category: "training",
    purpose: "Crawls the web to train Meta's foundation AI models or to improve products by indexing content directly.",
    robotsBehavior: "honors",
    userAgent: "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    userAgentSource: "official_docs",
    docsUrl: "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers", ipRangesUrl: null, verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "meta-externalfetcher", provider: "Meta", name: "Meta-ExternalFetcher", token: "Meta-ExternalFetcher", kind: "crawler", category: "user_action",
    purpose: "Fetches individual links at a user's request, supporting agentic AI features.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: "meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    userAgentSource: "official_docs",
    docsUrl: "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers", ipRangesUrl: null, verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Meta says this crawler may bypass robots.txt rules.",
  },
  {
    id: "amzn-searchbot", provider: "Amazon", name: "Amzn-SearchBot", token: "Amzn-SearchBot", kind: "crawler", category: "search",
    purpose: "Powers search experiences in Amazon products such as Alexa. Amazon says it does not crawl content for generative AI training.",
    robotsBehavior: "honors",
    userAgent: `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amzn-SearchBot/0.1) ${CHROME}`,
    userAgentSource: "official_docs",
    docsUrl: "https://developer.amazon.com/amazonbot", ipRangesUrl: "https://developer.amazon.com/amazonbot/searchbot-ip-addresses/", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Amazon prints Chrome/W.X.Y.Z in this string as a changing placeholder. Amazon says setting changes can take about 24 hours.",
  },
  {
    id: "amzn-user", provider: "Amazon", name: "Amzn-User", token: "Amzn-User", kind: "crawler", category: "user_action",
    purpose: "Fetches live web information when a user's action needs it, such as answering an Alexa question. Amazon says it does not crawl content for generative AI training.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amzn-User/0.1) ${CHROME}`,
    userAgentSource: "official_docs",
    docsUrl: "https://developer.amazon.com/amazonbot", ipRangesUrl: "https://developer.amazon.com/amazonbot/live-ip-addresses/", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Amazon says Amzn-User may not follow all robots.txt directives because user-initiated actions can bypass them.",
  },
  {
    id: "amazonbot", provider: "Amazon", name: "Amazonbot", token: "Amazonbot", kind: "crawler", category: "training",
    purpose: "Amazon's crawler, used to improve its products and services. Amazon says it may also be used to train its AI models.",
    robotsBehavior: "honors",
    userAgent: `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1) ${CHROME}`,
    userAgentSource: "official_docs",
    docsUrl: "https://developer.amazon.com/amazonbot", ipRangesUrl: "https://developer.amazon.com/amazonbot/ip-addresses/", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Amazon prints Chrome/W.X.Y.Z in this string as a changing placeholder.",
  },
  {
    id: "ccbot", provider: "Common Crawl", name: "CCBot", token: "CCBot", kind: "crawler", category: "training",
    purpose: "Common Crawl's web crawler, whose public archive is widely used as a source of AI training data.",
    robotsBehavior: "honors",
    userAgent: "CCBot/2.0 (https://commoncrawl.org/faq/)",
    userAgentSource: "official_docs",
    docsUrl: "https://commoncrawl.org/ccbot", ipRangesUrl: "https://index.commoncrawl.org/ccbot.json", verifyUrl: null,
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Common Crawl documents blocking CCBot with a robots.txt rule and warns that other crawlers falsely identify themselves as CCBot.",
  },
  {
    id: "googleother", provider: "Google", name: "GoogleOther", token: "GoogleOther", kind: "crawler", category: "search_and_ai_features",
    purpose: "A generic Google crawler that product teams use to fetch publicly accessible content, such as one-off research crawls. It does not affect any specific product.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 (compatible; GoogleOther)", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers", ipRangesUrl: "https://developers.google.com/static/crawling/ipranges/common-crawlers.json", verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Google lists GoogleOther-Image and GoogleOther-Video as variants that fall back to GoogleOther.",
  },
  {
    id: "google-cloudvertexbot", provider: "Google", name: "Google-CloudVertexBot", token: "Google-CloudVertexBot", kind: "crawler", category: "user_action",
    purpose: "Crawls content when site owners request it, to build Vertex AI Agents. Google says it has no effect on Search or other products.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 (compatible; Google-CloudVertexBot)", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers", ipRangesUrl: "https://developers.google.com/static/crawling/ipranges/common-crawlers.json", verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "storebot-google", provider: "Google", name: "Storebot-Google", token: "Storebot-Google", kind: "crawler", category: "search",
    purpose: "Crawls for all Google Shopping surfaces, such as the Shopping tab in Google Search.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 (compatible; Storebot-Google)", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers", ipRangesUrl: "https://developers.google.com/static/crawling/ipranges/common-crawlers.json", verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "googlebot-image", provider: "Google", name: "Googlebot-Image", token: "Googlebot-Image", kind: "crawler", category: "search",
    purpose: "Crawls images, logos and favicons for Google Images, Discover, Video mode and Search features that show them. Falls back to Googlebot.",
    robotsBehavior: "honors",
    userAgent: "Googlebot-Image/1.0", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers", ipRangesUrl: "https://developers.google.com/static/crawling/ipranges/common-crawlers.json", verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "googlebot-video", provider: "Google", name: "Googlebot-Video", token: "Googlebot-Video", kind: "crawler", category: "search",
    purpose: "Crawls for video-related Google Search features and other video-dependent products. Falls back to Googlebot.",
    robotsBehavior: "honors",
    userAgent: "Googlebot-Video/1.0", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers", ipRangesUrl: "https://developers.google.com/static/crawling/ipranges/common-crawlers.json", verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
  },
  {
    id: "yandexbot", provider: "Yandex", name: "YandexBot", token: "YandexBot", kind: "crawler", category: "search",
    purpose: "Yandex's main indexing robot, which builds the index behind Yandex Search.",
    robotsBehavior: "honors",
    userAgent: "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)", userAgentSource: "pattern",
    docsUrl: "https://yandex.com/support/webmaster/en/robot-workings/check-yandex-robots", ipRangesUrl: null, verifyUrl: "https://yandex.com/support/webmaster/en/robot-workings/check-yandex-robots",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Yandex says some of its other robots may ignore robots.txt rules written for User-agent: Yandex, so those must be addressed by their own name.",
  },
  {
    id: "google-agent", provider: "Google", name: "Google-Agent", token: "Google-Agent", kind: "crawler", category: "user_action",
    purpose: "Used by agents running on Google infrastructure to browse the web and act on a user's request.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: "Mozilla/5.0 (compatible; Google-Agent)", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers", ipRangesUrl: null, verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Google says that because a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules.",
  },
  {
    id: "google-gemininotebook", provider: "Google", name: "Google-GeminiNotebook", token: "Google-GeminiNotebook", kind: "crawler", category: "user_action",
    purpose: "Requests individual URLs that users add as sources for Gemini Notebook projects. It replaces the former token Google-NotebookLM.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: "Mozilla/5.0 (compatible; Google-GeminiNotebook)", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers", ipRangesUrl: null, verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Google says that because a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules.",
  },
  {
    id: "google-pinpoint", provider: "Google", name: "Google-Pinpoint", token: "Google-Pinpoint", kind: "crawler", category: "user_action",
    purpose: "Requests URLs that Pinpoint users add to their document collections.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: "Mozilla/5.0 (compatible; Google-Pinpoint)", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers", ipRangesUrl: null, verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Google says that because a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules.",
  },
  {
    id: "google-read-aloud", provider: "Google", name: "Google-Read-Aloud", token: "Google-Read-Aloud", kind: "crawler", category: "user_action",
    purpose: "Fetches a web page on a user's request and reads it aloud with text-to-speech.",
    robotsBehavior: "may_ignore_user_initiated",
    userAgent: "Mozilla/5.0 (compatible; Google-Read-Aloud)", userAgentSource: "pattern",
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers", ipRangesUrl: null, verifyUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
    lastVerified: REGISTRY_LAST_VERIFIED,
    note: "Google says that because a user requested the fetch, user-triggered fetchers generally ignore robots.txt rules.",
  },
];

export const crawlerByToken = (token: string): CrawlerEntry | undefined =>
  CRAWLER_REGISTRY.find((c) => c.token.toLowerCase() === token.toLowerCase());

/** A browser-like user agent used as the control request in the simulated-access test. */
export const CONTROL_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ${CHROME}`;
