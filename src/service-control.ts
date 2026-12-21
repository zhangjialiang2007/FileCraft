import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';

// 按项目路径隔离进程记录，避免停止其他目录下的 FileCraft 服务。
const project = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const pidFile = path.join(tmpdir(), `filecraft-${createHash('sha256').update(project).digest('hex').slice(0, 16)}.pid`);

async function stop() {
  let pid;
  try {
    pid = Number(await readFile(pidFile, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    console.log('FileCraft 未运行');
    return;
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('服务进程记录无效');
  try {
    process.kill(pid, 'SIGTERM');
    for (let attempt = 0; attempt < 100; attempt++) {
      await setTimeout(100);
      process.kill(pid, 0);
    }
    throw new Error('停止服务超时');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
  await unlink(pidFile).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
  console.log('FileCraft 已停止');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  stop().catch(error => { console.error(error.message); process.exitCode = 1; });
}
