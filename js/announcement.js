(function () {
  'use strict';

  var STORE_KEY = 'lingyuan_announcement_v1';
  var pending = false;

  function cfg() { return window.ANNOUNCEMENT || null; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function inline(s) {
    var out = esc(s);
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, function (m, text, url) {
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + text + '</a>';
    });
    return out.replace(/\n/g, '<br>');
  }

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

  function open(force) {
    var c = cfg();
    var dlg = document.getElementById('annDialog');
    var mask = document.getElementById('annMask');
    if (!c || !dlg || !mask) return false;

    if (!force) {
      if (c.enabled === false) return false;
      if (c.autoShow === false) return false;
      if (readStore().fp === fingerprint(c)) return false;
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

  function tick() {
    if (!pending) return;
    var dlg = document.getElementById('annDialog');
    if (dlg && dlg.classList.contains('open')) { pending = false; return; }
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    pending = false;
    open(false);
  }

  function init() {
    var mask = document.getElementById('annMask');
    var dlg = document.getElementById('annDialog');
    if (!mask || !dlg) return;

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
