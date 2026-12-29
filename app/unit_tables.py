"""Read resource hashes and roster membership from the selected game data."""
from pathlib import Path
import struct
import tempfile

COLUMNS = ('model', 'effect', 'sound', 'param', 'msc', 'motion')
TABLES = {
    'mapping': ('0x036B9E67', 'characteridtable/character_id_table.bin'),
    'roster': ('0xDFD38C70', 'character_list/character_list.bin'),
}


def parse(data, kind):
    magic = bytes.fromhex('a9b8abce' if kind == 'mapping' else 'a9b8abcd')
    if len(data)<32 or data[:4]!=magic or struct.unpack_from('<Q',data,8)[0]!=len(data):
        raise ValueError('数据头或文件长度不匹配')
    count, arg, stride = struct.unpack_from('<III',data,16)
    start = 32 if kind=='mapping' else 32+16*arg
    end = start+4*count
    if not 0<count<=100000 or end>len(data):
        raise ValueError('ID 数组长度无效')
    keys = [str(v[0]) for v in struct.iter_unpack('<I',data[start:end])]
    if len(set(keys))!=count:
        raise ValueError('机体 ID 重复')
    if kind=='roster':
        if not stride or end+count*stride>len(data):
            raise ValueError('机体列表记录不完整')
        return set(keys)
    if arg!=24 or end+count*arg!=len(data):
        raise ValueError('不支持的机体映射表布局')
    return {key:{field:f'0x{value:08X}' for field,value in zip(COLUMNS,row)}
            for key,row in zip(keys,struct.iter_unpack('<6I',data[end:]))}


def read(api, ws, dirs, kind):
    stem, relative = TABLES[kind]
    bases = [Path(ws)/sub/'012list' for sub in ('','com/file','com','file')]
    for base in bases:
        path = base/relative
        if path.is_file():
            return parse(path.read_bytes(),kind),str(path)
    for base in bases+[Path(p) for p in dirs]:
        path = base/(stem+'.fhm2d')
        if not path.is_file():
            continue
        with tempfile.TemporaryDirectory(dir=api.out_dir('tmp','unit-tables')) as tmp:
            dest = Path(tmp)/'table'
            rc,_,error = api.run_cmd([api.tool('fhm2d_tool.exe'),'extract',str(path),
                                      '-o',str(dest),'-t','list','-l','folder'],timeout=60)
            files = list(dest.rglob('*.bin'))
            if rc or len(files)!=1:
                raise ValueError('解包失败 '+error[-120:])
            return parse(files[0].read_bytes(),kind),str(path)
    return None,None


def build(api, ws, dirs, units):
    info = {'warnings':[]}
    tables = {}
    for kind,(stem,_) in TABLES.items():
        try:
            records,path = read(api,ws,dirs,kind)
            if not records:
                raise ValueError('未找到文件')
            tables[kind]=records
            info[kind]={'source':path,'count':len(records)}
        except (ValueError,OSError,RuntimeError,struct.error) as error:
            info['warnings'].append(f'{stem} {error}')
    rows = tables.get('mapping',{})
    roster = tables.get('roster',set())
    by_key = {u['key']:u for u in units}
    by_model = {u['packs']['model']['hash']:u for u in units if u.get('packs',{}).get('model',{}).get('hash')}
    for key,hashes in rows.items():
        if key not in by_key:
            # A matching model can supply a display name, never an ID or a resource mapping.
            hint = by_model.get(hashes['model'],{})
            unit = dict(key=key,characterId=int(key),name=hint.get('name') or '机体 '+key,
                        packName=hint.get('packName') or hashes['model'],pilot='',series='',packs={})
            units.append(unit)
            by_key[key]=unit
        u = by_key[key]
        u['mapped']=True
        for field,h in hashes.items():
            pk = u['packs'].setdefault(field,{})
            pk['hash']=h
    for u in units:
        u['listed']=u['key'] in roster
    # Suppress obsolete aliases only for the route now explicitly owned by another ID.
    claimed = {field:{row[field] for row in rows.values()} for field in COLUMNS}
    for u in units:
        if not u.get('mapped'):
            for field,pk in list(u['packs'].items()):
                if pk.get('hash') in claimed.get(field,()):
                    del u['packs'][field]
    info['matched']=len(roster.intersection(rows))
    return units,info
