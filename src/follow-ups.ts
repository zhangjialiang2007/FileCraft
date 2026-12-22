import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { InputFile, Task } from './contracts.ts';
import { loadTask, newTask, processTask, saveTask } from './workflow.ts';

const directory = path.resolve(process.env.FILECRAFT_DATA || '.filecraft', 'follow-ups');
const pending = new Map<string, { fingerprint: string; result: Promise<Task> }>();
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
function conflict(message: string, code?: string): never { throw Object.assign(new Error(message), { status: 409, code }); }
function decode(bytes: string) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(bytes)) throw Object.assign(new Error('文件内容必须为有效 base64'), { status: 400 });
  return Buffer.from(bytes, 'base64');
}
function originalFile(parent: Task, supplied?: string): InputFile {
  const original = parent.files[0];
  if (!original) conflict('原文件已不可用，请重新选择相同文件', 'FILE_REQUIRED');
  const retained = typeof original.bytes === 'string' ? decode(original.bytes) : typeof original.text === 'string' ? Buffer.from(original.text) : undefined;
  const expected = parent.fileDigest || (retained ? hash(retained) : undefined);
  const bytes = supplied === undefined ? retained : decode(supplied);
  if (!bytes || !expected) conflict('原文件已不可用，请重新选择相同文件', 'FILE_REQUIRED');
  if (hash(bytes) !== expected) conflict('文件摘要与原文件不符，请重新选择相同文件', 'FILE_MISMATCH');
  return { name: original.name, mimeType: original.mimeType, size: bytes.length, bytes: bytes.toString('base64') };
}

export async function followUpTask(parent: Task, description: string, requestId: string, bytes?: string): Promise<Task> {
  const key = hash(`${parent.id}\0${requestId}`), fingerprint = hash(description);
  const active = pending.get(key);
  if (active) {
    if (active.fingerprint !== fingerprint) conflict('同一请求标识不能用于不同补充说明');
    return active.result;
  }
  const result = (async () => {
    const filename = path.join(directory, `${key}.json`);
    try {
      const record = JSON.parse(await readFile(filename, 'utf8')) as { taskId: string; fingerprint: string };
      if (record.fingerprint !== fingerprint) conflict('同一请求标识不能用于不同补充说明');
      return loadTask(record.taskId);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (parent.status === 'waiting' || !['failed', 'partial', 'success'].includes(parent.status) || (parent.status !== 'failed' && parent.rendering.status !== 'failed' && !parent.datasets.some(dataset => dataset.status === 'failed'))) conflict('仅失败的解析或渲染任务可提交补充说明');
    const file = originalFile(parent, bytes);
    const answers = parent.analysis?.history.map(question => question.answer).filter(Boolean) ?? [];
    const context = [parent.description, ...answers].filter(Boolean).join('\n');
    const child = newTask([file], parent.render, `${context}\n\n补充说明：${description}`.trim(), parent.engine);
    child.parentTaskId = parent.id;
    child.fileDigest = hash(Buffer.from(file.bytes!, 'base64'));
    // 先持久化新任务和幂等映射，恢复后的同一请求只读取原任务，避免重置执行预算。
    await saveTask(child);
    await mkdir(directory, { recursive: true });
    const temporary = `${filename}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({ taskId: child.id, fingerprint }));
    await rename(temporary, filename);
    return processTask(child);
  })();
  pending.set(key, { fingerprint, result });
  try { return await result; } finally { pending.delete(key); }
}
