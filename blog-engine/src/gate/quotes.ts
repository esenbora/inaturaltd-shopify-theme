// Each claim must carry a verbatim quote that really exists in the named source file.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { type Failure, clip, normalizeForMatch, plainSource } from "./text.js";

export interface Claim {
  claim: string;
  source: string;
  quote: string;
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
    return { claim: s("claim"), source: s("source"), quote: s("quote") };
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
      bad("quotes:empty-quote", c, "claim has an empty quote");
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
