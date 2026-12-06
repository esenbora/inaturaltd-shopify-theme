import { z } from "zod";
import rawTargets from "@/data/geo-targets.json";
import rawChecks from "@/data/geo-ai-checks.json";

/**
 * What the Search & AI page watches, and the hand-kept log of AI answers.
 *
 * TWO FILES, BOTH IN THE REPO.
 *
 * `data/geo-targets.json` names the searches the store wants to be found for:
 * twenty targets, each with the spelling variants people actually type and the
 * page that should answer them, a branded control group, and the questions put
 * to AI assistants. `data/geo-ai-checks.json` is the log of what those
 * assistants answered. Nothing can read an assistant's answer programmatically
 * and honestly, so somebody asks the question, looks, and writes down whether
 * INature was named and whether the site was linked.
 *
 * Both files are edited by hand, so both are validated and a typo names its
 * place instead of quietly dropping a row from the page.
 *
 * Everything here is pure; `lib/geo-measure.ts` does the asking.
 */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are written YYYY-MM-DD")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), {
    message: "Not a real date",
  });

const targetSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  /** Path of the page that should answer these searches. */
  page: z.string().min(1),
  /** Spelling variants, matched exactly and ignoring case. */
  queries: z.array(z.string().min(1)).min(1),
});

const brandedSchema = z.object({
  label: z.string().min(1),
  queries: z.array(z.string().min(1)).min(1),
});

const questionSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  /** True when the question names INature or INCIA itself. */
  branded: z.boolean(),
});

const targetsSchema = z
  .object({
    updated: z.string().optional(),
    note: z.string().optional(),
    targets: z.array(targetSchema),
    branded: brandedSchema,
    aiQuestions: z.array(questionSchema),
  })
  .refine(
    (file) => new Set(file.targets.map((t) => t.id)).size === file.targets.length,
    { message: "Two targets share an id" },
  )
  .refine(
    (file) =>
      new Set(file.aiQuestions.map((q) => q.id)).size === file.aiQuestions.length,
    { message: "Two questions share an id" },
  );

export type GeoTarget = z.infer<typeof targetSchema>;
export type GeoBranded = z.infer<typeof brandedSchema>;
export type GeoQuestion = z.infer<typeof questionSchema>;
export type GeoTargets = z.infer<typeof targetsSchema>;

export const ASSISTANTS = [
  "chatgpt",
  "perplexity",
  "gemini",
  "copilot",
  "google-ai-overview",
] as const;

export type Assistant = (typeof ASSISTANTS)[number];

export const ASSISTANT_LABEL: Record<Assistant, string> = {
  chatgpt: "ChatGPT",
  perplexity: "Perplexity",
  gemini: "Gemini",
  copilot: "Copilot",
  "google-ai-overview": "Google AI Overview",
};

const checkSchema = z.object({
  date: isoDate,
  questionId: z.string().min(1),
  assistant: z.enum(ASSISTANTS),
  /** INature or INCIA was named in the answer. */
  mentioned: z.boolean(),
  /** inatureltd.co.uk was linked as a source. */
  cited: z.boolean(),
  /** Domains the answer cited. */
  sources: z.array(z.string()),
  note: z.string().optional(),
});

const checksSchema = z.object({ checks: z.array(checkSchema) });

export type AiCheck = z.infer<typeof checkSchema>;

function fail(file: string, error: z.ZodError): never {
  const issue = error.issues[0];
  const where = issue?.path.join(".") || "file";
  throw new Error(
    `data/${file} does not validate at ${where}: ${issue?.message ?? "unknown problem"}`,
  );
}

/** The targets file, validated. Throws with the first problem named. */
export function readGeoTargets(): GeoTargets {
  const parsed = targetsSchema.safeParse(rawTargets);
  if (!parsed.success) fail("geo-targets.json", parsed.error);
  return parsed.data;
}

/**
 * The AI answer log, validated and sorted oldest first.
 *
 * Also checks every entry against the question list: an entry for a question
 * that does not exist would never be shown, which looks exactly like a check
 * nobody did.
 */
export function readAiChecks(): AiCheck[] {
  const parsed = checksSchema.safeParse(rawChecks);
  if (!parsed.success) fail("geo-ai-checks.json", parsed.error);
  const known = new Set(readGeoTargets().aiQuestions.map((q) => q.id));
  const stray = parsed.data.checks.find((c) => !known.has(c.questionId));
  if (stray) {
    throw new Error(
      `data/geo-ai-checks.json names an unknown question "${stray.questionId}"`,
    );
  }
  return [...parsed.data.checks].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The newest entry for one question and one assistant, or null when it has
 * never been checked. Ties on a date go to the later line in the file.
 */
export function latestCheck(
  checks: AiCheck[],
  questionId: string,
  assistant: Assistant,
): AiCheck | null {
  let latest: AiCheck | null = null;
  for (const check of checks) {
    if (check.questionId === questionId && check.assistant === assistant) {
      if (latest === null || check.date >= latest.date) latest = check;
    }
  }
  return latest;
}

/* ------------------------------------------------------------------ *
 * Figures
 * ------------------------------------------------------------------ */

/** One window's Search Console totals for a target or the branded group. */
export interface GeoFigures {
  impressions: number;
  clicks: number;
  /**
   * Average position weighted by impressions, so a variant shown 400 times
   * outweighs one shown twice. Null when nothing was shown: a position of 0
   * would read as first place.
   */
  position: number | null;
}

/** The raw per-query totals a window returns, keyed by lower-cased query. */
export type QueryTotals = Map<
  string,
  { impressions: number; clicks: number; weightedPosition: number }
>;

/**
 * Sums the listed variants out of a window's query rows.
 *
 * Matching is exact and ignores case, nothing more. "brightening deodorant"
 * does not catch "brightening deodorant for dark skin"; that query is a
 * different search with a different intent, and a target that quietly swept up
 * every query containing its words would grow whenever Google showed the page
 * for something new and report the growth as progress. A variant listed twice
 * is counted once.
 */
export function sumVariants(
  totals: QueryTotals,
  variants: string[],
): GeoFigures {
  let impressions = 0;
  let clicks = 0;
  let weightedPosition = 0;
  for (const variant of new Set(variants.map((v) => v.trim().toLowerCase()))) {
    const row = totals.get(variant);
    if (!row) continue;
    impressions += row.impressions;
    clicks += row.clicks;
    weightedPosition += row.weightedPosition;
  }
  return {
    impressions,
    clicks,
    position: impressions > 0 ? weightedPosition / impressions : null,
  };
}

export interface GeoChange {
  impressions: number;
  clicks: number;
  /**
   * Current position minus previous. Negative is better (nearer the top).
   * Null unless the target was shown in both windows.
   */
  position: number | null;
}

/** Current against previous, as plain differences. */
export function changeBetween(
  current: GeoFigures,
  previous: GeoFigures,
): GeoChange {
  return {
    impressions: current.impressions - previous.impressions,
    clicks: current.clicks - previous.clicks,
    position:
      current.position !== null && previous.position !== null
        ? current.position - previous.position
        : null,
  };
}
