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
  pendingTexture=false;delete window.filecraftMetrics;
}
function selectFile(list){
  if(busy||step!==0)return;
  const candidate=list[0],length=list.length;$('files').value='';
  if(length!==1)return notice('每次仅支持一个文件');
  if(reached&&!confirm('更换文件会覆盖后续解析和渲染结果，是否继续？'))return;
  if(file){description='';chatText='';$('description').value='';}
  clearResults();file=candidate;$('file-list').textContent=file.name;
  $('size').textContent=`${Math.ceil(file.size/1024)} KB · 点击重新选择`;go(0);
}
$('files').onchange=e=>selectFile(e.target.files);
$('dropzone').ondragover=e=>e.preventDefault();
$('dropzone').ondrop=e=>{e.preventDefault();selectFile(e.dataTransfer.files);};
let online=false,chatText='';
$('mode').textContent='本地模式';
fetch('/api/chat').then(r=>r.json()).then(({enabled})=>{
  online=enabled;if(online)$('mode').textContent='回车发送至模型，请勿输入敏感信息';
}).catch(()=>{});
const renderHelp='可输入“检查纹理”“修复白模”“恢复原材质”“基础色”“线框”或“重置视角”。';
const labels={standard:'原始材质',texture:'直接贴图',basic:'基础色',wire:'线框'};
let pendingTexture=false;
function localAction(text){
  const texture=/白模|纯白|纹理|贴图|材质|UV/i.test(text);
  if(/不要|不必|先别|仅解释|为什么|原因|检查|诊断/.test(text))return texture?'diagnose':null;
  if(/重置视角|居中|适配视图/.test(text))return 'fit';
  if(/线框/.test(text))return 'wire';
  if(/基础色|纯色/.test(text)&&!/基础色贴图/.test(text))return 'basic';
  if(/原始?材质|原始配色|恢复默认/.test(text))return 'standard';
  if(texture||/修改|重绘|重试|重新渲染|修复|解决一下/.test(text))return texture||pendingTexture?'texture':'standard';
}
function applyAction(action){
  if(action==='fit'){renderer?.fit();return say(renderer?'视角已重置。':recovery);}
  if(action==='diagnose'){
    pendingTexture=true;
    return say(renderer?.diagnose?.()||'当前预览没有可用的纹理诊断。');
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
    const action=localAction(text);
    if(action)return applyAction(action);
    if(!online)return say(renderHelp);
    // 只接收受支持的操作名，过期响应不得修改已切换的文件或视图。
    const current=renderer,source=file,last=$('history').lastChild;
    api('/api/chat',{text,preview:true}).then(data=>{
      if(file!==source||renderer!==current||step!==2||last!==$('history').lastChild)return;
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
  const classification=await classify(file);
  model=classification.format;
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
    }catch(error){say(`修改失败，已恢复原画面：${error.message}`);return window.filecraftMetrics;}
  }
  renderer?.dispose();renderer=null;
  const canvas=$('scene');canvas.style.visibility='hidden';
  for(let attempt=0;attempt<2;attempt++){
    const label=labels[mode];
    $('scene-state').textContent=`${attempt?'修正并重试':'生成并验证'} ${model.toUpperCase()} 渲染代码（${label}）…`;
    let candidate;
    try{
      // 浏览器会缓存导入失败的模块，用户重新发起时允许再次获取。
      const path=`/model/${model}/${mode}.mjs`;
      const module=await import(mode==='standard'?path:`${path}?request=${Date.now()}`);
      candidate=await module.render(canvas,file,onStatus);
      const result=candidate.verify();
      renderer=candidate;
      say(`结果展示员：${model.toUpperCase()} ${label}预览已通过 WebGL 画面验证。`);
      if(renderer.diagnose)say(renderer.diagnose()+'\n'+renderHelp);
      return result;
    }catch(error){
      candidate?.dispose();
      if(attempt)throw new Error(`渲染失败，已重试一次：${error.message}`);
      // 依据实际绘制诊断选择替代方案，避免反复执行同一段代码。
      mode=mode!=='wire'&&/图元|三角形/.test(error.message)?'wire':mode==='basic'?'wire':'basic';
      say(`模型文件渲染员：${error.message}。改用${mode==='wire'?'线框':'基础色'}重试。`);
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
const recovery='可发送“线框”或“基础色”重新渲染。若资源缺失，请返回更换为自包含模型。';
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
