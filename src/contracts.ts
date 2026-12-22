export type Status = 'pending' | 'waiting' | 'analyzed' | 'success' | 'partial' | 'failed' | 'not_requested' | 'unavailable';
export interface InputFile { name: string; mimeType?: string; size?: number; bytes?: string; text?: string }
export interface Detection { delimiter?: string; binary?: boolean; issue?: string; format: string; category: 'common-render' | 'industry-specific' | 'unknown'; confidence: number; evidence: string[]; preview: string; encrypted?: boolean }
export interface Geometry { mode: 'lines' | 'triangles'; positions: number[][]; color?: number[]; colors?: number[][]; widths?: number[]; data?: Record<string, unknown>[] }
export interface Parsed { version: 1; data: unknown; geometries: Geometry[]; coordinates: { crs: string; unit: string }; warnings: string[] }
export interface SourceRecord { id: string; version?: string; retrievedAt?: string; summary: string; digest: string }
export interface ParsePlan { version: 1; format: 'json' | 'csv' | 'gltf' | 'text' | 'las'; delimiter?: string }
export interface RepairRecord { attempt: number; planDigest?: string; diagnostic: string; passed: boolean }
export interface AgentTrace { sources: SourceRecord[]; planDigest?: string; caseId?: string; caseMatch?: string; repairs: RepairRecord[]; verification?: string[]; plan?: ParsePlan; generated?: boolean; storageDiagnostic?: string }
export interface RenderPlan { version: 1; mode: 'solid' | 'wire' | 'auto'; color: [number, number, number, number]; sourceFormat: string; reason: string; dataMapping?: { primitive: 'line' | 'ribbon'; axes: (string | number)[]; colorField?: string; widthField?: string; reverseColor?: boolean; reverseWidth?: boolean } }
export interface RenderTrace { sources: SourceRecord[]; plan?: RenderPlan; codeDigest?: string; repairs: RepairRecord[]; verification?: string[]; generated: boolean }
export interface Dataset { id: string; name: string; format: string; status: Status; detection?: Detection; diagnostic?: string; parsed?: Parsed; code?: string; digest?: string; tests?: string[]; agent?: AgentTrace }
export interface Question { id:string; text:string; stage?:'complete'|'confirm'; revision?:number; answer?:string }
export interface Analysis {
  version: 2; revision:number; history:Question[]; format:string; industry:string;
  storage:string; content:string; organization:string; purpose:string; plan:string; output:string;
  evidence:string[]; uncertainty:string[]; confidence:Record<string,number>;
}
export interface Task {
  id: string; createdAt: string; render: boolean; engine: string; description: string; status: Status;
  clarificationUsed: boolean; question?: Question; answer?: string; phase?: 'analysis' | 'parse'; files: InputFile[]; datasets: Dataset[];
  rendering: { status: Status; digest?: string; diagnostic?: string; instructions?: string; trace?: RenderTrace };
  analysis?:Analysis; parentTaskId?:string; fileDigest?:string;
}
export function summarize(datasets: Dataset[]): Status {
  const good = datasets.filter(d => d.status === 'success' || d.status === 'partial').length;
  return good === 0 ? 'failed' : good === datasets.length && datasets.every(d => d.status === 'success') ? 'success' : 'partial';
}
export function validateParsed(value: unknown): asserts value is Parsed {
  const p = value as Parsed;
  if (!p || p.version !== 1 || !Array.isArray(p.geometries) || !Array.isArray(p.warnings) || !p.coordinates) throw new Error('解析输出不满足 v1 契约');
  for (const g of p.geometries) {
    if (!['lines', 'triangles'].includes(g.mode) || !Array.isArray(g.positions)) throw new Error('场景图元契约错误');
    for (const v of g.positions) if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error('存在非有限或非三维坐标');
  }
}
