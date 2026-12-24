/* =========================================================================
 * 澪鸢 · 源自动发现与检测（source-finder）
 * -------------------------------------------------------------------------
 * 设计目标：把 maccms-source-checker 的「四级判定」搬进浏览器，并和本站
 * 的三级代理兜底（直连 → 同源 /proxy → worker）结合，做到：
 *
 *   点击搜索 → 没搜到结果 → 自动去找可用接口 → 逐个实测 → 用户勾选 → 加入并重搜
 *
 * 判定顺序（与 checker 一致，失败即停并记录原因）：
 *   1) 连通性   ?ac=list            要求返回 JSON 且含 list / class
 *   2) 搜索     ?ac=videolist&wd=   4 个测试词轮试，要求 list 非空且有 vod_name
 *   3) 播放地址 搜索结果无播放地址时再拉详情 ?ac=videolist&ids=
 *   4) 播放流   命中 m3u8 后真去拉一次，要求内容含 #EXTM3U
 *
 * 分级：
 *   可播    —— 第 4 步通过（最可信，默认勾选）
 *   可搜    —— 有 m3u8/mp4 地址，但流没验通（默认勾选）
 *   仅搜索  —— 只能搜到东西，拿不到播放地址（默认不勾选）
 *   不可用  —— 前两步就没过
 *
 * 依赖 core.js 暴露的全局：APIS / SETTINGS / state / saveApis / renderApiList /
 * updateApiCount / toast / esc / normalizeApiUrl / parseApiResponse / CUSTOM_PREFIX
 * ========================================================================= */

(function () {
  'use strict';

  if (typeof document === 'undefined') return;   // 便于 node 只做语法检查

  /* ───────────────────────── 参数 ───────────────────────── */

  const WORDS = ['三体', '西游记', '爱情', '风云'];   // 测试词池，命中即停
  const CONCURRENCY = 8;        // 同时探测的接口数
  const PER_REQ = 5000;         // 单个请求超时
  const PER_SRC = 16000;        // 单个接口总预算（超出判失败）
  const MAX_CANDIDATES = 180;   // 单轮最多实测的候选数
  const AUTO_BUDGET = 45000;    // 自动补源总时长上限
  const MANUAL_BUDGET = 150000; // 手动查找总时长上限
  const AUTO_ENOUGH_LIVE = 6;   // 自动模式凑够这么多个「可播」就提前收工
  const BAD_TTL = 12 * 3600 * 1000;   // 「不可用」记 12 小时，自动模式下跳过
  const AUTO_COOLDOWN = 30000;        // 自动补源冷却
  const KW_COOLDOWN = 5 * 60 * 1000;  // 同一个关键词 5 分钟内不重复自动补源

  const WORKER = 'https://lingyuan-proxy.2169215579.workers.dev/?url=';

  const K_CFG  = 'lingyuan_sf_cfg_v1';
  const K_BAD  = 'lingyuan_sf_bad_v1';
  const K_LAST = 'lingyuan_sf_last_v1';

  /* ───────────────────────── 小工具 ───────────────────────── */

  function lsGet(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      return v === null || v === undefined ? fallback : v;
    } catch (e) { return fallback; }
  }
  function lsSet(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  const CFG = Object.assign({ autoOn: true }, lsGet(K_CFG, {}));
  function saveCfg() { lsSet(K_CFG, CFG); }

  function badMap() {
    const m = lsGet(K_BAD, {});
    const now = Date.now();
    let dirty = false;
    Object.keys(m).forEach(k => { if (!(m[k] > now)) { delete m[k]; dirty = true; } });
    if (dirty) lsSet(K_BAD, m);
    return m;
  }
  function markBad(url) {
    const m = badMap();
    m[url] = Date.now() + BAD_TTL;
    lsSet(K_BAD, m);
  }
  function isBad(url) { return !!badMap()[url]; }

  function sfJoin(base, query) {
    const sep = base.indexOf('?') >= 0 ? '&' : '?';
    return base + sep + query;
  }

  function sfChain(target) {
    const list = [target];
    try {
      const o = location.origin;
      if (o && o !== 'null' && /^https?:$/i.test(location.protocol)) {
        list.push(o + '/proxy?url=' + encodeURIComponent(target));
      }
    } catch (e) {}
    list.push(WORKER + encodeURIComponent(target));
    return list;
  }

  // 所有在途请求，便于「停止检测」一键中断
  const inflight = new Set();

  async function sfFetch(url, timeout, isStopped) {
    let last = '无法访问';
    const chain = sfChain(url);
    for (let i = 0; i < chain.length; i++) {
      if (isStopped && isStopped()) throw { aborted: true };
      const ctrl = new AbortController();
      inflight.add(ctrl);
      const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeout || PER_REQ);
      try {
        const res = await fetch(chain[i], { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(timer);
        inflight.delete(ctrl);
        if (!res.ok) { last = 'HTTP ' + res.status; continue; }
        const text = await res.text();
        if (!text || text.length < 2) { last = '响应为空'; continue; }
        return { ok: true, text: text, via: i };
      } catch (e) {
        clearTimeout(timer);
        inflight.delete(ctrl);
        if (isStopped && isStopped()) throw { aborted: true };
        last = (e && e.name === 'AbortError') ? '请求超时' : ((e && e.message) || '网络错误');
      }
    }
    return { ok: false, err: last };
  }

  function sfParse(text) {
    try {
      if (typeof parseApiResponse === 'function') return parseApiResponse(text);
    } catch (e) {}
    try { return JSON.parse(String(text).replace(/^\uFEFF/, '').trim()); } catch (e) { return null; }
  }

  function sfShortUrl(u) {
    const s = String(u || '');
    return s.length > 64 ? s.slice(0, 61) + '…' : s;
  }

  /* ───────────────────────── 候选清单 ───────────────────────── */

  let state_sfUpdated = '';   // 清单里的 updated 字段，用于提示清单新旧

  // 三类清单并行拉，各自带 4 条镜像；任一成功即用
  const REPO_RAW = 'https://raw.githubusercontent.com/WDXwang/maccms-source-checker/main/output/';
  const REPO_JS = 'https://cdn.jsdelivr.net/gh/WDXwang/maccms-source-checker@main/output/';

  const LISTS = [
    {
      kind: 'checked', label: '实测清单',
      urls: [
        REPO_JS + 'checked_sources.json',
        REPO_RAW + 'checked_sources.json',
        'https://ghfast.top/' + REPO_RAW + 'checked_sources.json',
        'https://gh-proxy.com/' + REPO_RAW + 'checked_sources.json'
      ]
    },
    {
      kind: 'tvbox', label: '聚合配置',
      urls: [
        REPO_JS + 'tvbox.json',
        REPO_RAW + 'tvbox.json',
        'https://ghfast.top/' + REPO_RAW + 'tvbox.json'
      ]
    },
    {
      kind: 'libretv', label: 'LibreTV 清单',
      urls: [
        REPO_JS + 'libretv_apis.json',
        REPO_RAW + 'libretv_apis.json',
        'https://ghfast.top/' + REPO_RAW + 'libretv_apis.json'
      ]
    }
  ];

  function sfCleanName(s) {
    return String(s || '')
      .replace(/[^\u4e00-\u9fa5A-Za-z0-9·\-_（）() ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // 把三种清单统一成 {name, url, hint, weight}
  function sfParseList(kind, raw) {
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { return []; }
    if (!data) return [];
    const out = [];

    const push = (name, api, weight, hint) => {
      if (!api || !/^https?:\/\//i.test(String(api))) return;
      let url = '';
      try { url = typeof normalizeApiUrl === 'function' ? normalizeApiUrl(api) : String(api).trim(); }
      catch (e) { url = ''; }
      if (!url) return;
      out.push({ name: sfCleanName(name) || '未命名资源', url: url, weight: weight || 0, hint: hint || '' });
    };

    if (kind === 'checked') {
      const rows = Array.isArray(data) ? data : (data.results || []);
      rows.forEach(it => {
        if (!it) return;
        if (it.status && it.status !== 'ok') return;
        const playOk = String(it.playCheck || '') === 'ok';
        const w = (playOk ? 1000 : 0) + 400 + Math.min(Number(it.total) || 0, 300);
        push(it.name, it.api, w, playOk ? '清单：播放已验证' : '清单：' + (it.playCheck || '未验流'));
      });
    } else if (kind === 'tvbox') {
      (data.sites || []).forEach(it => {
        if (!it || !it.api) return;
        if (it.type !== undefined && Number(it.type) !== 1) return;  // 只要采集型
        push(it.name, it.api, 300, '聚合配置');
      });
    } else {
      const rows = Array.isArray(data) ? data : (data.apis || []);
      rows.forEach(it => { if (it && it.api) push(it.name, it.api, 200, 'LibreTV 清单'); });
    }
    return out;
  }

  async function sfFetchLists(isStopped, onMsg) {
    let done = 0;
    const results = await Promise.all(LISTS.map(async cfg => {
      for (let i = 0; i < cfg.urls.length; i++) {
        if (isStopped()) return [];
        try {
          const r = await sfFetch(cfg.urls[i], 12000, isStopped);
          if (!r.ok) continue;
          const list = sfParseList(cfg.kind, r.text);
          if (list.length) {
            done++;
            if (onMsg) onMsg('已取到 ' + done + ' 份清单…');
            if (cfg.kind === 'checked') {
              try {
                const d = JSON.parse(r.text);
                if (d && d.updated) state_sfUpdated = d.updated;
              } catch (e) {}
            }
            return list;
          }
        } catch (e) {
          if (e && e.aborted) return [];
        }
      }
      return [];
    }));
    return [].concat.apply([], results);
  }

  /* ───────────────────────── 单个接口实测 ───────────────────────── */

  function sfPlayUrls(playUrl) {
    return String(playUrl || '')
      .split('#')
      .map(seg => {
        const i = seg.indexOf('$');
        return (i >= 0 ? seg.slice(i + 1) : seg).trim();
      })
      .filter(u => /^https?:\/\//i.test(u));
  }

  function sfPickPlayUrl(vodPlayUrl) {
    const urls = sfPlayUrls(vodPlayUrl);
    if (!urls.length) return '';
    const m3u8 = urls.find(u => /\.m3u8(\?|$)/i.test(u));
    if (m3u8) return m3u8;
    const mp4 = urls.find(u => /\.mp4(\?|$)/i.test(u));
    return mp4 || '';
  }

  /**
   * 实测一个接口，结果写回 row：
   *   row.grade: 'live' | 'search' | 'weak' | 'fail'
   *   row.msg  : 人话原因
   *   row.total: 片库量（如果拿得到）
   */
  async function sfProbe(row, isStopped) {
    const t0 = Date.now();
    const deadline = t0 + PER_SRC;

    const finish = (grade, msg) => {
      row.grade = grade;
      row.ok = grade === 'live' || grade === 'search';
      row.msg = msg;
      row.ms = Date.now() - t0;
    };

    // ── 第 1 步：连通性 ──
    const connUrl = sfJoin(row.url, 'ac=list');
    const conn = await sfFetch(connUrl, PER_REQ, isStopped);
    if (isStopped()) return;
    if (!conn.ok) return finish('fail', conn.err);

    const cd = sfParse(conn.text);
    if (!cd || (typeof cd !== 'object') || (!Array.isArray(cd.list) && !Array.isArray(cd.class))) {
      return finish('fail', '不是标准苹果CMS JSON 接口');
    }

    // ── 第 2 步：搜索（多词回退） ──
    let hit = null, word = '', searchMs = 0, lastWhy = '搜索无结果';
    for (let i = 0; i < WORDS.length; i++) {
      if (isStopped()) return;
      if (deadline - Date.now() < 800) { lastWhy = '请求超时'; break; }
      const s0 = Date.now();
      const sr = await sfFetch(
        sfJoin(row.url, 'ac=videolist&wd=' + encodeURIComponent(WORDS[i])),
        Math.min(PER_REQ, Math.max(1200, deadline - Date.now())),
        isStopped
      );
      if (isStopped()) return;
      if (!sr.ok) { lastWhy = sr.err; continue; }
      const sd = sfParse(sr.text);
      if (!sd || !Array.isArray(sd.list)) { lastWhy = '返回格式异常'; continue; }
      if (!sd.list.length) { lastWhy = '搜索无结果'; continue; }
      const rows = sd.list.filter(it => it && it.vod_name);
      if (!rows.length) { lastWhy = '返回条目缺字段'; continue; }
      hit = sd; word = WORDS[i]; searchMs = Date.now() - s0;
      break;
    }
    if (!hit) return finish('fail', lastWhy);

    row.total = Number(hit.total) || hit.list.length;

    // ── 第 3 步：播放地址（搜索结果里没有就拉详情） ──
    let playUrl = '';
    for (let i = 0; i < hit.list.length && !playUrl; i++) {
      const it = hit.list[i];
      if (it && it.vod_play_url) playUrl = sfPickPlayUrl(it.vod_play_url);
    }
    if (!playUrl && hit.list[0] && hit.list[0].vod_id && deadline - Date.now() > 2500) {
      const dr = await sfFetch(
        sfJoin(row.url, 'ac=videolist&ids=' + encodeURIComponent(hit.list[0].vod_id)),
        Math.min(PER_REQ, Math.max(1500, deadline - Date.now())),
        isStopped
      );
      if (isStopped()) return;
      if (dr.ok) {
        const dd = sfParse(dr.text);
        const first = dd && Array.isArray(dd.list) ? dd.list[0] : null;
        if (first && first.vod_play_url) playUrl = sfPickPlayUrl(first.vod_play_url);
      }
    }

    if (!playUrl) return finish('weak', '搜索正常（「' + word + '」）· 拿不到播放地址');

    // ── 第 4 步：播放流验证 ──
    if (!/\.m3u8(\?|$)/i.test(playUrl)) {
      return finish('search', '搜索正常 · 仅有 mp4 地址，未验流');
    }
    if (deadline - Date.now() < 1200) {
      return finish('search', '搜索正常 · 时间不够验流');
    }
    const sr = await sfFetch(playUrl, Math.min(6000, Math.max(1500, deadline - Date.now())), isStopped);
    if (isStopped()) return;
    if (sr.ok && /#EXTM3U/i.test(sr.text)) {
      row.playMs = Date.now() - t0 - searchMs;
      return finish('live', '搜索正常 · 播放流已验证');
    }
    return finish('search', '搜索正常 · 流未通过（' + (sr.ok ? '不是 m3u8 内容' : sr.err) + '）');
  }

  /* ───────────────────────── 队列 / 会话状态 ───────────────────────── */

  const S = {
    running: false,
    stopped: false,
    rows: [],
    total: 0,
    done: 0,
    live: 0,
    search: 0,
    auto: false,
    keyword: '',
    startedAt: 0,
    budget: MANUAL_BUDGET,
    lastAutoAt: 0
  };
  const kwTried = new Map();   // keyword -> ts

  function isStopped() { return S.stopped; }

  async function sfRunQueue() {
    const queue = S.rows;
    const wave = 24;
    let cursor = 0;

    const worker = async () => {
      while (!S.stopped) {
        if (Date.now() - S.startedAt > S.budget) { S.stopped = true; S.timeUp = true; return; }
        if (S.auto && S.live >= AUTO_ENOUGH_LIVE) { S.stopped = true; S.enough = true; return; }
        const i = cursor++;
        if (i >= queue.length) return;
        const row = queue[i];
        row.state = 'testing';
        sfPatchRow(row);
        try {
          await sfProbe(row, isStopped);
        } catch (e) {
          if (e && e.aborted) return;
          row.grade = 'fail'; row.ok = false; row.msg = '检测出错'; row.ms = 0;
        }
        if (S.stopped && !row.grade) { row.state = 'pending'; return; }
        row.state = row.grade === 'fail' ? 'fail' : 'done';
        if (row.grade === 'live') S.live++;
        else if (row.grade === 'search') S.search++;
        if (row.grade === 'fail') markBad(row.url);
        if (!row._touched) row.checked = (row.grade === 'live' || row.grade === 'search');
        S.done++;
        sfPatchRow(row);
        sfProgress();
      }
    };

    const n = Math.max(1, Math.min(CONCURRENCY, queue.length));
    const workers = [];
    for (let i = 0; i < n; i++) workers.push(worker());
    await Promise.all(workers);

    // 没测完的（被停止/超时）标成待测，别当成失败
    queue.forEach(r => {
      if (!r.grade) { r.grade = ''; r.state = 'pending'; }
    });
  }

  /* ───────────────────────── 界面 ───────────────────────── */

  let ui = null;

  const CSS_EXTRA = [
    '.sf-badge{font-size:12px;padding:2px 8px;border-radius:20px;white-space:nowrap}',
    '.sf-badge.live{background:rgba(46,204,113,.18);color:#2ecc71}',
    '.sf-badge.search{background:rgba(52,152,219,.18);color:#3498db}',
    '.sf-badge.weak{background:rgba(241,196,15,.18);color:#e0a800}',
    '.sf-badge.fail{background:rgba(231,76,60,.16);color:#e74c3c}',
    '.sf-badge.pending{background:rgba(140,140,140,.16);color:var(--muted,#888)}',
    '.sf-meta{font-size:12px;color:var(--muted,#888);margin-top:2px}',
    '.sf-opt{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted,#888);margin-top:8px}',
    '.as-row.done .as-status{display:none}'
  ].join('\n');

  function sfEnsureUI() {
    if (ui) return ui;
    if (!document.getElementById('sfStyle')) {
      const st = document.createElement('style');
      st.id = 'sfStyle';
      st.textContent = CSS_EXTRA;
      document.head.appendChild(st);
    }
    const wrap = document.createElement('div');
    wrap.innerHTML =
      '<div class="clear-mask" id="sfMask"></div>' +
      '<div class="clear-dialog" id="sfDialog" style="width:min(760px,94vw)">' +
        '<div class="clear-head">' +
          '<div><h2>🔎 自动补源</h2>' +
            '<div class="sub" id="sfSub">社区清单 → 四级实测 → 你勾选后加入</div></div>' +
          '<button class="clear-close" id="sfClose">✕</button>' +
        '</div>' +
        '<div class="clear-body">' +
          '<div class="as-msg" id="sfMsg">准备中…</div>' +
          '<div class="as-progress" id="sfProgress" style="display:none">' +
            '<div class="as-progress-txt"><span id="sfProgressTxt">正在检测…</span><b id="sfProgressNum">0 / 0</b></div>' +
            '<div class="as-bar"><i id="sfBar"></i></div>' +
          '</div>' +
          '<div class="as-tools" id="sfTools" style="display:none">' +
            '<span>可播 <b id="sfLiveCount">0</b> · 可搜 <b id="sfSearchCount">0</b></span>' +
            '<span class="sp"></span>' +
            '<button type="button" id="sfPickLive">全选可播</button>' +
            '<button type="button" id="sfPickAll">全选可用</button>' +
            '<button type="button" id="sfPickNone">全不选</button>' +
          '</div>' +
          '<div class="as-list" id="sfList"></div>' +
          '<label class="sf-opt"><input type="checkbox" id="sfAutoOn"> 每次搜索没结果时，自动帮我找可用接口</label>' +
        '</div>' +
        '<div class="clear-foot">' +
          '<div class="clear-summary" id="sfSummary">—</div>' +
          '<div class="clear-actions">' +
            '<button class="clear-btn ghost" id="sfStop" style="display:none">停止</button>' +
            '<button class="clear-btn ghost" id="sfCancel">取消</button>' +
            '<button class="clear-btn primary" id="sfAdd" disabled>加入所选（0）</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    while (wrap.firstChild) document.body.appendChild(wrap.firstChild);

    const $id = id => document.getElementById(id);
    ui = {
      mask: $id('sfMask'), dlg: $id('sfDialog'), sub: $id('sfSub'), msg: $id('sfMsg'),
      progress: $id('sfProgress'), progTxt: $id('sfProgressTxt'), progNum: $id('sfProgressNum'),
      bar: $id('sfBar'), tools: $id('sfTools'), liveCount: $id('sfLiveCount'),
      searchCount: $id('sfSearchCount'), list: $id('sfList'), autoOn: $id('sfAutoOn'),
      summary: $id('sfSummary'), stop: $id('sfStop'), add: $id('sfAdd')
    };

    ui.mask.addEventListener('click', () => sfStop(true));
    $id('sfClose').addEventListener('click', () => sfStop(true));
    $id('sfCancel').addEventListener('click', () => sfStop(true));
    ui.stop.addEventListener('click', () => {
      S.stopped = true;
      inflight.forEach(c => { try { c.abort(); } catch (e) {} });
      sfMsg('正在停止…');
    });
    ui.add.addEventListener('click', sfAddSelected);
    $id('sfPickLive').addEventListener('click', () => { sfPick('live'); });
    $id('sfPickAll').addEventListener('click', () => { sfPick('all'); });
    $id('sfPickNone').addEventListener('click', () => { sfPick('none'); });
    ui.autoOn.checked = !!CFG.autoOn;
    ui.autoOn.addEventListener('change', () => { CFG.autoOn = ui.autoOn.checked; saveCfg(); });
    ui.list.addEventListener('change', e => {
      const cb = e.target.closest('input[type=checkbox]');
      if (!cb) return;
      const row = S.rows[Number(cb.dataset.i)];
      if (!row) return;
      row.checked = cb.checked;
      row._touched = true;
      sfProgress();
    });
    ui.list.addEventListener('click', e => {
      const item = e.target.closest('.as-row');
      if (!item || e.target.tagName === 'INPUT') return;
      const row = S.rows[Number(item.dataset.i)];
      if (!row || !row.ok) return;
      row.checked = !row.checked;
      row._touched = true;
      const cb = item.querySelector('input[type=checkbox]');
      if (cb) cb.checked = row.checked;
      sfProgress();
    });
    return ui;
  }

  function sfMsg(html, warn) {
    sfEnsureUI();
    ui.msg.className = 'as-msg' + (warn ? ' warn' : '');
    ui.msg.innerHTML = html;
  }

  function sfProgress() {
    const picked = S.rows.filter(r => r.ok && r.checked).length;
    if (ui) {
      ui.progNum.textContent = S.done + ' / ' + S.total;
      ui.bar.style.width = (S.total ? Math.round(S.done / S.total * 100) : 0) + '%';
      ui.progTxt.textContent = (S.running ? '已检测 ' : '检测结束 · ') + S.done +
        ' 个 · 可播 ' + S.live + ' · 可搜 ' + S.search;
      ui.liveCount.textContent = S.live;
      ui.searchCount.textContent = S.search;
      ui.summary.innerHTML = '共 <b>' + S.total + '</b> 个候选 · 可播 <b>' + S.live +
        '</b> · 可搜 <b>' + S.search + '</b> · 已勾选 <b>' + picked + '</b>';
      ui.add.textContent = (S.auto && S.keyword ? '加入并重搜（' : '加入所选（') + picked + '）';
      ui.add.disabled = !picked || S.running;
    }
  }

  function sfRowHTML(r, i) {
    const g = r.grade || '';
    const badge = g === 'live' ? '<span class="sf-badge live">可播</span>'
      : g === 'search' ? '<span class="sf-badge search">可搜</span>'
      : g === 'weak' ? '<span class="sf-badge weak">仅搜索</span>'
      : g === 'fail' ? '<span class="sf-badge fail">不可用</span>'
      : '<span class="sf-badge pending">待检测</span>';
    const meta = [
      r.total ? ('片库 ' + r.total) : '',
      r.ms ? ('耗时 ' + r.ms + 'ms') : '',
      r.msg || ''
    ].filter(Boolean).join(' · ');
    return '<div class="as-row' + (r.ok ? ' ok' : g === 'fail' ? ' fail' : '') + (g ? ' done' : '') +
        '" data-i="' + i + '" title="' + esc(r.msg || '等待检测') + '">' +
        '<input type="checkbox" data-i="' + i + '" ' + (r.checked ? 'checked' : '') +
          (r.ok ? '' : ' disabled') + '>' +
        '<div class="as-info"><div class="as-name">' + esc(r.name) + '</div>' +
          '<div class="as-url">' + esc(sfShortUrl(r.url)) + '</div>' +
          '<div class="sf-meta">' + esc(meta) + '</div></div>' +
        badge +
      '</div>';
  }

  function sfRenderList() {
    if (!ui) return;
    if (!S.rows.length) { ui.list.innerHTML = '<div class="as-empty">没有待检测的接口</div>'; return; }
    ui.list.innerHTML = S.rows.map((r, i) => sfRowHTML(r, i)).join('');
  }

  function sfPatchRow(row) {
    if (!ui) return;
    const i = S.rows.indexOf(row);
    if (i < 0) return;
    const el = ui.list.querySelector('[data-i="' + i + '"]');
    if (!el) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = sfRowHTML(row, i);
    el.replaceWith(tmp.firstChild);
  }

  function sfPick(mode) {
    S.rows.forEach(r => {
      if (!r.ok) { r.checked = false; return; }
      if (mode === 'live') r.checked = r.grade === 'live';
      else if (mode === 'all') r.checked = true;
      else r.checked = false;
      r._touched = true;
    });
    sfRenderList();
    sfProgress();
  }

  function sfRenderLastHint() {
    const el = document.getElementById('asLastHint');
    if (!el) return;
    const d = lsGet(K_LAST, null);
    if (!d || !d.ts) { el.textContent = '上次查找：暂无记录'; return; }
    const when = new Date(d.ts);
    el.innerHTML = '上次查找：' + (when.getMonth() + 1) + '-' + when.getDate() + ' ' +
      String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0') +
      ' · 可播 <b style="color:var(--brand)">' + (d.live || 0) + '</b> / 可搜 <b>' +
      (d.search || 0) + '</b> / 共 ' + (d.total || 0) + ' 个';
  }

  /* ───────────────────────── 主流程 ───────────────────────── */

  function sfOpen(opts) {
    opts = opts || {};
    if (S.running) {
      sfEnsureUI();
      ui.mask.classList.add('open');
      ui.dlg.classList.add('open');
      return;
    }
    S.auto = !!opts.auto;
    S.keyword = opts.keyword || '';
    S.budget = S.auto ? AUTO_BUDGET : MANUAL_BUDGET;
    sfEnsureUI();
    ui.mask.classList.add('open');
    ui.dlg.classList.add('open');
    ui.sub.textContent = S.auto && S.keyword
      ? ('没搜到「' + S.keyword + '」· 正在自动寻找可用接口')
      : '社区清单 → 四级实测 → 你勾选后加入';
    sfStart();
  }

  function sfStop(closeIt) {
    if (S.running) {
      S.stopped = true;
      inflight.forEach(c => { try { c.abort(); } catch (e) {} });
    }
    if (closeIt !== false && ui) {
      ui.mask.classList.remove('open');
      ui.dlg.classList.remove('open');
    }
  }

  function sfReset() {
    S.running = true;
    S.stopped = false;
    S.timeUp = false;
    S.enough = false;
    S.rows = [];
    S.total = 0;
    S.done = 0;
    S.live = 0;
    S.search = 0;
    S.startedAt = Date.now();
  }

  async function sfStart() {
    sfReset();
    sfEnsureUI();
    ui.list.innerHTML = '';
    ui.tools.style.display = 'none';
    ui.progress.style.display = 'block';
    ui.stop.style.display = 'block';
    ui.add.disabled = true;
    ui.add.textContent = '加入所选（0）';
    ui.progNum.textContent = '0 / 0';
    ui.bar.style.width = '0%';
    ui.progTxt.textContent = '正在获取候选清单…';
    ui.summary.textContent = '—';
    sfMsg('正在拉取社区接口清单（实测清单 / 聚合配置 / LibreTV 清单，三路并行）…');

    let raw = [];
    try {
      state_sfUpdated = '';
      raw = await sfFetchLists(isStopped, t => { sfMsg(t); });
    } catch (e) {
      if (e && e.aborted) { S.running = false; return; }
    }
    if (S.stopped) { S.running = false; sfMsg('已停止。'); ui.stop.style.display = 'none'; return; }

    // 合并去重：同一个地址保留权重最高的那条
    const map = new Map();
    raw.forEach(it => {
      const key = it.url.replace(/\/+$/, '').toLowerCase();
      const old = map.get(key);
      if (!old || (it.weight || 0) > (old.weight || 0)) map.set(key, it);
    });

    const have = new Set();
    try {
      (APIS || []).forEach(a => have.add(String(a.url || '').replace(/\/+$/, '').toLowerCase()));
    } catch (e) {}

    let dup = 0, exists = 0, insecure = 0, skippedBad = 0;
    const httpsPage = location.protocol === 'https:';
    const cand = [];
    map.forEach(it => {
      const key = it.url.replace(/\/+$/, '').toLowerCase();
      if (have.has(key)) { exists++; return; }
      if (httpsPage && /^http:\/\//i.test(it.url)) { insecure++; return; }
      if (S.auto && isBad(it.url)) { skippedBad++; return; }
      cand.push({
        name: it.name, url: it.url, hint: it.hint, weight: it.weight || 0,
        state: 'pending', grade: '', ok: false, checked: false, ms: 0,
        total: 0, msg: it.hint || '', _touched: false
      });
    });
    cand.sort((a, b) => b.weight - a.weight);
    S.rows = cand.slice(0, MAX_CANDIDATES);
    S.total = S.rows.length;

    if (!S.rows.length) {
      S.running = false;
      ui.stop.style.display = 'none';
      sfMsg('清单里没有需要检测的新接口（已存在 ' + exists + ' 个' + (dup ? '，重复 ' + dup + ' 个' : '') +
        (skippedBad ? '，近 12 小时确认不可用 ' + skippedBad + ' 个' : '') + '）。<br>' +
        '可以点「重新查找」忽略缓存再试一次，或直接在「数据源」里手动添加。', true);
      ui.summary.textContent = '没有新接口';
      return;
    }

    const parts = ['候选 <b>' + map.size + '</b> 个'];
    if (exists) parts.push('已存在 ' + exists);
    if (insecure) parts.push('https 下跳过的 http 源 ' + insecure);
    if (skippedBad) parts.push('跳过近期失效 ' + skippedBad);
    let msg = parts.join('，') + '。<br>开始四级实测 <b>' + S.rows.length + '</b> 个接口：连通 → 搜索 → 播放地址 → 播放流';
    if (state_sfUpdated) {
      const t = Date.parse(state_sfUpdated);
      if (t) msg += '（清单更新于 ' + new Date(t).toLocaleString('zh-CN', { hour12: false }) + '）';
    }
    msg += '。';
    if (!S.auto && typeof SETTINGS !== 'undefined' && SETTINGS.dataMode === 'web') {
      msg += '<br>⚠️ 当前是「App视频源」模式，加入后需要切到「苹果CMS接口」才会参与搜索。';
    }
    sfMsg(msg);

    ui.sub.textContent = '候选 ' + S.rows.length + ' 个 · 四级实测中';
    ui.tools.style.display = 'flex';
    sfRenderList();
    sfProgress();

    await sfRunQueue();

    S.running = false;
    if (ui) ui.stop.style.display = 'none';
    S.rows.sort((a, b) => {
      const w = { live: 3, search: 2, weak: 1, '': 1.5 }[a.grade] || 0;
      const v = { live: 3, search: 2, weak: 1, '': 1.5 }[b.grade] || 0;
      return (v - w) || ((a.ms || 99999) - (b.ms || 99999));
    });
    sfRenderList();
    sfProgress();

    if (S.live || S.search) {
      if (S.enough) sfMsg('已找到 <b>' + S.live + '</b> 个可播接口，提前收工。勾选后点下面按钮即可加入。');
      else sfMsg('检测完成：可播 <b>' + S.live + '</b> 个 · 可搜 <b>' + S.search + '</b> 个。' +
        '「可播」是实际拉过播放列表验证过的，优先选它们。');
    } else if (S.timeUp) {
      sfMsg('时间到，本轮没凑出可用接口。可以再点一次「重新查找」，或检查网络 / 代理。', true);
    } else {
      sfMsg('本轮没有检测到可用接口。这类源本身波动很大，换个时间再试通常就好了。', true);
    }
    lsSet(K_LAST, { ts: Date.now(), total: S.total, live: S.live, search: S.search });
    sfRenderLastHint();
  }

  function sfAddSelected() {
    const picked = S.rows.filter(r => r.ok && r.checked);
    if (!picked.length) { toast('先勾选要加入的接口'); return; }
    let added = 0, skipped = 0;
    picked.forEach(r => {
      if (APIS.some(a => String(a.url || '').replace(/\/+$/, '').toLowerCase() === r.url.replace(/\/+$/, '').toLowerCase())) {
        skipped++; return;
      }
      APIS.push({
        id: (typeof CUSTOM_PREFIX === 'string' ? CUSTOM_PREFIX : 'custom_') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: r.name,
        url: r.url,
        detail: '',
        enabled: true,
        type: ''
      });
      added++;
    });
    try { saveApis(); } catch (e) {}
    try { renderApiList(); updateApiCount(); } catch (e) {}

    const kw = S.keyword;
    const reSearch = S.auto && kw && added;
    toast(added ? ('已加入 ' + added + ' 个源' + (reSearch ? '，正在重新搜索…' : '')) : '所选接口都已在数据源里');

    S.running = false;
    S.auto = false;
    S.keyword = '';
    if (ui) {
      ui.mask.classList.remove('open');
      ui.dlg.classList.remove('open');
    }
    if (reSearch) {
      setTimeout(() => { try { window.doSearch(kw); } catch (e) {} }, 260);
    }
  }

  /* ───────────────────────── 挂到搜索流程 ───────────────────────── */

  function sfMaybeAuto(kw) {
    if (!CFG.autoOn) return;
    if (S.running) return;
    if (typeof SETTINGS !== 'undefined' && SETTINGS.dataMode === 'web') return;
    if (typeof window.__sfSuppress === 'number' && Date.now() < window.__sfSuppress) return;

    let key = String(kw || '').trim();
    if (!key) { try { key = String(state.keyword || '').trim(); } catch (e) { key = ''; } }
    if (!key) return;

    // 只处理「当前这次搜索」，旧请求被新搜索掐断后不要误触发
    try { if (String(state.keyword || '') !== key) return; } catch (e) {}

    // 搜索框已经清空（比如用户删掉关键词又按了搜索）就别折腾了
    try {
      const inp = document.getElementById('kw');
      if (inp && !String(inp.value || '').trim()) return;
    } catch (e) {}

    // 正常情况下搜索没结果会切到结果页；没切说明 doSearch 提前返回了。
    // 唯一例外是「一个源都没启用」——那种情况恰恰最需要补源。
    let noSource = false;
    try { noSource = !(APIS || []).some(a => a && a.enabled); } catch (e) {}
    if (!noSource) {
      try {
        const v = document.getElementById('view-results');
        if (v && !v.classList.contains('active')) return;
      } catch (e) {}
    }

    // 只有「真的没结果」才自动补源
    let count = 0;
    try { count = (state.results || []).length; } catch (e) { count = 0; }
    if (count > 0) return;

    const last = kwTried.get(key) || 0;
    if (Date.now() - last < KW_COOLDOWN) return;
    if (Date.now() - S.lastAutoAt < AUTO_COOLDOWN) return;

    kwTried.set(key, Date.now());
    S.lastAutoAt = Date.now();
    setTimeout(() => { try { sfOpen({ auto: true, keyword: key }); } catch (e) {} }, 400);
  }

  function sfInstall() {
    // 1) 接管设置页那个旧按钮（openAutoSourceFinder 是 core.js 的全局函数）
    window.openAutoSourceFinder = function () { sfOpen({ auto: false }); };
    window.startAutoSourceFinder = function () { sfOpen({ auto: false }); };

    // 2) 包一层 doSearch：搜完没结果就自动补源
    const prev = window.doSearch;
    if (typeof prev === 'function' && !prev.__sfWrapped) {
      const wrapped = async function () {
        try { await prev.apply(this, arguments); }
        finally { sfMaybeAuto(arguments[0]); }
      };
      wrapped.__sfWrapped = true;
      window.doSearch = wrapped;
    }

    // 3) 暴露给控制台 / 其它模块
    window.SF = {
      open: () => sfOpen({ auto: false }),
      findFor: kw => sfOpen({ auto: true, keyword: kw }),
      state: S,
      cfg: CFG,
      _probe: sfProbe,              // 供自测/控制台单测用
      _parseList: sfParseList,
      _pickPlayUrl: sfPickPlayUrl
    };

    sfRenderLastHint();

    // 4) 让「加入所选」在自动模式下带上关键词（供重搜）
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && ui && ui.dlg.classList.contains('open')) {
        sfStop(true);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sfInstall);
  } else {
    sfInstall();
  }
})();