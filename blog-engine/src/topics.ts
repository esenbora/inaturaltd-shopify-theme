// Demand topics: articles aimed at searches UK shoppers already find the store
// for (Search Console), instead of whatever the Hemnature source blog posted.
// The queue lives in topics.json; a topic's facts come only from the live
// descriptions of the products it names, so the gate checks every claim
// against real product data.

import { readFileSync } from "node:fs";
import type { ProcessedLedger, ScrapedPost } from "./scraper.js";

/** Ledger keys for demand topics, kept apart from Hemnature source URLs. */
export const TOPIC_KEY_PREFIX = "topic:";

export const TOPICS_FILE = new URL("../topics.json", import.meta.url);

export interface DemandTopic {
  id: string;
  /** The search query the article is written for. */
  keyword: string;
  title: string;
  angle: string;
  /** Product handles; the article links each and takes its facts from them. */
  products: string[];
  /** The Search Console numbers that put the topic in the queue. */
  evidence: string;
}

export interface ProductSource {
  handle: string;
  title: string;
  descriptionHtml: string;
}

export function loadDemandTopics(file: URL | string = TOPICS_FILE): DemandTopic[] {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(parsed)) throw new Error("topics.json must be an array");
  const topics = parsed.map((entry, i) => parseTopic(entry, i));
  const ids = new Set<string>();
  for (const t of topics) {
    if (ids.has(t.id)) throw new Error(`topics.json: duplicate id "${t.id}"`);
    ids.add(t.id);
  }
  return topics;
}

function parseTopic(entry: unknown, index: number): DemandTopic {
  const where = `topics.json[${index}]`;
  if (typeof entry !== "object" || entry === null) throw new Error(`${where} must be an object`);
  const e = entry as Record<string, unknown>;
  const text = (key: string): string => {
    const v = e[key];
    if (typeof v !== "string" || !v.trim()) throw new Error(`${where}.${key} must be a non-empty string`);
    return v.trim();
  };
  const products = e["products"];
  if (!Array.isArray(products) || products.length === 0 || !products.every((p) => typeof p === "string" && p.trim())) {
    throw new Error(`${where}.products must be a non-empty array of product handles`);
  }
  const id = text("id");
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`${where}.id must be lowercase letters, digits and hyphens`);
  return {
    id,
    keyword: text("keyword"),
    title: text("title"),
    angle: text("angle"),
    products: products.map((p: string) => p.trim()),
    evidence: text("evidence"),
  };
}

export function topicKey(topic: DemandTopic): string {
  return `${TOPIC_KEY_PREFIX}${topic.id}`;
}

/** Topics not yet written, in file order (the file is the priority list). */
export function pendingDemandTopics(topics: DemandTopic[], ledger: ProcessedLedger): DemandTopic[] {
  return topics.filter((t) => !ledger.posts[topicKey(t)]);
}

/** Alternates the two queues so neither starves the other, up to `limit`. */
export function interleave<T>(first: T[], second: T[], limit: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < limit && (i < first.length || i < second.length); i += 1) {
    const a = first[i];
    if (a !== undefined) out.push(a);
    const b = second[i];
    if (b !== undefined && out.length < limit) out.push(b);
  }
  return out;
}

/**
 * The topic as a ledger-compatible post: html_tr carries the product data,
 * which is what the gate checks claims against.
 */
export function demandPost(topic: DemandTopic, products: ProductSource[]): ScrapedPost {
  const missing = topic.products.filter((h) => !products.some((p) => p.handle === h));
  if (missing.length > 0) {
    throw new Error(`Topic "${topic.id}": no active product with handle ${missing.join(", ")}`);
  }
  const html = topic.products
    .map((h) => products.find((p) => p.handle === h))
    .filter((p): p is ProductSource => p !== undefined)
    .map((p) => `<section data-handle="${p.handle}">\n<h1>${p.title}</h1>\n${p.descriptionHtml}\n</section>`)
    .join("\n");
  return {
    url: topicKey(topic),
    title_tr: topic.title,
    html_tr: html,
    cover_image_url: null,
    published_at: null,
    hash: topic.id,
  };
}

export function buildDemandBrief(topic: DemandTopic, post: ScrapedPost): string {
  return [
    "Write an original article for the INature UK Shopify blog. There is no source article to translate: the source below is INature's own product data.",
    "",
    `Target search query: "${topic.keyword}". UK shoppers already find the store for it (${topic.evidence}), so the article should answer that search better than the pages ranking above us.`,
    `Working title: ${topic.title}`,
    `Angle: ${topic.angle}`,
    "",
    "SEO: use the target query, or a close natural variant, in the meta title, in the first paragraph and in one H2. Answer the query directly in the first two paragraphs, then go deeper. Add a FAQ section (H2 \"Frequently asked questions\", 3 to 5 questions as H3) built from real questions about the query.",
    `Products: link each of these exactly once with exactly this path, in the section where it helps the reader and never in the first paragraph, and recommend them only for what their product data says: ${topic.products.map((h) => `/products/${h}`).join(", ")}.`,
    "Facts about the products (ingredients, sizes, free-from claims, certifications, how to use) may come only from the product data below or the brand facts. General care advice must stay general and must not add numbers.",
    "",
    "Product data:",
    post.html_tr,
  ].join("\n");
}
