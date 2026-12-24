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
/* 账户数据本机镜像（永久保留，按账户 id 分库，不随登录/登出清空） */
const USER_STORE_PREFIX = 'lingyuan_user_store_v1::';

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

const LS_KEY           = 'yingchao_apis_v5';
const CUSTOM_PREFIX    = 'custom_';
const DEFAULT_API_PATH = 'api.php/provide/vod/';

const DEFAULT_APIS = [
  // ══ A 组：本地实测可用（2026-12-11 复测）══
  // 无尽资源 === 风车动漫(crcef.com.cn) 的主片源，vod_play_from 原值就是 wjm3u8，12.7 万条
{ id:'yhdm',   name:'樱花动漫',     url:'https://www.odcoc.net/api.php/provide/vod/', enabled:true,  detail:'' },
  { id:'wujin',   name:'无尽资源',     url:'https://api.wujinapi.com/api.php/provide/vod/', enabled:true,  detail:'' },
  { id:'wujin_bk',name:'无尽资源(备)', url:'https://api.wujinapi.me/api.php/provide/vod/',  enabled:false, detail:'' },
  { id:'zy360',   name:'360资源',      url:'https://360zy.com/api.php/provide/vod/',       enabled:true,  detail:'' },
  // ══ B 组：海外环境(Render)可用；国内直连会被 DNS 污染/SNI 阻断，本地测不通不代表源挂了 ══
  { id:'dyttzy',  name:'电影天堂',     url:'https://caiji.dyttzyapi.com/api.php/provide/vod/', enabled:true, detail:'' },
  { id:'ruyi',    name:'如意资源',     url:'https://cj.rycjapi.com/api.php/provide/vod/',      enabled:true, detail:'' },
  { id:'bfzy',    name:'暴风资源',     url:'https://bfzyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'tyyszy',  name:'天翼影视',     url:'https://tyyszy.com/api.php/provide/vod/',          enabled:true, detail:'' },
  { id:'lzi',     name:'量子资源',     url:'https://lzizy.net/api.php/provide/vod/',           enabled:true, detail:'' },
  { id:'ffzy',    name:'非凡资源',     url:'https://api.ffzyapi.com/api.php/provide/vod/',     enabled:true, detail:'' },
  { id:'huya',    name:'虎牙资源',     url:'https://www.huyaapi.com/api.php/provide/vod/',     enabled:true, detail:'' },
  { id:'baidu',   name:'百度云资源',   url:'https://api.apibdzy.com/api.php/provide/vod/',     enabled:true, detail:'' },
  { id:'jisu',    name:'极速资源',     url:'https://jszyapi.com/api.php/provide/vod/',         enabled:true, detail:'' },
  { id:'uku',     name:'U酷资源',      url:'https://api.ukuapi.com/api.php/provide/vod/',      enabled:true, detail:'' },
  // ══ C 组：已停运/域名失效，默认关闭；保留 id 以免旧配置里的自定义项失联 ══
  { id:'zuid',    name:'最大资源',     url:'https://zuidazy.com/api.php/provide/vod/',      enabled:false, detail:'' },
  { id:'heimuer', name:'黑木耳',       url:'https://json.heimuer.xyz/api.php/provide/vod/', enabled:false, detail:'' },
  { id:'wolong',  name:'卧龙资源',     url:'https://wolongzy.net/api.php/provide/vod/',     enabled:false, detail:'' },
  { id:'mozhua',  name:'魔爪资源',     url:'https://mozhuazy.com/api.php/provide/vod/',     enabled:false, detail:'' },
  { id:'subo',    name:'速播资源',     url:'https://subo.xyz/api.php/provide/vod/',         enabled:false, detail:'' },
  { id:'ikun',    name:'爱坤资源',     url:'https://ikunzyapi.com/api.php/provide/vod/',    enabled:false, detail:'' },
  { id:'dbzy',    name:'豆瓣资源',     url:'https://dbzyapi.com/api.php/provide/vod/',      enabled:false, detail:'' },
  { id:'mdzy',    name:'魔都资源',     url:'https://mdzyapi.com/api.php/provide/vod/',         enabled:false, detail:'' },
  { id:'yinghua', name:'樱花资源',     url:'https://yhzyapi.com/api.php/provide/vod/',      enabled:false, detail:'' },
  { id:'wwzy',    name:'旺旺资源',     url:'https://wwzyapi.com/api.php/provide/vod/',      enabled:false, detail:'' },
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
// App 视频源：走服务端 /api/app/*，在平台自己的数据库里搜索并解析官方流
const DEFAULT_WEB_SOURCES = [
  { id:'w_iqiyi',    name:'爱奇艺',    icon:'🟩', provider:'iqiyi',    url:'https://so.iqiyi.com/so/q_{kw}',                          enabled:true },
  { id:'w_tencent',  name:'腾讯视频',  icon:'🟦', provider:'tencent',  url:'https://v.qq.com/x/search/?q={kw}',                       enabled:true },
  { id:'w_youku',    name:'优酷',      icon:'🟧', provider:'youku',    url:'https://so.youku.com/search_video/q_{kw}',                enabled:true },
  { id:'w_mgtv',     name:'芒果TV',    icon:'🟨', provider:'mgtv',     url:'https://so.mgtv.com/so?k={kw}',                           enabled:true },
  { id:'w_bilibili', name:'哔哩哔哩',  icon:'📺', provider:'bilibili', url:'https://search.bilibili.com/all?keyword={kw}',            enabled:true },
  { id:'w_sohu',     name:'搜狐视频',  icon:'🎥', provider:'sohu',     url:'https://search.sohu.com/?keyword={kw}',                   enabled:true },
  { id:'w_migu',     name:'咪咕视频',  icon:'📱', provider:'migu',     url:'https://www.miguvideo.com/p/search?keyword={kw}',         enabled:true },
  { id:'w_m1905',    name:'1905电影网',icon:'🎞️', provider:'m1905',    url:'https://www.1905.com/search/?q={kw}',                     enabled:true },
  { id:'w_cctv',     name:'央视网',    icon:'📡', provider:'cctv',     url:'https://search.cctv.com/search.php?qtext={kw}',           enabled:true },
  { id:'w_pptv',     name:'PP视频',    icon:'▶️', provider:'pptv',     url:'https://search.pptv.com/s_video?kw={kw}',                 enabled:true },
  { id:'w_all',      name:'聚合搜索',  icon:'⚡', provider:'*',        url:'',                                                         enabled:true }
];
let WEB_SOURCES = loadWebSources();
function loadWebSources(){
  try{
    const raw = JSON.parse(localStorage.getItem(WEB_LS_KEY) || 'null');
    // 旧版是 {kw} 网页搜索模板，没有 provider 字段；整批替换为新的 App 视频源
    if(Array.isArray(raw) && raw.length && raw.every(s => s && s.provider)) return raw;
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
