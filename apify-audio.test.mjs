import assert from "node:assert/strict";
import test from "node:test";
import { downloadApifyAudio } from "./apify-audio.mjs";

test("streams Apify audio to VOT without fetching from YouTube", async () => {
  const calls = [];
  const replies = [
    { data: { id: "run-1", status: "READY" } },
    { data: { status: "SUCCEEDED" } },
    [{ status: "delivered", downloadUrl: "https://api.apify.com/v2/key-value-stores/store/records/audio" }]
  ];
  const fetcher = async (url, options) => {
    calls.push({ url: String(url), options });
    return replies.length
      ? Response.json(replies.shift())
      : new Response(Uint8Array.from([1, 2, 3]));
  };
  const chunks = [];
  for await (const chunk of downloadApifyAudio("https://youtu.be/abcdefghijk", "test-token", fetcher)) chunks.push(chunk);

  assert.deepEqual(Buffer.concat(chunks), Buffer.from([1, 2, 3]));
  assert.equal(calls.length, 4);
  assert.ok(calls.every(({ url }) => new URL(url).hostname === "api.apify.com"));
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    urls: ["https://youtu.be/abcdefghijk"], format: "m4a", includeThumbnail: false
  });
  assert.equal(calls[3].options.headers.Authorization, "Bearer test-token");
});

test("requires a token before starting a billed actor", async () => {
  await assert.rejects(async () => {
    for await (const chunk of downloadApifyAudio("https://youtu.be/abcdefghijk", "", () => {
      throw new Error("unexpected fetch");
    })) void chunk;
  }, /APIFY_TOKEN/);
});

test("reports an Apify delivery failure", async () => {
  const replies = [
    { data: { id: "run-1", status: "SUCCEEDED" } },
    [{ status: "failed", errorCode: "BOT_CHECK" }]
  ];
  await assert.rejects(async () => {
    for await (const chunk of downloadApifyAudio("https://youtu.be/abcdefghijk", "test-token", async () => Response.json(replies.shift()))) void chunk;
  }, /BOT_CHECK/);
});
