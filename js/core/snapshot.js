/* =========================================================================
 * 澪鸢 · 冷启动快照（第 5 条）
 * -------------------------------------------------------------------------
 * 原来的情况：每次打开都要等采集接口回话（接口在境外/被限速时能等十几秒），
 * 这期间首页是空的；断网时干脆一片白。
 *
 * 做法（只包一层 fetch，不动任何页面渲染代码）：
 *   1. 接口请求成功，就把返回的正文悄悄存进 localStorage（每个地址一份，最多 40 份 / 3MB）
 *   2. 下次同样的请求：立刻发包，同时起 2.2 秒计时
 *        · 2.2 秒内回来了 → 用新数据，正常显示（用户无感）
 *        · 超过 2.2 秒     → 先用上次存的顶上，状态栏提示"先显示上次的内容"
 *        · 断网 / 请求失败 → 直接用上次存的，提示"暂时连不上"
 *   3. 页面自己的排版、筛选、线路逻辑完全照旧，只是"数据来得快一点"
 *
 * 只缓存"列表/详情类"接口（provide/vod、api.php、ac=list…），
 * 视频流（m3u8/ts/mp4）和本地代理请求不缓存，避免吃内存。
 *
 * 调试：控制台输 Snapshot.info() 看缓了哪些接口 / 清空用 Snapshot.clear()
 * ========================================================================= */
(function () {
  'use strict';

  if (window.__lySnapshot) return;
  window.__lySnapshot = true;
  if (typeof window.fetch !== 'function') return;

  var KEY = 'ly.snapshot.v1';
  var MAX_ENTRIES = 40;
  var MAX_BYTES = 3 * 1024 * 1024;
  var MAX_BODY = 512 * 1024;      // 单条超过 512KB 不存（多半不是列表接口）
  var TIMEOUT = 2200;             // 超过这个时间就先拿旧的顶上

  var nativeFetch = window.fetch.bind(window);

  /* ───────── 存储 ───────── */
  function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  function save(db) {
    // 控制条数与体积，超了就按"最久没用到"淘汰
    var keys = Object.keys(db);
    if (keys.length > MAX_ENTRIES) {
      keys.sort(function (a, b) { return (db[a].t || 0) - (db[b].t || 0); });
      while (keys.length > MAX_ENTRIES) { delete db[keys.shift()]; }
    }
    var total = 0;
    keys = Object.keys(db);
    for (var i = 0; i < keys.length; i++) total += (db[keys[i]].body || '').length;
    if (total > MAX_BYTES) {
      keys.sort(function (a, b) { return (db[a].t || 0) - (db[b].t || 0); });
      while (keys.length && total > MAX_BYTES) {
        total -= (db[keys[0]].body || '').length;
        delete db[keys.shift()];
      }
    }
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) {
      // 配额满了：清掉一半最旧的再试一次
      try {
        var half = Object.keys(db).sort(function (a, b) { return (db[a].t || 0) - (db[b].t || 0); });
        for (var j = 0; j < Math.ceil(half.length / 2); j++) delete db[half[j]];
        localStorage.setItem(KEY, JSON.stringify(db));
      } catch (e2) { }
    }
  }

  /* 只认"列表/详情"接口，视频流、静态资源、本地代理一律不碰 */
  function isApi(url) {
    try {
      var u = new URL(url, location.href);
      if (u.origin === location.origin) return false;
      var p = (u.pathname + u.search).toLowerCase();
      if (/\.(m3u8|ts|m4s|mp4|flv|mkv|avi|mp3|m4a|jpg|jpeg|png|webp|gif|css|js|woff2?|ico)$/.test(p)) return false;
      if (p.indexOf('/proxy') >= 0) return false;
      return /provide\/vod|api\.php|\/api\/|ac=(list|videolist|detail|flix)|at=(list|xml)/.test(p);
    } catch (e) { return false; }
  }

  function makeResponse(hit) {
    return new Response(hit.body, {
      status: 200,
      statusText: 'OK (snapshot)',
      headers: {
        'Content-Type': hit.type || 'application/json; charset=utf-8',
        'X-LY-Snapshot': '1'
      }
    });
  }

  function hint(text) {
    try {
      if (typeof window.toast === 'function') window.toast(text);
    } catch (e) { }
  }

  /* ───────── 包装 fetch ───────── */
  window.fetch = function (input, init) {
    var url = '';
    try {
      url = (typeof input === 'string') ? input : (input && input.url) || '';
    } catch (e) { url = ''; }

    var method = 'GET';
    try {
      method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    } catch (e) { }

    if (method !== 'GET' || !url || !isApi(url)) {
      return nativeFetch(input, init);
    }

    var db = load();
    var hit = db[url] || null;

    // 明确断网：不发请求，直接用上次的（省 2 秒空白）
    if (hit && navigator.onLine === false) {
      hint('当前离线，显示上次缓存的内容');
      return Promise.resolve(makeResponse(hit));
    }

    var live = nativeFetch(input, init).then(function (res) {
      // 成功就更新快照（不影响本次返回）
      try {
        if (res && res.ok) {
          var ct = (res.headers.get('content-type') || '');
          if (/json|javascript|text/i.test(ct) || ct === '') {
            res.clone().text().then(function (text) {
              if (!text || text.length > MAX_BODY) return;
              var db2 = load();
              db2[url] = { t: Date.now(), body: text, type: ct || 'application/json; charset=utf-8' };
              save(db2);
            })['catch'](function () { });
          }
        }
      } catch (e) { }
      return res;
    });

    if (!hit) return live;

    // 有缓存：赛跑，谁先到用谁
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve(makeResponse(hit));
        hint('网络较慢，先显示上次的内容');
      }, TIMEOUT);

      live.then(function (res) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      }, function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // 请求失败：有缓存就给缓存，没有才报错
        resolve(makeResponse(hit));
        hint('暂时连不上，显示上次缓存的内容');
      });
    });
  };

  /* ───────── 对外（调试用） ───────── */
  window.Snapshot = {
    info: function () {
      var db = load();
      var rows = [];
      for (var k in db) {
        if (!Object.prototype.hasOwnProperty.call(db, k)) continue;
        rows.push({
          url: k.length > 90 ? k.slice(0, 90) + '…' : k,
          kb: Math.round((db[k].body || '').length / 1024),
          ageMin: Math.round((Date.now() - (db[k].t || 0)) / 60000)
        });
      }
      if (console.table) console.table(rows); else console.log(rows);
      return rows;
    },
    clear: function () {
      try { localStorage.removeItem(KEY); } catch (e) { }
      return 'cleared';
    }
  };
})();
