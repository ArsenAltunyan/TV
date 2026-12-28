"""Trial: Russian voice-over of one YouTube video with Gemini (text) and Silero (voice)."""
import base64, json, os, subprocess, sys, time, urllib.error, urllib.request, wave
VIDEO, DURATION, CHUNK = "P_o7oCMUXiM", 3250, 480
API = "https://generativelanguage.googleapis.com/v1beta/interactions"
os.makedirs("out", exist_ok=True)

def notice(title, text):
    print(f"::notice title={title}::{str(text)[:900]}".replace("\n", " "), flush=True)

def call(body, tries=5):
    for i in range(tries):
        req = urllib.request.Request(API, json.dumps(body).encode(), {
            "x-goog-api-key": os.environ["GEMINI_API_KEY"], "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=400) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            err = f"HTTP {e.code} {e.read().decode(errors='replace')[:700]}"
            if e.code not in (429, 500, 503) or i == tries - 1: raise RuntimeError(err)
        except (TimeoutError, urllib.error.URLError) as e:
            err = repr(e)
            if i == tries - 1: raise RuntimeError(err)
        print("retry:", err, flush=True); time.sleep(35)

def outputs(r, kind):
    return [c for s in r.get("steps", []) if s.get("type") == "model_output"
            for c in s.get("content", []) if c.get("type") == kind]

PROMPT = """Translate everything said between {a} s and {b} s of this video into Russian for a voice-over.
Return phrases in order. For each: start and end in seconds counted from the beginning of the WHOLE video
(so between {a} and {b}), as precise as you can, sex of the speaker, and the Russian text.
Rules: natural spoken Russian, as a car mechanic would say it; one sentence or clause per phrase, 2-8 seconds long;
about as long to say as the original, shorten if needed; do not skip speech and do not describe sounds or music.
The text goes to a speech engine that reads only Cyrillic letters: write every number, unit, abbreviation, brand and name
in Russian words (БМВ -> бэ эм вэ, RS6 -> эр эс шесть, Lamborghini -> Ламборгини)."""
SCHEMA = {"type": "object", "required": ["phrases"], "properties": {"phrases": {"type": "array", "items": {
    "type": "object", "required": ["start", "end", "sex", "text"], "properties": {
        "start": {"type": "number"}, "end": {"type": "number"},
        "sex": {"type": "string", "enum": ["male", "female"]}, "text": {"type": "string"}}}}}}

def translate():
    phrases, tokens, t0 = [], 0, time.time()
    for a in range(0, DURATION, CHUNK):
        b = min(a + CHUNK, DURATION)
        r = call({"model": "gemini-helium", "input": [
            {"type": "video", "uri": f"https://www.youtube.com/watch?v={VIDEO}", "processing": {
                "type": "static", "start_offset": f"{a}s", "end_offset": f"{b}s", "content_layers": ["audio"]}},
            {"type": "text", "text": PROMPT.format(a=a, b=b)}],
            "response_format": {"type": "text", "mime_type": "application/json", "schema": SCHEMA},
            "generation_config": {"thinking_level": "low"}})
        part = json.loads("".join(c["text"] for c in outputs(r, "text")))["phrases"]
        used = r.get("usage", {}).get("total_tokens", 0); tokens += used
        lo, hi = (min(p["start"] for p in part), max(p["end"] for p in part)) if part else (0, 0)
        shifted = a > 0 and hi <= (b - a) + 5   # times counted from the clip, not the video
        if shifted:
            for p in part: p["start"] += a; p["end"] += a
        print(f"{a}-{b}: {len(part)} phrases, raw {lo:.1f}..{hi:.1f}, shifted={shifted}, tokens={used}", flush=True)
        phrases += part
        json.dump(phrases, open("out/phrases.json", "w"), ensure_ascii=False, indent=0)
    notice("gemini", f"{len(phrases)} phrases, {tokens} tokens, {time.time()-t0:.0f}s")

MODEL, VOICE, SR, GROUP = "gemini-3.8-flash-tts", "Puck", 24000, 90

def groups(phrases):
    """Consecutive phrases, about GROUP seconds per request, to spend few requests."""
    out = [[]]
    for p in sorted(phrases, key=lambda p: p["start"]):
        if out[-1] and p["end"] - out[-1][0]["start"] > GROUP: out.append([])
        out[-1].append(p)
    return out

def voice():
    """Voices every group; finished ones are kept, so a later run continues after a daily limit."""
    todo, made, t0 = groups(json.load(open("out/phrases.json"))), 0, time.time()
    for i, g in enumerate(todo):
        f = f"out/g{i:03}.flac"
        if os.path.exists(f): continue
        body = {"model": MODEL, "input": [{"type": "user_input", "content": [{"type": "text", "text": "\n".join(p["text"] for p in g)}]}],
                "response_format": {"type": "audio"}, "generation_config": {"speech_config": [{"voice": VOICE}]}}
        for attempt in range(5):
            try: r = call(body, tries=1); wav = base64.b64decode(outputs(r, "audio")[-1]["data"]); break
            except (RuntimeError, IndexError) as e:
                msg = repr(e); print(f"group {i}: {msg}", flush=True)
                daily = "429" in msg and ("PerDay" in msg or "per day" in msg.lower())
                if daily or attempt == 4 or "HTTP 4" in msg and "429" not in msg:
                    notice("voice stopped", f"{i} of {len(todo)} groups ready, {made} requests now, {time.time()-t0:.0f}s: {msg}"); sys.exit(1)
                time.sleep(40)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", "-", "-ar", str(SR), "-ac", "1", f], input=wav, check=True)
        made += 1; print(f"group {i + 1}/{len(todo)} ok, {time.time()-t0:.0f}s", flush=True)
    notice("voice", f"all {len(todo)} groups, {made} requests now, {time.time()-t0:.0f}s")

def split(a, g):
    """Cuts one group's audio into phrases at the pauses closest to where they are expected."""
    import numpy as np
    n = SR // 100
    rms = np.sqrt((a[:len(a) // n * n].reshape(-1, n) ** 2).mean(1)); quiet = rms < 0.03 * np.percentile(rms, 95)
    pauses, st = [], None
    for k, q in enumerate(list(quiet) + [False]):
        if q and st is None: st = k
        if not q and st is not None:
            if k - st >= 8 and st > 0 and k < len(quiet): pauses.append(((st + k) / 200, (k - st) / 100))
            st = None
    w = np.cumsum([len(p["text"]) + 3 for p in g]); expect = w / w[-1] * len(a) / SR
    pieces, cut, first, shift = [], 0.0, 0, 0.0
    for k in range(len(g) - 1):
        near = [q for q in pauses if q[0] > cut + 0.3 and abs(q[0] - expect[k] - shift) < 1.5]
        if not near: continue  # no clear pause: these phrases stay together
        t = min(near, key=lambda q: abs(q[0] - expect[k] - shift) - q[1])[0]
        pieces.append((g[first]["start"], a[int(cut * SR):int(t * SR)])); cut, first, shift = t, k + 1, t - expect[k]
    return pieces + [(g[first]["start"], a[int(cut * SR):])]

def mix():
    import numpy as np
    pieces, raw = [], 0
    phrases = json.load(open("out/phrases.json"))
    todo = groups(phrases)
    ready = [g for i, g in enumerate(todo) if os.path.exists(f"out/g{i:03}.flac")]
    phrases = [p for g in ready for p in g]
    total = DURATION if len(ready) == len(todo) else int(phrases[-1]["end"]) + 5
    for i, g in enumerate(ready):
        a = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", f"out/g{i:03}.flac", "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32)
        raw += len(a) / SR; pieces += split(a, g)
    track, cursor, late, speeds = np.zeros(total * SR, np.float32), 0.0, [], []
    for i, (at, a) in enumerate(pieces):
        loud = np.flatnonzero(np.abs(a) > 0.01)
        if not len(loud): continue
        a = a[loud[0]:loud[-1] + 1]; start = max(at, cursor)
        room = (pieces[i + 1][0] if i + 1 < len(pieces) else total) - start
        speed = min(1.35, max(1.0, len(a) / SR / max(room, 0.3)))
        if speed > 1.03:
            a = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-af", f"atempo={speed:.3f}", "-f", "f32le", "-"],
                                             input=a.tobytes(), capture_output=True, check=True).stdout, np.float32)
        s = int(start * SR); a = a[:max(0, len(track) - s)]; track[s:s + len(a)] += a
        cursor = start + len(a) / SR + 0.05; late.append(start - at); speeds.append(speed)
    track *= 0.9 / np.abs(track).max()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-b:a", "128k", "out/google.mp3"], input=track.tobytes(), check=True)
    late, speeds = np.array(late), np.array(speeds)
    notice("mix", f"{len(phrases)} phrases in {len(late)} pieces, raw speech {raw:.0f}s, late median {np.median(late):.2f} p95 {np.percentile(late,95):.2f} max {late.max():.2f}s, speed median {np.median(speeds):.2f}, over 1.3x: {(speeds>1.3).mean():.0%}")

def compare():
    """Lag of our track against the Yandex one: correlation of loud and quiet moments."""
    import numpy as np
    def env(f):
        a = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-ar", "8000", "-ac", "1", "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32)
        n = 800; e = np.sqrt((a[:len(a) // n * n].reshape(-1, n) ** 2).mean(1)); return (e > 0.1 * np.percentile(e, 95)).astype(float)
    g, y = env("out/google.mp3"), env("yandex.mp3"); res = []
    for m in range(0, len(g) - 1200, 1200):
        a = g[m:m + 1200] - g[m:m + 1200].mean(); best = []
        for lag in range(-80, 81):
            if m + lag < 0: continue
            b = y[m + lag:m + lag + 1200]; b = b - b.mean(); best.append((float((a * b).sum() / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9)), -lag / 10))
        res.append(max(best))
    notice("compare", "speech share ours %.0f%% yandex %.0f%%; per 2 min (corr, we are later by s): %s" % (g.mean() * 100, y[:len(g)].mean() * 100, " ".join("%.2f/%+.1f" % x for x in res)))

step = sys.argv[1]
try: {"translate": translate, "voice": voice, "mix": mix, "compare": compare}[step]()
except Exception as e: notice(step + " FAILED", repr(e)); sys.exit(1)
