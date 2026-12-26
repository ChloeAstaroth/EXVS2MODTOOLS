"""EXVS2 镜头表 (camera/parameters/*.vgsht2) 的解析、编辑、导入导出。

格式说明（参考 EXVS Mod Project）：
  param binary: 32 字节头 (magic 0xCDABB8A9, file_size, entry_count, command_count,
  entry_size=220, ...) → 列哈希数组 (u32×N) → 列描述 (offset, flags, kind)×N →
  行 ID 数组 (u32×rows，升序) → 每行 220 字节 → 尾部数据（镜头表为空）。
  kind: 5 = f32（NaN 表示继承/未用），1 / 2 = 32 位无符号整数。
  一个"镜头"(clip) = 共享同一 CAMERA_NAME 哈希的若干行，按 CAMERA_DATA_NUM 排序，
  每一行是一个分镜(shot)。
"""

import math
import re
import struct
import zlib

MAGIC = 0xCDABB8A9
HEADER_SIZE = 0x20
ENTRY_SIZE = 220
FAMILIES = ["00system", "01waza", "02winlose", "03cpubattle"]

CLIP_HASH = 0x980ABFA6
SORT_KEY = 0xE52F114D
DURATION = 0x42ACFE7D
CAMERA_TYPE = 0x4AF79689

MAX_SHOTS = 19  # 运行时单个镜头最多 19 个分镜（20 会 bad_alloc）


class CameraError(RuntimeError):
    pass


def _F(group, name, h, kind, label, hint=None, ro=False):
    return {
        "group": group,
        "name": name,
        "hash": h,
        "kind": kind,
        "label": label,
        "hint": hint,
        "ro": ro,
    }


FIELDS = [
    # ---- 基本
    _F("基本", "CAMERA_NAME", 0x980ABFA6, 1, "镜头哈希 (CAMERA_NAME)", "同一哈希的所有行属于同一个镜头", True),
    _F("基本", "CAMERA_DATA_NUM", 0xE52F114D, 1, "排序号 (CAMERA_DATA_NUM)", "同一镜头内按此值从小到大播放", True),
    _F("基本", "CAMERA_TYPE", 0x4AF79689, 1, "镜头类型 (CAMERA_TYPE)", "首分镜类型；0=普通/后续分镜，3=胜负镜头首镜（不做场景遮挡检测）等"),
    _F("基本", "FRAME", 0x42ACFE7D, 5, "持续帧数 (FRAME)"),
    _F("基本", "CAMERA_MOTION_NAME", 0xC488848F, 1, "镜头动作名哈希 (CAMERA_MOTION_NAME)", "非 0 时引用镜头动作；原版全部为 0"),
    _F("基本", "PIVOT_MOVE", 0xDC16B398, 1, "注视点跟随模式 (PIVOT_MOVE)", "0=每帧重新解析注视原点"),
    _F("基本", "REF_TYPE", 0x9C5FA5E6, 1, "注视原点 (REF_TYPE)", "1=机体与目标中点，2=机体，3=目标"),
    _F("基本", "DIR_TYPE", 0x796CB7B3, 1, "朝向基准 (DIR_TYPE)", "1/2=朝目标，3/4=按机体朝向"),
    _F("基本", "DIST_TYPE", 0xF7CB1B33, 1, "距离倍率模式 (DIST_TYPE)", "1=距离按取景距离的倍数计算"),
    # ---- 俯仰 X_ROT
    _F("俯仰 X_ROT（pitch）", "START_X_ROT", 0x215E1F85, 5, "起始角度 V0 (度)"),
    _F("俯仰 X_ROT（pitch）", "END_X_ROT", 0xEC55CE76, 5, "结束角度 V1 (度)"),
    _F("俯仰 X_ROT（pitch）", "VEL_START_X_ROT", 0x9DABE9FF, 5, "起始速度 V2"),
    _F("俯仰 X_ROT（pitch）", "VEL_END_X_ROT", 0x90CAE2FB, 5, "结束速度 V3"),
    _F("俯仰 X_ROT（pitch）", "INTERPOL_TYPE_X_ROT", 0xFD0C46C8, 1, "插值类型 Mode", "缓动枚举 0..8（运行时重映射为 0,0,1,2,6,7,8）"),
    # ---- 偏航 Y_ROT
    _F("偏航 Y_ROT（yaw）", "START_Y_ROT", 0x1C3E3635, 5, "起始角度 V0 (度)"),
    _F("偏航 Y_ROT（yaw）", "END_Y_ROT", 0xD135E7C6, 5, "结束角度 V1 (度)"),
    _F("偏航 Y_ROT（yaw）", "VEL_START_Y_ROT", 0xA0CBC04F, 5, "起始速度 V2"),
    _F("偏航 Y_ROT（yaw）", "VEL_END_Y_ROT", 0xADAACB4B, 5, "结束速度 V3"),
    _F("偏航 Y_ROT（yaw）", "INTERPOL_TYPE_Y_ROT", 0xC06C6F78, 1, "插值类型 Mode", "缓动枚举 0..8"),
    # ---- 翻滚 Z_ROT
    _F("翻滚 Z_ROT（roll）", "START_Z_ROT", 0x5B9E4CE5, 5, "起始角度 V0 (度)"),
    _F("翻滚 Z_ROT（roll）", "END_Z_ROT", 0x96959D16, 5, "结束角度 V1 (度)"),
    _F("翻滚 Z_ROT（roll）", "VEL_START_Z_ROT", 0xE76BBA9F, 5, "起始速度 V2"),
    _F("翻滚 Z_ROT（roll）", "VEL_END_Z_ROT", 0xEA0AB19B, 5, "结束速度 V3"),
    _F("翻滚 Z_ROT（roll）", "INTERPOL_TYPE_Z_ROT", 0x87CC15A8, 1, "插值类型 Mode", "缓动枚举 0..8"),
    # ---- 距离 DIST
    _F("距离 DIST（与注视点的距离）", "START_DIST", 0x749B8F0E, 5, "起始距离 V0"),
    _F("距离 DIST（与注视点的距离）", "END_DIST", 0xA84CEFFB, 5, "结束距离 V1"),
    _F("距离 DIST（与注视点的距离）", "VEL_START_DIST", 0xE7EEEFBF, 5, "起始速度 V2"),
    _F("距离 DIST（与注视点的距离）", "VEL_END_DIST", 0xEB8FD535, 5, "结束速度 V3"),
    _F("距离 DIST（与注视点的距离）", "INTERPOL_TYPE_DIST", 0xF0CF0D20, 1, "插值类型 Mode", "缓动枚举 0..8"),
    # ---- 视场角 FOV
    _F("视场角 FOV（field of view）", "START_FOV", 0x00836396, 5, "起始视场角 V0 (度)"),
    _F("视场角 FOV（field of view）", "END_FOV", 0x01EE59B8, 5, "结束视场角 V1 (度)"),
    _F("视场角 FOV（field of view）", "VEL_START_FOV", 0x7C1C4F1B, 5, "起始速度 V2"),
    _F("视场角 FOV（field of view）", "VEL_END_FOV", 0xAB3DFDD0, 5, "结束速度 V3"),
    _F("视场角 FOV（field of view）", "INTERPOL_TYPE_FOV", 0xEA409385, 1, "插值类型 Mode", "缓动枚举 0..8"),
    # ---- 注视点偏移
    _F("注视点偏移（相对注视原点）", "REF_OFFSET_START_X", 0xA50831E5, 5, "X 起始偏移"),
    _F("注视点偏移（相对注视原点）", "REF_OFFSET_END_X", 0xE62932A7, 5, "X 结束偏移"),
    _F("注视点偏移（相对注视原点）", "REF_OFFSET_START_Y", 0xD20F0173, 5, "Y 起始偏移（向上）"),
    _F("注视点偏移（相对注视原点）", "REF_OFFSET_END_Y", 0x912E0231, 5, "Y 结束偏移"),
    _F("注视点偏移（相对注视原点）", "REF_OFFSET_START_Z", 0x4B0650C9, 5, "Z 起始偏移（向前）"),
    _F("注视点偏移（相对注视原点）", "REF_OFFSET_END_Z", 0x0827538B, 5, "Z 结束偏移"),
    _F("注视点偏移（相对注视原点）", "INTERPOL_TYPE_REF_OFFSET", 0x37FC285F, 1, "偏移插值类型", "缓动枚举 0..8"),
    # ---- 衔接过渡
    _F("镜头衔接 / 过渡", "START_INTERPOLATE_FRAME", 0x8ED5B1E3, 5, "开头混合帧数"),
    _F("镜头衔接 / 过渡", "START_INTERPOLATE_TYPE", 0xCF73B129, 1, "开头混合类型"),
    _F("镜头衔接 / 过渡", "END_INTERPOLATE_FRAME", 0xC27FA594, 5, "结尾混合帧数"),
    _F("镜头衔接 / 过渡", "END_INTERPOLATE_TYPE", 0x0C779808, 1, "结尾混合类型"),
    _F("镜头衔接 / 过渡", "ROT_START_FRAME", 0x40B88DD7, 2, "旋转起始帧"),
    _F("镜头衔接 / 过渡", "ROT_END_FRAME", 0xC52DEBE5, 2, "旋转结束帧"),
    # ---- 标志 / 其他
    _F("标志 / 其他", "START_FLAG", 0x2413B463, 1, "起始标志 (START_FLAG)"),
    _F("标志 / 其他", "END_FLAG", 0xF8C4D496, 1, "结束标志 (END_FLAG)"),
    _F("标志 / 其他", "END_FLAG_DIST", 0x577FE40F, 2, "距离结束标志 (END_FLAG_DIST)"),
    _F("标志 / 其他", "EXE_DIST", 0x671E95AA, 2, "执行距离 (EXE_DIST)"),
    _F("标志 / 其他", "HIT_SLOW", 0x41436715, 1, "受击减速镜头 (HIT_SLOW)", "名称推断，行为未证实"),
    _F("标志 / 其他", "CHARA", 0x7FDF0C71, 1, "机体条件 (CHARA)"),
    _F("标志 / 其他", "DIR_FIX", 0xE4DE8A17, 1, "固定朝向 (DIR_FIX)", "胜负镜头全部为 1"),
    _F("标志 / 其他", "UNK_99533970", 0x99533970, 1, "未知字段 0x99533970", "遮挡时切换侧翻 / 取消镜头；仅推断"),
]

FIELD_BY_HASH = {f["hash"]: f for f in FIELDS}
FIELD_BY_NAME = {f["name"]: f for f in FIELDS}


def fields_meta():
    return [
        {
            "name": f["name"],
            "hash": "0x%08X" % f["hash"],
            "kind": f["kind"],
            "group": f["group"],
            "label": f["label"],
            "hint": f.get("hint") or "",
            "ro": bool(f.get("ro")),
        }
        for f in FIELDS
    ]


def _field_for_key(key):
    if isinstance(key, str):
        k = key.strip()
        if k in FIELD_BY_NAME:
            return FIELD_BY_NAME[k]
        ku = k.upper()
        if ku in FIELD_BY_NAME:
            return FIELD_BY_NAME[ku]
        if re.fullmatch(r"0[xX][0-9a-fA-F]{1,8}", k):
            h = int(k, 16)
            f = FIELD_BY_HASH.get(h)
            return f if f else {"group": "其他", "name": "UNK_%08X" % h, "hash": h, "kind": None, "label": "未知列 0x%08X" % h, "hint": None, "ro": False}
        m = re.fullmatch(r"UNK_([0-9A-Fa-f]{8})", k)
        if m:
            h = int(m.group(1), 16)
            f = FIELD_BY_HASH.get(h)
            return f if f else {"group": "其他", "name": "UNK_%08X" % h, "hash": h, "kind": None, "label": "未知列 0x%08X" % h, "hint": None, "ro": False}
    return None


def clip_hash_from_text(text):
    s = ("" if text is None else str(text)).strip()
    if not s:
        raise CameraError("缺少镜头哈希")
    if s.lower().startswith("0x"):
        return int(s, 16) & 0xFFFFFFFF
    if re.fullmatch(r"\d+", s):
        return int(s) & 0xFFFFFFFF
    return zlib.crc32(s.encode("utf-8")) & 0xFFFFFFFF


# ---------------------------------------------------------------- table io


def parse_table(data):
    if len(data) < HEADER_SIZE:
        raise CameraError("文件过小，不是镜头表")
    magic, unk04, file_size, unk0c, count, cmdcnt, esize, unk1c = struct.unpack_from("<8I", data, 0)
    if magic != MAGIC:
        raise CameraError("镜头表 magic 不正确: 0x%08X（应为 0x%08X）" % (magic, MAGIC))
    if esize != ENTRY_SIZE:
        raise CameraError("镜头表行大小 %d，应为 %d" % (esize, ENTRY_SIZE))
    hash_base = HEADER_SIZE
    spec_base = hash_base + cmdcnt * 4
    ids_base = spec_base + cmdcnt * 12
    rows_base = ids_base + count * 4
    rows_end = rows_base + count * ENTRY_SIZE
    if rows_end > len(data):
        raise CameraError("镜头表数据不完整：需要 %d 字节，实际 %d" % (rows_end, len(data)))
    hashes = list(struct.unpack_from("<%dI" % cmdcnt, data, hash_base)) if cmdcnt else []
    specs = []
    for i in range(cmdcnt):
        off, flags, kind = struct.unpack_from("<III", data, spec_base + i * 12)
        if off + 4 > ENTRY_SIZE:
            raise CameraError("列 0x%08X 的偏移 0x%X 超出 220 字节行" % (hashes[i], off))
        if kind not in (1, 2, 5):
            raise CameraError("列 0x%08X 的类型 %d 不受支持" % (hashes[i], kind))
        specs.append({"hash": hashes[i], "offset": off, "flags": flags, "kind": kind})
    ids = list(struct.unpack_from("<%dI" % count, data, ids_base)) if count else []
    if any(a >= b for a, b in zip(ids, ids[1:])):
        raise CameraError("行 ID 不是升序排列（可能不是镜头表）")
    rows = [bytes(data[rows_base + i * ENTRY_SIZE: rows_base + (i + 1) * ENTRY_SIZE]) for i in range(count)]
    trailing = bytes(data[rows_end:])
    tbl = {
        "magic": magic,
        "unk04": unk04,
        "file_size": file_size,
        "unk0c": unk0c,
        "unk1c": unk1c,
        "hashes": hashes,
        "specs": specs,
        "ids": ids,
        "rows": rows,
        "trailing": trailing,
    }
    have = {s["hash"] for s in specs}
    for nm, req in (("CAMERA_NAME", CLIP_HASH), ("CAMERA_DATA_NUM", SORT_KEY), ("FRAME", DURATION), ("CAMERA_TYPE", CAMERA_TYPE)):
        if req not in have:
            raise CameraError("镜头表缺少必需列 %s (0x%08X)" % (nm, req))
    return tbl


def clone_table(tbl):
    return {
        "magic": tbl["magic"],
        "unk04": tbl["unk04"],
        "file_size": tbl["file_size"],
        "unk0c": tbl["unk0c"],
        "unk1c": tbl["unk1c"],
        "hashes": list(tbl["hashes"]),
        "specs": [dict(s) for s in tbl["specs"]],
        "ids": list(tbl["ids"]),
        "rows": list(tbl["rows"]),
        "trailing": tbl["trailing"],
    }


def build_table(tbl):
    order = sorted(range(len(tbl["rows"])), key=lambda i: (tbl["ids"][i], i))
    ids = [tbl["ids"][i] for i in order]
    rows = [tbl["rows"][i] for i in order]
    if len(set(ids)) != len(ids):
        raise CameraError("行 ID 有重复，无法保存")
    if any(x == 0 for x in ids):
        raise CameraError("行 ID 不能为 0")
    specs = tbl["specs"]
    cmdcnt = len(specs)
    count = len(ids)
    size = HEADER_SIZE + cmdcnt * 16 + count * (4 + ENTRY_SIZE) + len(tbl["trailing"])
    out = bytearray()
    out += struct.pack("<8I", tbl["magic"] or MAGIC, tbl["unk04"], size, tbl["unk0c"], count, cmdcnt, ENTRY_SIZE, tbl["unk1c"])
    if cmdcnt:
        out += struct.pack("<%dI" % cmdcnt, *[s["hash"] for s in specs])
        for s in specs:
            out += struct.pack("<III", s["offset"], s["flags"], s["kind"])
    if count:
        out += struct.pack("<%dI" % count, *ids)
    out += b"".join(rows)
    out += tbl["trailing"]
    if len(out) != size:
        raise CameraError("内部错误：镜头表长度计算不一致")
    return bytes(out)


# ---------------------------------------------------------------- values


def _short_f32(v):
    if v != v or math.isinf(v):
        return None
    bits = struct.pack("<f", v)
    if v == 0.0:
        return -0.0 if bits[3] & 0x80 else 0.0
    for p in range(1, 10):
        s = "%.*g" % (p, v)
        try:
            if struct.pack("<f", float(s)) == bits:
                return float(s)
        except Exception:
            break
    return v


def _specs_by_hash(tbl):
    return {s["hash"]: s for s in tbl["specs"]}


def _read_value(row, spec):
    if spec["kind"] == 5:
        v = struct.unpack_from("<f", row, spec["offset"])[0]
        return _short_f32(v)
    return struct.unpack_from("<I", row, spec["offset"])[0]


def values_of_row(tbl, row):
    vals = {}
    for s in tbl["specs"]:
        f = FIELD_BY_HASH.get(s["hash"])
        key = f["name"] if f else "UNK_%08X" % s["hash"]
        vals[key] = _read_value(row, s)
    return vals


def _clip_int(row, tbl):
    s = _specs_by_hash(tbl)[CLIP_HASH]
    return struct.unpack_from("<I", row, s["offset"])[0]


def _sort_int(row, tbl):
    s = _specs_by_hash(tbl)[SORT_KEY]
    return struct.unpack_from("<I", row, s["offset"])[0]


def clip_rows(tbl, clip_hash):
    by = _specs_by_hash(tbl)
    cs, ks = by[CLIP_HASH], by[SORT_KEY]
    out = []
    for i, row in enumerate(tbl["rows"]):
        if struct.unpack_from("<I", row, cs["offset"])[0] == clip_hash:
            out.append((struct.unpack_from("<I", row, ks["offset"])[0], tbl["ids"][i], i))
    out.sort(key=lambda x: (x[0], x[1]))
    return out


def list_clips(tbl, family):
    by = _specs_by_hash(tbl)
    cs, ks, ds, ts = by[CLIP_HASH], by[SORT_KEY], by[DURATION], by[CAMERA_TYPE]
    groups = {}
    for row in tbl["rows"]:
        clip = struct.unpack_from("<I", row, cs["offset"])[0]
        sk = struct.unpack_from("<I", row, ks["offset"])[0]
        dur = struct.unpack_from("<f", row, ds["offset"])[0]
        ctype = struct.unpack_from("<I", row, ts["offset"])[0]
        g = groups.get(clip)
        if g is None:
            g = groups[clip] = {"shots": 0, "frames": 0.0, "min": sk, "max": sk, "firstType": ctype, "firstSort": sk}
        g["shots"] += 1
        if math.isfinite(dur):
            g["frames"] += dur
        if sk < g["min"]:
            g["min"] = sk
        if sk > g["max"]:
            g["max"] = sk
        if sk < g["firstSort"]:
            g["firstSort"] = sk
            g["firstType"] = ctype
    out = []
    for clip, g in groups.items():
        out.append(
            {
                "family": family,
                "clipHash": "0x%08X" % clip,
                "shots": g["shots"],
                "frames": round(g["frames"], 3),
                "dataNumMin": g["min"],
                "dataNumMax": g["max"],
                "firstType": g["firstType"],
            }
        )
    out.sort(key=lambda x: (x["dataNumMin"], x["clipHash"]))
    return out


def get_clip(tbl, clip_hash, family=None):
    rows = clip_rows(tbl, clip_hash)
    if not rows:
        raise CameraError("该镜头表中没有哈希为 0x%08X 的镜头" % clip_hash)
    shots = []
    frames = 0.0
    for idx, (sk, rid, ri) in enumerate(rows):
        vals = values_of_row(tbl, tbl["rows"][ri])
        fr = vals.get("FRAME")
        if isinstance(fr, (int, float)):
            frames += fr
        shots.append({"rowId": "0x%08X" % rid, "dataNum": sk, "values": vals})
    return {"family": family, "clipHash": "0x%08X" % clip_hash, "shots": shots, "shotCount": len(shots), "frames": round(frames, 3)}


# ---------------------------------------------------------------- editing


def _write_value(raw, spec, value, label):
    if spec["kind"] == 5:
        if value is None or value == "":
            v = float("nan")
        elif isinstance(value, str):
            s = value.strip().lower()
            if s in ("nan", "null", "inherit", "继承", "none"):
                v = float("nan")
            else:
                try:
                    v = float(value)
                except Exception:
                    raise CameraError("%s 需要是数字（或留空表示 NaN 继承）: %r" % (label, value))
        elif isinstance(value, bool):
            raise CameraError("%s 需要是数字" % label)
        else:
            v = float(value)
        if math.isinf(v):
            raise CameraError("%s 不支持无穷大" % label)
        struct.pack_into("<f", raw, spec["offset"], v)
    else:
        if isinstance(value, bool):
            raise CameraError("%s 需要是整数" % label)
        if value is None or value == "":
            raise CameraError("%s 需要是整数" % label)
        try:
            if isinstance(value, str):
                iv = int(value.strip(), 0)
            elif isinstance(value, float):
                if value != int(value):
                    raise ValueError
                iv = int(value)
            else:
                iv = int(value)
        except Exception:
            raise CameraError("%s 需要是整数（支持 0x 十六进制）: %r" % (label, value))
        if not (0 <= iv <= 0xFFFFFFFF):
            raise CameraError("%s 超出 32 位无符号整数范围: %s" % (label, value))
        struct.pack_into("<I", raw, spec["offset"], iv)


def apply_edits(tbl, clip_hash, edits):
    by = _specs_by_hash(tbl)
    id_to_idx = {rid: i for i, rid in enumerate(tbl["ids"])}
    changed = 0
    for ed in edits or []:
        try:
            rid = int(ed.get("rowId"), 0) if isinstance(ed.get("rowId"), str) else int(ed.get("rowId") or 0)
        except Exception:
            raise CameraError("无效的行 ID: %r" % (ed.get("rowId"),))
        if rid not in id_to_idx:
            raise CameraError("找不到行 0x%08X" % rid)
        i = id_to_idx[rid]
        row = tbl["rows"][i]
        if _clip_int(row, tbl) != clip_hash:
            raise CameraError("行 0x%08X 不属于镜头 0x%08X" % (rid, clip_hash))
        raw = bytearray(row)
        for key, val in (ed.get("values") or {}).items():
            field = _field_for_key(key)
            if field is None:
                raise CameraError("未知字段: %s" % key)
            spec = by.get(field["hash"])
            if spec is None:
                raise CameraError("镜头表里没有字段 %s (0x%08X)" % (field["name"], field["hash"]))
            if field.get("ro"):
                raise CameraError("%s 为只读字段（镜头哈希 / 排序号不可直接修改）" % field["label"])
            _write_value(raw, spec, val, field["label"])
        new = bytes(raw)
        if new != row:
            tbl["rows"][i] = new
            changed += 1
    return changed


# ---------------------------------------------------------------- export / import


def export_payload(tbl, family, clip_hash):
    d = get_clip(tbl, clip_hash, family)
    return {
        "tool": "EXVSMOD",
        "kind": "camera-clip",
        "version": 1,
        "family": family,
        "clipHash": d["clipHash"],
        "shots": [{"dataNum": s["dataNum"], "rowId": s["rowId"], "values": s["values"]} for s in d["shots"]],
    }


def _gen_row_id(seed, shot_no, used):
    base = "%s_%d" % (seed, shot_no)
    rid = zlib.crc32(base.encode("utf-8")) & 0xFFFFFFFF
    n = 1
    while rid == 0 or rid in used:
        rid = zlib.crc32(("%s_%d" % (base, n)).encode("utf-8")) & 0xFFFFFFFF
        n += 1
    return rid


def import_clip(tbl, payload, family, mode, clip_hash, name=None):
    if not isinstance(payload, dict):
        raise CameraError("镜头 JSON 格式不正确")
    shots_in = payload.get("shots")
    if not isinstance(shots_in, list) or not shots_in:
        raise CameraError("镜头 JSON 里没有 shots 分镜列表")
    if len(shots_in) > MAX_SHOTS:
        raise CameraError("一个镜头最多 %d 个分镜，当前 JSON 有 %d 个" % (MAX_SHOTS, len(shots_in)))
    if mode not in ("new", "replace"):
        raise CameraError("未知导入模式: " + str(mode))
    by = _specs_by_hash(tbl)
    for nm, req in (("CAMERA_NAME", CLIP_HASH), ("CAMERA_DATA_NUM", SORT_KEY), ("FRAME", DURATION), ("CAMERA_TYPE", CAMERA_TYPE)):
        if req not in by:
            raise CameraError("镜头表缺少必需列 %s" % nm)
    old = clip_rows(tbl, clip_hash)
    if mode == "replace" and not old:
        raise CameraError("目标镜头表 %s 中没有镜头 0x%08X，无法覆盖" % (family, clip_hash))
    if mode == "new" and old:
        raise CameraError("目标镜头表 %s 中已存在镜头 0x%08X" % (family, clip_hash))
    max_data = max((_sort_int(r, tbl) for r in tbl["rows"]), default=0)
    old_sort = [o[0] for o in old]
    used_ids = set(tbl["ids"])
    if mode == "replace":
        used_ids -= {o[1] for o in old}
    seed = name or ("%08X" % clip_hash)
    new_rows, new_ids, new_sorts = [], [], []
    for i, shot in enumerate(shots_in):
        vals = shot.get("values") if isinstance(shot, dict) else None
        if not isinstance(vals, dict):
            raise CameraError("第 %d 个分镜缺少 values" % (i + 1))
        raw = bytearray(ENTRY_SIZE)
        for s in tbl["specs"]:
            if s["kind"] == 5:
                struct.pack_into("<f", raw, s["offset"], float("nan"))
            else:
                struct.pack_into("<I", raw, s["offset"], 0)
        for key, val in vals.items():
            field = _field_for_key(key)
            if field is None:
                raise CameraError("第 %d 个分镜含未知字段: %s" % (i + 1, key))
            spec = by.get(field["hash"])
            if spec is None:
                raise CameraError("镜头表里没有字段 %s (0x%08X)" % (field["name"], field["hash"]))
            if field["hash"] in (CLIP_HASH, SORT_KEY):
                continue
            _write_value(raw, spec, val, "第 %d 分镜 %s" % (i + 1, field["label"]))
        if mode == "replace":
            sk = old_sort[i] if i < len(old_sort) else (max(old_sort) + 1 + (i - len(old_sort) + 1))
        else:
            sk = max_data + 1 + i
        struct.pack_into("<I", raw, by[SORT_KEY]["offset"], sk)
        struct.pack_into("<I", raw, by[CLIP_HASH]["offset"], clip_hash)
        rid = None
        if mode == "replace":
            cand = shot.get("rowId")
            try:
                rv = int(cand, 0) if isinstance(cand, str) else int(cand or 0)
            except Exception:
                rv = 0
            if rv and rv not in used_ids and rv != 0:
                rid = rv
        if rid is None:
            rid = _gen_row_id(seed, i + 1, used_ids)
        used_ids.add(rid)
        new_rows.append(bytes(raw))
        new_ids.append(rid)
        new_sorts.append(sk)
    if mode == "replace":
        old_ids = {o[1] for o in old}
        keep = [i for i in range(len(tbl["rows"])) if tbl["ids"][i] not in old_ids]
        tbl["rows"] = [tbl["rows"][i] for i in keep]
        tbl["ids"] = [tbl["ids"][i] for i in keep]
    tbl["rows"].extend(new_rows)
    tbl["ids"].extend(new_ids)
    return {
        "family": family,
        "clipHash": "0x%08X" % clip_hash,
        "mode": mode,
        "shots": len(new_rows),
        "dataNums": new_sorts,
        "dataNumRange": [min(new_sorts), max(new_sorts)],
    }
