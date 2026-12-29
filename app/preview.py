#!/usr/bin/env python3
"""EXVS2MODTOOLS preview backend.

Builds compact binary packs for the in-browser 3D viewer (WebGL):
  * model packs   : SSBH meshes (positions / normals / uv / indices / skin weights) + skeleton
  * motion packs  : model pack + nuanmb animation tracks (baked keys per bone)
  * camera paths  : game camera clips evaluated per frame (ported from the EXVS Mod Project
                    reference evaluator, see .cursor/skills/mod-trajectory-preview)
  * texture PNGs  : nutexb decoded through the bundled fhm2d_tool.exe (cached)
  * effect info   : model dirs + textures available in an effect pack

Pure standard library. All caches live in <workspace>/EXVSMOD/tmp/preview/.
"""
import array
import hashlib
import json
import math
import os
import re
import struct
import subprocess
import time

import camera as camera_mod
import material as matl

PACK_VERSION = 7
BIN_MAGIC = b"XVPV"
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

_TOOLS_DIR = None
_LOG_FN = None


def init(tools_dir, log_fn=None):
    global _TOOLS_DIR, _LOG_FN
    _TOOLS_DIR = tools_dir
    _LOG_FN = log_fn


def _log(msg):
    if _LOG_FN:
        try:
            _LOG_FN(msg)
        except Exception:
            pass


def _tool(name):
    return os.path.join(_TOOLS_DIR, name)


def _run(args, timeout=300):
    try:
        p = subprocess.run(args, capture_output=True, timeout=timeout, creationflags=CREATE_NO_WINDOW)
        return p.returncode, (p.stdout or b"").decode("utf-8", "replace"), (p.stderr or b"").decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        return -9, "", "命令执行超时 (%ds)" % timeout
    except Exception as e:
        return -1, "", "无法启动命令: %r" % (e,)


def _sha1(text):
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


def _stat_key(path):
    try:
        st = os.stat(path)
        return "%s|%d|%d" % (path, st.st_mtime_ns, st.st_size)
    except Exception:
        return "%s|missing" % path


def _mkdir(p):
    os.makedirs(p, exist_ok=True)


def _safe_join(base, rel):
    base_real = os.path.realpath(base)
    rel = (rel or "").replace("\\", "/").lstrip("/")
    p = os.path.realpath(os.path.join(base_real, rel)) if rel else base_real
    if not (p == base_real or p.startswith(base_real + os.sep)):
        raise RuntimeError("路径超出资源包范围: %s" % rel)
    return p


# ------------------------------------------------------------------ inspect cache

def _inspect(path, raw, cache_dir):
    if not os.path.isfile(path):
        raise RuntimeError("文件不存在: %s" % os.path.basename(path))
    key = _sha1(_stat_key(path) + "|" + ("raw" if raw else "sum"))
    cp = os.path.join(cache_dir, "inspect-%s.json" % key) if cache_dir else None
    if cp and os.path.isfile(cp):
        try:
            with open(cp, "r", encoding="utf-8") as f:
                return json.load(f).get("data") or {}
        except Exception:
            pass
    args = [_tool("exvs2-json.exe"), "inspect", path]
    if raw:
        args.append("--raw-fields")
    rc, out, err = _run(args, timeout=300)
    if rc != 0 or not out.strip():
        raise RuntimeError("exvs2-json 解析 %s 失败: %s" % (os.path.basename(path), (err or out).strip()[-400:]))
    try:
        doc = json.loads(out)
    except Exception as e:
        raise RuntimeError("exvs2-json 输出无法解析 (%s): %r" % (os.path.basename(path), e))
    if cp:
        _mkdir(cache_dir)
        tmp = "%s.%d.tmp" % (cp, os.getpid())
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"data": doc.get("data") or {}}, f, ensure_ascii=False)
        os.replace(tmp, cp)
    return doc.get("data") or {}


# ------------------------------------------------------------------ binary buffer

class _Buf:
    def __init__(self):
        self.b = bytearray()

    def align(self, n=4):
        while len(self.b) % n:
            self.b.append(0)

    def _put(self, typecode, seq, align=4):
        self.align(align)
        off = len(self.b)
        a = array.array(typecode, seq)
        if a.itemsize != array.array(typecode, [0]).itemsize:  # pragma: no cover
            raise RuntimeError("unexpected array item size")
        self.b += a.tobytes()
        return off

    def f32(self, seq):
        return self._put("f", seq)

    def u32(self, seq):
        return self._put("I", seq)

    def u16(self, seq):
        return self._put("H", seq, 2)


def _serialize(meta, buf):
    buf.align(4)
    jb = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return BIN_MAGIC + struct.pack("<I", len(jb)) + jb + struct.pack("<I", len(buf.b)) + bytes(buf.b)


# ------------------------------------------------------------------ pack inventory

def textures_list(pack_dir):
    out = []
    for r, _dirs, files in os.walk(pack_dir):
        for f in files:
            if f.lower().endswith(".nutexb"):
                rel = os.path.relpath(os.path.join(r, f), pack_dir).replace("\\", "/")
                out.append(rel)
    out.sort(key=_tex_rank)
    return out


def _tex_rank(rel):
    b = os.path.basename(rel).lower()
    if "pbr1_basecolor" in b:
        k = 0
    elif "basecolor" in b:
        k = 1
    elif b.endswith("_d.nutexb") or "_diffuse" in b:
        k = 2
    elif "albedo" in b:
        k = 3
    elif "pbr" in b:
        k = 6
    elif b.endswith("_e.nutexb") or "emissive" in b:
        k = 7
    elif "normal" in b or b.endswith("_n.nutexb") or "_nrm" in b:
        k = 8
    else:
        k = 5
    return (k, len(b), b)


def default_texture(textures):
    for t in textures:
        if _tex_rank(t)[0] <= 3:
            return t
    return ""


def _tex_for_material(label, textures):
    lab = (label or "").strip().lower()
    if lab.endswith("mtl"):
        lab = lab[:-3]
    if not lab:
        return ""
    stem = lab.split("_")[-1]
    if not stem or len(stem) < 2:
        return ""
    for cand in (stem + "_basecolor", stem + "_d.nutexb", stem):
        for t in textures:
            b = os.path.basename(t).lower()
            if cand in b and "normal" not in b and "_n.nutexb" not in b:
                return t
    return ""


def model_dirs(pack_dir):
    """All folders in the pack that contain a .numdlb (model definition)."""
    out = []
    for r, _dirs, files in os.walk(pack_dir):
        dl = sorted(f for f in files if f.lower().endswith(".numdlb"))
        if not dl:
            continue
        rel = os.path.relpath(r, pack_dir).replace("\\", "/")
        if rel == ".":
            rel = ""
        name = os.path.basename(r)
        dl.sort(key=lambda f: (0 if os.path.splitext(f)[0].lower() == name.lower() else 1, f.lower()))
        meshes = [f for f in files if f.lower().endswith(".numshb")]
        skels = [f for f in files if f.lower().endswith(".nusktb")]
        out.append({
            "dir": rel,
            "name": name,
            "numdlb": dl[0],
            "hasMesh": bool(meshes),
            "hasSkel": bool(skels),
            "size": sum(os.path.getsize(os.path.join(r, f)) for f in dl + meshes + skels),
        })

    def key(d):
        n = d["name"].lower()
        if "body_normal" in n:
            g = 0
        elif "body" in n:
            g = 1
        else:
            g = 2
        return (g, d["dir"].lower())

    out.sort(key=key)
    return out


def effect_info(pack_dir):
    tex = textures_list(pack_dir)
    return {"models": model_dirs(pack_dir), "textures": [{"file": t, "name": os.path.basename(t), "size": os.path.getsize(os.path.join(pack_dir, t))} for t in tex],
            "defaultTexture": default_texture(tex)}


# ------------------------------------------------------------------ texture decoding

import threading
_texture_locks = [threading.Lock() for _ in range(32)]


def decode_texture_png(pack_dir, rel, cache_dir):
    # A thumbnail and the model viewer may request the same cache entry together.
    with _texture_locks[hash(os.path.normcase(_safe_join(pack_dir, rel))) % len(_texture_locks)]:
        return _decode_texture_png(pack_dir, rel, cache_dir)


def _decode_texture_png(pack_dir, rel, cache_dir):
    abs_path = _safe_join(pack_dir, rel)
    if not abs_path.lower().endswith(".nutexb"):
        raise RuntimeError("不是 .nutexb 贴图: %s" % rel)
    if not os.path.isfile(abs_path):
        raise RuntimeError("贴图文件不存在: %s" % rel)
    key = _sha1(_stat_key(abs_path) + "|png1")
    dst = os.path.join(cache_dir, "tex-%s.png" % key)
    if os.path.isfile(dst):
        with open(dst, "rb") as f:
            return f.read()
    _mkdir(cache_dir)
    tmpdir = os.path.join(cache_dir, "texwork-%s" % key[:10])
    _mkdir(tmpdir)
    rc, out, err = _run([_tool("fhm2d_tool.exe"), "texture-png", abs_path, "--output", tmpdir], timeout=180)
    stem = os.path.splitext(os.path.basename(abs_path))[0]
    made = os.path.join(tmpdir, stem + ".png")
    if not os.path.isfile(made):
        cands = [f for f in os.listdir(tmpdir) if f.lower().endswith(".png")]
        made = os.path.join(tmpdir, cands[0]) if cands else None
    if not made or not os.path.isfile(made):
        raise RuntimeError("贴图解码失败: %s\n%s" % (rel, (err or out).strip()[-300:]))
    with open(made, "rb") as f:
        data = f.read()
    tmp = dst + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, dst)
    try:
        os.remove(made)
        os.rmdir(tmpdir)
    except Exception:
        pass
    return data


# ------------------------------------------------------------------ model pack

def _pick_named(files, wanted, ext, prefer_tokens):
    wanted = os.path.basename((wanted or "").replace("\\", "/"))
    if wanted and wanted.lower().endswith(ext) and wanted in files:
        return wanted
    cands = [f for f in files if f.lower().endswith(ext)]
    if not cands:
        return None
    for tok in prefer_tokens:
        for c in cands:
            if tok in c.lower():
                return c
    return sorted(cands)[0]


def _build_model_arrays(pack_dir, model_dir, cache_dir):
    folder = _safe_join(pack_dir, model_dir) if model_dir else None
    if not folder or not os.path.isdir(folder):
        raise RuntimeError("模型目录不存在: %s" % (model_dir or "(空)"))
    files = sorted(os.listdir(folder))
    name = os.path.basename(folder.rstrip("\\/"))
    numdlbs = [f for f in files if f.lower().endswith(".numdlb")]
    if not numdlbs:
        raise RuntimeError("该文件夹里没有 .numdlb 模型定义文件")
    numdlb = next((f for f in numdlbs if f.lower().startswith(name.lower())), numdlbs[0])
    dlb = _inspect(os.path.join(folder, numdlb), False, cache_dir)

    mesh_name = _pick_named(files, dlb.get("mesh_file_name"), ".numshb", ("__maya__",))
    if not mesh_name:
        raise RuntimeError("模型文件夹里没有 .numshb 网格文件")
    skel_name = _pick_named(files, dlb.get("skeleton_file_name"), ".nusktb", ("__maya__",))
    shb = _inspect(os.path.join(folder, mesh_name), True, cache_dir)
    skel = _inspect(os.path.join(folder, skel_name), False, cache_dir) if skel_name else {}

    bones = skel.get("bones") or []
    bone_index = {b.get("name"): i for i, b in enumerate(bones)}
    meta_bones = []
    rest_vals = []
    for b in bones:
        meta_bones.append({"name": b.get("name"), "parent": b.get("parent_index")})
        t = b.get("transform") or [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
        # inspect transform is row-major with translation in the last row; row-major flattening
        # equals the column-major storage of the equivalent column-vector matrix.
        for row in t:
            rest_vals.extend(float(v) for v in row)

    textures = textures_list(pack_dir)
    default_tex = default_texture(textures)

    profiles = {}
    tex_names = {os.path.splitext(os.path.basename(t))[0].lower(): t for t in textures}
    for filename in files:
        if not filename.lower().endswith('.numatb'):
            continue
        profile = 'nust' if '__nust__' in filename.lower() else 'maya'
        try:
            with open(os.path.join(folder,filename),'rb') as stream:
                groups = matl.inspect(stream.read())[0]['groups']
            for g in groups:
                for field in g['fields']:
                    if field['id'] in (30,361) and field.get('text'):
                        base = os.path.basename(field['text'].replace(chr(92),'/')).lower()
                        if base.removesuffix('.nutexb') in tex_names:
                            profiles.setdefault(g['name'],{})[profile] = tex_names[base.removesuffix('.nutexb')]
        except (ValueError, OSError, struct.error):
            continue
    label_map = {}
    for e in dlb.get("entries") or []:
        label_map[(e.get("mesh_object_name"), e.get("mesh_object_subindex", 0))] = e.get("material_label") or ""

    buf = _Buf()
    meta_objects = []
    bmin = [float("inf")] * 3
    bmax = [float("-inf")] * 3
    total_verts = 0
    total_tris = 0
    skinned_verts = 0
    for oi, o in enumerate(shb.get("objects") or []):
        pos_a = (o.get("positions") or [{}])[0].get("data") or {}
        pos = pos_a.get("Vector3") or (next(iter(pos_a.values())) if pos_a else [])
        if not pos:
            continue
        nv = len(pos)
        flat_pos = [0.0] * (nv * 3)
        for i, p in enumerate(pos):
            flat_pos[i * 3] = float(p[0]); flat_pos[i * 3 + 1] = float(p[1]); flat_pos[i * 3 + 2] = float(p[2])
            if p[0] < bmin[0]: bmin[0] = p[0]
            if p[1] < bmin[1]: bmin[1] = p[1]
            if p[2] < bmin[2]: bmin[2] = p[2]
            if p[0] > bmax[0]: bmax[0] = p[0]
            if p[1] > bmax[1]: bmax[1] = p[1]
            if p[2] > bmax[2]: bmax[2] = p[2]

        nml = []
        nml_sets = o.get("normals") or []
        if nml_sets:
            nd = nml_sets[0].get("data") or {}
            nml = nd.get("Vector3") or (next(iter(nd.values())) if nd else [])
        if len(nml) != nv:
            nml = [[0.0, 1.0, 0.0]] * nv
        flat_nml = [float(c) for v in nml for c in (v[0], v[1], v[2])]

        uv = []
        uv_sets = o.get("texture_coordinates") or []
        if uv_sets:
            ud = uv_sets[0].get("data") or {}
            uv = ud.get("Vector2") or []
        if len(uv) != nv:
            uv = [[0.0, 0.0]] * nv
        # v coordinate: SSBH / D3D convention (v down) – keep as authored, WebGL shader flips
        flat_uv = [float(c) for v in uv for c in (v[0], v[1])]

        idx = o.get("vertex_indices") or []
        idx = [int(i) for i in idx if 0 <= int(i) < nv]
        if len(idx) % 3:
            idx = idx[: len(idx) - (len(idx) % 3)]

        # skin
        infl = {}
        for bi in o.get("bone_influences") or []:
            bn = bi.get("bone_name")
            bidx = bone_index.get(bn)
            if bidx is None:
                continue
            for vw in bi.get("vertex_weights") or []:
                w = vw.get("vertex_weight") or 0.0
                if w <= 0.0:
                    continue
                vi = vw.get("vertex_index")
                if vi is None or vi < 0 or vi >= nv:
                    continue
                d = infl.get(vi)
                if d is None:
                    d = infl[vi] = {}
                d[bidx] = d.get(bidx, 0.0) + float(w)
        skinned = bool(infl)

        off_pos = buf.f32(flat_pos)
        off_nml = buf.f32(flat_nml)
        off_uv = buf.f32(flat_uv)
        off_idx = buf.u32(idx)
        off_skin_i = off_skin_w = -1
        if skinned:
            si = [0] * (nv * 4)
            sw = [0.0] * (nv * 4)
            for vi in range(nv):
                d = infl.get(vi)
                if not d:
                    continue
                items = sorted(d.items(), key=lambda kv: -kv[1])[:4]
                tot = sum(w for _, w in items)
                if tot <= 0:
                    continue
                for k, (bidx, w) in enumerate(items):
                    si[vi * 4 + k] = bidx
                    sw[vi * 4 + k] = w / tot
                skinned_verts += 1
            off_skin_i = buf.u16(si)
            off_skin_w = buf.f32(sw)

        material = label_map.get((o.get("name"), o.get("subindex", 0)), "")
        if not material:
            ents = dlb.get("entries") or []
            if oi < len(ents):
                material = ents[oi].get("material_label") or ""
        tex = _tex_for_material(material, textures) if textures else ""

        meta_objects.append({
            "name": o.get("name") or ("object%d" % oi),
            "material": material,
            "tex": tex,
            "profiles": profiles.get(material,{}),
            "vcount": nv,
            "icount": len(idx),
            "pos": off_pos,
            "nml": off_nml,
            "uv": off_uv,
            "idx": off_idx,
            "skinIdx": off_skin_i,
            "skinW": off_skin_w,
            "skinned": skinned,
            "depthWrite": not bool(o.get("disable_depth_write")),
        })
        total_verts += nv
        total_tris += len(idx) // 3

    if not meta_objects:
        raise RuntimeError("模型里没有可显示的网格对象")

    rest_off = buf.f32(rest_vals) if rest_vals else -1
    meta = {
        "v": PACK_VERSION,
        "type": "model",
        "name": name,
        "dir": (model_dir or "").replace("\\", "/"),
        "modelName": str(dlb.get("model_name") or name).lstrip("\\/"),
        "bounds": {"min": bmin, "max": bmax},
        "objects": meta_objects,
        "bones": meta_bones,
        "rest": rest_off,
        "textures": [{"file": t, "name": os.path.basename(t)} for t in textures],
        "defaultTexture": default_tex,
        "stats": {"verts": total_verts, "tris": total_tris, "bones": len(bones), "skinnedVerts": skinned_verts},
    }
    return meta, buf


def _model_cache_key(pack_dir, model_dir, extra):
    folder = _safe_join(pack_dir, model_dir) if model_dir else ""
    parts = ["v%d" % PACK_VERSION, _stat_key(folder)]
    if folder and os.path.isdir(folder):
        try:
            for f in sorted(os.listdir(folder)):
                if f.lower().endswith((".numdlb", ".numshb", ".nusktb", ".numatb")):
                    parts.append(_stat_key(os.path.join(folder, f)))
        except Exception:
            pass
    parts.append(",".join(textures_list(pack_dir)))
    parts.extend(extra)
    return _sha1("|".join(parts))


def _cached_pack(cache_path, builder):
    if os.path.isfile(cache_path):
        try:
            with open(cache_path, "rb") as f:
                data = f.read()
            if len(data) > 12 and data[:4] == BIN_MAGIC:
                return data
        except Exception:
            pass
    data = builder()
    _mkdir(os.path.dirname(cache_path))
    tmp = "%s.%d.tmp" % (cache_path, os.getpid())
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, cache_path)
    return data


def build_model_pack(pack_dir, model_dir, cache_dir, default_dir=None):
    if not model_dir:
        if default_dir is not None:
            model_dir = default_dir
        else:
            dirs = model_dirs(pack_dir)
            if not dirs:
                raise RuntimeError("资源包里没有模型（.numdlb）")
            model_dir = dirs[0]["dir"]
    key = _model_cache_key(pack_dir, model_dir, [])
    cp = os.path.join(cache_dir, "pack-model-%s.bin" % key)

    def build():
        meta, buf = _build_model_arrays(pack_dir, model_dir, cache_dir)
        return _serialize(meta, buf)

    return _cached_pack(cp, build)


def _parse_motion(motion_path, meta_bones, buf):
    doc = _inspect(motion_path, False, None)
    final = doc.get("final_frame_index")
    try:
        final = float(final) if final is not None else 0.0
    except Exception:
        final = 0.0
    frames = int(math.floor(final)) + 1
    bone_index = {b["name"]: i for i, b in enumerate(meta_bones)}
    nodes = []
    unmatched = []
    for g in doc.get("groups") or []:
        if g.get("group_type") != "Transform":
            continue
        for node in g.get("nodes") or []:
            nm = node.get("name")
            bidx = bone_index.get(nm)
            if bidx is None:
                unmatched.append(nm)
                continue
            for tr in node.get("tracks") or []:
                vals = (tr.get("values") or {}).get("Transform")
                if not vals:
                    continue
                flags = tr.get("transform_flags") or {}
                flat = []
                for v in vals:
                    t = v.get("translation") or [0.0, 0.0, 0.0]
                    q = v.get("rotation") or [0.0, 0.0, 0.0, 1.0]
                    s = v.get("scale") or [1.0, 1.0, 1.0]
                    flat.extend((float(t[0]), float(t[1]), float(t[2]),
                                 float(q[0]), float(q[1]), float(q[2]), float(q[3]),
                                 float(s[0]), float(s[1]), float(s[2])))
                off = buf.f32(flat)
                nodes.append({
                    "bone": bidx,
                    "off": off,
                    "count": len(vals),
                    # SSBH flag naming: "override_X == True" means the track does NOT animate X
                    # (the skeleton's bind value is kept). Same rule as the reference player.
                    "keepT": bool(flags.get("override_translation", False)),
                    "keepR": bool(flags.get("override_rotation", False)),
                    "keepS": bool(flags.get("override_scale", False)),
                })
                break
    return {"name": doc.get("name") or os.path.splitext(os.path.basename(motion_path))[0],
            "finalFrame": final, "frames": frames, "nodes": nodes, "unmatched": unmatched[:24],
            "unmatchedCount": len(unmatched)}


def build_motion_pack(pack_dir, model_dir, motion_path, cache_dir, default_dir=None):
    if not model_dir:
        if default_dir is not None:
            model_dir = default_dir
        else:
            dirs = model_dirs(pack_dir)
            if not dirs:
                raise RuntimeError("该机体的模型包里没有模型（.numdlb），无法预览动作")
            model_dir = dirs[0]["dir"]
    key = _model_cache_key(pack_dir, model_dir, [_stat_key(motion_path)])
    cp = os.path.join(cache_dir, "pack-motion-%s.bin" % key)

    def build():
        meta, buf = _build_model_arrays(pack_dir, model_dir, cache_dir)
        meta["type"] = "motion"
        meta["motion"] = _parse_motion(motion_path, meta["bones"], buf)
        return _serialize(meta, buf)

    return _cached_pack(cp, build)


# ------------------------------------------------------------------ camera trajectory
# Ported from EXVS Mod Project (src/page/TestEditor/components/camera-table/compileCameraClip.ts
# + evalCameraClip.ts) via .cursor/skills/mod-trajectory-preview/scripts/trajlib/camera_clip.py.
# Camera axes: x = unit's right, y = up, z = unit's front. The engine/model axes used by the 3D
# viewer have x flipped (x = unit's left), so results are converted with to_model().

_EASE_REMAP = (0, 0, 1, 2, 6, 7, 8)
_PITCH_CLAMP = 1.48353
_DIST_FLOOR = 1e-4
_DEG2RAD = math.pi / 180.0
_UNIT_POSITION = (0.0, 0.0, 0.0)
_TARGET_POSITION = (0.0, 0.0, 150.0)
_UNIT_RADIUS = 7.0
_HANDOVER_EYE = (50.0, 20.0, 50.0)
_HANDOVER_FOV = 45.0

_H = {f["name"]: f["hash"] for f in camera_mod.FIELDS}
_C_SORT = _H["CAMERA_DATA_NUM"]
_C_OFFSETS = ((_H["REF_OFFSET_START_X"], _H["REF_OFFSET_END_X"]),
              (_H["REF_OFFSET_START_Y"], _H["REF_OFFSET_END_Y"]),
              (_H["REF_OFFSET_START_Z"], _H["REF_OFFSET_END_Z"]))
_CH_PITCH = (_H["INTERPOL_TYPE_X_ROT"], _H["START_X_ROT"], _H["END_X_ROT"], _H["VEL_START_X_ROT"], _H["VEL_END_X_ROT"], True)
_CH_YAW = (_H["INTERPOL_TYPE_Y_ROT"], _H["START_Y_ROT"], _H["END_Y_ROT"], _H["VEL_START_Y_ROT"], _H["VEL_END_Y_ROT"], True)
_CH_DIST = (_H["INTERPOL_TYPE_DIST"], _H["START_DIST"], _H["END_DIST"], _H["VEL_START_DIST"], _H["VEL_END_DIST"], False)
_CH_ROLL = (_H["INTERPOL_TYPE_Z_ROT"], _H["START_Z_ROT"], _H["END_Z_ROT"], _H["VEL_START_Z_ROT"], _H["VEL_END_Z_ROT"], True)
_CH_FOV = (_H["INTERPOL_TYPE_FOV"], _H["START_FOV"], _H["END_FOV"], _H["VEL_START_FOV"], _H["VEL_END_FOV"], False)


class _RowView:
    def __init__(self, tbl):
        self.off = {s["hash"]: s["offset"] for s in tbl["specs"]}

    def float(self, raw, col):
        o = self.off.get(col)
        if o is None:
            return float("nan")
        return struct.unpack_from("<f", raw, o)[0]

    def uint(self, raw, col):
        o = self.off.get(col)
        if o is None:
            return 0
        return struct.unpack_from("<I", raw, o)[0]


def _remap(authored):
    return _EASE_REMAP[authored] if authored < len(_EASE_REMAP) else 0


def _channel(rv, raw, cols):
    mode, c0, c1, c2, c3, degrees = cols
    a0, a1, a2, a3 = (rv.float(raw, c) for c in (c0, c1, c2, c3))

    def conv(value, fallback):
        if not math.isfinite(value):
            return fallback
        return value * _DEG2RAD if degrees else value

    v0 = conv(a0, 0.0)
    v2 = conv(a2, 0.0)
    return {
        "v1_authored": math.isfinite(a1),
        "v0": v0,
        "v1": conv(a1, v0),
        "v2": v2,
        "v3": conv(a3, v2),
        "ease": _remap(rv.uint(raw, mode)),
        "nan_v0": not math.isfinite(a0),
    }


def _offset_axis(rv, raw, sc, ec):
    s = rv.float(raw, sc)
    e = rv.float(raw, ec)
    s = s if math.isfinite(s) else 0.0
    return s, (e if math.isfinite(e) else s)


def _make_shot(rv, raw):
    axes = [_offset_axis(rv, raw, s, e) for s, e in _C_OFFSETS]
    dur = rv.float(raw, _H["FRAME"])
    return {
        "duration": dur if math.isfinite(dur) else 0.0,
        "position_target": rv.uint(raw, _H["REF_TYPE"]),
        "orientation_target": rv.uint(raw, _H["DIR_TYPE"]),
        "frame_mode": rv.uint(raw, _H["PIVOT_MOVE"]),
        "distance_scale": rv.uint(raw, _H["DIST_TYPE"]),
        "offset_start": (axes[0][0], axes[1][0], axes[2][0]),
        "offset_end": (axes[0][1], axes[1][1], axes[2][1]),
        "offset_ease": _remap(rv.uint(raw, _H["INTERPOL_TYPE_REF_OFFSET"])),
        "pitch": _channel(rv, raw, _CH_PITCH),
        "yaw": _channel(rv, raw, _CH_YAW),
        "distance": _channel(rv, raw, _CH_DIST),
        "roll": _channel(rv, raw, _CH_ROLL),
        "field_of_view": _channel(rv, raw, _CH_FOV),
    }


def _bezier_cosine(t, c1, c2):
    s = 1.0 - t
    b = 3 * t * s * s * c1 + 3 * t * t * s * c2 + t * t * t
    return 0.5 - 0.5 * math.cos(math.pi * b)


def _ease_kernel(kind, clock, duration):
    if duration <= 1e-6 or duration - clock <= 1e-6:
        return 0.0 if 3 <= kind <= 5 else 1.0
    t = min(max(clock / duration, 0.0), 1.0)
    if kind == 0:
        return t
    if kind == 1:
        return 1 - math.cos(math.pi / 2 * t)
    if kind == 2:
        return math.sin(math.pi / 2 * t)
    if kind == 3:
        return 1 - t
    if kind == 4:
        return math.cos(math.pi / 2 * t)
    if kind == 5:
        return 1 - math.sin(math.pi / 2 * t)
    if kind == 6:
        return _bezier_cosine(t, 0.0, 1.0)
    if kind == 7:
        return _bezier_cosine(t, 0.0, 0.2)
    if kind == 8:
        return _bezier_cosine(t, 0.8, 1.0)
    raise ValueError("未知缓动类型 %s" % kind)


def _lerp(start, end, kind, clock, duration):
    if abs(end - start) < 1e-6:
        return start
    return start + (end - start) * _ease_kernel(kind, clock, duration)


def _lerp_angle(start, end, kind, clock, duration):
    delta = end - start
    while delta > math.pi:
        delta -= 2 * math.pi
    while delta < -math.pi:
        delta += 2 * math.pi
    if abs(delta) < 1e-6:
        return start
    return start + delta * _ease_kernel(kind, clock, duration)


def _integrate_rate(start, ch, clock, duration):
    if clock <= 0:
        return start
    if abs(ch["v3"] - ch["v2"]) < 1e-6:
        return start + ch["v2"] * clock
    live = start
    steps = max(0, int(math.floor(clock)))
    for i in range(steps):
        live += _lerp(ch["v2"], ch["v3"], ch["ease"], i, duration)
    frac = clock - steps
    if frac > 0:
        live += _lerp(ch["v2"], ch["v3"], ch["ease"], steps, duration) * frac
    return live


def _channel_value(ch, start, clock, duration, angle):
    if not ch["v1_authored"]:
        return _integrate_rate(start, ch, clock, duration)
    if angle:
        return _lerp_angle(start, ch["v1"], ch["ease"], clock, duration)
    return _lerp(start, ch["v1"], ch["ease"], clock, duration)


def _clamp_pitch(v):
    return min(_PITCH_CLAMP, max(-_PITCH_CLAMP, v))


def _framing_distance(fov):
    return (4.0 / 3.0 * _UNIT_RADIUS) / math.tan(fov * _DEG2RAD / 2.0)


def _dist_scale(shot, fov):
    return _framing_distance(fov) if shot["distance_scale"] == 1 else 1.0


def _origin(position_target):
    if position_target == 2:
        return _UNIT_POSITION
    if position_target == 3:
        return _TARGET_POSITION
    return tuple((u + t) * 0.5 for u, t in zip(_UNIT_POSITION, _TARGET_POSITION))


def _check_supported(shot, index):
    if shot["position_target"] not in (1, 2, 3):
        raise ValueError("分镜 %d：注视原点类型 %s 暂不支持" % (index + 1, shot["position_target"]))
    if shot["orientation_target"] not in (1, 2, 3, 4):
        raise ValueError("分镜 %d：朝向类型 %s 暂不支持" % (index + 1, shot["orientation_target"]))
    if shot["frame_mode"] != 0:
        raise ValueError("分镜 %d：基准模式 %s 暂不支持" % (index + 1, shot["frame_mode"]))


def _shot_start(shot, index, live, eye, look_at_start):
    def copied(ch):
        return index == 0 or not ch["nan_v0"]

    start = {
        "pitch": _clamp_pitch(shot["pitch"]["v0"]) if copied(shot["pitch"]) else live["pitch"],
        "yaw": shot["yaw"]["v0"] if copied(shot["yaw"]) else live["yaw"],
        "distance": shot["distance"]["v0"] if copied(shot["distance"]) else live["distance"],
        "roll": shot["roll"]["v0"] if copied(shot["roll"]) else live["roll"],
        "field_of_view": shot["field_of_view"]["v0"] if copied(shot["field_of_view"]) else live["field_of_view"],
    }
    if index == 0 and shot["field_of_view"]["nan_v0"]:
        start["field_of_view"] = _HANDOVER_FOV
    if not (shot["pitch"]["nan_v0"] or shot["yaw"]["nan_v0"] or shot["distance"]["nan_v0"]):
        return start
    source = _HANDOVER_EYE if index == 0 else eye
    v = tuple(a - b for a, b in zip(source, look_at_start))
    if shot["pitch"]["nan_v0"]:
        start["pitch"] = _clamp_pitch(math.atan2(-v[1], math.hypot(v[0], v[2])))
    if shot["yaw"]["nan_v0"]:
        start["yaw"] = math.atan2(v[0], v[2])
    if shot["distance"]["nan_v0"]:
        start["distance"] = math.hypot(*v) / _dist_scale(shot, start["field_of_view"])
    return start


def _shot_pose(shot, start, origin, clock, duration):
    pitch = _clamp_pitch(_channel_value(shot["pitch"], start["pitch"], clock, duration, True))
    yaw = _channel_value(shot["yaw"], start["yaw"], clock, duration, True)
    distance = max(_DIST_FLOOR, _channel_value(shot["distance"], start["distance"], clock, duration, False))
    roll = _channel_value(shot["roll"], start["roll"], clock, duration, True)
    fov = _channel_value(shot["field_of_view"], start["field_of_view"], clock, duration, False)
    offset = tuple(_lerp(s, e, shot["offset_ease"], clock, duration) for s, e in zip(shot["offset_start"], shot["offset_end"]))
    look_at = tuple(o + d for o, d in zip(origin, offset))
    reach = distance * _dist_scale(shot, fov)
    eye = (look_at[0] + reach * math.sin(yaw) * math.cos(pitch),
           look_at[1] - reach * math.sin(pitch),
           look_at[2] + reach * math.cos(yaw) * math.cos(pitch))
    live = {"pitch": pitch, "yaw": yaw, "distance": distance, "roll": roll, "field_of_view": fov}
    return live, look_at, eye


def _evaluate(shots, clock):
    live = {"pitch": 0.0, "yaw": 0.0, "distance": 0.0, "roll": 0.0, "field_of_view": _HANDOVER_FOV}
    look_at = (0.0, 0.0, 0.0)
    eye = _HANDOVER_EYE
    remaining = max(0.0, clock)
    for index, shot in enumerate(shots):
        _check_supported(shot, index)
        origin = _origin(shot["position_target"])
        start = _shot_start(shot, index, live, eye, tuple(o + s for o, s in zip(origin, shot["offset_start"])))
        duration = max(shot["duration"], 0.0)
        span = math.inf if duration == 0 else duration
        at_end = math.isfinite(span) and remaining >= span
        shot_clock = span if at_end else remaining
        live, look_at, eye = _shot_pose(shot, start, origin, shot_clock, duration or 1.0)
        if not at_end:
            return eye, look_at, live["field_of_view"], live["roll"], index, False
        remaining -= span
    return eye, look_at, live["field_of_view"], live["roll"], len(shots) - 1, True


def _to_model(p):
    # camera axes (x = unit's right) -> engine/model axes (x = unit's left)
    return [-float(p[0]), float(p[1]), float(p[2])]


def camera_trajectory(tbl, clip_hash, max_samples=900):
    rv = _RowView(tbl)
    rows = camera_mod.clip_rows(tbl, clip_hash)
    if not rows:
        raise RuntimeError("镜头 0x%08X 在表中没有分镜" % clip_hash)
    shots = [_make_shot(rv, tbl["rows"][row_index]) for _sort, _rid, row_index in rows]
    for i, s in enumerate(shots):
        _check_supported(s, i)
    total = sum(max(s["duration"], 0.0) for s in shots)
    step = 1.0
    if total > max_samples:
        step = float(math.ceil(total / float(max_samples)))
    samples = []
    t = 0.0
    guard = 0
    while guard < 4000:
        guard += 1
        eye, look_at, fov, roll, shot_i, done = _evaluate(shots, t)
        samples.append({
            "t": round(t, 4),
            "eye": [round(v, 4) for v in _to_model(eye)],
            "look": [round(v, 4) for v in _to_model(look_at)],
            "fov": round(float(fov), 4),
            "roll": round(float(roll), 5),
            "shot": shot_i,
            "done": done,
        })
        if t >= total - 1e-9:
            break
        t = min(total, t + step)
    return {
        "clipHash": "0x%08X" % clip_hash,
        "totalFrames": total,
        "step": step,
        "samples": samples,
        "shots": [{"duration": s["duration"], "positionTarget": s["position_target"],
                   "orientationTarget": s["orientation_target"], "distanceScale": s["distance_scale"]} for s in shots],
        "unit": {"position": list(_UNIT_POSITION), "target": list(_TARGET_POSITION), "radius": _UNIT_RADIUS},
    }
