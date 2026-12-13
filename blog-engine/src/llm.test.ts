import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { PatientClient, REASONING_EFFORT } from "./llm.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function client(): PatientClient {
  return new PatientClient({ apiKey: "test-key", defaultModel: "test/model", fallbackModel: "", maxRetries: 2 });
}

function reply(content: string | null, finish = "stop", usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }) {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }], usage }), { status: 200 });
}

/** Answers each call with the next response and records the request bodies. */
function stubFetch(responses: Response[]): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const next = responses.shift();
    if (!next) throw new Error("no more stubbed responses");
    return next;
  }) as typeof fetch;
  return bodies;
}

describe("PatientClient.chat", () => {
  test("sends the reasoning effort and the default reply limit", async () => {
    const bodies = stubFetch([reply('{"ok":true}')]);
    const { data } = await client().chatJSON<{ ok: boolean }>([{ role: "user", content: "hi" }]);
    assert.deepEqual(data, { ok: true });
    assert.deepEqual(bodies[0]?.reasoning, { effort: REASONING_EFFORT });
    assert.equal(bodies[0]?.max_tokens, 8000);
    assert.deepEqual(bodies[0]?.response_format, { type: "json_object" });
  });

  test("a reply cut off at max_tokens fails instead of being patched, and its tokens are counted", async () => {
    stubFetch([reply('{"title":"x","content":"<p>cut', "length")]);
    const llm = client();
    await assert.rejects(llm.chatJSON([{ role: "user", content: "hi" }], { max_tokens: 12_000 }), /cut off at max_tokens \(12000\)/);
    assert.deepEqual(llm.takeUsage(), { prompt: 100, completion: 10 });
  });

  test("empty replies are retried and every billed reply is counted", async () => {
    const bodies = stubFetch([reply(null), reply(""), reply('{"ok":1}')]);
    const llm = client();
    await llm.chatJSON([{ role: "user", content: "hi" }]);
    assert.equal(bodies.length, 3);
    assert.deepEqual(llm.takeUsage(), { prompt: 300, completion: 30 });
    assert.deepEqual(llm.takeUsage(), { prompt: 0, completion: 0 });
  });

  test("a 400 is not retried; a 503 is", async () => {
    const bad = stubFetch([new Response("bad request", { status: 400 })]);
    await assert.rejects(client().chat([{ role: "user", content: "hi" }]), /OpenRouter 400: bad request/);
    assert.equal(bad.length, 1);
    const flaky = stubFetch([new Response("down", { status: 503 }), reply("fine")]);
    assert.equal((await client().chat([{ role: "user", content: "hi" }])).content, "fine");
    assert.equal(flaky.length, 2);
  });
});
