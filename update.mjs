// Refresh the video list without buying translations, or translate one requested video.
// GitHub Actions restores the published site branch before running this script.
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverUploads } from "./auto-translate.mjs";

const CHANNELS = [
  { id: "UCcLYOTz3ct6_lk9iLToxxAw", name: "Mat Armstrong" },
  { id: "UC2FZQeaJkpnO6IMkQglvPsg", name: "Mat Armstrong MK2" }
];
const FRONT_PER_CHANNEL = 4;
const MAX_SITE_BYTES = 850_000_000;
const MAX_AUDIO_BYTES = 95_000_000;
const SITE_BRANCH = "site";
const root = path.dirname(fileURLToPath(import.meta.url));
const docs = path.join(root, "docs");
const audioDir = path.join(docs, "audio");
const archiveDir = path.join(docs, "archive");
const listFile = path.join(docs, "videos.json");
const lock = path.join(root, ".update-lock");
const autoFile = path.join(docs, "auto-translate.json");
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sortNewest = (a, b) => b.published.localeCompare(a.published);
const validId = (id) => /^[\w-]{11}$/.test(id || "");

function unescapeXml(s) {
  return s.replace(/&(lt|gt|quot|apos|#39|amp);/g, (_, e) =>
    ({ lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", amp: "&" })[e]);
}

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
  const result = [...(Array.isArray(list) ? list : list?.videos || [])];
  for (const name of (await readdir(archiveDir).catch(() => [])).filter((f) => /^\d+\.json$/.test(f))) {
    const page = await readJson(path.join(archiveDir, name));
    if (Array.isArray(page)) result.push(...page);
  }
  return result;
}

async function audioSize(id) {
  const file = path.join(audioDir, `${id}.mp3`);
  try {
    const size = (await stat(file)).size;
    if (size < 10_000 || size > MAX_AUDIO_BYTES || (size - 45) % 384 !== 0) throw new Error("invalid MP3 size");
    const handle = await import("node:fs/promises").then((fs) => fs.open(file));
    try {
      for (const n of [1, 2, 100]) {
        const frame = Buffer.alloc(2);
        await handle.read(frame, 0, 2, 45 + n * 384);
        if (frame.readUInt16BE() !== 0xfff3) throw new Error("invalid MP3 frames");
      }
    } finally { await handle.close(); }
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

async function writeCatalog(videos) {
  const front = [], older = [];
  for (const channel of CHANNELS) {
    const rows = videos.filter((v) => v.channel === channel.name).sort(sortNewest);
    front.push(...rows.slice(0, FRONT_PER_CHANNEL));
    older.push(...rows.slice(FRONT_PER_CHANNEL));
  }
  front.sort(sortNewest); older.sort(sortNewest);
  const pages = [];
  for (let i = 0; i < older.length; i += 4) pages.push(older.slice(i, i + 4));
  await writeFile(listFile + ".tmp", JSON.stringify({ videos: front, olderPages: pages.length }, null, 2));
  await rename(listFile + ".tmp", listFile);
  for (let i = 0; i < pages.length; i++)
    await writeFile(path.join(archiveDir, `${i + 1}.json`), JSON.stringify(pages[i], null, 2));
  for (const file of await readdir(archiveDir))
    if (/^\d+\.json$/.test(file) && Number(file.slice(0, -5)) > pages.length)
      await rm(path.join(archiveDir, file));
  log(`catalog: ${front.length} recent, ${older.length} earlier`);
}

async function capAudio(protectedId) {
  const files = [];
  for (const file of await readdir(audioDir)) {
    if (!/^[\w-]{11}\.mp3$/.test(file)) continue;
    const size = await audioSize(file.slice(0, -4));
    if (size) files.push({ file, size, mtime: (await stat(path.join(audioDir, file))).mtimeMs });
  }
  let total = files.reduce((sum, file) => sum + file.size, 0);
  for (const file of files.sort((a, b) => a.mtime - b.mtime)) {
    if (total <= MAX_SITE_BYTES) break;
    if (file.file === `${protectedId}.mp3`) continue;
    await rm(path.join(audioDir, file.file));
    total -= file.size;
    log("evicted cached audio", file.file);
  }
  if (total > MAX_SITE_BYTES) throw new Error("Audio exceeds the GitHub Pages size budget");
}

async function main() {
  await mkdir(audioDir, { recursive: true });
  await mkdir(archiveDir, { recursive: true });
  const apiUrl = process.env.TRANSLATE_API_URL || "";
  if (apiUrl && !/^https:\/\/[\w.-]+(?:\/[\w/-]*)?$/.test(apiUrl))
    throw new Error("TRANSLATE_API_URL must be an HTTPS URL");
  const indexFile = path.join(docs, "index.html");
  const indexHtml = await readFile(indexFile, "utf8");
  const configPattern = /window\.TRANSLATE_API_URL = (?:'[^']*'|"[^"]*");/;
  if (!configPattern.test(indexHtml)) throw new Error("Translation API setting is missing from index.html");
  await writeFile(indexFile, indexHtml.replace(configPattern,
    `window.TRANSLATE_API_URL = ${JSON.stringify(apiUrl)};`));
  const selected = process.argv.find((arg) => arg.startsWith("--one="))?.slice(6);
  if (selected && !validId(selected)) throw new Error("Invalid video ID");
  const old = await previous();
  let autoState = await readJson(autoFile);
  if (selected) {
    if (!old.some((v) => v.id === selected)) throw new Error("Video is not in the published catalog");
    if (!await audioSize(selected)) {
      if (!process.env.APIFY_TOKEN) throw new Error("APIFY_TOKEN is not configured");
      log("translating on request", selected);
      execFileSync(process.execPath, [path.join(root, "get-translation.mjs"), selected],
        { cwd: root, timeout: 30 * 60_000, stdio: "inherit" });
      if (!await audioSize(selected)) throw new Error("Translation has an unsupported audio format");
    }
    await capAudio(selected);
    if (autoState) {
      autoState.pending = autoState.pending.filter((item) => item.id !== selected);
      await writeFile(autoFile, JSON.stringify(autoState, null, 2));
    }
  } else {
    const feeds = process.argv.includes("--seed") ? [] : (await Promise.all(CHANNELS.map(newest))).flat();
    const pool = new Map();
    for (const v of [...old, ...feeds])
      if (validId(v.id) && CHANNELS.some((c) => c.name === v.channel)) pool.set(v.id, v);
    if (!pool.size) throw new Error("No videos found in the feeds or saved catalog");
    await writeCatalog([...pool.values()]);
    autoState = discoverUploads(autoState, old, feeds);
    if (process.argv.includes("--auto")) {
      // One upload per run keeps each scheduled job inside the time budget.
      const item = autoState.pending.find((entry) => entry.attempts < 3);
      if (item) {
        try {
          if (!await audioSize(item.id)) {
            if (!process.env.APIFY_TOKEN) throw new Error("APIFY_TOKEN is not configured");
            log("automatically translating new upload", item.id);
            item.attempts++;
            execFileSync(process.execPath, [path.join(root, "get-translation.mjs"), item.id],
              { cwd: root, timeout: 30 * 60_000, stdio: "inherit" });
            if (!await audioSize(item.id)) throw new Error("Translation has an unsupported audio format");
          }
          autoState.pending = autoState.pending.filter((entry) => entry.id !== item.id);
          log("automatic translation ready", item.id);
        } catch (err) {
          log("automatic translation failed", item.id, err.message);
          // Save the catalog and queue even if the upstream service fails.
          if (process.env.GITHUB_ACTIONS) console.log(`::warning::Automatic translation failed for ${item.id}; see translation logs`);
        }
      } else log("no new uploads awaiting automatic translation");
    }
    await writeFile(autoFile, JSON.stringify(autoState, null, 2));
    await capAudio();
  }
  if (!process.argv.includes("--no-publish")) publish();
}

const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => Infinity);
if (age < 6 * 3600_000) throw new Error("Another update is running");
await writeFile(lock, String(process.pid));
try { await main(); } catch (err) { log("ERROR", err.message); process.exitCode = 1; }
finally { await rm(lock, { force: true }); }
