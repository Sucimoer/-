/* ====================================================================
   桌面版窗口按钮（注入到页面里）
   --------------------------------------------------------------------
   桌面版把系统标题栏整个去掉了，窗口内容一直铺到最顶边：
   本来那条深色横条不存在，首图/轮播直接顶到窗口上沿，
   「─ □ ✕」画在页面右上角、浮在画面之上（半透明白 + 阴影），
   和背景自然融在一起，看起来就是应用自己的一部分。

   程序菜单已经取消：检查更新挪进「设置 → 基础设置」，下载目录入口挪到离线片库。

   只在 WebView2 宿主里才启用，浏览器里打开不受任何影响。
   ==================================================================== */
(function () {
  'use strict';

  var wv = window.chrome && window.chrome.webview;
  if (!wv || window.__LY_CHROME__) return;
  window.__LY_CHROME__ = true;
  window.__LY_DESKTOP_WEBVIEW__ = true;

  var BAND = 42;            // 顶部可拖动的区域高度
  var root = document.documentElement;
  root.classList.add('ldesk');

  function post(o) { try { wv.postMessage(o); } catch (e) { } }

  // 页面里的按钮（设置页 / 离线片库）调这两个
  window.ldCheckUpdate = function () { post({ type: 'ly-check-update' }); };
  window.ldOpenCache = function () { post({ type: 'ly-open-cache' }); };

  // ---------------- 样式 ----------------
  var CSS = [
    'html.ldesk body{padding-top:0 !important}',
    /* 桌面版顶栏几乎全透：只留极淡的压暗，画面基本原样透上来 */
    'html.ldesk .top::before{background:linear-gradient(to bottom,',
    '  rgba(6,8,12,.34) 0%,rgba(6,8,12,.15) 55%,rgba(6,8,12,0) 100%) !important}',
    /* 站点自己的顶栏就是「标题栏」：给右上角的窗口按钮让出位置 */
    'html.ldesk .top{padding-right:var(--ldpad,160px) !important}',
    /* 顶栏所有元素和搜索框一样高、一样圆、一样居中 */
    'html.ldesk .top .icon-btn{width:var(--ldh,44px) !important;height:var(--ldh,44px) !important;',
    '  border-radius:var(--ldr,14px) !important;display:flex;align-items:center;justify-content:center}',
    'html.ldesk .top .brand .mark{width:calc(var(--ldh,44px) - 14px);height:calc(var(--ldh,44px) - 14px)}',
    'html.ldesk #ldWin{position:fixed;right:10px;top:var(--ldtop,12px);height:var(--ldh,44px);',
    '  display:flex;align-items:stretch;z-index:2147483600;pointer-events:none;',
    '  user-select:none;-webkit-user-select:none}',
    'html.ldesk #ldWin button{pointer-events:auto;width:var(--ldbw,46px);height:var(--ldh,44px);',
    '  padding:0;margin:0;display:flex;align-items:center;justify-content:center;',
    '  border:0;border-radius:var(--ldr,14px);background:transparent;color:#fff;cursor:default;',
    '  opacity:.9;transition:background .12s ease,opacity .12s ease}',
    'html.ldesk #ldWin button:hover{background:rgba(255,255,255,.17);opacity:1}',
    'html.ldesk #ldWin button:active{background:rgba(255,255,255,.26)}',
    'html.ldesk #ldWin svg{width:12px;height:12px;display:block;',
    '  filter:drop-shadow(0 1px 2px rgba(0,0,0,.7));pointer-events:none}',
    'html.ldesk #ldWin #ldClose:hover{background:#c42b1c}',
    'html.ldesk.fs #ldWin{display:none}',
    /* 提示框：主题深色，替代系统白底 MessageBox */
    'html.ldesk #ldNoticeOv{position:fixed;inset:0;z-index:2147483600;display:none;',
    '  background:rgba(4,6,10,.52);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}',
    'html.ldesk #ldNoticeOv.show{display:block;animation:ldFade .14s ease}',
    'html.ldesk #ldNotice{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);',
    '  width:min(440px,calc(100vw - 64px));padding:20px 20px 16px;border-radius:14px;',
    '  background:rgba(19,21,27,.98);border:1px solid rgba(255,255,255,.1);color:#d9e0ec;',
    '  box-shadow:0 26px 70px rgba(0,0,0,.66);font:13.5px/1.62 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;',
    '  -webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);user-select:none;-webkit-user-select:none}',
    'html.ldesk #ldNotice h4{margin:0 0 12px;font-size:15px;font-weight:600;color:#eef3fb;letter-spacing:.3px}',
    'html.ldesk #ldNotice .bd{color:#a9b4c6;max-height:52vh;overflow:auto;word-break:break-all}',
    'html.ldesk #ldNotice .ft{display:flex;justify-content:flex-end;margin-top:18px}',
    'html.ldesk #ldNotice .ok{min-width:96px;height:34px;padding:0 16px;border:0;border-radius:9px;cursor:default;',
    '  font:13.5px/1 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;color:#04121a;',
    '  background:linear-gradient(180deg,#63e8ff,#38d3f2)}',
    'html.ldesk #ldNotice .ok:hover{filter:brightness(1.07)}',
    '@keyframes ldFade{from{opacity:0}to{opacity:1}}'
  ].join('\n');

  function injectCss() {
    var s = document.createElement('style');
    s.id = 'ldWinStyle';
    s.textContent = CSS;
    (document.head || root).appendChild(s);
  }

  // ---------------- 图标 ----------------
  var SVG = {
    min: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round"><path d="M2.2 6h7.6"/></svg>',
    max: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.15"><rect x="2.3" y="2.3" width="7.4" height="7.4" rx="1.1"/></svg>',
    restore: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.15"><rect x="2" y="3.6" width="6.2" height="6.2" rx="1"/><path d="M4.1 3.6V2.5a.9.9 0 0 1 .9-.9h4.1a.9.9 0 0 1 .9.9v4.1a.9.9 0 0 1-.9.9H9.1"/></svg>',
    close: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M2.6 2.6l6.8 6.8M9.4 2.6l-6.8 6.8"/></svg>'
  };

  var bar, btnMax;

  // 以搜索框为准：窗口按钮和顶栏图标都取搜索框的高度、圆角、垂直位置
  function syncMetrics() {
    var sb = document.querySelector('.searchbar');
    if (!sb) return;
    var r = sb.getBoundingClientRect();
    if (!r.height) return;
    var h = Math.round(r.height);
    var w = Math.round(h * 1.12);
    root.style.setProperty('--ldh', h + 'px');
    root.style.setProperty('--ldbw', w + 'px');
    root.style.setProperty('--ldtop', Math.round(r.top) + 'px');
    root.style.setProperty('--ldr', Math.round(Math.min(h / 2, 16)) + 'px');
    root.style.setProperty('--ldpad', (w * 3 + 26) + 'px');
  }

  function build() {
    if (document.getElementById('ldWin')) return;
    bar = document.createElement('div');
    bar.id = 'ldWin';
    bar.innerHTML =
      '<button id="ldMin" title="最小化">' + SVG.min + '</button>' +
      '<button id="ldMax" title="最大化">' + SVG.max + '</button>' +
      '<button id="ldClose" title="关闭">' + SVG.close + '</button>';
    document.body.appendChild(bar);

    btnMax = bar.querySelector('#ldMax');
    bar.querySelector('#ldMin').addEventListener('click', function () { post({ type: 'ly-win', action: 'min' }); });
    btnMax.addEventListener('click', function () { post({ type: 'ly-win', action: 'max' }); });
    bar.querySelector('#ldClose').addEventListener('click', function () { post({ type: 'ly-win', action: 'close' }); });
  }

  function renderMax(max) {
    if (!btnMax) return;
    btnMax.innerHTML = max ? SVG.restore : SVG.max;
    btnMax.title = max ? '还原' : '最大化';
  }

  // ---------------- 提示框（替代系统 MessageBox） ----------------
  var noticeOv = null, noticed = false;

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function notice(title, body) {
    if (!noticeOv) {
      noticeOv = document.createElement('div');
      noticeOv.id = 'ldNoticeOv';
      noticeOv.innerHTML = '<div id="ldNotice"><h4></h4><div class="bd"></div>' +
        '<div class="ft"><button class="ok" type="button">关闭</button></div></div>';
      document.body.appendChild(noticeOv);
      noticeOv.addEventListener('mousedown', function (e) {
        if (e.target === noticeOv) { closeNotice(); return; }
        e.stopPropagation();
      });
      noticeOv.querySelector('.ok').addEventListener('click', closeNotice);
    }
    var lines = String(body || '').replace(/\r/g, '').split('\n');
    var html = [];
    for (var i = 0; i < lines.length; i++) {
      html.push(lines[i] === '' ? '<div style="height:7px"></div>' : '<div>' + esc(lines[i]) + '</div>');
    }
    noticeOv.querySelector('h4').textContent = title || '提示';
    noticeOv.querySelector('.bd').innerHTML = html.join('');
    noticeOv.classList.add('show');
    noticed = true;
  }

  function closeNotice() {
    if (noticeOv) noticeOv.classList.remove('show');
    noticed = false;
  }

  // ---------------- 拖动 / 双击 ----------------
  function interactive(el) {
    for (var n = el; n && n !== document.body; n = n.parentElement) {
      var tag = n.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' ||
          tag === 'A' || tag === 'VIDEO' || n.isContentEditable ||
          (n.classList && (n.classList.contains('no-drag') || n.classList.contains('searchbar')))) return true;
      if (n.id === 'ldWin') return true;
    }
    return false;
  }

  function inBand(e) {
    return e.clientY >= 0 && e.clientY <= BAND && e.clientX >= 0 &&
           e.clientX <= window.innerWidth - 180;
  }

  // 拖窗口：用页面自己的鼠标坐标算位移交给宿主，
  // 不用系统的「按标题栏拖动」（WebView2 抢了鼠标捕获，那条路会断）
  var dragging = false, lx = 0, ly = 0;

  document.addEventListener('mousedown', function (e) {
    if (e.button !== 0 || !inBand(e)) return;
    if (interactive(e.target)) return;
    dragging = true;
    lx = e.screenX; ly = e.screenY;
    post({ type: 'ly-drag-start' });
    e.preventDefault();
  }, true);

  document.addEventListener('mousemove', function (e) {
    if (!dragging) return;
    var dx = e.screenX - lx, dy = e.screenY - ly;
    if (!dx && !dy) return;
    lx = e.screenX; ly = e.screenY;
    post({ type: 'ly-move', dx: dx, dy: dy });
  }, true);

  document.addEventListener('mouseup', function () {
    if (!dragging) return;
    dragging = false;
    post({ type: 'ly-drag-end' });
  }, true);

  document.addEventListener('dblclick', function (e) {
    if (e.button !== 0 || !inBand(e)) return;
    if (interactive(e.target)) return;
    post({ type: 'ly-win', action: 'max' });
  }, true);

  document.addEventListener('keydown', function (e) {
    if (noticed && (e.key === 'Escape' || e.keyCode === 27)) {
      closeNotice();
      e.stopPropagation();
    }
  }, true);

  // 全屏播放时把窗口按钮收起来
  document.addEventListener('fullscreenchange', function () {
    root.classList.toggle('fs', !!document.fullscreenElement);
  });

  // ---------------- 版本号填进设置页 ----------------
  function fillVersion(version, build) {
    var v = document.getElementById('ldAppVer');
    if (v) v.textContent = 'v' + version;
    var b = document.getElementById('ldAppBuild');
    if (b) b.textContent = build ? ' · 构建 ' + build : '';
    document.documentElement.setAttribute('data-ld-ver', version || '');
  }

  wv.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d) return;
    if (d.type === 'ly-win-state') renderMax(!!d.maximized);
    else if (d.type === 'ly-notice') notice(d.title, d.body);
    else if (d.type === 'ly-app') fillVersion(d.version, d.build);
  });

  function boot() {
    injectCss();
    build();
    syncMetrics();
    setTimeout(syncMetrics, 300);
    setTimeout(syncMetrics, 1200);
    window.addEventListener('resize', syncMetrics);
    post({ type: 'ly-ready' });
    // 少数情况下宿主脚本比本脚本晚一拍，补发一次
    setTimeout(function () { post({ type: 'ly-ready' }); }, 800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
