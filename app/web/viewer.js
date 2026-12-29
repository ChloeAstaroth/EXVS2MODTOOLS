/* EXVS2MODTOOLS 3D preview viewer — dependency-free WebGL1 renderer (models / skinned motion / camera).
 * Data packs are produced by app/preview.py (magic "XVPV"). */
(function () {
  'use strict';

  // ------------------------------------------------------------------ mat4 helpers (column-major)
  function m4id() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
  function m4mul(a, b, out) {
    const o = out || new Float32Array(16);
    const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7];
    const a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12], a13 = a[13], a14 = a[14], a15 = a[15];
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      o[c * 4] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
      o[c * 4 + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
      o[c * 4 + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
      o[c * 4 + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
    }
    return o;
  }
  function m4perspective(fovyDeg, aspect, near, far) {
    const f = 1 / Math.tan(fovyDeg * Math.PI / 360);
    const nf = 1 / (near - far);
    const o = new Float32Array(16);
    o[0] = f / aspect; o[5] = f; o[10] = (far + near) * nf; o[11] = -1; o[14] = 2 * far * near * nf;
    return o;
  }
  function m4lookAt(eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    l = Math.hypot(xx, xy, xz);
    if (l < 1e-6) { xx = 1; xy = 0; xz = 0; } else { xx /= l; xy /= l; xz /= l; }
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const o = new Float32Array(16);
    o[0] = xx; o[1] = yx; o[2] = zx; o[4] = xy; o[5] = yy; o[6] = zy; o[8] = xz; o[9] = yz; o[10] = zz;
    o[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    o[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    o[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    o[15] = 1;
    return o;
  }
  function m4invert(m) {
    const inv = new Float32Array(16);
    inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
    inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
    inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
    inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
    inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
    inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
    inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
    inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
    inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
    inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
    inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
    inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
    inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
    inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
    inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
    inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
    let det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
    if (Math.abs(det) < 1e-20) return m4id();
    det = 1 / det;
    for (let i = 0; i < 16; i++) inv[i] *= det;
    return inv;
  }
  function quatToMat3(q) {
    let x = q[0], y = q[1], z = q[2], w = q[3];
    const n = Math.hypot(x, y, z, w);
    if (n < 1e-9) return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    x /= n; y /= n; z /= n; w /= n;
    return new Float32Array([
      1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
      2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ]);
  }

  // ------------------------------------------------------------------ shaders
  const VS_MESH = `
    attribute vec3 aPos; attribute vec3 aNml; attribute vec2 aUv;
    uniform mat4 uVP;
    varying vec3 vN; varying vec2 vUv;
    void main() { gl_Position = uVP * vec4(aPos, 1.0); vN = aNml; vUv = aUv; }`;
  const FS_MESH = `
    precision mediump float;
    varying vec3 vN; varying vec2 vUv;
    uniform sampler2D uTex; uniform float uUseTex; uniform vec3 uColor; uniform float uAlphaTest; uniform float uFlat;
    void main() {
      vec3 base = uColor; float alpha = 1.0;
      if (uUseTex > 0.5) { vec4 t = texture2D(uTex, vUv); base = t.rgb; alpha = t.a; if (uAlphaTest > 0.5 && alpha < 0.06) discard; }
      vec3 n = normalize(vN);
      vec3 L1 = vec3(0.407, 0.768, 0.494);
      vec3 L2 = vec3(-0.600, 0.300, -0.500);
      float d1 = max(dot(n, L1), 0.0);
      float d2 = max(dot(n, L2), 0.0);
      float hemi = 0.5 + 0.5 * n.y;
      vec3 col = base * (0.26 + 0.24 * hemi + 0.74 * d1 + 0.26 * d2);
      if (uFlat > 0.5) col = base;
      col = pow(max(col, vec3(0.0)), vec3(0.88));
      gl_FragColor = vec4(col, 1.0);
    }`;
  const VS_LINE = `
    attribute vec3 aPos; uniform mat4 uVP; void main() { gl_Position = uVP * vec4(aPos, 1.0); }`;
  const FS_LINE = `
    precision mediump float; uniform vec4 uColor; void main() { gl_FragColor = uColor; }`;

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('着色器编译失败: ' + gl.getShaderInfoLog(sh));
    return sh;
  }
  function makeProgram(gl, vs, fs, attrs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('着色器链接失败: ' + gl.getProgramInfoLog(p));
    const loc = {};
    attrs.forEach(n => { loc[n] = gl.getAttribLocation(p, n); });
    return { p, loc, u: {} };
  }
  function uloc(gl, prog, name) { if (!(name in prog.u)) prog.u[name] = gl.getUniformLocation(prog.p, name); return prog.u[name]; }

  const PALETTE = [
    [0.62, 0.68, 0.80], [0.80, 0.57, 0.50], [0.55, 0.74, 0.63], [0.78, 0.72, 0.50],
    [0.63, 0.60, 0.80], [0.50, 0.72, 0.78], [0.80, 0.62, 0.72], [0.68, 0.68, 0.68],
  ];

  function isPot(n) { return n > 0 && (n & (n - 1)) === 0; }

  // ------------------------------------------------------------------ pack parse
  function parsePack(buf) {
    const dv = new DataView(buf);
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== 'XVPV') throw new Error('预览数据格式不正确');
    const jl = dv.getUint32(4, true);
    const meta = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(buf, 8, jl)));
    const bl = dv.getUint32(8 + jl, true);
    const bin = buf.slice(12 + jl, 12 + jl + bl);
    return { meta, bin };
  }

  // ------------------------------------------------------------------ Viewer
  class Viewer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl', { antialias: true, alpha: false, depth: true });
      if (!gl) throw new Error('当前环境不支持 WebGL，无法显示 3D 预览');
      this.gl = gl;
      try { this.uintIndex = !!gl.getExtension('OES_element_index_uint'); } catch (e) { this.uintIndex = false; }
      this.mesh = makeProgram(gl, VS_MESH, FS_MESH, ['aPos', 'aNml', 'aUv']);
      this.line = makeProgram(gl, VS_LINE, FS_LINE, ['aPos']);
      this.lineBuf = gl.createBuffer();
      this.drawBuf = gl.createBuffer();
      this.objects = [];
      this.textures = {}; // rel name -> {tex, w, h, loaded}
      this.model = null;
      this.skeleton = false;
      this.unlit = false;
      this.alphaTest = 0;
      this.bg = [0.055, 0.07, 0.11];
      this.grid = null;
      this.overlays = []; // {pts: Float32Array(xyz...), color:[r,g,b,a], mode}
      this.orbit = { yaw: 0.72, pitch: 0.32, dist: 60, target: [0, 9, 0] };
      this.radius = 15;
      this.bounds = { min: [-10, 0, -10], max: [10, 20, 10] };
      this.lockCam = false; // camera previews set an explicit camera instead of orbit
      this.explicitCam = null; // {eye, target, up, fov}
      this.autoRotate = false;
      this._bindControls();
      this.resize();
    }

    _bindControls() {
      const c = this.canvas;
      let drag = null;
      c.addEventListener('contextmenu', e => e.preventDefault());
      c.addEventListener('pointerdown', e => {
        if (this.lockCam) return;
        try { c.setPointerCapture(e.pointerId); } catch (_) {}
        drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
      });
      c.addEventListener('pointermove', e => {
        if (!drag || this.lockCam) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
        if (drag.pan) this._pan(dx, dy); else {
          this.orbit.yaw -= dx * 0.0085;
          this.orbit.pitch = Math.max(-1.52, Math.min(1.52, this.orbit.pitch + dy * 0.0085));
        }
      });
      const end = () => { drag = null; };
      c.addEventListener('pointerup', end);
      c.addEventListener('pointercancel', end);
      c.addEventListener('wheel', e => {
        if (this.lockCam) return;
        e.preventDefault();
        const f = Math.exp(e.deltaY * 0.0012);
        this.orbit.dist = Math.max(this.radius * 0.12, Math.min(this.radius * 30, this.orbit.dist * f));
      }, { passive: false });
    }

    _pan(dx, dy) {
      const o = this.orbit;
      const cp = Math.cos(o.pitch), sp = Math.sin(o.pitch);
      // camera right = (cos(yaw), 0, -sin(yaw)) for eye = target + dist*(cp*sin(yaw), sp, cp*cos(yaw))
      const rx = Math.cos(o.yaw), rz = -Math.sin(o.yaw);
      const ux = -sp * Math.sin(o.yaw), uy = cp, uz = -sp * Math.cos(o.yaw);
      const k = o.dist * 0.0016;
      o.target[0] -= (rx * dx + ux * dy) * k;
      o.target[1] -= (uy * dy) * k;
      o.target[2] -= (rz * dx + uz * dy) * k;
    }

    resize() {
      const c = this.canvas;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(2, Math.round((c.clientWidth || 480) * dpr));
      const h = Math.max(2, Math.round((c.clientHeight || 320) * dpr));
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    }

    // ----- textures
    async loadTexture(rel, url) {
      if (this.textures[rel] && this.textures[rel].loaded) return this.textures[rel];
      const img = new Image();
      await new Promise((res, rej) => {
        img.onload = res;
        img.onerror = () => rej(new Error('贴图加载失败: ' + rel));
        img.src = url;
      });
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (isPot(img.width) && isPot(img.height)) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
      const rec = { tex, img, w: img.width, h: img.height, loaded: true };
      this.textures[rel] = rec;
      return rec;
    }

    // ----- model loading
    loadPack(pack) {
      const gl = this.gl;
      const meta = pack.meta, bin = pack.bin;
      this._bin = bin;
      this._motionF32 = new Float32Array(bin);
      if (meta.motion && meta.motion.nodes) meta.motion.nodes.forEach(nd => { nd._base = nd.off / 4; });
      // free old buffers
      this.objects.forEach(o => {
        [o.pos0, o.nml0, o.uv, o.idx].forEach(b => b && gl.deleteBuffer(b));
        if (o.skinB) gl.deleteBuffer(o.skinB);
        if (o.skinW) gl.deleteBuffer(o.skinW);
        if (o.dynPos) gl.deleteBuffer(o.dynPos);
        if (o.dynNml) gl.deleteBuffer(o.dynNml);
      });
      this.objects = [];
      this.meta = meta;
      this.motion = meta.motion || null;
      this.bounds = meta.bounds || this.bounds;
      const bmin = this.bounds.min, bmax = this.bounds.max;
      const cx = (bmin[0] + bmax[0]) / 2, cy = (bmin[1] + bmax[1]) / 2, cz = (bmin[2] + bmax[2]) / 2;
      this.radius = Math.max(1, Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]) / 2);
      this.orbit.target = [cx, cy, cz];
      this.orbit.dist = this.radius * 2.6;

      const mk = (target, data, usage) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, usage || gl.STATIC_DRAW); return b; };
      meta.objects.forEach((o) => {
        const fo = {
          meta: o, vcount: o.vcount, icount: o.icount,
          tex: o.tex || '',
        };
        fo.pos0 = mk(gl.ARRAY_BUFFER, new Float32Array(bin, o.pos, o.vcount * 3));
        fo.nml0 = mk(gl.ARRAY_BUFFER, new Float32Array(bin, o.nml, o.vcount * 3));
        fo.uv = mk(gl.ARRAY_BUFFER, new Float32Array(bin, o.uv, o.vcount * 2));
        // WebGL1 drawElements 只保证支持 UNSIGNED_BYTE / UNSIGNED_SHORT；
        // 索引值只与顶点数有关（vcount），所以只要 vcount<=65535 就转成 Uint16 索引。
        {
          const src = new Uint32Array(bin, o.idx, o.icount);
          if (o.vcount <= 65535) {
            const dst = new Uint16Array(o.icount);
            for (let k = 0; k < o.icount; k++) dst[k] = src[k];
            fo.idx = mk(gl.ELEMENT_ARRAY_BUFFER, dst);
            fo.indexType = gl.UNSIGNED_SHORT;
          } else {
            fo.idx = mk(gl.ELEMENT_ARRAY_BUFFER, src);
            fo.indexType = gl.UNSIGNED_INT;
            fo.indexWarn = true;
          }
        }
        if (o.skinned && o.skinIdx >= 0) {
          fo.skinB = mk(gl.ARRAY_BUFFER, new Uint16Array(bin, o.skinIdx, o.vcount * 4));
          fo.skinW = mk(gl.ARRAY_BUFFER, new Float32Array(bin, o.skinW, o.vcount * 4));
          fo.skinIdx = new Uint16Array(bin, o.skinIdx, o.vcount * 4);
          fo.skinWt = new Float32Array(bin, o.skinW, o.vcount * 4);
          fo.dynPosData = new Float32Array(o.vcount * 3);
          fo.dynNmlData = new Float32Array(o.vcount * 3);
          fo.dynPos = mk(gl.ARRAY_BUFFER, fo.dynPosData, gl.DYNAMIC_DRAW);
          fo.dynNml = mk(gl.ARRAY_BUFFER, fo.dynNmlData, gl.DYNAMIC_DRAW);
          fo.col = [0.62, 0.68, 0.80];
        } else {
          fo.col = PALETTE[this.objects.length % PALETTE.length];
        }
        this.objects.push(fo);
      });

      // skeleton
      const bones = meta.bones || [];
      this.skeletonData = null;
      if (bones.length && meta.rest >= 0) {
        const n = bones.length;
        const rest = new Float32Array(bin, meta.rest, n * 16);
        const restLocal = new Float32Array(rest); // copy
        const parent = new Int32Array(n);
        const bind = [];
        const invRest = [];
        const world = [], worldTmp = [];
        for (let i = 0; i < n; i++) {
          parent[i] = bones[i].parent == null ? -1 : bones[i].parent;
          const m = restLocal.subarray(i * 16, i * 16 + 16);
          const c0 = [m[0], m[1], m[2]], c1 = [m[4], m[5], m[6]], c2 = [m[8], m[9], m[10]];
          const s = [Math.hypot(c0[0], c0[1], c0[2]) || 1, Math.hypot(c1[0], c1[1], c1[2]) || 1, Math.hypot(c2[0], c2[1], c2[2]) || 1];
          const R = new Float32Array([c0[0] / s[0], c0[1] / s[0], c0[2] / s[0], c1[0] / s[1], c1[1] / s[1], c1[2] / s[1], c2[0] / s[2], c2[1] / s[2], c2[2] / s[2]]);
          // R stored row-major: R[row*3+col]; column c = [R[c], R[3+c], R[6+c]]
          bind.push({ t: [m[12], m[13], m[14]], R, s });
          world.push(new Float32Array(16));
          worldTmp.push(new Float32Array(16));
          invRest.push(new Float32Array(16));
        }
        // rest world & inverse bind
        for (let i = 0; i < n; i++) {
          const p = parent[i];
          if (p < 0) world[i].set(restLocal.subarray(i * 16, i * 16 + 16));
          else m4mul(world[p], restLocal.subarray(i * 16, i * 16 + 16), world[i]);
        }
        for (let i = 0; i < n; i++) invRest[i].set(m4invert(world[i]));
        const nodeByBone = new Int32Array(n).fill(-1);
        let nodes = null;
        if (this.motion) {
          nodes = this.motion.nodes || [];
          nodes.forEach((nd, k) => { if (nd.bone >= 0 && nd.bone < n) nodeByBone[nd.bone] = k; });
        }
        this.skeletonData = { n, parent, restLocal, bind, invRest, world, nodeByBone, nodes, skin: [] };
        this.skeletonData.skin = [];
        for (let i = 0; i < n; i++) this.skeletonData.skin.push(new Float32Array(16));
        this.skeletonData.local = new Float32Array(16);
      }
      this.model = { bounds: this.bounds, radius: this.radius };
      this.makeGrid();
      this.setFrame(this.motion ? 0 : null);
    }

    makeGrid() {
      const gl = this.gl;
      const b = this.bounds;
      const span = Math.max(Math.abs(b.min[0]), Math.abs(b.max[0]), Math.abs(b.min[2]), Math.abs(b.max[2]), 12) * 1.8;
      const step = span > 180 ? 20 : span > 90 ? 10 : span > 40 ? 5 : 2;
      const N = Math.ceil(span / step);
      const pts = [];
      for (let i = -N; i <= N; i++) {
        const v = i * step;
        pts.push(-N * step, 0, v, N * step, 0, v);
        pts.push(v, 0, -N * step, v, 0, N * step);
      }
      if (this.grid) gl.deleteBuffer(this.grid.buf);
      this.grid = { buf: gl.createBuffer(), n: pts.length / 3 };
      gl.bindBuffer(gl.ARRAY_BUFFER, this.grid.buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW);
    }

    // ----- pose
    setFrame(frame) {
      const gl = this.gl;
      const sk = this.skeletonData;
      if (!sk) { this.objects.forEach(o => { o.useDyn = false; }); return; }
      const n = sk.n, world = sk.world, skin = sk.skin, loc = sk.local;
      const restLocal = sk.restLocal;
      for (let i = 0; i < n; i++) {
        const ni = frame == null ? -1 : sk.nodeByBone[i];
        if (ni >= 0) {
          const nd = sk.nodes[ni];
          const f = nd.count <= 1 ? 0 : Math.min(frame | 0, nd.count - 1);
          const o = nd._base + f * 10;
          const v = this._motionF32;
          const bd = sk.bind[i];
          let R = bd.R, s = bd.s, tx = bd.t[0], ty = bd.t[1], tz = bd.t[2];
          if (!nd.keepT) { tx = v[o]; ty = v[o + 1]; tz = v[o + 2]; }
          if (!nd.keepR) R = quatToMat3([v[o + 3], v[o + 4], v[o + 5], v[o + 6]]);
          if (!nd.keepS) { s = [v[o + 7], v[o + 8], v[o + 9]]; }
          loc[0] = R[0] * s[0]; loc[1] = R[3] * s[0]; loc[2] = R[6] * s[0]; loc[3] = 0;
          loc[4] = R[1] * s[1]; loc[5] = R[4] * s[1]; loc[6] = R[7] * s[1]; loc[7] = 0;
          loc[8] = R[2] * s[2]; loc[9] = R[5] * s[2]; loc[10] = R[8] * s[2]; loc[11] = 0;
          loc[12] = tx; loc[13] = ty; loc[14] = tz; loc[15] = 1;
          const p = sk.parent[i];
          if (p < 0) world[i].set(loc); else m4mul(world[p], loc, world[i]);
        } else {
          const p = sk.parent[i];
          const rl = restLocal.subarray(i * 16, i * 16 + 16);
          if (p < 0) world[i].set(rl); else m4mul(world[p], rl, world[i]);
        }
      }
      for (let i = 0; i < n; i++) m4mul(world[i], sk.invRest[i], skin[i]);

      // skin meshes
      for (const o of this.objects) {
        if (!o.skinB) { o.useDyn = false; continue; }
        o.useDyn = true;
        const pos0 = new Float32Array(this._bin, o.meta.pos, o.vcount * 3);
        const nml0 = new Float32Array(this._bin, o.meta.nml, o.vcount * 3);
        const bIdx = o.skinIdx, wts = o.skinWt;
        const dp = o.dynPosData, dn = o.dynNmlData;
        const nv = o.vcount;
        for (let vi = 0; vi < nv; vi++) {
          const x = pos0[vi * 3], y = pos0[vi * 3 + 1], z = pos0[vi * 3 + 2];
          const nx = nml0[vi * 3], ny = nml0[vi * 3 + 1], nz = nml0[vi * 3 + 2];
          if (wts[vi * 4] + wts[vi * 4 + 1] + wts[vi * 4 + 2] + wts[vi * 4 + 3] === 0) {
            dp[vi * 3] = x; dp[vi * 3 + 1] = y; dp[vi * 3 + 2] = z;
            dn[vi * 3] = nx; dn[vi * 3 + 1] = ny; dn[vi * 3 + 2] = nz;
            continue;
          }
          let px = 0, py = 0, pz = 0, qx = 0, qy = 0, qz = 0;
          for (let k = 0; k < 4; k++) {
            const w = wts[vi * 4 + k];
            if (w === 0) continue;
            const S = skin[bIdx[vi * 4 + k]];
            px += w * (S[0] * x + S[4] * y + S[8] * z + S[12]);
            py += w * (S[1] * x + S[5] * y + S[9] * z + S[13]);
            pz += w * (S[2] * x + S[6] * y + S[10] * z + S[14]);
            qx += w * (S[0] * nx + S[4] * ny + S[8] * nz);
            qy += w * (S[1] * nx + S[5] * ny + S[9] * nz);
            qz += w * (S[2] * nx + S[6] * ny + S[10] * nz);
          }
          dp[vi * 3] = px; dp[vi * 3 + 1] = py; dp[vi * 3 + 2] = pz;
          dn[vi * 3] = qx; dn[vi * 3 + 1] = qy; dn[vi * 3 + 2] = qz;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, o.dynPos); gl.bufferData(gl.ARRAY_BUFFER, dp, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, o.dynNml); gl.bufferData(gl.ARRAY_BUFFER, dn, gl.DYNAMIC_DRAW);
      }
    }

    // ----- camera helpers
    frameAll() {
      const b = this.bounds;
      const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2, cz = (b.min[2] + b.max[2]) / 2;
      this.orbit.target = [cx, cy, cz];
      this.orbit.dist = this.radius * 2.6;
      this.orbit.yaw = 0.72; this.orbit.pitch = 0.32;
    }
    setView(yaw, pitch, distMul) {
      this.orbit.yaw = yaw; this.orbit.pitch = pitch;
      if (distMul) this.orbit.dist = this.radius * distMul;
    }
    orbitEye() {
      const o = this.orbit;
      const cp = Math.cos(o.pitch), sp = Math.sin(o.pitch);
      return [o.target[0] + o.dist * cp * Math.sin(o.yaw), o.target[1] + o.dist * sp, o.target[2] + o.dist * cp * Math.cos(o.yaw)];
    }

    // ----- rendering
    draw() {
      const gl = this.gl;
      this.resize();
      const W = this.canvas.width, H = this.canvas.height;
      gl.viewport(0, 0, W, H);
      gl.clearColor(this.bg[0], this.bg[1], this.bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);

      let VP;
      if (this.explicitCam) {
        const c = this.explicitCam;
        const up = c.up || [0, 1, 0];
        VP = m4mul(m4perspective(c.fov, W / H, Math.max(0.05, c.near || 0.5), c.far || 4000), m4lookAt(c.eye, c.target, up));
      } else {
        const eye = this.orbitEye();
        const aspect = W / H;
        const fov = 34;
        VP = m4mul(m4perspective(fov, aspect, Math.max(0.05, this.orbit.dist * 0.02), this.orbit.dist * 30 + 500), m4lookAt(eye, this.orbit.target, [0, 1, 0]));
      }

      // grid
      if (this.grid) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.grid.buf);
        gl.enableVertexAttribArray(this.line.loc.aPos);
        gl.vertexAttribPointer(this.line.loc.aPos, 3, gl.FLOAT, false, 0, 0);
        gl.useProgram(this.line.p);
        gl.uniformMatrix4fv(uloc(gl, this.line, 'uVP'), false, VP);
        gl.uniform4f(uloc(gl, this.line, 'uColor'), 0.16, 0.21, 0.32, 0.9);
        gl.drawArrays(gl.LINES, 0, this.grid.n);
      }

      // meshes
      const mp = this.mesh;
      gl.useProgram(mp.p);
      gl.uniformMatrix4fv(uloc(gl, mp, 'uVP'), false, VP);
      gl.uniform1f(uloc(gl, mp, 'uFlat'), this.unlit ? 1 : 0);
      gl.uniform1f(uloc(gl, mp, 'uAlphaTest'), this.alphaTest || 0);
      const defTex = this.meta ? (this.meta.defaultTexture || '') : '';
      for (const o of this.objects) {
        if (o.hidden) continue;
        gl.uniform1f(uloc(gl, mp, 'uFlat'), this.unlit || o.flat ? 1 : 0);
        const posB = o.useDyn ? o.dynPos : o.pos0;
        const nmlB = o.useDyn ? o.dynNml : o.nml0;
        gl.bindBuffer(gl.ARRAY_BUFFER, posB);
        gl.enableVertexAttribArray(mp.loc.aPos); gl.vertexAttribPointer(mp.loc.aPos, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, nmlB);
        gl.enableVertexAttribArray(mp.loc.aNml); gl.vertexAttribPointer(mp.loc.aNml, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, o.uv);
        gl.enableVertexAttribArray(mp.loc.aUv); gl.vertexAttribPointer(mp.loc.aUv, 2, gl.FLOAT, false, 0, 0);
        const tkey = this.textures[o.tex] && this.textures[o.tex].loaded ? o.tex : (defTex && this.textures[defTex] && this.textures[defTex].loaded ? defTex : '');
        if (tkey && !o.plain) {
          const t = this.textures[tkey];
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex);
          gl.uniform1i(uloc(gl, mp, 'uTex'), 0);
          gl.uniform1f(uloc(gl, mp, 'uUseTex'), 1);
        } else {
          gl.uniform1f(uloc(gl, mp, 'uUseTex'), 0);
        }
        const col = tkey && !o.plain ? [1, 1, 1] : o.col;
        gl.uniform3f(uloc(gl, mp, 'uColor'), col[0], col[1], col[2]);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, o.idx);
        gl.drawElements(gl.TRIANGLES, o.icount, o.indexType, 0);
      }

      // overlays (lines / points): depth test disabled so they stay readable
      if ((this.overlays && this.overlays.length) || (this.skeleton && this.skeletonData)) {
        gl.useProgram(this.line.p);
        gl.uniformMatrix4fv(uloc(gl, this.line, 'uVP'), false, VP);
        gl.disable(gl.DEPTH_TEST);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
        gl.enableVertexAttribArray(this.line.loc.aPos);
        gl.vertexAttribPointer(this.line.loc.aPos, 3, gl.FLOAT, false, 0, 0);
        if (this.skeleton && this.skeletonData) {
          const sk = this.skeletonData, pts = [];
          for (let i = 0; i < sk.n; i++) {
            const p = sk.parent[i];
            if (p < 0 || this.meta.bones[i].hidden) continue;
            const a = sk.world[i], b = sk.world[p];
            pts.push(a[12], a[13], a[14], b[12], b[13], b[14]);
          }
          if (pts.length) {
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.DYNAMIC_DRAW);
            gl.uniform4f(uloc(gl, this.line, 'uColor'), 0.25, 0.95, 0.95, 1);
            gl.drawArrays(gl.LINES, 0, pts.length / 3);
          }
        }
        for (const ov of this.overlays || []) {
          if (!ov.pts || !ov.pts.length) continue;
          gl.bufferData(gl.ARRAY_BUFFER, ov.pts, gl.DYNAMIC_DRAW);
          const c = ov.color || [1, 1, 1, 1];
          gl.uniform4f(uloc(gl, this.line, 'uColor'), c[0], c[1], c[2], c[3] == null ? 1 : c[3]);
          if (ov.size) gl.lineWidth(ov.size);
          gl.drawArrays(ov.mode === 'strip' ? gl.LINE_STRIP : ov.mode === 'points' ? gl.POINTS : gl.LINES, 0, ov.pts.length / 3);
          if (ov.size) gl.lineWidth(1);
        }
        gl.enable(gl.DEPTH_TEST);
      }
      gl.flush();
    }

    dispose() {
      clearInterval(this._timer);
      this._disposed = true;
      const gl = this.gl;
      try {
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch (_) {}
    }
  }

  // ------------------------------------------------------------------ placeholder unit (blocky mech silhouette, ~18 units tall)
  function buildPlaceholderPack() {
    const boxes = [
      // [cx, cy, cz, sx, sy, sz, shade]
      [0, 15.6, 0.2, 2.2, 2.2, 2.4],       // head
      [0, 11.8, 0, 4.6, 5.4, 3.0],         // torso
      [0, 8.6, 0, 3.4, 1.4, 2.6],          // waist
      [0, 4.6, 0, 2.4, 6.6, 2.8],          // legs (combined)
      [-4.0, 12.6, 0, 1.8, 4.6, 2.2],      // shoulder/arm L
      [4.0, 12.6, 0, 1.8, 4.6, 2.2],       // shoulder/arm R
      [-4.2, 7.8, 0.2, 1.9, 5.2, 2.0],     // forearm / shield L
      [4.2, 7.8, 0.2, 1.9, 5.2, 2.0],      // forearm R
    ];
    const positions = [], normals = [], uvs = [], indices = [];
    let base = 0;
    const faces = [
      { n: [1, 0, 0], v: [[.5, -.5, -.5], [.5, .5, -.5], [.5, .5, .5], [.5, -.5, .5]] },
      { n: [-1, 0, 0], v: [[-.5, -.5, .5], [-.5, .5, .5], [-.5, .5, -.5], [-.5, -.5, -.5]] },
      { n: [0, 1, 0], v: [[-.5, .5, -.5], [-.5, .5, .5], [.5, .5, .5], [.5, .5, -.5]] },
      { n: [0, -1, 0], v: [[-.5, -.5, .5], [-.5, -.5, -.5], [.5, -.5, -.5], [.5, -.5, .5]] },
      { n: [0, 0, 1], v: [[-.5, -.5, .5], [.5, -.5, .5], [.5, .5, .5], [-.5, .5, .5]] },
      { n: [0, 0, -1], v: [[.5, -.5, -.5], [-.5, -.5, -.5], [-.5, .5, -.5], [.5, .5, -.5]] },
    ];
    for (const [cx, cy, cz, sx, sy, sz] of boxes) {
      for (const f of faces) {
        for (const v of f.v) {
          positions.push(cx + v[0] * sx, cy + v[1] * sy, cz + v[2] * sz);
          normals.push(f.n[0], f.n[1], f.n[2]);
          uvs.push(0, 0);
        }
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        base += 4;
      }
    }
    const buf = new ArrayBuffer(positions.length * 4 + normals.length * 4 + uvs.length * 4 + indices.length * 4);
    let off = 0;
    let oPos = off; new Float32Array(buf, off, positions.length).set(positions); off += positions.length * 4;
    let oNml = off; new Float32Array(buf, off, normals.length).set(normals); off += normals.length * 4;
    let oUv = off; new Float32Array(buf, off, uvs.length).set(uvs); off += uvs.length * 4;
    let oIdx = off; new Uint32Array(buf, off, indices.length).set(indices); off += indices.length * 4;
    let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], positions[i + k]); mx[k] = Math.max(mx[k], positions[i + k]); }
    return {
      meta: {
        v: 1, type: 'model', name: 'placeholder', bounds: { min: mn, max: mx },
        objects: [{ name: 'unit', material: '', tex: '', vcount: positions.length / 3, icount: indices.length, pos: oPos, nml: oNml, uv: oUv, idx: oIdx, skinIdx: -1, skinW: -1, skinned: false }],
        bones: [], rest: -1, textures: [], defaultTexture: '', stats: { verts: positions.length / 3, tris: indices.length / 3 },
      },
      bin: buf,
    };
  }

  // ------------------------------------------------------------------ shared line helpers for overlays
  function lineSeg(points, color) { return { pts: points instanceof Float32Array ? points : new Float32Array(points), color, mode: 'lines' }; }
  function lineStrip(points, color) { return { pts: points instanceof Float32Array ? points : new Float32Array(points), color, mode: 'strip' }; }
  function crossPoints(pos, size, color) {
    const [x, y, z] = pos, s = size;
    return lineSeg([
      x - s, y, z, x + s, y, z, x, y - s, z, x, y + s, z, x, y, z - s, x, y, z + s,
    ], color);
  }
  function frustumLines(cam, aspect, dist) {
    // draw a small pyramid in front of the camera + look direction line
    const eye = cam.eye, tgt = cam.target;
    let fx = tgt[0] - eye[0], fy = tgt[1] - eye[1], fz = tgt[2] - eye[2];
    let l = Math.hypot(fx, fy, fz) || 1; fx /= l; fy /= l; fz /= l;
    const up = cam.up || [0, 1, 0];
    let rx = fy * up[2] - fz * up[1], ry = fz * up[0] - fx * up[2], rz = fx * up[1] - fy * up[0];
    l = Math.hypot(rx, ry, rz) || 1; rx /= l; ry /= l; rz /= l;
    const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
    const fov = (cam.fov || 45) * Math.PI / 180;
    const d = dist || 4;
    const hh = Math.tan(fov / 2) * d, hw = hh * (aspect || 16 / 9);
    const c = [eye[0] + fx * d, eye[1] + fy * d, eye[2] + fz * d];
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([ax, ay]) => [
      c[0] + rx * hw * ax + ux * hh * ay, c[1] + ry * hw * ax + uy * hh * ay, c[2] + rz * hw * ax + uz * hh * ay,
    ]);
    const pts = [eye[0], eye[1], eye[2], c[0], c[1], c[2]];
    for (const k of corners) pts.push(eye[0], eye[1], eye[2], k[0], k[1], k[2]);
    for (let i = 0; i < 4; i++) { const a = corners[i], b = corners[(i + 1) % 4]; pts.push(a[0], a[1], a[2], b[0], b[1], b[2]); }
    // camera "up" tick
    pts.push(c[0], c[1], c[2], c[0] + ux * d * 0.28, c[1] + uy * d * 0.28, c[2] + uz * d * 0.28);
    return lineSeg(pts, cam.color || [1.0, 0.72, 0.2, 1]);
  }

  window.EXViewer = {
    Viewer, parsePack, buildPlaceholderPack,
    m4: { id: m4id, mul: m4mul, perspective: m4perspective, lookAt: m4lookAt, invert: m4invert },
    lines: { seg: lineSeg, strip: lineStrip, cross: crossPoints, frustum: frustumLines },
  };
})();
