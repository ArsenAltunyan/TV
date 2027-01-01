import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./docs/voice.js", import.meta.url), "utf8");
function setup() {
  const requests = [], decodes = [];
  class Request {
    constructor() { requests.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    send() {}
    abort() { this.aborted = true; }
  }
  class Audio {
    state = "running";
    currentTime = 0;
    decodeAudioData(data, ok, fail) { decodes.push({ data, ok, fail }); }
    createBufferSource() { return { connect() {}, start() {}, stop() {}, disconnect() {} }; }
  }
  const context = { window: { AudioContext: Audio }, XMLHttpRequest: Request, setTimeout };
  vm.createContext(context); vm.runInContext(source, context);
  return { voice: new context.Voice(), requests, decodes };
}

test("audio readiness waits for the complete MP3 and initial decoding", () => {
  const { voice, requests, decodes } = setup();
  let ready = 0;
  voice.open("audio/test.mp3", 48, (err) => { assert.equal(err, null); ready++; });
  assert.equal(ready, 0);
  assert.equal(decodes.length, 0);
  requests[0].status = 200;
  requests[0].response = new ArrayBuffer(2_000_000);
  requests[0].onload();
  assert.equal(ready, 0);
  assert.equal(decodes.length, 2);
  assert(decodes.every((entry) => entry.data.byteLength < 400_000));
  decodes[0].ok({ duration: 24.096 });
  assert.equal(ready, 1);
  assert.equal(voice.ready, true);
  voice.follow(100, false);
  assert.equal(requests.length, 1, "seeking uses the downloaded MP3 without more network requests");
});

test("leaving aborts the download and ignores stale decoding callbacks", () => {
  const { voice, requests, decodes } = setup();
  let ready = 0;
  voice.open("audio/test.mp3", 0, () => ready++);
  requests[0].status = 200; requests[0].response = new ArrayBuffer(500_000); requests[0].onload();
  voice.close(); decodes[0].ok({ duration: 24 });
  assert.equal(ready, 0); assert.equal(voice.ready, false);
  voice.open("audio/next.mp3", 0, () => ready++);
  voice.close();
  assert.equal(requests[1].aborted, true);
});

test("download failure returns an error without enabling playback", () => {
  const { voice, requests } = setup();
  let error;
  voice.open("audio/test.mp3", 0, (err) => { error = err; });
  requests[0].status = 404; requests[0].onload();
  assert.match(error.message, /404/); assert.equal(voice.ready, false);
});

test("YouTube is created only after audio readiness and uses quieter original audio", () => {
  const html = readFileSync(new URL("./docs/index.html", import.meta.url), "utf8");
  const playback = html.slice(html.indexOf("function startPlayback("), html.indexOf("function close("));
  let ready, players = [], volume;
  const context = {
    playerGeneration: 0, requestSerial: 1, watching: true, waiting: { style: {} },
    waitMessage: {}, startAt: 0, ORIGINAL_VOLUME: 5,
    document: { getElementById() { return {}; } },
    voice: { open(_url, _start, callback) { ready = callback; } },
    YT: { Player: function (_id, options) { players.push(options); } }
  };
  vm.createContext(context); vm.runInContext(playback, context);
  context.startPlayback({ id: "abcdefghijk" }, "audio/test.mp3");
  assert.equal(players.length, 0);
  ready(null);
  assert.equal(players.length, 1);
  assert.equal(players[0].playerVars.controls, 1);
  players[0].events.onReady({ target: { setVolume(v) { volume = v; }, playVideo() {} } });
  assert.equal(volume, 5);
  context.startPlayback({ id: "abcdefghijk" }, "audio/test.mp3");
  context.requestSerial++;
  ready(null);
  assert.equal(players.length, 1, "cancelled preparation cannot open a player");
});
