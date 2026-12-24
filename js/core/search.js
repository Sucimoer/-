/* 澪鸢 · 搜索与线路：结果规范化、聚合搜索、详情补拉、播放与下载 */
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



/* =========================================================
 *  App 视频源模式：走服务端 /api/app/search 在平台数据库里搜索，
 *  点开卡片后 /api/app/resolve 解析出官方直链（m3u8/mp4）直接播放。
 * =======================================================*/
async function fetchAppSearch(provider, kw, signal){
  const r = await fetch('/api/app/search?provider=' + encodeURIComponent(provider) + '&kw=' + encodeURIComponent(kw), { cache:'no-store', signal });
  const j = await r.json();
  if(!j || !j.ok) throw new Error((j && j.error) || '搜索失败');
  return j;
}
async function fetchAppResolve(it){
  const qs = 'provider=' + encodeURIComponent(it.provider || '') +
    '&id=' + encodeURIComponent(it.id || '') +
    '&url=' + encodeURIComponent(it.pageUrl || '');
  const r = await fetch('/api/app/resolve?' + qs, { cache:'no-store' });
  return r.json();
}
async function doWebSearch(kw){
  showView('view-results');
  const conf = WEB_SOURCES.filter(s => s.enabled);
  if(!conf.length){
    $('#resultMeta').innerHTML = '';
    $('#resultBody').innerHTML = `<div class="empty"><div class="big">🔌</div><h3>还没有启用任何 App 视频源</h3><p>点右上角 ⚙ 设置 → 数据源，勾选平台通道</p></div>`;
    return;
  }
  let providers = conf.filter(s => s.provider && s.provider !== '*').map(s => ({ id:s.provider, name:s.name }));
  if(conf.some(s => s.provider === '*')){
    try{
      const pr = await fetch('/api/app/providers', { cache:'no-store' });
      const pj = await pr.json();
      if(pj && pj.ok && Array.isArray(pj.providers)){
        pj.providers.forEach(p => { if(!providers.some(x => x.id === p.id)) providers.push({ id:p.id, name:p.name }); });
      }
    }catch(e){}
  }
  if(!providers.length){ $('#resultBody').innerHTML = `<div class="empty"><div class="big">⚠️</div><h3>没有可用的平台通道</h3></div>`; return; }

  if(currentSearchController) currentSearchController.abort();
  currentSearchController = new AbortController();
  const signal = currentSearchController.signal;
  state.keyword = kw; state.results = [];
  state.resultFilterSource = ''; state.resultSort = state.resultSort || 'relevance';

  $('#resultMeta').innerHTML = `<span>正在平台数据库中搜索 <b>${esc(kw)}</b> …（${providers.length} 个通道）</span>`;
  $('#resultBody').innerHTML = `<div class="loading"><div class="spinner"></div><span>正在并发查询 ${providers.map(p => esc(p.name)).join('、')} …</span></div>`;

  // 同一平台内按标题去重，平台之间同名作品合并成一张卡片（多通道备选）
  const map = new Map();
  const hits = new Set();
  let done = 0;
  function merge(provider) {
    return function (items) {
      (items || []).forEach(it => {
        if(!it || !it.vod_name) return;
        const key = normalizeMovieName(it.vod_name);
        let m = map.get(key);
        const appItem = { provider: provider.id, name: provider.name, id: it.vod_id || '', pageUrl: it._pageUrl || '' };
        if(!m){
          m = Object.assign({}, it, {
            _source: provider.name,
            _appProvider: provider.id,
            _appItems: [appItem],
            _allSources: [provider.name]
          });
          map.set(key, m);
        }else{
          if(!m._allSources.includes(provider.name)) m._allSources.push(provider.name);
          if(!m._appItems.some(x => x.provider === provider.id && x.pageUrl === appItem.pageUrl)) m._appItems.push(appItem);
          if(!m.vod_pic && it.vod_pic) m.vod_pic = it.vod_pic;
          if(!m.vod_content && it.vod_content) m.vod_content = it.vod_content;
          if(!m.vod_year && it.vod_year) m.vod_year = it.vod_year;
          if(!m.vod_remarks && it.vod_remarks) m.vod_remarks = it.vod_remarks;
        }
        hits.add(provider.name);
      });
    };
  }
  const tasks = providers.map(async p => {
    try{
      const j = await fetchAppSearch(p.id, kw, signal);
      if(signal.aborted) return;
      merge(p)(j.list || []);
    }catch(e){}
    done++;
  });
  await Promise.allSettled(tasks);
  if(signal.aborted) return;

  let list = [...map.values()];
  if(!list.length){
    $('#resultMeta').innerHTML = '';
    $('#resultBody').innerHTML = `<div class="empty"><div class="big">🎬</div><h3>各平台都没有找到「${esc(kw)}」</h3><p>换个关键词，或稍后再试（部分平台搜索接口会限流）</p></div>`;
    return;
  }
  sortResultList(list);
  state.results = list;
  const srcList = [...hits];
  $('#resultMeta').innerHTML =
    `<span>共找到 <b>${list.length}</b> 部作品 · 已查询 <b>${done}/${providers.length}</b> 个平台通道</span>
     <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px">
       <span style="font-size:12px;color:var(--muted)">来源</span>
       ${srcList.map(s => `<button class="result-tool-btn${state.resultFilterSource === s ? ' active' : ''}" data-src="${esc(s)}">${esc(s)}</button>`).join('')}
     </div>`;
  $('#resultMeta').onclick = function(e){
    const b = e.target.closest('[data-src]');
    if(!b) return;
    state.resultFilterSource = state.resultFilterSource === b.dataset.src ? '' : b.dataset.src;
    const shown = state.resultFilterSource
      ? state.results.filter(m => (m._allSources || []).includes(state.resultFilterSource))
      : state.results;
    $('#resultBody').innerHTML = `<div class="grid">${shown.map((m) => renderCard(m, state.results.indexOf(m))).join('')}</div>`;
    $('#resultMeta').querySelectorAll('[data-src]').forEach(el => el.classList.toggle('active', el.dataset.src === state.resultFilterSource));
  };
  $('#resultBody').innerHTML = `<div class="grid">${state.results.map((m, i) => renderCard(m, i)).join('')}</div>`;
}
/* 直达平台搜索页（备用入口：解析失败时可手动去官方站看） */
function openWebSource(provider){
  const kw = state.keyword || $('#kw').value.trim(); if(!kw) return toast('请先输入关键词');
  const url = 'https://so.iqiyi.com/so/q_' + encodeURIComponent(kw);
  window.open(url, '_blank', 'noopener');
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
  if(!m) return null;
  // App 视频源：让服务端解析平台官方流，拿到 m3u8/mp4 直接喂给播放器
  if(m._appItems && m._appItems.length){
    // 多通道并行解析：谁先出直链用谁，避免第一条失效把整张卡片拖死
    const attempts = m._appItems.map(it => fetchAppResolve(it).then(j => ({ j, it })).catch(() => null));
    let first = null;
    try{
      first = await Promise.any(attempts.map(p => p.then(x => {
        if(x && x.j && x.j.ok && x.j.url) return x;
        throw new Error('resolve failed');
      })));
    }catch(e){ first = null; }
    if(first){
      const { j, it } = first;
      const name = (j.name || it.name || 'App源') + '·直连';
      const playUrl = (j.type === 'hls' && !/\.m3u8(\?|#|$)/i.test(j.url)) ? (j.url + '#.m3u8') : j.url;
      return {
        vod_play_url: '正片$' + playUrl,
        vod_play_from: name,
        vod_pic: m.vod_pic, vod_content: m.vod_content,
        vod_year: m.vod_year, vod_remarks: m.vod_remarks,
        _source: j.name || it.name || 'App源'
      };
    }
    return null;
  }
  if(!m.vod_id) return null;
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
  const needDetail = !state.lines.length && (m.vod_id || (m._appItems && m._appItems.length));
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
    if(isLineDisabled(name)) return; // 【暂停中的线路】全局跳过
    const raw = urls[i] || '';
    // 分集命名：源里写了名字就用源的；没写就按「本线路内的第几集」顺延编号。
    // 不能用线路下标 i —— 那样整条线路的集数会全叫「第N集」（N = 线路序号）。
    let epNo = 0;
    const nextEpName = () => '第' + (++epNo) + '集';
    const episodes = raw.split('#').map(seg => {
      const p = seg.split('$');
      if(p.length >= 2){
        const nm = p[0].trim();
        const u  = p.slice(1).join('$').trim();   // 链接本身带 $ 也不会被截断
        if(!u) return null;                        // 只丢「没有链接」的脏数据
        return { name: nm || nextEpName(), url: u };
      }
      const u = p[0].trim();
      if(/^https?:|^magnet:/.test(u)) return { name: nextEpName(), url: u };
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
  document.querySelectorAll('#epGrid .ep').forEach((el, k) => { el.classList.toggle('playing', k === epIdx); });
  document.querySelectorAll('.line-tab').forEach((el, k) => { el.classList.toggle('active', k === lineIdx); });
    updateVideoTitle(); playVideo(ep.url); recordHistory();
  $('.player-wrap').scrollIntoView({ behavior:'smooth', block:'start' });
}
function hasNextEpisode(){ const line = state.lines[state.lineIdx]; return !!(line && (state.epIdx + 1) < line.episodes.length); }
function playNextEpisode(){ if(!hasNextEpisode()){ toast('已经是最后一集了'); return; } playEpisode(state.lineIdx, state.epIdx + 1); }

/* 下一集预连接（预连接 / DNS 预取）：只让浏览器提前把「域名 → IP → TCP → TLS」
 * 这几步做完，一个字节的正片内容都不下载，所以不会和当前集抢带宽。
 * - 片尾前 35 秒：只做 dns-prefetch（DNS 结果缓存时间长，提前问好不亏）
 * - 片尾前 12 秒：再加 preconnect（浏览器空闲连接一般只保留十几秒，太早连也会被回收）
 * - 下一集和当前集同域名时跳过（连接本来就是热的）
 * 旧实现是 fetch(no-cors, no-store) 直接把地址拉一遍：mp4 直链等于把整集下载，
 * m3u8 每次分片地址都变又预热不到，纯白烧流量，已废弃。 */
const _preLinked = { dns: new Set(), connect: new Set() };
function preconnectNextEpisode(kind){
  if(SETTINGS.autoNext === false) return;
  const line = state.lines[state.lineIdx];
  const ep = line && line.episodes[state.epIdx + 1];
  if(!ep || !ep.url || !/^https?:/i.test(ep.url)) return;   // 磁力 / 离线地址没有可预连的域名
  if(!document.head) return;

  let origin = '';
  try{ origin = new URL(ep.url).origin; }catch(e){ return; }
  if(!origin || origin === location.origin) return;
  try{
    if(state.currentUrl && new URL(state.currentUrl).origin === origin) return;
  }catch(e){}

  const wantDns = !_preLinked.dns.has(origin) && _preLinked.dns.size < 20;
  const wantConnect = kind === 'connect' && !_preLinked.connect.has(origin) && _preLinked.connect.size < 20;
  if(!wantDns && !wantConnect) return;                      // 已经连过 / 长剧集不无限往 head 里堆 <link>

  const add = (rel, cross) => {
    const l = document.createElement('link');
    l.rel = rel;
    l.href = origin;
    if(cross) l.crossOrigin = 'anonymous';
    document.head.appendChild(l);
  };
  if(wantDns){ add('dns-prefetch', false); _preLinked.dns.add(origin); }
  if(wantConnect){ add('preconnect', true); _preLinked.connect.add(origin); }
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
  clearLineFail(name);   // 能正常播就算这条线路没问题，连续失败计数清零
}
function recordLineFail(name){
  if(!name) return;
  const p = loadLinePrefs();
  const rec = p[name] || { ok: 0, fail: 0 };
  rec.fail = (rec.fail || 0) + 1; rec.last = Date.now();
  p[name] = rec; saveLinePrefs(p);
}

/* =========================================================
 *  ★ 播放失败自动保护线路：连续失败才暂停，且会自动恢复
 *    - 同一条线路 24 小时内连续失败 3 次，才暂停它（一次网络抖动不算）
 *    - 暂停 7 天后自动恢复，不需要用户清缓存
 *    - 旧版本留下的永久黑名单会在下次读取时补上到期时间，一周内自然清空
 *    - 设置页仍可「一键恢复全部」
 * =======================================================*/
const lineSourceMap = {};      // 线路名 -> 数据源 id（fetchOne 时登记）
const DISABLED_LINES_KEY = 'lingyuan_disabled_lines_v1';   // 线路名数组（兼容旧版格式）
const DISABLED_UNTIL_KEY = 'lingyuan_disabled_until_v1';   // 线路名 -> 到期时间戳
const LINE_FAIL_KEY      = 'lingyuan_line_fail_v1';        // 线路名 -> { n: 连续失败次数, ts: 最后失败时间 }
const LINE_FAIL_LIMIT    = 3;                              // 连续失败几次才暂停
const LINE_DISABLE_DAYS  = 7;                              // 暂停几天后自动恢复
const LINE_FAIL_RESET_MS = 24 * 3600 * 1000;               // 超过 24 小时没再失败，计数清零

function loadDisabledLines(){
  let list = [];
  try{ list = JSON.parse(localStorage.getItem(DISABLED_LINES_KEY) || '[]') || []; }catch(e){ list = []; }
  if(!Array.isArray(list)) return [];
  let until = {};
  try{ until = JSON.parse(localStorage.getItem(DISABLED_UNTIL_KEY) || '{}') || {}; }catch(e){ until = {}; }
  const now = Date.now();
  const alive = [];
  let changed = false;
  list.forEach(name => {
    if(!name || typeof name !== 'string') return;
    let t = Number(until[name]) || 0;
    if(!t){ t = now + LINE_DISABLE_DAYS * 86400000; until[name] = t; changed = true; }  // 旧数据补到期时间
    if(t > now) alive.push(name);
    else{ delete until[name]; changed = true; }
  });
  if(changed){
    try{ localStorage.setItem(DISABLED_LINES_KEY, JSON.stringify(alive)); }catch(e){}
    try{ localStorage.setItem(DISABLED_UNTIL_KEY, JSON.stringify(until)); }catch(e){}
  }
  return alive;
}
function saveDisabledLines(list){ try{ localStorage.setItem(DISABLED_LINES_KEY, JSON.stringify(list)); }catch(e){} }
function isLineDisabled(name){ return loadDisabledLines().includes(name); }

function disableLine(name, days){
  if(!name) return;
  const list = loadDisabledLines();
  if(!list.includes(name)) list.push(name);
  saveDisabledLines(list);
  let until = {};
  try{ until = JSON.parse(localStorage.getItem(DISABLED_UNTIL_KEY) || '{}') || {}; }catch(e){ until = {}; }
  until[name] = Date.now() + (days || LINE_DISABLE_DAYS) * 86400000;
  try{ localStorage.setItem(DISABLED_UNTIL_KEY, JSON.stringify(until)); }catch(e){}
}
function clearDisabledLines(){
  saveDisabledLines([]);
  try{ localStorage.removeItem(DISABLED_UNTIL_KEY); }catch(e){}
  try{ localStorage.removeItem(LINE_FAIL_KEY); }catch(e){}
}

// 连续失败计数（同一线路 24 小时内累计，成功播放一次就清零）
function loadLineFails(){ try{ return JSON.parse(localStorage.getItem(LINE_FAIL_KEY) || '{}') || {}; }catch(e){ return {}; } }
function bumpLineFail(name){
  if(!name) return 0;
  const o = loadLineFails();
  const rec = o[name] || { n: 0, ts: 0 };
  if(Date.now() - (Number(rec.ts) || 0) > LINE_FAIL_RESET_MS) rec.n = 0;
  rec.n = (Number(rec.n) || 0) + 1;
  rec.ts = Date.now();
  o[name] = rec;
  try{ localStorage.setItem(LINE_FAIL_KEY, JSON.stringify(o)); }catch(e){}
  return rec.n;
}
function clearLineFail(name){
  if(!name) return;
  const o = loadLineFails();
  if(o[name]){
    delete o[name];
    try{ localStorage.setItem(LINE_FAIL_KEY, JSON.stringify(o)); }catch(e){}
  }
}

// 当前线路播放失败：先累计次数 → 达到上限才暂停（7 天）→ 立刻换到本片其它线路继续播
function autoDisableAndSwitch(){
  const cur = state.lines[state.lineIdx];
  if(!cur) return false;
  const name = cur.name || '';
  // 已经在暂停期里的线路不再累加计数（用户手动点它时也不该越记越多）
  const alreadyPaused = !!name && isLineDisabled(name);
  const fails = alreadyPaused ? LINE_FAIL_LIMIT : bumpLineFail(name);
  recordLineFail(name);

  let disabled = false;
  if(name && !alreadyPaused && fails >= LINE_FAIL_LIMIT){
    disableLine(name);
    clearLineFail(name);        // 计数归零，暂停期内不再累加
    disabled = true;
  }

  // 在当前影片自己的线路里挑下一条（按历史成功率排序），不动用全局黑名单也会换台
  const pool = sortLinesByPref(state.lines.filter(l => l && l.name !== name && !isLineDisabled(l.name)));
  const nextLine = pool[0];
  if(!nextLine || !nextLine.episodes || !nextLine.episodes.length) return false;
  const nextIdx = state.lines.indexOf(nextLine);
  const ei = Math.max(0, Math.min(state.epIdx || 0, nextLine.episodes.length - 1));
  toast(disabled
    ? '线路「' + name + '」连续失败 ' + LINE_FAIL_LIMIT + ' 次，已暂停 ' + LINE_DISABLE_DAYS + ' 天，改用「' + nextLine.name + '」…'
    : '线路「' + name + '」暂时播不了，先换「' + nextLine.name + '」试试…');
  renderLines();
  playEpisode(nextIdx >= 0 ? nextIdx : 0, ei);
  return true;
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
          maxBufferLength        : 30,
          maxMaxBufferLength     : 120,
          maxBufferSize          : 60 * 1000 * 1000,
          backBufferLength       : 30,
          manifestLoadingTimeOut : 15000,
          manifestLoadingMaxRetry: 3,
          manifestLoadingRetryDelay: 600,
          levelLoadingTimeOut    : 15000,
          levelLoadingMaxRetry   : 4,
          levelLoadingRetryDelay : 600,
          fragLoadingTimeOut     : 25000,
          fragLoadingMaxRetry    : 6,
          fragLoadingRetryDelay  : 600,
          enableWorker          : true,
          lowLatencyMode        : false,
          startFragPrefetch     : true,
          startLevel            : -1,
          capLevelToPlayerSize  : true,
          abrEwmaDefaultEstimate: 1000000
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
  // 接近片尾时提前把下一集的域名连好（只握手，不下载内容）
  const left = d - t;
  if(left > 0){
    if(left <= 35) preconnectNextEpisode('dns');
    if(left <= 12) preconnectNextEpisode('connect');
  }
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

  // 取一个分片（支持 BYTERANGE：Range 由本地代理转发给源站，源站不支持就自己切片）
  async function fetchSegBlob(u, range){
    const opt = range ? { headers: { Range: 'bytes=' + range.off + '-' + (range.off + range.len - 1) } } : undefined;
    const r = await fetch(proxyUrl(u), opt);
    if(!r.ok) throw new Error('HTTP ' + r.status);
    const b = await r.blob();
    if(range && r.status !== 206) return b.slice(range.off, range.off + range.len);
    return b;
  }

  try{
    // ① 逐层解开多码率：主清单 → 子清单（最多三层，防异常清单死循环）
    let manifestUrl = url;
    let manifest = await fetchText(proxyUrl(url));
    for(let depth = 0; depth < 3 && /#EXT-X-STREAM-INF/i.test(manifest); depth++){
      const lines = manifest.split(/\r?\n/);
      const base = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
      let best = null;
      for(let i = 0; i < lines.length; i++){
        if(/^#EXT-X-STREAM-INF/i.test(lines[i])){
          const uri = (lines[i + 1] || '').trim();
          if(uri && !/^#/.test(uri)){
            const bw = parseInt((lines[i].match(/BANDWIDTH=(\d+)/i) || [])[1] || '0', 10);
            if(!best || bw > best.bw) best = { bw, uri: resolveUrl(base, uri) };
          }
        }
      }
      if(!best) throw new Error('无法解析多码率清单');
      manifestUrl = best.uri;                 // 换了清单，后面的相对地址必须以new清单为基准
      toast('已选最高码率，继续解析…');
      manifest = await fetchText(proxyUrl(manifestUrl));
    }

    // ② 加密源直接放弃（METHOD=NONE 不算加密，别误判）
    if(/#EXT-X-KEY:[^\n]*METHOD=(?!NONE)/i.test(manifest)){
      toast('该资源已加密，网页无法直接下载');
      copyDownloadLink(url); return;
    }

    // ③ 解析分片：同时认 EXT-X-MAP（fMP4 初始化段）和 EXT-X-BYTERANGE（同一文件切多段）
    const segBase = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
    const lines = manifest.split(/\r?\n/);
    const isFmp4 = /#EXT-X-MAP/i.test(manifest);
    const segs = [];
    let mapUri = '';
    let pending = false;        // 刚读到 #EXTINF，下一行地址才是分片
    let pendingRange = null;
    let nextOff = 0;            // BYTERANGE 省略 @offset 时接着上一段往下切
    for(let i = 0; i < lines.length; i++){
      const t = lines[i].trim();
      if(!t) continue;
      if(/^#EXT-X-MAP/i.test(t)){
        const mm = t.match(/URI="([^"]+)"/);
        if(mm && mm[1]) mapUri = resolveUrl(segBase, mm[1]);
        continue;
      }
      if(/^#EXTINF/i.test(t)){ pending = true; continue; }
      if(/^#EXT-X-BYTERANGE:/i.test(t)){
        const mm = t.match(/#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?/i);
        if(mm){
          const len = parseInt(mm[1], 10);
          const off = mm[2] !== undefined ? parseInt(mm[2], 10) : nextOff;
          pendingRange = { off: off, len: len };
          nextOff = off + len;
        }
        continue;
      }
      if(t.charAt(0) === '#') continue;
      if(!pending) continue;
      pending = false;
      const rng = pendingRange;
      pendingRange = null;
      if(!rng) nextOff = 0;
      segs.push({ url: resolveUrl(segBase, t), range: rng });
    }
    if(!segs.length) throw new Error('清单中没有可下载的分片');
    const total = segs.length;
    const blobs = new Array(total);

    // ④ fMP4 的初始化段必须先下，并拼在最前面，否则文件打不开
    let initBlob = null;
    if(mapUri){
      toast('正在下载初始化段…');
      initBlob = await fetchSegBlob(mapUri, null);
    }

    // ⑤ 4 路并发下载（比逐条快很多），顺序按分片下标回填，保证拼接正确
    toast('共 ' + total + ' 个分片，开始下载（请保持页面打开）…');
    let cursor = 0, done = 0;
    async function worker(){
      for(;;){
        const i = cursor++;
        if(i >= total) return;
        blobs[i] = await fetchSegBlob(segs[i].url, segs[i].range);
        done++;
        if(done % 5 === 0 || done === total) toast('下载分片 ' + done + '/' + total + ' …');
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, total) }, worker));

    const allBlobs = initBlob ? [initBlob].concat(blobs) : blobs;
    // fMP4 拼起来是标准 mp4；TS 分片拼起来仍是 TS，改名成 .ts 才不会让播放器误判
    const ext  = isFmp4 ? '.mp4' : '.ts';
    const mime = isFmp4 ? 'video/mp4' : 'video/mp2t';
    const all = new Blob(allBlobs, { type: mime });
    const name = ((state.current && state.current.vod_name) || 'video') + ext;
    const objUrl = URL.createObjectURL(all);
    const a = document.createElement('a');
    a.href = objUrl; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    toast('✅ 已下载 ' + name + '（' + (all.size / 1048576).toFixed(1) + ' MB），可用 VLC / PotPlayer 播放');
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