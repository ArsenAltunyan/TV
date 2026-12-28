// Supplies the source audio requested by VOT without downloading it from YouTube locally.
const API = "https://api.apify.com/v2";
const ACTOR = "t2solutions~youtube-mp3-downloader";
const FINISHED = new Set(["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"]);

async function apiJson(fetcher, token, path, options = {}) {
  const response = await fetcher(API + path, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...options.headers },
    signal: AbortSignal.timeout(75_000)
  });
  if (!response.ok) throw new Error(`Apify API returned HTTP ${response.status}`);
  return response.json();
}

export async function* downloadApifyAudio(videoUrl, token, fetcher = fetch) {
  if (!token) throw new Error("Set APIFY_TOKEN before requesting a translation");

  // M4A copies the source AAC stream and avoids a slow, billed MP3 conversion.
  const started = await apiJson(fetcher, token, `/actors/${ACTOR}/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [videoUrl], format: "m4a", includeThumbnail: false })
  });
  const runId = started.data?.id;
  if (!/^[\w-]+$/.test(runId || "")) throw new Error("Apify did not return a run ID");

  const deadline = Date.now() + 20 * 60_000;
  let run = started.data;
  while (!FINISHED.has(run.status) && Date.now() < deadline) {
    const result = await apiJson(fetcher, token, `/actor-runs/${runId}?waitForFinish=60`);
    run = result.data;
    if (!run?.status) throw new Error("Apify returned an invalid run status");
  }
  if (run.status !== "SUCCEEDED") throw new Error(`Apify run ${run.status || "timed out"}: ${run.statusMessage || "no audio"}`);

  const items = await apiJson(fetcher, token, `/actor-runs/${runId}/dataset/items?limit=1`);
  const item = items[0];
  if (item?.status !== "delivered" || !item.downloadUrl) {
    throw new Error(`Apify audio ${item?.status || "missing"}: ${item?.error || item?.errorCode || "no download URL"}`);
  }
  const url = new URL(item.downloadUrl);
  if (url.protocol !== "https:") throw new Error("Apify returned an insecure audio URL");
  const headers = url.hostname === "api.apify.com" ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetcher(url, { headers, signal: AbortSignal.timeout(10 * 60_000) });
  if (!response.ok || !response.body) throw new Error(`Apify audio download returned HTTP ${response.status}`);
  for await (const chunk of response.body) yield chunk;
}
