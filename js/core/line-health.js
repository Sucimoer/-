/* =========================================================================
 * 澪鸢 · 线路健康档案 + 卡顿自动换线（第 4 条）
 * -------------------------------------------------------------------------
 * 原来的行为：只有"彻底加载失败"（video 的 error 事件）才自动切下一条线路。
 * 但实际最烦的是"能加载、一直转圈"——一直卡在同一条死线路上干等。
 *
 * 这个脚本做三件事（不改 core/player 的原有代码，纯旁路监听）：
 *   1. 给每条线路记档案：成功次数、失败次数、卡顿次数、平均首帧耗时
 *      —— 存在 localStorage（ly.linehealth.v1），下次打开还在
 *   2. 播放中白屏/转圈超过 8 秒，按档案挑一条"最靠谱"的线路自动切过去
 *      （同一集只自动切一次，防止来回跳）
 *   3. 手动换线路时也正常记账，越用越准
 *
 * 调试：控制台输 LineHealth.dump() 看每条线路的分数
 * ========================================================================= */
(function () {
  'use strict';

  if (window.__lyLineHealth) return;
  window.__lyLineHealth = true;

  var KEY = 'ly.linehealth.v1';
  var STALL_MS = 8000;     // 转圈超过 8 秒：判定这条线路不行
  var OK_AFTER = 2.5;      // 连续播 2.5 秒：判定这条线路正常
  var FAIL_TTL = 30 * 60 * 1000;  // 半小时内失败过，排序时先降权

  /* ───────── 存储 ───────── */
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

  /* 分数越高越靠谱；没打过交道的算 0（中间档） */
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

  /* ───────── 当前播放会话 ───────── */
  var cur = { key: '', url: '', t0: 0, okMarked: false, stallTimer: null, switched: false };
  var lastUrl = '';

  function videoEl() { return document.getElementById('video'); }

  // 800ms 轮一次：发现换集/换线路就开一个新会话（不改原播放逻辑，纯观察）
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
    if (v.paused) return;                       // 暂停时的 waiting 不算
    cur.stallTimer = setTimeout(function () {
      cur.stallTimer = null;
      var v2 = videoEl();
      if (!v2 || v2.paused) return;
      if (v2.readyState >= 3) return;           // 已经缓冲够了，只是事件顺序问题
      markStall(cur.key);
      if (cur.switched) return;                 // 这一集只自动换一次
      cur.switched = true;
      autoSwitch();
    }, STALL_MS);
  }

  /* 按档案挑一条更靠谱的线路；没有别的线路就什么也不做 */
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

  /* ───────── 绑事件 ───────── */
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
    // 有的浏览器不派发 playing（直接 timeupdate），兜一层
    v.addEventListener('timeupdate', function () {
      if (v.currentTime > OK_AFTER && !cur.okMarked) onPlaying();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
  // 视频元素可能后建（换页面时重建），隔几秒补一次
  setInterval(bind, 4000);

  /* ───────── 对外（调试用） ───────── */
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
