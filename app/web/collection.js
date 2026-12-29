// Static model packs share one WebGL scene. Keep coordinates in model space.
function combineModels(items) {
  const size=items.reduce((n,x)=>n+x.pack.bin.byteLength,0);
  const bytes=new Uint8Array(size+items.reduce((n,x)=>n+64*x.pack.meta.bones.length,0));
  const meta={objects:[],bones:[],rest:size,bounds:sceneBounds(items),defaultTexture:''};
  const rest=[];
  let off=0;
  for(const {file,pack} of items){
    const m=pack.meta, start=meta.bones.length;
    bytes.set(new Uint8Array(pack.bin),off);
    for(const src of m.objects){
      const obj={...src,owner:file,tex:src.tex||m.defaultTexture,skinned:false,skinIdx:-1,skinW:-1};
      for(const k of ['pos','nml','uv','idx'])obj[k]+=off;
      meta.objects.push(obj);
    }
    for(const b of m.bones)meta.bones.push({...b,owner:file,parent:b.parent==null||b.parent<0?null:b.parent+start});
    if(m.bones.length)rest.push(new Uint8Array(pack.bin,m.rest,64*m.bones.length));
    off+=pack.bin.byteLength;
  }
  const buf=bytes;
  for(const block of rest){buf.set(block,off);off+=block.length}
  return {meta,bin:buf.buffer};
}
function sceneBounds(items){
  return Object.fromEntries(['min','max'].map(k=>[k,[0,1,2].map(i=>Math[k](...items.map(x=>x.pack.meta.bounds[k][i]))) ]));
}

function collectionPanel({desk,key,modelsList,files,folder,select,exportFile,viewer,image,status,tex,activate}){
  const profiles=new Map();
  const hidden=new Set(), failed=new Map(), loaded=[], styles=new Map();
  let current=modelsList[0], solo=false, local=false, change=0;
  const $m=s=>$(s,desk);
  const list=$m('#mdParts'), counter=$m('#mdCount'), toggle=$m('#mdToggle');
  const label=f=>!f?'—':f.base.replace(/^.*?_\d{3}_((?:body|wep|assist)_)/i,'$1');
  const rowInfo=f=>({model:f.base,folder:folder(f),files:files.filter(x=>folder(x)===folder(f)).map(x=>x.name)});
  const copy=async data=>{try{await navigator.clipboard.writeText(JSON.stringify(data,null,2));toast('已复制模型信息','ok')}catch(e){toast(e.message,'err')}};
  $m('#mdCopy').onclick=()=>copy(modelsList.map(rowInfo));
  const bottom=$m('#mdModelRows');
  const eye='<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3L21 21"/></svg>';
  for(const [i,f] of modelsList.entries()){
    const row=document.createElement('div');
    row.className='md-model-row';
    row.innerHTML=`<button class="md-name" title="${esc(f.name)}"><b>${i} · ${esc(label(f))}</b><small>${esc(rowInfo(f).files.map(x=>x.slice(x.lastIndexOf('.'))).join(' '))}</small></button>
      <div><button title="导出此模型">导出</button><button title="替换此模型">替换</button><button title="删除此模型">删除</button></div>`;
    bottom.append(row);
    const [pick,download,replace,remove]=$$('button',row);
    remove.onclick=async()=>{
      if(!confirm('从模型包移除 '+f.base+'？将备份结构表并调整后续 Shell 目录编号，保留磁盘文件。'))return;
      remove.disabled=true;
      try{
        const r=await apiPost('/api/models/remove',{key,model:f.fileIndex});
        toast('已移除 '+r.name+' · 备份 '+r.backup,'ok');
        if(desk.isConnected)loadDetail(false);
      }catch(e){toast(e.message,'err');remove.disabled=false}
    };
    pick.onclick=()=>select(f);
    replace.onclick=()=>modelImport(key,modelsList,f,'replace').catch(e=>toast(e.message,'err'));
    download.onclick=()=>exportFile(f,'fbx');
    const item=document.createElement('div');
    item.className='md-collection-row';
    item.innerHTML=`<button aria-label="切换可见性">${eye}</button><button title="${esc(f.inner)}"><b>${esc(f.base)}</b><small>${esc(f.inner)}</small></button>`;
    list.append(item);
    item.lastElementChild.onclick=()=>select(f);
    item.firstElementChild.onclick=()=>{
      if(solo && f!==current)solo=false;
      hidden.has(f)?hidden.delete(f):hidden.add(f);
      image.hidden=true;sync(false);
    };
  }
  function visible(f){return !hidden.has(f)&&(!solo||current===f)&&!failed.has(f)}
  function fit(){
    const shown=loaded.filter(x=>visible(x.file));
    if(!shown.length||!viewer)return;
    viewer.bounds=sceneBounds(shown);
    const {min,max}=viewer.bounds;
    viewer.radius=Math.max(.05,Math.hypot(...max.map((v,i)=>v-min[i]))/2);
    viewer.frameAll();
    viewer.setView(.47,.23,3.6*Math.max(1,viewer.canvas.clientHeight/viewer.canvas.clientWidth));
    viewer.makeGrid();
  }
  function sync(frame){
    const q=$m('#mdFilter').value.trim().toLowerCase();
    const targets=local?[current]:modelsList;
    const shown=modelsList.filter(visible);
    counter.textContent='显示 '+shown.length+' / '+modelsList.length+' 个模型';
    toggle.textContent=targets.some(visible)?(local?'隐藏当前':'全部隐藏'):(local?'显示当前':'全部显示');
    modelsList.forEach((f,i)=>{
      const item=list.children[i],row=bottom.children[i];
      item.hidden=!f.inner.toLowerCase().includes(q);
      for(const el of [item,row]){
        el.classList.toggle('chosen',current===f);
        el.classList.toggle('off',!visible(f));
      }
      if(failed.has(f)){item.title=failed.get(f);item.classList.add('failed')}
    });
    for(const b of $$('[data-view]',desk))b.classList.toggle('active',+b.dataset.view===+solo);
    for(const b of $$('[data-control]',desk))b.classList.toggle('active',+b.dataset.control===+local);
    $m('#mdStyle').value=styles.get(current)||'standard';
    $m('#mdProfile').value=profiles.get(current)||'nust';
    if(!viewer)return;
    for(const o of viewer.objects){
      const style=styles.get(o.meta.owner);
      o.hidden=!visible(o.meta.owner);o.flat=style==='unlit';o.plain=style==='plain';
    }
    if(viewer.meta)for(const bone of viewer.meta.bones)bone.hidden=!visible(bone.owner);
    if(frame)fit();
    if(loaded.length+failed.size===modelsList.length && image.hidden){
      const active=loaded.filter(x=>visible(x.file));
      status.textContent=(failed.size?'加载失败 '+failed.size+' 个 · ':'')+counter.textContent+' · '+active.reduce((n,x)=>n+x.pack.meta.stats.tris,0)+' 三角面 · 当前 '+label(current);
    }
  }
  toggle.onclick=()=>{
    const targets=local?[current]:modelsList,hide=targets.some(visible);
    if(!local)solo=false;
    targets.forEach(f=>hide?hidden.add(f):hidden.delete(f));image.hidden=true;sync(!hide);
  };
  $m('#mdFilter').oninput=()=>sync(false);
  for(const b of $$('[data-view]',desk))b.onclick=()=>{solo=!!+b.dataset.view;if(solo)hidden.delete(current);image.hidden=true;sync(true)};
  for(const b of $$('[data-control]',desk))b.onclick=()=>{local=!!+b.dataset.control;sync(false)};
  $m('#mdStyle').onchange=e=>{for(const f of local?[current]:modelsList)styles.set(f,e.target.value);sync(false)};
  $m('#mdHome').onclick=()=>{image.hidden=true;sync(true)};
  $m('#mdAdd').onclick=()=>{$m('#mdMenu').hidden=!$m('#mdMenu').hidden};
  for(const b of $$('[data-add]',desk))b.onclick=()=>{$m('#mdMenu').hidden=true;modelImport(key,modelsList,current,b.dataset.add).catch(e=>toast(e.message,'err'))};
  async function textures(){
    const ticket=++change;
    if(!viewer?.meta)return;
    for(const o of viewer.objects)o.tex=tex.checked?(o.meta.profiles?.[profiles.get(o.meta.owner)||'nust']||o.meta.tex):'';
    for(const name of new Set(viewer.objects.map(o=>o.tex).filter(Boolean))){
      if(ticket!==change||!desk.isConnected)return;
      if(!viewer.textures[name]?.loaded)try{await viewer.loadTexture(name,textureUrl(key,{inner:name}))}catch(e){toast(e.message,'err')}
    }
  }
  $m('#mdProfile').onchange=e=>{for(const f of local?[current]:modelsList)profiles.set(f,e.target.value);textures()};
  tex.onchange=textures;
  async function load(){
    if(!viewer||!modelsList.length)return;
    let index=0;
    async function worker(){
      while(index<modelsList.length&&desk.isConnected){
        const file=modelsList[index++];
        try{
          const pack=await PVUI.fetchPack('/api/preview/model?cat=model&key='+encodeURIComponent(key)+'&dir='+encodeURIComponent(folder(file)));
          loaded.push({file,pack});
        }catch(e){failed.set(file,e.message)}
        status.textContent='正在加载模型 '+(loaded.length+failed.size)+' / '+modelsList.length;
      }
    }
    await Promise.all([worker(),worker()]);
    if(!desk.isConnected)return;
    if(!loaded.length){status.textContent=[...failed.values()][0];return}
    loaded.sort((a,b)=>modelsList.indexOf(a.file)-modelsList.indexOf(b.file));
    const pack=combineModels(loaded);
    viewer.loadPack(pack);activate(pack.meta);sync(true);
    for(const item of loaded)item.pack.bin=null;
    await textures();
  }
  sync(false);
  load().catch(e=>status.textContent=e.message);
  return f=>{current=f;image.hidden=true;if(solo)hidden.delete(f);sync(solo)};
}

async function modelImport(key,models,current,mode){
  if(!current)throw Error('请先选择包内模板');
  let path='',source='',doc=null;
  if(mode==='folder'){
    path=(await apiPost('/api/pick-folder',{title:'选择一个完整的 SSBH 模型目录'})).path;
    if(!path)return;
    source=path.split(/[\\/]/).pop();
  }else{
    const file=await new Promise(resolve=>{
      const el=document.createElement('input');el.type='file';el.accept='.fbx,.dae';
      el.onchange=()=>resolve(el.files[0]);el.oncancel=()=>resolve(null);el.click();
    });
    if(!file)return;
    source=file.name;
    let bytes;
    try { bytes=await file.arrayBuffer(); }
    catch { throw Error('无法读取 '+source+'，请等待文件保存完成后重新选择'); }
    if(!bytes.byteLength)throw Error('模型文件为空，请重新选择');
    const payload=new Blob([bytes],{type:'application/octet-stream'});
    const route='/api/models/analyze?ext='+encodeURIComponent(source.slice(source.lastIndexOf('.')).toLowerCase());
    toast('Blender 正在分析 '+source,'info');
    for(let attempt=0;attempt<2;attempt++){
      try { doc=await apiPost(route,payload);break; }
      catch(e){
        if(!(e instanceof TypeError))throw e;
        if(attempt){
          try { await apiGet('/api/ping'); }
          catch { throw Error('本地服务已断开，请重新打开 EXVS2MODTOOLS 后再导入'); }
          throw Error('模型上传中断，请重新选择文件。尚未写入模型包');
        }
        await new Promise(resolve=>setTimeout(resolve,500));
      }
    }
  }
  if(key!==S.unitKey||S.cat!=='model')return;
  const replacing=mode==='replace', action=replacing?'替换此模型':'添加机体模型';
  const {modal}=openModal(`<h3>${action}</h3><div class="desc">${esc(path||source)}</div>
    <div class="mi-content">
    ${doc?`<h4>导入配置</h4><div class="mi-line"><select id="miProfiles"></select><button class="btn" id="miStore">保存配置</button><button class="btn" id="miDelete">删除</button></div>
    <h4>源文件分析</h4><p>${doc.meshes.length} 个网格　 ${doc.meshes.reduce((s,m)=>s+m.count,0)} 个顶点　 ${doc.bones} 根骨骼</p>
    <label>模型名称<input type="text" id="miName" ${replacing?"readonly":""} value="${esc(replacing?current.base:source.replace(/\.[^.]*$/,'').replace(/[^a-z0-9_-]/ig,'_'))}"></label>
    <div class="mi-line"><label>缩放<input type="text" id="miScale" value="1"></label>
    <label>输出上方向<select id="miAxis"><option>Y</option><option>Z</option><option>X</option></select></label>
    <label><input type="checkbox" id="miFlip" checked> 翻转 UV (V)</label></div>`:''}
    <h4>包内模板</h4>
    <select id="miTemplate" ${replacing?"disabled":""}>${models.map(f=>`<option value="${f.fileIndex}" ${f===current?'selected':''}>${esc(f.base)}</option>`).join('')}</select>
    <p class="desc">${doc?'使用模板骨骼、关节表和 Maya / Nust 材质。按同名骨骼匹配权重，无匹配的顶点绑定根骨骼。':'选择与源模型结构及贴图一致的模板。文件夹需包含模型定义、网格、骨骼、两套材质和关节表。'} 复用模板贴图集合，保存后可双击材质继续编辑。</p>
    ${doc?`<h4>包含几何体与 NUMDLB 映射</h4><div class="mi-line"><input type="text" id="miSearch" placeholder="筛选网格或材质"><input type="text" id="miAll" list="miLabels" placeholder="输入或选择 Material Label"><button class="btn" id="miApply">应用到全部</button></div>
    <datalist id="miLabels"></datalist>
    <p class="desc"><b id="miCount"></b>　输入新标签后自动创建材质槽，也可在下方添加未分配的槽。</p>
    <div class="mi-grid"><span></span><b>Mesh Object</b><b>Subindex</b><b>Material Label</b><b>基础材质</b></div>
    <div id="miMeshes">${doc.meshes.map(m=>`<div class="mi-grid" title="${esc(m.name)} · ${m.count} 顶点"><input type="checkbox" checked aria-label="包含此网格"><input class="miMesh" type="text" value="${esc(m.name)}"><small></small><input class="miLabel" type="text" list="miLabels"><select class="miBase"></select><button title="移除此映射">×</button></div>`).join('')}</div>
        <div id="miMaterials"></div><h4>输出文件</h4><p class="desc">.numdlb · .numshb · .nusktb · Maya / Nust .numatb · 模板关节表</p>`:''}
    </div><div class="modal-foot"><span class="hint" style="margin-right:auto">${replacing?'原位替换并备份，保留原 Shell 槽位。':'新增模型后，请在 Shell 表配置槽位。'}</span><button class="btn" id="miCancel">取消</button><button class="btn btn-blue" id="miGo">${action}</button></div>`,true);
  modal.classList.add('model-dialog');
  const template=$('#miTemplate'), go=$('#miGo'),rows=$$('#miMeshes .mi-grid');
  const settings=()=>({scale:+$('#miScale').value,axis:$('#miAxis').value,flip:$('#miFlip').checked,template:+template.value});
  let changes={maya:{},nust:{}},versions={},slots=[],syncSlots=()=>{};
  if(doc){
    const config=$('#miMaterials');
    function renderMaterials(profiles,profile){
      config.innerHTML=`<h4>NUMATB 材质配置</h4>
        <div class="mi-line"><select id="miProfile"></select><label><input type="checkbox" checked id="miMirror"> 同步同名贴图路径</label></div>
        <div class="mat-layout">
          <div><b>材质槽 · <span id="miTotal"></span></b>
            <div class="mi-line"><input type="text" id="miNew" placeholder="Material Label"><button class="btn" id="miAddSlot">＋ 添加</button></div>
            <input type="text" id="miFilter" placeholder="搜索材质槽">
            <div id="miSlots" class="mat-list"></div>
            <div class="mi-line"><button class="btn" id="miCopy">复制</button><button class="btn" id="miRemove">删除所选槽</button></div></div>
          <div style="min-width:0">
            <div class="mi-line"><label>Material Label<input type="text" id="miSlotName"></label><label>Shader Label<input type="text" id="miShader" placeholder="默认着色器"></label></div>
            <div class="desc" id="miOrigin"></div>
            <div id="miParams"></div>
          </div>
        </div>`;
      const types=$('#miProfile'),params=$('#miParams'),list=$('#miSlots'),newName=$('#miNew');
      const names=Object.keys(profiles);
      if(!names.length){config.textContent='模板没有可编辑的材质配置';return}
      for(const p of names){
        types.add(new Option(p==='maya'?'Maya Profile':'Nust Profile',p));
        versions[p]=profiles[p].version;
      }
      const group=(s,p)=>profiles[p]?.groups.find(g=>g.name===s.base)||profiles[p]?.groups[0];
      const make=(name,base=name)=>({name,base,edits:{maya:{},nust:{}},shaders:{}});
      slots=structuredClone(profile?.slots||[...new Set(names.flatMap(p=>profiles[p].groups.map(g=>g.name)))].map(n=>make(n)));
      let selected=slots[0];
      function draw(){
        $('#miTotal').textContent=slots.length;
        $('#miLabels').replaceChildren(...slots.map(s=>new Option(s.name,s.name)));
        list.replaceChildren();
        for(const s of slots){
          if(!s.name.toLowerCase().includes($('#miFilter').value.toLowerCase()))continue;
          const b=document.createElement('button');
          const used=rows.filter(r=>$('input',r).checked&&$('.miLabel',r).value.trim()===s.name).length;
          b.innerHTML='<b>'+esc(s.name)+'</b><small>'+esc((s.shaders[types.value]??group(s,types.value).shader)||'默认着色器')+' · '+(used?used+' 个网格':'未分配')+'</small>';
          b.classList.toggle('active',s===selected);
          b.onclick=()=>{selected=s;draw();fields()};
          list.append(b);
        }
      }
      function fields(){
        const p=types.value,g=group(selected,p);
        params.replaceChildren();params.scrollTop=0;
        $('#miSlotName').value=selected.name;
        $('#miShader').value=selected.shaders[p]??g.shader;
        $('#miOrigin').textContent='基础材质 '+g.name+' · 参数独立保存';
        g.fields.forEach((field,j)=>{
          if(!field.values&&field.kind!==11)return;
          const row=document.createElement('div');
          row.className='mi-line';
          row.innerHTML=`<span style="flex:0 0 170px">${esc(materialParamName(field.id)||field.label)} <small>#${field.id}</small></span>`;
          params.append(row);
          const original=field.values||field.text,value=selected.edits[p][j]??changes[p][field.key]??original;
          const inputs=(Array.isArray(value)?value:[value]).map(v=>{
            const input=document.createElement('input');
            input.type='text';input.value=v;row.append(input);return input;
          });
          for(const input of inputs)input.oninput=()=>{
            const v=field.kind===11?input.value:inputs.map(el=>el.value.trim()?Number(el.value):null);
            selected.edits[p][j]=v;
            if(field.kind===11&&$('#miMirror').checked){
              const peer=p==='maya'?'nust':'maya';
              const k=group(selected,peer)?.fields.findIndex(x=>x.kind===11&&
                (x.id===field.id||(materialParamName(field.id)&&materialParamName(x.id)===materialParamName(field.id))));
              if(k>=0)selected.edits[peer][k]=v;
            }
          };
        });
      }
      const exists=n=>slots.some(s=>s.name===n);
      function focusSlot(s){
        selected=s;$('#miFilter').value='';draw();fields();
        list.querySelector('.active')?.scrollIntoView({block:'nearest'});
      }
      syncSlots=(focus)=>{
        let target;
        for(const r of rows){
          const n=$('.miLabel',r).value.trim();
          if(!n||!$('input',r).checked)continue;
          if(!exists(n))slots.push(make(n,$('.miBase',r).value));
          if(focus===r)target=slots.find(s=>s.name===n);
        }
        if(target){selected=target;fields()}
        draw();
      };
      function add(copy){
        let n=newName.value.trim();
        if(copy&&!n){let i=1;while(exists(selected.name+'_'+i))i++;n=selected.name+'_'+i}
        if(!n||exists(n))return toast('请输入不重复的材质槽名称','err');
        const s=copy?{...structuredClone(selected),name:n}:make(n,selected.base);
        slots.push(s);newName.value='';focusSlot(s);update();
      }
      $('#miAddSlot').onclick=()=>add(false);
      $('#miCopy').onclick=()=>add(true);
      newName.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();add(false)}};
      $('#miRemove').onclick=()=>{
        if(slots.length===1)return toast('至少保留一个材质槽','err');
        if(rows.some(r=>$('input',r).checked&&$('.miLabel',r).value.trim()===selected.name))return toast('请先将使用此槽的网格改绑其他材质','err');
        slots.splice(slots.indexOf(selected),1);focusSlot(slots[0]);update();
      };
      $('#miSlotName').onchange=e=>{
        const n=e.target.value.trim();
        if(n===selected.name)return;
        if(!n||exists(n)){e.target.value=selected.name;return toast('材质槽名称为空或重复','err')}
        for(const r of rows)if($('.miLabel',r).value.trim()===selected.name)$('.miLabel',r).value=n;
        selected.name=n;update();draw();
      };
      $('#miShader').oninput=e=>{selected.shaders[types.value]=e.target.value.trim();draw()};
      types.onchange=()=>{draw();fields()};
      $('#miFilter').oninput=draw;
      syncSlots();fields();
    }
    const profiles=$('#miProfiles'), storage='exvs.model.profiles.'+key;
    const saved=JSON.parse(localStorage.getItem(storage)||'[]');
    function refresh(){
      profiles.innerHTML='<option value="">选择已保存配置</option>'+saved.map((x,i)=>`<option value="${i}">${esc(x.name)}</option>`).join('');
      localStorage.setItem(storage,JSON.stringify(saved));
    }
    refresh();
    $('#miStore').onclick=()=>{
      const name=prompt('配置名称（缩放、坐标轴、UV、模板和材质映射）');
      if(!name)return;
      syncSlots();
      const profile={...settings(),name,slots:structuredClone(slots),changes:structuredClone(changes),versions,labels:rows.map(r=>$('.miLabel',r).value),meshes:rows.map(r=>$('.miMesh',r).value),bases:rows.map(r=>$('.miBase',r).value),included:rows.map(r=>$('input',r).checked)};
      const i=saved.findIndex(x=>x.name===name);
      if(i<0)saved.push(profile);else saved[i]=profile;
      refresh();profiles.value=String(saved.indexOf(profile));
    };
    $('#miDelete').onclick=()=>{if(profiles.value!==''){saved.splice(+profiles.value,1);refresh()}};
    function update(){
      const counts=new Map(), materials=new Set();
      let n=0;
      for(const r of rows){
        const name=$('.miMesh',r).value.trim(), label=$('.miLabel',r).value.trim();
        const active=$('input',r).checked, index=counts.get(name)||0;
        $('small',r).textContent=active?index:'—';
        const base=$('.miBase',r),slot=slots.find(s=>s.name===label);
        if(slot)base.value=slot.base;
        base.disabled=!!slot&&slot.name===slot.base;
        if(active){counts.set(name,index+1);if(label)materials.add(label);n++}
      }
      $('#miCount').textContent='Meshes '+n+' / '+rows.length+'　Materials '+materials.size;
    }
    $('#miMeshes').oninput=update;
    $('#miMeshes').onchange=e=>{
      const r=e.target.closest('.mi-grid');
      if(e.target.matches('.miBase')){
        const s=slots.find(x=>x.name===$('.miLabel',r).value.trim());
        if(s&&s.base!==e.target.value){
          if((Object.keys(s.edits.maya).length||Object.keys(s.edits.nust).length||Object.keys(s.shaders).length)&&!confirm('更换基础材质将重置该槽的参数，继续吗？'))return update();
          s.base=e.target.value;s.edits={maya:{},nust:{}};s.shaders={};
        }
      }
      syncSlots(r);update();
    };
    for(const r of rows)$('button',r).onclick=()=>{
      $('input',r).checked=false;syncSlots();update();
    };
    $('#miApply').onclick=()=>{
      const value=$('#miAll').value.trim();
      if(!value)return toast('请输入材质标签','err');
      rows.forEach(r=>{if($('input',r).checked)$('.miLabel',r).value=value});
      syncSlots();update();
    };
    $('#miSearch').oninput=e=>rows.forEach(r=>r.hidden=!($('.miMesh',r).value+' '+$('.miLabel',r).value).toLowerCase().includes(e.target.value.toLowerCase()));
    async function labels(profile){
      const id=template.value;
      go.disabled=true;
      const j=await apiPost('/api/models/template',{key,template:id});
      if(!modal.isConnected||template.value!==id)return;
      changes={maya:{},nust:{}};
      versions={};
      if(profile?.changes&&Object.keys(j.profiles).every(p=>profile.versions?.[p]===j.profiles[p].version))
        changes=structuredClone(profile.changes);
      if(profile?.slots&&!Object.keys(j.profiles).every(p=>profile.versions?.[p]===j.profiles[p].version))throw Error('模板已改变，请重新选择配置');
      const opts=j.labels.map(t=>`<option>${esc(t)}</option>`).join('');
      $('#miLabels').innerHTML=opts;
      rows.forEach((r,i)=>{
        const base=$('.miBase',r), label=$('.miLabel',r);
        const initial=j.entries.find(e=>e.mesh_object_name===doc.meshes[i].name)?.material_label||j.entries[i]?.material_label||j.labels[0];
        base.innerHTML=opts;
        base.value=j.labels.includes(profile?.bases?.[i])?profile.bases[i]:initial;
        label.value=profile?.labels?.[i]??(r.dataset.custom?label.value:initial);
        label.oninput=()=>r.dataset.custom='1';
        if(profile){
          $('.miMesh',r).value=profile.meshes?.[i]??doc.meshes[i].name;
          $('input',r).checked=profile.included?.[i]??true;
        }
      });
      renderMaterials(j.profiles,profile);
      update();
      $('#miSearch').oninput({target:$('#miSearch')});
      go.disabled=!opts;
    }
    profiles.onchange=()=>{
      const p=saved[profiles.value];if(!p)return;
      $('#miScale').value=p.scale;$('#miAxis').value=p.axis;$('#miFlip').checked=p.flip;
      if(!replacing&&models.some(f=>f.fileIndex===p.template))template.value=p.template;
      labels(p).catch(e=>toast(e.message,'err'));
    };
    template.onchange=()=>labels().catch(e=>toast(e.message,'err'));
    labels().catch(e=>toast(e.message,'err'));
  }
  $('#miCancel').onclick=closeModal;
  go.onclick=async()=>{
    go.disabled=true;
    try{
      syncSlots();
      const options=doc?{...settings(),slots,changes,versions,token:doc.token,name:$('#miName').value.trim(),
        parts:rows.flatMap((r,index)=>$('input',r).checked?[{index,name:$('.miMesh',r).value,material:$('.miLabel',r).value,base:$('.miBase',r).value}]:[])}:{path,template:+template.value};
      const result=await apiPost(replacing?'/api/models/replace':'/api/models/add',{key,model:current.fileIndex,...options});
      if(modal.isConnected)closeModal();
      toast(replacing?'已替换 '+result.name+' · 备份 '+result.backup:'已添加 #'+result.slot+' · '+result.name+'，可在 Shell 表中配置槽位','ok');
      if(S.unitKey===key&&S.cat==='model')loadDetail(false);
    }catch(e){toast(e.message,'err');go.disabled=false}
  };
}
