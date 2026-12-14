import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Failure } from "./gate/text.js";
import {
  applyProposal,
  articleView,
  editMessage,
  EDIT_SYSTEM_PROMPT,
  faqSection,
  lengthMisses,
  MAX_EDITS,
  newFailures,
  readProposal,
  type Proposal,
} from "./reedit-core.js";
import type { SeoBrief } from "./seo-brief.js";
import type { StoredArticle } from "./shopify-adapter.js";

const BODY = [
  "<p>Baby massage is a calm way to end the day.</p>",
  '<p><img src="https://cdn.example/x.jpg?width=1200" alt="Massage" loading="lazy"></p>',
  "<h2>How to start</h2>",
  "<p>Warm a little oil in your hands for 10 seconds.</p>",
  "<ul><li>Choose a warm room</li><li>Keep a towel close</li></ul>",
  "<p>Try a small amount on a small area first and wait a day.</p>",
  '<div style="display:flex"><p style="margin:0">Baby Massage Oil</p><a href="/products/oil">Shop</a></div>',
  '<p>Read our <a href="/blogs/news/sleep">sleep guide</a> next.</p>',
  "<h2>Frequently asked questions</h2>",
  "<h3>When can I start?</h3><p>Many parents start after a few weeks.</p>",
  "<h3>How long?</h3>\n<p>About 10 minutes is plenty.</p>",
  '<p>See our <a href="/collections/baby">baby range</a>.</p>',
].join("\n");

const BRIEF: SeoBrief = { seed: { keyword: "baby massage", volume: 1900, difficulty: 12, intent: null }, related: [], questions: ["How do you massage a baby?"], ranking: [], cost: 0.01 };

function article(body = BODY): StoredArticle {
  return {
    id: "1",
    title: "Baby Massage: A Calm Step-by-Step Guide for New Parents",
    handle: "baby-massage-step-by-step-guide",
    published: false,
    bodyHtml: body,
    summaryHtml: "<p>A calm routine.</p>",
    tags: ["baby", "guide"],
    metaTitle: "Baby Massage Step-by-Step Guide | INature UK",
    metaDescription: "How to give a calm baby massage at home.",
  };
}

function proposal(over: Partial<Proposal> = {}): Proposal {
  return {
    primary_keyword: "baby massage",
    title: "Baby Massage at Home: A Gentle Guide for New UK Parents",
    meta_title: "Baby Massage at Home: A Gentle Guide",
    meta_description: "Learn a calm baby massage routine at home: warm the room, pick a gentle oil, follow simple strokes and know when to stop. For new UK parents.",
    handle: "baby-massage-at-home-guide",
    edits: [],
    faq: [],
    ...over,
  };
}

describe("articleView", () => {
  const view = articleView(BODY);
  const text = (id: string) => view.blocks.find((b) => b.id === id)?.text;

  test("numbers plain blocks and locks images, product box, links and safety lines", () => {
    assert.deepEqual(
      view.blocks.map((b) => b.text),
      [
        "Baby massage is a calm way to end the day.",
        "How to start",
        "Warm a little oil in your hands for 10 seconds.",
        "Choose a warm room",
        "Keep a towel close",
      ]
    );
    assert.equal(text("B2"), "How to start");
    assert.match(view.text, /\[locked\] p: Try a small amount/);
    assert.match(view.text, /\[locked\] p: Baby Massage Oil/);
    assert.match(view.text, /\[locked\] p: Read our sleep guide next\./);
    assert.match(view.text, /\[locked\] h2: Frequently asked questions/);
    assert.doesNotMatch(view.text, /img|x\.jpg/);
  });

  test("leaves the FAQ pairs out of the blocks but keeps the closing paragraph", () => {
    assert.doesNotMatch(view.text, /When can I start/);
    assert.match(view.text, /\[locked\] p: See our baby range\./);
    assert.deepEqual(view.faq?.pairs, [
      { question: "When can I start?", answer: "Many parents start after a few weeks." },
      { question: "How long?", answer: "About 10 minutes is plenty." },
    ]);
  });

  test("no FAQ heading means no FAQ section", () => {
    assert.equal(faqSection("<h2>Intro</h2><h3>Q</h3><p>A</p>"), null);
  });
});

describe("applyProposal", () => {
  const view = articleView(BODY);

  test("a dropped or reworded safety FAQ pair comes back word for word", () => {
    const body = BODY.replace(
      "<h3>How long?</h3>",
      "<h3>Is it suitable for sensitive skin?</h3>\n<p>It contains soy-derived ingredients. Patch test first.</p>\n<h3>How long?</h3>"
    );
    const v = articleView(body);
    const own = (n: number) => Array.from({ length: n }, (_, i) => ({ question: `Q${i}?`, answer: `A${i}.` }));
    const r = applyProposal(article(body), v, proposal({ faq: own(5) }), new Set());
    const pairs = faqSection(r.bodyHtml)?.pairs ?? [];
    assert.equal(pairs.length, 5);
    assert.deepEqual(pairs.at(-1), {
      question: "Is it suitable for sensitive skin?",
      answer: "It contains soy-derived ingredients. Patch test first.",
    });
    assert.ok(r.skipped.some((s) => /kept 1 locked pair/.test(s)));
    assert.match(editMessage(article(body), v, BRIEF, []), /\[locked\] Q: Is it suitable for sensitive skin\?/);

    const reworded = own(2).concat({ question: "Is it suitable for sensitive skin?", answer: "It has soy." });
    const again = faqSection(applyProposal(article(body), v, proposal({ faq: reworded }), new Set()).bodyHtml)?.pairs ?? [];
    assert.deepEqual(again.map((q) => q.answer), ["A0.", "A1.", "It contains soy-derived ingredients. Patch test first."]);
  });

  test("a kept safety pair and pairs without allergens pass through untouched", () => {
    const r = applyProposal(article(), view, proposal({ faq: [{ question: "Q?", answer: "Ten minutes." }] }), new Set());
    assert.deepEqual(faqSection(r.bodyHtml)?.pairs, [{ question: "Q?", answer: "Ten minutes." }]);
    assert.ok(!r.skipped.some((s) => /locked pair/.test(s)));
  });

  test("rewrites only the chosen blocks, escapes text and replaces the FAQ pairs", () => {
    const r = applyProposal(
      article(),
      view,
      proposal({
        edits: [
          { block: "B2", text: "How to start a baby massage" },
          { block: "B4", text: "Choose a warm room & dim lights" },
        ],
        faq: [
          { question: "When can I start baby massage?", answer: "Many parents start after a few weeks." },
          { question: "Is oil suitable?", answer: "Use a little <warm> oil." },
          { question: "", answer: "dropped" },
        ],
      }),
      new Set()
    );
    assert.match(r.bodyHtml, /<h2>How to start a baby massage<\/h2>/);
    assert.match(r.bodyHtml, /<li>Choose a warm room &amp; dim lights<\/li><li>Keep a towel close<\/li>/);
    assert.match(r.bodyHtml, /<h3>Is oil suitable\?<\/h3>\n<p>Use a little &lt;warm&gt; oil\.<\/p>/);
    assert.doesNotMatch(r.bodyHtml, /How long\?|dropped/);
    // Everything outside the edits is byte for byte the same.
    for (const kept of [
      '<p><img src="https://cdn.example/x.jpg?width=1200" alt="Massage" loading="lazy"></p>',
      '<div style="display:flex"><p style="margin:0">Baby Massage Oil</p><a href="/products/oil">Shop</a></div>',
      "<p>Try a small amount on a small area first and wait a day.</p>",
      "<h2>Frequently asked questions</h2>",
      '<p>See our <a href="/collections/baby">baby range</a>.</p>',
      "<p>Warm a little oil in your hands for 10 seconds.</p>",
    ]) {
      assert.ok(r.bodyHtml.includes(kept), kept);
    }
    assert.ok(r.bodyHtml.indexOf("Is oil suitable?") < r.bodyHtml.indexOf("See our"));
    assert.deepEqual(r.applied.map((a) => a.block), ["B2", "B4"]);
    assert.deepEqual(r.skipped, []);
  });

  test("adds the brand to the meta title and normalises the handle", () => {
    const r = applyProposal(article(), view, proposal({ handle: "Baby Massage At Home Guide 2026" }), new Set());
    assert.equal(r.metaTitle, "Baby Massage at Home: A Gentle Guide | INature UK");
    assert.equal(r.title, "Baby Massage at Home: A Gentle Guide for New UK Parents");
    assert.doesNotMatch(r.handle, /[A-Z ]/);
  });

  test("refuses locked or unknown blocks, markup, duplicates and edits past the limit", () => {
    const many = Array.from({ length: MAX_EDITS + 2 }, (_, i) => ({ block: `B${(i % 5) + 1}`, text: `t${i}` }));
    const r = applyProposal(
      article(),
      view,
      proposal({ edits: [{ block: "B99", text: "x" }, { block: "B1", text: "<b>bold</b>" }, ...many] }),
      new Set()
    );
    assert.ok(r.skipped.some((s) => s.startsWith("B99")));
    assert.ok(r.skipped.some((s) => s.startsWith("B1: empty or contains markup")));
    assert.ok(r.skipped.some((s) => s.includes("edited twice")));
    assert.equal(r.applied.length, 5);
  });

  test("keeps the old handle when the new one belongs to another article", () => {
    const r = applyProposal(article(), view, proposal(), new Set(["baby-massage-at-home-guide"]));
    assert.equal(r.handle, "baby-massage-step-by-step-guide");
    assert.ok(r.skipped.some((s) => s.startsWith("handle:")));
  });

  test("a title or meta description outside the kit range keeps the stored one", () => {
    const r = applyProposal(article(), view, proposal({ title: "Baby Massage: A Short Guide", meta_description: "Too short." }), new Set());
    assert.equal(r.title, article().title);
    assert.equal(r.metaDescription, article().metaDescription);
    assert.ok(r.skipped.some((s) => s.startsWith("title:") && s.includes("27 characters")));
    assert.ok(r.skipped.some((s) => s.startsWith("meta_description: 10 characters")));
    assert.equal(r.handle, "baby-massage-at-home-guide");
  });

  test("lengthMisses flags only the fields that are set and off range", () => {
    assert.deepEqual(lengthMisses(proposal()), []);
    assert.deepEqual(lengthMisses(readProposal({})), []);
    const misses = lengthMisses(proposal({ title: "Baby Massage: A Short Guide", meta_description: "Too short." }));
    assert.deepEqual(
      misses.map((m) => [m.check, m.rule, m.fixable]),
      [
        ["kit", "kit:title-length", true],
        ["kit", "kit:meta-description-length", true],
      ]
    );
    assert.match(misses[0]?.detail ?? "", /27 characters; it must be 50 to 60/);
  });

  test("an empty proposal changes nothing but the brand suffix", () => {
    const r = applyProposal(article(), view, readProposal({}), new Set());
    assert.equal(r.bodyHtml, BODY);
    assert.equal(r.title, article().title);
    assert.equal(r.handle, article().handle);
    assert.equal(r.metaTitle, article().metaTitle);
    assert.equal(r.metaDescription, article().metaDescription);
  });
});

describe("readProposal", () => {
  test("reads model output defensively", () => {
    const p = readProposal({ title: "  T  ", edits: [{ block: "B1", text: 3 }, null, "x"], faq: "no" });
    assert.equal(p.title, "T");
    assert.deepEqual(p.edits, [{ block: "B1", text: "" }]);
    assert.deepEqual(p.faq, []);
    assert.equal(readProposal(null).handle, "");
  });
});

describe("newFailures", () => {
  const f = (rule: string, text: string): Failure => ({ check: "rules", rule, text, detail: "", fixable: true });

  test("ignores failures the stored draft already had, counting repeats", () => {
    const before = [f("hype:best", "The best oil."), f("claim:safe", "(whole draft)")];
    const after = [f("hype:best", "The  BEST oil."), f("hype:best", "The best oil."), f("claim:safe", "(whole draft)"), f("x", "y")];
    assert.deepEqual(
      newFailures(before, after).map((x) => x.rule),
      ["hype:best", "x"]
    );
  });
});

describe("prompts", () => {
  test("the system prompt carries the writer's compliance rules and the edit limit", () => {
    assert.match(EDIT_SYSTEM_PROMPT, /COMPLIANCE/);
    assert.match(EDIT_SYSTEM_PROMPT, new RegExp(`at most ${MAX_EDITS}`));
    assert.doesNotMatch(EDIT_SYSTEM_PROMPT, /^LINKS$/m);
  });

  test("the system prompt keeps UK hyphenation and natural word order", () => {
    assert.match(EDIT_SYSTEM_PROMPT, /sulphate-free/);
    assert.match(EDIT_SYSTEM_PROMPT, /never drop a hyphen/);
    assert.match(EDIT_SYSTEM_PROMPT, /Never write an ungrammatical string/);
  });

  test("the user message lists reserved phrases and the current FAQ", () => {
    const msg = editMessage(
      article(),
      articleView(BODY),
      BRIEF,
      ["natural baby oil"]
    );
    assert.match(msg, /reserved for other drafts \(never target them\): natural baby oil/);
    assert.match(msg, /meta_title: Baby Massage Step-by-Step Guide\n/);
    assert.match(msg, /Q: How long\?\nA: About 10 minutes is plenty\./);
    assert.match(msg, /How do you massage a baby\?/);
  });
});
