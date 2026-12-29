// Gets the Russian voice-over for one YouTube video. Source audio comes from Apify.
// Usage: node get-translation.mjs <videoId> [sourceLang]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProcessingContext, processUrl } from "./node_modules/vot-cli/dist/processor.js";
import { downloadApifyAudio } from "./apify-audio.mjs";

const WORKER = process.env.VOT_WORKER || "vot-worker.kload.workers.dev";
const YANDEX_AUDIO = "https://vtrans.s3-private.mds.yandex.net/tts/prod/";
const PROXY_AUDIO = `https://${WORKER}/video-translation/audio-proxy/`;

const root = path.dirname(fileURLToPath(import.meta.url));
const [videoId, lang = "en"] = process.argv.slice(2);
if (!/^[\w-]{11}$/.test(videoId || "")) {
  console.error("Usage: node get-translation.mjs <videoId> [sourceLang]");
  process.exit(1);
}
const apifyToken = process.env.APIFY_TOKEN;
if (!apifyToken) throw new Error("Set APIFY_TOKEN before requesting a translation");

const yandexToken = process.env.YANDEX_API_TOKEN;
const context = await createProcessingContext({
  "worker-host": WORKER, lang, reslang: "ru", preview: true,
  "lively-voice": true, "api-token": yandexToken
});
// vot-cli 2.2.0 still gates lively voices on authentication. VOT userscript
// 1.12.11 requests them for Russian output with an optional account token.
const translateVideo = context.client.translateVideo.bind(context.client);
context.client.translateVideo = (options) => translateVideo({
  ...options,
  extraOpts: { ...options.extraOpts, useLivelyVoice: options.responseLang === "ru" }
});
// vot-cli has no audio-source option. Its processing context lets us replace only
// the source stream while preserving its translation and upload protocol.
context.ytDlpSupported = true;
context.downloadAudio = (url) => downloadApifyAudio(url, apifyToken);
const result = await processUrl(`https://www.youtube.com/watch?v=${videoId}`, context);
if (result.status !== "success") throw new Error(`Translation failed: ${result.error}`);
const { url } = result;
// Never fall back to a direct download: that would expose this IP to Yandex.
if (!url?.startsWith(YANDEX_AUDIO)) {
  throw new Error(`Unexpected audio host, not downloading: ${url && new URL(url).host}`);
}

const res = await fetch(url.replace(YANDEX_AUDIO, PROXY_AUDIO));
if (!res.ok) throw new Error(`Proxy returned HTTP ${res.status}`);
const audio = Buffer.from(await res.arrayBuffer());
if (audio.length < 10_000) throw new Error(`Audio too small: ${audio.length} bytes`);

await mkdir(path.join(root, "docs/audio"), { recursive: true });
await writeFile(path.join(root, `docs/audio/${videoId}.mp3`), audio);
console.log(`OK ${videoId}: ${(audio.length / 1024 / 1024).toFixed(1)} MB, ${res.headers.get("content-type")}`);
