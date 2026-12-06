// Duplicate-topic check: Jaccard overlap of stemmed title tokens against existing titles/handles.

import { type Failure } from "./text.js";

export const DUPLICATE_THRESHOLD = 0.6;

export interface DuplicateResult {
  status: "not-run" | "ok" | "duplicate" | "no-title";
  message: string;
  match: string | null;
  score: number | null;
  failures: Failure[];
}

const STOP = new Set(
  "a an and are as at be by for from how in is it of on or that the this to what when why with your you our can do does should which who whose into about vs".split(" "),
);

function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function tokens(title: string): Set<string> {
  const words = title
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0 && !STOP.has(w))
    .map(stem);
  return new Set(words);
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** An existing line may be a title, a handle, or a URL path; reduce to words. */
function lineToTitle(line: string): string {
  const last = line.trim().replace(/\/+$/, "").split("/").pop() ?? "";
  return last.replace(/[-_]+/g, " ");
}

export function checkDuplicate(title: string | null, existing: string[] | null): DuplicateResult {
  if (existing === null) {
    return { status: "not-run", message: "NOT RUN: no --existing file given, so the duplicate check did not run", match: null, score: null, failures: [] };
  }
  if (title === null) {
    return {
      status: "no-title",
      message: "draft has no H1/title, cannot compare",
      match: null,
      score: null,
      failures: [{ check: "duplicate", rule: "duplicate:no-title", text: "(no H1)", detail: "draft has no H1/title; add one so the duplicate check can run", fixable: true }],
    };
  }
  const mine = tokens(title);
  let best: { line: string; score: number } | null = null;
  for (const line of existing) {
    if (line.trim() === "") continue;
    const score = jaccard(mine, tokens(lineToTitle(line)));
    if (best === null || score > best.score) best = { line: line.trim(), score };
  }
  if (best !== null && best.score >= DUPLICATE_THRESHOLD) {
    const msg = `likely duplicate of "${best.line}" (similarity ${best.score.toFixed(2)} >= ${DUPLICATE_THRESHOLD})`;
    return {
      status: "duplicate",
      message: msg,
      match: best.line,
      score: best.score,
      // Rewriting the title does not make it a new topic: a human decides.
      failures: [{ check: "duplicate", rule: "duplicate:likely-duplicate", text: title, detail: msg, fixable: false }],
    };
  }
  return {
    status: "ok",
    message: best === null ? "no existing titles to compare" : `closest existing: "${best.line}" (similarity ${best.score.toFixed(2)})`,
    match: best?.line ?? null,
    score: best?.score ?? null,
    failures: [],
  };
}
