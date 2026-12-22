import { digest } from './execution.ts';
import { collectSources, configuredSourceProvider } from './agent-sources.ts';
import type { RenderPlan, RenderTrace, Task } from './contracts.ts';

function text(value: unknown) { return typeof value === 'string' ? value.trim().slice(0, 4000) : ''; }

export async function prepareRendering(task: Task, instructions: string): Promise<Task> {
  const rule = text(instructions);
  if (!rule) throw new Error('请先填写渲染规则');
  const dataset = task.datasets.find(item => item.parsed);
  if (!dataset?.parsed) throw new Error('解析结果不可用，无法准备渲染');
  const format = dataset.format || 'unknown';
  const sources = await collectSources(format === 'gltf' ? 'gltf' : 'text', configuredSourceProvider());
  const lower = rule.toLowerCase();
  const mode: RenderPlan['mode'] = /线框|wire|边框/.test(lower) ? 'wire' : /实体|solid|表面|填充/.test(lower) ? 'solid' : 'auto';
  const color: RenderPlan['color'] = /红色/.test(rule) ? [1, 0, 0, 1] : /蓝色/.test(rule) ? [0.2, 0.55, 1, 1] : [0.3, 0.8, 1, 1];
  const { data, geometries } = dataset.parsed;
  let reason = `依据解析结果 ${format}、几何数量 ${geometries.length} 和用户规则选择安全 WebGL 绘制器`;
  if (!geometries.length) {
    if (!/线|轨迹|路径|line|path/i.test(rule)) throw new Error('请说明绘制方式，例如：按 X、Y、Z 三列逐行连成三维折线。');
    if (!Array.isArray(data) || data.length < 2) throw new Error('绘制折线至少需要两行 XYZ 坐标。');
    const keys = Object.keys(data[0] ?? {});
    const columns = ['X','Y','Z'].map(axis => {
      const matches = keys.filter(key => key.trim().toUpperCase() === axis);
      if (matches.length !== 1) throw new Error(`无法唯一确定 ${axis} 坐标列，请检查表头。`);
      return matches[0];
    });
    const positions: number[][] = [];
    let previous: number[] | undefined;
    let distinct = false;
    for (const [index,row] of data.entries()) {
      const point = columns.map(key => {
        const value = row?.[key];
        if (!(typeof value === 'number' || (typeof value === 'string' && value.trim())) || !Number.isFinite(Number(value)))
          throw new Error(`第 ${index+1} 行 ${key} 坐标无效，请检查数据。`);
        return Number(value);
      });
      if (previous) {
        positions.push(previous, point);
        distinct ||= point.some((v,k) => v !== previous![k]);
      }
      previous = point;
    }
    if (!distinct) throw new Error('所有坐标重合，无法绘制折线。');
    dataset.parsed = { ...dataset.parsed, geometries: [{ mode: 'lines', positions, color }] };
    reason = `按 ${columns.join('、')} 原始行序连接 ${data.length} 个三维点，共 ${data.length-1} 条线段`;
  }
  const plan: RenderPlan = { version: 1, mode, color, sourceFormat: format, reason };
  const trace: RenderTrace = { sources: sources.map(({ content: _content, ...source }) => source), plan, codeDigest: digest('renderer.mjs'), repairs: [], verification: ['等待浏览器 WebGL 实际绘制验证'], generated: true };
  return { ...task, rendering: { status: 'pending', digest: task.rendering.digest, instructions: rule, trace } };
}

export function recordRenderVerification(task: Task, status: 'success' | 'partial' | 'failed', diagnostic = ''): Task {
  const trace = task.rendering.trace;
  if (trace) {
    trace.verification = [status === 'failed' ? `浏览器验证失败：${diagnostic}` : `浏览器实际绘制验证：${status}`, ...(trace.verification ?? []).filter(item => !item.startsWith('等待'))];
    if (status === 'failed' && trace.repairs.length === 0) trace.repairs.push({ attempt: 1, diagnostic, passed: false });
  }
  return task;
}
