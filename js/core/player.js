/* 澪鸢 · 播放器与直播：全屏、控制条、进度、手势外按键、直播频道 */
function clearOutro(){
  if(state.outroTimer){ clearInterval(state.outroTimer); state.outroTimer = null; }
  state.outroRunning = false;
  const bar = $('#outroBar'); if(bar) bar.classList.remove('show');
}
let pseudoFs = false;
let fsRedirecting = false;
let vCtrlHideTimer = null;
let _suppressVideoClick = false;

function getFsEl(){
  return document.fullscreenElement ||
         document.webkitFullscreenElement ||
         document.msFullscreenElement || null;
}
function isFsActive(){
  const wrap = document.getElementById('playerWrap');
  return !!getFsEl() || !!(wrap && wrap.classList.contains('pseudo-fs'));
}
function enterPseudoFs(){
  const wrap = document.getElementById('playerWrap');
  if(!wrap || wrap.classList.contains('pseudo-fs')) return;
  wrap.classList.add('pseudo-fs');
  document.body.classList.add('pseudo-fs-lock');
  pseudoFs = true;
  updateFullBtn();
}
function exitPseudoFs(){
  const wrap = document.getElementById('playerWrap');
  if(wrap) wrap.classList.remove('pseudo-fs');
  document.body.classList.remove('pseudo-fs-lock');
  pseudoFs = false;
  updateFullBtn();
}
function requestWrapFs(){
  const wrap = document.getElementById('playerWrap');
  if(!wrap) return;
  const fn = wrap.requestFullscreen ||
             wrap.webkitRequestFullscreen ||
             wrap.msRequestFullscreen;
  if(fn){
    try{
      const p = fn.call(wrap);
      if(p && p.catch) p.catch(() => enterPseudoFs());
      return;
    }catch(e){}
  }
  enterPseudoFs();
}
function exitAnyFs(){
  const exit = document.exitFullscreen ||
               document.webkitExitFullscreen ||
               document.msExitFullscreen;
  if(getFsEl() && exit){
    try{
      const p = exit.call(document);
      if(p && p.catch) p.catch(() => {});
    }catch(e){}
  }
  if(pseudoFs) exitPseudoFs();
  setTimeout(syncFsUI, 100);
}
function toggleFullscreen(e){
  if(e){ e.stopPropagation(); e.preventDefault(); }
  if(isFsActive()) exitAnyFs();
  else requestWrapFs();
}
function updateFullBtn(){
  const b = document.getElementById('vFullBtn');
  if(!b) return;
  b.textContent = isFsActive() ? '⤡' : '⛶';
  b.title = isFsActive() ? '退出全屏' : '全屏';
}

function updateVideoTitle(){
  const t = document.getElementById('vTitle');
  if(!t) return;
  const m = state.current;
  if(!m){ t.textContent = '—'; return; }
  const ep = state.lines[state.lineIdx]?.episodes[state.epIdx];
  t.textContent = (m.vod_name || '未知影片') + (ep ? ' · ' + ep.name : '');
}
function syncFsUI(){
  updateFullBtn();
  updateVideoTitle();
}
function onFsChange(){
  const fsEl = getFsEl();
  const video = document.getElementById('video');
  if(fsEl && fsEl === video && !fsRedirecting){
    fsRedirecting = true;
    const exit = document.exitFullscreen ||
                 document.webkitExitFullscreen ||
                 document.msExitFullscreen;
    const go = () => {
      requestWrapFs();
      setTimeout(() => { fsRedirecting = false; }, 500);
    };
    try{
      const p = exit ? exit.call(document) : null;
      if(p && p.then) p.then(() => setTimeout(go, 30)).catch(() => { fsRedirecting = false; });
      else setTimeout(go, 30);
    }catch(err){ fsRedirecting = false; }
    return;
  }
  if(!fsEl && pseudoFs){ exitPseudoFs(); }
  syncFsUI();
}
document.addEventListener('fullscreenchange', onFsChange);
document.addEventListener('webkitfullscreenchange', onFsChange);
document.addEventListener('msfullscreenchange', onFsChange);

function fmtClock(sec){
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec/3600), m = Math.floor(sec%3600/60), s = sec%60;
  const pad = n => String(n).padStart(2,'0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
function togglePlay(){
  const v = document.getElementById('video');
  if(!v) return;
  if(v.paused) v.play().catch(()=>{});
  else v.pause();
  showCtrlLayer();
}
function syncPlayIcon(){
  const v = document.getElementById('video');
  if(!v) return;
  const paused = v.paused;
  const btn = document.getElementById('vPlayBtn');
  if(btn) btn.textContent = paused ? '▶' : '❚❚';
  const center = document.getElementById('vCenter');
  if(center) center.classList.toggle('show', paused);
}
function syncTimeAndProgress(){
  const v = document.getElementById('video');
  if(!v) return;
  const d = isFinite(v.duration) ? v.duration : 0;
  const t = v.currentTime || 0;
  const pct = d > 0 ? (t / d * 100) : 0;
  const play = document.getElementById('vPlay');
  const thumb = document.getElementById('vThumb');
  if(play) play.style.width = pct + '%';
  if(thumb) thumb.style.left = pct + '%';
  const tc = document.getElementById('vTimeCur');
  const td = document.getElementById('vTimeDur');
  if(tc) tc.textContent = fmtClock(t);
  if(td) td.textContent = fmtClock(d);
}
function syncBuffered(){
  const v = document.getElementById('video');
  if(!v) return;
  const d = isFinite(v.duration) ? v.duration : 0;
  if(!d || !v.buffered || !v.buffered.length) return;
  const end = v.buffered.end(v.buffered.length - 1);
  const pct = Math.min(100, end / d * 100);
  const b = document.getElementById('vBuf');
  if(b) b.style.width = pct + '%';
}
function showCtrlLayer(){
  const layer = document.getElementById('vCtrlLayer');
  if(!layer) return;
  layer.classList.remove('hide');
  scheduleCtrlHide();
}
function scheduleCtrlHide(){
  clearTimeout(vCtrlHideTimer);
  vCtrlHideTimer = setTimeout(() => {
    const layer = document.getElementById('vCtrlLayer');
    const v = document.getElementById('video');
    if(!layer) return;
    if(v && !v.paused) layer.classList.add('hide');
  }, 3000);
}
function toggleCtrlLayer(){
  const layer = document.getElementById('vCtrlLayer');
  if(!layer) return;
  if(layer.classList.contains('hide')) showCtrlLayer();
  else layer.classList.add('hide');
}

function showVideoLoading(){
  const el = document.getElementById('vLoading');
  if(el) el.classList.add('show');
}
function hideVideoLoading(){
  const el = document.getElementById('vLoading');
  if(el) el.classList.remove('show');
}

function initProgressDrag(){
  const wrap = document.getElementById('vProgress');
  const v = document.getElementById('video');
  if(!wrap || !v || wrap.__bound) return;
  wrap.__bound = true;

  let dragging = false;
  function pctFrom(clientX){
    const r = wrap.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  }
  function paint(p){
    const play = document.getElementById('vPlay');
    const thumb = document.getElementById('vThumb');
    if(play) play.style.width = (p*100) + '%';
    if(thumb) thumb.style.left = (p*100) + '%';
    if(isFinite(v.duration)){
      const tc = document.getElementById('vTimeCur');
      if(tc) tc.textContent = fmtClock(p * v.duration);
    }
  }
  function down(clientX){
    dragging = true;
    wrap.classList.add('dragging');
    state._lastSelfSeek = Date.now();
    paint(pctFrom(clientX));
    showCtrlLayer();
  }
  function move(clientX){
    if(!dragging) return;
    paint(pctFrom(clientX));
  }
  function up(clientX){
    if(!dragging) return;
    dragging = false;
    wrap.classList.remove('dragging');
    const p = pctFrom(clientX);
    if(isFinite(v.duration)){ try{ v.currentTime = p * v.duration; }catch(e){} }
    showCtrlLayer();
  }
  wrap.addEventListener('mousedown', e => { e.preventDefault(); down(e.clientX); });
  document.addEventListener('mousemove', e => { if(dragging) move(e.clientX); });
  document.addEventListener('mouseup',   e => { if(dragging) up(e.clientX); });
  wrap.addEventListener('touchstart', e => { if(e.touches.length===1) down(e.touches[0].clientX); }, {passive:true});
  wrap.addEventListener('touchmove',  e => { if(dragging && e.touches.length===1){ e.preventDefault(); move(e.touches[0].clientX); } }, {passive:false});
  wrap.addEventListener('touchend',   e => { if(dragging && e.changedTouches.length) up(e.changedTouches[0].clientX); });
}

const SPEED_OPTS = [
  {v:0.5,  n:'0.5×'},
  {v:0.75, n:'0.75×'},
  {v:1,    n:'1.0×（正常）'},
  {v:1.25, n:'1.25×'},
  {v:1.5,  n:'1.5×'},
  {v:2,    n:'2.0×'},
  {v:3,    n:'3.0×'}
];
const RATIO_OPTS = [
  {v:'contain', n:'适应'},
  {v:'cover',   n:'铺满'},
  {v:'fill',    n:'拉伸'}
];
function openVSheet(type){
  const sheet = document.getElementById('vSheet');
  const video = document.getElementById('video');
  if(!sheet || !video) return;

  if(sheet.classList.contains('open') && sheet.dataset.type === type){
    sheet.classList.remove('open');
    sheet.dataset.type = '';
    return;
  }
  sheet.dataset.type = type;

  let html = '';
  if(type === 'speed'){
    const cur = parseFloat(video.playbackRate) || 1;
    html = '<div class="v-sheet-title">播放倍速</div>' +
      SPEED_OPTS.map(o => `<button class="v-sheet-item${Math.abs(o.v-cur)<0.01?' on':''}" onclick="setSpeed(${o.v})">${o.n}</button>`).join('');
  } else if(type === 'ratio'){
    const cur = video.dataset.ratio || 'contain';
    html = '<div class="v-sheet-title">画面比例</div>' +
      RATIO_OPTS.map(o => `<button class="v-sheet-item${o.v===cur?' on':''}" onclick="setRatio('${o.v}')">${o.n}</button>`).join('');
  } else if(type === 'quality'){
    const levels = state.hlsLevels;
    if(!levels || levels.length <= 1){
      html = '<div class="v-sheet-title">清晰度</div><button class="v-sheet-item on">自动（单码率）</button>';
    } else {
      const sorted = levels.map((lv,i)=>({...lv,index:i})).sort((a,b)=>(b.height||b.bitrate||0)-(a.height||a.bitrate||0));
      html = '<div class="v-sheet-title">清晰度</div>' +
        `<button class="v-sheet-item${state.hlsLevel===-1?' on':''}" onclick="setQuality(-1)">自动</button>` +
        sorted.map(lv => `<button class="v-sheet-item${state.hlsLevel===lv.index?' on':''}" onclick="setQuality(${lv.index})">${levelName(lv)}</button>`).join('');
    }
  } else if(type === 'episode'){
    const eps = state.lines[state.lineIdx]?.episodes || [];
    if(!eps.length){
      html = '<div class="v-sheet-title">选集</div><button class="v-sheet-item">暂无剧集</button>';
    } else {
      html = '<div class="v-sheet-title">选集</div>' +
        eps.map((ep,j)=>`<button class="v-sheet-item${j===state.epIdx?' on':''}" onclick="playEpisode(${state.lineIdx},${j});closeVSheet();">${esc(ep.name||('第'+(j+1)+'集'))}</button>`).join('');
    }
  }
  sheet.innerHTML = html;
  sheet.classList.add('open');
  showCtrlLayer();
}
function closeVSheet(){
  const sheet = document.getElementById('vSheet');
  if(sheet){
    sheet.classList.remove('open');
    sheet.dataset.type = '';
  }
}
function setSpeed(v){
  const video = document.getElementById('video');
  if(video) video.playbackRate = v;
  const label = document.getElementById('vSpeedLabel');
  if(label) label.textContent = (Math.abs(v-1)<0.01) ? '倍速' : v + '×';
  closeVSheet();
}
function setRatio(v){
  const video = document.getElementById('video');
  if(!video) return;
  video.dataset.ratio = v;
  video.style.objectFit = v;
  closeVSheet();
}

function initVideoControls(){
  const v = document.getElementById('video');
  if(!v || v.__controlsBound) return;
  v.__controlsBound = true;

  v.addEventListener('play',            () => { syncPlayIcon(); scheduleCtrlHide(); });
  v.addEventListener('pause',           () => { syncPlayIcon(); showCtrlLayer(); });
  // 【优化】移除此处重复的 timeupdate 绑定（bindVideoEvents 的 handleTimeUpdate 已覆盖）
  v.addEventListener('progress',        syncBuffered);
  v.addEventListener('loadedmetadata',  syncTimeAndProgress);
  v.addEventListener('durationchange',  syncTimeAndProgress);

  v.addEventListener('waiting',         showVideoLoading);
  v.addEventListener('stalled',         showVideoLoading);
  v.addEventListener('playing',         hideVideoLoading);
  v.addEventListener('canplay',         hideVideoLoading);
  v.addEventListener('canplaythrough',  hideVideoLoading);
  v.addEventListener('error', () => {
    hideVideoLoading();
    // 【新功能】原生播放源失败时自动尝试同片下一条线路（每条线路最多自动重试 1 次，防死循环）
    if(state.currentUrl && state.hlsAutoRetried !== state.currentUrl){
      state.hlsAutoRetried = state.currentUrl;
      const nextIdx = state.lineIdx + 1;
      const nextLine = state.lines[nextIdx];
      if(nextLine && nextLine.episodes && nextLine.episodes[state.epIdx]){
        toast('线路加载失败，正在尝试下一条线路…');
        playEpisode(nextIdx, state.epIdx);
        return;
      }
    }
  });
  v.addEventListener('seeked',          hideVideoLoading);
  v.addEventListener('emptied',         hideVideoLoading);

  let pcClickCount = 0;
  let pcClickTimer = null;
  v.addEventListener('click', () => {
    if(_suppressVideoClick){ _suppressVideoClick = false; return; }
    if(IS_TOUCH){
      toggleCtrlLayer();
      return;
    }
    pcClickCount++;
    if(pcClickCount === 1){
      pcClickTimer = setTimeout(() => {
        pcClickTimer = null;
        pcClickCount = 0;
        toggleCtrlLayer();
      }, 250);
    } else {
      clearTimeout(pcClickTimer);
      pcClickTimer = null;
      pcClickCount = 0;
      togglePlay();
    }
  });

  const layer = document.getElementById('vCtrlLayer');
  if(layer){
    layer.addEventListener('click', e => {
      if(!e.target.closest('.v-sheet')) showCtrlLayer();
    });
    layer.addEventListener('touchstart', e => {
      if(!e.target.closest('.v-sheet')) showCtrlLayer();
    }, {passive:true});
  }

  document.addEventListener('click', e => {
    const sheet = document.getElementById('vSheet');
    if(!sheet || !sheet.classList.contains('open')) return;
    if(e.target.closest('.v-sheet')) return;
    if(e.target.closest('.v-txt')) return;
    closeVSheet();
  });

  const sheet = document.getElementById('vSheet');
  if(sheet && !sheet.__scrollGuard){
    sheet.__scrollGuard = true;
    sheet.addEventListener('touchstart', function(e){
      e.stopPropagation();
    }, {passive:true});
    sheet.addEventListener('touchmove', function(e){
      e.stopPropagation();
      const atTop    = sheet.scrollTop <= 0;
      const atBottom = sheet.scrollTop + sheet.clientHeight >= sheet.scrollHeight - 1;
      if(!e.touches || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - (sheet.__lastY || e.touches[0].clientY);
      sheet.__lastY = e.touches[0].clientY;
      if((atTop && dy > 0) || (atBottom && dy < 0)){
        if(e.cancelable) e.preventDefault();
      }
    }, {passive:false});
    sheet.addEventListener('touchend', function(e){
      e.stopPropagation();
      sheet.__lastY = 0;
    }, {passive:true});
    sheet.addEventListener('touchcancel', function(e){
      e.stopPropagation();
      sheet.__lastY = 0;
    }, {passive:true});
  }

  initProgressDrag();
  syncPlayIcon();
  syncTimeAndProgress();
  syncFsUI();

  setTimeout(() => scheduleCtrlHide(), 2000);
}

function stopVideo(){
  saveCurrentProgress(); clearOutro();
  state.currentUrl = ''; state.resumeAt = 0; state.resumeReason = '';
  if(state._seekTimer){ clearTimeout(state._seekTimer); state._seekTimer = null; }
  if(document.fullscreenElement){ document.exitFullscreen().catch(()=>{}); }
  if(pseudoFs) exitPseudoFs();
  if(hlsInstance){ try{ hlsInstance.destroy(); }catch(e){} hlsInstance = null; }
  const video = $('#video');
  if(video){ try{ video.pause(); }catch(e){} video.removeAttribute('src'); try{ video.load(); }catch(e){} }
  hideVideoLoading();
  document.querySelectorAll('#epGrid .ep.playing').forEach(el => el.classList.remove('playing'));
  resetQualityUI();
}
function showView(id, pushHistory = true){
  if(id !== 'view-detail') stopVideo();
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === id));
  document.body.classList.toggle('on-home', id === 'view-home');
  window.scrollTo({ top:0, behavior:'smooth' });

  if(pushHistory){
    const current = history.state;
    if(!current || current.view !== id){
      history.pushState({ view: id }, '', '#' + id);
    }
  }
}
function goHome(){
  stopVideo(); stopLive(); state.current=null; state.lines=[]; state.lineIdx=0; state.epIdx=0;
  $('#kw').value=''; hideSearchDrop(); showView('view-home');
  const le = $('#liveEntry'); if(le) le.classList.remove('active');
}

/* ==================== 直播板块 ==================== */
/* 线路自动切换的上限：同一频道最多自动换 2 次，避免几条线路互相「踢皮球」无限循环 */
const LIVE_MAX_SWITCH = 2;
const liveState = {
  groupIdx: 0, channel: null, lineIdx: 0, hls: null, retried: '', viaProxy: false, probeTimer: null,
  currentUrl: '',    // 当前真正在播的地址（用于错误回调，不再依赖闭包里的旧地址）
  switches: 0,       // 本次播放已经自动换过几次线路
  gaveUp: false      // 自动切换次数用尽，停下来等用户手动选择
};
function resetLiveAttempts(){
  liveState.retried = '';
  liveState.switches = 0;
  liveState.gaveUp = false;
}

function liveGroups(){ return window.LIVE_GROUPS || []; }

function openLive(){
  stopVideo();
  showView('view-live');
  const le = $('#liveEntry'); if(le) le.classList.add('active');
  renderLiveTabs();
  renderLiveChannels();
}
function liveBack(){
  stopLive();
  const le = $('#liveEntry'); if(le) le.classList.remove('active');
  if(state.results.length) showView('view-results'); else goHome();
}

function renderLiveTabs(){
  const box = $('#liveTabs'); if(!box) return;
  const groups = liveGroups();
  box.innerHTML = groups.map((g, i) =>
    `<button class="lt-tab${i === liveState.groupIdx ? ' on' : ''}" onclick="switchLiveGroup(${i})">${esc(g.name)}<span style="opacity:.6"> ${g.channels.length}</span></button>`
  ).join('');
}
function switchLiveGroup(i){
  liveState.groupIdx = i;
  renderLiveTabs();
  renderLiveChannels();
}

function filterLiveChannels(){
  const groups = liveGroups();
  const g = groups[liveState.groupIdx]; if(!g) return [];
  const kw = ($('#liveKw').value || '').trim().toLowerCase();
  if(!kw) return g.channels;
  return g.channels.filter(c => c.name.toLowerCase().includes(kw));
}

function renderLiveChannels(){
  const grid = $('#liveGrid'); if(!grid) return;
  const list = filterLiveChannels();
  if(!list.length){
    grid.innerHTML = `<div class="live-empty">没有找到匹配的频道，换个关键词试试</div>`;
    return;
  }
  const icons = ['📺','📻','🎬','🎤','⚽','🧒','🌍','🎭','🎙️','📰'];
  grid.innerHTML = list.map((c, i) => {
    const on = liveState.channel && liveState.channel.name === c.name;
    const icon = icons[(c.name.charCodeAt(0) || 0) % icons.length];
    const sub = c.urls.length > 1 ? `${c.urls.length} 条线路` : '在线直播';
    return `<div class="live-item${on ? ' on' : ''}" onclick="playLiveChannel(${liveState.groupIdx}, ${i})">
      <div class="li-ic">${icon}</div>
      <div class="li-info">
        <div class="li-name">${esc(c.name)}</div>
        <div class="li-sub">${sub}</div>
      </div>
    </div>`;
  }).join('');
}

function playLiveChannel(groupIdx, chIdx){
  const g = liveGroups()[groupIdx]; if(!g) return;
  const ch = g.channels[chIdx]; if(!ch || !ch.urls || !ch.urls.length) return;
  liveState.groupIdx = groupIdx;
  liveState.channel = ch;
  liveState.lineIdx = 0;
  resetLiveAttempts();
  renderLiveChannels();
  playLiveUrl(ch.urls[0], 0);
}

function playLiveUrl(url, lineIdx){
  const video = $('#liveVideo');
  const loading = $('#liveLoading');
  const empty = $('#liveEmpty');
  const meta = $('#livePlayerMeta');
  const lineBar = $('#liveLineBar');
  if(!video) return;

  if(!video.__liveBound){
    video.__liveBound = true;
    video.addEventListener('click', () => { video.paused ? video.play().catch(()=>{}) : video.pause(); });
    video.addEventListener('waiting', () => { loading && loading.classList.add('show'); setLiveStatus('缓冲中…'); });
    video.addEventListener('playing', () => { loading && loading.classList.remove('show'); setLiveStatus('播放中'); });
    video.addEventListener('stalled', () => setLiveStatus('网络波动，正在重连…'));
    // 注意：这个监听只绑一次，所以必须读 liveState 里的「当前地址」，
    // 不能捕获 playLiveUrl 当时的 url/lineIdx，否则换线后还在拿旧地址重试
    video.addEventListener('error', () => {
      const curUrl = liveState.currentUrl || '';
      if(!curUrl || liveState.gaveUp) return;
      if(liveState.retried !== curUrl){
        liveState.retried = curUrl;
        if(!liveState.viaProxy && /^https?:/i.test(curUrl)){ useProxyForLive(curUrl, liveState.lineIdx); return; }
        if(autoSwitchLiveLine()) return;
      }
      toast('该线路加载失败，可尝试切换其他线路');
    });
  }

  // 清理上一路 HLS
  if(liveState.hls){ try{ liveState.hls.destroy(); }catch(e){} liveState.hls = null; }
  if(liveState.probeTimer){ clearTimeout(liveState.probeTimer); liveState.probeTimer = null; }
  video.onerror = null;

  const isM3u8 = /\.m3u8(\?|#|$)/i.test(url);
  liveState.viaProxy = false;
  liveState.currentUrl = url;     // 记下真正在播的地址，供换线/错误回调使用

  empty.style.display = 'none';
  meta.style.display = 'flex';
  loading.classList.add('show');
  setLiveStatus('连接中…');
  $('#livePmName').textContent = liveState.channel ? liveState.channel.name : '—';
  updateLiveLineBar(lineBar, lineIdx);

  // 直连优先：先探测清单是否允许跨域读取；被拦/失败再转本地代理兜底
  if(isM3u8 && window.Hls && Hls.isSupported()){
    probeLiveDirect(url, lineIdx, (ok) => {
      if(ok){ attachLiveHls(url, false); }
      else { useProxyForLive(url, lineIdx); }
    });
  } else if(isM3u8 && video.canPlayType('application/vnd.apple.mpegurl')){
    video.src = url; video.play().catch(() => {});
  } else {
    video.src = url; video.play().catch(() => {});
  }
}

// 探测直连能否读取 m3u8 清单（CORS / 状态码）
function probeLiveDirect(url, lineIdx, cb){
  let done = false;
  const finish = (ok) => { if(done) return; done = true; if(liveState.probeTimer){ clearTimeout(liveState.probeTimer); liveState.probeTimer = null; } cb(ok); };
  liveState.probeTimer = setTimeout(() => finish(false), 6000);
  fetch(url, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store' })
    .then(r => finish(r.ok))
    .catch(() => finish(false));
}

function useProxyForLive(url, lineIdx){
  // file:// 下没有本地代理，无法兜底，直接提示
  const o = location.origin;
  if(!o || o === 'null' || !/^https?:/i.test(o)){
    toast('请用 node server.js 启动后通过 localhost 访问，否则跨域无法播放');
    return;
  }
  liveState.viaProxy = true;
  const proxyed = proxyUrl(url);
  if(window.Hls && Hls.isSupported()){
    attachLiveHls(proxyed, true, url);
  } else {
    const video = $('#liveVideo');
    video.src = proxyed; video.play().catch(() => {});
  }
}

// 代理加载器：把清单 / 分片 / 解密密钥统一经同源 /proxy 转发，规避线上 CORS
// hls.js 约定：load(context, config, callbacks)，callbacks.onSuccess(response, stats, context, networkDetails)
function ProxyLoader(config){
  this.config = config;
}
ProxyLoader.prototype.load = function(context, config, callbacks){
  const url = context.url;
  const proxied = proxyUrl(url);
  fetch(proxied, { credentials: 'omit' })
    .then(res => {
      if(!res.ok){ callbacks.onError({ code: res.status, text: 'HTTP ' + res.status }, context, proxied); return; }
      res.arrayBuffer().then(buf => {
        const stats = { aborted: false, loaded: buf.length, retry: 0, total: buf.length, chunkCount: 1, bw: 0, loadedFirstByte: 0, tfirst: 0, trequest: 0 };
        callbacks.onSuccess({ url: proxied, data: buf }, stats, context, proxied);
      });
    })
    .catch(err => callbacks.onError({ code: 0, text: String(err && err.message || err) }, context, proxied));
};
ProxyLoader.prototype.abort = function(){};
ProxyLoader.prototype.destroy = function(){};

function attachLiveHls(src, viaProxy, rawUrl){
  const video = $('#liveVideo');
  const loading = $('#liveLoading');
  const hlsConfig = {
    // 直播场景：小缓冲、低延迟、积极重连
    liveSyncDurationCount: 3,
    liveMaxLatencyDurationCount: 8,
    liveBufferLatencyChasing: true,
    liveBufferLatencyMaxLatency: 12,
    liveBufferLatencyMinRemain: 2,
    maxBufferLength: 20,
    maxMaxBufferLength: 60,
    backBufferLength: 15,
    manifestLoadingTimeOut: 10000,
    manifestLoadingMaxRetry: 4,
    manifestLoadingRetryDelay: 600,
    levelLoadingTimeOut: 10000,
    levelLoadingMaxRetry: 4,
    levelLoadingRetryDelay: 600,
    fragLoadingTimeOut: 15000,
    fragLoadingMaxRetry: 5,
    fragLoadingRetryDelay: 500,
    startLevel: -1,
    capLevelToPlayerSize: true,
    abrEwmaDefaultEstimate: 600000,
    enableWorker: true,
    lowLatencyMode: false
  };
  // 走代理时，清单/分片/密钥全部经同源代理，避免分片直连被跨域拦截
  if(viaProxy){ hlsConfig.pLoader = ProxyLoader; hlsConfig.fLoader = ProxyLoader; hlsConfig.keyLoader = ProxyLoader; }
  const hls = new Hls(hlsConfig);
  liveState.hls = hls;
  hls.loadSource(src);
  hls.attachMedia(video);
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    loading && loading.classList.remove('show');
    video.play().catch(() => {});
  });
  hls.on(Hls.Events.ERROR, (e, data) => {
    if(!data.fatal) return;
    if(liveState.gaveUp) return;     // 已经自动换过上限，别再重试/弹提示
    loading && loading.classList.remove('show');
    const target = rawUrl || src;
    // 直连失败且还没走过代理 → 先转代理重试一次
    if(!viaProxy && /^https?:/i.test(target)){
      if(liveState.retried !== target){ liveState.retried = target; useProxyForLive(target, liveState.lineIdx); return; }
    }
    if(liveState.retried !== target){
      liveState.retried = target;
      if(autoSwitchLiveLine()) return;
    }
    toast('该线路加载失败，可尝试切换其他线路');
  });
}

function setLiveStatus(txt){
  const el = $('#livePmStatus');
  if(el) el.textContent = txt || '';
}

function updateLiveLineBar(lineBar, lineIdx){
  if(!lineBar) return;
  const urls = liveState.channel ? liveState.channel.urls : [];
  if(urls.length > 1){
    lineBar.style.display = 'flex';
    lineBar.innerHTML = urls.map((u, i) =>
      `<button class="ll-line${i === lineIdx ? ' on' : ''}" onclick="switchLiveLine(${i})">线路 ${i + 1}</button>`
    ).join('');
  } else { lineBar.style.display = 'none'; lineBar.innerHTML = ''; }
}

function switchLiveLine(i, auto){
  const ch = liveState.channel; if(!ch || !ch.urls[i]) return;
  liveState.lineIdx = i;
  if(!auto) resetLiveAttempts();   // 用户手动点线路 → 重新给满自动切换次数
  else liveState.retried = '';     // 自动换线只重置「这一路是否已试过代理」
  playLiveUrl(ch.urls[i], i);
}

function autoSwitchLiveLine(){
  const ch = liveState.channel;
  if(!ch || !ch.urls || ch.urls.length < 2) return false;
  if(liveState.switches >= LIVE_MAX_SWITCH){
    liveState.gaveUp = true;
    toast('多条线路都连不上，已停止自动切换，请稍后重试或换个频道');
    return false;
  }
  liveState.switches++;
  const next = (liveState.lineIdx + 1) % ch.urls.length;
  toast(`线路 ${liveState.lineIdx + 1} 连不上，正在切换到线路 ${next + 1}…`);
  switchLiveLine(next, true);
  return true;
}

function stopLive(){
  const video = $('#liveVideo');
  if(liveState.hls){ try{ liveState.hls.destroy(); }catch(e){} liveState.hls = null; }
  if(liveState.probeTimer){ clearTimeout(liveState.probeTimer); liveState.probeTimer = null; }
  if(video){ try{ video.pause(); }catch(e){} video.removeAttribute('src'); try{ video.load(); }catch(e){} }
  const empty = $('#liveEmpty'); if(empty) empty.style.display = 'flex';
  const meta = $('#livePlayerMeta'); if(meta) meta.style.display = 'none';
  const lineBar = $('#liveLineBar'); if(lineBar){ lineBar.style.display = 'none'; lineBar.innerHTML = ''; }
  liveState.channel = null; liveState.lineIdx = 0; liveState.viaProxy = false;
  liveState.currentUrl = '';
  resetLiveAttempts();
}
function goBack(){
  if (history.length > 1) {
    history.back();
  } else {
    stopVideo(); state.current=null; state.lines=[]; state.lineIdx=0; state.epIdx=0;
    if(state.results.length) showView('view-results', false); else goHome();
  }
}
window.addEventListener('popstate', function(e){
  const viewId = (e.state && e.state.view) || 'view-home';

  const detailEl = document.getElementById('view-detail');
  const detailActive = detailEl && detailEl.classList.contains('active');
  if (detailActive && viewId !== 'view-detail') {
    stopVideo();
  }
  if (viewId !== 'view-live') { stopLive(); }

  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === viewId));
  window.scrollTo({ top:0, behavior:'smooth' });

  const le = $('#liveEntry'); if(le) le.classList.toggle('active', viewId === 'view-live');

  if (viewId === 'view-detail') {
    if (state.current) {
      updateFavBtn();
      renderLines();
    }
  } else if (viewId === 'view-profile') {
    renderProfile();
  }
});

async function fetchOne(api, kw, timeout = 15000, signal, noCache){
  if(api.type === 'animegarden') return fetchAnimeGarden(api, kw, timeout, signal, noCache);

  const cacheId = api.id + '::' + cyrb53(kw);
  if(!noCache){
    const cached = searchCacheGet(cacheId);
    if(cached) return cached;
  }

  // 【修改点1】苹果CMS 标准搜索必须带 ac=videolist，否则部分源忽略 wd 直接返回全站列表
  // （LibreTV 的 config.js 同样用 ?ac=videolist&wd=）。2026-11-02 修复。
  const sep = api.url.includes('?') ? '&' : '?';
  const targetUrl = `${api.url}${sep}ac=videolist&wd=${encodeURIComponent(kw)}`;
  
  // 【修改点2】代理兜底：直连失败自动切到自建 worker。
  // 2026-11-02 修复：公共代理 cors.lol(429)/codetabs(超时)/allorigins(超时) 已全部失效，删除；
  // 原 worker 地址拼写错误(https://https://...//)导致从未被调用，已修正。
  const urlsToTry = [
    targetUrl, // 尝试直连（部分接口带 CORS 头时可直接成功，如 heimuer）
    `${location.origin}/proxy?url=${encodeURIComponent(targetUrl)}`, // 同源本地代理（node server.js 提供；file:// 下 origin 为 "null"，自动跳过）
    `https://lingyuan-proxy.2169215579.workers.dev/?url=${encodeURIComponent(targetUrl)}` // 自建 worker 代理（需本机 DNS 未被污染才能连通）
  ];

  // 【优化】单地址 4s 超时 + 每源总预算 12s：失败源快速退出，不再拖慢整次搜索
  const deadline = Date.now() + Math.min(timeout, 12000);
  let lastErr = null;

  for (const url of urlsToTry) {
    if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const remain = deadline - Date.now();
    if (remain <= 300) break;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(4000, remain));
    const onAbort = () => { try{ ctrl.abort(); }catch(e){} clearTimeout(timer); };
    if (signal) signal.addEventListener('abort', onAbort);

    try {
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (!res.ok) continue;

      const text = await res.text();
      // 【优化】复用 parseApiResponse：兼容 BOM、前后空白、JSONP(callback({...})) 包裹
      const data = parseApiResponse(text);
      if (data && data.list && Array.isArray(data.list)) {
        // 【自动禁用支持】登记该源的所有线路名 → 数据源 id（播放失败时据此定位可禁用的数据源）
        data.list.forEach(it => {
          if(it && it.vod_play_from){
            String(it.vod_play_from).split('$$$').forEach(f => { if(f && f !== 'no' && f !== 'NO') lineSourceMap[f] = api.id; });
          }
        });
        const items = data.list.filter(it => it && it.vod_name)
          .map(item => ({ ...item, _source: api.name, _sourceId: api.id }));
        if(!noCache) searchCacheSet(cacheId, items);
        return items;
      }
      lastErr = new Error('响应格式异常（' + api.name + '）');
    } catch (e) {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (e.name === 'AbortError'){
        if (signal && signal.aborted) throw e; // 搜索被新请求中止
        continue; // 单地址超时，换下一个代理
      }
      lastErr = e;
    }
  }
  return [];
}
async function fetchAnimeGarden(api, kw, timeout = 15000, signal, noCache){
  const baseUrl = api.url || 'https://api.animes.garden/resources';
  const url = new URL(baseUrl);
  url.searchParams.set('search', kw); 
  url.searchParams.set('page', '1'); 
  url.searchParams.set('pageSize', '50');

  const targetUrl = url.toString();
  const cacheId = api.id + '::' + cyrb53(kw);
  if(!noCache){
    const cached = searchCacheGet(cacheId);
    if(cached) return cached;
  }

  // 2026-11-02 修复：删除已失效公共代理(cors.lol 429/codetabs 超时/旧 worker 拼写错误)，
  // 改为 直连 → 同源本地 /proxy → 自建 worker lingyuan-proxy
  const urlsToTry = [
    targetUrl,
    `${location.origin}/proxy?url=${encodeURIComponent(targetUrl)}`,
    `https://lingyuan-proxy.2169215579.workers.dev/?url=${encodeURIComponent(targetUrl)}`
  ];

  const deadline = Date.now() + Math.min(timeout, 12000);

  for (const tryUrl of urlsToTry) {
    if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const remain = deadline - Date.now();
    if (remain <= 300) break;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(4000, remain));
    const onAbort = () => { try{ ctrl.abort(); }catch(e){} clearTimeout(timer); };
    if (signal) signal.addEventListener('abort', onAbort);

    try {
      const res = await fetch(tryUrl, { signal: ctrl.signal });
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (!res.ok) continue;

      const text = await res.text();
      const data = parseApiResponse(text);
      if (data.status === 'OK' && Array.isArray(data.resources)) {
        const items = data.resources.map(item => {
          const title = item.title || '未知资源';
          const magnet = item.magnet || '';
          const size = item.size ? formatSize(item.size) : '';
          const fansub = item.fansub ? (item.fansub.name || item.fansub) : '';
          const publisher = item.publisher ? (item.publisher.name || item.publisher) : '';
          const type = item.type || '';
          const createdAt = item.createdAt ? new Date(item.createdAt).getFullYear() : '';
          return { 
            vod_name: title, vod_pic:'', vod_play_url: magnet, vod_play_from:'Magnet',
            vod_year: String(createdAt), type_name: type,
            vod_remarks: [fansub, size].filter(Boolean).join(' · '),
            _source: api.name, _sourceId: api.id, _magnet: magnet, _size: size,
            _fansub: fansub, _publisher: publisher, _href: item.href || '' 
          };
        });
        if(!noCache) searchCacheSet(cacheId, items);
        return items;
      }
    } catch (e) {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (e.name === 'AbortError'){
        if (signal && signal.aborted) throw e;
        continue;
      }
    }
  }
  return [];
}
function formatSize(bytes){
  if(!bytes) return '';
  const units = ['B','KB','MB','GB','TB'];
  let i = 0, size = bytes;
  while(size >= 1024 && i < units.length - 1){ size /= 1024; i++; }
  return size.toFixed(i === 0 ? 0 : 1) + units[i];
}
let currentSearchController = null;

/* =========================================================
 *  ★ 搜索结果规范化 / 相关性排序（新功能：排序·筛选）
 * =======================================================*/