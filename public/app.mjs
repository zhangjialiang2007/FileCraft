import { createRenderer } from './renderer.mjs';
const $ = id => document.getElementById(id);
let file, task, renderer, selected, page = 0;
const labels = {pending:'处理中',success:'已验证',partial:'部分成功',failed:'失败',waiting:'等待澄清',not_requested:'未请求',unavailable:'无空间数据'};
function notice(text=''){$('notice').textContent=text;}
async function api(url,body){
 const options=body instanceof FormData?{body}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
 const response=await fetch(url,{method:'POST',...options});const data=await response.json();if(!response.ok)throw new Error(data.error||'请求失败');return data;
}
function selectFile(list){
 const candidate=list.length===1?list[0]:null;
 file=candidate&&candidate.size<=10*1024*1024?candidate:null;
 $('files').value='';
 $('file-list').replaceChildren(element('p',file?`${file.name} · ${Math.ceil(file.size/1024)} KB`:'尚未选择文件'));
 notice(file?'':candidate?'文件不能超过 10 MiB':'每次仅支持一个文件');
}
$('files').onchange=e=>selectFile(e.target.files);
$('dropzone').ondragover=e=>e.preventDefault();$('dropzone').ondrop=e=>{e.preventDefault();selectFile(e.dataTransfer.files);};
$('sample').onclick=()=>{
 const positions=[[-1,0,-1],[1,0,-1],[1,0,1],[-1,0,1],[0,1.5,0],[0,-1.5,0]];
 const meshes=[[0,1,4,2,3,4,1,2,5,3,0,5],[1,2,4,3,0,4,0,1,5,2,3,5]].map((indices,i)=>({positions,indices,color:i?[.25,.55,1]:[.32,.9,.85]}));
 selectFile([new File([JSON.stringify({meshes})],'octahedron.json',{type:'application/json'})]);
};
async function busy(button,action){button.disabled=true;try{notice();await action();}catch(e){notice(e.message);}finally{button.disabled=false;}}
$('process').onclick=()=>busy($('process'),async()=>{
 if(!file)throw new Error('请先选择文件或载入示例');
 const form=new FormData();form.append('files',file);form.append('options',JSON.stringify({render:$('render').checked,description:$('description').value}));
 task=await api('/api/tasks',form);await display();
});
$('submit-answer').onclick=()=>busy($('submit-answer'),async()=>{task=await api(`/api/tasks/${task.id}/answer`,{questionId:task.question.id,answer:$('answer').value});await display();});
function element(tag,text,className){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;}
async function display(){
 renderer?.dispose();renderer=null;$('scene').width=$('scene').width;$('metrics').textContent='WebGL';
 $('render-download').hidden=true;$('empty-scene').hidden=false;$('scene-state').textContent=labels[task.rendering.status];$('task-state').textContent=labels[task.status];$('question').hidden=task.status!=='waiting';$('question-text').textContent=task.question?.text||'';
 const container=$('datasets');container.replaceChildren();$('data-view').hidden=true;
 const [d]=task.datasets;
  const row=element('div',undefined,'dataset'),icon=element('div',d.format.toUpperCase(),'dataset-icon'),info=element('div',undefined,'dataset-info');info.append(element('strong',d.name));info.append(element('small',d.digest?`v1 · ${d.digest.slice(0,12)} · ${d.parsed.geometries.reduce((s,g)=>s+g.positions.length,0)} 顶点`:`来源 ${d.id.slice(0,8)}`));
  if(d.detection){
   const details=element('details');details.open=!d.parsed;
   details.append(element('summary',`识别：${d.format==='unknown'?'未确定':d.format} · 置信度 ${Math.round(d.detection.confidence*100)}%`),element('p',d.detection.evidence.join('；')));
   if(d.detection.preview)details.append(element('pre',d.detection.preview));info.append(details);
  }
  if(d.diagnostic||d.parsed?.warnings.length)info.append(element('p',d.diagnostic||d.parsed.warnings.join('；')));
  const actions=element('div',undefined,'dataset-actions');
  if(d.parsed){const link=element('a','解析代码','button');link.href=`/api/tasks/${task.id}/datasets/${d.id}/code`;link.download='parse.mjs';actions.append(link);}
  row.append(icon,info,element('span',labels[d.status],`status ${d.status}`),actions);container.append(row);
 selected=d;page=0;showData();
 if(task.status==='waiting')return;
 if(task.rendering.status==='pending'){
  try{
   renderer=createRenderer($('scene'),task.datasets,status=>{if(status.status==='failed'){$('scene-state').textContent='渲染异常';notice(status.diagnostic);}});
   const result=renderer.verify();task.rendering=await api(`/api/tasks/${task.id}/render-check`,{...result,digest:task.rendering.digest});$('scene-state').textContent=labels[task.rendering.status];$('empty-scene').hidden=true;
   $('metrics').textContent=`${result.vertices.toLocaleString()} 顶点 · 首帧 ${result.firstFrameMs.toFixed(1)} ms · 绘制 ${result.frameMs.toFixed(2)} ms`;
   $('render-download').href=`/api/tasks/${task.id}/render-code`;$('render-download').hidden=!['success','partial'].includes(task.rendering.status);if(task.rendering.diagnostic||result.diagnostics.length)notice(task.rendering.diagnostic||[...new Set(result.diagnostics)].join('；'));
   window.filecraftMetrics=result;
  }catch(e){notice(e.message);$('scene-state').textContent='验证失败';try{await api(`/api/tasks/${task.id}/render-check`,{status:'failed',digest:task.rendering.digest,diagnostic:e.message});}catch{}}
 }else if(task.rendering.diagnostic)notice(task.rendering.diagnostic);
}
function showData(){
 if(!selected?.parsed)return;const data=selected.parsed.data;const rows=Array.isArray(data)?data:typeof data==='object'&&data!==null?Object.entries(data).map(([key,value])=>({key,value})): [data];const pages=Math.max(1,Math.ceil(rows.length/30));page=Math.max(0,Math.min(page,pages-1));$('data-view').hidden=false;$('data-title').textContent=`${selected.name} · 源数据`;$('page-label').textContent=`${page+1} / ${pages}`;
 const content=JSON.stringify(rows.slice(page*30,page*30+30),null,2);$('data-content').textContent=content.length>60000?content.slice(0,60000)+'\n… 此页内容过大，下载完整解析数据查看':content;$('previous').disabled=page===0;$('next').disabled=page===pages-1;
}
$('previous').onclick=()=>{page--;showData();};$('next').onclick=()=>{page++;showData();};
$('json-download').onclick=()=>{if(!selected)return;const url=URL.createObjectURL(new Blob([JSON.stringify(selected.parsed,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`${selected.name}.parsed.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('fit').onclick=()=>renderer?.fit();
$('scene').onclick=e=>{const hit=renderer?.pick(e.offsetX,e.offsetY);if(hit)notice(`${selected.name} · 源坐标：${hit.source.join(', ')}`);};
window.addEventListener('beforeunload',()=>renderer?.dispose());
