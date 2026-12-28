// Refreshes the TV catalog and translated audio. GitHub Actions runs this daily.
// --seed uses the local catalog and audio without making external requests.
// --no-publish updates docs/ without pushing the site cache branch.
import { execFile, execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const CHANNELS = [
  { id: "UCcLYOTz3ct6_lk9iLToxxAw", name: "Mat Armstrong" },
  { id: "UC2FZQeaJkpnO6IMkQglvPsg", name: "Mat Armstrong MK2" }
];
const FRONT_PER_CHANNEL = 4;
const MAX_PER_CHANNEL = 6; // 4 new and up to 2 older videos from each channel
const MAX_SITE_BYTES = 850_000_000; // leave space under GitHub Pages' 1 GB limit
const MAX_AUDIO_BYTES = 95_000_000; // GitHub rejects files over 100 MB
const SITE_BRANCH = "site";

const root = path.dirname(fileURLToPath(import.meta.url));
const docs = path.join(root, "docs");
const audioDir = path.join(docs, "audio");
const archiveDir = path.join(docs, "archive");
const listFile = path.join(docs, "videos.json");
const lock = path.join(root, ".update-lock");
const run = promisify(execFile);
const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), ...a);
const sortNewest = (a, b) => b.published.localeCompare(a.published);

const unescapeXml = (s) => s.replace(/&(lt|gt|quot|apos|#39|amp);/g, (_, e) =>
  ({ lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", amp: "&" })[e]);

async function newest(channel) {
  const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel.id}`,
    { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`feed of ${channel.name}: HTTP ${res.status}`);
  return (await res.text()).split("<entry>").slice(1).map((entry) => {
    const id = /<yt:videoId>([\w-]{11})</.exec(entry)?.[1];
    const title = /<title>([^<]*)</.exec(entry)?.[1];
    const published = /<published>([^<]*)</.exec(entry)?.[1];
    return id && title && published ? { id, title: unescapeXml(title), published, channel: channel.name } : null;
  }).filter(Boolean);
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (err) { if (err.code === "ENOENT") return null; throw err; }
}

async function previous() {
  const list = await readJson(listFile);
  const result = Array.isArray(list) ? list : list?.videos || [];
  for (const name of (await readdir(archiveDir).catch(() => [])).filter((f) => /^\d+\.json$/.test(f))) {
    const page = await readJson(path.join(archiveDir, name));
    if (Array.isArray(page)) result.push(...page);
  }
  return result;
}

const audioFile = (id) => path.join(audioDir, `${id}.mp3`);

// voice.js depends on this exact constant-bitrate MP3 layout.
async function audioSize(id) {
  const file = audioFile(id);
  try {
    const size = (await stat(file)).size;
    if (size < 10_000 || size > MAX_AUDIO_BYTES || (size - 45) % 384 !== 0) throw new Error("invalid size");
    const data = await readFile(file);
    if (![1, 2, 100].every((n) => data.readUInt16BE(45 + n * 384) === 0xfff3)) throw new Error("invalid frames");
    return size;
  } catch (err) {
    if (err.code !== "ENOENT") { log("discarding invalid audio", id, err.message); await rm(file, { force: true }); }
    return 0;
  }
}

function git(args, env = {}) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...env },
    stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function publish() {
  const index = { GIT_INDEX_FILE: path.join(root, ".git", "site-index") };
  git(["read-tree", "--empty"], index);
  git(["add", "-f", "docs"], index);
  const tree = git(["write-tree", "--prefix=docs/"], index);
  let old = "";
  try { old = git(["rev-parse", `${SITE_BRANCH}^{tree}`]); } catch {}
  if (!old) try { old = git(["rev-parse", `refs/remotes/origin/${SITE_BRANCH}^{tree}`]); } catch {}
  const remote = git(["ls-remote", "origin", `refs/heads/${SITE_BRANCH}`]).split(/\s/)[0];
  if (tree === old && remote) return log("site cache is up to date");
  const commit = git(["commit-tree", tree, "-m", "Update TV site cache"]);
  const lease = remote ? [`--force-with-lease=refs/heads/${SITE_BRANCH}:${remote}`] : [];
  git(["push", ...lease, "origin", `${commit}:refs/heads/${SITE_BRANCH}`]);
  git(["update-ref", `refs/heads/${SITE_BRANCH}`, commit]);
  log("site cache published");
}

async function main() {
  await mkdir(audioDir, { recursive: true });
  await mkdir(archiveDir, { recursive: true });
  const old = await previous();
  const feeds = process.argv.includes("--seed") ? [] : (await Promise.all(CHANNELS.map(newest))).flat();
  const pool = new Map();
  for (const v of [...old, ...feeds]) {
    if (!/^[\w-]{11}$/.test(v.id || "") || !CHANNELS.some((c) => c.name === v.channel)) continue;
    pool.set(v.id, v); // feed metadata wins over the saved catalog
  }
  if (!pool.size) throw new Error("No videos found in the feeds or saved catalog");

  const ready = [];
  let failures = 0;
  for (const channel of CHANNELS) {
    const candidates = [...pool.values()].filter((v) => v.channel === channel.name).sort(sortNewest);
    let count = 0;
    for (const v of candidates) {
      if (count >= MAX_PER_CHANNEL) break;
      let size = await audioSize(v.id);
      if (!size && !process.argv.includes("--seed")) {
        log("translating", v.id, v.title);
        try {
          const { stdout } = await run(process.execPath, [path.join(root, "get-translation.mjs"), v.id],
            { timeout: 30 * 60_000 });
          size = await audioSize(v.id);
          if (!size) throw new Error("translation audio has an unsupported format or size");
          log(stdout.trim());
        } catch (err) {
          failures++;
          log("FAILED, will retry:", v.id, (/Error: .*/.exec(err.stderr || "") || [err.message])[0].slice(0, 400));
        }
      }
      if (size) { ready.push({ ...v, size }); count++; }
    }
  }
  if (!ready.length) throw new Error("No playable translations; site cache left unchanged");

  const front = [], older = [];
  for (const channel of CHANNELS) {
    const channelReady = ready.filter((v) => v.channel === channel.name).sort(sortNewest);
    front.push(...channelReady.slice(0, FRONT_PER_CHANNEL));
    older.push(...channelReady.slice(FRONT_PER_CHANNEL));
  }
  front.sort(sortNewest); older.sort(sortNewest);
  let bytes = front.reduce((sum, v) => sum + v.size, 0);
  if (bytes > MAX_SITE_BYTES) throw new Error("The newest audio alone exceeds the site size budget");
  const archived = [];
  for (const v of older) if (bytes + v.size <= MAX_SITE_BYTES) { archived.push(v); bytes += v.size; }
  const publicVideo = ({ size, ...v }) => v;
  const pages = [];
  for (let i = 0; i < archived.length; i += 4) pages.push(archived.slice(i, i + 4).map(publicVideo));
  await writeFile(listFile + ".tmp", JSON.stringify({ videos: front.map(publicVideo), olderPages: pages.length }, null, 2));
  await rename(listFile + ".tmp", listFile);
  for (let i = 0; i < pages.length; i++) await writeFile(path.join(archiveDir, `${i + 1}.json`), JSON.stringify(pages[i], null, 2));
  for (const file of await readdir(archiveDir)) if (/^\d+\.json$/.test(file) && Number(file.slice(0, -5)) > pages.length)
    await rm(path.join(archiveDir, file));
  const selected = new Set([...front, ...archived].map((v) => `${v.id}.mp3`));
  for (const file of await readdir(audioDir)) if (!selected.has(file)) await rm(path.join(audioDir, file));
  log(`ready ${front.length} new + ${archived.length} older; ${Math.round(bytes / 1_000_000)} MB`, failures ? `(${failures} failed)` : "");
  if (!process.argv.includes("--no-publish")) publish();
}

const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => Infinity);
if (age < 6 * 3600_000) { log("another update is running"); process.exit(0); }
await writeFile(lock, String(process.pid));
try { await main(); } catch (err) { log("ERROR", err.message); process.exitCode = 1; } finally { await rm(lock, { force: true }); }
