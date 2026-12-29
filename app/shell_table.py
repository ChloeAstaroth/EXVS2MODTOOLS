"""SHLL model slots. File IDs are displayed in byte order as in EXVS Mod Project."""
import hashlib
import re
import struct


def inspect(data):
    if len(data) < 16 or data[:4] != b'SHLL':
        raise ValueError('缺少 SHLL 文件头')
    version, reserved, count = struct.unpack_from('<III', data, 4)
    if not count or len(data) != 16 + 32*count:
        raise ValueError('SHLL 槽位数与文件长度不符')
    slots = []
    for i in range(count):
        offset = 16 + 32*i
        ident, kind, folder, unk1, mirror = struct.unpack_from('<4sIIII', data, offset)
        if mirror != folder:
            raise ValueError('该 SHLL 的两个模型索引不同，暂不支持修改')
        slots.append(dict(source=i, modelId=ident.hex().upper(), type=kind, folder=folder, unk1=unk1))
    return dict(version=version, revision=hashlib.sha256(data).hexdigest(), slots=slots)


def uint(v):
    if type(v) is not int or not 0 <= v <= 0xffffffff:
        raise ValueError('字段必须为 0 到 4294967295 的整数')
    return v


def build(data, doc, folders):
    old = inspect(data)
    if doc.get('revision') != old['revision']:
        raise ValueError('文件已被修改，请重新加载')
    slots = doc['slots']
    if not isinstance(slots, list) or not 1 <= len(slots) <= 65535:
        raise ValueError('槽位数无效')
    if not any(s['type'] == 0 for s in slots):
        raise ValueError('必须至少有一个类型为 0 的主体')
    result = bytearray(data[:16])
    struct.pack_into('<I',result,4,uint(doc['version']))
    struct.pack_into('<I',result,12,len(slots))
    for s in slots:
        src = s.get('source')
        if src is not None and uint(src) >= len(old['slots']):
            raise ValueError('原始槽位无效')
        idx = uint(s['folder'])
        if idx not in folders:
            raise ValueError('没有对应的模型目录 #%d' % idx)
        if not re.fullmatch('[0-9a-fA-F]{8}',s['modelId']):
            raise ValueError('Model ID 必须是 8 位十六进制')
        result.extend(struct.pack('<4sIIII',bytes.fromhex(s['modelId']),uint(s['type']),
                                  idx,uint(s['unk1']),idx))
        result.extend(bytes(12) if src is None else data[36+32*src:48+32*src])
    return bytes(result)
