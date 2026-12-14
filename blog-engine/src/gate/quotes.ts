// Each claim must carry a verbatim quote that really exists in the named source file.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { namedEntries } from "../catalogue.js";
import { CONDITION, CURE_VERB } from "./rules.js";
import { type Failure, clip, normalizeForMatch, plainSource } from "./text.js";

export interface Claim {
  claim: string;
  source: string;
  quote: string;
  /** The extractor's mark for widely known background knowledge that no file needs to back. */
  general?: boolean;
}

// A claim that only describes one of our own articles: "Our guide to bath time covers
// water temperature." The verbs are a closed list; "explains" may only be followed by
// an open question ("explains how to keep the routine simple"), never by a statement
// ("explains olive oil loosens the scales").
const LINK_DESCRIPTION =
  /^\s*our\s+(?:guide|article|post|blog post)\b[^.!?]*?\s(?:(explains)|covers|walks you through|goes through|goes into|looks at|has more on|has more detail on)\s+(.+)$/i;
const OPEN_QUESTION = /^(?:how\s+(?:to|often|long|much)\b|what\s+to\s+(?:look\s+for|expect)\b|the\s+basics\b|step\s+by\s+step\b)/i;
// A second clause after the topic says something about it: "covers bathing, and explains
// daily baths dry the skin", "goes into coconut oil, the gentlest fix", "the basics: ...".
const LINK_SECOND_CLAUSE =
  /[:;]|,\s*(?:the|a|an|which|and\s+(?:explains|says|shows|argues|finds|notes|warns))\b|\bexplains\s+(?!how\s+(?:to|often|long|much)\b|what\s+to\s+(?:look\s+for|expect)\b|the\s+basics\b|step\s+by\s+step\b)/i;
// Wording that turns a link description into a claim about its topic.
const LINK_CLAIM =
  /\b(?:that|must|should|needs?|avoid\w*|skip\w*|never|always|why|which|says?|said|proves?|recommends?|works?|best|worst)\b|\bhow\s+(?!to\b|often\b|long\b|much\b)/i;
// What a claim may never carry without a quote, however general the extractor thinks it is.
const NUMBERS =
  /\d|\b(?:one in|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|twice|per ?cent|percent|hundreds?|thousands?|millions?|dozens?|most|majority)\b/i;
const BRAND_AND_PROMISES =
  /\b(?:incia|inature|cosmos|etko|certif\w*|vegan|organic|natural origin|cruelty[- ]free|dermatolog\w*|tested|award\w*|shipping|delivery|postage|returns?|safe|safer|safety|allerg\w*)\b/i;
const PREGNANCY = /\b(?:pregnan\w*|breastfe\w*)\b/i;
// Harm and effect claims ("parabens are linked to cancer", "oatmeal relieves itching")
// need a source even when they name no condition.
const HEALTH_EFFECT =
  /\b(?:cancer\w*|carcinogen\w*|toxi\w*|harm\w*|danger\w*|hazard\w*|poison\w*|irrita(?:t\w*|nts?)|itch\w*|burn\w*|sting\w*|rash\w*|inflam\w*|absorb\w*|chemicals?|hormon\w*|oestrogen\w*|estrogen\w*|endocrine|disrupt\w*|mimic\w*|upset\w*|linked|caus\w*|risk\w*|reliev\w*|relief|sooth\w*|calm(?:s|ing)|eas(?:e|es|ed|ing)|reduc\w*|repair\w*|protect\w*|damag\w*|blister\w*|strip\w*|clog\w*|suffocat\w*|flare\w*|react\w*|sensitis\w*|sensitiz\w*|trigger\w*|worsen\w*|aggravat\w*|weaken\w*|lungs?|dr(?:y|ies|ied|ying)\s+out|thin(?:s|ning)?\s+(?:the\s+)?skin)\b/i;

const unquotable = (claim: string): boolean =>
  NUMBERS.test(claim) ||
  BRAND_AND_PROMISES.test(claim) ||
  CURE_VERB.test(claim) ||
  HEALTH_EFFECT.test(claim) ||
  namedEntries(claim).length > 0;

/**
 * True when an unquoted claim is plain background knowledge: no number, no product,
 * no brand or certificate, no skin condition or cure verb, nothing about pregnancy
 * or safety. Only such a claim may pass without a quote, and only as a warning.
 */
export function backgroundOnly(claim: string): boolean {
  return !unquotable(claim) && !CONDITION.test(claim) && !PREGNANCY.test(claim);
}

/**
 * True when a claim only points at one of our articles ("Our guide to baby eczema
 * covers what to look for."). The linked article's topic may be a condition or
 * pregnancy; the sentence may name that topic but say nothing about it: no "that"
 * clause, no advice, no number, product, brand, cure or effect.
 */
export function linkDescriptionOnly(claim: string): boolean {
  const m = LINK_DESCRIPTION.exec(claim);
  if (!m || LINK_CLAIM.test(claim) || LINK_SECOND_CLAUSE.test(m[2] ?? "") || unquotable(claim)) return false;
  return m[1] === undefined || OPEN_QUESTION.test(m[2] ?? "");
}

export const MIN_QUOTE_CHARS = 15;

/** filename -> normalised text. Reads .txt/.md/.html only. */
export function loadSources(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of readdirSync(dir).sort()) {
    if (!/\.(txt|md|html?)$/i.test(name)) continue;
    const full = path.join(dir, name);
    if (!statSync(full).isFile()) continue;
    out.set(name, normalizeForMatch(plainSource(readFileSync(full, "utf8"), name)));
  }
  return out;
}

/** Throws Error with a readable message on invalid JSON / shape. */
export function parseClaims(raw: string): Claim[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`claims file is not valid JSON: ${(e as Error).message}`);
  }
  const list = (data as { claims?: unknown } | null)?.claims;
  if (!Array.isArray(list)) throw new Error('claims file must be {"claims":[{claim, source, quote}, ...]}');
  return list.map((item: unknown) => {
    const o = (item ?? {}) as Record<string, unknown>;
    const s = (k: string): string => (typeof o[k] === "string" ? (o[k] as string) : "");
    return { claim: s("claim"), source: s("source"), quote: s("quote"), general: o.general === true };
  });
}

export function checkClaims(claims: Claim[], sources: Map<string, string>): { failures: Failure[]; warnings: string[] } {
  const failures: Failure[] = [];
  const warnings: string[] = [];
  const bad = (rule: string, c: Claim, detail: string): void => {
    failures.push({ check: "quotes", rule, text: clip(c.claim || "(empty claim)"), detail, fixable: true });
  };

  // Every article states facts, so an empty list means the verifier did not do
  // its job, not that the draft is claim-free. Passing it would wave through
  // every claim that carries no number.
  if (claims.length === 0) {
    failures.push({
      check: "quotes",
      rule: "quotes:no-claims",
      text: "(claims.json)",
      detail: "claims.json has no claims: nothing in the draft is backed by a quote",
      fixable: true,
    });
  }

  for (const c of claims) {
    if (c.claim.trim() === "") {
      bad("quotes:empty-claim", c, "claim text is empty");
      continue;
    }
    const q = normalizeForMatch(c.quote);
    if (q === "") {
      // General care knowledge and link descriptions are not product facts; they are
      // listed for a human to skim, not to block the draft.
      if ((c.general === true && backgroundOnly(c.claim)) || linkDescriptionOnly(c.claim)) {
        warnings.push(`background claim without a quote (not blocking): "${clip(c.claim, 160)}"`);
      } else {
        bad("quotes:empty-quote", c, "claim has an empty quote");
      }
      continue;
    }
    if (c.source === "" || c.source !== path.basename(c.source)) {
      bad("quotes:bad-source-name", c, `source "${c.source}" must be a file name inside the sources dir`);
      continue;
    }
    const text = sources.get(c.source);
    if (text === undefined) {
      bad("quotes:source-missing", c, `source file "${c.source}" not found in sources dir`);
      continue;
    }
    if (!text.includes(q)) {
      bad("quotes:quote-not-in-source", c, `quote not found verbatim in ${c.source}: "${clip(c.quote, 160)}"`);
      continue;
    }
    // A one-word quote such as "cream" is found in almost any source and proves nothing.
    if (q.length < MIN_QUOTE_CHARS) {
      bad("quotes:quote-too-short", c, `quote is only ${q.length} characters (minimum ${MIN_QUOTE_CHARS}); too short to be real evidence`);
    }
  }
  return { failures, warnings };
}
