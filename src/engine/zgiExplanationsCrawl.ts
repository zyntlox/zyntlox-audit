import type { Explanation } from "./zgiExplanations";

/**
 * Explanations for the multi-page crawl tests (roadmap Stage 3). All are informational: they are
 * read from a bounded crawl, not the whole site, and no AI provider documents them as a factor.
 */

const INFO = "This check is informational and does not change the score. ";
const NOT_DOCUMENTED = "No major AI provider documents it as a factor, so its effect on AI visibility is unknown.";
const SAMPLE = "Only the pages reached by a bounded crawl (up to 25 pages, 12 seconds) are checked, without running scripts, so links that scripts add are not seen.";
const e = (x: Omit<Explanation, "limitations"> & { limitations?: string | null }): Explanation => ({ limitations: null, ...x });

export const CRAWL_EXPLANATIONS: Record<string, Explanation> = {
  "GEO-801-INTERNAL-LINKS": e({
    whatWasTested: "The internal links of the page were followed, and the pages they lead to (up to 25) were requested. Targets that answered HTTP 404 or 410 were counted.",
    whyItMatters: "A link that leads to a missing page sends readers and crawlers to a dead end.",
    geoImplications: INFO + "Google's link guidance says links should lead to working pages. " + NOT_DOCUMENTED,
    whatToVerify: "That each listed URL is meant to be gone, or that the link to it is fixed or removed.",
    verificationMethod: "Open each listed URL in a browser, then find the page that links to it (the evidence shows which one).",
    meaning: { fail: "At least one internal link leads to a page that does not exist." },
    title: { fail: "Some internal links lead to missing pages" },
    limitations: SAMPLE + " A refusal (HTTP 403 or 429), a server error or a timeout is not counted as broken, because it may be our request that was refused.",
  }),
  "GEO-802-INTERNAL-REDIRECTS": e({
    whatWasTested: "The pages that internal links lead to were requested without following redirects, and those that answered with a redirect (HTTP 3xx) were counted.",
    whyItMatters: "A link that goes through a redirect costs an extra request each time, and many redirects usually mean links were not updated after a page moved.",
    geoImplications: INFO + "A redirect still works and passes a visitor on. " + NOT_DOCUMENTED,
    whatToVerify: "That the links point straight at the final address of each page.",
    verificationMethod: "Open each listed URL and compare it with the address the browser ends up on.",
    meaning: { fail: "At least one internal link points at a URL that redirects." },
    title: { fail: "Some internal links point at redirecting URLs" },
    limitations: SAMPLE + " Redirect targets are recorded, not followed.",
  }),
  "GEO-803-CANONICAL-CONSISTENCY": e({
    whatWasTested: "The canonical link of every crawled HTML page was read and compared with the page's own URL.",
    whyItMatters: "Google uses the canonical link to choose which of several similar URLs to show. A page that names itself leaves no doubt.",
    geoImplications: INFO + "Google recommends a canonical, but a canonical on a different page of the same site can be intentional, for example for a filtered list. A canonical on another site hands the page over to that site. " + NOT_DOCUMENTED,
    whatToVerify: "That each listed page's canonical is the address you want shown, and that none points at another site by mistake.",
    verificationMethod: "View the source of a listed page and search for `rel=\"canonical\"`.",
    meaning: { fail: "Some crawled pages have no canonical, point their canonical at a different page, or point it at another site." },
    title: { fail: "Canonical URLs differ between pages" },
    limitations: SAMPLE + " Which canonical is the right one is a decision only the site's owner can make, so differences are reported, not judged.",
  }),
  "GEO-804-DUPLICATE-URLS": e({
    whatWasTested: "The internal URLs found in links and in the sitemap were grouped after removing differences in www, trailing slash, index.html and tracking parameters.",
    whyItMatters: "When one page is linked under several addresses, signals such as links and visits are split between them.",
    geoImplications: INFO + "Google documents that duplicate URLs are handled with a canonical link or a redirect. " + NOT_DOCUMENTED,
    whatToVerify: "That each listed group is one page, and that one address is chosen with a redirect or a canonical.",
    verificationMethod: "Open the listed addresses in a browser and check whether they show the same page.",
    meaning: { fail: "Some pages are linked under more than one URL spelling." },
    title: { fail: "Some pages have more than one URL" },
    limitations: SAMPLE + " Case differences in paths and other query parameters are not treated as the same page.",
  }),
  "GEO-805-ORPHAN-PAGES": e({
    whatWasTested: "The URLs listed in the sitemap were compared with every internal link found by the crawl. This is judged only when the crawl reached all the linked pages.",
    whyItMatters: "A page that is in the sitemap but linked from nowhere is hard for a visitor to find and shows that the sitemap and the site have drifted apart.",
    geoImplications: INFO + "Google says a sitemap helps discovery, and well-linked pages are found more easily. " + NOT_DOCUMENTED,
    whatToVerify: "That each listed page is meant to be public and, if so, that a page links to it.",
    verificationMethod: "Search your site's navigation and pages for a link to each listed address.",
    meaning: { fail: "Some URLs in the sitemap were not linked from any crawled page.", inconclusive: "The crawl did not reach every page, or pages need scripts to show their links, so unlinked pages cannot be told apart from pages the crawl did not reach." },
    title: { fail: "Some sitemap pages are not linked from the site", inconclusive: "Unlinked sitemap pages could not be determined" },
    limitations: "Needs a complete crawl: sites with more than about 25 reachable pages cannot be judged. Links added by scripts are not seen. Pages linked only from outside the site count as unlinked.",
  }),
  "GEO-806-SITEMAP-INDEXABLE": e({
    whatWasTested: "The crawled pages that are also listed in the sitemap were checked for a noindex directive in the meta robots tag and the X-Robots-Tag header.",
    whyItMatters: "A sitemap invites crawlers to a page and noindex asks them not to index it, so the two say opposite things.",
    geoImplications: INFO + "Google's sitemap guidance says to list the pages you want to appear in search. " + NOT_DOCUMENTED,
    whatToVerify: "That each listed page is meant to be hidden, in which case remove it from the sitemap, or that noindex is removed.",
    verificationMethod: "View the page source and search for `noindex`, or check the response headers for X-Robots-Tag.",
    meaning: { fail: "At least one page listed in the sitemap carries noindex." },
    title: { fail: "Some sitemap pages are marked noindex" },
    limitations: SAMPLE + " Only pages that were both crawled and listed in the sitemap are compared.",
  }),
};
