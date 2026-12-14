// Search data for one article from DataForSEO: what UK searchers type around a
// seed keyword, the questions Google shows for it, and the pages that rank.
// No model is involved, so a brief costs about two US cents and no OpenRouter
// credit. The credentials are the API login and API password from
// app.dataforseo.com/api-access, not the account password.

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
  seed: KeywordStat;
  /** Longer searches containing the seed, by volume, brand-rule-clean only. */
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

export async function seoBrief(creds: Credentials, seed: string): Promise<SeoBrief> {
  const keyword = seed.trim().toLowerCase();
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
  return {
    ...parseSuggestions(keyword, suggestions.result),
    ...parseSerp(serp.result),
    cost: round(suggestions.cost + serp.cost),
  };
}

interface TaskReply {
  result: unknown[];
  cost: number;
}

async function callDataForSeo(creds: Credentials, path: string, task: Record<string, unknown>): Promise<TaskReply> {
  const auth = Buffer.from(`${creds.login}:${creds.password}`).toString("base64");
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify([task]),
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
      if (title) ranking.push({ title, domain: str(item.domain) });
    }
  }
  return { questions, ranking };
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
    ...(brief.ranking.length ? brief.ranking.map((r) => `- ${r.title} (${r.domain})`) : ["- none"]),
  ].join("\n");
}

function round(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
