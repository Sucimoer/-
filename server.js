// 澪鸢 本地静态服务 + 同源 CORS 代理（Node.js，无需管理员权限）
// 2026-12-08 播放卡顿优化版：
//   1. /proxy 改为「流式管道转发」，不再把整段视频/分片先读进内存再回包，
//      避免大文件占内存、首帧等待过长；视频/分片直接边收边发。
//   2. 完整支持 Range 断点续传（206 / 200 透传），拖动进度条、分片续拉更稳。
//   3. 文本类静态资源（html/js/css）按需 gzip 压缩，并带静态缓存头，二次打开更快。
//   4. 补充常见视频/字幕/图片 MIME 类型，避免浏览器按 octet-stream 下载。
// 用法：
//   node server.js  →  http://localhost:8123
//   云平台（Render 等）通过环境变量注入 PORT。
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { URL } = require('url');

const ROOT = __dirname;
const PORT = process.env.PORT || 8123;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

// ---- 内容类型映射（补全视频/分片/字幕/图片）----
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.flv': 'video/x-flv',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.aac': 'audio/aac',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'application/x-subrip; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8'
};

// 静态资源防路径穿越
function safeResolve(p) {
  const clean = (p || '').replace(/^\/+/, '');
  const resolved = path.resolve(ROOT, clean);
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) return null;
  return resolved;
}

// ---- 流式代理：边收边发，保留 Range / 状态码 / 关键响应头 ----
async function handleProxy(req, res, target) {
  const ctl = new AbortController();
  // 大文件放宽到 60s；空闲无数据再中断，避免悬挂连接
  const timer = setTimeout(() => ctl.abort(), 60000);
  try {
    const headers = { 'User-Agent': UA, Accept: '*/*' };
    if (req.headers.referer) headers.Referer = req.headers.referer;
    if (req.headers.origin) headers.Origin = req.headers.origin;
    if (req.headers.range) headers.Range = req.headers.range;

    const upstream = await fetch(target, { method: 'GET', headers, signal: ctl.signal });

    // 透传对播放器有用的响应头
    const pass = ['content-type', 'content-length', 'accept-ranges', 'content-range',
      'content-disposition', 'cache-control', 'etag', 'last-modified', 'expires'];
    const out = {};
    pass.forEach(k => { const v = upstream.headers.get(k); if (v) out[k] = v; });
    out['Access-Control-Allow-Origin'] = '*';
    // 允许跨域读取时长/缓冲等信息（HLS/MP4 播放需要）
    out['Access-Control-Expose-Headers'] = 'Content-Length, Content-Range, Accept-Ranges, Content-Disposition';

    res.writeHead(upstream.status, out);

    const body = upstream.body;
    if (!body) { res.end(); return; }
    // Web Stream → 逐块回传，避免整段进内存
    const reader = body.getReader();
    const pump = async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) { res.end(); break; }
          if (!res.writableEnded) res.write(Buffer.from(value));
        }
      } catch (e) {
        if (!res.writableEnded) res.end();
      }
    };
    pump();

    req.on('close', () => { try { reader.cancel(); } catch (e) {} clearTimeout(timer); });
  } catch (e) {
    clearTimeout(timer);
    if (!res.headersSent) {
      res.writeHead(502, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('proxy error: ' + e.message);
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    clearTimeout(timer);
  }
}

// ---- 静态文件服务：文本 gzip + 缓存头 ----
function serveStatic(req, res, filePath) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';

    // 二进制不压缩；html/js/css/json 文本按需 gzip
    const compressible = ['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.map']
      .includes(ext);
    const acceptEnc = req.headers['accept-encoding'] || '';

    const baseHeaders = { 'Content-Type': type };
    // 静态壳资源带 7 天强缓存，html 短缓存保证更新
    if (ext === '.html') {
      baseHeaders['Cache-Control'] = 'no-cache';
    } else if (compressible || ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg'].includes(ext)) {
      baseHeaders['Cache-Control'] = 'public, max-age=604800';
    } else {
      baseHeaders['Cache-Control'] = 'public, max-age=3600';
    }

    if (compressible && /\b(gzip|deflate)\b/.test(acceptEnc)) {
      fs.readFile(filePath, (rerr, data) => {
        if (rerr) { res.writeHead(500); return res.end('read error'); }
        const useGzip = /\bgzip\b/.test(acceptEnc);
        const payload = useGzip ? zlib.gzipSync(data) : zlib.deflateSync(data);
        baseHeaders['Content-Encoding'] = useGzip ? 'gzip' : 'deflate';
        baseHeaders['Vary'] = 'Accept-Encoding';
        baseHeaders['Content-Length'] = payload.length;
        res.writeHead(200, baseHeaders);
        res.end(payload);
      });
      return;
    }

    baseHeaders['Content-Length'] = st.size;
    res.writeHead(200, baseHeaders);
    fs.createReadStream(filePath).pipe(res);
  });
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost:' + PORT);

  // ---- CORS 代理 ----
  if (url.pathname === '/proxy') {
    const target = url.searchParams.get('url');
    if (!target || !/^https?:\/\//i.test(target)) {
      res.writeHead(400, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('missing url param');
    }
    return handleProxy(req, res, target);
  }

  // ---- 静态文件 ----
  const pathname = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const filePath = safeResolve(pathname === '' ? 'index.html' : pathname);
  if (!filePath) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('forbidden');
  }
  serveStatic(req, res, filePath);
}).listen(PORT, () => {
  console.log('澪鸢本地服务已启动: http://localhost:' + PORT);
  console.log('播放代理已优化：流式转发 + Range 续传 + 静态压缩缓存');
});
