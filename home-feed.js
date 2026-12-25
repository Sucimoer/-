'use strict';

const http = require('http');
const https = require('https');
const zlib = require('zlib');
const biliRank = require('./bili-rank.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const SOURCES = [
  { id: 'wujin', name: '无尽资源', url: 'https://api.wujinapi.com/api.php/provide/vod/' },
  { id: 'ffzy',  name: '非凡资源', url: 'https://api.ffzyapi.com/api.php/provide/vod/' },
  { id: 'zy360', name: '360资源',  url: 'https://360zy.com/api.php/provide/vod/' },
  { id: 'huya',  name: '虎牙资源', url: 'https://www.huyaapi.com/api.php/provide/vod/', pages: 3 }
];

const TYPE_PROBES = [
  { src: 'wujin', t: 6,  label: '动作片' },
  { src: 'wujin', t: 9,  label: '科幻片' },
  { src: 'wujin', t: 11, label: '剧情片' },
  { src: 'wujin', t: 29, label: '国产动漫' },
  { src: 'wujin', t: 30, label: '日韩动漫' }
];

const HOME_TTL = 9 * 60 * 1000;
const AUTO_REFRESH_MS = 8 * 60 * 1000;
const DETAIL_TTL = 30 * 60 * 1000;
const REQ_TIMEOUT = 4500;
const PAGES_PER_SOURCE = 1;
const PER_ROW = 14;
const MIN_ROW = 6;
const WARM_PER_ROW = 2;
const WARM_CONCURRENCY = 4;

function fetchText(url, timeout) {
  return new Promise(function (resolve, reject) {
    let done = false;
    const finish = function (err, val) { if (done) return; done = true; err ? reject(err) : resolve(val); };
    const mod = String(url).indexOf('https:') === 0 ? https : http;
    let req;
    try {
      req = mod.get(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json,text/plain,*/*' } }, function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let next;
          try { next = new URL(res.headers.location, url).toString(); } catch (e) { return finish(e); }
          return fetchText(next, timeout).then(function (v) { finish(null, v); }, finish);
        }
        if (res.statusCode !== 200) { res.resume(); return finish(new Error('HTTP ' + res.statusCode)); }
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          const buf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            let text;
            if (enc === 'gzip') text = zlib.gunzipSync(buf).toString('utf8');
            else if (enc === 'br') text = zlib.brotliDecompressSync(buf).toString('utf8');
            else if (enc === 'deflate') text = zlib.inflateSync(buf).toString('utf8');
            else text = buf.toString('utf8');
            finish(null, text.replace(/^\uFEFF/, ''));
          } catch (e) { finish(e); }
        });
      });
    } catch (e) { return finish(e); }
    req.setTimeout(timeout || REQ_TIMEOUT, function () { req.destroy(new Error('超时')); });
    req.on('error', function (e) { finish(e); });
  });
}

async function fetchJson(src, query) {
  const sep = src.url.indexOf('?') >= 0 ? '&' : '?';
  const text = await fetchText(src.url + sep + query, REQ_TIMEOUT);
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error('返回不是 JSON'); }
  return json;
}

function normName(s) {
  return String(s || '').replace(/\s+/g, '')
    .replace(/[（(\[【][^)）\]】]*[)）\]】]/g, '')
    .replace(/(国语|粤语|日语|英语|中字|中文字幕|高清|蓝光|超清|HD|TC|TS|4K|1080P|720P)$/gi, '')
    .toLowerCase();
}
function num(v) { const n = Number(v); return isNaN(n) ? 0 : n; }
function timeVal(v) { const t = Date.parse(String(v.vod_time || '').replace(/-/g, '/')); return isNaN(t) ? 0 : t; }

function toItem(v, src) {
  return {
    id: String(v.vod_id || ''),
    src: src.id,
    srcName: src.name,
    name: String(v.vod_name || '').trim(),
    pic: String(v.vod_pic || '').trim(),
    slide: String(v.vod_pic_slide || '').trim(),
    time: String(v.vod_time || ''),
    score: num(v.vod_score),
    hits: num(v.vod_hits),
    remarks: String(v.vod_remarks || '').trim(),
    typeName: String(v.type_name || '').trim(),
    year: String(v.vod_year || ''),
    area: String(v.vod_area || ''),
    lang: String(v.vod_lang || '')
  };
}

function badgeOf(it) {
  const r = it.remarks || '';
  const m = r.match(/全\s*\d+\s*[集话期]/);
  if (m) return { text: m[0].replace(/\s/g, ''), variant: 'done' };
  if (/更新至|更新到|连载/.test(r)) return { text: '更新中', variant: 'live' };
  if (it.score >= 9) return { text: it.score.toFixed(1) + ' 分', variant: 'hot' };
  if (it.score >= 8) return { text: it.score.toFixed(1) + ' 分', variant: 'score' };
  if (it.year && Number(it.year) >= 2026) return { text: '新', variant: 'new' };
  return null;
}

function coarseTags(it) {
  const t = String(it.typeName || '').split(/[,，]/)[0].trim();
  if (!t) return [];
  let k = t.replace(/(电影|动漫|综艺)$/, '').trim();
  if (k.length < 2) k = t;
  k = k.replace(/片$/, '').trim();
  if (k.length < 2) k = t;
  return [k];
}

function chipsOf(items) {
  const m = new Map();
  items.forEach(function (it) {
    (it.tags || it.styles || []).forEach(function (s) { m.set(s, (m.get(s) || 0) + 1); });
  });
  const sorted = Array.from(m.entries()).sort(function (a, b) { return b[1] - a[1]; });
  let out = sorted.filter(function (e) { return e[1] >= 2; }).slice(0, 10).map(function (e) { return e[0]; });
  if (!out.length) out = sorted.slice(0, 6).map(function (e) { return e[0]; });
  return out;
}

function isMovie(t)   { return /电影/.test(t) || (/片$/.test(t) && !/动画片|纪录片|预告片|伦理片/.test(t)); }
function isAnime(t)   { return /动漫|动画|漫剧/.test(t); }
function isDrama(t)   { return /剧/.test(t) && !/漫剧|短剧|影视解说/.test(t); }
function isVariety(t) { return /综艺|真人秀/.test(t); }

function rankFirst(list, boards) {
  const bs = Array.isArray(boards) ? boards : (boards ? [boards] : null);
  const hot = [], rest = [];
  list.forEach(function (x) {
    if (x.rankNo > 0 && bs && bs.indexOf(x.rankBoard) >= 0) hot.push(x);
    else rest.push(x);
  });
  hot.sort(function (a, b) { return (a.rankNo || 999) - (b.rankNo || 999); });
  rest.sort(function (a, b) { return timeVal(b) - timeVal(a); });
  return hot.concat(rest);
}

const byTime = a => a.slice().sort((x, y) => timeVal(y) - timeVal(x));

const ROW_DEFS = [
  { id: 'hot',     title: '人气热播', sub: '平台热榜优先',
    titleNew: '最新上架', subNew: '刚入库的排前面',
    pick: a => {
      const top = a.filter(x => x.rankNo > 0 && x.rankNo <= 6)
        .sort((p, q) => (p.rankNo - q.rankNo) || ((q.hits || 0) - (p.hits || 0)));
      const rest = a.filter(x => !(x.rankNo > 0 && x.rankNo <= 6) && x.hits > 0)
        .sort((p, q) => q.hits - p.hits);
      return top.concat(rest);
    },
    pickNew: a => byTime(a) },
  { id: 'movie',   title: '电影',     sub: '动作 · 科幻 · 剧情',
    pick: a => rankFirst(a.filter(x => isMovie(x.typeName)), 'movie'),
    pickNew: a => byTime(a.filter(x => isMovie(x.typeName))) },
  { id: 'anime',   title: '动漫',     sub: '日番 · 国漫',
    pick: a => rankFirst(a.filter(x => isAnime(x.typeName)), ['anime', 'guochuang']),
    pickNew: a => byTime(a.filter(x => isAnime(x.typeName))) },
  { id: 'drama',   title: '剧集',     sub: '国产 · 日韩 · 欧美',
    pick: a => rankFirst(a.filter(x => isDrama(x.typeName) && !isAnime(x.typeName)), 'tv'),
    pickNew: a => byTime(a.filter(x => isDrama(x.typeName) && !isAnime(x.typeName))) },
  { id: 'variety', title: '综艺',     sub: '真人秀 · 脱口秀',    pick: a => byTime(a.filter(x => isVariety(x.typeName))) },
  { id: 'recent',  title: '最近更新', sub: '全源最新入库',      pick: a => byTime(a) },
  { id: 'ongoing', title: '连载追更', sub: '正在更新的剧集',    pick: a => byTime(a.filter(x => /更新至|更新到/.test(x.remarks || ''))) },
  { id: 'score',   title: '口碑精选', sub: '有评分的优先',      pick: a => a.filter(x => x.score > 0).sort((x, y) => y.score - x.score) }
];

const SHELL_RULES = [
  { re: /^https?:\/\/[^/]*huyall\.com\/play\/([A-Za-z0-9_-]+)\/?$/i, to: 'https://hd.kuktxu.com/play/$1/index.m3u8' }
];

function unwrapUrl(u) {
  const s = String(u || '').trim();
  if (!s) return s;
  for (let i = 0; i < SHELL_RULES.length; i++) {
    const m = s.match(SHELL_RULES[i].re);
    if (m) return SHELL_RULES[i].to.replace('$1', m[1]);
  }
  return s;
}

function unwrapPlayUrl(raw) {
  return String(raw || '').split('$$$').map(function (line) {
    return line.split('#').map(function (seg) {
      const i = seg.lastIndexOf('$');
      if (i < 0) return unwrapUrl(seg);
      return seg.slice(0, i + 1) + unwrapUrl(seg.slice(i + 1));
    }).join('#');
  }).join('$$$');
}

const detailCache = new Map();

function pickDetail(v, src) {
  return {
    id: String(v.vod_id || ''),
    src: src.id,
    srcName: src.name,
    name: String(v.vod_name || '').trim(),
    pic: String(v.vod_pic || '').trim(),
    score: num(v.vod_score),
    year: String(v.vod_year || ''),
    typeName: String(v.type_name || ''),
    area: String(v.vod_area || ''),
    lang: String(v.vod_lang || ''),
    remarks: String(v.vod_remarks || ''),
    content: String(v.vod_content || '').replace(/<[^>]+>/g, '').trim(),
    playFrom: String(v.vod_play_from || ''),
    playUrl: unwrapPlayUrl(v.vod_play_url)
  };
}

async function getDetail(srcId, vodId, force) {
  const key = srcId + '|' + vodId;
  const hit = detailCache.get(key);
  if (!force && hit && Date.now() - hit.at < DETAIL_TTL) return hit.data;

  const src = SOURCES.filter(s => s.id === srcId)[0];
  if (!src) throw new Error('未知片源：' + srcId);

  const json = await fetchJson(src, 'ac=detail&ids=' + encodeURIComponent(vodId));
  const list = Array.isArray(json.list) ? json.list : (Array.isArray(json.data) ? json.data : []);
  const v = list.filter(x => String(x.vod_id) === String(vodId))[0] || list[0];
  if (!v) throw new Error('这个片源没有该影片');
  if (!v.vod_play_url) throw new Error('该影片没有播放地址');

  const data = pickDetail(v, src);
  detailCache.set(key, { at: Date.now(), data: data });
  if (detailCache.size > 800) {
    const oldest = detailCache.keys().next().value;
    detailCache.delete(oldest);
  }
  return data;
}

const homeCacheMap = {};
let building = {};
const poolCache = {};

function cacheKey(platform, sort) { return String(platform || 'bili') + '|' + (sort === 'new' ? 'new' : 'hot'); }

async function buildHome(sort, platform) {
  const pf = platform || 'bili';
  const t0 = Date.now();
  const tasks = [];

  SOURCES.forEach(function (src) {
    const pages = src.pages || PAGES_PER_SOURCE;
    for (let pg = 1; pg <= pages; pg++) {
      tasks.push(fetchJson(src, 'ac=videolist&pg=' + pg).then(function (json) {
        const list = Array.isArray(json.list) ? json.list : [];
        return { ok: true, src: src, tag: 'recent', list: list };
      }, function (e) {
        return { ok: false, src: src, tag: 'recent', err: e.message, list: [] };
      }));
    }
  });

  TYPE_PROBES.forEach(function (p) {
    const src = SOURCES.filter(s => s.id === p.src)[0];
    if (!src) return;
    tasks.push(fetchJson(src, 'ac=videolist&t=' + p.t + '&pg=1').then(function (json) {
      const list = Array.isArray(json.list) ? json.list : [];
      return { ok: true, src: src, tag: p.label, list: list };
    }, function (e) {
      return { ok: false, src: src, tag: p.label, err: e.message, list: [] };
    }));
  });

  const results = await Promise.all(tasks);
  const costMs = Date.now() - t0;

  const stat = {};
  SOURCES.forEach(function (s) { stat[s.id] = { id: s.id, name: s.name, ok: false, count: 0, err: '', kinds: [] }; });
  results.forEach(function (r) {
    const st = stat[r.src.id];
    if (r.ok) {
      st.ok = true; st.count += r.list.length;
      if (r.tag !== 'recent' && r.list.length && st.kinds.indexOf(r.tag) < 0) st.kinds.push(r.tag);
    } else if (!st.err) st.err = r.err;
  });

  const map = new Map();
  results.forEach(function (r) {
    if (!r.ok) return;
    r.list.forEach(function (v) {
      const it = toItem(v, r.src);
      if (!it.name || !it.id) return;
      const key = normName(it.name) + '|' + it.year;
      const prev = map.get(key);
      if (!prev || timeVal(it) > timeVal(prev)) map.set(key, it);
    });
  });

  const all0 = Array.from(map.values());

  const rankIdx = biliRank.getIndexSync(pf);
  let rankInjected = 0;
  rankIdx.forEach(function (r) {
    if (!r.vod) return;
    const it = toItem(r.vod, { id: r.src, name: r.srcName });
    if (!it.name || !it.id) return;
    it.rankNo = r.rank || 0;
    it.rankBoard = r.board || '';
    it.styles = Array.isArray(r.styles) ? r.styles : [];
    if (r.pic) it.pic = r.pic;
    if (r.slide) it.slide = r.slide;
    const key = normName(it.name) + '|' + it.year;
    const prev = map.get(key);
    if (!prev) { map.set(key, it); rankInjected++; }
    else {
      prev.rankNo = it.rankNo;
      prev.rankBoard = it.rankBoard;
      if (it.styles.length) prev.styles = it.styles;
      if (r.pic) prev.pic = r.pic;
      if (r.slide) prev.slide = r.slide;
    }
  });

  const all = Array.from(map.values());
  poolCache[pf] = { all: all, at: Date.now(), meta: { stat: stat, rankInjected: rankInjected } };

  return assemble(all, sort, { t0: t0, stat: stat, rankInjected: rankInjected }, pf);
}

function assemble(all, sort, meta, platform) {
  const isNew = sort === 'new';
  const pf = platform || 'bili';
  const t0 = (meta && meta.t0) || Date.now();
  const stat = (meta && meta.stat) || {};
  const rankInjected = (meta && meta.rankInjected) || 0;

  const rows = [];
  const used = new Set();
  ROW_DEFS.forEach(function (def) {
    const pool = all.filter(x => !used.has(x.src + '|' + x.id));
    const picked = (isNew && def.pickNew) ? def.pickNew(pool) : def.pick(pool);
    if (picked.length < MIN_ROW) return;
    const items = picked.slice(0, PER_ROW).map(function (it) {
      used.add(it.src + '|' + it.id);
      const b = badgeOf(it);
      const tags = (it.styles && it.styles.length) ? it.styles : coarseTags(it);
      return {
        id: it.id, src: it.src, srcName: it.srcName,
        name: it.name, pic: it.pic, slide: it.slide,
        score: it.score, hits: it.hits, remarks: it.remarks, typeName: it.typeName,
        rankNo: it.rankNo || 0, rankBoard: it.rankBoard || '',
        styles: it.styles || [],
        tags: tags,
        year: it.year, area: it.area, lang: it.lang,
        badge: b ? b.text : '', badgeVariant: b ? b.variant : ''
      };
    });
    rows.push({
      id: def.id,
      title: (isNew && def.titleNew) ? def.titleNew : def.title,
      sub: (isNew && def.subNew) ? def.subNew : def.sub,
      total: picked.length, chips: chipsOf(items), items: items
    });
  });

  const rowItems = id => { const r = rows.filter(x => x.id === id)[0]; return r ? r.items : []; };
  const isClean = x => /hdslb\.com/.test(String(x.slide || x.pic || ''));
  let pool;
  if (isNew) {
    pool = all.filter(x => /^https?:\/\//.test(x.pic))
      .sort((a, b) => timeVal(b) - timeVal(a))
      .slice(0, 12)
      .sort((a, b) => (isClean(b) - isClean(a)) || (timeVal(b) - timeVal(a)));
  } else {
    pool = all.filter(x => x.rankNo > 0 && x.rankNo <= 10 && /^https?:\/\//.test(x.pic))
      .sort((a, b) => (isClean(b) - isClean(a)) || (a.rankNo - b.rankNo) || (timeVal(b) - timeVal(a)));
  }
  if (pool.length < 4) {
    pool = rowItems('movie').filter(x => x.src === 'wujin').concat(rowItems('movie'), rowItems('anime'));
  }
  if (pool.length < 4) pool = rowItems('recent');
  const hero = pool.slice(0, 6);

  const payload = {
    ok: true,
    platform: pf,
    sort: isNew ? 'new' : 'hot',
    at: new Date().toISOString(),
    costMs: Date.now() - t0,
    ttlSec: Math.floor(HOME_TTL / 1000),
    sources: Object.keys(stat).map(k => stat[k]),
    total: all.length,
    rankInjected: rankInjected,
    rank: biliRank.getStatus(),
    hero: hero,
    rows: rows
  };
  return payload;
}

function getHome(force, sort, platform) {
  const isNew = sort === 'new';
  const pf = platform || 'bili';
  const key = cacheKey(pf, isNew ? 'new' : 'hot');
  const cache = homeCacheMap[key] || { at: 0, payload: null };
  const pool = poolCache[pf];

  if (!force && cache.payload && Date.now() - cache.at < HOME_TTL) {
    return Promise.resolve(Object.assign({}, cache.payload, {
      cached: true,
      ageSec: Math.floor((Date.now() - cache.at) / 1000)
    }));
  }

  if (!force && pool && pool.all && Date.now() - pool.at < HOME_TTL) {
    try {
      const p = assemble(pool.all, isNew ? 'new' : 'hot', {
        t0: Date.now(), stat: pool.meta.stat, rankInjected: pool.meta.rankInjected
      }, pf);
      homeCacheMap[key] = { at: Date.now(), payload: p };
      return Promise.resolve(Object.assign({}, p, { cached: true, ageSec: 0 }));
    } catch (e) {  }
  }

  if (building[key]) return building[key];
  building[key] = buildHome(isNew ? 'new' : 'hot', pf).then(function (p) {
    homeCacheMap[key] = { at: Date.now(), payload: p };
    building[key] = null;
    if (!isNew) setImmediate(function () { warmUp(p); });
    return Object.assign({}, p, { cached: false, ageSec: 0 });
  }, function (e) {
    building[key] = null;
    const old = homeCacheMap[key];
    if (old && old.payload) {
      return Object.assign({}, old.payload, {
        cached: true, stale: true, err: String(e && e.message || e),
        ageSec: Math.floor((Date.now() - old.at) / 1000)
      });
    }
    throw e;
  });
  return building[key];
}

let refreshTimer = null;
let refreshStat = { at: 0, ok: false, err: '', runs: 0 };

function startAutoRefresh(intervalMs) {
  if (refreshTimer) return;
  const iv = Number(intervalMs) > 0 ? Number(intervalMs) : AUTO_REFRESH_MS;
  const tick = function () {
    getHome(true, 'hot', 'bili').then(function (p) {
      refreshStat = { at: Date.now(), ok: true, err: '', runs: refreshStat.runs + 1 };
      console.log('[home] 自动刷新完成 total=' + p.total + ' 行=' + (p.rows || []).length + ' 耗时=' + p.costMs + 'ms');
    }, function (e) {
      refreshStat = { at: Date.now(), ok: false, err: String(e && e.message || e), runs: refreshStat.runs + 1 };
      console.warn('[home] 自动刷新失败（继续用旧数据）: ' + refreshStat.err);
    });
  };
  setTimeout(tick, 5000);
  refreshTimer = setInterval(tick, iv);
  if (refreshTimer.unref) refreshTimer.unref();
  console.log('[home] 自动刷新已开启，间隔 ' + Math.round(iv / 60000) + ' 分钟');

  try {
    biliRank.start();
    biliRank.PLATFORM_IDS.forEach(function (pid) {
      biliRank.ensureFresh(pid).then(function (r) {
        if (!r) return;
        console.log('[rank:' + pid + '] 榜单就绪（' + r.matched + '/' + r.total + '）');
        if (homeCacheMap[pid + '|hot']) getHome(true, 'hot', pid).catch(function () {});
      }, function () {});
    });
  } catch (e) { console.warn('[rank] 启动失败: ' + e.message); }
}

let warming = false;

function warmUp(payload) {
  if (warming) return;
  warming = true;
  const targets = [];
  (payload.rows || []).forEach(function (row) {
    row.items.slice(0, WARM_PER_ROW).forEach(function (it) {
      const key = it.src + '|' + it.id;
      if (!detailCache.has(key)) targets.push({ src: it.src, id: it.id });
    });
  });

  let idx = 0;
  const workers = new Array(Math.min(WARM_CONCURRENCY, targets.length)).fill(0).map(async function () {
    while (idx < targets.length) {
      const t = targets[idx++];
      try { await getDetail(t.src, t.id, false); } catch (e) {  }
    }
  });
  Promise.all(workers).then(function () { warming = false; }, function () { warming = false; });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function handle(req, res, u) {
  const p = u.pathname;

  if (p === '/api/home') {
    const force = u.searchParams.get('force') === '1';
    const sort = u.searchParams.get('sort') === 'new' ? 'new' : 'hot';
    let platform = u.searchParams.get('platform') || 'bili';
    if (biliRank.PLATFORM_IDS.indexOf(platform) < 0) platform = 'bili';
    getHome(force, sort, platform).then(function (d) { sendJson(res, 200, d); }, function (e) {
      sendJson(res, 200, { ok: false, error: String(e && e.message || e) });
    });
    return true;
  }

  if (p === '/api/rank') {
    const platform = u.searchParams.get('platform') || '';
    if (u.searchParams.get('refresh') === '1' && platform) {
      biliRank.refresh(platform).then(function (r) {
        sendJson(res, 200, { ok: true, result: r, status: biliRank.getStatus() });
      }, function (e) {
        sendJson(res, 200, { ok: false, error: String(e && e.message || e) });
      });
      return true;
    }
    sendJson(res, 200, { ok: true, status: biliRank.getStatus() });
    return true;
  }

  if (p === '/api/detail') {
    const srcId = u.searchParams.get('src') || '';
    const vodId = u.searchParams.get('id') || '';
    if (!srcId || !vodId) { sendJson(res, 400, { ok: false, error: '缺少 src 或 id' }); return true; }
    getDetail(srcId, vodId, u.searchParams.get('force') === '1').then(function (d) {
      sendJson(res, 200, { ok: true, data: d });
    }, function (e) {
      sendJson(res, 200, { ok: false, error: String(e && e.message || e) });
    });
    return true;
  }

  if (p === '/api/home/health') {
    let warmCount = 0;
    detailCache.forEach(function () { warmCount++; });
    const ck = Object.keys(homeCacheMap);
    const newest = ck.reduce(function (best, k) {
      const c = homeCacheMap[k];
      return (!best || c.at > best.at) ? c : best;
    }, null);
    sendJson(res, 200, {
      ok: true,
      cachedKeys: ck,
      homeAgeSec: newest ? Math.floor((Date.now() - newest.at) / 1000) : -1,
      homeTtlSec: Math.floor(HOME_TTL / 1000),
      autoRefresh: {
        on: !!refreshTimer,
        intervalMin: Math.round(AUTO_REFRESH_MS / 60000),
        runs: refreshStat.runs,
        lastOk: refreshStat.ok,
        lastErr: refreshStat.err,
        lastAgeSec: refreshStat.at ? Math.floor((Date.now() - refreshStat.at) / 1000) : -1
      },
      detailCached: warmCount,
      warming: warming,
      rank: biliRank.getStatus(),
      sources: SOURCES.map(s => ({ id: s.id, name: s.name }))
    });
    return true;
  }

  return false;
}

module.exports = {
  handle: handle,
  getHome: getHome,
  getDetail: getDetail,
  startAutoRefresh: startAutoRefresh,
  SOURCES: SOURCES
};
