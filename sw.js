/* 澪鸢 PWA Service Worker
 *
 * 本版（2026-12-09）修复了三个会实际影响使用的问题：
 *   1. 不再拦截 /proxy —— 之前视频分片、m3u8 清单会被塞进缓存，
 *      既撑爆存储，又干扰浏览器原生的 Range 流式请求（表现为卡顿、拖不动进度条）
 *   2. 不再拦截带 Range 的请求（视频拖动进度必须交给浏览器原生处理）
 *   3. install 阶段由 addAll 改为 allSettled —— 之前清单里任何一个文件 404，
 *      整个 Service Worker 安装失败，PWA 直接不可用
 *
 * 缓存策略：
 *   - 页面导航：网络优先，断网回退缓存的首页
 *   - 静态资源：缓存优先（HTML 里的 ?v= 会随文件修改自动变，所以不会拿到旧版本）
 *   - 其它（接口、视频、跨域）：完全不拦截
 *
 * 2026-12-11：缓存名升级到 v8（旧条目在 activate 时清掉），并加了条数上限，
 * 避免 ?v= 每变一次就多留一份旧文件、缓存只增不减；
 * 同版追加：/api/ 开头的请求（链接直下）一律不拦截。
 * （改图片/脚本后如果希望老用户立刻拿到新文件，把下面的 v8 数字往上加一位即可）
 */
const CACHE_NAME = 'lingyuan-shell-v15';
const CACHE_MAX = 80;   // 单个缓存最多留这么多条

/* 只预缓存“离线也必须有”的文件，别把大文件或易变文件塞进来 */
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/mobile.css',
  './js/mobile-nav.js',
  './picture/kuangsan.webp',
  './picture/bai.webp'
];

/* 缓存条数超了就按写入顺序删最旧的一批 */
function pruneCache() {
  return caches.open(CACHE_NAME).then(function (c) {
    return c.keys().then(function (keys) {
      if (keys.length <= CACHE_MAX) return;
      return Promise.all(keys.slice(0, keys.length - CACHE_MAX).map(function (k) {
        return c.delete(k);
      }));
    });
  }).catch(function () {});
}

/* 可以走缓存优先的静态资源类型 */
const STATIC_EXT = /\.(css|js|png|jpg|jpeg|gif|webp|avif|svg|ico|woff|woff2|ttf)$/i;

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE_NAME)
      // allSettled：单个文件缺失只是少缓存一个，不再导致整体安装失败
      .then(function (c) {
        return Promise.allSettled(SHELL.map(function (u) { return c.add(u); }));
      })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE_NAME; })
          .map(function (k) { return caches.delete(k); }));
      })
      .then(pruneCache)
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // 代理流量（接口、视频清单、分片）绝不进缓存
  if (url.pathname === '/proxy') return;

  // 链接直下的下载/取文件接口同理，交给网络本身
  if (url.pathname.indexOf('/api/') === 0) return;

  // 站点公告（根目录 announcement.js）随时会改，不进缓存，永远取最新的
  // 断网的代价只是不弹公告，其它功能不受影响
  if (url.pathname === '/announcement.js' || url.pathname === '/announcement.json') return;

  // 断点续传 / 拖动进度条用的是 Range 请求，交给浏览器原生处理
  if (req.headers.get('range')) return;

  // 页面导航：网络优先，断网回退首页
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).catch(function () {
        return caches.match('./index.html').then(function (hit) {
          return hit || caches.match('./');
        });
      })
    );
    return;
  }

  // 静态资源：缓存优先
  if (STATIC_EXT.test(url.pathname)) {
    e.respondWith(
      caches.match(req).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.ok && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME)
              .then(function (c) { return c.put(req, copy); })
              .then(pruneCache)
              .catch(function () {});
          }
          return res;
        });
      })
    );
    return;
  }

  // 其余请求直接走网络，不拦截
});