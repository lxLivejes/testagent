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

export const AgentConfigSchema = z.object({
  baseUrl: z.string().min(1),
  chatPath: z.string().default('/api/chat/stream'),
  retrievalPath: z.string().default('/api/ext-kb/search'),
  auth: AgentAuthSchema.default({}),
  response: AgentResponseSchema.default({}),
  extraBody: z.record(z.unknown()).optional(),
  extraHeaders: z.record(z.string()).optional(),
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
  config: Omit<AgentConfig, 'auth'> & {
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

export const RunSchema = z.object({
  id: z.string(),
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
});

export type Run = z.infer<typeof RunSchema>;

export const CreateRunInputSchema = z.object({
  type: z.string().min(1).default('demo'),
  note: z.string().max(500).default(''),
  agentId: z.string().optional(),
  caseIds: z.array(z.string()).max(50).optional(),
  repeat: z.number().int().min(1).max(5).default(1),
});

export type CreateRunInput = z.input<typeof CreateRunInputSchema>;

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

export interface BaselineItem {
  type: string;
  runId: string;
  record: Record<string, unknown>;
  createdAt: string | null;
}
