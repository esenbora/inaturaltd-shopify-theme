// What the live store allows this run: which demand topics are still worth
// writing, and which articles and products a draft may link. Read once per run.

import { CATALOGUE, DEODORANT_GUIDE } from "./catalogue.js";
import { tokens } from "./gate/duplicate.js";
import type { ProductInfo } from "./kit-checks.js";
import type { ArticleSummary } from "./shopify-adapter.js";
import type { DemandTopic } from "./topics.js";

/**
 * Share of the search query's words that an existing article repeats in its
 * title or handle. The client writes a weekly post himself, and a second
 * article on his topic competes with it for the same query, so overlap here
 * skips the topic. The article must also name the query's head noun ("balm"
 * in "lip balm for kids"): "sensitive skin" alone does not make a skincare
 * routine post an article about deodorant for sensitive skin.
 */
export const TOPIC_OVERLAP = 0.6;

export interface TopicPlan {
  ready: DemandTopic[];
  skipped: { id: string; reason: string }[];
}

export function planDemandTopics(
  topics: DemandTopic[],
  articles: ArticleSummary[] | null,
  products: Map<string, ProductInfo> | null
): TopicPlan {
  const plan: TopicPlan = { ready: [], skipped: [] };
  for (const topic of topics) {
    const stocked = products ? topic.products.filter((h) => products.get(h)?.inStock) : topic.products;
    if (stocked.length === 0) {
      plan.skipped.push({ id: topic.id, reason: `no product in stock (${topic.products.join(", ")})` });
      continue;
    }
    const clash = articles ? overlappingArticle(topic, articles) : null;
    if (clash) {
      plan.skipped.push({ id: topic.id, reason: `the blog already covers it: "${clash.title}"` });
      continue;
    }
    plan.ready.push(stocked.length === topic.products.length ? topic : { ...topic, products: stocked });
  }
  return plan;
}

export function topicOverlap(keyword: string, article: Pick<ArticleSummary, "title" | "handle">): number {
  const query = tokens(keyword);
  if (query.size === 0) return 0;
  const words = tokens(`${article.title} ${article.handle.replace(/-/g, " ")}`);
  const head = headNoun(keyword);
  if (head && !words.has(head)) return 0;
  let shared = 0;
  for (const t of query) if (words.has(t)) shared++;
  return shared / query.size;
}

/** The noun a search phrase is about: the last word before "for", else the last word. */
function headNoun(keyword: string): string | null {
  const phrase = keyword.toLowerCase().split(/\bfor\b/)[0] ?? "";
  const head = [...tokens(phrase)].pop();
  return head ?? null;
}

function overlappingArticle(topic: DemandTopic, articles: ArticleSummary[]): ArticleSummary | null {
  return articles.find((a) => topicOverlap(topic.keyword, a) >= TOPIC_OVERLAP) ?? null;
}

/** Catalogue products that are not on sale or have no stock right now. */
export function unavailableProducts(products: Map<string, ProductInfo>): string[] {
  return CATALOGUE.flatMap((e) => e.handles).filter((h) => !products.get(h)?.inStock);
}

/** The part of every brief that only the live store can supply. */
export function storeLinkBrief(articles: ArticleSummary[] | null, products: Map<string, ProductInfo> | null): string {
  const lines: string[] = [];
  const published = (articles ?? []).filter((a) => a.published);
  if (published.length > 0) {
    lines.push(
      "Internal articles: link one or two of these published articles where they help the reader, with exactly this path and a descriptive anchor. No other article may be linked.",
      ...published.map((a) => {
        const anchor = a.handle === DEODORANT_GUIDE.handle ? ` (anchor exactly: "${DEODORANT_GUIDE.anchor}")` : "";
        return `- ${a.title}: /blogs/news/${a.handle}${anchor}`;
      })
    );
  }
  const unavailable = products ? unavailableProducts(products) : [];
  if (unavailable.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`Out of stock this week, never link or recommend: ${unavailable.map((h) => `/products/${h}`).join(", ")}.`);
  }
  return lines.join("\n");
}
