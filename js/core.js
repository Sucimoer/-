/* =========================================================
 *  ★ 全局错误捕获
 * =======================================================*/
window.addEventListener('error', function(e){
  try{
    var bar = document.getElementById('globalErrBar');
    var msg = document.getElementById('globalErrMsg');
    if(bar && msg){
      msg.textContent = (e.message || '未知错误') + ' @ ' + (e.filename || '').split('/').pop() + ':' + (e.lineno || '?');
      bar.classList.add('show');
    }
  }catch(_){}
  console.error('[澪鸢] 全局错误:', e.message, e.filename, e.lineno);
});
window.addEventListener('unhandledrejection', function(e){
  try{
    var bar = document.getElementById('globalErrBar');
    var msg = document.getElementById('globalErrMsg');
    if(bar && msg){
      var r = e.reason || {};
      msg.textContent = 'Promise 未捕获：' + (r.message || r.toString() || '未知');
      bar.classList.add('show');
    }
  }catch(_){}
  console.error('[澪鸢] 未处理的 Promise 拒绝:', e.reason);
});

/* =========================================================
 *  ★ 账号输入归一化
 * =======================================================*/
function normalizeAccountInput(s){
  let v = String(s == null ? '' : s);
  try{ v = v.normalize('NFKC'); }catch(e){}
  return v.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '').trim();
}

function cyrb53(str, seed){
  seed = seed || 0;
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for(let i = 0; i < str.length; i++){
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

function usernameToEmail(username){
  username = normalizeAccountInput(username);
  if(/^[a-zA-Z0-9_]{2,20}$/.test(username)){
    return username.toLowerCase() + '@lingyuan.app';
  }
  return 'u' + cyrb53(username) + '@lingyuan.app';
}

/* =========================================================
 *  Supabase 初始化
 * =======================================================*/
const SUPABASE_URL = 'https://rltrkvovbjfdajhwmtsf.supabase.co';
const SUPABASE_KEY = 'sb_publishable_q0vFymf8Zs7YU3xSkmPwCA_Ju9jwNHJ';

let sb = null;
let supabaseReady = false;

function makeFallbackSb(){
  return {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      getUser:    async () => ({ data: { user: null } }),
      signUp:            async () => ({ data: { user: null }, error: { message: '云端功能未加载' } }),
      signInWithPassword: async () => ({ data: { user: null }, error: { message: '云端功能未加载' } }),
      signOut:           async () => ({}),
      updateUser:        async () => ({ error: { message: '云端功能未加载' } })
    },
    rpc: async () => ({ data: null, error: { message: '云端功能未加载' } }),
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      insert: async () => ({ error: null }),
      update: () => ({ eq: () => ({ select: async () => ({ data: [], error: null }) }) })
    })
  };
}

function initSupabaseClient(){
  if(supabaseReady) return;
  try{
    if(typeof supabase === 'undefined'){
      if(!sb) sb = makeFallbackSb();
      return;
    }
    const customFetch = (url, options) => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      return fetch(url, { ...options, signal: controller.signal })
        .finally(() => clearTimeout(timeoutId));
    };
    sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { fetch: customFetch }
    });
    supabaseReady = true;
  }catch(err){
    console.error('[澪鸢] Supabase 初始化失败:', err);
    if(!sb) sb = makeFallbackSb();
  }
}

async function pingSupabase(timeoutMs){
  if(!supabaseReady) return false;
  timeoutMs = timeoutMs || 6000;
  try{
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(SUPABASE_URL + '/auth/v1/health', {
      method : 'GET',
      signal : controller.signal,
      headers: { apikey: SUPABASE_KEY }
    });
    clearTimeout(timer);
    return res.status > 0;
  }catch(e){
    return false;
  }
}

const LOCAL_ACC_KEY     = 'lingyuan_local_accounts_v1';
const LOCAL_SESSION_KEY = 'lingyuan_local_session_v1';
const LOCAL_DATA_PREFIX = 'lingyuan_local_data_v1::';
const LOCAL_MODE_PREF   = 'lingyuan_auth_mode_v1';

let AUTH_MODE = 'cloud';

function isLocalMode(){ return AUTH_MODE === 'local'; }
function loadAuthModePref(){
  try{ return localStorage.getItem(LOCAL_MODE_PREF) || ''; }catch(e){ return ''; }
}
function setAuthMode(m){
  AUTH_MODE = (m === 'local') ? 'local' : 'cloud';
  try{ localStorage.setItem(LOCAL_MODE_PREF, AUTH_MODE); }catch(e){}
  updateAuthModeUI();
}
function updateAuthModeUI(){
  const note = document.getElementById('authNote');
  const btn  = document.getElementById('authModeBtn');
  if(note){
    note.innerHTML = isLocalMode()
      ? '📴 <b style="color:#ffb700">本地账户模式</b>：数据只存这台设备，不需要网络；换设备或清缓存会丢失。'
      : '🔒 <b>云端账户模式</b>：数据存在 Supabase，可跨设备登录同一个账号。';
  }
  if(btn){
    btn.textContent = isLocalMode()
      ? '☁️ 切换为云端账户（需网络 / VPN）'
      : '📴 切换为本地账户（无需网络）';
  }
}
function toggleAuthMode(){
  if(isLocalMode()){
    setAuthMode('cloud');
    toast('已切换为云端账户模式（需要能访问 Supabase）');
    if(!supabaseReady) initSupabaseClient();
  }else{
    setAuthMode('local');
    toast('已切换为本地账户模式（数据仅存本机）');
  }
  if(currentUser) toast('提示：请先退出当前账号再切换模式');
}

function loadLocalAccounts(){
  try{
    const o = JSON.parse(localStorage.getItem(LOCAL_ACC_KEY) || '{}');
    return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
  }catch(e){ return {}; }
}
function saveLocalAccounts(o){
  try{ localStorage.setItem(LOCAL_ACC_KEY, JSON.stringify(o)); return true; }
  catch(e){ return false; }
}
function localAccKey(name){ return String(name || '').trim().toLowerCase(); }
function localDataKey(name){ return LOCAL_DATA_PREFIX + localAccKey(name); }

function loadLocalData(name){
  try{
    const d = JSON.parse(localStorage.getItem(localDataKey(name)) || 'null');
    if(d && typeof d === 'object'){
      return {
        favorites: Array.isArray(d.favorites) ? d.favorites : [],
        history:   Array.isArray(d.history)   ? d.history   : [],
        searches:  normalizeSearches(d.searches),
        avatar:    typeof d.avatar === 'string' ? d.avatar : ''
      };
    }
  }catch(e){}
  return { favorites: [], history: [], searches: [], avatar: '' };
}
function saveLocalData(name, d){
  try{ localStorage.setItem(localDataKey(name), JSON.stringify(d)); return true; }
  catch(e){ return false; }
}
function getLocalSessionName(){
  try{ return localStorage.getItem(LOCAL_SESSION_KEY) || ''; }catch(e){ return ''; }
}
function setLocalSessionName(n){
  try{
    n ? localStorage.setItem(LOCAL_SESSION_KEY, n)
      : localStorage.removeItem(LOCAL_SESSION_KEY);
  }catch(e){}
}

function bytesToHex(buf){
  try{ return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join(''); }
  catch(e){ return ''; }
}
function randomSalt(){
  try{
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);
    return bytesToHex(a);
  }catch(e){
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
}
async function hashLocalPassword(password, salt){
  const enc = new TextEncoder();
  if(window.crypto && crypto.subtle){
    try{
      const key = await crypto.subtle.importKey(
        'raw', enc.encode(password), { name:'PBKDF2' }, false, ['deriveBits']
      );
      const bits = await crypto.subtle.deriveBits(
        { name:'PBKDF2', salt: enc.encode('lingyuan::' + salt), iterations: 60000, hash:'SHA-256' },
        key, 256
      );
      return 'p1_' + bytesToHex(bits);
    }catch(e){}
    try{
      let buf = enc.encode('lingyuan::' + salt + '::' + password);
      for(let i = 0; i < 3000; i++) buf = await crypto.subtle.digest('SHA-256', buf);
      return 's1_' + bytesToHex(buf);
    }catch(e){}
  }
  let h = 'lingyuan::' + salt + '::' + password;
  for(let i = 0; i < 300; i++) h = cyrb53(h + '::' + i, i);
  return 'c1_' + h;
}

function makeLocalUser(acc){
  return {
    id: 'local:' + localAccKey(acc.username),
    email: localAccKey(acc.username) + '@local',
    user_metadata: { nickname: acc.username, avatar: acc.avatar || '🙂' },
    __local: true
  };
}
async function localSignUp(username, password, avatar){
  const accs = loadLocalAccounts();
  const k = localAccKey(username);
  if(accs[k]) return { ok:false, msg:'本机已存在同名账户' };
  const salt = randomSalt();
  const hash = await hashLocalPassword(password, salt);
  accs[k] = {
    username: String(username).trim(),
    salt, hash,
    avatar: avatar || '🙂',
    recoveryHash: '',
    createdAt: Date.now()
  };
  if(!saveLocalAccounts(accs)) return { ok:false, msg:'本地存储失败（可能空间不足或处于无痕模式）' };
  saveLocalData(username, { favorites: [], history: [], searches: [], avatar: avatar || '🙂' });
  setLocalSessionName(k);
  return { ok:true };
}
async function localSignIn(username, password){
  const accs = loadLocalAccounts();
  const acc = accs[localAccKey(username)];
  if(!acc) return { ok:false, msg:'本机没有这个账户' };
  const hash = await hashLocalPassword(password, acc.salt);
  if(hash !== acc.hash) return { ok:false, msg:'密码不正确' };
  setLocalSessionName(localAccKey(username));
  return { ok:true };
}

function genLocalRecoveryCode(){
  if(!currentUser || !currentUser.__local) return;
  const name = userName();
  const accs = loadLocalAccounts();
  const k = localAccKey(name);
  const acc = accs[k];
  if(!acc) return;
  const code = genRecoveryCode();
  acc.recoveryHash = hashRecoveryCode(code);
  saveLocalAccounts(accs);
  showRecoveryCodeDialog(code);
  toast('✅ 恢复码已生成（仅保存在本机）');
}
async function submitRecoverLocal(){
  const username = normalizeAccountInput($('#rcvUser').value);
  const code     = normalizeAccountInput($('#rcvCode').value);
  const pass     = normalizeAccountInput($('#rcvPass').value);
  const pass2    = normalizeAccountInput($('#rcvPass2').value);

  if(username.length < 2) return toast('请输入用户名');
  if(code.replace(/[^A-Za-z0-9]/g, '').length < 12) return toast('恢复码格式不正确');
  if(pass.length < 4) return toast('新密码至少 4 位');
  if(pass !== pass2) return toast('两次输入的新密码不一致');

  const accs = loadLocalAccounts();
  const acc = accs[localAccKey(username)];
  if(!acc || !acc.recoveryHash) return toast('找不到该账户，或从未生成过恢复码');
  if(acc.recoveryHash !== hashRecoveryCode(code)) return toast('恢复码不正确');

  acc.salt = randomSalt();
  acc.hash = await hashLocalPassword(pass, acc.salt);
  saveLocalAccounts(accs);

  toast('✅ 密码已重置，请用新密码登录');
  authMode = 'login';
  applyAuthMode();
  $('#authUser').value = username;
  $('#authPass').value = '';
  ['#rcvUser','#rcvCode','#rcvPass','#rcvPass2'].forEach(s => { const el = $(s); if(el) el.value = ''; });
}
async function submitAuthLocal(){
  const username = normalizeAccountInput($('#authUser').value);
  const pass     = normalizeAccountInput($('#authPass').value);
  const pass2    = normalizeAccountInput($('#authPass2').value);
  const isReg    = authMode === 'register';

  if(username.length < 2 || username.length > 20) return toast('用户名需 2-20 个字符');
  if(/[\/\\<>"'\s]/.test(username)) return toast('用户名不能包含特殊字符或空格');
  if(isReg){
    if(pass.length < 4) return toast('密码至少 4 位');
    if(pass !== pass2) return toast('两次输入的密码不一致');
  }

  const btn = $('#authSubmit');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = isReg ? '注册中…' : '登录中…';

  try{
    const r = isReg
      ? await localSignUp(username, pass, authAvatar)
      : await localSignIn(username, pass);
    if(!r.ok){ toast(r.msg || '操作失败'); return; }

    const acc = loadLocalAccounts()[localAccKey(username)];
    currentUser = makeLocalUser(acc);
    await loadUserData();
    closeAuth();
    updateUserBtn();
    if($('#view-profile')?.classList.contains('active')) renderProfile();

    if(isReg){
      toast('🎉 本地账户已创建：' + username);
      setTimeout(() => genLocalRecoveryCode(), 500);
    }else{
      toast('欢迎回来，' + username);
    }
  }catch(e){
    console.error('[澪鸢] 本地登录失败:', e);
    toast('操作失败：' + (e.message || '未知错误'));
  }finally{
    btn.disabled = false;
    btn.textContent = isReg ? '注册并登录' : '登录';
  }
}

function requireSupabase(){
  if(isLocalMode()) return true;
  if(!supabaseReady){
    toast('云端功能未加载，请检查网络后刷新页面');
    return false;
  }
  return true;
}

const LS_KEY           = 'yingchao_apis_v3';
const CUSTOM_PREFIX    = 'custom_';
const DEFAULT_API_PATH = 'api.php/provide/vod/';

const DEFAULT_APIS = [
  { id:'dyttzy', name:'电影天堂', url:'https://caiji.dyttzyapi.com/api.php/provide/vod/', enabled:true, detail:'' },
  { id:'ruyi',   name:'如意资源', url:'https://cj.rycjapi.com/api.php/provide/vod/',      enabled:true, detail:'' },
  { id:'bfzy',   name:'暴风资源', url:'https://bfzyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'tyyszy', name:'天翼影视', url:'https://tyyszy.com/api.php/provide/vod/',          enabled:true, detail:'' },
  { id:'ffzy',   name:'非凡资源', url:'https://cj.ffzyapi.com/api.php/provide/vod/',      enabled:true, detail:'' },
  { id:'heimuer',name:'黑木耳',   url:'https://json.heimuer.xyz/api.php/provide/vod/',    enabled:true, detail:'' },
  { id:'zy360',  name:'360资源',  url:'https://360zy.com/api.php/provide/vod/',           enabled:true, detail:'' },
  { id:'wolong', name:'卧龙资源', url:'https://wolongzy.net/api.php/provide/vod/',        enabled:true, detail:'' },
  { id:'jisu',   name:'极速资源', url:'https://jszyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'dbzy',   name:'豆瓣资源', url:'https://dbzyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'mozhua', name:'魔爪资源', url:'https://mozhuazy.com/api.php/provide/vod/',        enabled:true, detail:'' },
  { id:'mdzy',   name:'魔都资源', url:'https://mdzyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'zuid',   name:'最大资源', url:'https://zuidazy.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'yinghua',name:'樱花资源', url:'https://yhzyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'baidu',  name:'百度资源', url:'https://baiduvipapi.com/api.php/provide/vod/',     enabled:true, detail:'' },
  { id:'wujin',  name:'无尽资源', url:'https://api.wujinapi.me/api.php/provide/vod/',     enabled:true, detail:'' },
  { id:'wwzy',   name:'旺旺资源', url:'https://wwzyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'ikun',   name:'爱坤资源', url:'https://ikunzyapi.com/api.php/provide/vod/',       enabled:true, detail:'' },
  { id:'lzi',    name:'量子资源', url:'https://cj.lziapi.com/api.php/provide/vod/',       enabled:true, detail:'' },
  { id:'subo',   name:'速播资源', url:'https://subo.xyz/api.php/provide/vod/',            enabled:true, detail:'' },
  { id:'uku',    name:'U酷资源',  url:'https://api.ukuapi.com/api.php/provide/vod/',      enabled:true, detail:'' },
  { id:'animegarden', name:'Anime Garden', url:'https://api.animes.garden/resources', enabled:false, detail:'', type:'animegarden' }
];

let APIS = loadApis();

function loadApis(){
  try{
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if(Array.isArray(raw) && raw.length){
      let list = raw.map(a => ({
        id:      a.id || CUSTOM_PREFIX + Math.random().toString(36).slice(2, 9),
        name:    a.name || '未命名源',
        url:     a.url  || '',
        detail:  a.detail || '',
        enabled: a.enabled !== false,
        type:    a.type || ''
      })).filter(a => a.url);
      if(!list.some(a => a.id === 'animegarden')){
        const ag = DEFAULT_APIS.find(a => a.id === 'animegarden');
        if(ag) list.push({ ...ag });
        try{ localStorage.setItem(LS_KEY, JSON.stringify(list)); }catch(e){}
      }
      return list;
    }
  }catch(e){}
  return JSON.parse(JSON.stringify(DEFAULT_APIS));
}
function saveApis(){ try{ localStorage.setItem(LS_KEY, JSON.stringify(APIS)); }catch(e){} }

function normalizeApiUrl(raw){
  if(!raw) return '';
  let u = String(raw).trim();
  if(!/^https?:\/\//i.test(u)) u = 'https://' + u;
  u = u.split('#')[0].split('?')[0];
  u = u.replace(/\/+$/, '');
  try{
    const parsed = new URL(u);
    if(!/api\.php|provide|vod/i.test(parsed.pathname)){
      u = u + '/' + DEFAULT_API_PATH;
    }else{
      u = u + '/';
    }
  }catch(e){
    u = u + '/' + DEFAULT_API_PATH;
  }
  return u;
}

/* =========================================================
 *  ★ 搜索结果缓存（10 分钟 TTL，重复搜索秒开）
 * =======================================================*/
const SEARCH_CACHE_KEY = 'lingyuan_search_cache_v1';
const SEARCH_CACHE_TTL = 10 * 60 * 1000;
const SEARCH_CACHE_MAX_KEYS = 40;
const SEARCH_CACHE_MAX_BYTES = 200 * 1024; // 单条缓存上限，防 localStorage 撑爆

function searchCacheGet(cacheId){
  try{
    const raw = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}');
    const hit = raw[cacheId];
    if(hit && Array.isArray(hit.items) && Date.now() - hit.ts < SEARCH_CACHE_TTL) return hit.items;
    if(hit) delete raw[cacheId];
  }catch(e){}
  return null;
}
function searchCacheSet(cacheId, items){
  if(!Array.isArray(items) || !items.length) return;
  try{
    const json = JSON.stringify(items);
    if(json.length > SEARCH_CACHE_MAX_BYTES) return; // 太大不缓存
    const raw = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}');
    raw[cacheId] = { ts: Date.now(), items };
    const keys = Object.keys(raw);
    if(keys.length > SEARCH_CACHE_MAX_KEYS){
      keys.sort((a,b) => (raw[a].ts || 0) - (raw[b].ts || 0));
      keys.slice(0, keys.length - SEARCH_CACHE_MAX_KEYS).forEach(k => delete raw[k]);
    }
    localStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(raw));
  }catch(e){}
}
function searchCacheClear(){
  try{ localStorage.removeItem(SEARCH_CACHE_KEY); }catch(e){}
}

function parseApiResponse(text){
  if(!text) return {};
  let s = String(text).trim().replace(/^\uFEFF/, '');
  const m = s.match(/^[a-zA-Z_$][\w$]*\s*\(\s*([\s\S]*?)\s*\)\s*;?\s*$/);
  if(m) s = m[1];
  try{ return JSON.parse(s); }
  catch(e){
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if(a >= 0 && b > a){
      try{ return JSON.parse(s.slice(a, b + 1)); }catch(e2){}
    }
    throw e;
  }
}

const WEB_LS_KEY = 'yingchao_web_sources_v1';
const DEFAULT_WEB_SOURCES = [
  { id:'w_baidu',    name:'百度',     icon:'🔍', url:'https://www.baidu.com/s?wd={kw}',                                enabled:true  },
  { id:'w_bing',     name:'必应',     icon:'🌐', url:'https://www.bing.com/search?q={kw}+在线观看',                    enabled:true  },
  { id:'w_iqiyi',    name:'爱奇艺',   icon:'🟩', url:'https://so.iqiyi.com/so/q_{kw}',                                 enabled:false },
  { id:'w_qq',       name:'腾讯视频', icon:'🟦', url:'https://v.qq.com/x/search/?q={kw}',                              enabled:false },
  { id:'w_youku',    name:'优酷',     icon:'🟧', url:'https://so.youku.com/search_video/q_{kw}',                       enabled:false },
  { id:'w_mgtv',     name:'芒果TV',   icon:'🟨', url:'https://so.mgtv.com/so?k={kw}',                                  enabled:false },
  { id:'w_bilibili', name:'哔哩哔哩', icon:'📺', url:'https://search.bilibili.com/all?keyword={kw}',                   enabled:false },
  { id:'w_douban',   name:'豆瓣',     icon:'🎬', url:'https://search.douban.com/movie/subject_search?search_text={kw}', enabled:false },
  { id:'w_olevod',   name:'欧乐影院', icon:'🎥', url:'https://www.olevod.com/index.php/vod/search.html?wd={kw}',       enabled:false },
  { id:'w_libvio',   name:'Libvio',   icon:'🎞️', url:'https://www.libvio.pro/search/-------------.html?wd={kw}',       enabled:false }
];
let WEB_SOURCES = loadWebSources();
function loadWebSources(){
  try{
    const raw = JSON.parse(localStorage.getItem(WEB_LS_KEY) || 'null');
    if(Array.isArray(raw) && raw.length) return raw;
  }catch(e){}
  return JSON.parse(JSON.stringify(DEFAULT_WEB_SOURCES));
}
function saveWebSources(){ try{ localStorage.setItem(WEB_LS_KEY, JSON.stringify(WEB_SOURCES)); }catch(e){} }

const SETTINGS_KEY = 'yingchao_settings_v1';
const DEFAULT_SETTINGS = {
  dataMode    : 'cms',
  bg          : { type:'preset', value:'default', dim:0.45, source:'' },
  autoStart   : false,
  closeAction : 'tray',
  skipIntro   : false,
  introSec    : 0,
  skipOutro   : false,
  outroSec    : 0,
  autoNext    : true,
  memoryPlay  : true
};
let SETTINGS = loadSettings();
function loadSettings(){
  let s = {};
  try{ s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; }catch(e){}
  const out = Object.assign({}, DEFAULT_SETTINGS, s);
  out.bg = Object.assign({}, DEFAULT_SETTINGS.bg, s.bg || {});
  if(!out.bg.source){
    if(out.bg.type === 'image'){
      out.bg.source = (typeof out.bg.value === 'string' && /^data:image\//i.test(out.bg.value))
        ? 'data' : 'url';
    }else{
      out.bg.source = '';
    }
  }
  if(out.dataMode !== 'web') out.dataMode = 'cms';
  return out;
}
function saveSettings(){
  try{ localStorage.setItem(SETTINGS_KEY, JSON.stringify(SETTINGS)); return true; }
  catch(e){
    console.warn('[澪鸢] 设置保存失败:', e);
    toast('设置保存失败：本地存储空间不足');
    return false;
  }
}
const BG_PRESETS = [
  { id:'default', name:'澪鸢绿', color:'#0a0c10', css:'radial-gradient(1200px 500px at 50% -180px,rgba(0,210,106,.10),transparent 65%)' },
  { id:'ocean',   name:'深海蓝', color:'#070b14', css:'radial-gradient(1200px 520px at 50% -180px,rgba(0,176,255,.18),transparent 65%)' },
  { id:'violet',  name:'紫夜',   color:'#0b0813', css:'radial-gradient(1200px 520px at 50% -180px,rgba(155,89,255,.18),transparent 65%)' },
  { id:'sunset',  name:'暖阳',   color:'#120c07', css:'radial-gradient(1200px 520px at 50% -180px,rgba(255,138,0,.16),transparent 65%)' },
  { id:'rose',    name:'玫瑰',   color:'#130910', css:'radial-gradient(1200px 520px at 50% -180px,rgba(255,64,129,.16),transparent 65%)' },
  { id:'pure',    name:'纯黑',   color:'#000000', css:'none' }
];

const BG_DB_NAME = 'lingyuan_bg_v1';
const BG_STORE   = 'images';
const BG_KEY     = 'customBg';
let _bgObjectUrl = '';

function idbOpenBg(){
  return new Promise((resolve, reject) => {
    if(!window.indexedDB) return reject(new Error('当前环境不支持 IndexedDB'));
    let req;
    try{ req = indexedDB.open(BG_DB_NAME, 1); }
    catch(e){ return reject(e); }
    req.onupgradeneeded = () => {
      const db = req.result;
      if(!db.objectStoreNames.contains(BG_STORE)) db.createObjectStore(BG_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error || new Error('IndexedDB 打开失败'));
  });
}
async function idbPutBg(blob){
  const db = await idbOpenBg();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BG_STORE, 'readwrite');
    tx.objectStore(BG_STORE).put(blob, BG_KEY);
    tx.oncomplete = () => { try{ db.close(); }catch(e){} resolve(true); };
    tx.onerror    = () => { try{ db.close(); }catch(e){} reject(tx.error || new Error('写入失败')); };
    tx.onabort    = () => { try{ db.close(); }catch(e){} reject(tx.error || new Error('写入被中断')); };
  });
}
async function idbGetBg(){
  const db = await idbOpenBg();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BG_STORE, 'readonly');
    const rq = tx.objectStore(BG_STORE).get(BG_KEY);
    rq.onsuccess = () => { try{ db.close(); }catch(e){} resolve(rq.result || null); };
    rq.onerror   = () => { try{ db.close(); }catch(e){} reject(rq.error || new Error('读取失败')); };
  });
}
async function idbDelBg(){
  try{
    const db = await idbOpenBg();
    await new Promise((resolve) => {
      const tx = db.transaction(BG_STORE, 'readwrite');
      tx.objectStore(BG_STORE).delete(BG_KEY);
      tx.oncomplete = () => { try{ db.close(); }catch(e){} resolve(); };
      tx.onerror = tx.onabort = () => { try{ db.close(); }catch(e){} resolve(); };
    });
  }catch(e){}
}
function dataUrlToBlob(dataUrl){
  try{
    const arr  = String(dataUrl).split(',');
    const mime = (arr[0].match(/:(.*?);/) || [,'image/jpeg'])[1];
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8 = new Uint8Array(n);
    while(n--) u8[n] = bstr.charCodeAt(n);
    return new Blob([u8], { type: mime });
  }catch(e){ return null; }
}
function compressBgImage(file, maxSide, quality){
  maxSide = maxSide || 1920;
  quality = quality || 0.82;
  return new Promise(resolve => {
    let done = false;
    const finish = (b) => { if(done) return; done = true; resolve(b || null); };

    const draw = (src, sw, sh) => {
      try{
        if(!sw || !sh) return finish(null);
        const scale = Math.min(1, maxSide / Math.max(sw, sh));
        const w = Math.max(1, Math.round(sw * scale));
        const h = Math.max(1, Math.round(sh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        if(!ctx) return finish(null);
        ctx.fillStyle = '#05070a';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(src, 0, 0, sw, sh, 0, 0, w, h);
        if(canvas.toBlob){
          canvas.toBlob(blob => {
            canvas.width = canvas.height = 0;
            finish(blob);
          }, 'image/jpeg', quality);
        }else{
          finish(dataUrlToBlob(canvas.toDataURL('image/jpeg', quality)));
        }
      }catch(e){
        console.warn('[澪鸢] 背景压缩失败:', e);
        finish(null);
      }
    };

    if(typeof createImageBitmap === 'function'){
      try{
        createImageBitmap(file).then(bmp => {
          draw(bmp, bmp.width, bmp.height);
          if(bmp.close) try{ bmp.close(); }catch(e){}
        }).catch(() => viaObjectUrl());
        return;
      }catch(e){}
    }
    viaObjectUrl();

    function viaObjectUrl(){
      let url = '';
      try{ url = URL.createObjectURL(file); }catch(e){ return viaReader(); }
      const img = new Image();
      img.onload = () => {
        draw(img, img.naturalWidth, img.naturalHeight);
        try{ URL.revokeObjectURL(url); }catch(e){}
      };
      img.onerror = () => {
        try{ URL.revokeObjectURL(url); }catch(e){}
        viaReader();
      };
      img.src = url;
    }
    function viaReader(){
      try{
        const fr = new FileReader();
        fr.onload = () => {
          const img = new Image();
          img.onload = () => draw(img, img.naturalWidth, img.naturalHeight);
          img.onerror = () => finish(null);
          img.src = fr.result;
        };
        fr.onerror = () => finish(null);
        fr.readAsDataURL(file);
      }catch(e){ finish(null); }
    }
  });
}
async function initCustomBg(){
  const b = SETTINGS.bg || {};
  if(b.type !== 'image') return;

  if(typeof b.value === 'string' && /^data:image\//i.test(b.value)){
    try{
      const blob = dataUrlToBlob(b.value);
      if(blob && blob.size > 0){
        await idbPutBg(blob);
        if(_bgObjectUrl){ try{ URL.revokeObjectURL(_bgObjectUrl); }catch(e){} }
        _bgObjectUrl = URL.createObjectURL(blob);
        SETTINGS.bg.type   = 'image';
        SETTINGS.bg.source = 'idb';
        SETTINGS.bg.value  = BG_KEY;
      }else{
        SETTINGS.bg.type   = 'preset';
        SETTINGS.bg.value  = 'default';
        SETTINGS.bg.source = '';
      }
    }catch(e){
      console.warn('[澪鸢] 背景迁移失败:', e);
      SETTINGS.bg.type   = 'preset';
      SETTINGS.bg.value  = 'default';
      SETTINGS.bg.source = '';
    }
    saveSettings();
    applyBackground();
    renderBgPresets();
    syncSettingsUI();
    return;
  }

  if(b.source === 'idb'){
    try{
      const blob = await idbGetBg();
      if(blob && blob.size){
        if(_bgObjectUrl){ try{ URL.revokeObjectURL(_bgObjectUrl); }catch(e){} }
        _bgObjectUrl = URL.createObjectURL(blob);
      }else{
        SETTINGS.bg.type   = 'preset';
        SETTINGS.bg.value  = 'default';
        SETTINGS.bg.source = '';
        saveSettings();
      }
    }catch(e){
      console.warn('[澪鸢] 读取本地背景失败:', e);
    }
    applyBackground();
    renderBgPresets();
    syncSettingsUI();
  }
}

const RECOVER_SQL = `-- ================================================
--  澪鸢 · 找回密码功能配置脚本
--  在 Supabase 控制台 → SQL Editor 中执行一次
-- ================================================

create extension if not exists pgcrypto;

create table if not exists public.password_recovery (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  username      text,
  recovery_hash text not null,
  created_at    timestamptz default now()
);
alter table public.password_recovery enable row level security;
revoke all on public.password_recovery from anon, authenticated;

create or replace function public.save_recovery_code(p_code_hash text)
returns boolean
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_uid  uuid := auth.uid();
  v_name text;
begin
  if v_uid is null then raise exception '未登录'; end if;
  if p_code_hash is null or length(p_code_hash) < 4 then
    raise exception '恢复码无效';
  end if;

  select coalesce(raw_user_meta_data->>'nickname', split_part(email, '@', 1))
    into v_name
    from auth.users
   where id = v_uid;

  insert into public.password_recovery(user_id, username, recovery_hash, created_at)
  values (v_uid, v_name, p_code_hash, now())
  on conflict (user_id) do update
     set username      = excluded.username,
         recovery_hash = excluded.recovery_hash,
         created_at    = now();
  return true;
end;
$$;

create or replace function public.reset_password_with_code(
  p_username     text,
  p_code_hash    text,
  p_new_password text
)
returns boolean
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare v_uid uuid;
begin
  if p_new_password is null or length(p_new_password) < 4 then
    raise exception '新密码至少 4 位';
  end if;

  select pr.user_id into v_uid
    from public.password_recovery pr
   where lower(trim(pr.username)) = lower(trim(p_username))
     and pr.recovery_hash = p_code_hash
   limit 1;

  if v_uid is null then return false; end if;

  update auth.users
     set encrypted_password = crypt(p_new_password, gen_salt('bf')),
         updated_at         = now()
   where id = v_uid;

  return true;
end;
$$;

grant execute on function public.save_recovery_code(text) to authenticated;
grant execute on function public.reset_password_with_code(text, text, text) to anon, authenticated;
`;

let currentUser = null;
let userBucket = { favorites: [], history: [], searches: [], avatar: '' };

const AVATARS = ['🙂','😎','🐱','🐼','🦊','🐧','🍀','⭐','🎬','🎮','🚀','🌸'];
let authMode = 'login';
let authAvatar = AVATARS[0];
let avatarPickTemp = AVATARS[0];
let uploadedAvatar = '';
let currentRecoveryCode = '';

function userId(){ return currentUser ? currentUser.id : '__guest__'; }
function userName(){
  if(!currentUser) return '';
  return currentUser.user_metadata?.nickname
      || (currentUser.email || '').split('@')[0]
      || '用户';
}
function userAvatar(){
  if(userBucket && userBucket.avatar) return userBucket.avatar;
  const metaAv = (currentUser && currentUser.user_metadata && currentUser.user_metadata.avatar) || '';
  if(metaAv) return metaAv;
  return '🙂';
}

const _avatarBlobCache = new Map();
function base64ToBlobUrl(dataUrl){
  if(!dataUrl || !dataUrl.startsWith('data:')) return dataUrl;
  if(_avatarBlobCache.has(dataUrl)) return _avatarBlobCache.get(dataUrl);
  try{
    const arr  = dataUrl.split(',');
    const mime = arr[0].match(/:(.*?);/)[1];
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while(n--) u8arr[n] = bstr.charCodeAt(n);
    const blob = new Blob([u8arr], { type: mime });
    const url  = URL.createObjectURL(blob);
    if(_avatarBlobCache.size > 20){
      const firstKey = _avatarBlobCache.keys().next().value;
      try{ URL.revokeObjectURL(_avatarBlobCache.get(firstKey)); }catch(e){}
      _avatarBlobCache.delete(firstKey);
    }
    _avatarBlobCache.set(dataUrl, url);
    return url;
  }catch(e){
    console.warn('base64 转 blob 失败:', e);
    return dataUrl;
  }
}

function avatarInner(av){
  if(!av) return '🙂';
  const s = String(av);
  if(s.startsWith('data:')){
    return `<img src="${esc(base64ToBlobUrl(s))}" alt="">`;
  }
  if(/^https?:\/\//i.test(s)){
    return `<img src="${esc(s)}" alt="">`;
  }
  return esc(s);
}

function mutateBucket(fn){
  try{ fn(userBucket); }catch(e){ console.warn(e); }
  saveUserData();
}

async function saveUserData(){
  if(!currentUser) return;

  if(isLocalMode() || currentUser.__local){
    saveLocalData(userName(), {
      favorites: userBucket.favorites,
      history:   userBucket.history,
      searches:  userBucket.searches,
      avatar:    userBucket.avatar || ''
    });
    return;
  }

  if(!supabaseReady) return;
  const payload = {
    favorites: userBucket.favorites,
    history:   userBucket.history,
    searches:  userBucket.searches,
    avatar:    userBucket.avatar || '',
    updated_at: new Date().toISOString()
  };
  try{
    const { data, error } = await sb.from('user_data')
      .update(payload).eq('user_id', currentUser.id).select('user_id');
    if(error){ console.warn('云端同步失败:', error); return; }
    if(!data || !data.length){
      const { error: insErr } = await sb.from('user_data')
        .insert(Object.assign({ user_id: currentUser.id }, payload));
      if(insErr) console.warn('云端初始化失败:', insErr);
    }
  }catch(e){ console.warn('云端同步异常:', e); }
}

async function loadUserData(){
  if(!currentUser) return;
  const metaAv = (currentUser.user_metadata && currentUser.user_metadata.avatar) || '';

  if(isLocalMode() || currentUser.__local){
    const d = loadLocalData(userName());
    userBucket = {
      favorites: d.favorites,
      history:   d.history,
      searches:  normalizeSearches(d.searches),
      avatar:    d.avatar || metaAv
    };
    return;
  }

  if(!supabaseReady){
    userBucket = { favorites: [], history: [], searches: [], avatar: metaAv };
    return;
  }
  try{
    const { data, error } = await sb.from('user_data')
      .select('*').eq('user_id', currentUser.id).maybeSingle();

    if(error){
      console.warn('读取用户数据失败:', error);
      userBucket = { favorites: [], history: [], searches: [], avatar: metaAv };
      return;
    }
    if(data){
      userBucket = {
        favorites: Array.isArray(data.favorites) ? data.favorites : [],
        history:   Array.isArray(data.history)   ? data.history   : [],
        searches:  normalizeSearches(data.searches),
        avatar:    (typeof data.avatar === 'string' && data.avatar) ? data.avatar : metaAv
      };
      if(!data.avatar && metaAv){
        try{
          await sb.from('user_data')
            .update({ avatar: metaAv, updated_at: new Date().toISOString() })
            .eq('user_id', currentUser.id);
        }catch(e){}
      }
    }else{
      const { error: insErr } = await sb.from('user_data').insert({
        user_id: currentUser.id,
        favorites: [], history: [], searches: [], avatar: metaAv
      });
      if(insErr) console.warn('初始化用户数据失败:', insErr);
      userBucket = { favorites: [], history: [], searches: [], avatar: metaAv };
    }
  }catch(e){
    console.warn('loadUserData 异常:', e);
    userBucket = { favorites: [], history: [], searches: [], avatar: metaAv };
  }
}

async function restoreSession(){
  const localName = getLocalSessionName();
  if(localName){
    const acc = loadLocalAccounts()[localName];
    if(acc){
      currentUser = makeLocalUser(acc);
      await loadUserData();
      updateUserBtn();
      return;
    }
    setLocalSessionName('');
  }

  if(isLocalMode()){
    currentUser = null;
    userBucket = { favorites: [], history: [], searches: [], avatar: '' };
    updateUserBtn();
    return;
  }
  if(!supabaseReady){
    console.warn('[澪鸢] Supabase 客户端未就绪，稍后自动重试恢复会话');
    updateUserBtn();
    return;
  }
  try{
    const { data: { session } } = await sb.auth.getSession();
    if(session && session.user){
      currentUser = session.user;
      try{
        const { data: u } = await sb.auth.getUser();
        if(u && u.user) currentUser = u.user;
      }catch(e){}
      await loadUserData();
    }else{
      currentUser = null;
      userBucket = { favorites: [], history: [], searches: [], avatar: '' };
    }
  }catch(e){
    console.warn('恢复会话失败:', e);
    currentUser = null;
    userBucket = { favorites: [], history: [], searches: [], avatar: '' };
  }
  updateUserBtn();
}

function updateUserBtn(){
  const btn = document.getElementById('userBtn');
  if(!btn) return;
  btn.innerHTML = currentUser ? avatarInner(userAvatar()) : '👤';
  btn.title = currentUser ? userName() : '个人中心';
}

function normalizeSearchEntry(x){
  if(typeof x === 'string') return { kw: x, at: 0 };
  if(x && typeof x === 'object' && x.kw) return { kw: String(x.kw), at: Number(x.at) || 0 };
  return null;
}
function normalizeSearches(arr){
  if(!Array.isArray(arr)) return [];
  const seen = new Set(), out = [];
  arr.forEach(x => {
    const e = normalizeSearchEntry(x);
    if(!e || !e.kw || seen.has(e.kw)) return;
    seen.add(e.kw);
    out.push(e);
  });
  return out.slice(0, 200);
}
function getSearches(){ return normalizeSearches(userBucket.searches); }
function addSearch(kw){
  kw = String(kw || '').trim();
  if(!kw) return;
  mutateBucket(b => {
    const list = normalizeSearches(b.searches).filter(x => x.kw !== kw);
    list.unshift({ kw, at: Date.now() });
    if(list.length > 200) list.length = 200;
    b.searches = list;
  });
}
function removeSearchAt(i){
  mutateBucket(b => {
    const list = normalizeSearches(b.searches);
    list.splice(i, 1);
    b.searches = list;
  });
  renderSearchDrop();
  if($('#view-profile')?.classList.contains('active')) renderProfile();
}
function clearSearches(){
  mutateBucket(b => { b.searches = []; });
  hideSearchDrop();
  if($('#view-profile')?.classList.contains('active')) renderProfile();
  toast('已清空搜索记录');
}

function movieKey(m){
  return String(((m && m.vod_name) || '') + '|' + ((m && m.vod_year) || '')).toLowerCase();
}
function getFavorites(){ return userBucket.favorites; }
function isFavorite(key){ return getFavorites().some(f => f.key === key); }
function favEntryFrom(m){
  return {
    key:        movieKey(m),
    name:       m.vod_name || '未知影片',
    pic:        m.vod_pic || '',
    year:       m.vod_year || '',
    type:       (m.type_name || m.vod_class || '').split(',')[0] || '',
    score:      m.vod_score || '',
    remarks:    m.vod_remarks || '',
    content:    String(m.vod_content || m.vod_blurb || '').replace(/<[^>]+>/g,'').slice(0, 400),
    sourceId:   m._sourceId || '',
    sourceName: m._source || '',
    playFrom:   m.vod_play_from || '',
    playUrl:    m.vod_play_url || '',
    magnet:     m._magnet || '',
    addedAt:    Date.now()
  };
}
function addFavorite(m){
  const e = favEntryFrom(m);
  if(!e.key || !e.name) return;
  mutateBucket(b => {
    b.favorites = b.favorites.filter(f => f.key !== e.key);
    b.favorites.unshift(e);
    if(b.favorites.length > 300) b.favorites.length = 300;
  });
}
function removeFavorite(key){
  mutateBucket(b => { b.favorites = b.favorites.filter(f => f.key !== key); });
}
function toggleCurrentFavorite(){
  const m = state.current;
  if(!m) return;
  const key = movieKey(m);
  if(isFavorite(key)){
    removeFavorite(key);
    toast('已取消收藏');
  }else{
    addFavorite(m);
    toast('⭐ 已加入收藏');
  }
  updateFavBtn();
}
function updateFavBtn(){
  const btn = document.getElementById('favBtn');
  if(!btn) return;
  if(!state.current || state.current._offline){ btn.style.display = 'none'; return; }
  btn.style.display = 'inline-flex';
  const on = isFavorite(movieKey(state.current));
  btn.innerHTML = on ? '★ 已收藏' : '☆ 收藏';
  btn.classList.toggle('faved', on);
}

function getHistory(){ return userBucket.history; }
function recordHistory(){
  const m = state.current;
  if(!m) return;
  const line = state.lines[state.lineIdx];
  const ep = line && line.episodes[state.epIdx];
  if(!ep) return;
  const key = movieKey(m);
  const entry = {
    key, name: m.vod_name || '未知影片', pic: m.vod_pic || '',
    year: m.vod_year || '', type: (m.type_name || '').split(',')[0] || '',
    score: m.vod_score || '', remarks: m.vod_remarks || '',
    content: String(m.vod_content || '').replace(/<[^>]+>/g,'').slice(0, 400),
    sourceId: m._sourceId || '', sourceName: m._source || '',
    playFrom: m.vod_play_from || '', playUrl: m.vod_play_url || '',
    magnet: m._magnet || '',
    lineIdx: state.lineIdx, epIdx: state.epIdx,
    epName: ep.name || '', url: ep.url || '', updatedAt: Date.now()
  };
  mutateBucket(b => {
    b.history = b.history.filter(h => h.key !== key);
    b.history.unshift(entry);
    if(b.history.length > 300) b.history.length = 300;
  });
}
function removeHistoryAt(i){
  mutateBucket(b => { b.history.splice(i, 1); });
  renderProfileBody();
  toast('已移除该记录');
}
function clearHistory(){
  if(!confirm('确定清空全部观看历史吗？')) return;
  mutateBucket(b => { b.history = []; });
  renderProfile();
  toast('已清空观看历史');
}
function entryToMovie(e){
  const movie = {
    vod_name:      e.name, vod_pic: e.pic, vod_year: e.year,
    type_name:     e.type, vod_score: e.score, vod_remarks: e.remarks,
    vod_content:   e.content, vod_play_from: e.playFrom, vod_play_url: e.playUrl,
    _source:       e.sourceName, _sourceId: e.sourceId,
    _allSources:   e.sourceName ? [e.sourceName] : []
  };
  if(e.magnet) movie._magnet = e.magnet;
  return movie;
}

function genRecoveryCode(){
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = () => {
    let s = '';
    for(let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  };
  return 'LY-' + seg() + '-' + seg() + '-' + seg();
}
function hashRecoveryCode(code){
  const clean = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return 'rc_' + cyrb53('lingyuan::' + clean);
}
function isRpcMissing(msg){
  return /function|does not exist|schema cache|Could not find/i.test(String(msg || ''));
}

async function saveRecoveryCodeToCloud(code){
  if(!currentUser) return { ok:false, msg:'未登录' };
  if(!supabaseReady) return { ok:false, msg:'云端未连接' };
  try{
    const { error } = await sb.rpc('save_recovery_code', { p_code_hash: hashRecoveryCode(code) });
    if(error){
      if(isRpcMissing(error.message)) return { ok:false, msg:'云端未开启找回功能', needSql:true };
      return { ok:false, msg: error.message || '保存失败' };
    }
    return { ok:true };
  }catch(e){
    return { ok:false, msg: e.message || '网络错误' };
  }
}

function showRecoveryCodeDialog(code){
  currentRecoveryCode = code || '';
  const el = document.getElementById('rcvCodeText');
  if(el) el.textContent = currentRecoveryCode || '—';
  document.getElementById('rcvCodeMask')?.classList.add('open');
  document.getElementById('rcvCodeDialog')?.classList.add('open');
}
function closeRecoveryCodeDialog(e){
  if(e && e.target && !e.target.classList.contains('clear-mask')) return;
  document.getElementById('rcvCodeMask')?.classList.remove('open');
  document.getElementById('rcvCodeDialog')?.classList.remove('open');
}
function copyRecoveryCode(){
  if(!currentRecoveryCode) return;
  navigator.clipboard.writeText(currentRecoveryCode)
    .then(() => toast('✅ 恢复码已复制'))
    .catch(() => prompt('手动复制恢复码：', currentRecoveryCode));
}

async function generateRecoveryCode(){
  if(!currentUser) return toast('请先登录');
  if(isLocalMode() || currentUser.__local){ return genLocalRecoveryCode(); }
  if(!requireSupabase()) return;
  if(!confirm('生成新的恢复码？\n\n旧的恢复码会立即失效，请务必保存新的。')) return;
  const code = genRecoveryCode();
  const r = await saveRecoveryCodeToCloud(code);
  if(!r.ok){
    if(r.needSql){ toast('云端未开启找回功能'); showRecoverSqlDialog(); }
    else toast('生成失败：' + r.msg);
    return;
  }
  showRecoveryCodeDialog(code);
  toast('✅ 恢复码已生成，请妥善保存');
}

function showRecoverSqlDialog(){
  const box = document.getElementById('sqlBox');
  if(box) box.textContent = RECOVER_SQL;
  document.getElementById('sqlMask')?.classList.add('open');
  document.getElementById('sqlDialog')?.classList.add('open');
}
function closeSqlDialog(e){
  if(e && e.target && !e.target.classList.contains('clear-mask')) return;
  document.getElementById('sqlMask')?.classList.remove('open');
  document.getElementById('sqlDialog')?.classList.remove('open');
}
function copyRecoverSql(){
  navigator.clipboard.writeText(RECOVER_SQL)
    .then(() => toast('✅ SQL 脚本已复制'))
    .catch(() => prompt('手动复制 SQL：', RECOVER_SQL));
}

function openRecover(){
  authMode = 'recover';
  applyAuthMode();
  setTimeout(() => { const el = $('#rcvUser'); if(el) el.focus(); }, 120);
}
function closeRecover(){
  authMode = 'login';
  applyAuthMode();
}

async function submitRecover(){
  if(isLocalMode()) return submitRecoverLocal();
  if(!requireSupabase()) return;
  const username = normalizeAccountInput($('#rcvUser').value);
  const code     = normalizeAccountInput($('#rcvCode').value);
  const pass     = normalizeAccountInput($('#rcvPass').value);
  const pass2    = normalizeAccountInput($('#rcvPass2').value);

  if(username.length < 2) return toast('请输入用户名');
  if(code.replace(/[^A-Za-z0-9]/g, '').length < 12) return toast('恢复码格式不正确');
  if(pass.length < 4) return toast('新密码至少 4 位');
  if(pass !== pass2) return toast('两次输入的新密码不一致');

  const btn = $('#rcvSubmit');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '重置中…';

  try{
    const { data, error } = await sb.rpc('reset_password_with_code', {
      p_username:     username,
      p_code_hash:    hashRecoveryCode(code),
      p_new_password: pass
    });
    if(error){
      if(isRpcMissing(error.message)){
        toast('云端未开启找回功能，请先执行配置脚本');
        showRecoverSqlDialog();
      }else{
        toast(error.message || '重置失败');
      }
      return;
    }
    if(data === true){
      toast('✅ 密码已重置，请用新密码登录');
      $('#rcvUser').value = '';
      $('#rcvCode').value = '';
      $('#rcvPass').value = '';
      $('#rcvPass2').value = '';
      authMode = 'login';
      applyAuthMode();
      $('#authUser').value = username;
      $('#authPass').value = '';
      setTimeout(() => $('#authPass').focus(), 150);
    }else{
      toast('用户名或恢复码不正确');
    }
  }catch(e){
    console.error('[澪鸢] 重置密码失败:', e);
    toast('重置失败：' + (e.message || '网络错误'));
  }finally{
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function submitAuth(){
  if(isLocalMode()) return submitAuthLocal();
  if(!requireSupabase()) return;

  const username = normalizeAccountInput($('#authUser').value);
  const pass     = normalizeAccountInput($('#authPass').value);
  const pass2    = normalizeAccountInput($('#authPass2').value);

  if(username.length < 2 || username.length > 20) return toast('用户名需 2-20 个字符');
  if(/[\/\\<>"'\s]/.test(username)) return toast('用户名不能包含特殊字符或空格');

  const email = usernameToEmail(username);
  const btn = $('#authSubmit');
  const isReg = authMode === 'register';
  btn.disabled = true;
  btn.textContent = isReg ? '注册中…' : '登录中…';

  try{
    if(isReg){
      if(pass.length < 4) return toast('密码至少 4 位');
      if(pass !== pass2) return toast('两次输入的密码不一致');

      const { data, error } = await sb.auth.signUp({
        email, password: pass,
        options: { data: { nickname: username, avatar: authAvatar } }
      });
      if(error) return toast(error.message || '注册失败');
      if(!data.user) return toast('注册成功，但需要邮箱确认；请联系管理员关闭邮箱验证');

      currentUser = data.user;
      const { data: sData, error: sErr } = await sb.auth.signInWithPassword({ email, password: pass });
      if(!sErr && sData?.user) currentUser = sData.user;

      await loadUserData();
      if(authAvatar && (!userBucket.avatar)) await saveAvatarToCloud(authAvatar);

      closeAuth();
      updateUserBtn();
      if($('#view-profile').classList.contains('active')) renderProfile();
      toast('🎉 注册成功，欢迎 ' + username);

      try{
        const rcode = genRecoveryCode();
        const rr = await saveRecoveryCodeToCloud(rcode);
        if(rr.ok){
          setTimeout(() => showRecoveryCodeDialog(rcode), 400);
        }else if(rr.needSql){
          setTimeout(() => { toast('提示：云端未开启找回功能，可在个人中心查看配置'); }, 800);
        }
      }catch(e){ console.warn(e); }

    }else{
      const { data, error } = await sb.auth.signInWithPassword({ email, password: pass });
      if(error){
        if(/invalid/i.test(error.message || '')){
          return toast('用户名或密码错误（请确认没输成全角字符）');
        }
        return toast(error.message || '登录失败');
      }
      currentUser = data.user;
      try{
        const { data: u } = await sb.auth.getUser();
        if(u && u.user) currentUser = u.user;
      }catch(e){}
      await loadUserData();
      closeAuth();
      updateUserBtn();
      if($('#view-profile').classList.contains('active')) renderProfile();
      toast('欢迎回来，' + userName());
    }
    }catch(err){
    console.error('[澪鸢] 注册/登录失败:', err);
    const errMsg = (err.message || '').toLowerCase();
    if (errMsg.includes('fetch') || err.name === 'AbortError' || errMsg.includes('network')) {
      toast('❌ 网络连接失败：国内网络可能无法直连 Supabase。可以点下方「切换为本地账户」离线使用。');
    } else {
      toast('操作失败：' + (err.message || '未知错误'));
    }
  }finally{
    btn.disabled = false;
    btn.textContent = isReg ? '注册并登录' : '登录';
  }
}

async function doLogout(){
  if(!confirm('确定退出当前账户吗？')) return;
  if(isLocalMode() || (currentUser && currentUser.__local)){
    setLocalSessionName('');
  }else{
    try{ await sb.auth.signOut(); }catch(e){}
  }
  currentUser = null;
  userBucket = { favorites: [], history: [], searches: [], avatar: '' };
  updateUserBtn();
  renderProfile();
  toast('已退出登录');
}

function renderProfileAvatarPicker(){
  const box = document.getElementById('profileAvatarPicker');
  if(!box) return;
  let html = '';
  if(uploadedAvatar){
    html += `<span class="${avatarPickTemp === uploadedAvatar ? 'on' : ''}" onclick="pickProfileAvatar('__UPLOADED__')" title="已上传的图片"><img src="${esc(base64ToBlobUrl(uploadedAvatar))}" alt=""></span>`;
  }
  AVATARS.forEach(a => {
    html += `<span class="${a === avatarPickTemp ? 'on' : ''}" onclick="pickProfileAvatar('${a}')">${a}</span>`;
  });
  html += `<span class="av-upload" onclick="triggerAvatarUpload()" title="上传本地图片">＋</span>`;
  box.innerHTML = html;
}

function triggerAvatarUpload(){
  const inp = document.getElementById('avatarFileInput');
  if(inp) inp.click();
}

function onAvatarFileSelected(file){
  if(!file) return;
  const isImgType = /^image\//i.test(file.type || '');
  const isImgName = /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif)$/i.test(file.name || '');
  if(!isImgType && !isImgName){ toast('请选择图片文件'); return; }
  if(file.size > 20 * 1024 * 1024){ toast('图片不要超过 20MB，请压缩后重试'); return; }

  toast('正在处理图片…');

  compressImageToAvatar(file, async (dataUrl) => {
    if(!dataUrl){ toast('❌ 图片处理失败，请换一张试试'); return; }
    uploadedAvatar = dataUrl;

    if(document.getElementById('avatarDialog')?.classList.contains('open') && currentUser){
      avatarPickTemp = dataUrl;
      renderProfileAvatarPicker();
      await saveAvatarToCloud(dataUrl);
    }else if(document.getElementById('authDialog')?.classList.contains('open')){
      authAvatar = dataUrl;
      renderAvatarPicker();
      toast('图片已就绪，点击下方按钮完成注册');
    }else{
      toast('图片已就绪');
    }
  });
}

function compressImageToAvatar(file, callback){
  const SIZE = 128;
  let called = false;
  const finish = (dataUrl) => {
    if(called) return;
    called = true;
    try{ callback(dataUrl || ''); }catch(e){}
  };

  const renderFrom = (src) => {
    try{
      const w = src.width || src.naturalWidth || 0;
      const h = src.height || src.naturalHeight || 0;
      if(!w || !h || w < 2 || h < 2){ finish(''); return; }
      const canvas = document.createElement('canvas');
      canvas.width = SIZE; canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      if(!ctx){ finish(''); return; }
      ctx.fillStyle = '#0a0c10';
      ctx.fillRect(0, 0, SIZE, SIZE);
      const side = Math.min(w, h);
      const sx = (w - side) / 2;
      const sy = (h - side) / 2;
      ctx.drawImage(src, sx, sy, side, side, 0, 0, SIZE, SIZE);
      finish(canvas.toDataURL('image/jpeg', 0.78));
    }catch(e){
      console.warn('canvas 绘制失败:', e);
      finish('');
    }
  };

  if(typeof createImageBitmap === 'function'){
    try{
      createImageBitmap(file)
        .then(bmp => {
          renderFrom(bmp);
          if(bmp.close) try{ bmp.close(); }catch(e){}
        })
        .catch(() => tryBlobUrl());
      return;
    }catch(e){}
  }
  tryBlobUrl();

  function tryBlobUrl(){
    let url = '';
    try{ url = URL.createObjectURL(file); }catch(e){ return tryFileReader(); }
    const img = new Image();
    img.onload = () => {
      renderFrom(img);
      try{ URL.revokeObjectURL(url); }catch(e){}
    };
    img.onerror = () => {
      try{ URL.revokeObjectURL(url); }catch(e){}
      tryFileReader();
    };
    img.src = url;
  }

  function tryFileReader(){
    try{
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload  = () => renderFrom(img);
        img.onerror = () => finish('');
        img.src = reader.result;
      };
      reader.onerror = () => finish('');
      reader.readAsDataURL(file);
    }catch(e){ finish(''); }
  }
}

function openAvatarDialog(){
  if(!currentUser) return toast('请先登录');
  if(!isLocalMode() && !requireSupabase()) return;
  const cur = userAvatar();
  if(cur && (cur.startsWith('data:') || /^https?:\/\//i.test(cur))){
    uploadedAvatar = cur;
  }
  avatarPickTemp = cur || AVATARS[0];
  renderProfileAvatarPicker();
  document.getElementById('avatarMask').classList.add('open');
  document.getElementById('avatarDialog').classList.add('open');
}
function closeAvatarDialog(e){
  if(e && e.target && !e.target.classList.contains('clear-mask')) return;
  document.getElementById('avatarMask').classList.remove('open');
  document.getElementById('avatarDialog').classList.remove('open');
}
async function pickProfileAvatar(a){
  let target;
  if(a === '__UPLOADED__'){
    if(!uploadedAvatar){ toast('请先上传一张图片'); return; }
    target = uploadedAvatar;
  }else{
    target = a;
  }
  avatarPickTemp = target;
  renderProfileAvatarPicker();
  await saveAvatarToCloud(target);
}

async function saveAvatarToCloud(av){
  if(!currentUser) return;
  userBucket.avatar = av || '';
  updateUserBtn();
  renderProfile();

  if(isLocalMode() || currentUser.__local){
    const name = userName();
    saveLocalData(name, {
      favorites: userBucket.favorites,
      history:   userBucket.history,
      searches:  userBucket.searches,
      avatar:    userBucket.avatar
    });
    const accs = loadLocalAccounts();
    const k = localAccKey(name);
    if(accs[k]){ accs[k].avatar = userBucket.avatar; saveLocalAccounts(accs); }
    if(currentUser.user_metadata) currentUser.user_metadata.avatar = userBucket.avatar;
    updateUserBtn();
    renderProfile();
    toast('头像已更新（本地）');
    return;
  }

  if(!supabaseReady){ toast('云端未连接，头像仅在本次会话生效'); return; }

  let saved = false;

  try{
    const { data, error } = await sb.from('user_data')
      .update({ avatar: userBucket.avatar, updated_at: new Date().toISOString() })
      .eq('user_id', currentUser.id)
      .select('user_id');
    if(error){
      console.warn('user_data 保存头像失败:', error);
    }else if(data && data.length){
      saved = true;
    }else{
      const { error: insErr } = await sb.from('user_data')
        .insert({ user_id: currentUser.id, avatar: userBucket.avatar });
      if(insErr) console.warn('user_data 插入头像失败:', insErr);
      else saved = true;
    }
  }catch(e){ console.warn('user_data 保存头像异常:', e); }

  if(userBucket.avatar && userBucket.avatar.length < 20000){
    try{
      const { data: uData, error: uErr } = await sb.auth.updateUser({
        data: { avatar: userBucket.avatar }
      });
      if(uErr){
        console.warn('user_metadata 保存头像失败:', uErr);
      }else{
        saved = true;
        if(uData && uData.user) currentUser = uData.user;
      }
    }catch(e){ console.warn('user_metadata 保存头像异常:', e); }
  }

  updateUserBtn();
  renderProfile();
  toast(saved ? '头像已更新' : '头像仅在本地生效（云端保存失败）');
}

function openAuth(mode){
  authMode = mode === 'register' ? 'register' : 'login';
  authAvatar = AVATARS[0];
  $('#authUser').value = '';
  $('#authPass').value = '';
  $('#authPass2').value = '';
  const ru = $('#rcvUser'), rc = $('#rcvCode'), rp = $('#rcvPass'), rp2 = $('#rcvPass2');
  if(ru) ru.value = ''; if(rc) rc.value = ''; if(rp) rp.value = ''; if(rp2) rp2.value = '';
  renderAvatarPicker();
  applyAuthMode();
  $('#authMask').classList.add('open');
  $('#authDialog').classList.add('open');
  setTimeout(() => {
    const el = authMode === 'recover' ? $('#rcvUser') : $('#authUser');
    if(el) el.focus();
  }, 120);
}
function closeAuth(){
  $('#authMask').classList.remove('open');
  $('#authDialog').classList.remove('open');
}
function switchAuthMode(mode){ authMode = mode; applyAuthMode(); }
function applyAuthMode(){
  const isRecover = authMode === 'recover';
  const mainPane = document.getElementById('authMainPane');
  const rcvPane  = document.getElementById('authRecoverPane');
  if(mainPane) mainPane.style.display = isRecover ? 'none' : 'block';
  if(rcvPane)  rcvPane.style.display  = isRecover ? 'block' : 'none';

  if(isRecover){
    const t = $('#authTitle');
    if(t) t.textContent = '找回密码';
    return;
  }

  const isReg = authMode === 'register';
  $('#authTitle').textContent = isReg ? '注册新账户' : '登录账户';
  $('#authSubmit').textContent = isReg ? '注册并登录' : '登录';
  $('#authTabLogin').classList.toggle('active', !isReg);
  $('#authTabReg').classList.toggle('active', isReg);
  $('#authPass2').style.display = isReg ? '' : 'none';
  $('#authAvatarRow').style.display = isReg ? '' : 'none';
}
function renderAvatarPicker(){
  const box = document.getElementById('avatarPicker');
  if(!box) return;
  let html = '';
  if(uploadedAvatar){
    html += `<span class="${authAvatar === uploadedAvatar ? 'on' : ''}" onclick="pickAvatar('__UPLOADED__')" title="已上传的图片"><img src="${esc(base64ToBlobUrl(uploadedAvatar))}" alt=""></span>`;
  }
  AVATARS.forEach(a => {
    html += `<span class="${a === authAvatar ? 'on' : ''}" onclick="pickAvatar('${a}')">${a}</span>`;
  });
  html += `<span class="av-upload" onclick="triggerAvatarUpload()" title="上传本地图片">＋</span>`;
  box.innerHTML = html;
}

function pickAvatar(a){
  if(a === '__UPLOADED__'){
    if(!uploadedAvatar){ toast('请先上传一张图片'); return; }
    authAvatar = uploadedAvatar;
  }else{
    authAvatar = a;
  }
  renderAvatarPicker();
}

const state = {
  keyword  : '', results  : [], current  : null,
  lines    : [], lineIdx  : 0, epIdx    : 0,
  hlsLevels: null, hlsLevel : -1,
  currentUrl : '', outroTimer : null,
  outroRunning : false, outroCancelled : false,
  resumeAt : 0, resumeReason : '',
  _seekTimer : null, _lastSelfSeek : 0
};
let hlsInstance = null;
let lastProgressSave = 0;
let editingApiIdx = -1;
let editingWebIdx = -1;
let wvState = { url:'', name:'', icon:'' };
let wvToken = 0;
let pfTab = 'fav';
let clearSelectedIds = { api: new Set(), web: new Set() };

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g,
  c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let toastEl;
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
      if(r.value === 'web'){ renderWebSourceList(); toast('已切换到「网页搜索源」模式'); }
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
  const msg = '📦 发现配置文件：\n\n· 苹果CMS接口：'+validApis.length+' 个\n· 网页搜索源：'+validWeb.length+' 个\n\n' +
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
    webBox.innerHTML = '<div class="clear-empty">暂无网页搜索源</div>';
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
  if(apiN) parts.push(`CMS接口 ${apiN} 个`); if(webN) parts.push(`网页搜索源 ${webN} 个`);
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
  if(webIds.length) parts.push(`${webIds.length} 个网页搜索源`);
  const ok = confirm('确定要清除以下数据吗？\n\n· ' + parts.join('\n· ') + '\n\n此操作不可恢复！');
  if(!ok) return;
  if(p){ try{ localStorage.removeItem(progressKey()); }catch(e){} mutateBucket(b => { b.history = []; }); }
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
    '· 你自定义添加的 ' + customWebCount + ' 个网页搜索源\n· 本站写入的 Cookie\n\n' +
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
const liveState = { groupIdx: 0, channel: null, lineIdx: 0, hls: null, retried: '', viaProxy: false, probeTimer: null };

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
  liveState.retried = '';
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
    video.addEventListener('error', () => {
      if(liveState.retried !== url){
        liveState.retried = url;
        if(!liveState.viaProxy && /^https?:/i.test(url)){ useProxyForLive(url, lineIdx); return; }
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

function switchLiveLine(i){
  const ch = liveState.channel; if(!ch || !ch.urls[i]) return;
  liveState.lineIdx = i;
  liveState.retried = '';
  playLiveUrl(ch.urls[i], i);
}

function autoSwitchLiveLine(){
  const ch = liveState.channel;
  if(!ch || ch.urls.length < 2) return false;
  const next = (liveState.lineIdx + 1) % ch.urls.length;
  toast(`正在切换到线路 ${next + 1}…`);
  switchLiveLine(next);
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
  liveState.channel = null; liveState.lineIdx = 0; liveState.viaProxy = false; liveState.retried = '';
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
function normalizeMovieName(s){
  // 【修正】只合并"标题内容相同"的条目（跨源去重）：保留「第X季」、[电影解说]、~副标题 等区分性内容，
  // 仅去掉年份括号与画质/格式后缀（同一作品的跨源写法差异）。
  return String(s || '').trim().replace(/\s+/g, ' ')
    .replace(/[（(]\s*(?:19|20)\d{2}\s*[)）]/g, '')   // 去（2023）/(2023) 年份括号
    .replace(/\s*(第[一二三四五六七八九十百\d]+季)/g, '$1') // 规整 " 第二季" -> "第二季"（跨源写法差异）
    .replace(/（(?:高清|超清|完整版|全集|国语|粤语|中字|BD|HD|4K|1080P|720P|蓝光|重制|剧场版|OVA|SP)）/g, '')
    .replace(/\((?:HD|BD|4K|1080P|720P|Remastered|WEB)\)/gi, '')
    .replace(/(?:高清|超清|完整版|全集|国语|粤语|中字|BD|HD|4K|1080P|720P|蓝光)\s*$/gi, '')
    .trim().toLowerCase();
}
function relevanceScore(m, k){
  if(!k) return 0;
  const n = (m.vod_name || '').toLowerCase();
  if(n === k) return 100;
  if(n.startsWith(k)) return 80;
  if(n.includes(k)) return 60;
  if(k.split(/\s+/).filter(Boolean).every(t => n.includes(t))) return 40;
  return 0;
}
function sortResultList(list){
  const k = (state.keyword || '').toLowerCase();
  const mode = state.resultSort || 'relevance';
  list.sort((a, b) => {
    let d = 0;
    if(mode === 'year')  d = (parseInt(b.vod_year) || 0) - (parseInt(a.vod_year) || 0);
    else if(mode === 'score') d = (parseFloat(b.vod_score) || 0) - (parseFloat(a.vod_score) || 0);
    if(d !== 0) return d;
    return relevanceScore(b, k) - relevanceScore(a, k);
  });
}

async function doSearch(kw){
  kw = (kw ?? $('#kw').value).trim();
  if(!kw){ toast('请输入搜索关键词'); return; }

  if (currentSearchController) {
    currentSearchController.abort();
  }
  currentSearchController = new AbortController();
  const searchSignal = currentSearchController.signal;

  $('#kw').value = kw; state.keyword = kw; state.results = [];
  state.resultFilterSource = ''; // 新搜索重置来源筛选，保留排序模式
  state.resultSort = state.resultSort || 'relevance';
  hideSearchDrop(); addSearch(kw);

  if(SETTINGS.dataMode === 'web'){ stopVideo(); doWebSearch(kw); return; }

  const enabled = APIS.filter(a => a.enabled);
  if(!enabled.length){ toast('请先在设置里启用至少一个数据源'); return; }

  stopVideo(); showView('view-results');

  const total = enabled.length;
  let done = 0;
  const map = new Map();
  const sourceHits = new Set();
  let rafId = 0;
  let everPainted = false;

  function paint(){
    if(searchSignal.aborted) return;
    if(!state.keyword) return;
    let list = [...map.values()];
    // 【修复】相关性兜底过滤：与关键词完全无关的条目一律不展示（防混入全站列表）
    const k = String(state.keyword || '').trim().toLowerCase();
    list = list.filter(m => relevanceScore(m, k) > 0);
    if(state.resultFilterSource){
      list = list.filter(m => (m._source === state.resultFilterSource || (m._allSources || []).includes(state.resultFilterSource)));
    }
    sortResultList(list);
    state.results = list;
    if(!state.results.length){
      $('#resultMeta').innerHTML = `<span>正在搜索 <b>${esc(kw)}</b> …（已扫描 ${done}/${total} 个源）</span>`;
      if(!everPainted){
        $('#resultBody').innerHTML = `<div class="loading"><div class="spinner"></div><span>正在从 ${total} 个资源站聚合搜索…</span></div>`;
      }
      return;
    }
    everPainted = true;
    const srcList = [...sourceHits];
    $('#resultMeta').innerHTML =
      `<span>共找到 <b>${state.results.length}</b> 部作品 · 已扫描 <b>${done}/${total}</b> 个源</span>
       <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px">
         <span style="font-size:12px;color:var(--muted)">排序</span>
         ${['relevance','year','score'].map(mode => `<button class="result-tool-btn${state.resultSort === mode ? ' active' : ''}" data-sort="${mode}">${{relevance:'相关性',year:'最新',score:'评分'}[mode]}</button>`).join('')}
         ${srcList.length > 1 ? `<span style="font-size:12px;color:var(--muted);margin-left:4px">来源</span>` + srcList.map(s => `<button class="result-tool-btn${state.resultFilterSource === s ? ' active' : ''}" data-src="${esc(s)}">${esc(s)}</button>`).join('') : ''}
       </div>`;
    $('#resultBody').innerHTML = `<div class="grid">${state.results.map((m, i) => renderCard(m, i)).join('')}</div>`;
  }
  
  function schedulePaint(){
    if(searchSignal.aborted) return;
    if(rafId) return;
    rafId = requestAnimationFrame(() => { rafId = 0; paint(); });
  }

  $('#resultMeta').innerHTML = `<span>正在搜索 <b>${esc(kw)}</b> …</span>`;
  $('#resultBody').innerHTML = `<div class="loading"><div class="spinner"></div><span>正在从 ${total} 个资源站聚合搜索…</span></div>`;

  // 【新功能】排序 / 来源筛选工具条（每次搜索重新绑定，闭包引用最新 paint）
  $('#resultMeta').onclick = function(e){
    const sortBtn = e.target.closest('[data-sort]');
    if(sortBtn){ state.resultSort = sortBtn.dataset.sort; paint(); return; }
    const srcBtn = e.target.closest('[data-src]');
    if(srcBtn){
      const name = srcBtn.dataset.src;
      state.resultFilterSource = state.resultFilterSource === name ? '' : name;
      paint();
    }
  };

    function mergeItems(items){
    if(searchSignal.aborted) return;
    const k = String(kw || '').trim().toLowerCase();
    (items || []).forEach(item => {
      if(!item || !item.vod_name) return;

      // 【修复】相关性过滤：标题完全不含关键词的丢弃（防止某些源忽略 wd 返回全站列表混入无关内容）
      if(relevanceScore(item, k) <= 0) return;

      const kwSeasonMatch = kw.match(/第([一二三四五六七八九十0-9]+)季/);
      if (kwSeasonMatch) {
        const targetSeason = kwSeasonMatch[0];
        const itemSeasonMatch = item.vod_name.match(/第([一二三四五六七八九十0-9]+)季/);
        if (itemSeasonMatch && itemSeasonMatch[0] !== targetSeason) {
          return; 
        }
      }

      sourceHits.add(item._source);
      // 【修复】合并 key 去掉年份：同一 IP 在不同源返回不同年份（2023/2026/空）时也能合并成一张卡
      const key = normalizeMovieName(item.vod_name);
      const old = map.get(key);
      
      if(!old){ 
        item._allSources = [item._source];
        item._sourceItems = {};
        item._sourceItems[item._source] = { vod_id: item.vod_id, vod_play_url: item.vod_play_url || '', vod_play_from: item.vod_play_from || '' };
        map.set(key, item); 
      } else {
        if(!old._allSources.includes(item._source)) old._allSources.push(item._source);
        // 记录每个源自己的 vod_id 与线路（不同源 vod_id 不同，详情必须按各自 id 拉取）
        if(!old._sourceItems) old._sourceItems = {};
        if(!old._sourceItems[item._source]){
          old._sourceItems[item._source] = { vod_id: item.vod_id, vod_play_url: item.vod_play_url || '', vod_play_from: item.vod_play_from || '' };
        }
        
        if(!old.vod_pic     && item.vod_pic)     old.vod_pic     = item.vod_pic;
        if(!old.vod_content && item.vod_content) old.vod_content = item.vod_content;
        if(!old.vod_score   && item.vod_score)   old.vod_score   = item.vod_score;
        if(!old.vod_remarks && item.vod_remarks) old.vod_remarks = item.vod_remarks;
        if(!old.vod_year    && item.vod_year)    old.vod_year    = item.vod_year;

        if (item.vod_play_url && item.vod_play_url.trim() !== '') {
          const itemFrom = item.vod_play_from || item._source || '未知线路';
          
          if (!old.vod_play_url) {
            old.vod_play_url = item.vod_play_url;
            old.vod_play_from = itemFrom;
          } else {
            if (!old.vod_play_url.includes(item.vod_play_url)) {
              old.vod_play_from += '$$$' + itemFrom;
              old.vod_play_url += '$$$' + item.vod_play_url;
            }
          }
        }
      }
    });
  }

  const tasks = enabled.map(api => {
    return (async () => {
      if (searchSignal.aborted) return;
      try {
        // 【优化】传入 searchSignal：新搜索可立即掐断旧请求
        const items = await fetchOne(api, kw, 15000, searchSignal);
        if (searchSignal.aborted) return;
        mergeItems(items);
      } catch (e) {
      }
      done++;
      schedulePaint();
    })();
  });

  await Promise.allSettled(tasks);

  if(searchSignal.aborted) return;

  if(rafId){ cancelAnimationFrame(rafId); rafId = 0; }
  paint();

  // 【新功能】搜索完成事件：供 AI 播放等模块即时感知（替代轮询）
  try{ window.dispatchEvent(new CustomEvent('lingyuan:searchdone', { detail: { keyword: kw, count: state.results.length } })); }catch(e){}

  if(!state.results.length){
    $('#resultMeta').innerHTML = '';
    $('#resultBody').innerHTML = `<div class="empty"><div class="big">🎬</div><h3>没有找到「${esc(kw)}」相关资源</h3><p>换个关键词试试，或者去设置里启用更多数据源</p></div>`;
    return;
  }
}



function doWebSearch(kw){
  showView('view-results');
  const list = WEB_SOURCES.filter(s => s.enabled);
  if(!list.length){
    $('#resultMeta').innerHTML = '';
    $('#resultBody').innerHTML = `<div class="empty"><div class="big">🔗</div><h3>还没有启用任何网页搜索源</h3><p>点右上角 ⚙ 设置 → 数据源，勾选或添加搜索源</p></div>`;
    return;
  }
  $('#resultMeta').innerHTML = `<span>关键词 <b>${esc(kw)}</b> · 已启用 <b>${list.length}</b> 个网页搜索源</span>
    <button class="mini-btn" style="flex:0 0 auto;width:auto;min-width:0;padding:8px 16px" onclick="openAllWeb()">⚡ 一键全源</button>`;
  $('#resultBody').innerHTML = `<div class="web-grid">${list.map(s => {
    const u = s.url.replace(/\{kw\}/g, encodeURIComponent(kw));
    return `<div class="web-card">
      <div class="ic">${s.icon || '🔍'}</div>
      <div style="min-width:0;flex:1">
        <div class="nm">${esc(s.name)}</div>
        <div class="u" title="${esc(u)}">${esc(u)}</div>
      </div>
      <div class="actions">
        <button class="act-btn preview" onclick="openWebView('${s.id}')">🔍 预览</button>
        <button class="act-btn direct" onclick="openWebSource('${s.id}')">↗ 直达</button>
      </div>
    </div>`;
  }).join('')}</div>`;
}
function openWebSource(id){
  const s = WEB_SOURCES.find(x => x.id === id); if(!s) return;
  const kw = state.keyword || $('#kw').value.trim(); if(!kw) return toast('请先输入关键词');
  window.open(s.url.replace(/\{kw\}/g, encodeURIComponent(kw)), '_blank', 'noopener');
}
function openAllWeb(){
  const kw = state.keyword || $('#kw').value.trim(); if(!kw) return toast('请先输入关键词');
  const list = WEB_SOURCES.filter(s => s.enabled); if(!list.length) return toast('没有启用的搜索源');
  list.forEach((s, i) => {
    setTimeout(() => { window.open(s.url.replace(/\{kw\}/g, encodeURIComponent(kw)), '_blank', 'noopener'); }, i * 160);
  });
  toast(`已尝试打开 ${list.length} 个站点，若被拦截请允许本站弹出窗口`);
}

async function openWebView(id){
  const s = WEB_SOURCES.find(x => x.id === id); if(!s) return;
  const kw = state.keyword || $('#kw').value.trim(); if(!kw) return toast('请先输入关键词');
  const url = s.url.replace(/\{kw\}/g, encodeURIComponent(kw));
  wvState = { url, name: s.name, icon: s.icon || '🔍' };
  $('#wvIcon').textContent = wvState.icon;
  $('#wvName').textContent = wvState.name;
  $('#wvUrl').textContent  = url; $('#wvUrl').title = url;
  $('#webviewMask').classList.add('open');
  $('#webview').classList.add('open');
  await loadWebViewPreview(url);
}
function closeWebView(){
  $('#webviewMask').classList.remove('open');
  $('#webview').classList.remove('open');
  hideWvTip(); wvToken++;
  setTimeout(() => { const f = $('#wvFrame'); if(f){ f.srcdoc = ''; f.removeAttribute('src'); } }, 240);
}
function hideWvTip(){ const t = $('#wvTip'); if(t) t.classList.remove('show'); }
function loadWebViewPreview(url){
  const myToken = ++wvToken;
  const frame = $('#wvFrame'), loading = $('#wvLoading'), fail = $('#wvFail');
  loading.style.display = 'flex'; fail.style.display = 'none'; hideWvTip();
  frame.style.display = 'block'; frame.removeAttribute('srcdoc'); frame.removeAttribute('src');
  let settled = false;
  const finish = (showTip) => {
    if(settled || myToken !== wvToken) return;
    settled = true; loading.style.display = 'none';
    if(showTip){ setTimeout(() => { if(myToken === wvToken){ const t = $('#wvTip'); if(t) t.classList.add('show'); } }, 1000); }
  };
  frame.onload = () => finish(true);
  setTimeout(() => finish(true), 4500);
  frame.src = url;
}
function wvRefresh(){ if(!wvState.url) return; loadWebViewPreview(wvState.url); }
function copyWvUrl(){
  if(!wvState.url) return;
  navigator.clipboard.writeText(wvState.url).then(() => toast('✅ 链接已复制')).catch(() => prompt('手动复制链接：', wvState.url));
}
function openWvDirect(){
  if(!wvState.url) return;
  window.open(wvState.url, '_blank', 'noopener');
  hideWvTip(); toast('已在新窗口打开目标网址');
}

function renderCard(m, idx){
  const pic = m.vod_pic ? esc(m.vod_pic) : '';
  const score = m.vod_score && parseFloat(m.vod_score) > 0 ? parseFloat(m.vod_score).toFixed(1) : '';
  const year = m.vod_year || '';
  const type = (m.type_name || m.vod_class || '').split(',')[0] || '';
  const badge = m.vod_remarks ? esc(String(m.vod_remarks).slice(0, 20)) : '';
  const srcCount = (m._allSources && m._allSources.length) || 0;
  const multi = srcCount > 1 ? `<span class="badge multi">${srcCount}源</span>` : '';
  return `<div class="card" onclick="openDetail(${idx})">
    <div class="poster">
      ${pic ? `<img loading="lazy" decoding="async" src="${pic}" alt="" onerror="this.remove()">` : ''}
      ${badge ? `<span class="badge">${badge}</span>` : ''}
      ${multi}
      <div class="play-mask">▶</div>
    </div>
    <div class="card-title">${esc(m.vod_name)}</div>
    <div class="card-sub">${esc([year, type, score ? score + '分' : ''].filter(Boolean).join(' · '))}</div>
  </div>`;
}
/* =========================================================
 *  ★ 详情补拉（关键修复）：搜索接口的列表不带 vod_play_url，
 *    点开影片时若没有线路，按 vod_id 走 ac=detail 拿播放地址
 * =======================================================*/
const _detailCache = new Map(); // 会话内缓存，避免重复请求
async function fetchWithProxies(targetUrl, timeout = 12000){
  const urlsToTry = [
    targetUrl,
    `${location.origin}/proxy?url=${encodeURIComponent(targetUrl)}`, // 同源本地代理（node server.js）
    `https://lingyuan-proxy.2169215579.workers.dev/?url=${encodeURIComponent(targetUrl)}` // 自建 worker 代理（2026-11-02 已修复拼写）
  ];
  const deadline = Date.now() + Math.min(timeout, 12000);
  for(const url of urlsToTry){
    const remain = deadline - Date.now();
    if(remain <= 300) break;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(4000, remain));
    try{
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if(!res.ok) continue;
      const data = parseApiResponse(await res.text());
      if(data && Array.isArray(data.list) && data.list.length) return data.list[0];
    }catch(e){ clearTimeout(timer); }
  }
  return null;
}
async function fetchMovieDetail(m){
  if(!m || !m.vod_id) return null;
  const candidates = (m._allSources && m._allSources.length)
    ? m._allSources : (m._source ? [m._source] : []);
  let got = null;
  for(const srcName of candidates){
    const api = APIS.find(a => a.name === srcName || a.id === srcName);
    if(!api || api.type === 'animegarden') continue;
    // 【修复】不同源的 vod_id 不同：优先用合并时保存的该源自己的 vod_id
    const srcItem = m._sourceItems && m._sourceItems[srcName];
    const vid = srcItem && srcItem.vod_id ? srcItem.vod_id : m.vod_id;
    const cacheKey = api.id + '::d::' + vid;
    if(_detailCache.has(cacheKey)){
      const it = _detailCache.get(cacheKey);
      if(it){ mergeDetailIntoMovie(m, it); got = m; }
      continue;
    }
    const sep = api.url.includes('?') ? '&' : '?';
    const item = await fetchWithProxies(`${api.url}${sep}ac=detail&ids=${encodeURIComponent(vid)}`);
    if(item){
      item._source = api.name; item._sourceId = api.id;
      _detailCache.set(cacheKey, item);
      mergeDetailIntoMovie(m, item); // 逐个源合并线路，最终卡片内多源可切换
      got = m;
    }
  }
  return got;
}
function mergeDetailIntoMovie(m, d){
  if(!d) return;
  // 【修复】线路改为"追加"而非覆盖：合并卡里已有的其他源线路不丢失
  if(d.vod_play_url && !m.vod_play_url){
    m.vod_play_url  = d.vod_play_url;
    m.vod_play_from = d.vod_play_from || d._source || '未知线路';
  } else if(d.vod_play_url && m.vod_play_url && !m.vod_play_url.includes(d.vod_play_url)){
    m.vod_play_url  += '$$$' + d.vod_play_url;
    const from = d.vod_play_from || d._source || '未知线路';
    m.vod_play_from = String(m.vod_play_from || '').split('$$$').filter(Boolean).concat([from]).join('$$$');
  }
  if(!m.vod_pic && d.vod_pic)       m.vod_pic     = d.vod_pic;
  if(!m.vod_content && d.vod_content) m.vod_content = d.vod_content;
  if(!m.vod_score && d.vod_score)   m.vod_score   = d.vod_score;
  if(!m.vod_remarks && d.vod_remarks) m.vod_remarks = d.vod_remarks;
  if(!m.vod_year && d.vod_year)     m.vod_year    = d.vod_year;
  if(!m.type_name && d.type_name)   m.type_name   = d.type_name;
}
function openDetail(idx){ const m = state.results[idx]; if(!m) return; openMovie(m, {}); }
function openMovie(m, opts){
  opts = opts || {};
  state.current = m;
  state.lines = parseLines(m);
  // 搜索接口列表不带播放地址：需要按 vod_id 拉详情（关键修复）
  const needDetail = !state.lines.length && m.vod_id;
  if(!state.lines.length && !needDetail){ toast('该资源没有可播放的线路'); }
  state.lineIdx = Math.max(0, Math.min(opts.lineIdx || 0, state.lines.length - 1));
  state.epIdx   = opts.epIdx || 0;
  state._epExpanded = false;
  $('#dTitle').textContent = m.vod_name || '未知影片';
  const poster = $('#dPoster');
  if(m.vod_pic){ poster.src = m.vod_pic; poster.style.display = ''; } else { poster.removeAttribute('src'); }
  const metaParts = [
    m.vod_score && parseFloat(m.vod_score) > 0 ? `<b>${parseFloat(m.vod_score).toFixed(1)}</b> 分` : '',
    m.vod_year || '', (m.type_name || '').split(',')[0], m.vod_area || '', m.vod_lang || '',
  ].filter(Boolean);
  const allSources = m._allSources || (m._source ? [m._source] : []);
  if(allSources.length){ metaParts.push(`<span style="color:var(--brand);font-size:13px">来自 ${allSources.map(esc).join('、')}</span>`); }
  $('#dMeta').innerHTML = metaParts.join(' &nbsp;·&nbsp; ');
  $('#dDesc').textContent = String(m.vod_content || m.vod_blurb || m.vod_remarks || '暂无简介').replace(/<[^>]+>/g, '').trim();
   updateFavBtn(); renderLines(); updateVideoTitle(); showView('view-detail');
  if(needDetail){
    $('#epGrid').innerHTML = `<div class="loading" style="grid-column:1/-1"><div class="spinner"></div><span>正在获取播放地址…</span></div>`;
    const wantEp = Math.max(0, parseInt(opts.epIdx) || 0);
    fetchMovieDetail(m).then(detail => {
      if(state.current !== m) return; // 用户已切走
      if(!detail){
        $('#epGrid').innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="big">⚠️</div><h3>获取播放地址失败</h3><p>该数据源可能已失效，换个片源试试</p></div>`;
        toast('获取播放地址失败，可能是该源已失效');
        return;
      }
      mergeDetailIntoMovie(m, detail);
      state.lines = sortLinesByPref(parseLines(m));
      if(!state.lines.length){
        $('#epGrid').innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="big">⚠️</div><h3>没有可用线路</h3></div>`;
        toast('没有可用播放线路');
        return;
      }
      state.lineIdx = 0; state.epIdx = 0;
      $('#dDesc').textContent = String(m.vod_content || m.vod_blurb || m.vod_remarks || '暂无简介').replace(/<[^>]+>/g, '').trim();
      const np = $('#dPoster');
      if(m.vod_pic && (!np.src || np.src === location.href)){ np.src = m.vod_pic; np.style.display = ''; }
      updateFavBtn(); renderLines(); updateVideoTitle();
      const eps = state.lines[0].episodes;
      const ei = Math.min(wantEp, eps.length - 1);
      setTimeout(() => playEpisode(0, ei), 120);
    });
  } else if(state.lines.length){
    const li = state.lineIdx;
    const eps = state.lines[li].episodes;
    const ei = Math.max(0, Math.min(state.epIdx, eps.length - 1));
    setTimeout(() => playEpisode(li, ei), 120);
  }
}
function parseLines(m){
  if(m._source === 'Anime Garden' && m._magnet){
    return [{ name: 'Magnet', episodes: [{ name: m.vod_name, url: m._magnet }] }];
  }
  const froms = String(m.vod_play_from || '').split('$$$').filter(Boolean);
  const urls  = String(m.vod_play_url  || '').split('$$$');
  const lines = [];
  froms.forEach((name, i) => {
    if(isLineDisabled(name)) return; // 【自动禁用】全局跳过错线路
    const raw = urls[i] || '';
    const episodes = raw.split('#').map(seg => {
      const p = seg.split('$');
      if(p.length >= 2) return { name: p[0].trim(), url: p.slice(1).join('$').trim() };
      if(p[0] && /^https?:|^magnet:/.test(p[0])) return { name: '第' + (i+1) + '集', url: p[0] };
      return null;
    }).filter(x => x && x.url);
    if(episodes.length) lines.push({ name, episodes, _sourceId: lineSourceMap[name] || '' });
  });
  if(!lines.length && m.vod_play_url && /^https?:|^magnet:/.test(m.vod_play_url)){
    lines.push({ name: '默认线路', episodes: [{ name: '正片', url: m.vod_play_url }] });
  }
  return lines;
}
function renderLines(){
  const tabs = $('#lineTabs');
  tabs.innerHTML = state.lines.map((l, i) => `
    <button class="line-tab${i === state.lineIdx ? ' active' : ''}" onclick="switchLine(${i})">
      ${esc(l.name || ('线路' + (i+1)))}
    </button>`).join('');
  const eps = state.lines[state.lineIdx]?.episodes || [];
  // 【优化】超长剧集（>200 集）默认折叠，避免一次渲染几千个按钮拖慢页面
  const EP_PAGE = 200;
  const expanded = !!state._epExpanded || eps.length <= EP_PAGE;
  const shown = expanded ? eps : eps.slice(0, EP_PAGE);
  let html = shown.map((ep, j) => `
    <button class="ep${j === state.epIdx ? ' playing' : ''}" data-ep="${j}" data-url="${esc(ep.url)}" onclick="playEpisode(${state.lineIdx}, ${j})">
      <span>${esc(ep.name)}</span>
      <span class="ep-download" title="下载本集">⬇</span>
    </button>`).join('');
  if(!expanded){
    html += `<button class="ep ep-more" onclick="state._epExpanded = true; renderLines()">展开全部 ${eps.length} 集</button>`;
  }
  $('#epGrid').innerHTML = html;
}
function switchLine(i){
  state.lineIdx = i; state.epIdx = 0; state._epExpanded = false;
  renderLines(); if(state.lines[i]?.episodes.length) playEpisode(i, 0);
}
function playEpisode(lineIdx, epIdx){
  const line = state.lines[lineIdx]; if(!line) return;
  const ep = line.episodes[epIdx]; if(!ep) return;
  state.lineIdx = lineIdx; state.epIdx = epIdx;
  state._lineOkName = null; // 换线路/换集后重新评估"是否播放成功"
  _preloadedNextUrl = ''; // 切换集数后允许重新预加载下一集
  document.querySelectorAll('#epGrid .ep').forEach((el, k) => { el.classList.toggle('playing', k === epIdx); });
  document.querySelectorAll('.line-tab').forEach((el, k) => { el.classList.toggle('active', k === lineIdx); });
    updateVideoTitle(); playVideo(ep.url); recordHistory();
  $('.player-wrap').scrollIntoView({ behavior:'smooth', block:'start' });
}
function hasNextEpisode(){ const line = state.lines[state.lineIdx]; return !!(line && (state.epIdx + 1) < line.episodes.length); }
function playNextEpisode(){ if(!hasNextEpisode()){ toast('已经是最后一集了'); return; } playEpisode(state.lineIdx, state.epIdx + 1); }

/* 【新功能】下一集预加载：播放到片尾前预热下一集，连播零等待 */
let _preloadedNextUrl = '';
function preloadNextEpisode(){
  if(SETTINGS.autoNext === false) return;
  if(!hasNextEpisode()) return;
  const line = state.lines[state.lineIdx];
  const ep = line && line.episodes[state.epIdx + 1];
  if(!ep || !ep.url || ep.url.startsWith('magnet:')) return;
  if(_preloadedNextUrl === ep.url) return;
  _preloadedNextUrl = ep.url;
  // 仅发一个 no-cors GET 预热 DNS/TCP/CDN 缓存，失败静默
  try{ fetch(ep.url, { mode:'no-cors', cache:'no-store' }).then(() => {}, () => {}); }catch(e){}
}
function startOutroCountdown(){
  if(state.outroRunning || state.outroCancelled) return;
  if(!hasNextEpisode()) return;
  const total = Math.max(1, Math.min(600, parseInt(SETTINGS.outroSec) || 0));
  if(total <= 0) return;
  state.outroRunning = true;
  let left = total;
  updateOutroBar(left); $('#outroBar').classList.add('show');
  state.outroTimer = setInterval(() => {
    left--;
    if(left <= 0){ clearOutro(); if(SETTINGS.autoNext !== false) playNextEpisode(); }
    else{ updateOutroBar(left); }
  }, 1000);
}
function updateOutroBar(left){ const t = $('#outroText'); if(t) t.textContent = `片尾跳过中 · ${left}s 后播放下一集`; }
function cancelOutro(){ clearOutro(); state.outroCancelled = true; toast('已取消跳过片尾'); }

/* =========================================================
 *  ★ 播放线路偏好（全局学习）：哪个数据源历史上能播，全局优先用它；
 *    失败自动顺延并降权，下次进详情不再从固定第一条开始试。
 * =======================================================*/
const LINE_PREF_KEY = 'lingyuan_line_pref_v1';
function loadLinePrefs(){ try{ return JSON.parse(localStorage.getItem(LINE_PREF_KEY) || '{}'); }catch(e){ return {}; } }
function saveLinePrefs(p){ try{ localStorage.setItem(LINE_PREF_KEY, JSON.stringify(p)); }catch(e){} }
// 偏好分：成功次数越多越高，失败扣同权重（净 ok-fail），最近成功有 30 天衰减加成
function linePrefScore(name){
  const rec = loadLinePrefs()[name];
  if(!rec) return 0;
  const recency = Math.max(0, 1 - (Date.now() - (rec.last || 0)) / (30 * 24 * 3600 * 1000));
  return ((rec.ok || 0) - (rec.fail || 0)) * 3 + recency * 2;
}
// 把线路按偏好分降序重排（稳定：同分保持原有顺序）
function sortLinesByPref(lines){
  const scored = lines.map((l, i) => ({ l, s: linePrefScore(l.name || ('线路' + (i + 1))) }));
  scored.sort((a, b) => (b.s - a.s) || 0);
  return scored.map(x => x.l);
}
function recordLineOk(name){
  if(!name) return;
  const p = loadLinePrefs();
  const rec = p[name] || { ok: 0, fail: 0 };
  rec.ok = (rec.ok || 0) + 1; rec.last = Date.now();
  p[name] = rec; saveLinePrefs(p);
}
function recordLineFail(name){
  if(!name) return;
  const p = loadLinePrefs();
  const rec = p[name] || { ok: 0, fail: 0 };
  rec.fail = (rec.fail || 0) + 1; rec.last = Date.now();
  p[name] = rec; saveLinePrefs(p);
}

/* =========================================================
 *  ★ 播放失败自动禁用线路（全局）：某线路播放不了 → 直接禁用，
 *    所有影片都不再尝试它；设置页可一键恢复。
 * =======================================================*/
const lineSourceMap = {};      // 线路名 -> 数据源 id（fetchOne 时登记）
const DISABLED_LINES_KEY = 'lingyuan_disabled_lines_v1';
function loadDisabledLines(){ try{ return JSON.parse(localStorage.getItem(DISABLED_LINES_KEY) || '[]'); }catch(e){ return []; } }
function saveDisabledLines(list){ try{ localStorage.setItem(DISABLED_LINES_KEY, JSON.stringify(list)); }catch(e){} }
function isLineDisabled(name){ return loadDisabledLines().includes(name); }
function disableLine(name){
  if(!name) return;
  const list = loadDisabledLines();
  if(!list.includes(name)){ list.push(name); saveDisabledLines(list); }
}
function clearDisabledLines(){ saveDisabledLines([]); }
// 当前线路播放失败：禁用该线路 → 按偏好重建线路（剔除全部已禁用线路）→ 自动播下一条可用线路
function autoDisableAndSwitch(){
  const cur = state.lines[state.lineIdx];
  if(!cur) return false;
  disableLine(cur.name);
  recordLineFail(cur.name);
  state.lines = sortLinesByPref(parseLines(state.current)).filter(l => !isLineDisabled(l.name));
  const nextLine = state.lines[0];
  if(nextLine && nextLine.episodes && nextLine.episodes.length){
    const ei = Math.max(0, Math.min(state.epIdx || 0, nextLine.episodes.length - 1));
    toast('线路「' + cur.name + '」不可用，已自动禁用，改用「' + nextLine.name + '」…');
    renderLines(); playEpisode(0, ei);
    return true;
  }
  return false;
}

function playVideo(url){
  saveCurrentProgress(); clearOutro();
  state.currentUrl = ''; state.resumeAt = 0; state.resumeReason = '';
  if(state._seekTimer){ clearTimeout(state._seekTimer); state._seekTimer = null; }
  if(url && url.startsWith('magnet:')){
    const video = $('#video');
    if(hlsInstance){ hlsInstance.destroy(); hlsInstance = null; }
    video.removeAttribute('src'); video.load(); resetQualityUI();
    navigator.clipboard.writeText(url).then(() => toast('✅ 磁力链接已复制！请使用 qBittorrent / IDM 等工具下载'))
      .catch(() => prompt('手动复制磁力链接：', url));
    return;
  }
  const video = $('#video');
  if(hlsInstance){ hlsInstance.destroy(); hlsInstance = null; }
  video.onerror = null; // 清理上一次直连播放残留的换线监听
  video.removeAttribute('src'); video.load(); resetQualityUI();
  state.currentUrl = url || ''; state.outroCancelled = false; lastProgressSave = 0;
  state.hlsAutoRetried = ''; // 每次新播放重置“自动换线”标记
  showVideoLoading();
  const isM3u8 = /\.m3u8(\?|#|$)/i.test(url);
  if(isM3u8){
    if(window.Hls && Hls.isSupported()){
      const buildHls = (viaProxy) => {
        const cfg = {
          maxBufferLength        : 60,
          maxMaxBufferLength     : 180,
          maxBufferSize          : 80 * 1000 * 1000,
          backBufferLength       : 30,
          manifestLoadingTimeOut : 20000,
          manifestLoadingMaxRetry: 4,
          manifestLoadingRetryDelay: 800,
          levelLoadingTimeOut    : 20000,
          levelLoadingMaxRetry   : 4,
          levelLoadingRetryDelay : 800,
          fragLoadingTimeOut     : 30000,
          fragLoadingMaxRetry    : 6,
          fragLoadingRetryDelay  : 800,
          enableWorker          : true,
          lowLatencyMode        : false,
          startLevel            : -1,
          capLevelToPlayerSize  : true,
          abrEwmaDefaultEstimate: 800000
        };
        // 走代理时清单/分片/密钥统一经同源代理转发，规避跨域
        if(viaProxy){ cfg.pLoader = ProxyLoader; cfg.fLoader = ProxyLoader; cfg.keyLoader = ProxyLoader; }
        return new Hls(cfg);
      };
      const attachHls = (src, viaProxy) => {
        hlsInstance = buildHls(viaProxy);
        hlsInstance.loadSource(src); hlsInstance.attachMedia(video);
        hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
          const levels = hlsInstance.levels || [];
          if(levels.length > 1){ state.hlsLevels = levels; state.hlsLevel = hlsInstance.currentLevel; renderQualityUI(); }
          else{ state.hlsLevels = null; hideQualityUI(); }
          if(state.resumeAt > 0) seekWithRetry(video, state.resumeAt, 0);
        });
        hlsInstance.on(Hls.Events.LEVEL_SWITCHED, (e, data) => {
          if(state.hlsLevels){ state.hlsLevel = hlsInstance.autoLevelEnabled ? -1 : data.level; updateQualityUI(); }
        });
        hlsInstance.on(Hls.Events.ERROR, (e, data) => {
          if(data.fatal){
            console.warn('HLS error:', data);
            hideVideoLoading();
            // 直连失败且尚未走过代理 → 先转同源代理重试一次
            if(!viaProxy && /^https?:/i.test(url) && state.hlsAutoRetried !== url){
              state.hlsAutoRetried = url;
              attachHls(proxyUrl(url), true);
              return;
            }
            // 【自动禁用】该线路播放失败 → 禁用并自动切下一条可用线路
            if(autoDisableAndSwitch()) return;
            toast('视频加载失败，可能是资源失效，请换其他线路');
          }
        });
      };
      attachHls(url, false);
    }else if(video.canPlayType('application/vnd.apple.mpegurl')){ video.src = url; hideQualityUI(); }
    else{ hideVideoLoading(); toast('当前浏览器不支持 HLS 播放'); return; }
  }else{
    video.src = url; hideQualityUI();
    // 【新功能】直连 mp4/flv 等加载失败时同样自动换下一条线路（一次性监听，成功后下次自动清掉）
    video.onerror = () => {
      if(state.hlsAutoRetried === url) return;
      state.hlsAutoRetried = url;
      if(autoDisableAndSwitch()) return;
      toast('视频加载失败，可能是资源失效，请换其他线路');
    };
  }
  video.play().catch(() => {});
}
function seekWithRetry(video, t, attempt){
  if(!state.currentUrl) return;
  if(attempt >= 10) return;
  state._lastSelfSeek = Date.now();
  try{ video.currentTime = t; }catch(e){}
  if(state._seekTimer) clearTimeout(state._seekTimer);
  state._seekTimer = setTimeout(() => {
    if(!state.currentUrl || state.resumeAt !== t) return;
    if(Math.abs(video.currentTime - t) > 3) seekWithRetry(video, t, attempt + 1);
    else{
      if(state.resumeReason === 'resume') toast('⏱ 已从 ' + fmtTime(t) + ' 继续播放');
      else if(state.resumeReason === 'intro') toast('已跳过片头 ' + SETTINGS.introSec + ' 秒');
      state.resumeAt = 0; state.resumeReason = '';
    }
  }, 380);
}
function handleLoadedMetadata(){
  const video = $('#video'); const url = state.currentUrl; if(!url) return;
  const dur = isFinite(video.duration) ? video.duration : 0;
  const saved = SETTINGS.memoryPlay ? getProgress(url) : 0;
  let startAt = 0; let reason = '';
  if(saved > 5 && (!dur || saved < dur - 10)){ startAt = saved; reason = 'resume'; }
  else if(SETTINGS.skipIntro && (+SETTINGS.introSec) > 0){ startAt = +SETTINGS.introSec; reason = 'intro'; }
  if(startAt <= 0) return;
  state.resumeAt = startAt; state.resumeReason = reason;
  seekWithRetry(video, startAt, 0);
}
function handleTimeUpdate(){
  const v = $('#video'); if(!v || !state.currentUrl) return;
  const t = v.currentTime; const d = v.duration;
  if(!isFinite(d) || d <= 0) return;
  // 【新功能】实际播放超过 3 秒视为该线路可用 → 记录全局偏好（下次所有影片优先此源）
  const line = state.lines[state.lineIdx];
  if(line && d > 5 && t > 3 && state._lineOkName !== line.name){
    state._lineOkName = line.name;
    recordLineOk(line.name);
  }
  syncTimeAndProgress();
  if(Date.now() - lastProgressSave > 3000){ lastProgressSave = Date.now(); setProgress(state.currentUrl, t, d); }
  if(SETTINGS.skipOutro && (+SETTINGS.outroSec) > 0 && !state.outroCancelled && !state.outroRunning
     && d > (+SETTINGS.outroSec) + 5 && (d - t) <= (+SETTINGS.outroSec) && (d - t) > 0.3){
    startOutroCountdown();
  }
  // 【优化】接近片尾时预加载下一集 manifest，连播更流畅
  if(d - t <= 35 && d - t > 0) preloadNextEpisode();
}
function handleEnded(){
  if(state.currentUrl) setProgress(state.currentUrl, 0, 0);
  clearOutro();
  if(SETTINGS.autoNext) playNextEpisode();
}
function levelName(lv){
  if(!lv) return '未知';
  if(lv.height) return lv.height + 'P';
  if(lv.bitrate) return Math.round(lv.bitrate / 1000) + 'Kbps';
  return '码率' + (lv.index ?? '');
}

function resetQualityUI(){
  state.hlsLevels = null;
  state.hlsLevel = -1;
  hideQualityUI();
}
function hideQualityUI(){
  const label = document.getElementById('vQualityLabel');
  if(label) label.style.display = 'none';
}
function renderQualityUI(){
  const label = document.getElementById('vQualityLabel');
  if(!label) return;
  const levels = state.hlsLevels;
  if(!levels || levels.length <= 1){ label.style.display = 'none'; return; }
  label.style.display = '';
  updateQualityUI();
}
function updateQualityUI(){
  const label = document.getElementById('vQualityLabel');
  const levels = state.hlsLevels;
  if(!label || !levels) return;
  if(state.hlsLevel === -1) label.textContent = '自动';
  else label.textContent = levelName(levels[state.hlsLevel]);
}
function setQuality(level){
  if(!hlsInstance) return;
  hlsInstance.currentLevel = level;
  state.hlsLevel = level;
  updateQualityUI();
  toast(level === -1 ? '清晰度：自动' : '清晰度：' + levelName(state.hlsLevels[level]));
  closeVSheet();
}

function proxyUrl(u){
  const o = location.origin;
  if(o && o !== 'null' && /^https?:/i.test(o)) return `${o}/proxy?url=${encodeURIComponent(u)}`;
  return u; // file:// 下无本地代理，回退直连（会跨域失败，页面会提示改用 localhost:8123）
}
function resolveUrl(base, u){
  if(/^https?:|^magnet:/i.test(u)) return u;
  try{ return new URL(u, base).href; }catch(e){ return u; }
}
function fetchText(u){
  return fetch(u).then(r => { if(!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
}
function downloadEpisode(url, event){
  if(event) event.stopPropagation();
  if(!url) return;
  if(url.startsWith('offline://')){ toast('这是离线缓存地址，直接观看即可，无需下载'); return; }
  if(url.startsWith('magnet:')){
    navigator.clipboard.writeText(url).then(() => toast('✅ 磁力链接已复制！请使用 qBittorrent / IDM 等工具下载'))
      .catch(() => prompt('手动复制磁力链接：', url));
    return;
  }
  if(/\.m3u8(\?|#|$)/i.test(url)){ downloadM3u8(url); return; }
  if(/\.(mp4|flv|ts|mkv|webm)(\?|#|$)/i.test(url) || /^https?:\/\//i.test(url)){
    downloadDirectFile(url); return;
  }
  window.open(url, '_blank');
}
function downloadDirectFile(url){
  const name = ((state.current && state.current.vod_name) || 'video') + '.mp4';
  toast('正在下载 ' + name + ' …');
  fetch(proxyUrl(url)).then(r => {
    if(!r.ok) throw new Error('HTTP ' + r.status);
    return r.blob();
  }).then(blob => {
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    toast('✅ 已下载 ' + name + '（' + (blob.size / 1048576).toFixed(1) + ' MB），离线可播');
  }).catch(e => {
    toast('下载失败：' + e.message + '，已复制链接，可用下载器');
    copyDownloadLink(url);
  });
}
async function downloadM3u8(url){
  toast('正在解析 m3u8 清单…');
  try{
    const base = url.slice(0, url.lastIndexOf('/') + 1);
    let manifest = await fetchText(proxyUrl(url));
    if(/#EXT-X-STREAM-INF/i.test(manifest)){
      // 多码率主清单：挑带宽最大的码率
      const lines = manifest.split(/\r?\n/);
      let best = null;
      for(let i = 0; i < lines.length; i++){
        if(/^#EXT-X-STREAM-INF/i.test(lines[i])){
          const uri = lines[i + 1];
          if(uri && !/^#/.test(uri)){
            const bw = parseInt((lines[i].match(/BANDWIDTH=(\d+)/i) || [])[1] || '0', 10);
            if(!best || bw > best.bw) best = { bw, uri: resolveUrl(base, uri) };
          }
        }
      }
      if(!best) throw new Error('无法解析多码率清单');
      toast('已选最高码率，继续解析…');
      manifest = await fetchText(proxyUrl(best.uri));
    }
    if(/#EXT-X-KEY/i.test(manifest)){
      toast('该资源已加密，网页无法直接下载');
      copyDownloadLink(url); return;
    }
    const segLines = manifest.split(/\r?\n/);
    const segs = [];
    for(let i = 0; i < segLines.length; i++){
      if(/^#EXTINF/i.test(segLines[i])){
        const uri = segLines[i + 1];
        if(uri && !/^#/.test(uri)) segs.push(resolveUrl(base, uri));
      }
    }
    if(!segs.length) throw new Error('清单中没有可下载的分片');
    toast('共 ' + segs.length + ' 个分片，开始下载（请保持页面打开）…');
    const blobs = [];
    for(let i = 0; i < segs.length; i++){
      const r = await fetch(proxyUrl(segs[i]));
      if(!r.ok) throw new Error('分片 ' + (i + 1) + ' 失败 HTTP ' + r.status);
      blobs.push(await r.blob());
      if(i % 5 === 0 || i === segs.length - 1) toast('下载分片 ' + (i + 1) + '/' + segs.length + ' …');
    }
    const all = new Blob(blobs, { type: 'video/mp4' });
    const name = ((state.current && state.current.vod_name) || 'video') + '.mp4';
    const objUrl = URL.createObjectURL(all);
    const a = document.createElement('a');
    a.href = objUrl; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    toast('✅ 已合并下载 ' + name + '（' + (all.size / 1048576).toFixed(1) + ' MB），离线可播');
  }catch(e){
    toast('m3u8 下载失败：' + e.message + '，已复制链接');
    copyDownloadLink(url);
  }
}
function downloadCurrentEpisode(){
  const line = state.lines[state.lineIdx]; const ep = line && line.episodes[state.epIdx];
  if(!ep) return toast('请先播放一集');
  downloadEpisode(ep.url, null);
}
function copyDownloadLink(url){
  navigator.clipboard.writeText(url).then(() => toast('✅ M3U8链接已复制！请使用 IDM、N_m3u8DL 或 M3U8下载器下载'))
    .catch(() => prompt('手动复制 M3U8 链接：', url));
}
function quickSearch(kw){ $('#kw').value = kw; hideSearchDrop(); doSearch(kw); }

function renderSearchDrop(){
  const drop = $('#searchDrop'); if(!drop) return;
  const list = getSearches();
  if(!list.length){ drop.classList.remove('open'); drop.innerHTML = ''; return; }
  drop.innerHTML = `
    <div class="sd-head"><span>🕘 搜索记录</span><button type="button" data-act="clear">清空</button></div>
    ${list.map((s, i) => `<div class="sd-item" data-kw="${esc(s.kw)}">
        <span class="sd-ic">🔎</span>
        <span class="sd-txt">${esc(s.kw)}</span>
        <span class="sd-time" title="${esc(s.at ? fmtFull(s.at) : '')}">${esc(s.at ? fmtHM(s.at) : '')}</span>
        <span class="sd-del" data-del="${i}">✕</span>
      </div>`).join('')}`;
  drop.querySelectorAll('.sd-item').forEach(el => {
    el.addEventListener('mousedown', e => {
      if(e.target.closest('.sd-del')) return;
      e.preventDefault();
      const kw = el.dataset.kw;
      hideSearchDrop(); $('#kw').value = kw; doSearch(kw);
    });
  });
  drop.querySelectorAll('.sd-del').forEach(el => {
    el.addEventListener('mousedown', e => {
      e.preventDefault(); e.stopPropagation();
      removeSearchAt(parseInt(el.dataset.del));
    });
  });
  const clr = drop.querySelector('[data-act="clear"]');
  if(clr) clr.addEventListener('mousedown', e => { e.preventDefault(); clearSearches(); });
  drop.classList.add('open');
}
function hideSearchDrop(){ const drop = $('#searchDrop'); if(drop) drop.classList.remove('open'); }

function openProfile(){ showView('view-profile'); renderProfile(); }
function profileBack(){
  if (history.length > 1) {
    history.back();
  } else {
    if(state.results.length) showView('view-results', false); else goHome();
  }
}
function renderProfile(){
  const logged = !!currentUser;
  const b = userBucket;
  $('#pfAvatar').innerHTML = logged ? avatarInner(userAvatar()) : '👤';
  $('#pfAvatar').title = logged ? '点击更换头像' : '登录后可自定义头像';
  $('#pfName').textContent = logged ? userName() : '游客';

  const modeText = !logged ? ''
    : (isLocalMode() || currentUser.__local)
      ? '本地账户 · 数据仅存本机'
      : (supabaseReady ? '数据已云端同步' : '云端未连接');
  $('#pfSub').textContent = logged
    ? `@${userName()} · ${modeText}`
    : '登录后收藏 / 历史 / 搜索记录会按账户分开保存';

  $('#pfBtns').innerHTML = logged
    ? `<button onclick="openAvatarDialog()">🎨 更换头像</button>
       <button onclick="generateRecoveryCode()">🔑 恢复码</button>
       <button onclick="doLogout()">退出登录</button>`
    : `<button style="background:linear-gradient(135deg,var(--brand),var(--brand2));color:#04140b;border:0" onclick="openAuth('login')">登录 / 注册</button>`;
  $('#pfFavCount').textContent    = b.favorites.length;
  $('#pfHisCount').textContent    = b.history.length;
  $('#pfSearchCount').textContent = normalizeSearches(b.searches).length;
  renderProfileBody();
  updateUserBtn();
}
function switchProfileTab(t){
  pfTab = t;
  document.querySelectorAll('.pf-tab').forEach(el => el.classList.toggle('active', el.dataset.tab === t));
  renderProfileBody();
}
function profileEmpty(icon, title, desc){
  return `<div class="empty"><div class="big">${icon}</div><h3>${esc(title)}</h3><p>${esc(desc)}</p></div>`;
}
function renderProfileBody(){
  const box = $('#pfBody'); if(!box) return;
  const b = userBucket;
  if(pfTab === 'fav'){
    if(!b.favorites.length){ box.innerHTML = profileEmpty('💔','还没有收藏任何影片','在影片详情页点「☆ 收藏」，就会出现在这里'); return; }
    box.innerHTML = `<div class="grid">${b.favorites.map((f, i) => favCardHTML(f, i)).join('')}</div>`;
    return;
  }
  if(pfTab === 'his'){
    if(!b.history.length){ box.innerHTML = profileEmpty('🕒','还没有观看记录','播放任意一集后会自动记录在这里'); return; }
    box.innerHTML = `
      <div class="pf-bar">
        <span class="pf-bar-t">共 <b>${b.history.length}</b> 条记录 · 按日期分组</span>
        <button class="mini-btn" style="flex:0 0 auto;width:auto;min-width:0;padding:8px 16px" onclick="clearHistory()">🗑 清空历史</button>
      </div>
      <div class="his-list">${groupedHistoryHTML(b.history)}</div>`;
    return;
  }
  if(pfTab === 'offline'){
    box.innerHTML = `<div class="loading"><div class="spinner"></div><span>正在读取离线缓存…</span></div>`;
    renderOfflineInProfile(box);
    return;
  }
  const searches = normalizeSearches(b.searches);
  if(!searches.length){ box.innerHTML = profileEmpty('🔍','还没有搜索记录','在顶部搜索框搜索过的关键词会记录在这里'); return; }
  box.innerHTML = `
    <div class="pf-bar">
      <span class="pf-bar-t">共 <b>${searches.length}</b> 条搜索记录 · 按日期分组</span>
      <button class="mini-btn" style="flex:0 0 auto;width:auto;min-width:0;padding:8px 16px" onclick="clearSearches()">🗑 清空</button>
    </div>
    <div>${groupedSearchHTML(searches)}</div>`;
  box.querySelectorAll('.sd-item').forEach(el => {
    el.addEventListener('click', e => { if(e.target.closest('.sd-del')) return; quickSearch(el.dataset.kw); });
  });
  box.querySelectorAll('.sd-del').forEach(el => {
    el.addEventListener('click', e => { e.stopPropagation(); removeSearchAt(parseInt(el.dataset.del)); });
  });
}

function groupedHistoryHTML(list){
  const groups = groupByDay(list, h => h.updatedAt);
  let html = '';
  groups.forEach((arr) => {
    const ts = arr[0].ts;
    html += dateSepHTML(ts, arr.length);
    html += arr.map(({ item, i }) => historyHTML(item, i)).join('');
  });
  return html;
}
function groupedSearchHTML(list){
  const groups = groupByDay(list, s => s.at);
  let html = '';
  groups.forEach((arr) => {
    const ts = arr[0].ts;
    html += dateSepHTML(ts, arr.length);
    html += arr.map(({ item, i }) => `
      <div class="sd-item" data-kw="${esc(item.kw)}" style="background:rgba(255,255,255,.03);border:1px solid var(--line);margin-bottom:7px;border-radius:10px;padding:11px 13px">
        <span class="sd-ic">🕘</span>
        <span class="sd-txt">${esc(item.kw)}</span>
        <span class="sd-time" title="${esc(item.at ? fmtFull(item.at) : '')}">${esc(item.at ? fmtHM(item.at) : '')}</span>
        <span class="sd-del" data-del="${i}">✕</span>
      </div>`).join('');
  });
  return html;
}

function favCardHTML(f, i){
  const pic = f.pic ? esc(f.pic) : '';
  const score = f.score && parseFloat(f.score) > 0 ? parseFloat(f.score).toFixed(1) + '分' : '';
  return `<div class="card" onclick="openFav(${i})">
    <div class="poster">
      ${pic ? `<img loading="lazy" decoding="async" src="${pic}" alt="" onerror="this.remove()">` : ''}
      ${f.remarks ? `<span class="badge">${esc(String(f.remarks).slice(0,20))}</span>` : ''}
      <div class="play-mask">▶</div>
    </div>
    <div class="card-title">${esc(f.name)}</div>
    <div class="card-sub">${esc([f.year, f.type, score].filter(Boolean).join(' · '))}</div>
  </div>`;
}
function historyHTML(h, i){
  const pic = h.pic ? esc(h.pic) : '';
  const pe = getProgressEntry(h.url);
  const prog = (pe && pe.d && pe.d > 0) ? Math.min(100, Math.round(pe.t / pe.d * 100)) : 0;
  return `<div class="his-item" onclick="openHistory(${i})">
    <div class="his-poster">${pic ? `<img loading="lazy" decoding="async" src="${pic}" alt="" onerror="this.remove()">` : ''}</div>
    <div class="his-info">
      <div class="his-name">${esc(h.name)}</div>
      <div class="his-meta">${esc(h.epName || '')}${h.epName ? ' · ' : ''}${prog > 0 ? prog + '%' : '未观看'}</div>
      <div class="his-time" title="${esc(fmtFull(h.updatedAt))}">🕒 ${esc(h.updatedAt ? fmtHM(h.updatedAt) : '')}</div>
      <div class="his-prog"><i style="width:${prog}%"></i></div>
    </div>
    <div class="his-acts">
      <button onclick="event.stopPropagation();openHistory(${i})">▶ 继续</button>
      <button class="danger" onclick="event.stopPropagation();removeHistoryAt(${i})">✕</button>
    </div>
  </div>`;
}
function openFav(i){
  const f = getFavorites()[i]; if(!f) return;
  if(!f.playUrl && !f.magnet){ toast('该收藏没有可播放信息'); return; }
  const movie = entryToMovie(f);
  openMovie(movie, {});
  if(!f.magnet){
    setTimeout(() => refreshFavoritePlaylist(movie, f), 400);
  }
}

async function refreshFavoritePlaylist(movie, f){
  if(state.current !== movie) return;

  const primaryApi = APIS.find(a => a.id === f.sourceId);
  const tryList = [];
  if(primaryApi) tryList.push(primaryApi);
  APIS.filter(a => a.enabled && a.id !== f.sourceId && a.type !== 'animegarden')
      .forEach(a => tryList.push(a));
  if(!tryList.length) return;

  let target = null;
  for(const api of tryList){
    if(state.current !== movie) return;
    try{
      const items = await fetchOne(api, f.name, 10000);
      if(!items || !items.length) continue;
      const found = items.find(it => movieKey(it) === f.key)
                 || items.find(it => String(it.vod_name || '').trim() === String(f.name || '').trim());
      if(found){
        // 搜索列表不带播放地址：按 vod_id 拉详情（关键修复）
        let d = found.vod_play_url ? found : await fetchMovieDetail(found);
        if(d && d.vod_play_url){ target = Object.assign({}, found, d); break; }
      }
    }catch(e){
      if(e.name === 'AbortError') return;
    }
  }

  if(!target || state.current !== movie) return;

  if(target.vod_play_url === f.playUrl &&
     (target.vod_play_from || '') === (f.playFrom || '')) return;

  const oldLineIdx = state.lineIdx;
  const oldEpIdx   = state.epIdx;
  const oldUrl     = state.lines[oldLineIdx]?.episodes[oldEpIdx]?.url;
  const oldTotal   = state.lines.reduce((s,l) => s + l.episodes.length, 0);

  const newLines = parseLines(target);
  if(!newLines.length) return;
  const newTotal = newLines.reduce((s,l) => s + l.episodes.length, 0);

  let li = Math.min(oldLineIdx, newLines.length - 1);
  let ei = 0, found = false;
  for(let a = 0; a < newLines.length && !found; a++){
    for(let b = 0; b < newLines[a].episodes.length; b++){
      if(oldUrl && newLines[a].episodes[b].url === oldUrl){ li = a; ei = b; found = true; break; }
    }
  }
  if(!found) ei = Math.min(oldEpIdx, (newLines[li]?.episodes.length || 1) - 1);

  state.lines   = newLines;
  state.lineIdx = li;
  state.epIdx   = ei;

  movie.vod_pic        = target.vod_pic        || movie.vod_pic;
  movie.vod_content    = target.vod_content    || movie.vod_content;
  movie.vod_score      = target.vod_score      || movie.vod_score;
  movie.vod_remarks    = target.vod_remarks    || movie.vod_remarks;
  movie.vod_play_from  = target.vod_play_from;
  movie.vod_play_url   = target.vod_play_url;
  if(target._sourceId) movie._sourceId = target._sourceId;
  if(target._source)   movie._source   = target._source;
  if(target._allSources && target._allSources.length) movie._allSources = target._allSources;

  const newFav = favEntryFrom(target);
  newFav.key     = f.key;
  newFav.addedAt = f.addedAt || Date.now();
  mutateBucket(b => {
    const idx = b.favorites.findIndex(x => x.key === f.key);
    if(idx >= 0) b.favorites[idx] = newFav;
  });

  renderLines();
  updateVideoTitle();
  const poster = $('#dPoster');
  if(movie.vod_pic) poster.src = movie.vod_pic;
  const metaParts = [
    movie.vod_score && parseFloat(movie.vod_score) > 0
      ? `<b>${parseFloat(movie.vod_score).toFixed(1)}</b> 分` : '',
    movie.vod_year || '', (movie.type_name || '').split(',')[0],
    movie.vod_area || '', movie.vod_lang || '',
  ].filter(Boolean);
  const allSources = movie._allSources || (movie._source ? [movie._source] : []);
  if(allSources.length){
    metaParts.push(`<span style="color:var(--brand);font-size:13px">来自 ${allSources.map(esc).join('、')}</span>`);
  }
  $('#dMeta').innerHTML = metaParts.join(' &nbsp;·&nbsp; ');
  $('#dDesc').textContent = String(movie.vod_content || movie.vod_blurb || movie.vod_remarks || '暂无简介')
    .replace(/<[^>]+>/g, '').trim();

  if(newTotal > oldTotal){
    toast('📺 已获取最新剧集，共 ' + newTotal + ' 集');
  } else if(newTotal !== oldTotal){
    toast('📺 播放列表已刷新（共 ' + newTotal + ' 集）');
  } else {
    toast('📺 播放列表已刷新');
  }
}
function openHistory(i){
  const h = getHistory()[i]; if(!h) return;
  openMovie(entryToMovie(h), { lineIdx: h.lineIdx || 0, epIdx: h.epIdx || 0 });
}

function togglePanel(){
  const p = $('#panel'), m = $('#panelMask');
  p.classList.toggle('open'); m.classList.toggle('open');
  if(p.classList.contains('open')){ renderApiList(); renderWebSourceList(); syncSettingsUI(); asRenderLastHint(); }
  else{ cancelApiEdit(); cancelWebEdit(); closeClearDialog(); }
}
function renderApiList(){
  const box = $('#apiList'); if(!box) return;
  const disabled = loadDisabledLines();
  let banner = '';
  if(disabled.length){
    banner = `<div class="disabled-lines-banner">
        <div class="dlb-txt">🚫 已自动禁用 ${disabled.length} 个无法播放的线路：${esc(disabled.join('、'))}</div>
        <button type="button" class="dlb-btn" onclick="clearDisabledLines(); renderApiList(); updateApiCount(); toast('已恢复全部自动禁用的线路')">恢复全部</button>
      </div>`;
  }
  if(!APIS.length){
    box.innerHTML = banner + `<div style="padding:26px 8px;text-align:center;color:var(--muted);font-size:13px">还没有数据源，请在下方添加</div>`;
  }else{
    box.innerHTML = banner + APIS.map((a, i) => `
      <div class="api-item${a.enabled ? ' on' : ''}${i === editingApiIdx ? ' editing' : ''}" onclick="toggleApi(${i})">
        <input type="checkbox" ${a.enabled ? 'checked' : ''} onclick="event.stopPropagation(); toggleApi(${i}, this.checked)">
        <div class="api-info">
          <div class="api-name">${esc(a.name)}</div>
          <div class="api-url" title="${esc(a.url)}">${esc(a.url)}</div>
        </div>
        <span class="edit" title="修改" onclick="event.stopPropagation(); editApi(${i})">✎</span>
        <span class="del" title="删除" onclick="event.stopPropagation(); delApi(${i})">✕</span>
      </div>`).join('');
  }
  updateApiCount();
}
function updateApiCount(){ const n = APIS.filter(a => a.enabled).length; const el = $('#apiCount'); if(el) el.textContent = n; }
function toggleApi(i, on){
  if(!APIS[i]) return;
  if(typeof on !== 'boolean') on = !APIS[i].enabled;
  APIS[i].enabled = on; saveApis();
  const row = $('#apiList')?.children[i];
  if(row){ row.classList.toggle('on', on); const cb = row.querySelector('input[type=checkbox]'); if(cb) cb.checked = on; }
  updateApiCount();
}
function selectAllApis(on){ APIS.forEach(a => a.enabled = on); saveApis(); renderApiList(); toast(on ? `已全选 ${APIS.length} 个数据源` : '已全部取消'); }
function resetDefaultApis(){
  if(!confirm('确定要恢复默认数据源吗？\n\n将丢弃你添加/修改的所有接口，并还原为内置默认列表与默认勾选状态。')) return;
  APIS = JSON.parse(JSON.stringify(DEFAULT_APIS)); saveApis(); cancelApiEdit(); renderApiList(); updateApiCount();
  toast('已恢复默认数据源');
}
function delApi(i){
  if(!APIS[i]) return;
  const name = APIS[i].name;
  APIS.splice(i, 1); saveApis();
  if(editingApiIdx === i) cancelApiEdit(); else if(editingApiIdx > i) editingApiIdx--;
  renderApiList(); toast('已删除：' + name);
}
function editApi(i){
  const a = APIS[i]; if(!a) return;
  editingApiIdx = i;
  $('#newName').value = a.name || '';
  $('#newUrl').value  = a.url  || '';
  if($('#newDetail')) $('#newDetail').value = a.detail || '';
  const form = $('#apiForm'); if(form) form.classList.add('editing');
  $('#addApiBtn').textContent = '✔ 保存修改';
  $('#cancelEditBtn').style.display = 'block';
  renderApiList();
  if(form) form.scrollIntoView({ behavior:'smooth', block:'nearest' });
  $('#newName').focus();
}
function cancelApiEdit(){
  editingApiIdx = -1;
  const n = $('#newName'), u = $('#newUrl'), d = $('#newDetail');
  if(n) n.value = ''; if(u) u.value = ''; if(d) d.value = '';
  const form = $('#apiForm'); if(form) form.classList.remove('editing');
  const btn = $('#addApiBtn'); if(btn) btn.textContent = '＋ 添加数据源';
  const cbtn = $('#cancelEditBtn'); if(cbtn) cbtn.style.display = 'none';
}
function addApi(){
  const name = $('#newName').value.trim();
  const rawUrl = $('#newUrl').value.trim();
  const rawDet = ($('#newDetail')?.value || '').trim();
  if(!name || !rawUrl) return toast('名称和地址都要填');
  const url = normalizeApiUrl(rawUrl);
  const detail = rawDet ? normalizeApiUrl(rawDet) : '';
  if(!url) return toast('接口地址无效');
  if(editingApiIdx > -1 && APIS[editingApiIdx]){
    if(APIS.some((a, idx) => idx !== editingApiIdx && a.url === url)) return toast('该数据源已存在');
    Object.assign(APIS[editingApiIdx], { name, url, detail }); saveApis(); cancelApiEdit(); renderApiList();
    toast('已保存修改：' + name); return;
  }
  if(APIS.some(a => a.url === url)) return toast('该数据源已存在');
  APIS.push({ id: CUSTOM_PREFIX + Date.now(), name, url, detail, enabled: true, type: '' });
  saveApis(); $('#newName').value = ''; $('#newUrl').value = ''; if($('#newDetail')) $('#newDetail').value = '';
  renderApiList(); toast('已添加：' + name);
}
function renderWebSourceList(){
  const box = $('#webList'); if(!box) return;
  if(!WEB_SOURCES.length){
    box.innerHTML = `<div style="padding:26px 8px;text-align:center;color:var(--muted);font-size:13px">还没有搜索源，请在下方添加</div>`;
  }else{
    box.innerHTML = WEB_SOURCES.map((s, i) => `
      <div class="api-item${s.enabled ? ' on' : ''}${i === editingWebIdx ? ' editing' : ''}" onclick="toggleWebSource(${i})">
        <input type="checkbox" ${s.enabled ? 'checked' : ''} onclick="event.stopPropagation(); toggleWebSource(${i}, this.checked)">
        <div class="api-info">
          <div class="api-name">${s.icon || '🔍'} ${esc(s.name)}</div>
          <div class="api-url" title="${esc(s.url)}">${esc(s.url)}</div>
        </div>
        <span class="edit" title="修改" onclick="event.stopPropagation(); editWebSource(${i})">✎</span>
        <span class="del" title="删除" onclick="event.stopPropagation(); delWebSource(${i})">✕</span>
      </div>`).join('');
  }
  updateWebCount();
}
function updateWebCount(){ const n = WEB_SOURCES.filter(s => s.enabled).length; const el = $('#webCount'); if(el) el.textContent = n; }
function toggleWebSource(i, on){
  if(!WEB_SOURCES[i]) return;
  if(typeof on !== 'boolean') on = !WEB_SOURCES[i].enabled;
  WEB_SOURCES[i].enabled = on; saveWebSources();
  const row = $('#webList')?.children[i];
  if(row){ row.classList.toggle('on', on); const cb = row.querySelector('input[type=checkbox]'); if(cb) cb.checked = on; }
  updateWebCount();
}
function selectAllWebSources(on){ WEB_SOURCES.forEach(s => s.enabled = on); saveWebSources(); renderWebSourceList(); toast(on ? `已全选 ${WEB_SOURCES.length} 个搜索源` : '已全部取消'); }
function resetWebSources(){
  WEB_SOURCES = JSON.parse(JSON.stringify(DEFAULT_WEB_SOURCES)); saveWebSources(); cancelWebEdit(); renderWebSourceList();
  toast('已恢复默认搜索源');
}
function delWebSource(i){
  if(!WEB_SOURCES[i]) return;
  const name = WEB_SOURCES[i].name;
  WEB_SOURCES.splice(i, 1); saveWebSources();
  if(editingWebIdx === i) cancelWebEdit(); else if(editingWebIdx > i) editingWebIdx--;
  renderWebSourceList(); toast('已删除：' + name);
}
function editWebSource(i){
  const s = WEB_SOURCES[i]; if(!s) return;
  editingWebIdx = i;
  $('#newWebName').value = s.name || '';
  $('#newWebUrl').value  = s.url  || '';
  const form = $('#webForm'); if(form) form.classList.add('editing');
  $('#addWebBtn').textContent = '✔ 保存修改';
  $('#cancelWebEditBtn').style.display = 'block';
  renderWebSourceList();
  if(form) form.scrollIntoView({ behavior:'smooth', block:'nearest' });
  $('#newWebName').focus();
}
function cancelWebEdit(){
  editingWebIdx = -1;
  const n = $('#newWebName'), u = $('#newWebUrl');
  if(n) n.value = ''; if(u) u.value = '';
  const form = $('#webForm'); if(form) form.classList.remove('editing');
  const btn = $('#addWebBtn'); if(btn) btn.textContent = '＋ 添加搜索源';
  const cbtn = $('#cancelWebEditBtn'); if(cbtn) cbtn.style.display = 'none';
}
function addWebSource(){
  const name = $('#newWebName').value.trim();
  let url = $('#newWebUrl').value.trim();
  if(!name || !url) return toast('名称和地址模板都要填');
  if(!url.includes('{kw}')) return toast('模板必须包含 {kw} 占位符');
  if(!/^https?:\/\//i.test(url)) url = 'https://' + url;
  if(editingWebIdx > -1 && WEB_SOURCES[editingWebIdx]){
    if(WEB_SOURCES.some((s, idx) => idx !== editingWebIdx && s.url === url)) return toast('该搜索源已存在');
    WEB_SOURCES[editingWebIdx].name = name;
    WEB_SOURCES[editingWebIdx].url  = url;
    saveWebSources(); cancelWebEdit(); renderWebSourceList();
    toast('已保存修改：' + name); return;
  }
  if(WEB_SOURCES.some(s => s.url === url)) return toast('该搜索源已存在');
  WEB_SOURCES.push({ id:'w_' + Date.now(), name, icon:'⭐', url, enabled:true, custom:true });
  saveWebSources(); $('#newWebName').value = ''; $('#newWebUrl').value = '';
  renderWebSourceList(); toast('已添加搜索源：' + name);
}

/* =========================================================
 *  ★ 自动查找可用接口
 *  思路来自 WDXwang/maccms-source-checker：
 *   1) 拉取社区清单（checked_sources.json，失败回落 libretv_apis.json）
 *   2) 在浏览器里对每个候选跑一次真实搜索（?ac=videolist&wd=），
 *      要求返回 JSON 且 list 非空，并尽量命中 .m3u8/.mp4 播放地址
 *   3) 只把实测通过的列出来，用户勾选后才写入数据源
 *  探测顺序与搜索共用同一套代理兜底：直连 → 同源 /proxy → worker
 * =======================================================*/
const AS_LAST_KEY = 'lingyuan_auto_source_last';
const AS_LIST_URLS = [
  'https://cdn.jsdelivr.net/gh/WDXwang/maccms-source-checker@main/output/checked_sources.json',
  'https://raw.githubusercontent.com/WDXwang/maccms-source-checker/main/output/checked_sources.json',
  'https://ghfast.top/https://raw.githubusercontent.com/WDXwang/maccms-source-checker/main/output/checked_sources.json',
  'https://gh-proxy.com/https://raw.githubusercontent.com/WDXwang/maccms-source-checker/main/output/checked_sources.json',
  'https://cdn.jsdelivr.net/gh/WDXwang/maccms-source-checker@main/output/libretv_apis.json',
  'https://raw.githubusercontent.com/WDXwang/maccms-source-checker/main/output/libretv_apis.json'
];
const AS_WORDS        = ['三体', '西游记'];  // 测试词池，第一个搜不到自动换下一个
const AS_CONCURRENCY  = 8;   // 同时探测的接口数
const AS_MAX_CANDIDATES = 90; // 单次最多实测的候选数（防止跑太久）
const AS_TIMEOUT      = 5000; // 单个地址超时
const AS_BUDGET       = 12000; // 单个接口的总时间预算（超出直接判失败，避免拖慢整轮）
const AS_PROXY_WORKER = 'https://lingyuan-proxy.2169215579.workers.dev/?url=';

const asState = { running:false, cancelled:false, rows:[], total:0, done:0, ok:0 };

function asProxyChain(target){
  const list = [target];
  try{
    const o = location.origin;
    if(o && o !== 'null' && /^https?:/i.test(o)) list.push(o + '/proxy?url=' + encodeURIComponent(target));
  }catch(e){}
  list.push(AS_PROXY_WORKER + encodeURIComponent(target));
  return list;
}

async function asFetchText(url, timeout){
  let last = '';
  const tries = asProxyChain(url);
  for(let i = 0; i < tries.length; i++){
    try{
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout || 12000);
      const res = await fetch(tries[i], { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(timer);
      if(!res.ok){ last = 'HTTP ' + res.status; continue; }
      const txt = await res.text();
      if(txt && txt.length > 32) return txt;
      last = '内容为空';
    }catch(e){
      last = e && e.name === 'AbortError' ? '请求超时' : ((e && e.message) || '网络错误');
    }
  }
  throw new Error(last || '无法访问');
}

// 兼容四种清单结构：数组 / {results} / {apis:[{name,api}]} / {sites:[{name,api}]}
function asParseList(raw){
  const data = JSON.parse(raw);
  const out = [];
  const add = (name, api, meta) => {
    if(!api || !/^https?:\/\//i.test(String(api))) return;
    let url = '';
    try{ url = normalizeApiUrl(api); }catch(e){ return; }
    if(!url) return;
    const clean = String(name || '')
      .replace(/[^\u4e00-\u9fa5A-Za-z0-9·\-_（）() ]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
    out.push({
      name: clean || '未命名资源',
      url,
      hint: (meta && meta.hint) || '',
      order: (meta && meta.ok ? 100000 : 0) + (meta && meta.total ? Math.min(Number(meta.total) || 0, 60000) : 0)
    });
  };
  if(Array.isArray(data)){
    data.forEach(it => it && add(it.name, it.api, {
      ok: it.status === 'ok',
      total: it.total,
      hint: it.status === 'ok' ? '清单实测通过' : ('清单标记：' + (it.status || '未知'))
    }));
  }else if(data && Array.isArray(data.results)){
    // checked_sources.json：{ updated, mode, summary, results:[{name,api,status,total,...}] }
    data.results.forEach(it => it && add(it.name, it.api, {
      ok: it.status === 'ok',
      total: it.total,
      hint: it.reason || ''
    }));
  }else if(data && Array.isArray(data.apis)){
    data.apis.forEach(it => it && add(it.name, it.api, null));
  }else if(data && Array.isArray(data.sites)){
    data.sites.forEach(it => { if(it && it.api) add(it.name, it.api, null); });
  }
  out.sort((a, b) => b.order - a.order);
  return { updated: (data && data.updated) || '', list: out };
}

function asBuildCandidates(parsed){
  const seen = new Set();
  const exist = new Set(APIS.map(a => String(a.url || '').replace(/\/+$/, '')));
  const httpsPage = location.protocol === 'https:';
  const list = [];
  let dup = 0, has = 0, insecure = 0;
  parsed.list.forEach(it => {
    const key = it.url.replace(/\/+$/, '');
    if(seen.has(key)){ dup++; return; }
    seen.add(key);
    if(exist.has(key)){ has++; return; }
    if(httpsPage && /^http:\/\//i.test(it.url)){ insecure++; return; }
    list.push(Object.assign({}, it, {
      state: 'pending', checked: false, ok: false, ms: 0, total: 0,
      playable: false, reason: '', _i: -1, _touched: false
    }));
  });
  return { list: list.slice(0, AS_MAX_CANDIDATES), dup, has, insecure, more: Math.max(0, list.length - AS_MAX_CANDIDATES) };
}

async function asTestOne(row){
  const t0 = Date.now();
  const deadline = t0 + AS_BUDGET;   // 单源总预算：超时不再纠缠，直接判失败
  let last = '无法访问';
  kwLoop:
  for(let w = 0; w < AS_WORDS.length; w++){
    if(asState.cancelled) return;
    const kw = AS_WORDS[w];
    const sep = row.url.includes('?') ? '&' : '?';
    const target = row.url + sep + 'ac=videolist&wd=' + encodeURIComponent(kw);
    const tries = asProxyChain(target);
    for(let i = 0; i < tries.length; i++){
      if(asState.cancelled) return;
      const remain = deadline - Date.now();
      if(remain < 400){ last = last || '请求超时'; break kwLoop; }
      let data = null;
      try{
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), Math.min(AS_TIMEOUT, remain));
        const res = await fetch(tries[i], { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(timer);
        if(!res.ok){ last = 'HTTP ' + res.status; continue; }
        const txt = await res.text();
        try{ data = parseApiResponse(txt); }catch(e){ data = null; }
        if(!data || !Array.isArray(data.list)){ last = '返回格式异常'; continue; }
        if(!data.list.length){ last = '搜索无结果'; continue kwLoop; }
        const rows = data.list.filter(it => it && it.vod_name);
        const playable = rows.some(it => /\.(m3u8|mp4)/i.test(String(it.vod_play_url || '')));
        row.ok = true;
        row.total = Number(data.total) || rows.length;
        row.playable = playable;
        row.kw = kw;
        row.ms = Date.now() - t0;
        row.reason = playable ? ('搜索正常 · 含可播放地址 · 测「' + kw + '」') : ('搜索正常 · 未发现 m3u8/mp4 · 测「' + kw + '」');
        return;
      }catch(e){
        last = e && e.name === 'AbortError' ? '请求超时' : ((e && e.message) || '网络错误');
      }
    }
  }
  row.ok = false;
  row.ms = Date.now() - t0;
  row.reason = last;
}

async function asRunQueue(){
  const queue = asState.rows;
  asState.total = queue.length;
  asState.done = 0;
  asState.ok = 0;
  let cursor = 0;
  const worker = async () => {
    while(!asState.cancelled){
      const i = cursor++;
      if(i >= queue.length) return;
      const row = queue[i];
      row.state = 'testing';
      asPatchRow(row);
      await asTestOne(row);
      if(asState.cancelled) return;
      row.state = row.ok ? 'ok' : 'fail';
      if(row.ok){
        asState.ok++;
        if(!row._touched) row.checked = true;
      }
      asState.done++;
      asPatchRow(row);
      asUpdateProgress();
    }
  };
  const n = Math.max(1, Math.min(AS_CONCURRENCY, queue.length));
  const workers = [];
  for(let i = 0; i < n; i++) workers.push(worker());
  await Promise.all(workers);
}

function asMsg(html, warn){
  const el = $('#asMsg'); if(!el) return;
  el.className = 'as-msg' + (warn ? ' warn' : '');
  el.innerHTML = html;
}

function asRowHTML(r){
  const cls = 'as-row' + (r.state === 'ok' ? ' ok' : r.state === 'fail' ? ' fail' : r.state === 'testing' ? ' testing' : '');
  const tagCls = r.state === 'ok' ? ' ok' : r.state === 'fail' ? ' fail' : r.state === 'testing' ? ' run' : '';
  const tagTxt = r.state === 'ok' ? ('可用 · ' + r.ms + 'ms')
    : r.state === 'fail' ? '不可用'
    : r.state === 'testing' ? '检测中…' : '排队中';
  const title = r.state === 'ok' || r.state === 'fail' ? esc(r.reason || '') : '等待检测';
  return `<div class="${cls}" data-i="${r._i}" title="${title}">
      <input type="checkbox" ${r.checked ? 'checked' : ''} ${r.state === 'ok' ? '' : 'disabled'}
             onchange="asTogglePick(${r._i}, this.checked)">
      <div class="as-info">
        <div class="as-name">${esc(r.name)}</div>
        <div class="as-url">${esc(r.url)}</div>
      </div>
      <span class="as-status${tagCls}" data-role="status">${tagTxt}</span>
    </div>`;
}

function asRenderList(){
  const box = $('#asList'); if(!box) return;
  if(!asState.rows.length){ box.innerHTML = '<div class="as-empty">没有待检测的接口</div>'; return; }
  asState.rows.forEach((r, i) => { r._i = i; });
  box.innerHTML = asState.rows.map(asRowHTML).join('');
}

function asPatchRow(row){
  if(row._i < 0) return;
  const el = document.querySelector('#asList [data-i="' + row._i + '"]');
  if(!el) return;
  el.className = 'as-row' + (row.state === 'ok' ? ' ok' : row.state === 'fail' ? ' fail' : row.state === 'testing' ? ' testing' : '');
  el.title = row.reason || '等待检测';
  const st = el.querySelector('[data-role="status"]');
  if(st){
    if(row.state === 'ok'){ st.className = 'as-status ok'; st.textContent = '可用 · ' + row.ms + 'ms'; }
    else if(row.state === 'fail'){ st.className = 'as-status fail'; st.textContent = '不可用'; }
    else if(row.state === 'testing'){ st.className = 'as-status run'; st.textContent = '检测中…'; }
  }
  const cb = el.querySelector('input[type=checkbox]');
  if(cb){ cb.disabled = row.state !== 'ok'; cb.checked = !!row.checked; }
}

function asUpdateProgress(){
  const total = asState.total || 0, done = asState.done;
  const numEl = $('#asProgressNum'), barEl = $('#asBar'), txtEl = $('#asProgressTxt');
  if(numEl) numEl.textContent = done + ' / ' + total;
  if(barEl) barEl.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  if(txtEl) txtEl.textContent = asState.running ? ('已检测 ' + done + ' 个 · 可用 ' + asState.ok + ' 个') : ('检测结束 · 可用 ' + asState.ok + ' 个');
  const okEl = $('#asOkCount'); if(okEl) okEl.textContent = asState.ok;
  const picked = asState.rows.filter(r => r.ok && r.checked).length;
  const btn = $('#asAddBtn');
  if(btn){ btn.textContent = '加入所选（' + picked + '）'; btn.disabled = !picked; }
  const sum = $('#asSummary');
  if(sum) sum.innerHTML = '共检测 <b>' + total + '</b> 个接口 · 实测可用 <b>' + asState.ok + '</b> 个 · 已勾选 <b>' + picked + '</b> 个';
}

function asTogglePick(i, on){
  const r = asState.rows[i]; if(!r) return;
  r.checked = !!on;
  r._touched = true;
  asUpdateProgress();
}

function asCheckAll(on){
  asState.rows.forEach(r => { if(r.ok){ r.checked = !!on; r._touched = true; } });
  asRenderList();
  asUpdateProgress();
}

function asRenderLastHint(){
  const el = $('#asLastHint'); if(!el) return;
  let d = null;
  try{ d = JSON.parse(localStorage.getItem(AS_LAST_KEY) || 'null'); }catch(e){}
  if(!d || !d.ts){ el.textContent = '上次查找：暂无记录'; return; }
  el.innerHTML = '上次查找：' + esc(fmtSmartTime(d.ts)) +
    ' · 实测可用 <b style="color:var(--brand)">' + (d.ok || 0) + '</b> / ' + (d.total || 0) + ' 个接口';
}

function asSaveLast(){
  try{
    localStorage.setItem(AS_LAST_KEY, JSON.stringify({ ts: Date.now(), total: asState.total, ok: asState.ok }));
  }catch(e){}
  asRenderLastHint();
}

function openAutoSourceFinder(){
  asRenderLastHint();
  const mask = $('#asMask'), dlg = $('#asDialog'), sub = $('#asSub');
  if(sub) sub.textContent = '社区清单 → 逐个实测 → 你确认后加入数据源';
  if(mask) mask.classList.add('open');
  if(dlg) dlg.classList.add('open');
  if(asState.running) return;
  startAutoSourceFinder();
}

function closeAutoSourceFinder(e){
  if(e && e.target && e.currentTarget && e.target !== e.currentTarget) return;
  if(asState.running) asState.cancelled = true;
  const mask = $('#asMask'), dlg = $('#asDialog');
  if(mask) mask.classList.remove('open');
  if(dlg) dlg.classList.remove('open');
}

function stopAutoSourceFinder(){
  if(!asState.running) return;
  asState.cancelled = true;
  toast('正在停止检测…');
}

async function startAutoSourceFinder(){
  if(asState.running) return;
  asState.running = true;
  asState.cancelled = false;
  asState.rows = [];
  asState.total = 0;
  asState.done = 0;
  asState.ok = 0;

  const listBox = $('#asList'); if(listBox) listBox.innerHTML = '';
  const tools = $('#asTools'); if(tools) tools.style.display = 'none';
  const addBtn = $('#asAddBtn'); if(addBtn){ addBtn.disabled = true; addBtn.textContent = '加入所选（0）'; }
  const stopBtn = $('#asStopBtn'); if(stopBtn) stopBtn.style.display = 'block';
  const prog = $('#asProgress'); if(prog) prog.style.display = 'block';
  const numEl = $('#asProgressNum'); if(numEl) numEl.textContent = '0 / 0';
  const barEl = $('#asBar'); if(barEl) barEl.style.width = '0%';
  const txtEl = $('#asProgressTxt'); if(txtEl) txtEl.textContent = '正在获取社区接口清单…';
  const sumEl = $('#asSummary'); if(sumEl) sumEl.textContent = '—';
  asMsg('正在从社区清单拉取候选接口，网络较慢时可能需要十几秒…');

  let parsed = null, errText = '';
  for(let i = 0; i < AS_LIST_URLS.length; i++){
    if(asState.cancelled) break;
    try{
      const raw = await asFetchText(AS_LIST_URLS[i], 12000);
      const p = asParseList(raw);
      if(p.list.length){ parsed = p; break; }
      errText = '清单目录为空';
    }catch(e){ errText = (e && e.message) || '拉取失败'; }
  }

  if(asState.cancelled || !parsed || !parsed.list.length){
    asState.running = false;
    if(stopBtn) stopBtn.style.display = 'none';
    if(prog) prog.style.display = 'none';
    if(!parsed || !parsed.list.length){
      asMsg('❌ 没能拉取到清单（' + esc(errText || '未知原因') + '）。<br>可以换网络稍后再试，或直接在「数据源」里手动添加接口。', true);
      if(sumEl) sumEl.textContent = '拉取失败';
    }else{
      asMsg('已停止。');
    }
    return;
  }

  const prep = asBuildCandidates(parsed);
  asState.rows = prep.list;

  if(!asState.rows.length){
    asState.running = false;
    if(stopBtn) stopBtn.style.display = 'none';
    if(prog) prog.style.display = 'none';
    asMsg('清单里的接口都已经在你的数据源里了（重复 ' + prep.dup + ' 个，已存在 ' + prep.has + ' 个），没有需要检测的新接口。', false);
    if(sumEl) sumEl.textContent = '没有新接口';
    return;
  }

  const parts = ['清单 <b>' + parsed.list.length + '</b> 个接口'];
  if(prep.dup) parts.push('去重 ' + prep.dup + ' 个');
  if(prep.has) parts.push('已存在 ' + prep.has + ' 个');
  if(prep.insecure) parts.push('https 下无法直连的 http 接口 ' + prep.insecure + ' 个');
  if(prep.more) parts.push('本轮暂不检测 ' + prep.more + ' 个');
  let msg = parts.join('，') + '。<br>下面开始实测 <b>' + asState.rows.length + '</b> 个接口的搜索能力';
  if(parsed.updated){
    const t = Date.parse(parsed.updated);
    if(t) msg += '（清单更新于 ' + esc(fmtSmartTime(t)) + '）';
  }
  msg += '。';
  if(SETTINGS.dataMode === 'web'){
    msg += '<br>⚠️ 当前是「网页搜索源」模式，加入后需要在「数据源」里切到苹果CMS接口才会参与搜索。';
  }
  asMsg(msg);

  const sub = $('#asSub');
  if(sub) sub.textContent = '清单 ' + parsed.list.length + ' 个候选 · 本轮实测 ' + asState.rows.length + ' 个';
  if(tools) tools.style.display = 'flex';

  asRenderList();
  asUpdateProgress();
  await asRunQueue();

  asState.running = false;
  if(stopBtn) stopBtn.style.display = 'none';
  asState.rows.sort((a, b) => (b.ok ? 1 : 0) - (a.ok ? 1 : 0) || (a.ms || 0) - (b.ms || 0));
  asRenderList();
  asUpdateProgress();
  if(!asState.cancelled){
    asSaveLast();
    if(!asState.ok) asMsg('本轮没有检测到可用接口。可能当前网络到这些接口都不通，建议开启本地代理（node server.js）后重试。', true);
  }else{
    asMsg('已停止，保留已经检测完的结果。', false);
  }
}

function asAddSelected(){
  const picked = asState.rows.filter(r => r.ok && r.checked);
  if(!picked.length) return toast('先勾选要加入的接口');
  let added = 0, skipped = 0;
  picked.forEach(r => {
    if(APIS.some(a => String(a.url || '').replace(/\/+$/, '') === r.url.replace(/\/+$/, ''))){ skipped++; return; }
    APIS.push({
      id: CUSTOM_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: r.name,
      url: r.url,
      detail: '',
      enabled: true,
      type: ''
    });
    added++;
  });
  saveApis();
  editingApiIdx = -1;
  cancelApiEdit();
  renderApiList();
  updateApiCount();
  asSaveLast();
  let msg = added ? ('✅ 已加入 ' + added + ' 个数据源，可在「数据源」里查看') : '所选接口都已在数据源里';
  if(skipped && added) msg += '（跳过重复 ' + skipped + ' 个）';
  toast(msg);
  closeAutoSourceFinder();
}

let gestureHudTimer = null;

function showGestureHud(html, autoHideMs){
  const hud = document.getElementById('gestureHud');
  if(!hud) return;
  hud.innerHTML = html;
  hud.classList.add('show');
  clearTimeout(gestureHudTimer);
  if(autoHideMs){
    gestureHudTimer = setTimeout(() => { hud.classList.remove('show'); }, autoHideMs);
  }
}
function hideGestureHudSoon(ms){
  clearTimeout(gestureHudTimer);
  gestureHudTimer = setTimeout(() => {
    const hud = document.getElementById('gestureHud');
    if(hud) hud.classList.remove('show');
  }, ms || 500);
}

function initMobileGestures(){
  const v = document.getElementById('video');
  if(!v) return;
  if(v.__gesturesBound) return;
  v.__gesturesBound = true;

  v.style.touchAction = 'none';
  v.style.webkitUserSelect = 'none';
  v.style.userSelect = 'none';
  v.style.webkitTouchCallout = 'none';

  let gs = {
    active:false, mode:'', sx:0, sy:0, st:0, half:'left',
    startTime:0, startVol:1, startBright:1, startDur:0,
    target:0, lastTap:0, tapTimer:null
  };

  function onStart(e){
    if(e.touches.length !== 1){ gs.active = false; return; }
    const t = e.touches[0], rect = v.getBoundingClientRect();
    const ty = t.clientY - rect.top;
    if(ty > rect.height * 0.78){ gs.active = false; return; }

    gs.active = true; gs.mode = '';
    gs.sx = t.clientX; gs.sy = t.clientY; gs.st = Date.now();
    gs.startTime = v.currentTime || 0;
    gs.startVol = (typeof v.volume === 'number') ? v.volume : 1;
    gs.startBright = parseFloat(v.dataset.__bright || '1') || 1;
    gs.startDur = isFinite(v.duration) ? v.duration : 0;
    gs.target = gs.startTime;
    gs.half = (t.clientX - rect.left) < rect.width / 2 ? 'left' : 'right';
  }
  function onMove(e){
    if(!gs.active || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - gs.sx, dy = t.clientY - gs.sy;

    if(!gs.mode){
      if(Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      gs.mode = Math.abs(dx) > Math.abs(dy) ? 'seek' : 'vert';
    }
    if(e.cancelable) e.preventDefault();

    const rect = v.getBoundingClientRect();

    if(gs.mode === 'seek'){
      if(gs.startDur <= 0){
        showGestureHud('<span class="gh-ic">⏳</span><span class="gh-txt">视频未就绪</span>');
        return;
      }
      const span = Math.min(gs.startDur, 600);
      let target = gs.startTime + (dx / Math.max(1, rect.width)) * span;
      target = Math.max(0, Math.min(gs.startDur, target));
      gs.target = target;

      const dir = target >= gs.startTime ? '⏩' : '⏪';
      const pct = Math.round(target / gs.startDur * 100);
      showGestureHud(
        '<span class="gh-ic">' + dir + '</span>' +
        '<span class="gh-txt">进度</span>' +
        '<span class="gh-val">' + fmtTime(target) + ' / ' + fmtTime(gs.startDur) + '</span>' +
        '<span class="gh-pct">' + pct + '%</span>'
      );
    }else{
      const ratio = -(dy / Math.max(1, rect.height));
      if(gs.half === 'left'){
        let b = gs.startBright + ratio * 1.5;
        b = Math.max(0.15, Math.min(2, b));
        v.dataset.__bright = String(b);
        v.style.filter = Math.abs(b - 1) < 0.01 ? '' : 'brightness(' + b.toFixed(2) + ')';
        showGestureHud(
          '<span class="gh-ic">☀</span>' +
          '<span class="gh-txt">亮度</span>' +
          '<span class="gh-val">' + Math.round(b * 100) + '%</span>'
        );
      }else{
        let vol = gs.startVol + ratio * 1.4;
        vol = Math.max(0, Math.min(1, vol));
        try{ v.volume = vol; v.muted = (vol <= 0.001); }catch(err){}
        showGestureHud(
          '<span class="gh-ic">' + (vol <= 0.001 ? '🔇' : '🔊') + '</span>' +
          '<span class="gh-txt">音量</span>' +
          '<span class="gh-val">' + Math.round(vol * 100) + '%</span>'
        );
      }
    }
  }

  function onEnd(e){
    if(!gs.active) return;
    gs.active = false;

    const t = e.changedTouches[0];
    const dx = t.clientX - gs.sx, dy = t.clientY - gs.sy;
    const dist = Math.sqrt(dx*dx + dy*dy), dt = Date.now() - gs.st;
    const mode = gs.mode; gs.mode = '';

    if(dist > 14 || dt > 320){
      clearTimeout(gs.tapTimer);
      gs.tapTimer = null;
      gs.lastTap = 0;
    }

    if(mode === 'seek'){
      if(gs.startDur > 0 && Math.abs(gs.target - gs.startTime) > 0.5){
        try{ v.currentTime = gs.target; }catch(err){}
        state.resumeAt = 0;
      }
      hideGestureHudSoon(450); return;
    }
    if(mode === 'vert'){
      hideGestureHudSoon(650); return;
    }

    if(dist < 14 && dt < 320){
      const now = Date.now();
      if(now - gs.lastTap < 320){
        clearTimeout(gs.tapTimer);
        gs.tapTimer = null;
        gs.lastTap = 0;
        try{
          if(v.paused){
            v.play().catch(()=>{});
            showGestureHud('<span class="gh-ic">▶</span><span class="gh-val">播放中</span>', 700);
          }else{
            v.pause();
            showGestureHud('<span class="gh-ic">❚❚</span><span class="gh-val">已暂停</span>', 700);
          }
        }catch(err){}
        _suppressVideoClick = true;
        setTimeout(() => { _suppressVideoClick = false; }, 350);
      }else{
        gs.lastTap = now;
        clearTimeout(gs.tapTimer);
        gs.tapTimer = setTimeout(() => { gs.tapTimer = null; gs.lastTap = 0; }, 320);
      }
    }
  }

  v.addEventListener('touchstart', onStart, { passive: true });
  v.addEventListener('touchmove',  onMove,  { passive: false });
  v.addEventListener('touchend',   onEnd,   { passive: false });
  v.addEventListener('touchcancel', () => { gs.active = false; gs.mode = ''; });
}
const IS_TOUCH = (() => {
  try{ return ('ontouchstart' in window) || (navigator.maxTouchPoints && navigator.maxTouchPoints > 0) || window.matchMedia('(pointer: coarse)').matches; }
  catch(e){ return 'ontouchstart' in window; }
})();

$('#kw').addEventListener('keydown', e => { if(e.key === 'Enter'){ hideSearchDrop(); doSearch(); } });
$('#kw').addEventListener('focus', renderSearchDrop);
$('#kw').addEventListener('input', renderSearchDrop);
$('#kw').addEventListener('blur', () => setTimeout(hideSearchDrop, 200));

const _doSearch = doSearch;
window.doSearch = async function(kw){
  const btn = $('#btnSearch');
  btn.disabled = true;
  const oldText = btn.textContent;
  btn.textContent = '搜索中…';
  try{ await _doSearch(kw); }
  finally{ btn.disabled = false; btn.textContent = oldText; }
};

document.addEventListener('click', function(e){
  const dl = e.target.closest('.ep-download');
  if(dl){
    e.stopPropagation();
    const epBtn = dl.closest('.ep');
    const url = epBtn && epBtn.getAttribute('data-url');
    if(url) downloadEpisode(url, null);
  }
  if(!e.target.closest('.search-wrap')) hideSearchDrop();
});

document.addEventListener('keydown', e => {
  if(e.key === 'Escape'){
    if($('#rcvCodeDialog')?.classList.contains('open')){ closeRecoveryCodeDialog(); return; }
    if($('#sqlDialog')?.classList.contains('open')){ closeSqlDialog(); return; }
    if($('#authDialog')?.classList.contains('open')){ closeAuth(); return; }
    if($('#avatarDialog')?.classList.contains('open')){ closeAvatarDialog(); return; }
    if($('#clearDialog')?.classList.contains('open')){ closeClearDialog(); return; }
    if($('#webview')?.classList.contains('open')){ closeWebView(); return; }
    hideSearchDrop();
  }
});

(function bindVideoEvents(){
  const v = document.getElementById('video'); if(!v) return;
  v.addEventListener('loadedmetadata', handleLoadedMetadata);
  v.addEventListener('timeupdate', handleTimeUpdate);
  v.addEventListener('ended', handleEnded);
  v.addEventListener('pause', saveCurrentProgress);
  v.addEventListener('seeking', () => { if(Date.now() - (state._lastSelfSeek || 0) > 900){ state.resumeAt = 0; } });
})();
document.addEventListener('keydown', function(e){
  if(!document.getElementById('view-detail')?.classList.contains('active')) return;
  const v = document.getElementById('video');
  if(!v || !v.src) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if(tag === 'input' || tag === 'textarea' || e.target.isContentEditable) return;
  switch(e.key){
    case ' ':
    case 'k':
    case 'K':
      e.preventDefault(); togglePlay(); break;
    case 'ArrowLeft':
      e.preventDefault();
      try{ v.currentTime = Math.max(0, v.currentTime - 5); }catch(err){}
      showGestureHud('<span class="gh-ic">⏪</span><span class="gh-txt">后退</span><span class="gh-val">5s</span>', 700);
      break;
    case 'ArrowRight':
      e.preventDefault();
      try{ v.currentTime = Math.min(v.duration || 0, v.currentTime + 5); }catch(err){}
      showGestureHud('<span class="gh-ic">⏩</span><span class="gh-txt">快进</span><span class="gh-val">5s</span>', 700);
      break;
    case 'ArrowUp':
      e.preventDefault();
      try{ v.volume = Math.min(1, v.volume + 0.1); v.muted = false; }catch(err){}
      showGestureHud('<span class="gh-ic">🔊</span><span class="gh-txt">音量</span><span class="gh-val">' + Math.round(v.volume*100) + '%</span>', 700);
      break;
    case 'ArrowDown':
      e.preventDefault();
      try{ v.volume = Math.max(0, v.volume - 0.1); }catch(err){}
      showGestureHud('<span class="gh-ic">🔉</span><span class="gh-txt">音量</span><span class="gh-val">' + Math.round(v.volume*100) + '%</span>', 700);
      break;
    case 'f':
    case 'F':
      e.preventDefault(); toggleFullscreen(); break;
    case 'm':
    case 'M':
      e.preventDefault();
      v.muted = !v.muted;
      showGestureHud('<span class="gh-ic">' + (v.muted ? '🔇' : '🔊') + '</span><span class="gh-val">' + (v.muted ? '静音' : '取消静音') + '</span>', 700);
      break;
    case 'n':
    case 'N':
      e.preventDefault(); playNextEpisode(); break;
    case 'Escape':
      if(isFsActive()){ e.preventDefault(); exitAnyFs(); }
      break;
  }
});
document.addEventListener('visibilitychange', () => {
  if(document.hidden && $('#view-detail').classList.contains('active')){
    const v = $('#video'); if(v && !v.paused){ try{ v.pause(); }catch(e){} }
    saveCurrentProgress();
  }
});
window.addEventListener('pagehide', stopVideo);
window.addEventListener('beforeunload', stopVideo);

document.addEventListener('keydown', e => {
  if(e.key !== 'Enter') return;
  if(!$('#authDialog')?.classList.contains('open')) return;
  if(authMode === 'recover') submitRecover(); else submitAuth();
});

(async function init(){
  if (!history.state) {
    history.replaceState({ view: 'view-home' }, '', '#view-home');
  }
  applyBackground();
  applyAutoStart();
  applyCloseAction();
  bindSettingsEvents();
  syncSettingsUI();
  applyDataMode();
  renderApiList();
  renderWebSourceList();
  updateUserBtn();
  updateAuthModeUI();
  initMobileGestures();
  initVideoControls();
  initCustomBg();

  try{
    await Promise.race([
      window.__libReady || Promise.resolve(),
      new Promise(r => setTimeout(r, 8000))
    ]);
  }catch(e){}
  initSupabaseClient();

  if(!supabaseReady && window.__libReady && typeof window.__libReady.then === 'function'){
    window.__libReady.then(() => {
      initSupabaseClient();
      if(supabaseReady && !currentUser && !isLocalMode()){
        restoreSession().then(updateUserBtn);
      }
    }).catch(()=>{});
  }

  const pref = loadAuthModePref();
  setAuthMode(pref === 'local' ? 'local' : 'cloud');
  console.log('[澪鸢] 认证模式:', AUTH_MODE);

  await restoreSession();
  updateAuthModeUI();
  updateUserBtn();
  if(currentUser && $('#view-profile')?.classList.contains('active')){
    renderProfile();
  }

  if(supabaseReady && !isLocalMode()){
    pingSupabase(6000).then(ok => {
      if(ok){
        console.log('[澪鸢] 云端连接正常');
      }else{
        console.warn('[澪鸢] 云端探测未通过（网络/代理/CORS 均可能），已保留登录态，15 秒后自动重试');
        setTimeout(() => {
          pingSupabase(6000).then(ok2 => {
            if(ok2) console.log('[澪鸢] 云端重试连接成功');
          });
        }, 15000);
      }
    });
  }
})();