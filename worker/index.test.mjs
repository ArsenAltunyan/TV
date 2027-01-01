import test from "node:test";
import assert from "node:assert/strict";
import worker from "./index.mjs";

const videoId = "P_o7oCMUXiM";
const origin = "https://arsenaltunyan.github.io";
const endpoint = `https://tv-translate-api.example.workers.dev/translate?id=${videoId}`;
const env = { TV_DISPATCH_TOKEN: "test-token" };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

test("Cloudflare timer dispatches a check with automatic translation enabled", async () => {
  const original = globalThis.fetch;
  const dispatches = [];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("/runs?")) return json({ workflow_runs: [{ status: "completed" }] });
    assert(String(url).endsWith("/dispatches"));
    assert.equal(options.headers["User-Agent"], "tv-translate-gateway");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    dispatches.push(JSON.parse(options.body));
    return new Response(null, { status: 204 });
  };
  try {
    await worker.scheduled({}, env);
    assert.deepEqual(dispatches, [{ ref: "main", inputs: { auto_translate: true } }]);
  } finally { globalThis.fetch = original; }
});

test("Cloudflare timer does not accumulate jobs while a previous check is active", async () => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return json({ workflow_runs: [{ status: "queued" }] });
  };
  try {
    await worker.scheduled({}, env);
    assert.equal(requests, 1);
  } finally { globalThis.fetch = original; }
});

test("one click dispatches only the selected catalog video", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", authorization: options.headers?.Authorization, userAgent: options.headers?.["User-Agent"] });
    if (String(url).endsWith("videos.json")) return json({ videos: [{ id: videoId }], olderPages: 0 });
    if (String(url).includes("/audio/")) return new Response(null, { status: 404 });
    if (String(url).includes("/runs?")) return json({ workflow_runs: [] });
    if (String(url).endsWith("/dispatches")) return json({ workflow_run_id: 123 });
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const response = await worker.fetch(new Request(endpoint, {
      method: "POST", headers: { Origin: origin }
    }), env);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { state: "processing", run_id: 123 });
    assert.equal(calls.filter((call) => call.method === "POST").length, 1);
    assert.equal(calls.find((call) => call.url.includes("/runs?")).authorization, "Bearer test-token");
    assert.equal(calls.find((call) => call.method === "POST").authorization, "Bearer test-token");
    assert.equal(calls.find((call) => call.url.includes("/runs?")).userAgent, "tv-translate-gateway");
    assert.equal(calls.find((call) => call.method === "POST").userAgent, "tv-translate-gateway");
  } finally { globalThis.fetch = original; }
});

test("an active translation is reused instead of dispatching another paid run", async () => {
  const original = globalThis.fetch;
  let dispatches = 0;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith("videos.json")) return json({ videos: [{ id: videoId }], olderPages: 0 });
    if (String(url).includes("/audio/")) return new Response(null, { status: 404 });
    if (String(url).includes("/runs?")) return json({ workflow_runs: [{
      id: 456, display_title: `Translate ${videoId}`, status: "in_progress",
      created_at: new Date().toISOString()
    }] });
    if (options.method === "POST") dispatches++;
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const response = await worker.fetch(new Request(endpoint, {
      method: "POST", headers: { Origin: origin }
    }), env);
    assert.deepEqual(await response.json(), { state: "processing", run_id: 456 });
    assert.equal(dispatches, 0);
  } finally { globalThis.fetch = original; }
});

test("videos outside the published catalog cannot start translations", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => json({ videos: [], olderPages: 0 });
  try {
    const response = await worker.fetch(new Request(endpoint, {
      method: "POST", headers: { Origin: origin }
    }), env);
    assert.equal(response.status, 404);
  } finally { globalThis.fetch = original; }
});

test("a public request cannot exceed the daily translation cap", async () => {
  const original = globalThis.fetch;
  let dispatches = 0;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith("videos.json")) return json({ videos: [{ id: videoId }], olderPages: 0 });
    if (String(url).includes("/audio/")) return new Response(null, { status: 404 });
    if (String(url).includes("/runs?")) return json({ workflow_runs: Array.from({ length: 12 }, (_, i) => ({
      display_title: `Translate ${String(i).padStart(11, "x")}`,
      created_at: new Date().toISOString(), status: "completed", conclusion: "success"
    })) });
    if (options.method === "POST") dispatches++;
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const response = await worker.fetch(new Request(endpoint, {
      method: "POST", headers: { Origin: origin }
    }), env);
    assert.equal(response.status, 429);
    assert.equal(dispatches, 0);
  } finally { globalThis.fetch = original; }
});
