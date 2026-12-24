// 澪鸢 本地静态服务 + 同源 CORS 代理（Node.js，无需管理员权限）
//
// 本版（2026-12-11 第二次改动）继续只动“传输层”，不碰业务逻辑：
//   1. 视频请求改发 Accept-Encoding: identity，并在上游未压缩时回传 content-length
//      —— 少一次 gzip 解压（免费实例只有 0.1 核），浏览器也能算出剩余进度
//   2. 上游 403/451（区域封锁、防盗链）的域名缓存 90 秒快速失败
//      —— 之前每个分片都要先等 1~4 秒才知道被封，播放器就在死线路上干耗
//   3. m3u8 改写前先校验：上游不是 200、或者回来的不是清单，就原样透传
//      —— 之前会把 403 的 HTML 逐行拼成分片地址，播放器接着去请求几十个假地址
//   4. /proxy 支持 OPTIONS 预检（多域名分流 / 跨域带 Range 时必需）
//
// 本版（2026-12-11）上一轮修复：
//   1. /proxy 不再转发上游 content-length —— Node 自带 fetch 会自动解压 body，
//      但保留压缩前的 content-length，照抄这个头会让响应被截断（苹果CMS 接口都开了 gzip）
//   2. /proxy 并发计数改到「流结束」再释放 —— 之前 pipe 完立刻减，长视频根本不占名额
//   3. 静态服务拦截 *.bak / 下划线开头的开发文件 —— 之前 /js/core.js.bak 可以直接下载
//
// 上一版（2026-12-09）相比旧版的改动，全部在“传输层”，不改变任何业务逻辑：
//   1. 静态文件支持 br / gzip 预压缩（配合 build.js 生成 .br/.gz），首屏 479KB → 126KB
//   2. 分级缓存：HTML no-cache + ETag/304，带 ?v= 的资源长缓存 immutable
//   3. 资源版本号自动生成（按文件修改时间），不再手改 ?v=20261208
//   4. /proxy 改为流式转发（Readable.fromWeb），大文件不再整块读进内存导致 OOM
//   5. /proxy 加域名白名单 + 禁止内网地址（防开放代理 / 防 SSRF）
//   6. /proxy 加单 IP 限速 + 全局并发上限
//   7. 新增 /healthz 健康检查（配合外部定时 ping 防止 Render 免费实例休眠）
//
// 用法：
//   node build.js     # 可选：生成 .br/.gz（不跑也能用，只是不压缩）
//   node server.js
//   浏览器打开 http://localhost:8123
//
// 环境变量：
//   PORT              端口，默认 8123（Render 自动注入）
//   PROXY_MODE        balanced（默认）| strict | off
//                       balanced：接口类请求走白名单，视频流（m3u8/ts/mp4…）放行任意公网域名
//                       strict  ：所有请求都必须在白名单里
//                       off     ：关闭代理（带宽告急时的总闸）
//   PROXY_EXTRA_ALLOW 额外放行的域名，逗号分隔，如 "abc.com,*.xyz.net"
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const dns = require('dns');
const { spawn } = require('child_process');
const { URL } = require('url');
const { Readable } = require('stream');
const os = require('os');
const appSources = require('./app-sources.js');

const ROOT = __dirname;
const BOOT_REV = 'engine-v3';   // 每次改动引擎逻辑递增，线上 /api/dl/health 的 rev 能确认跑的是不是新代码
const PORT = process.env.PORT || 8123;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER;
const PROXY_MODE = String(process.env.PROXY_MODE || 'balanced').toLowerCase();

/* =========================================================
 * 路径安全
 * =======================================================*/
// url.pathname 以 "/" 开头，path.resolve 会把前导斜杠当作盘根绝对路径
// （如 /js/core.js -> E:\js\core.js），必须先去掉前导斜杠再拼接，否则子路径全部 403。
function safeResolve(p) {
  const clean = (p || '').replace(/^\/+/, '');
  const resolved = path.resolve(ROOT, clean);
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) return null;
  return resolved;
}

/* =========================================================
 * 静态文件
 * =======================================================*/
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t'
};
// 值得压缩的文本类资源
const COMPRESSIBLE = ['.html', '.js', '.css', '.json', '.webmanifest', '.txt', '.xml', '.svg'];

const fileCache = new Map();   // path -> { mtime, size, buf }
const htmlCompCache = new Map(); // etag -> { br, gz, raw }

// 不允许通过静态服务下载的文件（源码、配置、构建产物、备份、开发脚本）
const DENY_FILES = [
  /^server\.js$/i, /^build\.js$/i, /^app-sources\.js$/i, /^package(-lock)?\.json$/i, /^render\.yaml$/i,
  /^proxy-allowlist(\.local)?\.json$/i, /^\.gitignore$/i, /^\.env/i,
  /^.*\.md$/i, /^\.git\//i, /^node_modules\//i, /^system\//i,
  /(^|\/)\.cache\//i,                    // 链接直下的临时文件目录
  /\.(br|gz)$/i,
  /\.(bak|old|orig|tmp|swp)$/i,          // 手改留下的备份
  /\.sql$/i,                             // 数据库建表脚本
  /(^|\/)_[^/]*$/                       // 下划线开头的开发/测试文件
];

function readCached(p, st) {
  const c = fileCache.get(p);
  if (c && c.mtime === st.mtimeMs && c.size === st.size) return c.buf;
  const buf = fs.readFileSync(p);
  fileCache.set(p, { mtime: st.mtimeMs, size: st.size, buf });
  if (fileCache.size > 300) {
    // 简易 LRU：超量就整体收缩，静态站文件数不会多
    const keep = [...fileCache.entries()].slice(-150);
    fileCache.clear();
    keep.forEach(([k, v]) => fileCache.set(k, v));
  }
  return buf;
}

function assetVersion(rel) {
  try {
    const p = path.join(ROOT, rel.replace(/^\.?\//, ''));
    return Math.round(fs.statSync(p).mtimeMs).toString(36);
  } catch (e) { return ''; }
}

// 把 index.html 里的 ?v=20261208 换成“该文件自己的修改时间”，改完文件即自动换版本号
function renderHtml(html) {
  let out = html.replace(/(src|href)="([^"?:]+)\?v=[^"]*"/g, function (m, attr, rel) {
    const v = assetVersion(rel);
    return v ? attr + '="' + rel + '?v=' + v + '"' : m;
  });
  const swV = assetVersion('sw.js');
  if (swV) out = out.replace(/serviceWorker\.register\('\.\/sw\.js'\)/g, "serviceWorker.register('./sw.js?v=" + swV + "')");
  return Buffer.from(out, 'utf8');
}

// 找一个可用的预压缩文件（.br / .gz），且必须比源文件新，避免改了源码还在发旧压缩包
function pickPrecompressed(filePath, acceptEncoding) {
  const ae = String(acceptEncoding || '').toLowerCase();
  const cands = [];
  if (ae.includes('br')) cands.push(['br', '.br']);
  if (ae.includes('gzip')) cands.push(['gzip', '.gz']);
  for (let i = 0; i < cands.length; i++) {
    const enc = cands[i][0], ext = cands[i][1];
    try {
      const cs = fs.statSync(filePath + ext);
      const os = fs.statSync(filePath);
      if (cs.mtimeMs >= os.mtimeMs && cs.size > 0) return { enc: enc, file: filePath + ext, st: cs };
    } catch (e) { /* 没有预压缩文件，跳过 */ }
  }
  return null;
}

function sendText(res, code, text, extra) {
  const body = Buffer.from(String(text), 'utf8');
  const headers = Object.assign({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, extra || {});
  res.writeHead(code, headers);
  res.end(body);
}

function serveStatic(req, res, pathname) {
  const filePath = safeResolve(pathname || 'index.html');
  if (!filePath) return sendText(res, 403, 'forbidden');

  // 站点根目录同时也是代码目录，这些文件不该被浏览器下载到
  // （否则 https://你的域名/server.js 就能直接读到白名单和转发逻辑）
  const rel = String(pathname || 'index.html').replace(/\\/g, '/');
  if (DENY_FILES.some(function (re) { return re.test(rel); })) return sendText(res, 404, 'not found');

  fs.stat(filePath, function (err, st) {
    if (err || !st.isFile()) return sendText(res, 404, 'not found');

    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === '.html';
    let body, etag;

    if (isHtml) {
      body = renderHtml(fs.readFileSync(filePath, 'utf8'));
      etag = '"' + crypto.createHash('md5').update(body).digest('hex').slice(0, 16) + '"';
    } else {
      body = readCached(filePath, st);
      etag = '"' + Math.round(st.mtimeMs).toString(36) + '-' + st.size.toString(36) + '"';
    }

    // 生产环境带 ?v= 的资源可以放心长缓存；本地开发一律 no-cache，免得改了看不到
    // 不带版本号的（图片、manifest 等）只给 1 天，避免换了 logo 一年不更新
    const versioned = /[?&]v=/.test(req.url || '');
    const cacheControl = isHtml || !IS_PROD
      ? 'no-cache'
      : (versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=86400');

    const headers = {
      'ETag': etag,
      'Cache-Control': cacheControl,
      'Vary': 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Type': MIME[ext] || 'application/octet-stream'
    };

    // 304：HTML 每次只回一个状态码，几乎零流量
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(',').map(function (s) { return s.trim(); }).indexOf(etag) >= 0) {
      res.writeHead(304, headers);
      return res.end();
    }

    const acceptsCompression = COMPRESSIBLE.indexOf(ext) >= 0;

    // HTML 是动态拼的，没法用磁盘预压缩包，这里按内容哈希缓存压缩结果
    if (isHtml && acceptsCompression) {
      const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
      let pack = htmlCompCache.get(etag);
      if (!pack) {
        pack = { br: zlib.brotliCompressSync(body), gz: zlib.gzipSync(body) };
        htmlCompCache.set(etag, pack);
        if (htmlCompCache.size > 6) {
          const first = htmlCompCache.keys().next().value;
          htmlCompCache.delete(first);
        }
      }
      if (ae.includes('br')) {
        headers['Content-Encoding'] = 'br';
        headers['Content-Length'] = pack.br.length;
        res.writeHead(200, headers);
        return res.end(req.method === 'HEAD' ? undefined : pack.br);
      }
      if (ae.includes('gzip')) {
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = pack.gz.length;
        res.writeHead(200, headers);
        return res.end(req.method === 'HEAD' ? undefined : pack.gz);
      }
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers);
      return res.end(req.method === 'HEAD' ? undefined : body);
    }

    // 其它静态文件：优先发 build.js 生成的 .br / .gz
    if (acceptsCompression) {
      const pre = pickPrecompressed(filePath, req.headers['accept-encoding']);
      if (pre) {
        const buf = readCached(pre.file, pre.st);
        headers['Content-Encoding'] = pre.enc;
        headers['Content-Length'] = buf.length;
        res.writeHead(200, headers);
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }
    }

    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}

/* =========================================================
 * /proxy 域名白名单
 * =======================================================*/
let ALLOW = [];
try {
  const raw = fs.readFileSync(path.join(ROOT, 'proxy-allowlist.json'), 'utf8');
  const j = JSON.parse(raw);
  ALLOW = (Array.isArray(j) ? j : (j.hosts || []))
    .map(function (s) { return String(s).toLowerCase().replace(/^\*\./, '').trim(); })
    .filter(Boolean);
} catch (e) {
  console.warn('[proxy] 未读到 proxy-allowlist.json，白名单为空（balanced 模式下接口请求会被拒）');
}
String(process.env.PROXY_EXTRA_ALLOW || '')
  .split(',')
  .map(function (s) { return s.trim().toLowerCase().replace(/^\*\./, ''); })
  .filter(Boolean)
  .forEach(function (d) { ALLOW.push(d); });

// 从成功代理的 m3u8 里学到的新域名，给 30 分钟通行证（分片常在别的 CDN 上）
const learnedHosts = new Map();
const LEARN_TTL = 30 * 60 * 1000;

// 上游明确拒绝过的视频域名（区域封锁 / 防盗链），短时间直接快速失败。
// 原来每个分片都要先等 1~4 秒才拿到 403，播放器就在这条死线路上反复耗时间，
// 观感上就是「一卡一卡、切线路也慢」。缓存 90 秒足够播放器完成自动换线。
const blockedHosts = new Map();
const BLOCK_TTL = 90 * 1000;

function hostAllowed(host) {
  host = String(host || '').toLowerCase();
  const exp = learnedHosts.get(host);
  if (exp && exp > Date.now()) return true;
  if (exp) learnedHosts.delete(host);
  for (let i = 0; i < ALLOW.length; i++) {
    const d = ALLOW[i];
    if (host === d || host.endsWith('.' + d)) return true;
  }
  return false;
}

function learnHostsFromPlaylist(text) {
  const re = /https?:\/\/([A-Za-z0-9.\-]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const h = m[1].toLowerCase();
    if (h && !learnedHosts.has(h)) learnedHosts.set(h, Date.now() + LEARN_TTL);
  }
}

/* =========================================================
 * /proxy 内网防护
 * =======================================================*/
const LOCAL_NAMES = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home)$/i;

// 只有字面量 IP 才走 isPrivateIp；域名必须先解析再判断，否则会把 "example.com" 误判成内网
function isIpLiteral(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.indexOf(':') >= 0;
}

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.indexOf(':') >= 0) {
    const s = ip.toLowerCase();
    return s === '::1' || s === '::' || /^f[cd]/.test(s) || /^fe80/.test(s);
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(function (n) { return isNaN(n); })) return true;
  if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
  if (p[0] === 169 && p[1] === 254) return true;            // 链路本地 / 云元数据
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] >= 224) return true;                              // 组播/保留
  return false;
}

const dnsCache = new Map(); // host -> { private, exp }
async function resolvesToPrivate(host) {
  if (/^[\d.]+$/.test(host) || host.indexOf(':') >= 0) return isPrivateIp(host);
  const now = Date.now();
  const hit = dnsCache.get(host);
  if (hit && hit.exp > now) return hit.private;
  try {
    const addrs = await dns.promises.lookup(host, { all: true, verbatim: true });
    const priv = addrs.some(function (a) { return isPrivateIp(a.address); });
    dnsCache.set(host, { private: priv, exp: now + 5 * 60 * 1000 });
    return priv;
  } catch (e) {
    return false; // 解析失败就让 fetch 自己报错，别在这里误判
  }
}

/* =========================================================
 * /proxy 限速与并发
 * =======================================================*/
const RATE_PER_SEC = 30;   // 单 IP 每秒恢复的请求数
const RATE_BURST = 300;    // 单 IP 瞬时上限
const MAX_ACTIVE = 64;     // 全局并发代理数（免费实例内存有限）
const buckets = new Map();
let activeProxies = 0;

function rateOk(ip) {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b) { b = { t: now, tokens: RATE_BURST }; buckets.set(ip, b); }
  b.tokens = Math.min(RATE_BURST, b.tokens + (now - b.t) / 1000 * RATE_PER_SEC);
  b.t = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}
setInterval(function () {
  const now = Date.now();
  buckets.forEach(function (v, k) { if (now - v.t > 10 * 60 * 1000) buckets.delete(k); });
  learnedHosts.forEach(function (exp, k) { if (exp < now) learnedHosts.delete(k); });
}, 60 * 1000).unref();

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

// 视频相关路径：带扩展名的，以及部分源用 /.../m3u8 收尾的写法
const MEDIA_PATH = /\.(m3u8|ts|m4s|mp4|m4v|mov|flv|mkv|webm|mp3|m4a|aac|key|vtt|jpg)$|^\/?.*\/m3u8$/i;

/* =========================================================
 * /proxy 主流程：流式转发 + 清单改写
 * =======================================================*/
async function handleProxy(req, res, u, extraHeaders) {
  const target = u.searchParams.get('url');
  if (!target || !/^https?:\/\//i.test(target)) return sendText(res, 400, 'missing url param');

  if (PROXY_MODE === 'off') return sendText(res, 403, 'proxy disabled by server');

  let tu;
  try { tu = new URL(target); } catch (e) { return sendText(res, 400, 'bad url'); }

  if (tu.port && tu.port !== '80' && tu.port !== '443') {
    return sendText(res, 403, 'port not allowed');
  }

  const host = tu.hostname.toLowerCase();
  if (LOCAL_NAMES.test(host) || (isIpLiteral(host) && isPrivateIp(host))) {
    return sendText(res, 403, 'private address blocked');
  }
  if (await resolvesToPrivate(host)) return sendText(res, 403, 'private address blocked');

  const isMedia = MEDIA_PATH.test(tu.pathname);
  // balanced：接口类必须白名单，视频流放行（否则分片换了 CDN 就播不了）
  const needsWhitelist = PROXY_MODE === 'strict' || (!isMedia && PROXY_MODE === 'balanced');
  if (needsWhitelist && !hostAllowed(host)) {
    console.warn('[proxy] 拒绝未授权域名: ' + host + tu.pathname + ' —— 需要的话把 "' + host + '" 加进 proxy-allowlist.json');
    return sendText(res, 403, 'domain not in allowlist: ' + host);
  }

  // 上游明确拒绝过的视频域名：90 秒内直接 403，不再去等一次超时/握手
  const blocked = blockedHosts.get(host);
  if (blocked && blocked.exp > Date.now()) {
    return sendText(res, blocked.status, 'upstream blocked: ' + host, {
      'Access-Control-Allow-Origin': '*',
      'X-Proxy-Blocked': '1'
    });
  }

  const ip = clientIp(req);
  if (!rateOk(ip)) return sendText(res, 429, 'too many requests');
  if (activeProxies >= MAX_ACTIVE) return sendText(res, 503, 'proxy busy');
  activeProxies++;

  // 名额必须等这条响应真正传完才还回去，否则长视频流不计数，并发上限形同虚设
  let released = false;
  const release = function () {
    if (released) return;
    released = true;
    activeProxies--;
  };
  res.on('close', release);

  const ctl = new AbortController();
  // 只在等响应头阶段计时，拿到头后就不该再管了（长视频会一直传）
  const headTimer = setTimeout(function () { ctl.abort(); }, 30000);

  try {
    // 补齐常见校验头：Referer / Origin 取目标站自身，避免被站点判为盗链 403
    // 在线点播时 CDN 往往只认视频页的 Referer，所以允许前端用 &ref= 指定来源页
    let referer = '', origin = '';
    const refRaw = u.searchParams.get('ref') || '';
    if (/^https?:\/\//i.test(refRaw)) {
      try { const ru = new URL(refRaw); referer = ru.origin + '/'; origin = ru.origin; } catch (e) {}
    }
    if (!referer) {
      try { referer = tu.origin + '/'; origin = tu.origin; } catch (e) {}
    }
    // 芒果 CDN 只认 www.mgtv.com 的 Referer，用自身 origin 会被 nginx 400
    if (!refRaw && (host === 'mgtv.com' || host.endsWith('.mgtv.com'))) {
      referer = 'https://www.mgtv.com/';
      origin = 'https://www.mgtv.com';
    }

    const hdrs = {
      'User-Agent': UA,
      'Accept': '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': referer,
      'Origin': origin
    };
    if (req.headers.range) hdrs['Range'] = req.headers.range;

    // 视频分片本身已经是压缩格式，再让 Node 解一遍 gzip/br 纯属浪费 CPU（免费实例只有一个核），
    // 而且解压后长度和上游 content-length 对不上，只能发 chunked。要 identity 最省事。
    if (isMedia) hdrs['Accept-Encoding'] = 'identity';

    // 解析器（yt-dlp）带出来的 http_headers 原样补上：会员/防盗链站点常常还认
    // Cookie、特定 UA 或 Sec-Fetch-*，只给 Referer 一样会被 403。
    // 这些头只在服务端内部使用，不进 URL、不落到日志里。
    if (extraHeaders && typeof extraHeaders === 'object') {
      Object.keys(extraHeaders).forEach(function (k) {
        const v = extraHeaders[k];
        if (!v) return;
        const lk = String(k).toLowerCase();
        if (lk === 'range' || lk === 'host' || lk === 'content-length' || lk === 'connection' || lk === 'accept-encoding') return;
        const canon = lk.split('-').map(function (s, i) { return i ? s.charAt(0).toUpperCase() + s.slice(1) : s; }).join('-');
        hdrs[canon] = String(v);
      });
    }

    const upstream = await fetch(target, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: hdrs,
      redirect: 'follow',
      signal: ctl.signal
    });
    clearTimeout(headTimer);

    // 统一用全小写键，避免后面覆盖时出现「Content-Length 和 content-length 同时存在」
    // 导致 Node 发出重复响应头、客户端读到 0 字节。
    // content-length 只在「上游没压缩」时转发：压缩过的长度是压缩前算的，
    // 照抄会被截断（见文件头说明 1）。现在视频流一律要 identity，正好可以带上，
    // 浏览器能算出剩余进度，也不会因为 chunked 在半路被掐断而莫名卡住。
    const out = {};
    ['content-type', 'accept-ranges', 'content-range',
      'content-disposition', 'etag', 'last-modified', 'cache-control'].forEach(function (k) {
      const v = upstream.headers.get(k);
      if (v) out[k] = v;
    });
    if (!upstream.headers.get('content-encoding')) {
      const len = upstream.headers.get('content-length');
      if (len) out['content-length'] = len;
    }

    // 上游明确拒绝（区域封锁 / 防盗链）→ 记 90 秒，后续同域名的分片直接快速失败
    if (upstream.status === 403 || upstream.status === 451) {
      blockedHosts.set(host, { status: upstream.status, exp: Date.now() + BLOCK_TTL });
      console.warn('[proxy] 上游拒绝 ' + upstream.status + ': ' + host + ' —— 90 秒内快速失败');
    } else if (upstream.status < 400) {
      blockedHosts.delete(host);
    }
    out['access-control-allow-origin'] = '*';
    out['access-control-allow-headers'] = '*';
    out['access-control-expose-headers'] = 'Content-Length, Content-Range, Accept-Ranges';
    out['x-content-type-options'] = 'nosniff';

    const isPlaylist = /\.m3u8(\?|#|$)/i.test(target) ||
      /mpegurl/i.test(out['content-type'] || '');

    // m3u8：把清单里的相对地址全部改写成绝对地址，并顺手把清单里出现的域名记进白名单
    //  1) 分片行（非 # 开头）
    //  2) 标签里的 URI="..."：EXT-X-MAP 初始化段、EXT-X-KEY 解密密钥、EXT-X-MEDIA 等
    //     只改分片行不改标签的话，fMP4 / 加密源一进代理就会去本站找 init.mp4，必然 404
    if (isPlaylist) {
      const text = await upstream.text();

      // 上游不是 200，或者回来的压根不是清单（区域封锁页 / 防盗链页 / JSON 报错），
      // 就原样透传，绝不当成清单去改写。
      // 之前这里不看状态码：一个 403 的 HTML 会被逐行拼成「分片地址」，
      // 播放器接着去请求几十个必然 404 的假地址，带宽和时间全耗在这上面。
      const head = text.replace(/^\uFEFF/, '').trim().slice(0, 16);
      if (upstream.status !== 200 || head.indexOf('#EXTM3U') !== 0) {
        const bad = Buffer.from(text, 'utf8');
        out['content-type'] = upstream.headers.get('content-type') || 'text/plain; charset=utf-8';
        out['content-length'] = bad.length;
        out['cache-control'] = 'no-store';
        res.writeHead(upstream.status === 200 ? 502 : upstream.status, out);
        return res.end(req.method === 'HEAD' ? undefined : bad);
      }

      const toAbs = function (uri) {
        if (!uri || /^https?:\/\//i.test(uri)) return uri;
        try { return new URL(uri, target).href; } catch (e) { return uri; }
      };
      const rewritten = text.split(/\r?\n/).map(function (line) {
        const t = line.trim();
        if (!t) return line;
        if (t.charAt(0) === '#') {
          if (t.indexOf('URI="') === -1) return line;
          return line.replace(/URI="([^"]*)"/g, function (m, uri) {
            return 'URI="' + toAbs(uri) + '"';
          });
        }
        if (/^https?:\/\//i.test(t)) return line;
        return toAbs(t);
      }).join('\n');
      learnHostsFromPlaylist(rewritten);
      const buf = Buffer.from(rewritten, 'utf8');
      out['content-type'] = 'application/vnd.apple.mpegurl; charset=utf-8';
      out['content-length'] = buf.length;                       // 覆盖上游原值
      out['cache-control'] = 'no-cache, no-store, must-revalidate'; // m3u8 清单滚动更新，不能缓存
      res.writeHead(upstream.status, out);
      return res.end(req.method === 'HEAD' ? undefined : buf);
    }

    res.writeHead(upstream.status, out);
    if (req.method === 'HEAD' || !upstream.body) { res.end(); return; }

    // 关键：流式透传，不再 arrayBuffer 全量读入内存
    const stream = Readable.fromWeb(upstream.body);
    stream.on('error', function () {
      try { res.destroy(); } catch (e) {}
    });
    res.on('close', function () {
      try { stream.destroy(); } catch (e) {}
      try { ctl.abort(); } catch (e) {}
    });
    stream.pipe(res);
  } catch (e) {
    clearTimeout(headTimer);
    release();   // 名额在 res.on('close') 里也会还一次，release 内部有幂等保护
    if (res.headersSent) { try { res.destroy(); } catch (_) {} return; }
    sendText(res, 502, 'proxy error: ' + e.message, { 'Access-Control-Allow-Origin': '*' });
  }
}

/* =========================================================
 * /api/dl  链接直下（yt-dlp 引擎）
 * ---------------------------------------------------------
 * 浏览器里跑不了 yt-dlp，所以由 Node 起子进程把视频下到
 * .cache/dl/<任务id>/video.mp4，前端边看进度边把文件读进
 * IndexedDB 的离线片库（下载进缓存库 → 断网也能播）。
 *
 *   POST   /api/dl            提交链接  {url, quality, cookies}
 *   GET    /api/dl/health     引擎是否可用（前端据此决定是否放行输入框）
 *   GET    /api/dl/progress   查进度  ?id=xxx（不传则返回全部任务）
 *   POST   /api/dl/cancel     取消   {id}
 *   GET    /api/dl/file       取回文件 ?id=xxx（支持 Range）
 *   GET    /api/dl/list       服务器上还留着的成品
 *   POST   /api/dl/export     把成品另存到本机文件夹 {id, dir}（桌面版「存到本机」用）
 *   GET    /api/dl/dirs       常用目录（下载/视频/缓存根），给前端填默认值
 *   DELETE /api/dl/item       删除任务及其文件 ?id=xxx
 *
 * 环境变量：
 *   YTDLP_PATH         yt-dlp 可执行文件路径（不填会依次找 bin/、PATH、F:\yt-dlp）
 *   DL_TOKEN           设置后所有接口都要带 ?token= 或 x-dl-token 头
 *   DL_CONCURRENCY     同时下载数，默认 2
 *   DL_TTL_HOURS       临时文件保留时长，默认 6 小时（浏览器存完后会主动删）
 *   LY_CACHE_DIR       下载临时目录的固定位置（桌面版会指到 安装目录\data\webcache，
 *                      这样网页包换版（a/b 槽）不会把正在下的文件丢掉）
 * =======================================================*/
const CACHE_ROOT = process.env.LY_CACHE_DIR ? path.resolve(String(process.env.LY_CACHE_DIR)) : path.join(ROOT, '.cache');
const DL = {
  root: path.join(CACHE_ROOT, 'dl'),
  jobs: new Map(),
  queue: [],
  running: 0,
  maxRunning: Math.max(1, Number(process.env.DL_CONCURRENCY) || 2),
  maxQueue: 20,
  ttlMs: Math.max(1, Number(process.env.DL_TTL_HOURS) || 6) * 3600 * 1000,
  token: String(process.env.DL_TOKEN || ''),
  engine: '',
  version: '',
  ffmpeg: false,
  ffmpegExe: '',
  detecting: false
};

// 跑一次子进程拿版本号（异步，别用 spawnSync 卡住事件循环）
function dlProbe(exe, args) {
  return new Promise(function (resolve) {
    let proc;
    try {
      proc = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { return resolve(''); }
    let out = '';
    let done = false;
    const finish = function (v) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(function () { try { proc.kill(); } catch (e) {} finish(''); }, 6000);
    proc.stdout.on('data', function (c) { out = (out + c.toString('utf8')).slice(0, 1200); });
    proc.stderr.on('data', function (c) { out = (out + c.toString('utf8')).slice(0, 1200); });
    proc.on('error', function () { finish(''); });
    proc.on('close', function (code) { finish(code === 0 ? out : ''); });
  });
}

// 启动时找一次引擎：环境变量 → 项目 bin/ → Windows 常见安装位置 → PATH
async function dlDetect() {
  if (DL.detecting) return;
  DL.detecting = true;
  const isWin = process.platform === 'win32';
  const exe = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const cands = [];
  if (process.env.YTDLP_PATH) cands.push(process.env.YTDLP_PATH);
  // engine/ 是构建脚本的安装目录（不在 .gitignore 里，打包不会被跳过）
  cands.push(path.join(ROOT, 'engine', exe));
  cands.push(path.join(ROOT, 'bin', exe));
  cands.push(path.join(ROOT, 'yt-dlp', exe));

  // 部署平台打包上传时会丢掉可执行位：文件在、但 spawn 直接 EACCES，
  // 表现就是「构建日志里明明装好了，运行时却说没找到」。先补 chmod 再探测。
  if (!isWin) {
    [path.join(ROOT, 'engine', exe), path.join(ROOT, 'bin', exe), path.join(ROOT, 'yt-dlp', exe)].forEach(function (p) {
      try { if (fs.existsSync(p)) fs.chmodSync(p, 0o755); } catch (e) {}
    });
  }
  if (isWin) {
    cands.push('F:\\yt-dlp\\.venv\\Scripts\\yt-dlp.exe');   // README 里记录的默认安装位置
    cands.push('F:\\yt-dlp\\yt-dlp.cmd');
  }
  cands.push(exe);

  for (let i = 0; i < cands.length; i++) {
    if (DL.engine) break;
    const out = await dlProbe(cands[i], ['--version']);
    if (/\d+\.\d+/.test(out)) {
      DL.engine = cands[i];
      DL.version = (out.trim().split(/\s+/).pop() || '').slice(0, 20);
    } else if (i < 3) {
      // 项目内路径探测失败时把原因写清楚，免得又出现「构建装好了、运行说没有」
      try {
        if (fs.existsSync(cands[i])) {
          const st = fs.statSync(cands[i]);
          console.warn('[dl] 找到 ' + cands[i] + ' 但跑不起来（' +
            (st.size / 1024 / 1024).toFixed(1) + 'MB，权限 ' + (st.mode & 0o777).toString(8) + '）');
        }
      } catch (e) {}
    }
  }

  const fv = await dlProbe(isWin ? 'ffmpeg.exe' : 'ffmpeg', ['-version']);
  DL.ffmpeg = /version/i.test(fv);
  DL.ffmpegExe = DL.ffmpeg ? (isWin ? 'ffmpeg.exe' : 'ffmpeg') : '';
  DL.detecting = false;

  if (DL.engine) {
    console.log('[dl] yt-dlp 引擎: ' + DL.engine + ' v' + DL.version + (DL.ffmpeg ? '，ffmpeg 可用' : '，警告：未找到 ffmpeg，高清音视频合并会失败'));
  } else {
    console.warn('[dl] 未找到 yt-dlp，链接直下不可用（可设 YTDLP_PATH 指定路径）');
  }
}

// 画质 → yt-dlp 的参数
function dlQualityArgs(quality) {
  const q = String(quality || '1080').toLowerCase();
  if (q === 'audio') return ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0'];
  const m = /^(\d{3,4})p?$/.exec(q);
  const h = m ? Math.min(2160, Math.max(240, parseInt(m[1], 10))) : 0;
  const sel = h
    ? 'bv*[height<=' + h + '][ext=mp4]+ba[ext=m4a]/bv*[height<=' + h + ']+ba/b[height<=' + h + ']/bv*+ba/b'
    : 'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b';
  return ['-f', sel, '--merge-output-format', 'mp4'];
}

function dlJobArgs(job) {
  const args = [
    '--no-playlist',                 // 粘贴的是合集链接也只下一个，避免一次性拖几百集
    '--newline',                     // 进度按行输出，好解析
    '--no-color',
    '--no-quiet',                    // --print 会顺带打开 quiet，进度就没了
    '--no-simulate',                 // 同理：--print 默认只模拟，必须显式关掉
    '--no-mtime',
    '--socket-timeout', '20',
    '--retries', '3',
    '--fragment-retries', '10',
    '--concurrent-fragments', '4',
    '-P', job.dir,
    '-o', 'video.%(ext)s',           // 固定文件名，省得标题里的怪字符出问题
    // 固定的进度行格式，比解析 yt-dlp 自带的中英混排进度条靠谱
    '--progress-template', 'download:__LYPROG__|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_str)s',
    // 下载完把标题/封面/原页打印出来，前端拿它当片库条目名
    // 注意：不能塞进一个 JSON 里 —— 缺字段时 yt-dlp 会输出裸的 NA，JSON 就废了
    '--print', 'after_move:__LYTITLE__%(title)j',
    '--print', 'before_dl:__LYTITLE__%(title)j',   // 开始下载就先报标题，进度条上能显示名字
    '--print', 'after_move:__LYTHUMB__%(thumbnail)j',
    '--print', 'after_move:__LYPAGE__%(webpage_url)j',
    '--print', 'after_move:__LYDUR__%(duration)s'
  ];
  dlQualityArgs(job.quality).forEach(function (a) { args.push(a); });
  if (job.cookies) args.push('--cookies-from-browser', job.cookies);
  args.push(job.url);
  return args;
}

// yt-dlp 的 %(x)j 输出是 JSON 字符串；字段缺失时会变成裸的 NA
function dlMetaValue(raw) {
  const s = String(raw || '').trim();
  if (!s || s === 'NA' || s === 'None' || s === 'null') return '';
  if (s.charAt(0) === '"') {
    try { return String(JSON.parse(s)); } catch (e) { /* 落到下面兜底 */ }
  }
  return s.replace(/^"|"$/g, '');
}

function dlParseLine(job, line) {
  const t = String(line || '').trim();
  if (!t) return;

  if (t.indexOf('__LYMETA__') === 0) {
    try {
      const meta = JSON.parse(t.slice('__LYMETA__'.length));
      if (meta.title && meta.title !== 'NA') job.title = String(meta.title).slice(0, 200);
      if (meta.thumb && meta.thumb !== 'NA') job.thumb = String(meta.thumb).slice(0, 500);
      if (meta.page && meta.page !== 'NA') job.webpage = String(meta.page).slice(0, 500);
      if (meta.duration && meta.duration !== 'NA') job.duration = Number(meta.duration) || 0;
    } catch (e) { /* 元信息有问题不影响下载本体 */ }
    return;
  }

  // 元信息：字段缺失时 yt-dlp 会给 NA，这里逐条容错
  if (t.indexOf('__LYTITLE__') === 0) {
    const v = dlMetaValue(t.slice('__LYTITLE__'.length));
    if (v) job.title = v.slice(0, 200);
    return;
  }
  if (t.indexOf('__LYTHUMB__') === 0) {
    job.thumb = dlMetaValue(t.slice('__LYTHUMB__'.length)).slice(0, 500);
    return;
  }
  if (t.indexOf('__LYPAGE__') === 0) {
    job.webpage = dlMetaValue(t.slice('__LYPAGE__'.length)).slice(0, 500);
    return;
  }
  if (t.indexOf('__LYDUR__') === 0) {
    const d = parseFloat(t.slice('__LYDUR__'.length));
    if (!isNaN(d) && d > 0) job.duration = d;
    return;
  }

  if (t.indexOf('__LYPROG__') === 0) {
    const parts = t.slice('__LYPROG__'.length).replace(/^\|/, '').split('|');
    const pct = parseFloat(String(parts[0] || '').replace('%', '').trim());
    if (!isNaN(pct)) job.pct = Math.min(99, Math.max(job.pct, pct));
    const sp = String(parts[1] || '').trim();
    job.speed = (sp && sp !== 'NA' && !/Unknown/i.test(sp)) ? sp.replace(/\s+/g, '') : '';
    const eta = String(parts[2] || '').trim();
    job.eta = (eta && eta !== 'NA' && !/Unknown/i.test(eta)) ? eta.replace(/\s+/g, '') : '';
    const tb = String(parts[3] || '').trim();
    if (tb && tb !== 'NA') job.totalText = tb.replace(/\s+/g, '');
    job.phase = 'download';
    return;
  }

  if (/^\[(Merger|ExtractAudio|VideoRemuxer|FixupM3u8|Metadata)\]/i.test(t)) {
    job.phase = 'merge';
    job.pct = Math.max(job.pct, 97);
    return;
  }

  if (/^\[download\]/i.test(t)) {
    job.phase = 'download';
    const pm = t.match(/([\d.]+)%/);
    if (pm) job.pct = Math.min(99, parseFloat(pm[1]) || job.pct);
    const sm = t.match(/of\s+~?\s*([\d.]+\s*[KMGTP]?i?B)/i);
    if (sm) job.totalText = sm[1].replace(/\s+/g, '');
    const sp = t.match(/at\s+([^\s]+\/[sS])/);
    job.speed = sp ? sp[1] : (/at\s+Unknown/i.test(t) ? '' : job.speed);
    const em = t.match(/ETA\s+([\d:]+|Unknown)/i);
    if (em) job.eta = /unknown/i.test(em[1]) ? '' : em[1];
  }
}

const DL_MIME = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime', '.flv': 'video/x-flv', '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.wav': 'audio/wav', '.opus': 'audio/ogg'
};

function dlPickFile(dir) {
  let best = null;
  try {
    fs.readdirSync(dir).forEach(function (name) {
      if (/\.(part|ytdl|temp)$/i.test(name)) return;
      const p = path.join(dir, name);
      let st;
      try { st = fs.statSync(p); } catch (e) { return; }
      if (!st.isFile() || !st.size) return;
      if (!best || st.size > best.size) best = { path: p, size: st.size };
    });
  } catch (e) { /* 目录还没建好 */ }
  return best;
}

function dlFail(job, msg) {
  job.status = 'error';
  job.error = String(msg || '下载失败').slice(0, 500);
  job.finishedAt = Date.now();
  console.warn('[dl] 失败 ' + job.id + ': ' + job.error);
  try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch (e) {}
}

function dlFinish(job) {
  const f = dlPickFile(job.dir);
  if (!f) return dlFail(job, 'yt-dlp 正常退出，但没找到输出文件');
  job.file = f.path;
  job.bytes = f.size;
  job.mime = DL_MIME[path.extname(f.path).toLowerCase()] || 'application/octet-stream';
  job.pct = 100;
  job.phase = 'done';
  job.status = 'done';
  job.finishedAt = Date.now();
  job.title = job.title || path.basename(f.path, path.extname(f.path));
  console.log('[dl] 完成 ' + job.id + ' ' + job.title + ' · ' + (job.bytes / 1048576).toFixed(1) + ' MB');
}

function dlSpawn(job) {
  job.status = 'running';
  job.startedAt = Date.now();
  job.pct = 1;
  job.phase = 'download';
  DL.running++;

  let proc;
  try {
    proc = spawn(DL.engine, dlJobArgs(job), { cwd: job.dir, windowsHide: true, env: process.env });
  } catch (e) {
    DL.running--;
    return dlFail(job, '启动 yt-dlp 失败：' + e.message);
  }
  job.proc = proc;

  let buf = '';
  proc.stdout.on('data', function (chunk) {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    lines.forEach(function (l) { dlParseLine(job, l); });
  });

  let err = '';
  proc.stderr.on('data', function (chunk) {
    err = (err + chunk.toString('utf8')).slice(-4000);
  });

  proc.on('error', function (e) {
    if (job.status === 'running') { DL.running--; dlFail(job, e.message); dlPump(); }
  });

  proc.on('close', function (code) {
    if (job.status !== 'running') { dlPump(); return; }   // error 事件已经处理过
    DL.running--;
    if (buf) { dlParseLine(job, buf); buf = ''; }          // 最后一行常常没有换行，别丢了
    if (job.canceled) {
      job.status = 'canceled';
      job.finishedAt = Date.now();
      try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch (e) {}
    } else if (code === 0) {
      dlFinish(job);
    } else {
      const last = err.trim().split(/\r?\n/).filter(Boolean).pop() || '';
      dlFail(job, (last || ('yt-dlp 退出码 ' + code)).replace(/^ERROR:\s*/i, ''));
    }
    job.proc = null;
    dlPump();
  });
}

function dlPump() {
  while (DL.running < DL.maxRunning && DL.queue.length) {
    const id = DL.queue.shift();
    const job = DL.jobs.get(id);
    if (!job || job.status !== 'queued') continue;
    dlSpawn(job);
  }
}

function dlPublic(job) {
  return {
    id: job.id,
    status: job.status,
    pct: Math.round(job.pct || 0),
    phase: job.phase || '',
    speed: job.speed || '',
    eta: job.eta || '',
    totalText: job.totalText || '',
    bytes: job.bytes || 0,
    title: job.title || '',
    thumb: job.thumb || '',
    duration: job.duration || 0,
    mime: job.mime || '',
    quality: job.quality || '',
    error: job.error || '',
    url: job.url,
    webpage: job.webpage || '',
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || 0,
    file: job.file ? path.basename(job.file) : ''
  };
}

/* ---------------- 导出到本机文件夹 ----------------
 * 默认下载是「存进应用片库」（浏览器 IndexedDB，断网可看）。
 * 用户选了「存到本机文件夹」时，下载完由这里把成品复制到指定目录：
 * 文件名用视频标题（清掉 Windows 不允许的字符），重名自动加 (1)(2)…
 * 复制而不是移动，片库里想再取一次也还在。
 */
function dlSafeFileName(s) {
  let n = String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
  n = n.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (!n) n = '视频';
  return n.slice(0, 110);
}

function dlUniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext);
  let i = 1;
  while (fs.existsSync(p) && i < 999) {
    p = path.join(dir, base + ' (' + i + ')' + ext);
    i++;
  }
  return p;
}

function dlExportJob(job, dir, cb) {
  const ext = path.extname(job.file) || '.mp4';
  const target = dlUniquePath(dir, dlSafeFileName(job.title), ext);
  let called = false;
  const done = function (err, out) {
    if (called) return;
    called = true;
    cb(err, out);
  };
  let rs, ws;
  try {
    rs = fs.createReadStream(job.file);
    ws = fs.createWriteStream(target);
  } catch (e) {
    return done(e);
  }
  rs.on('error', function (e) { try { ws.destroy(); } catch (e2) {} done(e); });
  ws.on('error', function (e) { try { rs.destroy(); } catch (e2) {} done(e); });
  ws.on('finish', function () {
    job.exported = target;
    console.log('[dl] 已导出到本机：' + target);
    done(null, target);
  });
  rs.pipe(ws);
}

// 过期清理：浏览器存完会自动删，这里只是兜底（进程被强杀、关页面等情况）
function dlCleanup() {
  const now = Date.now();
  DL_PLAY.forEach(function (v, k) { if (now - v.at > DL_PLAY_TTL) DL_PLAY.delete(k); });
  DL.jobs.forEach(function (job, id) {
    if (job.status === 'running' || job.status === 'queued') return;
    if (now - (job.finishedAt || job.createdAt) > DL.ttlMs) {
      try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch (e) {}
      DL.jobs.delete(id);
    }
  });
  try {
    fs.readdirSync(DL.root).forEach(function (name) {
      if (DL.jobs.has(name)) return;
      const p = path.join(DL.root, name);
      let st;
      try { st = fs.statSync(p); } catch (e) { return; }
      if (now - st.mtimeMs > DL.ttlMs) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {} }
    });
  } catch (e) { /* 目录还没建 */ }
}

function sendJson(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function dlReadBody(req, cb) {
  let size = 0;  let done = false;
  const chunks = [];
  req.on('data', function (c) {
    if (done) return;
    size += c.length;
    if (size > 8192) { done = true; cb(new Error('请求体过大')); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', function () {
    if (done) return;
    done = true;
    let j = {};
    try { j = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
    catch (e) { return cb(new Error('JSON 解析失败')); }
    cb(null, j);
  });
  req.on('error', function (e) { if (!done) { done = true; cb(e); } });
}

function dlAuthed(req, u) {
  if (!DL.token) return true;
  const t = req.headers['x-dl-token'] || u.searchParams.get('token') || '';
  return String(t) === DL.token;
}

function dlCreate(req, res, u) {
  dlReadBody(req, async function (err, body) {
    if (err) return sendJson(res, 400, { error: err.message });
    if (!DL.engine) return sendJson(res, 503, { error: '服务器上没装 yt-dlp，链接直下不可用' });

    const raw = String(body.url || '').trim();
    const m = raw.match(/https?:\/\/[^\s"'<>]+/i);   // 允许直接粘贴一整段带标题的分享文案
    if (!m) return sendJson(res, 400, { error: '没找到 http(s) 链接' });

    let target;
    try { target = new URL(m[0]); } catch (e) { return sendJson(res, 400, { error: '链接格式不对' }); }

    // 和 /proxy 一套防护：不许借这台机器去碰内网地址
    const host = target.hostname.toLowerCase();
    if (LOCAL_NAMES.test(host) || (isIpLiteral(host) && isPrivateIp(host)) || await resolvesToPrivate(host)) {
      return sendJson(res, 403, { error: '不允许下载内网地址' });
    }

    if (DL.running >= DL.maxRunning && DL.queue.length >= DL.maxQueue) {
      return sendJson(res, 429, { error: '下载队列已满，过一会儿再试' });
    }

    const id = crypto.randomBytes(6).toString('hex');
    const job = {
      id: id,
      url: m[0],
      quality: String(body.quality || '1080').slice(0, 12),
      cookies: String(body.cookies || '').replace(/[^a-z]/gi, ''),   // 只接受浏览器名，别把任意参数塞进命令行
      status: 'queued',
      pct: 0,
      phase: 'queued',
      createdAt: Date.now(),
      dir: path.join(DL.root, id)
    };

    try { fs.mkdirSync(job.dir, { recursive: true }); }
    catch (e) { return sendJson(res, 500, { error: '创建缓存目录失败：' + e.message }); }

    DL.jobs.set(id, job);
    DL.queue.push(id);
    dlPump();
    sendJson(res, 200, { id: id, status: job.status, engine: DL.version });
  });
}

function dlProgress(req, res, u) {
  const id = u.searchParams.get('id');
  if (!id) {
    const list = [];
    DL.jobs.forEach(function (j) { list.push(dlPublic(j)); });
    list.sort(function (a, b) { return b.createdAt - a.createdAt; });
    return sendJson(res, 200, { jobs: list, engine: DL.version, ok: !!DL.engine });
  }
  const job = DL.jobs.get(id);
  if (!job) return sendJson(res, 404, { error: '任务不存在或已过期' });
  sendJson(res, 200, dlPublic(job));
}

function dlCancelJob(job) {
  if (job.status === 'queued') {
    job.status = 'canceled';
    job.finishedAt = Date.now();
    try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch (e) {}
    return true;
  }
  if (job.status === 'running') {
    job.canceled = true;
    try { if (job.proc) job.proc.kill(); } catch (e) {}
    return true;
  }
  return false;
}

function dlServeFile(req, res, u) {
  const job = DL.jobs.get(String(u.searchParams.get('id') || ''));
  if (!job || job.status !== 'done' || !job.file) return sendText(res, 404, 'file not ready');

  let st;
  try { st = fs.statSync(job.file); } catch (e) { return sendText(res, 404, 'file missing'); }

  const total = st.size;
  const ext = path.extname(job.file).toLowerCase();
  const name = (job.title || 'video').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80) + ext;
  const headers = {
    'Content-Type': job.mime || DL_MIME[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(name)
  };

  const range = req.headers.range;
  if (range) {
    const rm = /bytes=(\d*)-(\d*)/.exec(range);
    if (rm) {
      let start = rm[1] ? parseInt(rm[1], 10) : 0;
      let end = rm[2] ? parseInt(rm[2], 10) : total - 1;
      if (isNaN(start) || start < 0) start = 0;
      if (isNaN(end) || end >= total) end = total - 1;
      if (start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + total }); return res.end(); }
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + total;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(job.file, { start: start, end: end }).pipe(res);
    }
  }

  headers['Content-Length'] = total;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(job.file).pipe(res);
}

/* =========================================================
 * 在线点播（不下载直接看）
 * ---------------------------------------------------------
 *   1. /api/dl/resolve?url=&quality=  先用 yt-dlp -j 摸清有哪些流
 *   2. 能直接播的（音视频一体的 mp4 / HLS 清单）→ 走 /proxy 转出去，
 *      该 CDN 只认视频页 Referer，所以额外带上 &ref=
 *   3. B 站这类只有「画面流 + 声音流」的 DASH 源 → 由 ffmpeg
 *      -c copy 边合边播（fragmented mp4 直出，不落盘）
 * =======================================================*/
const DL_PLAY = new Map();          // id -> 已解析的播放条目
const DL_PLAY_TTL = 15 * 60 * 1000; // 解析结果缓存 15 分钟（CDN 直链本身有时效）

function dlHeightLimit(quality) {
  const q = String(quality || '').toLowerCase();
  if (q === 'best' || q === 'audio') return 0;
  const m = /^(\d{3,4})p?$/.exec(q);
  return m ? parseInt(m[1], 10) : 1080;
}

function dlHasVideo(f) { return !!(f && f.vcodec && f.vcodec !== 'none'); }
function dlHasAudio(f) { return !!(f && f.acodec && f.acodec !== 'none'); }
// 直链 mp4/flv 这类"整个文件"格式，yt-dlp 不填 vcodec/acodec，当成音视频一体处理
function dlCodecsUnknown(f) { return !f.vcodec && !f.acodec; }

/* 从 yt-dlp 的 formats 里排出所有能试的播放路径，画质从高到低
   为什么要排一串而不是挑一条：会员视频/防盗链站点的免费格式有时能取，
   高清那条却被 403。只挑最高画质就整条挂掉，排一串才能自动退到能播的那档。 */
function dlPickCandidates(info, quality) {
  const lim = dlHeightLimit(quality);
  const fmts = (Array.isArray(info.formats) ? info.formats : []).filter(function (f) {
    if (!f || !f.url) return false;
    const h = f.height || 0;
    return !lim || !h || h <= lim;
  });
  const base = info.http_headers || {};
  const cands = [];

  // ① 音视频一体的文件：浏览器直接能播
  fmts.filter(function (f) {
    return /^(mp4|webm|mov)$/i.test(f.ext || '') && ((dlHasVideo(f) && dlHasAudio(f)) || dlCodecsUnknown(f));
  }).sort(function (a, b) { return (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0); })
    .forEach(function (f) {
      cands.push({ mode: 'direct', streamUrl: f.url, height: f.height || 0, headers: f.http_headers || base });
    });

  // ② HLS 清单（自带声音的），交给前端 hls.js
  fmts.filter(function (f) {
    return /m3u8/i.test(f.protocol || '') && (dlHasAudio(f) || dlCodecsUnknown(f));
  }).sort(function (a, b) { return (b.height || 0) - (a.height || 0); })
    .forEach(function (f) {
      cands.push({ mode: 'hls', streamUrl: f.url, height: f.height || 0, headers: f.http_headers || base });
    });

  // ③ DASH：画面和声音是两条流，只能边合边播
  const vs = fmts.filter(function (f) {
    return dlHasVideo(f) && !dlHasAudio(f) && /^(mp4|m4v|webm|mkv)$/i.test(f.ext || '');
  }).sort(function (a, b) { return (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0); });
  const as = fmts.filter(function (f) { return !dlHasVideo(f) && dlHasAudio(f); })
    .sort(function (a, b) { return (b.tbr || 0) - (a.tbr || 0); });
  if (as.length) {
    vs.forEach(function (v) {
      cands.push({
        mode: 'merge',
        streamUrl: v.url,
        audioUrl: as[0].url,
        height: v.height || 0,
        headers: v.http_headers || base
      });
    });
  }
  return cands;
}

// 跑一次 yt-dlp 拿 JSON 元信息
function dlRunJson(args, timeoutMs) {
  return new Promise(function (resolve, reject) {
    let proc;
    try {
      proc = spawn(DL.engine, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { return reject(e); }
    let out = '', err = '', done = false;
    const timer = setTimeout(function () {
      if (done) return;
      done = true;
      try { proc.kill(); } catch (e) {}
      reject(new Error('解析超时（链接可能要登录或站点太慢）'));
    }, timeoutMs || 45000);
    proc.stdout.on('data', function (c) { out += c.toString('utf8'); if (out.length > 8 * 1024 * 1024) out = out.slice(-4 * 1024 * 1024); });
    proc.stderr.on('data', function (c) { err = (err + c.toString('utf8')).slice(-3000); });
    proc.on('error', function (e) { if (!done) { done = true; clearTimeout(timer); reject(e); } });
    proc.on('close', function (code) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code !== 0) {
        const last = err.trim().split(/\r?\n/).filter(Boolean).pop() || ('yt-dlp 退出码 ' + code);
        return reject(new Error(last.replace(/^ERROR:\s*/i, '')));
      }
      const line = out.trim().split(/\r?\n/).filter(function (l) { return l.trim().charAt(0) === '{'; }).pop();
      if (!line) return reject(new Error('没拿到视频信息'));
      try { resolve(JSON.parse(line)); } catch (e) { reject(new Error('视频信息解析失败')); }
    });
  });
}

/* 取流探活：只读第一小块就断开，不用把整个文件拉下来 */
function dlStreamOk(code) {
  return code === 200 || code === 206 || (code >= 300 && code < 400);
}

async function dlProbeStream(url, headers) {
  if (!url) return -1;
  const h = { 'User-Agent': UA, 'Accept': '*/*', 'Range': 'bytes=0-1023' };
  const src = headers || {};
  Object.keys(src).forEach(function (k) {
    const lk = String(k).toLowerCase();
    if (!src[k] || lk === 'range' || lk === 'host' || lk === 'accept-encoding' || lk === 'content-length') return;
    h[k] = String(src[k]);
  });
  try {
    const r = await fetch(url, { method: 'GET', headers: h, redirect: 'follow', signal: AbortSignal.timeout(9000) });
    try {
      if (r.body) { const rd = r.body.getReader(); await rd.read(); try { rd.cancel(); } catch (e) {} }
    } catch (e) {}
    return r.status;
  } catch (e) {
    return -1;   // 网络层失败：不能当成「流没问题」
  }
}

/* 没装引擎时的自动补装：只在 Linux（部署环境）上跑，下载官方独立版
   Linux 版 yt-dlp_linux 是 ELF 可执行文件，不需要 python；
   发布页里不带后缀的 yt-dlp 是 python 脚本，Node 镜像里跑不起来。 */
let dlInstalling = false;
let dlInstallError = '';
let dlInstallTries = 0;
const dlInstallLog = [];
function dlLog(s) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + s;
  dlInstallLog.push(line);
  if (dlInstallLog.length > 14) dlInstallLog.shift();
  console.log('[dl] ' + s);
}

// GitHub 直连 + 几个常用镜像，哪个通走哪个
const YTDLP_URLS = [
  'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
  'https://ghproxy.net/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
  'https://gh-proxy.com/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
  'https://ghfast.top/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux'
];

// 边下边写盘，避免把 40MB 全塞内存；超时就中断换源
async function dlFetchTo(url, dest, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(function () { ac.abort(); }, timeoutMs);
  try {
    const r = await fetch(url, { redirect: 'follow', signal: ac.signal });
    if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
    const stream = require('stream');
    await stream.promises.pipeline(stream.Readable.fromWeb(r.body), fs.createWriteStream(dest, { mode: 0o755 }));
    return fs.statSync(dest).size;
  } finally {
    clearTimeout(timer);
  }
}

function dlAutoInstall() {
  if (dlInstalling || DL.engine || DL.detecting) return;
  if (process.platform === 'win32') return;                       // 本机有自己的引擎，不折腾
  if (String(process.env.DL_AUTO_INSTALL || '1') === '0') return; // 想关掉就设 DL_AUTO_INSTALL=0
  dlInstalling = true;
  dlInstallTries++;
  dlInstallError = '';
  dlLog('没找到 yt-dlp，开始自动下载 Linux 独立版（约 40MB），第 ' + dlInstallTries + ' 次');
  (async function () {
    const dirs = [path.join(ROOT, 'engine'), path.join(ROOT, 'bin')];
    for (let i = 0; i < YTDLP_URLS.length && !DL.engine; i++) {
      const url = YTDLP_URLS[i];
      let dest = '';
      for (let d = 0; d < dirs.length; d++) {
        try { fs.mkdirSync(dirs[d], { recursive: true }); fs.accessSync(dirs[d], fs.constants.W_OK); dest = path.join(dirs[d], 'yt-dlp'); break; } catch (e) {}
      }
      if (!dest) { dest = path.join(require('os').tmpdir(), 'yt-dlp'); }
      try {
        dlLog('下载源 ' + (i + 1) + '/' + YTDLP_URLS.length + ': ' + url);
        const size = await dlFetchTo(url, dest, 150000);
        if (size < 2 * 1024 * 1024) throw new Error('只下了 ' + Math.round(size / 1024) + 'KB，不像完整文件');
        const head = Buffer.alloc(2);
        const fd = fs.openSync(dest, 'r'); fs.readSync(fd, head, 0, 2, 0); fs.closeSync(fd);
        if (head[0] !== 0x7f || head[1] !== 0x45) throw new Error('不是 ELF 可执行文件，可能被拦成了网页');
        try { fs.chmodSync(dest, 0o755); } catch (e) {}
        const out = await dlProbe(dest, ['--version']);
        if (!/\d+\.\d+/.test(out)) throw new Error('下载完成但跑不起来（' + (out || '无输出').slice(0, 60) + '）');
        DL.engine = dest;
        DL.version = (out.trim().split(/\s+/).pop() || '').slice(0, 20);
        dlLog('自动安装成功: v' + DL.version + ' → ' + dest);
        try { fs.writeFileSync(path.join(path.dirname(dest), '.ytdlp-status'), 'YTDLP_RUNTIME_OK'); } catch (e) {}
      } catch (e) {
        dlInstallError = String((e && e.message) || e).slice(0, 160);
        dlLog('源 ' + (i + 1) + ' 失败: ' + dlInstallError);
      }
    }
    dlInstalling = false;
    if (!DL.engine) {
      dlLog('自动安装失败，' + (dlInstallTries < 6 ? '60 秒后重试' : '已重试多次，请检查服务器外网'));
      if (dlInstallTries < 6) setTimeout(dlAutoInstall, 60000);
    }
  })();
}

async function dlResolvePlay(req, res, u) {
  if (!DL.engine) return sendJson(res, 503, { error: '服务器上没装 yt-dlp，在线点播不可用' });

  const raw = String(u.searchParams.get('url') || '').trim();
  const m = raw.match(/https?:\/\/[^\s"'<>]+/i);
  if (!m) return sendJson(res, 400, { error: '没找到 http(s) 链接' });

  let target;
  try { target = new URL(m[0]); } catch (e) { return sendJson(res, 400, { error: '链接格式不对' }); }

  const host = target.hostname.toLowerCase();
  if (LOCAL_NAMES.test(host) || (isIpLiteral(host) && isPrivateIp(host)) || await resolvesToPrivate(host)) {
    return sendJson(res, 403, { error: '不允许访问内网地址' });
  }

  const quality = String(u.searchParams.get('quality') || '1080').slice(0, 12);

  let info;
  try {
    info = await dlRunJson(['-j', '--no-playlist', '--no-warnings', '--socket-timeout', '20', m[0]]);
  } catch (e) {
    return sendJson(res, 502, { error: '解析失败：' + (e.message || '未知错误') });
  }

  const cands = dlPickCandidates(info, quality);
  if (!cands.length) {
    return sendJson(res, 422, {
      error: '这个链接没有能直接在线播的流（只有分离画面/声音且无音频轨），请点「下载」存到片库再看',
      title: info.title || ''
    });
  }

  // 下发地址前先探活：会员视频/防盗链的流经常「有地址、取流 403」，
  // 直接丢给浏览器就是黑屏，往后退一档能播的反而更好。
  let pick = null;
  const tried = [];
  for (let i = 0; i < cands.length && i < 6; i++) {
    const c = cands[i];
    const vCode = await dlProbeStream(c.streamUrl, c.headers);
    const aCode = c.mode === 'merge' ? await dlProbeStream(c.audioUrl, c.headers) : 0;
    tried.push(c.mode + '@' + (c.height || '?') + ':' + vCode + (c.mode === 'merge' ? '/' + aCode : ''));
    if (dlStreamOk(vCode) && (c.mode !== 'merge' || dlStreamOk(aCode))) { pick = c; break; }
  }
  if (!pick) {
    // 全都不通也比直接报错强：拿最好的一档试一把，播放器失败了还能点下载
    console.warn('[dl] 候选流探活全部失败: ' + tried.join(' '));
    pick = cands[0];
  } else if (tried.length > 1) {
    console.log('[dl] 探活后退到: ' + tried[tried.length - 1]);
  }

  const id = crypto.randomBytes(6).toString('hex');
  const entry = {
    id: id,
    mode: pick.mode,
    streamUrl: pick.streamUrl,
    audioUrl: pick.audioUrl || '',
    headers: pick.headers || {},
    page: String(info.webpage_url || target.href),
    title: String(info.title || '在线点播').slice(0, 200),
    thumb: String(info.thumbnail || '').slice(0, 500),
    duration: Number(info.duration) || 0,
    height: pick.height || 0,
    quality: quality,
    at: Date.now()
  };
  DL_PLAY.set(id, entry);

  sendJson(res, 200, {
    ok: true,
    id: id,
    mode: entry.mode,
    title: entry.title,
    thumb: entry.thumb,
    duration: entry.duration,
    height: entry.height,
    // 播放地址统一走本站，前端不用关心 CDN 直链（也避免直链被别的页面拿去用）
    // merge 模式必须走 /api/dl/merge，别走 /stream（那边会回 409）
    playUrl: (entry.mode === 'merge' ? '/api/dl/merge?id=' : '/api/dl/stream?id=') + id
  });
}

function dlPlayEntry(id) {
  const entry = DL_PLAY.get(String(id || ''));
  if (!entry) return null;
  if (Date.now() - entry.at > DL_PLAY_TTL) { DL_PLAY.delete(entry.id); return null; }
  return entry;
}

/* 直链/HLS：直接内联走 /proxy 的转发逻辑（不再 302 跳转）
   为什么不能 302：Chrome 对媒体请求发 Range，服务器回 302 后浏览器跟随时会把 Range 丢掉，
   结果只能从 0 顺序读，拖进度条就卡死在原地。 */
function dlStreamEntry(req, res, u) {
  const entry = dlPlayEntry(u.searchParams.get('id'));
  if (!entry) return sendText(res, 404, 'play session expired, 请重新点播放');
  if (entry.mode === 'merge') {
    return sendText(res, 409, 'this entry needs merge, use /api/dl/merge');
  }
  const inner = new URL('http://local/proxy?url=' + encodeURIComponent(entry.streamUrl) +
    '&ref=' + encodeURIComponent(entry.page || ''));
  // 把解析时拿到的 http_headers（Cookie / UA 等）一并带上，
  // 会员视频的 CDN 常常只认这一套头，光有 Referer 会被 403
  return handleProxy(req, res, inner, entry.headers);
}

/* DASH：ffmpeg 把画面流+声音流合成 fragmented mp4 直接吐给浏览器，不落盘 */
function dlMergeStream(req, res, u) {
  const entry = dlPlayEntry(u.searchParams.get('id'));
  if (!entry) return sendText(res, 404, 'play session expired, 请重新点播放');
  if (entry.mode !== 'merge') return sendText(res, 409, 'this entry is direct/hls');
  if (!DL.ffmpegExe) return sendText(res, 503, '需要 ffmpeg 才能合并音轨');

  const h = entry.headers || {};
  const hdrStr = Object.keys(h).map(function (k) { return k + ': ' + h[k]; }).join('\r\n');
  const args = ['-hide_banner', '-loglevel', 'error'];

  if (hdrStr) args.push('-headers', hdrStr + '\r\n');
  args.push('-i', entry.streamUrl);
  if (hdrStr) args.push('-headers', hdrStr + '\r\n');
  args.push('-i', entry.audioUrl);
  args.push('-map', '0:v:0', '-map', '1:a:0', '-c', 'copy',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4', 'pipe:1');

  let proc;
  try {
    proc = spawn(DL.ffmpegExe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return sendText(res, 500, 'ffmpeg 启动失败: ' + e.message);
  }

  let aborted = false;
  let err = '';
  proc.stderr.on('data', function (c) { err = (err + c.toString('utf8')).slice(-2000); });

  // 先别急着发 200：ffmpeg 被 CDN 403 时一行数据都吐不出来，
  // 提前发头的话浏览器只会得到「0 字节的 200」直接黑屏，看不到原因。
  // 所以等第一块数据到了再发头，超时就回一段能看懂的错误文本。
  let started = false;
  const startTimer = setTimeout(function () {
    if (started) return;
    started = true;
    const last = err.split(/\r?\n/).filter(Boolean).pop() || '无输出';
    try { proc.kill(); } catch (e) {}
    sendText(res, 502, '取流失败：' + last.slice(0, 200) +
      ' —— 会员/需登录的视频请点「下载」存到片库再看');
  }, 12000);

  proc.stdout.on('data', function (chunk) {
    if (!started) {
      started = true;
      clearTimeout(startTimer);
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'none',
        'X-Content-Type-Options': 'nosniff'
      });
    }
    if (!res.write(chunk)) proc.stdout.pause();
  });
  res.on('drain', function () { try { proc.stdout.resume(); } catch (e) {} });

  proc.on('error', function (e) {
    clearTimeout(startTimer);
    console.warn('[dl] ffmpeg 启动失败: ' + e.message);
    if (!started) { started = true; sendText(res, 500, 'ffmpeg 启动失败: ' + e.message); }
    else try { res.destroy(); } catch (_) {}
  });

  const stop = function () {
    if (aborted) return;
    aborted = true;
    clearTimeout(startTimer);
    try { proc.kill(); } catch (e) {}
  };
  res.on('close', stop);
  req.on('aborted', stop);

  proc.on('close', function (code) {
    clearTimeout(startTimer);
    if (code && !aborted) console.warn('[dl] ffmpeg 退出码 ' + code + ': ' + err.split(/\r?\n/).pop());
    if (!started) { started = true; sendText(res, 502, '合并失败：' + (err.split(/\r?\n/).filter(Boolean).pop() || 'ffmpeg 无输出')); return; }
    try { res.end(); } catch (e) {}
  });
}

function handleDownloadApi(req, res, u) {
  const sub = u.pathname.replace(/^\/api\/dl\/?/, '').replace(/\/$/, '');

  if (!dlAuthed(req, u)) return sendJson(res, 401, { error: '需要 DL_TOKEN 授权' });

  if (sub === '' || sub === 'submit') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' });
    return dlCreate(req, res, u);
  }

  if (sub === 'health') {
    // 没引擎但也没在装：说明是刚开始或上次失败，顺手再试一次自动补装
    if (!DL.engine && !DL.detecting && !dlInstalling) dlAutoInstall();
    // 构建脚本会在 bin/.ytdlp-status 里留一句话（装成功 / 没装成功），
    // 出问题时前端能把「构建阶段没下载到」和「服务器没装」区分开
    let buildStatus = '';
    ['engine', 'bin'].forEach(function (d) {
      if (buildStatus) return;
      try { buildStatus = fs.readFileSync(path.join(ROOT, d, '.ytdlp-status'), 'utf8').trim().slice(0, 40); } catch (e) {}
    });
    return sendJson(res, 200, {
      ok: !!DL.engine,
      rev: BOOT_REV,
      detecting: DL.detecting,
      installing: dlInstalling,
      version: DL.version,
      engine: DL.engine ? path.basename(DL.engine) : '',
      ffmpeg: DL.ffmpeg,
      running: DL.running,
      queued: DL.queue.length,
      max: DL.maxRunning,
      protected: !!DL.token,
      buildStatus: buildStatus,
      installError: dlInstallError,
      installLog: dlInstallLog.slice(-6)
    });
  }

  // 排障用：一次性看清运行环境、引擎文件、ffmpeg、构建痕迹
  if (sub === 'diag') {
    function look(p) {
      try {
        const st = fs.statSync(p);
        return { path: p, size: Math.round(st.size / 1024) + 'KB', mode: (st.mode & 0o777).toString(8) };
      } catch (e) { return null; }
    }
    return Promise.all([
      dlProbe('ffmpeg', ['-version']),
      dlProbe(path.join(ROOT, 'engine', 'yt-dlp'), ['--version']),
      dlProbe(path.join(ROOT, 'bin', 'yt-dlp'), ['--version'])
    ]).then(function (r) {
      return sendJson(res, 200, {
        rev: BOOT_REV,
        node: process.version,
        platform: process.platform + '/' + process.arch,
        cwd: process.cwd(),
        root: ROOT,
        pathEnv: String(process.env.PATH || '').slice(0, 300),
        render: {
          isRender: !!process.env.RENDER,
          commit: String(process.env.RENDER_GIT_COMMIT || '').slice(0, 8),
          branch: String(process.env.RENDER_GIT_BRANCH || ''),
          service: String(process.env.RENDER_SERVICE_NAME || '')
        },
        files: {
          engineDir: (function () { try { return fs.readdirSync(path.join(ROOT, 'engine')); } catch (e) { return 'NO_DIR'; } })(),
          binDir: (function () { try { return fs.readdirSync(path.join(ROOT, 'bin')); } catch (e) { return 'NO_DIR'; } })(),
          engineBin: look(path.join(ROOT, 'engine', 'yt-dlp')),
          binBin: look(path.join(ROOT, 'bin', 'yt-dlp')),
          tmpBin: look(path.join(require('os').tmpdir(), 'yt-dlp')),
          status: (function () {
            const o = {};
            ['engine', 'bin'].forEach(function (d) {
              try { o[d] = fs.readFileSync(path.join(ROOT, d, '.ytdlp-status'), 'utf8').trim(); } catch (e) { o[d] = 'NONE'; }
            });
            return o;
          })()
        },
        probes: {
          ffmpeg: String(r[0] || '').slice(0, 120),
          engineBin: String(r[1] || '').slice(0, 120),
          binBin: String(r[2] || '').slice(0, 120)
        },
        engine: DL.engine,
        version: DL.version,
        ffmpeg: DL.ffmpeg,
        installing: dlInstalling,
        installTries: dlInstallTries,
        installError: dlInstallError,
        installLog: dlInstallLog
      });
    });
  }

  if (sub === 'progress') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: '只接受 GET' });
    return dlProgress(req, res, u);
  }

  if (sub === 'list') {
    const list = [];
    DL.jobs.forEach(function (j) { if (j.status === 'done') list.push(dlPublic(j)); });
    list.sort(function (a, b) { return b.createdAt - a.createdAt; });
    return sendJson(res, 200, { jobs: list });
  }

  if (sub === 'cancel') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' });
    return dlReadBody(req, function (err, body) {
      if (err) return sendJson(res, 400, { error: err.message });
      const job = DL.jobs.get(String(body.id || ''));
      if (!job) return sendJson(res, 404, { error: '任务不存在' });
      sendJson(res, 200, { ok: dlCancelJob(job) });
    });
  }

  if (sub === 'item') {
    if (req.method !== 'DELETE' && req.method !== 'POST') return sendJson(res, 405, { error: '只接受 DELETE' });
    const job = DL.jobs.get(String(u.searchParams.get('id') || ''));
    if (!job) return sendJson(res, 404, { error: '任务不存在' });
    dlCancelJob(job);
    try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch (e) {}
    DL.jobs.delete(job.id);
    return sendJson(res, 200, { ok: true });
  }

  if (sub === 'dirs') {
    // 「存到本机文件夹」的默认目录（桌面版还会让用户自己选）
    const home = os.homedir();
    return sendJson(res, 200, {
      home: home,
      downloads: path.join(home, 'Downloads'),
      videos: path.join(home, 'Videos'),
      cacheRoot: DL.root
    });
  }

  if (sub === 'export') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' });
    return dlReadBody(req, function (err, body) {
      if (err) return sendJson(res, 400, { error: err.message });
      const job = DL.jobs.get(String(body.id || ''));
      if (!job) return sendJson(res, 404, { error: '任务不存在' });
      if (job.status !== 'done' || !job.file) return sendJson(res, 409, { error: '任务还没下载完' });
      let dir = String(body.dir || '').trim();
      if (!dir) return sendJson(res, 400, { error: '没有指定保存目录' });
      try {
        dir = path.resolve(dir);
        fs.mkdirSync(dir, { recursive: true });
        if (!fs.statSync(dir).isDirectory()) throw new Error('不是文件夹');
      } catch (e) {
        return sendJson(res, 400, { error: '目录不可用：' + e.message });
      }
      dlExportJob(job, dir, function (e2, target) {
        if (e2) return sendJson(res, 500, { error: '写入失败：' + e2.message });
        sendJson(res, 200, { ok: true, path: target, dir: dir, bytes: job.bytes || 0 });
      });
    });
  }

  if (sub === 'file') return dlServeFile(req, res, u);

  // 在线点播：解析 → 播放（直链/HLS 走代理，DASH 走 ffmpeg 边合边播）
  if (sub === 'resolve') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: '只接受 GET' });
    return dlResolvePlay(req, res, u);
  }
  if (sub === 'stream') return dlStreamEntry(req, res, u);
  if (sub === 'merge') return dlMergeStream(req, res, u);

  return sendJson(res, 404, { error: '未知接口：' + sub });
}

/* =========================================================
 * HTTP 入口
 * =======================================================*/
const server = http.createServer(function (req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://localhost:' + PORT);
  } catch (e) {
    return sendText(res, 400, 'bad request');
  }

  // 健康检查：给外部 uptime 监控用，防 Render 免费实例休眠
  if (url.pathname === '/healthz') {
    return sendText(res, 200, 'ok');
  }

  // 链接直下（yt-dlp）：POST 提交、DELETE 删除，所以放在「只允许 GET」的静态判断之前
  if (url.pathname === '/api/dl' || url.pathname.indexOf('/api/dl/') === 0) {
    handleDownloadApi(req, res, url);
    return;
  }

  // App 视频源：平台搜索 + 官方流解析（服务端跑，避开浏览器跨域）
  if (url.pathname === '/api/app' || url.pathname.indexOf('/api/app/') === 0) {
    appSources.handle(req, res, url).catch(function (e) {
      try { sendJson(res, 200, { ok: false, error: 'app-sources: ' + (e && e.message || e) }); } catch (_) {}
    });
    return;
  }

  if (url.pathname === '/proxy') {
    // 预检：多域名分流 / 带 Range 的跨域请求会先发 OPTIONS，不给过就整条路都不通
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, Origin',
        'Access-Control-Max-Age': '86400',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
        'Content-Length': '0'
      });
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendText(res, 405, 'method not allowed');
    }
    handleProxy(req, res, url);
    return;
  }

  if (url.pathname === '/favicon.ico') {
    // 浏览器默认请求，没这个文件就静默 204，省一条 404 日志
    try {
      if (!fs.existsSync(path.join(ROOT, 'favicon.ico'))) { res.writeHead(204); return res.end(); }
    } catch (e) {}
  }

  let pathname = '';
  try {
    pathname = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch (e) {
    return sendText(res, 400, 'bad path');
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendText(res, 405, 'method not allowed');
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, function () {
  console.log('澪鸢本地服务已启动: http://localhost:' + PORT);
  console.log('代理模式: ' + PROXY_MODE + '，白名单域名数: ' + ALLOW.length);
  console.log('压缩: 运行 node build.js 生成 .br/.gz 后，首屏体积约减少 70%');
  dlDetect().catch(function (e) { console.warn('[dl] 引擎检测失败: ' + e.message); });
  // 部署平台上的保底手段：构建阶段没装成功时，这里自己下一次（约 40MB）。
  // 下到 bin/ 里就能被 dlDetect 认到；容器重启后会重下一次，属于可接受的代价。
  setTimeout(function () {
    if (!DL.engine && !DL.detecting) dlAutoInstall();
  }, 3000);
  dlCleanup();
  console.log('链接直下: 正在检测 yt-dlp…');
});

// 每半小时清一次过期临时文件
setInterval(dlCleanup, 30 * 60 * 1000).unref();