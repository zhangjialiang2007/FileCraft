import { createRenderer } from './renderer.mjs';
const $=id=>document.getElementById(id);
const incomplete='文件尚未完成解析，请查看右侧消息。';
const modelMessage='当前文件为模型文件，无需解析，可以直接渲染';
const templatesKey='filecraft-input-templates';
let templates=[];
try{const saved=JSON.parse(localStorage.getItem(templatesKey)||'[]');if(Array.isArray(saved))templates=saved.filter(item=>typeof item==='string'&&item.trim()).slice(0,20);}catch{}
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
  const response=await fetch(url,{method:'POST',...options});
  if(!response.headers.get('content-type')?.includes('application/json')){
    if(response.status===404&&url.endsWith('/render-instructions'))throw new Error('当前服务没有渲染规则接口，请重启 FileCraft 后刷新页面。');
    throw new Error(`服务未返回 JSON（HTTP ${response.status}），请检查当前服务版本。`);
  }
  const data=await response.json();
  if(!response.ok){
    if(['FILE_REQUIRED','FILE_MISMATCH'].includes(data.code))$('replacement').hidden=false;
    throw new Error(data.error||'请求失败');
  }
  return data;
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
  $('respond').hidden=!(task?.status==='waiting'||failedTask());$('respond').disabled=busy;
  $('respond').textContent=failedTask()?'补充并重新处理':renderRuleRequired()?'提交渲染规则':'继续分析';
  const approved=task?.status==='analyzed'&&!draft&&!$('description').value.trim();
  $('process').textContent=approved?'解析文件':renderRuleRequired()?'渲染结果':step===1&&ready()&&!interactive()?'渲染结果':'继续分析';
  $('results').querySelector('h1').textContent=task?.phase==='analysis'?'文件分析':'解析结果';
  $('fit').hidden=!renderer;
}
function go(to){step=to;reached=Math.max(to,reached);notice();update();}
function saveTemplates(next){try{localStorage.setItem(templatesKey,JSON.stringify(next));templates=next;return true;}catch{notice('浏览器无法保存模板，请检查本地存储设置。');return false;}}
function closeTemplatePicker(){$('template-picker').hidden=true;$('use-template').setAttribute('aria-expanded','false');}
function refreshTemplatePicker(){
  const picker=$('template-picker');picker.replaceChildren();
  // 使用独立按钮，避免删除模板时同时触发填入操作。
  templates.forEach((item,index)=>{
    const row=element('div','','template-row'),use=element('button',item,'template-use'),remove=element('button','×','template-delete');
    use.type=remove.type='button';use.title=item;remove.setAttribute('aria-label',`删除模板 ${item}`);
    use.onclick=()=>{$('description').value=item;$('description').focus();closeTemplatePicker();notice('已填入输入模板，可直接修改后提交。');};
    remove.onclick=()=>{
      if(!saveTemplates(templates.filter((_,i)=>i!==index)))return;
      refreshTemplatePicker();notice('输入模板已删除。');
      (picker.querySelectorAll('.template-delete')[Math.min(index,templates.length-1)]||$('use-template')).focus();
    };
    row.append(use,remove);picker.append(row);
  });
  if(!templates.length)closeTemplatePicker();
}
$('save-template').onclick=()=>{
  const value=$('description').value.trim();
  if(!value){notice('请先输入要保存的模板内容。');return;}
  if(templates.includes(value)){notice('该输入模板已经保存。');return;}
  if(saveTemplates([value,...templates].slice(0,20))){refreshTemplatePicker();notice('输入模板已保存。');}
};
$('use-template').onclick=()=>{
  if(!templates.length){notice('还没有保存的输入模板。');return;}
  const picker=$('template-picker');picker.hidden=!picker.hidden;
  $('use-template').setAttribute('aria-expanded',String(!picker.hidden));
  if(!picker.hidden)picker.querySelector('.template-use').focus();
};
document.addEventListener('click',event=>{if(!event.target.closest('.template-actions'))closeTemplatePicker();});
$('template-picker').onkeydown=event=>{if(event.key==='Escape'){closeTemplatePicker();$('use-template').focus();}};
refreshTemplatePicker();
$('back').onclick=()=>go(step-1);
$('forward').onclick=()=>go(step+1);
function clearResults(){
  draft='';retryKey=undefined;sessionStorage.removeItem('activeTask');
  $('replacement').hidden=true;$('replacement').value='';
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
  }else if(!file)say('已记录。请选择文件后点击“继续分析”。');
  else if(model)say(modelMessage);
  else if(ready())say('已记录。如需应用补充信息，请返回数据源重新解析。');
  else say('已记录。点击“继续分析”时会一并提交补充信息。');
}
$('description').oninput=()=>{if(task?.status==='analyzed')update();};
$('description').onkeydown=e=>{
  if(e.key!=='Enter'||e.shiftKey||e.isComposing)return;
  e.preventDefault();
  if(!interactive())return send(true);
  const value=e.target.value.trim();
  if(value){draft=[draft,value].filter(Boolean).join('\n');say(value,'user');e.target.value='';say('已记录，请点击按钮提交。');update();}
};
let draft='',retryKey;
function failedTask(){return task?.status==='failed'||task?.rendering.status==='failed';}
function renderRuleRequired(){return Boolean(task?.datasets[0]?.parsed&&(!task.rendering?.instructions||task.rendering?.status==='failed'));}
function interactive(){return task?.status==='waiting'||task?.status==='analyzed'||failedTask()||renderRuleRequired();}
$('respond').onclick=()=>run();
async function respond(){
  const value=$('description').value.trim(),text=[draft,value].filter(Boolean).join('\n');
  const waiting=task.status==='waiting';
  if(task.status==='analyzed'){
    const result=await api(`/api/tasks/${task.id}/${text?'answer':'parse'}`,{revision:task.analysis.revision,answer:text});
    if(value)say(value,'user');$('description').value='';return presentTask(result);
  }
  if(renderRuleRequired()){
    if(!text)return notice('请填写渲染规则后再继续');
    const instructionText=task.rendering?.status==='failed'&&task.rendering.instructions?`${task.rendering.instructions}\n${text}`:text;
    const result=await api(`/api/tasks/${task.id}/render-instructions`,{instructions:instructionText});
    if(value)say(value,'user');$('description').value='';presentTask(result);
    draft='';
    say(`数据渲染员：${result.rendering.trace.plan.reason}。正在绘制…`);
    return render();
  }
  if(!text)return notice('请先输入答复或补充说明');
  if(!waiting&&retryKey?.description!==text)retryKey={description:text,requestId:crypto.randomUUID()};
  const body=waiting?{questionId:task.question.id,answer:text}:{...retryKey};
  const replacement=$('replacement').files[0];
  if(!waiting&&replacement)body.bytes=await new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(replacement);
  });
  const result=await api(`/api/tasks/${task.id}/${waiting?'answer':'follow-ups'}`,body);
  if(value)say(value,'user');$('description').value='';presentTask(result);
}
import { classify } from './classify.mjs';
async function parse(){
  if(!file)return notice('请先选择文件');
  if(reached&&step===0&&submitted===description)return go(1);
  if(step===0&&reached&&!confirm('重新解析会覆盖后续结果，是否继续？'))return;
  classification=await classify(file);
  if(!classification.format&&!description.trim()){
    const prompt=$('history').firstElementChild.textContent;
    notice(prompt);$('description').focus();return;
  }
  clearResults();submitted=description;go(1);$('message').textContent='正在识别文件…';
  previousCode='';instructions=description;
  model=classification.format;
  if(model){
    $('datasets').textContent=file.name;$('message').textContent=modelMessage;
    say(`文件分类员：当前文件类型：${model==='three-json'?'Three.js Object 场景':model.toUpperCase()}。${modelMessage}`);return;
  }
  $('message').textContent='文件分析员正在核对文件与说明…';
  const form=new FormData();form.append('files',file);
  form.append('options',JSON.stringify({render:true,description}));
  const result=await api('/api/tasks',form);
  // 优先显示内容检测结果，避免将伪装后缀当成实际文件类型。
  const format=result.datasets[0].format;
  const label=format==='text'&&/\.txt$/i.test(file.name)?'TXT 文本文件':format==='text'?'文本文件':format.toUpperCase();
  say(`文件分类员：${format==='unknown'?classification.evidence:`当前文件类型：${label}`}。`);
  presentTask(await resumeAnalysis(result));
}
async function resumeAnalysis(saved){
  if(saved.status!=='waiting'||saved.question?.stage!=='confirm')return saved;
  const response=await fetch(`/api/tasks/${saved.id}/resume-analysis`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({questionId:saved.question.id})
  });
  if(response.status===404)throw new Error('当前端口仍在运行旧版文件分析服务，请重启 FileCraft 后刷新页面，无需填写分隔符。');
  if(!response.ok)throw new Error('恢复分析未完成，请稍后刷新页面。');
  return response.json();
}
function presentTask(next){
  clearResults();task=next;go(1);
  description=submitted=task.description;
  const [d]=task.datasets;
  if(interactive())sessionStorage.setItem('activeTask',task.id);
  if(task.parentTaskId)say(`关联原任务 ${task.parentTaskId}，正在查看新任务 ${task.id}`);
  const row=element('div','','dataset'),info=element('div','','dataset-info');
  info.append(element('strong',d.name));
  if(task.analysis&&task.phase==='analysis'){
    const summary=element('dl','','analysis');
    const fields={format:'文件类型',industry:'应用行业',storage:'存储信息',content:'具体内容',organization:'组织方式',purpose:'行业用途',plan:'解析计划',output:'输出结构'};
    for(const [key,label] of Object.entries(fields))summary.append(element('dt',label),element('dd',task.analysis[key]||'待补充'));
    info.append(summary);
  }
  if(d.detection&&task.question?.stage!=='complete'){
    const details=element('details');details.open=task.status==='failed';
    details.append(element('summary',`识别：${d.format==='unknown'?'未确定':d.format} · 置信度 ${Math.round(d.detection.confidence*100)}%`),element('p',d.detection.evidence.join('；')));
    if(d.detection.preview)details.append(element('pre',d.detection.preview));info.append(details);
  }
  if(d.agent){
    const trace=element('details');trace.append(element('summary','资料、验证与复用记录'));
    for(const source of d.agent.sources){
      if(source.id==='filecraft:unknown'){
        trace.append(element('p','当时未能确定解析方式。这条记录不代表文件类型限制。'));
      }else trace.append(element('p',`${source.id} · ${source.version||source.retrievedAt||'未标版本'} · ${source.summary}`));
    }
    if(d.agent.planDigest)trace.append(element('p',`计划摘要 ${d.agent.planDigest.slice(0,16)}`));
    if(d.agent.caseMatch)trace.append(element('p',d.agent.caseMatch));
    if(d.agent.caseId)trace.append(element('p',`案例 ${d.agent.caseId.slice(0,16)}`));
    for(const repair of d.agent.repairs){
      const diagnostic=repair.diagnostic==='invalid_plan_or_input'?'解析方案或输入未通过校验':repair.diagnostic;
      trace.append(element('p',`${repair.attempt?`第 ${repair.attempt} 次修订`:'首次验证'} · ${diagnostic} · ${repair.passed?'验证通过':'未通过'}`));
    }
    if(d.agent.verification)trace.append(element('p',d.agent.verification.join('；')));
    if(d.agent.storageDiagnostic)trace.append(element('p',d.agent.storageDiagnostic));
    info.append(trace);
  }
  if(task.rendering?.trace){
    const trace=element('details');trace.append(element('summary','数据渲染员记录'));
    trace.append(element('p',`用户规则：${task.rendering.instructions||'未填写'}`));
    if(task.rendering.trace.plan)trace.append(element('p',`渲染计划：${task.rendering.trace.plan.mode} · ${task.rendering.trace.plan.reason}`));
    if(task.rendering.trace.verification)trace.append(element('p',task.rendering.trace.verification.join('；')));
    info.append(trace);
  }
  row.append(info);$('datasets').append(row);
  if(task.status==='analyzed'){
    const notes=task.analysis.uncertainty;
    if(notes.length)info.append(element('p',`分析提示：${notes.join('；')}`));
    $('message').textContent='分析已结束，可点击“解析文件”。';
    say(`文件分析员：${notes.length?'部分信息未确定，不影响交接。':'分析已完成。'}点击“解析文件”交给文件解析员，或输入补充说明后继续分析。`);
    return;
  }
  if(!d.parsed){
    $('message').textContent=task.question?'请在右侧补充说明后点击“继续分析”。':incomplete;
    const reason=task.question?.text||d.diagnostic||incomplete;
    info.append(element('p',reason));
    if(task.question)say(reason);
    else if(task.phase==='analysis')say(`文件分析员 · ${reason}，尚未进入解析阶段。`);
    else say(`文件解析员 · 处理失败，${reason}\n未交付解析代码。`);
    return;
  }
  const link=element('a','解析代码');link.href=`/api/tasks/${task.id}/datasets/${d.id}/code`;link.download='parse.mjs';row.append(link);
  $('message').textContent=d.parsed.warnings.join('；');showData();
  if(renderRuleRequired()){
    const example=d.parsed.geometries.length?'使用蓝色显示':'以 X、Y、Z 三列为坐标，按行连成三维折线';
    $('message').textContent='解析已完成，请填写渲染规则后点击“渲染结果”。';
    say(`${d.name} 已完成解析。请填写渲染规则（必填），例如：${example}。然后点击“渲染结果”。`);
  }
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
      const expectedColor=colored&&result?.expectsPrimaryColor&&mode!=='wire';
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
    renderer=createRenderer($('scene'),task.datasets,onStatus,task.rendering.trace?.plan);
    result=renderer.verify();
  }
  if(!result)return;
  lastRenderError='';
  $('scene').style.visibility='visible';window.filecraftMetrics=result;
  const count=result.modelVertices??result.vertices;
  const overlay=count===result.vertices?'':` · 含线框绘制 ${result.vertices.toLocaleString()} 顶点`;
  $('scene-state').textContent='';$('metrics').textContent=`${count.toLocaleString()} 顶点${overlay} · 首帧 ${result.firstFrameMs.toFixed(1)} ms · 拖动旋转，滚轮缩放`;
  if(model&&result.textureCount&&!renderer?.diagnose)say(`当前场景有 ${result.textureCount} 张可用基础色贴图。`);
  if(!model){
    const status=await api(`/api/tasks/${task.id}/render-check`,{...result,digest:task.rendering.digest});
    $('render-download').href=`/api/tasks/${task.id}/render-code`;
    $('render-download').hidden=!['success','partial'].includes(status.status);
    task.rendering=status;
    if(status.status==='failed')throw new Error(status.diagnostic||'渲染验证失败');
    notice(status.diagnostic);
  }
}
$('process').onclick=()=>run();
const recovery='可发送“线框”或“基础色”重新渲染。若资源缺失，请返回并一起选择模型及依赖文件，或选择完整文件夹或 ZIP。';
async function run(mode){
  if(busy)return;
  busy=true;notice();update();
  try{
    if(interactive())return await respond();
    if(mode||step===1&&ready())await render(mode);else{send();await parse();}
  }catch(error){
    if(step===1)$('message').textContent=renderRuleRequired()?error.message:incomplete;
    if(step===2){
      if(!model&&task?.rendering.status==='pending'){
        try{task.rendering=await api(`/api/tasks/${task.id}/render-check`,{digest:task.rendering.digest,clientFailure:error.message.slice(0,500)});}
        catch(reportError){say(reportError.message);}
      }
      if(failedTask()){
        sessionStorage.setItem('activeTask',task.id);
        $('render-download').hidden=true;
        say('渲染失败，解析数据和解析代码已保留。请补充坐标或场景说明后重新处理。');
      }
      $('scene-state').textContent=model?'渲染失败。'+recovery:'渲染未完成';
      renderer?.dispose();renderer=null;reached=1;
      lastRenderError=error.message;delete window.filecraftMetrics;$('metrics').textContent='';
    }
    notice(error.message);say(error.message+(model?'\n'+recovery:''));
  }finally{busy=false;update();}
}
import {renderResult} from './result-view.mjs';
function showData(){
  $('data-view').hidden=false;$('pages').hidden=true;
  renderResult($('data-content'),task.datasets[0]);
}
$('json-download').onclick=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(task.datasets[0].parsed,null,2)],{type:'application/json'}));
  const a=element('a');a.href=url;a.download=`${file.name}.parsed.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
$('fit').onclick=()=>renderer?.fit();
$('scene').onclick=e=>{const hit=renderer?.pick(e.offsetX,e.offsetY);if(hit)notice(`${file.name} · 源坐标：${hit.source.join(', ')}`);};
window.addEventListener('beforeunload',()=>renderer?.dispose());
sessionStorage.removeItem('activeTask');
update();
