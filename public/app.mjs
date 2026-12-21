import { createRenderer } from './renderer.mjs';
const $=id=>document.getElementById(id);
const incomplete='文件尚未完成解析，请补充信息完成解析工作';
const modelMessage='当前文件为模型文件，无需解析，可以直接渲染';
let file,task,model,renderer,page=0,step=0,reached=0,busy=false,description='',submitted='';
function element(tag,text,cls){
  const node=document.createElement(tag);node.textContent=text??'';if(cls)node.className=cls;return node;
}
function notice(text=''){$('notice').textContent=text;}
function say(text,role){
  const log=$('history');log.append(element('p',text,role));log.scrollTop=log.scrollHeight;
}
async function api(url,body){
  const options=body instanceof FormData?{body}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  const response=await fetch(url,{method:'POST',...options});const data=await response.json();
  if(!response.ok)throw new Error(data.error||'请求失败');return data;
}
function ready(){return Boolean(model||task?.datasets[0].parsed);}
// reached 记录已访问页面。前后切换只改变可见性，不重复解析或重建场景。
function update(){
  $('work').classList.toggle('initial',step===0);
  ['source','results','preview'].forEach((id,i)=>$(id).hidden=i!==step);
  $('back').hidden=$('forward').hidden=reached===0;
  $('back').disabled=busy||step===0;$('forward').disabled=busy||step>=reached;
  $('folder').disabled=$('entry').disabled=busy;
  $('process').hidden=step===2;$('process').disabled=$('files').disabled=$('description').disabled=busy;
  $('process').textContent=step===1&&ready()?'渲染结果':'解析文件';
  $('fit').hidden=!renderer;
}
function go(to){step=to;reached=Math.max(to,reached);notice();update();}
$('back').onclick=()=>go(step-1);
$('forward').onclick=()=>go(step+1);
function clearResults(){
  renderer?.dispose();renderer=null;task=null;model=null;reached=0;page=0;
  $('datasets').replaceChildren();$('data-view').hidden=true;$('data-content').textContent='';
  $('render-download').hidden=true;$('metrics').textContent='';$('message').textContent='';
  // 同一画布不能在 WebGL 1 与 WebGL 2 间切换，更换文件时重建画布。
  const canvas=$('scene'),fresh=canvas.cloneNode(false);
  fresh.onclick=canvas.onclick;fresh.style.visibility='';canvas.replaceWith(fresh);
  pendingTexture=false;lastRenderError='';delete window.filecraftMetrics;
}
import {selection,dropped,localResolver} from './model-input.mjs';
let input,resolveLocal,mainPath;
function choose(index){
  clearResults();[mainPath,file]=input.models[index];resolveLocal=localResolver(input,mainPath);
  $('file-list').textContent=mainPath;
  $('size').textContent=`${input.files?input.files.size+' 个文件 · ':''}${Math.ceil(input.size/1024)} KB · 点击重新选择`;go(0);
}
async function selectFile(list){
  if(busy||step!==0)return;
  busy=true;update();notice('正在读取文件…');
  try{
    const entries=await list;if(!entries.length)return notice();
    if(reached&&!confirm('更换文件会覆盖后续解析和渲染结果，是否继续？'))return notice();
    const next=await selection(entries);
    if(file){description='';chatText='';$('description').value='';}
    input=next;
    $('entry').replaceChildren(...input.models.map(([path],i)=>new Option(path,String(i))));
    $('entry').hidden=input.models.length<2;choose(0);
  }catch(error){notice(`读取失败：${error.message}`);}
  finally{busy=false;update();}
}
$('entry').onchange=e=>{
  if(reached&&!confirm('更换主文件会覆盖后续结果，是否继续？')){e.target.selectedIndex=input.models.findIndex(([path])=>path===mainPath);return;}
  choose(e.target.selectedIndex);
};
$('folder').onchange=$('files').onchange=e=>{
  const entries=Array.from(e.target.files,f=>[f.webkitRelativePath||f.name,f]);e.target.value='';selectFile(entries);
};
$('dropzone').ondragover=e=>e.preventDefault();
$('dropzone').ondrop=e=>{e.preventDefault();if(!busy)selectFile(dropped(e.dataTransfer));};
let online=false,chatText='';
$('mode').textContent='本地模式';
fetch('/api/chat').then(r=>r.json()).then(({enabled})=>{
  online=enabled;if(online)$('mode').textContent='在线模式 · 渲染会发送结构摘要、说明和诊断，请勿输入敏感信息';
}).catch(()=>{});
let classification,previousCode='',instructions='';
const renderHelp='可输入“检查纹理”“修复白模”“线框”，或“重新生成代码，改为俯视并增加亮度”。';
const labels={standard:'原始材质',texture:'直接贴图',basic:'基础色',wire:'线框'};
let pendingTexture=false,lastRenderError='';
function rebuildCanvas(){
  const canvas=$('scene'),fresh=canvas.cloneNode(false);
  fresh.onclick=canvas.onclick;canvas.replaceWith(fresh);return fresh;
}
function localAction(text){
  const texture=/白模|纯白|纹理|贴图|材质|UV/i.test(text);
  if(/不要|不必|先别|仅解释|为什么|原因|检查|诊断/.test(text))return texture?'diagnose':null;
  if(/重置视角|居中|适配视图/.test(text))return 'fit';
  if(/线框/.test(text))return 'wire';
  if(/基础色|纯色/.test(text)&&!/基础色贴图/.test(text))return 'basic';
  if(/原始?材质|原始配色|恢复默认/.test(text))return 'standard';
  if(/重建|重新加载/.test(text)||lastRenderError&&/修改|重绘|重试|重新渲染|修复|解决/.test(text))return 'rebuild';
  if(texture||/修改|重绘|重试|重新渲染|修复|解决一下/.test(text))return texture||pendingTexture?'texture':'rebuild';
}
function applyAction(action){
  if(busy)return say('正在渲染，请等待本轮完成。');
  if(action==='rebuild'){
    renderer?.dispose();renderer=null;pendingTexture=false;
    delete window.filecraftMetrics;$('metrics').textContent='';
    return run('standard');
  }
  if(action==='fit'){renderer?.fit();return say(renderer?'视角已重置。':recovery);}
  if(action==='diagnose'){
    pendingTexture=true;
    return say(lastRenderError||renderer?.diagnose?.()||'当前预览没有可用的纹理诊断。');
  }
  if(!Object.hasOwn(labels,action))return say(renderHelp);
  if(action==='texture'&&!renderer?.change)action='standard';
  if(action==='texture'&&!window.filecraftMetrics?.textureCount)return say(renderer.diagnose());
  pendingTexture=false;
  return run(action);
}
function send(ask=false){
  const text=$('description').value.trim();if(!text)return;
  const preview=Boolean(model&&step===2);
  if(!preview)description=[description,text].filter(Boolean).join('\n').slice(-4000);
  say(text,'user');$('description').value='';
  if(!ask)return;
  if(preview){
    const rewrite=/重写|重新生成|修改代码|双面|红色|蓝色|视角调整|俯视|顶视|正视|提亮|亮度|重算法线|灯光/.test(text)&&!/不要|先别|为什么|仅解释/.test(text);
    const action=rewrite?'rebuild':localAction(text);
    if(action==='rebuild'||!renderer)instructions=[instructions,text].join('\n').slice(-2000);
    if(action)return applyAction(action);
    if(!online)return say(renderHelp);
    // 只接收受支持的操作名，过期响应不得修改已切换的文件或视图。
    const current=renderer,source=file,last=$('history').lastChild;
    api('/api/chat',{text,preview:true,diagnostic:lastRenderError.slice(0,2000)}).then(data=>{
      if(file!==source||renderer!==current||step!==2||last!==$('history').lastChild)return;
      if(data.action==='rebuild'&&current)instructions=[instructions,text].join('\n').slice(-2000);
      if(data.action)applyAction(data.action);else say(data.reply||renderHelp);
    }).catch(()=>{if(last===$('history').lastChild&&step===2)say('在线助手暂不可用，仍可本地操作。'+renderHelp);});
    return;
  }
  if(online){
    chatText=[chatText,text].filter(Boolean).join('\n').slice(-4000);
    say('正在回复…');const reply=$('history').lastChild;
    api('/api/chat',{text:chatText}).then(data=>{reply.textContent=data.reply||'助手暂时不可用，仍可继续解析';})
      .catch(error=>{reply.textContent=error.message;});
  }else if(!file)say('已记录。请选择文件后点击“解析文件”。');
  else if(model)say(modelMessage);
  else if(ready())say('已记录。如需应用补充信息，请返回数据源重新解析。');
  else say('已记录。点击“解析文件”时会一并提交补充信息。');
}
$('description').onkeydown=e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send(true);}
};
import { classify } from './classify.mjs';
async function parse(){
  if(!file)return notice('请先选择文件');
  if(reached&&step===0&&submitted===description)return go(1);
  if(step===0&&reached&&!confirm('重新解析会覆盖后续结果，是否继续？'))return;
  const waiting=task?.status==='waiting'?task:null;
  clearResults();submitted=description;go(1);$('message').textContent='正在识别文件…';
  classification=await classify(file);
  previousCode='';instructions=description;
  model=classification.format;
  if(!model)say(`文件分类员：${classification.evidence}。`);
  if(model){
    $('datasets').textContent=file.name;$('message').textContent=modelMessage;
    say(`文件分类员：${classification.evidence}。${modelMessage}`);return;
  }
  $('message').textContent='正在解析文件…';
  if(waiting){
    task=await api(`/api/tasks/${waiting.id}/answer`,{questionId:waiting.question.id,answer:description});
  }else{
    const form=new FormData();form.append('files',file);
    form.append('options',JSON.stringify({render:true,description}));task=await api('/api/tasks',form);
  }
  const [d]=task.datasets;
  const row=element('div','','dataset'),info=element('div','','dataset-info');
  info.append(element('strong',d.name));
  if(d.detection){
    const details=element('details');details.open=!d.parsed;
    details.append(element('summary',`识别：${d.format==='unknown'?'未确定':d.format} · 置信度 ${Math.round(d.detection.confidence*100)}%`),element('p',d.detection.evidence.join('；')));
    if(d.detection.preview)details.append(element('pre',d.detection.preview));info.append(details);
  }
  if(d.agent){
    const trace=element('details');trace.append(element('summary','资料、验证与复用记录'));
    for(const source of d.agent.sources)trace.append(element('p',`${source.id} · ${source.version||source.retrievedAt||'未标版本'} · ${source.summary}`));
    if(d.agent.planDigest)trace.append(element('p',`计划摘要 ${d.agent.planDigest.slice(0,16)}`));
    if(d.agent.caseMatch)trace.append(element('p',d.agent.caseMatch));
    if(d.agent.caseId)trace.append(element('p',`案例 ${d.agent.caseId.slice(0,16)}`));
    for(const repair of d.agent.repairs)trace.append(element('p',`第 ${repair.attempt} 轮 · ${repair.diagnostic} · ${repair.passed?'验证通过':'未通过'}`));
    if(d.agent.verification)trace.append(element('p',d.agent.verification.join('；')));
    if(d.agent.storageDiagnostic)trace.append(element('p',d.agent.storageDiagnostic));
    info.append(trace);
  }
  row.append(info);$('datasets').append(row);
  if(!d.parsed){
    $('message').textContent=incomplete;
    const reason=task.question?.text||d.diagnostic||incomplete;
    info.append(element('p',reason));say(reason+'\n如为分隔表，可说明分隔符后继续解析。');return;
  }
  const link=element('a','解析代码');link.href=`/api/tasks/${task.id}/datasets/${d.id}/code`;link.download='parse.mjs';row.append(link);
  $('message').textContent=d.parsed.warnings.join('；');showData();
  say(`${file.name} 已完成解析。${d.parsed.geometries.length?'可以渲染结果。':'未发现可绘制的空间数据。'}`);
}
const onStatus=s=>{if(s.status==='failed')notice(s.diagnostic);};
async function renderModel(mode){
  if(renderer?.change){
    try{
      const result=renderer.change(mode);
      say(`已切换到${labels[mode]}并重新渲染，画面验证通过。${renderer.diagnose()}`);
      return result;
    }catch(error){
      lastRenderError=`材质修改失败：${error.message}`;
      try{renderer.verify();}catch{throw error;}
      $('scene-state').textContent=lastRenderError+'，旧画面验证通过并保留。';
      notice(lastRenderError);say($('scene-state').textContent);
      return null;
    }
  }
  renderer?.dispose();renderer=null;
  let canvas=rebuildCanvas();canvas.style.visibility='hidden';
  const failures=[];
  for(let attempt=0;attempt<2;attempt++){
    const label=labels[mode];
    $('scene-state').textContent=`模型文件渲染员正在${attempt?'修订':'生成'} ${model.toUpperCase()} 渲染代码…`;
    let candidate,stage='生成与编译';
    $('render-download').hidden=true;
    try{
      const job=await api('/api/model/render',{...classification,mode,instructions,previous:previousCode,
        diagnostic:failures.at(-1)||lastRenderError,retry:Boolean(attempt)});
      previousCode=job.script;
      const trace=element('details');
      trace.append(element('summary',`模型文件渲染员 · ${job.author} · ${job.id.slice(0,10)}`),element('p',job.source),element('pre',job.entry));
      $('history').append(trace);$('history').scrollTop=$('history').scrollHeight;
      stage='模块导入';
      const path=`/model/${model}/${mode}.mjs?id=${job.id}&request=${crypto.randomUUID()}`;
      const module=await import(path);
      stage='加载与绘制';
      candidate=await module.render(canvas,file,onStatus,resolveLocal);
      stage='首帧验证';
      const result=candidate.verify();
      const colored=classification.format==='obj'||classification.format==='fbx';
      const expectedColor=colored&&mode!=='wire';
      if(!result?.vertices||result.status==='failed'||result.visiblePixels===0)throw Error('未检测到可见图元');
      if(expectedColor&&!result.redPixels&&!result.greenPixels&&!result.bluePixels)throw Error('模型包含材质颜色，但实际画面没有检测到对应颜色');
      // 候选画布保持隐藏，验证通过才交给展示页。
      renderer=candidate;
      if(candidate.resourceIds?.length){
        try{await api('/api/model/resources/archive',{ids:candidate.resourceIds});say('外部资源已通过加载与首帧验证，并归档到本地资源目录。');}
        catch(error){say(`预览成功，资源归档失败：${error.message}`);}
      }
      const link=$('render-download');link.href=path;link.download=`${model}-renderer.mjs`;link.hidden=false;
      say(`结果展示员：${model.toUpperCase()} ${label}预览已通过 WebGL 画面验证。`);
      if(renderer.diagnose)say(renderer.diagnose()+'\n'+renderHelp);
      return result;
    }catch(error){
      candidate?.dispose();
      failures.push(`${label} · ${stage}：${error.message}`);
      if(attempt)throw new Error(`渲染失败，已重试一次：${failures.join('；')}`);
      canvas=rebuildCanvas();canvas.style.visibility='hidden';
      if(stage==='首帧验证')mode=mode==='wire'?'basic':'wire';
      say(`模型文件渲染员：${failures[0]}。重新核对加载接口并修订代码，自动重试一次。`);
    }
  }
}
async function render(mode){
  if(reached===2&&!mode)return go(2);
  mode??='standard';
  go(2);$('scene-state').textContent='正在加载场景…';
  let result;
  if(model)result=await renderModel(mode);
  else{
    if(!task.datasets[0].parsed.geometries.length){$('scene-state').textContent='当前文件没有可渲染的空间数据';return;}
    renderer=createRenderer($('scene'),task.datasets,onStatus);
    result=renderer.verify();
  }
  if(!result)return;
  lastRenderError='';
  $('scene').style.visibility='visible';window.filecraftMetrics=result;
  $('scene-state').textContent='';$('metrics').textContent=`${result.vertices.toLocaleString()} 顶点 · 首帧 ${result.firstFrameMs.toFixed(1)} ms · 拖动旋转，滚轮缩放`;
  if(!model){
    const status=await api(`/api/tasks/${task.id}/render-check`,{...result,digest:task.rendering.digest});
    $('render-download').href=`/api/tasks/${task.id}/render-code`;
    $('render-download').hidden=!['success','partial'].includes(status.status);
    notice(status.diagnostic);
  }
}
$('process').onclick=()=>run();
const recovery='可发送“线框”或“基础色”重新渲染。若资源缺失，请返回并一起选择模型及依赖文件，或选择完整文件夹或 ZIP。';
async function run(mode){
  if(busy)return;
  busy=true;notice();update();
  try{
    if(mode||step===1&&ready())await render(mode);else{send();await parse();}
  }catch(error){
    if(step===1)$('message').textContent=incomplete;
    if(step===2){
      $('scene-state').textContent=model?'渲染失败。'+recovery:'渲染未完成';
      renderer?.dispose();renderer=null;reached=1;
      lastRenderError=error.message;delete window.filecraftMetrics;$('metrics').textContent='';
    }
    notice(error.message);say(error.message+(model?'\n'+recovery:''));
  }finally{busy=false;update();}
}
function showData(){
  const data=task.datasets[0].parsed.data;
  const rows=Array.isArray(data)?data:data&&typeof data==='object'?Object.entries(data).map(([key,value])=>({key,value})):[data];
  const pages=Math.max(1,Math.ceil(rows.length/30));$('data-view').hidden=false;$('pages').hidden=pages===1;
  $('page-label').textContent=`${page+1} / ${pages}`;
  const content=JSON.stringify(rows.slice(page*30,page*30+30),null,2);
  $('data-content').textContent=content.length>60000?content.slice(0,60000)+'\n… 下载完整解析数据查看':content;
  $('previous').disabled=page===0;$('next').disabled=page===pages-1;
}
$('previous').onclick=()=>{page--;showData();};$('next').onclick=()=>{page++;showData();};
$('json-download').onclick=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(task.datasets[0].parsed,null,2)],{type:'application/json'}));
  const a=element('a');a.href=url;a.download=`${file.name}.parsed.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
$('fit').onclick=()=>renderer?.fit();
$('scene').onclick=e=>{const hit=renderer?.pick(e.offsetX,e.offsetY);if(hit)notice(`${file.name} · 源坐标：${hit.source.join(', ')}`);};
window.addEventListener('beforeunload',()=>renderer?.dispose());
update();
