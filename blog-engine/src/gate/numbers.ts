// Every number in the draft body must appear in at least one source file.

import { type Failure, clip, splitSentences } from "./text.js";

const NUMBER_RE = /(?<![\d.,])(\d+(?:,\d{3})*(?:\.\d+)?)(\s?%|\s?per ?cent\b)?/gi;
const URL_STRIP = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inSource(num: string, percent: boolean, haystack: string): boolean {
  const core = `(?<!\\d)(?<!\\d[.,])${escapeRe(num)}(?!\\d)(?![.,]\\d)`;
  const re = new RegExp(percent ? `${core}\\s?(?:%|per ?cent)` : core);
  return re.test(haystack);
}

/** haystack: all source files, normalised (lowercase, whitespace collapsed). */
export function checkNumbers(body: string, haystack: string): Failure[] {
  const out: Failure[] = [];
  for (const sentence of splitSentences(body.replace(URL_STRIP, " "))) {
    for (const m of sentence.matchAll(NUMBER_RE)) {
      const num = m[1];
      if (num === undefined) continue;
      const percent = m[2] !== undefined;
      const end = (m.index ?? 0) + m[0].length;
      // The one allowed brand figure: "50,000+".
      if (num === "50,000" && sentence[end] === "+") continue;
      if (!inSource(num, percent, haystack)) {
        out.push({
          check: "numbers",
          rule: percent ? "numbers:percent-not-in-sources" : "numbers:number-not-in-sources",
          text: clip(sentence),
          detail: `"${m[0].trim()}" appears in no source file`,
          fixable: true,
        });
      }
    }
  }
  return out;
}
