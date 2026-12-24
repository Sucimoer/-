(function () {
  'use strict';

  if (window.__lySnapshot) return;
  window.__lySnapshot = true;
  if (typeof window.fetch !== 'function') return;

  var KEY = 'ly.snapshot.v1';
  var MAX_ENTRIES = 40;
  var MAX_BYTES = 3 * 1024 * 1024;
  var MAX_BODY = 512 * 1024;
  var TIMEOUT = 2200;

  var nativeFetch = window.fetch.bind(window);

  function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  function save(db) {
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
      try {
        var half = Object.keys(db).sort(function (a, b) { return (db[a].t || 0) - (db[b].t || 0); });
        for (var j = 0; j < Math.ceil(half.length / 2); j++) delete db[half[j]];
        localStorage.setItem(KEY, JSON.stringify(db));
      } catch (e2) { }
    }
  }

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

    if (hit && navigator.onLine === false) {
      hint('当前离线，显示上次缓存的内容');
      return Promise.resolve(makeResponse(hit));
    }

    var live = nativeFetch(input, init).then(function (res) {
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
        resolve(makeResponse(hit));
        hint('暂时连不上，显示上次缓存的内容');
      });
    });
  };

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
