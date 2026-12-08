/* 澪鸢 PWA Service Worker：应用壳离线缓存（缓存优先，后台更新）+ 网络优先回退 */
const CACHE_NAME = 'lingyuan-shell-v2';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './css/ai.css',
  './css/enhanced.css',
  './js/lib-ready.js',
  './js/core.js',
  './js/ai.js',
  './js/enhanced.js',
  './picture/kuangsan.png',
  './picture/bai.png'
];

// 壳资源扩展名：走缓存优先，避免每次都等 Render 冷启动回源
const SHELL_EXT = ['.html', '.css', '.js', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.webmanifest'];

self.addEventListener('install', function(e){
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then(function(c){ return c.addAll(SHELL); })
      .then(function(){ return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function(e){
  e.waitUntil(
    caches.keys()
      .then(function(keys){
        return Promise.all(keys.filter(function(k){ return k !== CACHE_NAME; }).map(function(k){ return caches.delete(k); }));
      })
      .then(function(){ return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function(e){
  var req = e.request;
  if(req.method !== 'GET') return;
  var url = new URL(req.url);
  if(url.origin !== location.origin) return;

  // /proxy 转发的是视频/接口数据，绝不缓存，避免占用存储或返回过期分片
  if(url.pathname === '/proxy') return;

  var isShell = SHELL_EXT.some(function(ext){ return url.pathname.toLowerCase().endsWith(ext); });

  if(isShell){
    // 缓存优先：命中直接返回（快），后台静默更新缓存（下次用新版）
    e.respondWith(
      caches.match(req).then(function(hit){
        var fetched = fetch(req).then(function(res){
          if(res && res.ok){
            var copy = res.clone();
            caches.open(CACHE_NAME).then(function(c){ c.put(req, copy); }).catch(function(){});
          }
          return res;
        }).catch(function(){ return hit; });
        return hit || fetched;
      })
    );
  }else{
    // 其余同源请求：网络优先，失败回退缓存
    e.respondWith(
      fetch(req)
        .then(function(res){
          if(res && res.ok){
            var copy = res.clone();
            caches.open(CACHE_NAME).then(function(c){ c.put(req, copy); }).catch(function(){});
          }
          return res;
        })
        .catch(function(){
          return caches.match(req).then(function(hit){ return hit || caches.match('./index.html'); });
        })
    );
  }
});
