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

def sample():
    text = " ".join(p["text"] for p in json.load(open("out/phrases.json"))[:6])
    r = call({"model": "gemini-3.8-flash-tts", "input": [{"type": "user_input", "content": [{"type": "text", "text": text}]}],
              "response_format": {"type": "audio"}, "generation_config": {"speech_config": [{"voice": "Puck"}]}}, tries=2)
    open("out/sample-google.wav", "wb").write(base64.b64decode(outputs(r, "audio")[-1]["data"]))
    notice("google voice", "ok")

def speak():
    import numpy as np
    from silero import silero_tts
    SR, t0 = 24000, time.time()
    model, _ = silero_tts(language="ru", speaker="v5_ru")
    phrases = sorted(json.load(open("out/phrases.json")), key=lambda p: p["start"])
    track, cursor, fast, late, failed = np.zeros(DURATION * SR, np.float32), 0.0, 0, [], 0
    for i, p in enumerate(phrases):
        text = "".join(c for c in p["text"] if c.lower() in "абвгдеёжзийклмнопрстуфхцчшщъыьэюя -,.!?…:;—+").strip()
        if not text: continue
        try: a = model.apply_tts(text=text[:900], speaker="eugene" if p["sex"] == "male" else "xenia", sample_rate=SR).numpy()
        except Exception as e: failed += 1; print("tts failed", repr(text[:80]), repr(e)[:120]); continue
        loud = np.flatnonzero(np.abs(a) > 0.01)
        if len(loud): a = a[loud[0]:loud[-1] + 1]
        start = max(p["start"], cursor)
        limit = (phrases[i + 1]["start"] if i + 1 < len(phrases) else DURATION) - start
        speed = min(1.4, max(1.0, len(a) / SR / max(limit, 0.3)))
        if speed > 1.03:
            fast += speed > 1.3
            out = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-af", f"atempo={speed:.3f}", "-f", "f32le", "-"],
                                 input=a.astype(np.float32).tobytes(), capture_output=True, check=True).stdout
            a = np.frombuffer(out, np.float32)
        s = int(start * SR); a = a[:max(0, len(track) - s)]
        track[s:s + len(a)] += a
        cursor = start + len(a) / SR + 0.05
        late.append(start - p["start"])
    track *= 0.9 / max(1e-6, np.abs(track).max())
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-b:a", "128k", "-ar", "24000", "out/silero.mp3"],
                   input=track.tobytes(), check=True)
    late = np.array(late)
    notice("silero", f"{len(late)} spoken, {failed} failed, {time.time()-t0:.0f}s, sped up >1.3x: {fast}, late median {np.median(late):.2f}s p95 {np.percentile(late,95):.2f}s max {late.max():.2f}s")

step = sys.argv[1]
try: {"translate": translate, "sample": sample, "speak": speak}[step]()
except Exception as e: notice(step + " FAILED", repr(e)); sys.exit(1)
