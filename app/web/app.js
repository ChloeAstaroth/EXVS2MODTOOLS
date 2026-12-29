/* EXVS2MODTOOLS frontend */
const CATS = {
  script: { label: '机体脚本', route: '040msc', accent: '#ff3b4f', imp: false },
  motion: { label: '机体动作', route: '003motion', accent: '#ff3b4f', imp: true },
  effect: { label: '特效', route: '006effect', accent: '#ff3b4f', imp: true },
  model: { label: '机体模型', route: '002chara', accent: '#5a66ff', imp: true },
  param: { label: 'Param 参数', route: '041cpm', accent: '#39e0a0', imp: true },
};

const S = {
  state: null,      // /api/state
  cat: null,        // active tab
  page: 'home',     // home | units | unit
  unitKey: null,
  unitsState: { q: '', only: true, reqId: 0 },
  detail: null,     // detail payload
  detailFilter: '',
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtSize(n) {
  if (n == null) return '-';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}
function highlight(text, q) {
  const t = esc(text);
  if (!q) return t;
  const i = t.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return t;
  return t.slice(0, i) + '<mark>' + t.slice(i, i + q.length) + '</mark>' + t.slice(i + q.length);
}

async function apiGet(path) {
  const r = await fetch(path, { cache: 'no-store' });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || '请求失败');
  return j;
}
async function apiPost(path, body) {
  const opt = { method: 'POST', headers: {} };
  if (body instanceof Blob) {
    opt.body = body;
  } else {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body || {});
  }
  const r = await fetch(path, opt);
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || '请求失败');
  return j;
}

/* ---------------- toasts / modals ---------------- */
function toast(msg, kind = 'info', ms = 4600) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = `<span>${esc(msg)}</span><span class="t-close">✕</span>`;
  el.querySelector('.t-close').onclick = () => el.remove();
  box.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function closeModal() {
  if (window.PVUI) PVUI.stop();
  $('#modal-root').innerHTML = '';
}
function openModal(html, wide = false) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-mask"><div class="modal ${wide ? 'wide' : ''}">${html}</div></div>`;
  const mask = root.firstElementChild;
  mask.addEventListener('mousedown', e => { if (e.target === mask) closeModal(); });
  return { mask, modal: mask.firstElementChild };
}
function showMessage(title, text, ok = true) {
  const { modal } = openModal(`
    <h3>${esc(title)}</h3>
    <div class="${ok ? 'ok-banner' : 'bad-banner'}">${ok ? '操作完成' : '操作失败'}</div>
    <pre class="msg">${esc(text || '')}</pre>
    <div class="modal-foot"><button class="btn btn-blue" data-close>关闭</button></div>
  `, true);
  $('[data-close]', modal).onclick = closeModal;
}

/* ---------------- header / nav ---------------- */
function syncChrome() {
  const st = S.state || {};
  const chip = $('#wsChip');
  if (st.workspace) {
    chip.textContent = st.workspace;
    chip.title = st.workspace;
    chip.classList.add('has');
  } else {
    chip.textContent = '未选择工作区';
    chip.classList.remove('has');
  }
  $$('.tab').forEach(t => {
    t.classList.toggle('active', S.page !== 'home' && t.dataset.cat === S.cat);
  });
  syncDplBtn();
}

function syncDplBtn() {
  const bd = $('#btnDpl');
  if (!bd) return;
  const dpl = (S.state && S.state.dpl) || null;
  const p = dpl && dpl.path ? dpl.path : '';
  if (!p) {
    bd.textContent = 'dplcache 未设置';
    bd.title = '手动选择游戏 dplcache_release 目录（不会自动匹配）';
    bd.className = 'dpl-btn';
  } else if (dpl.valid) {
    bd.textContent = `dplcache ✓ ${dpl.fhm2d}`;
    bd.title = `手动指定的 dplcache 目录：\n${p}\n（${dpl.fhm2d} 个 .fhm2d）· 点击修改或清除`;
    bd.className = 'dpl-btn on';
  } else {
    bd.textContent = 'dplcache 路径失效';
    bd.title = `手动指定的路径不存在或其中没有 .fhm2d：\n${p}\n点击重新选择`;
    bd.className = 'dpl-btn bad';
  }
}

async function refreshState() {
  const j = await apiGet('/api/state');
  S.state = j.state;
  syncChrome();
}

/* ---------------- index modal ---------------- */
function openIndexModal() {
  const cur = (S.state && S.state.workspace) || '';
  const { modal } = openModal(`
    <h3>索引全部机体</h3>
    <div class="desc">选择 EXVS2 工作区（解包后的 OB 工作区文件夹，内含 <span class="mono">040msc / 003motion / 006effect / 002chara / 041cpm</span>）。索引文件与之后生成的所有文件都会放在该工作区内。<br>如果工作区里只有游戏本体（没有解包的机体包），请先点右上角「dplcache」手动选择 <span class="mono">data\\x64\\dplcache_release</span> 目录（不会自动匹配）。</div>
    <div class="field">
      <label>工作区路径</label>
      <div class="path-row">
        <input type="text" id="idxPath" placeholder="输入或粘贴工作区文件夹路径" value="${esc(cur)}">
        <button class="btn" id="idxBrowse">浏览…</button>
      </div>
    </div>
    <div class="note" id="idxNote">点击「开始索引」会扫描工作区中的 040msc、003motion、006effect、002chara、041cpm，并生成 <span class="mono">EXVSMOD/index.json</span>。</div>
    <div class="err" id="idxErr"></div>
    <div class="modal-foot">
      <button class="btn" id="idxCancel">取消</button>
      <button class="btn btn-blue" id="idxGo">开始索引</button>
    </div>
  `);
  const inp = $('#idxPath', modal), err = $('#idxErr', modal), go = $('#idxGo', modal), browse = $('#idxBrowse', modal);
  $('#idxCancel', modal).onclick = closeModal;
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go.click(); });
  browse.onclick = async () => {
    browse.disabled = true;
    try {
      const j = await apiPost('/api/pick-folder', { title: '选择 EXVS2 工作区文件夹', initial: inp.value.trim() || cur });
      if (j.path) inp.value = j.path;
      else $('#idxNote', modal).textContent = '未选择文件夹；如果系统对话框没有弹出，请直接在上方输入或粘贴工作区路径。';
    } catch (e) { $('#idxNote', modal).textContent = '系统文件夹选择框不可用，请直接在上方输入工作区路径。'; }
    browse.disabled = false;
  };
  go.onclick = async () => {
    const p = inp.value.trim().replace(/^"|"$/g, '');
    if (!p) { err.textContent = '请填写工作区路径'; return; }
    err.textContent = '';
    go.disabled = true;
    go.innerHTML = '<span class="busy"></span>正在索引…';
    try {
      const j = await apiPost('/api/index', { path: p });
      S.state = j.state;
      syncChrome();
      closeModal();
      if (j.state.warning) toast('索引完成，但没找到任何机体资源：' + j.state.warning, 'err', 11000);
      else toast(`索引完成：工作区共找到 ${j.state.found} 台机体（脚本 ${j.state.counts.script} / 动作 ${j.state.counts.motion} / 特效 ${j.state.counts.effect} / 模型 ${j.state.counts.model} / 参数 ${j.state.counts.param || 0}${(j.state.dplcache && j.state.dplcache.length) ? '，含手动指定的 dplcache 资源' : ''}）`, 'ok', 6500);
      S.detail = null;
      goHome();
    } catch (e) {
      err.textContent = String(e.message || e);
      go.disabled = false;
      go.textContent = '开始索引';
    }
  };
  setTimeout(() => inp.focus(), 30);
}

function openDplModal() {
  const cur = (S.state && S.state.dpl && S.state.dpl.path) || '';
  const { modal } = openModal(`
    <h3>手动指定 dplcache</h3>
    <div class="desc">选择游戏目录下的 <span class="mono">data\\x64\\dplcache_release</span> 文件夹。EXVSMOD <b>不会自动匹配</b> dplcache：只有在这里手动指定后，工作区里没有解包好的机体包时，才会按哈希从该目录读取 <span class="mono">*.fhm2d</span>；首次打开某机体时才解包到 <span class="mono">EXVSMOD/work/</span>，导出、备份、重新打包的产物仍全部写在本工作区。</div>
    <div class="field">
      <label>dplcache_release 目录</label>
      <div class="path-row">
        <input type="text" id="dplPath" value="${esc(cur)}">
        <button class="btn" id="dplBrowse">浏览…</button>
      </div>
    </div>
    <div class="note" id="dplNote">保存或清除后会自动重新索引当前工作区。</div>
    <div class="err" id="dplErr"></div>
    <div class="modal-foot">
      <button class="btn" id="dplClear" style="margin-right:auto">清除设置</button>
      <button class="btn" id="dplCancel">取消</button>
      <button class="btn btn-blue" id="dplGo">保存</button>
    </div>
  `);
  const inp = $('#dplPath', modal), err = $('#dplErr', modal), go = $('#dplGo', modal), browse = $('#dplBrowse', modal), clr = $('#dplClear', modal);
  $('#dplCancel', modal).onclick = closeModal;
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go.click(); });
  browse.onclick = async () => {
    browse.disabled = true;
    try {
      const j = await apiPost('/api/pick-folder', { title: '选择 dplcache_release 文件夹', initial: inp.value.trim() || cur });
      if (j.path) inp.value = j.path;
      else $('#dplNote', modal).textContent = '未选择文件夹；如果系统对话框没有弹出，请直接在上方输入或粘贴路径。';
    } catch (e) { $('#dplNote', modal).textContent = '系统文件夹选择框不可用，请直接在上方输入或粘贴路径。'; }
    browse.disabled = false;
  };
  const submit = async (pathVal, label) => {
    err.textContent = '';
    go.disabled = true; clr.disabled = true;
    go.innerHTML = '<span class="busy"></span>保存中…';
    try {
      const j = await apiPost('/api/dplcache', { path: pathVal });
      S.state = j.state;
      syncChrome();
      closeModal();
      if (j.indexError) toast(`${label}，但重新索引失败：${j.indexError}`, 'err', 9000);
      else toast(label + (S.state && S.state.indexed ? `，已重新索引（找到 ${j.state.found} 台机体）` : ''), 'ok', 6000);
      S.detail = null;
      goHome();
    } catch (e) {
      err.textContent = String(e.message || e);
      go.disabled = false; clr.disabled = false;
      go.textContent = '保存';
    }
  };
  go.onclick = () => submit(inp.value.trim().replace(/^"|"$/g, ''), '已保存 dplcache 设置');
  clr.onclick = () => submit('', '已清除 dplcache 设置');
  setTimeout(() => inp.focus(), 30);
}

/* ---------------- home ---------------- */
function goHome() {
  if (window.PVUI) PVUI.stop();
  S.page = 'home'; S.cat = null; S.unitKey = null; S.detail = null;
  syncChrome();
  const st = S.state;
  const main = $('#main');
  if (!st || !st.indexed) {
    main.innerHTML = `
      <section class="home-hero">
        <div class="big">EXVS2 机体 MOD 工作台</div>
        <div class="sub">先选择工作区并索引全部机体；之后在「机体脚本 / 机体动作 / 特效 / 机体模型 / Param 参数」或「镜头」工具中挑选机体进行解包、导出、替换、编辑与重新打包。<br>所有产物都会写入所选工作区，不会改动其它目录。</div>
        <div class="home-steps">
          <div class="home-step"><b>01</b> 点击「索引全部机体」选择工作区</div>
          <div class="home-step"><b>02</b> 选择上方分类并搜索机体</div>
          <div class="home-step"><b>03</b> 解包 / 导出 / 替换 / 打包</div>
        </div>
        <button class="btn btn-blue" id="heroIdx" style="margin-top:6px;font-size:15px;padding:12px 26px">索引全部机体</button>
      </section>`;
    $('#heroIdx').onclick = openIndexModal;
    return;
  }
  const c = st.counts || {};
  const total = st.db_total || 1;
  const tile = (cat, val) => {
    const m = CATS[cat];
    const pct = Math.min(100, (val / total) * 100);
    return `<div class="stat-card" data-cat="${cat}" style="--accent:${m.accent}">
      <div class="k">${m.label}</div>
      <div class="v">${val}<small>/ ${total} 台</small></div>
      <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
    </div>`;
  };
  main.innerHTML = `
    <div class="ws-banner panel" style="padding:14px 18px">
      <div>
        <div class="section-title" style="margin-bottom:6px">当前工作区</div>
        <div class="path">${esc(st.workspace)}</div>
        <div class="meta">索引时间 ${esc(st.indexed_at || '-')} · 工作区已找到 ${st.found} 台机体资源 · 机体库共 ${st.db_total} 台</div>
        ${(st.dpl && st.dpl.path) ? `<div class="meta">dplcache（手动指定）：<span class="mono">${esc(st.dpl.path)}</span>${st.dpl.valid ? ` · ${st.dpl.fhm2d} 个 .fhm2d` : ' · <span style="color:var(--warn)">路径无效</span>'}</div>` : ''}
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" id="homeReIdx">重新索引 / 更换工作区</button>
        <button class="btn btn-blue" id="homeOpenRoot">打开工作区</button>
      </div>
    </div>
    ${st.warning ? `<div class="ws-warn"><b>没找到机体资源</b><span>${esc(st.warning)}</span><button class="btn ws-warn-btn" id="homeWarnReIdx">重新选择工作区</button></div>` : ''}
    <div class="stats-grid" id="homeStats">
      ${tile('script', c.script || 0)}
      ${tile('motion', c.motion || 0)}
      ${tile('effect', c.effect || 0)}
      ${tile('model', c.model || 0)}
      ${tile('param', c.param || 0)}
    </div>
    <div class="panel" style="margin-top:16px;padding:16px 20px">
      <div class="section-title" style="margin-bottom:8px">工作区输出</div>
      <div class="muted" style="font-size:13px;line-height:2">
        · 脚本：2.c 写入 <span class="mono">040msc/&lt;机体&gt;/2.c</span>，打包后的 2.dscex 写回同目录（原文件自动备份）。<br>
        · 动作 / 特效 / 模型 / 参数：导出文件位于 <span class="mono">EXVSMOD/exports/</span> 下的对应子目录，备份位于 <span class="mono">EXVSMOD/backup/</span>，重新打包的 .fhm2d 位于 <span class="mono">EXVSMOD/out/</span> 下的对应子目录，日志位于 <span class="mono">EXVSMOD/logs/</span>。
      </div>
    </div>
    <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn btn-red" data-go="script">进入机体脚本 →</button>
      <button class="btn btn-red" data-go="motion">进入机体动作 →</button>
      <button class="btn btn-red" data-go="effect">进入特效 →</button>
      <button class="btn btn-blue" data-go="model">进入机体模型 →</button>
      <button class="btn" data-go="param">进入 Param 工具 →</button>
      <button class="btn" data-cam="1">进入镜头工具 →</button>
    </div>`;
  $('#homeReIdx').onclick = openIndexModal;
  if ($('#homeWarnReIdx')) $('#homeWarnReIdx').onclick = openIndexModal;
  $('#homeOpenRoot').onclick = () => apiPost('/api/open', { path: st.workspace }).catch(e => toast(e.message, 'err'));
  $$('#homeStats .stat-card').forEach(el => { el.onclick = () => goUnits(el.dataset.cat); });
  $$('[data-go]').forEach(b => { b.onclick = () => goUnits(b.dataset.go); });
  $$('[data-cam]').forEach(b => { b.onclick = goCamera; });
}

/* ---------------- units list ---------------- */
function goUnits(cat) {
  if (window.PVUI) PVUI.stop();
  if (!S.state || !S.state.indexed) {
    toast('请先点击顶部「索引全部机体」选择工作区', 'info');
    openIndexModal();
    return;
  }
  S.page = 'units'; S.cat = cat; S.unitKey = null; S.detail = null;
  S.unitsState.q = '';
  S.unitsState.only = (S.state.counts && S.state.counts[cat] > 0);
  syncChrome();
  const m = CATS[cat];
  const main = $('#main');
  main.innerHTML = `
    <style>#main { --cat-accent: ${m.accent}; }</style>
    <div class="crumb"><span>${m.label}</span><span class="sep">/</span><span class="cur">选择机体</span></div>
    <div class="muted" style="font-size:12px;margin-bottom:10px" id="unitSource"></div>
    <div class="toolbar">
      <div class="search-wrap"><input type="text" id="uSearch" placeholder="搜索机体名、驾驶员、代码名或 ID…" autocomplete="off"></div>
      <label class="chk"><input type="checkbox" id="uOnly" ${S.unitsState.only ? 'checked' : ''}>仅显示工作区已有</label>
      ${S.state.unitTables?.roster?'<label class="chk"><input type="checkbox" id="uListed">仅角色表机体</label>':''}
      <div class="count-line" id="uCount">加载中…</div>
    </div>
    <div id="unitGrid" class="unit-grid"></div>`;
  const tables=S.state.unitTables||{}, source=$('#unitSource');
  source.textContent=[tables.mapping?'Character ID Table · '+tables.mapping.count+' 条':'使用内置映射',
    tables.roster?'Character List · '+tables.roster.count+' 台':'',...(tables.warnings||[])].filter(Boolean).join('　');
  source.title=[tables.mapping?.source,tables.roster?.source].filter(Boolean).join('\n');
  const inp = $('#uSearch'), only = $('#uOnly');
  let timer = null;
  const run = () => loadUnitList();
  inp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 200); });
  only.addEventListener('change', run);
  $('#uListed')?.addEventListener('change',run);
  // restore previous query from state if returning? keep fresh per tab
  loadUnitList();
}

async function loadUnitList() {
  const cat = S.cat;
  const grid = $('#unitGrid');
  if (!grid) return;
  const q = ($('#uSearch') ? $('#uSearch').value : '').trim();
  const only = $('#uOnly') ? $('#uOnly').checked : false;
  const reqId = ++S.unitsState.reqId;
  grid.innerHTML = `<div class="spinner-row" style="grid-column:1/-1"><span class="busy"></span>正在读取机体列表…</div>`;
  try {
    const j = await apiGet(`/api/units?cat=${cat}&q=${encodeURIComponent(q)}&only=${only ? 1 : 0}&listed=${$('#uListed')?.checked?1:0}`);
    if (reqId !== S.unitsState.reqId) return;
    const cnt = $('#uCount');
    if (cnt) cnt.textContent = `匹配 ${j.matched} 台 · 工作区可用 ${j.available} 台 · 库内共 ${j.db_total} 台`;
    if (!j.items.length) {
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="big">没有匹配的机体</div>${only ? '工作区里还没有这类资源，或可取消「仅显示工作区已有」查看全部机体库。' : '换个关键词试试，或先点击顶部「索引全部机体」。'}</div>`;
      return;
    }
    grid.innerHTML = j.items.map(u => {
      const title = u.name || u.packName;
      const sub = u.name && u.name !== u.packName ? u.packName : (u.characterId ? 'ID ' + u.characterId : '');
      const badge = u.available ? `<span class="pill ok">资源就绪</span>` : `<span class="pill no">工作区无资源</span>`;
      return `<div class="unit-card ${u.available ? '' : 'dimmed'}" data-key="${esc(u.key)}">
        <div class="u-top"><div class="u-name" title="${esc(title)}">${esc(title)}</div>${badge}</div>
        <div class="u-pack">${esc(sub || u.packName || '')}</div>
        <div class="u-meta">
          ${u.characterId ? `<span class="pill id">#${esc(u.characterId)}</span>` : ''}
          ${u.pilot ? `<span>${esc(u.pilot)}</span>` : ''}
          ${u.hash ? `<span class="pill">${esc(u.hash)}</span>` : ''}
          ${u.mapped&&!u.listed ? '<span class="pill">ID 表</span>' : ''}
          ${u.extra ? `<span class="pill">工作区新增</span>` : ''}
        </div>
      </div>`;
    }).join('');
    $$('.unit-card', grid).forEach(el => { el.onclick = () => goUnit(cat, el.dataset.key); });

  } catch (e) {
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1">${esc(e.message || e)}</div>`;
  }
}

/* ---------------- unit detail ---------------- */
function goUnit(cat, key) {
  if (window.PVUI) PVUI.stop();
  S.page = 'unit'; S.cat = cat; S.unitKey = key; S.detail = null; S.detailFilter = '';
  syncChrome();
  const m = CATS[cat];
  $('#main').innerHTML = `<style>#main { --cat-accent: ${m.accent}; }</style>
    <div class="crumb"><span class="link" id="dBack">${m.label}</span><span class="sep">/</span><span class="link" id="dBack2">选择机体</span><span class="sep">/</span><span class="cur">加载中…</span></div>
    <div class="spinner-row"><span class="busy"></span>正在读取机体资源…</div>`;
  $('#dBack').onclick = () => goUnits(cat);
  $('#dBack2').onclick = () => goUnits(cat);
  loadDetail(true);
}

async function loadDetail(initial = false) {
  const cat = S.cat, key = S.unitKey;
  try {
    const j = await apiGet(`/api/unit?cat=${cat}&key=${encodeURIComponent(key)}`);
    S.detail = j;
    paintDetail(initial);
  } catch (e) {
    $('#main').innerHTML = `<div class="empty"><div class="big">无法读取机体资源</div>${esc(e.message || e)}<div style="margin-top:14px"><button class="btn" id="dErrBack">返回列表</button></div></div>`;
    $('#dErrBack').onclick = () => goUnits(cat);
  }
}

function unitHeaderHtml(d) {
  const u = d.unit, res = d.resource, m = CATS[S.cat];
  return `
    <div class="crumb"><span class="link" id="dBack">${m.label}</span><span class="sep">/</span><span class="link" id="dBack2">选择机体</span><span class="sep">/</span><span class="cur">${esc(u.name || u.packName)}</span></div>
    <div class="unit-head">
      <div style="min-width:0">
        <div class="t">${esc(u.name || u.packName)}</div>
        <div class="s">${esc(u.packName || '')}${u.characterId ? ' · ID ' + esc(u.characterId) : ''}${u.pilot ? ' · ' + esc(u.pilot) : ''}</div>
        <div class="chips">
          ${res ? `<span class="chip ok">● 工作区已有资源</span><span class="chip info">${res.kind === 'dir' ? '已解包文件夹' : '.fhm2d 压缩包'}</span><span class="chip">${esc(res.path)}</span>` : `<span class="chip warn">● 工作区未找到 ${m.route}/${esc(u.packName || '')}</span>`}
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="dList">← 返回机体列表</button>
      </div>
    </div>`;
}

function paintDetail(initial) {
  const d = S.detail, cat = S.cat, m = CATS[cat];
  const main = $('#main');
  const header = unitHeaderHtml(d);
  if (!d.resource) {
    main.innerHTML = `<style>#main { --cat-accent: ${m.accent}; }</style>${header}
      <div class="empty"><div class="big">工作区里没有这台机体的${m.label}资源</div>
        需要把 <span class="mono">${m.route}/${esc(d.unit.packName)}</span>（已解包文件夹 + _structure.json，或 .fhm2d 文件）放到工作区中，再重新索引。<br>
        <div style="margin-top:14px"><button class="btn" id="emptyIdx">重新索引工作区</button></div>
      </div>`;
    bindHeader();
    $('#emptyIdx').onclick = openIndexModal;
    return;
  }
  if (cat === 'script') paintScript(header);
  else if (cat === 'motion') paintMotion(header);
  else if (cat === 'param') paintParam(header);
  else if (cat === 'model') paintModelWorkspace(d);
  else paintAssets(header);
}

function bindHeader() {
  const b1 = $('#dBack'), b2 = $('#dBack2'), b3 = $('#dList');
  if (b1) b1.onclick = () => goUnits(S.cat);
  if (b2) b2.onclick = () => goUnits(S.cat);
  if (b3) b3.onclick = () => goUnits(S.cat);
}

/* ---------------- script detail ---------------- */
function paintScript(header) {
  const d = S.detail, info = d.script, main = $('#main');
  main.innerHTML = `<style>#main { --cat-accent: #ff3b4f; }</style>${header}
    <div class="action-bar">
      <button class="btn btn-red" id="btnUnpack">解包成 2.c</button>
      <button class="btn btn-blue" id="btnPack">打包 2.c</button>
      <button class="btn" id="btnOpenDir">打开脚本目录</button>
      <span class="hint">解包：2.dscex → 2.c（mscdec）　打包：2.c → 2.dscex（msclang，自动备份原 2.dscex）</span>
    </div>
    <div class="script-grid">
      <div>
        <div class="panel" style="margin-bottom:14px">
          <div class="section-title">脚本文件</div>
          ${fileCardHtml('dscex', '2.dscex', info.path, `${fmtSize(info.dscexSize)} · ${info.dscexMtime}`)}
          ${info.cExists
            ? fileCardHtml('2.c', '2.c', info.cPath, `${fmtSize(info.cSize)} · ${info.cMtime}`)
            : `<div class="file-card"><div class="ico">2.c</div><div class="fi"><div class="fn" style="color:var(--dim)">尚未解包</div><div class="fp">点击「解包成 2.c」生成</div></div></div>`}
        </div>
        <div class="panel">
          <div class="section-title">运行日志</div>
          <div class="log-box" id="scriptLog">等待操作…</div>
        </div>
      </div>
      <div class="panel">
        <div class="section-title">2.c 预览 ${info.cExists ? '' : '（尚未生成）'}</div>
        <pre class="code-preview" id="scriptPreview">${esc(info.cExists ? currentPreview() : '// 还没有 2.c，请先点击「解包成 2.c」。')}</pre>
      </div>
    </div>`;
  bindHeader();
  $('#btnOpenDir').onclick = () => apiPost('/api/open', { path: S.state.workspace + '/' + info.dir }).catch(e => toast(e.message, 'err'));
  $('#btnUnpack').onclick = async () => {
    const b = $('#btnUnpack'); b.disabled = true; b.innerHTML = '<span class="busy"></span>解包中…';
    $('#scriptLog').textContent = '运行 mscdec...';
    try {
      const j = await apiPost('/api/script/unpack', { key: S.unitKey });
      S.detail.script = j.info; S.detail._preview = j.preview || '';
      paintScript(headerAfter()); // refresh cards & preview
      $('#scriptLog').textContent = (j.console || '') + `\n\n输出: ${j.cPath}\n日志: ${j.logPath}`;
      toast(`2.c 已生成：${j.cPath}`, 'ok', 6000);
    } catch (e) {
      $('#scriptLog').textContent = String(e.message || e);
      showMessage('解包失败', e.message || String(e), false);
      b.disabled = false; b.textContent = '解包成 2.c';
    }
  };
  $('#btnPack').onclick = async () => {
    if (!S.detail.script.cExists) { toast('还没有 2.c，请先解包', 'info'); return; }
    const b = $('#btnPack'); b.disabled = true; b.innerHTML = '<span class="busy"></span>编译中…';
    $('#scriptLog').textContent = '运行 msclang...';
    try {
      const j = await apiPost('/api/script/pack', { key: S.unitKey });
      S.detail.script = j.info;
      paintScript(headerAfter());
      $('#scriptLog').textContent = (j.console || '') + `\n\n已写回: ${j.dscexPath}\n原文件备份: ${j.backupPath}\n日志: ${j.logPath}`;
      toast(`打包完成，已写回 ${j.dscexPath}（备份：${j.backupPath}）`, 'ok', 7000);
    } catch (e) {
      $('#scriptLog').textContent = String(e.message || e);
      showMessage('打包失败', e.message || String(e), false);
      b.disabled = false; b.textContent = '打包 2.c';
    }
  };
  function headerAfter() { return unitHeaderHtml(S.detail); }
  function currentPreview() {
    if (S.detail._preview) return S.detail._preview;
    return '// 2.c 已存在，点击「打开脚本目录」查看，或重新解包以显示预览。';
  }
}

function fileCardHtml(ico, name, path, meta) {
  return `<div class="file-card"><div class="ico">${esc(ico)}</div><div class="fi"><div class="fn">${esc(name)}</div><div class="fp">${esc(path)}</div></div><div class="fx">${esc(meta)}</div></div>`;
}

/* ---------------- motion detail ---------------- */
function paintMotion(header) {
  const d = S.detail, main = $('#main');
  const clips = d.clips || [];
  const pk = d.packInfo || {};
  d._export = d._export || null;
  const headerStr = `${header}
    <div class="action-bar">
      <button class="btn btn-blue" id="btnPack">打包动作包 (.fhm2d)</button>
      <button class="btn" id="btnOpenOut">打开 out 目录</button>
      <button class="btn btn-red" id="btnImport">导入新动作…</button>
      <span class="hint">动作包 ${esc(pk.packName || '')} · ${esc(pk.hash || '')} · ${clips.length} 个动作</span>
    </div>`;
  main.innerHTML = `<style>#main { --cat-accent: #ff3b4f; }</style>${headerStr}
    <div class="toolbar" style="margin-bottom:12px">
      <div class="search-wrap"><input type="text" id="clipSearch" placeholder="筛选动作名称，例如 landlong / runbgn / 20headgrab…" autocomplete="off"></div>
      <div class="count-line" id="clipCount"></div>
    </div>
    <div id="exportBar"></div>
    <div class="list-panel">
      <div class="list-head"><span>动作名称</span><span>大小</span><span>修改</span><span style="text-align:right">操作</span></div>
      <div class="list-scroll" id="clipList"></div>
    </div>`;
  bindHeader();
  if (S.detail._outAbs) showOutBar('motion');
  $('#btnOpenOut').onclick = () => {
    const p = S.state.workspace + '/EXVSMOD/out/003motion';
    apiPost('/api/open', { path: p }).catch(e => toast(e.message, 'err'));
  };
  $('#btnPack').onclick = () => packPack('motion');
  $('#btnImport').onclick = openMotionImportModal;
  const si = $('#clipSearch');
  si.addEventListener('input', () => { S.detailFilter = si.value.trim(); renderClipList(); });
  S.detailFilter = '';
  renderClipList();

  function renderClipList() {
    const q = S.detailFilter.toLowerCase();
    const list = clips.filter(c => !q || c.name.toLowerCase().includes(q) || String(c.index).includes(q));
    $('#clipCount').textContent = `${list.length} / ${clips.length} 个动作`;
    const box = $('#clipList');
    if (!list.length) { box.innerHTML = `<div class="empty" style="border:0">没有匹配的动作</div>`; return; }
    box.innerHTML = list.map(c => `<div class="row" data-idx="${c.index}">
        <div class="rn" title="${esc(c.name)}">${highlight(c.name, q)}</div>
        <div class="rs">${fmtSize(c.size)}</div>
        <div class="rm">${esc(c.mtime || '-')}</div>
        <div class="ra">
          <button class="btn btn-sm btn-pv" data-act="preview" data-idx="${c.index}" title="在 3D 预览里播放这个动作">预览</button>
          <button class="btn btn-sm" data-act="export" data-idx="${c.index}">NUANMB</button>
          <button class="btn btn-sm btn-blue" data-act="fbx" data-idx="${c.index}" title="导出默认主体模型、骨骼和当前动作（60 fps）">导出 FBX</button>
          <button class="btn btn-sm btn-red" data-act="replace" data-idx="${c.index}">替换</button>
        </div>
      </div>`).join('');
    $$('[data-act="preview"]', box).forEach(b => {
      b.onclick = () => { const c = clips.find(x => x.index === +b.dataset.idx); PVUI.openMotion(S.unitKey, +b.dataset.idx, c ? c.name : ''); };
    });
    $$('[data-act="export"]', box).forEach(b => { b.onclick = () => doMotionExport(+b.dataset.idx); });
    $$('[data-act="fbx"]', box).forEach(b => {
      b.onclick = async () => {
        b.disabled = true;
        b.textContent = '导出中…';
        try { await doMotionExport(+b.dataset.idx, 'fbx'); }
        finally { b.disabled = false; b.textContent = '导出 FBX'; }
      };
    });
    $$('[data-act="replace"]', box).forEach(b => { b.onclick = () => pickAndUpload(`/api/motion/replace?cat=motion&key=${encodeURIComponent(S.unitKey)}&index=${b.dataset.idx}`, '.nuanmb', `已替换动作 #${b.dataset.idx}`, () => loadDetail(false)); });
  }
  function renderExportBar() {
    const bar = $('#exportBar');
    if (!d._export) { bar.innerHTML = ''; return; }
    bar.innerHTML = `<div class="panel" style="padding:10px 14px;margin-bottom:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <span class="chip ok">已导出</span><span class="mono" style="font-size:12px;color:#b9c0e8;word-break:break-all">${esc(d._export.path)}</span>
      <button class="btn btn-sm" id="btnOpenExported" style="margin-left:auto">打开所在文件夹</button></div>`;
    $('#btnOpenExported').onclick = () => apiPost('/api/open', { path: d._export.abs }).catch(e => toast(e.message, 'err'));
  }
  renderExportBar();

  async function doMotionExport(index, format = 'nuanmb') {
    try {
      const j = await apiPost('/api/motion/export', { key: S.unitKey, index, format });
      if (S.detail !== d || !$('#exportBar')) { toast(`已导出到 ${j.path}`, 'ok'); return; }
      d._export = { path: j.path, abs: j.abs };
      renderExportBar();
      const info = format === 'fbx' ? `FBX · ${j.frames} 帧 · 匹配 ${j.tracks} 条轨道 · 未匹配 ${j.unmatched} 条` : 'NUANMB';
      toast(`${info} · 已导出到 ${j.path}`, 'ok', 5000);
    } catch (e) { showMessage('导出失败', e.message || String(e), false); }
  }
}

function openMotionImportModal() {
  const { modal } = openModal(`
    <h3>导入新动作</h3>
    <div class="desc">上传一个 <span class="mono">.nuanmb</span> 动作片段，写入当前机体的动作包并更新结构 JSON（exvs2-json add-motion）。不会覆盖已有动作。</div>
    <div class="field"><label>动作文件</label>
      <label class="file-pick" id="impPick"><input type="file" id="impFile" accept=".nuanmb" hidden><span>点击选择 .nuanmb 文件…</span></label>
    </div>
    <div class="field"><label>动作名称（写入后的文件名，不含后缀）</label><input type="text" id="impName" placeholder="例如 my_new_action"></div>
    <div class="field" style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div><label>actionId（十六进制或十进制）</label><input type="text" id="impAid" value="0x12345678"></div>
      <div><label>modelId（可留 0）</label><input type="text" id="impMid" value="0"></div>
    </div>
    <div class="note">动作会被添加到动作包的 <span class="mono">0/0</span> 目录下；导入后请点击「打包动作包」生成 .fhm2d。actionId 需与脚本/运行时引用一致才会生效。</div>
    <div class="err" id="impErr"></div>
    <div class="modal-foot"><button class="btn" id="impCancel">取消</button><button class="btn btn-blue" id="impGo">导入</button></div>
  `, true);
  const fileIn = $('#impFile', modal), pick = $('#impPick', modal), nameIn = $('#impName', modal), err = $('#impErr', modal);
  fileIn.onchange = () => {
    if (fileIn.files[0]) {
      pick.classList.add('has');
      pick.querySelector('span').textContent = fileIn.files[0].name + ' · ' + fmtSize(fileIn.files[0].size);
      if (!nameIn.value) nameIn.value = fileIn.files[0].name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_\-]/g, '_');
    }
  };
  $('#impCancel', modal).onclick = closeModal;
  $('#impGo', modal).onclick = async () => {
    const f = fileIn.files[0];
    err.textContent = '';
    if (!f) { err.textContent = '请选择 .nuanmb 文件'; return; }
    const nm = nameIn.value.trim();
    if (!/^[A-Za-z0-9_\-\.]+$/.test(nm)) { err.textContent = '动作名称只能包含字母、数字、下划线、短横线、点'; return; }
    const go = $('#impGo', modal); go.disabled = true; go.innerHTML = '<span class="busy"></span>导入中…';
    try {
      const qs = `cat=motion&key=${encodeURIComponent(S.unitKey)}&name=${encodeURIComponent(nm)}&actionId=${encodeURIComponent($('#impAid', modal).value.trim())}&modelId=${encodeURIComponent($('#impMid', modal).value.trim())}`;
      const j = await apiPost('/api/motion/import?' + qs, f);
      closeModal();
      const rep = j.report || {};
      showMessage('导入新动作完成', `已添加 ${rep.filesAdded != null ? rep.filesAdded : 1} 个文件，动作包当前共 ${rep.totalFiles != null ? rep.totalFiles : '?'} 个文件。\n写入: ${(rep.added && rep.added[0] && rep.added[0].targetPath) || nm + '.nuanmb'}\n${(rep.warnings || []).join('\n') || ''}\n\n记得点击「打包动作包 (.fhm2d)」生成新的动作包。`, true);
      loadDetail(false);
    } catch (e) {
      err.textContent = String(e.message || e);
      go.disabled = false; go.textContent = '导入';
    }
  };
}

/* ---------------- effect / model detail ---------------- */
function modelTools(f) {
  if (!f.exists) return '';
  const button = (op, label, cls = '') => `<button class="btn btn-sm ${cls}" data-model="${op}" data-idx="${f.index}">${label}</button>`;
  if (['.numdlb','.numshb','.nusktb'].includes(f.ext))
    return button('view','预览 FBX','btn-pv') + button('fbx','导出 FBX','btn-blue');
  if (f.ext === '.nutexb') return button('image','预览 PNG','btn-pv') + button('png','导出 PNG','btn-blue');
  return f.ext === '.numatb' ? button('material','材质预览 / 编辑','btn-pv') : '';
}

function textureUrl(key, file) {
  return `/api/preview/texture?cat=model&key=${encodeURIComponent(key)}&file=${encodeURIComponent(file.inner)}&v=${Date.now()}`;
}

function showPNG(key, file, save) {
  const {modal} = openModal(`<h3>PNG 贴图预览</h3><div class="desc">${esc(file.name)}</div>
    <div class="png-stage"><img alt="正在解码贴图…"></div>
    <div class="modal-foot"><span class="hint" style="margin-right:auto"></span>
    <button class="btn" data-zoom>原始大小</button><button class="btn btn-blue" data-save>导出 PNG</button>
    <button class="btn" data-close>关闭</button></div>`, true);
  const img = $('img', modal);
  img.onload = () => $('.hint',modal).textContent = img.naturalWidth + ' × ' + img.naturalHeight;
  img.onerror = () => img.alt = '解码失败，点击导出查看原因';
  img.src = textureUrl(key,file);
  $('[data-zoom]',modal).onclick = e => e.target.textContent = img.classList.toggle('full') ? '适应窗口' : '原始大小';
  $('[data-save]',modal).onclick = save;
  $('[data-close]',modal).onclick = closeModal;
}

async function editMaterial(key, file, files) {
  const request = extra => apiPost(extra.changes ? '/api/material/save' : '/api/material/inspect', {key,index:file.index,...extra});
  const doc = await request({});
  const textures = files.filter(x => x.ext === '.nutexb');
  const peer=files.find(x=>x.inner.toLowerCase()===file.inner.toLowerCase().replace(/__(maya|nust)__/i,(_,p)=>p.toLowerCase()==='maya'?'__nust__':'__maya__') && x!==file);
  const {modal,mask} = openModal(`<h3>材质参数 · ${file.name.includes('__nust__')?'Nust':file.name.includes('__maya__')?'Maya':'MATL'}</h3><div class="desc">${esc(file.name)} · MATL 1.6</div>
    <div class="mat-layout"><div class="mat-list">
    ${peer?'<button class="btn" data-peer>切换至 '+(peer.name.includes('__maya__')?'Maya':'Nust')+' 配置</button>':''}
    ${doc.groups.map((g,i)=>`<button data-entry="${i}">${esc(g.name)}<small>${esc(g.shader||'默认着色器')}</small></button>`).join('')}</div>
    <div><select data-group>${doc.groups.map((g,i)=>`<option value="${i}">${esc(g.name)} · ${esc(g.shader || '默认着色器')}</option>`).join('')}</select>
    <div class="mat-fields"></div></div></div><div class="modal-foot">
    <button class="btn" data-copy>复制 JSON</button>
    <span class="hint" style="margin-right:auto"></span><button class="btn" data-reset>重置</button>
    <button class="btn" data-close>关闭</button><button class="btn btn-blue" data-save>保存修改</button></div>`,true);
  modal.classList.add('model-dialog');
  mask.addEventListener('mousedown',e=>{if(e.target===mask)e.stopImmediatePropagation()},true);
  const changes = new Map(), group = $('[data-group]',modal), save = $('[data-save]',modal);
  function status(){
    save.disabled = !changes.size;
    $('.hint',modal).textContent = changes.size ? `已修改 ${changes.size} 项 · 保存前自动备份` : '保存后需重新打包模型包';
  }
  function render(){
    $$('[data-entry]',modal).forEach(b=>b.classList.toggle('active',b.dataset.entry===group.value));
    const box = $('.mat-fields',modal);
    box.innerHTML = '';
    for (const f of doc.groups[group.value]?.fields || []) {
      const row = document.createElement('div');
      row.className = 'mat-row';
      const name=materialParamName(f.id);
      row.innerHTML = `<span>${esc(name||f.label)} <small>${name?esc(f.label)+' · ':''}#${f.id}</small></span><div></div>`;
      box.append(row);
      const controls = row.lastElementChild;
      const initial = f.values || f.text;
      const update = value => {
        if (JSON.stringify(initial) === JSON.stringify(value)) changes.delete(f.key);
        else changes.set(f.key,value);
        row.classList.toggle('changed',changes.has(f.key));
        status();
      };
      const current = changes.get(f.key) ?? initial;
      row.classList.toggle('changed',changes.has(f.key));
      if (f.kind === 11) {
        const input = document.createElement('input'), img = document.createElement('img');
        input.type = 'text'; input.value = current;
        controls.append(img,input);
        const thumbnail = () => {
          const name = input.value.split(/[\\/]/).pop().toLowerCase().replace(/\.nutexb$/,'');
          const match = textures.find(x => x.name.toLowerCase() === name+'.nutexb');
          img.hidden = !match;
          if (match) img.src = textureUrl(key,match);
        };
        input.onchange = thumbnail;
        input.oninput = () => update(input.value);
        thumbnail();
      } else if (f.kind === 2 && f.values) {
        const input = document.createElement('input');
        input.type = 'checkbox'; input.checked = !!current[0];
        input.onchange = () => update([+input.checked]);
        controls.append(input);
      } else if (f.values) {
        const inputs = current.map((value,i) => {
          const input = document.createElement('input');
          input.type = 'text'; input.value = value ?? '';
          input.title = (f.kind === 7 ? 'RGBA'[i] : f.kind===16 ? ['U 缩放','V 缩放','旋转','U 偏移','V 偏移'][i] : '分量 '+(i+1));
          controls.append(input);
          return input;
        });
        const swatch = document.createElement('span');
        if (f.kind===7) controls.prepend(swatch);
        function refresh(){
          const values = inputs.map(x=>x.value.trim() ? Number(x.value) : NaN);
          swatch.style.background = `rgba(${values.slice(0,3).map(x=>255*x).join(',')},${values[3]})`;
          update(values);
        }
        inputs.forEach(x=>x.oninput=refresh);
        refresh();
      } else {
        controls.textContent = f.raw ? '只读 · '+f.raw : '只读';
      }
    }
    status();
  }
  const discard=()=>!changes.size||confirm('放弃未保存的材质修改？');
  $$('[data-entry]',modal).forEach(b=>b.onclick=()=>{group.value=b.dataset.entry;render()});
  if(peer)$('[data-peer]',modal).onclick=()=>{if(discard())editMaterial(key,peer,files).catch(e=>toast(e.message,'err'))};
  $('[data-copy]',modal).onclick=async()=>{
    const groups=structuredClone(doc.groups);
    for(const g of groups)for(const f of g.fields)if(changes.has(f.key))f[f.kind===11?'text':'values']=changes.get(f.key);
    await navigator.clipboard.writeText(JSON.stringify(groups,null,2));toast('已复制材质 JSON','ok');
  };
  group.onchange = render;
  $('[data-reset]',modal).onclick = () => { changes.clear(); render(); };
  $('[data-close]',modal).onclick = ()=>{if(discard())closeModal()};
  save.onclick = async () => {
    save.disabled = true;
    try {
      await request({version:doc.version,changes:Object.fromEntries(changes)});
      if (modal.isConnected) closeModal();
      toast('材质已保存，请重新打包模型包','ok');
      if (key===S.unitKey && S.cat==='model') loadDetail(false);
    } catch(e) { toast(e.message,'err'); status(); }
  };
  render();
}

function paintAssets(header) {
  const d = S.detail, cat = S.cat, m = CATS[cat];
  const groups = d.groups || [];
  const pk = d.packInfo || {};
  const main = $('#main');
  main.innerHTML = `<style>#main { --cat-accent: ${m.accent}; }</style>${header}
    <div class="action-bar">
      <button class="btn btn-blue" id="btnPack">打包${m.label}包 (.fhm2d)</button>
      <button class="btn" id="btnOpenOut">打开 out 目录</button>
      <button class="btn btn-pv" id="btnPreview">${cat === 'effect' ? '特效预览…' : '3D 预览'}</button>
      <button class="btn btn-red" id="btnImport">导入新${cat === 'effect' ? '特效' : '模型'}文件…</button>
      <span class="hint">资源包 ${esc(pk.packName || '')} · ${esc(pk.hash || '')} · ${d.totalFiles || 0} 个文件</span>
    </div>
    <div class="toolbar" style="margin-bottom:12px">
      <div class="search-wrap"><input type="text" id="grpSearch" placeholder="${cat === 'effect' ? '筛选特效名称，例如 bazooka / jabelin / muzzle…' : '筛选部位或文件名，例如 body / wep_bazooka / texture…'}" autocomplete="off"></div>
      <div class="count-line" id="grpCount"></div>
    </div>
    <div id="exportBar"></div>
    <div id="grpList"></div>`;
  bindHeader();
  $('#btnPack').onclick = () => packPack(cat);
  $('#btnOpenOut').onclick = () => {
    const p = S.state.workspace + '/EXVSMOD/out/' + m.route;
    apiPost('/api/open', { path: p }).catch(e => toast(e.message, 'err'));
  };
  $('#btnImport').onclick = () => openAssetImportModal(cat);
  $('#btnPreview').onclick = () => { if (cat === 'effect') PVUI.openEffect(S.unitKey); else PVUI.openModel('model', S.unitKey); };
  const si = $('#grpSearch');
  si.addEventListener('input', () => { S.detailFilter = si.value.trim(); renderGroups(); });
  S.detailFilter = '';
  if (d._export) renderExportBarAsset();
  renderGroups();

  function renderGroups() {
    const q = S.detailFilter.toLowerCase();
    const box = $('#grpList');
    let shownGroups = 0, shownFiles = 0;
    const parts = [];
    for (const g of groups) {
      let files = g.files;
      const gMatch = !q || g.name.toLowerCase().includes(q);
      if (!gMatch) files = files.filter(f => f.name.toLowerCase().includes(q) || f.ext.toLowerCase().includes(q));
      if (!files.length) continue;
      shownGroups++; shownFiles += files.length;
      const openCls = q ? ' open' : '';
      parts.push(`<div class="group-card${openCls}" data-group="${esc(g.name)}">
        <div class="group-head" data-toggle>
          <span class="caret">▶</span>
          <span class="gname">${highlight(g.name, q)}</span>
          <span class="gmeta">${files.length} 个文件</span>
          <span class="exts">${g.exts.map(x => `<span class="ext-badge ${['.numdlb', '.numshb', '.nusktb', '.efxbn', '.nutexb'].includes(x) ? 'hot' : ''}">${esc(x)}</span>`).join('')}</span>
        </div>
        <div class="group-body">
          ${files.map(f => `<div class="row">
            <div class="rn" title="${esc(f.inner)}">${highlight(f.name, q)}${f.exists ? '' : ' <span style="color:var(--warn)">(缺失)</span>'}</div>
            <div class="rs">${fmtSize(f.size)}</div>
            <div class="rm">${esc(f.ext)}</div>
            <div class="ra">
              ${cat==='model' ? modelTools(f) : ''}
              <button class="btn btn-sm" data-act="export" data-idx="${f.index}">${cat==='model'?'原文件':'导出'}</button>
              <button class="btn btn-sm btn-red" data-act="replace" data-idx="${f.index}">替换</button>
            </div>
          </div>`).join('')}
        </div>
      </div>`);
    }
    $('#grpCount').textContent = `${shownGroups} / ${groups.length} 组 · ${shownFiles} 个文件`;
    if (!parts.length) { box.innerHTML = `<div class="empty"><div class="big">没有匹配的条目</div>换个关键词试试。</div>`; return; }
    box.innerHTML = parts.join('');
    if (cat==='model') box.classList.add('model-files');
    $$('[data-model]',box).forEach(b => b.onclick = async () => {
      const file = findAssetFile(+b.dataset.idx), op = b.dataset.model, key = S.unitKey;
      b.disabled = true;
      try {
        if (op==='view') await PVUI.openModel('model',key,file.inner.split('/').slice(0,-1).join('/'));
        else if (op==='image') showPNG(key,file,()=>doAssetExport(file.index,'png'));
        else if (op==='material') await editMaterial(key,file,groups.flatMap(g=>g.files));
        else await doAssetExport(file.index,op);
      } catch(e) { showMessage('操作失败', e.message, false); }
      finally { b.disabled=false; }
    });
    $$('.group-head', box).forEach(h => { h.onclick = () => h.parentElement.classList.toggle('open'); });
    $$('[data-act="export"]', box).forEach(b => { b.onclick = () => doAssetExport(+b.dataset.idx); });
    $$('[data-act="replace"]', box).forEach(b => {
      b.onclick = () => {
        const f = findAssetFile(+b.dataset.idx);
        const ext = f ? f.ext : '';
        pickAndUpload(`/api/asset/replace?cat=${cat}&key=${encodeURIComponent(S.unitKey)}&index=${b.dataset.idx}`, ext, `已替换 ${f ? f.name : '文件'}`, () => loadDetail(false));
      };
    });
  }
  function findAssetFile(idx) {
    for (const g of groups) for (const f of g.files) if (f.index === idx) return f;
    return null;
  }
  async function doAssetExport(index,format) {
    try {
      const j = await apiPost('/api/asset/export', { cat, key: S.unitKey, index, format });
      d._export = { path: j.path, abs: j.abs };
      renderExportBarAsset();
      toast(`已导出到 ${j.path}`, 'ok', 5000);
    } catch (e) { showMessage('导出失败', e.message || String(e), false); }
  }
  function renderExportBarAsset() {
    const bar = $('#exportBar');
    if (!bar) return;
    if (!d._export) { bar.innerHTML = ''; return; }
    bar.innerHTML = `<div class="panel" style="padding:10px 14px;margin-bottom:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <span class="chip ok">已导出</span><span class="mono" style="font-size:12px;color:#b9c0e8;word-break:break-all">${esc(d._export.path)}</span>
      <button class="btn btn-sm" id="btnOpenExported" style="margin-left:auto">打开所在文件夹</button></div>`;
    $('#btnOpenExported').onclick = () => apiPost('/api/open', { path: d._export.abs }).catch(e => toast(e.message, 'err'));
  }
}

function openAssetImportModal(cat) {
  const isEff = cat === 'effect';
  const { modal } = openModal(`
    <h3>导入新${isEff ? '特效' : '模型'}文件</h3>
    <div class="desc">上传一个文件并作为新条目加入当前资源包。工具会<strong>克隆包内同后缀的已有条目</strong>（拷贝它在结构树中的元数据与目录位置），写入新文件后更新 <span class="mono">_structure.json</span>。</div>
    <div class="note">要求：包内必须已存在相同后缀的文件作为模板（例如导入 <span class="mono">.nutexb</span> 需要包里本来就有贴图）。导入后请点击「打包${CATS[cat].label}包 (.fhm2d)」验证并生成新包；游戏内可用性未经验证，建议先在游戏外确认。</div>
    <div class="field"><label>文件</label>
      <label class="file-pick" id="impPick"><input type="file" id="impFile" hidden><span>点击选择文件…</span></label>
    </div>
    <div class="field"><label>资源名称（文件名，不含后缀）</label><input type="text" id="impName" placeholder="例如 my_new_texture"></div>
    <div class="field"><label>后缀（自动从文件读取）</label><input type="text" id="impExt" readonly></div>
    <div class="err" id="impErr"></div>
    <div class="modal-foot"><button class="btn" id="impCancel">取消</button><button class="btn btn-blue" id="impGo">导入</button></div>
  `, true);
  const fileIn = $('#impFile', modal), pick = $('#impPick', modal), nameIn = $('#impName', modal), extIn = $('#impExt', modal), err = $('#impErr', modal);
  fileIn.onchange = () => {
    const f = fileIn.files[0];
    if (!f) return;
    const ext = (f.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
    pick.classList.add('has');
    pick.querySelector('span').textContent = f.name + ' · ' + fmtSize(f.size);
    extIn.value = ext;
    if (!nameIn.value) nameIn.value = f.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_\-]/g, '_');
  };
  $('#impCancel', modal).onclick = closeModal;
  $('#impGo', modal).onclick = async () => {
    const f = fileIn.files[0];
    err.textContent = '';
    if (!f) { err.textContent = '请选择文件'; return; }
    const nm = nameIn.value.trim();
    const ext = extIn.value.trim().toLowerCase();
    if (!/^[A-Za-z0-9_\-\.]+$/.test(nm)) { err.textContent = '名称只能包含字母、数字、下划线、短横线、点'; return; }
    if (!/^\.[A-Za-z0-9_]+$/.test(ext)) { err.textContent = '文件缺少有效后缀'; return; }
    const go = $('#impGo', modal); go.disabled = true; go.innerHTML = '<span class="busy"></span>导入中…';
    try {
      const j = await apiPost(`/api/asset/import?cat=${cat}&key=${encodeURIComponent(S.unitKey)}&name=${encodeURIComponent(nm)}&ext=${encodeURIComponent(ext)}`, f);
      closeModal();
      showMessage('导入新文件完成', `${j.note}\n写入路径: ${j.path}\n新条目索引: ${j.index}\n模板条目: ${j.template}\n\n请点击「打包${CATS[cat].label}包 (.fhm2d)」生成新的资源包。`, true);
      loadDetail(false);
    } catch (e) {
      err.textContent = String(e.message || e);
      go.disabled = false; go.textContent = '导入';
    }
  };
}

/* ---------------- param detail (041cpm) ---------------- */
S.param = null;

function paintParam(header) {
  const d = S.detail, main = $('#main');
  const files = d.files || [];
  const pk = d.packInfo || {};
  d._export = d._export || null;
  main.innerHTML = `<style>#main { --cat-accent: #39e0a0; }</style>${header}
    <div class="action-bar">
      <button class="btn btn-blue" id="btnPack">打包参数包 (.fhm2d)</button>
      <button class="btn" id="btnOpenOut">打开 out 目录</button>
      <span class="hint">参数包 ${esc(pk.packName || '')} · ${esc(pk.hash || '')} · ${files.length} 个文件</span>
    </div>
    <div id="exportBar"></div>
    <div class="list-panel">
      <div class="param-list-head"><span>参数文件</span><span>说明</span><span>大小</span><span>修改</span><span style="text-align:right">操作</span></div>
      ${files.map(f => `<div class="param-row" data-idx="${f.index}">
        <div class="pn" title="${esc(f.inner || f.name)}"><div class="pbase">${esc(f.base)}</div><div class="pext">${esc(f.name)}</div></div>
        <div class="pd"><b>${esc(f.label || f.base)}</b><span>${esc(f.desc || '')}</span></div>
        <div class="ps">${fmtSize(f.size)}</div>
        <div class="pm">${esc(f.mtime || '-')}</div>
        <div class="pa">
          <button class="btn btn-sm btn-red" data-act="edit" data-idx="${f.index}">${String(f.base).toLowerCase() === 'chrsysparam' ? '浏览 / 编辑' : '编辑参数'}</button>
          <button class="btn btn-sm" data-act="export" data-idx="${f.index}">导出</button>
          <button class="btn btn-sm" data-act="replace" data-idx="${f.index}">替换</button>
        </div>
      </div>`).join('')}
    </div>
    <div class="muted" style="font-size:12px;margin-top:10px;line-height:1.9">提示：「编辑参数」进入表编辑器，可逐个字段修改并保存（自动备份原文件到 <span class="mono">EXVSMOD/backup/041cpm/</span>）；「替换」可上传整个 .bin / .csyspm 文件覆盖；改完记得点击「打包参数包 (.fhm2d)」生成 <span class="mono">EXVSMOD/out/041cpm/&lt;哈希&gt;.fhm2d</span>。</div>`;
  bindHeader();
  $('#btnPack').onclick = () => packPack('param');
  $('#btnOpenOut').onclick = () => apiPost('/api/open', { path: S.state.workspace + '/EXVSMOD/out/041cpm' }).catch(e => toast(e.message || String(e), 'err'));
  if (d._export) renderParamExportBar();
  $$('.param-row', main).forEach(row => {
    const idx = +row.dataset.idx;
    const f = files.find(x => x.index === idx);
    row.querySelector('[data-act="edit"]').onclick = () => goParamFile(S.unitKey, idx);
    row.querySelector('[data-act="export"]').onclick = async () => {
      try {
        const j = await apiPost('/api/asset/export', { cat: 'param', key: S.unitKey, index: idx });
        d._export = { path: j.path, abs: j.abs };
        renderParamExportBar();
        toast(`已导出到 ${j.path}`, 'ok', 5000);
      } catch (e) { showMessage('导出失败', e.message || String(e), false); }
    };
    row.querySelector('[data-act="replace"]').onclick = () => pickAndUpload(`/api/asset/replace?cat=param&key=${encodeURIComponent(S.unitKey)}&index=${idx}`, f ? f.ext : '', `已替换 ${f ? f.name : '参数文件'}`, () => loadDetail(false));
  });
  function renderParamExportBar() {
    const bar = $('#exportBar');
    if (!bar) return;
    if (!d._export) { bar.innerHTML = ''; return; }
    bar.innerHTML = `<div class="panel" style="padding:10px 14px;margin-bottom:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <span class="chip ok">已导出</span><span class="mono" style="font-size:12px;color:#b9c0e8;word-break:break-all">${esc(d._export.path)}</span>
      <button class="btn btn-sm" id="btnOpenExported" style="margin-left:auto">打开所在文件夹</button></div>`;
    $('#btnOpenExported').onclick = () => apiPost('/api/open', { path: d._export.abs }).catch(e => toast(e.message || String(e), 'err'));
  }
}

async function goParamFile(key, idx) {
  if (window.PVUI) PVUI.stop();
  S.page = 'param-file'; S.cat = 'param'; S.unitKey = key;
  S.param = { idx, data: null, cur: 0, edits: {}, filter: '', onlyChanged: false, curFields: [], _shownCount: 0 };
  syncChrome();
  $('#main').innerHTML = `<div class="spinner-row"><span class="busy"></span>正在解析参数文件…</div>`;
  await loadParamFile();
}

async function loadParamFile(selectEntryId) {
  const P = S.param;
  if (!P) return;
  try {
    const j = await apiGet(`/api/param/inspect?key=${encodeURIComponent(S.unitKey)}&idx=${P.idx}`);
    const keepCur = P.cur || 0;
    P.data = j;
    P.edits = {};
    const raw = (j.inspect && j.inspect.data && j.inspect.data.rawEntries) || [];
    if (selectEntryId != null) {
      const i = raw.findIndex(r => String(r.entryId) === String(selectEntryId));
      P.cur = i >= 0 ? i : 0;
    } else {
      P.cur = Math.min(keepCur, Math.max(0, raw.length - 1));
    }
    paintParamFile();
  } catch (e) {
    $('#main').innerHTML = `<div class="empty"><div class="big">无法读取参数文件</div><div style="white-space:pre-wrap">${esc(e.message || e)}</div><div style="margin-top:14px"><button class="btn" id="paramErrBack">返回机体</button></div></div>`;
    $('#paramErrBack').onclick = () => goUnit('param', S.unitKey);
  }
}

function paramKindName(k) { return k === 1 ? 'u32' : k === 2 ? 'i32' : k === 5 ? 'f32' : k === 7 ? 'str' : ('k' + k); }

function paramF32Text(v) {
  const n = Number(v);
  if (!isFinite(n)) return String(v == null ? '' : v);
  return String(Number(n.toPrecision(7)));
}

function paramFieldsForEntry(P, r) {
  const data = (P.data && P.data.inspect && P.data.inspect.data) || {};
  const raw = (data.rawEntries || [])[r];
  if (!raw) return [];
  const dec = (data.entries || [])[r] || {};
  return (raw.fields || []).map(f => {
    const hashHex = (f.hash && f.hash.hex) || ('0x' + Number((f.hash && f.hash.value) || 0).toString(16).toUpperCase().padStart(8, '0'));
    const kind = f.kind;
    let base;
    if (kind === 7) {
      const sk = String(f.jsonKey || '').replace(/Offset$/, '');
      if (typeof dec[sk] === 'string') base = dec[sk];
      else if (typeof dec[f.jsonKey] === 'string') base = dec[f.jsonKey];
      else base = String(f.rawValue == null ? '' : f.rawValue);
    } else if (kind === 5) {
      base = paramF32Text(f.rawValue);
    } else {
      base = String(f.rawValue == null ? '' : f.rawValue);
    }
    return { hash: hashHex, name: f.name || '', jsonKey: f.jsonKey || f.name || hashHex, kind, entryOffset: f.entryOffset, base, rawHex: f.rawHex || '' };
  });
}

function paramParseInput(field, raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (field.kind === 7) return { ok: true, value: String(raw == null ? '' : raw) };
  if (field.kind === 5) {
    if (t === '') return { ok: false, msg: '需要数字' };
    const v = Number(t);
    if (!isFinite(v)) return { ok: false, msg: '需要数字（f32 范围）' };
    return { ok: true, value: v };
  }
  let v = null;
  if (/^0[xX][0-9a-fA-F]+$/.test(t)) v = parseInt(t, 16);
  else if (/^-?\d+$/.test(t)) v = parseInt(t, 10);
  if (v === null) return { ok: false, msg: field.kind === 1 ? '需要 0~4294967295 的整数（可用 0x）' : '需要 -2147483648~2147483647 的整数（可用 0x）' };
  if (field.kind === 1) {
    if (!(v >= 0 && v <= 4294967295)) return { ok: false, msg: '超出 u32 范围' };
    return { ok: true, value: v };
  }
  if (v > 4294967295 || v < -2147483648) return { ok: false, msg: '超出 i32 范围' };
  if (v > 2147483647) v -= 4294967296;
  return { ok: true, value: v };
}

function paramSameValue(field, raw) {
  const r = paramParseInput(field, raw);
  if (!r.ok) return false;
  if (field.kind === 7) return String(r.value) === String(field.base);
  if (field.kind === 5) {
    const b = Number(field.base);
    if (!isFinite(b)) return false;
    return Math.fround(r.value) === Math.fround(b);
  }
  return Number(r.value) === Number(field.base);
}

function paramKey(entryId, hash) { return String(entryId) + '|' + String(hash); }

function paramDirtyCount() { return S.param ? Object.keys(S.param.edits).length : 0; }

function updateParamDirty() {
  const bar = $('#paramDirtyBar');
  if (!bar) return;
  const n = paramDirtyCount();
  bar.hidden = n === 0;
  const txt = $('#paramDirtyText');
  if (txt) txt.textContent = `有 ${n} 项未保存的修改`;
  const cnt = $('#paramCount');
  if (cnt && S.param && S.param.curFields) {
    const total = S.param.curFields.length;
    const shown = S.param._shownCount != null ? S.param._shownCount : total;
    cnt.textContent = `显示 ${shown} / ${total} 个字段${n ? ` · 已修改 ${n} 项` : ''}`;
  }
}

function paintParamFile() {
  const P = S.param;
  if (!P || !P.data) return;
  const insp = P.data.inspect || {};
  const data = insp.data || {};
  const file = P.data.file || {};
  const unit = P.data.unit || {};
  const isChr = insp.detectedType === 'chrsysparam';
  const rawEntries = data.rawEntries || [];
  const main = $('#main');
  const crumbs = `<div class="crumb">
    <span class="link" id="pCrumbParam">Param 参数</span><span class="sep">/</span>
    <span class="link" id="pCrumbUnits">选择机体</span><span class="sep">/</span>
    <span class="link" id="pCrumbUnit">${esc(unit.name || unit.packName || '')}</span><span class="sep">/</span>
    <span class="cur">${esc(file.base || file.name || '')}</span>
  </div>`;
  const head = `<div class="unit-head">
    <div style="min-width:0">
      <div class="t">${esc(file.label || file.base || file.name)}</div>
      <div class="s">${esc(file.name)} · ${esc(file.inner || file.rel || '')} · ${fmtSize(file.size || 0)}${file.mtime ? ' · ' + esc(file.mtime) : ''}</div>
      <div class="chips">
        <span class="chip info">${esc(insp.detectedType || file.typeKey || '')}</span>
        ${isChr ? `<span class="chip">unitId ${esc(data.unitId)}</span>
          <span class="chip">动作行 ${(data.actions || []).length}</span>
          <span class="chip">转换表 ${data.transitionTable ? data.transitionTable.rows : '-'}</span>`
          : `<span class="chip">${rawEntries.length} 个条目</span><span class="chip">${(data.fieldSpecs || []).length} 个字段</span>`}
        <span class="chip">${esc(unit.name || unit.packName || '')}</span>
      </div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <button class="btn" id="pBack">← 返回机体</button>
      <button class="btn" id="pReset">重置</button>
      ${isChr ? `<button class="btn btn-blue" id="pEditDoc">编辑文档 JSON…</button>`
        : `<button class="btn btn-blue" id="pSave">保存修改</button>`}
    </div>
  </div>`;
  if (isChr) { paintChrSys(crumbs + head, data); return; }

  const hasSide = rawEntries.length > 1;
  const notes = Object.entries(data.fieldNotes || {});
  main.innerHTML = `<style>#main { --cat-accent: #39e0a0; }</style>${crumbs}${head}
    <div class="ws-dirty" id="paramDirtyBar" hidden>
      <span id="paramDirtyText">有未保存的修改</span>
      <span class="sp"><button class="btn btn-sm" id="paramDirtyRevert">放弃修改</button><button class="btn btn-sm btn-blue" id="paramDirtySave">保存修改</button></span>
    </div>
    <div class="param-toolbar">
      <div class="param-entry-ops">
        <button class="btn btn-sm" id="pCopyEntry" title="复制当前条目到一个新的 entryId">复制条目…</button>
        <button class="btn btn-sm" id="pNewEntry" title="以当前条目为模板新建一条 entryId">新建条目…</button>
        <button class="btn btn-sm btn-danger-ghost" id="pDelEntry" title="删除当前条目">删除条目…</button>
      </div>
      <div class="param-entry-chip" id="pEntryChip"></div>
    </div>
    <div class="param-layout${hasSide ? '' : ' single'}">
      ${hasSide ? `<aside class="param-entries panel" id="paramEntries"></aside>` : ''}
      <div class="param-main">
        <div class="toolbar param-tools">
          <div class="search-wrap"><input type="text" id="pFieldSearch" placeholder="筛选字段名 / jsonKey / 哈希 / 值…" autocomplete="off"></div>
          <label class="chk"><input type="checkbox" id="pOnlyChanged">仅显示已修改</label>
          <div class="count-line" id="paramCount"></div>
        </div>
        ${notes.length ? `<details class="param-notes"><summary>字段说明（${notes.length}）</summary><div class="param-notes-body">${notes.map(([k, v]) => `<div><b>${esc(k)}</b>：${esc(v)}</div>`).join('')}</div></details>` : ''}
        <div class="cam-fields param-fields" id="paramFields"></div>
      </div>
    </div>`;
  $('#pCrumbParam').onclick = () => goUnits('param');
  $('#pCrumbUnits').onclick = () => goUnits('param');
  $('#pCrumbUnit').onclick = () => goUnit('param', S.unitKey);
  $('#pBack').onclick = () => goUnit('param', S.unitKey);
  $('#pReset').onclick = () => { if (paramDirtyCount() && !confirm('放弃当前未保存的修改并重新读取？')) return; loadParamFile(); };
  $('#pSave').onclick = saveParamFile;
  const dSave = $('#paramDirtySave'); if (dSave) dSave.onclick = saveParamFile;
  const dRev = $('#paramDirtyRevert'); if (dRev) dRev.onclick = () => { if (!paramDirtyCount() || confirm('放弃当前未保存的修改？')) loadParamFile(); };
  $('#pCopyEntry').onclick = () => openParamEntryOp('copy');
  $('#pNewEntry').onclick = () => openParamEntryOp('new');
  $('#pDelEntry').onclick = () => openParamEntryOp('delete');
  const fs = $('#pFieldSearch');
  if (fs) fs.oninput = () => { P.filter = fs.value.trim(); renderParamFields(); };
  const oc = $('#pOnlyChanged');
  if (oc) oc.onchange = () => { P.onlyChanged = oc.checked; renderParamFields(); };
  renderParamEntries();
  renderParamFields();
}

function renderParamEntries() {
  const P = S.param;
  if (!P || !P.data) return;
  const data = P.data.inspect.data || {};
  const rawEntries = data.rawEntries || [];
  const dec = data.entries || [];
  const cur = rawEntries[P.cur] || {};
  const chip = $('#pEntryChip');
  if (chip) chip.textContent = `当前条目 #${P.cur} · ${cur.entryIdHex || cur.entryId || ''}`;
  const box = $('#paramEntries');
  if (!box) return;
  box.innerHTML = rawEntries.map((r, i) => {
    const d = dec[i] || {};
    const lbl = [d.actionLabel, d.resourceLabel].filter(Boolean).join(' · ');
    const modN = Object.keys(P.edits).filter(k => k.startsWith(String(r.entryId) + '|')).length;
    return `<div class="pe-item${i === P.cur ? ' active' : ''}" data-i="${i}">
      <div class="pe-id">#${i} · ${esc(r.entryIdHex || r.entryId)}${modN ? ` <span class="pe-mod">改 ${modN}</span>` : ''}</div>
      <div class="pe-lbl" title="${esc(lbl)}">${esc(lbl || '（无标签）')}</div>
    </div>`;
  }).join('');
  $$('.pe-item', box).forEach(el => { el.onclick = () => { P.cur = +el.dataset.i; renderParamEntries(); renderParamFields(); }; });
}

function renderParamFields() {
  const P = S.param;
  if (!P || !P.data) return;
  const data = P.data.inspect.data || {};
  const rawEntries = data.rawEntries || [];
  const raw = rawEntries[P.cur];
  const box = $('#paramFields');
  if (!box) return;
  if (!raw) {
    box.innerHTML = `<div class="empty" style="grid-column:1/-1">这个参数表没有条目</div>`;
    P.curFields = []; P._shownCount = 0; updateParamDirty(); return;
  }
  const all = paramFieldsForEntry(P, P.cur);
  P.curFields = all;
  const q = (P.filter || '').toLowerCase();
  const list = all.filter(f => {
    if (P.onlyChanged && !P.edits[paramKey(raw.entryId, f.hash)]) return false;
    if (!q) return true;
    return f.jsonKey.toLowerCase().includes(q) || f.name.toLowerCase().includes(q) || f.hash.toLowerCase().includes(q) || String(f.base).toLowerCase().includes(q);
  });
  P._shownCount = list.length;
  if (!list.length) {
    box.innerHTML = `<div class="empty" style="grid-column:1/-1">${P.onlyChanged ? '当前条目还没有修改过的字段' : '没有匹配的字段'}</div>`;
    updateParamDirty();
    return;
  }
  box.innerHTML = list.map(f => {
    const key = paramKey(raw.entryId, f.hash);
    const changed = Object.prototype.hasOwnProperty.call(P.edits, key);
    const val = changed ? P.edits[key] : f.base;
    const off = '0x' + Number(f.entryOffset || 0).toString(16).toUpperCase().padStart(2, '0');
    const title = `${f.jsonKey}\n${f.name}\n字段 ${f.hash} · ${paramKindName(f.kind)} · 偏移 ${off}${f.rawHex ? '\n原始值 ' + f.rawHex : ''}`;
    return `<label class="cam-field param-field" title="${esc(title)}">
      <span class="fl"><span class="fname">${esc(f.jsonKey)}</span><i class="kbadge k${f.kind}">${paramKindName(f.kind)}</i></span>
      <input type="text" data-hash="${esc(f.hash)}" data-kind="${f.kind}" value="${esc(val)}" class="${changed ? 'changed' : ''}" spellcheck="false" autocomplete="off">
    </label>`;
  }).join('');
  box.oninput = e => {
    const inp = e.target.closest('input[data-hash]');
    if (!inp) return;
    const f = all.find(x => x.hash === inp.dataset.hash);
    if (!f) return;
    const key = paramKey(raw.entryId, f.hash);
    inp.classList.remove('bad');
    if (paramSameValue(f, inp.value)) { delete P.edits[key]; inp.classList.remove('changed'); }
    else { P.edits[key] = inp.value; inp.classList.add('changed'); }
    updateParamDirty();
    renderParamEntries();
  };
  updateParamDirty();
}

async function saveParamFile() {
  const P = S.param;
  if (!P || !P.data) return;
  const data = P.data.inspect.data || {};
  const rawEntries = data.rawEntries || [];
  const edits = P.edits || {};
  const keys = Object.keys(edits);
  if (!keys.length) { toast('没有需要保存的修改', 'info'); return; }
  const ops = [];
  const errors = [];
  for (const key of keys) {
    const pos = key.indexOf('|');
    const entryId = key.slice(0, pos), hash = key.slice(pos + 1);
    let field = null, rawEntry = null;
    for (let i = 0; i < rawEntries.length; i++) {
      if (String(rawEntries[i].entryId) !== entryId) continue;
      rawEntry = rawEntries[i];
      field = paramFieldsForEntry(P, i).find(f => f.hash === hash) || null;
      break;
    }
    if (!field) { errors.push(`${key}: 找不到对应字段`); continue; }
    const pr = paramParseInput(field, edits[key]);
    if (!pr.ok) {
      errors.push(`${field.jsonKey}: ${pr.msg}`);
      const inp = $$('#paramFields input[data-hash]').find(x => x.dataset.hash === hash);
      if (inp) inp.classList.add('bad');
      continue;
    }
    ops.push({ op: 'setParamField', entryId: rawEntry.entryId, commandHash: field.hash, value: pr.value });
  }
  if (errors.length) {
    showMessage('有字段无法解析', errors.slice(0, 10).join('\n') + (errors.length > 10 ? `\n…共 ${errors.length} 项无法解析` : ''), false);
    return;
  }
  const btn = $('#pSave');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="busy"></span>保存中…'; }
  try {
    const j = await apiPost('/api/param/save', { key: S.unitKey, idx: P.idx, operations: ops });
    const rep = j.report || {};
    const warn = (rep.warnings || []).join('\n');
    toast(`已保存 ${j.path}（应用 ${ops.length} 项，${fmtSize(j.sizeBefore)} → ${fmtSize(j.size)}）${j.backup ? ' · 原文件已备份' : ''}${warn ? '\n' + warn : ''}`, 'ok', 6500);
    await loadParamFile();
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '保存修改'; }
    showMessage('保存失败', e.message || String(e), false);
  }
}

function parseParamU32(t) {
  t = String(t || '').trim();
  let v = null;
  if (/^0[xX][0-9a-fA-F]+$/.test(t)) v = parseInt(t, 16);
  else if (/^\d+$/.test(t)) v = parseInt(t, 10);
  return (v == null || !(v >= 0 && v <= 4294967295)) ? null : v;
}

function openParamEntryOp(kind) {
  const P = S.param;
  if (!P || !P.data) return;
  const data = P.data.inspect.data || {};
  const rawEntries = data.rawEntries || [];
  const cur = rawEntries[P.cur];
  if (!cur) { toast('没有可操作的条目', 'info'); return; }
  const dec = (data.entries || [])[P.cur] || {};
  const curLbl = [dec.actionLabel, dec.resourceLabel].filter(Boolean).join(' · ');
  const curIdTxt = `${cur.entryIdHex || cur.entryId}${curLbl ? '（' + curLbl + '）' : ''}`;
  const isDel = kind === 'delete';
  const isNew = kind === 'new';
  const title = isDel ? '删除条目' : isNew ? '新建条目' : '复制条目';
  const { modal } = openModal(`
    <h3>${title}</h3>
    <div class="desc">${isDel
      ? `将从参数表中删除条目 <span class="mono">#${P.cur} · ${esc(curIdTxt)}</span>。保存后自动备份原文件到 <span class="mono">EXVSMOD/backup/041cpm/</span>。`
      : isNew
        ? `以当前条目 <span class="mono">#${P.cur} · ${esc(curIdTxt)}</span> 为模板，新建一个 entryId 并复制其全部字段值。`
        : `把当前条目 <span class="mono">#${P.cur} · ${esc(curIdTxt)}</span> 复制到一个新的 entryId。`}</div>
    ${isDel ? `<div class="note">删除后该 entryId 的数值会被移除；如果脚本或游戏仍按此 entryId 读取，可能出现读取失败。请确认后再操作。</div>`
      : `<div class="field"><label>新 entryId（十进制或 0x 十六进制）</label><input type="text" id="peNewId" placeholder="例如 0x12345678" autocomplete="off"></div>
         ${kind === 'copy' ? `<label class="chk" style="margin-bottom:12px"><input type="checkbox" id="peReplace">若已存在同一个 entryId 则覆盖它</label>` : ''}
         <div class="note">条目会按无符号 entryId 顺序插入；新建后请按需修改字段并保存。</div>`}
    <div class="err" id="peErr"></div>
    <div class="modal-foot"><button class="btn" id="peCancel">取消</button><button class="btn ${isDel ? 'btn-red' : 'btn-blue'}" id="peGo">${isDel ? '删除条目' : '确定'}</button></div>
  `);
  const err = $('#peErr', modal), go = $('#peGo', modal);
  $('#peCancel', modal).onclick = closeModal;
  go.onclick = async () => {
    err.textContent = '';
    let ops = [], newId = null;
    if (isDel) {
      ops = [{ op: 'deleteParamEntry', entryId: cur.entryId }];
    } else {
      newId = parseParamU32($('#peNewId', modal).value);
      if (newId == null) { err.textContent = '新 entryId 需要 0~4294967295 的整数（可用 0x 十六进制）'; return; }
      if (newId === cur.entryId) { err.textContent = '新 entryId 不能与当前条目相同'; return; }
      if (kind === 'copy') {
        const rep = $('#peReplace', modal) && $('#peReplace', modal).checked;
        ops = [{ op: 'copyParamEntry', fromEntryId: cur.entryId, newEntryId: newId, replace: !!rep }];
      } else {
        ops = [{ op: 'upsertParamEntry', entryId: newId, templateEntryId: cur.entryId, entry: { entryId: newId } }];
      }
    }
    go.disabled = true; go.innerHTML = '<span class="busy"></span>处理中…';
    try {
      const j = await apiPost('/api/param/save', { key: S.unitKey, idx: P.idx, operations: ops });
      closeModal();
      toast(isDel ? `已删除条目 ${cur.entryIdHex || cur.entryId}（${j.path}）` : `已写入条目 ${isNew ? '0x' + newId.toString(16).toUpperCase() : '0x' + newId.toString(16).toUpperCase()}，请继续编辑字段并保存`, 'ok', 6000);
      await loadParamFile(isDel ? null : newId);
    } catch (e) {
      err.textContent = String(e.message || e);
      go.disabled = false; go.textContent = isDel ? '删除条目' : '确定';
    }
  };
  setTimeout(() => { const i = $('#peNewId', modal); if (i) i.focus(); }, 30);
}

function paintChrSys(htmlHead, data) {
  const main = $('#main');
  const doc = data.document || {};
  const actions = data.actions || [];
  const issues = data.issues || [];
  const actRows = actions.map(a => {
    const hooks = a.hooks ? Object.entries(a.hooks).map(([k, v]) => `${k}:${v && v.key ? v.key : '-'}`).join(' ') : '';
    return `<tr>
      <td>${esc(a.row)}</td>
      <td class="hl">${esc(a.actionHash)}</td>
      <td>${esc(a.formMask)}</td>
      <td>${esc(a.commandType)}</td>
      <td>${esc(a.buttonBit)}</td>
      <td>${esc(a.leverMask)}</td>
      <td>${esc(a.armsSlot)}</td>
      <td>${esc(a.archetypeGroup)}</td>
      <td>${esc(a.groupEnter == null ? '-' : a.groupEnter)}</td>
      <td>${esc(a.route ? `route ${a.route.route} / ${a.route.flags}` : '-')}</td>
      <td>${esc(hooks || '-')}</td>
      <td>${Array.isArray(a.derived) && a.derived.length ? esc(a.derived.length + ' 条') : '-'}</td>
      <td>${esc((a.transitionRange || []).join(' ~ '))}</td>
    </tr>`;
  }).join('');
  main.innerHTML = `<style>#main { --cat-accent: #39e0a0; }</style>${htmlHead}
    ${issues.length ? `<div class="param-issues"><b>解析提示（${issues.length}）</b>${issues.map(it => `<div>· [${esc(it.level || '')}] ${esc(it.table || '')}${it.row != null ? ' 行 ' + esc(it.row) : ''}${it.field != null ? ' 字段 ' + esc(it.field) : ''}：${esc(it.message || '')}</div>`).join('')}</div>` : ''}
    <div class="panel" style="margin-bottom:14px">
      <div class="section-title">动作表（${actions.length} 行）</div>
      ${actions.length ? `<div class="chr-table-wrap"><table class="chr-table">
        <thead><tr><th>行</th><th>actionHash</th><th>formMask</th><th>commandType</th><th>buttonBit</th><th>leverMask</th><th>armsSlot</th><th>archetype</th><th>groupEnter</th><th>route</th><th>hooks</th><th>derived</th><th>transitionRange</th></tr></thead>
        <tbody>${actRows}</tbody></table></div>` : `<div class="muted" style="font-size:13px">这个 csyspm 里没有动作行（只包含空表头）。</div>`}
    </div>
    <div class="panel">
      <div class="section-title">文档 JSON（document）</div>
      <pre class="code-preview" id="chrDocPreview">${esc(JSON.stringify(doc, null, 1))}</pre>
      <div class="muted" style="font-size:12px;margin-top:8px;line-height:1.8">点击「编辑文档 JSON…」可修改上面的 document（例如追加 / 删除动作行、改字段），保存时通过 exvs2-json 的 <span class="mono">replaceChrSysDocument</span> 写回，原文件自动备份。</div>
    </div>`;
  $('#pCrumbParam').onclick = () => goUnits('param');
  $('#pCrumbUnits').onclick = () => goUnits('param');
  $('#pCrumbUnit').onclick = () => goUnit('param', S.unitKey);
  $('#pBack').onclick = () => goUnit('param', S.unitKey);
  $('#pReset').onclick = () => loadParamFile();
  $('#pEditDoc').onclick = openChrDocModal;
}

function openChrDocModal() {
  const P = S.param;
  if (!P || !P.data) return;
  const data = P.data.inspect.data || {};
  const doc = data.document || {};
  const { modal } = openModal(`
    <h3>编辑 chrsysparam 文档 JSON</h3>
    <div class="desc">修改下面的 document JSON，保存时以 <span class="mono">replaceChrSysDocument</span> 整体替换 csyspm 文档；原文件会备份到 <span class="mono">EXVSMOD/backup/041cpm/</span>。</div>
    <div class="field"><label>document JSON</label><textarea id="chrDocText" class="chr-doc-edit" spellcheck="false"></textarea></div>
    <div class="err" id="chrDocErr"></div>
    <div class="modal-foot"><button class="btn" id="chrDocCancel">取消</button><button class="btn btn-blue" id="chrDocGo">保存</button></div>
  `, true);
  const ta = $('#chrDocText', modal), err = $('#chrDocErr', modal), go = $('#chrDocGo', modal);
  ta.value = JSON.stringify(doc, null, 1);
  $('#chrDocCancel', modal).onclick = closeModal;
  go.onclick = async () => {
    err.textContent = '';
    let parsed;
    try { parsed = JSON.parse(ta.value); } catch (e) { err.textContent = 'JSON 解析失败: ' + (e.message || e); return; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { err.textContent = 'document 必须是一个 JSON 对象'; return; }
    go.disabled = true; go.innerHTML = '<span class="busy"></span>保存中…';
    try {
      const j = await apiPost('/api/param/save', { key: S.unitKey, idx: P.idx, operations: [{ op: 'replaceChrSysDocument', document: parsed }] });
      closeModal();
      toast(`已保存 ${j.path}（${fmtSize(j.sizeBefore)} → ${fmtSize(j.size)}）`, 'ok', 6000);
      await loadParamFile();
    } catch (e) {
      err.textContent = String(e.message || e);
      go.disabled = false; go.textContent = '保存';
    }
  };
}

/* ---------------- shared actions ---------------- */
function pickAndUpload(url, accept, okMsg, after) {
  const inp = $('#hiddenFile');
  inp.value = '';
  inp.accept = accept || '';
  inp.onchange = async () => {
    const f = inp.files[0];
    if (!f) return;
    const t = toast('正在上传 ' + f.name + ' …', 'info', 60000);
    try {
      const j = await apiPost(url, f);
      toast(`${okMsg}（${j.path || ''}）`, 'ok', 6000);
      after && after(j);
    } catch (e) {
      showMessage('操作失败', e.message || String(e), false);
    }
  };
  inp.click();
}

async function packPack(cat) {
  const btn = $('#btnPack');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="busy"></span>正在打包…'; }
  try {
    const j = await apiPost('/api/pack', { cat, key: S.unitKey });
    S.detail._outAbs = j.abs;
    showMessage('打包完成', `输出文件: ${j.packPath}\n大小: ${fmtSize(j.size)}\n\n${j.console || ''}`, true);
    if (btn) { btn.disabled = false; btn.textContent = `打包${CATS[cat].label}包 (.fhm2d)`; }
  } catch (e) {
    showMessage('打包失败', e.message || String(e), false);
    if (btn) { btn.disabled = false; btn.textContent = `打包${CATS[cat].label}包 (.fhm2d)`; }
  }
}

/* ---------------- camera tool (镜头) ---------------- */
S.cam = { over: null, family: 'all', q: '', items: [], total: 0, shown: 0, seq: 0, clip: null, groups: null, edits: {}, exportInfo: null, lastOut: null };

function camGroupFields(fields) {
  const groups = [];
  const idx = {};
  for (const f of fields || []) {
    let g = idx[f.group];
    if (g === undefined) { g = idx[f.group] = groups.length; groups.push({ name: f.group, fields: [] }); }
    groups[g].fields.push(f);
  }
  return groups;
}

async function goCamera() {
  if (window.PVUI) PVUI.stop();
  if (!S.state || !S.state.indexed) { toast('请先点击顶部「索引全部机体」选择工作区', 'info'); openIndexModal(); return; }
  S.page = 'camera-list'; S.cat = 'camera'; S.unitKey = null; S.detail = null;
  S.cam.family = 'all'; S.cam.q = ''; S.cam.items = []; S.cam.total = 0; S.cam.shown = 0;
  S.cam.clip = null; S.cam.edits = {};
  syncChrome();
  const main = $('#main');
  main.innerHTML = `<div class="panel" style="padding:26px;text-align:center;color:var(--muted)"><span class="busy"></span> 正在读取公共镜头包（000common_000common_001）…</div>`;
  try {
    S.cam.over = await apiGet('/api/camera/overview');
    paintCameraList();
    await loadCamClips();
  } catch (e) {
    main.innerHTML = `<div class="empty panel" style="padding:34px;text-align:center">
      <div class="big">无法打开镜头工具</div>
      <div class="muted" style="line-height:1.9;max-width:760px;margin:12px auto 0;white-space:pre-wrap">${esc(e.message || e)}</div>
      <button class="btn btn-blue" id="camRetry" style="margin-top:16px">重试</button>
    </div>`;
    const b = $('#camRetry'); if (b) b.onclick = goCamera;
  }
}

function paintCameraList() {
  const ov = S.cam.over;
  const main = $('#main');
  const famCards = ov.families.map(f => `
    <div class="cam-fam${S.cam.family === f.family ? ' active' : ''}" data-fam="${esc(f.family)}">
      <div class="fname"><span class="fdot"></span>${esc(f.family)}.vgsht2</div>
      <div class="fmeta">${f.error ? '解析失败: ' + esc(f.error) : `${f.clips} 个镜头 · ${f.rows} 个分镜<br>${fmtSize(f.size)}`}</div>
      <div class="fops">
        <button class="btn btn-sm" data-op="export" data-fam="${esc(f.family)}">导出表</button>
        <button class="btn btn-sm" data-op="replace" data-fam="${esc(f.family)}">替换表…</button>
      </div>
    </div>`).join('');
  main.innerHTML = `
    <div class="crumb">
      <span class="link" id="camCrumbHome">首页</span><span class="sep">/</span><span class="cur">镜头工具</span>
    </div>
    <div class="ws-banner panel cam-head" style="padding:14px 18px">
      <div>
        <div class="section-title" style="margin-bottom:6px">镜头工具 · 公共镜头包</div>
        <div class="path">000common_000common_001（0xCB665375）· ${esc(ov.packDir)}</div>
        <div class="meta">共 ${ov.totalClips} 个镜头 / ${ov.totalRows} 个分镜 / ${ov.families.filter(f => f.exists).length} 张镜头表${ov.sourceFhm2d ? ' · 从 dplcache 自动解包：' + esc(ov.sourceFhm2d) : ''}</div>
      </div>
      <div class="cam-actions">
        <button class="btn" id="camImportClip">导入镜头 JSON…</button>
        <button class="btn" id="camOpenOut">打开工作区 EXVSMOD</button>
        <button class="btn btn-blue" id="camPack">打包镜头包 (.fhm2d)</button>
      </div>
    </div>
    <div class="ws-dpl">镜头表位于 <span class="mono">002chara/000common_000common_001/camera/parameters/*.vgsht2</span>。点击下方镜头表卡片筛选，点击镜头进入分镜编辑（每个分镜 55 个字段全部可改）。保存时原表会备份到 <span class="mono">EXVSMOD/backup/camera/</span>；打包输出到 <span class="mono">EXVSMOD/out/002chara/0xCB665375.fhm2d</span>。</div>
    <div class="cam-fams" id="camFams">${famCards}</div>
    <div class="toolbar">
      <div class="search-wrap"><input type="text" id="camSearch" placeholder="搜索镜头哈希（十六进制，如 3B3A60AC）" autocomplete="off"></div>
      <div class="cam-filter" id="camFilters">
        <button class="fchip${S.cam.family === 'all' ? ' active' : ''}" data-fam="all">全部</button>
        ${ov.families.map(f => `<button class="fchip${S.cam.family === f.family ? ' active' : ''}" data-fam="${esc(f.family)}" ${f.exists ? '' : 'disabled'}>${esc(f.family)}</button>`).join('')}
      </div>
      <span class="count-line" id="camCount"></span>
    </div>
    <div id="camList"></div>
    <div style="text-align:center;margin-top:14px"><button class="btn" id="camMore" hidden>加载更多</button></div>
  `;
  $('#camCrumbHome').onclick = goHome;
  const search = $('#camSearch');
  search.value = S.cam.q;
  let searchTimer = null;
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { S.cam.q = search.value; loadCamClips(); }, 220);
  };
  const setFam = fam => {
    S.cam.family = fam;
    $$('#camFilters .fchip').forEach(c => c.classList.toggle('active', c.dataset.fam === fam));
    $$('#camFams .cam-fam').forEach(c => c.classList.toggle('active', c.dataset.fam === fam));
    loadCamClips();
  };
  $$('#camFilters .fchip').forEach(c => { c.onclick = () => setFam(c.dataset.fam); });
  $$('#camFams .cam-fam').forEach(card => {
    card.onclick = e => { if (e.target.closest('button')) return; setFam(card.dataset.fam); };
    $$('.fops button', card).forEach(b => {
      b.onclick = async e => {
        e.stopPropagation();
        const fam = b.dataset.fam;
        if (b.dataset.op === 'export') {
          try {
            const j = await apiPost('/api/camera/export-table', { family: fam });
            toast(`已导出 ${fam}.vgsht2 → ${j.path}`, 'ok', 6000);
          } catch (err) { showMessage('导出失败', err.message || String(err), false); }
        } else {
          pickAndUpload(`/api/camera/replace-table?family=${encodeURIComponent(fam)}`, '.vgsht2', `${fam} 镜头表已替换`, async () => {
            try {
              S.cam.over = await apiGet('/api/camera/overview');
              paintCameraList();
              await loadCamClips();
            } catch (err) { toast(err.message || String(err), 'err', 6000); }
          });
        }
      };
    });
  });
  $('#camMore').onclick = () => {
    S.cam.shown = Math.min(S.cam.shown + 150, S.cam.items.length);
    renderCamRows();
  };
  $('#camImportClip').onclick = openCamImportModal;
  $('#camOpenOut').onclick = () => {
    const target = S.cam.lastOut || ((S.state.workspace || '') + '\\EXVSMOD');
    apiPost('/api/open', { path: target }).catch(err => toast(err.message || String(err), 'err'));
  };
  $('#camPack').onclick = camPack;
}

async function loadCamClips() {
  const seq = ++S.cam.seq;
  const fam = S.cam.family, q = S.cam.q;
  try {
    const j = await apiGet(`/api/camera/clips?family=${encodeURIComponent(fam)}&q=${encodeURIComponent(q)}`);
    if (seq !== S.cam.seq) return;
    S.cam.items = j.items || [];
    S.cam.total = j.total || 0;
    S.cam.shown = Math.min(120, S.cam.items.length);
    if (S.page === 'camera-list') renderCamRows();
  } catch (e) {
    if (seq !== S.cam.seq) return;
    const list = $('#camList');
    if (list) list.innerHTML = `<div class="empty" style="padding:26px;text-align:center"><div class="big">读取镜头列表失败</div><div class="muted">${esc(e.message || e)}</div></div>`;
  }
}

function renderCamRows() {
  const list = $('#camList'); if (!list) return;
  const q = (S.cam.q || '').trim().toLowerCase().replace(/^0x/, '');
  const cnt = $('#camCount');
  if (cnt) cnt.textContent = `匹配 ${S.cam.total} 个镜头${S.cam.shown < S.cam.items.length ? `（已显示 ${S.cam.shown}）` : ''}`;
  if (!S.cam.items.length) {
    list.innerHTML = `<div class="list-panel"><div class="empty" style="padding:36px;text-align:center"><div class="big">没有匹配的镜头</div><div class="muted">换一段哈希试试，或切换到其他镜头表</div></div></div>`;
    const more = $('#camMore'); if (more) more.hidden = true;
    return;
  }
  const rows = S.cam.items.slice(0, S.cam.shown).map(it => {
    const hh = it.clipHash;
    const hhDisp = q ? '0x' + highlight(hh.slice(2), q) : hh;
    return `<div class="cam-row" data-fam="${esc(it.family)}" data-clip="${esc(hh)}">
      <span class="ch">${hhDisp}</span>
      <span class="cfam">${esc(it.family)}</span>
      <span class="cnum">${it.shots} 分镜</span>
      <span class="cnum">${it.frames} 帧</span>
      <span class="cnum col-range">${it.dataNumMin === it.dataNumMax ? '#' + it.dataNumMin : '#' + it.dataNumMin + '–' + it.dataNumMax}</span>
      <span class="arrow">›</span>
    </div>`;
  }).join('');
  list.innerHTML = `<div class="list-panel">
    <div class="cam-list-head"><span>镜头哈希</span><span>镜头表</span><span>分镜数</span><span>总帧数</span><span class="col-range">排序号</span><span></span></div>
    ${rows}
  </div>`;
  $$('.cam-row', list).forEach(r => { r.onclick = () => goCameraClip(r.dataset.fam, r.dataset.clip); });
  const more = $('#camMore'); if (more) more.hidden = S.cam.shown >= S.cam.items.length;
}

async function camPack() {
  const btn = $('#camPack');
  const oldTxt = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="busy"></span>正在打包…'; }
  try {
    const j = await apiPost('/api/camera/pack', {});
    S.cam.lastOut = j.abs;
    showMessage('镜头包打包完成', `输出文件: ${j.packPath}\n大小: ${fmtSize(j.size)}\n\n${j.console || ''}`, true);
  } catch (e) {
    showMessage('打包失败', e.message || String(e), false);
  }
  if (btn) { btn.disabled = false; btn.textContent = oldTxt || '打包镜头包 (.fhm2d)'; }
}

function openCamImportModal() {
  const ov = S.cam.over;
  const fams = (ov && ov.families ? ov.families : []).map(f => f.family);
  const defFam = (S.cam.family && S.cam.family !== 'all') ? S.cam.family : '02winlose';
  const { modal } = openModal(`
    <h3>导入镜头 JSON</h3>
    <div class="desc">选择由「导出镜头 JSON」生成的 .json 文件。可以把它作为新镜头加入某张镜头表（自动分配排序号与行 ID），也可以覆盖 JSON 里记录的原镜头。</div>
    <div class="field"><label>目标镜头表</label>
      <select id="ciFamily">${fams.map(f => `<option value="${esc(f)}" ${f === defFam ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></div>
    <div class="field"><label>导入方式</label>
      <select id="ciMode">
        <option value="new">新建镜头（追加到目标镜头表末尾）</option>
        <option value="replace">覆盖已有镜头（按 JSON 里的 clipHash 覆盖其分镜）</option>
      </select></div>
    <div class="field" id="ciNameWrap"><label>新镜头名称或 0x 哈希</label>
      <input type="text" id="ciName" placeholder="新镜头名称或 0x12345678" autocomplete="off">
      <div class="muted" style="font-size:11.5px;margin-top:6px;line-height:1.7">文本名称会按 CRC32 变成镜头哈希（记录在 CAMERA_NAME）；不能与四张镜头表里已有的镜头重复。</div></div>
    <div class="field"><label>镜头 JSON 文件</label>
      <label class="file-pick" id="ciPick"><span id="ciPickText">点击选择 .json 文件</span><input type="file" id="ciFile" accept=".json,application/json" hidden></label></div>
    <div class="err" id="ciErr"></div>
    <div class="modal-foot"><button class="btn" id="ciCancel">取消</button><button class="btn btn-blue" id="ciGo">导入</button></div>
  `);
  const famSel = $('#ciFamily', modal), modeSel = $('#ciMode', modal), nameWrap = $('#ciNameWrap', modal), nameIn = $('#ciName', modal);
  const fileIn = $('#ciFile', modal), pick = $('#ciPick', modal), pickText = $('#ciPickText', modal), err = $('#ciErr', modal), go = $('#ciGo', modal);
  $('#ciCancel', modal).onclick = closeModal;
  modeSel.onchange = () => { nameWrap.style.display = modeSel.value === 'new' ? '' : 'none'; };
  fileIn.onchange = () => {
    const f = fileIn.files[0];
    if (f) { pickText.textContent = f.name; pick.classList.add('has'); } else { pickText.textContent = '点击选择 .json 文件'; pick.classList.remove('has'); }
  };
  go.onclick = async () => {
    err.textContent = '';
    const f = fileIn.files[0];
    if (!f) { err.textContent = '请选择镜头 JSON 文件'; return; }
    const fam = famSel.value, mode = modeSel.value, nm = nameIn.value.trim();
    if (mode === 'new' && !nm) { err.textContent = '新建镜头需要填写新镜头名称或新的 0x 哈希'; return; }
    go.disabled = true; go.innerHTML = '<span class="busy"></span>导入中…';
    try {
      const j = await apiPost(`/api/camera/import-clip?family=${encodeURIComponent(fam)}&mode=${encodeURIComponent(mode)}&name=${encodeURIComponent(nm)}`, f);
      closeModal();
      toast(`导入完成：镜头 ${j.clipHash} 已写入 ${fam}（${j.shots} 个分镜，排序号 ${j.dataNumRange[0]}–${j.dataNumRange[1]}）`, 'ok', 6500);
      goCameraClip(fam, j.clipHash);
    } catch (e2) {
      err.textContent = String(e2.message || e2);
      go.disabled = false; go.textContent = '导入';
    }
  };
}

/* ---- clip detail / editor ---- */
async function goCameraClip(family, clip) {
  if (window.PVUI) PVUI.stop();
  S.page = 'camera-clip'; S.cat = 'camera'; S.unitKey = null; S.detail = null;
  S.cam.clip = null; S.cam.groups = null; S.cam.edits = {}; S.cam.exportInfo = null;
  S.cam.clipFam = family; S.cam.clipKey = clip;
  syncChrome();
  $('#main').innerHTML = `<div class="panel" style="padding:26px;text-align:center;color:var(--muted)"><span class="busy"></span> 正在读取镜头 ${esc(clip)}…</div>`;
  try {
    const d = await apiGet(`/api/camera/clip?family=${encodeURIComponent(family)}&clip=${encodeURIComponent(clip)}`);
    S.cam.clip = d;
    S.cam.groups = camGroupFields(d.fields);
    S.cam.edits = {};
    paintCameraClip();
  } catch (e) {
    $('#main').innerHTML = `
      <div class="crumb"><span class="link" id="camCrumbHome2">首页</span><span class="sep">/</span><span class="link" id="camCrumbList2">镜头工具</span><span class="sep">/</span><span class="cur">${esc(clip)}</span></div>
      <div class="empty panel" style="padding:34px;text-align:center">
        <div class="big">无法读取镜头</div>
        <div class="muted" style="white-space:pre-wrap">${esc(e.message || e)}</div>
        <button class="btn btn-blue" id="camBack3" style="margin-top:14px">返回镜头列表</button>
      </div>`;
    $('#camCrumbHome2').onclick = goHome;
    $('#camCrumbList2').onclick = goCamera;
    $('#camBack3').onclick = goCamera;
  }
}

function camDirtyCount() { return Object.keys(S.cam.edits).length; }

function updateCamDirty() {
  const bar = $('#camDirtyBar'); if (!bar) return;
  const n = camDirtyCount();
  bar.hidden = n === 0;
  const txt = $('#camDirtyText');
  if (txt) txt.textContent = `有 ${n} 项未保存的修改`;
}

function camSameValue(kind, raw, base) {
  raw = String(raw == null ? '' : raw).trim();
  if (kind === 5) {
    if (base === null || base === undefined) return raw === '' || ['nan', 'null', 'inherit', 'none', '继承'].includes(raw.toLowerCase());
    if (raw === '') return false;
    const v = Number(raw);
    return isFinite(v) && v === Number(base);
  }
  if (base === null || base === undefined) return raw === '';
  let v = null;
  if (/^0[xX][0-9a-fA-F]+$/.test(raw)) v = parseInt(raw, 16);
  else if (/^-?\d+$/.test(raw)) v = parseInt(raw, 10);
  return v !== null && v === Number(base);
}

function camBaseline(rowId, field) {
  const d = S.cam.clip; if (!d) return null;
  const shot = (d.shots || []).find(s => s.rowId === rowId);
  return shot ? shot.values[field] : null;
}

function paintCameraClip() {
  const d = S.cam.clip; if (!d) return;
  if (window.PVUI) PVUI.stop();
  const main = $('#main');
  const groups = S.cam.groups || (S.cam.groups = camGroupFields(d.fields));
  const shotsHtml = d.shots.map((shot, idx) => {
    const groupsHtml = groups.map(g => `
      <div class="cam-group">
        <div class="cam-group-title">${esc(g.name)}</div>
        <div class="cam-fields">
          ${g.fields.map(f => {
            const v = shot.values[f.name];
            const disp = (v === null || v === undefined) ? '' : String(v);
            const ph = f.kind === 5 ? 'NaN（继承）' : '';
            const title = `${f.label}${f.hint ? ' — ' + f.hint : ''}\n字段 ${f.name} / ${f.hash} / ${f.kind === 5 ? 'float32' : 'uint32'}${f.ro ? ' / 只读' : ''}`;
            return `<label class="cam-field" title="${esc(title)}">
              <span class="fl">${esc(f.label)}</span>
              <input type="text" data-field="${esc(f.name)}" data-kind="${f.kind}" value="${esc(disp)}" placeholder="${esc(ph)}" ${f.ro ? 'disabled' : ''} spellcheck="false" autocomplete="off">
            </label>`;
          }).join('')}
        </div>
      </div>`).join('');
    const firstChip = idx === 0 ? `<span class="chip info">首镜 · 类型 ${esc(shot.values.CAMERA_TYPE)}</span>` : '';
    return `<details class="cam-shot panel" ${idx === 0 ? 'open' : ''} data-row="${esc(shot.rowId)}">
      <summary>
        <span class="cam-shot-title">分镜 #${idx + 1}${firstChip}</span>
        <span class="cam-shot-meta">行 ID ${esc(shot.rowId)} · 排序号 ${esc(shot.dataNum)} · 帧数 ${esc(shot.values.FRAME == null ? 'NaN' : shot.values.FRAME)}</span>
      </summary>
      <div class="cam-groups">${groupsHtml}</div>
    </details>`;
  }).join('');
  main.innerHTML = `
    <div class="crumb">
      <span class="link" id="camCrumbHome">首页</span><span class="sep">/</span><span class="link" id="camCrumbList">镜头工具</span><span class="sep">/</span><span class="cur">${esc(d.clipHash)}</span>
    </div>
    <div class="ws-banner panel cam-head" style="padding:14px 18px">
      <div>
        <div class="cam-clip-title">镜头 ${esc(d.clipHash)} <span class="chip info">${esc(d.family)}</span> <span class="chip">${d.shotCount} 个分镜 · ${d.frames} 帧</span></div>
        <div class="meta">镜头表 ${esc(d.family)}.vgsht2 · 公共镜头包 000common_000common_001（0xCB665375）</div>
      </div>
      <div class="cam-actions">
        <button class="btn btn-pv" id="camPreviewBtn">预览镜头</button>
        <button class="btn" id="camClipExport">导出镜头 JSON</button>
        <button class="btn" id="camClipReset">重置</button>
        <button class="btn btn-blue" id="camClipSave">保存修改</button>
        <button class="btn btn-blue" id="camClipSavePack">保存并打包</button>
      </div>
    </div>
    <div class="ws-dirty" id="camDirtyBar" hidden>
      <span id="camDirtyText">有未保存的修改</span>
      <span class="sp"><button class="btn btn-sm" id="camDirtyRevert">放弃修改</button><button class="btn btn-sm btn-blue" id="camDirtySave">保存修改</button></span>
    </div>
    <div class="cam-export-bar" id="camExportBar" ${S.cam.exportInfo ? '' : 'hidden'}>
      <span>已导出：<span class="mono" id="camExportPath">${S.cam.exportInfo ? esc(S.cam.exportInfo.path) : ''}</span></span>
      <button class="btn btn-sm" id="camExportOpen">打开所在文件夹</button>
    </div>
    <div id="camShots">${shotsHtml}</div>
    <div class="muted" style="font-size:12px;margin-top:8px;line-height:1.9">提示：浮点字段留空表示 NaN（继承上一分镜 / 默认值）；整数可填十进制或 0x 十六进制；鼠标悬停字段名可看说明。CAMERA_NAME 与 CAMERA_DATA_NUM 只读。编辑后先「保存修改」（备份原表），再「打包镜头包」生成新的 0xCB665375.fhm2d。</div>
  `;
  updateCamDirty();
  $('#camCrumbHome').onclick = goHome;
  $('#camCrumbList').onclick = goCamera;
  $('#camPreviewBtn').onclick = () => PVUI.toggleCamera(S.cam.clipFam, S.cam.clipKey);
  $('#camClipReset').onclick = () => {
    if (camDirtyCount() && !confirm('放弃当前未保存的修改并重新读取镜头？')) return;
    goCameraClip(S.cam.clipFam, S.cam.clipKey);
  };
  $('#camClipSave').onclick = () => saveCamClip(false);
  $('#camClipSavePack').onclick = () => saveCamClip(true);
  const dSave = $('#camDirtySave'); if (dSave) dSave.onclick = () => saveCamClip(false);
  const dRev = $('#camDirtyRevert'); if (dRev) dRev.onclick = () => { if (!camDirtyCount() || confirm('放弃当前未保存的修改？')) goCameraClip(S.cam.clipFam, S.cam.clipKey); };
  $('#camClipExport').onclick = async () => {
    const btn = $('#camClipExport'); btn.disabled = true;
    try {
      const j = await apiPost('/api/camera/export', { family: S.cam.clipFam, clip: S.cam.clipKey });
      S.cam.exportInfo = { path: j.path, abs: j.abs };
      const bar = $('#camExportBar'); if (bar) bar.hidden = false;
      const p = $('#camExportPath'); if (p) p.textContent = j.path;
      toast(`已导出到 ${j.path}`, 'ok', 6000);
    } catch (e) { showMessage('导出失败', e.message || String(e), false); }
    btn.disabled = false;
  };
  const eOpen = $('#camExportOpen');
  if (eOpen) eOpen.onclick = () => { const info = S.cam.exportInfo; if (info) apiPost('/api/open', { path: info.abs }).catch(e => toast(e.message || String(e), 'err')); };

  const shotsEl = $('#camShots');
  shotsEl.addEventListener('input', e => {
    const inp = e.target.closest('input[data-field]'); if (!inp || inp.disabled) return;
    inp.classList.remove('bad');
    const row = inp.closest('.cam-shot').dataset.row;
    const field = inp.dataset.field;
    const kind = Number(inp.dataset.kind);
    const key = row + '|' + field;
    const base = camBaseline(row, field);
    if (camSameValue(kind, inp.value, base)) {
      delete S.cam.edits[key];
      inp.classList.remove('changed');
    } else {
      S.cam.edits[key] = inp.value;
      inp.classList.add('changed');
    }
    updateCamDirty();
  });
}

function camCollectEdits() {
  const byRow = {};
  const errors = [];
  for (const [key, raw] of Object.entries(S.cam.edits)) {
    const pos = key.indexOf('|');
    const row = key.slice(0, pos), field = key.slice(pos + 1);
    let inp = null;
    $$('#camShots .cam-shot').forEach(sh => {
      if (sh.dataset.row !== row) return;
      const i = Array.from(sh.querySelectorAll('input[data-field]')).find(x => x.dataset.field === field);
      if (i) inp = i;
    });
    const kind = inp ? Number(inp.dataset.kind) : 5;
    const labelEl = inp ? inp.closest('.cam-field').querySelector('.fl') : null;
    const label = labelEl ? labelEl.textContent : field;
    const t = String(raw == null ? '' : raw).trim();
    let val;
    if (kind === 5) {
      if (t === '' || ['nan', 'null', 'inherit', 'none', '继承'].includes(t.toLowerCase())) val = null;
      else {
        const v = Number(t);
        if (!isFinite(v)) { errors.push(`${label}: 需要数字或留空表示 NaN`); if (inp) inp.classList.add('bad'); continue; }
        val = v;
      }
    } else {
      let v = null;
      if (/^0[xX][0-9a-fA-F]+$/.test(t)) v = parseInt(t, 16);
      else if (/^-?\d+$/.test(t)) v = parseInt(t, 10);
      if (v === null || !(v >= 0 && v <= 0xFFFFFFFF)) { errors.push(`${label}: 需要 0 ~ 4294967295 的整数（可用 0x 十六进制）`); if (inp) inp.classList.add('bad'); continue; }
      val = v;
    }
    (byRow[row] = byRow[row] || {})[field] = val;
  }
  if (errors.length) throw new Error(errors.slice(0, 6).join('\n') + (errors.length > 6 ? `\n…共 ${errors.length} 项无法解析` : ''));
  return Object.entries(byRow).map(([rowId, values]) => ({ rowId, values }));
}

async function saveCamClip(packAfter) {
  let edits;
  try { edits = camCollectEdits(); }
  catch (e) { showMessage('有字段无法解析', e.message || String(e), false); return; }
  if (!edits.length) {
    toast('没有需要保存的修改', 'info');
    if (packAfter) await camPack();
    return;
  }
  const btn = $('#camClipSave'); const btn2 = $('#camClipSavePack');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="busy"></span>保存中…'; }
  if (btn2) btn2.disabled = true;
  try {
    const j = await apiPost('/api/camera/save', { family: S.cam.clipFam, clip: S.cam.clipKey, edits });
    S.cam.clip = { clipHash: j.clipHash, family: j.family, shots: j.shots, shotCount: j.shotCount, frames: j.frames, fields: j.fields || (S.cam.clip && S.cam.clip.fields) };
    S.cam.edits = {};
    paintCameraClip();
    toast(`已保存：写回 ${j.saved}（改动 ${j.changedRows} 个分镜）`, 'ok', 6000);
    if (packAfter) await camPack();
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '保存修改'; }
    if (btn2) btn2.disabled = false;
    showMessage('保存失败', e.message || String(e), false);
  }
}

/* ---------------- background music ---------------- */
const MUSIC_TRACKS = [
  { url: '/static/music/track1_departures.mp3', title: 'EGOIST - Departures 〜あなたにおくるアイの歌〜 (Instrumental)' },
  { url: '/static/music/track2_tongpoo.mp3', title: '坂本龍一 - Tong Poo' },
];
const MUS = { audio: null, idx: 0, vol: 0.1, muted: false, started: false };
const ICON_PLAY = '<path d="M8 5v14l11-7z"/>';
const ICON_PAUSE = '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>';
const ICON_SPK = '<path d="M4 9v6h4l5 4V5L8 9H4z"/>';
const VOL_WAVES = '<path d="M16 8.5a5 5 0 010 7M18.5 6a8.5 8.5 0 010 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';
const VOL_WAVE1 = '<path d="M16 8.5a5 5 0 010 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';
const VOL_MUTE = '<path d="M15 9l6 6M21 9l-6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';

function initMusic() {
  const bar = $('#musicBar');
  if (!bar || typeof Audio === 'undefined') return;
  const a = new Audio();
  a.preload = 'auto';
  MUS.audio = a;
  let savedVol = null;
  try { savedVol = parseFloat(localStorage.getItem('exvsmus_vol')); } catch (e) {}
  if (!isFinite(savedVol) || savedVol < 0 || savedVol > 1) savedVol = 0.1;
  MUS.vol = savedVol;
  MUS.muted = false;
  applyMusicVolume();
  loadMusicTrack(0, false);

  $('#mPlay').onclick = () => { if (a.paused) musicPlay(); else musicPause(); };
  $('#mPrev').onclick = () => musicStep(-1);
  $('#mNext').onclick = () => musicStep(1);
  const vol = $('#mVol');
  vol.oninput = () => {
    MUS.vol = Math.max(0, Math.min(1, Number(vol.value) / 100));
    MUS.muted = false; a.muted = false;
    applyMusicVolume();
    try { localStorage.setItem('exvsmus_vol', String(MUS.vol)); } catch (e) {}
  };
  $('#mVolBtn').onclick = () => { a.muted = !a.muted; MUS.muted = a.muted; syncMusicVolIcon(); };

  a.addEventListener('play', syncMusicUI);
  a.addEventListener('pause', syncMusicUI);
  a.addEventListener('playing', syncMusicUI);
  a.addEventListener('ended', () => musicStep(1));
  a.addEventListener('error', () => {
    const s = $('#mSub');
    if (s && MUS.audio && MUS.audio.error) s.textContent = '无法播放：' + MUSIC_TRACKS[MUS.idx].title;
  });
  syncMusicUI();

  let kicked = false;
  const cleanup = () => {
    if (kicked) return;
    kicked = true;
    window.removeEventListener('pointerdown', kick, true);
    window.removeEventListener('keydown', kick, true);
  };
  const kick = (e) => {
    if (e.target && e.target.closest && e.target.closest('#musicBar')) return;
    if (!a.paused) { cleanup(); return; }
    a.play().then(() => { MUS.started = true; cleanup(); syncMusicUI(); }).catch(() => {});
  };
  // 默认以很小音量尝试自动播放；若浏览器阻止自动播放，则在第一次点击页面任意处时开始播放。
  a.play().then(() => { MUS.started = true; cleanup(); syncMusicUI(); }).catch(() => {
    window.addEventListener('pointerdown', kick, true);
    window.addEventListener('keydown', kick, true);
  });
}

function loadMusicTrack(i, playNow) {
  const n = MUSIC_TRACKS.length;
  MUS.idx = ((i % n) + n) % n;
  const tr = MUSIC_TRACKS[MUS.idx];
  const a = MUS.audio;
  if (!a) return;
  a.src = tr.url;
  a.load();
  a.volume = MUS.vol;
  a.muted = !!MUS.muted;
  const t = $('#mTitle');
  if (t) { t.textContent = tr.title; t.title = tr.title; }
  syncMusicUI();
  if (playNow) musicPlay();
}

function applyMusicVolume() {
  const a = MUS.audio;
  if (a) { a.volume = Math.max(0, Math.min(1, MUS.vol)); a.muted = !!MUS.muted; }
  const vol = $('#mVol');
  if (vol) {
    const pct = Math.round(MUS.vol * 100);
    if (document.activeElement !== vol) vol.value = String(pct);
    vol.style.setProperty('--vp', pct + '%');
  }
  syncMusicVolIcon();
}

function syncMusicVolIcon() {
  const ic = $('#mVolIcon');
  if (!ic || !MUS.audio) return;
  const a = MUS.audio;
  if (a.muted || MUS.vol <= 0.001) ic.innerHTML = ICON_SPK + VOL_MUTE;
  else if (MUS.vol < 0.4) ic.innerHTML = ICON_SPK + VOL_WAVE1;
  else ic.innerHTML = ICON_SPK + VOL_WAVES;
}

function musicPlay() {
  const a = MUS.audio;
  if (!a) return;
  a.play().then(() => { MUS.started = true; syncMusicUI(); }).catch((e) => { toast('无法播放音乐：' + (e && e.message ? e.message : e), 'err', 4000); });
}

function musicPause() {
  const a = MUS.audio;
  if (!a) return;
  a.pause();
  syncMusicUI();
}

function musicStep(d) {
  if (!MUS.audio) return;
  loadMusicTrack(MUS.idx + d, true);
}

function syncMusicUI() {
  const a = MUS.audio;
  if (!a) return;
  const playing = !a.paused && !a.ended;
  const ic = $('#mPlayIcon');
  if (ic) ic.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  const pb = $('#mPlay');
  if (pb) pb.title = playing ? '暂停' : '播放';
  const bar = $('#musicBar');
  if (bar) bar.classList.toggle('playing', playing);
  const s = $('#mSub');
  if (s && !(a.error && a.error.code)) {
    s.textContent = `${playing ? '播放中' : '已暂停'} · ${MUS.idx + 1}/${MUSIC_TRACKS.length} · ChloeAstaroth`;
  }
}

/* ---------------- boot ---------------- */
async function boot() {
  initMusic();
  $('#brand').onclick = goHome;
  $('#btnIndex').onclick = openIndexModal;
  $('#btnDpl').onclick = openDplModal;
  $$('.fab-dock a').forEach(a => { a.onclick = async (e) => {
    e.preventDefault();
    try { await apiPost('/api/open_url', { url: a.href }); }
    catch (err) { window.open(a.href, '_blank', 'noopener,noreferrer'); }
  }; });
  $('#btnQuit').onclick = async () => {
    if (!confirm('确定退出 EXVS2MODTOOLS 吗？')) return;
    try { await apiPost('/api/shutdown', {}); } catch (e) {}
    document.body.innerHTML = '<div style="padding:60px;text-align:center;color:#8b90ad;font-family:sans-serif">EXVS2MODTOOLS 已退出，可以关闭此页面。</div>';
  };
  $$('.tab').forEach(t => { t.onclick = () => { if (t.dataset.cat === 'camera') goCamera(); else goUnits(t.dataset.cat); }; });
  try {
    await refreshState();
  } catch (e) { toast('无法连接后端: ' + e.message, 'err', 8000); }
  if (S.state && S.state.indexed) goHome(); else goHome();
  // Keep the window connected while native dialogs suspend JS timers.
  if (window.EventSource) {
    let channel = new EventSource('/api/window');
    window.addEventListener('pagehide', () => channel.close());
    window.addEventListener('pageshow', e => {
      if (e.persisted) channel = new EventSource('/api/window');
    });
  }
  // Fallback for environments without streaming.
  setInterval(() => { fetch('/api/ping', { method: 'POST' }).catch(() => {}); }, 5000);
}
boot();
