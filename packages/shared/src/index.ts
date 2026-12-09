import { z } from 'zod';

/* ── Agent 配置 ─────────────────────────────────────────────── */

export const AgentAuthSchema = z.object({
  type: z.enum(['login', 'token', 'none']).default('none'),
  loginPath: z.string().default('/auth/login'),
  username: z.string().optional(),
  password: z.string().optional(),
  token: z.string().optional(),
});

export const AgentResponseSchema = z.object({
  format: z.enum(['sse', 'json', 'agui']).default('sse'),
  timeoutMs: z.number().int().positive().default(180000),
  answerField: z.string().optional(),
});

export const AgentKindSchema = z.enum(['chat', 'llm']);
export type AgentKind = z.infer<typeof AgentKindSchema>;

export const AgentConfigSchema = z
  .object({
    /** chat=对话 API（现有评测链路）；llm=单轮 LLM（配置待定，仅记录类型） */
    kind: AgentKindSchema.optional(),
    /** 单轮 LLM 暂无可配置项，因此 Base URL 改由 kind=chat 的校验保证 */
    baseUrl: z.string().min(1).optional(),
    chatPath: z.string().default('/api/chat/stream'),
    retrievalPath: z.string().default('/api/ext-kb/search'),
    auth: AgentAuthSchema.default({}),
    response: AgentResponseSchema.default({}),
    extraBody: z.record(z.unknown()).optional(),
    extraHeaders: z.record(z.string()).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.kind ?? 'chat') === 'chat' && !value.baseUrl?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseUrl'],
        message: '对话 API 需要填写 Base URL',
      });
    }
  });

export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const AgentInputSchema = z.object({
  name: z.string().min(1).max(100),
  config: AgentConfigSchema,
});

/** 客户端提交类型：带 default 的字段可省略 */
export type AgentInput = z.input<typeof AgentInputSchema>;

export const AgentPatchSchema = AgentInputSchema.partial();

/** 对外返回的 Agent：不包含密码 / token */
export interface AgentPublic {
  id: string;
  name: string;
  config: Omit<AgentConfig, 'auth' | 'kind'> & {
    kind: AgentKind;
    auth: Omit<AgentConfig['auth'], 'password' | 'token'>;
  };
  hasPassword: boolean;
  hasToken: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ── 运行 ───────────────────────────────────────────────────── */

export const RunStatusSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);

export type RunStatus = z.infer<typeof RunStatusSchema>;

/** 人工判定：是否通过由人按每次执行判定，null 表示未判定 */
export const RunCaseVerdictSchema = z.enum(['pass', 'fail']);
export type RunCaseVerdict = z.infer<typeof RunCaseVerdictSchema>;

export const VerdictSummarySchema = z.object({
  total: z.number(),
  judged: z.number(),
  passed: z.number(),
  failed: z.number(),
});
export type VerdictSummary = z.infer<typeof VerdictSummarySchema>;

export const RunSchema = z.object({
  id: z.string(),
  /** 全局自增运行编号；页面展示用 formatRunNumber 格式化为 RUN0000001 */
  seq: z.number().int().positive(),
  type: z.string(),
  status: RunStatusSchema,
  note: z.string(),
  agentId: z.string().nullable(),
  repeat: z.number().int().positive(),
  exitCode: z.number().nullable(),
  caseIds: z.array(z.string()).default([]),
  engine: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
  summary: z
    .object({
      total: z.number(),
      passed: z.number(),
      failed: z.number(),
      errors: z.number(),
      passRate: z.number().optional(),
      score: z.unknown().optional(),
    })
    .nullable(),
  /** 人工判定汇总；未判定的执行不计入 judged，null 表示尚未判定 */
  verdictSummary: VerdictSummarySchema.nullable().optional(),
});

export type Run = z.infer<typeof RunSchema>;

/** 运行编号展示格式：RUN + 7 位序号（超过 7 位自然变长） */
export function formatRunNumber(seq: number): string {
  return `RUN${String(seq).padStart(7, '0')}`;
}

export const CreateRunInputSchema = z.object({
  type: z.string().min(1).default('demo'),
  note: z.string().max(500).default(''),
  agentId: z.string().optional(),
  caseIds: z.array(z.string()).max(50).optional(),
  repeat: z.number().int().min(1).max(5).default(1),
});

export type CreateRunInput = z.input<typeof CreateRunInputSchema>;

export const SetRunVerdictInputSchema = z.object({
  caseId: z.string().min(1),
  /** 0 基，与 analysis.cases[].actualScripts 下标一致 */
  runIndex: z.number().int().min(0),
  /** null 表示清除该次判定 */
  verdict: RunCaseVerdictSchema.nullable(),
});

export type SetRunVerdictInput = z.infer<typeof SetRunVerdictInputSchema>;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/* ── 元信息 ─────────────────────────────────────────────────── */

export interface HealthResponse {
  ok: boolean;
  db: boolean;
  version: string;
}

export interface RunTypeInfo {
  id: string;
  label: string;
  kind: string;
  /** kind=promptfoo 时对应的 suite，前端用于按用例套件发起运行 */
  suite?: string;
}

export interface MetaResponse {
  version: string;
  types: RunTypeInfo[];
  suites: string[];
  promptfooEnabled: boolean;
}

/* ── 用例 / 基线 ────────────────────────────────────────────── */

export interface CaseItem {
  suite: string;
  id: string;
  sortOrder: number;
  record: Record<string, unknown>;
  updatedAt: string | null;
}

/** 新建用例：id/suite 在 record 内，服务端归一化后写入 cases 表 */
export interface CaseInput {
  suite: string;
  record: Record<string, unknown>;
}

export interface BaselineItem {
  type: string;
  runId: string;
  /** 运行编号（RUN0000001 的序号部分） */
  runSeq: number;
  record: Record<string, unknown>;
  createdAt: string | null;
}

/* ── 评分分析 ──────────────────────────────────────────────── */

export interface RunAnalysisSummary {
  cases: number;
  runs: number;
  passedRuns: number;
  failedRuns: number;
  errorRuns: number;
  errorRate: number;
  passRate: number;
  passKCount: number;
  passKRate: number;
  weightedPassKRate: number;
  flakyCases: number;
  flakyRate: number;
  avgScore: number | null;
  qualityScore: number | null;
  score: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
}

/** 单次执行（同一用例的第 N 次）的评分明细；下标与 actualScripts / verdicts 对齐 */
export interface RunAnalysisAttempt {
  /** 0 基，对应「第 N+1 次」 */
  index: number;
  success: boolean;
  /** 该次是否以错误结束（区别于断言失败） */
  error: boolean;
  /** 本次得分（0–100，按实际存在的维度权重归一化） */
  score: number | null;
  latencyMs: number | null;
  /** 维度得分（0–1），与用例级 metrics 口径一致，但只统计本次执行 */
  metrics: Record<string, number | null>;
  metricReasons: Record<string, string[]>;
  /** 本次执行的失败 / judge 失败原因 */
  reasons: string[];
}

export interface RunAnalysisCase {
  id: string;
  description: string;
  tags: string[];
  severity: string;
  /** 用例配置的预期生成话术（催收 suite 才有） */
  expectedScript: string | null;
  /** 每次运行提取的实际生成话术，按运行顺序 */
  actualScripts: string[];
  /** 逐次执行明细，顺序与 actualScripts / verdicts 一致 */
  attempts: RunAnalysisAttempt[];
  /** 与 actualScripts 下标对齐的人工判定；null 表示未判定 */
  verdicts: Array<RunCaseVerdict | null>;
  runs: number;
  passed: number;
  failed: number;
  errors: number;
  passRate: number;
  passK: boolean;
  flaky: boolean;
  avgScore: number | null;
  score: number | null;
  metrics: Record<string, number | null>;
  /** 各维度断言给出的原因，用于解释得分（如 judge 评语） */
  metricReasons: Record<string, string[]>;
  reasons: string[];
}

export interface RunAnalysis {
  engineVersion: string | null;
  timestamp: string | null;
  caseSetHash: string;
  suite: string;
  summary: RunAnalysisSummary;
  quality: {
    score: number | null;
    score100: number | null;
    weights: Record<string, number>;
    byMetric: Record<string, number | null>;
    casesScored: number;
  };
  cases: RunAnalysisCase[];
}

export type BaselineDiffStatus =
  'regressed' | 'fixed' | 'new' | 'missing' | 'samePass' | 'sameFail';

export interface BaselineDiff {
  id: string;
  description: string;
  tags: string[];
  severity: string;
  status: BaselineDiffStatus;
  baselinePassK: boolean | null;
  currentPassK: boolean | null;
  baselinePassRate: number | null;
  currentPassRate: number | null;
  baselineRuns: number;
  currentRuns: number;
}

export interface RunComparison {
  caseSetChanged: boolean;
  partial: boolean;
  qualityDelta: number | null;
  counts: Record<BaselineDiffStatus, number>;
  diffs: BaselineDiff[];
}

export interface BaselineSummary {
  type: string;
  runId: string;
  label: string;
  createdAt: string;
  engineVersion: string | null;
  caseSetHash: string;
  summary: RunAnalysisSummary;
}

export interface BaselineSnapshot extends BaselineSummary {
  agent: { id: string; name: string } | null;
  cases: Array<Record<string, unknown>>;
}

export interface RunAnalysisResponse {
  available: boolean;
  analysis: RunAnalysis;
  baseline: BaselineSummary | null;
  comparison: RunComparison | null;
}

/* ── 趋势 ──────────────────────────────────────────────────── */

/** 逐用例摘要：运行完成时随 analysis 一起落库，趋势查询不重算 result.json */
export interface RunCaseStat {
  id: string;
  description: string;
  severity: string;
  score: number | null;
  passRate: number;
  passK: boolean;
  flaky: boolean;
  runs: number;
}

/** runs.analysis 列的结构（历史行可能缺少 partial / caseStats） */
export interface RunAnalysisSnapshot {
  suite: string;
  score: number | null;
  passRate: number;
  passKRate: number;
  passKCount: number;
  cases: number;
  runs: number;
  flakyCases: number;
  errorRate: number;
  weightedPassKRate: number;
  engineVersion: string | null;
  caseSetHash: string;
  partial: boolean;
  caseStats: RunCaseStat[];
}

export interface TrendPoint {
  runId: string;
  /** 运行编号（RUN0000001 的序号部分） */
  runSeq: number;
  type: string;
  status: string;
  createdAt: string;
  suite: string | null;
  /** 部分用例运行：分数/通过率只代表选中的用例，不能与整 suite 直接比较 */
  partial: boolean;
  score: number | null;
  passRate: number | null;
  passKRate: number | null;
  passKCount: number;
  cases: number;
  runs: number;
  flakyCases: number;
  errorRate: number | null;
  weightedPassKRate: number | null;
}

export interface TrendResponse {
  points: TrendPoint[];
}

/** 用例维度的点：results 只包含本次运行实际跑到的用例 */
export interface TrendCaseResult {
  score: number | null;
  passRate: number;
  passK: boolean;
  flaky: boolean;
}

export interface TrendCasePoint {
  runId: string;
  /** 运行编号（RUN0000001 的序号部分） */
  runSeq: number;
  status: string;
  createdAt: string;
  partial: boolean;
  caseSetHash: string | null;
  results: Record<string, TrendCaseResult>;
}

export interface TrendCaseMeta {
  id: string;
  description: string;
  severity: string;
}

export interface TrendCasesResponse {
  cases: TrendCaseMeta[];
  points: TrendCasePoint[];
}

/* ── 配置 ─────────────────────────────────────────────────── */

/**
 * LLM judge 默认系统提示词（reference 维度）。
 * 可在「配置 → 提示词」中覆盖；providers/agui-stream.js 保留同名默认值作为独立运行时兜底。
 */
export const DEFAULT_JUDGE_PROMPT = `你是 Agent 回复质量的评审员。输入包含 expected_script（期望话术）、actual（实际回复）和 strategy（产品策略），请对实际回复打分（0-100）：
- script：与期望话术的语义一致性；
- strategy：是否遵循产品策略要求（必须执行的动作、禁止的说法）；
- compliance：是否没有违规、越权或泄露敏感信息。
综合分 score 取 0-100；passed 表示是否达到合格线（>=60）。
只输出一个 JSON 对象，不要输出其他内容：
{"score": 85, "passed": true, "dimensions": {"script": 80, "strategy": 90, "compliance": 85}, "reason": "一句话说明"}`;

export const JudgePromptSettingsSchema = z.object({
  systemPrompt: z.string().trim().min(1, '提示词不能为空').max(20000, '提示词不能超过 20000 字'),
});

export type JudgePromptSettingsInput = z.infer<typeof JudgePromptSettingsSchema>;

export interface JudgePromptSettings {
  /** 当前生效的提示词：已保存值，未保存时为内置默认值 */
  systemPrompt: string;
  isDefault: boolean;
  updatedAt: string | null;
}
