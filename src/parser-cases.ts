import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile, unlink, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ParsePlan, SourceRecord } from './contracts.ts';
import { generateParser, digest } from './execution.ts';
import { validatePlan } from './parser-plan.ts';

const contractVersion = 1;
const dependencyVersion = digest(generateParser('json'));
export interface ParserCase {
  id: string;
  key: string;
  plan: ParsePlan;
  format: string;
  contractVersion: number;
  dependencyVersion: string;
  sources: SourceRecord[];
  codeDigest: string;
  tests: string[];
  createdAt: string;
}
const directory = () => path.resolve(process.env.FILECRAFT_DATA || '.filecraft', 'cases');
export function caseKey(plan: ParsePlan) {
  return createHash('sha256').update(JSON.stringify({ plan: validatePlan(plan), contractVersion, dependencyVersion })).digest('hex');
}
async function readCase(file: string): Promise<ParserCase | undefined> {
  try {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) return;
    const target = path.join(directory(), file);
    if ((await stat(target)).size > 32768) return;
    const value = JSON.parse(await readFile(target, 'utf8')) as ParserCase;
    const plan = validatePlan(value.plan), key = caseKey(plan);
    if (value.id !== key || value.key !== key || file !== `${key}.json` || value.contractVersion !== contractVersion || value.dependencyVersion !== dependencyVersion || value.format !== plan.format) return;
    if (value.codeDigest !== digest(generateParser(plan.format, plan.delimiter)) || !Array.isArray(value.tests) || value.tests.length < 3 || value.tests.some(test => typeof test !== 'string' || test.length > 200)) return;
    if (!Array.isArray(value.sources) || value.sources.length > 8 || value.sources.some(source => !source || typeof source.id !== 'string' || source.id.length > 200 || typeof source.summary !== 'string' || source.summary.length > 1200 || !/^[a-f0-9]{64}$/.test(source.digest))) return;
    if (!Number.isFinite(Date.parse(value.createdAt))) return;
    // 显式投影字段，损坏文件中的额外数据不会流入任务响应。
    return { id: key, key, plan, format: plan.format, contractVersion, dependencyVersion, codeDigest: value.codeDigest, tests: value.tests, createdAt: value.createdAt, sources: value.sources.map(({ id, version, retrievedAt, summary, digest }) => ({ id, version, retrievedAt, summary, digest })) };
  } catch { return undefined; }
}
export async function listParserCases(): Promise<ParserCase[]> {
  let files: string[];
  try { files = await readdir(directory()); } catch { return []; }
  const result: ParserCase[] = [];
  for (const file of files.filter(name => name.endsWith('.json')).sort().slice(0, 1000)) {
    const value = await readCase(file);
    if (value) result.push(value);
  }
  return result;
}
export async function findParserCase(plan: ParsePlan): Promise<ParserCase | undefined> {
  return readCase(`${caseKey(plan)}.json`);
}
export async function saveParserCase(input: { plan: ParsePlan; sources: SourceRecord[]; codeDigest: string; tests: string[] }): Promise<ParserCase> {
  const plan = validatePlan(input.plan);
  if (input.tests.length < 3 || input.codeDigest !== digest(generateParser(plan.format, plan.delimiter))) throw new Error('未验证或不一致的解析案例不可入库');
  const key = caseKey(plan), existing = await findParserCase(plan);
  if (existing) return existing;
  const value: ParserCase = { id: key, key, plan, format: plan.format, contractVersion, dependencyVersion, sources: input.sources.map(({ id, version, retrievedAt, summary, digest }) => ({ id, version, retrievedAt, summary, digest })), codeDigest: input.codeDigest, tests: input.tests, createdAt: new Date().toISOString() };
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > 32768) throw new Error('案例记录超出预算');
  await mkdir(directory(), { recursive: true });
  const target = path.join(directory(), `${key}.json`), temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, serialized, { flag: 'wx' });
    try { await rename(temp, target); }
    catch (error) {
      // Windows 的并发替换可能拒绝覆盖，已有完整同键案例即可视为成功。
      const concurrent = await findParserCase(plan);
      if (concurrent) return concurrent;
      throw error;
    }
  } finally { await unlink(temp).catch(() => {}); }
  return value;
}
