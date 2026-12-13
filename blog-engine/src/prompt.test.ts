import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildTopicOverride, sourceText } from "./prompt.js";

const PAGE = `<html><head><title>t</title><style>.a{color:red}</style></head><body>
<nav><a href="/">Home</a></nav><script>var tracking = "<li>not text</li>";</script>
<article><h1 class="x">Babymassage</h1><p>Intro <strong>tekst</strong>.</p>
<h2>Stap 1</h2><ul><li>Warme handen</li><li>Rustige kamer</li></ul><svg><path d="M0"/></svg></article></body></html>`;

describe("sourceText", () => {
  test("keeps the words, marks headings and list items, drops markup and scripts", () => {
    assert.equal(sourceText(PAGE), "Home\n# Babymassage\nIntro tekst.\n## Stap 1\n- Warme handen\n- Rustige kamer");
  });

  test("the writer brief carries the text, not the raw page", () => {
    const brief = buildTopicOverride({ url: "https://example.nl/b", title_tr: "Babymassage", html_tr: PAGE } as Parameters<typeof buildTopicOverride>[0]);
    assert.ok(brief.includes("## Stap 1"));
    assert.ok(!brief.includes("<script"));
    assert.ok(!brief.includes("color:red"));
  });
});
