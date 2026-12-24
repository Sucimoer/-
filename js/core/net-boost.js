(function () {
  'use strict';

  if (window.__netBoost) return;

  var CFG = {
    maxConn: 6,
    prefetchAhead: 5,
    splitMin: 900 * 1024,
    splitParts: 3,
    cacheBytes: 192 * 1024 * 1024,
    reqTimeout: 25000,
    probeTimeout: 4000,
    capSafety: 0.78,
    directFirst: true,
    shardHosts: []
  };

  var now = (window.performance && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  function isProxied(u) {
    try {
      var a = new URL(u, location.href);
      return a.origin === location.origin && a.pathname === '/proxy';
    } catch (e) { return false; }
  }

  var shardTick = 0;
  function toProxy(u) {
    if (isProxied(u)) return u;
    if (!/^https?:/i.test(u)) return u;
    var origin = location.origin;
    if (!origin || origin === 'null' || !/^https?:/i.test(origin)) return u;
    var hosts = CFG.shardHosts;
    if (hosts && hosts.length) {
      var h = hosts[(shardTick++) % hosts.length].replace(/\/+$/, '');
      return h + '/proxy?url=' + encodeURIComponent(u);
    }
    return origin + '/proxy?url=' + encodeURIComponent(u);
  }

  var hostMode = {};
  var hostSpeed = {};

  try {
    var saved = JSON.parse(sessionStorage.getItem('nbHostMode') || '{}');
    if (saved && typeof saved === 'object') hostMode = saved;
  } catch (e) {}

  function saveHostMode() {
    try { sessionStorage.setItem('nbHostMode', JSON.stringify(hostMode)); } catch (e) {}
  }

  function hostOf(u) {
    try { return new URL(u, location.href).host; } catch (e) { return ''; }
  }

  function knownMode(u) {
    var h = hostOf(u);
    if (h && /(^|\.)mgtv\.com(:\d+)?$/i.test(h)) return 'proxy';
    return h ? hostMode[h] : 'proxy';
  }

  function channelOf(u) {
    var m = knownMode(u);
    if (m) return m;
    return CFG.directFirst ? 'direct' : 'proxy';
  }

  function setMode(u, mode) {
    var h = hostOf(u);
    if (!h) return;
    if (hostMode[h] === mode) return;
    hostMode[h] = mode;
    saveHostMode();
    if (window.console && console.info) {
      console.info('[net-boost] ' + h + ' → ' + (mode === 'direct' ? '直连' : '走代理'));
    }
  }

  function channelUrl(u) {
    return channelOf(u) === 'direct' ? u : toProxy(u);
  }

  function noteChannel(u, mode, bytes, ms) {
    var h = hostOf(u);
    if (!h || !bytes || !ms) return;
    var rec = hostSpeed[h] || (hostSpeed[h] = { d: 0, p: 0 });
    var rate = bytes / ms;
    if (mode === 'direct') rec.d = rec.d ? rec.d * 0.6 + rate * 0.4 : rate;
    else rec.p = rec.p ? rec.p * 0.6 + rate * 0.4 : rate;
  }

  var cache = new Map();
  var cacheOrder = [];
  var cacheBytes = 0;

  function cacheGet(u) { return cache.has(u) ? cache.get(u) : null; }

  function cachePut(u, buf) {
    if (!buf || !buf.byteLength || cache.has(u)) return;
    cache.set(u, buf);
    cacheOrder.push(u);
    cacheBytes += buf.byteLength;
    while (cacheBytes > CFG.cacheBytes && cacheOrder.length > 1) {
      var k = cacheOrder.shift();
      var v = cache.get(k);
      if (v) { cacheBytes -= v.byteLength; cache.delete(k); }
    }
  }

  function cacheClear() {
    cache.clear(); cacheOrder.length = 0; cacheBytes = 0;
  }

  var playlists = [];

  function resolveUri(base, u) {
    try { return new URL(u, base).href; } catch (e) { return u; }
  }

  function registerPlaylist(url, text) {
    if (!text || !/#EXTINF/i.test(text)) return;
    var vod = /#EXT-X-ENDLIST/i.test(text);
    var lines = text.split(/\r?\n/);
    var segs = [];
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t || t.charAt(0) === '#') continue;
      segs.push(resolveUri(url, t));
    }
    if (!segs.length) return;
    var rec = { url: url, segs: segs, vod: vod, index: new Map() };
    for (var j = 0; j < segs.length; j++) rec.index.set(segs[j], j);
    for (var k = playlists.length - 1; k >= 0; k--) {
      if (playlists[k].url === url) playlists.splice(k, 1);
    }
    playlists.push(rec);
    while (playlists.length > 6) playlists.shift();
  }

  function findPlaylist(segUrl) {
    for (var i = playlists.length - 1; i >= 0; i--) {
      if (playlists[i].index.has(segUrl)) return playlists[i];
    }
    return null;
  }

  var bpsEwma = 0;

  function noteSample(bytes, ms) {
    if (!bytes || !ms || ms < 60) return;
    var bw = bytes * 8 / (ms / 1000);
    bpsEwma = bpsEwma ? (bpsEwma * 0.65 + bw * 0.35) : bw;
    if (window.NetBoost) window.NetBoost.bps = Math.round(bpsEwma);
  }

  var aggBytes = 0;
  var aggT0 = now();
  var aggEwma = 0;

  function addBytes(n) { if (n > 0) aggBytes += n; }

  setInterval(function () {
    var t = now();
    var dt = t - aggT0;
    if (dt < 800) return;
    var rate = aggBytes * 8 / (dt / 1000);
    aggBytes = 0;
    aggT0 = t;
    if (rate > 0) aggEwma = aggEwma ? (aggEwma * 0.6 + rate * 0.4) : rate;
    if (window.NetBoost) window.NetBoost.bpsAgg = Math.round(aggEwma);
  }, 1000);

  function effBps() {
    if (aggEwma) return Math.max(aggEwma, bpsEwma);
    return bpsEwma ? bpsEwma * Math.min(CFG.maxConn, 4) * 0.85 : 0;
  }

  function httpErr(res) {
    var e = new Error('HTTP ' + res.status);
    e.code = res.status;
    e.status = res.status;
    return e;
  }

  function request(url, range, forcedMode) {
    var mode = forcedMode || channelOf(url);
    var probing = (mode === 'direct') && !knownMode(url);
    var limit = probing ? CFG.probeTimeout : CFG.reqTimeout;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, limit);
    var init = { credentials: 'omit', cache: 'no-store', signal: ctrl.signal };
    if (range) init.headers = { 'Range': 'bytes=' + range[0] + '-' + range[1] };
    var t0 = now();

    function again() {
      if (mode !== 'direct' || !CFG.directFirst) return null;
      if (forcedMode === 'proxy') return null;
      setMode(url, 'proxy');
      return request(url, range, 'proxy');
    }

    return fetch(channelUrl(url), init).then(function (res) {
      if (probing && res.ok) {
        clearTimeout(timer);
        timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, CFG.reqTimeout);
      }
      if (!res.ok) {
        var retryable = (mode === 'direct') && (res.status === 403 || res.status === 451 || res.status === 404);
        var r2 = retryable ? again() : null;
        clearTimeout(timer);
        if (r2) { try { res.body && res.body.cancel(); } catch (e) {} return r2; }
        throw httpErr(res);
      }
      if (mode === 'direct') setMode(url, 'direct');
      return { res: res, t0: t0, timer: timer, ctrl: ctrl, mode: mode };
    }, function (err) {
      clearTimeout(timer);
      var r2 = again();
      if (r2) return r2;
      throw err;
    });
  }

  function readBody(res, t0, onProgress, st) {
    if (!res.body || !res.body.getReader) {
      return res.arrayBuffer().then(function (buf) {
        var tEnd = now();
        addBytes(buf.byteLength);
        if (st) { st.loading.first = st.loading.first || tEnd; st.loaded = buf.byteLength; }
        return { buf: buf, t0: t0, tFirst: tEnd, tEnd: tEnd };
      });
    }
    var reader = res.body.getReader();
    var chunks = [];
    var total = 0;
    var tFirst = 0;
    function step() {
      return reader.read().then(function (r) {
        if (r.done) {
          var out = new Uint8Array(total);
          var off = 0;
          for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
          return { buf: out.buffer, t0: t0, tFirst: tFirst || t0, tEnd: now() };
        }
        if (!total) {
          tFirst = now();
          if (st) st.loading.first = tFirst;
        }
        chunks.push(r.value);
        total += r.value.length;
        addBytes(r.value.length);
        if (st) st.loaded = total;
        if (onProgress) { try { onProgress(total); } catch (e) {} }
        return step();
      });
    }
    return step();
  }

  function wholeFetch(url, onProgress) {
    return request(url, null).then(function (r) {
      return readBody(r.res, r.t0, onProgress).then(function (out) {
        clearTimeout(r.timer);
        noteSample(out.buf.byteLength, out.tEnd - out.t0);
        noteChannel(url, r.mode, out.buf.byteLength, out.tEnd - out.t0);
        return out;
      }, function (e) { clearTimeout(r.timer); throw e; });
    });
  }

  function rangeFetch(url, start, end) {
    return request(url, [start, end]).then(function (r) {
      if (r.res.status !== 206) {
        clearTimeout(r.timer);
        try { r.ctrl.abort(); } catch (e) {}
        try { r.res.body && r.res.body.cancel(); } catch (e) {}
        throw new Error('range-unsupported');
      }
      return readBody(r.res, r.t0).then(function (out) {
        clearTimeout(r.timer);
        return out.buf;
      });
    });
  }

  function splitFetch(url, total, t0) {
    var parts = CFG.splitParts;
    var size = Math.ceil(total / parts);
    var jobs = [];
    for (var i = 0; i < parts; i++) {
      var start = i * size;
      var end = Math.min(total - 1, start + size - 1);
      if (start > end) break;
      jobs.push(rangeFetch(url, start, end));
    }
    return Promise.all(jobs).then(function (chunks) {
      var bytes = 0, i;
      for (i = 0; i < chunks.length; i++) bytes += chunks[i].byteLength;
      if (bytes !== total) return wholeFetch(url);
      var out = new Uint8Array(total);
      var off = 0;
      for (i = 0; i < chunks.length; i++) {
        out.set(new Uint8Array(chunks[i]), off);
        off += chunks[i].byteLength;
      }
      var tEnd = now();
      noteSample(total, tEnd - t0);
      return { buf: out.buffer, t0: t0, tFirst: t0, tEnd: tEnd };
    }).catch(function () {
      return wholeFetch(url);
    });
  }

  var warmGets = 0;

  function fetchSegment(url, onProgress) {
    var t0 = now();
    return request(url, null).then(function (r) {
      var res = r.res;
      var len = Number(res.headers.get('content-length') || 0);
      var canRange = /bytes/i.test(String(res.headers.get('accept-ranges') || ''));
      var eager = warmGets < 3;
      var canSplit = (r.mode !== 'direct') && canRange;
      if (CFG.splitParts > 1 && canSplit &&
          (len > CFG.splitMin || (eager && len > 200 * 1024))) {
        warmGets++;
        clearTimeout(r.timer);
        try { r.ctrl.abort(); } catch (e) {}
        try { res.body && res.body.cancel(); } catch (e) {}
        return splitFetch(url, len, t0);
      }
      return readBody(res, r.t0, onProgress).then(function (out) {
        clearTimeout(r.timer);
        warmGets++;
        noteSample(out.buf.byteLength, out.tEnd - out.t0);
        noteChannel(url, r.mode, out.buf.byteLength, out.tEnd - out.t0);
        return out;
      }, function (e) { clearTimeout(r.timer); throw e; });
    });
  }

  var tasks = new Map();
  var queue = [];
  var active = 0;
  var seqNo = 0;

  function pump() {
    while (active < CFG.maxConn && queue.length) {
      var best = 0;
      for (var i = 1; i < queue.length; i++) {
        if (queue[i].prio < queue[best].prio ||
            (queue[i].prio === queue[best].prio && queue[i].seq < queue[best].seq)) best = i;
      }
      var rec = queue.splice(best, 1)[0];
      active++;
      (function (rec) {
        fetchSegment(rec.url).then(function (out) {
          cachePut(rec.url, out.buf);
          tasks.delete(rec.url);
          rec.resolve(out);
        }, function (err) {
          tasks.delete(rec.url);
          rec.reject(err);
        }).then(function () { active--; pump(); });
      })(rec);
    }
  }

  function getSegment(url, prio) {
    var t = tasks.get(url);
    if (t) {
      if (prio < t.prio) t.prio = prio;
      return t.promise;
    }
    var rec = { url: url, prio: prio || 3, seq: seqNo++ };
    rec.promise = new Promise(function (resolve, reject) {
      rec.resolve = resolve; rec.reject = reject;
    });
    tasks.set(url, rec);
    queue.push(rec);
    pump();
    return rec.promise;
  }

  function prefetchAhead(url) {
    var pl = findPlaylist(url);
    if (!pl || !pl.vod) return;
    var i = pl.index.get(url);
    if (i == null) return;
    for (var k = 1; k <= CFG.prefetchAhead; k++) {
      var next = pl.segs[i + k];
      if (!next) break;
      if (cache.has(next) || tasks.has(next)) continue;
      getSegment(next, 3).then(null, function () {});
    }
  }

  function dropQueue() {
    queue.length = 0;
    tasks.forEach(function (t) { try { t.reject(new Error('cancelled')); } catch (e) {} });
    tasks.clear();
  }

  function newStats() {
    return {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: 0, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 }
    };
  }

  function resetStats(st, t0) {
    st.aborted = false;
    st.loaded = 0;
    st.retry = 0;
    st.total = 0;
    st.chunkCount = 0;
    st.bwEstimate = Math.round(bpsEwma);
    st.loading.start = t0;
    st.loading.first = 0;
    st.loading.end = 0;
    st.parsing.start = 0;
    st.parsing.end = 0;
    return st;
  }

  function finishStats(st, bytes, tFirst, tEnd) {
    st.loaded = bytes;
    st.total = bytes;
    if (!st.chunkCount) st.chunkCount = 1;
    st.loading.first = st.loading.first || tFirst || st.loading.start;
    st.loading.end = tEnd || now();
    st.bwEstimate = Math.round(bpsEwma);
    return st;
  }

  var defaultLoader = null;
  function fallbackLoader(cfg) {
    var L = (window.Hls && window.Hls.DefaultConfig && window.Hls.DefaultConfig.loader);
    if (!L) return null;
    if (!defaultLoader) defaultLoader = new L(cfg || {});
    return defaultLoader;
  }

  function BoostLoader(config) {
    this.config = config || {};
    this.stats = newStats();
    this._dead = false;
  }

  BoostLoader.prototype.load = function (context, config, callbacks) {
    var url = context.url;
    var type = context.type;
    var t0 = now();
    var self = this;
    var st = resetStats(this.stats, t0);

    if (!/^https?:/i.test(url)) {
      var fb = fallbackLoader(config);
      if (fb) return fb.load(context, config, callbacks);
      callbacks.onError({ code: 0, text: 'unsupported scheme', type: 'networkError' }, context, null);
      return;
    }

    var isPlaylist = (type === 'manifest' || type === 'level' || /\.m3u8(\?|#|$)/i.test(url));

    if (isPlaylist) {
      var attempt = 0;
      var runPlaylist = function () {
        attempt++;
        return request(url, null).then(function (r) {
          return readBody(r.res, r.t0, null, st).then(function (out) {
            clearTimeout(r.timer);
            var text = '';
            try { text = new TextDecoder('utf-8').decode(new Uint8Array(out.buf)); } catch (e) {}
            registerPlaylist(url, text);
            noteSample(text.length, out.tEnd - out.t0);
            noteChannel(url, r.mode, text.length, out.tEnd - out.t0);
            callbacks.onSuccess(
              { url: url, data: text },
              finishStats(st, text.length, out.tFirst, out.tEnd),
              context, null
            );
          });
        }).catch(function (err) {
          if (self._dead) return;
          if (attempt < 3) {
            return new Promise(function (res) { setTimeout(res, 250 * attempt); }).then(runPlaylist);
          }
          callbacks.onError({
            code: err.status || 0,
            text: err.message || String(err),
            type: 'networkError'
          }, context, null);
        });
      };
      return runPlaylist();
    }

    var hit = cacheGet(url);
    if (hit) {
      var estMs = bpsEwma ? (hit.byteLength * 8 / bpsEwma) * 1000 : 300;
      var ms = Math.max(60, Math.min(estMs, 5000));
      st.loading.first = t0 + ms * 0.25;
      setTimeout(function () {
        if (self._dead) return;
        callbacks.onSuccess(
          { url: url, data: hit },
          finishStats(st, hit.byteLength, t0 + ms * 0.25, t0 + ms),
          context, null
        );
        prefetchAhead(url);
      }, 0);
      return;
    }

    var pending = getSegment(url, 1);
    prefetchAhead(url);

    pending.then(function (out) {
      if (self._dead) return;
      var data = out.buf;
      if (type === 'subtitle') {
        try { data = new TextDecoder('utf-8').decode(new Uint8Array(out.buf)); } catch (e) {}
      }
      callbacks.onSuccess(
        { url: url, data: data },
        finishStats(st, out.buf.byteLength, out.tFirst, out.tEnd),
        context, null
      );
      prefetchAhead(url);
    }, function (err) {
      if (self._dead) return;
      callbacks.onError({
        code: err.status || 0,
        text: err.message || String(err),
        type: 'networkError'
      }, context, null);
    });
  };

  BoostLoader.prototype.abort = function () {
  };

  BoostLoader.prototype.destroy = function () {
    this._dead = true;
  };

  function hookInstance(hls) {
    var E = (window.Hls && window.Hls.Events) || {};
    if (!hls || !hls.on || !E.FRAG_LOADED) return;

    var lastCap = -999;
    var warned = false;
    var forcedCap = -1;
    var slowStreak = 0;
    var fastStreak = 0;

    function applyCap(cap) {
      if (cap === lastCap) return;
      lastCap = cap;
      try { hls.autoLevelCapping = cap; } catch (e) {}
    }

    function adapt() {
      var bps = effBps();
      if (!bps) return;
      var levels = hls.levels || [];
      if (!levels.length) return;

      if (levels.length < 2) {
        var br0 = levels[0].bitrate || 0;
        if (br0 && bps < br0 * 1.05 && !warned) {
          warned = true;
          console.info('[net-boost] 当前线路实测 ' + (bps / 1e6).toFixed(2) +
            ' Mbps，片源码率 ' + (br0 / 1e6).toFixed(2) + ' Mbps —— 单码率无法降级，建议换线路');
        }
        return;
      }

      if (hls.autoLevelEnabled === false) return;

      var budget = bps * CFG.capSafety;
      var cap = -1;
      for (var i = 0; i < levels.length; i++) {
        var br = levels[i].bitrate || 0;
        if (!br || br <= budget) cap = i;
      }
      if (cap < 0) cap = 0;
      if (forcedCap >= 0 && cap > forcedCap) cap = forcedCap;
      applyCap(cap);
    }

    function watchSlow(e, data) {
      var frag = data && data.frag;
      if (!frag) return;
      var dur = frag.duration || 4;
      var st = frag.stats;
      var sec = (st && st.loading && st.loading.end && st.loading.start)
        ? (st.loading.end - st.loading.start) / 1000 : 0;
      var levels = hls.levels || [];
      if (!sec) return;

      if (sec > dur * 1.05) { slowStreak++; fastStreak = 0; }
      else { fastStreak++; slowStreak = 0; }

      if (levels.length > 1 && hls.autoLevelEnabled !== false) {
        if (slowStreak >= 2) {
          slowStreak = 0;
          var cur = hls.currentLevel >= 0 ? hls.currentLevel
            : (lastCap >= 0 ? lastCap : levels.length - 1);
          forcedCap = Math.max(0, cur - 1);
          console.info('[net-boost] 段下载 ' + sec.toFixed(1) + 's > 段时长 ' + dur.toFixed(1) +
            's，降到第 ' + (forcedCap + 1) + ' 档（共 ' + levels.length + ' 档）');
          applyCap(forcedCap);
        } else if (fastStreak >= 4 && forcedCap >= 0) {
          forcedCap = -1;
          fastStreak = 0;
        }
      }
      adapt();
    }

    hls.on(E.FRAG_LOADED, watchSlow);
    if (E.LEVEL_LOADED) hls.on(E.LEVEL_LOADED, adapt);
    if (E.FRAG_BUFFERED) hls.on(E.FRAG_BUFFERED, adapt);
  }

  function installHls() {
    var Real = window.Hls;
    if (!Real || typeof Real !== 'function') return false;
    if (window.__netBoostHls) return true;

    function BoostHls(cfg) {
      cfg = Object.assign({}, cfg || {});
      cfg.pLoader = BoostLoader;
      cfg.fLoader = BoostLoader;
      cfg.keyLoader = BoostLoader;
      var hls = new Real(cfg);
      hookInstance(hls);
      return hls;
    }

    ['isSupported', 'Events', 'ErrorTypes', 'ErrorDetails', 'DefaultConfig', 'version'].forEach(function (k) {
      try { BoostHls[k] = Real[k]; } catch (e) {}
    });

    window.Hls = BoostHls;
    window.__netBoostHls = true;
    return true;
  }

  function injectCss() {
    if (document.getElementById('boostCss')) return;
    var st = document.createElement('style');
    st.id = 'boostCss';
    st.textContent =
      '#vLoading.show{display:grid;animation:boostLdIn .18s ease .5s both}' +
      '@keyframes boostLdIn{from{opacity:0}to{opacity:1}}';
    document.head.appendChild(st);
  }

  function boot() {
    if (window.__netBoost) return;
    window.__netBoost = true;

    injectCss();

    if (typeof window.proxyUrl === 'function' && !window.__proxyUrlFixed) {
      var raw = window.proxyUrl;
      window.proxyUrl = function (u) {
        if (typeof u !== 'string') return u;
        return isProxied(u) ? u : raw(u);
      };
      window.__proxyUrlFixed = true;
    }

    window.NetBoost = {
      bps: 0,
      cfg: CFG,
      clear: cacheClear,
      dropQueue: dropQueue,
      setShards: function (list) {
        CFG.shardHosts = (list || []).filter(function (h) { return /^https?:\/\//i.test(h); });
        return CFG.shardHosts;
      },
      setChannel: function (host, mode) {
        if (host) { hostMode[host] = (mode === 'direct' ? 'direct' : 'proxy'); saveHostMode(); }
      },
      channels: function () { return { mode: hostMode, speed: hostSpeed }; },
      stats: function () {
        return {
          bpsMbps: +(effBps() / 1e6).toFixed(2),
          bpsOneConnMbps: +(bpsEwma / 1e6).toFixed(2),
          cacheMB: +(cacheBytes / 1048576).toFixed(1),
          playlists: playlists.length,
          activeConns: active,
          queued: queue.length,
          channel: hostMode,
          maxConn: CFG.maxConn,
          prefetchAhead: CFG.prefetchAhead
        };
      }
    };

    installHls();
  }

  function whenHls(cb) {
    if (window.Hls) return cb();
    if (window.__libReady && window.__libReady.then) {
      window.__libReady.then(function () {
        if (window.Hls) cb(); else poll(cb);
      }, function () { poll(cb); });
      return;
    }
    poll(cb);
  }

  function poll(cb) {
    var n = 0;
    var timer = setInterval(function () {
      if (window.Hls) { clearInterval(timer); cb(); }
      else if (++n > 300) clearInterval(timer);
    }, 100);
  }

  boot();
  whenHls(function () { installHls(); });
})();