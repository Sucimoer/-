/* 澪鸢 · 播放加速层  net-boost.js
 * 新增文件（2026-12-11）。不改任何既有页面/业务逻辑，全部靠「挂载」生效。
 * ---------------------------------------------------------
 * 实测结论（2026-12-11，营口 → yingshi.onrender.com）
 *   1. 经 /proxy 的链路：单条 HTTP/2 连接 ≈ 0.35–0.45 Mbps；同一条 h2 连接开 4 条流也不涨
 *   2. 片源 CDN 直连：单连接 ≈ 0.7–1.3 Mbps；3–4 条独立连接 ≈ 2.0–2.3 Mbps
 *   3. 片源码率普遍 0.8–1.3 Mbps —— 一条连接的速度刚好≈片源码率，
 *      缓冲被慢慢吃空 → 转 1–2 秒圈 → 追平 → 再吃空。卡的是链路，不是播放器性能。
 *
 * 因此本文件做的事：
 *   A. 预取并行：播第 i 段时，后台已经在下 i+1 ~ i+5 段（最多 6 条连接同时下）。
 *      hls.js 默认一段一段串行取，每一段都要空等一次 RTT；预取把这段等待叠起来用。
 *   B. 大分片按 Range 拆 3 路并行（≥900KB 才拆），起播更快、单段不容易被一条连接拖死。
 *   C. 真实带宽测量 → 自动压 autoLevelCapping：带宽不够时先降清晰度，而不是转圈；
 *      同时把真实耗时写回 hls.js 的 stats，ABR 才不是瞎猜。连续「段下载慢于段时长」还会硬性降一档。
 *   D. 通道择优（v2 新增）：片源 CDN 能直连就直连（少一跳 Render、省掉 ~1.6s TTFB），
 *      直连被墙 / 没开 CORS 就自动改走代理，并按域名记住结论，只试一次不反复浪费。
 *   E. 两个小修：
 *      · proxyUrl 二次包裹（原来回退代理会变成 /proxy?url=<本站 /proxy?url=…>，
 *        服务端直接 403 —— 也就是说「直连失败自动转代理」这条路其实一直没通）
 *      · 转圈遮罩延迟 0.5s 才出现，几百毫秒的抖动不再闪一下
 *
 * 可调参数在下面的 CFG 里，默认值按实测取的，不用改也能用。
 */
(function () {
  'use strict';

  if (window.__netBoost) return;

  var CFG = {
    maxConn: 6,               // 同时下载的分片数（实测 4 路 ≈281KB/s、8 路 ≈616KB/s，取 6 折中）
    prefetchAhead: 5,         // 向后预取几段（配合页面 60s 缓冲，把水位堆厚）
    splitMin: 900 * 1024,     // 单段超过这个大小才做 Range 拆分
    splitParts: 3,            // 拆几路
    cacheBytes: 192 * 1024 * 1024, // 预取缓存上限（内存）
    reqTimeout: 25000,        // 单条请求超时
    probeTimeout: 4000,       // 「第一次试直连」的超时：被墙的源要快速失败，不能干等 25 秒
    capSafety: 0.78,          // 只用掉实测带宽的 78% 来选码率
    directFirst: true,        // 直连片源优先，失败自动回退代理
    shardHosts: []            // 可选：多域名分流，例 ['https://p2.你的域名.com']（见交付说明）
  };

  var now = (window.performance && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  /* =========================================================
   * 0. 代理地址：幂等（修掉「代理套代理」）
   * =======================================================*/
  function isProxied(u) {
    try {
      var a = new URL(u, location.href);
      return a.origin === location.origin && a.pathname === '/proxy';
    } catch (e) { return false; }
  }

  var shardTick = 0;
  function toProxy(u) {
    if (isProxied(u)) return u;                       // 已经是本站代理，原样返回
    if (!/^https?:/i.test(u)) return u;               // blob: / data: / magnet: 不代理
    var origin = location.origin;
    if (!origin || origin === 'null' || !/^https?:/i.test(origin)) return u;
    var hosts = CFG.shardHosts;
    if (hosts && hosts.length) {
      var h = hosts[(shardTick++) % hosts.length].replace(/\/+$/, '');
      return h + '/proxy?url=' + encodeURIComponent(u);
    }
    return origin + '/proxy?url=' + encodeURIComponent(u);
  }

  /* =========================================================
   * 0.5 通道择优：直连 / 代理，自动选、按域名记住
   * ---------------------------------------------------------
   * 片源 CDN 若带 Access-Control-Allow-Origin: *（不少源都有），直连比绕 Render
   * 少一跳：TTFB 从 ~1.6s 降到 0.2–0.3s，而且不占 Render 那台小机器的出口。
   * 被墙 / 没开 CORS 的源直连会报 TypeError 或很快超时，这时就永久改走代理。
   * 结论存在 sessionStorage，换片、刷新都不再重复试错。
   * =======================================================*/
  var hostMode = {};    // host -> 'direct' | 'proxy'
  var hostSpeed = {};   // host -> { d: 直连平均 KB/ms, p: 代理平均 KB/ms }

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
    if (h && /(^|\.)mgtv\.com(:\d+)?$/i.test(h)) return 'proxy'; // 芒果 CDN 只认 mgtv Referer，浏览器直连必 400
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

  /* =========================================================
   * 1. 预取缓存（按 URL 存 ArrayBuffer，超量丢最旧的）
   * =======================================================*/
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

  /* =========================================================
   * 2. 清单登记：认出分片列表，才谈得上预取后面的段
   * =======================================================*/
  var playlists = [];   // { url, segs[], index: Map, vod: bool }

  function resolveUri(base, u) {
    try { return new URL(u, base).href; } catch (e) { return u; }
  }

  function registerPlaylist(url, text) {
    if (!text || !/#EXTINF/i.test(text)) return;          // 主清单没有分片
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
      if (playlists[k].url === url) playlists.splice(k, 1);   // 同一清单重挂时替换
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

  /* =========================================================
   * 3. 带宽测量
   * =======================================================*/
  var bpsEwma = 0;      // bits / s

  function noteSample(bytes, ms) {
    if (!bytes || !ms || ms < 60) return;
    var bw = bytes * 8 / (ms / 1000);
    bpsEwma = bpsEwma ? (bpsEwma * 0.65 + bw * 0.35) : bw;
    if (window.NetBoost) window.NetBoost.bps = Math.round(bpsEwma);
  }

  /* 上面这个是「单条连接」的测速。4 条连接同时下载时，单条只有总带宽的 1/4，
     拿它去选码率会严重低估。所以再统计一个「所有连接每秒真的收了多少字节」的
     聚合带宽，选清晰度以它为准。 */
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

  /* =========================================================
   * 4. 下载：单请求 / Range 拆分，全部带首字节时间
   * =======================================================*/
  function httpErr(res) {
    var e = new Error('HTTP ' + res.status);
    e.code = res.status;
    e.status = res.status;
    return e;
  }

  function request(url, range, forcedMode) {
    var mode = forcedMode || channelOf(url);
    var probing = (mode === 'direct') && !knownMode(url);   // 还没验证过直连 → 短超时快速试错
    var limit = probing ? CFG.probeTimeout : CFG.reqTimeout;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, limit);
    var init = { credentials: 'omit', cache: 'no-store', signal: ctrl.signal };
    if (range) init.headers = { 'Range': 'bytes=' + range[0] + '-' + range[1] };
    var t0 = now();

    function again() {
      if (mode !== 'direct' || !CFG.directFirst) return null;
      if (forcedMode === 'proxy') return null;
      setMode(url, 'proxy');                 // 记住结论，后面不再试
      return request(url, range, 'proxy');
    }

    return fetch(channelUrl(url), init).then(function (res) {
      if (probing && res.ok) {
        // 直连探测只限制「多久拿到响应头」，数据体按正常超时算，
        // 否则慢一点但能通的直连会被 4 秒误杀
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
      if (mode === 'direct') setMode(url, 'direct');   // 直连验证通过
      return { res: res, t0: t0, timer: timer, ctrl: ctrl, mode: mode };
    }, function (err) {
      clearTimeout(timer);
      var r2 = again();
      if (r2) return r2;
      throw err;
    });
  }

  /* 边读边记首字节时间，顺便把进度喂给 hls.js（有了进度它就不会误判超时） */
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
      if (r.res.status !== 206) {          // 源站/代理没按 Range 回，整段重取更稳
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
      if (bytes !== total) return wholeFetch(url);      // 尺寸对不上，退回单连接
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

  var warmGets = 0;   // 起播阶段的前几段：小段也拆开抢速度，之后按大小走

  function fetchSegment(url, onProgress) {
    var t0 = now();
    return request(url, null).then(function (r) {
      var res = r.res;
      var len = Number(res.headers.get('content-length') || 0);
      var canRange = /bytes/i.test(String(res.headers.get('accept-ranges') || ''));
      var eager = warmGets < 3;
      // 只有走「本站代理」（同源）才能加 Range 头；直连片源时自定义 Range 头会触发
      // CORS 预检（OPTIONS），片源 CDN 一般不放行 → 拆分反而全失败，所以直连不拆。
      var canSplit = (r.mode !== 'direct') && canRange;
      if (CFG.splitParts > 1 && canSplit &&
          (len > CFG.splitMin || (eager && len > 200 * 1024))) {
        // 段够大（或还在起播阶段）：丢掉这条单连接，改 3 路并行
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

  /* =========================================================
   * 5. 调度：全局并发上限 + 优先级（1 = 播放器正等着，3 = 预取）
   * =======================================================*/
  var tasks = new Map();   // url -> { url, prio, seq, promise, resolve, reject }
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
    if (!pl || !pl.vod) return;                     // 直播清单不预取
    var i = pl.index.get(url);
    if (i == null) return;
    for (var k = 1; k <= CFG.prefetchAhead; k++) {
      var next = pl.segs[i + k];
      if (!next) break;
      if (cache.has(next) || tasks.has(next)) continue;
      getSegment(next, 3).then(null, function () {});
    }
  }

  /* 换片/换线时把还在排队的任务清掉，别占着连接 */
  function dropQueue() {
    queue.length = 0;
    tasks.forEach(function (t) { try { t.reject(new Error('cancelled')); } catch (e) {} });
    tasks.clear();
  }

  /* =========================================================
   * 6. hls.js 自定义 Loader
   * ---------------------------------------------------------
   * 注意：hls.js 1.5 会把「loader.stats」直接挂到 frag.stats 上（frag.stats = loader.stats），
   * 并且主动去读 frag.stats.loading.start 做放弃判据。所以自定义 loader 必须自己
   * 维护 this.stats 这个对象（字段和官方 LoaderStats 一致），每次 load 就地重置+更新。
   * 之前只把 stats 当参数传给 onSuccess、实例上没有 this.stats，
   * 结果 hls 内部 _abandonRulesCheck 直接报 “Cannot read properties of undefined (reading 'loading')”。
   * =======================================================*/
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

    // 非 http(s)：离线缓存的 blob:、data: 等，交回 hls.js 原生 loader
    if (!/^https?:/i.test(url)) {
      var fb = fallbackLoader(config);
      if (fb) return fb.load(context, config, callbacks);
      callbacks.onError({ code: 0, text: 'unsupported scheme', type: 'networkError' }, context, null);
      return;
    }

    var isPlaylist = (type === 'manifest' || type === 'level' || /\.m3u8(\?|#|$)/i.test(url));

    if (isPlaylist) {
      // 清单是命门：一次偶发的 502/超时就会让整部片子起不来，所以这里自己重试 2 次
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

    // 分片 / 初始化段 / 密钥
    var hit = cacheGet(url);
    if (hit) {
      // 命中预取缓存：按实测带宽推定一个「合理耗时」上报，
      // 否则 hls.js 会以为网速无限，ABR 反而去挑最高码率。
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

    // 先登记「播放器正等着的这一段」（优先级 1），再去排后面的预取，
    // 顺序反了会让起播这一段排在预取后面，起播反而变慢。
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
    // 故意不中途取消：被 abort 的段多半是「缓冲满了」，留着继续下，
    // 下次还要用就是缓存命中，比重新排队、重新握手划算得多。
  };

  BoostLoader.prototype.destroy = function () {
    this._dead = true;
  };

  /* =========================================================
   * 7. 挂载到 hls.js：注入 loader + 按实测带宽压码率
   * =======================================================*/
  function hookInstance(hls) {
    var E = (window.Hls && window.Hls.Events) || {};
    if (!hls || !hls.on || !E.FRAG_LOADED) return;

    var lastCap = -999;
    var warned = false;
    var forcedCap = -1;      // 硬性降档（有直接的「这一档跟不上」证据）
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

      // 单码率：改不了清晰度，只在控制台留个证据，方便判断是哪条线路慢
      if (levels.length < 2) {
        var br0 = levels[0].bitrate || 0;
        if (br0 && bps < br0 * 1.05 && !warned) {
          warned = true;
          console.info('[net-boost] 当前线路实测 ' + (bps / 1e6).toFixed(2) +
            ' Mbps，片源码率 ' + (br0 / 1e6).toFixed(2) + ' Mbps —— 单码率无法降级，建议换线路');
        }
        return;
      }

      if (hls.autoLevelEnabled === false) return;   // 用户手选了清晰度就别抢方向盘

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

    /* 「这一段下得比它播得还慢」是最硬的卡顿证据：连撞 2 次就硬降一档，
       之后连续 4 段都很快再放开（不靠猜带宽）。 */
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
      cfg.pLoader = BoostLoader;      // 清单
      cfg.fLoader = BoostLoader;      // 分片（预取挂在这里）
      cfg.keyLoader = BoostLoader;    // 解密密钥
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

  /* =========================================================
   * 8. 转圈遮罩：延迟 0.5 秒再出现（瞬时抖动不再闪）
   * =======================================================*/
  function injectCss() {
    if (document.getElementById('boostCss')) return;
    var st = document.createElement('style');
    st.id = 'boostCss';
    st.textContent =
      '#vLoading.show{display:grid;animation:boostLdIn .18s ease .5s both}' +
      '@keyframes boostLdIn{from{opacity:0}to{opacity:1}}';
    document.head.appendChild(st);
  }

  /* =========================================================
   * 9. 启动
   * =======================================================*/
  function boot() {
    if (window.__netBoost) return;
    window.__netBoost = true;

    injectCss();

    // proxyUrl 幂等化（search.js 里的同名函数）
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
      /* 运行时切分流域名，不用改代码：
         NetBoost.setShards(['https://p2.你的域名.com','https://p3.你的域名.com']) */
      setShards: function (list) {
        CFG.shardHosts = (list || []).filter(function (h) { return /^https?:\/\//i.test(h); });
        return CFG.shardHosts;
      },
      /* 强制某个域名走直连 / 走代理（调试用）：NetBoost.setChannel('vip.ffzy-play8.com','direct') */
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

  boot();                                   // CSS / proxyUrl / NetBoost 立即生效
  whenHls(function () { installHls(); });    // Hls 就绪后再包一层
})();