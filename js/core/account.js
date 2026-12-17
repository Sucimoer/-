/* 澪鸢 · 账户数据与登录注册（从 core.js 拆出，加载顺序必须在本文件之前） */
/* =========================================================
 *  ★ 账户数据持久化：本机永久镜像 + 云端合并同步
 *  目标：收藏 / 历史 / 搜索记录永久保留，任何一层失败都不丢数据
 *   1. 所有改动先写本机镜像（localStorage，按账户 id 分库，登出也不删），再推云端
 *   2. 云端数据与镜像「合并」：按 key 取并集、时间新的优先，不再整段覆盖
 *   3. 删除 / 清空留下墓碑与时间戳，避免其它设备把删掉的记录又合并回来
 *   4. 云端写入失败自动降级重试（兼容表结构缺列），并保留待同步标记
 * =======================================================*/
const FAV_MAX    = 500;
const HIS_MAX    = 600;
const SEARCH_MAX = 200;
const TOMB_MAX   = 500;

let bucketReady = false;   // 首次加载完成前不向云端推送，避免“没读完就写空”
let needSync    = false;   // 云端是否还有未同步的改动
let _pushTimer  = null;
let _pushing    = false;
let _pushAgain  = false;

function emptyBucket(){
  return { favorites: [], history: [], searches: [], avatar: '',
           clearedHistoryAt: 0, removedFav: [], removedHis: [] };
}
function numOr0(v){ const n = Number(v); return isFinite(n) ? n : 0; }
function isLocalAccount(){ return isLocalMode() || !!(currentUser && currentUser.__local); }
function bucketStorageId(){
  if(!currentUser) return '';
  if(currentUser.__local || isLocalMode()) return 'local:' + localAccKey(userName());
  return String(currentUser.id || '');
}

function normalizeBucketData(d){
  const out = emptyBucket();
  if(!d || typeof d !== 'object') return out;
  out.favorites = Array.isArray(d.favorites) ? d.favorites.filter(x => x && x.key) : [];
  out.history   = Array.isArray(d.history)   ? d.history.filter(x => x && x.key)   : [];
  out.searches  = normalizeSearches(d.searches);
  out.avatar    = typeof d.avatar === 'string' ? d.avatar : '';
  out.clearedHistoryAt = numOr0(d.clearedHistoryAt);
  out.removedFav = Array.isArray(d.removedFav) ? d.removedFav.filter(x => x && x.key) : [];
  out.removedHis = Array.isArray(d.removedHis) ? d.removedHis.filter(x => x && x.key) : [];
  return out;
}

function readMirror(id){
  if(!id) return null;
  try{
    const raw = localStorage.getItem(USER_STORE_PREFIX + id);
    if(!raw) return null;
    return normalizeBucketData(JSON.parse(raw));
  }catch(e){ return null; }
}
function writeMirror(id, data){
  if(!id) return false;
  try{ localStorage.setItem(USER_STORE_PREFIX + id, JSON.stringify(data)); return true; }
  catch(e){ console.warn('[澪鸢] 本机数据写入失败（可能空间不足）:', e); return false; }
}

function bucketSnapshot(){
  return {
    favorites: userBucket.favorites || [],
    history:   userBucket.history || [],
    searches:  normalizeSearches(userBucket.searches),
    avatar:    userBucket.avatar || '',
    clearedHistoryAt: numOr0(userBucket.clearedHistoryAt),
    removedFav: userBucket.removedFav || [],
    removedHis: userBucket.removedHis || []
  };
}

let _mirrorWarned = false;
function persistLocal(){
  const id = bucketStorageId();
  if(!id) return false;
  let ok = writeMirror(id, bucketSnapshot());
  if(!ok){
    // 空间不够时，先丢掉「删了也能重新生成」的搜索缓存再试一次，尽量别让收藏/历史丢
    try{ if(typeof searchCacheClear === 'function') searchCacheClear(); }catch(e){}
    ok = writeMirror(id, bucketSnapshot());
  }
  if(!ok && !_mirrorWarned){
    _mirrorWarned = true;   // 只提示一次，避免每次点击都弹
    try{ if(typeof toast === 'function') toast('⚠️ 本机存储空间不足，这次的收藏/历史可能留不下来，建议清理一下浏览器空间'); }catch(e){}
  }
  if(ok) _mirrorWarned = false;
  if(ok && isLocalAccount()){
    // 兼容旧版本：本地账户再写一份老格式，便于回退旧代码
    try{
      saveLocalData(userName(), {
        favorites: userBucket.favorites, history: userBucket.history,
        searches: userBucket.searches, avatar: userBucket.avatar || ''
      });
    }catch(e){}
  }
  return ok;
}

function tombMap(list){
  const m = new Map();
  (list || []).forEach(x => { if(x && x.key) m.set(x.key, Math.max(m.get(x.key) || 0, numOr0(x.at))); });
  return m;
}
function addTomb(list, key, at){
  if(!key) return Array.isArray(list) ? list : [];
  const arr = (Array.isArray(list) ? list : []).filter(x => x && x.key !== key);
  arr.push({ key, at: at || Date.now() });
  return arr.slice(-TOMB_MAX);
}
function mergeTomb(a, b){
  const m = new Map();
  [...(a || []), ...(b || [])].forEach(x => { if(x && x.key) m.set(x.key, Math.max(m.get(x.key) || 0, numOr0(x.at))); });
  return [...m.entries()].map(([key, at]) => ({ key, at })).sort((x, y) => x.at - y.at).slice(-TOMB_MAX);
}

function mergeList(a, b, opt){
  const keyOf = opt.keyOf, tsOf = opt.tsOf, cap = opt.cap || HIS_MAX;
  const dead = opt.dead || null, floor = numOr0(opt.floor);
  const map = new Map();
  [...(a || []), ...(b || [])].forEach(it => {
    if(!it || typeof it !== 'object') return;
    const k = keyOf(it); if(!k) return;
    const ts = tsOf(it);
    if(floor && ts && ts <= floor) return;                        // 这批记录已被「清空历史」作废
    if(dead && dead.has(k) && (dead.get(k) || 0) >= ts) return;   // 已被单独删除
    const prev = map.get(k);
    if(!prev || ts >= tsOf(prev)) map.set(k, it);
  });
  return [...map.values()].sort((x, y) => tsOf(y) - tsOf(x)).slice(0, cap);
}

function mergeBuckets(a, b){
  a = normalizeBucketData(a); b = normalizeBucketData(b);
  const out = emptyBucket();
  out.clearedHistoryAt = Math.max(a.clearedHistoryAt, b.clearedHistoryAt);
  out.favorites = mergeList(a.favorites, b.favorites, {
    keyOf: x => x.key, tsOf: x => numOr0(x.addedAt), cap: FAV_MAX,
    dead: tombMap([...a.removedFav, ...b.removedFav])
  });
  out.history = mergeList(a.history, b.history, {
    keyOf: x => x.key, tsOf: x => numOr0(x.updatedAt), cap: HIS_MAX,
    dead: tombMap([...a.removedHis, ...b.removedHis]), floor: out.clearedHistoryAt
  });
  out.searches = mergeList(a.searches, b.searches, {
    keyOf: x => x.kw, tsOf: x => numOr0(x.at), cap: SEARCH_MAX
  });
  out.removedFav = mergeTomb(a.removedFav, b.removedFav);
  out.removedHis = mergeTomb(a.removedHis, b.removedHis);
  out.avatar = b.avatar || a.avatar || '';
  return out;
}

function isSchemaError(err){
  const m = String((err && (err.message || err.details || err.hint)) || '');
  return /column|does not exist|schema cache|PGRST204|invalid input syntax|Could not find/i.test(m);
}

async function cloudReadUserData(){
  if(!currentUser || isLocalAccount() || !supabaseReady) return null;
  const variants = ['*', 'favorites,history,searches,avatar', 'favorites,history'];
  for(let i = 0; i < variants.length; i++){
    try{
      const { data, error } = await sb.from('user_data')
        .select(variants[i]).eq('user_id', currentUser.id).maybeSingle();
      if(error){
        if(isSchemaError(error) && i < variants.length - 1) continue;
        console.warn('[澪鸢] 读取云端数据失败:', error.message || error);
        return null;
      }
      return data ? normalizeBucketData(data) : emptyBucket();
    }catch(e){
      console.warn('[澪鸢] 读取云端数据异常:', e);
      return null;
    }
  }
  return null;
}

async function cloudWriteUserData(snap){
  if(!currentUser || isLocalAccount() || !supabaseReady) return false;
  const variants = [
    { favorites: snap.favorites, history: snap.history, searches: snap.searches, avatar: snap.avatar, updated_at: new Date().toISOString() },
    { favorites: snap.favorites, history: snap.history, searches: snap.searches, avatar: snap.avatar },
    { favorites: snap.favorites, history: snap.history }
  ];
  for(let i = 0; i < variants.length; i++){
    const payload = variants[i];
    try{
      const { data, error } = await sb.from('user_data')
        .update(payload).eq('user_id', currentUser.id).select('user_id');
      if(error){
        if(isSchemaError(error) && i < variants.length - 1) continue;
        console.warn('[澪鸢] 云端保存失败:', error.message || error);
        return false;
      }
      if(data && data.length) return true;
      const { error: insErr } = await sb.from('user_data')
        .insert(Object.assign({ user_id: currentUser.id }, payload));
      if(insErr){
        if(isSchemaError(insErr) && i < variants.length - 1) continue;
        console.warn('[澪鸢] 云端初始化失败:', insErr.message || insErr);
        return false;
      }
      return true;
    }catch(e){
      console.warn('[澪鸢] 云端保存异常:', e);
      return false;
    }
  }
  return false;
}

async function pushUserData(){
  if(!currentUser) return false;
  persistLocal();
  if(isLocalAccount()){ needSync = false; return true; }
  if(!supabaseReady){ needSync = true; return false; }
  if(!bucketReady){ needSync = true; return false; }
  if(_pushing){ _pushAgain = true; return false; }
  _pushing = true;
  let ok = false;
  try{ ok = await cloudWriteUserData(bucketSnapshot()); }
  finally{
    _pushing = false;
    needSync = !ok;
    if(_pushAgain){ _pushAgain = false; schedulePush(300); }
  }
  return ok;
}

function schedulePush(delay){
  if(!currentUser || isLocalAccount()) return;
  clearTimeout(_pushTimer);
  _pushTimer = setTimeout(() => { _pushTimer = null; pushUserData(); }, delay == null ? 800 : delay);
}

async function saveUserData(){ return pushUserData(); }

function mutateBucket(fn){
  try{ fn(userBucket); }catch(e){ console.warn(e); }
  persistLocal();
  if(bucketReady) schedulePush();
  else needSync = true;
}

function refreshProfileIfOpen(){
  updateUserBtn();
  const pf = document.getElementById('view-profile');
  if(pf && pf.classList.contains('active')) renderProfile();
}

async function loadUserData(){
  if(!currentUser) return;
  const id = bucketStorageId();
  const metaAv = (currentUser.user_metadata && currentUser.user_metadata.avatar) || '';
  bucketReady = false;

  // 1) 本机镜像先行：即使云端读不到，也绝不显示成空白
  let mirror = readMirror(id);
  if(!mirror && isLocalAccount()){
    try{
      const legacy = loadLocalData(userName());
      if(legacy && (legacy.favorites.length || legacy.history.length || legacy.searches.length || legacy.avatar)){
        mirror = normalizeBucketData(legacy);
      }
    }catch(e){}
  }
  userBucket = mirror || emptyBucket();
  if(!userBucket.avatar) userBucket.avatar = metaAv;

  // 2) 云端数据合并进来（只增不减）
  if(!isLocalAccount()){
    if(!supabaseReady){
      needSync = true;
    }else{
      const cloud = await cloudReadUserData();
      if(cloud){
        userBucket = mergeBuckets(userBucket, cloud);
        if(!userBucket.avatar) userBucket.avatar = metaAv;
      }
      // 读取失败也保留镜像数据；两种情况都标记待同步，把本机独有的部分补回云端
      needSync = true;
    }
  }

  bucketReady = true;
  persistLocal();
  console.log('[澪鸢] 账户数据已加载:', {
    收藏: userBucket.favorites.length,
    历史: userBucket.history.length,
    数据源: isLocalAccount() ? '本机镜像' : (mirror ? '本机镜像 + 云端' : '云端')
  });
  if(needSync) schedulePush(600);
  refreshProfileIfOpen();
}

/* 网络恢复 / 回到前台 / 定时：把没同步上的改动补传，关页面前再落一次本机 */
window.addEventListener('online', () => { if(currentUser && bucketReady) pushUserData(); });
document.addEventListener('visibilitychange', () => {
  if(!document.hidden && currentUser && bucketReady && needSync) pushUserData();
});
window.addEventListener('pagehide', () => { if(currentUser) persistLocal(); });
setInterval(() => {
  if(currentUser && bucketReady && needSync && !_pushing) pushUserData();
}, 60000);

/* loadUserData 已迁移到下方「账户数据持久化」区块（本机镜像 + 云端合并） */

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
  if(btn){
    btn.innerHTML = currentUser ? avatarInner(userAvatar()) : '👤';
    btn.title = currentUser ? userName() : '个人中心';
  }
  // 手机端底部导航「我的」图标同步显示头像
  const navIc = document.getElementById('navUserIc');
  if(navIc){
    if(!navIc.dataset.defaultHtml) navIc.dataset.defaultHtml = navIc.innerHTML;
    navIc.innerHTML = currentUser ? avatarInner(userAvatar()) : navIc.dataset.defaultHtml;
  }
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

/* 收藏 / 历史只留「一条线路」的播放表，不再把全部数据源的整份播放地址塞进本地存储。
 * 原因：一部 46 集的剧单源约 2.7KB，多源合并能到 20KB+，600 条历史会直接顶爆 5MB 配额，
 * 结果就是「写不进去 → 刷新后收藏没了」。现在只存当前这条线路（够续播），
 * 单条超过 6000 字符时进一步退化成「只存当前这一集」，完整线路等打开详情时再按需补拉。 */
const PLAY_SNAPSHOT_MAX = 6000;
function slimPlaylist(m, preferIdx){
  const froms = String((m && m.vod_play_from) || '').split('$$$').filter(Boolean);
  const urls  = String((m && m.vod_play_url)  || '').split('$$$');
  if(!urls.length || !urls[0]) return { playFrom: '', playUrl: '', lineIdx: 0 };

  let idx = Number(preferIdx);
  if(!isFinite(idx) || idx < 0 || idx >= urls.length) idx = 0;
  if(!urls[idx]) idx = 0;

  const from = froms[idx] || froms[0] || (m && m._source) || '';
  let url = urls[idx] || '';

  if(url.length > PLAY_SNAPSHOT_MAX){
    // ① 优先只留「当前正在看的那一集」
    const line = (state && state.current === m) ? state.lines[state.lineIdx] : null;
    const ep = line && line.episodes && line.episodes[state.epIdx];
    if(ep && ep.url) return { playFrom: from, playUrl: (ep.name || '正片') + '$' + ep.url, lineIdx: 0 };
    // ② 没在播放就按分集下标截断，保证至少前面几集能用
    const parts = String(url).split('#');
    let acc = '';
    for(let i = 0; i < parts.length; i++){
      const next = acc ? acc + '#' + parts[i] : parts[i];
      if(next.length > PLAY_SNAPSHOT_MAX) break;
      acc = next;
    }
    url = acc || parts[0] || '';
  }
  return { playFrom: from, playUrl: url, lineIdx: 0 };
}
function getFavorites(){ return userBucket.favorites; }
function isFavorite(key){ return getFavorites().some(f => f.key === key); }
function favEntryFrom(m){
  const slim = slimPlaylist(m, 0);   // 只留一条线路，体积从 20KB+ 降到 3KB 左右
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
    playFrom:   slim.playFrom,
    playUrl:    slim.playUrl,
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
    if(b.favorites.length > FAV_MAX) b.favorites.length = FAV_MAX;
    b.removedFav = (b.removedFav || []).filter(x => x.key !== e.key);   // 重新收藏 → 撤销删除标记
  });
}
function removeFavorite(key){
  mutateBucket(b => {
    b.favorites = b.favorites.filter(f => f.key !== key);
    b.removedFav = addTomb(b.removedFav, key);   // 留删除标记，避免其它设备合并时又还原
  });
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
  const slim = slimPlaylist(m, state.lineIdx);   // 只存当前线路（体积小、仍然能续播）
  const entry = {
    key, name: m.vod_name || '未知影片', pic: m.vod_pic || '',
    year: m.vod_year || '', type: (m.type_name || '').split(',')[0] || '',
    score: m.vod_score || '', remarks: m.vod_remarks || '',
    content: String(m.vod_content || '').replace(/<[^>]+>/g,'').slice(0, 400),
    sourceId: m._sourceId || '', sourceName: m._source || '',
    playFrom: slim.playFrom, playUrl: slim.playUrl,
    magnet: m._magnet || '',
    lineIdx: slim.lineIdx, epIdx: state.epIdx,
    epName: ep.name || '', url: ep.url || '', updatedAt: Date.now()
  };
  mutateBucket(b => {
    b.history = b.history.filter(h => h.key !== key);
    b.history.unshift(entry);
    if(b.history.length > HIS_MAX) b.history.length = HIS_MAX;
    b.removedHis = (b.removedHis || []).filter(x => x.key !== key);     // 重新观看 → 撤销删除标记
  });
}
function removeHistoryAt(i){
  mutateBucket(b => {
    const h = b.history[i];
    b.history.splice(i, 1);
    if(h && h.key) b.removedHis = addTomb(b.removedHis, h.key);
  });
  renderProfileBody();
  toast('已移除该记录');
}
function clearHistory(){
  if(!confirm('确定清空全部观看历史吗？')) return;
  mutateBucket(b => {
    b.history = [];
    b.clearedHistoryAt = Date.now();   // 时间戳作废此前所有记录，其它设备也不会还原
    b.removedHis = [];
  });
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
  if(currentUser){
    persistLocal();                                   // 先落本机镜像，退出也不丢
    if(needSync && !isLocalAccount()) { try{ await pushUserData(); }catch(e){} }
  }
  if(isLocalMode() || (currentUser && currentUser.__local)){
    setLocalSessionName('');
  }else{
    try{ await sb.auth.signOut(); }catch(e){}
  }
  clearTimeout(_pushTimer); _pushTimer = null;
  bucketReady = false; needSync = false;
  currentUser = null;
  userBucket = emptyBucket();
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
    persistLocal();
    const accs = loadLocalAccounts();
    const k = localAccKey(name);
    if(accs[k]){ accs[k].avatar = userBucket.avatar; saveLocalAccounts(accs); }
    if(currentUser.user_metadata) currentUser.user_metadata.avatar = userBucket.avatar;
    updateUserBtn();
    renderProfile();
    toast('头像已更新（本地）');
    return;
  }

  if(!supabaseReady){ toast('云端未连接，头像已存本机，联网后自动同步'); return; }

  const ok = await pushUserData();

  if(userBucket.avatar && userBucket.avatar.length < 20000){
    try{
      const { data: uData, error: uErr } = await sb.auth.updateUser({
        data: { avatar: userBucket.avatar }
      });
      if(uErr){
        console.warn('user_metadata 保存头像失败:', uErr);
      }else if(uData && uData.user){
        currentUser = uData.user;
      }
    }catch(e){ console.warn('user_metadata 保存头像异常:', e); }
  }

  updateUserBtn();
  renderProfile();
  toast(ok ? '头像已更新' : '头像已存本机，云端同步稍后自动重试');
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