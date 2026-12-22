import type { AgentTrace, Analysis, ParsePlan } from './contracts.ts';
import { verifyParser, executeParser, digest } from './execution.ts';
import { validatePlan, safeDiagnostic, planFromAnalysis } from './parser-plan.ts';

type Verified = Awaited<ReturnType<typeof verifyParser>>;
export interface ExecutionDependencies {
  verify?: (plan: ParsePlan) => Promise<Verified>;
  revise?: (diagnostic: string) => Promise<ParsePlan>;
  analysis?: Pick<Analysis, 'format' | 'organization' | 'purpose'>;
  checkpoint?: () => Promise<void>;
}

export async function executePlan(initial: ParsePlan | undefined, text: string, trace: AgentTrace, dependencies: ExecutionDependencies = {}) {
  const verify = dependencies.verify ?? (plan => verifyParser(plan.format, undefined, plan.delimiter, false));
  if (dependencies.analysis) {
    const { format, organization, purpose } = dependencies.analysis;
    trace.verification ??= [];
    trace.verification.push(`analysis: format=${format}; organization=${organization}; purpose=${purpose}`);
  }
  let plan = initial ?? (dependencies.analysis ? planFromAnalysis(dependencies.analysis) : undefined);
  let diagnostic = trace.repairs.at(-1)?.diagnostic || 'invalid_plan_or_input';
  if (diagnostic === 'security_rejected') throw new Error('安全检查拒绝继续生成');
  const limit = dependencies.analysis ? 1 : 2;
  const start = dependencies.analysis ? (trace.repairs.at(-1)?.attempt ?? -1) + 1 : 0;
  for (let attempt = start; attempt <= limit; attempt++) {
    let planDigest: string | undefined;
    try {
      await dependencies.checkpoint?.();
      if (attempt > 0) {
        if (!dependencies.revise) throw new Error('没有可用的计划修订能力');
        plan = await dependencies.revise(diagnostic);
      }
      if (!plan) throw new Error('未生成有效计划');
      plan = validatePlan(plan);
      trace.planDigest = planDigest = digest(JSON.stringify(plan));
      // 每一轮均从样本自测开始，禁止复用上一轮的验证状态。
      delete trace.verification;
      const verified = await verify(plan);
      trace.verification = verified.tests;
      const parsed = await executeParser(verified.code, text);
      trace.plan = plan;
      if (attempt > 0) trace.repairs.push({ attempt, planDigest: trace.planDigest, diagnostic, passed: true });
      return { plan, verified, parsed };
    } catch (error) {
      diagnostic = safeDiagnostic(error);
      if (!trace.repairs.some(record => record.attempt === attempt)) trace.repairs.push({ attempt, planDigest, diagnostic, passed: false });
      if (diagnostic === 'security_rejected' || (dependencies.analysis && ['timeout','resource_limit'].includes(diagnostic)) || !dependencies.revise || attempt === limit) throw error;
    }
  }
  throw new Error('计划修订预算耗尽');
}
