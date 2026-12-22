import {randomUUID} from 'node:crypto';
import type {Analysis,Task,Question} from './contracts.ts';
import {matchesTable} from './file-detection.ts';

export function descriptionFor(task:Task){
 return [task.description,...(task.analysis?.history??[]).map(q=>q.answer)].filter(Boolean).join('\n');
}
export function delimiterHint(text:string){
 const raw=Array.from(text.matchAll(/(?:分隔符|delimiter)\s*(?:是|为|[:：=])?\s*(制表符|逗号|分号|竖线|\\t|[^\s\p{L}])/giu)).at(-1)?.[1];
 return raw&&({'制表符':'\t','逗号':',','分号':';','竖线':'|','\\t':'\t'} as Record<string,string>)[raw]||raw;
}
export function stopAnalysis(task:Task,reason:string){
 task.status='failed';task.datasets[0].status='failed';task.datasets[0].diagnostic=reason;
 task.rendering={status:task.render?'unavailable':'not_requested',diagnostic:reason};
}
function ask(task:Task,stage:Question['stage'],text:string){
 const a=task.analysis!;
 // 同一问题允许多轮补充，由问题标识和版本防止重复提交。
 task.question={id:randomUUID(),stage,text,revision:a.revision};task.status='waiting';task.clarificationUsed=true;
}
function fields(format:string,preview:string,delimiter?:string){
 if(format==='csv')return preview.split(/\r?\n/,1)[0].split(delimiter||',').map(s=>s.trim().replace(/^"|"$/g,''));
 return [...new Set(Array.from(preview.matchAll(/"([^"\n]{1,100})"\s*:/g),m=>m[1]))];
}
const industries:[RegExp,string,string][]=[
 [/井(?:眼)?轨迹|井斜|测斜|\bMD\b.*\bINC\b.*\bAZI(?:MUTH)?\b/i,'石油天然气','井轨迹测量记录'],
 [/井深|井场|油气|石油|测井|钻井|well_id|wellLog/i,'石油天然气','井场测量记录'],
 [/地理|地信|GIS|FeatureCollection|经纬度|图层/i,'地理信息','地理要素定位'],
 [/建筑|BIM|IFC\w+|构件/i,'建筑工程','构件信息管理'],
 [/库存|仓储|出入库|sku/i,'仓储物流','库存管理'],
 [/气象|降雨|降水量/i,'气象','气象观测']
];
// 只从用户说明提取必填项，允许逐项补充，后一次明确纠正覆盖前值。
export function collectDescription(task:Task){
 const history=task.analysis?.history??[],description=descriptionFor(task);
 const last=(pattern:RegExp)=>{
  const value=Array.from(description.matchAll(pattern)).at(-1)?.[1]?.trim();
  return value&&!/^(未知|不确定|不清楚|不知道|待定|无|未填写)$/.test(value)?value:'';
 };
 const type=last(/(?:文件类型|(?<!存储)类型|格式)[：:是为 =]+([^，,。；;\n]+)/g)||last(/\b(csv|json|txt|ifc|gltf|glb)\b/gi);
 const industry=last(/(?:应用行业|行业)[：:是为 =]+([^，,。；;\n]+)/g)||last(/(?:^|[，,。；;\n ])(?!应用行业)([\p{L}]{2,12})行业/gu);
 const storage=last(/(?:存储(?:信息|内容|方式|类型)?|文件内容|数据内容|内容|编码)[：:是为 =]+([^，,。；;\n]+)/g)||last(/(按行存储|逐行记录|二进制|文本存储)/g);
 const a:Analysis=task.analysis={version:2,revision:task.analysis?.revision??0,history,format:type,industry,storage,
  content:'待分析',organization:'待分析',purpose:'待分析',plan:'待分析',output:'待分析',evidence:[],uncertainty:[],confidence:{}};
 const missing=[!type&&'文件类型',!industry&&'应用行业',!storage&&'存储信息'].filter(Boolean);
 if(missing.length){
  a.uncertainty=missing.map(item=>`缺少${item}`);
  ask(task,'complete',`文件分析员：请补充${missing.join('、')}。例如：${missing.map(item=>`${item}：…`).join('，')}。`);
  return false;
 }
 return true;
}
export function reviewAnalysis(task:Task){
 const d=task.datasets[0],info=d.detection!, format=d.format;
 // 检测异常也交给解析阶段处理，分析阶段仅记录可用证据和不确定项。
 const a=task.analysis!,{history,format:type,industry,storage}=a,description=descriptionFor(task);
 const confirm=history.at(-1)?.stage==='confirm'?history.at(-1)?.answer:undefined;
 const keys=fields(format,info.preview,info.delimiter), labels=keys.join('、');
 const lines=info.binary?[]:info.preview.split(/\r\n?|\n/,12).map(s=>s.trim()).filter(s=>s&&!/^(#|!|\/\/)/.test(s));
 const sample=lines.map(s=>s.split(/[\s,;|，；~^]+/));
 const width=sample[0]?.length??0;
 const regular=width>1&&sample.length>1&&sample.every(row=>row.length===width);
 const header=labels.slice(0,360), dataIndustry=industries.find(([re])=>re.test(`${task.files[0].name} ${labels} ${format} ${info.binary?'':info.preview.slice(0,512).replace(/\s+/g,' ')}`));
 const domain=industries.find(([re])=>re.test(confirm||''))??industries.find(([re])=>re.test(description))??dataIndustry;
 const declaredIndustry=industries.find(([re])=>re.test(industry))?.[1]||industry;
 const stated=Array.from(description.matchAll(/(?:用于|用途[：:是为 ]+)([^，。\n]{1,120})/g)).at(-1)?.[1];
 const depth=keys.some(k=>/^(?:depth|深度|井深|D)(?:[_(（].*)?$/i.test(k));
 const mode=Array.from(description.matchAll(/垂深|测深|垂直深度|沿井深度/g)).at(-1)?.[0];
 const spatial=keys.some(k=>['lines','meshes'].includes(k));
 const trajectory=domain?.[2]==='井轨迹测量记录';
 a.evidence=[...info.evidence,task.description,...history.map(q=>q.answer||'')];
 a.confidence={format:info.confidence,industry:.8,storage:.9,organization:format==='unknown'?.1:.9,content:header?.9:.6,purpose:stated||domain||spatial?.8:.4};
 const purpose=stated||(trajectory?'根据测点记录分析井眼走向':domain?.[2])||(spatial?'空间几何展示':`${industry}：${storage}的查询与核对`);
 const surveyHeader=trajectory&&/\bMD\b.*\bINC\b.*\bAZI(?:MUTH)?\b/i.test(lines[0]||'');
 a.content=surveyHeader?'测深、井斜角、方位角':header?`字段：${header}`:trajectory?'井轨迹测点记录':format==='json'?'JSON 容器':`${type}记录`;
 a.organization=info.binary?'二进制存储，内部组织未验证':format==='csv'?'首行为字段，每行一条记录':format==='json'?(/^\s*\[/.test(info.preview)?'JSON 数组及其元素':'JSON 对象与嵌套属性'):format==='ifc'?'IFC 实体及关联':regular?`样本按行组织，每行 ${width} 列`:format==='unknown'?'分隔文本，存在多种拆列方式':'按行存储，未发现稳定列结构';
 a.purpose=purpose;
 const layout=Array.from(description.matchAll(/(?:组织方式|记录结构|数据组织)[：:是为 ]+([^。；\n]+)/g)).at(-1)?.[1];
 if(layout)a.organization+=`；用户说明：${layout}`;
 // 这里输出供用户审阅的方案，不生成代码或调用解析员。
 if(format==='json'){
  a.plan='校验 JSON 语法，逐层读取对象属性和数组元素';
  a.output=spatial?'保留原始层级，提取有效的线段或网格用于预览':'保留 JSON 层级和字段类型';
 }else if(info.binary){
  a.plan='按格式规范核对记录布局和解码能力，不支持时报告原因';
  a.output='支持解码时输出字段记录，否则返回诊断';
 }else if(format==='csv'||regular||format==='unknown'){
  a.plan=format==='csv'?`按 ${JSON.stringify(info.delimiter||',')} 分列，校验表头和各行列数`:'识别分隔符和表头，核对各行列数，保留无表头首行';
  a.output=`按原顺序输出记录数组，${header?`字段为 ${header}`:'无表头时按列编号'}，保留字段原值`;
 }else{
  a.plan='逐行读取文本，无法稳定拆列时保留原文';a.output='原始文本及结构诊断';
 }
 const hint=delimiterHint(description);
 const conflict=(format==='csv'&&(/^json/i.test(type)||!!hint&&hint!==info.delimiter&&!matchesTable(info.preview,hint)))||
  (format==='json'&&/^csv/i.test(type));
 const unclearStructure=!layout&&(info.binary||((format==='unknown'||format==='text'&&!regular)&&!/按行存储|逐行记录|每行一条/.test(description)));
 if(info.issue)a.uncertainty.push(info.issue);
 if(unclearStructure){
  a.confidence.organization=.1;
  a.uncertainty.push(info.binary?'未确定二进制记录布局':'未识别出唯一、稳定的列结构');
 }
 if(conflict)a.uncertainty.push('说明与文件结构不一致，将以文件检测结果为准');
 if(depth)a.content+=`，深度含义：${mode||'未确定（测深或垂深）'}`;
 if(/不确定|用途未知|可能是|待确认/.test(description)&&!stated||dataIndustry&&dataIndustry[1]!==declaredIndustry){
  a.confidence.purpose=.4;a.uncertainty.push('行业用途为推测');
 }
}
