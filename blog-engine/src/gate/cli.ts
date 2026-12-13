// INature blog quality gate CLI.
//   npm run gate -- --draft <file.md|.html> --sources <dir> --claims <claims.json> [--existing <file>] [--attempt 1|2] [--json]
// Exit codes: 0 PASS, 1 FAIL (attempt 1), 2 HUMAN, 64 usage error.

import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { checkDuplicate, type DuplicateResult } from "./duplicate.js";
import { checkNumbers } from "./numbers.js";
import { checkClaims, loadSources, parseClaims, type Claim } from "./quotes.js";
import { checkRules } from "./rules.js";
import { type Failure, parseDraft } from "./text.js";

export type Verdict = "PASS" | "FAIL" | "HUMAN";

/** PASS with no failures; a second attempt or an unfixable failure goes to a human. */
export function decideVerdict(failures: Failure[], attempt: 1 | 2): { verdict: Verdict; exitCode: 0 | 1 | 2 } {
  if (failures.length === 0) return { verdict: "PASS", exitCode: 0 };
  if (attempt === 2 || failures.some((f) => !f.fixable)) return { verdict: "HUMAN", exitCode: 2 };
  return { verdict: "FAIL", exitCode: 1 };
}

export interface GateResult {
  verdict: Verdict;
  exitCode: 0 | 1 | 2 | 64;
  attempt: 1 | 2;
  draft: string;
  title: string | null;
  checks: {
    rules: { status: "pass" | "fail"; failures: Failure[] };
    numbers: { status: "pass" | "fail"; failures: Failure[] };
    quotes: { status: "pass" | "fail"; failures: Failure[] };
    duplicate: { status: DuplicateResult["status"]; message: string; match: string | null; score: number | null; failures: Failure[] };
    input: { status: "pass" | "fail"; failures: Failure[] };
    /** Blog kit structure and store checks; added by the engine, not the CLI. */
    kit?: { status: "pass" | "fail"; failures: Failure[] };
  };
  failures: Failure[];
  warnings: string[];
  reminder: string;
}

export interface CliOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const REMINDER = "Reminder: create the article with the tag `ai-assisted` (the theme shows the AI disclosure from that tag; it does not belong in the body).";
const USAGE =
  "Usage: npm run gate -- --draft <file.md|.html> --sources <dir> --claims <claims.json> [--existing <file>] [--attempt 1|2] [--json]";

function status(f: Failure[]): "pass" | "fail" {
  return f.length === 0 ? "pass" : "fail";
}

function readText(file: string): string {
  return readFileSync(file, "utf8");
}

function inputFailure(rule: string, text: string, detail: string, fixable: boolean): Failure {
  return { check: "input", rule, text, detail, fixable };
}

export function runGate(argv: string[]): CliOutput {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        draft: { type: "string" },
        sources: { type: "string" },
        claims: { type: "string" },
        existing: { type: "string" },
        attempt: { type: "string", default: "1" },
        json: { type: "boolean", default: false },
      },
      strict: true,
    }));
  } catch (e) {
    return { exitCode: 64, stdout: "", stderr: `${(e as Error).message}\n${USAGE}\n` };
  }
  const { draft, sources, claims, existing } = values;
  if (draft === undefined || sources === undefined || claims === undefined) {
    return { exitCode: 64, stdout: "", stderr: `--draft, --sources and --claims are required\n${USAGE}\n` };
  }
  if (values.attempt !== "1" && values.attempt !== "2") {
    return { exitCode: 64, stdout: "", stderr: `--attempt must be 1 or 2\n${USAGE}\n` };
  }
  const attempt: 1 | 2 = values.attempt === "2" ? 2 : 1;

  const inputFailures: Failure[] = [];
  const warnings: string[] = [];

  // Unreadable draft / sources / existing: rewriting cannot fix these, so they are unfixable.
  let parsed = { title: null as string | null, body: "" };
  try {
    parsed = parseDraft(readText(draft), path.basename(draft));
  } catch (e) {
    inputFailures.push(inputFailure("input:draft-unreadable", draft, (e as Error).message, false));
  }

  let sourceMap = new Map<string, string>();
  try {
    sourceMap = loadSources(sources);
    if (sourceMap.size === 0) inputFailures.push(inputFailure("input:no-sources", sources, "sources dir has no .txt/.md/.html files", false));
  } catch (e) {
    inputFailures.push(inputFailure("input:sources-unreadable", sources, (e as Error).message, false));
  }

  let existingLines: string[] | null = null;
  if (existing !== undefined) {
    try {
      existingLines = readText(existing).split(/\r?\n/);
    } catch (e) {
      inputFailures.push(inputFailure("input:existing-unreadable", existing, (e as Error).message, false));
    }
  }

  // The verifier writes claims.json, so a missing or broken file is fixable.
  let claimList: Claim[] = [];
  try {
    claimList = parseClaims(readText(claims));
  } catch (e) {
    inputFailures.push(inputFailure("input:claims-invalid", claims, (e as Error).message, true));
  }

  const draftOk = !inputFailures.some((f) => f.rule === "input:draft-unreadable");
  const rulesF = draftOk ? checkRules(parsed.body) : [];
  const haystack = [...sourceMap.values()].join("\n");
  const numbersF = draftOk ? checkNumbers(parsed.body, haystack) : [];
  const q = checkClaims(claimList, sourceMap);
  warnings.push(...q.warnings);
  const dup = draftOk ? checkDuplicate(parsed.title, existingLines) : checkDuplicate(null, null);

  const failures = [...inputFailures, ...rulesF, ...numbersF, ...q.failures, ...dup.failures];
  const { verdict, exitCode } = decideVerdict(failures, attempt);

  const result: GateResult = {
    verdict,
    exitCode,
    attempt,
    draft,
    title: parsed.title,
    checks: {
      input: { status: status(inputFailures), failures: inputFailures },
      rules: { status: status(rulesF), failures: rulesF },
      numbers: { status: status(numbersF), failures: numbersF },
      quotes: { status: status(q.failures), failures: q.failures },
      duplicate: { status: dup.status, message: dup.message, match: dup.match, score: dup.score, failures: dup.failures },
    },
    failures,
    warnings,
    reminder: REMINDER,
  };

  return { exitCode, stdout: values.json ? `${JSON.stringify(result, null, 2)}\n` : formatReport(result), stderr: "" };
}

function section(lines: string[], title: string, failures: Failure[], passNote: string): void {
  lines.push("", failures.length === 0 ? `${title}: PASS${passNote}` : `${title}: FAIL (${failures.length})`);
  for (const f of failures) {
    lines.push(`  - [${f.rule}] ${f.text}`, `      ${f.detail}`);
  }
}

export function formatReport(r: GateResult): string {
  const lines: string[] = [`INature blog gate | draft: ${r.draft} | attempt ${r.attempt}`, `Title: ${r.title ?? "(none found)"}`];
  if (r.checks.input.failures.length > 0) section(lines, "Input", r.checks.input.failures, "");
  section(lines, "1. Rules", r.checks.rules.failures, "");
  section(lines, "2. Numbers", r.checks.numbers.failures, "");
  section(lines, "3. Quotes", r.checks.quotes.failures, "");
  const d = r.checks.duplicate;
  if (d.status === "not-run") lines.push("", `4. Duplicate topic: ${d.message}`);
  else section(lines, "4. Duplicate topic", d.failures, ` (${d.message})`);
  if (r.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const w of r.warnings) lines.push(`  - ${w}`);
  }
  const next =
    r.verdict === "PASS"
      ? "goes forward as a hidden draft"
      : r.verdict === "FAIL"
        ? "fix and rerun with --attempt 2"
        : "send to a human; do not publish";
  lines.push("", `VERDICT: ${r.verdict} (exit ${r.exitCode}) - ${next}`, "", r.reminder, "");
  return lines.join("\n");
}

function main(): void {
  const out = runGate(process.argv.slice(2));
  if (out.stdout) process.stdout.write(out.stdout);
  if (out.stderr) process.stderr.write(out.stderr);
  process.exitCode = out.exitCode;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
