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

export const REGISTRY_LAST_VERIFIED = "2026-11-07";

export type CrawlerKind = "crawler" | "control_token";
export type CrawlerCategory = "training" | "search" | "user_action" | "search_and_ai_features" | "control";

export interface CrawlerEntry {
  id: string;
  provider: "OpenAI" | "Anthropic" | "Google" | "Microsoft" | "Perplexity";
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
];

export const crawlerByToken = (token: string): CrawlerEntry | undefined =>
  CRAWLER_REGISTRY.find((c) => c.token.toLowerCase() === token.toLowerCase());

/** A browser-like user agent used as the control request in the simulated-access test. */
export const CONTROL_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ${CHROME}`;
