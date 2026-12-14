import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import {
  briefText,
  dataForSeoCredentials,
  leadKeyword,
  mergeRelated,
  parseOverview,
  parseSerp,
  parseSuggestions,
  searchBlock,
  searchData,
  seoBrief,
  usableKeyword,
  type SeoBrief,
} from "./seo-brief.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const creds = { login: "user@example.com", password: "s3cret-pass" };

function ok(result: unknown, cost = 0.01): Response {
  return new Response(JSON.stringify({ status_code: 20000, cost, tasks: [{ status_code: 20000, result: [result] }] }), { status: 200 });
}

/** Answers by path and records each request. */
function stubFetch(byPath: Record<string, () => Response>): Array<{ url: string; auth: string; body: unknown }> {
  const calls: Array<{ url: string; auth: string; body: unknown }> = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, auth: String((init?.headers as Record<string, string>).Authorization), body: JSON.parse(String(init?.body)) });
    const path = Object.keys(byPath).find((p) => u.endsWith(p));
    if (!path) throw new Error(`unexpected ${u}`);
    return byPath[path]!();
  }) as typeof fetch;
  return calls;
}

const kw = (keyword: string, volume: number | null, difficulty: number | null = 20, intent = "informational") => ({
  keyword,
  keyword_info: { search_volume: volume },
  keyword_properties: { keyword_difficulty: difficulty },
  search_intent_info: { main_intent: intent },
});

const SUGGESTIONS = {
  seed_keyword_data: kw("baby oil", 9900, 35, "commercial"),
  items: [
    kw("baby oil", 9900),
    kw("best baby oil", 1000),
    kw("mustela baby oil", 500),
    kw("organic baby oil", 400),
    kw("is baby oil safe", 300),
    kw("baby oil for massage", 720),
    kw("baby oil for dry skin", 880),
    kw("baby oil uses", 0),
    kw("baby oil for hair", null),
  ],
};

const SERP = {
  items: [
    { type: "organic", title: "Baby oil guide", domain: "nhs.uk" },
    {
      type: "people_also_ask",
      items: [{ title: "Is baby oil good for newborns?" }, { title: "Can you use baby oil on a face?" }, { title: "Is baby oil good for newborns?" }],
    },
    { type: "organic", title: "", domain: "empty.example" },
    { type: "organic", title: "Oils for babies", domain: "example.co.uk" },
    { type: "organic", title: "Baby oil, redirected", domain: "google.com" },
  ],
};

describe("seo brief parsing", () => {
  test("related keywords drop the seed, zero volume, competitors and banned words, and sort by volume", () => {
    const { seed, related } = parseSuggestions("baby oil", [SUGGESTIONS]);
    assert.deepEqual(seed, { keyword: "baby oil", volume: 9900, difficulty: 35, intent: "commercial" });
    assert.deepEqual(
      related.map((k) => k.keyword),
      ["baby oil for dry skin", "baby oil for massage"],
    );
  });

  test("a reply with no seed data still names the seed", () => {
    const { seed, related } = parseSuggestions("baby oil", [{}]);
    assert.deepEqual(seed, { keyword: "baby oil", volume: 0, difficulty: null, intent: null });
    assert.deepEqual(related, []);
  });

  test("SERP gives deduplicated questions and titled organic results in order", () => {
    const { questions, ranking } = parseSerp([SERP]);
    assert.deepEqual(questions, ["Is baby oil good for newborns?", "Can you use baby oil on a face?"]);
    assert.deepEqual(ranking, [
      { title: "Baby oil guide", domain: "nhs.uk" },
      { title: "Oils for babies", domain: "example.co.uk" },
      // DataForSEO's google.com/goto redirect names no site, so no domain is shown.
      { title: "Baby oil, redirected", domain: "" },
    ]);
  });

  test("usableKeyword follows the field rules", () => {
    assert.equal(usableKeyword("baby massage oil"), true);
    assert.equal(usableKeyword("best baby oil"), false);
    assert.equal(usableKeyword("is baby oil safe for newborns"), false);
    assert.equal(usableKeyword("mustela stretch mark cream"), false);
  });
});

describe("seoBrief", () => {
  test("calls both endpoints for Google UK with Basic auth and sums the cost", async () => {
    const calls = stubFetch({
      "/dataforseo_labs/google/keyword_suggestions/live": () => ok(SUGGESTIONS, 0.0105),
      "/serp/google/organic/live/advanced": () => ok(SERP, 0.002),
    });
    const brief = await seoBrief(creds, ["  Baby Oil "]);
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.auth, `Basic ${Buffer.from("user@example.com:s3cret-pass").toString("base64")}`);
      const [task] = c.body as Array<Record<string, unknown>>;
      assert.equal(task?.keyword, "baby oil");
      assert.equal(task?.location_code, 2826);
      assert.equal(task?.language_code, "en");
    }
    assert.equal(brief.cost, 0.0125);
    assert.equal(brief.seed.volume, 9900);
    assert.equal(brief.questions.length, 2);
  });

  test("several seeds: one overview call picks the candidate with volume as the lead", async () => {
    const calls = stubFetch({
      "/dataforseo_labs/google/keyword_overview/live": () =>
        ok({ items: [kw("natural baby oil", null), kw("baby oil", 9900, 0, "transactional"), kw("baby oil uses", null)] }, 0.0102),
      "/dataforseo_labs/google/keyword_suggestions/live": () => ok(SUGGESTIONS, 0.0105),
      "/serp/google/organic/live/advanced": () => ok(SERP, 0.002),
    });
    const brief = await seoBrief(creds, ["natural baby oil", "Baby Oil", "baby oil uses", "baby oil"]);
    assert.equal(calls.length, 3);
    const [overview] = calls[0]?.body as Array<Record<string, unknown>>;
    assert.deepEqual(overview?.keywords, ["natural baby oil", "baby oil", "baby oil uses"]);
    for (const c of calls.slice(1)) assert.equal((c.body as Array<Record<string, unknown>>)[0]?.keyword, "baby oil");
    assert.equal(brief.seed.keyword, "baby oil");
    assert.equal(brief.cost, 0.0227);
  });

  test("no seed is an error before any call", async () => {
    const calls = stubFetch({});
    await assert.rejects(seoBrief(creds, [" ", ""]), /at least one seed/);
    assert.equal(calls.length, 0);
  });

  test("a failed task throws its message and never the credentials", async () => {
    stubFetch({
      "/dataforseo_labs/google/keyword_suggestions/live": () =>
        new Response(JSON.stringify({ status_code: 20000, cost: 0, tasks: [{ status_code: 40501, status_message: "Invalid Field" }] }), { status: 200 }),
      "/serp/google/organic/live/advanced": () => ok(SERP),
    });
    await assert.rejects(seoBrief(creds, ["baby oil"]), (err: Error) => {
      assert.match(err.message, /Invalid Field/);
      assert.doesNotMatch(err.message, /s3cret|user@example/);
      return true;
    });
  });

  test("an HTTP error throws with the status and never the credentials", async () => {
    stubFetch({
      "/dataforseo_labs/google/keyword_suggestions/live": () => new Response("Unauthorized", { status: 401 }),
      "/serp/google/organic/live/advanced": () => ok(SERP),
    });
    await assert.rejects(seoBrief(creds, ["baby oil"]), (err: Error) => {
      assert.match(err.message, /DataForSEO 401/);
      assert.doesNotMatch(err.message, /s3cret|user@example/);
      return true;
    });
  });
});

describe("lead and related", () => {
  const stat = (keyword: string, volume: number) => ({ keyword, volume, difficulty: null, intent: null });

  test("the lead is the usable candidate with the most searches", () => {
    const stats = [stat("baby massage", 0), stat("infant massage", 2900), stat("organic baby oil", 9000)];
    assert.equal(leadKeyword(["baby massage", "infant massage", "organic baby oil"], stats), "infant massage");
  });

  test("with no volume anywhere the first candidate leads", () => {
    assert.equal(leadKeyword(["baby massage", "baby massage oil"], [stat("baby massage", 0)]), "baby massage");
    assert.equal(leadKeyword(["natural baby oil"], []), "natural baby oil");
  });

  test("related merges candidates once, drops the lead, zero volume and banned words", () => {
    const related = mergeRelated(
      "baby oil",
      [stat("baby oil for dry skin", 880), stat("baby oil for massage", 720)],
      [stat("baby oil", 9900), stat("baby shampoo", 4400), stat("baby oil for massage", 720), stat("natural baby oil", 0), stat("safe baby oil", 500)]
    );
    assert.deepEqual(
      related.map((k) => k.keyword),
      ["baby shampoo", "baby oil for dry skin", "baby oil for massage"]
    );
  });

  test("parseOverview reads items and skips nameless ones", () => {
    assert.deepEqual(parseOverview([{ items: [kw("baby oil", 12100, 0, "transactional"), { keyword_info: {} }] }]), [
      { keyword: "baby oil", volume: 12100, difficulty: 0, intent: "transactional" },
    ]);
    assert.deepEqual(parseOverview([]), []);
  });
});

describe("credentials and brief text", () => {
  test("both variables are needed", () => {
    assert.equal(dataForSeoCredentials({ DATAFORSEO_LOGIN: "a" }), null);
    assert.equal(dataForSeoCredentials({ DATAFORSEO_LOGIN: " ", DATAFORSEO_PASSWORD: "b" }), null);
    assert.deepEqual(dataForSeoCredentials({ DATAFORSEO_LOGIN: "a", DATAFORSEO_PASSWORD: "b" }), { login: "a", password: "b" });
  });

  test("brief text lists volumes, questions and ranking titles", () => {
    const text = briefText({
      seed: { keyword: "baby oil", volume: 9900, difficulty: 35, intent: "commercial" },
      related: [{ keyword: "baby oil for massage", volume: 720, difficulty: null, intent: null }],
      questions: ["Is baby oil good for newborns?"],
      ranking: [],
      cost: 0,
    });
    assert.match(text, /^Seed keyword \(Google UK\): baby oil: 9900\/month, difficulty 35, commercial/);
    assert.match(text, /- baby oil for massage: 720\/month\n/);
    assert.match(text, /- Is baby oil good for newborns\?/);
    assert.match(text, /- none$/);
    const ranked = briefText({
      seed: { keyword: "baby oil", volume: 0, difficulty: null, intent: null },
      related: [],
      questions: [],
      ranking: [{ title: "Baby oil guide", domain: "nhs.uk" }, { title: "Baby oil, redirected", domain: "" }],
      cost: 0,
    });
    assert.match(ranked, /- Baby oil guide \(nhs\.uk\)\n- Baby oil, redirected$/);
  });
});

describe("search data for the daily writer", () => {
  const BRIEF: SeoBrief = {
    seed: { keyword: "stretch marks pregnancy", volume: 2400, difficulty: 30, intent: "informational" },
    related: [{ keyword: "stretch mark cream", volume: 1900, difficulty: 25, intent: "commercial" }],
    questions: ["Is it safe to use stretch mark cream when pregnant?"],
    ranking: [{ title: "Stretch marks in pregnancy", domain: "nhs.uk" }],
    cost: 0.0312,
  };

  test("the block names the primary keyword, the data and what the writer may not take from it", () => {
    const block = searchBlock(BRIEF);
    assert.match(block, /^SEARCH DATA \(DataForSEO, Google UK\)/);
    assert.match(block, /Primary keyword: "stretch marks pregnancy"/);
    assert.match(block, /stretch mark cream: 1900\/month/);
    assert.match(block, /Is it safe to use stretch mark cream/);
    assert.match(block, /nhs\.uk/);
    assert.match(block, /"safe" becomes "suitable"/);
    assert.match(block, /natural English/);
    assert.match(block, /never take a fact, number or claim from it/);
  });

  test("a brief comes back with the usable seeds only", async () => {
    let asked: readonly string[] = [];
    const got = await searchData(creds, ["best baby oil", "baby oil", "organic baby oil"], async (_c, seeds) => {
      asked = seeds;
      return BRIEF;
    });
    assert.deepEqual(asked, ["baby oil"]);
    assert.equal(got.brief, BRIEF);
  });

  test("no usable seed costs no call", async () => {
    for (const seeds of [[], ["best baby oil", "organic baby wash"]]) {
      const got = await searchData(creds, seeds, async () => {
        throw new Error("should not be called");
      });
      assert.deepEqual(got, { brief: null, reason: "no usable seed keyword" }, JSON.stringify(seeds));
    }
  });

  test("a DataForSEO failure is a reason, never a throw, and never shows the credentials", async () => {
    globalThis.fetch = (async () => new Response("Payment Required", { status: 402 })) as typeof fetch;
    const got = await searchData(creds, ["baby oil"]);
    assert.equal(got.brief, null);
    assert.match(got.reason ?? "", /DataForSEO 402/);
    assert.ok(!(got.reason ?? "").includes(creds.password) && !(got.reason ?? "").includes(creds.login));
    const thrown = await searchData(creds, ["baby oil"], async () => {
      throw "socket hang up";
    });
    assert.deepEqual(thrown, { brief: null, reason: "socket hang up" });
  });

  test("every DataForSEO call carries a timeout, so a hung connection cannot stall the run", async () => {
    let signal: AbortSignal | null | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal;
      return new Response("Payment Required", { status: 402 });
    }) as typeof fetch;
    await searchData(creds, ["baby oil"]);
    assert.ok(signal instanceof AbortSignal);
  });
});
