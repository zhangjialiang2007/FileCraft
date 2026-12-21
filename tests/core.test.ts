import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateParser, verifyParser, executeParser, runCode, digest } from '../src/execution.ts';
import { answerTask, loadTask, newTask, processTask } from '../src/workflow.ts';
import { summarize } from '../src/contracts.ts';

for (const format of ['json','csv','xyz','gltf']) test(`${format} 模板自测与摘要`, async () => {
  const verified = await verifyParser(format); assert.equal(verified.digest,digest(verified.code)); assert.equal(verified.tests.length,3);
});
test('受信重生成修复一次并对不可修复配置失败关闭', async () => {
  const repaired = await verifyParser('json', undefined, 'const parseFile=()=>{throw new Error("broken")};');
  assert.equal(repaired.tests.length,4); assert.equal(repaired.digest,digest(generateParser('json')));
  await assert.rejects(verifyParser('csv',['missing']),/一次修复仍失败/);
});
test('语义错误通过契约仍需修复，字段大小写只允许唯一匹配',async()=>{
  const candidate=generateParser('xyz').replace("add('points', data);","add('points', data.map(p=>p.reverse()));");
  const fixed=await verifyParser('xyz',undefined,candidate);
  assert.equal(fixed.tests.length,4);assert.notEqual(fixed.digest,digest(candidate));
  const task=await processTask(newTask([{name:'upper',text:'X,Y,Z\n3,2,1'}],true));
  assert.deepEqual(task.datasets[0].parsed?.geometries[0].positions,[[3,2,1]]);
  const pending=await processTask(newTask([{name:'ambiguous',text:'east,north,height\n1,2,3'}],true));
  const failed=await answerTask(pending,pending.question!.id,'坐标=east,north,missing');
  assert.equal(failed.status,'failed');assert.equal(failed.datasets[0].code,undefined);
});
test('CSV 保留引号、换行和空字段', async () => {
  const parsed = await executeParser(generateParser('csv'),'name,value\r\n"a,b","line1\nline2"\r\n"a""b",');
  assert.deepEqual(parsed.data,[{name:'a,b',value:'line1\nline2'},{name:'a"b',value:''}]);assert.equal(parsed.geometries.length,0);
});
test('源坐标精度与普通 JSON 不伪造场景', async () => {
  const text='{"points":[[10000000.001,20000000,0]],"unit":"m"}';const parsed=await executeParser(generateParser('json'),text);
  assert.equal(parsed.geometries[0].positions[0][0],10000000.001);
  assert.equal((await executeParser(generateParser('json'),'{"columns":[1,2,3]}')).geometries.length,0);
});
test('无效坐标诊断、损坏结构与越界保护', async () => {
  const parsed=await executeParser(generateParser('json'),'{"points":[[1,2,3],[null,1,2]]}');assert.equal(parsed.warnings.length,1);
  await assert.rejects(executeParser(generateParser('csv'),'x,y,z\n1,,3'),/无效坐标/);
  await assert.rejects(executeParser(generateParser('xyz'),'1 2'),/三个有限坐标/);
  await assert.rejects(executeParser(generateParser('gltf'),'{"asset":{"version":"2.0"},"buffers":[{"uri":"https://example.com/a.bin"}]}'),/内嵌/);
});
test('glTF 节点平移、索引与基础色', async()=>{
  const buffer=Buffer.alloc(36);[0,0,0,1,0,0,0,1,0].forEach((v,i)=>buffer.writeFloatLE(v,i*4));
  const value={asset:{version:'2.0'},buffers:[{uri:`data:application/octet-stream;base64,${buffer.toString('base64')}`,byteLength:36}],bufferViews:[{buffer:0,byteLength:36}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3'}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],nodes:[{mesh:0,translation:[10000000,0,0]}],scenes:[{nodes:[0]}]};
  const parsed=await executeParser(generateParser('gltf'),JSON.stringify(value));assert.deepEqual(parsed.geometries[0].positions[1],[10000001,0,0]);
});
test('仅接受一个文件，保留仅解析与同源下载入口',async()=>{
  const file={name:'a.json',text:'{"value":42}'};
  assert.throws(()=>newTask([file,file],false),/一个文件/);
  assert.throws(()=>newTask([],false),/一个文件/);
  const task=await processTask(newTask([file],false));
  assert.equal(task.status,'success');assert.equal(task.rendering.status,'not_requested');assert.equal(task.datasets[0].status,'success');
  assert.deepEqual((await runCode(task.datasets[0].code!,'{"value":42}')),task.datasets[0].parsed);assert.equal((await loadTask(task.id)).id,task.id);
});
test('澄清持久化、恢复与重放拒绝',async()=>{
  const waiting=await processTask(newTask([{name:'a.csv',text:'east,north,height\n1,2,3'}],true));assert.equal(waiting.status,'waiting');assert.equal((await loadTask(waiting.id)).clarificationUsed,true);
  const done=await answerTask(waiting,waiting.question!.id,'坐标=east,north,height');assert.equal(done.status,'success');assert.equal(done.datasets[0].parsed!.geometries.length,1);
  await assert.rejects(answerTask(await loadTask(done.id),waiting.question!.id,'仅表格'),/已提交/);
});
test('一次答复仍含糊则任务失败且不返回猜测数据',async()=>{
  const waiting=await processTask(newTask([{name:'a.csv',text:'a,b,c\n1,2,3'}],true));const failed=await answerTask(waiting,waiting.question!.id,'不知道');assert.equal(failed.status,'failed');assert.equal(failed.datasets[0].parsed,undefined);
});
test('跳过澄清终止与非空间明确跳过',async()=>{
  const waiting=await processTask(newTask([{name:'a.csv',text:'a,b\n1,2'}],true));assert.equal((await answerTask(waiting,waiting.question!.id,'')).status,'failed');
  const table=await processTask(newTask([{name:'a.csv',text:'a,b\n1,2'}],true,'仅表格'));assert.equal(table.status,'success');assert.equal(table.rendering.status,'unavailable');
});
test('权限拒绝磁盘、网络与子进程并限制执行时长',async()=>{
  await assert.rejects(runCode("import fs from 'node:fs'; const parseFile=()=>fs.readFileSync('package.json','utf8')",''),/Access|permission/i);
  await assert.rejects(runCode("import net from 'node:net'; const parseFile=()=>net.connect(80,'example.com')",''),/Access|permission/i);
  await assert.rejects(runCode("import cp from 'node:child_process'; const parseFile=()=>cp.spawnSync('whoami')",''),/Access|permission/i);
  await assert.rejects(runCode('const parseFile=()=>{while(true){}}','',100),/超时/);
});
test('状态汇总边界',()=>{assert.equal(summarize([]),'failed');});
test('渲染代码 CPU 局部化保留毫米差异',async()=>{
  const source=await readFile(new URL('../public/renderer.mjs',import.meta.url),'utf8');
  const {localize}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const data=localize([[10000000,0,0],[10000000.001,0,0]],[10000000,0,0]);assert.ok(Math.abs(data[3]-.001)<1e-8);
});
