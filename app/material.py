"""Read EXVS MATL 1.6 and patch only explicitly selected values."""
import hashlib
import math
import struct

# type -> label, payload format
TYPES = {0: ('整数','I'), 1: ('浮点','f'), 2: ('开关','I'), 5: ('向量','4f'),
         7: ('颜色','4f'), 11: ('贴图引用',None), 16: ('UV 变换','5f')}
STATES = {14:'采样器',17:'混合状态',18:'光栅状态'}


def inspect(data, changes=None):
    if data[:4] != b'HBSS' or data[16:24] != b'LTAM\x01\0\x06\0':
        raise ValueError('仅支持 MATL 1.6 材质文件')
    def number(pos):
        return struct.unpack_from('<Q',data,pos)[0]

    def pointer(pos):
        target = pos + number(pos)
        if target >= len(data):
            raise ValueError('材质偏移超出文件')
        return target

    def string(pos):
        start = pointer(pos)
        return data[start:data.index(b'\0',start)].decode('utf8')

    def rows(pos, stride):
        count = number(pos+8)
        start = pointer(pos)
        if start + count*stride > len(data):
            raise ValueError('材质表不完整')
        return range(start,start+stride*count,stride)

    edits = dict(changes or {})
    out = bytearray(data)
    groups = []
    for i,entry in enumerate(rows(24,32)):
        fields = []
        for j,row in enumerate(rows(entry+8,24)):
            key = '%d.%d' % (i,j)
            pid,kind = number(row),number(row+16)
            pos = pointer(row+8)
            label,fmt = TYPES.get(kind,(STATES.get(kind,'类型 %d' % kind),None))
            field = dict(key=key,id=pid,label=label,kind=kind)
            if fmt:
                values = struct.unpack_from('<'+fmt,data,pos)
                if all(map(math.isfinite,values)) and (kind != 2 or values[0] in (0,1)):
                    field['values'] = values
                    if key in edits:
                        v = edits.pop(key)
                        if not isinstance(v,list) or len(v)!=len(values) or not all(
                                type(x) in (float,int) and math.isfinite(x) for x in v):
                            raise ValueError('参数 #%d 数值无效' % pid)
                        if fmt == 'I' and (type(v[0]) != int or not 0 <= v[0] <= (1 if kind==2 else 4294967295)):
                            raise ValueError('参数 #%d 整数超出范围' % pid)
                        struct.pack_into('<'+fmt,out,pos,*v)
            elif kind == 11:
                field['text'] = string(pos)
                if key in edits:
                    text = edits.pop(key)
                    if not isinstance(text,str) or not text or '\0' in text:
                        raise ValueError('贴图引用不能为空或含空字符')
                    if '/' not in text and chr(92) not in text:
                        text = '../../textures/' + (text[:-7] if text.lower().endswith('.nutexb') else text)
                    encoded = text.encode('utf8')
                    if len(encoded)>1024:
                        raise ValueError('贴图引用过长')
                    # Redirect only the selected reference. Original strings can be shared.
                    out.extend(bytes(-len(out)%4))
                    struct.pack_into('<Q',out,pos,len(out)-pos)
                    out.extend(encoded+b'\0')
            else:
                field['raw'] = data[pos:pos+{14:56,17:44,18:28}.get(kind,4)].hex(' ')
            fields.append(field)
        groups.append(dict(name=string(entry),shader=string(entry+24),fields=fields))
    if edits:
        raise ValueError('含未知或只读参数')
    return dict(groups=groups,version=hashlib.sha256(data).hexdigest()),bytes(out)


def add_labels(data, bindings):
    """Extend the MATL entry array and clone independent payloads for new labels."""
    groups = inspect(data)[0]['groups']
    sources = {g['name']:i for i,g in enumerate(groups)}
    missing = {k:v for k,v in bindings.items() if k not in sources}
    if not missing:
        return data
    if not groups:
        raise ValueError('材质模板没有可用条目')
    def u64(pos):
        return struct.unpack_from('<Q',data,pos)[0]
    start = 24 + u64(24)
    end = start + len(groups)*32
    gap = 32*len(missing)
    out = bytearray(data[:end])+bytearray(gap)+data[end:]
    def put(pos, value):
        struct.pack_into('<Q',out,pos,value)
    def append(pos, payload):
        out.extend(bytes(-len(out)%8))
        put(pos,len(out)-pos)
        out.extend(payload)
        return len(out)-len(payload)
    put(32,len(groups)+len(missing))
    for entry in range(start,end,32):
        for pos in (entry,entry+8,entry+24):
            if u64(pos):
                put(pos,u64(pos)+gap)
    for i,(label,base) in enumerate(missing.items()):
        src = start+32*sources.get(base,0)
        dst = end+32*i
        append(dst,label.encode('utf8')+b'\0')
        if u64(src+24):
            put(dst+24,src+u64(src+24)+gap-dst)
        n = u64(src+16)
        put(dst+16,n)
        attrs = src+8+u64(src+8)
        table = append(dst+8,data[attrs:attrs+n*24])
        for j in range(n):
            old = attrs+24*j+8
            new = table+24*j+8
            kind = u64(old+8)
            payload = old+u64(old)
            if kind==11:
                text = payload+u64(payload)
                loc = append(new,bytes(8))
                append(loc,data[text:data.index(b'\0',text)+1])
            else:
                size = {0:4,1:4,2:4,5:16,7:16,14:56,16:20,17:48,18:28}.get(kind)
                if not size:
                    raise ValueError('无法复制未知参数类型 %s' % kind)
                append(new,data[payload:payload+size])
    result = bytes(out)
    check = inspect(result)[0]['groups']
    if [g['name'] for g in check]!=[g['name'] for g in groups]+list(missing):
        raise ValueError('材质标签校验失败')
    return result


def configure_slots(data, slots, profile, bindings):
    """Create independent MATL entries before applying per-slot overrides."""
    names = [s['name'] for s in slots]
    if not names or any(not n.strip() or n!=n.strip() or '\0' in n for n in names):
        raise ValueError('材质槽名称无效')
    if len(set(names))!=len(names) or not set(bindings).issubset(names):
        raise ValueError('材质槽重名或网格引用了不存在的材质')
    original_names = {g['name'] for g in inspect(data)[0]['groups']}
    keys = []
    for slot in slots:
        key = slot['name']
        if key in original_names and key!=slot['base']:
            while key in original_names or key in names or key in keys:
                key += '_'
        keys.append(key)
    expanded = add_labels(data,{k:s['base'] for k,s in zip(keys,slots)})
    groups = inspect(expanded)[0]['groups']
    indices = {g['name']:i for i,g in enumerate(groups)}
    changes = {}
    for key,slot in zip(keys,slots):
        i = indices[key]
        for key,value in slot.get('edits',{}).get(profile,{}).items():
            changes[f'{i}.{int(key)}'] = value
    _,edited = inspect(expanded,changes)
    # Keep the original payload locations. Compact only the fixed-size entry table.
    out = bytearray(edited)
    start = 24+struct.unpack_from('<Q',edited,24)[0]
    struct.pack_into('<Q',out,32,len(names))
    for j,slot in enumerate(slots):
        i = indices[keys[j]]
        src,dst = start+i*32,start+j*32
        out[dst:dst+32] = edited[src:src+32]
        for k in (0,8,24):
            rel = struct.unpack_from('<Q',edited,src+k)[0]
            if rel:
                struct.pack_into('<Q',out,dst+k,rel+src-dst)
        if keys[j]!=slot['name']:
            out.extend(bytes(-len(out)%8))
            struct.pack_into('<Q',out,dst,len(out)-dst)
            out.extend(slot['name'].encode('utf8')+b'\0')
        shader = slot.get('shaders',{}).get(profile,groups[i]['shader'])
        if shader!=groups[i]['shader']:
            if '\0' in shader:
                raise ValueError('着色器名称无效')
            out.extend(bytes(-len(out)%8))
            struct.pack_into('<Q',out,dst+24,len(out)-dst-24)
            out.extend(shader.encode('utf8')+b'\0')
    final = inspect(bytes(out))[0]['groups']
    if [g['name'] for g in final]!=names:
        raise ValueError('材质表校验失败')
    return bytes(out)
