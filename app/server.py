#!/usr/bin/env python3
"""EXVS2MODTOOLS — local web GUI backend for EXVS2 unit modding.

Serves a single-page UI and exposes JSON/file endpoints used by it.
All generated project files are written inside the selected workspace.
"""
import contextlib
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import tempfile
import material
import shell_table
import model_import
import texture_io
import unit_tables
import motion_fbx
import camera as camera_mod
import preview as preview_mod

# 无控制台（--windowed）打包时 stdout/stderr 为 None，补一个空设备避免异常
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

FROZEN = getattr(sys, "frozen", False)
if FROZEN:
    APP_DIR = getattr(sys, "_MEIPASS", os.path.dirname(sys.executable))
else:
    APP_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(APP_DIR, "web")
DATA_DIR = os.path.join(APP_DIR, "data")
TOOLS_DIR = os.path.join(APP_DIR, "tools")
PYLIBS = os.path.join(APP_DIR, "pycparser")
if os.path.isdir(PYLIBS) and PYLIBS not in sys.path:
    sys.path.insert(0, PYLIBS)
if APP_DIR not in sys.path:
    sys.path.insert(0, APP_DIR)

CFG_DIR = os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "EXVSMOD")
CFG_FILE = os.path.join(CFG_DIR, "config.json")

ROUTES = {  # cat -> (route key in units.json, folder name, fhm2d extract type)
    "script": ("msc", "040msc", "msc"),
    "motion": ("motion", "003motion", "motion"),
    "effect": ("effect", "006effect", "effect"),
    "model": ("model", "002chara", "character"),
    "param": ("param", "041cpm", "character_param"),
}
CAT_LABEL = {"script": "机体脚本", "motion": "机体动作", "effect": "特效", "model": "机体模型", "param": "Param 参数"}
ROUTE_LIST = ["040msc", "003motion", "006effect", "002chara", "041cpm"]
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

LOCK = threading.RLock()
UI_LOCK = threading.Lock()
LAST_CONTACT = None
ACTIVE_REQUESTS = 0


def touch_ui(delta=0):
    global LAST_CONTACT, ACTIVE_REQUESTS
    with UI_LOCK:
        ACTIVE_REQUESTS += delta
        LAST_CONTACT = time.monotonic()


def ui_expired():
    with UI_LOCK:
        return (not ACTIVE_REQUESTS and LAST_CONTACT is not None
                and time.monotonic() - LAST_CONTACT > 40)

STATE = {
    "workspace": None,
    "index": None,  # in-memory index dict
    "units": [],
    "units_by_key": {},
    "route_maps": {},
}

# ---------------------------------------------------------------- helpers


def log(msg):
    try:
        with open(os.path.join(CFG_DIR, "app.log"), "a", encoding="utf-8") as f:
            f.write(time.strftime("[%Y-%m-%d %H:%M:%S] ") + str(msg) + "\n")
    except Exception:
        pass


preview_mod.init(TOOLS_DIR, log)


def load_config():
    try:
        with open(CFG_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def save_config(cfg):
    try:
        os.makedirs(CFG_DIR, exist_ok=True)
        with open(CFG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=1)
    except Exception as e:
        log("save_config: %r" % (e,))


def tool(name):
    return os.path.join(TOOLS_DIR, name)


def run_cmd(args, cwd=None, timeout=600, env=None):
    try:
        p = subprocess.run(
            args,
            cwd=cwd,
            env=env,
            capture_output=True,
            timeout=timeout,
            creationflags=CREATE_NO_WINDOW,
        )
        out = (p.stdout or b"").decode("utf-8", "replace")
        err = (p.stderr or b"").decode("utf-8", "replace")
        return p.returncode, out, err
    except subprocess.TimeoutExpired:
        return -9, "", "命令执行超时 (%ds)" % timeout
    except Exception as e:
        return -1, "", "无法启动命令: %r" % (e,)


def human_err(rc, out, err, tool_name):
    text = (err or "").strip() or (out or "").strip()
    lines = [l for l in text.splitlines() if l.strip()]
    snippet = "\n".join(lines[-12:])
    return "%s 失败 (退出码 %s)\n%s" % (tool_name, rc, snippet)


def ws_root():
    ws = STATE.get("workspace")
    if not ws:
        raise RuntimeError("尚未选择工作区")
    return ws


def out_dir(*parts):
    p = os.path.join(ws_root(), "EXVSMOD", *parts)
    os.makedirs(p, exist_ok=True)
    return p


def rel_ws(p):
    try:
        return os.path.relpath(p, ws_root()).replace("\\", "/")
    except Exception:
        return p


def safe_name(name, label="名称"):
    if not name or not re.fullmatch(r"[A-Za-z0-9_\-\.]+", name):
        raise RuntimeError("%s 只能包含英文字母、数字、下划线、短横线和点" % label)
    if name.startswith("."):
        raise RuntimeError("%s 不能以点开头" % label)
    return name


def read_hash_from_structure(st_path):
    try:
        with open(st_path, "r", encoding="utf-8", errors="replace") as f:
            head = f.read(4096)
        m = re.search(r'"HashName"\s*:\s*"(0x[0-9A-Fa-f]+)"', head)
        return m.group(1) if m else None
    except Exception:
        return None


# ---------------------------------------------------------------- units db


def read_units_db():
    with open(os.path.join(DATA_DIR, "units.json"), "r", encoding="utf-8") as f:
        return json.load(f)


def load_units_db():
    units = read_units_db()
    by_key = {}
    for u in units:
        by_key[u["key"]] = u
    STATE["units"] = units
    STATE["units_by_key"] = by_key


# ---------------------------------------------------------------- indexing


def locate_route_dirs(ws):
    found = {}
    bases = [ws]
    for sub in ("com/file", "com", "file"):
        p = os.path.join(ws, *sub.split("/"))
        if os.path.isdir(p):
            bases.append(p)
    for name in ROUTE_LIST:
        for b in bases:
            p = os.path.join(b, name)
            if os.path.isdir(p):
                found[name] = p
                break
    if len(found) < len(ROUTE_LIST):
        for root, dirs, _files in os.walk(ws):
            depth = 0 if root == ws else root[len(ws):].count(os.sep)
            if depth > 2:
                dirs[:] = []
                continue
            if os.path.basename(root) == "EXVSMOD":
                dirs[:] = []
                continue
            for name in ROUTE_LIST:
                if name in dirs and name not in found:
                    found[name] = os.path.join(root, name)
            if len(found) == len(ROUTE_LIST):
                break
    return found


def scan_route_dir(d):
    m = {}
    try:
        entries = sorted(os.listdir(d))
    except Exception:
        return m
    for nm in entries:
        p = os.path.join(d, nm)
        low = nm.lower()
        if os.path.isdir(p):
            st = os.path.join(d, nm + "_structure.json")
            h = read_hash_from_structure(st) if os.path.isfile(st) else None
            rec = {"kind": "dir", "path": p, "structure": st if os.path.isfile(st) else None, "name": nm}
            m["name:" + nm.lower()] = rec
            if h:
                m["hash:" + h.lower()] = rec
        elif low.endswith(".fhm2d"):
            stem = nm[:-6]
            rec = {"kind": "fhm2d", "path": p, "structure": None, "name": stem}
            m["name:" + stem.lower()] = rec
            m["hash:" + stem.lower()] = rec
    return m


def resolve_unit_resource(unit, cat, route_maps):
    rkey, folder, _ = ROUTES[cat]
    pk = unit.get("packs", {}).get(rkey)
    if not pk:
        return None
    rm = route_maps.get(folder)
    if not rm:
        return None
    rec = None
    if unit.get("mapped") and pk.get("hash"):
        rec = rm.get("hash:" + pk["hash"].lower())
    if rec is None and pk.get("name"):
        named = rm.get("name:" + pk["name"].lower())
        if named and unit.get("mapped") and named.get("structure"):
            actual = read_hash_from_structure(named["structure"])
            if actual and actual.lower()!=pk["hash"].lower():
                named = None
        rec = named
    if rec is None and pk.get("hash"):
        rec = rm.get("hash:" + pk["hash"].lower())
    if rec is None:
        return None
    out = {
        "kind": rec["kind"],
        "path": rel_ws(rec["path"]),
        "structure": rel_ws(rec["structure"]) if rec["structure"] else None,
    }
    if rec.get("dplcache"):
        out["dpl"] = True
    return out


def manual_dplcache():
    """用户在右上角手动指定的 dplcache_release 目录（不做任何自动匹配）。"""
    cfg = load_config()
    raw = (cfg.get("dplcache") or "").strip()
    if not raw:
        return None
    p = os.path.normpath(raw)
    return p if os.path.isdir(p) else None


def dpl_status():
    raw = (load_config().get("dplcache") or "").strip()
    p = os.path.normpath(raw) if raw else ""
    exists = bool(p and os.path.isdir(p))
    n = 0
    if exists:
        try:
            n = sum(1 for x in os.listdir(p) if x.lower().endswith(".fhm2d"))
        except Exception:
            n = 0
    return {"path": raw, "exists": exists, "valid": exists and n > 0, "fhm2d": n}


def find_dplcache_dirs(ws=None):
    """只返回用户手动指定的 dplcache 目录；不再自动匹配游戏目录、官方设置或工作区。"""
    p = manual_dplcache()
    return [p] if p else []

def do_index(ws):
    ws = os.path.abspath(ws)
    if not os.path.isdir(ws):
        raise RuntimeError("工作区文件夹不存在: " + ws)
    prev_ws = STATE.get("workspace")
    STATE["workspace"] = ws  # rel_ws() 需要指向新工作区，路径才会是工作区内的相对路径
    try:
        return _do_index_locked(ws)
    except Exception:
        STATE["workspace"] = prev_ws
        raise


def _do_index_locked(ws):
    with LOCK:
        route_dirs = locate_route_dirs(ws)
        route_maps = {k: scan_route_dir(v) for k, v in route_dirs.items()}

        # 工作区里没有（全部或部分）解包好的资源时，用游戏 dplcache_release 里的
        # *.fhm2d 兜底：按哈希匹配机体包，首次打开某机体时再解包到 EXVSMOD/work/。
        dpl_dirs = find_dplcache_dirs(ws)
        for dd in dpl_dirs:
            try:
                entries = os.listdir(dd)
            except Exception:
                continue
            for nm in entries:
                if not nm.lower().endswith(".fhm2d"):
                    continue
                stem = nm[:-6]
                rec = {
                    "kind": "fhm2d",
                    "path": os.path.join(dd, nm),
                    "structure": None,
                    "name": stem,
                    "dplcache": True,
                }
                key = "hash:" + stem.lower()
                for folder in ROUTE_LIST:
                    route_maps.setdefault(folder, {}).setdefault(key, rec)

        units, tables = unit_tables.build(sys.modules[__name__], ws, dpl_dirs, read_units_db())
        by_key = {u["key"]:u for u in units}
        units_found = {}
        counts = {"script": 0, "motion": 0, "effect": 0, "model": 0, "param": 0}
        known_names = {k: set() for k in ROUTE_LIST}

        for u in units:
            res = {}
            for cat in ROUTES:
                r = resolve_unit_resource(u, cat, route_maps)
                if r:
                    res[cat] = r
                    counts[cat] += 1
                rkey = ROUTES[cat][0]
                pk = u.get("packs", {}).get(rkey)
                if pk:
                    known_names[ROUTES[cat][1]].add((pk.get("name") or "").lower())
                    known_names[ROUTES[cat][1]].add((pk.get("hash") or "").lower())
            if res:
                units_found[u["key"]] = res

        # extra units present in workspace but absent from the bundled db
        extras = {}
        for folder, rm in route_maps.items():
            cat = next(c for c in ROUTES if ROUTES[c][1] == folder)
            rkey = ROUTES[cat][0]
            seen = set()
            for key, rec in rm.items():
                if not key.startswith("name:"):
                    continue
                rec_id = id(rec)
                if rec_id in seen:
                    continue
                seen.add(rec_id)
                nm = rec["name"]
                if nm.lower() in known_names[folder]:
                    continue
                if rec["kind"] == "dir" and nm.endswith("_structure"):
                    continue
                ekey = "x:" + nm
                e = extras.setdefault(
                    ekey,
                    {
                        "key": ekey,
                        "characterId": None,
                        "name": nm,
                        "packName": nm,
                        "pilot": "",
                        "series": "",
                        "packs": {},
                        "extra": True,
                    },
                )
                h = re.search(r"0x[0-9A-Fa-f]+", nm)
                e["packs"].setdefault(
                    rkey,
                    {"hash": h.group(0) if h else None, "name": nm, "path": folder + "/" + nm},
                )
                rec_prev = units_found.setdefault(ekey, {})
                rec_prev[cat] = {
                    "kind": rec["kind"],
                    "path": rel_ws(rec["path"]),
                    "structure": rel_ws(rec["structure"]) if rec["structure"] else None,
                }
                counts[cat] += 1

        for ekey, e in extras.items():
            by_key[ekey] = e

        # persist index
        total_found = len(units_found)
        dpl_used = sum(
            1 for u_res in units_found.values() for r in u_res.values() if r.get("dpl")
        )
        warning = None
        if total_found == 0:
            if route_dirs:
                warning = (
                    "找到了目录 %s，但里面没有识别到任何机体资源包（需要 <机体名> 文件夹或 *.fhm2d 文件）。"
                    % "、".join(sorted(route_dirs))
                )
            elif not dpl_dirs:
                warning = (
                    "这个文件夹里没有 040msc / 003motion / 006effect / 002chara / 041cpm 目录，也没有手动指定 dplcache 资源，"
                    "所以索引到 0 个机体。请选择已解包好的工作区；如果只有游戏本体，"
                    "请点击右上角「dplcache 未设置」手动选择游戏的 data\\x64\\dplcache_release 目录，再重新索引。"
                )
            else:
                warning = "在手动指定的 dplcache 中没有匹配到任何机体资源包：" + "；".join(dpl_dirs)
        idx = {
            "workspace": ws,
            "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "routeDirs": {k: rel_ws(v) for k, v in route_dirs.items()},
            "dplcache": dpl_dirs,
            "counts": counts,
            "foundTotal": total_found,
            "warning": warning,
            "unitTables": tables,
            "units": units_found,
        }
        os.makedirs(os.path.join(ws, "EXVSMOD"), exist_ok=True)
        with open(os.path.join(ws, "EXVSMOD", "index.json"), "w", encoding="utf-8") as f:
            json.dump(idx, f, ensure_ascii=False, separators=(",", ":"))
        STATE["workspace"] = ws
        STATE["units"] = units
        STATE["units_by_key"] = by_key
        STATE["index"] = idx
        STATE["route_maps"] = route_maps
        cfg = load_config()
        cfg["workspace"] = ws
        save_config(cfg)
        log("indexed %s: found=%d counts=%s routes=%s dpl=%s dplUsed=%d" % (ws, total_found, counts, list(route_dirs), dpl_dirs, dpl_used))
        return idx


def state_payload():
    idx = STATE.get("index")
    payload = {
        "workspace": STATE.get("workspace"),
        "indexed": bool(idx),
        "indexed_at": idx.get("generatedAt") if idx else None,
        "unitTables": (idx or {}).get("unitTables",{}),
        "db_total": len(STATE["units"]),
        "found": idx.get("foundTotal", 0) if idx else 0,
        "counts": idx.get("counts") if idx else {"script": 0, "motion": 0, "effect": 0, "model": 0, "param": 0},
        "routeDirs": idx.get("routeDirs") if idx else {},
        "dplcache": (idx.get("dplcache") or []) if idx else [],
        "dpl": dpl_status(),
        "warning": idx.get("warning") if idx else None,
    }
    return payload


def restore_last_workspace():
    cfg = load_config()
    ws = cfg.get("workspace")
    if ws and os.path.isdir(ws):
        try:
            do_index(ws)
            return
        except Exception as e:
            log("restore workspace failed: %r" % (e,))
    STATE["workspace"] = ws if ws and os.path.isdir(ws) else None


# ---------------------------------------------------------------- unit queries


def all_units():
    """DB units plus any extra units already merged in units_by_key."""
    seen = set()
    out = []
    for u in STATE["units"]:
        out.append(u)
        seen.add(u["key"])
    for k, u in STATE["units_by_key"].items():
        if k not in seen and u.get("extra"):
            # only pseudo units actually found in the index
            if STATE.get("index") and k in STATE["index"]["units"]:
                out.append(u)
    return out


def unit_pack_info(u, cat, index):
    res = (index or {}).get("units", {}).get(u["key"], {}).get(cat)
    return res


def pick_unit(key):
    u = STATE["units_by_key"].get(key)
    if not u:
        raise RuntimeError("未知机体: " + key)
    return u


def query_units(cat, q, only, listed=False):
    idx = STATE.get("index") or {"units": {}}
    found = idx.get("units", {})
    ql = (q or "").strip().lower()
    items = []
    matched = 0
    avail_total = 0
    units = [u for u in all_units() if not listed or u.get("listed")]
    for u in units:
        res = found.get(u["key"], {}).get(cat)
        pk = u.get("packs", {}).get(ROUTES[cat][0], {})
        if res:
            avail_total += 1
        if only and not res:
            continue
        if ql:
            hay = " ".join(
                str(x)
                for x in (
                    u.get("name"),
                    u.get("pilot"),
                    u.get("packName"),
                    u.get("characterId") or "",
                    pk.get("hash") or "",
                    pk.get("name") or "",
                )
            ).lower()
            if ql not in hay:
                continue
        matched += 1
        items.append(((0 if res else 2) + (0 if u.get("listed") else 1), u.get("characterId") or 999999999, (u.get("name") or "").lower(), u, res))
    items.sort(key=lambda x: (x[0], x[1], x[2]))
    total_after = len(items)
    sliced = items
    out_items = []
    for _o, _cid, _nm, u, res in sliced:
        pk = u.get("packs", {}).get(ROUTES[cat][0], {})
        out_items.append(
            {
                "key": u["key"],
                "name": u.get("name") or u.get("packName"),
                "packName": u.get("packName") or pk.get("name"),
                "characterId": u.get("characterId"),
                "pilot": u.get("pilot") or "",
                "series": u.get("series") or "",
                "extra": bool(u.get("extra")),
                "hash": pk.get("hash"),
                "mapped": bool(u.get("mapped")),
                "listed": bool(u.get("listed")),
                "available": bool(res),
                "kind": res.get("kind") if res else None,
            }
        )
    return {
        "items": out_items,
        "matched": total_after,
        "shown": len(out_items),
        "available": avail_total,
        "db_total": len(units) if not ql and not only else len(units),
    }


# ---------------------------------------------------------------- pack access


def ensure_local_pack(cat, unit):
    """Return dict(dir, structure, route, pack_name, root) for a unit resource.

    Extracted workspace folders are used directly; a lone .fhm2d is extracted
    into <workspace>/EXVSMOD/work/<route>/<name>/ first.
    """
    idx = STATE.get("index") or {"units": {}}
    res = idx.get("units", {}).get(unit["key"], {}).get(cat)
    if not res:
        return None
    ws = ws_root()
    rkey, folder, ftype = ROUTES[cat]
    abs_path = os.path.join(ws, res["path"])
    if res["kind"] == "dir":
        st = os.path.join(ws, res["structure"]) if res.get("structure") else None
        pack_name = os.path.basename(abs_path.rstrip("\\/"))
        pack_name = re.sub(r"_structure$", "", pack_name)
        return {"kind": "dir", "dir": abs_path, "structure": st, "route": rkey, "routeDir": folder, "packName": pack_name, "root": os.path.dirname(st) if st else os.path.dirname(abs_path)}
    if res["kind"] == "fhm2d":
        src = abs_path
        stem = os.path.splitext(os.path.basename(src))[0]
        wdir = os.path.join(ws, "EXVSMOD", "work", folder, stem)
        st = wdir + "_structure.json"
        if not os.path.isfile(st):
            if os.path.isdir(wdir):
                shutil.rmtree(wdir, ignore_errors=True)
            os.makedirs(os.path.dirname(wdir), exist_ok=True)
            rc, out, err = run_cmd([tool("fhm2d_tool.exe"), "extract", src, "-o", wdir, "-t", ftype, "-l", "folder"], cwd=ws)
            if not os.path.isfile(st):
                raise RuntimeError("解包 %s 失败:\n%s" % (os.path.basename(src), human_err(rc, out, err, "fhm2d_tool")))
            log("extracted %s -> %s\n%s" % (src, wdir, (out or "").strip()[-400:]))
        return {"kind": "fhm2d", "dir": wdir, "structure": st, "route": rkey, "routeDir": folder, "packName": stem, "root": os.path.dirname(st), "sourceFhm2d": src}
    return None


def load_structure(st_path):
    with open(st_path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_structure(st_path, st):
    tmp = st_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, st_path)


def resolve_url(root, url):
    rel = (url or "").replace("\\", "/")
    while rel.startswith("./"):
        rel = rel[2:]
    return os.path.normpath(os.path.join(root, rel))


def rel_from_url(root, url):
    return os.path.relpath(resolve_url(root, url), root).replace("\\", "/")


# ---------------------------------------------------------------- scripts


def script_detail(unit, pack):
    folder = pack["dir"]
    dscex = None
    for cand in (os.path.join(folder, "2.dscex"),):
        if os.path.isfile(cand):
            dscex = cand
    if not dscex:
        for root, _dirs, files in os.walk(folder):
            if "2.dscex" in files:
                dscex = os.path.join(root, "2.dscex")
                break
    if not dscex:
        raise RuntimeError("该机体脚本包内找不到 2.dscex")
    script_dir = os.path.dirname(dscex)
    c_path = os.path.join(script_dir, "2.c")
    info = {
        "path": rel_ws(dscex),
        "dir": rel_ws(script_dir),
        "dscexSize": os.path.getsize(dscex),
        "dscexMtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(dscex))),
        "cExists": os.path.isfile(c_path),
        "cSize": os.path.getsize(c_path) if os.path.isfile(c_path) else 0,
        "cMtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(c_path))) if os.path.isfile(c_path) else None,
        "cPath": rel_ws(c_path),
    }
    return info


def script_preview(c_path, max_lines=90):
    try:
        with open(c_path, "r", encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()
        return "\n".join(lines[:max_lines])
    except Exception:
        return ""


def script_unpack(unit):
    pack = ensure_local_pack("script", unit)
    if not pack:
        raise RuntimeError("工作区里没有这台机体的脚本包（040msc）")
    info = script_detail(unit, pack)
    dscex = os.path.join(ws_root(), info["path"])
    c_path = os.path.join(ws_root(), info["cPath"])
    logs = out_dir("logs")
    log_path = os.path.join(logs, "%s_mscdec.log.txt" % pack["packName"])
    rc, out, err = run_cmd([tool("mscdec.exe"), dscex, "-o", c_path, "-log", log_path, "-v"], cwd=ws_root(), timeout=900)
    ok = rc == 0 and os.path.isfile(c_path)
    text = (out or "") + (err or "")
    if not ok:
        raise RuntimeError(human_err(rc, out, err, "mscdec"))
    return {
        "ok": True,
        "cPath": info["cPath"],
        "logPath": rel_ws(log_path),
        "console": text.strip()[-2000:],
        "preview": script_preview(c_path),
        "info": script_detail(unit, pack),
    }


def script_pack(unit):
    pack = ensure_local_pack("script", unit)
    if not pack:
        raise RuntimeError("工作区里没有这台机体的脚本包（040msc）")
    info = script_detail(unit, pack)
    if not info["cExists"]:
        raise RuntimeError("找不到 2.c，请先执行「解包为 2.c」")
    c_path = os.path.join(ws_root(), info["cPath"])
    dscex = os.path.join(ws_root(), info["path"])
    new_out = dscex + ".packing"
    backup_dir = out_dir("backup", "040msc", pack["packName"])
    backup_path = os.path.join(backup_dir, "2.dscex")
    if not os.path.isfile(backup_path):
        shutil.copy2(dscex, backup_path)

    log_path = os.path.join(out_dir("logs"), "%s_msclang.log.txt" % pack["packName"])
    with LOCK:
        buf = io.StringIO()
        try:
            import argparse

            import msclang

            ns = argparse.Namespace(
                files=[c_path],
                filename=new_out,
                preprocessor=None,
                autocast=False,
                usePushShort=True,
                xmlPath=None,
                exvsMapping=None,
                verbose=False,
            )
            with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
                msclang.main(ns)
            err_text = ""
        except SystemExit as e:
            err_text = "msclang 提前退出: %r" % (e,)
        except Exception:
            err_text = traceback.format_exc()
    console = buf.getvalue()
    try:
        with open(log_path, "w", encoding="utf-8") as f:
            f.write(console + ("\n" + err_text if err_text else ""))
    except Exception:
        pass
    if err_text or not os.path.isfile(new_out) or os.path.getsize(new_out) == 0:
        if os.path.isfile(new_out):
            os.remove(new_out)
        raise RuntimeError("打包 2.c 失败:\n%s\n%s" % (err_text.strip(), console.strip()[-2000:]))
    os.replace(new_out, dscex)
    return {
        "ok": True,
        "dscexPath": info["path"],
        "backupPath": rel_ws(backup_path),
        "logPath": rel_ws(log_path),
        "console": console.strip()[-2000:],
        "info": script_detail(unit, pack),
    }


# ---------------------------------------------------------------- structure parse helpers


def parse_flat(rows):
    root = {"row": None, "index": -1, "children": [], "parent": None, "close": len(rows)}
    stack = [root]
    for i, row in enumerate(rows):
        t = row.get("type")
        if t == "Folder":
            node = {"row": row, "index": i, "children": [], "parent": stack[-1], "close": len(rows)}
            stack[-1]["children"].append(node)
            stack.append(node)
        elif t == "EndMark":
            cnt = row.get("endMarkCount") or 1
            for _ in range(int(cnt)):
                if len(stack) > 1:
                    nd = stack.pop()
                    nd["close"] = i
        elif t == "Item":
            node = {"row": row, "index": i, "children": [], "parent": stack[-1], "close": None}
            stack[-1]["children"].append(node)
    return root


def node_path(node):
    parts = []
    while node is not None and node.get("parent") is not None:
        parts.append(node["parent"]["children"].index(node))
        node = node["parent"]
    return list(reversed(parts))


def find_item_node(root, file_index):
    stack = [root]
    while stack:
        n = stack.pop()
        if n is not root and n["row"].get("type") == "Item" and n["row"].get("fileIndex") == file_index:
            return n
        stack.extend(n["children"])
    return None


def add_file_clone_slot(st, root_dir, ext, new_name, data_bytes):
    """Append a new file entry cloned from an existing file of the same extension.

    Returns (new_file_index, new_abs_path, template_name).
    Only flat SubFileStructure rows and (when present) SubFileParseStructure are
    updated; folderCount and EndMark placement are preserved.
    """
    sfdata = st.get("SubFileData") or []
    rows = st.get("SubFileStructure") or []
    ext = ext.lower()
    if not ext.startswith("."):
        ext = "." + ext
    template = None
    for e in sfdata:
        ft = (e.get("fileType") or "").lower()
        base = e.get("fileBaseName") or os.path.splitext(os.path.basename((e.get("fileUrl") or "").replace("\\", "/")))[0]
        if ft == ext or os.path.splitext(base)[1].lower() == ext:
            template = e
            break
    if template is None:
        raise RuntimeError("包内没有 %s 类型的条目可作模板，无法导入该后缀的新文件" % ext)
    t_item = find_item_node(parse_flat(rows), template["fileIndex"])
    if t_item is None:
        raise RuntimeError("找不到模板文件在结构中的条目")

    new_idx = max([e.get("index", 0) for e in sfdata] + [e.get("fileIndex", 0) for e in sfdata] + [-1]) + 1
    parent = t_item["parent"]
    path = node_path(parent)
    new_row = dict(t_item["row"])
    new_row["fileIndex"] = new_idx
    new_row["originalFileIndex"] = new_idx
    new_row["Name"] = new_name
    insert_at = parent["close"] if parent["close"] is not None else len(rows)
    rows.insert(insert_at, new_row)
    # bump folder counts on parent and its ancestors
    node = parent
    while node is not None and node.get("row") is not None:
        node["row"]["folderCount"] = int(node["row"].get("folderCount") or 0) + 1
        node = node["parent"]

    # update parsed tree if it exists and mirrors the flat tree
    ps = st.get("SubFileParseStructure")
    if isinstance(ps, dict) and isinstance(ps.get("children"), list):
        try:
            ps_node = {"children": ps["children"]}
            for ord_ in path:
                ps_node = ps_node["children"][ord_]
            ps_node.setdefault("children", []).append(
                {
                    "type": "Item",
                    "name": str(new_idx),
                    "link": False,
                    "unk1": new_row.get("unk1", "00000000"),
                    "unk2": new_row.get("unk2", "00000000"),
                    "unk3": new_row.get("unk3", 0),
                }
            )
        except Exception:
            log("parse tree sync skipped: %r" % (traceback.format_exc(),))

    # new file entry pointing into the same folder as the template
    t_url = (template.get("fileUrl") or "").replace("/", "\\")
    t_dir = t_url.rsplit("\\", 1)[0] if "\\" in t_url else "."
    new_url = t_dir + "\\" + new_name + ext
    sfdata.append(
        {
            "index": new_idx,
            "fileType": ext,
            "fileIndex": new_idx,
            "fileUrl": new_url,
            "fileBaseName": new_name,
        }
    )
    st["Fhm2dTotalCount"] = len(sfdata)
    st["SubFileData"] = sfdata
    st["SubFileStructure"] = rows
    new_abs = resolve_url(root_dir, new_url)
    os.makedirs(os.path.dirname(new_abs), exist_ok=True)
    with open(new_abs, "wb") as f:
        f.write(data_bytes)
    return new_idx, new_abs, template.get("fileBaseName") or template.get("fileUrl")


# ---------------------------------------------------------------- motion


def motion_detail(unit, pack):
    if not pack.get("structure") or not os.path.isfile(pack["structure"]):
        raise RuntimeError("动作包缺少 _structure.json")
    st = load_structure(pack["structure"])
    root = pack["root"]
    by_index = {}
    for e in st.get("SubFileData") or []:
        by_index[e.get("fileIndex")] = e
    clips = []
    for row in st.get("SubFileStructure") or []:
        if row.get("type") != "Item":
            continue
        fi = row.get("fileIndex")
        e = by_index.get(fi)
        if not e:
            continue
        url = e.get("fileUrl") or ""
        if not (e.get("fileType", "").lower() == ".nuanmb" or url.lower().endswith(".nuanmb")):
            continue
        abs_path = resolve_url(root, url)
        exists = os.path.isfile(abs_path)
        clips.append(
            {
                "index": fi,
                "name": row.get("Name") or e.get("fileBaseName") or os.path.basename(url),
                "path": rel_ws(abs_path),
                "size": os.path.getsize(abs_path) if exists else 0,
                "mtime": time.strftime("%m-%d %H:%M", time.localtime(os.path.getmtime(abs_path))) if exists else "",
                "exists": exists,
            }
        )
    clips.sort(key=lambda c: c["name"].lower())
    return {"clips": clips, "structure": rel_ws(pack["structure"]), "pack": pack}


def find_clip(pack, st, index):
    by_index = {e.get("fileIndex"): e for e in st.get("SubFileData") or []}
    for row in st.get("SubFileStructure") or []:
        if row.get("type") == "Item" and row.get("fileIndex") == index:
            e = by_index.get(index)
            if e:
                abs_path = resolve_url(pack["root"], e.get("fileUrl"))
                return row.get("Name") or e.get("fileBaseName"), abs_path
    raise RuntimeError("找不到动作条目 #%s" % index)


def motion_export(unit, pack, index):
    st = load_structure(pack["structure"])
    name, abs_path = find_clip(pack, st, index)
    if not os.path.isfile(abs_path):
        raise RuntimeError("动作文件不存在: " + rel_ws(abs_path))
    dst_dir = out_dir("exports", "003motion", pack["packName"])
    base = os.path.basename(abs_path)
    dst = os.path.join(dst_dir, base)
    if os.path.abspath(dst) != os.path.abspath(abs_path):
        shutil.copy2(abs_path, dst)
    return {"ok": True, "path": rel_ws(dst), "abs": dst, "name": name}


def motion_export_fbx(unit, pack, index):
    _, src = find_clip(pack, load_structure(pack["structure"]), index)
    model = ensure_local_pack("model", unit)
    if not model:
        raise RuntimeError("导出 FBX 需要该机体的模型包（002chara），请检查工作区索引或 dplcache")
    data = preview_mod.build_motion_pack(model["dir"], "", src, pv_cache_dir())
    folder = out_dir("exports", "003motion", pack["packName"])
    dst = os.path.join(folder, os.path.splitext(os.path.basename(src))[0] + ".fbx")
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        staging = os.path.join(tmp, "motion.fbx")
        stats = motion_fbx.export(data, staging)
        os.replace(staging, dst)
    return {"ok": True, "path": rel_ws(dst), "abs": dst, **stats}


def backup_file(src_abs, cat, pack_name, rel_path):
    dst = os.path.join(out_dir("backup", ROUTES[cat][1], pack_name), *rel_path.split("/"))
    if not os.path.isfile(dst):
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src_abs, dst)
    return dst


def motion_replace(unit, pack, index, data):
    st = load_structure(pack["structure"])
    name, abs_path = find_clip(pack, st, index)
    if len(data) < 16:
        raise RuntimeError("上传的文件为空或过小")
    if os.path.isfile(abs_path):
        backup_file(abs_path, "motion", pack["packName"], name + ".nuanmb")
    with open(abs_path, "wb") as f:
        f.write(data)
    return {"ok": True, "path": rel_ws(abs_path), "size": len(data), "name": name}


def motion_import(unit, pack, name, action_id, model_id, data):
    safe_name(name, "动作名称")
    if not name.lower().endswith(".nuanmb"):
        pass
    tmp_dir = out_dir("tmp")
    src = os.path.join(tmp_dir, "import_%s.nuanmb" % name)
    with open(src, "wb") as f:
        f.write(data)
    req = {
        "targetFolder": pack["dir"],
        "parentFolder": "0/0",
        "source": src,
        "name": name,
        "actionId": action_id,
    }
    if model_id:
        req["modelId"] = model_id
    req_path = os.path.join(tmp_dir, "add_motion_request_%s.json" % name)
    with open(req_path, "w", encoding="utf-8") as f:
        json.dump(req, f, ensure_ascii=False, indent=1)
    rc, out, err = run_cmd([tool("exvs2-json.exe"), "add-motion", "--request", req_path, "--in-place", "--pretty"], cwd=ws_root(), timeout=300)
    rep = None
    try:
        rep = json.loads(out)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", out or "")
        if m:
            try:
                rep = json.loads(m.group(0))
            except Exception:
                rep = None
    if rc != 0 or rep is None:
        raise RuntimeError(human_err(rc, out, err, "exvs2-json add-motion"))
    rep = _strip_long_prefix(rep)
    return {"ok": True, "report": rep, "console": (out or "").strip()[-4000:]}


def _strip_long_prefix(obj):
    r"""去掉 Windows \\?\ 长路径前缀，便于界面展示。"""
    if isinstance(obj, dict):
        return {k: _strip_long_prefix(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_strip_long_prefix(v) for v in obj]
    if isinstance(obj, str) and obj.startswith("\\\\?\\"):
        return obj[4:]
    return obj


# ---------------------------------------------------------------- effects / models


def classify_asset(cat, st, root, pack):
    """Return grouped file entries for effect or model packs."""
    pack_name = st.get("Name") or pack.get("packName") or ""
    entries = []
    for e in st.get("SubFileData") or []:
        url = e.get("fileUrl") or ""
        if not url:
            continue
        abs_path = resolve_url(root, url)
        rel = rel_from_url(root, url)
        segs = rel.split("/")
        # strip leading pack-name folder if present
        inner = "/".join(segs[1:]) if segs and segs[0] == pack_name else rel
        isegs = inner.split("/")
        base = e.get("fileBaseName") or os.path.splitext(isegs[-1])[0]
        ext = (e.get("fileType") or os.path.splitext(isegs[-1])[1] or "").lower()
        if cat == "model":
            group = isegs[1] if len(isegs) >= 3 and isegs[0] == "models" else "根目录"
        else:
            if base.isdigit():
                group = "特效脚本 (.efxbn)"
            else:
                group = base.replace("__maya__", "")
        exists = os.path.isfile(abs_path)
        entries.append(
            {
                "index": e.get("index", e.get("fileIndex")),
                "fileIndex": e.get("fileIndex"),
                "name": isegs[-1],
                "base": base,
                "ext": ext,
                "rel": rel,  # relative to structure root (pack folder's sibling root)
                "inner": inner,
                "group": group,
                "size": os.path.getsize(abs_path) if exists else 0,
                "exists": exists,
            }
        )
    groups = {}
    for it in entries:
        groups.setdefault(it["group"], []).append(it)
    glist = []
    for gname in sorted(groups.keys(), key=lambda s: (0 if s == "特效脚本 (.efxbn)" else 1, s == "根目录", s.lower())):
        gf = sorted(groups[gname], key=lambda x: (x["name"].lower()))
        if cat == "model":
            # 根目录 may contain stray files not belonging to any part
            if gname == "根目录":
                continue
        glist.append({"name": gname, "count": len(gf), "files": gf, "exts": sorted({x["ext"] for x in gf})})
    if cat == "model":
        root_files = groups.get("根目录") or []
        if root_files:
            glist.insert(0, {"name": "根目录文件", "count": len(root_files), "files": sorted(root_files, key=lambda x: x["name"].lower()), "exts": sorted({x["ext"] for x in root_files})})
    return glist


def find_asset_entry(pack, index):
    st = load_structure(pack["structure"])
    for e in st.get("SubFileData") or []:
        if e.get("index") == index or e.get("fileIndex") == index:
            abs_path = resolve_url(pack["root"], e.get("fileUrl"))
            rel = rel_from_url(pack["root"], e.get("fileUrl"))
            return st, e, abs_path, rel
    raise RuntimeError("找不到资源条目 #%s" % index)


def model_tree(st):
    # Retain folder order and repeated references to shared texture files.
    def convert(n):
        if n["row"]["type"] == "Item":
            return n["row"]["fileIndex"]
        return [convert(c) for c in n["children"]]
    nodes = [convert(n) for n in parse_flat(st["SubFileStructure"])["children"]]
    tree = nodes[0] if len(nodes)==1 and isinstance(nodes[0], list) else nodes
    names = {e["fileIndex"]: os.path.basename(e["fileUrl"].replace(chr(92), "/"))
             for e in st["SubFileData"] if e.get("fileUrl")}
    folders = {}
    for group in tree:
        if not isinstance(group,list):
            continue
        for idx, folder in enumerate(group):
            if isinstance(folder,list):
                for item in folder:
                    if isinstance(item,int) and names.get(item,"").lower().endswith(".numdlb"):
                        folders[idx] = item
        if folders:
            break
    return {"tree":tree, "folders":folders}


def asset_detail(unit, pack, cat):
    st = load_structure(pack["structure"])
    groups = classify_asset(cat, st, pack["root"], pack)
    if cat == "model":
        from collections import Counter
        counts = Counter(r.get("fileIndex") for r in st["SubFileStructure"] if r["type"]=="Item")
        for group in groups:
            for f in group["files"]:
                if f["ext"]==".nutexb":
                    f["refs"]=counts[f["fileIndex"]]
                    f["texture"]=texture_io.metadata(os.path.join(pack["dir"],f["inner"]))
    return {"groups": groups, "structure": rel_ws(pack["structure"]), "totalFiles": len(st.get("SubFileData") or []),
            **(model_tree(st) if cat == "model" else {})}


def model_operation(pack, body):
    st, _, src, _ = find_asset_entry(pack, int(body["index"]))
    root = pack["dir"]
    rel = os.path.relpath(src, root).replace(os.sep, "/")
    if rel.startswith("../") or os.path.realpath(src) != preview_mod._safe_join(root, rel):
        raise ValueError("文件不在当前模型包内")
    ext = os.path.splitext(src)[1].lower()
    action = body["format"]
    is_shell = action == "shell" and (ext == ".shl" or (ext == ".bin" and os.path.basename(src).lower().startswith("shell_")))
    if is_shell or (action == "material" and ext == ".numatb"):
        with open(src, "rb") as f:
            old = f.read()
        if is_shell:
            new = shell_table.build(old, body["document"], model_tree(st)["folders"]) if "document" in body else old
            doc = shell_table.inspect(new)
        else:
            doc, new = material.inspect(old, body.get("changes"))
        if new != old:
            if not is_shell and doc["version"] != body.get("version"):
                raise ValueError("文件已被修改，请重新打开")
            if not is_shell:
                doc, _ = material.inspect(new)
            backup_file(src, "model", pack["packName"], rel)
            with tempfile.TemporaryDirectory(dir=os.path.dirname(src)) as tmp:
                staged = os.path.join(tmp, "material.numatb")
                with open(staged, "wb") as f:
                    f.write(new)
                os.replace(staged, src)
        return doc
    if action == "fbx" and ext in (".numdlb", ".numshb", ".nusktb"):
        folder = os.path.dirname(rel).replace(os.sep, "/")
        data = preview_mod.build_model_pack(root, folder, pv_cache_dir(), default_dir=folder)
        filename = next((x["numdlb"] for x in preview_mod.model_dirs(root) if x["dir"] == folder), os.path.basename(src))
    elif action == "png" and ext == ".nutexb":
        data = preview_mod.decode_texture_png(root, rel, pv_cache_dir())
        filename = os.path.basename(src)
    else:
        raise ValueError("此文件不支持所选格式")
    dest = out_dir("exports", "002chara", pack["packName"], os.path.normpath(os.path.dirname(rel)))
    dst = os.path.join(dest, os.path.splitext(filename)[0]+"."+action)
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        staged = os.path.join(tmp, "export")
        if action == "fbx":
            motion_fbx.export(data, staged)
        else:
            with open(staged,"wb") as f:
                f.write(data)
        os.replace(staged, dst)
    return {"path":rel_ws(dst), "abs":dst}


def asset_export(unit, pack, cat, index):
    st, e, abs_path, rel = find_asset_entry(pack, index)
    if not os.path.isfile(abs_path):
        raise RuntimeError("源文件不存在: " + rel)
    segs = [s for s in rel.split("/") if s]
    if segs and segs[0] == pack.get("packName"):
        segs = segs[1:]
    dst = os.path.join(out_dir("exports", ROUTES[cat][1], pack["packName"]), *segs)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(abs_path, dst)
    return {"ok": True, "path": rel_ws(dst), "abs": dst}


def asset_replace(unit, pack, cat, index, data):
    st, e, abs_path, rel = find_asset_entry(pack, index)
    if len(data) == 0:
        raise RuntimeError("上传的文件为空")
    if os.path.isfile(abs_path):
        if cat == "param":
            rel = os.path.relpath(abs_path, pack["dir"]).replace(os.sep, "/")
        backup_file(abs_path, cat, pack["packName"], rel)
    os.makedirs(os.path.dirname(abs_path), exist_ok=True)
    with open(abs_path, "wb") as f:
        f.write(data)
    return {"ok": True, "path": rel_ws(abs_path), "size": len(data)}


def asset_import_file(unit, pack, cat, new_name, ext, data):
    safe_name(new_name, "名称")
    if not ext.startswith("."):
        ext = "." + ext
    if not re.fullmatch(r"\.[A-Za-z0-9_]+", ext):
        raise RuntimeError("后缀名无效")
    st_path = pack["structure"]
    st = load_structure(st_path)
    backup_st = os.path.join(out_dir("backup", ROUTES[cat][1], pack["packName"]), os.path.basename(st_path))
    if os.path.isfile(st_path) and not os.path.isfile(backup_st):
        shutil.copy2(st_path, backup_st)
    new_idx, new_abs, templ = add_file_clone_slot(st, pack["root"], ext, new_name, data)
    save_structure(st_path, st)
    return {
        "ok": True,
        "index": new_idx,
        "path": rel_ws(new_abs),
        "template": templ,
        "note": "已按同后缀模板（%s）克隆结构条目并写入文件，已标记需要重新打包" % templ,
    }


def pack_fhm2d(unit, pack, cat):
    st_path = pack["structure"]
    if not st_path or not os.path.isfile(st_path):
        raise RuntimeError("缺少 _structure.json，无法打包")
    st = load_structure(st_path)
    hash_name = st.get("HashName") or (pack["packName"] if str(pack["packName"]).startswith("0x") else pack["packName"])
    outd = out_dir("out", ROUTES[cat][1])
    target = os.path.join(outd, str(hash_name) + ".fhm2d")
    with tempfile.TemporaryDirectory() as tmp:
        if cat == "model":
            st_path = model_import.stage_legacy(pack, st, tmp, sys.modules[__name__])
        rc, out, err = run_cmd([tool("fhm2d_tool.exe"), "pack", st_path, "--output", target], cwd=ws_root(), timeout=900)
    text = (out or "") + (err or "")
    if rc != 0 or not os.path.isfile(target):
        raise RuntimeError(human_err(rc, out, err, "fhm2d_tool pack"))
    return {
        "ok": True,
        "packPath": rel_ws(target),
        "abs": target,
        "size": os.path.getsize(target),
        "console": text.strip()[-1200:],
    }


# ---------------------------------------------------------------- param tool (041cpm)


PARAM_FILE_META = {
    "characterparam": ("机体基础参数", "COST、耐久、耐性、锁定距离、Boost 等机体基础数值"),
    "speedparam": ("移动速度参数", "地面 / 空中 / Boost 移动、上升下降等速度参数"),
    "armsparam": ("武装参数", "各武装组的弹药、蓄力、装填、冷却等"),
    "bulletparam": ("子弹 / 弹道参数", "弹体伤害、射程、散布、追踪、判定盒等"),
    "grapparam": ("格斗参数", "格斗动作的起手、判定、伤害、硬直、突进等"),
    "hitgroupiddef": ("受击判定组", "受击球体 / 判定形状、绑定骨骼、碰撞标记"),
    "interactionid": ("受击互动", "命中反应、伤害修正、硬直、击退等"),
    "projectile_depiction_table": ("弹体表现表", "弹体使用的模型 / 特效 / 音效哈希映射"),
    "chrsysparam": ("动作系统表 (csyspm)", "动作行与派生 / 回调关系；可浏览并以 JSON 文档替换"),
}
PARAM_ORDER = [
    "characterparam",
    "speedparam",
    "armsparam",
    "bulletparam",
    "grapparam",
    "hitgroupiddef",
    "interactionid",
    "projectile_depiction_table",
    "chrsysparam",
]


def _param_file_info(rel, name, base, ext, abs_path):
    key = (base or "").lower()
    meta = PARAM_FILE_META.get(key)
    exists = os.path.isfile(abs_path)
    return {
        "name": name,
        "base": base,
        "ext": ext,
        "typeKey": key,
        "label": meta[0] if meta else base,
        "desc": meta[1] if meta else "其他参数文件",
        "rel": rel,
        "size": os.path.getsize(abs_path) if exists else 0,
        "mtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(abs_path))) if exists else None,
        "exists": exists,
        "editable": True,
    }


def param_detail(unit, pack):
    st = load_structure(pack["structure"])
    pack_name = st.get("Name") or pack.get("packName") or ""
    items = []
    for e in st.get("SubFileData") or []:
        url = e.get("fileUrl") or ""
        if not url:
            continue
        abs_path = resolve_url(pack["root"], url)
        rel = rel_from_url(pack["root"], url)
        segs = rel.split("/")
        inner = "/".join(segs[1:]) if segs and segs[0] == pack_name else rel
        name = os.path.basename(inner)
        base = e.get("fileBaseName") or os.path.splitext(name)[0]
        ext = (e.get("fileType") or os.path.splitext(name)[1] or "").lower()
        info = _param_file_info(rel, name, base, ext, abs_path)
        info["index"] = e.get("index", e.get("fileIndex"))
        info["fileIndex"] = e.get("fileIndex")
        info["inner"] = inner
        items.append(info)
    items.sort(key=lambda x: (PARAM_ORDER.index(x["typeKey"]) if x["typeKey"] in PARAM_ORDER else 99, x["base"].lower()))
    return {"files": items, "structure": rel_ws(pack["structure"]), "totalFiles": len(st.get("SubFileData") or [])}


def find_param_entry(pack, idx):
    st = load_structure(pack["structure"])
    want = str(idx)
    for e in st.get("SubFileData") or []:
        i = e.get("index", e.get("fileIndex"))
        if str(i) == want:
            url = e.get("fileUrl") or ""
            if not url:
                break
            abs_path = resolve_url(pack["root"], url)
            rel = rel_from_url(pack["root"], url)
            segs = rel.split("/")
            inner = "/".join(segs[1:]) if segs and segs[0] == (st.get("Name") or pack.get("packName") or "") else rel
            name = os.path.basename(inner)
            base = e.get("fileBaseName") or os.path.splitext(name)[0]
            ext = (e.get("fileType") or os.path.splitext(name)[1] or "").lower()
            info = _param_file_info(rel, name, base, ext, abs_path)
            info["index"] = i
            info["fileIndex"] = e.get("fileIndex")
            info["inner"] = inner
            info["abs"] = abs_path
            return info
    raise RuntimeError("找不到参数文件条目 #%s" % idx)


def _parse_json_output(text):
    s = (text or "").strip()
    if not s:
        return None
    try:
        return json.loads(s)
    except Exception:
        pass
    i = s.find("{")
    if i < 0:
        return None
    try:
        return json.loads(s[i:])
    except Exception:
        pass
    j = s.rfind("}")
    if j > i:
        try:
            return json.loads(s[i : j + 1])
        except Exception:
            pass
    return None


def _param_pack_or_raise(unit):
    pack = ensure_local_pack("param", unit)
    if not pack:
        raise RuntimeError("工作区里没有这台机体的参数包（041cpm）")
    return pack


def param_inspect(key, idx):
    u = pick_unit(key)
    pack = _param_pack_or_raise(u)
    info = find_param_entry(pack, idx)
    abs_path = info["abs"]
    if not os.path.isfile(abs_path):
        raise RuntimeError("参数文件不存在: " + info["rel"])
    rc, out, err = run_cmd([tool("exvs2-json.exe"), "inspect", abs_path, "--raw-fields", "--pretty"], cwd=ws_root(), timeout=180)
    insp = _parse_json_output(out)
    if insp is None or (rc != 0 and not insp.get("data")):
        raise RuntimeError(human_err(rc, out, err, "exvs2-json inspect"))
    info2 = {k: v for k, v in info.items() if k != "abs"}
    return {
        "unit": {"key": u["key"], "name": u.get("name") or u.get("packName"), "packName": u.get("packName"), "characterId": u.get("characterId")},
        "packInfo": {"kind": pack["kind"], "packName": pack["packName"], "path": rel_ws(pack["dir"])},
        "file": info2,
        "inspect": insp,
    }


def param_save(body):
    key = body.get("key") or ""
    idx = body.get("idx")
    ops = body.get("operations")
    if not isinstance(ops, list) or not ops:
        raise RuntimeError("没有需要保存的修改")
    u = pick_unit(key)
    pack = _param_pack_or_raise(u)
    info = find_param_entry(pack, idx)
    abs_path = info["abs"]
    if not os.path.isfile(abs_path):
        raise RuntimeError("参数文件不存在: " + info["rel"])
    before = os.path.getsize(abs_path)
    tmpd = out_dir("tmp")
    stamp = "%d_%d" % (os.getpid(), int(time.time() * 1000))
    req_path = os.path.join(tmpd, "param_edit_%s.json" % stamp)
    out_path = abs_path + ".paramedit"
    try:
        with open(req_path, "w", encoding="utf-8") as f:
            json.dump({"operations": ops}, f, ensure_ascii=False)
        rc, out, err = run_cmd(
            [tool("exvs2-json.exe"), "edit", abs_path, "--request", req_path, "--output", out_path, "--pretty"],
            cwd=ws_root(),
            timeout=300,
        )
        rep = _parse_json_output(out)
        if rc != 0 or rep is None or not os.path.isfile(out_path):
            if isinstance(rep, dict) and rep.get("error"):
                raise RuntimeError(str(rep.get("error")))
            raise RuntimeError(human_err(rc, out, err, "exvs2-json edit"))
        rel = os.path.relpath(abs_path, pack["dir"]).replace("\\", "/")
        backup = backup_file(abs_path, "param", pack["packName"], rel)
        os.replace(out_path, abs_path)
        info2 = find_param_entry(pack, idx)
        info2.pop("abs", None)
        return {
            "ok": True,
            "report": rep,
            "path": rel_ws(abs_path),
            "size": os.path.getsize(abs_path),
            "sizeBefore": before,
            "backup": rel_ws(backup),
            "file": info2,
        }
    finally:
        for fp in (req_path, out_path):
            try:
                if os.path.exists(fp):
                    os.remove(fp)
            except Exception:
                pass


# ---------------------------------------------------------------- camera tool (镜头)


CAM_PACK_HASH = "0xCB665375"
CAM_PACK_NAME = "000common_000common_001"


def _find_cam_parameters_dir(root):
    for r, _dirs, files in os.walk(root):
        if "00system.vgsht2" in files:
            return r
    return None


def find_camera_pack():
    """定位公共镜头包 000common_000common_001（0xCB665375）：工作区已解包目录优先，其次工作区或 dplcache 里的 .fhm2d。"""
    ws = ws_root()
    route = os.path.join(ws, "002chara")

    def dir_record(pack_dir, st, root, pack_name, kind="dir", src=None, pdir=None):
        return {
            "kind": kind,
            "dir": pack_dir,
            "parametersDir": pdir or os.path.join(pack_dir, "camera", "parameters"),
            "structure": st,
            "root": root,
            "packName": pack_name,
            "sourceFhm2d": src,
        }

    # 1) 工作区 002chara/000common_000common_001
    cand = os.path.join(route, CAM_PACK_NAME)
    if os.path.isfile(os.path.join(cand, "camera", "parameters", "00system.vgsht2")):
        st = os.path.join(route, CAM_PACK_NAME + "_structure.json")
        if not os.path.isfile(st):
            st = None
            if os.path.isdir(route):
                for nm in os.listdir(route):
                    p = os.path.join(route, nm)
                    if os.path.isfile(p) and nm.lower().endswith("_structure.json"):
                        h = read_hash_from_structure(p)
                        if h and h.lower() == CAM_PACK_HASH.lower():
                            st = p
                            break
        return dir_record(cand, st, route, CAM_PACK_NAME)

    # 2) 002chara 下任意 HashName 匹配或含 camera/parameters 的已解包目录
    if os.path.isdir(route):
        for nm in sorted(os.listdir(route)):
            p = os.path.join(route, nm)
            if not os.path.isdir(p):
                continue
            params = os.path.join(p, "camera", "parameters")
            st = os.path.join(route, nm + "_structure.json")
            hit = False
            if os.path.isfile(st):
                h = read_hash_from_structure(st)
                hit = bool(h and h.lower() == CAM_PACK_HASH.lower())
            if hit or os.path.isfile(os.path.join(params, "00system.vgsht2")):
                return dir_record(p, st if os.path.isfile(st) else None, route, nm)

    # 3) .fhm2d：工作区 002chara 或 dplcache 里的 0xCB665375.fhm2d，首次使用时解包到 EXVSMOD/work/camera
    fname = CAM_PACK_HASH + ".fhm2d"
    srcs = [os.path.join(route, fname)]
    try:
        for dd in find_dplcache_dirs(ws):
            srcs.append(os.path.join(dd, fname))
    except Exception:
        pass
    src = next((c for c in srcs if os.path.isfile(c)), None)
    if not src:
        raise RuntimeError(
            "未找到公共镜头包 %s（%s）：请把解包好的 002chara\\%s 放到工作区，"
            "或点击右上角「dplcache」手动选择游戏的 data\\x64\\dplcache_release 目录。"
            % (CAM_PACK_NAME, CAM_PACK_HASH, CAM_PACK_NAME)
        )
    # 注意：fhm2d_tool 用 exvs_common 命名类型解包时要求输出目录名等于包名，
    # 否则报 "fileUrl root mismatch"。
    wdir = os.path.join(ws, "EXVSMOD", "work", "camera", CAM_PACK_NAME)
    st = os.path.join(ws, "EXVSMOD", "work", "camera", CAM_PACK_NAME + "_structure.json")
    if not os.path.isfile(st):
        if os.path.isdir(wdir):
            shutil.rmtree(wdir, ignore_errors=True)
        os.makedirs(os.path.dirname(st), exist_ok=True)
        rc, out, err = run_cmd(
            [tool("fhm2d_tool.exe"), "extract", src, "-o", wdir, "-t", "exvs_common", "-l", "folder"],
            cwd=ws,
            timeout=600,
        )
        if not os.path.isfile(st):
            raise RuntimeError("解包公共镜头包失败:\n" + human_err(rc, out, err, "fhm2d_tool"))
        log("extracted camera pack %s -> %s\n%s" % (src, wdir, (out or "").strip()[-400:]))
    pdir = os.path.join(wdir, "camera", "parameters")
    if not os.path.isfile(os.path.join(pdir, "00system.vgsht2")):
        found = _find_cam_parameters_dir(wdir)
        if not found:
            raise RuntimeError("解包后的公共镜头包中找不到 camera/parameters/00system.vgsht2: " + rel_ws(wdir))
        pdir = found
    return dir_record(wdir, st, wdir, CAM_PACK_NAME, kind="fhm2d", src=src, pdir=pdir)


def cam_table_path(family, pack):
    if family not in camera_mod.FAMILIES:
        raise RuntimeError("未知镜头表: " + str(family))
    return os.path.join(pack["parametersDir"], family + ".vgsht2")


def cam_load_table(family, pack):
    path = cam_table_path(family, pack)
    if not os.path.isfile(path):
        raise RuntimeError("缺少镜头表文件: " + rel_ws(path))
    with open(path, "rb") as f:
        data = f.read()
    tbl = camera_mod.parse_table(data)
    tbl["_file"] = path
    return tbl


def cam_write_table(family, tbl, pack):
    path = cam_table_path(family, pack)
    data = camera_mod.build_table(tbl)
    camera_mod.parse_table(data)
    bdir = out_dir("backup", "camera")
    orig = os.path.join(bdir, CAM_PACK_NAME + "_" + family + ".original.vgsht2")
    if not os.path.isfile(orig) and os.path.isfile(path):
        shutil.copy2(path, orig)
    prev = os.path.join(bdir, CAM_PACK_NAME + "_" + family + ".prev.vgsht2")
    if os.path.isfile(path):
        shutil.copy2(path, prev)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    log("camera table saved: %s (%d bytes)" % (path, len(data)))
    return rel_ws(path)


def cam_overview():
    pack = find_camera_pack()
    fams = []
    for fam in camera_mod.FAMILIES:
        p = cam_table_path(fam, pack)
        rec = {"family": fam, "exists": os.path.isfile(p), "size": 0, "rows": 0, "clips": 0, "error": None}
        if rec["exists"]:
            try:
                tbl = cam_load_table(fam, pack)
                clips = camera_mod.list_clips(tbl, fam)
                rec.update(size=os.path.getsize(p), rows=len(tbl["rows"]), clips=len(clips))
            except Exception as e:
                rec["error"] = str(e)
        fams.append(rec)
    return {
        "packName": pack["packName"],
        "kind": pack["kind"],
        "packDir": rel_ws(pack["dir"]),
        "sourceFhm2d": rel_ws(pack["sourceFhm2d"]) if pack.get("sourceFhm2d") else None,
        "families": fams,
        "totalClips": sum(f["clips"] for f in fams),
        "totalRows": sum(f["rows"] for f in fams),
        "fields": camera_mod.fields_meta(),
    }


def cam_clips(family, q):
    pack = find_camera_pack()
    fams = [family] if family and family != "all" else list(camera_mod.FAMILIES)
    items = []
    for fam in fams:
        try:
            tbl = cam_load_table(fam, pack)
        except Exception:
            continue
        items.extend(camera_mod.list_clips(tbl, fam))
    qq = (q or "").strip().lower()
    if qq:
        if qq.startswith("0x"):
            qq = qq[2:]
        kept = []
        for it in items:
            hay = (
                it["clipHash"][2:].lower(),
                it["family"].lower(),
                str(it["dataNumMin"]),
                str(it["dataNumMax"]),
                str(it["shots"]),
                str(it["frames"]),
            )
            if any(qq in h for h in hay):
                kept.append(it)
        items = kept
    order = {f: i for i, f in enumerate(camera_mod.FAMILIES)}
    items.sort(key=lambda it: (order.get(it["family"], 9), it["dataNumMin"], it["clipHash"]))
    return {"family": family or "all", "q": q or "", "total": len(items), "items": items}


def cam_clip(family, clip):
    pack = find_camera_pack()
    tbl = cam_load_table(family, pack)
    clip_hash = camera_mod.clip_hash_from_text(clip)
    d = camera_mod.get_clip(tbl, clip_hash, family)
    d["packName"] = pack["packName"]
    d["fields"] = camera_mod.fields_meta()
    return d


def cam_save(body):
    family = body.get("family") or ""
    pack = find_camera_pack()
    tbl = cam_load_table(family, pack)
    clip_hash = camera_mod.clip_hash_from_text(body.get("clip") or body.get("clipHash"))
    edits = body.get("edits")
    if not isinstance(edits, list):
        raise RuntimeError("缺少 edits")
    changed = camera_mod.apply_edits(tbl, clip_hash, edits)
    saved = cam_write_table(family, tbl, pack)
    d = camera_mod.get_clip(tbl, clip_hash, family)
    d["fields"] = camera_mod.fields_meta()
    return {"saved": saved, "changedRows": changed, **d}


def cam_export_clip(family, clip):
    pack = find_camera_pack()
    tbl = cam_load_table(family, pack)
    clip_hash = camera_mod.clip_hash_from_text(clip)
    payload = camera_mod.export_payload(tbl, family, clip_hash)
    outd = out_dir("exports", "camera")
    dst = os.path.join(outd, "%s_%s.json" % (family, "0x%08X" % clip_hash))
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    return {"path": rel_ws(dst), "abs": dst, "clipHash": payload["clipHash"], "shots": len(payload["shots"]), "family": family}


def cam_import_clip(family, mode, name, data):
    if family not in camera_mod.FAMILIES:
        raise RuntimeError("请选择目标镜头表（00system / 01waza / 02winlose / 03cpubattle）")
    if mode not in ("new", "replace"):
        raise RuntimeError("未知导入模式")
    try:
        payload = json.loads(data.decode("utf-8-sig"))
    except Exception as e:
        raise RuntimeError("镜头 JSON 解析失败: %r" % (e,))
    if not isinstance(payload, dict) or not isinstance(payload.get("shots"), list):
        raise RuntimeError("这不是 EXVS2MODTOOLS 导出的镜头 JSON（缺少 shots）")
    pack = find_camera_pack()
    name = (name or "").strip()
    if mode == "new":
        raw_id = name
        if not raw_id:
            raise RuntimeError("新建镜头需要填写新镜头名称或新的 0x 哈希")
        clip_hash = camera_mod.clip_hash_from_text(raw_id)
        for fam in camera_mod.FAMILIES:
            try:
                t = cam_load_table(fam, pack)
            except Exception:
                continue
            if camera_mod.clip_rows(t, clip_hash):
                raise RuntimeError("镜头 %s（0x%08X）已存在于 %s，请换一个名称 / 哈希" % (raw_id, clip_hash, fam))
        seed = raw_id if not raw_id.lower().startswith("0x") and not raw_id.isdigit() else ("%08X" % clip_hash)
    else:
        if not payload.get("clipHash"):
            raise RuntimeError("镜头 JSON 缺少 clipHash，无法确定要覆盖哪个镜头")
        clip_hash = camera_mod.clip_hash_from_text(payload.get("clipHash"))
        seed = name or ("%08X" % clip_hash)
    tbl = cam_load_table(family, pack)
    info = camera_mod.import_clip(tbl, payload, family, mode, clip_hash, name=seed)
    saved = cam_write_table(family, tbl, pack)
    d = camera_mod.get_clip(tbl, clip_hash, family)
    return {"saved": saved, **info, "shotCount": d["shotCount"], "frames": d["frames"], "sourceClipHash": payload.get("clipHash")}


def cam_export_table(family):
    pack = find_camera_pack()
    path = cam_table_path(family, pack)
    if not os.path.isfile(path):
        raise RuntimeError("缺少镜头表文件: " + rel_ws(path))
    with open(path, "rb") as f:
        data = f.read()
    camera_mod.parse_table(data)
    dst = os.path.join(out_dir("exports", "camera"), "%s_%s.vgsht2" % (pack["packName"], family))
    with open(dst, "wb") as f:
        f.write(data)
    return {"path": rel_ws(dst), "abs": dst, "size": len(data), "family": family}


def cam_replace_table(family, data):
    if family not in camera_mod.FAMILIES:
        raise RuntimeError("未知镜头表: " + str(family))
    if not data:
        raise RuntimeError("没有收到文件内容")
    camera_mod.parse_table(data)  # 校验
    pack = find_camera_pack()
    path = cam_table_path(family, pack)
    bdir = out_dir("backup", "camera")
    orig = os.path.join(bdir, CAM_PACK_NAME + "_" + family + ".original.vgsht2")
    if not os.path.isfile(orig) and os.path.isfile(path):
        shutil.copy2(path, orig)
    prev = os.path.join(bdir, CAM_PACK_NAME + "_" + family + ".prev.vgsht2")
    if os.path.isfile(path):
        shutil.copy2(path, prev)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    tbl = camera_mod.parse_table(data)
    return {"path": rel_ws(path), "size": len(data), "family": family, "rows": len(tbl["rows"]), "clips": len(camera_mod.list_clips(tbl, family))}


def cam_pack():
    pack = find_camera_pack()
    st_path = pack.get("structure")
    if not st_path or not os.path.isfile(st_path):
        raise RuntimeError("缺少 _structure.json，无法打包镜头包（需要 " + CAM_PACK_NAME + "_structure.json）")
    st = load_structure(st_path)
    hash_name = st.get("HashName") or CAM_PACK_HASH
    target = os.path.join(out_dir("out", "002chara"), str(hash_name) + ".fhm2d")
    rc, out, err = run_cmd([tool("fhm2d_tool.exe"), "pack", st_path, "--output", target], cwd=ws_root(), timeout=900)
    text = (out or "") + (err or "")
    if rc != 0 or not os.path.isfile(target):
        raise RuntimeError(human_err(rc, out, err, "fhm2d_tool pack"))
    return {
        "ok": True,
        "packPath": rel_ws(target),
        "abs": target,
        "size": os.path.getsize(target),
        "console": text.strip()[-1200:],
    }


# ---------------------------------------------------------------- preview (3D model / motion / camera / effect)


def pv_cache_dir():
    d = os.path.join(out_dir("tmp"), "preview")
    os.makedirs(d, exist_ok=True)
    return d


def pv_model_list(cat, unit):
    pack = ensure_local_pack(cat, unit)
    if not pack:
        raise RuntimeError("工作区里没有该机体的资源包")
    dirs = preview_mod.model_dirs(pack["dir"])
    tex = preview_mod.textures_list(pack["dir"])
    return {
        "dirs": dirs,
        "defaultDir": dirs[0]["dir"] if dirs else None,
        "textures": [{"file": t, "name": os.path.basename(t)} for t in tex],
        "defaultTexture": preview_mod.default_texture(tex),
        "packName": pack["packName"],
    }


def pv_model_pack(cat, key, dir_rel):
    u = pick_unit(key)
    pack = ensure_local_pack(cat, u)
    if not pack:
        raise RuntimeError("工作区里没有该机体的资源包")
    return preview_mod.build_model_pack(pack["dir"], dir_rel, pv_cache_dir())


def pv_motion_pack(key, clip_index, dir_rel):
    u = pick_unit(key)
    mp = ensure_local_pack("motion", u)
    if not mp:
        raise RuntimeError("工作区里没有该机体的动作包")
    st = load_structure(mp["structure"])
    name, clip_abs = find_clip(mp, st, int(clip_index))
    if not os.path.isfile(clip_abs):
        raise RuntimeError("动作文件不存在: %s" % name)
    mdl = ensure_local_pack("model", u)
    if not mdl:
        raise RuntimeError("该机体没有可用的模型包（002chara），无法预览动作")
    return preview_mod.build_motion_pack(mdl["dir"], dir_rel, clip_abs, pv_cache_dir())


def pv_texture(cat, key, rel):
    u = pick_unit(key)
    pack = ensure_local_pack(cat, u)
    if not pack:
        raise RuntimeError("工作区里没有该机体的资源包")
    return preview_mod.decode_texture_png(pack["dir"], rel, pv_cache_dir())


def pv_effect_info(key):
    u = pick_unit(key)
    pack = ensure_local_pack("effect", u)
    if not pack:
        raise RuntimeError("工作区里没有该机体的特效包")
    return preview_mod.effect_info(pack["dir"])


def pv_camera(family, clip):
    if family not in camera_mod.FAMILIES:
        raise RuntimeError("未知镜头表: %s" % family)
    pack = find_camera_pack()
    tbl = cam_load_table(family, pack)
    return preview_mod.camera_trajectory(tbl, camera_mod.clip_hash_from_text(clip))


# ---------------------------------------------------------------- folder picker


def pick_folder_dialog(title="选择工作区文件夹", initial=None):
    """弹出系统文件夹选择框（tkinter，随 exe 一起打包）。"""
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        try:
            root.wm_attributes("-topmost", True)
        except Exception:
            pass
        root.update()
        path = filedialog.askdirectory(
            title=title,
            initialdir=initial if initial and os.path.isdir(initial) else None,
            mustexist=True,
            parent=root,
        )
        root.destroy()
        return path or None
    except Exception as e:
        log("pick_folder failed: %r" % (e,))
        return None


# ---------------------------------------------------------------- HTTP layer


class Handler(BaseHTTPRequestHandler):
    server_version = "EXVS2MODTOOLS/1.0"

    def log_message(self, fmt, *args):
        pass

    # --- low level helpers
    def send_json(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_bytes(self, data, ctype, cache=None):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if cache:
            self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(data)

    def read_body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except Exception:
            n = 0
        return self.rfile.read(n) if n > 0 else b""

    def read_json(self):
        raw = self.read_body()
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    def q(self):
        u = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(u.query, keep_blank_values=True)
        return u.path, {k: (v[0] if v else "") for k, v in qs.items()}

    def serve_file(self, path):
        try:
            with open(path, "rb") as f:
                data = f.read()
        except Exception:
            self.send_error(404)
            return
        ext = os.path.splitext(path)[1].lower()
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".png": "image/png",
            ".svg": "image/svg+xml",
            ".ico": "image/x-icon",
            ".mp3": "audio/mpeg",
        }.get(ext, "application/octet-stream")
        total = len(data)
        rng = self.headers.get("Range") or ""
        start, end = 0, total - 1
        partial = False
        if rng.startswith("bytes=") and total > 0:
            spec = rng[6:].split(",")[0].strip()
            a, _, b = spec.partition("-")
            try:
                if a == "":
                    n = int(b)
                    if n > 0:
                        start = max(0, total - n)
                else:
                    start = int(a)
                    if b != "":
                        end = min(total - 1, int(b))
            except Exception:
                start, end = 0, total - 1
                partial = False
            else:
                if start > end or start >= total:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */%d" % total)
                    self.end_headers()
                    return
                partial = True
        body = data[start:end + 1] if partial else data
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(len(body)))
        if partial:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, total))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def require_ws(self):
        if not STATE.get("workspace") or not STATE.get("index"):
            raise RuntimeError("请先点击顶部「索引全部机体」选择工作区并完成索引")

    # --- GET
    def do_GET(self):
        path, q = self.q()
        if path == "/api/window":
            # Browser timers can pause while a native picker is open or the
            # window is in the background. The socket stays open until close.
            touch_ui(1)
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.connection.settimeout(10)
                while True:
                    self.wfile.write(b": connected\n\n")
                    self.wfile.flush()
                    time.sleep(5)
            except OSError:
                pass
            finally:
                touch_ui(-1)
            return
        try:
            if path == "/" or path == "/index.html":
                return self.serve_file(os.path.join(WEB_DIR, "index.html"))
            if path == "/favicon.ico":
                return self.serve_file(os.path.join(WEB_DIR, "favicon.ico"))
            if path.startswith("/static/"):
                rel = path[len("/static/"):]
                if ".." in rel:
                    self.send_error(403)
                    return
                return self.serve_file(os.path.join(WEB_DIR, rel))
            if path == "/api/state":
                return self.send_json({"ok": True, "state": state_payload()})
            if path == "/api/dplcache":
                return self.send_json({"ok": True, "dplcache": dpl_status()})
            if path == "/api/units":
                self.require_ws()
                cat = q.get("cat", "script")
                if cat not in ROUTES:
                    raise RuntimeError("未知分类")
                res = query_units(cat, q.get("q", ""), q.get("only", "1") == "1", q.get("listed") == "1")
                return self.send_json({"ok": True, **res})
            if path == "/api/unit":
                self.require_ws()
                cat = q.get("cat", "script")
                key = q.get("key", "")
                if cat not in ROUTES:
                    raise RuntimeError("未知分类")
                u = pick_unit(key)
                res = (STATE["index"]["units"].get(key) or {}).get(cat)
                payload = {"ok": True, "unit": {"key": u["key"], "name": u.get("name"), "packName": u.get("packName"), "characterId": u.get("characterId"), "pilot": u.get("pilot", ""), "series": u.get("series", ""), "extra": bool(u.get("extra"))}, "resource": res}
                if res:
                    pack = ensure_local_pack(cat, u)
                    if cat == "script":
                        payload["script"] = script_detail(u, pack)
                        payload["packInfo"] = {"kind": pack["kind"], "packName": pack["packName"], "path": rel_ws(pack["dir"])}
                    else:
                        payload["packInfo"] = {"kind": pack["kind"], "packName": pack["packName"], "path": rel_ws(pack["dir"]), "hash": load_structure(pack["structure"]).get("HashName") if pack.get("structure") else None}
                        if cat == "motion":
                            d = motion_detail(u, pack)
                            payload["clips"] = d["clips"]
                            payload["structure"] = d["structure"]
                        elif cat == "param":
                            d = param_detail(u, pack)
                            payload["files"] = d["files"]
                            payload["structure"] = d["structure"]
                            payload["totalFiles"] = d["totalFiles"]
                        else:
                            d = asset_detail(u, pack, cat)
                            payload.update(d)
                            payload["structure"] = d["structure"]
                            payload["totalFiles"] = d["totalFiles"]
                return self.send_json(payload)
            if path == "/api/camera/overview":
                self.require_ws()
                return self.send_json({"ok": True, **cam_overview()})
            if path == "/api/camera/clips":
                self.require_ws()
                return self.send_json({"ok": True, **cam_clips(q.get("family", "all"), q.get("q", ""))})
            if path == "/api/camera/clip":
                self.require_ws()
                return self.send_json({"ok": True, **cam_clip(q.get("family", ""), q.get("clip", ""))})
            if path == "/api/preview/models":
                self.require_ws()
                u = pick_unit(q.get("key", ""))
                return self.send_json({"ok": True, **pv_model_list(q.get("cat", "model") or "model", u)})
            if path == "/api/preview/model":
                self.require_ws()
                data = pv_model_pack(q.get("cat", "model") or "model", q.get("key", ""), q.get("dir", ""))
                return self.send_bytes(data, "application/octet-stream")
            if path == "/api/preview/motion":
                self.require_ws()
                try:
                    idx = int(q.get("clip", "0"))
                except Exception:
                    raise RuntimeError("动作编号无效")
                data = pv_motion_pack(q.get("key", ""), idx, q.get("dir", ""))
                return self.send_bytes(data, "application/octet-stream")
            if path == "/api/preview/texture":
                self.require_ws()
                png = pv_texture(q.get("cat", "model") or "model", q.get("key", ""), q.get("file", ""))
                return self.send_bytes(png, "image/png", "max-age=3600")
            if path == "/api/preview/effect":
                self.require_ws()
                return self.send_json({"ok": True, **pv_effect_info(q.get("key", ""))})
            if path == "/api/preview/camera":
                self.require_ws()
                return self.send_json({"ok": True, **pv_camera(q.get("family", ""), q.get("clip", ""))})
            if path == "/api/param/inspect":
                self.require_ws()
                return self.send_json({"ok": True, **param_inspect(q.get("key", ""), q.get("idx", ""))})
            if path == "/api/ping":
                touch_ui()
                return self.send_json({"ok": True})
            self.send_error(404)
        except Exception as e:
            log("GET %s error: %s" % (self.path, traceback.format_exc()))
            return self.send_json({"ok": False, "error": str(e)}, 200)

    # --- POST
    def do_POST(self):
        touch_ui(1)
        try:
            self.handle_post()
        finally:
            touch_ui(-1)

    def handle_post(self):
        path, q = self.q()
        try:
            if path == "/api/ping":
                return self.send_json({"ok": True})
            if path == "/api/pick-folder":
                body = self.read_json()
                initial = body.get("initial") or STATE.get("workspace")
                p = pick_folder_dialog(body.get("title") or "选择工作区文件夹", initial)
                return self.send_json({"ok": True, "path": p or ""})
            if path == "/api/dplcache":
                body = self.read_json()
                p = (body.get("path") or "").strip().strip('"')
                cfg = load_config()
                if not p:
                    cfg.pop("dplcache", None)
                else:
                    p = os.path.normpath(p)
                    if not os.path.isdir(p):
                        raise RuntimeError("文件夹不存在: " + p)
                    n = sum(1 for x in os.listdir(p) if x.lower().endswith(".fhm2d"))
                    if n <= 0:
                        raise RuntimeError("这个文件夹里没有 .fhm2d 文件，不是有效的 dplcache_release 目录")
                    cfg["dplcache"] = p
                save_config(cfg)
                log("dplcache manual -> %r" % (cfg.get("dplcache") or "",))
                idx_err = None
                ws = STATE.get("workspace")
                if ws and os.path.isdir(ws) and STATE.get("index"):
                    try:
                        with LOCK:
                            do_index(ws)
                    except Exception as e:
                        idx_err = str(e)
                out = {"ok": True, "dplcache": dpl_status(), "state": state_payload()}
                if idx_err:
                    out["indexError"] = idx_err
                return self.send_json(out)
            if path == "/api/index":
                body = self.read_json()
                p = (body.get("path") or "").strip().strip('"')
                if not p:
                    raise RuntimeError("请填写工作区路径")
                with LOCK:
                    idx = do_index(p)
                return self.send_json({"ok": True, "state": state_payload()})
            if path == "/api/shutdown":
                self.send_json({"ok": True})
                threading.Thread(target=lambda: (time.sleep(0.3), os._exit(0)), daemon=True).start()
                return
            if path == "/api/open":
                body = self.read_json()
                target = body.get("path") or ""
                if not os.path.exists(target):
                    raise RuntimeError("路径不存在: " + target)
                if os.path.isdir(target):
                    os.startfile(target)
                else:
                    subprocess.Popen(["explorer", "/select,", os.path.normpath(target)])
                return self.send_json({"ok": True})
            if path == "/api/open_url":
                body = self.read_json()
                url = body.get("url") or ""
                if url not in ("https://github.com/ChloeAstaroth/EXVS2MODTOOLS", "https://exvs2mod.online/"):
                    raise RuntimeError("不允许的链接: " + url)
                webbrowser.open(url)
                return self.send_json({"ok": True})

            self.require_ws()
            if path == "/api/camera/save":
                return self.send_json({"ok": True, **cam_save(self.read_json())})
            if path == "/api/camera/export":
                body = self.read_json()
                return self.send_json({"ok": True, **cam_export_clip(body.get("family"), body.get("clip") or body.get("clipHash"))})
            if path == "/api/camera/export-table":
                body = self.read_json()
                return self.send_json({"ok": True, **cam_export_table(body.get("family"))})
            if path == "/api/camera/import-clip":
                data = self.read_body()
                return self.send_json({"ok": True, **cam_import_clip(q.get("family", ""), q.get("mode", "new"), q.get("name", ""), data)})
            if path == "/api/camera/replace-table":
                data = self.read_body()
                return self.send_json({"ok": True, **cam_replace_table(q.get("family", ""), data)})
            if path == "/api/camera/pack":
                self.read_body()
                return self.send_json({"ok": True, **cam_pack()})

            cat = q.get("cat", "")
            key = q.get("key", "")
            pre_body = None
            if path in ("/api/motion/export", "/api/asset/export"):
                # 兼容把 cat/key/index 放在 JSON body 里的调用方式
                pre_body = self.read_json()
                if not cat:
                    cat = pre_body.get("cat") or ("motion" if path.startswith("/api/motion") else "")
                if not key:
                    key = pre_body.get("key") or ""

            if path == "/api/script/unpack":
                body = self.read_json()
                u = pick_unit(body.get("key") or key)
                return self.send_json({"ok": True, **script_unpack(u)})
            if path == "/api/script/pack":
                body = self.read_json()
                u = pick_unit(body.get("key") or key)
                return self.send_json({"ok": True, **script_pack(u)})
            if path == "/api/pack":
                body = self.read_json()
                c = body.get("cat")
                u = pick_unit(body.get("key"))
                pack = ensure_local_pack(c, u)
                if not pack:
                    raise RuntimeError("工作区里没有该机体的资源包")
                return self.send_json({"ok": True, **pack_fhm2d(u, pack, c)})
            if path == "/api/models/texture":
                self.require_ws()
                raw = self.read_body()
                with LOCK:
                    pack = ensure_local_pack("model",pick_unit(key))
                    return self.send_json(texture_io.upload(sys.modules[__name__],pack,q,raw))
            if path == "/api/models/analyze":
                self.require_ws()
                return self.send_json({"ok": True, **model_import.analyze(self.read_body(), q.get("ext"),
                    out_dir("tmp","model-import"), TOOLS_DIR, run_cmd)})
            if path in ("/api/models/template","/api/models/add","/api/models/replace","/api/models/remove"):
                body = self.read_json()
                with LOCK:
                    pack = ensure_local_pack("model", pick_unit(body["key"]))
                    if not pack:
                        raise ValueError("缺少模型包")
                    if path.endswith("/remove"):
                        return self.send_json({"ok":True, **model_import.remove(pack,int(body["model"]),sys.modules[__name__])})
                    if path.endswith("/template"):
                        _,_,src,_ = find_asset_entry(pack,int(body["template"]))
                        if not src.lower().endswith(".numdlb"):
                            raise ValueError("模板不是模型")
                        entries=preview_mod._inspect(src,False,None)["entries"]
                        profiles = {}
                        base = os.path.splitext(src)[0]
                        for profile in ("maya","nust"):
                            path = base+"__"+profile+"__.numatb"
                            if os.path.isfile(path):
                                with open(path,"rb") as fh:
                                    profiles[profile] = material.inspect(fh.read())[0]
                        return self.send_json({"ok":True,"profiles":profiles,"entries":entries,"labels":list(dict.fromkeys([e["material_label"] for e in entries]+[g["name"] for p in profiles.values() for g in p["groups"]]))})
                    return self.send_json({"ok":True, **model_import.append(pack,body,sys.modules[__name__],replace=path.endswith("/replace"))})
            if path in ("/api/material/inspect", "/api/material/save", "/api/shell/inspect", "/api/shell/save"):
                body = self.read_json()
                with LOCK:
                    pack = ensure_local_pack("model", pick_unit(body["key"]))
                    if not pack:
                        raise ValueError("缺少模型包")
                    if path.endswith("/inspect"):
                        body.pop("changes", None)
                        body.pop("document", None)
                    body["format"] = path.split("/")[2]
                    return self.send_json({"ok": True, **model_operation(pack, body)})
            if path == "/api/param/save":
                return self.send_json({"ok": True, **param_save(self.read_json())})

            if cat in ("motion", "effect", "model", "param"):
                u = pick_unit(key)
                pack = ensure_local_pack(cat, u)
                if not pack:
                    raise RuntimeError("工作区里没有该机体的资源包")
                if cat == "motion":
                    if path == "/api/motion/export":
                        body = pre_body if pre_body is not None else self.read_json()
                        if body.get("format") == "fbx":
                            return self.send_json(motion_export_fbx(u, pack, int(body["index"])))
                        return self.send_json({"ok": True, **motion_export(u, pack, int(body.get("index")))})
                    if path == "/api/motion/replace":
                        idx = int(q.get("index", "0"))
                        data = self.read_body()
                        return self.send_json({"ok": True, **motion_replace(u, pack, idx, data)})
                    if path == "/api/motion/import":
                        name = q.get("name", "").strip()
                        aid = q.get("actionId", "0x12345678")
                        mid = q.get("modelId", "0") or "0"
                        try:
                            action_id = int(aid, 0)
                            model_id = int(mid, 0)
                        except Exception:
                            raise RuntimeError("actionId / modelId 需为数字（可用 0x 前缀）")
                        data = self.read_body()
                        return self.send_json({"ok": True, **motion_import(u, pack, name, action_id, model_id, data)})
                else:
                    if path == "/api/asset/export":
                        body = pre_body if pre_body is not None else self.read_json()
                        if cat == "model" and body.get("format") in ("fbx", "png"):
                            with LOCK:
                                return self.send_json({"ok": True, **model_operation(pack, body)})
                        return self.send_json({"ok": True, **asset_export(u, pack, cat, int(body.get("index")))})
                    if path == "/api/asset/replace":
                        idx = int(q.get("index", "0"))
                        data = self.read_body()
                        return self.send_json({"ok": True, **asset_replace(u, pack, cat, idx, data)})
                    if path == "/api/asset/import":
                        name = q.get("name", "").strip()
                        ext = q.get("ext", "").strip()
                        data = self.read_body()
                        return self.send_json({"ok": True, **asset_import_file(u, pack, cat, name, ext, data)})

            self.send_error(404)
        except Exception as e:
            log("POST %s error: %s" % (self.path, traceback.format_exc()))
            return self.send_json({"ok": False, "error": str(e)}, 200)


# ---------------------------------------------------------------- entry


def find_free_port(start=17321):
    for port in range(start, start + 60):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("no free port")


def open_app_window(url):
    candidates = [
        os.path.join(os.environ.get("ProgramFiles(x86)", ""), r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", ""), r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", ""), r"Google\Chrome\Application\chrome.exe"),
        os.path.join(os.environ.get("ProgramFiles(x86)", ""), r"Google\Chrome\Application\chrome.exe"),
        os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Google\Chrome\Application\chrome.exe"),
    ]
    for exe in candidates:
        if exe and os.path.isfile(exe):
            try:
                subprocess.Popen([
                    exe,
                    "--app=" + url,
                    "--window-size=1500,980",
                    "--user-data-dir=" + os.path.join(CFG_DIR, "webview"),
                    "--disable-extensions",
                    "--no-first-run",
                    "--no-default-browser-check",
                ])
                return
            except Exception:
                pass
    webbrowser.open(url)


def watchdog():
    while True:
        time.sleep(5)
        if ui_expired():
            log("watchdog exit (no UI heartbeat)")
            os._exit(0)


def selftest():
    """--selftest：把运行环境自检结果写到 EXVSMOD/selftest.json 后退出。"""
    os.makedirs(CFG_DIR, exist_ok=True)
    res = {"frozen": FROZEN, "app_dir": APP_DIR, "python": sys.version}
    try:
        import tkinter as tk

        r = tk.Tk()
        r.withdraw()
        r.update()
        res["tkinter"] = "ok Tk %s" % tk.TkVersion
        r.destroy()
    except Exception as e:
        res["tkinter"] = "fail %r" % (e,)
    try:
        from pycparser import c_parser  # noqa: F401

        res["pycparser"] = "ok"
    except Exception as e:
        res["pycparser"] = "fail %r" % (e,)
    try:
        import msclang  # noqa: F401

        res["msclang"] = "ok"
    except Exception as e:
        res["msclang"] = "fail %r" % (e,)
    try:
        import preview  # noqa: F401

        res["preview"] = "ok"
    except Exception as e:
        res["preview"] = "fail %r" % (e,)
    res["preview_web"] = {n: os.path.isfile(os.path.join(WEB_DIR, n)) for n in ("viewer.js", "previewui.js")}
    res["tools"] = {n: os.path.isfile(tool(n)) for n in ("mscdec.exe", "fhm2d_tool.exe", "exvs2-json.exe")}
    try:
        load_units_db()
        res["units"] = len(STATE["units"])
    except Exception as e:
        res["units"] = "fail %r" % (e,)
    res["web"] = os.path.isfile(os.path.join(WEB_DIR, "index.html"))
    res["music"] = {n: os.path.getsize(os.path.join(WEB_DIR, "music", n)) for n in os.listdir(os.path.join(WEB_DIR, "music"))} if os.path.isdir(os.path.join(WEB_DIR, "music")) else "missing"
    try:
        js = open(os.path.join(WEB_DIR, "app.js"), encoding="utf-8").read()
        res["param_web"] = {k: (k in js) for k in ("paintParam", "paintParamFile", "paintChrSys", "openChrDocModal")}
    except Exception as e:
        res["param_web"] = "fail %r" % (e,)
    try:
        html_txt = open(os.path.join(WEB_DIR, "index.html"), encoding="utf-8").read()
        res["github_fab"] = {"id": "ghFab" in html_txt,
                             "url": "https://github.com/ChloeAstaroth/EXVS2MODTOOLS" in html_txt}
        res["modwiki_fab"] = {"id": "wikiFab" in html_txt,
                              "url": "https://exvs2mod.online/" in html_txt,
                              "dock": "fab-dock" in html_txt}
    except Exception as e:
        res["github_fab"] = "fail %r" % (e,)
    res["favicon"] = os.path.isfile(os.path.join(WEB_DIR, "favicon.ico"))
    with open(os.path.join(CFG_DIR, "selftest.json"), "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)


def main():
    if "--selftest" in sys.argv:
        selftest()
        return
    os.makedirs(CFG_DIR, exist_ok=True)
    load_units_db()
    restore_last_workspace()
    port = find_free_port()
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    srv.daemon_threads = True
    url = "http://127.0.0.1:%d/" % port
    log("server started " + url)
    threading.Thread(target=watchdog, daemon=True).start()
    if "--no-browser" not in sys.argv:
        threading.Timer(0.4, lambda: open_app_window(url)).start()
    print("EXVS2MODTOOLS UI:", url, flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
