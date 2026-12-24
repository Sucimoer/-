(function () {
  'use strict';

  if (window.__lyLineHealth) return;
  window.__lyLineHealth = true;

  var KEY = 'ly.linehealth.v1';
  var STALL_MS = 8000;
  var OK_AFTER = 2.5;
  var FAIL_TTL = 30 * 60 * 1000;

  function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function save(m) {
    try { localStorage.setItem(KEY, JSON.stringify(m)); } catch (e) { }
  }

  function keyOf(line) {
    if (!line) return '';
    if (line.name) return 'n:' + line.name;
    var u = (line.episodes && line.episodes[0] && line.episodes[0].url) || '';
    try { return 'h:' + new URL(u).host; } catch (e) { return 'u:' + String(u).slice(0, 60); }
  }

  function recOf(k, create) {
    var m = load();
    if (!m[k]) {
      if (!create) return null;
      m[k] = { ok: 0, fail: 0, stall: 0, startMs: 0, samples: 0, lastFailAt: 0, failStreak: 0 };
    }
    return m[k];
  }

  function score(k) {
    var r = recOf(k, false);
    if (!r) return 0;
    var s = (r.ok || 0) * 3 - (r.fail || 0) * 4 - (r.stall || 0) * 2;
    var avg = r.samples ? (r.startMs / r.samples) : 0;
    if (avg > 4000) s -= 2;
    else if (avg > 2000) s -= 1;
    else if (avg > 0 && avg < 800) s += 1;
    if ((r.failStreak || 0) >= 3) s -= 6;
    if (r.lastFailAt && (Date.now() - r.lastFailAt) < FAIL_TTL) s -= 2;
    return s;
  }

  function markOk(k, startMs) {
    if (!k) return;
    var m = load();
    var r = m[k] || (m[k] = { ok: 0, fail: 0, stall: 0, startMs: 0, samples: 0, lastFailAt: 0, failStreak: 0 });
    r.ok = (r.ok || 0) + 1;
    r.failStreak = 0;
    if (startMs && startMs > 0 && startMs < 120000) {
      r.startMs = (r.startMs || 0) + startMs;
      r.samples = (r.samples || 0) + 1;
    }
    save(m);
  }

  function markFail(k) {
    if (!k) return;
    var m = load();
    var r = m[k] || (m[k] = { ok: 0, fail: 0, stall: 0, startMs: 0, samples: 0, lastFailAt: 0, failStreak: 0 });
    r.fail = (r.fail || 0) + 1;
    r.failStreak = (r.failStreak || 0) + 1;
    r.lastFailAt = Date.now();
    save(m);
  }

  function markStall(k) {
    if (!k) return;
    var m = load();
    var r = m[k] || (m[k] = { ok: 0, fail: 0, stall: 0, startMs: 0, samples: 0, lastFailAt: 0, failStreak: 0 });
    r.stall = (r.stall || 0) + 1;
    save(m);
  }

  var cur = { key: '', url: '', t0: 0, okMarked: false, stallTimer: null, switched: false };
  var lastUrl = '';

  function videoEl() { return document.getElementById('video'); }

  setInterval(function () {
    try {
      var s = window.state;
      if (!s || !s.lines || !s.lines.length) return;
      var url = s.currentUrl || '';
      if (url && url !== lastUrl) {
        lastUrl = url;
        if (cur.stallTimer) { clearTimeout(cur.stallTimer); }
        cur = {
          key: keyOf(s.lines[s.lineIdx]),
          url: url,
          t0: Date.now(),
          okMarked: false,
          stallTimer: null,
          switched: false
        };
      }
    } catch (e) { }
  }, 800);

  function onPlaying() {
    if (!cur.key) return;
    if (cur.stallTimer) { clearTimeout(cur.stallTimer); cur.stallTimer = null; }
    if (!cur.okMarked) {
      cur.okMarked = true;
      markOk(cur.key, Date.now() - cur.t0);
    }
  }

  function onHang() {
    var v = videoEl();
    if (!v || !cur.key || cur.stallTimer) return;
    if (v.paused) return;
    cur.stallTimer = setTimeout(function () {
      cur.stallTimer = null;
      var v2 = videoEl();
      if (!v2 || v2.paused) return;
      if (v2.readyState >= 3) return;
      markStall(cur.key);
      if (cur.switched) return;
      cur.switched = true;
      autoSwitch();
    }, STALL_MS);
  }

  function autoSwitch() {
    var s = window.state;
    if (!s || !s.lines || s.lines.length < 2) return;

    var ep = s.epIdx;
    var cands = [];
    for (var i = 0; i < s.lines.length; i++) {
      if (i === s.lineIdx) continue;
      var ln = s.lines[i];
      if (!ln || !ln.episodes || !ln.episodes[ep]) continue;
      cands.push({ i: i, sc: score(keyOf(ln)) });
    }
    if (!cands.length) return;

    cands.sort(function (a, b) { return b.sc - a.sc; });
    var pick = cands[0].i;
    var name = (s.lines[pick] && s.lines[pick].name) || ('线路' + (pick + 1));

    if (typeof window.toast === 'function') {
      window.toast('这条线路有点卡，已自动换到「' + name + '」');
    }
    try {
      if (typeof window.playEpisode === 'function') window.playEpisode(pick, ep);
    } catch (e) { }
  }

  function bind() {
    var v = videoEl();
    if (!v || v.__lyHealth) return;
    v.__lyHealth = true;

    v.addEventListener('playing', onPlaying);
    v.addEventListener('waiting', onHang);
    v.addEventListener('stalled', onHang);
    v.addEventListener('error', function () {
      markFail(cur.key);
      if (cur.stallTimer) { clearTimeout(cur.stallTimer); cur.stallTimer = null; }
    });
    v.addEventListener('timeupdate', function () {
      if (v.currentTime > OK_AFTER && !cur.okMarked) onPlaying();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
  setInterval(bind, 4000);

  window.LineHealth = {
    score: score,
    keyOf: keyOf,
    dump: function () {
      var m = load();
      var rows = [];
      for (var k in m) {
        if (!Object.prototype.hasOwnProperty.call(m, k)) continue;
        var r = m[k];
        rows.push({
          line: k,
          score: score(k),
          ok: r.ok || 0,
          fail: r.fail || 0,
          stall: r.stall || 0,
          avgStartMs: r.samples ? Math.round(r.startMs / r.samples) : 0
        });
      }
      rows.sort(function (a, b) { return b.score - a.score; });
      if (console.table) console.table(rows); else console.log(rows);
      return rows;
    },
    reset: function () { save({}); }
  };
})();
