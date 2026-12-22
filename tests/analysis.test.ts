import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const root=await mkdtemp(path.join(tmpdir(),'filecraft-analysis-'));
process.env.FILECRAFT_DATA=root;
delete process.env.FILECRAFT_MODEL;
const {processTask,newTask,answerTask,loadTask,parseAnalyzedTask}=await import('../src/workflow.ts');
after(()=>rm(root,{recursive:true,force:true}));
const survey='文件类型：井轨迹，应用行业：石油天然气，存储信息：井轨迹测点';
const submit=(description='',text='depth,value\n1,3\n2,4')=>processTask(newTask([{name:'sample.txt',text}],false,description));
test('井轨迹交接后保留首个测点及原始精度',async()=>{
 for(const name of ['井轨迹.txt','survey.custom','survey']){
  const text='# 井轨迹\r\n0  0\t0\r\n1.2E2\t3.2  45';
  const analysis=await processTask(newTask([{name,text}],true,survey));
  assert.equal(analysis.status,'analyzed');assert.equal(analysis.datasets[0].agent,undefined);
  assert.match(analysis.analysis!.organization,/3 列/);assert.match(analysis.analysis!.purpose,/井眼走向/);
  const task=await parseAnalyzedTask(analysis),d=task.datasets[0];
  assert.equal(task.status,'success');assert.equal(task.analysis?.industry,'石油天然气');
  assert.deepEqual(d.parsed?.data,[{'列1':'0','列2':'0','列3':'0'},{'列1':'1.2E2','列2':'3.2','列3':'45'}]);
  assert.deepEqual(d.parsed?.geometries,[]);assert.deepEqual(d.agent?.repairs,[]);assert.ok(d.code);assert.ok(d.agent?.caseId);
 }
});
test('测斜表头与无表头科学计数法',async()=>{
 const data=await parseAnalyzedTask(await submit(survey,'MD   INC AZI\n100 1 35\n120 2 38'));
 assert.deepEqual(data.datasets[0].parsed?.data,[{MD:'100',INC:'1',AZI:'35'},{MD:'120',INC:'2',AZI:'38'}]);
 const points=await parseAnalyzedTask(await submit(survey,'1E3,0,0\n1200,1,2'));
 assert.equal((points.datasets[0].parsed?.data as unknown[]).length,2);
});
test('未填写拒绝分析，允许超过三轮补充，不提前解析',async()=>{
 let task=await submit('','a,b\n1,2');assert.match(task.question!.text,/文件类型、应用行业、存储信息/);
 for(const answer of ['不知道','类型：CSV','行业：通用','不清楚','存储信息：清单']){
  assert.equal(task.status,'waiting');assert.equal(task.analysis?.content,'待分析');assert.equal(task.datasets[0].agent,undefined);
  await assert.rejects(parseAnalyzedTask(task));task=await answerTask(task,task.question!.id,answer);
 }
 assert.equal(task.status,'analyzed');assert.equal(task.analysis?.revision,5);assert.equal(task.analysis?.industry,'通用');
 assert.equal(task.analysis?.storage,'清单');assert.match(task.analysis!.plan,/分列/);assert.match(task.analysis!.output,/记录数组/);
 assert.equal(task.datasets[0].parsed,undefined);
});
test('未知二进制可交接，解析员报告能力限制',async()=>{
 const task=await processTask(newTask([{name:'sample.xyzdata',bytes:'AP8qABE=',size:5}],false,'类型：声谱，行业：声学，存储信息：二进制'));
 assert.equal(task.status,'analyzed');assert.equal(task.question,undefined);assert.equal(task.datasets[0].agent,undefined);
 assert.equal((await parseAnalyzedTask(task)).status,'failed');
});
test('非规则文本无需用户解释组织方式即可交接',async()=>{
 for(const text of ['井轨迹说明：按测深排序','1 2 3\n4 5']){
  const ready=await submit(survey,text);assert.equal(ready.status,'analyzed');assert.equal(ready.question,undefined);
  const result=await parseAnalyzedTask(ready);assert.equal(result.status,'partial');assert.equal(result.datasets[0].parsed?.data,text);
 }
});
test('恢复原问题，拒绝过期答复，纠正后等待交接',async()=>{
 const first=await submit();assert.equal(first.question?.stage,'complete');
 const saved=await loadTask(first.id);assert.deepEqual(saved.question,first.question);
 const next=await answerTask(saved,saved.question!.id,survey);assert.equal(next.status,'analyzed');
 const result=await answerTask(next,undefined,'是垂深');assert.match(result.analysis!.content,/深度含义：垂深/);assert.equal(result.status,'analyzed');
 assert.equal(result.analysis?.history.length,2);await assert.rejects(answerTask(first,first.question!.id,'确认'));
 assert.equal((await parseAnalyzedTask(result)).status,'success');
});
test('拒绝与格式冲突，最新纠正覆盖原说明',async()=>{
 const refusal=await submit();await answerTask(refusal,refusal.question!.id,'跳过');assert.equal((await loadTask(refusal.id)).status,'failed');
 const conflict=await submit('格式为JSON，行业：通用，存储信息：清单','a,b\n1,2\n3,4');
 assert.equal(conflict.status,'analyzed');assert.match(conflict.analysis!.uncertainty.join(''),/不一致/);
 const ready=await answerTask(conflict,undefined,'类型：CSV');assert.equal(ready.status,'analyzed');assert.equal(ready.analysis?.format,'CSV');
});
