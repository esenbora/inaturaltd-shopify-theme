// Re-edits hidden drafts with Google UK search data from DataForSEO.
//
//   node dist/reedit.js preview --out <dir> <articleId>=<seed keyword> ...
//   node dist/reedit.js apply   --out <dir> <articleId> ...
//
// preview reads the drafts and the store, asks DataForSEO and the model, and
// writes the proposed edits to <dir> (one JSON and one HTML page per draft and
// a summary). It writes nothing to Shopify. apply writes a previewed proposal
// as it stands, without asking the model again, and only if the draft has not
// changed in Admin since the preview. Drafts stay hidden either way.

import "dotenv/config";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Failure } from "./gate/text.js";
import type { KitContext } from "./kit-checks.js";
import { PatientClient } from "./llm.js";
import {
  applyProposal,
  articleView,
  checkRevision,
  EDIT_SYSTEM_PROMPT,
  editMessage,
  readProposal,
  type Revised,
} from "./reedit-core.js";
import { revisionNote } from "./gated-write.js";
import { dataForSeoCredentials, seoBrief, type SeoBrief } from "./seo-brief.js";
import { ShopifyAdapter, type ArticleSummary, type StoredArticle } from "./shopify-adapter.js";
import { resolveShopifyToken } from "./shopify-token.js";
import { TOPIC_OVERLAP, topicOverlap } from "./store-context.js";

// OpenRouter list price for anthropic/claude-sonnet-5.5, US dollars per token,
// for the cost line only. Billing is whatever OpenRouter charges.
const PRICE = { prompt: 2 / 1e6, completion: 10 / 1e6 };

interface Saved {
  id: string;
  seed: string;
  /** sha256 of the body the proposal was built on; apply refuses if it changed. */
  bodyHash: string;
  original: { title: string; handle: string; metaTitle: string; metaDescription: string };
  primaryKeyword: string;
  revised: Revised;
  failures: Failure[];
  overlaps: string[];
  brief: SeoBrief;
  tokens: { prompt: number; completion: number };
  attempts: number;
}

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;
const hash = (s: string): string => createHash("sha256").update(s).digest("hex");

async function adapter(dryRun: boolean): Promise<ShopifyAdapter> {
  const shop = env("SHOPIFY_SHOP") ?? "inature-uk";
  const token = await resolveShopifyToken(shop);
  if (!token) throw new Error("A Shopify token is required: SHOPIFY_ADMIN_TOKEN, or SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET");
  const blogId = env("SHOPIFY_BLOG_ID");
  return new ShopifyAdapter({ shop, accessToken: token, blogHandle: env("SHOPIFY_BLOG_HANDLE") ?? "news", dryRun, ...(blogId ? { blogId } : {}) });
}

function parseArgs(argv: string[]): { mode: string; out: string; items: string[] } {
  const [mode = "", ...rest] = argv;
  const at = rest.indexOf("--out");
  const out = at >= 0 ? rest[at + 1] : undefined;
  const items = rest.filter((_, i) => i !== at && i !== at + 1);
  if (!["preview", "apply"].includes(mode) || !out || items.length === 0) {
    throw new Error("usage: reedit.js preview --out <dir> <articleId>=<seed> ... | reedit.js apply --out <dir> <articleId> ...");
  }
  return { mode, out, items };
}

async function preview(out: string, items: string[]): Promise<void> {
  const creds = dataForSeoCredentials();
  if (!creds) throw new Error("DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are not set");
  const apiKey = env("OPENROUTER_API_KEY");
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const targets = items.map((item) => {
    const [id = "", ...seed] = item.split("=");
    if (!/^\d+$/.test(id) || !seed.join("=").trim()) throw new Error(`"${item}" is not <articleId>=<seed keyword>`);
    return { id, seed: seed.join("=").trim().toLowerCase() };
  });

  const reader = await adapter(true);
  const [products, articles] = await Promise.all([reader.fetchActiveProducts(), reader.listArticles()]);
  if (!articles) throw new Error("Could not list the blog's articles");
  const kit: KitContext = { products, articles: new Set(articles.filter((a) => a.published).map((a) => a.handle)) };
  const llm = new PatientClient({
    apiKey,
    defaultModel: env("OPENROUTER_MODEL") ?? "anthropic/claude-sonnet-5.5",
    fallbackModel: "",
    referer: "https://inatureltd.co.uk",
    appTitle: "INature Blog Engine",
    maxRetries: 2,
  });

  mkdirSync(out, { recursive: true });
  const saved: Saved[] = [];
  for (const t of targets) {
    const article = await reader.fetchArticle(t.id);
    if (article.published) throw new Error(`${t.id} is published; this tool only edits hidden drafts`);
    const brief = await seoBrief(creds, t.seed);
    const reserved = targets.filter((o) => o.id !== t.id).map((o) => o.seed);
    const result = await proposeWithCheck(llm, article, brief, reserved, articles, kit);
    const s: Saved = {
      id: t.id,
      seed: t.seed,
      bodyHash: hash(article.bodyHtml),
      original: { title: article.title, handle: article.handle, metaTitle: article.metaTitle, metaDescription: article.metaDescription },
      ...result,
      overlaps: articles
        .filter((a) => a.published && topicOverlap(result.primaryKeyword, a) >= TOPIC_OVERLAP)
        .map((a) => `${a.title} (/blogs/news/${a.handle})`),
      brief,
    };
    saved.push(s);
    writeFileSync(path.join(out, `${t.id}.json`), JSON.stringify(s, null, 2));
    writeFileSync(path.join(out, `${t.id}.html`), previewPage(s));
    console.info(
      `[reedit] ${t.id} "${s.revised.title}": ${s.revised.applied.length} edit(s), ${s.failures.length} new failure(s), ` +
        `${s.tokens.prompt}+${s.tokens.completion} tokens, DataForSEO $${brief.cost}`
    );
  }
  writeFileSync(path.join(out, "summary.md"), summary(saved));
  console.info(`[reedit] Preview written to ${out}; nothing was sent to Shopify`);
}

async function proposeWithCheck(
  llm: PatientClient,
  article: StoredArticle,
  brief: SeoBrief,
  reserved: string[],
  articles: ArticleSummary[],
  kit: KitContext
): Promise<Pick<Saved, "primaryKeyword" | "revised" | "failures" | "tokens" | "attempts">> {
  const view = articleView(article.bodyHtml);
  const taken = new Set(articles.map((a) => a.handle).filter((h) => h !== article.handle));
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: EDIT_SYSTEM_PROMPT },
    { role: "user", content: editMessage(article, view, brief, reserved) },
  ];
  llm.takeUsage();
  let best: { primaryKeyword: string; revised: Revised; failures: Failure[] } | null = null;
  let attempts = 0;
  // One revision at most: it is a few cents, and a second miss goes to a human anyway.
  while (attempts < 2) {
    attempts += 1;
    const { data } = await llm.chatJSON<unknown>(messages, { temperature: 0.3, max_tokens: 6000 });
    const proposal = readProposal(data);
    const revised = applyProposal(article, view, proposal, taken);
    const failures = checkRevision(article, revised, kit);
    if (!best || failures.length < best.failures.length) best = { primaryKeyword: proposal.primary_keyword, revised, failures };
    if (failures.length === 0) break;
    messages.push({ role: "assistant", content: JSON.stringify(data) }, { role: "user", content: `${revisionNote(failures)}\nReturn the whole JSON again.` });
  }
  if (!best) throw new Error("no proposal");
  return { ...best, tokens: llm.takeUsage(), attempts };
}

async function apply(out: string, ids: string[]): Promise<void> {
  const writer = await adapter(false);
  for (const id of ids) {
    const s = JSON.parse(readFileSync(path.join(out, `${id}.json`), "utf8")) as Saved;
    const current = await writer.fetchArticle(id);
    if (current.published) throw new Error(`${id} is published now; not editing it`);
    if (hash(current.bodyHtml) !== s.bodyHash) throw new Error(`${id} changed in Admin since the preview; run preview again`);
    await writer.updateArticleText(id, s.revised);
    const after = await writer.fetchArticle(id);
    const ok =
      after.title === s.revised.title &&
      after.handle === s.revised.handle &&
      after.metaTitle === s.revised.metaTitle &&
      after.metaDescription === s.revised.metaDescription &&
      !after.published;
    console.info(`[reedit] ${id} written: ${ok ? "read back matches" : "READ BACK DIFFERS, check in Admin"} (${after.handle})`);
  }
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function previewPage(s: Saved): string {
  return `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8"><title>${esc(s.revised.title)}</title>
<style>body{max-width:760px;margin:40px auto;padding:0 20px;font:17px/1.6 Georgia,serif;color:#2A2D2A;background:#F8F4ED}img{max-width:100%;height:auto}.meta{font:14px/1.5 system-ui;background:#fff;border:1px solid #E6DED1;padding:12px 16px}</style></head><body>
<div class="meta"><b>Meta title:</b> ${esc(s.revised.metaTitle)}<br><b>Meta description:</b> ${esc(s.revised.metaDescription)}<br><b>URL:</b> /blogs/news/${esc(s.revised.handle)}</div>
<h1>${esc(s.revised.title)}</h1>
${s.revised.bodyHtml}
</body></html>`;
}

function cost(t: Saved["tokens"]): number {
  return t.prompt * PRICE.prompt + t.completion * PRICE.completion;
}

function changed(label: string, before: string, after: string): string {
  return before === after ? `- **${label}:** değişmedi (${before})` : `- **${label}:** ${before} → **${after}**`;
}

function summary(saved: Saved[]): string {
  const lines = ["# DataForSEO ile düzenleme önizlemesi", "", "Shopify'a hiçbir şey yazılmadı. Taslaklar gizli.", ""];
  for (const s of saved) {
    const b = s.brief;
    lines.push(
      `## ${s.revised.title}`,
      "",
      `Taslak ${s.id}. Tohum: "${s.seed}", ${b.seed.volume}/ay${b.seed.difficulty === null ? "" : `, zorluk ${b.seed.difficulty}`}.`,
      `Hedef anahtar kelime: **${s.primaryKeyword || "(yok)"}**`,
      "",
      "İlgili aramalar (UK, aylık): " + (b.related.length ? b.related.slice(0, 8).map((k) => `${k.keyword} ${k.volume}`).join(", ") : "yok"),
      "",
      "Google'ın sorduğu sorular: " + (b.questions.length ? b.questions.join(" / ") : "yok"),
      "",
      changed("Başlık", s.original.title, s.revised.title),
      changed("Meta başlık", s.original.metaTitle, s.revised.metaTitle),
      changed("Meta açıklama", s.original.metaDescription, s.revised.metaDescription),
      changed("URL", s.original.handle, s.revised.handle),
      "",
      `**Paragraf/başlık düzenlemeleri (${s.revised.applied.length}):**`,
      ...s.revised.applied.flatMap((a) => [`- ~~${a.before}~~`, `  → ${a.after}`]),
      ...(s.revised.skipped.length ? ["", "**Uygulanmayanlar:**", ...s.revised.skipped.map((x) => `- ${x}`)] : []),
      "",
      `**Kontrol:** ${s.failures.length === 0 ? "yeni hata yok" : `${s.failures.length} yeni hata`} (${s.attempts} deneme)`,
      ...s.failures.map((f) => `- ${f.rule}: ${f.detail} [${f.text}]`),
      ...(s.overlaps.length ? ["", `**Yayındaki yazılarla örtüşme:** ${s.overlaps.join("; ")}`] : []),
      "",
      `**Maliyet:** OpenRouter ${s.tokens.prompt}+${s.tokens.completion} token ≈ $${cost(s.tokens).toFixed(4)}, DataForSEO $${b.cost.toFixed(4)}`,
      ""
    );
  }
  const or = saved.reduce((n, s) => n + cost(s.tokens), 0);
  const dfs = saved.reduce((n, s) => n + s.brief.cost, 0);
  lines.push(`## Toplam`, "", `OpenRouter ≈ $${or.toFixed(4)}, DataForSEO $${dfs.toFixed(4)}, toplam ≈ $${(or + dfs).toFixed(4)}`, "");
  return lines.join("\n");
}

const { mode, out, items } = parseArgs(process.argv.slice(2));
await (mode === "preview" ? preview(out, items) : apply(out, items));
