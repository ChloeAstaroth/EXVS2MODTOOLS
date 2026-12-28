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
