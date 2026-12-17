/* =========================================================
 *  澪鸢 · 手机端底部导航与移动端交互
 *  - 底部 5 个入口：首页 / 搜索 / 片库 / 我的 / 设置
 *  - 个人中心与设置从顶栏分离：我的 = 账号·收藏·历史·搜索记录，片库 = 离线缓存
 *  - 自动跟随现有视图切换（showView / popstate / 面板开关）高亮当前 Tab
 *  - 首页 Banner 支持左右滑动切换
 * ========================================================= */
(function(){
  'use strict';

  var NAV_TABS = ['home', 'search', 'offline', 'profile', 'settings'];
  var lastMainTab = 'home';   // detail 页沿用进入前的 Tab
  var syncRaf = 0;

  function $(id){ return document.getElementById(id); }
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
    if(isPanelOpen()) return 'settings';
    if(view === 'view-home') lastMainTab = 'home';
    else if(view === 'view-results') lastMainTab = 'search';
    else if(view === 'view-profile'){
      lastMainTab = (currentPfTab() === 'offline') ? 'offline' : 'profile';
    }
    return lastMainTab;
  }

  function syncNav(){
    syncRaf = 0;
    var tab = computeTab();
    paintTab(tab);
    // 手机端「片库」独立成页：隐藏资料卡，只保留离线内容与切换条
    document.body.classList.toggle('pf-offline', activeViewId() === 'view-profile' && currentPfTab() === 'offline');
  }
  function scheduleSync(){
    if(syncRaf) return;
    syncRaf = requestAnimationFrame(syncNav);
  }

  function closePanelIfOpen(){
    if(isPanelOpen() && typeof togglePanel === 'function') togglePanel();
  }

  function syncPfTabs(){
    document.querySelectorAll('.pf-tab').forEach(function(el){
      el.classList.toggle('active', el.dataset.tab === currentPfTab());
    });
  }

  /* ---------- 底部导航入口 ---------- */
  window.mobileNav = function(tab){
    if(NAV_TABS.indexOf(tab) < 0) return;

    if(tab === 'settings'){
      if(typeof togglePanel === 'function'){
        togglePanel();
        // 打开时强制同步一次，不等 MutationObserver
        if(isPanelOpen()) lastMainTab = lastMainTab || 'home';
        paintTab(isPanelOpen() ? 'settings' : computeTab());
      }
      return;
    }

    closePanelIfOpen();

    if(tab === 'home'){
      if(typeof goHome === 'function') goHome();
      paintTab('home');
      return;
    }

    if(tab === 'search'){
      var view = activeViewId();
      if(view === 'view-detail'){
        if(typeof state !== 'undefined' && state.results && state.results.length){
          showView('view-results', false);
        }else{
          goHome();
        }
      }else if(view !== 'view-home' && view !== 'view-results'){
        goHome();
      }
      try{ window.scrollTo(0, 0); }catch(e){}
      // 聚焦顶部搜索框并展开搜索记录
      setTimeout(function(){
        var kw = $('kw');
        if(kw){ try{ kw.focus({ preventScroll: true }); }catch(e){ kw.focus(); } }
        if(typeof renderSearchDrop === 'function') renderSearchDrop();
      }, 80);
      scheduleSync();
      return;
    }

    if(tab === 'offline'){
      if(typeof openOfflineInProfile === 'function'){
        openOfflineInProfile();
      }else{
        try{ pfTab = 'offline'; }catch(e){}
        syncPfTabs();
        openProfile();
      }
      paintTab('offline');
      return;
    }

    if(tab === 'profile'){
      if(activeViewId() === 'view-profile'){
        if(currentPfTab() === 'offline'){
          if(typeof switchProfileTab === 'function') switchProfileTab('fav');
          else { try{ pfTab = 'fav'; }catch(e){} syncPfTabs(); }
        }else if(typeof renderProfile === 'function'){
          renderProfile();
        }
      }else{
        if(currentPfTab() === 'offline'){
          try{ pfTab = 'fav'; }catch(e){}
          syncPfTabs();
        }
        if(typeof openProfile === 'function') openProfile();
      }
      paintTab('profile');
      return;
    }
  };

  /* ---------- 首页 Banner 左右滑动切换 ---------- */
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

  /* ---------- 初始化与视图同步 ---------- */
  function init(){
    initBannerSwipe();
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
      obs.observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
        subtree: true
      });
    }

    window.addEventListener('pageshow', scheduleSync);
    window.addEventListener('orientationchange', function(){ setTimeout(scheduleSync, 120); });
  }

  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();