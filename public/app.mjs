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
  $('scene').width=$('scene').width;delete window.filecraftMetrics;
}
function selectFile(list){
  if(busy||step!==0)return;
  const candidate=list[0],length=list.length;$('files').value='';
  if(length!==1)return notice('每次仅支持一个文件');
  if(candidate.size>10*1024*1024)return notice('文件不能超过 10 MiB');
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
function send(ask=false){
  const text=$('description').value.trim();if(!text)return;
  description=[description,text].filter(Boolean).join('\n').slice(-4000);
  say(text,'user');$('description').value='';
  if(!ask)return;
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
async function modelFormat(){
  const head=await file.slice(0,65536).text();
  if(head.startsWith('glTF'))return 'glb';
  if(head.startsWith('Kaydara FBX Binary')||/FBXHeaderExtension\s*:/.test(head))return 'fbx';
  if(/^\s*\{/.test(head)){
    if(/"asset"\s*:\s*\{[^}]*"version"\s*:\s*"2\.0"/.test(head))return 'gltf';
    return file.name.toLowerCase().endsWith('.gltf')?'gltf':null;
  }
  if(/^v\s+[-+.\d]/m.test(head)&&/^[fl]\s+[-\d]/m.test(head))return 'obj';
  return file.name.match(/\.(obj|fbx|gltf|glb|ply|stl)$/i)?.[1].toLowerCase();
}
async function parse(){
  if(!file)return notice('请先选择文件');
  if(reached&&step===0&&submitted===description)return go(1);
  if(step===0&&reached&&!confirm('重新解析会覆盖后续结果，是否继续？'))return;
  const waiting=task?.status==='waiting'?task:null;
  clearResults();submitted=description;go(1);$('message').textContent='正在识别文件…';
  model=await modelFormat();
  if(model){
    $('datasets').textContent=file.name;$('message').textContent=modelMessage;say(modelMessage);return;
  }
  $('message').textContent='正在解析文件…';
  if(waiting){
    task=await api(`/api/tasks/${waiting.id}/answer`,{questionId:waiting.question.id,answer:description});
  }else{
    const form=new FormData();form.append('files',file);
    form.append('options',JSON.stringify({render:true,description}));task=await api('/api/tasks',form);
  }
  const [d]=task.datasets;
  if(['glb','gltf'].includes(d.format)&&!d.detection?.issue){
    model=d.format;$('datasets').textContent=file.name;$('message').textContent=modelMessage;say(modelMessage);return;
  }
  const row=element('div','','dataset'),info=element('div','','dataset-info');
  info.append(element('strong',d.name));
  if(d.detection){
    const details=element('details');details.open=!d.parsed;
    details.append(element('summary',`识别：${d.format==='unknown'?'未确定':d.format} · 置信度 ${Math.round(d.detection.confidence*100)}%`),element('p',d.detection.evidence.join('；')));
    if(d.detection.preview)details.append(element('pre',d.detection.preview));info.append(details);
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
async function render(){
  if(reached===2)return go(2);
  go(2);$('scene-state').textContent='正在加载场景…';
  const datasets=model?[await (await import('/model.mjs')).loadModel(file,model)]:task.datasets;
  if(!datasets[0].parsed.geometries.length){$('scene-state').textContent='当前文件没有可渲染的空间数据';return;}
  renderer=createRenderer($('scene'),datasets,s=>{if(s.status==='failed')notice(s.diagnostic);});
  const result=renderer.verify();window.filecraftMetrics=result;
  $('scene-state').textContent='';$('metrics').textContent=`${result.vertices.toLocaleString()} 顶点 · 首帧 ${result.firstFrameMs.toFixed(1)} ms · 拖动旋转，滚轮缩放`;
  if(!model){
    const status=await api(`/api/tasks/${task.id}/render-check`,{...result,digest:task.rendering.digest});
    $('render-download').href=`/api/tasks/${task.id}/render-code`;
    $('render-download').hidden=!['success','partial'].includes(status.status);
    notice(status.diagnostic);
  }
}
$('process').onclick=async()=>{
  if(busy)return;
  busy=true;notice();update();
  try{
    if(step===1&&ready())await render();else{send();await parse();}
  }catch(error){
    if(step===1)$('message').textContent=incomplete;
    if(step===2){$('scene-state').textContent='渲染未完成';renderer?.dispose();renderer=null;reached=1;}
    notice(error.message);say(error.message);
  }finally{busy=false;update();}
};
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
