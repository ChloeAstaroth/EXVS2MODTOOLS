'use strict';

function materialParamName(id) {
  const maps={30:'BaseColorMap',31:'MetallicMap',33:'EmissiveMap',36:'NormalMap',37:'DiffuseCubeMap',
    41:'AmbientOcclusionMap',44:'RoughnessMap',93:'Texture1',361:'BaseColorMap',363:'MetallicMap',212:'CustomInteger0'};
  if(id>=192 && id<=201) return 'CustomFloat'+(id-192);
  return maps[id]||'';
}

async function shellEditor(key, file, models, onSaved) {
  const request = document => apiPost('/api/shell/'+(document?'save':'inspect'),{key,index:file.index,document});
  const original = await request();
  let doc = structuredClone(original);
  const {modal,mask} = openModal(`<h3>Shell 表 · 模型槽位</h3><div class="desc">${esc(file.name)}</div>
    <div class="sh-meta">版本 <input type="text" id="shVer"><span></span>
    <button class="btn" id="shAdd">＋ 添加槽位</button></div>
    <div class="sh-list"><div class="sh-grid sh-head"><span>#</span><span>模型目录</span><span>类型</span><span>Model ID (LE)</span><span>unk1</span><span></span></div><div id="shRows"></div></div>
    <div class="modal-foot"><button class="btn" id="shCopy">复制 JSON</button>
    <button class="btn" id="shReset">重置</button><button class="btn btn-blue" id="shSave">保存</button><button class="btn" id="shClose">关闭</button></div>`,true);
  modal.classList.add('model-dialog');
  mask.addEventListener('mousedown',e=>{if(e.target===mask)e.stopImmediatePropagation()},true);
  const save=$('#shSave'), version=$('#shVer'), info=$('.sh-meta span');
  function status(){
    const body=doc.slots.filter(x=>x.type===0).length;
    const bad=body===0 || doc.slots.some(x=>!models.has(x.folder) || !/^[a-f0-9]{8}$/i.test(x.modelId));
    info.textContent=`${doc.slots.length} 个槽位 · ${body} 个主体`+(body===0?'（至少 1 个）':bad?' · 请检查目录和 ID':'');
    info.style.color=bad?'var(--red-2)':'var(--ok)';
    save.disabled=bad || JSON.stringify(doc)===JSON.stringify(original);
  }
  function render(){
    version.value=doc.version;
    const rows=$('#shRows');
    rows.innerHTML='';
    doc.slots.forEach((s,i)=>{
      const row=document.createElement('div');
      row.className='sh-grid';
      const types=['主体','类型 1','援护','部件','类型 4'];
      row.innerHTML=`<span>${i+1}</span><select data-folder>
        ${!models.has(s.folder)?'<option value="-1">目录缺失</option>':''}
        ${Array.from(models,([id,f])=>`<option value="${id}">${id} · ${esc(f.base)}</option>`).join('')}</select>
        <select data-type>${[...new Set([0,1,2,3,4,s.type])].map(t=>`<option value="${t}">${t} · ${types[t]||'其他'}</option>`).join('')}</select>
        <input type="text" maxlength="8" data-id><input type="text" data-unk>
        <button class="btn btn-sm btn-red">删除</button>`;
      rows.append(row);
      for(const [sel,k] of [['[data-folder]','folder'],['[data-type]','type'],['[data-id]','modelId'],['[data-unk]','unk1']]){
        const el=$(sel,row);
        el.value=s[k];
        el.oninput=()=>{ s[k]=k==='modelId'?el.value.trim().toUpperCase():decimal(el.value); status(); };
      }
      $('button',row).onclick=()=>{doc.slots.splice(i,1);render()};
    });
    status();
  }
  function decimal(v){return /^\d+$/.test(v)?Number(v):null}
  version.oninput=()=>{doc.version=decimal(version.value);status()};
  $('#shAdd').onclick=()=>{
    doc.slots.push({source:null,folder:models.keys().next().value??0,type:3,modelId:'',unk1:1});
    render(); $('#shRows .sh-grid:last-child [data-id]').focus();
  };
  $('#shCopy').onclick=async()=>{await navigator.clipboard.writeText(JSON.stringify(doc,null,2));toast('已复制 Shell 表','ok')};
  $('#shReset').onclick=()=>{doc=structuredClone(original);render()};
  $('#shClose').onclick=()=>{if(JSON.stringify(doc)===JSON.stringify(original)||confirm('放弃未保存的槽位修改？'))closeModal()};
  save.onclick=async()=>{
    save.disabled=true;
    try {
      const result=await request(doc);
      if(modal.isConnected) closeModal();
      onSaved(result);
      toast('Shell 表已保存，请重新打包模型包','ok');
    } catch(e){toast(e.message,'err');status()}
  };
  render();
}

function paintModelWorkspace(d) {
  const key=S.unitKey, files=d.groups.flatMap(g=>g.files);
  const byId=new Map(files.map(f=>[f.fileIndex,f]));
  const models=new Map(Object.entries(d.folders||{}).map(([id,n])=>[+id,byId.get(n)]).filter(([,f])=>f));
  const folder=f=>f.inner.split('/').slice(0,-1).join('/');
  const textures=files.filter(f=>f.ext==='.nutexb');
  const mats=files.filter(f=>f.ext==='.numatb');
  const shell=files.find(f=>/\.shl$|^shell_.*\.bin$/i.test(f.name));
  const missing=files.filter(f=>!f.exists);
  const modelsList=[...models.values()];
  const main=$('#main');
  main.innerHTML=`<div id="modelDesk">
    <div class="md-bar"><button class="btn btn-sm" id="dList">← 机体列表</button><strong>${esc(d.unit.name)}</strong>
    <small>ID ${esc(key)} · ${esc(d.packInfo?.hash || d.packInfo?.packName || "")}</small><div class="md-actions">
    <button class="btn btn-sm" id="mdImport">导入文件</button><button class="btn btn-sm" id="mdOut">打开 out</button>
    <button class="btn btn-sm btn-blue" id="btnPack">打包机体模型包 (.fhm2d)</button></div></div>
    <div class="md-layout">
      <aside><nav>${['结构','纹理','材质','模型'].map((t,i)=>`<button>${t} <small>${[files,textures,mats,modelsList][i].length}</small></button>`).join('')}</nav>
      <input id="mdSearch" placeholder="搜索部位、文件名或后缀"><div id="txBar" hidden><span id="txCount"></span><button class="btn btn-sm" id="txRefresh">刷新</button><button class="btn btn-sm" title="导出筛选结果为 PNG" id="txBatch">批量导出</button><button class="btn btn-sm btn-blue" id="txAdd">＋ 导入</button></div><div id="mdTree"></div>
      <div id="mdShelf"><div class="md-bar"><strong>模型 ${models.size}</strong>
      <button class="btn btn-sm" id="mdAdd">＋ 添加 ▾</button><button class="btn btn-sm" id="mdCopy">复制模型信息给 AI</button></div>
      <div id="mdMenu" hidden><button data-add="convert">导入 FBX / DAE<small>分析几何并转换为 SSBH</small></button>
      <button data-add="folder">添加 SSBH 文件夹<small>检查并添加已有模型文件</small></button></div>
      <div id="mdModelRows"></div></div></aside>
      <section><div class="md-bar"><button class="btn btn-sm" id="mdHome">重置视图</button>
      <label><input type="checkbox" id="mdBones"> 骨骼</label><label><input type="checkbox" id="mdSpin"> 旋转</label>
      <label><input type="checkbox" checked id="mdTex"> 贴图</label>
      <button class="btn btn-sm btn-blue" id="mdFBX">导出当前 FBX</button></div>
      <div class="md-stage"><canvas></canvas><div id="mdImage" hidden><img></div></div>
      <div id="mdStatus"></div></section>
      <aside class="md-info"><h4>资源检查</h4><div id="mdCheck"></div>
      <div class="md-stats">${[['模型',models.size],['NUMATB',mats.length],['纹理',textures.length],['SHL 槽位','—']].map(([k,v])=>`<div>${k}<b>${v}</b></div>`).join('')}</div>
      <button id="mdShell" class="btn" ${shell?'':'disabled'}>编辑 Shell 表</button>
      <h4>当前文件</h4><div id="mdFile"></div><div id="mdOps"></div>
      <h4>集合</h4>
      <div class="md-range">查看范围 <button data-view="0">所有模型</button><button data-view="1">仅当前</button></div>
      <div class="md-range">控制范围 <button data-control="0">所有模型</button><button data-control="1">仅当前</button></div>
      <input id="mdFilter" placeholder="搜索标签或路径">
      <div class="md-range"><span id="mdCount"></span><button id="mdToggle">全部隐藏</button></div>
      <div id="mdParts"></div>
      <h4>显示设置</h4><label>预览渲染风格<select id="mdStyle"><option value="standard">标准</option><option value="unlit">无光照</option><option value="plain">纯色</option></select></label><label>材质配置<select id="mdProfile"><option value="nust">Nust</option><option value="maya">Maya</option></select></label>
      <h4>资源包</h4><small>${esc(d.structure||d.resource.path)}</small></aside>
    </div></div>`;
  bindHeader();
  const desk=$('#modelDesk'), pane=$('#mdTree'), status=$('#mdStatus'), image=$('#mdImage');
  const check=$('#mdCheck');
  const shCount=$$('.md-stats b',desk).at(-1);
  function validate(doc){
    if(doc)shCount.textContent=doc.slots.length;
    const issues=missing.map(x=>'文件缺失 · '+x.name);
    if(doc){
      if(!doc.slots.some(s=>s.type===0)) issues.push('主体数量异常');
      doc.slots.forEach((s,i)=>{if(!models.has(s.folder))issues.push('槽位 '+(i+1)+' 缺少模型目录')});
    }
    check.textContent=issues.join(' / ')||'✓ 包内文件齐全';
    check.style.color=issues.length?'var(--warn)':'var(--ok)';
  }
  validate();
  if(shell)apiPost('/api/shell/inspect',{key,index:shell.index}).then(validate).catch(e=>check.textContent=e.message);
  $('#mdShell').onclick=()=>shellEditor(key,shell,models,validate).catch(e=>toast(e.message,'err'));
  $('#mdImport').onclick=()=>openAssetImportModal('model');
  $('#mdOut').onclick=()=>apiPost('/api/open',{path:S.state.workspace+'/EXVSMOD/out/002chara'}).catch(e=>toast(e.message,'err'));
  $('#btnPack').onclick=()=>packPack('model');
  let viewer, current, selected, tab=0, meta;
  const canvas=$('canvas',desk), tex=$('#mdTex');
  try{
    viewer=new EXViewer.Viewer(canvas);
    viewer.bg=[0.12,0.135,0.17];
    const spin=$('#mdSpin');
    function draw(){
      if(!desk.isConnected){viewer.dispose();return}
      if(meta && image.hidden){
        if(spin.checked)viewer.orbit.yaw+=0.006;
        viewer.draw();
      }
      requestAnimationFrame(draw);
    }
    draw();
    $('#mdBones').onchange=e=>viewer.skeleton=e.target.checked;

  }catch(e){status.textContent=e.message}
  const changePart=collectionPanel({desk,key,modelsList,files,folder,select,exportFile,viewer,image,status,tex,activate:m=>meta=m});
  function preview(f){current=f;changePart(f)}
  async function exportFile(f,format){
    try{
      const result=await apiPost('/api/asset/export',{key,cat:'model',index:f.index,format});
      if(!desk.isConnected)return;
      status.textContent='已导出 · '+result.path+' ';
      const open=document.createElement('button');
      open.className='btn btn-sm';open.textContent='打开位置';
      open.onclick=()=>apiPost('/api/open',{path:result.abs});
      status.append(open);
      toast('已导出 '+result.path,'ok');
    }catch(e){toast(e.message,'err')}
  }
  $('#mdFBX').onclick=()=>{if(current)exportFile(current,'fbx')};
  function edit(f){
    if(f===shell)$('#mdShell').click();
    if(f.ext==='.numatb')editMaterial(key,f,files).catch(e=>toast(e.message,'err'));
    if(f.ext==='.nutexb')showPNG(key,f,()=>exportFile(f,'png'));
  }
  function select(f){
    selected=f;
    $$('[data-id]',pane).forEach(b=>b.classList.toggle('active',+b.dataset.id===f.fileIndex));
    $('#mdFile').textContent=f.inner+' · '+fmtSize(f.size);
    const ops=$('#mdOps');
    ops.innerHTML='';
    function action(label,fn,cls=''){
      const btn=document.createElement('button');
      btn.className='btn btn-sm '+cls;btn.textContent=label;btn.onclick=fn;ops.append(btn);
    }
    if(f===shell || f.ext==='.numatb')action(f===shell?'编辑 Shell 表':'编辑材质',()=>edit(f),'btn-pv');
    if(f.ext==='.nutexb'){

      image.hidden=false;
      const img=$('img',image);
      img.alt='正在解码…';
      img.onload=()=>{if(selected===f)status.textContent=f.name+' · '+img.naturalWidth+' × '+img.naturalHeight};
      img.onerror=()=>img.alt='贴图解码失败';
      img.src=textureUrl(key,f);
      action('导出 PNG',()=>exportFile(f,'png'),'btn-blue');
      action('返回模型',()=>{if(current)select(current)});
    }else{
      const model=modelsList.find(x=>folder(x)===folder(f));
      if(model)preview(model);
    }
    action('导出原文件',()=>exportFile(f));
    if(f.ext==='.nutexb')action('替换',()=>uploadTexture(f),'btn-red');
    else action('替换',()=>pickAndUpload('/api/asset/replace?cat=model&key='+encodeURIComponent(key)+'&index='+f.index,
      f.name.endsWith('.shl')?'.shl':f.ext,'已替换 '+f.name,()=>loadDetail(false)),'btn-red');
  }
  function fileRow(f){
    if(!f)return '';
    const ext=f.name.slice(f.name.lastIndexOf('.'));
    return `<button class="md-item ${f===selected?'active':''}" title="${esc(f.name)}" data-id="${f.fileIndex}"><span>${esc(f.name.slice(0,-ext.length))}</span><small>${esc(ext)}</small></button>`;
  }
  function branch(items,depth=0){
    return items.map((node,i)=>{
      if(!Array.isArray(node))return fileRow(byId.get(node));
      const direct=node.filter(Number.isInteger).map(id=>byId.get(id)).filter(Boolean);
      const model=direct.find(f=>f.ext==='.numdlb');
      const first=direct[0];
      const rootTitle=node.some(x=>Array.isArray(x)&&x.some(id=>byId.get(id)?.ext==='.numdlb'))?'models':
        first?.ext==='.nutexb'?'weapon_icon':first?.ext==='.hkt'||first?.ext==='.rgdprm'?'ragdoll':
        first?.ext?.slice(1)||'目录 '+i;
      const title=model?.base || (depth===0 ? rootTitle :
        direct.some(f=>f.ext==='.nutexb')?'texture set':'目录 '+i);
      return `<details ${title==='models'||(model && model===modelsList[0])?'open':''}><summary title="${esc(title)}">${esc(title)} <small>${node.length}</small></summary>${branch(node,depth+1)}</details>`;
    }).join('');
  }
  const search=$('#mdSearch'),tabs=$$('nav button',desk);
  const txBar=$('#txBar'), txCount=$('#txCount');
  const ordered=[...textures].sort((a,b)=>a.name.localeCompare(b.name));
  const desc=f=>f.texture?.width?`${f.texture.format} · ${f.texture.width}×${f.texture.height}`:'未知格式';
  const visibleTextures=()=>ordered.filter(f=>[f.inner,desc(f)].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
  function textureRow(f){
    return `<div class="txRow ${selected===f?'active':''}" data-id="${f.fileIndex}">
      <button class="txThumb" title="预览"><img loading="lazy" decoding="async" src="${esc(textureUrl(key,f))}" alt="预览"></button>
      <button class="txName" title="${esc(f.name)}"><b>${esc(f.name)}</b><small>${esc(desc(f))} · ${fmtSize(f.size)}</small></button>
      <small class="txRef" title="包内引用次数">引用 ${f.refs}</small>
      <div><button data-act="view">预览</button><button data-act="png" title="导出 PNG">导出</button><button data-act="swap">替换</button><button data-act="copy" title="复制材质贴图路径">复制路径</button></div>
    </div>`;
  }
  async function refreshTexture(id){
    if(!desk.isConnected)return;
    const q=search.value,scroll=pane.scrollTop;
    await loadDetail(false);
    if(key!==S.unitKey||S.cat!=='model'||!$('#txBar'))return;
    $$('#modelDesk nav button')[1].click();
    const find=()=>$('#mdTree [data-id="'+id+'"]');
    if(q){
      $('#mdSearch').value=q;$('#mdSearch').oninput();
      if(!find()){$('#mdSearch').value='';$('#mdSearch').oninput()}
    }
    $('#mdTree').scrollTop=scroll;
    if(id!=null&&find()){find().querySelector('.txName').click();find().scrollIntoView({block:'nearest'})}
  }
  function uploadTexture(target){
    const input=document.createElement('input');
    input.type='file';input.accept='.png,.nutexb';
    input.onchange=()=>{
      const file=input.files[0];if(!file||!desk.isConnected)return;
      const png=/\.png$/i.test(file.name);
      const name=file.name.replace(/\.[^.]+$/,'');
      const templates=ordered.filter(f=>f.texture?.layers===1&&f.texture.depth===1);
      const best=templates.find(f=>f.base.toLowerCase().endsWith('_'+name.toLowerCase().split('_').pop()))||
        templates.find(f=>/basecolor/i.test(f.base))||templates[0];
      const {modal}=openModal(`<h3>${target?'替换纹理':'导入纹理'}</h3><div class="desc">${esc(file.name)} · ${fmtSize(file.size)}</div>
        ${png?'<img id="txPreview" alt="PNG 预览">':''}
        ${target?`<p>${esc(target.name)}</p><p>${desc(target)} · 包内引用 ${target.refs} 次</p>
          <p class="desc">替换前自动备份。所有引用此纹理的部位都会更新。</p>`:
          `<label>纹理名称<input id="txName" type="text" maxlength="63" value="${esc(name.replace(/[^a-z0-9_.-]/ig,'_'))}"></label>
           <label>添加到模型的纹理集合<select id="txModel">${modelsList.map(f=>`<option value="${f.fileIndex}" ${f===current?'selected':''}>${esc(f.base)}</option>`).join('')}</select></label>
           ${png?`<label>编码模板<select id="txLike">${templates.map(f=>`<option value="${f.index}" ${f===best?'selected':''}>${esc(desc(f))} · ${esc(f.base)}</option>`).join('')}</select></label>`:''}
           <p class="desc">导入后可复制路径，在材质编辑器中设置贴图引用。</p>`}
        <p class="desc">${png?'保留 PNG 尺寸，沿用'+(target?'原纹理':'模板')+'的编码格式和 mip 规则。':'沿用 NUTEXB 的原始格式和尺寸。'}</p>
        <div class="modal-foot"><button class="btn" id="txCancel">取消</button><button class="btn btn-blue" id="txGo">${target?'确认替换':'导入纹理'}</button></div>`);
      modal.classList.add('model-dialog','txDialog');
      if(png){
        const img=$('#txPreview'),url=URL.createObjectURL(file);
        img.onload=img.onerror=()=>URL.revokeObjectURL(url);img.src=url;
      }
      $('#txCancel').onclick=closeModal;
      const go=$('#txGo');
      go.onclick=async()=>{
        go.disabled=true;
        try{
          const args=new URLSearchParams({key,mode:target?'replace':'add',index:target?.index??$('#txLike')?.value??ordered[0]?.index,
            name:$('#txName')?.value||'',model:$('#txModel')?.value||''});
          const r=await apiPost('/api/models/texture?'+args,file);
          if(modal.isConnected)closeModal();
          toast((target?'已替换 ':'已导入 ')+r.name+' · '+r.width+'×'+r.height+'，请重新打包','ok');
          await refreshTexture(r.fileIndex);
        }catch(e){go.disabled=false;toast(e.message,'err')}
      };
    };
    input.click();
  }
  $('#txAdd').onclick=()=>uploadTexture();
  $('#txRefresh').onclick=()=>refreshTexture(selected?.ext==='.nutexb'?selected.fileIndex:null);
  $('#txBatch').onclick=async e=>{
    const button=e.currentTarget,items=visibleTextures(),failed=[];
    if(!items.length)return;
    button.disabled=true;
    let last;
    for(const [i,f] of items.entries()){
      if(!desk.isConnected)return;
      button.textContent=(i+1)+' / '+items.length;
      try{last=await apiPost('/api/asset/export',{key,cat:'model',index:f.index,format:'png'})}
      catch{failed.push(f.name)}
    }
    button.disabled=false;button.textContent='批量导出';
    status.textContent='已导出 '+(items.length-failed.length)+' 张 PNG'+(failed.length?' · 失败 '+failed.join('、'):'');
    if(last){
      const open=document.createElement('button');open.className='btn btn-sm';open.textContent='打开导出目录';
      open.onclick=()=>apiPost('/api/open',{path:S.state.workspace+'/EXVSMOD/exports/002chara'});
      status.append(open);
    }
    toast(status.textContent.replace('打开导出目录',''),failed.length?'err':'ok');
  };
  function render(){
    desk.classList.toggle('txMode',tab===1);
    txBar.hidden=tab!==1;
    search.placeholder=tab===1?'搜索 .nutexb、格式或尺寸':'搜索部位、文件名或后缀';
    const q=search.value.trim().toLowerCase();
    tabs.forEach((b,i)=>b.classList.toggle('active',i===tab));
    if(tab===1){
      const matches=visibleTextures();
      txCount.textContent=matches.length+' / '+textures.length;
      pane.innerHTML=matches.map(textureRow).join('')||'没有匹配纹理';
      return;
    }
    pane.innerHTML=tab===0 && !q ? '<details open><summary>Package root</summary>'+branch(d.tree||[])+'</details>' :
      [files,textures,mats,modelsList][tab].filter(f=>f.inner.toLowerCase().includes(q)).map(fileRow).join('');
    if(!pane.innerHTML)pane.textContent='没有匹配文件';
  }
  tabs.forEach((b,i)=>b.onclick=()=>{tab=i;search.value='';render()});
  search.oninput=render;
  pane.onclick=async e=>{
    const b=e.target.closest('[data-id]');if(!b)return;
    const f=byId.get(+b.dataset.id);
    switch(e.target.closest('button')?.dataset.act){
      case 'view':return edit(f);
      case 'png':return exportFile(f,'png');
      case 'swap':return uploadTexture(f);
      case 'copy':
        try{await navigator.clipboard.writeText('../../textures/'+f.base);toast('已复制材质贴图路径','ok')}
        catch{toast('无法访问剪贴板','err')}
        return;
      default:select(f);
    }
  };
  pane.ondblclick=e=>{if(e.target.closest('[data-act]'))return;const b=e.target.closest('[data-id]');if(b)edit(byId.get(+b.dataset.id))};
  render();
  if(modelsList.length)select(modelsList.find(f=>f.base.includes('body_normal'))||modelsList[0]);
  else status.textContent='未找到模型目录';
}
