import { digest } from './execution.ts';
import { collectSources, configuredSourceProvider } from './agent-sources.ts';
import { buildDataGeometry, tableRows, understandPlan, type DataRenderPlan } from './data-render-plan.ts';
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
  const rawData = dataset.parsed.data;
  let rows: Record<string, unknown>[] | undefined;
  try { rows = tableRows(rawData); } catch { rows = undefined; }
  const tabular = rows !== undefined && rows.length > 0;
  const prior = task.rendering.trace?.plan?.dataMapping as DataRenderPlan | undefined;
  let reason = `依据解析结果 ${format}、几何数量 ${dataset.parsed.geometries.length} 和用户规则选择安全 WebGL 绘制器`;
  let dataMapping: DataRenderPlan | undefined;
  if (!dataset.parsed.geometries.length || prior) {
    if (!tabular) throw new Error('解析数据尚未形成字段记录表。请先修复或确认解析结果，再指定绘制方式与字段映射。');
    dataMapping = await understandPlan(rule, rows!, prior);
    dataset.parsed = { ...dataset.parsed, geometries: buildDataGeometry(rows!, dataMapping, color) };
    reason = `${dataMapping.primitive === 'ribbon' ? '曲面条带' : '连续折线'}：坐标 ${dataMapping.axes.map((v,i)=>`${'XYZ'[i]}=${v}`).join('、')}${dataMapping.colorField ? `，颜色映射 ${dataMapping.colorField}` : ''}${dataMapping.widthField ? `，宽度映射 ${dataMapping.widthField}` : ''}，按原始行序处理 ${rows!.length} 行`;
  }
  const plan: RenderPlan = { version: 1, mode, color, sourceFormat: format, reason, dataMapping };
  const trace: RenderTrace = { sources: sources.map(({ content: _content, ...source }) => source), plan, codeDigest: digest('renderer.mjs'), repairs: task.rendering.trace?.repairs ?? [], verification: ['等待浏览器 WebGL 实际绘制验证'], generated: true };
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
