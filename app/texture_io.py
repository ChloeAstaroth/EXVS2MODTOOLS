"""Model texture metadata and staged NUTEXB imports."""
import os
import shutil
import struct
import tempfile
import uuid
from pathlib import Path

FORMATS = {0x400:'R8G8B8A8Unorm',0x405:'R8G8B8A8Srgb',0x480:'BC1Unorm',
           0x485:'BC1Srgb',0x490:'BC2Unorm',0x495:'BC2Srgb',0x4a0:'BC3Unorm',
           0x4a5:'BC3Srgb',0x180:'BC4Unorm',0x280:'BC5Unorm',0x4d7:'BC6H',
           0x4e0:'BC7Unorm',0x4e5:'BC7Srgb'}


def header(tail):
    if tail[-8:-4] != b' XET':
        raise ValueError('缺少 NUTEXB 文件尾')
    start = tail.rfind(b'46XT',0,len(tail)-103)
    if start < 0:
        raise ValueError('无法识别 NUTEXB 头')
    width,height,depth,fmt,_,mips = struct.unpack_from('<6I',tail,start+68)
    legacy = len(tail)-start==2156
    layers = struct.unpack_from('<I',tail,start+(92 if legacy else 96))[0]
    if not 0 < width <= 32768 or not 0 < height <= 32768:
        raise ValueError('纹理尺寸无效')
    return start,dict(width=width,height=height,format=FORMATS.get(fmt,hex(fmt)),
                      mips=mips,layers=layers,depth=depth)


def metadata(path):
    try:
        with open(path,'rb') as f:
            f.seek(max(0,os.fstat(f.fileno()).st_size-2156))
            return header(f.read())[1]
    except (OSError,ValueError,struct.error):
        return {}


def attach(api, st, model, name):
    """Register one shared file in the target model's texture sets."""
    data,rows = st['SubFileData'],st['SubFileStructure']
    if model not in api.model_tree(st)['folders'].values():
        raise ValueError('请选择目标模型')
    parent = api.find_item_node(api.parse_flat(rows),model)['parent']
    textures = {e['fileIndex']:e for e in data if e.get('fileUrl','').lower().endswith('.nutexb')}
    if any(e['fileBaseName'].casefold()==name.casefold() for e in textures.values()):
        raise ValueError('同名纹理已存在，请改名或使用替换')
    idx = max(max(e['index'],e['fileIndex']) for e in data)+1
    target = None
    for node in reversed(parent['children']):
        if node['row']['type']!='Folder' or not node['children']:
            continue
        sample = node['children'][0]['row']
        if sample.get('fileIndex') not in textures:
            continue
        branch = st['SubFileParseStructure']
        for n in api.node_path(node):
            branch = branch['children'][n]
        branch['children'].append(dict(branch['children'][0],name=str(idx)))
        node['row']['folderCount']+=1
        rows.insert(node['close'],dict(sample,fileIndex=idx,originalFileIndex=idx,Name=name))
        target = textures[sample['fileIndex']]
    if not target:
        raise ValueError('目标模型没有可添加的纹理集合')
    url = target['fileUrl'].replace('\\','/').rsplit('/',1)[0]+'/'+name+'.nutexb'
    data.append(dict(target,index=idx,fileIndex=idx,fileBaseName=name,fileUrl=url))
    st['Fhm2dTotalCount']=len(data)
    return idx,url


def preserve_layout(template, encoded):
    """Retain the game's original metadata when only the image blocks change."""
    old,old_info = header(template)
    new,new_info = header(encoded)
    if old_info!=new_info or old!=new or len(template)!=len(encoded):
        return encoded
    if len(template)-old!=112 or old_info['layers']!=1:
        return encoded
    size = struct.unpack_from('<I',template,old+100)[0]
    if size!=old-64 or template[size:old]!=encoded[size:new]:
        return encoded
    if struct.unpack_from('<I',encoded,new+100)[0]!=size:
        return encoded
    return encoded[:size]+template[size:]


def match_bc_layout(template, encoded):
    """Match EXVS linear BC metadata only for complete single-layer mip chains."""
    old,ref = header(template)
    new,info = header(encoded)
    if (len(template)-old != 112 or len(encoded)-new != 112 or
            template[-4:] != b'\x02\0\0\0' or encoded[-4:] != b'\x01\0\x02\0' or
            template[old+84:old+88] != struct.pack('<I',2) or
            encoded[new+84:new+88] != struct.pack('<I',4) or
            info['layers'] != 1 or info['depth'] != 1 or ref['layers'] != 1 or
            not ref['format'].startswith('BC') or not info['format'].startswith('BC') or
            not 1 <= info['mips'] <= 16 or new < 64):
        return encoded
    block = 8 if info['format'].startswith(('BC1','BC4')) else 16
    sizes = [block*max(1,((info['width']>>i)+3)//4)*max(1,((info['height']>>i)+3)//4)
             for i in range(info['mips'])]
    if (sum(sizes)!=new-64 or struct.unpack_from('<I',encoded,new+100)[0]!=new-64 or
            list(struct.unpack_from('<16I',encoded,new-64))!=sizes+[0]*(16-len(sizes))):
        return encoded
    return encoded[:new+84]+template[old+84:old+88]+encoded[new+88:-4]+template[-4:]


def upload(api,pack,q,raw):
    replace = q['mode']=='replace'
    if q['mode'] not in ('add','replace'):
        raise ValueError('操作错误')
    st,entry,source,_ = api.find_asset_entry(pack,int(q['index']))
    root = Path(pack['dir']).resolve()
    template = Path(source).resolve()
    template.relative_to(root)
    if template.suffix.lower()!='.nutexb':
        raise ValueError('请选择纹理模板')
    if replace:
        dst,idx = template,entry['fileIndex']
        name = template.stem
    else:
        name = api.safe_name(q['name'].strip(),'纹理名称')
        idx,url = attach(api,st,int(q['model']),name)
        dst = Path(api.resolve_url(pack['root'],url)).resolve()
        dst.relative_to(root)
        if dst.exists():
            raise ValueError('文件已经存在，未覆盖')
    if len(name.encode())>63:
        raise ValueError('纹理名称最多 63 字节')
    with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
        out = Path(tmp)/(name+'.nutexb')
        if raw.startswith(b'\x89PNG\r\n\x1a\n'):
            meta = metadata(template)
            if meta.get('layers')!=1 or meta.get('depth')!=1:
                raise ValueError('请选择普通二维纹理模板，立方体贴图请使用 NUTEXB')
            png = Path(tmp)/'input.png'
            png.write_bytes(raw)
            rc,msg,err = api.run_cmd([api.tool('fhm2d_tool.exe'),'texture-from-png',str(png),
                                      '--like',source,'--output',str(out)],timeout=240)
            if rc or not out.exists():
                raise ValueError('PNG 编码失败 '+(err or msg)[-350:])
            reference = template.read_bytes()
            encoded = match_bc_layout(reference,out.read_bytes())
            out.write_bytes(preserve_layout(reference,encoded) if replace else encoded)
        else:
            pos,new = header(raw)
            if replace and new['layers']!=metadata(template).get('layers'):
                raise ValueError('纹理层数不同，无法替换')
            out.write_bytes(raw[:pos+4]+name.encode().ljust(64,b'\0')+raw[pos+68:])
        info=metadata(out)
        if not info:
            raise ValueError('无法读取输出纹理')
        rc,msg,err=api.run_cmd([api.tool('fhm2d_tool.exe'),'texture-png',str(out),
                                '--output',tmp],timeout=180)
        if rc or not (Path(tmp)/(name+'.png')).is_file():
            raise ValueError('纹理解码校验失败 '+(err or msg)[-300:])
        backup=Path(api.out_dir('backup','002chara',pack['packName'],'texture',uuid.uuid4().hex))
        if replace:
            shutil.copy2(dst,backup/dst.name)
            os.replace(out,dst)
        else:
            shutil.copy2(pack['structure'],backup/'structure.json')
            os.rename(out,dst)
            try:
                api.save_structure(pack['structure'],st)
            except Exception:
                os.replace(dst,out)
                raise
        return dict(ok=True,fileIndex=idx,name=name,backup=api.rel_ws(str(backup)),**info)
