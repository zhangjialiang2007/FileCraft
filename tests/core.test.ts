import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateParser, verifyParser, executeParser, runCode, digest } from '../src/execution.ts';
import { answerTask, loadTask, newTask, processTask, parseAnalyzedTask } from '../src/workflow.ts';
import { summarize } from '../src/contracts.ts';

for (const format of ['json','csv','gltf','las']) test(`${format} 模板自测与摘要`, async () => {
  const verified = await verifyParser(format); assert.equal(verified.digest,digest(verified.code)); assert.equal(verified.tests.length,3);
});
test('受信重生成修复一次并对不可修复配置失败关闭', async () => {
  const repaired = await verifyParser('json', 'const parseFile=()=>{throw new Error("broken")};');
  assert.equal(repaired.tests.length,4); assert.equal(repaired.digest,digest(generateParser('json')));
  await assert.rejects(verifyParser('csv',undefined,''),/一次修复仍失败/);
});
test('线段轴顺序错误通过契约仍需修复',async()=>{
  const candidate=generateParser('json').replace("add('lines', segments);","add('lines', segments.map(p=>p.reverse()));");
  const fixed=await verifyParser('json',candidate);
  assert.equal(fixed.tests.length,4);assert.notEqual(fixed.digest,digest(candidate));
});
test('LAS WRAP=yes 跨行重组并将 NULL 哨兵转空值', async () => {
  const input='~Version\nVERS. 2.0\nWRAP. YES\n~Well\nNULL. -999.25\n~Curve\nDEPT.M : Depth\nAC.API : Acoustic\n~ASCII\n100 80 100.5 -999.25';
  const parsed=await executeParser(generateParser('las'),input);
  assert.deepEqual(parsed.data,[{DEPT:100,AC:80},{DEPT:100.5,AC:null}]);
});
test('CSV 保留引号、换行和空字段', async () => {
  const parsed = await executeParser(generateParser('csv'),'name,value\r\n"a,b","line1\nline2"\r\n"a""b",');
  assert.deepEqual(parsed.data,[{name:'a,b',value:'line1\nline2'},{name:'a"b',value:''}]);assert.equal(parsed.geometries.length,0);
});
test('JSON 仅将折线和网格构建为场景', async () => {
  const parsed=await executeParser(generateParser('json'),'{"lines":[[[1.5,2,0],[2,3,4]]]}');
  assert.deepEqual(parsed.geometries[0].positions[0],[1.5,2,0]);
  assert.equal((await executeParser(generateParser('json'),'{"columns":[1,2,3]}')).geometries.length,0);
});
test('无效坐标诊断、损坏结构与越界保护', async () => {
  const parsed=await executeParser(generateParser('json'),'{"meshes":[{"positions":[[1,2,3],[null,1,2],[0,0,0]]}]}');
  assert.equal(parsed.geometries.length,0);assert.match(parsed.warnings[0],/无效坐标/);
  await assert.rejects(executeParser(generateParser('csv'),'a,b\n1,2,3'),/列数不一致/);
  await assert.rejects(executeParser(generateParser('gltf'),'{"asset":{"version":"2.0"},"buffers":[{"uri":"https://example.com/a.bin"}]}'),/内嵌/);
});
test('glTF 节点平移、索引与基础色', async()=>{
  const buffer=Buffer.alloc(36);[0,0,0,1,0,0,0,1,0].forEach((v,i)=>buffer.writeFloatLE(v,i*4));
  const value={asset:{version:'2.0'},buffers:[{uri:`data:application/octet-stream;base64,${buffer.toString('base64')}`,byteLength:36}],bufferViews:[{buffer:0,byteLength:36}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3'}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],nodes:[{mesh:0,translation:[10,0,0]}],scenes:[{nodes:[0]}]};
  const parsed=await executeParser(generateParser('gltf'),JSON.stringify(value));assert.deepEqual(parsed.geometries[0].positions[1],[11,0,0]);
});
test('仅接受一个文件，保留仅解析与同源下载入口',async()=>{
  const file={name:'a.json',text:'{"value":42}'};
  assert.throws(()=>newTask([file,file],false),/一个文件/);
  assert.throws(()=>newTask([],false),/一个文件/);
  const task=await parseAnalyzedTask(await processTask(newTask([file],false,'类型：JSON，行业：通用，存储信息：数值')));
  assert.equal(task.status,'success');assert.equal(task.rendering.status,'not_requested');assert.equal(task.datasets[0].status,'success');
  assert.deepEqual((await runCode(task.datasets[0].code!,'{"value":42}')),task.datasets[0].parsed);assert.equal((await loadTask(task.id)).id,task.id);
});
test('CSV 仅解析表格，不请求字段映射或生成场景',async()=>{
  const table=await parseAnalyzedTask(await processTask(newTask([{name:'a.csv',text:'x,y,z\n1,,3'}],true,'类型：CSV，行业：通用，存储信息：坐标')));
  assert.equal(table.status,'success');assert.equal(table.question,undefined);
  assert.deepEqual(table.datasets[0].parsed?.data,[{x:'1',y:'',z:'3'}]);
  assert.deepEqual(table.datasets[0].parsed?.geometries,[]);
  assert.equal(table.rendering.status,'unavailable');
  await assert.rejects(answerTask(await loadTask(table.id),'invalid','补充说明'),/已提交/);
});
test('权限拒绝磁盘、网络与子进程并限制执行时长',async()=>{
  await assert.rejects(runCode("import fs from 'node:fs'; const parseFile=()=>fs.readFileSync('package.json','utf8')",''),/Access|permission/i);
  await assert.rejects(runCode("import net from 'node:net'; const parseFile=()=>net.connect(80,'example.com')",''),/Access|permission/i);
  await assert.rejects(runCode("import cp from 'node:child_process'; const parseFile=()=>cp.spawnSync('whoami')",''),/Access|permission/i);
  await assert.rejects(runCode('const parseFile=()=>{while(true){}}','',100),/超时/);
});
test('状态汇总边界',()=>{assert.equal(summarize([]),'failed');});
