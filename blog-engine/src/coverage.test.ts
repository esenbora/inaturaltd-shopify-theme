import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ChatMessage } from "blog-automation";
import { parseCoverage, sourceCoverage } from "./coverage.js";
import type { ScrapedPost } from "./scraper.js";
import type { ArticleSummary } from "./shopify-adapter.js";

const ARTICLES: ArticleSummary[] = [
  { title: "Baby eczema and gut health: gentle support from inside", handle: "baby-eczema-and-gut-health-gentle-support-from-inside", published: true },
  { title: "Baby bath time routine (UK)", handle: "baby-bath-time-routine-uk", published: false },
];

const POST = {
  url: "https://example.test/blog/eczeem",
  title_tr: "Eczeem bij kindjes: De cruciale rol van binnenuit",
  html_tr: "<p>Eczeem begint vaak in de darmen.</p>",
} as ScrapedPost;

describe("parseCoverage", () => {
  test("a handle on the blog is covered, whatever its case", () => {
    const got = parseCoverage({ covered_by: "Baby-Eczema-And-Gut-Health-Gentle-Support-From-Inside", reason: "same topic" }, ARTICLES);
    assert.deepEqual(got, { coveredBy: "baby-eczema-and-gut-health-gentle-support-from-inside", reason: "same topic", seeds: [] });
  });

  test("search seeds are kept lowercased, once each, at most three, brand-rule-clean", () => {
    const got = parseCoverage(
      {
        covered_by: null,
        search_seeds: ["  Baby Eczema Cream ", "baby eczema cream", 42, "", "best eczema cream", "organic baby cream", "eczema in babies", "dry skin baby", "itchy skin baby"],
      },
      ARTICLES,
    );
    assert.deepEqual(got.seeds, ["baby eczema cream", "eczema in babies", "dry skin baby"]);
  });

  test("missing or malformed search seeds mean none, whatever the coverage", () => {
    for (const search_seeds of [undefined, null, "baby eczema", { a: 1 }]) {
      assert.deepEqual(parseCoverage({ covered_by: null, search_seeds }, ARTICLES).seeds, [], JSON.stringify(search_seeds));
    }
    // A covered post keeps its seeds too; run.ts never spends them on a skipped post.
    assert.deepEqual(parseCoverage({ covered_by: "baby-bath-time-routine-uk", search_seeds: ["baby bath"] }, ARTICLES).seeds, ["baby bath"]);
  });

  test("a path or URL is read by its last segment", () => {
    for (const named of ["/blogs/news/baby-bath-time-routine-uk", "https://inatureltd.co.uk/blogs/news/baby-bath-time-routine-uk/?x=1"]) {
      assert.equal(parseCoverage({ covered_by: named }, ARTICLES).coveredBy, "baby-bath-time-routine-uk", named);
    }
  });

  test("null, the string null, junk or a missing field mean not covered", () => {
    for (const data of [{ covered_by: null }, { covered_by: "null" }, "nonsense", null, {}]) {
      assert.equal(parseCoverage(data, ARTICLES).coveredBy, null, JSON.stringify(data));
    }
  });

  test("a handle the blog does not have is not trusted", () => {
    const got = parseCoverage({ covered_by: "made-up-article", reason: "x" }, ARTICLES);
    assert.equal(got.coveredBy, null);
    assert.match(got.reason, /not on the blog/);
  });
});

describe("sourceCoverage", () => {
  test("the model sees the source and every article, hidden drafts included", async () => {
    let seen: ChatMessage[] = [];
    const llm = {
      async chatJSON<T>(messages: ChatMessage[]): Promise<{ data: T }> {
        seen = messages;
        return { data: { covered_by: "baby-bath-time-routine-uk", reason: "r" } as T };
      },
    };
    const got = await sourceCoverage(llm, POST, ARTICLES);
    assert.equal(got.coveredBy, "baby-bath-time-routine-uk");
    const user = seen.find((m) => m.role === "user")?.content ?? "";
    assert.match(user, /Eczeem bij kindjes/);
    assert.match(user, /Eczeem begint vaak/);
    assert.match(user, /baby-bath-time-routine-uk: Baby bath time routine/);
    const system = seen.find((m) => m.role === "system")?.content ?? "";
    assert.match(system, /"search_seeds"/);
  });

  test("an empty blog costs no model call", async () => {
    const llm = {
      async chatJSON<T>(): Promise<{ data: T }> {
        throw new Error("should not be called");
      },
    };
    assert.deepEqual(await sourceCoverage(llm, POST, []), { coveredBy: null, reason: "the blog has no articles yet", seeds: [] });
  });
});
