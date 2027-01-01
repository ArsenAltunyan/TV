// Translation is downloaded completely before playback. Decode short sections
// on demand so long videos do not require a full uncompressed audio buffer.
function Voice() {
  var FRAME = 384, FRAME_SEC = 0.024, DATA_START = 45 + FRAME;
  var PART_FRAMES = 1000, PART_SEC = PART_FRAMES * FRAME_SEC, PRE = 4;
  var MAX_DRIFT = 0.6;
  var Ctx = window.AudioContext || window.webkitAudioContext;
  var ctx = Ctx ? new Ctx() : null;
  var self = this, raw = null, request = null, parts = {}, playing = {}, base = 0, run = 0;
  var readyCallback = null, initialPart = 0;
  self.error = ctx ? '' : 'нет Web Audio';
  self.active = false; self.fixes = 0; self.ready = false;
  self.unlock = function () { if (ctx && ctx.state === 'suspended') ctx.resume(); };
  self.state = function () { return ctx ? ctx.state : 'none'; };
  self.time = function () { return self.active ? ctx.currentTime - base : 0; };
  function finish(error) {
    var callback = readyCallback; readyCallback = null;
    if (callback) callback(error || null);
  }
  self.open = function (url, startAt, done, progress) {
    self.close();
    readyCallback = done;
    if (!ctx) { finish(new Error('Браузер не поддерживает Web Audio')); return; }
    self.error = ''; self.fixes = 0;
    initialPart = Math.floor(Math.max(0, startAt || 0) / PART_SEC);
    var myRun = run, x = request = new XMLHttpRequest();
    x.open('GET', url); x.responseType = 'arraybuffer'; x.timeout = 180000;
    function fail(message) {
      if (myRun !== run) return;
      request = null; self.error = message; finish(new Error(message));
    }
    x.onprogress = function (e) {
      if (myRun === run && progress) progress(e.loaded, e.lengthComputable ? e.total : 0);
    };
    x.onload = function () {
      if (myRun !== run) return;
      request = null;
      if (x.status !== 200 || !x.response || x.response.byteLength < 10000) {
        fail('Озвучка не загрузилась: HTTP ' + x.status); return;
      }
      raw = x.response;
      if (progress) progress(raw.byteLength, raw.byteLength);
      load(initialPart); load(initialPart + 1);
    };
    x.onerror = function () { fail('Нет связи при загрузке озвучки'); };
    x.ontimeout = function () { fail('Загрузка озвучки заняла слишком много времени'); };
    x.send();
  };
  self.stop = function () {
    for (var n in playing) {
      try { playing[n].stop(0); } catch (e) {}
      playing[n].disconnect();
    }
    playing = {}; self.active = false;
  };
  self.close = function () {
    run++; readyCallback = null;
    if (request) { request.abort(); request = null; }
    self.stop(); raw = null; parts = {}; self.ready = false;
  };
  function load(n) {
    if (!raw || parts[n]) return;
    var part = parts[n] = { ready: false }, myRun = run;
    var pre = n > 0 ? PRE : 0;
    var from = DATA_START + (n * PART_FRAMES - pre) * FRAME;
    var to = Math.min(raw.byteLength, from + (PART_FRAMES + pre) * FRAME);
    var frames = Math.floor((to - from) / FRAME) - pre;
    if (frames <= 0) {
      part.end = true;
      if (n === initialPart && readyCallback) finish(new Error('Сохранённая позиция за пределами озвучки'));
      return;
    }
    ctx.decodeAudioData(raw.slice(from, to), function (buf) {
      if (myRun !== run) return;
      part.len = Math.min(frames * FRAME_SEC, buf.duration);
      part.skip = buf.duration - part.len;
      part.buf = buf; part.ready = true; self.error = '';
      if (n === initialPart) { self.ready = true; finish(); }
    }, function () {
      if (myRun !== run) return;
      self.error = 'Озвучка не декодируется';
      if (readyCallback) finish(new Error(self.error));
      else setTimeout(function () { if (myRun === run) delete parts[n]; }, 3000);
    });
  }
  function schedule(n) {
    var p = parts[n];
    if (!p || !p.ready || playing[n]) return;
    var when = base + n * PART_SEC, late = Math.max(0, ctx.currentTime - when);
    if (late >= p.len) return;
    var source = ctx.createBufferSource(); source.buffer = p.buf;
    source.connect(ctx.destination);
    source.start(Math.max(when, ctx.currentTime), p.skip + late, p.len - late);
    playing[n] = source;
  }
  self.follow = function (t, running) {
    if (!ctx || !self.ready || !raw) return;
    var n = Math.floor(t / PART_SEC), k;
    load(n); load(n + 1);
    for (k in parts) if (k < n - 1 || k > n + 1) {
      if (playing[k]) {
        try { playing[k].stop(0); } catch (e) {}
        playing[k].disconnect(); delete playing[k];
      }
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
