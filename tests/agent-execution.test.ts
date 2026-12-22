import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executePlan } from '../src/agent-execution.ts';
import { validatePlan } from '../src/parser-plan.ts';
import { verifyParser } from '../src/execution.ts';
import type { AgentTrace } from '../src/contracts.ts';

const trace = (): AgentTrace => ({ sources: [], repairs: [] });

test('版本化计划拒绝所有越权字段、未知操作及无效分隔符', () => {
  for (const extra of ['code', 'module', 'url', 'path', 'mapping']) {
    assert.throws(() => validatePlan({ version: 1, format: 'csv', [extra]: 'anything' }), /禁止字段/);
  }
  for (const value of [{ version: 2, format: 'json' }, { version: 1, format: 'shell' }, { version: 1, format: 'csv', delimiter: '\n' }]) assert.throws(() => validatePlan(value));
});

test('诊断驱动修订在成功前逐轮重新执行隔离自测', async () => {
  const record = trace(); let checks = 0, revisions = 0;
  const result = await executePlan({ version: 1, format: 'csv', delimiter: ',' }, 'a~b\n1~2', record, {
    verify: async plan => { checks++; if (checks === 1) throw new Error('样本坐标不匹配'); return verifyParser(plan.format, undefined, plan.delimiter); },
    revise: async diagnostic => { revisions++; assert.equal(diagnostic, 'contract_mismatch'); return { version: 1, format: 'csv', delimiter: '~' }; }
  });
  assert.equal(checks, 2); assert.equal(revisions, 1);
  assert.deepEqual(result.parsed.data, [{ a: '1', b: '2' }]);
  assert.equal(record.repairs.at(-1)?.passed, true);
});

for (const message of ['代码执行超时', '代码输出超过预算']) test(`${message} 的修订预算最多两轮且不泄露异常原文`, async () => {
  const record = trace(); let checks = 0, revisions = 0;
  await assert.rejects(executePlan({ version: 1, format: 'csv' }, '', record, {
    verify: async () => { checks++; throw new Error(`${message}: PRIVATE_VALUE`); },
    revise: async diagnostic => { revisions++; assert.ok(!diagnostic.includes('PRIVATE_VALUE')); return { version: 1, format: 'csv' }; }
  }));
  assert.equal(checks, 3); assert.equal(revisions, 2); assert.equal(record.repairs.length, 3);
});

test('安全拒绝立即终止，未验证候选不会交付', async () => {
  let revisions = 0;
  await assert.rejects(executePlan({ version: 1, format: 'json' }, '{}', trace(), {
    verify: async () => { throw new Error('Access denied'); },
    revise: async () => { revisions++; return { version: 1, format: 'json' }; }
  }), /Access/);
  assert.equal(revisions, 0);
});

const analysis={format:'csv',organization:'行记录',purpose:'测量'};
for(const message of ['样本字段错误','表头错误','SyntaxError','代码执行超时','内存预算','Access denied'])test(`非模型共享预算 ${message}`,async()=>{
 const record=trace();let checks=0;
 await assert.rejects(executePlan({version:1,format:'csv'},'',record,{
  analysis,verify:async()=>{checks++;throw new Error(checks===1?message:'样本逻辑错误');},
  revise:async()=>({version:1,format:'csv'})
 }));
 assert.equal(checks,/超时|内存|Access/.test(message)?1:2);
 assert.equal(record.repairs.length,checks);
});
