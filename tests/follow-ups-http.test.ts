import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(tmpdir(), 'filecraft-follow-'));
process.env.FILECRAFT_DATA = root;
delete process.env.OPENAI_API_KEY;
const { app } = await import('../src/server.ts');
const { newTask, saveTask } = await import('../src/workflow.ts');
const { digest } = await import('../src/execution.ts');

test('关联接口并发幂等、父记录只读、文件恢复与独立预算', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  const post = (route: string, body: unknown) => fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const parent = newTask([{ name: 'data.csv', text: 'a,b\n1,2' }], false, '通用表格，每行一条记录，字段 a 和 b 为数值');
    parent.status = 'failed'; parent.clarificationUsed = true; parent.fileDigest = digest('a,b\n1,2');
    parent.datasets[0].status = 'failed'; parent.datasets[0].agent = { sources: [], repairs: [{ attempt: 1, diagnostic: 'exhausted', passed: false }] };
    await saveTask(parent);
    const original = await readFile(path.join(root, `${parent.id}.json`), 'utf8');
    const route = `/api/tasks/${parent.id}/follow-ups`, input = { description: '类型：CSV，行业：通用，存储信息：数据清单，分隔符为逗号', requestId: 'double' };
    const responses = await Promise.all([post(route, input), post(route, input)]);
    assert.ok(responses.every(response => response.status === 200));
    const [analysis, duplicate] = await Promise.all(responses.map(response => response.json()));
    assert.equal(analysis.status,'analyzed');
    const child=await (await post(`/api/tasks/${analysis.id}/parse`,{})).json();
    assert.equal(child.id, duplicate.id); assert.notEqual(child.id, parent.id); assert.equal(child.parentTaskId, parent.id);
    assert.equal(child.clarificationUsed, false); assert.equal(child.datasets[0].agent?.repairs.some((record: { diagnostic: string }) => record.diagnostic === 'exhausted'), false);
    assert.equal(await readFile(path.join(root, `${parent.id}.json`), 'utf8'), original);
    assert.equal((await (await post(route, input)).json()).id, child.id);
    assert.equal((await post(route, { ...input, description: '另一份说明' })).status, 409);
    delete parent.files[0].text; await saveTask(parent);
    const missing = await post(route, { ...input, requestId: 'restore' }); assert.equal(missing.status, 409); assert.equal((await missing.json()).code, 'FILE_REQUIRED');
    const mismatch = await post(route, { ...input, requestId: 'restore', bytes: Buffer.from('wrong').toString('base64') }); assert.equal(mismatch.status, 409); assert.equal((await mismatch.json()).code, 'FILE_MISMATCH');
    assert.equal((await post(route, { ...input, requestId: 'restore', bytes: Buffer.from('a,b\n1,2').toString('base64') })).status, 200);
    child.status = 'success'; child.rendering = { status: 'not_requested' }; await saveTask(child);
    assert.equal((await post(`/api/tasks/${child.id}/follow-ups`, { ...input, requestId: 'success' })).status, 409);
    child.rendering = { status: 'failed', diagnostic: '绘制失败' }; child.datasets[0].status = 'success'; child.datasets[0].code = 'verified'; child.datasets[0].digest = digest('verified'); await saveTask(child);
    assert.equal((await fetch(`${base}/api/tasks/${child.id}/datasets/${child.datasets[0].id}/code`)).status, 200);
    assert.equal((await fetch(`${base}/api/tasks/${child.id}/render-code`)).status, 409);
    assert.equal((await post(`/api/tasks/${child.id}/follow-ups`, { ...input, requestId: 'render' })).status, 200);
    child.datasets[0].status = 'success'; child.datasets[0].code = 'tampered'; child.datasets[0].digest = digest('verified'); await saveTask(child);
    assert.equal((await fetch(`${base}/api/tasks/${child.id}/datasets/${child.datasets[0].id}/code`)).status, 404);
    const health = await (await fetch(`${base}/api/health`)).json();
    child.status = 'waiting'; child.render = true; child.rendering = { status: 'pending', digest: health.rendererDigest }; await saveTask(child);
    assert.equal((await post(`/api/tasks/${child.id}/render-check`, { digest: health.rendererDigest })).status, 409);
    assert.equal((await post(`/api/tasks/${child.id}/render-check`, { digest: health.rendererDigest, clientFailure: '浏览器绘制失败' })).status, 409);
    child.status = 'success'; child.datasets[0].parsed = { version: 1, data: [], geometries: [], coordinates: { crs: 'unknown', unit: 'unknown' }, warnings: [] }; await saveTask(child);
    assert.equal((await post(`/api/tasks/${child.id}/render-check`, { digest: 'stale', clientFailure: '浏览器绘制失败' })).status, 409);
    const reported = await post(`/api/tasks/${child.id}/render-check`, { digest: health.rendererDigest, clientFailure: '浏览器绘制失败' });
    assert.equal(reported.status, 200); assert.equal((await reported.json()).status, 'failed');
    assert.equal((await post(`/api/tasks/${child.id}/render-check`, { digest: health.rendererDigest, clientFailure: '重复上报' })).status, 409);
    assert.equal((await post(`/api/tasks/${child.id}/answer`, { questionId: 'expired', answer: '是' })).status, 409);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test.after(async () => { await rm(root, { recursive: true, force: true }); });
