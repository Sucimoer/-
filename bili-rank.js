'use strict';

const http = require('http');
const https = require('https');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const CACHE_FILE = path.join(__dirname, 'rank-cache.json');
const CACHE_VER = 4;
const TTL = 6 * 60 * 60 * 1000;
const TOP_N = 20;
const CONC = 6;
const STYLE_CONC = 5;
const REQ_TIMEOUT = 8000;

const PLATFORMS = [
  {
    id: 'bili', name: 'B站', desc: '哔哩哔哩番剧与影视排行',
    boards: [
      { key: 'anime',     name: '番剧',   type: 'bili', st: 1 },
      { key: 'guochuang', name: '国创',   type: 'bili', st: 4 },
      { key: 'movie',     name: '电影',   type: 'bili', st: 2 },
      { key: 'tv',        name: '电视剧', type: 'bili', st: 5 },
      { key: 'doc',       name: '纪录片', type: 'bili', st: 3 }
    ]
  },
  {
    id: 'douban', name: '豆瓣', desc: '豆瓣热门电影 / 剧集 / 动画 / 综艺',
    boards: [
      { key: 'movie',   name: '热门电影', type: 'douban', dt: 'movie', tag: '热门' },
      { key: 'tv',      name: '热门剧集', type: 'douban', dt: 'tv',    tag: '热门' },
      { key: 'anime',   name: '日本动画', type: 'douban', dt: 'tv',    tag: '日本动画' },
      { key: 'variety', name: '综艺',     type: 'douban', dt: 'tv',    tag: '综艺' },
      { key: 'doc',     name: '纪录片',   type: 'douban', dt: 'tv',    tag: '纪录片' }
    ]
  },
  {
    id: 'iqiyi', name: '爱奇艺', desc: '爱奇艺热播榜单',
    boards: [
      { key: 'movie',   name: '电影',   type: 'iqiyi', cid: 1 },
      { key: 'tv',      name: '电视剧', type: 'iqiyi', cid: 2 },
      { key: 'anime',   name: '动漫',   type: 'iqiyi', cid: 4 },
      { key: 'variety', name: '综艺',   type: 'iqiyi', cid: 6 },
      { key: 'doc',     name: '纪录片', type: 'iqiyi', cid: 3 }
    ]
  }
];

const PLATFORM_IDS = PLATFORMS.map(function (p) { return p.id; });

const SEARCH = [
  { id: 'huya',   name: '虎牙资源', url: 'https://www.huyaapi.com/api.php/provide/vod/' },
  { id: 'zy360',  name: '360资源',  url: 'https://360zy.com/api.php/provide/vod/' },
  { id: 'lzizy',  name: '量子资源', url: 'https://lzizy.net/api.php/provide/vod/' },
  { id: 'bdzy',   name: '百度云',   url: 'https://api.apibdzy.com/api.php/provide/vod/' },
  { id: 'ffzy',   name: '非凡资源', url: 'https://api.ffzyapi.com/api.php/provide/vod/' }
];

function fetchText(url, headers, timeout) {
  return new Promise(function (resolve, reject) {
    let done = false;
    const finish = function (err, val) { if (done) return; done = true; err ? reject(err) : resolve(val); };
    const mod = String(url).indexOf('https:') === 0 ? https : http;
    const opts = { headers: Object.assign({ 'User-Agent': UA, 'Accept': 'application/json,text/plain,*/*' }, headers || {}) };
    let req;
    try {
      req = mod.get(url, opts, function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let next;
          try { next = new URL(res.headers.location, url).toString(); } catch (e) { return finish(e); }
          return fetchText(next, headers, timeout).then(function (v) { finish(null, v); }, finish);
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

async function fetchJson(url, headers) {
  const text = await fetchText(url, headers, REQ_TIMEOUT);
  try { return JSON.parse(text); } catch (e) { throw new Error('返回不是 JSON'); }
}

function strictKey(s) {
  return String(s || '')
    .replace(/[（(\[【][^)）\]】]*[)）\]】]/g, '')
    .replace(/(国语|粤语|日语|英语|中配|中文配音|国配|台配|中字|中文字幕|双语|高清|蓝光|超清|完整版|未删减|HD|TC|TS|4K|1080P|720P)/gi, '')
    .replace(/[\s·:：\-—_.,，。!！?？'"“”‘’~～|\/\\]/g, '')
    .toLowerCase();
}
function looseKey(s) {
  return strictKey(s)
    .replace(/第[一二三四五六七八九十0-9]+[季部期]/g, '')
    .replace(/(番外篇|特别篇|剧场版|电影版)/g, '');
}

function matchScore(target, cand) {
  const a = strictKey(cand), b = strictKey(target);
  if (a && a === b) return 3;
  const la = looseKey(cand), lb = looseKey(target);
  if (la && la === lb) return 2;
  if (la.length > 2 && lb.length > 2) {
    const short = la.length <= lb.length ? la : lb;
    const long = la.length <= lb.length ? lb : la;
    if (long.indexOf(short) === 0 && long.length - short.length <= 4) return 1;
  }
  return 0;
}

function biliPic(u, w, h) {
  const s = String(u || '').replace(/^http:/, 'https:');
  if (!s) return '';
  if (!/hdslb\.com/.test(s)) return s;
  return s + '@' + w + 'w_' + h + 'h_1c.webp';
}

async function fetchBoard(board) {
  if (board.type === 'bili') return fetchBiliBoard(board);
  if (board.type === 'douban') return fetchDoubanBoard(board);
  if (board.type === 'iqiyi') return fetchIqiyiBoard(board);
  return [];
}

async function fetchBiliBoard(board) {
  const url = 'https://api.bilibili.com/pgc/web/rank/list?season_type=' + board.st + '&day=3';
  const json = await fetchJson(url, { 'Referer': 'https://www.bilibili.com/' });
  const list = (json && json.result && json.result.list) || [];
  const out = [];
  list.slice(0, TOP_N).forEach(function (v, i) {
    const title = String(v.title || '').trim();
    if (!title) return;
    out.push({
      rank: Number(v.rank) || (i + 1),
      title: title,
      seasonId: String(v.season_id || ''),
      pic: biliPic(v.cover, 480, 672),
      slide: biliPic(v.ss_horizontal_cover, 1920, 1080),
      rating: String(v.rating || ''),
      badge: String(v.badge || ''),
      styles: [],
      board: board.key
    });
  });
  return out;
}

async function fetchDoubanBoard(board) {
  const tag = board.tag || '热门';
  const url = 'https://movie.douban.com/j/search_subjects?type=' + board.dt +
    '&tag=' + encodeURIComponent(tag) + '&sort=recommend&page_limit=' + TOP_N + '&page_start=0';
  const json = await fetchJson(url, {
    'Referer': 'https://movie.douban.com/',
    'Accept': 'application/json'
  });
  const list = (json && json.subjects) || [];
  const out = [];
  list.slice(0, TOP_N).forEach(function (v, i) {
    const title = String(v.title || '').trim();
    if (!title) return;
    out.push({
      rank: i + 1,
      title: title,
      seasonId: '',
      pic: '',
      slide: '',
      rating: String(v.rate || ''),
      badge: '',
      styles: [],
      board: board.key
    });
  });
  return out;
}

async function fetchIqiyiBoard(board) {
  const url = 'https://pcw-api.iqiyi.com/search/recommend/list?channel_id=' + board.cid +
    '&data_type=1&mode=11&page_id=1&ret_num=' + TOP_N;
  const json = await fetchJson(url, { 'Referer': 'https://www.iqiyi.com/' });
  const list = (json && json.data && json.data.list) || [];
  const out = [];
  list.slice(0, TOP_N).forEach(function (v, i) {
    const title = String(v.name || v.title || '').trim();
    if (!title) return;
    out.push({
      rank: i + 1,
      title: title,
      seasonId: '',
      pic: '',
      slide: '',
      rating: '',
      badge: String(v.focus || '').slice(0, 10),
      styles: [],
      board: board.key
    });
  });
  return out;
}

async function fetchBiliStyles(seasonId) {
  if (!seasonId) return [];
  try {
    const json = await fetchJson('https://api.bilibili.com/pgc/view/web/season?season_id=' + seasonId,
      { 'Referer': 'https://www.bilibili.com/' });
    const r = (json && json.result) || {};
    const arr = Array.isArray(r.styles) ? r.styles : [];
    return arr.map(function (x) { return String(x).trim(); }).filter(Boolean).slice(0, 4);
  } catch (e) { return []; }
}

const matchMap = new Map();
let matchDirty = false;
const pendingMatch = new Map();

function slimVod(v) {
  return {
    vod_id: String(v.vod_id || ''),
    vod_name: String(v.vod_name || ''),
    vod_pic: String(v.vod_pic || ''),
    vod_pic_slide: String(v.vod_pic_slide || ''),
    vod_play_url: String(v.vod_play_url || ''),
    vod_remarks: String(v.vod_remarks || ''),
    vod_year: String(v.vod_year || ''),
    vod_area: String(v.vod_area || ''),
    vod_lang: String(v.vod_lang || ''),
    vod_score: String(v.vod_score || ''),
    vod_hits: String(v.vod_hits || ''),
    vod_time: String(v.vod_time || ''),
    type_id: String(v.type_id || ''),
    type_name: String(v.type_name || '')
  };
}

async function matchVod(title) {
  const k = looseKey(title);
  if (!k) return null;
  const hit = matchMap.get(k);
  if (hit) return hit.none ? null : hit;
  if (pendingMatch.has(k)) return pendingMatch.get(k);

  const p = (async function () {
    let best = null;
    for (let i = 0; i < SEARCH.length; i++) {
      const s = SEARCH[i];
      try {
        const sep = s.url.indexOf('?') >= 0 ? '&' : '?';
        const json = await fetchJson(s.url + sep + 'ac=videolist&wd=' + encodeURIComponent(title), null);
        const list = (json && json.list) || [];
        for (let n = 0; n < list.length; n++) {
          const sc = matchScore(title, list[n].vod_name);
          if (sc > 0 && (!best || sc > best.score)) {
            best = { src: s.id, srcName: s.name, vod: slimVod(list[n]), score: sc };
          }
        }
        if (best && best.score === 3) break;
      } catch (e) {  }
    }
    const rec = best || { none: true };
    matchMap.set(k, rec);
    matchDirty = true;
    pendingMatch.delete(k);
    return best;
  })();

  pendingMatch.set(k, p);
  return p;
}

const platState = {};
const indexByPlat = {};
let indexAll = new Map();
PLATFORMS.forEach(function (p) {
  platState[p.id] = { at: 0, boards: {}, miss: [] };
  indexByPlat[p.id] = new Map();
});

function rebuildIndex(platformId) {
  const src = platState[platformId];
  const m = new Map();
  if (src) {
    Object.keys(src.boards).forEach(function (bk) {
      (src.boards[bk] || []).forEach(function (it) {
        if (!it.vod) return;
        const k = looseKey(it.title);
        if (!k) return;
        const prev = m.get(k);
        if (!prev || it.rank < prev.rank) m.set(k, Object.assign({ board: bk, plat: platformId }, it));
      });
    });
  }
  indexByPlat[platformId] = m;

  const all = new Map();
  PLATFORM_IDS.forEach(function (pid) {
    indexByPlat[pid].forEach(function (it, k) {
      const prev = all.get(k);
      if (!prev || (it.rank < prev.rank)) all.set(k, it);
    });
  });
  indexAll = all;
}

const OLD_FILE = path.join(__dirname, 'bili-rank-cache.json');

function migrateFromV3() {
  try {
    if (!fs.existsSync(OLD_FILE)) return false;
    const obj = JSON.parse(fs.readFileSync(OLD_FILE, 'utf8'));
    if (!obj || !obj.boards) return false;
    let n = 0;
    Object.keys(obj.boards).forEach(function (bk) {
      (obj.boards[bk] || []).forEach(function (it) {
        const k = looseKey(it.title);
        if (!k) return;
        if (it.vod) {
          matchMap.set(k, { src: it.src, srcName: it.srcName, vod: slimVod(it.vod), score: it.mscore || 2 });
          n++;
        } else if (!matchMap.has(k)) {
          matchMap.set(k, { none: true });
        }
      });
    });
    const boards = {};
    Object.keys(obj.boards).forEach(function (bk) {
      boards[bk] = (obj.boards[bk] || []).map(function (it) { return Object.assign({}, it, { board: bk }); });
    });
    platState.bili = { at: Number(obj.at) || 0, boards: boards, miss: obj.miss || [] };
    rebuildIndex('bili');
    saveToDisk();
    console.log('[rank] 已从旧版缓存迁移：B站 ' + indexByPlat.bili.size + ' 部可播 / 片名库 ' + matchMap.size + ' 条');
    return true;
  } catch (e) {
    console.warn('[rank] 迁移旧缓存失败: ' + e.message);
    return false;
  }
}

function loadFromDisk() {
  try {
    if (!fs.existsSync(CACHE_FILE)) {
      if (migrateFromV3()) return;
      return;
    }
    const obj = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (!obj || obj.v !== CACHE_VER) {
      console.log('[rank] 缓存版本不匹配，将重新抓取');
      return;
    }
    if (obj.match && typeof obj.match === 'object') {
      Object.keys(obj.match).forEach(function (k) { matchMap.set(k, obj.match[k]); });
    }
    const ps = obj.plat || {};
    PLATFORM_IDS.forEach(function (pid) {
      const s = ps[pid];
      if (s && s.boards) {
        platState[pid] = { at: Number(s.at) || 0, boards: s.boards, miss: s.miss || [] };
      }
      rebuildIndex(pid);
    });
    const readyCount = PLATFORM_IDS.filter(function (pid) { return indexByPlat[pid].size > 0; }).length;
    console.log('[rank] 已从磁盘恢复榜单：' + readyCount + ' 个平台可用 / 合并 ' + indexAll.size + ' 部可播 / 片名库 ' + matchMap.size + ' 条');
  } catch (e) { console.warn('[rank] 读取缓存失败: ' + e.message); }
}

function saveToDisk() {
  try {
    const match = {};
    matchMap.forEach(function (v, k) { match[k] = v; });
    const plat = {};
    PLATFORM_IDS.forEach(function (pid) {
      plat[pid] = { at: platState[pid].at, boards: platState[pid].boards, miss: platState[pid].miss };
    });
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ v: CACHE_VER, plat: plat, match: match }), 'utf8');
    matchDirty = false;
  } catch (e) { console.warn('[rank] 写缓存失败: ' + e.message); }
}

const building = {};

async function refresh(platformId) {
  const plat = PLATFORMS.filter(function (p) { return p.id === platformId; })[0];
  if (!plat) throw new Error('未知平台：' + platformId);
  if (building[platformId]) return building[platformId];

  building[platformId] = (async function () {
    const t0 = Date.now();

    const boards = {};
    const errs = [];
    await Promise.all(plat.boards.map(async function (b) {
      try { boards[b.key] = await fetchBoard(b); }
      catch (e) { boards[b.key] = []; errs.push(b.name + ':' + e.message); }
    }));
    const totalItems = Object.keys(boards).reduce(function (n, k) { return n + boards[k].length; }, 0);
    console.log('[rank:' + platformId + '] 抓榜 ' + totalItems + ' 条' + (errs.length ? '（失败：' + errs.join(' / ') + '）' : ''));

    if (plat.id === 'bili') {
      const sidQueue = [];
      const seenSid = new Set();
      Object.keys(boards).forEach(function (bk) {
        boards[bk].forEach(function (it) {
          if (it.seasonId && !seenSid.has(it.seasonId)) { seenSid.add(it.seasonId); sidQueue.push(it); }
        });
      });
      let si = 0;
      const workers = new Array(Math.min(STYLE_CONC, sidQueue.length)).fill(0).map(async function () {
        while (si < sidQueue.length) {
          const it = sidQueue[si++];
          const st = await fetchBiliStyles(it.seasonId);
          if (st.length) it.styles = st;
        }
      });
      await Promise.all(workers);
    }

    const queue = [];
    const seen = new Set();
    Object.keys(boards).forEach(function (bk) {
      boards[bk].forEach(function (it) {
        const k = looseKey(it.title);
        if (!k || seen.has(k)) return;
        seen.add(k);
        queue.push(k);
      });
    });
    let qi = 0;
    await Promise.all(new Array(Math.min(CONC, Math.max(queue.length, 1))).fill(0).map(async function () {
      while (qi < queue.length) {
        const k = queue[qi++];
        const rec = matchMap.get(k);
        if (rec) continue;
        await matchVod(k);
      }
    }));

    const miss = [];
    Object.keys(boards).forEach(function (bk) {
      boards[bk] = boards[bk].map(function (it) {
        const rec = matchMap.get(looseKey(it.title));
        if (rec && !rec.none && rec.vod) {
          return Object.assign({}, it, {
            src: rec.src, srcName: rec.srcName, vod: rec.vod, mscore: rec.score,
            pic: it.pic || String(rec.vod.vod_pic || ''),
            slide: it.slide || String(rec.vod.vod_pic_slide || '')
          });
        }
        miss.push(it.title);
        return it;
      });
    });

    platState[platformId] = { at: Date.now(), boards: boards, miss: miss };
    rebuildIndex(platformId);
    saveToDisk();
    building[platformId] = null;

    console.log('[rank:' + platformId + '] 完成：' + indexByPlat[platformId].size + ' 部可播 / ' + queue.length + ' 个片名，耗时 ' + (Date.now() - t0) + 'ms');
    return {
      platform: platformId,
      matched: indexByPlat[platformId].size,
      total: queue.length,
      at: platState[platformId].at,
      costMs: Date.now() - t0
    };
  })();

  try { return await building[platformId]; }
  catch (e) { building[platformId] = null; throw e; }
}

function ensureFresh(platformId) {
  const s = platState[platformId];
  if (!s) return Promise.resolve(null);
  if (s.at && Date.now() - s.at < TTL) return Promise.resolve(null);
  if (building[platformId]) return building[platformId];
  return refresh(platformId).catch(function (e) {
    console.warn('[rank:' + platformId + '] 刷新失败: ' + e.message);
    return null;
  });
}

function start() {
  loadFromDisk();
  setTimeout(function () { ensureFresh('bili'); }, 1500);
  setTimeout(function () { ensureFresh('douban'); }, 30000);
  setTimeout(function () { ensureFresh('iqiyi'); }, 60000);
  const timer = setInterval(function () {
    PLATFORM_IDS.forEach(function (pid) { ensureFresh(pid); });
  }, 30 * 60 * 1000);
  if (timer.unref) timer.unref();
  console.log('[rank] 平台榜单已启动（' + PLATFORMS.map(function (p) { return p.name; }).join(' / ') + '，搜索源 ' + SEARCH.length + ' 个）');
}

function getIndexSync(platformId) {
  if (platformId && indexByPlat[platformId]) return indexByPlat[platformId];
  return indexAll;
}

function getStatus() {
  const plats = PLATFORMS.map(function (p) {
    const s = platState[p.id] || { at: 0, boards: {}, miss: [] };
    const idx = indexByPlat[p.id] || new Map();
    return {
      id: p.id,
      name: p.name,
      desc: p.desc,
      boardNames: p.boards.map(function (b) { return b.name; }),
      ready: idx.size > 0,
      building: !!building[p.id],
      at: s.at || 0,
      ageSec: s.at ? Math.floor((Date.now() - s.at) / 1000) : -1,
      matched: idx.size,
      missCount: (s.miss || []).length,
      boards: Object.keys(s.boards || {}).reduce(function (o, k) { o[k] = (s.boards[k] || []).length; return o; }, {})
    };
  });
  const at = plats.reduce(function (n, p) { return Math.max(n, p.at); }, 0);
  return {
    at: at,
    ageSec: at ? Math.floor((Date.now() - at) / 1000) : -1,
    matched: indexAll.size,
    platforms: plats,
    building: plats.some(function (p) { return p.building; })
  };
}

module.exports = {
  start: start,
  refresh: refresh,
  ensureFresh: ensureFresh,
  getIndexSync: getIndexSync,
  getStatus: getStatus,
  looseKey: looseKey,
  strictKey: strictKey,
  PLATFORMS: PLATFORMS,
  PLATFORM_IDS: PLATFORM_IDS
};
