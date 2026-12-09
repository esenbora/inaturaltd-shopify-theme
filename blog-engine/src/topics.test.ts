import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { markProcessed, type ProcessedLedger } from "./scraper.js";
import {
  buildDemandBrief,
  demandPost,
  interleave,
  loadDemandTopics,
  pendingDemandTopics,
  topicKey,
  type DemandTopic,
} from "./topics.js";

const dir = mkdtempSync(path.join(tmpdir(), "topics-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function writeTopics(value: unknown): string {
  const file = path.join(dir, `t-${Math.abs(JSON.stringify(value).length)}-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

const TOPIC: DemandTopic = {
  id: "kids-lip-balm-winter",
  keyword: "lip balm for kids",
  title: "Lip balm for kids",
  angle: "Winter lips.",
  products: ["incia-kids-lip-balm-orange", "incia-kids-lip-balm-lemon"],
  evidence: "92 UK impressions at position 8.2",
};
const PRODUCTS = [
  { handle: "incia-kids-lip-balm-lemon", title: "Kids Lip Balm Lemon", descriptionHtml: "<p>Lemon scent.</p>" },
  { handle: "incia-kids-lip-balm-orange", title: "Kids Lip Balm Orange", descriptionHtml: "<p>Orange scent.</p>" },
];
const EMPTY: ProcessedLedger = { version: 1, posts: {} };

describe("demand topics", () => {
  test("the committed topics.json loads and every topic is well formed", () => {
    const topics = loadDemandTopics();
    assert.ok(topics.length > 0);
    for (const t of topics) assert.ok(t.products.every((h) => /^[a-z0-9-]+$/.test(h)), t.id);
  });

  test("invalid and duplicate entries are rejected with the field named", () => {
    assert.throws(() => loadDemandTopics(writeTopics([{ ...TOPIC, products: [] }])), /products/);
    assert.throws(() => loadDemandTopics(writeTopics([{ ...TOPIC, keyword: " " }])), /keyword/);
    assert.throws(() => loadDemandTopics(writeTopics([{ ...TOPIC, id: "Bad Id" }])), /id/);
    assert.throws(() => loadDemandTopics(writeTopics([TOPIC, TOPIC])), /duplicate/);
  });

  test("a written topic leaves the queue, others stay in file order", () => {
    const second = { ...TOPIC, id: "baby-laundry-liquid" };
    const ledger = markProcessed(EMPTY, demandPost(TOPIC, PRODUCTS), "123");
    assert.ok(ledger.posts[topicKey(TOPIC)]);
    assert.deepEqual(pendingDemandTopics([TOPIC, second], ledger).map((t) => t.id), ["baby-laundry-liquid"]);
    assert.deepEqual(pendingDemandTopics([TOPIC, second], EMPTY).map((t) => t.id), [TOPIC.id, "baby-laundry-liquid"]);
  });

  test("interleave alternates and fills from the longer queue", () => {
    assert.deepEqual(interleave(["t1", "t2"], ["s1", "s2"], 2), ["t1", "s1"]);
    assert.deepEqual(interleave(["t1", "t2", "t3"], ["s1"], 3), ["t1", "s1", "t2"]);
    assert.deepEqual(interleave([], ["s1", "s2"], 2), ["s1", "s2"]);
    assert.deepEqual(interleave(["t1"], [], 2), ["t1"]);
  });

  test("the source is the product data in topic order; a missing product fails loudly", () => {
    const post = demandPost(TOPIC, PRODUCTS);
    assert.equal(post.url, "topic:kids-lip-balm-winter");
    assert.ok(post.html_tr.indexOf("Orange scent") < post.html_tr.indexOf("Lemon scent"));
    assert.throws(() => demandPost(TOPIC, PRODUCTS.slice(0, 1)), /incia-kids-lip-balm-orange/);
  });

  test("the brief names the query and the exact product paths", () => {
    const brief = buildDemandBrief(TOPIC, demandPost(TOPIC, PRODUCTS));
    assert.ok(brief.includes('"lip balm for kids"'));
    assert.ok(brief.includes("/products/incia-kids-lip-balm-orange, /products/incia-kids-lip-balm-lemon"));
    assert.ok(brief.includes("Orange scent"));
  });
});
