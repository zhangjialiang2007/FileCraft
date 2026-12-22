import type { Analysis, ParsePlan } from './contracts.ts';

export function planFromAnalysis(analysis: Pick<Analysis, 'format' | 'organization' | 'purpose'>): ParsePlan {
  // 仅从已确认的分析字段编译受信计划，组织与用途作为审计输入记录。
  const format = analysis.format.toLowerCase();

  return validatePlan({ version: 1, format });
}

export function validatePlan(value: unknown): ParsePlan {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('解析计划必须为对象');
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !['version', 'format', 'delimiter'].includes(key))) throw new Error('解析计划包含禁止字段');
  if (item.version !== 1 || typeof item.format !== 'string' || !['json', 'csv', 'gltf', 'text', 'las'].includes(item.format)) throw new Error('解析计划版本或操作不支持');
  if (item.format !== 'csv' && item.delimiter !== undefined) throw new Error('该操作不支持分隔符');
  if (item.format === 'csv') {
    const delimiter = item.delimiter ?? ',';
    if (typeof delimiter !== 'string' || delimiter.length !== 1 || /[\r\n"\p{L}\p{N}]/u.test(delimiter) || (delimiter !== '\t' && /\s/u.test(delimiter)) || delimiter.charCodeAt(0) < 9) throw new Error('解析计划分隔符无效');
    return { version: 1, format: 'csv', delimiter };
  }
  return { version: 1, format: item.format as ParsePlan['format'] };
}

// 诊断只暴露稳定类别，禁止把文件值或运行时异常原文发给模型。
export function safeDiagnostic(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/超时|timeout/i.test(message)) return 'timeout';
  if (/预算|内存|heap/i.test(message)) return 'resource_limit';
  if (/禁止|Access|permission/i.test(message)) return 'security_rejected';
  if (/列数|引号|表头|分隔符/.test(message)) return 'table_structure';
  if (/契约|坐标|样本/.test(message)) return 'contract_mismatch';
  return 'invalid_plan_or_input';
}
