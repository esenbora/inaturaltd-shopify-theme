// The blog kit's structural rules (13 Dec 2026): fields, FAQ, links and stock.
// The prose rules live in the gate; these are the checks that need the HTML
// shape of the article or the live store data. Fields a machine can put right
// without a judgement (meta title suffix, handle, tags, stray images, absolute
// store links) are normalised before the gate instead of failing it.

import type { BlogPostContent } from "blog-automation";
import { ALLOWED_TAGS, COLLECTIONS, DEODORANT_GUIDE, entryForHandle } from "./catalogue.js";
import { clip, decodeEntities, htmlToText, splitSentences, type Failure } from "./gate/text.js";
import { checkFieldRules } from "./gate/rules.js";

export interface ProductImage {
  url: string;
  alt: string;
}

export interface ProductInfo {
  handle: string;
  title: string;
  /** Active, and either untracked or with stock above zero. */
  inStock: boolean;
  featuredImage: string | null;
  images: ProductImage[];
}

export interface KitContext {
  /** Active products by handle; null when the store could not be read. */
  products: Map<string, ProductInfo> | null;
  /** Handles of published articles; null when not read. */
  articles: Set<string> | null;
}

export const META_SUFFIX = " | INature UK";
export const TITLE_RANGE = [50, 60] as const;
export const META_DESCRIPTION_RANGE = [140, 155] as const;
export const WORD_RANGE = [600, 2000] as const;
const MAX_PRODUCTS = 3;
const MAX_ARTICLE_LINKS = 2;

const STORE_LINK = /(href\s*=\s*["'])https?:\/\/(?:www\.)?(?:inatureltd\.co\.uk|inature-uk\.myshopify\.com)(?=\/)/gi;
const MONTHS = new Set(
  "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec".split(" ")
);
const SLUG_STOP = new Set("a an and the for of to in on with your our how what why is are".split(" "));

/**
 * The writer's JSON is model output: a field can be missing or the wrong type
 * (one real run returned no tags at all). Missing reads as empty, so the kit
 * check reports it and the revision asks for it, instead of the run crashing.
 */
export function normalizePost(post: BlogPostContent): BlogPostContent {
  const raw = post as unknown as Record<string, unknown>;
  const text = (key: keyof BlogPostContent): string => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  const title = text("title").trim();
  return {
    ...post,
    title,
    excerpt: text("excerpt"),
    content: normalizeContent(text("content")),
    meta_title: metaTitle(text("meta_title") || title),
    meta_description: text("meta_description"),
    slug: articleSlug(text("slug"), title),
    tags: kitTags(writerTags(raw.tags)),
  };
}

function writerTags(tags: unknown): string[] {
  if (typeof tags === "string") return tags.split(/[,;]/);
  return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
}

/** Shopify prints the title, and images come from the store, never the writer. */
export function normalizeContent(html: string): string {
  return html
    .replace(/^\s*<h1\b[^>]*>[\s\S]*?<\/h1>\s*/i, "")
    .replace(/<(\/?)h1\b/gi, "<$1h2")
    .replace(/<img\b[^>]*>/gi, "")
    .replace(/<figure\b[^>]*>\s*(?:<figcaption\b[^>]*>[\s\S]*?<\/figcaption>\s*)?<\/figure>\s*/gi, "")
    .replace(/<p\b[^>]*>\s*<\/p>\s*/gi, "")
    .replace(STORE_LINK, "$1")
    .replace(/<a\b[^>]*?\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, trimLink());
}

/**
 * Two kit limits the writer keeps missing even after a revision note: at most
 * two article links, and each product linked once. Extra links lose the
 * anchor and keep their words, so nothing is lost but the link.
 */
function trimLink(): (whole: string, href: string, text: string) => string {
  const products = new Set<string>();
  const articles = new Set<string>();
  return (whole, href, text) => {
    const product = /^\/products\/([^/?#]+)/.exec(href)?.[1];
    if (product) {
      if (products.has(product)) return text;
      products.add(product);
      return whole;
    }
    const article = /^\/blogs\/news\/([^/?#]+)/.exec(href)?.[1];
    if (article) {
      if (articles.has(article) || articles.size >= MAX_ARTICLE_LINKS) return text;
      articles.add(article);
    }
    return whole;
  };
}

export function metaTitle(raw: string): string {
  const base = raw.replace(/\s*[|·:–—-]\s*INature(?:\s+UK)?\s*$/i, "").trim();
  return `${cutAtWord(base, 60 - META_SUFFIX.length)}${META_SUFFIX}`;
}

function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max + 1);
  const at = head.lastIndexOf(" ");
  return (at > 0 ? head.slice(0, at) : s.slice(0, max)).replace(/[\s,;:|·–—-]+$/, "");
}

/** Lowercase, hyphenated, 3 to 6 words, no year or month. */
export function articleSlug(slug: string, title: string): string {
  let words = slugWords(slug);
  if (words.length < 3) words = slugWords(title);
  if (words.length > 6) words = words.filter((w) => !SLUG_STOP.has(w));
  return words.slice(0, 6).join("-");
}

function slugWords(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0 && !/^(?:19|20)\d\d$/.test(w) && !MONTHS.has(w));
}

/** The kit's tag list only, in its own spelling, at most four. */
export function kitTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const tag of tags) {
    const match = ALLOWED_TAGS.find((a) => a.toLowerCase() === tag.trim().toLowerCase());
    if (match && !out.includes(match)) out.push(match);
  }
  return out.slice(0, 4);
}

export function checkKit(post: BlogPostContent, ctx: KitContext): Failure[] {
  return [...fieldFailures(post), ...structureFailures(post.content), ...linkFailures(post.content, ctx)];
}

function fail(rule: string, text: string, detail: string): Failure {
  return { check: "kit", rule: `kit:${rule}`, text: clip(text), detail, fixable: true };
}

function fieldFailures(post: BlogPostContent): Failure[] {
  const out: Failure[] = [];
  const title = [...post.title].length;
  if (title < TITLE_RANGE[0] || title > TITLE_RANGE[1]) {
    out.push(fail("title-length", post.title, `The title is ${title} characters; it must be 50 to 60.`));
  }
  const meta = [...post.meta_description.trim()].length;
  if (meta < META_DESCRIPTION_RANGE[0] || meta > META_DESCRIPTION_RANGE[1]) {
    out.push(fail("meta-description-length", post.meta_description, `The meta description is ${meta} characters; it must be 140 to 155.`));
  }
  if (post.tags.length < 2) {
    out.push(fail("tags", post.tags.join(", "), `Use 2 to 4 tags, only from: ${ALLOWED_TAGS.join(", ")}.`));
  }
  return [...out, ...shortFieldFailures(post)];
}

/**
 * The gate reads the title and body only, but the excerpt shows on the blog
 * page and the meta fields in search results, so the brand rules apply there too.
 */
function shortFieldFailures(post: BlogPostContent): Failure[] {
  const fields: [string, string][] = [
    ["excerpt", post.excerpt],
    ["meta title", post.meta_title],
    ["meta description", post.meta_description],
  ];
  return fields.flatMap(([name, text]) =>
    checkFieldRules(htmlToText(text ?? "")).map((f) => ({ ...f, detail: `${f.detail} (in the ${name})` }))
  );
}

function structureFailures(html: string): Failure[] {
  const out: Failure[] = [];
  const words = htmlToText(html).split(/\s+/).filter(Boolean).length;
  if (words < WORD_RANGE[0] || words > WORD_RANGE[1]) {
    out.push(fail("word-count", `${words} words`, `The article has ${words} words; a guide is 1200 to 1800.`));
  }
  out.push(...faqFailures(html));

  const first = html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
  if (first?.[1] !== undefined) {
    if (/<a\b/i.test(first[1])) {
      out.push(fail("link-in-first-paragraph", htmlToText(first[1]), "The first paragraph carries no link; the first product link goes in the middle of the article."));
    }
    const opening = splitSentences(htmlToText(first[1]))[0] ?? "";
    if (/\bINCIA\b/i.test(opening)) {
      out.push(fail("product-in-first-sentence", opening, "The first sentence names no product; open with the reader's situation."));
    }
  }
  out.push(...consecutiveLinkFailures(html));
  return out;
}

function faqFailures(html: string): Failure[] {
  const h2s = [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)];
  const at = h2s.findIndex((m) => /frequently asked questions|\bfaqs?\b/i.test(htmlToText(m[1] ?? "")));
  const faq = h2s[at];
  if (!faq || faq.index === undefined) {
    return [fail("faq-missing", "", 'Add an H2 "Frequently asked questions" with 3 to 5 questions as H3, before the closing paragraph.')];
  }
  const start = faq.index + faq[0].length;
  const end = h2s[at + 1]?.index ?? html.length;
  const questions = (html.slice(start, end).match(/<h3\b/gi) ?? []).length;
  if (questions < 3 || questions > 5) {
    return [fail("faq-count", `${questions} questions`, `The FAQ has ${questions} questions; it needs 3 to 5, each as an H3.`)];
  }
  return [];
}

/** No link in two sentences in a row, counted across paragraphs and list items. */
function consecutiveLinkFailures(html: string): Failure[] {
  const LINK = "\u0001";
  const sentences: string[] = [];
  for (const m of html.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const marked = (m[2] ?? "").replace(/<a\b[^>]*>/gi, LINK).replace(/<[^>]+>/g, "");
    sentences.push(...splitSentences(decodeEntities(marked).replace(/\s+/g, " ")));
  }
  const out: Failure[] = [];
  for (let i = 1; i < sentences.length; i++) {
    const cur = sentences[i] ?? "";
    if (cur.includes(LINK) && (sentences[i - 1] ?? "").includes(LINK)) {
      out.push(fail("consecutive-links", cur.replaceAll(LINK, ""), "Two sentences in a row carry a link; move one link or drop it."));
    }
  }
  return out;
}

interface Link {
  href: string;
  anchor: string;
}

export function articleLinks(html: string): Link[] {
  return [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({
    href: decodeEntities(m[1] ?? "").trim(),
    anchor: htmlToText(m[2] ?? ""),
  }));
}

function linkFailures(html: string, ctx: KitContext): Failure[] {
  const out: Failure[] = [];
  const products: string[] = [];
  const articles = new Set<string>();
  for (const { href, anchor } of articleLinks(html)) {
    if (/^(?:[a-z]+:)?\/\//i.test(href)) {
      out.push(fail("external-link", href, "Only relative links to this store: /products/, /collections/ or /blogs/news/."));
      continue;
    }
    const path = (href.split(/[?#]/)[0] ?? "").replace(/\/+$/, "").toLowerCase();
    const product = path.match(/^\/products\/([a-z0-9-]+)$/);
    const collection = path.match(/^\/collections\/([a-z0-9-]+)$/);
    const article = path.match(/^\/blogs\/news\/([a-z0-9-]+)$/);
    if (product?.[1]) products.push(product[1]);
    else if (collection?.[1]) out.push(...collectionFailures(collection[1], href));
    else if (article?.[1]) {
      articles.add(article[1]);
      out.push(...articleFailures(article[1], anchor, href, ctx));
    } else out.push(fail("unknown-link", href, "Only /products/, /collections/ and /blogs/news/ links from the catalogue and the brief are allowed."));
  }
  out.push(...productFailures(products, ctx));
  if (articles.size === 0) {
    out.push(fail("no-article-link", "", "Link one or two published articles from the brief's list as /blogs/news/<handle>."));
  } else if (articles.size > MAX_ARTICLE_LINKS) {
    out.push(fail("too-many-article-links", [...articles].join(", "), "Link at most two other articles."));
  }
  return out;
}

function collectionFailures(handle: string, href: string): Failure[] {
  if (handle === "sale") return [fail("sale-collection", href, "Never link the sale collection.")];
  if (!(COLLECTIONS as readonly string[]).includes(handle)) {
    return [fail("unknown-collection", href, "Link only the collections listed in the catalogue.")];
  }
  return [];
}

function articleFailures(handle: string, anchor: string, href: string, ctx: KitContext): Failure[] {
  const out: Failure[] = [];
  if (ctx.articles && !ctx.articles.has(handle)) {
    out.push(fail("unknown-article", href, "Link only published articles from the brief's list."));
  }
  if (handle === DEODORANT_GUIDE.handle && anchor.toLowerCase() !== DEODORANT_GUIDE.anchor) {
    out.push(fail("deodorant-anchor", anchor, `Link the deodorant guide with exactly the words "${DEODORANT_GUIDE.anchor}".`));
  }
  return out;
}

function productFailures(products: string[], ctx: KitContext): Failure[] {
  const out: Failure[] = [];
  const distinct = [...new Set(products)];
  if (distinct.length === 0) {
    out.push(fail("no-product-link", "", "Link at least one product from the catalogue, in the section where it helps the reader."));
  }
  if (distinct.length > MAX_PRODUCTS) {
    out.push(fail("too-many-products", distinct.join(", "), "Link at most three products; link a collection when more would fit."));
  }
  for (const handle of distinct) {
    if (products.filter((h) => h === handle).length > 1) {
      out.push(fail("duplicate-product-link", `/products/${handle}`, "Link each product once."));
    }
    if (!entryForHandle(handle)) {
      out.push(fail("unknown-product", `/products/${handle}`, "Link only products from the catalogue, with their exact handle."));
    } else if (ctx.products && !ctx.products.get(handle)?.inStock) {
      out.push(fail("out-of-stock", `/products/${handle}`, "This product is out of stock or not on sale; do not link or recommend it."));
    }
  }
  return out;
}
