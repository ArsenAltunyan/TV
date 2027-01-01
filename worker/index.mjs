// Public, narrowly scoped gateway between the TV page and GitHub Actions.
// The GitHub token stays in a Cloudflare Worker secret.
const SITE = "https://arsenaltunyan.github.io/TV/";
const ORIGIN = "https://arsenaltunyan.github.io";
const API = "https://api.github.com/repos/ArsenAltunyan/TV";
const WORKFLOW = `${API}/actions/workflows/update.yml`;
const ID = /^[\w-]{11}$/;
const HOUR = 60 * 60 * 1000;
const DAILY_LIMIT = 12;

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Cache-Control": "no-store"
    }
  });
}

async function github(path, env, options = {}) {
  if (!env.TV_DISPATCH_TOKEN)
    throw new Error("GitHub dispatch token is not configured");
  const response = await fetch(path, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "tv-translate-gateway",
      Authorization: `Bearer ${env.TV_DISPATCH_TOKEN}`,
      "X-GitHub-Api-Version": "2026-03-10",
      ...options.headers
    }
  });
  if (!response.ok) {
    const body = await response.text();
    let message = "";
    try {
      const details = JSON.parse(body);
      if (typeof details.message === "string") message = details.message;
    } catch {
      message = body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    }
    message = message ? `: ${message.slice(0, 200)}` : "";
    throw new Error(`GitHub API returned HTTP ${response.status}${message}`);
  }
  return response.status === 204 ? null : response.json();
}

async function catalogContains(id) {
  const response = await fetch(`${SITE}videos.json`, { cache: "no-store" });
  if (!response.ok) throw new Error("Published catalog is unavailable");
  const list = await response.json();
  if (list.videos?.some((v) => v.id === id)) return true;
  const count = Math.min(Number(list.olderPages) || 0, 20);
  for (let n = 1; n <= count; n++) {
    const page = await fetch(`${SITE}archive/${n}.json`, { cache: "no-store" });
    if (!page.ok) continue;
    if ((await page.json()).some((v) => v.id === id)) return true;
  }
  return false;
}

async function audioReady(id) {
  const response = await fetch(`${SITE}audio/${id}.mp3?v=${Math.floor(Date.now() / 30000)}`,
    { method: "HEAD", cache: "no-store" });
  return response.ok;
}

async function workflowRuns(env) {
  const runs = await github(`${WORKFLOW}/runs?event=workflow_dispatch&per_page=100`, env);
  return runs.workflow_runs || [];
}

function state(id, runs) {
  const run = runs.find((item) => item.display_title === `Translate ${id}`);
  if (!run) return { state: "missing" };
  const age = Date.now() - Date.parse(run.created_at);
  if (run.status !== "completed") return { state: "processing", run_id: run.id };
  if (run.conclusion === "success" && age < 15 * 60 * 1000)
    return { state: "processing", run_id: run.id };
  if (age < HOUR)
    return { state: "failed", message: "Перевод не получился. Повторите позже.", run_id: run.id };
  return { state: "missing" };
}

export default {
  async scheduled(_event, env) {
    // Dispatch events start promptly even when GitHub's own cron is delayed.
    const recent = await github(`${WORKFLOW}/runs?per_page=20`, env);
    if ((recent.workflow_runs || []).some((run) => run.status !== "completed")) {
      console.log("Catalog update already queued or running");
      return;
    }
    await github(`${WORKFLOW}/dispatches`, env, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs: { auto_translate: true } })
    });
    console.log("Automatic catalog and translation check dispatched");
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return json({});
    if (!ID.test(url.searchParams.get("id") || "")) return json({ error: "Invalid video ID" }, 400);
    const id = url.searchParams.get("id");
    if (request.method !== "GET" && request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (request.method === "POST" && request.headers.get("Origin") !== ORIGIN)
      return json({ error: "Origin not allowed" }, 403);
    try {
      if (!await catalogContains(id)) return json({ error: "Video is not in the catalog" }, 404);
      if (await audioReady(id))
        return json({ state: "ready", audio_url: `${SITE}audio/${id}.mp3` });
      const runs = await workflowRuns(env);
      const current = state(id, runs);
      if (request.method === "GET" || current.state !== "missing") return json(current);
      const today = Date.now() - 24 * HOUR;
      if (runs.filter((run) => run.display_title?.startsWith("Translate ") &&
          Date.parse(run.created_at) >= today).length >= DAILY_LIMIT)
        return json({ error: "Дневной лимит переводов достигнут. Попробуйте завтра." }, 429);
      const dispatched = await github(`${WORKFLOW}/dispatches`, env, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref: "main", inputs: { video_id: id } })
      });
      return json({ state: "processing", run_id: dispatched?.workflow_run_id || null }, 202);
    } catch (err) {
      return json({ error: err.message }, 502);
    }
  }
};
