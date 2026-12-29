/* EXVS2MODTOOLS preview UI — model / motion / effect / camera previews (uses EXViewer from viewer.js) */
(function () {
  'use strict';
  const PV = { cur: null, raf: 0, viewers: [], cam: null };
  const enc = encodeURIComponent;

  PV.stop = function () {
    if (PV.raf) { cancelAnimationFrame(PV.raf); PV.raf = 0; }
    (PV.viewers || []).forEach(v => { try { v.dispose(); } catch (e) {} });
    PV.viewers = [];
    PV.cur = null;
    PV.cam = null;
    const panel = document.getElementById('camPv');
    if (panel) panel.remove();
  };

  function startLoop() {
    if (PV.raf) cancelAnimationFrame(PV.raf);
    let last = 0;
    const step = (ts) => {
      if (!PV.cur) { PV.raf = 0; return; }
      const dt = last ? Math.min(0.1, (ts - last) / 1000) : 0;
      last = ts;
      try { PV.cur.tick(dt); } catch (e) { console.error(e); }
      PV.raf = requestAnimationFrame(step);
    };
    PV.raf = requestAnimationFrame(step);
  }

  async function fetchPack(url) {
    const r = await fetch(url);
    const ct = r.headers.get('content-type') || '';
    if (ct.indexOf('json') >= 0) {
      let j = null; try { j = await r.json(); } catch (e) {}
      throw new Error((j && j.error) || '无法读取预览数据');
    }
    if (!r.ok) throw new Error('读取预览数据失败 (HTTP ' + r.status + ')');
    return EXViewer.parsePack(await r.arrayBuffer());
  }
  function texUrl(cat, key, file) {
    return `api/preview/texture?cat=${enc(cat)}&key=${enc(key)}&file=${enc(file)}`;
  }
  function baseName(p) { return String(p || '').split('/').pop(); }

  async function applyTextureChoice(viewer, cat, key, meta, choice) {
    // choice: null = pack default mapping, '' = no textures, otherwise force texture file
    if (!viewer.textures) viewer.textures = {};
    const files = new Set();
    let def = '';
    if (choice === '') (viewer.objects || []).forEach(o => { o.tex = ''; });
    else if (choice) {
      def = choice; files.add(choice);
      (viewer.objects || []).forEach(o => { o.tex = choice; });
    } else {
      def = meta.defaultTexture || '';
      if (def) files.add(def);
      (viewer.objects || []).forEach(o => { const t = (o.meta && o.meta.tex) || ''; o.tex = t; if (t) files.add(t); });
    }
    viewer.meta.defaultTexture = def;
    let err = '';
    for (const f of files) {
      try {
        if (!viewer.textures[f] || !viewer.textures[f].loaded) await viewer.loadTexture(f, texUrl(cat, key, f));
      } catch (e) { err = err || (e.message || String(e)); }
    }
    return err;
  }

  // ------------------------------------------------------------------ model / motion preview
  async function openModelLike(cat, key, mode, clip, clipName, selectedDir) {
    PV.stop();
    const isMotion = mode === 'motion';
    let info;
    try {
      if (isMotion) info = await apiGet(`api/preview/models?cat=model&key=${enc(key)}`);
      else if (cat === 'effect') info = await apiGet(`api/preview/effect?key=${enc(key)}`);
      else info = await apiGet(`api/preview/models?cat=${cat}&key=${enc(key)}`);
    } catch (e) {
      showMessage('无法预览', (isMotion ? '该机体没有可用的模型，无法预览动作：\n' : '') + (e.message || String(e)), false);
      return;
    }
    const dirs = info.dirs || info.models || [];
    const textures = info.textures || [];
    if (!dirs.length) {
      showMessage('无法预览', isMotion ? '该机体没有可用的模型（002chara），无法预览动作。' : '这个资源包里没有模型（找不到 .numdlb 文件）。', false);
      return;
    }
    const en = info.defaultTexture || '';
    const { modal } = openModal(`
      <div class="pv-head">
        <div>
          <div class="pv-title">${isMotion ? '动作预览' : (cat === 'effect' ? '特效模型预览' : '模型预览')}${isMotion && clipName ? ' · ' + esc(clipName) : ''}</div>
          <div class="pv-sub" id="pvSub">正在读取…</div>
        </div>
        <div class="pv-head-btns">
          ${cat === 'effect' && !isMotion ? '<button class="btn btn-sm" id="pvEfxTex">特效贴图…</button>' : ''}
          <button class="btn btn-sm" id="pvClose">关闭</button>
        </div>
      </div>
      <div class="pv-bar">
        <label>模型 <select id="pvModel">${dirs.map((d, i) => `<option value="${esc(d.dir)}">${esc(d.numdlb || d.name)}${d.hasMesh ? '' : '（无网格）'}</option>`).join('')}</select></label>
        <label>贴图 <select id="pvTex"><option value="__def">默认（按材质自动匹配）</option><option value="__none">无贴图（纯光照）</option>${textures.map(t => `<option value="${esc(t.file)}">${esc(baseName(t.file))}</option>`).join('')}</select></label>
        <label class="pv-chk"><input type="checkbox" id="pvSkel"> 骨骼</label>
        <label class="pv-chk"><input type="checkbox" id="pvRot"> 自动旋转</label>
        <button class="btn btn-sm" id="pvResetView">重置视角</button>
      </div>
      <div class="pv-stage"><canvas id="pvCanvas"></canvas><div class="pv-overlay" id="pvOverlay"><span class="busy"></span> 正在生成预览…</div></div>
      ${isMotion ? `<div class="pv-play">
        <button class="btn btn-blue btn-sm" id="pvPlay">暂停</button>
        <input type="range" id="pvSlider" min="0" max="1" step="1" value="0">
        <span class="pv-frame mono" id="pvFrameLbl">0 / 0</span>
        <label class="pv-chk">速度 <select id="pvSpeed"><option value="0.25">0.25x</option><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="2">2x</option></select></label>
        <label class="pv-chk"><input type="checkbox" id="pvLoop" checked> 循环</label>
      </div>
      <div class="pv-hint-line" id="pvMotionInfo"></div>` : ''}
      <div class="pv-hint">左键拖动旋转 · 右键 / Shift 拖动平移 · 滚轮缩放</div>
    `, true);
    modal.classList.add('pv-box');

    const overlay = $('#pvOverlay', modal);
    const selModel = $('#pvModel', modal), selTex = $('#pvTex', modal);
    if (selectedDir !== undefined) selModel.value = selectedDir;
    let viewer;
    try { viewer = new EXViewer.Viewer($('#pvCanvas', modal)); }
    catch (e) { overlay.innerHTML = esc(e.message || String(e)); return; }
    PV.viewers.push(viewer);

    const P = {
      kind: 'model', viewer, meta: null, seq: 0, choice: null,
      playing: true, t: 0, frames: 1, curFrame: -1, dragging: false,
    };
    PV.cur = P;

    async function loadModel() {
      const seq = ++P.seq;
      overlay.style.display = 'flex';
      overlay.innerHTML = '<span class="busy"></span> 正在生成预览…';
      const dir = selModel.value;
      try {
        let pack;
        if (isMotion) pack = await fetchPack(`api/preview/motion?key=${enc(key)}&clip=${enc(clip)}&dir=${enc(dir)}`);
        else if (cat === 'effect') pack = await fetchPack(`api/preview/model?cat=effect&key=${enc(key)}&dir=${enc(dir)}`);
        else pack = await fetchPack(`api/preview/model?cat=${cat}&key=${enc(key)}&dir=${enc(dir)}`);
        if (seq !== P.seq || PV.cur !== P) return;
        viewer.loadPack(pack);
        P.meta = pack.meta;
        viewer.skeleton = $('#pvSkel', modal).checked;
        viewer.autoRotate = $('#pvRot', modal).checked;
        // restore texture selection if the texture exists in the new pack
        const available = new Set((pack.meta.textures || []).map(t => t.file));
        if (P.choice && P.choice !== '' && !available.has(P.choice)) { P.choice = null; }
        selTex.value = P.choice === '' ? '__none' : P.choice ? P.choice : '__def';
        const terr = await applyTextureChoice(viewer, cat, key, pack.meta, P.choice);
        if (seq !== P.seq || PV.cur !== P) return;
        const st = pack.meta.stats || {};
        const mo = pack.meta.motion;
        if (isMotion && mo) {
          P.frames = Math.max(1, Math.round(mo.frames || 1));
          P.playing = true; P.t = 0; P.curFrame = -1;
          const sl = $('#pvSlider', modal); sl.max = String(Math.max(0, P.frames - 1)); sl.value = '0';
          $('#pvPlay', modal).textContent = '暂停';
          $('#pvFrameLbl', modal).textContent = '0 / ' + Math.max(0, P.frames - 1);
          $('#pvMotionInfo', modal).textContent = `动作 ${mo.name} · 总帧 ${mo.finalFrame}（${P.frames} 帧采样）· 动画骨骼 ${mo.nodes.length} 个` + (mo.unmatchedCount ? ` · ${mo.unmatchedCount} 个节点未匹配骨骼` : '');
        } else {
          P.frames = 1;
        }
        $('#pvSub', modal).textContent = `${pack.meta.modelName || pack.meta.name}（${dir}） · ${st.verts || 0} 顶点 / ${st.tris || 0} 三角面 · ${st.bones || 0} 骨骼` + (st.skinnedVerts ? ` · 蒙皮顶点 ${st.skinnedVerts}` : ' · 无蒙皮') + (terr ? ' · 贴图未加载: ' + terr : '');
        viewer.setFrame(isMotion ? 0 : null);
        overlay.style.display = 'none';
      } catch (e) {
        if (seq !== P.seq || PV.cur !== P) return;
        overlay.innerHTML = '无法加载预览：' + esc(e.message || String(e));
        overlay.style.display = 'flex';
      }
    }

    $('#pvClose', modal).onclick = closeModal;
    const btnEfx = $('#pvEfxTex', modal);
    if (btnEfx) btnEfx.onclick = () => openTexGallery(key, info.textures || [], '');
    $('#pvResetView', modal).onclick = () => { viewer.frameAll(); };
    $('#pvSkel', modal).onchange = () => { viewer.skeleton = $('#pvSkel', modal).checked; };
    $('#pvRot', modal).onchange = () => { viewer.autoRotate = $('#pvRot', modal).checked; };
    selTex.onchange = async () => {
      const v = selTex.value;
      P.choice = v === '__def' ? null : v === '__none' ? '' : v;
      if (P.meta) {
        const err = await applyTextureChoice(viewer, cat, key, P.meta, P.choice);
        const sub = $('#pvSub', modal);
        if (!err && sub && sub.textContent.indexOf(' · 贴图未加载:') > 0) sub.textContent = sub.textContent.replace(/ · 贴图未加载:.*$/, '');
        if (err) toast('贴图加载失败: ' + err, 'err');
      }
    };
    selModel.onchange = () => { loadModel(); };
    if (isMotion) {
      const sl = $('#pvSlider', modal), btn = $('#pvPlay', modal);
      btn.onclick = () => { P.playing = !P.playing; btn.textContent = P.playing ? '暂停' : '播放'; };
      sl.addEventListener('pointerdown', () => { P.dragging = true; });
      sl.addEventListener('pointerup', () => { P.dragging = false; });
      sl.addEventListener('input', () => { P.playing = false; btn.textContent = '播放'; P.t = parseFloat(sl.value) || 0; P.curFrame = -1; });
    }

    P.tick = (dt) => {
      if (!P.meta) return;
      if (isMotion && P.playing && P.frames > 1) {
        const sp = parseFloat($('#pvSpeed', modal).value) || 1;
        P.t += dt * 60 * sp;
        const lastF = P.frames - 1;
        if (P.t > lastF + 0.001) {
          if ($('#pvLoop', modal).checked) P.t = P.t % lastF;
          else { P.t = lastF; P.playing = false; $('#pvPlay', modal).textContent = '播放'; }
        }
      }
      if (isMotion) {
        const fi = Math.max(0, Math.min(P.frames - 1, Math.round(P.t)));
        if (fi !== P.curFrame) {
          P.curFrame = fi;
          viewer.setFrame(fi);
          const sl = $('#pvSlider', modal);
          if (sl && !P.dragging) sl.value = String(fi);
          $('#pvFrameLbl', modal).textContent = fi + ' / ' + Math.max(0, P.frames - 1);
        }
      }
      if (viewer.autoRotate) viewer.orbit.yaw += dt * 0.45;
      viewer.draw();
    };

    startLoop();
    loadModel();
  }

  PV.openModel = function (cat, key, dir) { return openModelLike(cat, key, 'model', null, null, dir); };
  PV.openMotion = function (key, clip, name) { return openModelLike('model', key, 'motion', clip, name || ''); };
  PV.openEffect = function (key) { return openModelLike('effect', key, 'model'); };

  // ------------------------------------------------------------------ effect textures gallery
  async function openTexGallery(key, textures, title) {
    PV.stop();
    const { modal } = openModal(`
      <div class="pv-head">
        <div>
          <div class="pv-title">特效贴图${title ? ' · ' + esc(title) : ''}</div>
          <div class="pv-sub">贴图由 nutexb 解码为 PNG。下方动效仅为贴图外观示意，并非游戏内粒子模拟。</div>
        </div>
        <div class="pv-head-btns"><button class="btn btn-sm" id="pvClose">关闭</button></div>
      </div>
      <div class="efx-demo-wrap"><canvas id="efxDemo"></canvas></div>
      <div class="efx-texgrid" id="efxGrid"></div>
    `, true);
    modal.classList.add('pv-box');
    $('#pvClose', modal).onclick = closeModal;
    const grid = $('#efxGrid', modal);
    if (!textures.length) {
      grid.innerHTML = '<div class="muted" style="padding:20px;text-align:center">这个特效包里没有贴图（.nutexb）</div>';
      return;
    }
    const names = textures.map(t => baseName(t.name || t.file));
    let cp = names.length > 1 ? names[0] : '';
    for (const n of names.slice(1)) { let i = 0; while (i < cp.length && i < n.length && cp[i] === n[i]) i++; cp = cp.slice(0, i); }
    const cut = cp.lastIndexOf('_') + 1;
    const shortOf = (nm) => (cut > 0 && nm.length - cut >= 3 ? nm.slice(cut) : nm);
    grid.innerHTML = textures.map(t => {
      const full = baseName(t.file);
      return `<div class="efx-tex-card" data-file="${esc(t.file)}">
        <div class="efx-tex-img"><img alt="" loading="lazy" src="${texUrl('effect', key, t.file)}"></div>
        <div class="efx-tex-name" title="${esc(full)}">${esc(shortOf(baseName(t.name || t.file)))}</div>
        <div class="efx-tex-meta">${fmtSize(t.size || 0)}</div>
      </div>`;
    }).join('');

    // animated demo: additive glow cycling through the textures
    const cv = $('#efxDemo', modal);
    const ctx = cv.getContext('2d');
    function fitCanvas() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(cv.clientWidth * dpr); cv.height = Math.round(cv.clientHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    fitCanvas();
    const imgs = [];
    let loaded = 0;
    textures.slice(0, 12).forEach(t => {
      const im = new Image();
      im.onload = () => { loaded++; };
      im.src = texUrl('effect', key, t.file);
      imgs.push(im);
    });
    let tt = 0;
    PV.cur = {
      tick(dt) {
        tt += dt;
        const W = cv.clientWidth || 480, H = cv.clientHeight || 180;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = '#080b13';
        ctx.fillRect(0, 0, W, H);
        if (!imgs.length || !loaded) return;
        const per = 1.3;
        const idx = Math.floor(tt / per) % imgs.length;
        const ph = (tt % per) / per;
        const im = imgs[idx];
        if (!im.complete || !im.naturalWidth) return;
        const fade = Math.sin(Math.min(1, ph * 3.2) * Math.PI / 2) * (ph > 0.75 ? Math.max(0, 1 - (ph - 0.75) / 0.25) : 1);
        const grow = 0.62 + 0.55 * ph;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(W / 2, H / 2);
        // fit image to ~150px box, keep aspect
        const base = Math.min((H * 0.78) / im.naturalHeight, (W * 0.5) / im.naturalWidth);
        const s = base * grow;
        ctx.globalAlpha = 0.85 * fade;
        ctx.rotate((ph - 0.5) * 0.5);
        ctx.drawImage(im, -im.naturalWidth * s / 2, -im.naturalHeight * s / 2, im.naturalWidth * s, im.naturalHeight * s);
        ctx.globalAlpha = 0.35 * fade;
        ctx.rotate(0.9);
        ctx.scale(1.35, 1.35);
        ctx.drawImage(im, -im.naturalWidth * s / 2, -im.naturalHeight * s / 2, im.naturalWidth * s, im.naturalHeight * s);
        ctx.restore();
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = 'rgba(220,230,255,0.75)';
        ctx.font = '12px Consolas, monospace';
        ctx.fillText(shortOf(baseName(textures[idx].name || textures[idx].file)) + `  (${idx + 1}/${imgs.length})`, 12, H - 10);
      },
    };
    startLoop();
  }

  // ------------------------------------------------------------------ camera preview (inline panel in clip page)
  const V3 = {
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    rotAxis: (v, axis, ang) => {
      const c = Math.cos(ang), s = Math.sin(ang), k = axis;
      const kv = V3.cross(k, v), kd = V3.dot(k, v) * (1 - c);
      return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
    },
  };

  PV.toggleCamera = async function (family, clip) {
    const existing = document.getElementById('camPv');
    if (existing) { PV.stop(); return; }
    PV.stop();
    let tr;
    try {
      tr = await apiGet(`api/preview/camera?family=${enc(family)}&clip=${enc(clip)}`);
    } catch (e) {
      showMessage('无法预览镜头', e.message || String(e), false);
      return;
    }
    const host = document.getElementById('camShots');
    if (!host) return;
    const maxF = Math.max(0, Math.round(tr.totalFrames * 100) / 100);
    const panel = document.createElement('div');
    panel.id = 'camPv';
    panel.className = 'panel cam-pv';
    panel.innerHTML = `
      <div class="cam-pv-head">
        <div class="cam-pv-title">镜头预览 <span class="chip info">${esc(tr.clipHash)}</span> <span class="chip">${tr.shots.length} 个分镜 · ${maxF} 帧</span></div>
        <div class="cam-pv-ctrl">
          <button class="btn btn-sm btn-blue" id="camPvPlay">暂停</button>
          <input type="range" id="camPvSlider" min="0" max="${maxF}" step="1" value="0">
          <span class="mono cam-pv-frame" id="camPvFrame">0 / ${maxF}</span>
          <select id="camPvSpeed" title="播放速度"><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="2">2x</option></select>
          <select id="camPvModel" title="在镜头里放置的机体"><option value="">占位机体（方块）</option></select>
          <button class="btn btn-sm" id="camPvReset">重置视角</button>
        </div>
      </div>
      <div class="cam-pv-stage">
        <div class="cam-pv-view"><canvas id="camPvScene"></canvas><span class="cam-pv-lbl">场景视图（可拖动旋转 · 青色=镜头轨迹 · 橙=视锥/当前机位 · 黄=注视点）</span></div>
        <div class="cam-pv-view"><canvas id="camPvCam"></canvas><span class="cam-pv-lbl">镜头视角（当前帧拍到的画面）</span></div>
      </div>
      <div class="cam-pv-note">按公共镜头表字段（俯仰/偏航/距离/视场角/注视点偏移/过渡帧等）逐帧求值。镜头视角按当前机位、视场角与滚转渲染；未选择机体时用方块占位。镜头轨迹与画面为数学求解结果，供参考。</div>
    `;
    host.parentNode.insertBefore(panel, host);

    const sceneViewer = new EXViewer.Viewer($('#camPvScene', panel));
    const camViewer = new EXViewer.Viewer($('#camPvCam', panel));
    camViewer.lockCam = true;
    camViewer.bg = [0.035, 0.045, 0.075];
    sceneViewer.bg = [0.055, 0.07, 0.11];
    PV.viewers.push(sceneViewer, camViewer);

    const C = {
      family, clip, tr, scene: sceneViewer, cam: camViewer, playing: true, t: 0, speed: 1,
      fps: 60, modelKey: '', lastIdx: -1, slot: Math.round(tr.totalFrames * 100) / 100,
    };
    PV.cam = C;

    const emp = EXViewer.buildPlaceholderPack();
    const putModel = async (pack, catForTex, texKey) => {
      sceneViewer.loadPack(pack); camViewer.loadPack(pack);
      const files = new Set();
      const def = pack.meta.defaultTexture || '';
      if (def) files.add(def);
      (pack.meta.objects || []).forEach(o => { if (o.tex) files.add(o.tex); });
      for (const f of files) {
        const url = texUrl(catForTex, texKey, f);
        try { await sceneViewer.loadTexture(f, url); } catch (e) {}
        try { await camViewer.loadTexture(f, url); } catch (e) {}
      }
      sceneViewer.skeleton = false; camViewer.skeleton = false;
      sceneViewer.frameAll(); sceneViewer.setView(0.72, 0.3, 2.1); sceneViewer.autoRotate = false;
      C.lastIdx = -1;
    };
    await putModel(emp, 'model', '');

    // trajectory overlay data (precomputed polyline)
    const samp = tr.samples || [];
    const trajArr = new Float32Array(samp.length * 3);
    for (let i = 0; i < samp.length; i++) { trajArr[i * 3] = samp[i].eye[0]; trajArr[i * 3 + 1] = samp[i].eye[1]; trajArr[i * 3 + 2] = samp[i].eye[2]; }
    // scene orbit framing around trajectory + unit
    function frameTraj() {
      let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
      const add = (p) => { for (let k = 0; k < 3; k++) { if (p[k] < mn[k]) mn[k] = p[k]; if (p[k] > mx[k]) mx[k] = p[k]; } };
      add([-10, 0, -10]); add([10, 20, 10]);
      samp.forEach(s => { add(s.eye); add(s.look); });
      const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
      const r = Math.max(8, Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) / 2);
      sceneViewer.orbit.target = c; sceneViewer.orbit.dist = r * 2.2; sceneViewer.orbit.yaw = 0.72; sceneViewer.orbit.pitch = 0.38;
    }
    frameTraj();

    const selModel = $('#camPvModel', panel), slider = $('#camPvSlider', panel), lbl = $('#camPvFrame', panel), btnPlay = $('#camPvPlay', panel);
    // populate unit model list lazily
    apiGet('api/units?cat=model&q=&only=1').then(j => {
      const items = (j.items || []).slice(0, 220);
      selModel.innerHTML = '<option value="">占位机体（方块）</option>' + items.map(u => `<option value="${esc(u.key)}">${esc(u.name || u.packName)}</option>`).join('');
    }).catch(() => {});
    selModel.onchange = async () => {
      const key = selModel.value;
      C.modelKey = key;
      if (!key) { await putModel(emp, 'model', ''); frameTraj(); return; }
      lbl.textContent = '加载机体模型中…';
      try {
        const pack = await fetchPack(`api/preview/model?cat=model&key=${enc(key)}&dir=`);
        await putModel(pack, 'model', key);
      } catch (e) {
        toast('机体模型加载失败：' + (e.message || e), 'err');
        selModel.value = '';
        await putModel(emp, 'model', '');
      }
      frameTraj();
      C.lastIdx = -1;
    };

    function sampleAt(t) {
      if (!samp.length) return null;
      const step = tr.step || 1;
      const idx = Math.max(0, Math.min(samp.length - 1, Math.round(t / step)));
      return samp[idx];
    }
    function updateFrame(force) {
      const smp = sampleAt(C.t);
      if (!smp) return;
      const step = tr.step || 1;
      const idx = Math.max(0, Math.min(samp.length - 1, Math.round(C.t / step)));
      lbl.textContent = `${Math.round(C.t)} / ${C.slot} · 分镜 ${smp.shot + 1}`;
      if (!force && idx === C.lastIdx) return;
      C.lastIdx = idx;
      const eye = smp.eye, look = smp.look, fov = smp.fov, roll = smp.roll || 0;
      const fwd = V3.norm(V3.sub(look, eye));
      let up = V3.rotAxis([0, 1, 0], fwd, roll);
      if (!isFinite(up[0]) || Math.hypot(up[0], up[1], up[2]) < 1e-4) up = [0, 1, 0];
      up = V3.norm(up);
      const dist = Math.hypot(look[0] - eye[0], look[1] - eye[1], look[2] - eye[2]);
      const aspect = (camViewer.canvas.clientWidth || 16) / Math.max(1, camViewer.canvas.clientHeight || 9);
      const ov = [];
      ov.push(EXViewer.lines.strip(trajArr, [0.25, 0.9, 1.0, 0.95]));
      ov.push(EXViewer.lines.seg([eye[0], eye[1], eye[2], look[0], look[1], look[2]], [1.0, 0.8, 0.3, 0.75]));
      ov.push(EXViewer.lines.cross(eye, Math.max(1.2, dist * 0.035), [0.2, 1.0, 0.95, 1]));
      ov.push(EXViewer.lines.cross(look, Math.max(0.9, dist * 0.025), [1.0, 0.86, 0.2, 1]));
      ov.push(EXViewer.lines.frustum({ eye, target: look, up, fov, color: [1.0, 0.58, 0.18, 1] }, aspect, Math.max(4, dist * 0.28)));
      sceneViewer.overlays = ov;
      const near = Math.max(0.05, Math.min(0.4, dist * 0.02));
      const far = Math.max(600, dist * 30 + 200);
      camViewer.explicitCam = { eye, target: look, up, fov, near, far };
    }

    btnPlay.onclick = () => { C.playing = !C.playing; btnPlay.textContent = C.playing ? '暂停' : '播放'; };
    slider.addEventListener('pointerdown', () => { slider._drag = true; });
    slider.addEventListener('pointerup', () => { slider._drag = false; });
    slider.addEventListener('input', () => { C.playing = false; btnPlay.textContent = '播放'; C.t = parseFloat(slider.value) || 0; updateFrame(true); });
    $('#camPvSpeed', panel).onchange = () => { C.speed = parseFloat($('#camPvSpeed', panel).value) || 1; };
    $('#camPvReset', panel).onclick = () => { frameTraj(); };

    updateFrame(true);
    PV.cur = {
      tick(dt) {
        if (C.playing) {
          C.t += dt * C.fps * C.speed;
          if (C.t > C.slot) C.t = C.slot > 0 ? C.t % (C.slot + 1) : 0;
          if (!slider._drag) slider.value = String(Math.min(C.slot, C.t));
        }
        updateFrame(false);
        sceneViewer.draw();
        camViewer.draw();
      },
    };
    startLoop();
  };

  PV.fetchPack = fetchPack;
  PV.applyTextureChoice = applyTextureChoice;
  window.PVUI = PV;
})();
