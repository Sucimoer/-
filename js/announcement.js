/* =========================================================
 *  澪鸢 · 站点公告弹窗【逻辑文件】
 *
 *  内容全部在根目录的 announcement.js 里，本文件只负责三件事：
 *    1. 什么时候弹（进站自动弹 / 全屏看片时先不打扰）
 *    2. 内容怎么渲染（段落、小标题、列表，支持 **加粗** 和 [链接](https://…)）
 *    3. 「不再显示」怎么记（localStorage 存一个内容指纹，内容一变就重新弹）
 *
 *  为什么用「内容指纹」而不是版本号：
 *    手改版本号很容易忘。这里把标题/正文等拼起来算一个 hash 存下来，
 *    下次进站对比一下：一样就跳过，不一样就当成新公告重新弹。
 *    所以哪怕只改了一个字，也会重新提醒，不会出现「改了公告老用户看不到」。
 *
 *  对外接口（方便你在别处调用）：
 *    window.openAnnouncement(true)   强制打开公告（设置面板里那个按钮就用它）
 *    window.closeAnnouncement('confirm' | 'dismiss')
 *  预览：网址后加 ?ann=1 强制弹一次。
 * =======================================================*/
(function () {
  'use strict';

  var STORE_KEY = 'lingyuan_announcement_v1';   // { fp: '内容指纹', at: 毫秒时间戳 }
  var pending = false;                          // 等着弹（可能因为在全屏看片）

  /* ---------------- 小工具 ---------------- */

  function cfg() { return window.ANNOUNCEMENT || null; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 先整体转义，再把 **加粗** / [文字](链接) 还原成标签，顺序不能反（否则会变成 XSS 入口）
  function inline(s) {
    var out = esc(s);
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, function (m, text, url) {
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + text + '</a>';
    });
    return out.replace(/\n/g, '<br>');
  }

  // 双路 FNV-1a：够短、够稳，不需要引入 md5 之类的库
  function hash(str) {
    var h1 = 0x811c9dc5, h2 = 0x7fed2c15;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
      h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    }
    return h1.toString(36) + '-' + h2.toString(36);
  }

  function fingerprint(c) {
    return hash([
      c.version || '', c.badge || '', c.title || '', c.subtitle || '', c.date || '',
      JSON.stringify(c.blocks || []), c.tip || '', c.confirmText || '', c.dismissText || ''
    ].join('\u0001'));
  }

  // 隐私模式 / 禁用存储时 localStorage 会直接抛错，这里全部吞掉，最坏情况就是每次都弹
  function readStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null') || {}; } catch (e) { return {}; }
  }
  function writeStore(obj) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(obj)); } catch (e) {}
  }

  function setText(id, text) {
    var el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = text ? inline(text) : '';
    el.style.display = text ? '' : 'none';
  }

  /* ---------------- 渲染 ---------------- */

  function bodyHTML(blocks) {
    var out = '';
    (blocks || []).forEach(function (b) {
      if (!b) return;
      if (typeof b === 'string') {
        if (b.trim()) out += '<p class="ann-p">' + inline(b) + '</p>';
        return;
      }
      if (b.h) out += '<h3 class="ann-h">' + inline(b.h) + '</h3>';
      if (b.p) {
        var ps = Array.isArray(b.p) ? b.p : String(b.p).split('\n\n');
        ps.forEach(function (t) {
          if (String(t == null ? '' : t).trim()) out += '<p class="ann-p">' + inline(t) + '</p>';
        });
      }
      if (b.list && b.list.length) {
        out += '<ul class="ann-ul">';
        b.list.forEach(function (it) {
          if (it != null && String(it).trim()) out += '<li>' + inline(it) + '</li>';
        });
        out += '</ul>';
      }
    });
    return out;
  }

  /* ---------------- 开 / 关 ---------------- */

  function open(force) {
    var c = cfg();
    var dlg = document.getElementById('annDialog');
    var mask = document.getElementById('annMask');
    if (!c || !dlg || !mask) return false;

    if (!force) {
      if (c.enabled === false) return false;
      if (c.autoShow === false) return false;
      if (readStore().fp === fingerprint(c)) return false;   // 这条已经点过「不再显示」
    }
    if (dlg.classList.contains('open')) return true;

    var body = document.getElementById('annBody');
    var html = bodyHTML(c.blocks);
    if (!html) return false;
    body.innerHTML = html;
    body.scrollTop = 0;

    setText('annBadge', c.badge || '');
    setText('annTitle', c.title || '站点公告');
    setText('annSub', c.subtitle || '');
    setText('annTip', c.tip || '');

    var dateEl = document.getElementById('annDate');
    if (dateEl) {
      dateEl.textContent = c.date || '';
      dateEl.style.display = c.date ? '' : 'none';
    }
    var okBtn = document.getElementById('annOkBtn');
    var disBtn = document.getElementById('annDismissBtn');
    if (okBtn) okBtn.textContent = c.confirmText || '确认';
    if (disBtn) disBtn.textContent = c.dismissText || '不再显示';

    mask.classList.add('open');
    dlg.classList.add('open');
    document.body.classList.add('ann-lock');
    if (okBtn) { try { okBtn.focus({ preventScroll: true }); } catch (e) { okBtn.focus(); } }
    return true;
  }

  function close(mode) {
    var dlg = document.getElementById('annDialog');
    var mask = document.getElementById('annMask');
    if (!dlg || !dlg.classList.contains('open')) return;

    dlg.classList.remove('open');
    if (mask) mask.classList.remove('open');
    document.body.classList.remove('ann-lock');

    if (mode === 'dismiss') {
      var c = cfg();
      if (c) writeStore({ fp: fingerprint(c), at: Date.now() });
      if (typeof window.toast === 'function') {
        window.toast('已设置为不再显示，可在 设置 → 站点公告 里重新打开');
      }
    }
  }

  /* ---------------- 时机 ---------------- */

  function tick() {
    if (!pending) return;
    var dlg = document.getElementById('annDialog');
    if (dlg && dlg.classList.contains('open')) { pending = false; return; }
    // 正在全屏看片就先不打扰，等退出全屏（fullscreenchange 会再调一次）
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    pending = false;
    open(false);
  }

  function init() {
    var mask = document.getElementById('annMask');
    var dlg = document.getElementById('annDialog');
    if (!mask || !dlg) return;

    // 点遮罩 = 只关掉这一次（跟点「我已知晓」等价，不会写「不再显示」）
    mask.addEventListener('click', function () { close('confirm'); });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!dlg.classList.contains('open')) return;
      e.stopPropagation();
      close('confirm');
    }, true);

    document.addEventListener('fullscreenchange', tick);
    document.addEventListener('webkitfullscreenchange', tick);

    var c = cfg();
    if (!c) return;

    // ?ann=1 强制预览，不受「不再显示」和 enabled 影响
    if (/(^|[?&])ann=(1|preview|show)(&|$)/.test(location.search)) {
      setTimeout(function () { open(true); }, 300);
      return;
    }

    if (c.enabled === false || c.autoShow === false) return;
    pending = true;
    setTimeout(tick, Math.max(0, Number(c.delay) || 0));
  }

  window.openAnnouncement = open;
  window.closeAnnouncement = close;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
