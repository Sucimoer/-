/* 澪鸢 · 个人中心、数据源设置、自动找源、手势与首页轮播 */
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
    : isLocalAccount()
      ? '本地账户 · 数据永久保存在本机'
      : !supabaseReady
        ? '云端未连接 · 数据已存本机，联网后自动同步'
        : (needSync ? '已存本机 · 云端同步中' : '数据已云端同步');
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

async function refreshFavoritePlaylist(movie, f, silent){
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

  if(!silent){
    if(newTotal > oldTotal){
      toast('📺 已获取最新剧集，共 ' + newTotal + ' 集');
    } else if(newTotal !== oldTotal){
      toast('📺 播放列表已刷新（共 ' + newTotal + ' 集）');
    } else {
      toast('📺 播放列表已刷新');
    }
  }
}
function openHistory(i){
  const h = getHistory()[i]; if(!h) return;
  const movie = entryToMovie(h);
  openMovie(movie, { lineIdx: h.lineIdx || 0, epIdx: h.epIdx || 0 });
  // 历史里只留了一条线路（为了省本机空间），打开后静默补全其它线路，
  // 这样这条线路失效时依然能自动换源，体验和以前一致
  if(h.playUrl && h.playUrl.indexOf('$$$') < 0 && h.sourceId){
    setTimeout(() => { if(state.current === movie) refreshFavoritePlaylist(movie, h, true); }, 400);
  }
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
        <div class="dlb-txt">⏸ 已暂停 ${disabled.length} 个连续播放失败的线路（7 天后自动恢复）：${esc(disabled.join('、'))}</div>
        <button type="button" class="dlb-btn" onclick="clearDisabledLines(); renderApiList(); updateApiCount(); toast('已恢复全部线路')">立即恢复</button>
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
  // 首屏就落在首页时补上 on-home：否则导航栏是占位置的实心条，Banner 撑不到整屏
  (function(){
    const av = document.querySelector('.view.active');
    if (!av || av.id === 'view-home') {
      if (typeof applyView === 'function') applyView('view-home');
      else document.body.classList.add('on-home');
    }
  })();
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

/* =========================================================
 *  首页轮播 Banner（对标站点首页大图：背景群像 + 标签/标题/简介
 *  + 底部海报名片条 + 左右箭头 + 自动轮播）
 *  片单在这里改：每张名片的 title / tags / desc / bg(背景图) / thumb(名片图)。
 *  点击名片 → 搜索该片并进入首个匹配资源播放；大字标题不可点击。
 * =======================================================*/
const HERO_SLIDES = [
  {
    title: 'NO GAME NO LIFE 游戏人生',
    tags: ['奇幻', '智斗', '架空', '穿越', '9.9分'],
    desc: '尼特族又闭门不出，但是在网络上甚至被当作都市传说口耳相传的天才玩家兄妹·空和白。将世界称为“垃圾游戏”的这两个人某一天被自称“神”的少年召唤到了异世界。那里是被神明禁止了战争，“一切交由游戏来决定”的世界——没错，就连国境线也是一样。被其他种族逼入绝境，只剩下最后一座都市的‘人类种<Imanity>’。空和白，两名废人兄妹到底能否在异世界成为‘人类的救世主’？——“那么，让我们开始游戏吧！”',
    bg: 'picture/游戏人生.webp',
    thumb: 'picture/游戏人生-thumb.webp',
    pos: '22% center'
  },
  {
    title: '约会大作战',
    tags: ['动画', '热血', '9.9分'],
    desc: '故事是讲述一名普通的高中二年级生五河士道，突然在某一天遇上了一场大爆炸，而在这场大爆炸之中竟然出现一名身穿盔甲手持大剑的神秘美少女。原来这名少女的真正身份是“精灵”，是会给世界带来毁灭性灾难的存在，她的再次出现，将会给地球带来毁灭性的未来！然而主人公士道却有方法阻止世界毁灭，这个唯一能够阻止世界毁灭的方法就是——要与她约会！',
    bg: 'picture/约会大作战.webp',
    thumb: 'picture/约会大作战-thumb.webp',
    pos: '52% center'
  },
  {
    title: '埃罗芒阿老师',
    tags: ['轻小说改', '动画', '搞笑', '恋爱', '9.9分'],
    desc: '高中生兼小说作家的“和泉正宗”（笔名：和泉征宗）有个家里蹲的妹妹“和泉纱雾”。一年前才成为家人的她，却完全不走出居室，并也用力踩踏地板，要我帮她准备食物。为了这段称不上“兄妹”的关系，正宗得想个办法让她自己走出居室才行，因为两人已是目前仅存能相依为命的“家人”……至于正宗的搭挡插画家“煽情漫画老师”，是个能够画出非常棒煽情图的可靠伙伴。虽然双方并没见过面，但我一直很感谢他！只是在某一天，正宗突然发现到一个冲击事实，那就是“煽情漫画老师”其实就是纱雾！？',
    bg: 'picture/埃罗芒阿老师.webp',
    thumb: 'picture/埃罗芒阿老师-thumb.webp',
    pos: '50% center'
  }
 ];

const heroState = { idx: 0, timer: null, timerSec: 5000 };

function initHomeBanner(){
  const stage = $('#hbStage');
  const tagsBox = $('#hbTags');
  const titleEl = $('#hbTitle');
  const descEl = $('#hbDesc');
  const thumbsBox = $('#hbThumbs');
  if(!stage || !tagsBox || !titleEl || !descEl || !thumbsBox) return;

  // 背景层：只有第一张在首屏加载，其余等切到时再挂 background-image
  // （三张 1920×1080 图一起下载会让首屏多出 2MB，改为按需加载后首屏只下一次）
  stage.innerHTML = HERO_SLIDES.map((s, i) =>
    i === 0
      ? `<div class="hb-slide on" style="background-image:url('${s.bg}');background-position:${s.pos || 'center'}"></div>`
      : `<div class="hb-slide" data-bg="${esc(s.bg)}" data-pos="${esc(s.pos || 'center')}"></div>`
  ).join('');

  function applySlideBg(i){
    const el = stage.querySelectorAll('.hb-slide')[i];
    if(el && el.dataset.bg){
      el.style.backgroundImage = "url('" + el.dataset.bg + "')";
      if(el.dataset.pos) el.style.backgroundPosition = el.dataset.pos;
      el.removeAttribute('data-bg');
      el.removeAttribute('data-pos');
    }
  }
  // 提前把「下一张」解码好，切换时不会出现空白闪一下
  function prefetchSlide(i){
    const s = HERO_SLIDES[(i + HERO_SLIDES.length) % HERO_SLIDES.length];
    if(!s || !s.bg) return;
    const img = new Image();
    img.decoding = 'async';
    img.src = s.bg;
  }

  // 底部名片条
  thumbsBox.innerHTML = HERO_SLIDES.map((s, i) =>
    `<div class="hb-thumb${i === 0 ? ' on' : ''}" data-i="${i}" title="${esc(s.title)}">
       <img src="${s.thumb}" alt="" loading="lazy" onerror="this.parentElement.style.background='rgba(255,255,255,.06)'">
       <span class="ht-name">${esc(s.title)}</span>
     </div>`
  ).join('');

  function render(){
    const s = HERO_SLIDES[heroState.idx];
    stage.querySelectorAll('.hb-slide').forEach((el, i) => el.classList.toggle('on', i === heroState.idx));
    tagsBox.innerHTML = s.tags.map((t) =>
      `<span class="${/分/.test(t) ? 'score' : ''}">${esc(t)}</span>`
    ).join('');
    titleEl.textContent = s.title;
    descEl.textContent = s.desc;
    thumbsBox.querySelectorAll('.hb-thumb').forEach((el, i) => el.classList.toggle('on', i === heroState.idx));
    // 让当前名片滚动到可视区域
    const on = thumbsBox.querySelector('.hb-thumb.on');
    if(on) on.scrollIntoView({behavior:'smooth', inline:'center', block:'nearest'});
  }

  function go(i){
    heroState.idx = (i + HERO_SLIDES.length) % HERO_SLIDES.length;
    applySlideBg(heroState.idx);
    prefetchSlide(heroState.idx + 1);
    render(); heroRestartTimer();
  }
  function next(){ go(heroState.idx + 1); }
  function prev(){ go(heroState.idx - 1); }

  // 箭头切换
  const prevBtn = $('#hbPrev'), nextBtn = $('#hbNext');
  if(prevBtn) prevBtn.addEventListener('click', prev);
  if(nextBtn) nextBtn.addEventListener('click', next);

  // 点击名片：搜索该片并进入首个匹配资源播放
  function openHeroMovie(slide){
    if(!slide || !slide.title) return;
    heroStopTimer();
    const onDone = () => {
      window.removeEventListener('lingyuan:searchdone', onDone);
      if(state.results && state.results.length){
        openMovie(state.results[0], {});
      }
    };
    window.addEventListener('lingyuan:searchdone', onDone);
    doSearch(slide.title);
  }

  // 名片点击：未选中时先切换到该名片；已选中时再点才进入资源播放
  thumbsBox.addEventListener('click', e => {
    const t = e.target.closest('.hb-thumb');
    if(!t) return;
    const i = Number(t.dataset.i);
    if(i === heroState.idx){ openHeroMovie(HERO_SLIDES[i]); }
    else { go(i); }
  });

  // 自动轮播：每 5 秒切换；封面为全屏，不做悬停暂停，避免定时器被永久掐停
  function heroStopTimer(){ if(heroState.timer){ clearInterval(heroState.timer); heroState.timer = null; } }
  function heroRestartTimer(){ heroStopTimer(); heroState.timer = setInterval(next, heroState.timerSec); }

  render();
  document.body.classList.add('on-home');
  heroRestartTimer();
  // 首屏关键请求结束后，再悄悄准备第二张，不跟首屏抢带宽
  (window.requestIdleCallback || function (fn) { setTimeout(fn, 1200); })(function () {
    prefetchSlide(1);
  });
}

document.addEventListener('DOMContentLoaded', initHomeBanner);