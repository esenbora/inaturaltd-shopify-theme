import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, test } from "node:test";
import type { BlogPostContent, ChatMessage } from "blog-automation";
import { BRAND_FILE, SOURCE_FILE, brandFile, writeWithGate, type JsonLlm } from "./gated-write.js";
import { BRAND_FACTS } from "./prompt.js";
import { NEEDS_REVIEW_TAG, articleTags } from "./shopify-adapter.js";

// The source articles are Dutch, so the fixture is too: quotes stay in Dutch.
const SOURCE_HTML = `<h1>Wintervoeding voor de babyhuid</h1>
<p>De huid van baby's is dunner dan die van volwassenen en verliest sneller vocht.</p>
<p>Een kamertemperatuur tussen 18 en 20 °C is meestal prettig voor een baby.</p>`;

const CLEAN_CONTENT = `<h2>Why winter is hard on baby skin</h2>
<p>A baby's skin is thinner than an adult's and loses moisture faster, so cold air and central heating dry it out quickly.</p>
<p>Keep the nursery at around 18 to 20°C.</p>
<p>Try any new product on a small area of skin first. If symptoms persist, speak to your GP or health visitor.</p>
<h2>Shop with us</h2>
<p>INature is a family business founded in December 2023 in Bristol, and offers free UK shipping on orders of £25 or more.</p>`;

const CLEAN_CLAIMS = {
  claims: [
    {
      claim: "A baby's skin is thinner than an adult's and loses moisture faster",
      source: SOURCE_FILE,
      quote: "De huid van baby's is dunner dan die van volwassenen en verliest sneller vocht",
    },
    {
      claim: "Keep the nursery at around 18 to 20°C",
      source: SOURCE_FILE,
      quote: "Een kamertemperatuur tussen 18 en 20 °C is meestal prettig",
    },
    {
      claim: "INature is a family business founded in December 2023 in Bristol",
      source: BRAND_FILE,
      quote: "INature is a family business founded in December 2023 in Bristol",
    },
    {
      claim: "free UK shipping on orders of £25 or more",
      source: BRAND_FILE,
      quote: "free UK shipping on orders of £25 or more",
    },
  ],
};

function draft(content: string, title = "Winter skin care for babies"): BlogPostContent {
  return {
    title,
    slug: "winter-skin-care-for-babies",
    excerpt: "How to keep a baby's skin comfortable through a UK winter.",
    content,
    meta_title: title,
    meta_description: "How to keep a baby's skin comfortable through a UK winter.",
    tags: ["baby care", "winter skin"],
  };
}

/** Hands out canned drafts and claim lists in order and records what it was asked. */
function fakes(drafts: BlogPostContent[], claims: unknown[]) {
  const topics: string[] = [];
  const prompts: ChatMessage[][] = [];
  const llm: JsonLlm = {
    async chatJSON<T>(messages: ChatMessage[]): Promise<{ data: T }> {
      prompts.push(messages);
      const next = claims[prompts.length - 1];
      if (next === undefined) throw new Error("fake llm: no more claim lists");
      return { data: next as T };
    },
  };
  const write = async (topicOverride: string): Promise<BlogPostContent> => {
    topics.push(topicOverride);
    const next = drafts[topics.length - 1];
    if (!next) throw new Error("fake writer: no more drafts");
    return next;
  };
  return { deps: { write, llm }, topics, prompts };
}

const EXISTING = ["How to choose a mineral sunscreen", "lip-balm-guide"];
const input = (sourceHtml = SOURCE_HTML, existing: string[] | null = EXISTING) => ({
  topicOverride: "Translate and adapt this source article.",
  sourceHtml,
  existing,
});

describe("writeWithGate", () => {
  test("a clean first draft passes without a rewrite", async () => {
    const f = fakes([draft(CLEAN_CONTENT)], [CLEAN_CLAIMS]);
    const r = await writeWithGate(f.deps, input());
    assert.equal(r.gate.verdict, "PASS", JSON.stringify(r.gate.failures));
    assert.equal(r.attempts, 1);
    assert.equal(f.topics.length, 1);
    assert.equal(f.prompts.length, 1);
  });

  test("the claim checker sees plain source text and the brand facts, not markup", async () => {
    const f = fakes([draft(CLEAN_CONTENT)], [CLEAN_CLAIMS]);
    await writeWithGate(f.deps, input());
    const user = f.prompts[0]?.find((m) => m.role === "user")?.content ?? "";
    assert.match(user, /=== source\.html ===/);
    assert.match(user, /=== brand\.md ===/);
    assert.match(user, /De huid van baby's is dunner/);
    assert.match(user, /£25 or more/);
    assert.doesNotMatch(user, /<p>|<h2>/);
  });

  test("a failing draft is rewritten once with the failures, and the rewrite can pass", async () => {
    const hyped = draft(CLEAN_CONTENT.replace("Keep the nursery", "The best thing to do is keep the nursery"));
    const f = fakes([hyped, draft(CLEAN_CONTENT)], [CLEAN_CLAIMS, CLEAN_CLAIMS]);
    const r = await writeWithGate(f.deps, input());
    assert.equal(r.attempts, 2);
    assert.equal(r.gate.verdict, "PASS", JSON.stringify(r.gate.failures));
    assert.equal(r.gate.attempt, 2);
    assert.equal(f.topics.length, 2);
    assert.ok(f.topics[1]?.startsWith(f.topics[0] ?? "\u0000"), "rewrite keeps the original brief");
    assert.match(f.topics[1] ?? "", /\[hype:best\]/);
  });

  test("two failing drafts go to a human", async () => {
    const hyped = draft(CLEAN_CONTENT.replace("Keep the nursery", "The best thing to do is keep the nursery"));
    const f = fakes([hyped, hyped], [CLEAN_CLAIMS, CLEAN_CLAIMS]);
    const r = await writeWithGate(f.deps, input());
    assert.equal(r.attempts, 2);
    assert.equal(r.gate.verdict, "HUMAN");
    assert.ok(r.gate.failures.some((x) => x.rule === "hype:best"));
  });

  test("a likely duplicate goes straight to a human, without spending a rewrite", async () => {
    const f = fakes([draft(CLEAN_CONTENT, "How to choose a mineral sunscreen")], [CLEAN_CLAIMS]);
    const r = await writeWithGate(f.deps, input());
    assert.equal(r.gate.verdict, "HUMAN");
    assert.equal(r.attempts, 1);
    assert.equal(f.topics.length, 1);
    assert.ok(r.gate.failures.some((x) => x.rule === "duplicate:likely-duplicate"));
  });

  test("a claim list the gate cannot read fails the draft instead of passing it", async () => {
    const f = fakes([draft(CLEAN_CONTENT), draft(CLEAN_CONTENT)], [{ nonsense: true }, CLEAN_CLAIMS]);
    const r = await writeWithGate(f.deps, input());
    assert.equal(r.attempts, 2);
    assert.match(f.topics[1] ?? "", /input:claims-invalid/);
    assert.equal(r.gate.verdict, "PASS", JSON.stringify(r.gate.failures));
  });

  test("an empty quote is not waved through", async () => {
    const unsupported = {
      claims: [...CLEAN_CLAIMS.claims, { claim: "Cold weather causes eczema", source: SOURCE_FILE, quote: "" }],
    };
    const f = fakes([draft(CLEAN_CONTENT), draft(CLEAN_CONTENT)], [unsupported, unsupported]);
    const r = await writeWithGate(f.deps, input());
    assert.equal(r.gate.verdict, "HUMAN");
    assert.ok(r.gate.failures.some((x) => x.rule === "quotes:empty-quote"));
  });

  test("an unquoted claim the extractor marks as general knowledge warns but passes", async () => {
    const background = {
      claims: [...CLEAN_CLAIMS.claims, { claim: "Soft, breathable fabrics help keep skin comfortable", source: SOURCE_FILE, quote: "", general: true }],
    };
    const f = fakes([draft(CLEAN_CONTENT)], [background]);
    const r = await writeWithGate(f.deps, input());
    assert.equal(r.gate.verdict, "PASS", JSON.stringify(r.gate.failures));
    assert.ok(r.gate.warnings.some((w) => /background claim/.test(w)));
  });

  test("the old £20 free-shipping line fails: the brand facts only back £25", async () => {
    const source = "<p>De huid van baby's is dunner dan die van volwassenen en verliest sneller vocht.</p>";
    const content = `<p>A baby's skin is thinner than an adult's and loses moisture faster.</p>
<p>Try any new product on a small area of skin first. If symptoms persist, speak to your GP or health visitor.</p>
<p>We offer free UK shipping on orders over £20.</p>`;
    const claims = {
      claims: [
        CLEAN_CLAIMS.claims[0],
        { claim: "free UK shipping over £20", source: BRAND_FILE, quote: "free UK shipping on orders of £25 or more" },
      ],
    };
    const f = fakes([draft(content), draft(content)], [claims, claims]);
    const r = await writeWithGate(f.deps, input(source));
    assert.equal(r.gate.verdict, "HUMAN");
    assert.ok(r.gate.failures.some((x) => x.rule === "numbers:number-not-in-sources" && x.detail.includes("20")));
    assert.ok(r.gate.failures.some((x) => x.rule === "promo:free-shipping-condition"));
  });

  test("no duplicate list means the duplicate check is reported as not run, not passed silently", async () => {
    const f = fakes([draft(CLEAN_CONTENT)], [CLEAN_CLAIMS]);
    const r = await writeWithGate(f.deps, input(SOURCE_HTML, null));
    assert.equal(r.gate.checks.duplicate.status, "not-run");
  });

  test("temp files are removed", async () => {
    const count = () => readdirSync(tmpdir()).filter((n) => n.startsWith("inature-gate-")).length;
    const before = count();
    const f = fakes([draft(CLEAN_CONTENT)], [CLEAN_CLAIMS]);
    await writeWithGate(f.deps, input());
    assert.equal(count(), before);
  });
});

describe("brand facts", () => {
  test("free shipping is £25, matching the store's automatic discount", () => {
    assert.match(BRAND_FACTS, /free UK shipping on orders of £25 or more/);
    assert.doesNotMatch(BRAND_FACTS, /£20/);
    assert.ok(brandFile().includes(BRAND_FACTS));
  });

  test("no em or en dashes in the brand facts the writer copies from", () => {
    assert.doesNotMatch(BRAND_FACTS, /[–—]/);
  });
});

describe("articleTags", () => {
  test("a gate-passed draft carries ai-assisted and no review tag", () => {
    assert.deepEqual(articleTags(["baby care", "needs-review"]), ["baby care", "ai-assisted"]);
  });

  test("a draft sent to a human carries the review tag last", () => {
    assert.deepEqual(articleTags(["baby care"], true), ["baby care", "ai-assisted", NEEDS_REVIEW_TAG]);
  });
});
