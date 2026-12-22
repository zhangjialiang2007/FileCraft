import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(tmpdir(), 'filecraft-http-'));
const previous = process.env.FILECRAFT_DATA;
process.env.FILECRAFT_DATA = root;
const { app } = await import('../src/server.ts');

test('任务 HTTP 返回有限追溯，失败候选不可下载且旧任务兼容', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  const submit = async (text: string) => {
    const response = await fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ files: [{ name: 'sample.csv', text }], render: false, description:'类型：CSV，行业：通用，存储信息：数值表' }) });
    assert.equal(response.status, 200);
    const task=await response.json();assert.equal(task.status,'analyzed');assert.equal(task.datasets[0].agent,undefined);
    const url=`${base}/api/tasks/${task.id}/parse`;
    const parsed=await fetch(url,{method:'POST'});assert.equal(parsed.status,200);
    assert.equal((await fetch(url,{method:'POST'})).status,409);
    return parsed.json();
  };
  try {
    const good = await submit('a,b\n1,2');
    assert.ok(good.datasets[0].agent.sources.length);
    assert.equal(good.datasets[0].agent.verification.length, 3);
    const repeated = await submit('a,b\n3,4');
    assert.match(repeated.datasets[0].agent.caseMatch, /复验通过/);
    const bad = await submit('a,b\n1,2,3');
    assert.equal(bad.status, 'failed'); assert.equal(bad.datasets[0].code, undefined);
    assert.ok(bad.datasets[0].agent.repairs.length);
    assert.equal((await fetch(`${base}/api/tasks/${bad.id}/datasets/${bad.datasets[0].id}/code`)).status, 404);
    const { saveTask, newTask, processTask } = await import('../src/workflow.ts');
    const legacy=await processTask(newTask([{name:'survey.txt',text:'1 2 3\n4 5'}],false,'文件类型：txt, 应用行业：石油行业， 存储信息：井轨迹信息'));
    assert.equal(legacy.status,'analyzed');
    legacy.status='waiting';legacy.question={id:'legacy',stage:'confirm',revision:0,text:'请补充记录结构或分隔符'};
    await saveTask(legacy);
    const resume=async()=> (await fetch(`${base}/api/tasks/${legacy.id}/resume-analysis`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({questionId:'legacy'})})).json();
    const restored=await resume();assert.equal(restored.status,'analyzed');assert.equal(restored.question,undefined);
    assert.equal(restored.datasets[0].agent,undefined);assert.equal((await resume()).analysis.revision,1);
    const parsed=await (await fetch(`${base}/api/tasks/${legacy.id}/parse`,{method:'POST'})).json();
    assert.equal(parsed.phase,'parse');assert.equal(parsed.datasets[0].parsed.data,'1 2 3\n4 5');
    delete good.datasets[0].agent; await saveTask(good);
    const old = await (await fetch(`${base}/api/tasks/${good.id}`)).json();
    assert.equal(old.id, good.id); assert.equal(old.datasets[0].agent, undefined);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test.after(async () => { await rm(root, { recursive: true, force: true }); if (previous === undefined) delete process.env.FILECRAFT_DATA; else process.env.FILECRAFT_DATA = previous; });
