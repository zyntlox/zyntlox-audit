import type { Explanation } from "./zgiExplanations";

/**
 * Explanations for the retrieval-structure, author and query-URL tests (ZGI 2.6). All informational.
 * The word limits in GEO-712 and GEO-713 are Zyntlox judgements: no search engine or AI provider
 * publishes how it splits a page into passages or which paragraph it prefers, and the text says so.
 */

const INFO = "This check is informational and does not change the score. ";
const NOT_DOCUMENTED = "No major AI provider documents it as a factor, so its effect on AI visibility is unknown.";
const e = (x: Omit<Explanation, "limitations"> & { limitations?: string | null }): Explanation => ({ limitations: null, ...x });

export const RETRIEVAL_EXPLANATIONS: Record<string, Explanation> = {
  "GEO-712-TEXT-BLOCKS": e({
    whatWasTested: "The text between headings was counted in words, leaving out navigation, footer and aside blocks, and the longest stretches were listed.",
    whyItMatters: "Headings mark where one topic ends and the next begins. A very long stretch of text with no heading gives a reader, or a program that splits a page into passages, no marker to divide it by.",
    geoImplications: INFO + "Systems that retrieve passages from pages may split text in ways their providers do not publish. The 300-word mark is a Zyntlox judgement, not a published rule. " + NOT_DOCUMENTED,
    whatToVerify: "That the long stretches listed are meant to be one block, or can be divided under sub-headings or lists.",
    verificationMethod: "Open the page and look at the passage under the heading named in the evidence; count its words with any word counter.",
    meaning: { fail: "At least one stretch of text is longer than 300 words without a heading." },
    title: { fail: "Some text runs a long way without a heading" },
    limitations: "Words are counted from the page's HTML, so text added by scripts is not counted when no browser rendering was available. Whether a long passage is a problem depends on the content; a legal text or a story may be legitimately long.",
  }),
  "GEO-713-ANSWER-AFTER-H1": e({
    whatWasTested: "The first paragraph between the H1 and the next heading was found and its words were counted.",
    whyItMatters: "A short paragraph straight after the title tells a reader what the page is about before the detail begins.",
    geoImplications: INFO + "Some people recommend opening a page with a direct summary. No search engine or AI provider documents that it prefers one, and the 20 to 100 word range is a Zyntlox judgement. " + NOT_DOCUMENTED,
    whatToVerify: "That the opening of the page states in a few sentences what it covers, if that suits the page.",
    verificationMethod: "Open the page and read what comes straight after the main heading.",
    meaning: { fail: "No paragraph of 20 to 100 words follows the H1." },
    title: { fail: "No short summary follows the main heading" },
    limitations: "Only a paragraph (a <p> element) counts. An opening that uses a list, an image, a banner or a different element is not recognised, and a landing page may rightly open with something other than a paragraph.",
  }),
  "GEO-309-AUTHOR-PERSON": e({
    whatWasTested: "Article, BlogPosting and NewsArticle structured data was checked for a declared author with a name and a url or sameAs profile link.",
    whyItMatters: "A named author with a profile link lets a reader, or a program, see who wrote the article.",
    geoImplications: INFO + "Google's article structured data guidance lists the author's name and url as recommended properties. Whether AI search engines use author data is not documented. " + NOT_DOCUMENTED,
    whatToVerify: "That each article's structured data includes an author with a name and a link to a profile page.",
    verificationMethod: "View the page source and find the `\"author\"` property inside the Article block, or use Google's Rich Results Test.",
    meaning: { fail: "An article declares no named author.", warn: "Authors are named, but some have no url or sameAs profile link." },
    title: { fail: "An article does not name its author", warn: "Some article authors have no profile link" },
    limitations: "Only JSON-LD on this page is read. An author shown in the visible text but not in structured data is not seen, and the check says nothing about whether the author is a real expert.",
  }),
  "GEO-807-QUERY-LINKS": e({
    whatWasTested: "The internal URLs found by the crawl were counted for query parameters such as ?color=black (tracking parameters ignored), and the canonical of the parameter URLs that were fetched was read.",
    whyItMatters: "Filters, sorting and session parameters can create a very large number of URLs that show nearly the same content.",
    geoImplications: INFO + "Google documents that faceted navigation and similar parameters can create very many URLs and waste crawling. The 5 URL and 20% limits are Zyntlox judgements. Whether AI crawlers behave the same way is not documented.",
    whatToVerify: "That parameter URLs are meant to be crawled, or that they name the clean URL as their canonical.",
    verificationMethod: "Open one of the listed URLs, view the page source and look at its `rel=\"canonical\"` link.",
    meaning: { fail: "Many internal links lead to URLs with query parameters." },
    title: { fail: "Many internal links carry query parameters" },
    limitations: "Only a bounded crawl (up to 25 pages) is read, so this counts a sample of the site's links, not the number of URLs a crawler could reach. Some parameters, such as page numbers, are legitimate.",
  }),
};
