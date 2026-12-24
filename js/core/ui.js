/* 澪鸢 · 通用界面：提示、格式化、设置面板、导入导出、选择性清理 */
function toast(msg){
  if(!toastEl){ toastEl = document.createElement('div'); toastEl.className='toast'; document.body.appendChild(toastEl); }
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(()=>toastEl.classList.remove('show'), 2600);
}
function fmtTime(sec){
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec/3600), m = Math.floor(sec%3600/60), s = sec%60;
  const pad = n => String(n).padStart(2,'0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function fmtWhen(ts){
  if(!ts) return '';
  const d = new Date(ts), diff = Date.now() - ts;
  if(diff < 60000) return '刚刚';
  if(diff < 3600000) return Math.floor(diff/60000) + ' 分钟前';
  if(diff < 86400000) return Math.floor(diff/3600000) + ' 小时前';
  if(diff < 7*86400000) return Math.floor(diff/86400000) + ' 天前';
  const pad = n => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
}
function fmtFull(ts){
  if(!ts) return '';
  const d = new Date(ts), pad = n => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtSmartTime(ts){
  if(!ts) return '未知时间';
  const d = new Date(ts), now = new Date(), pad = n => String(n).padStart(2,'0');
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const sameDay = (a,b) => a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate();
  if(sameDay(d, now)) return '今天 ' + hm;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if(sameDay(d, y)) return '昨天 ' + hm;
  if(d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth()+1)}-${pad(d.getDate())} ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${hm}`;
}

function fmtHM(ts){
  if(!ts) return '';
  const d = new Date(ts), pad = n => String(n).padStart(2,'0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function dayKey(ts){
  const d = new Date(ts || 0), pad = n => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
}
function dayLabel(ts){
  if(!ts) return '更早';
  const d = new Date(ts), now = new Date(), pad = n => String(n).padStart(2,'0');
  const sameDay = (a,b) => a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate();
  if(sameDay(d, now)) return '今天';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if(sameDay(d, y)) return '昨天';
  if(d.getFullYear() === now.getFullYear()) return `${d.getMonth()+1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日`;
}
function groupByDay(list, getTs){
  const groups = new Map();
  list.forEach((item, i) => {
    const ts = getTs(item) || 0;
    const k = ts ? dayKey(ts) : 'unknown';
    if(!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ item, i, ts });
  });
  return groups;
}
function dateSepHTML(ts, count){
  return `<div class="date-sep"><span>${esc(dayLabel(ts))}</span><em>${count}</em></div>`;
}

function currentBgUrl(){
  const b = SETTINGS.bg || {};
  if(b.type !== 'image') return '';
  if(b.source === 'idb')  return _bgObjectUrl || '';
  if(b.source === 'data') return '';
  return String(b.value || '');
}

function applyBackground(){
  const b = SETTINGS.bg || { type:'preset', value:'default', dim:0.45 };
  const body = document.body;
  body.style.backgroundAttachment = 'fixed';
  body.style.backgroundSize = 'cover';
  body.style.backgroundPosition = 'center center';
  body.style.backgroundRepeat = 'no-repeat';

  const imgUrl = currentBgUrl();
  if(b.type === 'image' && imgUrl){
    const dim = Math.max(0, Math.min(0.9, b.dim ?? 0.45));
    body.style.backgroundImage =
      `linear-gradient(rgba(5,7,10,${dim}),rgba(5,7,10,${dim})), url("${String(imgUrl).replace(/"/g,'\\"')}")`;
    body.style.backgroundColor = '#05070a';
    return;
  }
  const p = BG_PRESETS.find(x => x.id === b.value) || BG_PRESETS[0];
  body.style.backgroundImage = p.css;
  body.style.backgroundColor = p.color;
}
function switchPanelTab(tab){
  document.querySelectorAll('.panel-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.panel-pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + tab));
  $('#panel').scrollTop = 0;
}
function applyDataMode(){
  const isWeb = SETTINGS.dataMode === 'web';
  const cmsPane = $('#pane-cms-sources');
  const webPane = $('#pane-web-sources');
  if(cmsPane) cmsPane.style.display = isWeb ? 'none' : 'block';
  if(webPane) webPane.style.display = isWeb ? 'block' : 'none';
  document.querySelectorAll('input[name=dataMode]').forEach(r => { r.checked = (r.value === SETTINGS.dataMode); });
}
function renderBgPresets(){
  const box = $('#bgPresets');
  if(!box) return;
  const cur = SETTINGS.bg.type === 'preset' ? SETTINGS.bg.value : '';
  box.innerHTML = BG_PRESETS.map(p => `
    <div class="bg-chip${cur === p.id ? ' on' : ''}" onclick="chooseBgPreset('${p.id}')">
      <span class="bg-chip-preview" style="background-color:${p.color};background-image:${p.css}"></span>
      <span>${p.name}</span>
    </div>`).join('');
}
function chooseBgPreset(id){
  SETTINGS.bg.type  = 'preset';
  SETTINGS.bg.value = id;
  SETTINGS.bg.source = '';
  saveSettings(); applyBackground(); renderBgPresets();
  const urlInput = $('#bgUrl'); if(urlInput) urlInput.value = '';
  toast('已应用背景：' + ((BG_PRESETS.find(p=>p.id===id)||{}).name || id));
}
function applyBgUrl(){
  const u = $('#bgUrl').value.trim();
  if(!u) return toast('请输入图片链接');
  if(!/^https?:\/\//i.test(u) && !u.startsWith('data:image')) return toast('请输入有效的图片链接');
  SETTINGS.bg.type   = 'image';
  SETTINGS.bg.source = 'url';
  SETTINGS.bg.value  = u;
  if(saveSettings()) { applyBackground(); renderBgPresets(); toast('背景已更新'); }
}
function resetBg(){
  SETTINGS.bg.type   = 'preset';
  SETTINGS.bg.value  = 'default';
  SETTINGS.bg.source = '';
  SETTINGS.bg.dim    = 0.45;
  saveSettings();
  idbDelBg();
  if(_bgObjectUrl){ try{ URL.revokeObjectURL(_bgObjectUrl); }catch(e){} _bgObjectUrl = ''; }
  applyBackground(); syncSettingsUI();
  toast('已恢复默认背景');
}
function applyAutoStart(){
  if(window.electronAPI && typeof window.electronAPI.setAutoLaunch === 'function'){
    try{ window.electronAPI.setAutoLaunch(!!SETTINGS.autoStart); }catch(e){}
  }
}
function applyCloseAction(){
  if(window.electronAPI && typeof window.electronAPI.setCloseAction === 'function'){
    try{ window.electronAPI.setCloseAction(SETTINGS.closeAction); }catch(e){}
  }
}
function syncSettingsUI(){
  const g = id => document.getElementById(id);
  if(!g('setAutoStart')) return;
  g('setAutoStart').checked = !!SETTINGS.autoStart;
  document.querySelectorAll('input[name=closeAction]').forEach(r => r.checked = (r.value === SETTINGS.closeAction));
  document.querySelectorAll('input[name=dataMode]').forEach(r => r.checked = (r.value === SETTINGS.dataMode));
  g('setSkipIntro').checked = !!SETTINGS.skipIntro;
  g('setIntroSec').value    = SETTINGS.introSec | 0;
  g('setSkipOutro').checked = !!SETTINGS.skipOutro;
  g('setOutroSec').value    = SETTINGS.outroSec | 0;
  g('setAutoNext').checked  = !!SETTINGS.autoNext;
  g('setMemory').checked    = !!SETTINGS.memoryPlay;
  const dim = Math.round((SETTINGS.bg.dim ?? 0.45) * 100);
  g('bgDim').value = dim;
  g('bgDimVal').textContent = dim + '%';
  const isUrlBg = SETTINGS.bg.type === 'image' && SETTINGS.bg.source === 'url';
  g('bgUrl').value = isUrlBg ? String(SETTINGS.bg.value || '') : '';
  renderBgPresets();
  applyDataMode();
}
function bindSettingsEvents(){
  const g = id => document.getElementById(id);
  document.querySelectorAll('input[name=dataMode]').forEach(r => {
    r.addEventListener('change', () => {
      if(!r.checked) return;
      SETTINGS.dataMode = r.value;
      saveSettings(); applyDataMode();
      if(r.value === 'web'){ renderWebSourceList(); toast('已切换到「App视频源」模式'); }
      else{ renderApiList(); toast('已切换到「苹果CMS接口」模式'); }
    });
  });
  g('setAutoStart').addEventListener('change', e => {
    SETTINGS.autoStart = e.target.checked; saveSettings(); applyAutoStart();
    toast(e.target.checked ? '已开启开机自启（桌面版生效）' : '已关闭开机自启');
  });
  document.querySelectorAll('input[name=closeAction]').forEach(r => {
    r.addEventListener('change', () => {
      if(!r.checked) return;
      SETTINGS.closeAction = r.value; saveSettings(); applyCloseAction();
      toast(r.value === 'tray' ? '关闭时：隐藏到托盘' : '关闭时：彻底退出');
    });
  });
  g('setSkipIntro').addEventListener('change', e => {
    SETTINGS.skipIntro = e.target.checked;
    if(e.target.checked && !(+g('setIntroSec').value > 0)){ g('setIntroSec').value = 90; SETTINGS.introSec = 90; }
    saveSettings(); toast(SETTINGS.skipIntro ? '已开启跳过片头' : '已关闭跳过片头');
  });
  g('setIntroSec').addEventListener('input', e => {
    SETTINGS.introSec = Math.max(0, Math.min(600, parseInt(e.target.value) || 0)); saveSettings();
  });
  g('setSkipOutro').addEventListener('change', e => {
    SETTINGS.skipOutro = e.target.checked;
    if(e.target.checked && !(+g('setOutroSec').value > 0)){ g('setOutroSec').value = 60; SETTINGS.outroSec = 60; }
    saveSettings(); toast(SETTINGS.skipOutro ? '已开启跳过片尾' : '已关闭跳过片尾');
  });
  g('setOutroSec').addEventListener('input', e => {
    SETTINGS.outroSec = Math.max(0, Math.min(600, parseInt(e.target.value) || 0)); saveSettings();
  });
  g('setAutoNext').addEventListener('change', e => {
    SETTINGS.autoNext = e.target.checked; saveSettings();
    toast(SETTINGS.autoNext ? '已开启自动连播' : '已关闭自动连播');
  });
  g('setMemory').addEventListener('change', e => {
    SETTINGS.memoryPlay = e.target.checked; saveSettings();
    toast(SETTINGS.memoryPlay ? '已开启记忆播放' : '已关闭记忆播放');
  });
  g('bgDim').addEventListener('input', e => {
    const v = parseInt(e.target.value) || 0;
    g('bgDimVal').textContent = v + '%';
    SETTINGS.bg.dim = v / 100;
    applyBackground();
  });
  g('bgDim').addEventListener('change', () => saveSettings());

  g('bgFile').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if(!f) return;
    const isImgType = /^image\//i.test(f.type || '');
    const isImgName = /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif)$/i.test(f.name || '');
    if(!isImgType && !isImgName){ toast('请选择图片文件'); return; }

    toast('正在处理图片…');
    const blob = await compressBgImage(f, 1920, 0.82);
    if(!blob) return toast('❌ 图片处理失败，请换一张试试');

    try{
      await idbPutBg(blob);
    }catch(err){
      console.warn('[澪鸢] 背景写入 IndexedDB 失败:', err);
      return toast('❌ 保存失败：' + (err.message || '本地存储不可用'));
    }

    if(_bgObjectUrl){ try{ URL.revokeObjectURL(_bgObjectUrl); }catch(e2){} }
    _bgObjectUrl = URL.createObjectURL(blob);

    SETTINGS.bg.type   = 'image';
    SETTINGS.bg.source = 'idb';
    SETTINGS.bg.value  = BG_KEY;
    saveSettings();
    applyBackground();
    renderBgPresets();
    const input = $('#bgUrl'); if(input) input.value = '';
    toast('✅ 本地背景已应用（' + Math.max(1, Math.round(blob.size / 1024)) + ' KB）');
  });
}

const PROGRESS_KEY = 'yingchao_progress_v1';
function progressKey(){ return PROGRESS_KEY + '::' + userId(); }
// 【优化】内存缓存进度表，避免每次读取都 JSON.parse 全量数据
let _progressCache = null;
let _progressCacheKey = '';
function progressMap(){
  const pk = progressKey();
  if(!_progressCache || _progressCacheKey !== pk){
    try{ _progressCache = JSON.parse(localStorage.getItem(pk) || '{}') || {}; }catch(e){ _progressCache = {}; }
    _progressCacheKey = pk;
  }
  return _progressCache;
}
function getProgress(url){ if(!url) return 0; const m = progressMap(); return (m[url] && m[url].t) || 0; }
function getProgressEntry(url){ if(!url) return null; return progressMap()[url] || null; }
function setProgress(url, t, d){
  if(!url) return;
  const m = progressMap();
  const finished = (d && t > d - 10);
  if(!SETTINGS.memoryPlay || !t || t < 5 || finished){ delete m[url]; }
  else{ m[url] = { t: Math.floor(t), d: Math.floor(d || 0), ts: Date.now() }; }
  const keys = Object.keys(m);
  if(keys.length > 400){
    keys.sort((a,b) => (m[a].ts || 0) - (m[b].ts || 0))
        .slice(0, keys.length - 400).forEach(k => delete m[k]);
  }
  try{ localStorage.setItem(progressKey(), JSON.stringify(m)); }catch(e){}
}
function saveCurrentProgress(){
  const v = $('#video');
  if(!v || !state.currentUrl) return;
  const d = v.duration;
  if(isFinite(d) && d > 0 && v.currentTime > 0) setProgress(state.currentUrl, v.currentTime, d);
}
function clearAllProgress(){
  try{ localStorage.removeItem(progressKey()); }catch(e){}
  _progressCache = null; _progressCacheKey = '';
  toast('已清除全部播放记录');
}

const CONFIG_APP_NAME = '澪鸢';
const CONFIG_FILE_VER = 1;
function exportConfig(){
  if(!APIS.length && !WEB_SOURCES.length){ toast('当前没有任何数据源可导出'); return; }
  const data = {
    app: CONFIG_APP_NAME, version: CONFIG_FILE_VER,
    exportedAt: new Date().toISOString(),
    summary: { apis: APIS.length, webSources: WEB_SOURCES.length },
    apis: APIS.map(a => ({ id:a.id, name:a.name, url:a.url, detail:a.detail||'', enabled:a.enabled!==false, type:a.type||'' })),
    webSources: WEB_SOURCES.map(s => ({ id:s.id, name:s.name, icon:s.icon||'🔍', url:s.url, enabled:s.enabled!==false }))
  };
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type:'application/json;charset=utf-8' });
  const url  = URL.createObjectURL(blob);
  const d = new Date();
  const pad = n => String(n).padStart(2,'0');
  const fname = `澪鸢数据源_${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.json`;
  const a = document.createElement('a');
  a.href = url; a.download = fname;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast(`已导出：${APIS.length} 个接口 / ${WEB_SOURCES.length} 个搜索源`);
}
function onImportFile(e){ const file = e.target.files && e.target.files[0]; if(file) importConfig(file); e.target.value = ''; }
function importConfig(file){
  if(!file) return;
  if(file.size > 2 * 1024 * 1024){ toast('文件过大（超过 2MB），可能不是有效的配置文件'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    try{ const data = JSON.parse(reader.result); applyImportedConfig(data); }
    catch(err){ console.error(err); toast('❌ 文件解析失败，请确认是有效的配置文件'); }
  };
  reader.onerror = () => toast('文件读取失败');
  reader.readAsText(file, 'utf-8');
}
function applyImportedConfig(data){
  if(!data || typeof data !== 'object'){ toast('❌ 文件格式不正确'); return; }
  const rawApis = Array.isArray(data.apis) ? data.apis : [];
  const rawWeb  = Array.isArray(data.webSources) ? data.webSources : (Array.isArray(data.web_sources) ? data.web_sources : []);
  const validApis = rawApis.filter(a => a && typeof a.url === 'string' && /^https?:\/\//i.test(a.url))
    .map(a => ({ id: typeof a.id==='string'?a.id:'', name:(a.name&&String(a.name).trim())||'未命名源', url:a.url.trim(),
      detail:(a.detail&&String(a.detail).trim())||'', enabled:a.enabled!==false, type:a.type||'' }));
  const validWeb = rawWeb.filter(s => s && typeof s.url === 'string' && s.url.includes('{kw}'))
    .map(s => ({ id: typeof s.id==='string'?s.id:'', name:(s.name&&String(s.name).trim())||'未命名搜索源',
      icon:(s.icon&&String(s.icon).trim())||'🔍', url:s.url.trim(), enabled:s.enabled!==false }));
  if(!validApis.length && !validWeb.length){ toast('❌ 文件里没有找到有效的数据源'); return; }
  const msg = '📦 发现配置文件：\n\n· 苹果CMS接口：'+validApis.length+' 个\n· App视频源：'+validWeb.length+' 个\n\n' +
              '将采用「合并」方式导入：\n· 保留现有全部数据源\n· 只把新数据源追加进来\n· 网址重复的项会自动跳过\n\n确定继续吗？';
  if(!confirm(msg)) return;
  const apiUrlSet = new Set(APIS.map(a => a.url));
  const apiIdSet  = new Set(APIS.map(a => a.id));
  let apiAdded = 0, apiSkipped = 0;
  validApis.forEach(a => {
    if(apiUrlSet.has(a.url)){ apiSkipped++; return; }
    let id = a.id && !apiIdSet.has(a.id) ? a.id : '';
    if(!id){ do { id = CUSTOM_PREFIX + Math.random().toString(36).slice(2, 9); } while(apiIdSet.has(id)); }
    apiIdSet.add(id);
    APIS.push({ id, name: a.name, url: a.url, detail: a.detail, enabled: a.enabled, type: a.type });
    apiUrlSet.add(a.url); apiAdded++;
  });
  const webUrlSet = new Set(WEB_SOURCES.map(s => s.url));
  const webIdSet  = new Set(WEB_SOURCES.map(s => s.id));
  let webAdded = 0, webSkipped = 0;
  validWeb.forEach(s => {
    if(webUrlSet.has(s.url)){ webSkipped++; return; }
    let id = s.id && !webIdSet.has(s.id) ? s.id : '';
    if(!id){ do { id = 'w_' + Math.random().toString(36).slice(2, 9); } while(webIdSet.has(id)); }
    webIdSet.add(id);
    WEB_SOURCES.push({ id, name: s.name, icon: s.icon, url: s.url, enabled: s.enabled });
    webUrlSet.add(s.url); webAdded++;
  });
  saveApis(); saveWebSources(); refreshDataSourceUI();
  const parts = [];
  if(apiAdded || apiSkipped) parts.push(`接口 +${apiAdded} 跳过 ${apiSkipped}`);
  if(webAdded || webSkipped) parts.push(`搜索源 +${webAdded} 跳过 ${webSkipped}`);
  if(!apiAdded && !webAdded && !apiSkipped && !webSkipped){ toast('文件内没有可导入的数据'); }
  else{ toast(`✅ 已合并：${parts.join(' / ')}`); }
}
function refreshDataSourceUI(){
  renderApiList(); updateApiCount(); renderWebSourceList(); updateWebCount();
  if(document.getElementById('clearDialog')?.classList.contains('open')){ renderClearLists(); updateClearSummary(); }
}

function openClearDialog(){
  clearSelectedIds.api.clear(); clearSelectedIds.web.clear();
  const p = document.getElementById('clrProgress'), c = document.getElementById('clrCookie');
  if(p) p.checked = false; if(c) c.checked = false;
  renderClearLists(); updateClearSummary();
  document.getElementById('clearMask').classList.add('open');
  document.getElementById('clearDialog').classList.add('open');
}
function closeClearDialog(e){
  if(e && e.target && !e.target.classList.contains('clear-mask')) return;
  const dlg = document.getElementById('clearDialog'), msk = document.getElementById('clearMask');
  if(dlg) dlg.classList.remove('open'); if(msk) msk.classList.remove('open');
}
function renderClearLists(){
  const apiBox = document.getElementById('clearApiList'), webBox = document.getElementById('clearWebList');
  if(!apiBox || !webBox) return;
  if(!APIS.length){
    apiBox.innerHTML = '<div class="clear-empty">暂无苹果CMS接口</div>';
    const cnt = document.getElementById('clearApiCount'); if(cnt) cnt.textContent = '0 个';
  }else{
    const cnt = document.getElementById('clearApiCount'); if(cnt) cnt.textContent = APIS.length + ' 个';
    apiBox.innerHTML = APIS.map((a) => {
      const isDefault = DEFAULT_APIS.some(d => d.id === a.id);
      const on = clearSelectedIds.api.has(a.id);
      return `<label class="clear-item">
        <input type="checkbox" data-type="api" data-id="${esc(a.id)}" ${on ? 'checked' : ''} onchange="onClearItemToggle(this)">
        <div class="clear-item-info">
          <div class="clear-item-name">${esc(a.name)}</div>
          <div class="clear-item-desc" title="${esc(a.url)}">${esc(a.url)}</div>
        </div>
        <span class="clear-item-tag${isDefault ? ' default' : ''}">${isDefault ? '默认' : '自定义'}</span>
      </label>`;
    }).join('');
  }
  if(!WEB_SOURCES.length){
    webBox.innerHTML = '<div class="clear-empty">暂无App视频源</div>';
    const cnt = document.getElementById('clearWebCount'); if(cnt) cnt.textContent = '0 个';
  }else{
    const cnt = document.getElementById('clearWebCount'); if(cnt) cnt.textContent = WEB_SOURCES.length + ' 个';
    webBox.innerHTML = WEB_SOURCES.map((s) => {
      const isDefault = DEFAULT_WEB_SOURCES.some(d => d.id === s.id);
      const on = clearSelectedIds.web.has(s.id);
      return `<label class="clear-item">
        <input type="checkbox" data-type="web" data-id="${esc(s.id)}" ${on ? 'checked' : ''} onchange="onClearItemToggle(this)">
        <div class="clear-item-info">
          <div class="clear-item-name">${s.icon || '🔍'} ${esc(s.name)}</div>
          <div class="clear-item-desc" title="${esc(s.url)}">${esc(s.url)}</div>
        </div>
        <span class="clear-item-tag${isDefault ? ' default' : ''}">${isDefault ? '默认' : '自定义'}</span>
      </label>`;
    }).join('');
  }
}
function onClearItemToggle(cb){
  const type = cb.dataset.type, id = cb.dataset.id;
  if(!type || !id) return;
  const set = clearSelectedIds[type]; if(!set) return;
  if(cb.checked) set.add(id); else set.delete(id);
  updateClearSummary();
}
function clearSelectGroup(type, on){
  const set = clearSelectedIds[type]; if(!set) return;
  set.clear();
  if(on){ if(type === 'api') APIS.forEach(a => set.add(a.id)); else WEB_SOURCES.forEach(s => set.add(s.id)); }
  document.querySelectorAll(`#clearDialog input[data-type="${type}"]`).forEach(cb => { cb.checked = on; });
  updateClearSummary();
}
function updateClearSummary(){
  const p = document.getElementById('clrProgress')?.checked;
  const c = document.getElementById('clrCookie')?.checked;
  const apiN = clearSelectedIds.api.size, webN = clearSelectedIds.web.size;
  const total = (p?1:0) + (c?1:0) + apiN + webN;
  const btn = document.getElementById('clearExecBtn'); if(btn) btn.disabled = total === 0;
  const parts = [];
  if(p) parts.push('观看记录'); if(c) parts.push('Cookie');
  if(apiN) parts.push(`CMS接口 ${apiN} 个`); if(webN) parts.push(`App视频源 ${webN} 个`);
  const sum = document.getElementById('clearSummary');
  if(sum) sum.innerHTML = total === 0 ? '未选择任何内容' : `已选 <b>${total}</b> 项：${parts.join(' · ')}`;
}
function executeSelectiveClear(){
  const p = document.getElementById('clrProgress')?.checked;
  const c = document.getElementById('clrCookie')?.checked;
  const apiIds = [...clearSelectedIds.api], webIds = [...clearSelectedIds.web];
  const total = (p?1:0) + (c?1:0) + apiIds.length + webIds.length;
  if(total === 0){ toast('请至少选择一项要清理的数据'); return; }
  const parts = [];
  if(p) parts.push('全部观看记录'); if(c) parts.push('本站 Cookie');
  if(apiIds.length) parts.push(`${apiIds.length} 个苹果CMS接口`);
  if(webIds.length) parts.push(`${webIds.length} 个App视频源`);
  const ok = confirm('确定要清除以下数据吗？\n\n· ' + parts.join('\n· ') + '\n\n此操作不可恢复！');
  if(!ok) return;
  if(p){ try{ localStorage.removeItem(progressKey()); }catch(e){} mutateBucket(b => { b.history = []; b.clearedHistoryAt = Date.now(); b.removedHis = []; }); }
  if(c) clearCookies();
  if(apiIds.length){
    const delSet = new Set(apiIds);
    APIS = APIS.filter(a => !delSet.has(a.id)); saveApis();
    if(editingApiIdx > -1 && !APIS[editingApiIdx]) cancelApiEdit();
    renderApiList(); updateApiCount();
  }
  if(webIds.length){
    const delSet = new Set(webIds);
    WEB_SOURCES = WEB_SOURCES.filter(s => !delSet.has(s.id)); saveWebSources();
    if(editingWebIdx > -1 && !WEB_SOURCES[editingWebIdx]) cancelWebEdit();
    renderWebSourceList(); updateWebCount();
  }
  clearSelectedIds.api.clear(); clearSelectedIds.web.clear();
  closeClearDialog();
  toast(`已清理 ${parts.length} 项数据`);
}
function clearCookies(){
  try{
    const list = String(document.cookie || '').split(';');
    const paths = ['/', location.pathname];
    list.forEach(c => {
      const name = c.split('=')[0].trim();
      if(!name) return;
      paths.forEach(p => { document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=' + p; });
    });
  }catch(e){}
}
function clearAllUserData(){
  const customApiCount = APIS.filter(a => String(a.id).startsWith(CUSTOM_PREFIX)).length;
  const customWebCount = WEB_SOURCES.filter(s => !DEFAULT_WEB_SOURCES.some(d => d.id === s.id)).length;
  const ok = confirm(
    '确定要清除以下本地数据吗？\n\n· 全部观看记录\n· 你自定义添加的 ' + customApiCount + ' 个 API 接口\n' +
    '· 你自定义添加的 ' + customWebCount + ' 个App视频源\n· 本站写入的 Cookie\n\n' +
    '数据源会还原为内置默认列表与默认勾选状态。\n此操作不可恢复！'
  );
  if(!ok) return;
  try{ localStorage.removeItem(progressKey()); }catch(e){}
  APIS = JSON.parse(JSON.stringify(DEFAULT_APIS)); saveApis();
  try{ localStorage.removeItem(WEB_LS_KEY); }catch(e){}
  WEB_SOURCES = JSON.parse(JSON.stringify(DEFAULT_WEB_SOURCES)); saveWebSources();
  clearCookies();
  stopVideo(); cancelApiEdit(); cancelWebEdit();
  renderApiList(); updateApiCount(); renderWebSourceList(); updateWebCount();
  toast('已清除观看记录、自定义接口、自定义搜索源与 Cookie');
}

/* =========================================================
 * 顶部导航栏高度 → CSS 变量 --top-h
 * 导航栏是固定悬浮的（不占布局高度），main 用 --top-h 让出位置，
 * 所以这里必须实时量：手机竖屏/横屏、浏览器缩放、字体变化都会改变高度。
 * ========================================================= */
(function(){
  function syncTopHeight(){
    var el = document.querySelector('header.top');
    if(!el) return;
    var h = Math.round(el.getBoundingClientRect().height);
    if(h > 0) document.documentElement.style.setProperty('--top-h', h + 'px');
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncTopHeight);
  else syncTopHeight();
  window.addEventListener('resize', syncTopHeight);
  window.addEventListener('orientationchange', function(){ setTimeout(syncTopHeight, 250); });
  if(typeof ResizeObserver !== 'undefined'){
    var el = document.querySelector('header.top');
    if(el) new ResizeObserver(syncTopHeight).observe(el);
  }
  window.syncTopHeight = syncTopHeight;   // 供其它模块（打开/关闭面板后）手动调用
})();