// Re-editing an existing draft with search data, without rewriting it. The
// model sees the article as numbered blocks and returns a handful of edits:
// new title and meta fields, a few reworded paragraphs or headings, and an FAQ
// built from Google's "People also ask". The edits are applied here, in code,
// so the product box, images, links and safety sentences are never touched and
// the reply stays small (output tokens are the expensive part).

import type { BlogPostContent } from "blog-automation";
import { checkNumbers } from "./gate/numbers.js";
import { checkRules } from "./gate/rules.js";
import { htmlToText, normalizeForMatch, type Failure } from "./gate/text.js";
import { draftHtml } from "./gated-write.js";
import { articleSlug, checkKit, META_DESCRIPTION_RANGE, metaTitle, META_SUFFIX, TITLE_RANGE, type KitContext } from "./kit-checks.js";
import { PERMANENT_SYSTEM_PROMPT } from "./prompt.js";
import { briefText, type SeoBrief } from "./seo-brief.js";
import type { StoredArticle } from "./shopify-adapter.js";

export const MAX_EDITS = 8;

/** A paragraph, heading or list item the model may reword: no attributes, no inline markup. */
export interface Block {
  id: string;
  tag: string;
  text: string;
  start: number;
  end: number;
}

export interface FaqSection {
  /** Where the question and answer pairs start (just after the FAQ heading) and end. */
  start: number;
  end: number;
  pairs: { question: string; answer: string }[];
}

export interface ArticleView {
  blocks: Block[];
  faq: FaqSection | null;
  /** The article as the model reads it: editable blocks numbered, the rest marked locked. */
  text: string;
}

export interface Proposal {
  primary_keyword: string;
  title: string;
  meta_title: string;
  meta_description: string;
  handle: string;
  edits: { block: string; text: string }[];
  faq: { question: string; answer: string }[];
}

export interface Revised {
  title: string;
  handle: string;
  bodyHtml: string;
  metaTitle: string;
  metaDescription: string;
  applied: { block: string; before: string; after: string }[];
  /** Edits or fields that were not applied, and why. */
  skipped: string[];
}

const ELEMENT = /<(h2|h3|p|li)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
const FAQ_HEADING = /frequently asked questions|\bfaqs?\b/i;
// The baby and pregnancy safety lines must survive word for word.
const LOCKED_TEXT = /if symptoms persist|patch[- ]test|small (?:amount|area|patch)/i;
// An FAQ pair carrying a safety or allergen line is kept word for word too,
// because the model replaces the whole FAQ and can silently drop it.
const LOCKED_FAQ = /\b(?:soy|nuts?|almond|allerg\w*|sesame|lanolin)\b/i;
const FAQ_MAX = 5;

export function lockedPair(q: { question: string; answer: string }): boolean {
  const text = `${q.question} ${q.answer}`;
  return LOCKED_TEXT.test(text) || LOCKED_FAQ.test(text);
}

export function articleView(html: string): ArticleView {
  const faq = faqSection(html);
  const faqFrom = faq ? faq.start : Infinity;
  const faqTo = faq ? faq.end : -1;
  const blocks: Block[] = [];
  const lines: string[] = [];
  for (const m of html.matchAll(ELEMENT)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (start >= faqFrom && end <= faqTo) continue;
    const tag = (m[1] ?? "").toLowerCase();
    const inner = m[3] ?? "";
    const text = htmlToText(inner).replace(/\s+/g, " ").trim();
    if (!text) continue;
    const editable = (m[2] ?? "").trim() === "" && !/</.test(inner) && !LOCKED_TEXT.test(text) && !FAQ_HEADING.test(text);
    if (editable) {
      const id = `B${blocks.length + 1}`;
      blocks.push({ id, tag, text, start, end });
      lines.push(`[${id}] ${tag}: ${text}`);
    } else {
      lines.push(`[locked] ${tag}: ${text}`);
    }
  }
  return { blocks, faq, text: lines.join("\n") };
}

export function faqSection(html: string): FaqSection | null {
  for (const m of html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)) {
    if (!FAQ_HEADING.test(htmlToText(m[1] ?? ""))) continue;
    const start = (m.index ?? 0) + m[0].length;
    const pair = /^\s*<h3\b[^>]*>([\s\S]*?)<\/h3>\s*<p\b[^>]*>([\s\S]*?)<\/p>/i;
    const pairs: FaqSection["pairs"] = [];
    let end = start;
    for (let next = pair.exec(html.slice(end)); next; next = pair.exec(html.slice(end))) {
      pairs.push({ question: htmlToText(next[1] ?? "").trim(), answer: htmlToText(next[2] ?? "").trim() });
      end += next[0].length;
    }
    return { start, end, pairs };
  }
  return null;
}

/** The writer brief's style, compliance and certificate rules, so both prompts stay in step. */
export function editRules(): string {
  const from = PERMANENT_SYSTEM_PROMPT.indexOf("STYLE\n");
  const to = PERMANENT_SYSTEM_PROMPT.indexOf("LINKS\n");
  if (from < 0 || to < from) throw new Error("The writer prompt no longer has STYLE ... LINKS sections; update reedit-core.ts");
  return PERMANENT_SYSTEM_PROMPT.slice(from, to).trim();
}

export const EDIT_SYSTEM_PROMPT = `You edit an existing INature UK blog draft for Google UK search, using real search data. You do not rewrite the article: you make a small number of targeted changes and leave everything else alone. INature is a family business in Bristol and writes as "we", in UK English.

${editRules()}

WHAT YOU RETURN
- primary_keyword: the one search phrase this article should target, chosen from the seed or the related searches. Prefer the phrase with the most volume that the article genuinely answers. Never a phrase reserved for another draft.
- title: 50 to 60 characters, the primary keyword near the start, no clickbait.
- meta_title: at most ${60 - META_SUFFIX.length} characters, without the brand (" | INature UK" is added after it).
- meta_description: 140 to 155 characters, uses the primary keyword or a close variant, does not repeat the title, ends with a full sentence.
- handle: lowercase English words joined by hyphens, 3 to 6 words, built on the primary keyword, no date.
- edits: at most ${MAX_EDITS}. Each rewrites one [B#] block so it uses a related search phrase naturally or answers a searcher's question more directly. Keep every fact and the meaning, keep about the same length, plain text only (no HTML, no links). A heading stays a short heading with no full stop. Never edit a [locked] block. Never add a fact, number, product, ingredient, certificate, duration or claim that the article does not already state. Fewer, better edits beat many: an edit that only inserts a keyword into a sentence that read well already is not worth making.
- faq: 3 to 5 question and answer pairs that replace the current FAQ. Take the questions from "People also ask" where the article already holds the answer, reworded where a question uses a word the rules ban (for example "safe" becomes "suitable"). Keep current FAQ questions only to reach 3. Each answer is 1 to 3 sentences built only from facts already in the article. A current pair marked [locked] carries a safety or allergen line: copy it into your faq word for word.

Keep correct UK hyphenation in every field: sulphate-free, paraben-free, plant-based, fragrance-free. Google reads a hyphen and a space the same way, so never drop a hyphen to match a search phrase.

Write every search phrase as natural English. Google matches a phrase whatever its word order and small words, so "stretch marks pregnancy" goes into the text as "stretch marks in pregnancy" or "pregnancy stretch marks". Never write an ungrammatical string to match a search, and never glue extra words onto a phrase to make a new one.

Reply with JSON only:
{"primary_keyword": "", "title": "", "meta_title": "", "meta_description": "", "handle": "", "edits": [{"block": "B1", "text": ""}], "faq": [{"question": "", "answer": ""}]}`;

export function editMessage(article: StoredArticle, view: ArticleView, brief: SeoBrief, reserved: string[]): string {
  const faq = view.faq?.pairs.length
    ? view.faq.pairs.map((p) => `${lockedPair(p) ? "[locked] " : ""}Q: ${p.question}\nA: ${p.answer}`).join("\n")
    : "(none)";
  return [
    "SEARCH DATA (DataForSEO, Google UK)",
    briefText(brief),
    "",
    `Phrases reserved for other drafts (never target them): ${reserved.length ? reserved.join("; ") : "none"}`,
    "",
    "CURRENT FIELDS",
    `title: ${article.title}`,
    `meta_title: ${article.metaTitle.replace(META_SUFFIX, "")}`,
    `meta_description: ${article.metaDescription}`,
    `handle: ${article.handle}`,
    "",
    "ARTICLE ([B#] blocks may be edited, [locked] blocks may not)",
    view.text,
    "",
    "CURRENT FAQ (replaced by your faq field)",
    faq,
  ].join("\n");
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : [];

/** Model output read defensively: a missing field reads as empty and fails a check later. */
export function readProposal(data: unknown): Proposal {
  const d = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  return {
    primary_keyword: str(d.primary_keyword),
    title: str(d.title),
    meta_title: str(d.meta_title),
    meta_description: str(d.meta_description),
    handle: str(d.handle),
    edits: list(d.edits).map((e) => ({ block: str(e.block), text: str(e.text) })),
    faq: list(d.faq).map((q) => ({ question: str(q.question), answer: str(q.answer) })),
  };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Applies a proposal to the stored article. takenHandles are the other
 * articles' handles, so a new handle never collides with one.
 */
export function applyProposal(article: StoredArticle, view: ArticleView, p: Proposal, takenHandles: Set<string>): Revised {
  const skipped: string[] = [];
  const byId = new Map(view.blocks.map((b) => [b.id, b]));
  const chosen = new Map<string, { block: Block; text: string }>();
  for (const edit of p.edits) {
    const block = byId.get(edit.block);
    if (!block) skipped.push(`${edit.block || "(no id)"}: not an editable block`);
    else if (!edit.text || /[<>]/.test(edit.text)) skipped.push(`${edit.block}: empty or contains markup`);
    else if (chosen.has(edit.block)) skipped.push(`${edit.block}: edited twice, first kept`);
    else if (chosen.size >= MAX_EDITS) skipped.push(`${edit.block}: over the ${MAX_EDITS}-edit limit`);
    else if (edit.text !== block.text) chosen.set(edit.block, { block, text: edit.text });
  }

  const replacements: { start: number; end: number; html: string }[] = [...chosen.values()].map(({ block, text }) => ({
    start: block.start,
    end: block.end,
    html: `<${block.tag}>${escapeHtml(text)}</${block.tag}>`,
  }));
  let faq = p.faq.filter((q) => q.question && q.answer);
  if (view.faq && faq.length) {
    const kept = (q: { question: string; answer: string }) =>
      faq.some((f) => f.question === q.question && f.answer === q.answer);
    const missing = view.faq.pairs.filter((q) => lockedPair(q) && !kept(q));
    if (missing.length) {
      const room = Math.max(0, FAQ_MAX - missing.length);
      faq = [...faq.filter((f) => !lockedPair(f)).slice(0, room), ...missing];
      skipped.push(`faq: kept ${missing.length} locked pair(s) word for word: ${missing.map((q) => q.question).join(" / ")}`);
    }
  }
  if (view.faq && faq.length) {
    const html = faq.map((q) => `<h3>${escapeHtml(q.question)}</h3>\n<p>${escapeHtml(q.answer)}</p>`).join("\n");
    replacements.push({ start: view.faq.start, end: view.faq.end, html: `\n${html}\n` });
  } else if (faq.length) {
    skipped.push("faq: the article has no FAQ heading to put it under");
  }

  let bodyHtml = article.bodyHtml;
  for (const r of replacements.sort((a, b) => b.start - a.start)) {
    bodyHtml = bodyHtml.slice(0, r.start) + r.html + bodyHtml.slice(r.end);
  }

  // A title or meta description outside the kit's range keeps the stored one,
  // so a near miss never reaches Shopify; lengthMisses() asks the model again first.
  let title = article.title;
  if (p.title && inRange(p.title, TITLE_RANGE)) title = p.title;
  else if (p.title) skipped.push(`title: "${p.title}" is ${chars(p.title)} characters, outside 50 to 60; kept the current title`);
  let metaDescription = article.metaDescription;
  if (p.meta_description && inRange(p.meta_description, META_DESCRIPTION_RANGE)) metaDescription = p.meta_description;
  else if (p.meta_description) {
    skipped.push(`meta_description: ${chars(p.meta_description)} characters, outside 140 to 155; kept the current one`);
  }
  // No handle from the model keeps the URL; it is not rebuilt from the new title.
  let handle = p.handle ? articleSlug(p.handle, title) : article.handle;
  if (!handle || (handle !== article.handle && takenHandles.has(handle))) {
    skipped.push(`handle: "${handle}" is empty or used by another article; kept "${article.handle}"`);
    handle = article.handle;
  }
  return {
    title,
    handle,
    bodyHtml,
    metaTitle: p.meta_title ? metaTitle(p.meta_title) : article.metaTitle,
    metaDescription,
    applied: [...chosen.values()].map(({ block, text }) => ({ block: block.id, before: block.text, after: text })),
    skipped,
  };
}

const chars = (s: string): number => [...s.trim()].length;
const inRange = (s: string, [min, max]: readonly [number, number]): boolean => chars(s) >= min && chars(s) <= max;

/**
 * The proposal's title and meta description when their length is off. They are
 * not applied (applyProposal keeps the stored ones), but the model gets one
 * more try at them through the revision note.
 */
export function lengthMisses(p: Proposal): Failure[] {
  const miss = (rule: string, text: string, detail: string): Failure => ({ check: "kit", rule: `kit:${rule}`, text, detail, fixable: true });
  const out: Failure[] = [];
  if (p.title && !inRange(p.title, TITLE_RANGE)) out.push(miss("title-length", p.title, `The title is ${chars(p.title)} characters; it must be 50 to 60.`));
  if (p.meta_description && !inRange(p.meta_description, META_DESCRIPTION_RANGE)) {
    out.push(miss("meta-description-length", p.meta_description, `The meta description is ${chars(p.meta_description)} characters; it must be 140 to 155.`));
  }
  return out;
}

function asPost(a: { title: string; handle: string; bodyHtml: string; metaTitle: string; metaDescription: string }, excerpt: string, tags: string[]): BlogPostContent {
  return {
    title: a.title,
    slug: a.handle,
    excerpt,
    content: a.bodyHtml,
    meta_title: a.metaTitle,
    meta_description: a.metaDescription,
    tags,
  };
}

function key(f: Failure): string {
  return `${f.rule}|${normalizeForMatch(f.text)}`;
}

/** Failures in `after` that `before` did not already have. */
export function newFailures(before: Failure[], after: Failure[]): Failure[] {
  const seen = new Map<string, number>();
  for (const f of before) seen.set(key(f), (seen.get(key(f)) ?? 0) + 1);
  return after.filter((f) => {
    const n = seen.get(key(f)) ?? 0;
    if (n > 0) seen.set(key(f), n - 1);
    return n === 0;
  });
}

/**
 * What the edit broke, judged against the stored draft: kit and brand-rule
 * failures the draft did not already have, and any number the stored draft
 * does not contain (an edit may reword, never add facts).
 */
export function checkRevision(article: StoredArticle, revised: Revised, kit: KitContext): Failure[] {
  const excerpt = htmlToText(article.summaryHtml);
  const before = asPost(article, excerpt, article.tags);
  const after = asPost(revised, excerpt, article.tags);
  const kitF = newFailures(checkKit(before, kit), checkKit(after, kit));
  const rulesF = newFailures(checkRules(htmlToText(draftHtml(before))), checkRules(htmlToText(draftHtml(after))));
  const original = normalizeForMatch(
    [htmlToText(draftHtml(before)), article.metaTitle, article.metaDescription, excerpt].join("\n")
  );
  const fields = `${revised.metaTitle}.\n${revised.metaDescription}`;
  const numbersF = checkNumbers(`${htmlToText(draftHtml(after))}\n${fields}`, original);
  return [...kitF, ...rulesF, ...numbersF];
}
