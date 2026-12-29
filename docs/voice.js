// Plays the translation through Web Audio instead of an <audio> element, because
// a TV may have only one hardware media player and YouTube already uses it.
// The mp3 files from Yandex are constant bitrate: every frame is 384 bytes and 24 ms,
// so a moment in time maps directly to a byte range. Plain ES5 for older TVs.
function Voice() {
  var FRAME = 384, FRAME_SEC = 0.024, DATA_START = 45 + FRAME; // ID3 tag + Info frame
  var PART_FRAMES = 1000, PART_SEC = PART_FRAMES * FRAME_SEC;  // 24 s, about 380 KB
  var PRE = 4;            // extra frames before a part, the mp3 decoder needs a run-up
  var MAX_DRIFT = 0.6;    // seconds
  var Ctx = window.AudioContext || window.webkitAudioContext;
  var ctx = Ctx ? new Ctx() : null;
  var self = this, url = '', parts = {}, playing = {}, base = 0, run = 0;

  self.error = ctx ? '' : 'нет Web Audio';
  self.active = false;
  self.fixes = 0;

  // Must be called from a button press, otherwise the browser keeps the sound blocked.
  self.unlock = function () { if (ctx && ctx.state === 'suspended') ctx.resume(); };
  self.state = function () { return ctx ? ctx.state : 'none'; };
  self.time = function () { return self.active ? ctx.currentTime - base : 0; };

  self.open = function (u, startAt) {
    self.stop();
    run++; url = u; parts = {}; self.fixes = 0;
    if (ctx) { self.error = ''; load(Math.floor(Math.max(0, startAt || 0) / PART_SEC)); }
  };
  self.stop = function () {
    for (var n in playing) { try { playing[n].stop(0); } catch (e) {} playing[n].disconnect(); }
    playing = {}; self.active = false;
  };
  self.close = function () { self.stop(); run++; url = ''; parts = {}; };

  function load(n) {
    if (parts[n]) return;
    var part = parts[n] = { ready: false }, myRun = run;
    var pre = n > 0 ? PRE : 0;
    var from = DATA_START + (n * PART_FRAMES - pre) * FRAME;
    var x = new XMLHttpRequest();
    function fail(why) {
      if (myRun !== run) return;
      self.error = why;
      setTimeout(function () { if (myRun === run) delete parts[n]; }, 3000); // then retry
    }
    x.open('GET', url);
    x.responseType = 'arraybuffer';
    x.setRequestHeader('Range', 'bytes=' + from + '-' + (from + (PART_FRAMES + pre) * FRAME - 1));
    x.onload = function () {
      if (myRun !== run) return;
      if (x.status === 416) { part.end = true; return; }
      if (x.status !== 206) { fail('перевод: HTTP ' + x.status); return; }
      var frames = Math.floor(x.response.byteLength / FRAME) - pre;
      if (frames <= 0) { part.end = true; return; }
      ctx.decodeAudioData(x.response, function (buf) {
        if (myRun !== run) return;
        part.len = Math.min(frames * FRAME_SEC, buf.duration);
        part.skip = buf.duration - part.len; // drop the run-up; the end is always aligned
        part.buf = buf; part.ready = true; self.error = '';
      }, function () { fail('перевод не декодируется'); });
    };
    x.onerror = function () { fail('перевод: нет сети'); };
    x.send();
  }

  function schedule(n) {
    var p = parts[n];
    if (!p || !p.ready || playing[n]) return;
    var when = base + n * PART_SEC, late = Math.max(0, ctx.currentTime - when);
    if (late >= p.len) return;
    var s = ctx.createBufferSource();
    s.buffer = p.buf;
    s.connect(ctx.destination);
    s.start(Math.max(when, ctx.currentTime), p.skip + late, p.len - late);
    playing[n] = s;
  }

  // Called several times a second with the position of the video.
  self.follow = function (t, running) {
    if (!ctx || !url) return;
    var n = Math.floor(t / PART_SEC), k;
    load(n); load(n + 1);
    for (k in parts) if (k < n - 1 || k > n + 1) {
      if (playing[k]) { try { playing[k].stop(0); } catch (e) {} delete playing[k]; }
      delete parts[k];
    }
    if (!running) { if (self.active) self.stop(); return; }
    if (ctx.state !== 'running') { self.unlock(); return; }
    if (self.active && Math.abs(self.time() - t) > MAX_DRIFT) { self.stop(); self.fixes++; }
    if (!self.active) {
      if (!parts[n] || !parts[n].ready) return;
      base = ctx.currentTime - t; self.active = true;
    }
    schedule(n); schedule(n + 1);
  };
}
