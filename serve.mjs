// Serves ./docs on the home network so the TV can open it. Usage: node serve.mjs
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT) || 8080;
const site = path.join(path.dirname(fileURLToPath(import.meta.url)), "docs");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mp3": "audio/mpeg", ".json": "application/json" };

http.createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = path.join(site, name === "/" ? "index.html" : name);
    if (!file.startsWith(site + path.sep)) throw new Error("outside site");
    const { size } = await stat(file);
    const headers = {
      "Content-Type": types[path.extname(file)] || "application/octet-stream",
      "Accept-Ranges": "bytes", // needed for seeking in the audio
      "Cache-Control": "no-cache"
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    let start = 0, end = size - 1, code = 200;
    if (range) {
      start = Number(range[1]);
      end = Math.min(range[2] ? Number(range[2]) : end, end);
      if (start > end) { res.writeHead(416, { "Content-Range": `bytes */${size}` }).end(); return; }
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
      code = 206;
    }
    headers["Content-Length"] = end - start + 1;
    res.writeHead(code, headers);
    if (req.method === "HEAD") { res.end(); return; }
    const stream = createReadStream(file, { start, end });
    stream.on("error", () => res.destroy());
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
}).listen(PORT, () => {
  console.log(`http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list) if (a.family === "IPv4" && !a.internal) console.log(`http://${a.address}:${PORT}`);
});
