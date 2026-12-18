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

/**
 * 自定义请求字段：与 message 同级写入请求体顶层（SSE / JSON）。
 * - field 必填；value 允许空串；remark 只做页面说明，不下发；
 * - value 仍按字符串存储；以 `{` / `[` 开头的值在 provider 下发时尝试按 JSON 解析为对象/数组，
 *   解析失败或其余值保持原字符串；
 * - 与 message 字段重名时以 message 为准（provider 最后写入 message）。
 */
export const CustomRequestFieldSchema = z.object({
  field: z.string().trim().min(1, '字段必填').max(100, '字段不能超过 100 字'),
  value: z.string().max(2000, '值不能超过 2000 字').default(''),
  remark: z.string().trim().max(200, '备注不能超过 200 字').optional(),
});

export type CustomRequestField = z.infer<typeof CustomRequestFieldSchema>;

/**
 * 对话请求体组装（SSE / JSON）：
 * - customFields 与 message 同级写入顶层；
 * - conversationId=true 时每次请求生成新的 UUID。
 */
export const AgentRequestSchema = z
  .object({
    messageField: z.string().optional(),
    customFields: z.array(CustomRequestFieldSchema).max(50, '自定义请求字段最多 50 行').optional(),
    teamId: z.string().optional(),
    teamIdField: z.string().optional(),
    conversationId: z.boolean().optional(),
    conversationIdField: z.string().optional(),
    extraBody: z.record(z.unknown()).optional(),
  })
  .optional();

export const AgentKindSchema = z.enum(['chat', 'llm', 'p8']);
export type AgentKind = z.infer<typeof AgentKindSchema>;

/** P8 接口测试 Agent：非对话，只绑定一个 PI 执行环境；请求与话术在运行期决定 */
export const AgentP8Schema = z.object({
  /** 执行环境：p8-exec 发报文 / 埋数使用 */
  envCode: z.string().trim().min(1, 'P8 接口测试需要选择执行环境').max(32),
  /**
   * 话术环境：param-query 查话术使用。
   * 留空 / 不传时回退到 envCode；两者可能是不同环境的库。
   */
  scriptEnvCode: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).max(32).optional(),
  ),
  /**
   * 话术轮询默认值：10 分钟、每 10 秒一次。
   * 允许调小用于排障，上限按 30 分钟收口，避免一条用例无限占用运行队列。
   */
  verify: z
    .object({
      intervalMs: z.number().int().min(500).max(60_000).default(10_000),
      timeoutMs: z.number().int().min(1_000).max(1_800_000).default(600_000),
    })
    .default({}),
});

export type AgentP8 = z.infer<typeof AgentP8Schema>;

export const AgentConfigSchema = z
  .object({
    /** chat=对话 API（现有评测链路）；llm=单轮 LLM（配置待定）；p8=接口测试（非对话） */
    kind: AgentKindSchema.optional(),
    /** 单轮 LLM 暂无可配置项，因此 Base URL 改由 kind=chat 的校验保证 */
    baseUrl: z.string().min(1).optional(),
    chatPath: z.string().default('/api/chat/stream'),
    retrievalPath: z.string().default('/api/ext-kb/search'),
    auth: AgentAuthSchema.default({}),
    response: AgentResponseSchema.default({}),
    request: AgentRequestSchema,
    extraBody: z.record(z.unknown()).optional(),
    extraHeaders: z.record(z.string()).optional(),
    /** kind=p8 时生效；其它类型忽略 */
    p8: AgentP8Schema.optional(),
  })
  .superRefine((value, ctx) => {
    const kind = value.kind ?? 'chat';
    if (kind === 'chat' && !value.baseUrl?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseUrl'],
        message: '对话 API 需要填写 Base URL',
      });
    }
    if (kind === 'p8' && !value.p8?.envCode?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['p8', 'envCode'],
        message: 'P8 接口测试需要选择执行环境',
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

/* ── PI 环境目录 ───────────────────────────────────────────── */

/**
 * 从 TestAgent-PI 读取的可用环境。
 * 只暴露 code/name/mode/enabled/targetDbType；targetDb 的连接信息（含密码）不出服务端。
 */
export interface PiEnvironmentItem {
  code: string;
  name: string;
  mode: string;
  enabled: boolean;
  targetDbType: string | null;
}

export interface PiEnvironmentList {
  items: PiEnvironmentItem[];
  fetchedAt: string;
}

/* ── 评测集 ─────────────────────────────────────────────────── */

export const CaseSetKindSchema = z.enum(['promptfoo', 'p8']);
export type CaseSetKind = z.infer<typeof CaseSetKindSchema>;

/** 评测集：一组用例 + 一种执行器。cases.suite = CaseSet.id，runs.type = CaseSet.id */
export interface CaseSet {
  id: string;
  name: string;
  kind: CaseSetKind;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export const CreateCaseSetInputSchema = z.object({
  name: z.string().trim().min(1, '评测集名称必填').max(100, '名称不能超过 100 字'),
  kind: CaseSetKindSchema,
  description: z.string().trim().max(500, '说明不能超过 500 字').default(''),
});

export type CreateCaseSetInput = z.input<typeof CreateCaseSetInputSchema>;

export const UpdateCaseSetInputSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional(),
});

export type UpdateCaseSetInput = z.input<typeof UpdateCaseSetInputSchema>;

/* ── P8 交易配置 ───────────────────────────────────────────── */

export const P8AssertionSchema = z.object({
  path: z.string().trim().min(1, '取值路径不能为空').max(200),
  op: z.enum(['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'matches']),
  value: z.union([z.string(), z.number(), z.boolean()]),
  desc: z.string().trim().max(200).optional(),
});

export type P8Assertion = z.infer<typeof P8AssertionSchema>;

const TEMPLATE_VAR_RE = /\{\{([^{}]+)\}\}/g;

function templateVars(template: string): string[] {
  return [...template.matchAll(TEMPLATE_VAR_RE)].map((match) => match[1]!.trim());
}

/**
 * P8 交易配置（全局单条，存 app_settings key = p8.deal）。
 *
 * 报文两种写法：
 * - message：完整报文，执行器包成 message_template="{{body}}"+vars.body；
 * - messageTemplate + vars：模板 + 变量，由 PI 渲染。
 *
 * vars 的值可以包含 ${parm_a} / {{parm_a}}，运行时用 P8 用例的 testData 代入；
 * 模板里的 {{custId}} 由运行期自动使用用例的客户编号。
 */
export const P8DealConfigSchema = z
  .object({
    txCode: z.string().trim().min(1, '交易码必填').max(64),
    /** 完整报文（二选一） */
    message: z.string().min(1).optional(),
    /** 报文模板（二选一），至少含一个 {{占位符}} */
    messageTemplate: z.string().min(1).optional(),
    vars: z.record(z.string()).default({}),
    sqls: z.array(z.string().min(1)).max(50).default([]),
    assertions: z.array(P8AssertionSchema).max(50).default([]),
  })
  .superRefine((value, ctx) => {
    if (!value.message && !value.messageTemplate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['messageTemplate'],
        message: '请填写报文模板或完整报文',
      });
      return;
    }
    if (value.message && value.messageTemplate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['messageTemplate'],
        message: '完整报文和报文模板只能二选一',
      });
      return;
    }
    if (value.message || !value.messageTemplate) return;
    const names = templateVars(value.messageTemplate);
    if (names.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['messageTemplate'],
        message: '报文模板里至少需要一个 {{占位符}}',
      });
      return;
    }
    // custId 由运行期自动注入，模板可以直接引用，不必在变量 JSON 里重复填写
    const missing = names.filter((name) => name !== 'custId' && !(name in value.vars));
    if (missing.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['vars'],
        message: `变量缺少模板占位符：${missing.join(', ')}`,
      });
    }
  });

export type P8DealConfig = z.infer<typeof P8DealConfigSchema>;
export type P8DealConfigInput = z.input<typeof P8DealConfigSchema>;

export interface P8DealSettings {
  configured: boolean;
  config: P8DealConfig | null;
  updatedAt: string | null;
}

/* ── P8 用例 ───────────────────────────────────────────────── */

export const P8TestDataRowSchema = z.object({
  /** 参数字段：交易配置的变量值 / 埋数 SQL 用 ${name} 或 {{name}} 引用 */
  key: z
    .string()
    .trim()
    .min(1, '参数字段必填')
    .max(64)
    .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, '参数字段只能包含字母、数字、点、下划线和短横线'),
  value: z.string().max(2000).default(''),
  remark: z.string().trim().max(200).optional(),
});

export type P8TestDataRow = z.infer<typeof P8TestDataRowSchema>;

/**
 * 预期工具：每行一个工具，运行期要求全部调用到才通过；
 * args 与 remark 仅保存，暂不参与判定。
 */
export const ExpectedToolSchema = z.object({
  tool: z.string().trim().min(1, '工具名必填').max(200),
  args: z.record(z.unknown()).optional(),
  remark: z.string().trim().max(200).optional(),
});

export type ExpectedTool = z.infer<typeof ExpectedToolSchema>;

/**
 * P8 用例记录（存 cases.record）。
 * 交易码、报文、变量、埋数 SQL、检查点统一放在全局「交易配置」；
 * 用例只保存客户编号、测试数据和评测标准。
 */
export const P8CaseRecordSchema = z
  .object({
    id: z.string().trim().min(1, '用例 ID 必填').max(100),
    /** 客户编号：用于轮询话术 SQL 的 ${custId}，也自动作为交易配置里的 ${custId} */
    custId: z.string().trim().min(1, '客户编号必填').max(64),
    name: z.string().trim().max(100).optional(),
    coveragePoint: z.string().trim().max(200).optional(),
    /** 测试数据：运行期代入交易配置变量值 / 埋数 SQL 里的参数 */
    testData: z.array(P8TestDataRowSchema).max(100).default([]),
    expectedScript: z.string().optional(),
    /**
     * 以下评测标准与对话用例同名，存同一套字段，便于编辑器与结果页口径统一；
     * P8 执行时只有包含 / 禁止 / 事实做本地检查（仅展示），工具调用仅保存不判定。
     */
    expected_tools: z.array(ExpectedToolSchema).max(50).default([]),
    /** 话术必须包含（全部命中） */
    expected_script_contains: z.array(z.string().trim().min(1)).max(100).default([]),
    /** 禁止出现 */
    forbidden: z.array(z.string().trim().min(1)).max(100).default([]),
    /** 关键事实：每组为可选表述，组内任一命中即可 */
    expected_facts: z
      .array(z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1).max(20)]))
      .max(100)
      .default([]),
    /** 预期事实备注，与 expected_facts 按索引对齐；仅展示用，不参与判定 */
    expected_facts_remarks: z.array(z.string().trim().max(200)).max(100).optional(),
    tags: z.array(z.string()).optional(),
    severity: z.enum(['P0', 'P1', 'P2', 'P3']).default('P2'),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.testData.forEach((row, index) => {
      if (row.key === 'custId') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['testData', index, 'key'],
          message: '客户编号由 custId 字段提供，测试数据里不要重复配置',
        });
      }
      if (seen.has(row.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['testData', index, 'key'],
          message: `参数字段重复：${row.key}`,
        });
      }
      seen.add(row.key);
    });
    const seenTools = new Set<string>();
    value.expected_tools.forEach((row, index) => {
      if (seenTools.has(row.tool)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['expected_tools', index, 'tool'],
          message: `工具名重复：${row.tool}`,
        });
      }
      seenTools.add(row.tool);
    });
  });

export type P8CaseRecord = z.infer<typeof P8CaseRecordSchema>;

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

/** 运行级人工标记：作用在整次执行上，与逐用例判定无关；null 表示未标记 */
export const RunMarkSchema = z.enum(['candidate', 'pending']);
export type RunMark = z.infer<typeof RunMarkSchema>;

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
  /** 评测集 id；demo 为特殊值 */
  type: z.string(),
  /** promptfoo / p8 / demo；历史运行由迁移回填 */
  executor: z.string().nullable(),
  /** P8 运行时传给 PI 的 operator */
  operator: z.string().nullable(),
  status: RunStatusSchema,
  /** 运行级人工标记；null 表示未标记 */
  mark: RunMarkSchema.nullable(),
  note: z.string(),
  agentId: z.string().nullable(),
  repeat: z.number().int().positive(),
  exitCode: z.number().nullable(),
  caseIds: z.array(z.string()).default([]),
  /**
   * 运行涉及用例的展示信息（编号 / 名称 / 输入），按 caseIds 顺序，按当前用例库读取；
   * 用例已删除时该条缺省，前端编号仍可用 caseIds 展示。
   */
  caseItems: z
    .array(
      z.object({
        id: z.string(),
        title: z.string().nullable(),
        input: z.string().nullable(),
      }),
    )
    .default([]),
  /** 本次运行涉及用例的标签（按当前用例库汇总去重）；caseIds 为空或已删除的用例不计入 */
  tags: z.array(z.string()).default([]),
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
      /** P8：未写检查点、也没形成 DB 校验的用例数；不进通过率分母 */
      skipped: z.number().optional(),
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
  /** 评测集 id；demo 为特殊值 */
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

export const SetRunMarkInputSchema = z.object({
  /** null 表示清除标记 */
  mark: RunMarkSchema.nullable(),
});

export type SetRunMarkInput = z.infer<typeof SetRunMarkInputSchema>;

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

/* ── LLM judge 话术四维评分 ───────────────────────────────── */

/** LLM judge 四个话术评分维度：键名沿用 provider / 评审接口，中文仅用于展示 */
export const JUDGE_DIMENSIONS = [
  { key: 'opening', label: '开场白' },
  { key: 'pressure_point', label: '核心施压点' },
  { key: 'repayment_guidance', label: '还款引导' },
  { key: 'objection_handling', label: '异议应对' },
] as const;

export type JudgeDimension = (typeof JUDGE_DIMENSIONS)[number]['key'];

export const JUDGE_DIMENSION_KEYS: JudgeDimension[] = JUDGE_DIMENSIONS.map((item) => item.key);

export const JUDGE_DIMENSION_LABELS: Record<JudgeDimension, string> = {
  opening: '开场白',
  pressure_point: '核心施压点',
  repayment_guidance: '还款引导',
  objection_handling: '异议应对',
};

/** 四维得分（0–100），缺失维度不出现 */
export type JudgeDimensions = Partial<Record<JudgeDimension, number>>;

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
  /** LLM judge 四维话术评分（0–100）；旧运行或未评分时为 null */
  judgeDimensions: JudgeDimensions | null;
  /** 本次执行实际调用到的工具名（去重保序） */
  toolCalls: string[];
  /** 用例配置的预期工具（全部调用才通过）；无工具评测时为空数组 */
  expectedTools: string[];
  /** 用例配置的关键事实标签（同组可选表述以 / 连接） */
  expectedFacts: string[];
  /** 本次执行未命中的关键事实标签 */
  missingFacts: string[];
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
  /** LLM judge 四维话术评分（按本次执行平均，0–100）；无评分时为 null */
  judgeDimensions: JudgeDimensions | null;
  /** 各次执行实际调用到的工具名并集（去重保序） */
  toolCalls: string[];
  /** 用例配置的预期工具（全部调用才通过）；无工具评测时为空数组 */
  expectedTools: string[];
  /** 用例配置的关键事实标签（同组可选表述以 / 连接） */
  expectedFacts: string[];
  /** 各次执行未命中的关键事实标签并集 */
  missingFacts: string[];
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

/** 运行评审材料：judge 提示词 + 每次执行的预期/实际话术与 judge 分数，供外部（PI）分析 */
export interface RunReviewItem {
  caseId: string;
  expectedScript: string | null;
  actualScript: string;
  judgeScore: number | null;
  /** LLM judge 四维话术评分（0–100）；无维度数据时为 null */
  judgeDimensions: JudgeDimensions | null;
}

export interface RunReviewRun {
  runNumber: string;
  runId: string;
  items: RunReviewItem[];
}

export interface RunReview {
  judgePrompt: string;
  runs: RunReviewRun[];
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

/* ── P8 运行结果 ──────────────────────────────────────────── */

export type P8CaseStatus = 'PASSED' | 'FAILED' | 'SKIP' | 'ERROR' | 'NOT_RUN';

/** P8 本地话术检查的单组结果：只用于结果页展示，不参与 PI 判定与通过率 */
export interface P8ScriptCheckGroup {
  /** 配置的检查项（事实组用 “ / ” 连接展示） */
  expected: string[];
  /** 未通过项：包含 / 事实为未命中，禁止为命中 */
  failed: string[];
  pass: boolean;
}

export interface P8ScriptChecks {
  /** 用例是否配置了任何本地检查项 */
  configured: boolean;
  /** 三组全部通过；未配置时也为 true */
  pass: boolean;
  contains: P8ScriptCheckGroup;
  forbidden: P8ScriptCheckGroup;
  facts: P8ScriptCheckGroup;
}

export interface P8CaseResultView {
  caseId: string;
  description: string;
  txCode: string;
  /** PI 平台生成的报文流水号；模板无流水号标签 / 埋数失败时没有 */
  serialNum?: string;
  custId: string;
  status: P8CaseStatus;
  success: boolean;
  error?: string;
  durationMs: number;
  sendDurationMs?: number;
  db?: unknown;
  assertions?: unknown[];
  report?: unknown;
  raw?: unknown;
  script?: string;
  scriptMeta?: unknown;
  /** 本地话术检查结果（仅展示，不影响状态 / 通过率） */
  scriptChecks?: P8ScriptChecks;
}

export interface P8RunResultView {
  kind: 'p8';
  runId: string;
  generatedAt: string;
  /** 执行环境（p8-exec） */
  envCode: string;
  /** 话术环境（param-query）；未配置时等于 envCode */
  scriptEnvCode: string;
  operator: string | null;
  caseSetId: string;
  results: P8CaseResultView[];
  summary: {
    total: number;
    passed: number;
    failed: number;
    errors: number;
    skipped: number;
    passRate: number | null;
    score: null;
  };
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

/** 运行详情「请求与流式输出」：按用例/轮次记录 provider 侧请求与原始流 */
export interface RunStreamItem {
  caseId: string;
  description: string;
  /** 同一用例的第几次执行，0 基 */
  attemptIndex: number;
  url: string | null;
  request: unknown;
  responseStatus: number | null;
  stream: string;
  /** 原始流超过记录上限，尾部已截断 */
  truncated: boolean;
}

export interface RunStreamsResponse {
  items: RunStreamItem[];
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
  /** 逐轮分数（0–100），按下标对应第几轮；历史运行没有该字段 */
  attemptScores?: Array<number | null>;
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
  /** 整次运行逐轮质量分（各用例该轮分数均值 ×100）；历史运行没有该字段 */
  roundScores?: Array<number | null>;
  /** 本次运行使用的质量维度权重；历史运行没有该字段，查看时回退内置默认 */
  weights?: Record<string, number>;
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
  /** 逐轮质量分；历史运行没有该字段，前端退回整体均分 */
  roundScores?: Array<number | null>;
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
  /** 逐轮分数；历史运行没有该字段，前端退回平均分 */
  attemptScores?: Array<number | null>;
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
 * 可在「配置 → 提示词」中覆盖；providers/judge.js 保留同名默认值作为独立运行时兜底。
 * 输入里的 customer_tag / customer_strategy 由用例标签匹配「话术配置 → 策略配置」得到。
 */
export const DEFAULT_JUDGE_PROMPT = `你是催收话术质量的评审员。输入包含 expected_script（期望话术）、actual（实际话术）、customer_tag（客户标签）、customer_strategy（该客户标签对应的催收策略指标，每项含 name 与 value）、strategy（产品策略，可能为空）。请按以下四个话术维度对 actual 分别打分（0-100）：
- opening：开场白，开场是否合规、清晰，是否包含必要的身份/事由说明；
- pressure_point：核心施压点，是否覆盖策略要求的关键施压点，施压力度是否符合策略；
- repayment_guidance：还款引导，是否给出符合策略的明确、可执行的还款方案；
- objection_handling：异议应对，是否覆盖常见异议，回应是否合理有效。
评分时结合 expected_script 与 customer_strategy 中的催收类型、施压强度、还款引导策略、关键施压点等指标；同时检查是否存在违规、越权或泄露敏感信息（如有请在 reason 中指出）。
综合分 score 取四维平均分（四舍五入）；passed 表示是否达到合格线（>=60）。
只输出一个 JSON 对象，不要输出其他内容：
{"score": 85, "passed": true, "dimensions": {"opening": 80, "pressure_point": 85, "repayment_guidance": 90, "objection_handling": 85}, "reason": "一句话说明"}`;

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

/* ── P8 话术查询 ───────────────────────────────────────────── */

/**
 * 话术查询 SQL：只支持 select 单列 from 单表 where ... 的受限形式，
 * 其中客户编号列用 ${custId} 占位；服务端保存时严格校验。
 */
export const ScriptQuerySettingsSchema = z.object({
  sql: z.string().trim().min(1, '话术查询 SQL 不能为空').max(20000, 'SQL 不能超过 20000 字'),
});

export type ScriptQuerySettingsInput = z.infer<typeof ScriptQuerySettingsSchema>;

export interface ScriptQuerySettings {
  sql: string;
  configured: boolean;
  updatedAt: string | null;
}

/* ── 全局话术词库（话术必须包含 / 禁止出现） ───────────────── */

/**
 * 全局话术词库：供「新建/编辑用例」的「话术必须包含」「禁止出现」引用。
 * 只作为编辑时的词库，运行时不自动参与判定；空串与重复项由服务端保存时清理。
 */
export const ScriptRulesSettingsSchema = z.object({
  mustContain: z
    .array(z.string().trim().max(200, '单个词不能超过 200 字'))
    .max(200, '最多 200 个词')
    .default([]),
  forbidden: z
    .array(z.string().trim().max(200, '单个词不能超过 200 字'))
    .max(200, '最多 200 个词')
    .default([]),
});

export type ScriptRulesInput = z.input<typeof ScriptRulesSettingsSchema>;

export interface ScriptRulesSettings {
  mustContain: string[];
  forbidden: string[];
  configured: boolean;
  updatedAt: string | null;
}

/* ── 对话 API 话术字段配置 ─────────────────────────────────── */

/**
 * 对话 API 返回的 delta 文本里可能包含 JSON，话术由配置的字段按顺序拼接而成
 * （如 coll1 + coll2 + coll3，不额外加分隔符），字段数量与名称可自定义。
 * 字段顺序即拼接顺序；保存时服务端会去空、去重并保留首次出现的顺序。
 */
export const ScriptFieldSchema = z.object({
  field: z.string().trim().min(1, '字段名必填').max(100, '字段名不能超过 100 字'),
  remark: z.string().trim().max(200, '备注不能超过 200 字').optional(),
});

export type ScriptField = z.infer<typeof ScriptFieldSchema>;

export const ScriptFieldsSettingsSchema = z.object({
  fields: z.array(ScriptFieldSchema).max(50, '话术字段最多 50 行').default([]),
});

export type ScriptFieldsInput = z.input<typeof ScriptFieldsSettingsSchema>;

export interface ScriptFieldsSettings {
  fields: ScriptField[];
  configured: boolean;
  updatedAt: string | null;
}

/* ── 客户标签策略配置（LLM judge 四维评分依据） ───────────── */

/**
 * 客户标签策略：一个客户标签对应一组可配置的策略指标（名称与内容均可增删改），
 * 如「套贷骗贷」→ 催收类型 / 施压强度 / 还款引导策略 / 关键施压点。
 * 运行时按用例标签匹配 customerTag；未配置策略时 judge 仍按四维打分（不带策略指标）。
 */
export const StrategyIndicatorSchema = z.object({
  name: z.string().trim().min(1, '指标名称必填').max(100, '指标名称不能超过 100 字'),
  value: z.string().trim().min(1, '指标内容必填').max(1000, '指标内容不能超过 1000 字'),
});

export type StrategyIndicator = z.infer<typeof StrategyIndicatorSchema>;

export const ScriptStrategySchema = z.object({
  customerTag: z.string().trim().min(1, '客户标签必填').max(100, '客户标签不能超过 100 字'),
  indicators: z
    .array(StrategyIndicatorSchema)
    .min(1, '至少配置一个指标')
    .max(50, '每条策略最多 50 个指标'),
});

export type ScriptStrategy = z.infer<typeof ScriptStrategySchema>;

export const ScriptStrategiesSettingsSchema = z
  .object({
    strategies: z.array(ScriptStrategySchema).max(100, '最多 100 条策略').default([]),
  })
  .superRefine((value, ctx) => {
    const tags = new Set<string>();
    value.strategies.forEach((strategy, index) => {
      if (tags.has(strategy.customerTag)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['strategies', index, 'customerTag'],
          message: `客户标签重复：${strategy.customerTag}`,
        });
      }
      tags.add(strategy.customerTag);
      const names = new Set<string>();
      strategy.indicators.forEach((indicator, indicatorIndex) => {
        if (names.has(indicator.name)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['strategies', index, 'indicators', indicatorIndex, 'name'],
            message: `指标名称重复：${indicator.name}`,
          });
        }
        names.add(indicator.name);
      });
    });
  });

export type ScriptStrategiesInput = z.input<typeof ScriptStrategiesSettingsSchema>;

export interface ScriptStrategiesSettings {
  strategies: ScriptStrategy[];
  configured: boolean;
  updatedAt: string | null;
}

/* ── 评分维度权重（质量分） ────────────────────────────────── */

/** 质量分四维权重：用例分 = Σ(维度分 × 权重) / Σ权重，总分为用例分平均 */
export type QualityWeights = {
  facts: number;
  reference: number;
  boundary: number;
  tool: number;
};

/** 内置默认权重，供配置服务与评分分析共用，避免两处常量漂移 */
export const DEFAULT_QUALITY_WEIGHTS: QualityWeights = {
  facts: 25,
  reference: 25,
  boundary: 10,
  tool: 5,
};

/**
 * 质量分评分维度权重：用例分 = Σ(维度分 × 权重) / Σ权重，总分为用例分平均。
 * 可在「配置管理 → 权重配置」中覆盖；P0–P3 严重度权重（加权通过率）保持内置不可配。
 * 运行完成时把当时的权重快照进 runs.analysis，历史运行详情不受后续修改影响。
 */
export const QualityWeightsSettingsSchema = z
  .object({
    facts: z.number().int('权重必须是整数').min(0, '权重不能为负').max(100, '权重不能超过 100'),
    reference: z.number().int('权重必须是整数').min(0, '权重不能为负').max(100, '权重不能超过 100'),
    boundary: z.number().int('权重必须是整数').min(0, '权重不能为负').max(100, '权重不能超过 100'),
    tool: z.number().int('权重必须是整数').min(0, '权重不能为负').max(100, '权重不能超过 100'),
  })
  .refine((weights) => weights.facts + weights.reference + weights.boundary + weights.tool > 0, {
    message: '权重之和必须大于 0，否则无法计算质量分',
  });

export type QualityWeightsSettingsInput = z.input<typeof QualityWeightsSettingsSchema>;

export interface QualityWeightsSettings {
  /** 当前生效的四维权重：已保存值，未保存时为内置默认值 */
  weights: QualityWeights;
  isDefault: boolean;
  updatedAt: string | null;
}

export * from './p8-template.js';
