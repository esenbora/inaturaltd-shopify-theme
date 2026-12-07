// Write a draft, have a second model list its claims with quotes, and run the
// quality gate on it. A draft that fails gets one rewrite with the failures in
// hand; whatever the second gate says is final (PASS or HUMAN).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BlogPostContent, ChatMessage } from "blog-automation";
import { runGate, type GateResult } from "./gate/cli.js";
import { plainSource, type Failure } from "./gate/text.js";
import { BRAND_FACTS } from "./prompt.js";

/** The source article, as the gate and the claim checker see it. */
export const SOURCE_FILE = "source.html";
/** The company facts the writer is allowed to use without a source article. */
export const BRAND_FILE = "brand.md";

export interface JsonLlm {
  chatJSON<T = unknown>(
    messages: ChatMessage[],
    options?: { temperature?: number; max_tokens?: number }
  ): Promise<{ data: T }>;
}

export interface GatedWriteDeps {
  /** Writes one draft for the given topic text. */
  write(topicOverride: string): Promise<BlogPostContent>;
  /** The model that lists the draft's claims. */
  llm: JsonLlm;
}

export interface GatedWriteInput {
  topicOverride: string;
  /** Raw HTML of the source article. */
  sourceHtml: string;
  /** Titles or handles of articles already on the blog; null skips the duplicate check. */
  existing: string[] | null;
}

export interface GatedDraft {
  post: BlogPostContent;
  gate: GateResult;
  attempts: 1 | 2;
}

export async function writeWithGate(deps: GatedWriteDeps, input: GatedWriteInput): Promise<GatedDraft> {
  const sources = { [SOURCE_FILE]: input.sourceHtml, [BRAND_FILE]: brandFile() };

  const first = await deps.write(input.topicOverride);
  const firstGate = gateDraft(first, await extractClaims(deps.llm, first, sources), sources, input.existing, 1);
  if (firstGate.verdict !== "FAIL") return { post: first, gate: firstGate, attempts: 1 };

  const second = await deps.write(`${input.topicOverride}\n\n${revisionNote(firstGate.failures)}`);
  const secondGate = gateDraft(second, await extractClaims(deps.llm, second, sources), sources, input.existing, 2);
  return { post: second, gate: secondGate, attempts: 2 };
}

export function brandFile(): string {
  return `# INature brand facts\n\n${BRAND_FACTS}\n`;
}

export function draftHtml(post: BlogPostContent): string {
  return `<h1>${escapeHtml(post.title)}</h1>\n${post.content}`;
}

const CLAIMS_SYSTEM = `You check a blog draft against its sources. You do not rewrite anything.

List every factual statement in the draft: facts about skin, health, ingredients, products, certifications, the company, shipping, and every statement that contains a number. Opinions, advice phrased as advice, and the closing call to action are not claims.

For each claim return:
- "claim": the statement as it appears in the draft (English).
- "source": the file name that supports it, exactly as given (for example "${SOURCE_FILE}" or "${BRAND_FILE}").
- "quote": a passage copied character for character from that file, in the file's own language, at least 15 characters long. Never translate, paraphrase, shorten words or join passages.

If no file supports a claim, still list it, with the best file name and "quote": "". Do not invent a quote to make a claim pass; an empty quote sends the draft to a human, which is the right outcome.

Reply with JSON only: {"claims":[{"claim":"...","source":"...","quote":"..."}]}`;

export async function extractClaims(
  llm: JsonLlm,
  post: BlogPostContent,
  sources: Record<string, string>
): Promise<unknown> {
  const files = Object.entries(sources)
    .map(([name, raw]) => `=== ${name} ===\n${plainSource(raw, name).trim()}`)
    .join("\n\n");
  const draft = plainSource(draftHtml(post), "draft.html").trim();
  const messages: ChatMessage[] = [
    { role: "system", content: CLAIMS_SYSTEM },
    { role: "user", content: `DRAFT:\n${draft}\n\nSOURCE FILES:\n${files}` },
  ];
  const { data } = await llm.chatJSON(messages, { temperature: 0 });
  return data;
}

/** Runs the gate on temp files and returns its JSON result. */
export function gateDraft(
  post: BlogPostContent,
  claims: unknown,
  sources: Record<string, string>,
  existing: string[] | null,
  attempt: 1 | 2
): GateResult {
  const dir = mkdtempSync(path.join(tmpdir(), "inature-gate-"));
  try {
    const sourcesDir = path.join(dir, "sources");
    mkdirSync(sourcesDir);
    for (const [name, raw] of Object.entries(sources)) writeFileSync(path.join(sourcesDir, name), raw);
    writeFileSync(path.join(dir, "draft.html"), draftHtml(post));
    writeFileSync(path.join(dir, "claims.json"), JSON.stringify(claims ?? null));
    const argv = [
      "--draft", path.join(dir, "draft.html"),
      "--sources", sourcesDir,
      "--claims", path.join(dir, "claims.json"),
      "--attempt", String(attempt),
      "--json",
    ];
    if (existing !== null) {
      writeFileSync(path.join(dir, "existing.txt"), existing.join("\n"));
      argv.push("--existing", path.join(dir, "existing.txt"));
    }
    const out = runGate(argv);
    if (out.exitCode === 64) throw new Error(`gate usage error: ${out.stderr.trim()}`);
    return JSON.parse(out.stdout) as GateResult;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function revisionNote(failures: Failure[]): string {
  const lines = failures.map((f) => `- [${f.rule}] "${f.text}": ${f.detail}`);
  return [
    "A quality check rejected the previous draft of this article. Write it again and fix every point below.",
    "Every number must come from the source article or the brand facts. A statement that neither supports must be removed, not reworded.",
    ...lines,
  ].join("\n");
}

/** One line per failure, for the run log. */
export function failureSummary(gate: GateResult): string {
  return gate.failures.map((f) => `${f.rule}: ${f.detail}`).join("; ");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
