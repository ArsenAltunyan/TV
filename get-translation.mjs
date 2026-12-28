// Gets the Russian voice-over for one YouTube video, only through the VOT proxy.
// Usage: node get-translation.mjs <videoId> [sourceLang]
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const WORKER = process.env.VOT_WORKER || "vot-worker.kload.workers.dev";
const YANDEX_AUDIO = "https://vtrans.s3-private.mds.yandex.net/tts/prod/";
const PROXY_AUDIO = `https://${WORKER}/video-translation/audio-proxy/`;

const root = path.dirname(fileURLToPath(import.meta.url));
const [videoId, lang = "en"] = process.argv.slice(2);
if (!/^[\w-]{11}$/.test(videoId || "")) {
  console.error("Usage: node get-translation.mjs <videoId> [sourceLang]");
  process.exit(1);
}

const cli = path.join(root, "node_modules/vot-cli/dist/index.js");
const { stdout } = await promisify(execFile)(process.execPath, [
  cli, "--json", "--preview",
  `--worker-host=${WORKER}`, `--lang=${lang}`, "--reslang=ru",
  `https://www.youtube.com/watch?v=${videoId}`
], {
  timeout: 25 * 60_000,
  // vot-cli looks for yt-dlp on PATH; it sends the audio when Yandex asks for it.
  env: { ...process.env, PATH: path.join(root, "tools") + path.delimiter + process.env.PATH }
}).catch((err) => {
  throw new Error(`vot-cli failed: ${err.stderr || err.message}`);
});

const { url } = JSON.parse(stdout).results[0];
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
