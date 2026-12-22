import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const originalData = process.env.FILECRAFT_DATA;
const root = await mkdtemp(path.join(os.tmpdir(), 'filecraft-cases-'));
process.env.FILECRAFT_DATA = root;
const cases = await import('../src/parser-cases.ts');
const { newTask, processTask: analyze, parseAnalyzedTask, loadTask } = await import('../src/workflow.ts');
const processTask=async(task:ReturnType<typeof newTask>)=>parseAnalyzedTask(await analyze({...task,description:'类型：CSV，行业：通用，存储信息：数据表'}));
const plan = { version: 1 as const, format: 'csv' as const, delimiter: ',' };
const sample = 'name,value\nitem,42';

test('仅成功验证结果入库，跨任务命中仍执行当前输入复验', async () => {
  const first = await processTask(newTask([{ name: 'one.csv', text: sample }], false));
  const id = first.datasets[0].agent?.caseId;
  assert.ok(id);
  const cached = await cases.findParserCase(plan);
  assert.ok(cached);
  const serialized = JSON.stringify(cached);
  assert.ok(!serialized.includes('item,42'));
  const second = await processTask(newTask([{ name: 'two.csv', text: sample }], false));
  assert.equal(second.datasets[0].agent?.caseId, id);
  assert.match(second.datasets[0].agent?.caseMatch || '', /复验通过/);
  assert.deepEqual((await loadTask(second.id)).datasets[0].parsed?.data, [{ name: 'item', value: '42' }]);
  assert.equal((await readdir(path.join(root, 'cases'))).filter(name => name.endsWith('.json')).length, 1);
});

test('损坏案例被隔离跳过，失败输入不写入案例', async () => {
  const brokenId = 'a'.repeat(64);
  await writeFile(path.join(root, 'cases', `${brokenId}.json`), '{broken');
  assert.equal(await cases.findParserCase(plan) !== undefined, true);
  const failed = await processTask(newTask([{ name: 'broken.csv', text: 'a,b\n1,2,3' }], false));
  assert.equal(failed.datasets[0].status, 'failed');
  assert.match(failed.datasets[0].agent?.caseMatch || '', /复验失败/);
  assert.equal(failed.datasets[0].code, undefined);
  assert.equal((await cases.listParserCases()).length, 1);
});

test('并发重复写入使用稳定文件键，半写入记录不参与检索', async () => {
  const value = (await cases.findParserCase(plan))!;
  await writeFile(path.join(root, 'cases', 'interrupted.tmp'), '{partial');
  await rm(path.join(root, 'cases', `${value.id}.json`));
  const entries = await Promise.all(Array.from({ length: 4 }, () => cases.saveParserCase(value)));
  assert.equal(new Set(entries.map(entry => entry.id)).size, 1);
  assert.equal((await cases.listParserCases()).length, 1);
  assert.deepEqual((await cases.findParserCase(plan))?.plan, plan);
});

test('案例拒绝格式不一致且加载时校验版本和稳定键', async () => {
  await assert.rejects(cases.saveParserCase({ plan, sources: [], codeDigest: 'x', tests: ['ok'] }), /不一致/);
  const file = `${cases.caseKey(plan)}.json`;
  const record = JSON.parse(await readFile(path.join(root, 'cases', file), 'utf8'));
  record.dependencyVersion = 'old';
  await writeFile(path.join(root, 'cases', file), JSON.stringify(record));
  assert.equal(await cases.findParserCase(plan), undefined);
});

test.after(async () => { await rm(root, { recursive: true, force: true }); if (originalData === undefined) delete process.env.FILECRAFT_DATA; else process.env.FILECRAFT_DATA = originalData; });
