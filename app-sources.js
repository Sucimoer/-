/* =========================================================
 *  澪鸢 · App 视频源后端（平台搜索 + 官方流解析）
 *  ---------------------------------------------------------
 *  /api/app/providers                 返回可用平台通道
 *  /api/app/search?provider=&kw=      在平台自己的数据库里搜索
 *  /api/app/resolve?provider=&id=&url= 解析出可直接播放的 m3u8 / mp4
 *
 *  解析顺序：
 *    1) 平台官方接口（哔哩哔哩走 playurl，拿到混合音轨的 mp4）
 *    2) 直接扫描平台页面里的 m3u8 / mp4
 *    3) APP_PARSE_SERVICES 里的解析服务（逗号分隔，{url} 为占位符）
 *  解析服务返回的播放器页面里再深挖一次 iframe / JS 变量，最多两层。
 * =======================================================*/
'use strict';

const crypto = require('crypto');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();
const CACHEABLE_MEDIA = [];

/* ---------------- 通用工具 ---------------- */

function getCache(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.exp < Date.now()) { cache.delete(key); return null; }
  return hit.val;
}
function setCache(key, val) {
  cache.set(key, { val: val, exp: Date.now() + CACHE_TTL });
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

async function httpGet(url, opts) {
  opts = opts || {};
  const timeout = opts.timeout || 8000;
  const headers = Object.assign({
    'User-Agent': opts.ua || UA,
    'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  }, opts.headers || {});
  let ctl = null, timer = null;
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    ctl = AbortSignal.timeout(timeout);
  } else {
    ctl = new AbortController();
    timer = setTimeout(function () { ctl.abort(); }, timeout);
  }
  try {
    const res = await fetch(url, { headers: headers, redirect: 'follow', signal: ctl });
    const text = await res.text();
    return { status: res.status, text: text, url: res.url };
  } catch (e) {
    return { status: 0, text: '', url: url, error: e.message || String(e) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function httpPostJson(url, body, opts) {
  opts = opts || {};
  const timeout = opts.timeout || 8000;
  const headers = Object.assign({
    'User-Agent': opts.ua || UA,
    'Accept': 'application/json,text/plain,*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Content-Type': 'application/json'
  }, opts.headers || {});
  let ctl = null, timer = null;
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    ctl = AbortSignal.timeout(timeout);
  } else {
    ctl = new AbortController();
    timer = setTimeout(function () { ctl.abort(); }, timeout);
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: headers,
      body: typeof body === 'string' ? body : JSON.stringify(body || {}),
      redirect: 'follow',
      signal: ctl
    });
    const text = await res.text();
    return { status: res.status, text: text, url: res.url };
  } catch (e) {
    return { status: 0, text: '', url: url, error: e.message || String(e) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); })
    .replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCharCode(parseInt(n, 16)); });
}

function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function absUrl(base, href) {
  try { return new URL(decodeEntities(href), base).href; } catch (e) { return ''; }
}

/* 从 HTML 里按 href 规则抓「链接 + 标题」。标题优先级：img alt > title 属性 > 链接文字 */
function extractLinks(html, re, baseUrl) {
  const out = [];
  const seen = Object.create(null);
  const rx = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = rx.exec(html))) {
    const attrs = m[1];
    const hm = /href\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!hm) continue;
    const href = absUrl(baseUrl, hm[1]);
    if (!href || !re.test(href)) continue;
    if (seen[href]) continue;
    let title = '';
    const am = /alt\s*=\s*["']([^"']+)["']/i.exec(m[2]);
    if (am) title = stripTags(am[1]);
    if (!title) {
      const tm = /title\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (tm) title = stripTags(tm[1]);
    }
    if (!title) title = stripTags(m[2]);
    // 去掉站点后缀、播放按钮之类
    title = title.replace(/\s*[-_|—]\s*(爱奇艺|腾讯视频|优酷|芒果TV|哔哩哔哩|bilibili|搜狐视频|咪咕视频|1905电影网|央视网|PP视频).*$/i, '').trim();
    if (!title) continue;
    seen[href] = 1;
    out.push({ url: href, title: title });
  }
  return out;
}

function normalizeTitle(s) {
  return stripTags(s).replace(/\s+/g, ' ').trim();
}

function picFix(p) {
  if (!p) return '';
  let s = String(p).trim();
  if (s.indexOf('//') === 0) s = 'https:' + s;
  return s;
}

function remarkOf(item) {
  const parts = [];
  if (item.year) parts.push(String(item.year));
  if (item.remarks) parts.push(String(item.remarks));
  return parts.join(' · ').slice(0, 30);
}

/* ---------------- 各平台搜索适配 ---------------- */

async function searchIqiyi(kw) {
  const api = 'https://mesh.if.iqiyi.com/portal/lw/search/homePageV3?key=' + encodeURIComponent(kw) +
    '&pageNum=1&pageSize=20&source=1';
  const r = await httpGet(api, { headers: { Referer: 'https://so.iqiyi.com/' }, timeout: 8000 });
  if (r.status === 200 && r.text) {
    try {
      const j = JSON.parse(r.text);
      const d = (j && j.data) || {};
      const docs = d.docinfos || d.docs || d.list || d.items || [];
      const list = [];
      (Array.isArray(docs) ? docs : []).forEach(function (x) {
        if (!x) return;
        const id = String(x.tvId || x.tv_id || x.tvid || x.vid || x.albumId || x.albumid || x.playId || '');
        const pageUrl = x.videoUrl || x.pageUrl || x.url || '';
        const title = normalizeTitle(x.title || x.name || x.docTitle || x.albumTitle || '');
        if (!title) return;
        let pic = x.pic || x.imageUrl || x.cover || '';
        if (!pic && x.pics) pic = typeof x.pics === 'string' ? x.pics : (x.pics.pic || x.pics.large || '');
        list.push({
          id: id, title: title, pic: picFix(pic),
          year: (x.year && typeof x.year === 'object') ? (x.year.value || '') : (x.year || x.releaseDate || ''),
          remarks: x.duration || x.albumInfo || x.subTitle || '',
          desc: x.subTitle || x.subtitle || x.focus || x.desc || '',
          pageUrl: pageUrl
        });
      });
      if (list.length) return list;
      // 现在的接口把结果放在 data.templates[] 里，每条是 albumInfo
      const tpls = d.templates || [];
      (Array.isArray(tpls) ? tpls : []).forEach(function (t) {
        const a = t && (t.albumInfo || t.videoInfo || t.docInfo);
        if (!a || !a.title) return;
        let pageUrl = a.pageUrl || '';
        // playUrl 形如 qips://tvid=...;vid=<32位hex>;...，可以拼出视频页
        const vm = /vid=([0-9a-f]{16,})/i.exec(String(a.playUrl || ''));
        if (!pageUrl && vm) pageUrl = 'https://www.iqiyi.com/v_' + vm[1] + '.html';
        if (!pageUrl && t.docId) pageUrl = 'https://www.iqiyi.com/v_' + t.docId + '.html';
        if (!pageUrl) return;
        const tvM = /tvid=(\d+)/.exec(String(a.playUrl || ''));
        list.push({
          id: String(a.qipuId || (tvM && tvM[1]) || t.docId || ''),
          title: normalizeTitle(a.title),
          pic: picFix(a.img || a.imgH || a.pic || ''),
          year: (a.year && typeof a.year === 'object') ? (a.year.value || '') : (a.year || ''),
          remarks: a.siteName === '爱奇艺' || !a.siteName ? (a.channel || '') : a.siteName,
          desc: a.introduction || a.brief || a.subtitle || '',
          pageUrl: pageUrl
        });
      });
      if (list.length) return list;
    } catch (e) { /* 落回 HTML 搜索 */ }
  }
  // 兜底：官方搜索页抓链接
  const html = await httpGet('https://so.iqiyi.com/so/q_' + encodeURIComponent(kw), { timeout: 8000 });
  return extractLinks(html.text || '', /iqiyi\.com\/(?:v_[a-z0-9]+|a_[a-z0-9]+)\.html/i, 'https://so.iqiyi.com/')
    .slice(0, 20).map(function (x) {
      return { id: '', title: x.title, pic: '', year: '', remarks: '', desc: '', pageUrl: x.url };
    });
}

async function searchYoukuApi(kw) {
  const api = 'https://search.youku.com/api/search?keyword=' + encodeURIComponent(kw) + '&page=1&sort=relevance';
  const r = await httpGet(api, { timeout: 8000, headers: { Referer: 'https://so.youku.com/' } });
  if (r.status !== 200 || !r.text) return [];
  try {
    const j = JSON.parse(r.text);
    const found = [];
    const seen = Object.create(null);
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      const t = o.titleDTO && o.titleDTO.displayName;
      const link = o.leftButtonDTO && o.leftButtonDTO.action && o.leftButtonDTO.action.value;
      if (t && link && /v_show\/id_/i.test(link) && !seen[link]) {
        seen[link] = 1;
        found.push({
          id: String(o.showId || o.showid || ''),
          title: normalizeTitle(t),
          pic: picFix(o.img || o.thumb || (o.imgDTO && o.imgDTO.src) || ''),
          year: (o.yearDTO && o.yearDTO.displayName) || '',
          remarks: (o.episodeDTO && o.episodeDTO.displayName) || '',
          desc: (o.descDTO && o.descDTO.displayName) || '',
          pageUrl: link
        });
      }
      for (const k in o) walk(o[k]);
    })(j.pageComponentList);
    return found.slice(0, 20);
  } catch (e) { return []; }
}

async function searchMgtvApi(kw) {
  const api = 'https://mobileso.bz.mgtv.com/mobile/search/v1?q=' + encodeURIComponent(kw) + '&pn=0&pc=30';
  const r = await httpGet(api, { timeout: 8000, headers: { Referer: 'https://so.mgtv.com/' } });
  if (r.status !== 200 || !r.text) return [];
  try {
    const j = JSON.parse(r.text);
    const out = [];
    const seen = Object.create(null);
    ((j.data && j.data.contents) || []).forEach(function (c) {
      (c.data || []).forEach(function (it) {
        if (!it || !it.title || !it.clipId) return;
        const url = 'https://www.mgtv.com/b/' + it.clipId + '.html';
        if (seen[url]) return;
        seen[url] = 1;
        out.push({
          id: String(it.clipId),
          title: normalizeTitle(it.title),
          pic: picFix(it.img || ''),
          year: '',
          remarks: (it.desc && it.desc[0]) || '',
          desc: (it.desc || []).join(' '),
          pageUrl: url
        });
      });
    });
    return out.slice(0, 20);
  } catch (e) { return []; }
}

async function searchTencentApi(kw) {
  const api = 'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vversion_platform=2';
  const r = await httpPostJson(api, { query: kw, pageNum: 0, pageSize: 30 }, {
    timeout: 8000,
    headers: { Referer: 'https://v.qq.com/', Origin: 'https://v.qq.com' }
  });
  if (r.status === 200 && r.text) {
    try {
      const j = JSON.parse(r.text);
      const arr = (j && j.data && j.data.normalList && j.data.normalList.itemList) || [];
      const out = [];
      const seen = Object.create(null);
      arr.forEach(function (it) {
        const d = (it && it.doc) || {};
        const vi = (it && it.videoInfo) || {};
        const vd = vi.videoDoc || {};
        const dt = Number(d.dataType);
        if (!d.id || (dt !== 1 && dt !== 2)) return;
        const pageUrl = dt === 2
          ? 'https://v.qq.com/x/cover/' + d.id + '.html'
          : 'https://v.qq.com/x/page/' + d.id + '.html';
        if (seen[pageUrl]) return;
        const title = normalizeTitle(stripTags(vi.title || ''));
        if (!title) return;
        seen[pageUrl] = 1;
        const year = vi.year ? String(vi.year) : '';
        const remarks = [vi.typeName || '', year, vi.subTitle || ''].filter(Boolean).join(' · ');
        out.push({
          id: String(d.id),
          title: title,
          pic: picFix(vi.imgUrl || vi.playCover || vi.dynamicImgUrl || vd.headUrl || ''),
          year: year,
          remarks: remarks,
          desc: vi.descrip || vi.subTitle || vi.seriesTitle || '',
          pageUrl: pageUrl
        });
      });
      if (out.length) return out.slice(0, 20);
    } catch (e) { /* 落回 HTML 搜索 */ }
  }
  return searchHtml(kw, 'https://v.qq.com/x/search/?q=' + encodeURIComponent(kw),
    /(?:v|film)\.qq\.com\/(?:x\/cover\/[0-9A-Za-z]+\.html|x\/page\/[0-9A-Za-z]+\.html|detail\/[0-9A-Za-z]+\.html)/i,
    { site: 'v.qq.com', extra: '腾讯视频' });
}

async function searchBing(kw, site, re, extra) {
  // 注意：不要追加平台名之类的额外词，实测会把站内结果挤没
  const q = encodeURIComponent(('site:' + site + ' ' + kw).trim());
  const bases = ['https://cn.bing.com/search?q=', 'https://www.bing.com/search?q='];
  for (let i = 0; i < bases.length; i++) {
    const r = await httpGet(bases[i] + q, { timeout: 9000, headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } });
    if (r.status !== 200 || !r.text) continue;
    const links = [];
    const algos = r.text.match(/<li class="b_algo"[\s\S]*?<\/li>/gi) || [];
    for (let k = 0; k < algos.length; k++) {
      const hm = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(algos[k]);
      if (!hm) continue;
      const u = absUrl('https://www.bing.com/', hm[1]);
      if (!u || !re.test(u)) continue;
      let host = '';
      try { host = new URL(u).hostname.toLowerCase(); } catch (e) {}
      if (!(host === site || host.endsWith('.' + site))) continue;
      links.push({ url: u, title: stripTags(hm[2]) });
    }
    if (links.length) {
      return links.slice(0, 20).map(function (x) {
        return { id: '', title: x.title, pic: '', year: '', remarks: '', desc: '', pageUrl: x.url };
      });
    }
  }
  return [];
}

async function searchHtml(kw, url, re, opts) {
  const r = await httpGet(url, { timeout: (opts && opts.timeout) || 8000, headers: (opts && opts.headers) || {} });
  let links = [];
  if (r.status === 200 && r.text) links = extractLinks(r.text, re, url).slice(0, 20);
  if (!links.length && opts && opts.site) {
    // 平台搜索页多为 JS 渲染或带反爬，官方 HTML 抓不到时退回必应站内检索
    return searchBing(kw, opts.site, re, opts.extra);
  }
  return links.map(function (x) {
    return { id: '', title: x.title, pic: '', year: '', remarks: '', desc: '', pageUrl: x.url };
  });
}

async function searchBilibili(kw) {
  const api = 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' +
    encodeURIComponent(kw) + '&page=1&page_size=20&order=totalrank';
  const r = await httpGet(api, {
    timeout: 8000,
    headers: { Referer: 'https://search.bilibili.com/', Origin: 'https://search.bilibili.com', Cookie: 'buvid3=' + Math.random().toString(36).slice(2) + 'infoc' }
  });
  if (r.status === 200) {
    try {
      const j = JSON.parse(r.text);
      const arr = (j && j.data && j.data.result) || [];
      const list = [];
      arr.forEach(function (v) {
        if (!v || !v.bvid) return;
        let pic = v.pic || '';
        if (pic.indexOf('//') === 0) pic = 'https:' + pic;
        list.push({
          id: v.bvid,
          title: normalizeTitle(String(v.title || '').replace(/<[^>]+>/g, '')),
          pic: picFix(pic),
          year: v.pubdate ? String(new Date(v.pubdate * 1000).getFullYear()) : '',
          remarks: v.duration || '',
          desc: v.description || v.author || '',
          pageUrl: 'https://www.bilibili.com/video/' + v.bvid
        });
      });
      if (list.length) return list;
    } catch (e) {}
  }
  return searchHtml(kw, 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(kw),
    /bilibili\.com\/video\/(?:BV[0-9A-Za-z]+|av\d+)/i);
}

/* ---------------- 平台注册表 ----------------
 * hosts：允许解析的页面域名（防止被当成开放代理）
 * search：平台自己的搜索
 */
const PROVIDERS = {
  iqiyi: {
    name: '爱奇艺', hosts: ['iqiyi.com'],
    search: searchIqiyi
  },
  tencent: {
    name: '腾讯视频', hosts: ['v.qq.com', 'film.qq.com'],
    search: searchTencentApi
  },
  youku: {
    name: '优酷', hosts: ['v.youku.com'],
    search: searchYoukuApi
  },
  mgtv: {
    name: '芒果TV', hosts: ['mgtv.com'],
    search: searchMgtvApi
  },
  bilibili: {
    name: '哔哩哔哩', hosts: ['bilibili.com', 'b23.tv'],
    search: searchBilibili
  },
  sohu: {
    name: '搜狐视频', hosts: ['tv.sohu.com', 'sohu.com'],
    search: function (kw) {
      return searchHtml(kw, 'https://search.sohu.com/?keyword=' + encodeURIComponent(kw) + '&type=10002',
        /tv\.sohu\.com\/v\/[^"'#?]+\.html/i,
        { site: 'tv.sohu.com', extra: '搜狐视频' });
    }
  },
  migu: {
    name: '咪咕视频', hosts: ['miguvideo.com'],
    search: function (kw) {
      return searchHtml(kw, 'https://www.miguvideo.com/p/search?keyword=' + encodeURIComponent(kw),
        /miguvideo\.com\/(?:p\/detail|mgs\/mobile\/page)\/[0-9A-Za-z_]+/i,
        { site: 'miguvideo.com', extra: '咪咕视频' });
    }
  },
  m1905: {
    name: '1905电影网', hosts: ['1905.com'],
    search: function (kw) {
      return searchHtml(kw, 'https://www.1905.com/search/?q=' + encodeURIComponent(kw),
        /1905\.com\/(?:vod\/play\/|mdb\/film\/|vod\/)[0-9A-Za-z/_-]+\.s?html/i,
        { site: '1905.com', extra: '1905电影网' });
    }
  },
  cctv: {
    name: '央视网', hosts: ['cctv.com', 'cntv.cn'],
    search: function (kw) {
      return searchHtml(kw, 'https://search.cctv.com/search.php?qtext=' + encodeURIComponent(kw) + '&type=video',
        /(?:[a-z0-9.-]+\.)?(?:cctv\.com|cntv\.cn)\/\d{4}\/\d{2}\/\d{2}\/VID[EA][0-9A-Za-z]+\.shtml/i,
        { site: 'cctv.com', extra: '央视网' });
    }
  },
  pptv: {
    name: 'PP视频', hosts: ['pptv.com'],
    search: function (kw) {
      return searchHtml(kw, 'https://search.pptv.com/s_video?kw=' + encodeURIComponent(kw),
        /v\.pptv\.com\/show\/[0-9A-Za-z]+\.html/i,
        { site: 'v.pptv.com', extra: 'PP视频' });
    }
  }
};

/* ---------------- 解析 ---------------- */

const DEFAULT_PARSE_SERVICES = [
  'https://jx.xmflv.com/?url={url}',
  'https://jx.playerjy.com/?url={url}',
  'https://jx.qqwtt.com/?url={url}',
  'https://jx.jsonplayer.com/player/?url={url}',
  'https://jx.parwix.com:4433/player/?url={url}'
];
function parseServices() {
  const env = String(process.env.APP_PARSE_SERVICES || '').trim();
  const raw = env ? env.split(',') : DEFAULT_PARSE_SERVICES;
  return raw.map(function (s) { return s.trim(); }).filter(function (s) { return /^https?:\/\//i.test(s) && s.indexOf('{url}') >= 0; });
}

function unescapeJs(s) {
  return String(s || '')
    .replace(/\\u002[fF]/g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/\\u003[dD]/g, '=')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');
}

function findMediaUrl(text, baseUrl) {
  const t = unescapeJs(text);
  const re = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi;
  let m;
  while ((m = re.exec(t))) {
    const u = m[0];
    if (/\.(?:js|css|png|jpg|jpeg|webp|svg|ico)(?:\?|$)/i.test(u)) continue;
    return u;
  }
  // 相对路径的清单
  const rel = /["']([^"'\s<>]+?\.(?:m3u8)(?:\?[^"'\s<>]*)?)["']/i.exec(t);
  if (rel) return absUrl(baseUrl, rel[1]);
  return '';
}

function findIframes(text) {
  const out = [];
  const re = /<(?:iframe|frame)\b[^>]*src\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

async function extractFromPage(text, baseUrl, depth) {
  const direct = findMediaUrl(text, baseUrl);
  if (direct) return direct;
  if ((depth || 0) >= 2) return '';
  const frames = findIframes(text);
  for (let i = 0; i < frames.length; i++) {
    const u = absUrl(baseUrl, frames[i]);
    if (!u || !/^https?:\/\//i.test(u)) continue;
    // 只跟解析服务自己的播放器页，别把广告 iframe 也抓一遍
    const host = (function () { try { return new URL(u).hostname; } catch (e) { return ''; } })();
    const baseHost = (function () { try { return new URL(baseUrl).hostname; } catch (e) { return ''; } })();
    if (!host || (host !== baseHost && u.indexOf('url=') === -1)) continue;
    const r = await httpGet(u, { timeout: 7000, headers: { Referer: baseUrl } });
    if (r.status === 200 && r.text) {
      const found = await extractFromPage(r.text, r.url || u, (depth || 0) + 1);
      if (found) return found;
    }
  }
  return '';
}

async function resolveBilibili(item) {
  let bvid = item.id || '';
  if (!/^BV[0-9A-Za-z]+$/.test(bvid)) {
    const m = /(BV[0-9A-Za-z]+)/.exec(item.pageUrl || '');
    bvid = m ? m[1] : '';
  }
  if (!bvid) return { ok: false, error: '缺少 BV 号' };
  const hdr = { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com', Cookie: 'buvid3=' + Math.random().toString(36).slice(2) + 'infoc' };
  const v = await httpGet('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid), { headers: hdr, timeout: 8000 });
  if (v.status !== 200) return { ok: false, error: '获取视频信息失败（HTTP ' + v.status + '）' };
  let vj;
  try { vj = JSON.parse(v.text); } catch (e) { return { ok: false, error: '视频信息不是 JSON' }; }
  if (vj.code !== 0 || !vj.data) return { ok: false, error: vj.message || '获取视频信息失败' };
  const cid = vj.data.cid;
  let lastErr = '播放地址为空';
  for (const qn of [80, 64, 32]) {
    const purl = 'https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(bvid) +
      '&cid=' + encodeURIComponent(cid) + '&qn=' + qn + '&fnval=0&platform=html5&high_quality=1';
    const p = await httpGet(purl, { headers: hdr, timeout: 8000 });
    if (p.status !== 200) { lastErr = 'playurl HTTP ' + p.status; continue; }
    let pj;
    try { pj = JSON.parse(p.text); } catch (e) { lastErr = 'playurl 返回不是 JSON'; continue; }
    if (pj.code !== 0 || !pj.data) { lastErr = pj.message || 'playurl 失败'; continue; }
    const durl = pj.data.durl || [];
    if (durl.length && durl[0].url) {
      const u = durl[0].url;
      return { ok: true, url: /\.m3u8(\?|$)/i.test(u) ? proxyLocal(u) : u, type: /\.m3u8(\?|$)/i.test(u) ? 'hls' : 'mp4', from: 'bilibili', title: vj.data.title || '' };
    }
    lastErr = '需要登录或视频受限';
  }
  return { ok: false, error: lastErr };
}

// 直链外站地址原样返回，前端再决定直连/代理
function proxyLocal(u) { return u; }

async function resolveCctv(pageUrl) {
  const r = await httpGet(pageUrl, { timeout: 8000 });
  if (r.status !== 200 || !r.text) return null;
  const m = /videoCenterId["']?\s*,\s*["']([0-9a-f]{20,})["']/i.exec(r.text) ||
    /play\(\s*['"]([0-9a-f]{20,})['"]/i.exec(r.text) ||
    /guid\s*=\s*["']([0-9a-f]{20,})["']/i.exec(r.text);
  if (!m) return null;
  const api = await httpGet('https://vdn.apps.cntv.cn/api/getHttpVideoInfo.do?pid=' + m[1], { timeout: 8000 });
  if (api.status !== 200 || !api.text) return null;
  try {
    const j = JSON.parse(api.text);
    const u = j.hls_url || (j.manifest && j.manifest.hls_1 && j.manifest.hls_1[0] && j.manifest.hls_1[0].url) || '';
    if (u) return { ok: true, url: u, type: 'hls', from: 'cntv' };
  } catch (e) {}
  return null;
}

function mgtvTk2(did) {
  const s = 'did=' + did + '|pno=1030|ver=0.3.0301|clit=' + Math.floor(Date.now() / 1000);
  return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').split('').reverse().join('');
}

function mgtvVideoId(pageUrl, pageText) {
  const fromUrl = /\/b\/(\d+)\.html/i.exec(pageUrl || '');
  if (fromUrl) {
    // /b/<clipId>.html 的 clipId 不是 player 用的 video_id，下面优先用页面内的 videoId
  }
  const t = String(pageText || '');
  const m = /"videoId"\s*:\s*"?(\d+)/.exec(t) ||
    /videoId\s*:\s*['"](\d+)['"]/.exec(t) ||
    /"vid"\s*:\s*"?(\d+)/.exec(t) ||
    /vid\s*=\s*['"](\d+)['"]/.exec(t);
  if (m) return m[1];
  if (fromUrl) return fromUrl[1];
  return '';
}

async function resolveMgtv(item) {
  const pageUrl = String(item.pageUrl || '').trim();
  const page = await httpGet(pageUrl, { timeout: 8000, headers: { Referer: 'https://www.mgtv.com/' } });
  if (page.status !== 200 || !page.text) return { ok: false, error: '芒果页面获取失败（HTTP ' + page.status + '）' };
  const vid = mgtvVideoId(pageUrl, page.text);
  if (!vid) return { ok: false, error: '未在页面中找到 videoId' };

  const did = crypto.randomUUID();
  const tk = mgtvTk2(did);
  const hdr = { Referer: pageUrl, 'User-Agent': UA };
  const info = await httpGet('https://pcweb.api.mgtv.com/player/video?did=' + did + '&tk2=' + encodeURIComponent(tk) + '&video_id=' + vid, { headers: hdr, timeout: 8000 });
  if (info.status !== 200 || !info.text) return { ok: false, error: '芒果播放信息接口 HTTP ' + info.status };
  let ij;
  try { ij = JSON.parse(info.text); } catch (e) { return { ok: false, error: '芒果播放信息不是 JSON' }; }
  if (ij.code !== 200 || !ij.data || !ij.data.atc) return { ok: false, error: ij.msg || '芒果播放信息接口报错' };
  const pm2 = ij.data.atc.pm2;
  const tk2 = ij.data.atc.tk2 || tk;
  if (!pm2) return { ok: false, error: '芒果接口未返回 pm2' };

  const src = await httpGet('https://pcweb.api.mgtv.com/player/getSource?tk2=' + encodeURIComponent(tk2) + '&pm2=' + encodeURIComponent(pm2) + '&video_id=' + vid + '&type=pch5&src=intelmgtv', { headers: hdr, timeout: 8000 });
  if (src.status !== 200 || !src.text) return { ok: false, error: '芒果 getSource HTTP ' + src.status };
  let sj;
  try { sj = JSON.parse(src.text); } catch (e) { return { ok: false, error: '芒果 getSource 不是 JSON' }; }
  if (sj.code !== 200 || !sj.data) return { ok: false, error: sj.msg || '芒果 getSource 报错' };
  const domains = (sj.data.stream_domain || []).filter(function (d) { return /^https?:\/\//i.test(d); });
  const streams = (sj.data.stream || []).filter(function (s) { return s && s.url && String(s.vip) !== '1'; });
  if (!streams.length) return { ok: false, error: '芒果无可用清晰度（可能为会员内容）' };
  streams.sort(function (a, b) { return (Number(b.def) || 0) - (Number(a.def) || 0); });
  for (const s of streams) {
    const raw = String(s.url);
    const full = /^https?:\/\//i.test(raw) ? raw : (domains.length ? domains[0] + raw : 'http://web-disp.titan.mgtv.com' + raw);
    if (!full) continue;
    // getSource 给的 /atcl?... 是元数据入口，返回 JSON {info: 真实m3u8}，必须再取一次
    if (/\/atcl\?/i.test(raw)) {
      const meta = await httpGet(full, { headers: { Referer: 'https://www.mgtv.com/', 'User-Agent': UA }, timeout: 8000 });
      if (meta.status !== 200 || !meta.text) continue;
      let mj;
      try { mj = JSON.parse(meta.text); } catch (e) { continue; }
      const real = mj && (mj.info || mj.url || mj.playUrl);
      if (real && /^https?:\/\//i.test(String(real))) {
        return { ok: true, url: String(real), type: 'hls', from: 'mgtv', quality: s.standardName || '', bitrate: s.filebitrate || '' };
      }
      continue;
    }
    const isHls = /HLS|m3u8/i.test(String(s.fileformat || ''));
    return { ok: true, url: full, type: isHls ? 'hls' : 'mp4', from: 'mgtv', quality: s.standardName || '', bitrate: s.filebitrate || '' };
  }
  return { ok: false, error: '芒果未匹配到可播放清晰度' };
}

async function resolveTencent(item) {
  const pageUrl = String(item.pageUrl || '').trim();
  const page = await httpGet(pageUrl, { timeout: 8000, headers: { Referer: 'https://v.qq.com/' } });
  if (page.status !== 200 || !page.text) return { ok: false, error: '腾讯页面获取失败（HTTP ' + page.status + '）' };

  let vid = '';
  const pageIdMatch = /\/x\/page\/([a-z0-9]{8,})\.html/i.exec(pageUrl);
  if (pageIdMatch) {
    vid = pageIdMatch[1];
  } else {
    const m = /"vid"\s*:\s*"([a-z0-9]{8,})"/i.exec(page.text) ||
      /vid\s*[:=]\s*['"]([a-z0-9]{8,})['"]/i.exec(page.text) ||
      /"vids"\s*:\s*"([^"]+)"/i.exec(page.text);
    if (m) vid = String(m[1]).split(',')[0];
    if (!vid) {
      const m2 = /\/x\/cover\/([a-z0-9]{8,})\.html/i.exec(pageUrl);
      if (m2) vid = m2[1];
    }
  }
  if (!vid) return { ok: false, error: '腾讯页面未找到 vid' };

  const api = 'https://vv.video.qq.com/getinfo?vids=' + encodeURIComponent(vid) +
    '&platform=101001&charge=0&otype=json&defn=shd';
  const r = await httpGet(api, { timeout: 8000, headers: { Referer: pageUrl, 'User-Agent': UA } });
  if (r.status !== 200 || !r.text) return { ok: false, error: '腾讯 getinfo HTTP ' + r.status };
  let j;
  try {
    j = JSON.parse(String(r.text).replace(/^QZOutputJson=/, '').replace(/;\s*$/, ''));
  } catch (e) { return { ok: false, error: '腾讯 getinfo 返回非 JSON' }; }
  if (Number(j.code) !== 0) return { ok: false, error: j.msg || ('腾讯 getinfo code ' + j.code) };

  const vi = j.vl && j.vl.vi && j.vl.vi[0];
  if (!vi || !vi.ul || !Array.isArray(vi.ul.ui) || !vi.ul.ui.length) {
    return { ok: false, error: '腾讯未返回可用视频流' };
  }
  if (!vi.fvkey) return { ok: false, error: '腾讯未返回播放 key（可能是付费/VIP内容）' };

  const ui = vi.ul.ui.filter(function (x) { return x && x.url; })[0];
  if (!ui) return { ok: false, error: '腾讯未返回可用视频流' };
  let url = String(ui.url) + String(vi.fn || '');
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '腾讯返回的播放地址不合法' };
  // 腾讯 CDN 的 IP 节点证书不匹配，保留 http；浏览器经本地 /proxy 同源转发，不影响 HTTPS 页面
  url += (url.indexOf('?') >= 0 ? '&' : '?') + 'vkey=' + encodeURIComponent(vi.fvkey);
  return { ok: true, url: url, type: 'mp4', from: 'tencent', quality: vi.br ? (Number(vi.br) + 'kbps') : (vi.fs ? Math.round(Number(vi.fs) / 1024 / 1024) + 'MB' : '') };
}

let _ytdlpPath;
function findYtdlp() {
  if (_ytdlpPath !== undefined) return _ytdlpPath;
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const candidates = [];
  if (process.env.YTDLP_PATH) candidates.push(process.env.YTDLP_PATH);
  candidates.push(
    path.join(__dirname, 'bin', exe),
    path.join(__dirname, 'engine', exe),
    path.join(__dirname, 'yt-dlp', exe)
  );
  if (process.platform === 'win32') {
    candidates.push('F:\\yt-dlp\\.venv\\Scripts\\yt-dlp.exe', 'F:\\yt-dlp\\yt-dlp.cmd');
  }
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) { _ytdlpPath = c; return c; }
    } catch (e) {}
  }
  _ytdlpPath = exe;
  return exe;
}

function ytdlpJson(url, timeoutMs) {
  return new Promise(function (resolve) {
    let proc;
    try {
      proc = spawn(findYtdlp(), ['-J', '--no-warnings', '--no-playlist', '--skip-download', '--socket-timeout', '8', '--', url], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (e) { return resolve(null); }

    let out = '';
    let err = '';
    let done = false;
    let timer = null;
    function finish(v) {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { proc.kill(); } catch (e) {}
      resolve(v);
    }
    timer = setTimeout(function () { finish(null); }, timeoutMs || 15000);
    proc.on('error', function () { finish(null); });
    proc.stdout.on('data', function (d) {
      out += d.toString();
      if (out.length > 4 * 1024 * 1024) finish(null);
    });
    proc.stderr.on('data', function (d) {
      err += d.toString();
      if (err.length > 256 * 1024) err = err.slice(-256 * 1024);
    });
    proc.on('close', function (code) {
      if (done) return;
      if (code !== 0) return finish(null);
      try { finish(JSON.parse(out)); } catch (e) { finish(null); }
    });
  });
}

async function resolveWithYtdlp(pageUrl) {
  const info = await ytdlpJson(pageUrl, 14000);
  if (!info) return null;

  function kindOf(f) {
    const u = String(f.url || '');
    const p = String(f.protocol || '');
    const ext = String(f.ext || '');
    if (/m3u8/i.test(p) || /\.m3u8(\?|$)/i.test(u) || ext === 'm3u8') return 'hls';
    return 'mp4';
  }
  function hasAudio(f) { return !!(f.acodec && f.acodec !== 'none'); }
  function hasVideo(f) { return !!(f.vcodec && f.vcodec !== 'none'); }
  function score(f) {
    return (Number(f.height) || 0) * 100000 + (Number(f.tbr) || Number(f.abr) || 0) * 100;
  }

  const withUrl = (Array.isArray(info.formats) ? info.formats : []).filter(function (f) {
    return f && f.url && /^https?:\/\//i.test(String(f.url));
  });
  if (!withUrl.length) {
    if (info.url && /^https?:\/\//i.test(String(info.url))) {
      return { ok: true, url: String(info.url), type: /\.m3u8(\?|$)/i.test(String(info.url)) ? 'hls' : 'mp4', from: 'yt-dlp', quality: info.format_note || '' };
    }
    return null;
  }

  const hls = withUrl.filter(function (f) { return kindOf(f) === 'hls'; });
  const hlsAudio = hls.filter(hasAudio);
  const combined = withUrl.filter(function (f) { return hasAudio(f) && hasVideo(f); });
  const pool = hlsAudio.length ? hlsAudio : (combined.length ? combined : (hls.length ? hls : withUrl));
  pool.sort(function (a, b) { return score(b) - score(a); });
  const f = pool[0];
  if (!f) return null;
  const type = kindOf(f);
  return {
    ok: true,
    url: String(f.url),
    type: type,
    from: 'yt-dlp',
    quality: f.format_note || (f.height ? f.height + 'p' : '') || f.format_id || ''
  };
}

async function probeMedia(url, type, referer) {
  const headers = {
    'User-Agent': UA,
    'Accept': '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Range': 'bytes=0-4095'
  };
  try {
    const u = new URL(url);
    if (u.hostname === 'mgtv.com' || u.hostname.endsWith('.mgtv.com')) {
      headers.Referer = 'https://www.mgtv.com/';
      headers.Origin = 'https://www.mgtv.com';
    } else if (referer) {
      const ref = new URL(referer).origin + '/';
      headers.Referer = ref;
      headers.Origin = ref.replace(/\/$/, '');
    }
  } catch (e) {}

  let res;
  try {
    res = await fetch(url, {
      headers: headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(6000)
    });
  } catch (e) {
    return { ok: false, error: '预检请求失败：' + (e.message || e) };
  }

  const status = res.status;
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  let snippet = '';
  try {
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const chunk = await reader.read();
      if (chunk && chunk.value) snippet = Buffer.from(chunk.value).toString('utf8', 0, Math.min(chunk.value.length, 2048));
      try { await reader.cancel(); } catch (e) {}
    } else {
      snippet = String(await res.text()).slice(0, 2048);
    }
  } catch (e) {}

  if (status !== 200 && status !== 206) {
    return { ok: false, status: status, error: '预检 HTTP ' + status };
  }

  const isHls = type === 'hls' || /\.m3u8(\?|#|$)/i.test(url);
  if (isHls) {
    if (!/#EXTM3U/i.test(snippet)) return { ok: false, status: status, error: '预检返回的不是 HLS 清单' };
    return { ok: true, status: status, contentType: ct };
  }

  if (ct && !/^video\//i.test(ct) && !/octet-stream|mp4|mpegurl/i.test(ct)) {
    return { ok: false, status: status, error: '预检内容类型不是视频：' + ct };
  }
  if (!snippet && status !== 206) return { ok: false, status: status, error: '预检未返回视频数据' };
  return { ok: true, status: status, contentType: ct };
}

async function resolveProviderRaw(providerId, item) {
  const P = PROVIDERS[providerId];
  if (!P) return { ok: false, error: '未知通道：' + providerId };
  const pageUrl = String(item.pageUrl || '').trim();
  let pageHost = '';
  try { pageHost = new URL(pageUrl).hostname.toLowerCase(); } catch (e) {}
  if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return { ok: false, error: '缺少平台页面地址' };
  if (!P.hosts.some(function (h) { return pageHost === h || pageHost.endsWith('.' + h); })) {
    return { ok: false, error: '页面地址不属于 ' + P.name };
  }

  if (providerId === 'bilibili') return resolveBilibili(item);
  if (providerId === 'cctv') {
    const c = await resolveCctv(pageUrl);
    if (c) return c;
  }
  if (providerId === 'mgtv') {
    const mg = await resolveMgtv(item);
    if (mg && mg.ok) return mg;
    // 芒果解析失败时继续尝试页面直链与解析服务
  }
  if (providerId === 'tencent') {
    const tq = await resolveTencent(item);
    if (tq && tq.ok) return tq;
    // 腾讯公开内容官方接口失败时继续尝试页面直链、解析服务与 yt-dlp
  }

  // 1) 平台页面里如果已经带了直链，直接用
  const page = await httpGet(pageUrl, { timeout: 8000, headers: { Referer: 'https://' + providerId + '.com/' } });
  if (page.status === 200 && page.text) {
    const direct = findMediaUrl(page.text, pageUrl);
    if (direct && /\.m3u8(\?|$)|\.mp4(\?|$)/i.test(direct)) {
      return { ok: true, url: direct, type: /\.m3u8(\?|$)/i.test(direct) ? 'hls' : 'mp4', from: 'page' };
    }
  }

  // 2) 并行请求解析服务，谁先吐直链用谁
  const services = parseServices();
  const tasks = services.map(function (tpl) {
    const parseUrl = tpl.replace('{url}', encodeURIComponent(pageUrl));
    return (async function () {
      const r = await httpGet(parseUrl, { timeout: 9000, headers: { Referer: pageUrl } });
      if (r.status !== 200 || !r.text) return null;
      const media = await extractFromPage(r.text, r.url || parseUrl, 0);
      if (!media) return null;
      let host = '';
      try { host = new URL(parseUrl).hostname; } catch (e) {}
      return { ok: true, url: media, type: /\.m3u8(\?|$)/i.test(media) ? 'hls' : (media.indexOf('.mp4') >= 0 ? 'mp4' : 'hls'), from: host };
    })();
  });

  // 3) 公开可播内容的通用兜底：yt-dlp 按平台页面解析可用流（不传 cookie，不做付费/VIP 绕过）
  tasks.push(resolveWithYtdlp(pageUrl).then(function (r) {
    return r && r.ok ? r : null;
  }).catch(function () { return null; }));

  const results = await Promise.race([
    Promise.any(tasks.map(function (p) { return p.catch(function () { return null; }); }))
      .catch(function () { return null; }),
    new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 16000); })
  ]);
  if (results) return results;
  return { ok: false, error: '所有解析通道均未返回播放地址（可能是 VIP / 付费内容或解析服务失效）' };
}

async function resolveProvider(providerId, item) {
  const result = await resolveProviderRaw(providerId, item);
  if (!result || !result.ok || !result.url) return result;
  const checked = await probeMedia(result.url, result.type, item && item.pageUrl);
  if (!checked.ok) {
    return {
      ok: false,
      error: '解析出的播放地址预检失败：' + checked.error,
      from: result.from,
      type: result.type
    };
  }
  return Object.assign({}, result, {
    verified: true,
    probeStatus: checked.status,
    probeType: checked.contentType || ''
  });
}

/* ---------------- HTTP 接口 ---------------- */

function json(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

function hostOk(host) {
  if (!host) return false;
  return !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$)/i.test(host);
}

async function handle(req, res, url) {
  const sub = url.pathname.replace(/^\/api\/app\/?/, '');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Content-Length': '0' });
    return res.end();
  }
  if (req.method !== 'GET') return json(res, 405, { ok: false, error: '只接受 GET' });

  if (sub === 'providers') {
    const list = Object.keys(PROVIDERS).map(function (id) { return { id: id, name: PROVIDERS[id].name }; });
    return json(res, 200, { ok: true, providers: list, parseServices: parseServices().length });
  }

  if (sub === 'search') {
    const provider = String(url.searchParams.get('provider') || '').toLowerCase();
    const kw = String(url.searchParams.get('kw') || '').trim();
    if (!PROVIDERS[provider]) return json(res, 400, { ok: false, error: '未知通道：' + provider });
    if (!kw) return json(res, 400, { ok: false, error: '缺少关键词' });
    if (kw.length > 60) return json(res, 400, { ok: false, error: '关键词过长' });

    const ck = 's|' + provider + '|' + kw;
    const hit = getCache(ck);
    if (hit) return json(res, 200, { ok: true, cached: true, provider: provider, name: PROVIDERS[provider].name, list: hit });

    let rows = [];
    try { rows = await PROVIDERS[provider].search(kw); } catch (e) { rows = []; }
    const list = (rows || []).map(function (r) {
      return {
        vod_id: r.id || '',
        vod_name: r.title,
        vod_pic: r.pic || '',
        vod_year: r.year || '',
        vod_remarks: r.remarks || '',
        vod_content: r.desc || '',
        type_name: PROVIDERS[provider].name,
        _appProvider: provider,
        _pageUrl: r.pageUrl || ''
      };
    });
    setCache(ck, list);
    return json(res, 200, { ok: true, provider: provider, name: PROVIDERS[provider].name, list: list });
  }

  if (sub === 'resolve') {
    const provider = String(url.searchParams.get('provider') || '').toLowerCase();
    const id = String(url.searchParams.get('id') || '').trim();
    const pageUrl = String(url.searchParams.get('url') || '').trim();
    if (!PROVIDERS[provider]) return json(res, 400, { ok: false, error: '未知通道：' + provider });
    if (pageUrl && !/^https?:\/\//i.test(pageUrl)) return json(res, 400, { ok: false, error: '地址不合法' });
    const ck = 'r|' + provider + '|' + id + '|' + pageUrl;
    const hit = getCache(ck);
    if (hit) return json(res, 200, Object.assign({ cached: true }, hit));

    let result;
    try { result = await resolveProvider(provider, { id: id, pageUrl: pageUrl }); }
    catch (e) { result = { ok: false, error: e.message || String(e) }; }
    const payload = Object.assign({ provider: provider, name: PROVIDERS[provider].name }, result);
    if (payload.ok) setCache(ck, payload);
    return json(res, 200, payload);
  }

  return json(res, 404, { ok: false, error: '未知接口：' + sub });
}

module.exports = { handle: handle, providers: PROVIDERS, parseServices: parseServices, resolveProvider: resolveProvider };
