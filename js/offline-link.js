/* ═══════════════════════════════════════════════════════════════
 * 澪鸢 · 链接直下（yt-dlp → 离线片库）
 * ---------------------------------------------------------------
 * 思路：
 *   1. 粘贴链接 → POST /api/dl 交给 server.js 起 yt-dlp 子进程下载
 *      （浏览器里跑不了 yt-dlp，必须借本地 Node 服务）
 *   2. 轮询 /api/dl/progress 显示进度（复用全局缓存提示条）
 *   3. 下完把文件读成 Blob，整段写进 IndexedDB 的离线片库，
 *      再让服务器删掉临时文件——片子留在本机，断网也能播
 *   4. 本机空间不够时自动降级：只存索引，播放时直接读服务器缓存
 *
 * 依赖 enhanced.js 里的：offlinePut / offlineGet / fmtBytes /
 * setCacheToast / releaseOfflineBlobs / renderOfflineList 等
 * ═══════════════════════════════════════════════════════════════ */
const LINK_DL = {
  ready: false,      // 服务端引擎是否可用
  active: null,      // 当前下载任务 { id, url, quality }
  playing: false,    // 是否正在解析在线播放
  pollStop: null,    // 停止当前轮询用的令牌
  fails: 0,
  warned: false
};

const DL_API = '/api/dl';

/* ---------------- 小工具 ---------------- */
function dlSleep(ms){ return new Promise(r => setTimeout(r, ms)); }

function dlFirstUrl(text){
  const m = String(text || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0] : '';
}

function dlTipSet(msg, tone){
  const el = document.getElementById('dlTip');
  if(!el) return;
  el.textContent = msg || '';
  el.className = 'dl-tip' + (tone ? ' ' + tone : '');
}

function dlSetBusy(busy){
  const go  = document.getElementById('dlGo');
  const inp = document.getElementById('dlUrl');
  const sel = document.getElementById('dlQuality');
  const play = document.getElementById('dlPlay');
  const off = busy || !LINK_DL.ready;
  if(go){ go.disabled = off; go.textContent = busy ? '下载中…' : '下载'; }
  if(play){ play.disabled = off; play.textContent = LINK_DL.playing ? '解析中…' : '▶ 播放'; }
  if(inp) inp.disabled = off;
  if(sel) sel.disabled = off;
}

function dlQualityLabel(job){
  const q = String((job && job.quality) || '1080').toLowerCase();
  if(q === 'audio') return '🎵 仅音频 MP3';
  if(q === 'best')  return '最高画质 · 整段视频';
  return q + 'P · 整段视频';
}

/* ---------------- 引擎探测 ---------------- */
async function dlHealthCheck(){
  try{
    const r = await fetch(DL_API + '/health', { cache: 'no-store' });
    if(!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    LINK_DL.ready = !!j.ok;
    if(j.ok){
      const extra = j.ffmpeg ? 'ffmpeg 可用' : '缺 ffmpeg，高清可能只出无声视频';
      dlTipSet('引擎就绪：yt-dlp ' + (j.version || '') + ' · ' + extra + ' · 下载完成后自动存入离线片库', 'ok');
    }else if(j.detecting){
      // 服务刚起来还在找 yt-dlp，过两秒再问一次
      dlTipSet('正在检测下载引擎…', '');
      setTimeout(dlHealthCheck, 2000);
      return;
    }else if(j.installing){
      // 服务器在自动补装引擎（约 40MB），等它装完再问
      dlTipSet('服务器正在自动安装下载引擎（首次约 40MB，稍等再试）…', '');
      setTimeout(dlHealthCheck, 4000);
      return;
    }else if(String(j.buildStatus || '') === 'YTDLP_MISSING'){
      dlTipSet('服务器构建时没下载到 yt-dlp（去看部署平台的构建日志），链接下载/点播暂不可用', 'bad');
    }else{
      dlTipSet('服务器上没装 yt-dlp，链接直下不可用：请在本机用 node server.js 启动，或给服务器装 yt-dlp', 'bad');
    }
  }catch(e){
    LINK_DL.ready = false;
    dlTipSet('没连上下载接口（用 file:// 打开、或纯静态托管时不可用），请用 node server.js 启动后再试', 'warn');
  }
  dlSetBusy(!!LINK_DL.active);
}

/* ---------------- 提交任务 ---------------- */
async function startLinkDownload(){
  if(LINK_DL.active) return toast('已有任务在下载，等它完成或点提示条上的「取消」');

  const inp = document.getElementById('dlUrl');
  const url = dlFirstUrl(inp ? inp.value : '');
  if(!url) return toast('请先粘贴视频链接');

  if(!LINK_DL.ready){
    await dlHealthCheck();
    if(!LINK_DL.ready) return toast('下载引擎不可用，看看输入框下面的提示');
  }

  const sel = document.getElementById('dlQuality');
  const quality = (sel && sel.value) || '1080';

  // 保存位置：应用片库（IndexedDB）或本机文件夹（下载完由 server 复制到磁盘）
  const destMode = dlDestMode();
  if(destMode === 'local' && !dlDestGetDir()){
    dlPickFolder();
    return toast('请先点「选择…」挑一个保存文件夹');
  }

  LINK_DL.active = { id: '', url: url, quality: quality,
                     dest: { mode: destMode, dir: dlDestGetDir() } };
  LINK_DL.fails = 0;
  dlSetBusy(true);
  setCacheToast(true, '正在解析链接…', 1);
  dlTipSet('已提交：' + url.slice(0, 60) + '，正在解析…', '');

  try{
    const r = await fetch(DL_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url, quality: quality })
    });
    const j = await r.json().catch(() => ({}));
    if(!r.ok || !j.id) throw new Error(j.error || ('HTTP ' + r.status));

    LINK_DL.active.id = j.id;
    if(inp) inp.value = '';
    dlPollLoop(j.id);
  }catch(e){
    LINK_DL.active = null;
    setCacheToast(false);
    dlSetBusy(false);
    dlTipSet('提交失败：' + (e.message || '未知错误'), 'bad');
    toast('❌ 提交失败：' + (e.message || '未知错误'));
  }
}

/* ---------------- 进度轮询 ---------------- */
function dlShowProgress(j){
  let pct = 1, text = '排队等待中…';
  if(j.status === 'queued'){
    pct = 1; text = '排队等待下载…';
  }else if(j.phase === 'merge'){
    pct = 92; text = '合并音视频…';
  }else if(j.phase === 'done'){
    pct = 96; text = '下载完成，准备存库…';
  }else{
    pct = 2 + Math.round((j.pct || 0) * 0.88);
    text = '下载中 ' + (j.pct || 0) + '%';
    const bits = [];
    if(j.totalText) bits.push(j.totalText);
    if(j.speed) bits.push(j.speed);
    if(j.eta) bits.push('剩余 ' + j.eta);
    if(bits.length) text += ' · ' + bits.join(' · ');
  }
  if(j.title) text = String(j.title).slice(0, 24) + ' · ' + text;
  setCacheToast(true, text, pct);
}

async function dlPollLoop(id){
  const my = {};
  LINK_DL.pollStop = my;

  while(LINK_DL.pollStop === my && LINK_DL.active && LINK_DL.active.id === id){
    let j = null;
    try{
      const r = await fetch(DL_API + '/progress?id=' + encodeURIComponent(id), { cache: 'no-store' });
      j = await r.json();
      if(!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
      LINK_DL.fails = 0;
    }catch(e){
      if(LINK_DL.pollStop !== my) return;
      LINK_DL.fails++;
      if(LINK_DL.fails >= 5){ dlAbort('进度查询失败：' + (e.message || '网络异常')); return; }
      await dlSleep(1200);
      continue;
    }

    if(j.status === 'done'){ await dlSaveResult(j); return; }
    if(j.status === 'error'){ dlAbort('下载失败：' + (j.error || '未知错误')); return; }
    if(j.status === 'canceled'){
      setCacheToast(false);
      LINK_DL.active = null; LINK_DL.pollStop = null;
      dlSetBusy(false); dlHealthCheck();
      return;
    }

    dlShowProgress(j);
    await dlSleep(900);
  }
}

function dlAbort(msg){
  LINK_DL.active = null;
  LINK_DL.pollStop = null;
  LINK_DL.fails = 0;
  setCacheToast(false);
  dlSetBusy(false);
  dlTipSet(msg, 'bad');
  toast('❌ ' + msg);
}

/* ---------------- 取回文件 → 写进离线片库 ---------------- */
async function dlReadBlob(res, onProgress){
  const type = res.headers.get('content-type') || 'video/mp4';
  const total = Number(res.headers.get('content-length') || 0);

  if(!res.body || typeof res.body.getReader !== 'function'){
    const b = await res.blob();
    return new Blob([b], { type: type });
  }

  const reader = res.body.getReader();
  const chunks = [];
  let got = 0, last = 0;
  for(;;){
    const step = await reader.read();
    if(step.done) break;
    chunks.push(step.value);
    got += step.value.length;
    const now = Date.now();
    if(onProgress && now - last > 200){ last = now; onProgress(got, total); }
  }
  if(onProgress) onProgress(got, total || got);
  return new Blob(chunks, { type: type });
}

async function dlSaveResult(job){
  // 用户选了「存到本机文件夹」：直接落盘，不进片库
  const dest = (LINK_DL.active && LINK_DL.active.dest) || { mode: 'lib', dir: '' };
  if(dest.mode === 'local') return dlExportToLocal(job, dest.dir);

  const title = job.title || '链接视频';
  setCacheToast(true, '正在存入离线片库…', 94);
  dlTipSet('「' + title.slice(0, 30) + '」下载完成，正在写入本机片库…', '');

  const recId = 'dl::' + job.id;
  let blob = null;
  let remote = false;

  try{
    const res = await fetch(DL_API + '/file?id=' + encodeURIComponent(job.id));
    if(!res.ok) throw new Error('取回文件 HTTP ' + res.status);
    blob = await dlReadBlob(res, (got, total) => {
      const p = total ? got / total : 0;
      setCacheToast(true,
        '存入片库 ' + Math.round(p * 100) + '% · ' + fmtBytes(got) + (total ? ' / ' + fmtBytes(total) : ''),
        94 + Math.round(p * 4));
    });
  }catch(e){
    console.warn('[链接直下] 取回文件失败，降级为在线播放缓存', e);
    remote = true;
  }

  // 本机剩余空间不够就降级：只存索引，播放时读服务器那份
  if(!remote && blob && blob.size){
    try{
      if(navigator.storage && navigator.storage.estimate){
        const est = await navigator.storage.estimate();
        if(est && est.quota && est.usage != null && (est.quota - est.usage) < blob.size + 20 * 1024 * 1024){
          remote = true;
          console.warn('[链接直下] 本机空间不足，改为引用服务器缓存');
        }
      }
    }catch(e){ /* 估不出来就照常存 */ }
  }

  const record = {
    id: recId,
    kind: 'file',
    movieKey: recId,
    movieName: title,
    pic: job.thumb || '',
    epIdx: 0,
    epName: dlQualityLabel(job),
    segCount: 1,
    totalBytes: blob ? blob.size : (job.bytes || 0),
    mime: (blob && blob.type) || job.mime || 'video/mp4',
    duration: job.duration || 0,
    createdAt: Date.now(),
    remote: remote,
    jobId: job.id,
    source: job.webpage || job.url || ''
  };

  try{
    await offlinePut(record);
    if(!remote && blob) await offlinePut({ id: recId + '::seg::0', blob: blob });
  }catch(e){
    console.warn('[链接直下] 写入片库失败，降级为在线播放缓存', e);
    record.remote = true;
    try{
      await offlinePut(record);
      remote = true;
    }catch(e2){
      return dlAbort('写入片库失败：' + (e2.message || e2.name || '未知错误'));
    }
  }

  if(!remote){
    // 整份文件已经在本机了，服务器上的临时文件删掉省空间
    fetch(DL_API + '/item?id=' + encodeURIComponent(job.id), { method: 'DELETE' }).catch(() => {});
    dlTipSet('✅ 已存入离线片库：' + title.slice(0, 40) + '（' + fmtBytes(record.totalBytes) + '，断网可看）', 'ok');
  }else{
    // 服务器那份别删，否则就播不了了
    dlTipSet('⚠ 本机空间不足，已存为「在线缓存」：播放要连着服务器（' + title.slice(0, 30) + '）', 'warn');
  }

  setCacheToast(true, '✅ 已存入离线片库', 100);
  setTimeout(() => setCacheToast(false), 1800);
  toast('✅ 已缓存：' + title);

  LINK_DL.active = null;
  LINK_DL.pollStop = null;
  dlSetBusy(false);
  try{ if(typeof renderOfflineList === 'function') renderOfflineList(); }catch(e){}
  // 个人中心的「离线缓存」页也要立刻刷新（别影响收藏/历史那些页签）
  try{
    if(typeof pfTab !== 'undefined' && pfTab === 'offline' && typeof renderOfflineInProfile === 'function'){
      renderOfflineInProfile();
    }
  }catch(e){}
  dlHealthCheck();
}

/* ---------------- 在线点播：解析完直接播，不落盘 ---------------- */
async function playLinkOnline(){
  if(LINK_DL.playing) return toast('正在解析上一个链接，稍等一下');
  if(LINK_DL.active) return toast('有下载任务在跑，先等它完成或点「取消」');

  const inp = document.getElementById('dlUrl');
  const url = dlFirstUrl(inp ? inp.value : '');
  if(!url) return toast('请先粘贴视频链接');

  if(!LINK_DL.ready){
    await dlHealthCheck();
    if(!LINK_DL.ready) return toast('服务端不可用，看看输入框下面的提示');
  }

  const sel = document.getElementById('dlQuality');
  const quality = (sel && sel.value) || '1080';
  if(quality === 'audio') return toast('「仅音频」只能下载成音频，想在线看请把画质换成 1080P / 720P 等');

  LINK_DL.playing = true;
  dlSetBusy(true);
  setCacheToast(true, '正在解析播放地址…', 10);
  dlTipSet('正在解析：' + url.slice(0, 60), '');

  try{
    const r = await fetch(DL_API + '/resolve?url=' + encodeURIComponent(url) +
      '&quality=' + encodeURIComponent(quality), { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if(!r.ok || !j.playUrl) throw new Error(j.error || ('HTTP ' + r.status));

    setCacheToast(true, '准备播放…', 55);
    await playOnlineEntry(j);
    setCacheToast(false);
    if(inp) inp.value = '';
    dlTipSet('▶ 正在在线播放：' + (j.title || '') +
      (j.mode === 'merge' ? '（实时合成音轨，拖动进度条会受限）' : ''), 'ok');
  }catch(e){
    setCacheToast(false);
    dlTipSet('在线播放失败：' + (e.message || '未知错误'), 'bad');
    toast('❌ ' + (e.message || '播放失败'));
  }finally{
    LINK_DL.playing = false;
    dlSetBusy(false);
  }
}

// 拿到解析结果后，把播放器切到详情页播放
async function playOnlineEntry(j){
  const video = document.getElementById('video');
  if(!video) throw new Error('找不到播放器');

  const offDlg = document.getElementById('offlineDialog');
  if(offDlg && offDlg.classList.contains('open')){
    const mask = document.getElementById('offlineMask');
    if(mask) mask.classList.remove('open');
    offDlg.classList.remove('open');
  }

  try{
    if(typeof showView === 'function') showView('view-detail');
    if(typeof state !== 'undefined'){
      state.current = {
        vod_name: j.title || '在线点播',
        vod_pic: j.thumb || '',
        _online: true
      };
      state.lines = [{
        name: '在线点播',
        episodes: [{
          name: j.height ? (j.height + 'P') : '默认画质',
          url: 'online://' + j.id
        }]
      }];
      state.lineIdx = 0;
      state.epIdx = 0;
      state.currentUrl = '';
      if(typeof renderLines === 'function') renderLines();
      if(typeof updateVideoTitle === 'function') updateVideoTitle();
      if(typeof updateFavBtn === 'function') updateFavBtn();
    }
    const dTitle = document.getElementById('dTitle');
    if(dTitle) dTitle.textContent = j.title || '在线点播';
    const dPoster = document.getElementById('dPoster');
    if(dPoster && j.thumb) dPoster.src = j.thumb;
    const dMeta = document.getElementById('dMeta');
    if(dMeta) dMeta.innerHTML = '<span style="color:var(--brand);font-size:13px">🌐 在线点播 · 不走缓存，边看边取</span>';
    const dDesc = document.getElementById('dDesc');
    if(dDesc) dDesc.textContent = (j.mode === 'merge'
      ? '该站点只提供分离的画面与声音，服务器边合成边播，拖进度条可能不生效；想随便拖就点「下载」。'
      : '直接播放源站流，不占用片库空间。');
  }catch(e){ console.warn('[在线点播 UI]', e); }

  if(typeof releaseOfflineBlobs === 'function') releaseOfflineBlobs();
  if(typeof hlsInstance !== 'undefined' && hlsInstance){
    try{ hlsInstance.destroy(); }catch(e){}
    hlsInstance = null;
  }

  if(typeof showVideoLoading === 'function') showVideoLoading();
  const hide = function(){ if(typeof hideVideoLoading === 'function') hideVideoLoading(); };
  setTimeout(hide, 8000);   // 兜底：别让加载动画一直转

  if(j.mode === 'hls'){
    if(window.Hls && Hls.isSupported()){
      hlsInstance = new Hls({ maxBufferLength: 60 });
      hlsInstance.loadSource(j.playUrl);
      hlsInstance.attachMedia(video);
      hlsInstance.on(Hls.Events.ERROR, function(e, data){
        if(data && data.fatal){ hide(); toast('在线播放出错，可改用「下载」'); }
      });
    }else{
      video.src = j.playUrl;   // Safari 等原生支持 HLS
    }
    video.addEventListener('playing', hide, { once: true });
    video.play().catch(() => {});
  }else{
    video.removeAttribute('src');
    video.load();
    video.src = j.playUrl;
    video.load();
    video.addEventListener('playing', hide, { once: true });
    video.addEventListener('error', async function(){
      hide();
      // 服务端取流失败时会回一段文字（比如「取流失败：HTTP 403」），
      // 这里读出来显示，比干巴巴一句「播放失败」有用
      let msg = '';
      try{
        const r = await fetch(j.playUrl, { headers: { Range: 'bytes=0-2048' }, cache: 'no-store' });
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        if(ct.indexOf('video/') !== 0){
          msg = (await r.text()).replace(/\s+/g, ' ').slice(0, 120);
        }
      }catch(e){}
      toast(msg ? ('在线播放失败：' + msg) : '在线播放失败，会员视频建议改用「下载」');
    }, { once: true });
    video.play().catch(() => {});
  }

  toast('▶ 在线播放中' + (j.mode === 'merge' ? '（边合成边播）' : ''));
}

/* ---------------- 片库里的整段视频：直接 video.src 播放 ---------------- */
async function playCachedFileById(record){
  let seg = null;
  if(!record.remote){
    try{ seg = await offlineGet(record.id + '::seg::0'); }catch(e){ seg = null; }
  }

  let src = '';
  let isBlob = false;
  if(seg && seg.blob && seg.blob.size){
    src = URL.createObjectURL(seg.blob);
    isBlob = true;
  }else if(record.jobId){
    src = DL_API + '/file?id=' + encodeURIComponent(record.jobId);   // 服务器副本还在就边下边播
    if(!record.remote) console.warn('[链接直下] 本地分片缺失，临时改读服务器缓存');
  }else{
    return toast('缓存文件已丢失，请重新下载');
  }

  const video = document.getElementById('video');
  if(!video){ try{ URL.revokeObjectURL(src); }catch(e){} return; }

  // 统一由 OFFLINE._blobUrls 管理，切视频/关闭播放器时一起释放
  if(typeof releaseOfflineBlobs === 'function') releaseOfflineBlobs();
  if(isBlob) OFFLINE._blobUrls = [src];

  try{
    const detailEl = document.getElementById('view-detail');
    if(detailEl && !detailEl.classList.contains('active') && typeof showView === 'function') showView('view-detail');
    const offDlg = document.getElementById('offlineDialog');
    if(offDlg && offDlg.classList.contains('open')){
      const mask = document.getElementById('offlineMask');
      if(mask) mask.classList.remove('open');
      offDlg.classList.remove('open');
    }
    if(typeof state !== 'undefined'){
      state.current = {
        vod_name: record.movieName || '链接视频',
        vod_pic: record.pic || '',
        _offline: true
      };
      state.lines = [{
        name: '离线片库',
        episodes: [{ name: record.epName || '整段视频', url: 'offline://' + record.id }]
      }];
      state.lineIdx = 0;
      state.epIdx = 0;
      state.currentUrl = '';
      if(typeof renderLines === 'function') renderLines();
      if(typeof updateVideoTitle === 'function') updateVideoTitle();
      if(typeof updateFavBtn === 'function') updateFavBtn();
    }
    const dTitle = document.getElementById('dTitle');
    if(dTitle) dTitle.textContent = record.movieName || '链接视频';
    const dPoster = document.getElementById('dPoster');
    if(dPoster && record.pic) dPoster.src = record.pic;
    const dMeta = document.getElementById('dMeta');
    if(dMeta) dMeta.innerHTML = '<span style="color:var(--brand);font-size:13px">📥 正在播放离线片库' + (record.remote ? '（在线缓存）' : ' · 无需网络') + '</span>';
    const dDesc = document.getElementById('dDesc');
    if(dDesc) dDesc.textContent = record.remote
      ? '本机空间不足，这份视频暂时从本地服务读取，建议尽快重播或删除。'
      : '该视频已完整保存在本机，断网也能观看。';
  }catch(e){ console.warn('[链接直下 播放 UI]', e); }

  if(typeof hlsInstance !== 'undefined' && hlsInstance){
    try{ hlsInstance.destroy(); }catch(e){}
    hlsInstance = null;
  }
  video.removeAttribute('src');
  video.load();
  video.src = src;
  video.load();
  if(typeof showVideoLoading === 'function') showVideoLoading();
  video.addEventListener('loadeddata', function(){
    if(typeof hideVideoLoading === 'function') hideVideoLoading();
  }, { once: true });
  video.play().catch(() => {});
  toast(record.remote ? '▶ 正在播放（在线缓存）' : '▶ 正在播放本地视频');
}

/* ---------------- 钩子：取消、打开弹窗 ---------------- */
(function hookCancelCache(){
  const orig = window.cancelCurrentCache;
  if(typeof orig !== 'function') return;
  window.cancelCurrentCache = function(){
    if(LINK_DL.active && LINK_DL.active.id){
      const id = LINK_DL.active.id;
      LINK_DL.pollStop = null;
      LINK_DL.active = null;
      setCacheToast(true, '正在取消下载…', 0);
      fetch(DL_API + '/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id })
      }).catch(() => {}).then(() => {
        setCacheToast(false);
        dlSetBusy(false);
        dlTipSet('已取消本次下载', '');
        toast('已取消下载');
      });
      return;
    }
    return orig.apply(this, arguments);
  };
})();

(function hookOpenOfflineDialog(){
  const orig = window.openOfflineDialog;
  if(typeof orig !== 'function') return;
  window.openOfflineDialog = function(){
    const ret = orig.apply(this, arguments);
    setTimeout(dlHealthCheck, 80);
    return ret;
  };
})();

/* ---------------- 启动 ---------------- */
if(document.readyState === 'loading'){
  document.addEventListener('DOMContentLoaded', function(){ dlHealthCheck(); });
}else{
  dlHealthCheck();
}
console.log('[澪鸢] 链接直下（yt-dlp）模块已加载');
/* ================== 保存位置：应用片库 / 本机文件夹 ================== */
const DL_DEST_KEY = 'ly_dl_dest_dir_v1';

function dlHasNative(){
  try{ return !!(window.chrome && window.chrome.webview && window.chrome.webview.postMessage); }
  catch(e){ return false; }
}

function dlDestMode(){
  const el = document.querySelector('input[name="dlDestMode"]:checked');
  return el ? el.value : 'lib';
}

function dlDestGetDir(){
  try{ return localStorage.getItem(DL_DEST_KEY) || ''; }catch(e){ return ''; }
}

function dlDestSetDir(p){
  try{ localStorage.setItem(DL_DEST_KEY, p || ''); }catch(e){}
  dlDestRender();
}

function dlDestRender(){
  const box = document.getElementById('dlDestPath');
  const pick = document.getElementById('dlDestPick');
  const local = dlDestMode() === 'local';
  const dir = dlDestGetDir();
  if(box){
    box.textContent = local ? (dir || '还没选文件夹，点右边「选择…」') : '下载完成后自动存进片库';
    box.classList.toggle('on', local && !!dir);
    box.title = dir || '';
  }
  if(pick){
    pick.style.display = local ? '' : 'none';
  }
  if(!local) return;
  if(!dir){
    // 第一次切到「本机文件夹」：用系统下载目录下的 澪鸢 作为默认值
    fetch(DL_API + '/dirs', { cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        if(!dlDestGetDir() && d && d.downloads) dlDestSetDir(d.downloads + '\\澪鸢');
      })
      .catch(() => {});
  }
}

function dlDestChanged(){ dlDestRender(); }

function dlPickFolder(){
  if(dlHasNative()){
    window.chrome.webview.postMessage({ type: 'ly-pick-folder', current: dlDestGetDir() });
    return;
  }
  // 浏览器里没有系统目录选择框：让用户直接填/粘贴一个路径
  const cur = dlDestGetDir();
  const v = window.prompt('输入保存视频的文件夹路径（不存在会自动创建）', cur || 'D:\\视频\\澪鸢');
  if(v && v.trim()) dlDestSetDir(v.trim());
}

// 桌面版把用户选好的文件夹回传过来
function dlOnNativeMessage(data){
  if(!data || typeof data !== 'object') return;
  if(data.type === 'ly-folder' && data.path){
    dlDestSetDir(data.path);
    toast('📁 保存到：' + data.path);
  }
}

if(dlHasNative()){
  try{ window.chrome.webview.addEventListener('message', ev => dlOnNativeMessage(ev.data)); }catch(e){}
}
window.addEventListener('message', function(ev){ dlOnNativeMessage(ev.data); });

/* 下载完成后：导出到本机文件夹 */
async function dlExportToLocal(job, dir){
  const title = job.title || '链接视频';
  if(!dir) return dlAbort('没有指定保存文件夹');

  setCacheToast(true, '正在保存到本机文件夹…', 97);
  dlTipSet('「' + title.slice(0, 28) + '」下载完成，正在保存到 ' + dir + ' …', '');

  let out = null;
  try{
    const r = await fetch(DL_API + '/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: job.id, dir: dir })
    });
    const j = await r.json().catch(() => ({}));
    if(!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    out = j.path || dir;
  }catch(e){
    dlAbort('保存到本机失败：' + (e.message || '未知错误'));
    return;
  }

  dlTipSet('✅ 已保存到：' + out, 'ok');
  setCacheToast(true, '✅ 已保存到本机', 100);
  setTimeout(() => setCacheToast(false), 1800);
  toast('✅ 已保存：' + title.slice(0, 18));

  // 桌面版顺手把文件夹弹出来（找不到就只提示路径）
  if(dlHasNative()){
    try{ window.chrome.webview.postMessage({ type: 'ly-open-folder', path: dir }); }catch(e){}
  }
  // 成品已经落到用户磁盘，服务器那份临时文件删掉省空间
  fetch(DL_API + '/item?id=' + encodeURIComponent(job.id), { method: 'DELETE' }).catch(() => {});

  LINK_DL.active = null;
  LINK_DL.pollStop = null;
  dlSetBusy(false);
}

setTimeout(dlDestRender, 0);
