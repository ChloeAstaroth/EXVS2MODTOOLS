"""Model group import for the EXVS character folder layout."""
import copy
import json
import math
import os
import re
import shutil
import tempfile
import uuid
from pathlib import Path

import material
import preview
import vs_mesh
import texture_io


def stage_legacy(pack, st, tmp, api):
    """Repair old FBX imports in a disposable copy, leaving the workspace intact."""
    base = Path(pack['dir']).resolve()
    paths = [Path(api.resolve_url(pack['root'],e['fileUrl'])).resolve()
             for e in st['SubFileData'] if e.get('fileUrl')]
    upgrades = []
    for path in paths:
        if path.suffix.lower()=='.numshb' and path.is_relative_to(base) and vs_mesh.minimal(path.read_bytes()):
            upgrades.append(path)
    if not upgrades:
        return pack['structure']
    dst = Path(tmp)/base.name
    if base.parent != Path(pack['root']).resolve() or any(not p.is_relative_to(base) for p in paths):
        raise ValueError('旧模型含外部引用，请重新导入后再打包')
    for path in paths:
        target = dst/path.relative_to(base)
        target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(path,target)
    textures = {p.stem.casefold():dst/p.relative_to(base) for p in paths if p.suffix.lower()=='.nutexb'}
    backup = Path(api.ws_root())/'EXVSMOD'/'backup'/'002chara'/base.name/'model-replace'
    for path in upgrades:
        target = dst/path.relative_to(base)
        candidates = [d/path.name for d in backup.iterdir() if (d/path.name).is_file()] if backup.is_dir() else []
        template = next((p for p in sorted(candidates,key=lambda p:p.stat().st_mtime)
                         if not vs_mesh.minimal(p.read_bytes())),None)
        vs_mesh.upgrade(target,template)
        for mat in target.parent.glob('*.numatb'):
            data = mat.read_bytes()
            fields = [f for g in material.inspect(data)[0]['groups'] for f in g['fields'] if f['kind']==11]
            changes = {f['key']:f['text'] for f in fields if f['text'].casefold() in textures}
            if changes:
                mat.write_bytes(material.inspect(data,changes)[1])
    # Early PNG imports wrote 1.2 even for a 2.0 BC texture set.
    refs = {}
    for tex in textures.values():
        with tex.open('rb') as f:
            f.seek(max(0,tex.stat().st_size-2156))
            tail = f.read()
        if tail[-4:]==bytes((2,0,0,0)):
            info = texture_io.metadata(tex)
            if info and info['layers']==1 and info['format'].startswith('BC'):
                refs[info['format']] = tail
    for tex in textures.values():
        fmt = (texture_io.metadata(tex) or {}).get('format')
        if fmt in refs:
            raw = tex.read_bytes()
            fixed = texture_io.match_bc_layout(refs[fmt],raw)
            if fixed!=raw:
                tex.write_bytes(fixed)
    structure = Path(tmp)/Path(pack['structure']).name
    shutil.copyfile(pack['structure'],structure)
    return str(structure)


def analyze(data, ext, cache, tools, run):
    if ext not in ('.fbx','.dae') or not data:
        raise ValueError('请选择 FBX 或 DAE 模型')
    options = [Path('F:/VRChatTools/blender-4.2.9-windows-x64/blender.exe')]
    options.extend(sorted(Path('C:/Program Files/Blender Foundation').glob('Blender */blender.exe'),reverse=True))
    options.append(Path('F:/SteamLibrary/steamapps/common/Blender/blender.exe'))
    if shutil.which('blender.exe'):
        options.append(Path(shutil.which('blender.exe')))
    exe = next((p for p in options if p.is_file()),None)
    if not exe:
        raise ValueError('转换需要安装 Blender，DAE 推荐使用 4.2 LTS')
    token = uuid.uuid4().hex
    target = Path(cache)/(token+'.json')
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        path = Path(tmp)/('source'+ext)
        path.write_bytes(data)
        result = Path(tmp)/'model.json'
        rc,out,err = run([str(exe),'-b','--factory-startup','--disable-autoexec','--python-exit-code','1',
                          '-P',str(Path(tools)/'read_geometry.py'),'--',str(path),str(result)])
        if rc or not result.is_file():
            raise ValueError('Blender 无法读取模型 '+(out+err)[-460:])
        doc = json.loads(result.read_text(encoding='utf8'))
        if not doc['meshes']:
            raise ValueError('没有可转换的三角网格')
        os.replace(result,target)
    return dict(token=token,bones=doc['bones'],meshes=[dict(name=m['name'],count=len(m['vertices'])) for m in doc['meshes']])


def convert(doc, options, template, output, name):
    import numpy as np
    import ssbh_data_py as ss
    m = ss.mesh_data
    scale = float(options['scale'])
    if not 0 < scale <= 100000:
        raise ValueError('缩放必须大于 0 且不超过 100000')
    axis = options['axis']
    def orient(v):
        x,y,z = v
        return {'Y':(x,z,-y),'Z':(x,y,z),'X':(z,x,y)}[axis]
    mesh = m.MeshData(1,8)
    mdl = ss.modl_data.read_modl(str(template))
    old = template.stem
    bones = preview._inspect(str(next(template.parent.glob('*.nusktb'))),False,None)['bones']
    names = {b['name'] for b in bones}
    bindings = {}
    entries,objects = [],[]
    for item in options['parts']:
        src = doc['meshes'][item['index']]
        label = item['material'].strip()
        if not label or '\0' in label:
            raise ValueError('Material Label 不能为空或含空字符')
        bindings.setdefault(label,item.get('base') or mdl.entries[0].material_label)
        mesh_name = item['name'].strip()
        if not mesh_name or '\0' in mesh_name:
            raise ValueError('网格名称无效')
        sub = sum(o.name==mesh_name for o in objects)
        obj = m.MeshObjectData(mesh_name,sub)
        obj.vertex_indices = np.array(src['indices'],np.uint32)
        pos,normal,uv,weights = [],[],[],{}
        for i,(p,n,t,influences) in enumerate(src['vertices']):
            pos.append([v*scale for v in orient(p)])
            normal.append(orient(n))
            uv.append([t[0],1-t[1] if options['flip'] else t[1]])
            used = sorted(((w,k) for k,w in influences.items() if k in names),reverse=True)[:4] or [(1,bones[0]['name'])]
            for w,k in used:
                weights.setdefault(k,[]).append(m.VertexWeight(i,w/sum(a for a,_ in used)))
        def attr(label, array):
            a = np.asarray(array,dtype=np.float32)
            if not np.isfinite(a).all():
                raise ValueError('模型坐标无效')
            return [m.AttributeData(label,a)]
        obj.positions = attr('Position0',pos)
        obj.normals = attr('Normal0',normal)
        obj.texture_coordinates = attr('TextureCoordinate0',uv)
        obj.bone_influences = [m.BoneInfluence(k,v) for k,v in weights.items()]
        objects.append(obj)
        entries.append(ss.modl_data.ModlEntryData(mesh_name,sub,label))
    if not entries:
        raise ValueError('至少保留一个网格')
    mesh.objects = objects
    path = output/(name+'__maya__.numshb')
    mesh.save(str(path))
    vs_mesh.upgrade(path,next(template.parent.glob('*.numshb'),None))
    mdl.model_name = name
    mdl.entries = entries
    for key in ('mesh_file_name','skeleton_file_name','animation_file_name'):
        v = getattr(mdl,key)
        if v:
            setattr(mdl,key,v.replace(old,name))
    mdl.material_file_names = [v.replace(old,name) for v in mdl.material_file_names]
    mdl.save(str(output/(name+'.numdlb')))
    for p in template.parent.iterdir():
        if p.suffix.lower() in ('.numatb','.nusktb','.jnttbl','.bin') and p.name.startswith(old):
            shutil.copy2(p,output/(name+p.name[len(old):]))


    return bindings


def append(pack, options, api, replace=False):
    st = api.load_structure(pack['structure'])
    data = st['SubFileData']
    records = {e['fileIndex']:e for e in data}
    template_id = int(options['model' if replace else 'template'])
    root = api.parse_flat(st['SubFileStructure'])
    node = api.find_item_node(root,template_id)
    if not node or template_id not in api.model_tree(st)['folders'].values():
        raise ValueError('请选择有效的模板模型')
    template = Path(api.resolve_url(pack['root'],records[template_id]['fileUrl']))
    relative = template.resolve().relative_to(Path(pack['dir']).resolve())
    parent = node['parent']
    group = parent['parent']
    slot = len(group['children'])
    parsed = st['SubFileParseStructure']
    for n in api.node_path(group):
        parsed = parsed['children'][n]
    clone = copy.deepcopy(parsed['children'][api.node_path(parent)[-1]])
    if not replace:
        clone['name'] = str(slot)
    token = options.get('token')
    if replace and not token:
        raise ValueError('请选择 FBX / DAE 文件')
    if token:
        if not re.fullmatch('[0-9a-f]{32}',token):
            raise ValueError('请重新分析源文件')
        name = template.stem if replace else api.safe_name(options['name'])
    else:
        source = Path(options['path'])
        if not source.is_absolute() or not source.is_dir():
            raise ValueError('请选择完整 SSBH 文件夹')
        defs = list(source.glob('*.numdlb'))
        if len(defs)!=1:
            raise ValueError('目录须包含一个 .numdlb 文件')
        name = api.safe_name(defs[0].stem)
    if not replace and any(e.get('fileType')=='.numdlb' and e.get('fileBaseName','').lower()==name.lower() for e in data):
        raise ValueError('模型名称已存在')
    dest = template.parent.parent/(str(slot) if relative.parent.name.isdigit() else name)
    if replace:
        dest = template.parent
    elif relative.parent.name.isdigit():
        candidate = slot
        while dest.exists():
            candidate += 1
            dest = dest.with_name(str(candidate))
    if not replace and dest.exists():
        raise ValueError('目标目录已存在，未覆盖')
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        staged = Path(tmp)
        if token:
            path = Path(api.out_dir('tmp','model-import'))/(token+'.json')
            bindings = convert(json.loads(path.read_text(encoding='utf8')),options,template,staged,name)
            source = staged
        slots = options.get('slots') if token else None
        texture_refs = {}
        mapping = {}
        targets = {}
        next_id = max(records)+1
        for child in parent['children']:
            if child['row']['type']!='Item':
                continue
            idx = child['row']['fileIndex']
            e = records[idx]
            original = Path(e['fileUrl'].replace(chr(92),'/')).name
            if not original.startswith(template.stem):
                raise ValueError('模板含独立命名文件，请换一个模板')
            filename = name+original[len(template.stem):]
            src = source/filename
            if not src.is_file():
                raise ValueError('缺少 '+filename)
            if not token:
                shutil.copy2(src,staged/filename)
            if src.suffix=='.numatb':
                profile = 'nust' if '__nust__' in filename.lower() else 'maya'
                changes = options.get('changes',{}).get(profile,{}) if token else {}
                original_data = src.read_bytes()
                doc,edited = material.inspect(original_data,changes)
                if changes or slots is not None:
                    if options.get('versions',{}).get(profile)!=doc['version']:
                        raise ValueError('材质模板已改变，请重新选择')
                if token:
                    if slots is not None:
                        edited = material.configure_slots(edited,slots,profile,bindings)
                        def refs(groups):
                            return {Path(f['text']).stem.casefold() for g in groups for f in g['fields'] if f['kind']==11}
                        texture_refs[profile] = (refs(doc['groups']),refs(material.inspect(edited)[0]['groups']))
                    else:
                        edited = material.add_labels(edited,bindings)
                    if edited != original_data:
                        src.write_bytes(edited)
            if replace:
                target = Path(api.resolve_url(pack['root'],e['fileUrl']))
                if target.resolve()!=dest.resolve()/filename or not target.is_file() or sum(
                        r.get('fileIndex')==idx for r in st['SubFileStructure'])!=1:
                    raise ValueError('无法替换共享或异常文件 '+filename)
                if src.read_bytes()!=target.read_bytes():
                    targets[src]=target
                continue
            mapping[idx] = next_id
            data.append(dict(e,index=next_id,fileIndex=next_id,fileBaseName=src.stem,
                             fileUrl='./'+(dest/filename).relative_to(pack['root']).as_posix()))
            next_id += 1
        preview._build_model_arrays(str(staged),'.',None)
        # Copy the complete folder subtree and preserve shared texture references.
        rows = st['SubFileStructure']
        helper = next((e for e in data if e.get('fileBaseName')==template.stem and
                       e['fileUrl'].lower().endswith('.nuhlpb')),None)
        if helper and not replace:
            link = api.find_item_node(root,helper['fileIndex'])
            helpers = link['parent']
            if helpers['index'] < group['close']:
                raise ValueError('辅助目录顺序不支持')
            hp = st['SubFileParseStructure']
            for n in api.node_path(helpers):
                hp = hp['children'][n]
            cp = dict(hp['children'][api.node_path(link)[-1]],name=str(next_id))
            hp['children'].append(cp)
            helpers['row']['folderCount']+=1
            rows.insert(helpers['close'],dict(link['row'],Name=name,fileIndex=next_id,originalFileIndex=next_id))
            extra = source/(name+'.nuhlpb')
            if not extra.is_file():
                extra = Path(api.resolve_url(pack['root'],helper['fileUrl']))
            shutil.copy2(extra,staged/(name+'.nuhlpb'))
            data.append(dict(helper,index=next_id,fileIndex=next_id,fileBaseName=name,
                             fileUrl='./'+(dest/(name+'.nuhlpb')).relative_to(pack['root']).as_posix()))
        newrows = copy.deepcopy(rows[parent['index']:parent['close']])
        newrows.append(dict(type='EndMark',endMarkCount=1))
        for row in newrows:
            idx = row.get('fileIndex')
            if idx in mapping:
                row.update(fileIndex=mapping[idx],originalFileIndex=mapping[idx],
                           Name=row['Name'].replace(template.stem,name))
        # For changed texture paths, remap the corresponding material texture set.
        textures = {e['fileBaseName'].casefold():e for e in data if e.get('fileBaseName') and e['fileUrl'].lower().endswith('.nutexb')}
        # A texture folder precedes its material. Profile order varies by unit.
        profile_index = {}
        folder_number = -1
        for child in parent['children']:
            if child['row']['type']=='Folder':
                folder_number += 1
            elif child['row']['type']=='Item':
                url = records[child['row']['fileIndex']]['fileUrl'].lower()
                if url.endswith('.numatb') and folder_number >= 0:
                    profile_index['nust' if '__nust__' in url else 'maya'] = folder_number
        # Keep existing references for other slots and add newly used package textures.
        for prof,(before,after) in texture_refs.items():
            extra = after-before
            if not extra:
                continue
            if not extra.issubset(textures):
                raise ValueError('新贴图必须来自包内已有贴图 '+', '.join(sorted(extra-set(textures))))
            ix = profile_index[prof]
            block = [e for e in clone['children'] if e['type']=='Folder'][ix]
            pos = [i for i,row in enumerate(newrows) if row['type']=='Folder'][ix+1]
            folder = newrows[pos]
            known = {int(e['name']) for e in block['children']}
            for key in sorted(extra):
                tex = textures[key]
                fid = tex['fileIndex']
                if fid in known:
                    continue
                if not block['children']:
                    raise ValueError('模板不含可复用贴图集合')
                block['children'].append(dict(block['children'][0],name=str(fid)))
                newrows.insert(pos+1+folder['folderCount'],dict(newrows[pos+1],fileIndex=fid,
                               originalFileIndex=fid,Name=tex['fileBaseName']))
                folder['folderCount']+=1
                known.add(fid)
        for prof,edits in options.get('changes',{}).items() if token and slots is None else []:
            if prof not in ('maya','nust') or not edits:
                continue
            source_mat = template.with_name(template.stem+'__'+prof+'__.numatb')
            groups = material.inspect(source_mat.read_bytes())[0]['groups']
            updates = {}
            for g in groups:
                for field in g['fields']:
                    if field['kind']==11 and field['key'] in edits:
                        old_key = Path(field['text']).stem.casefold()
                        new_key = Path(edits[field['key']]).stem.casefold()
                        if old_key!=new_key:
                            if new_key not in textures or old_key not in textures:
                                raise ValueError('贴图映射必须使用包内已有的贴图')
                            updates[textures[old_key]['fileIndex']]=textures[new_key]
            if updates:
                block = [e for e in clone['children'] if e['type']=='Folder'][profile_index[prof]]
                for entry in block['children']:
                    replacement = updates.get(int(entry['name']))
                    if replacement:
                        entry['name']=str(replacement['fileIndex'])
                index = -1
                for row in newrows[1:]:
                    if row['type']=='Folder':
                        index+=1
                    if index==profile_index[prof] and row.get('fileIndex') in updates:
                        replacement=updates[row['fileIndex']]
                        row.update(fileIndex=replacement['fileIndex'],originalFileIndex=replacement['fileIndex'],
                                   Name=replacement['fileBaseName'])
        if replace:
            slot = api.node_path(parent)[-1]
            parsed['children'][slot] = clone
            changed = rows[parent['index']:parent['close']] != newrows[:-1]
            rows[parent['index']:parent['close']] = newrows[:-1]
            backup = Path(api.out_dir('backup','002chara',pack['packName'],'model-replace',uuid.uuid4().hex))
            shutil.copy2(pack['structure'],backup/'structure.json')
            for target in targets.values():
                shutil.copy2(target,backup/target.name)
            written = []
            try:
                for src,target in targets.items():
                    os.replace(src,target)
                    written.append(target)
                if changed:
                    api.save_structure(pack['structure'],st)
            except Exception:
                for target in written:
                    shutil.copy2(backup/target.name,target)
                if changed:
                    shutil.copy2(backup/'structure.json',pack['structure'])
                raise
            return dict(name=name,slot=slot,backup=api.rel_ws(str(backup)))
        for entry in clone['children']:
            if entry['type']=='Item':
                entry['name']=str(mapping[int(entry['name'])])
        parsed['children'].append(clone)
        group['row']['folderCount']=slot+1
        end=group['close']
        count=rows[end]['endMarkCount']
        prefix=[dict(type='EndMark',endMarkCount=count-1)] if count>1 else []
        rows[end:end+1]=prefix+newrows+[dict(type='EndMark',endMarkCount=1)]
        st['Fhm2dTotalCount']=len(data)
        if api.model_tree(st)['folders'].get(slot)!=mapping[template_id]:
            raise ValueError('新增目录结构校验失败')
        backup = api.out_dir('backup','002chara',pack['packName'],'model-add')
        shutil.copy2(pack['structure'],Path(backup)/(uuid.uuid4().hex+'_structure.json'))
        os.replace(staged,dest)
        try:
            api.save_structure(pack['structure'],st)
        except Exception:
            os.replace(dest,staged)
            raise
    return dict(name=name,slot=slot)

def remove(pack, model_id, api):
    """Detach one unreferenced group. Keep its files and a restorable structure backup."""
    st = api.load_structure(pack['structure'])
    folders = api.model_tree(st)['folders']
    slot = next((i for i,v in folders.items() if v==model_id),None)
    if slot is None or len(folders)<2:
        raise ValueError('无效模型或只剩最后一个模型')
    data = {e['fileIndex']:e for e in st['SubFileData']}
    name = data[model_id]['fileBaseName']
    root = api.parse_flat(st['SubFileStructure'])
    target = api.find_item_node(root,model_id)['parent']
    helper = next((e for e in data.values() if e.get('fileBaseName')==name and
                   e['fileUrl'].lower().endswith('.nuhlpb')),None)
    pending = []
    for e in data.values():
        if not e['fileUrl'].lower().endswith('.shl') and not e.get('fileBaseName','').lower().startswith('shell_'):
            continue
        path = Path(api.resolve_url(pack['root'],e['fileUrl'])).resolve()
        path.relative_to(Path(pack['dir']).resolve())
        old = path.read_bytes()
        doc = api.shell_table.inspect(old)
        if any(row['folder']==slot for row in doc['slots']):
            raise ValueError('Shell 表仍在引用该模型，请先改绑或删除相应槽位')
        for row in doc['slots']:
            if row['folder']>slot:
                row['folder']-=1
        pending.append((path,old,api.shell_table.build(old,doc,range(len(folders)-1))))
    def detach(node):
        parent=node['parent']
        path=api.node_path(node)
        tree=st['SubFileParseStructure']
        for n in path[:-1]:
            tree=tree['children'][n]
        del tree['children'][path[-1]]
        del parent['children'][path[-1]]
        parent['row']['folderCount']=len(parent['children'])
        if node is target:
            for i,child in enumerate(tree['children']):
                child['name']=str(i)
    if helper:
        detach(api.find_item_node(root,helper['fileIndex']))
    detach(target)
    rows=[]
    used=set()
    def flatten(n):
        row=n['row']
        rows.append(row)
        if row['type']=='Item':
            used.add(row['fileIndex'])
        else:
            for child in n['children']:
                flatten(child)
            if rows[-1]['type']=='EndMark':
                rows[-1]['endMarkCount']+=1
            else:
                rows.append(dict(type='EndMark',endMarkCount=1))
    for child in root['children']:
        flatten(child)
    remap={idx:i for i,idx in enumerate(sorted(used))}
    def renumber(node):
        if node.get('type')=='Item':
            node['name']=str(remap[int(node['name'])])
        for child in node.get('children',[]):
            renumber(child)
    renumber(st['SubFileParseStructure'])
    for row in rows:
        if row['type']=='Item':
            i=remap[row['fileIndex']]
            row.update(fileIndex=i,originalFileIndex=i)
    st.update(SubFileData=[dict(data[k],index=v,fileIndex=v) for k,v in remap.items()],
              SubFileStructure=rows,Fhm2dTotalCount=len(used))
    if list(api.model_tree(st)['folders'].values())!=[remap[i] for i in folders.values() if i!=model_id]:
        raise ValueError('模型索引校验失败')
    backup=Path(api.out_dir('backup','002chara',pack['packName'],'model-remove',uuid.uuid4().hex))
    shutil.copy2(pack['structure'],backup/Path(pack['structure']).name)
    for path,old,new in pending:
        shutil.copy2(path,backup/path.name)
    try:
        for path,old,new in pending:
            if old!=new:
                stage=path.with_name(uuid.uuid4().hex+'.tmp')
                stage.write_bytes(new)
                os.replace(stage,path)
        api.save_structure(pack['structure'],st)
    except Exception:
        for path,old,new in pending:
            if old!=new:
                path.write_bytes(old)
        raise
    return dict(name=name,backup=api.rel_ws(str(backup)))
