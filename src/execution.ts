import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { validateParsed, type Parsed } from './contracts.ts';

const template = await readFile(new URL('./parser-template.mjs', import.meta.url), 'utf8');
export const digest = (source: string) => createHash('sha256').update(source).digest('hex');
export function generateParser(format: string, delimiter=',') {
  const options = JSON.stringify({ format, delimiter });
  return `${template}\nexport const options = ${options};\nexport const parseFile = text => parse(text, options);\n`;
}
export function runCode(code: string, text: string, timeout = 3000): Promise<unknown> {
  // Node 24 permission 不隔离网络，因此仅接受无导入、无网络入口的受信模板。
  if (/\b(?:import|require|fetch|WebSocket|XMLHttpRequest)\b/.test(code)) return Promise.reject(new Error('Access denied: 模板禁止模块导入与网络入口'));
  return new Promise((resolve, reject) => {
    // 文件和进程由 permission 约束，资源由堆预算与父进程超时约束。
    const runner = `${code}\nlet input=''; for await (const chunk of process.stdin) input+=chunk; try { process.stdout.write(JSON.stringify(parseFile(input))); } catch(error) { process.stderr.write(error.message); process.exitCode=1; }`;
    const child = spawn(process.execPath, ['--permission', '--max-old-space-size=96', '--disable-proto=throw', '--input-type=module', '--eval', runner], { stdio: ['pipe', 'pipe', 'pipe'], env: { SYSTEMROOT: process.env.SYSTEMROOT || '', PATH: '' }, windowsHide: true });
    let output = '', error = '', settled = false;
    const finish = (err?: Error, result?: unknown) => { if (settled) return; settled = true; clearTimeout(timer); err ? reject(err) : resolve(result); };
    const timer = setTimeout(() => { child.kill(); finish(new Error('代码执行超时')); }, timeout);
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 32 * 1024 * 1024) { child.kill(); finish(new Error('代码输出超过预算')); } });
    child.stderr.on('data', chunk => { if (error.length < 4000) error += chunk; });
    child.on('error', err => finish(err));
    child.stdin.on('error', () => {});
    child.on('close', status => { if (status !== 0) finish(new Error(error.replace(/\s+at\s.*$/s, '').slice(0, 500) || '代码执行失败')); else { try { finish(undefined, JSON.parse(output)); } catch { finish(new Error('代码输出不是有效 JSON')); } } });
    child.stdin.end(text);
  });
}
const samples: Record<string, string> = {
  text: '0  0\t0\r\n10.5\t-1  2e3',
  json: '{"lines":[[[0,1,2],[3,4,5]]]}',
  gltf: '{"asset":{"version":"2.0"},"scenes":[{"nodes":[]}],"nodes":[]}',
  las: '~Version\nVERS. 2.0 : CWLS LOG ASCII STANDARD\nWRAP. NO\n~Well\nNULL. -999.25\n~Curve\nDEPT.M : Depth\nAC.API : Acoustic\n~ASCII\n100.0 80\n100.5 90'
};
export async function verifyParser(format: string, candidate?: string, delimiter=',', retry = true) {
  let code = candidate ?? generateParser(format, delimiter);
  const sample = format === 'csv' ? `name${delimiter}value\nitem${delimiter}42` : samples[format];
  if (sample === undefined) throw new Error('没有匹配的代码生成能力');
  const repairs: string[] = [];
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const result = await runCode(code, sample);
      validateParsed(result);
      if(format==='text'&&JSON.stringify(result.data)!==JSON.stringify([{'列1':'0','列2':'0','列3':'0'},{'列1':'10.5','列2':'-1','列3':'2e3'}]))throw new Error('无表头文本样本内容不匹配');
      if(format==='csv'&&JSON.stringify(result.data)!==JSON.stringify([{name:'item',value:'42'}]))throw new Error('表格样本内容不匹配');
      if(format==='las'&&JSON.stringify(result.data)!==JSON.stringify([{DEPT:100,AC:80},{DEPT:100.5,AC:90}]))throw new Error('LAS 曲线定义、列数或数据行不匹配');
      if(!retry && format==='csv'){
        const boundary=['depth(m)','name'].join(delimiter)+'\n'+['0',`"A${delimiter}B"`].join(delimiter)+'\n'+['-1.5','C'].join(delimiter);
        const checked=await runCode(code,boundary);
        validateParsed(checked);
        if(JSON.stringify(checked.data)!==JSON.stringify([{'depth(m)':'0',name:`A${delimiter}B`},{'depth(m)':'-1.5',name:'C'}]))throw new Error('样本字段、单位或行数不匹配');
      }
      const expected=format==='json'?[[0,1,2],[3,4,5]]:[];
      if(JSON.stringify(result.geometries.flatMap(g=>g.positions))!==JSON.stringify(expected))throw new Error('样本坐标或轴顺序不匹配');
      return { code, digest: digest(code), tests: ['格式样本通过', '公开入口 v1 契约通过', '受限子进程通过', ...repairs] };
    } catch (error) {
      if (attempt === 1) throw new Error(`自测及一次修复仍失败：${error instanceof Error ? error.message : '未知错误'}`);
      // 新路径由外层统一计数，禁止内层自行生成第二版。
      if (!retry) throw error;
      repairs.push('候选自测失败，已从受信模板重新生成并复测');
      code = generateParser(format, delimiter);
    }
  }
  throw new Error('自测预算耗尽');
}
export async function executeParser(code: string, text: string): Promise<Parsed> {
  const result = await runCode(code, text);
  validateParsed(result);
  return result;
}
