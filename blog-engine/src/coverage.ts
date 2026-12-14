// The kit says never write on a topic the blog already covers. Demand topics
// are planned against the live titles by keyword, but Hemnature posts are in
// Dutch, so a word-overlap check cannot see that "Eczeem bij kindjes: de
// cruciale rol van binnenuit" is the live "Baby eczema and gut health" post.
// One short model call compares the source with the live titles before the
// expensive write; a covered post is skipped and stays out of the ledger.

import type { ChatMessage } from "blog-automation";
import { htmlToText } from "./gate/text.js";
import type { JsonLlm } from "./gated-write.js";
import type { ScrapedPost } from "./scraper.js";
import { usableKeyword } from "./seo-brief.js";
import type { ArticleSummary } from "./shopify-adapter.js";

/** Enough of the source for the model to see its angle, not the whole post. */
const SOURCE_CHARS = 1_500;
/** Candidate keywords for DataForSEO; the one with the most UK searches leads the article. */
const MAX_SEEDS = 3;

const COVERAGE_SYSTEM = `You keep a UK skincare blog from publishing two articles on the same topic.

You get a source blog post (often in Dutch) that may be rewritten as a new English article, and the list of articles the blog already has.

The source is covered when an existing article answers the same reader question: the same condition, product type or routine, for the same reader, even if the wording, language or angle differs. A broader article covers a narrower source only when the source would repeat most of it. Sharing one keyword, such as "baby" or "natural", does not make a source covered.

Also give search_seeds: 1 to 3 short English phrases a UK shopper would type into Google to find the article this source would become, such as "baby eczema cream" or "stretch marks in pregnancy". Vary them: one broad phrase of two or three words, and other wordings or synonyms (such as "infant" for "baby"), because Google hides the search volume of some phrases and the one with the most searches leads the article. Plain search words only: no brand names, and never "organic", "safe", "best" or "natural" claims.

Reply with JSON only: {"covered_by": "<handle of the existing article>" or null, "reason": "<one short sentence>", "search_seeds": ["<phrase>"]}`;

export interface Coverage {
  /** Handle of the live article that already covers the source; null when none does. */
  coveredBy: string | null;
  reason: string;
  /** English search phrases for the article the source would become, brand-rule-clean, at most three. */
  seeds: string[];
}

export async function sourceCoverage(llm: JsonLlm, post: ScrapedPost, articles: ArticleSummary[]): Promise<Coverage> {
  if (articles.length === 0) return { coveredBy: null, reason: "the blog has no articles yet", seeds: [] };
  const list = articles.map((a) => `- ${a.handle}: ${a.title}`).join("\n");
  const excerpt = htmlToText(post.html_tr).slice(0, SOURCE_CHARS);
  const messages: ChatMessage[] = [
    { role: "system", content: COVERAGE_SYSTEM },
    {
      role: "user",
      content: `SOURCE TITLE: ${post.title_tr}\n\nSOURCE START:\n${excerpt}\n\nEXISTING ARTICLES (handle: title):\n${list}`,
    },
  ];
  const { data } = await llm.chatJSON<{ covered_by?: unknown; reason?: unknown; search_seeds?: unknown }>(messages, {
    temperature: 0,
    // Sonnet reasons before it answers and the reasoning counts against this
    // limit: at 300 the whole budget went on thinking and the reply was empty.
    max_tokens: 2_000,
  });
  return parseCoverage(data, articles);
}

/** Only a handle that is really on the blog counts; anything else reads as not covered. */
export function parseCoverage(data: unknown, articles: ArticleSummary[]): Coverage {
  const raw = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
  const seeds = parseSeeds(raw.search_seeds);
  // A path or URL ("/blogs/news/x") still names the handle in its last segment.
  const named = typeof raw.covered_by === "string" ? raw.covered_by.trim().toLowerCase() : "";
  const handle = named.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop() ?? "";
  if (!handle || handle === "null") return { coveredBy: null, reason, seeds };
  const match = articles.find((a) => a.handle.toLowerCase() === handle);
  if (!match) return { coveredBy: null, reason: `model named "${handle}", which is not on the blog; treated as not covered`, seeds };
  return { coveredBy: match.handle, reason, seeds };
}

/** Strings only, lowercased, once each, and none the brand rules would refuse as a keyword. */
function parseSeeds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const phrases = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().toLowerCase().replace(/\s+/g, " "))
    .filter((v) => v !== "" && usableKeyword(v));
  return [...new Set(phrases)].slice(0, MAX_SEEDS);
}
