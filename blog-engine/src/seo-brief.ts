// Search data for one article from DataForSEO: what UK searchers type around a
// seed keyword, the questions Google shows for it, and the pages that rank.
// No model is involved, so a brief costs two to three US cents and no
// OpenRouter credit. The credentials are the API login and API password from
// app.dataforseo.com/api-access, not the account password.
//
// Google withholds the volume of some phrases outright ("baby massage" and
// "natural baby oil" come back empty from both DataForSEO Labs and Google Ads,
// while "infant massage" and "baby oil" do not), so an article takes several
// candidate seeds and the one with the most searches leads.

import { checkFieldRules } from "./gate/rules.js";

const API = "https://api.dataforseo.com/v3";
/** Google UK, English. */
export const UK = { location_code: 2826, language_code: "en" } as const;
const SUGGESTION_LIMIT = 50;
const RELATED_KEPT = 15;
const RANKING_KEPT = 8;

export interface Credentials {
  login: string;
  password: string;
}

export interface KeywordStat {
  keyword: string;
  /** Average monthly Google searches in the UK; 0 when DataForSEO has none. */
  volume: number;
  /** 0 to 100, or null when DataForSEO has no figure. */
  difficulty: number | null;
  intent: string | null;
}

export interface SeoBrief {
  /** The lead seed: the candidate with the most UK searches, else the first. */
  seed: KeywordStat;
  /** Longer searches containing the seed and the other candidates with volume, brand-rule-clean only. */
  related: KeywordStat[];
  /** Google's "People also ask" questions for the seed. */
  questions: string[];
  /** Top organic results for the seed. */
  ranking: { title: string; domain: string }[];
  /** US dollars, as DataForSEO billed it. */
  cost: number;
}

export function dataForSeoCredentials(env: NodeJS.ProcessEnv = process.env): Credentials | null {
  const login = env.DATAFORSEO_LOGIN?.trim();
  const password = env.DATAFORSEO_PASSWORD?.trim();
  return login && password ? { login, password } : null;
}

export async function seoBrief(creds: Credentials, seeds: readonly string[]): Promise<SeoBrief> {
  const candidates = [...new Set(seeds.map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (candidates.length === 0) throw new Error("seoBrief needs at least one seed keyword");
  let stats: KeywordStat[] = [];
  let cost = 0;
  if (candidates.length > 1) {
    // About a cent for up to 700 phrases, so trying every candidate is cheap.
    const overview = await callDataForSeo(creds, "/dataforseo_labs/google/keyword_overview/live", { ...UK, keywords: candidates });
    stats = parseOverview(overview.result);
    cost += overview.cost;
  }
  const keyword = leadKeyword(candidates, stats);
  const [suggestions, serp] = await Promise.all([
    callDataForSeo(creds, "/dataforseo_labs/google/keyword_suggestions/live", {
      ...UK,
      keyword,
      include_seed_keyword: true,
      limit: SUGGESTION_LIMIT,
      order_by: ["keyword_info.search_volume,desc"],
    }),
    callDataForSeo(creds, "/serp/google/organic/live/advanced", { ...UK, keyword, depth: 10 }),
  ]);
  const parsed = parseSuggestions(keyword, suggestions.result);
  const leadStat = stats.find((k) => k.keyword === keyword);
  return {
    seed: leadStat && leadStat.volume > parsed.seed.volume ? leadStat : parsed.seed,
    related: mergeRelated(keyword, parsed.related, stats),
    ...parseSerp(serp.result),
    cost: round(cost + suggestions.cost + serp.cost),
  };
}

interface TaskReply {
  result: unknown[];
  cost: number;
}

/** The live endpoints answer in seconds; a call still open after this is hung. */
const TIMEOUT_MS = 120_000;

async function callDataForSeo(creds: Credentials, path: string, task: Record<string, unknown>): Promise<TaskReply> {
  const auth = Buffer.from(`${creds.login}:${creds.password}`).toString("base64");
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify([task]),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`DataForSEO ${res.status} on ${path}: ${text.slice(0, 200)}`);
  const data = JSON.parse(text) as {
    status_code?: number;
    status_message?: string;
    cost?: number;
    tasks?: { status_code?: number; status_message?: string; result?: unknown[] | null }[];
  };
  if (data.status_code !== 20000) throw new Error(`DataForSEO ${path}: ${data.status_message ?? "no status"}`);
  const t = data.tasks?.[0];
  if (!t || t.status_code !== 20000) throw new Error(`DataForSEO ${path}: ${t?.status_message ?? "no task in reply"}`);
  return { result: t.result ?? [], cost: Number(data.cost ?? 0) };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function stat(item: unknown, fallbackKeyword = ""): KeywordStat {
  const i = obj(item);
  const intent = str(obj(i.search_intent_info).main_intent);
  return {
    keyword: str(i.keyword) || fallbackKeyword,
    volume: num(obj(i.keyword_info).search_volume) ?? 0,
    difficulty: num(obj(i.keyword_properties).keyword_difficulty),
    intent: intent || null,
  };
}

/**
 * Keywords naming a competitor, or using a word the brand rules ban (organic,
 * safe, hype), are dropped here so the writer is never asked to target them.
 */
export function usableKeyword(keyword: string): boolean {
  return checkFieldRules(`${keyword}.`).length === 0;
}

export function parseSuggestions(seed: string, result: unknown[]): Pick<SeoBrief, "seed" | "related"> {
  const r = obj(result[0]);
  const seedStat = r.seed_keyword_data ? stat(r.seed_keyword_data, seed) : { keyword: seed, volume: 0, difficulty: null, intent: null };
  const items = Array.isArray(r.items) ? r.items.map((i) => stat(i)) : [];
  const related = items
    .filter((k) => k.keyword && k.keyword !== seed && k.volume > 0 && usableKeyword(k.keyword))
    .sort((a, b) => b.volume - a.volume)
    .slice(0, RELATED_KEPT);
  return { seed: seedStat, related };
}

export function parseOverview(result: unknown[]): KeywordStat[] {
  const items = obj(result[0]).items;
  return Array.isArray(items) ? items.map((i) => stat(i)).filter((k) => k.keyword) : [];
}

/** The usable candidate with the most UK searches; the first candidate when none has any. */
export function leadKeyword(candidates: readonly string[], stats: readonly KeywordStat[]): string {
  let lead = candidates[0] ?? "";
  let best = 0;
  for (const c of candidates) {
    const volume = stats.find((k) => k.keyword === c)?.volume ?? 0;
    if (volume > best && usableKeyword(c)) {
      lead = c;
      best = volume;
    }
  }
  return lead;
}

/** Suggestions plus the other candidates that have volume, once each, by volume. */
export function mergeRelated(lead: string, related: readonly KeywordStat[], candidates: readonly KeywordStat[]): KeywordStat[] {
  const out = new Map<string, KeywordStat>();
  for (const k of [...related, ...candidates]) {
    if (k.keyword !== lead && k.volume > 0 && usableKeyword(k.keyword) && !out.has(k.keyword)) out.set(k.keyword, k);
  }
  return [...out.values()].sort((a, b) => b.volume - a.volume).slice(0, RELATED_KEPT);
}

export function parseSerp(result: unknown[]): Pick<SeoBrief, "questions" | "ranking"> {
  const items = Array.isArray(obj(result[0]).items) ? (obj(result[0]).items as unknown[]) : [];
  const questions: string[] = [];
  const ranking: SeoBrief["ranking"] = [];
  for (const raw of items) {
    const item = obj(raw);
    if (item.type === "people_also_ask" && Array.isArray(item.items)) {
      for (const q of item.items) {
        const title = str(obj(q).title);
        if (title && !questions.includes(title)) questions.push(title);
      }
    } else if (item.type === "organic" && ranking.length < RANKING_KEPT) {
      const title = str(item.title);
      if (title) ranking.push({ title, domain: siteDomain(str(item.domain)) });
    }
  }
  return { questions, ranking };
}

/**
 * Since December 2026 DataForSEO often gives Google's own redirect
 * ("google.com/goto?url=...") as an organic result's address, so the domain
 * reads google.com for every result. That says nothing about who ranks.
 */
function siteDomain(domain: string): string {
  return /^(?:www\.)?google\.[a-z.]+$/i.test(domain) ? "" : domain;
}

/** The brief as the writer reads it. */
export function briefText(brief: SeoBrief): string {
  const kw = (k: KeywordStat): string =>
    `- ${k.keyword}: ${k.volume}/month${k.difficulty === null ? "" : `, difficulty ${k.difficulty}`}${k.intent ? `, ${k.intent}` : ""}`;
  return [
    `Seed keyword (Google UK): ${kw(brief.seed).slice(2)}`,
    "Related UK searches:",
    ...(brief.related.length ? brief.related.map(kw) : ["- none with volume"]),
    "People also ask (Google UK):",
    ...(brief.questions.length ? brief.questions.map((q) => `- ${q}`) : ["- none shown"]),
    "Ranking now (titles only, for the angle; never copy them):",
    ...(brief.ranking.length ? brief.ranking.map((r) => `- ${r.title}${r.domain ? ` (${r.domain})` : ""}`) : ["- none"]),
  ].join("\n");
}

/** A brief, or the reason there is none. */
export type SearchData = { brief: SeoBrief; reason?: never } | { brief: null; reason: string };

/**
 * Never throws: a DataForSEO outage or an empty account costs the article its
 * search data, not the run. Seeds the brand rules refuse are dropped first.
 */
export async function searchData(
  creds: Credentials,
  seeds: readonly string[],
  fetchBrief: (creds: Credentials, seeds: readonly string[]) => Promise<SeoBrief> = seoBrief,
): Promise<SearchData> {
  const usable = seeds.filter(usableKeyword);
  if (usable.length === 0) return { brief: null, reason: "no usable seed keyword" };
  try {
    return { brief: await fetchBrief(creds, usable) };
  } catch (error) {
    return { brief: null, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The search data and what the writer does with it, appended to a writer brief. */
export function searchBlock(brief: SeoBrief): string {
  return [
    "SEARCH DATA (DataForSEO, Google UK)",
    briefText(brief),
    "",
    `Primary keyword: "${brief.seed.keyword}". Use it, or a close natural variant, near the start of the title, in the meta title, in the meta description, in the first paragraph and in one H2. Use a few of the related searches where they fit the text naturally; never force one in.`,
    'Build the FAQ questions from "People also ask" where the article can answer them from its source. Reword a question that uses a word the rules ban (for example "safe" becomes "suitable"), and skip one that names another brand.',
    'Write every search phrase as natural English. Google matches a phrase whatever its word order and small words, so "stretch marks pregnancy" goes into the text as "stretch marks in pregnancy" or "pregnancy stretch marks". Never write an ungrammatical string to match a search.',
    "The search data steers wording and questions only. It is not a source: never take a fact, number or claim from it.",
  ].join("\n");
}

function round(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
