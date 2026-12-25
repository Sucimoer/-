(function () {
  'use strict';

  var DC = {
    data: null,
    loading: false,
    queued: false,
    sort: 'hot',
    platform: 'bili',
    platInfo: null,
    polling: null,
    heroIdx: 0,
    heroTimer: null,
    heroVidTimer: null,
    heroVideo: null,
    heroHls: null,
    hoverTimer: null,
    hoverKey: '',
    hoverVideo: null,
    hoverHls: null,
    detail: new Map(),
    previewFail: {}
  };

  var HOVER_DELAY = 420;
  var HERO_INTERVAL = 7000;
  var HERO_PREVIEW_SECONDS = 8;
  var HERO_VIDEO_DELAY = 1000;
  var PREVIEW_SECONDS = 10;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function toast(msg) {
    if (typeof window.toast === 'function') return window.toast(msg);
    console.log('[discover]', msg);
  }

  function ensureDetail(it) {
    var key = it.src + '|' + it.id;
    if (DC.detail.has(key)) return DC.detail.get(key);
    var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) {} } }, 12000);
    var p = fetch('/api/detail?src=' + encodeURIComponent(it.src) + '&id=' + encodeURIComponent(it.id), {
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        clearTimeout(timer);
        if (!j || !j.ok || !j.data) throw new Error((j && j.error) || '取播放地址失败');
        return j.data;
      }, function (e) { clearTimeout(timer); throw e; });
    DC.detail.set(key, p);
    p.catch(function () { DC.detail.delete(key); });
    return p;
  }

  function firstEpUrl(playUrl) {
    var s = String(playUrl || '');
    var line0 = s.split('$$$')[0] || '';
    var ep0 = line0.split('#')[0] || '';
    var parts = ep0.split('$');
    var u = parts.length >= 2 ? parts.slice(1).join('$') : parts[0];
    return String(u || '').trim();
  }

  function toMovie(d, it) {
    return {
      vod_id: d.id || it.id,
      vod_name: d.name || it.name,
      vod_pic: d.pic || it.pic,
      vod_score: d.score || it.score || 0,
      vod_year: d.year || it.year,
      type_name: d.typeName || it.typeName,
      vod_area: d.area || it.area,
      vod_lang: d.lang || it.lang,
      vod_remarks: d.remarks || it.remarks,
      vod_content: d.content || d.remarks || '',
      vod_play_from: d.playFrom,
      vod_play_url: d.playUrl,
      _source: d.srcName || it.srcName
    };
  }

  function markBusy(id, on) {
    var nodes = document.querySelectorAll('.dc-card[data-key="' + id + '"]');
    for (var i = 0; i < nodes.length; i++) nodes[i].classList.toggle('busy', !!on);
  }

  function playItem(it) {
    if (!it || !it.id) return;
    stopHero();
    stopHover();
    markBusy(it.src + '|' + it.id, true);
    ensureDetail(it).then(function (d) {
      var url = firstEpUrl(d.playUrl);
      if (!url) throw new Error('这部没有播放地址');
      openMovie(toMovie(d, it), { lineIdx: 0, epIdx: 0 });
    }).catch(function (e) {
      console.warn('[discover] 播放失败', e);
      toast('这个源暂时打不开，帮你搜同名资源…');
      if (typeof doSearch === 'function') { try { doSearch(it.name); } catch (x) {} }
    }).then(function () {
      markBusy(it.src + '|' + it.id, false);
    });
  }

  function attachPreview(video, url) {
    var proxied = (typeof window.proxyUrl === 'function') ? window.proxyUrl(url) : url;
    var isMp4 = /\.(mp4|webm|m4v)(\?|#|$)/i.test(url);
    var hls = null;
    var step = 0;

    function nativePlay(u) {
      try { video.src = u; video.play().catch(function () {}); } catch (e) {}
    }

    function build(u, viaProxy) {
      if (!window.Hls || !window.Hls.isSupported || !window.Hls.isSupported()) { nativePlay(u); return; }
      var cfg = { maxBufferLength: 8, maxMaxBufferLength: 16, enableWorker: true };
      if (viaProxy && typeof window.ProxyLoader === 'function') {
        cfg.pLoader = window.ProxyLoader;
        cfg.fLoader = window.ProxyLoader;
        cfg.keyLoader = window.ProxyLoader;
      }
      hls = new window.Hls(cfg);
      hls.loadSource(u);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
        video.play().catch(function () {});
      });
      hls.on(window.Hls.Events.ERROR, function (e, data) {
        if (!data || !data.fatal) return;
        try { hls.destroy(); } catch (x) {}
        hls = null;
        if (step === 0) { step = 1; build(url, false); return; }
        if (step === 1) {
          step = 2;
          nativePlay(proxied);
          setTimeout(function () { if (!video.videoWidth) DC.previewFail[url] = true; }, 3500);
          return;
        }
        DC.previewFail[url] = true;
      });
    }

    if (isMp4) { nativePlay(proxied); return null; }
    build(proxied, true);
    return {
      destroy: function () { try { if (hls) hls.destroy(); } catch (e) {} hls = null; }
    };
  }

  function stopHover() {
    if (DC.hoverTimer) { clearTimeout(DC.hoverTimer); DC.hoverTimer = null; }
    DC.hoverKey = '';
    if (DC.hoverHls) { try { DC.hoverHls.destroy(); } catch (e) {} DC.hoverHls = null; }
    if (DC.hoverVideo) {
      try { DC.hoverVideo.pause(); DC.hoverVideo.removeAttribute('src'); DC.hoverVideo.load(); } catch (e) {}
      if (DC.hoverVideo.parentNode) DC.hoverVideo.parentNode.removeChild(DC.hoverVideo);
      DC.hoverVideo = null;
    }
  }

  function bindHover(card, it) {
    var key = it.src + '|' + it.id;

    card.addEventListener('mouseenter', function () {
      if (window.matchMedia && window.matchMedia('(max-width:720px)').matches) return;
      stopHover();
      DC.hoverKey = key;
      DC.hoverTimer = setTimeout(function () {
        if (DC.hoverKey !== key) return;
        ensureDetail(it).then(function (d) {
          if (DC.hoverKey !== key) return;
          var url = firstEpUrl(d.playUrl);
          if (!url || DC.previewFail[url]) return;
          var cover = card.querySelector('.dc-cover');
          if (!cover) return;
          var v = document.createElement('video');
          v.className = 'dc-preview';
          v.muted = true;
          v.playsInline = true;
          v.preload = 'auto';
          v.setAttribute('muted', '');
          cover.appendChild(v);
          var lastSeek = 0;
          v.addEventListener('timeupdate', function () {
            if (v.currentTime <= PREVIEW_SECONDS) return;
            var now = Date.now();
            if (now - lastSeek < 2000) return;
            lastSeek = now;
            try { v.currentTime = 0; } catch (e) {}
          });
          v.addEventListener('canplay', function () { v.classList.add('on'); });
          DC.hoverVideo = v;
          DC.hoverHls = attachPreview(v, url);
        }).catch(function () {  });
      }, HOVER_DELAY);
    });

    card.addEventListener('mouseleave', stopHover);
    card.addEventListener('click', function (e) {
      if (e && e.preventDefault) e.preventDefault();
      playItem(it);
    });
  }

  function stopHeroVideo() {
    if (DC.heroVidTimer) { clearTimeout(DC.heroVidTimer); DC.heroVidTimer = null; }
    if (DC.heroHls) { try { DC.heroHls.destroy(); } catch (e) {} DC.heroHls = null; }
    if (DC.heroVideo) {
      try { DC.heroVideo.pause(); DC.heroVideo.removeAttribute('src'); DC.heroVideo.load(); } catch (e) {}
      if (DC.heroVideo.parentNode) DC.heroVideo.parentNode.removeChild(DC.heroVideo);
      DC.heroVideo = null;
    }
  }

  function stopHero() {
    if (DC.heroTimer) { clearInterval(DC.heroTimer); DC.heroTimer = null; }
    stopHeroVideo();
  }

  function setHeroSlide(i) {
    var hero = (DC.data && DC.data.hero) || [];
    if (!hero.length) return;
    i = ((i % hero.length) + hero.length) % hero.length;
    DC.heroIdx = i;
    var it = hero[i];

    var stage = $('#dchStage');
    if (stage) {
      var pic = it.slide || it.pic || '';
      stage.style.backgroundImage = pic ? 'url("' + pic.replace(/"/g, '%22') + '")' : 'none';
      if (it.slide && it.pic && it.slide !== it.pic) {
        var probe = new Image();
        probe.onerror = function () {
          if (DC.heroIdx !== i) return;
          var alt = String(it.pic).replace(/@\d+w_\d+h_1c\.webp$/, '@1600w_900h_1c.webp');
          stage.style.backgroundImage = 'url("' + alt.replace(/"/g, '%22') + '")';
        };
        probe.src = it.slide;
      }
    }

    var tags = [];
    tags.push('<span class="dch-tag brand">推荐</span>');
    if (it.score > 0) tags.push('<span class="dch-tag score">' + it.score.toFixed(1) + ' 分</span>');
    if (it.typeName) tags.push('<span class="dch-tag">' + esc(String(it.typeName).split(',')[0]) + '</span>');
    if (it.year) tags.push('<span class="dch-tag">' + esc(it.year) + '</span>');
    var tagBox = $('#dchTags');
    if (tagBox) tagBox.innerHTML = tags.join('');

    var titleEl = $('#dchTitle');
    if (titleEl) titleEl.textContent = it.name || '';

    var meta = [];
    if (it.remarks) meta.push('<span>' + esc(it.remarks) + '</span>');
    if (it.area) meta.push('<span>' + esc(it.area) + '</span>');
    if (it.lang) meta.push('<span>' + esc(it.lang) + '</span>');
    if (it.srcName) meta.push('<span>来自 ' + esc(it.srcName) + '</span>');
    var metaEl = $('#dchMeta');
    if (metaEl) metaEl.innerHTML = meta.join('<i>·</i>');

    var descEl = $('#dchDesc');
    if (descEl) {
      descEl.textContent = [
        it.typeName ? String(it.typeName).split(',')[0] : '',
        it.remarks,
        it.srcName ? '来自 ' + it.srcName : ''
      ].filter(Boolean).join(' · ');
    }
    var playBtn = $('#dchPlay');
    if (playBtn) {
      playBtn.dataset.src = it.src;
      playBtn.dataset.id = it.id;
      playBtn.classList.remove('loading');
      playBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> 立即播放';
    }
    var moreBtn = $('#dchMore');
    if (moreBtn) {
      moreBtn.dataset.src = it.src;
      moreBtn.dataset.id = it.id;
    }

    var dots = $('#dchDots');
    if (dots) {
      var html = '';
      for (var k = 0; k < hero.length; k++) {
        html += '<button class="dch-dot' + (k === i ? ' on' : '') + '" type="button" data-i="' + k + '" aria-label="第' + (k + 1) + '个"></button>';
      }
      dots.innerHTML = html;
    }

    stopHeroVideo();
    DC.heroVidTimer = setTimeout(function () {
      if (DC.heroIdx !== i) return;
      ensureDetail(it).then(function (d) {
        if (DC.heroIdx !== i) return;
        var de = $('#dchDesc');
        if (de) {
          var txt = String(d.content || '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/gi, "'")
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/<[^>]*>/g, '')
            .replace(/\s+/g, ' ')
            .trim();
          de.textContent = txt ? txt.slice(0, 150) : (d.remarks || '');
        }
        var url = firstEpUrl(d.playUrl);
        if (!url || DC.previewFail[url]) return;
        var heroEl = $('#dcHero');
        if (!heroEl) return;
        var v = document.createElement('video');
        v.className = 'dch-video';
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        v.preload = 'auto';
        v.setAttribute('muted', '');
        v.addEventListener('timeupdate', function () {
          if (v.currentTime > HERO_PREVIEW_SECONDS && !v.__nexting) {
            v.__nexting = true;
            heroNext(1);
          }
        });
        var showV = function () {
          if (DC.heroVideo !== v) return;
          v.classList.add('on');
          if (DC.heroTimer) { clearInterval(DC.heroTimer); DC.heroTimer = null; }
        };
        v.addEventListener('loadeddata', showV);
        v.addEventListener('canplay', showV);
        v.addEventListener('playing', showV);
        v.addEventListener('error', function () { v.classList.remove('on'); });
        var stageEl = $('#dchStage');
        if (stageEl && stageEl.nextSibling) heroEl.insertBefore(v, stageEl.nextSibling);
        else heroEl.insertBefore(v, heroEl.firstChild);
        DC.heroVideo = v;
        DC.heroHls = attachPreview(v, url);
      }).catch(function () { });
    }, HERO_VIDEO_DELAY);

    if (!DC.heroTimer) restartHeroTimer();
  }

  function heroNext(step) {
    setHeroSlide(DC.heroIdx + step);
    restartHeroTimer();
  }

  function restartHeroTimer() {
    if (DC.heroTimer) clearInterval(DC.heroTimer);
    DC.heroTimer = setInterval(function () {
      var hero = (DC.data && DC.data.hero) || [];
      if (hero.length > 1) setHeroSlide(DC.heroIdx + 1);
    }, HERO_INTERVAL);
  }

  function cardHtml(it) {
    var badge = it.badge
      ? '<span class="dc-badge ' + esc(it.badgeVariant || '') + '">' + esc(it.badge) + '</span>'
      : '';
    var pic = it.pic || it.slide || '';
    var img = pic
      ? '<img src="' + esc(pic) + '" alt="' + esc(it.name) + '" loading="lazy" referrerpolicy="no-referrer" onload="this.classList.add(\'ready\')" onerror="this.style.display=\'none\'">'
      : '';
    var sub = [it.typeName ? String(it.typeName).split(',')[0] : '', it.year, it.remarks].filter(Boolean).join(' · ');
    return '' +
      '<article class="dc-card" data-key="' + esc(it.src + '|' + it.id) + '" data-tags="' + esc((it.tags || it.styles || []).join(',')) + '" tabindex="0">' +
        '<div class="dc-cover">' +
          img +
          badge +
          '<span class="dc-src">' + esc(it.srcName || '') + '</span>' +
          '<div class="dc-veil">' +
            '<span class="dc-play-ic"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>' +
          '</div>' +
        '</div>' +
        '<div class="dc-info">' +
          '<p class="dc-name">' + esc(it.name) + '</p>' +
          '<p class="dc-sub">' + esc(sub) + '</p>' +
        '</div>' +
      '</article>';
  }

  function renderRows(data) {
    var box = $('#dcRows');
    if (!box) return;
    var rows = data.rows || [];
    if (!rows.length) {
      box.innerHTML = '<div class="dc-empty"><b>😕</b>暂时没拿到片单<br>' +
        '<button type="button" onclick="loadDiscover(true)">重新拉一次</button></div>';
      return;
    }

    box.innerHTML = rows.map(function (row) {
      return '' +
        '<section class="dc-row" data-row="' + esc(row.id) + '" data-total="' + (row.total || row.items.length) + '">' +
          '<div class="dc-row-head">' +
            '<h3 class="dc-row-title">' + esc(row.title) + '</h3>' +
            (row.sub ? '<span class="dc-row-sub">' + esc(row.sub) + '</span>' : '') +
            '<span class="dc-row-count">' + (row.total || row.items.length) + ' 部可选</span>' +
          '</div>' +
          ((row.chips && row.chips.length) ?
            '<div class="dc-chips">' +
              '<button class="dc-chip on" type="button" data-chip="">全部</button>' +
              row.chips.map(function (c) {
                return '<button class="dc-chip" type="button" data-chip="' + esc(c) + '">' + esc(c) + '</button>';
              }).join('') +
            '</div>' : '') +
          '<div class="dc-row-body">' +
            '<button class="dc-arrow l" type="button" aria-label="向左">‹</button>' +
            '<div class="dc-track">' + row.items.map(cardHtml).join('') + '</div>' +
            '<button class="dc-arrow r" type="button" aria-label="向右">›</button>' +
          '</div>' +
        '</section>';
    }).join('');

    var rowEls = box.querySelectorAll('.dc-row');
    for (var i = 0; i < rowEls.length; i++) {
      (function (rowEl, rowDef) {
        var track = rowEl.querySelector('.dc-track');
        var btnL = rowEl.querySelector('.dc-arrow.l');
        var btnR = rowEl.querySelector('.dc-arrow.r');
        function step() { return Math.max(320, track.clientWidth * 0.82); }
        if (btnL) btnL.addEventListener('click', function () { track.scrollBy({ left: -step(), behavior: 'smooth' }); });
        if (btnR) btnR.addEventListener('click', function () { track.scrollBy({ left: step(), behavior: 'smooth' }); });
        function syncArrows() {
          if (!btnL || !btnR) return;
          btnL.hidden = track.scrollLeft <= 4;
          btnR.hidden = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
        }
        track.addEventListener('scroll', syncArrows, { passive: true });
        setTimeout(syncArrows, 60);

        var chipEls = rowEl.querySelectorAll('.dc-chip');
        for (var c = 0; c < chipEls.length; c++) {
          (function (chip) {
            chip.addEventListener('click', function () {
              var name = chip.getAttribute('data-chip') || '';
              var all = rowEl.querySelectorAll('.dc-chip');
              for (var k = 0; k < all.length; k++) {
                if (all[k] === chip) all[k].classList.add('on'); else all[k].classList.remove('on');
              }
              var cards = track.querySelectorAll('.dc-card');
              var shown = 0;
              for (var m = 0; m < cards.length; m++) {
                var st = cards[m].getAttribute('data-tags') || '';
                var hit = !name || (',' + st + ',').indexOf(',' + name + ',') >= 0;
                cards[m].style.display = hit ? '' : 'none';
                if (hit) shown++;
              }
              track.scrollLeft = 0;
              if (btnL) btnL.hidden = true;
              var cnt = rowEl.querySelector('.dc-row-count');
              if (cnt) {
                cnt.textContent = name
                  ? (shown + ' 部符合')
                  : ((rowEl.getAttribute('data-total') || cards.length) + ' 部可选');
              }
            });
          })(chipEls[c]);
        }

        var cards = rowEl.querySelectorAll('.dc-card');
        for (var j = 0; j < cards.length; j++) {
          bindHover(cards[j], rowDef.items[j]);
        }
      })(rowEls[i], rows[i]);
    }
  }

  function renderSkeleton() {
    var box = $('#dcRows');
    if (!box) return;
    var html = '';
    for (var r = 0; r < 4; r++) {
      var cards = '';
      for (var c = 0; c < 8; c++) cards += '<div class="dc-skel-card"></div>';
      html += '<div class="dc-skel-row"><div class="dc-skel-head"></div><div class="dc-skel-track">' + cards + '</div></div>';
    }
    box.innerHTML = html;
  }

  function renderFoot(data) {
    var foot = $('#dcFoot');
    if (!foot) return;
    var srcs = (data.sources || []).map(function (s) {
      return s.name + (s.ok ? '（' + s.count + ' 条）' : '（连不上）');
    }).join('、');
    var t = data.at ? new Date(data.at) : new Date();
    var hh = ('0' + t.getHours()).slice(-2);
    var mm = ('0' + t.getMinutes()).slice(-2);
    foot.innerHTML =
      '数据来源：' + esc(srcs) + '<br>' +
      '本次聚合 ' + (data.total || 0) + ' 部，耗时 ' + Math.round((data.costMs || 0) / 100) / 10 + ' 秒 · 更新于 ' + hh + ':' + mm + '<br>' +
      '片单每 5 分钟自动刷新一次，点右上角「换一批」可以立刻重拉。点卡片直接起播，不走搜索和测线路。';
  }

  function renderUpdated(data) {
    var el = $('#dcUpdated');
    if (!el) return;
    var pf = data.platform || DC.platform || 'bili';
    var pn = PLAT_NAMES[pf] || 'B站';
    var tail = data.cached
      ? (data.ageSec > 0 ? '缓存 ' + data.ageSec + ' 秒前' : '刚刚更新')
      : ('刚刚更新 · ' + Math.round((data.costMs || 0) / 100) / 10 + ' 秒');
    el.textContent = '来自 ' + pn + '榜单 · ' + tail;
  }

  function loadHome(force) {
    if (DC.loading) { DC.queued = true; return; }
    DC.loading = true;
    var btn = $('#dcRefresh');
    if (btn) { btn.disabled = true; btn.textContent = '拉取中…'; }
    if (!DC.data) renderSkeleton();

    var sort = DC.sort === 'new' ? 'new' : 'hot';
    var qs = '?sort=' + sort + '&platform=' + encodeURIComponent(DC.platform) + (force ? '&force=1' : '');

    fetch('/api/home' + qs, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.error) || '接口没返回数据');
        DC.data = d;
        if (force) DC.detail.clear();
        renderRows(d);
        renderFoot(d);
        renderUpdated(d);
        stopHero();
        setHeroSlide(0);
        restartHeroTimer();
      })
      .catch(function (e) {
        console.warn('[discover] 加载失败', e);
        var box = $('#dcRows');
        if (box && !DC.data) {
          box.innerHTML = '<div class="dc-empty"><b>⚠️</b>片单没拉到：' + esc(e.message || e) + '<br>' +
            '<button type="button" onclick="loadDiscover(true)">重试</button></div>';
        } else {
          toast('刷新失败，先用着旧的');
        }
      })
      .then(function () {
        DC.loading = false;
        var b = $('#dcRefresh');
        if (b) { b.disabled = false; b.innerHTML = '↻ 换一批'; }
        if (DC.queued) { DC.queued = false; loadHome(false); }
      });
  }

  function setSort(s) {
    s = s === 'new' ? 'new' : 'hot';
    var btns = document.querySelectorAll('#dcSort .dc-sort-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', btns[i].getAttribute('data-sort') === s);
    }
    if (DC.sort === s && DC.data && DC.data.sort === s) return;
    DC.sort = s;
    try { localStorage.setItem('lyDcSort', s); } catch (e) {}
    loadHome(false);
  }

  var PLAT_NAMES = { bili: 'B站', douban: '豆瓣', iqiyi: '爱奇艺' };

  function stopPolling() {
    if (DC.polling) { clearInterval(DC.polling); DC.polling = null; }
  }

  function renderPlatWaiting(src, list) {
    var box = $('#dcRows');
    if (!box) return;
    var rows = (list || []).map(function (x) {
      var mark = x.ready ? '✅' : (x.building ? '⏳' : '⌛');
      var txt = x.ready
        ? ('已就绪 · ' + x.matched + ' 部可播')
        : (x.building ? '正在抓取…' : '排队中');
      return '<div class="dc-plat-row">' + mark + ' <b>' + esc(x.name) + '</b> · ' + txt + '</div>';
    }).join('');
    box.innerHTML =
      '<div class="dc-empty dc-wait">' +
        '<b>正在准备「' + esc(PLAT_NAMES[src] || src) + '」的榜单</b>' +
        '<p>第一次抓这个平台的排行榜要现搜片源，大概 1 分钟；抓完会缓存 6 小时，之后再点就秒开。</p>' +
        rows +
        '<button type="button" onclick="dcSetPlatform(\'bili\')">先看 B站</button>' +
      '</div>';
  }

  function pollPlatform(src) {
    stopPolling();
    var tries = 0;
    DC.polling = setInterval(function () {
      tries++;
      if (DC.platform !== src) { stopPolling(); return; }
      if (tries > 45) { stopPolling(); toast('抓取超时了，等会儿点「换一批」再试'); return; }
      fetch('/api/rank', { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (DC.platform !== src) { stopPolling(); return; }
          var list = (d && d.status && d.status.platforms) || [];
          var info = list.filter(function (x) { return x.id === src; })[0];
          if (info && info.ready) {
            stopPolling();
            DC.data = null;
            renderSkeleton();
            loadHome(false);
          } else if (info) {
            renderPlatWaiting(src, list);
          }
        })
        .catch(function () {});
    }, 4000);
  }

  function setPlatform(src) {
    src = (src === 'douban' || src === 'iqiyi') ? src : 'bili';
    var btns = document.querySelectorAll('#dcPlat .dc-plat-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', btns[i].getAttribute('data-src') === src);
    }
    try { localStorage.setItem('lyDcSrc', src); } catch (e) {}
    if (DC.platform === src && DC.data && (DC.data.platform || 'bili') === src) return;
    DC.platform = src;
    stopPolling();

    fetch('/api/rank', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (DC.platform !== src) return;
        var list = (d && d.status && d.status.platforms) || [];
        var info = list.filter(function (x) { return x.id === src; })[0] || null;
        if (info && !info.ready) { renderPlatWaiting(src, list); pollPlatform(src); return; }
        DC.data = null;
        renderSkeleton();
        loadHome(false);
      })
      .catch(function () {
        DC.data = null;
        renderSkeleton();
        loadHome(false);
      });
  }

  function openDiscover() {
    if (typeof showView === 'function') showView('view-discover');
    var nav = $('#navRec');
    if (nav) nav.classList.add('on');
    if (!DC.data || (DC.data.sort || 'hot') !== DC.sort || (DC.data.platform || 'bili') !== DC.platform) loadHome(false);
    else { setHeroSlide(DC.heroIdx); restartHeroTimer(); }
  }

  function closeDiscover() {
    stopHero();
    stopHover();
    var nav = $('#navRec');
    if (nav) nav.classList.remove('on');
  }

  window.openDiscover = openDiscover;
  window.loadDiscover = loadHome;
  window.dcPause = closeDiscover;
  window.dcSetPlatform = setPlatform;

  function initUI() {
    var hero = $('#dcHero');
    if (hero) {
      var prev = $('#dchPrev');
      var next = $('#dchNext');
      if (prev) prev.addEventListener('click', function () { heroNext(-1); });
      if (next) next.addEventListener('click', function () { heroNext(1); });

      var dots = $('#dchDots');
      if (dots) {
        dots.addEventListener('click', function (e) {
          var t = e.target.closest('.dch-dot');
          if (!t) return;
          setHeroSlide(parseInt(t.dataset.i, 10) || 0);
          restartHeroTimer();
        });
      }

      var playBtn = $('#dchPlay');
      if (playBtn) playBtn.addEventListener('click', function () {
        if (playBtn.classList.contains('loading')) return;
        var src = playBtn.dataset.src, id = playBtn.dataset.id;
        if (!src || !id) return;
        var it = ((DC.data && DC.data.hero) || []).filter(function (x) { return x.src === src && x.id === id; })[0];
        if (!it) return;
        playBtn.classList.add('loading');
        playBtn.textContent = '正在准备播放…';
        playItem(it);
        setTimeout(function () {
          playBtn.classList.remove('loading');
          playBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> 立即播放';
        }, 2600);
      });

      var moreBtn = $('#dchMore');
      if (moreBtn) moreBtn.addEventListener('click', function () {
        var src = moreBtn.dataset.src, id = moreBtn.dataset.id;
        if (!src || !id) return;
        var it = ((DC.data && DC.data.hero) || []).filter(function (x) { return x.src === src && x.id === id; })[0];
        if (!it) return;
        stopHero();
        ensureDetail(it).then(function (d) {
          openMovie(toMovie(d, it), { lineIdx: 0, epIdx: 0 });
          setTimeout(function () { if (typeof stopVideo === 'function') stopVideo(); }, 60);
        }).catch(function () { toast('这部暂时打不开'); });
      });
    }

    var rf = $('#dcRefresh');
    if (rf) rf.addEventListener('click', function () { loadHome(true); });

    var savedSort = 'hot';
    try { savedSort = localStorage.getItem('lyDcSort') || 'hot'; } catch (e) {}
    DC.sort = savedSort === 'new' ? 'new' : 'hot';
    var sBtns = document.querySelectorAll('#dcSort .dc-sort-btn');
    for (var si = 0; si < sBtns.length; si++) {
      sBtns[si].classList.toggle('on', sBtns[si].getAttribute('data-sort') === DC.sort);
    }
    var sortBox = $('#dcSort');
    if (sortBox) {
      sortBox.addEventListener('click', function (e) {
        var t = e.target && e.target.closest ? e.target.closest('.dc-sort-btn') : null;
        if (!t) return;
        setSort(t.getAttribute('data-sort'));
      });
    }

    var savedSrc = 'bili';
    try { savedSrc = localStorage.getItem('lyDcSrc') || 'bili'; } catch (e) {}
    DC.platform = (savedSrc === 'douban' || savedSrc === 'iqiyi') ? savedSrc : 'bili';
    var srcBtns = document.querySelectorAll('#dcPlat .dc-plat-btn');
    for (var pi = 0; pi < srcBtns.length; pi++) {
      srcBtns[pi].classList.toggle('on', srcBtns[pi].getAttribute('data-src') === DC.platform);
    }
    var srcBox = $('#dcPlat');
    if (srcBox) {
      srcBox.addEventListener('click', function (e) {
        var t = e.target && e.target.closest ? e.target.closest('.dc-plat-btn') : null;
        if (!t) return;
        setPlatform(t.getAttribute('data-src'));
      });
    }

    var nav = $('#navRec');
    if (nav) nav.addEventListener('click', openDiscover);

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var card = document.activeElement;
      if (!card || !card.classList || !card.classList.contains('dc-card')) return;
      var key = card.dataset.key || '';
      var all = (DC.data && DC.data.rows) || [];
      for (var i = 0; i < all.length; i++) {
        for (var j = 0; j < all[i].items.length; j++) {
          var it = all[i].items[j];
          if (it.src + '|' + it.id === key) { playItem(it); return; }
        }
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
  else initUI();
})();
