/* =========================================================
 *  澪鸢 · 手机端底部导航与移动端交互（仅窄屏生效）
 *  底部导航：首页 / 推荐 / 我的
 *  - 首页：整屏轮播 Banner + 可拖动的 AI 悬浮球
 *  - 推荐：精选片单列表
 *  - 我的：个人中心（齿轮入口进入全屏设置页）
 * ========================================================= */
(function(){
  'use strict';

  var NAV_TABS = ['home', 'recommend', 'profile'];
  var lastMainTab = 'home';
  var syncRaf = 0;

  function $(id){ return document.getElementById(id); }
  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function getNav(){ return $('bottomNav'); }
  function isPanelOpen(){
    var p = $('panel');
    return !!(p && p.classList.contains('open'));
  }
  function activeViewId(){
    var v = document.querySelector('.view.active');
    return v ? v.id : 'view-home';
  }
  function currentPfTab(){
    try{ return (typeof pfTab !== 'undefined') ? pfTab : 'fav'; }catch(e){ return 'fav'; }
  }

  function paintTab(tab){
    var nav = getNav(); if(!nav) return;
    nav.querySelectorAll('.bn-item').forEach(function(btn){
      var on = btn.dataset.tab === tab;
      btn.classList.toggle('active', on);
      if(on) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  function computeTab(){
    var view = activeViewId();
    if(view === 'view-home') lastMainTab = 'home';
    else if(view === 'view-recommend') lastMainTab = 'recommend';
    else if(view === 'view-profile') lastMainTab = 'profile';
    // 独立搜索页归属首页 Tab，不单独占用导航高亮
    return lastMainTab;
  }

  function syncNav(){
    syncRaf = 0;
    paintTab(computeTab());
    // 手机端「离线缓存」作为个人中心内的子标签：隐藏资料卡，只保留离线内容
    document.body.classList.toggle('pf-offline', activeViewId() === 'view-profile' && currentPfTab() === 'offline');
  }
  function scheduleSync(){
    if(syncRaf) return;
    syncRaf = requestAnimationFrame(syncNav);
  }

  function closePanelIfOpen(){
    if(isPanelOpen() && typeof togglePanel === 'function') togglePanel();
  }

  /* ==================== 推荐页 ==================== */
  function slides(){
    try{ return (typeof HERO_SLIDES !== 'undefined' && HERO_SLIDES.length) ? HERO_SLIDES : []; }
    catch(e){ return []; }
  }

  function renderRecommend(){
    var box = $('rcList'); if(!box) return;
    var list = slides();
    if(!list.length){
      box.innerHTML = '<div class="empty"><div class="big">🎬</div><h3>暂无推荐内容</h3><p>稍后再来看看吧</p></div>';
      return;
    }
    box.innerHTML = list.map(function(s, i){
      var pic = s.thumb || s.bg || '';
      return '<article class="rc-card" data-i="' + i + '" onclick="openRecommend(' + i + ')">'
        + '<div class="rc-thumb"><img src="' + esc(pic) + '" alt="" loading="lazy" onerror="this.parentElement.style.background=\'rgba(255,255,255,.06)\'"></div>'
        + '<div class="rc-info">'
        + '<div class="rc-title">' + esc(s.title || '') + '</div>'
        + '<div class="rc-tags">' + (s.tags || []).map(function(t){ return '<span>' + esc(t) + '</span>'; }).join('') + '</div>'
        + '<p class="rc-desc">' + esc(s.desc || '') + '</p>'
        + '</div></article>';
    }).join('');
  }

  // 点推荐卡片：先按片名搜索，首个结果直接进入播放（与首页 Banner 点击一致）
  function openRecommend(i){
    var list = slides();
    var s = list[i]; if(!s) return;
    if(typeof state === 'undefined'){ quickSearch(s.title); return; }
    var onDone = function(){
      window.removeEventListener('lingyuan:searchdone', onDone);
      if(state.results && state.results.length && typeof openMovie === 'function'){
        openMovie(state.results[0], {});
      }
    };
    window.addEventListener('lingyuan:searchdone', onDone);
    doSearch(s.title);
  }
  window.openRecommend = openRecommend;

  /* ==================== 底部导航入口 ==================== */
  window.mobileNav = function(tab){
    if(NAV_TABS.indexOf(tab) < 0) return;

    if(tab === 'home'){
      closePanelIfOpen();
      if(typeof goHome === 'function') goHome();
      paintTab('home');
      return;
    }

    if(tab === 'recommend'){
      closePanelIfOpen();
      if(typeof showView === 'function') showView('view-recommend', false);
      renderRecommend();
      try{ window.scrollTo(0, 0); }catch(e){}
      paintTab('recommend');
      return;
    }

    if(tab === 'profile'){
      closePanelIfOpen();
      if(activeViewId() === 'view-profile'){
        if(currentPfTab() === 'offline'){
          if(typeof switchProfileTab === 'function') switchProfileTab('fav');
          else { try{ pfTab = 'fav'; }catch(e){} }
        }else if(typeof renderProfile === 'function'){
          renderProfile();
        }
      }else{
        if(currentPfTab() === 'offline'){ try{ pfTab = 'fav'; }catch(e){} }
        if(typeof openProfile === 'function') openProfile();
      }
      paintTab('profile');
      return;
    }
  };

  /* ==================== 首页 Banner 左右滑动 ==================== */
  function initBannerSwipe(){
    var banner = $('homeBanner');
    if(!banner || banner.__swipeBound) return;
    banner.__swipeBound = true;

    var sx = 0, sy = 0, st = 0, tracking = false;
    banner.addEventListener('touchstart', function(e){
      if(e.touches.length !== 1 || e.target.closest('.hb-thumbs')){ tracking = false; return; }
      var t = e.touches[0];
      sx = t.clientX; sy = t.clientY; st = Date.now(); tracking = true;
    }, { passive: true });

    banner.addEventListener('touchend', function(e){
      if(!tracking) return;
      tracking = false;
      var t = e.changedTouches[0];
      var dx = t.clientX - sx, dy = t.clientY - sy;
      if(Date.now() - st > 800) return;
      if(Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4){
        var btn = dx < 0 ? $('hbNext') : $('hbPrev');
        if(btn) btn.click();
      }
    }, { passive: true });
  }

  /* ==================== AI 悬浮球：仅首页、可拖动、位置记忆 ==================== */
  var FAB_KEY = 'lingyuan_fab_pos_v1';

  function fabStored(){
    try{ return JSON.parse(localStorage.getItem(FAB_KEY)); }catch(e){ return null; }
  }
  function fabSave(p){
    try{ localStorage.setItem(FAB_KEY, JSON.stringify(p)); }catch(e){}
  }
  function clampFabPos(p){
    var fab = $('aiFab'); if(!fab) return p;
    var pad = 10, w = fab.offsetWidth || 50, h = fab.offsetHeight || 50;
    var navH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bnav-h')) || 60;
    var x = Math.min(Math.max(p.x, pad), Math.max(pad, innerWidth - w - pad));
    var y = Math.min(Math.max(p.y, Math.max(44, navH + pad)), Math.max(44, innerHeight - h - pad));
    return { x: x, y: y };
  }
  function fabApply(p){
    var fab = $('aiFab'); if(!fab || !p) return;
    fab.style.left = p.x + 'px';
    fab.style.top = p.y + 'px';
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
  }
  function fabRestore(){
    var p = fabStored();
    if(p && typeof p.x === 'number') fabApply(clampFabPos(p));
  }

  function initDraggableFab(){
    var fab = $('aiFab');
    if(!fab || fab.__dragBound) return;
    fab.__dragBound = true;

    var drag = null, suppressClick = false;

    function isMobile(){
      try{ return window.matchMedia('(max-width: 720px)').matches; }catch(e){ return true; }
    }

    fab.addEventListener('pointerdown', function(e){
      if(!isMobile() || !document.body.classList.contains('on-home')) return;
      var r = fab.getBoundingClientRect();
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, w: r.width, h: r.height, moved: false };
      try{ fab.setPointerCapture(e.pointerId); }catch(err){}
      e.preventDefault();
    });

    fab.addEventListener('pointermove', function(e){
      if(!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if(Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.moved = true;
      if(!drag.moved) return;
      var pad = 10;
      var x = Math.min(Math.max(drag.ox + dx, pad), Math.max(pad, innerWidth - drag.w - pad));
      var y = Math.min(Math.max(drag.oy + dy, 44), Math.max(44, innerHeight - drag.h - pad));
      fab.style.left = x + 'px';
      fab.style.top = y + 'px';
      fab.style.right = 'auto';
      fab.style.bottom = 'auto';
    });

    fab.addEventListener('pointerup', function(e){
      if(!drag || e.pointerId !== drag.id) return;
      if(drag.moved){
        fabSave(clampFabPos({ x: parseFloat(fab.style.left), y: parseFloat(fab.style.top) }));
        suppressClick = true;
        setTimeout(function(){ suppressClick = false; }, 150);
      }
      drag = null;
    });

    fab.addEventListener('pointercancel', function(){ drag = null; });

    // 拖动结束后不要触发原本的点击展开
    fab.addEventListener('click', function(e){
      if(suppressClick){
        e.stopPropagation();
        e.preventDefault();
        suppressClick = false;
      }
    }, true);

    window.addEventListener('resize', function(){
      var p = fabStored();
      if(p && typeof p.x === 'number') fabApply(clampFabPos(p));
    });
  }

  /* ==================== 手机端独立搜索页 ==================== */
  function isMobile(){
    try{ return window.matchMedia('(max-width: 720px)').matches; }catch(e){ return true; }
  }

  function renderSearchHistoryChips(){
    var box = $('svHistory'); if(!box) return;
    var section = $('svHistorySection');
    var list = (typeof getSearches === 'function') ? getSearches() : [];
    if(!list.length){
      if(section) section.style.display = 'none';
      box.innerHTML = '<div class="sv-empty">暂无搜索历史</div>';
      return;
    }
    if(section) section.style.display = '';
    box.innerHTML = list.map(function(s, i){
      return '<button class="sv-chip" type="button" data-kw="' + esc(s.kw) + '">' + esc(s.kw) + '</button>';
    }).join('');
    box.querySelectorAll('.sv-chip').forEach(function(el){
      el.addEventListener('click', function(){
        if(typeof quickSearch === 'function') quickSearch(el.dataset.kw);
      });
    });
  }

  function openSearchPage(){
    if(!isMobile()) return;
    var sv = $('svKw');
    var homeKw = $('kw');
    if(sv) sv.value = (homeKw && homeKw.value) || '';
    renderSearchHistoryChips();
    if(typeof hideSearchDrop === 'function') hideSearchDrop();
    if(typeof showView === 'function') showView('view-search', false);
    setTimeout(function(){
      if(sv){ try{ sv.focus({ preventScroll: true }); }catch(e){ sv.focus(); } }
    }, 120);
  }

  window.doSearchFromSearchPage = function(){
    var sv = $('svKw'); if(!sv) return;
    var homeKw = $('kw');
    if(homeKw) homeKw.value = sv.value;
    if(typeof doSearch === 'function') doSearch(sv.value);
  };

  window.searchPageBack = function(){
    if(typeof state !== 'undefined' && state.results && state.results.length){
      if(typeof showView === 'function') showView('view-results', false);
    }else if(typeof goHome === 'function'){
      goHome();
    }
  };

  window.clearSearchesFromPage = function(){
    if(typeof clearSearches === 'function') clearSearches();
    renderSearchHistoryChips();
  };

  function initSearchPage(){
    var kw = $('kw');
    var homeBtn = $('btnSearch');
    // 手机端点击首页搜索框：进入独立搜索页，不再弹下拉浮层
    if(kw){
      kw.addEventListener('focus', function(){ if(isMobile()) openSearchPage(); });
      kw.addEventListener('click', function(){ if(isMobile()) openSearchPage(); });
    }
    // 首页「搜索」按钮：手机端先进入搜索页，桌面端保留原行为
    if(homeBtn){
      var orig = homeBtn.onclick;
      homeBtn.onclick = function(e){
        if(isMobile()){ e.preventDefault(); openSearchPage(); }
        else if(typeof orig === 'function') orig.call(homeBtn, e);
      };
    }
    var sv = $('svKw');
    if(sv){
      sv.addEventListener('keydown', function(e){
        if(e.key === 'Enter'){ if(typeof hideSearchDrop === 'function') hideSearchDrop(); doSearchFromSearchPage(); }
      });
    }
    // 结果页 / 详情页顶部搜索入口：点击进入独立搜索页
    ['resultsSearchTop', 'detailSearchTop'].forEach(function(id){
      var top = $(id); if(!top) return;
      var bar = top.querySelector('.m-search-bar') || top;
      var opener = function(){ openSearchPage(); };
      bar.addEventListener('click', opener);
      bar.addEventListener('keydown', function(e){ if(e.key === 'Enter') opener(); });
    });
  }

  /* ==================== 初始化与视图同步 ==================== */
  function init(){
    initBannerSwipe();
    initDraggableFab();
    initSearchPage();
    fabRestore();
    renderRecommend();
    scheduleSync();

    if(typeof MutationObserver !== 'undefined'){
      var obs = new MutationObserver(function(muts){
        for(var i = 0; i < muts.length; i++){
          var t = muts[i].target;
          var el = (t && t.nodeType === 1) ? t : (t && t.parentElement);
          if(el && el.closest && el.closest('#bottomNav')) continue;
          scheduleSync();
          return;
        }
      });
      obs.observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
    }

    window.addEventListener('pageshow', scheduleSync);
    window.addEventListener('orientationchange', function(){ setTimeout(scheduleSync, 120); });
  }

  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();