// Shared text helpers for the blog quality gate.

export type Check = "input" | "rules" | "numbers" | "quotes" | "duplicate" | "kit";

export interface Failure {
  check: Check;
  rule: string;
  /** The offending text (sentence, number context or quote). */
  text: string;
  detail: string;
  /** false = rewriting cannot fix it, so the verdict goes straight to a human. */
  fixable: boolean;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  pound: "£",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  deg: "°",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, ent: string) => {
    if (ent.startsWith("#")) {
      const hex = ent[1] === "x" || ent[1] === "X";
      const cp = parseInt(ent.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    return NAMED_ENTITIES[ent.toLowerCase()] ?? whole;
  });
}

export function htmlToText(html: string): string {
  let t = html
    .replace(/<head[\s\S]*?<\/head>/gi, " ")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const block = "p|div|h[1-6]|li|ul|ol|tr|table|blockquote|section|article|header|footer|figure|figcaption";
  t = t
    .replace(new RegExp(`</?(?:${block})\\b[^>]*>`, "gi"), "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  t = decodeEntities(t);
  return t
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0)
    .join("\n");
}

export function markdownToText(md: string): string {
  let t = md.replace(/\r\n?/g, "\n").replace(/```[\s\S]*?```/g, "\n");
  // Bare autolinks stay visible so the URL rule can see them.
  t = t.replace(/<(https?:\/\/[^>\s]+)>/gi, " $1 ");
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1"); // images: keep alt
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"); // links: keep text, drop href
  t = t.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1");
  t = t.replace(/^ {0,3}\[[^\]]+\]:[ \t]*\S+.*$/gm, "");
  t = t.replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, "");
  t = t.replace(/^ {0,3}#{1,6}[ \t]+/gm, "");
  t = t.replace(/^[ \t]*>[ \t]?/gm, "");
  t = t.replace(/^[ \t]*[-*+][ \t]+/gm, "");
  t = t.replace(/^[ \t]*\d+[.)][ \t]+/gm, ""); // ordered-list markers are not numbers
  t = t.replace(/[*`]+/g, "");
  return htmlToText(t);
}

export interface ParsedDraft {
  title: string | null;
  /** Plain body text, one paragraph or heading per line. URLs/hrefs removed. */
  body: string;
}

export function parseDraft(raw: string, fileName: string): ParsedDraft {
  const isHtml = /\.html?$/i.test(fileName);
  if (isHtml) {
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(raw);
    const title = h1?.[1] ? htmlToText(h1[1]).replace(/\n/g, " ").trim() : "";
    return { title: title || null, body: htmlToText(raw) };
  }
  let md = raw.replace(/\r\n?/g, "\n");
  let headerTitle: string | null = null;
  // Optional delivery header (BAŞLIK: ... / META AÇIKLAMA: ...) above a `---` line.
  if (/^\s*(BAŞLIK|BASLIK|TITLE)\s*:/i.test(md)) {
    const sep = /^[ \t]*---[ \t]*$/m.exec(md);
    if (sep) {
      const header = md.slice(0, sep.index);
      const m = /^\s*(?:BAŞLIK|BASLIK|TITLE)\s*:\s*(.+)$/im.exec(header);
      headerTitle = m?.[1]?.trim() ?? null;
      md = md.slice(sep.index + sep[0].length);
    }
  }
  const h1 = /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(md);
  const title = h1?.[1] ? markdownToText(h1[1]).replace(/\n/g, " ").trim() : headerTitle;
  return { title: title && title.length > 0 ? title : null, body: markdownToText(md) };
}

/** Source files: HTML stripped, markdown unwrapped lightly (numbers kept), .txt as is. */
export function plainSource(raw: string, fileName: string): string {
  if (/\.html?$/i.test(fileName)) return htmlToText(raw);
  if (/\.md$/i.test(fileName)) {
    return raw
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*`]+/g, "");
  }
  return raw;
}

/** Whitespace, curly vs straight quotes, dashes and case are ignored when matching. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‚‛′´]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/­/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

export function splitSentences(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split("\n")) {
    for (const part of line.split(/(?<=[.!?])\s+/)) {
      const s = part.trim();
      if (s.length > 0) out.push(s);
    }
  }
  return out;
}

export function clip(s: string, max = 220): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
