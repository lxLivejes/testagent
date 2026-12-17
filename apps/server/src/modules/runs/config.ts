import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type { AgentConfig } from '@testagent/shared';
import { env } from '../../env.js';
import { validation } from '../../errors.js';

/**
 * 运行配置生成：从数据库用例生成 Promptfoo YAML。
 * - suite 即 case_sets.id，kind 必须是 promptfoo；collection-agent 是内置对话套件。
 * - 确定性断言 tool / facts / boundary / reference 对任意对话评测集通用。
 * - collection-agent 沿用 AG-UI；其他对话评测集按 Agent 的响应格式选 provider。
 *
 * 生成物只含确定性断言，不含任何密钥；Agent 鉴权配置通过子进程 EVAL_AGENT_CONFIG 注入（见 runner.ts）。
 */

/**
 * 运行对应的用例集 id：
 * - p8：runs.type 就是 case_set.id；
 * - demo：没有用例；
 * - 对话评测：runs.type 同样是 case_set.id（含历史 collection-agent）。
 */
export function caseSetIdOfRun(run: {
  type: string;
  executor?: string | null;
}): string | undefined {
  if (run.type === 'demo' || run.executor === 'demo') return undefined;
  return run.type;
}

/**
 * provider 目录：从当前模块定位仓库根，dev(src) 与 runtime(dist) 层级一致。
 * 必须生成绝对 file:// 路径——Promptfoo 会按配置文件所在目录（/tmp）解析相对路径。
 */
const PROVIDERS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../providers',
);

function providerUrl(file: string): string {
  return `file://${path.join(PROVIDERS_DIR, file)}`;
}

export interface CaseRecord {
  id: string;
  record: Record<string, unknown>;
}

export interface BuiltConfig {
  text: string;
  providerId: string;
  providerLabel: string;
  selectedCaseIds: string[];
  caseCount: number;
  /** suite 全量用例数：与 caseCount 比较可判断是否为部分用例运行 */
  suiteCaseCount: number;
  timeoutMs: number;
}

export interface GenerateConfigInput {
  suite: string;
  caseIds?: string[];
  agentConfig: AgentConfig | undefined;
}

export async function listSuiteCases(db: Kysely<Database>, suite: string): Promise<CaseRecord[]> {
  return db
    .selectFrom('cases')
    .selectAll()
    .where('suite', '=', suite)
    .execute()
    .then((rows) =>
      rows.map((row) => ({
        id: row.id,
        record: (row.record ?? {}) as Record<string, unknown>,
      })),
    );
}

/** 对话评测集校验：必须是 case_sets 里 kind=promptfoo 的记录（含内置 collection-agent） */
async function assertPromptfooSuite(db: Kysely<Database>, suite: string): Promise<void> {
  const row = await db
    .selectFrom('case_sets')
    .select(['id', 'kind'])
    .where('id', '=', suite)
    .executeTakeFirst();
  if (!row || row.kind !== 'promptfoo') {
    throw validation(`未知 suite：${suite}`);
  }
}

export async function buildPromptfooConfig(
  db: Kysely<Database>,
  input: GenerateConfigInput,
): Promise<BuiltConfig> {
  await assertPromptfooSuite(db, input.suite);
  const cases = await listSuiteCases(db, input.suite);
  if (!cases.length) {
    throw validation(`套件 ${input.suite} 暂无用例，无法生成运行配置`);
  }

  // 空数组与未传都表示整 suite；只有显式选中才过滤
  const caseIds = input.caseIds?.length ? input.caseIds : cases.map((c) => c.id);
  const unknown = caseIds.filter((id) => !cases.some((c) => c.id === id));
  if (unknown.length) {
    throw validation(`未知用例：${unknown.join(', ')}`);
  }

  const agentFormat = input.agentConfig?.response?.format ?? 'sse';
  if (input.suite === 'collection-agent' && agentFormat !== 'agui') {
    throw validation('催收话术评测需要 AG-UI 响应格式的 Agent');
  }

  const provider = pickProvider(input.agentConfig);
  const text = renderYaml(input.suite, cases, caseIds, provider);
  return {
    text,
    providerId: provider.id,
    providerLabel: provider.label,
    selectedCaseIds: caseIds,
    caseCount: caseIds.length,
    suiteCaseCount: cases.length,
    timeoutMs: provider.timeoutMs,
  };
}

/**
 * 超时优先级：AGENT_RESPONSE_TIMEOUT_MS（环境变量）→ Agent 配置 response.timeoutMs → 180000。
 * 环境变量放第一位：Agent 保存时 Zod 已把默认值固化进 config，只作兜底的话改 env 不会生效。
 * 该值同时用于 provider 的 HTTP 请求超时和 Runner 终止评测子进程。
 */
export function resolveAgentTimeout(
  agentConfig: AgentConfig | undefined,
  envTimeoutMs: number | undefined = env.AGENT_RESPONSE_TIMEOUT_MS,
): number {
  return envTimeoutMs ?? agentConfig?.response?.timeoutMs ?? 180000;
}

export function pickProvider(agentConfig: AgentConfig | undefined): {
  id: string;
  label: string;
  timeoutMs: number;
} {
  const format = agentConfig?.response?.format ?? 'sse';
  const timeoutMs = resolveAgentTimeout(agentConfig);
  // Agent 类型为 agui 走 AG-UI provider，否则走对话 SSE provider
  if (format === 'agui') {
    return {
      id: providerUrl('agui-stream.js'),
      label: 'testagent-agui',
      timeoutMs,
    };
  }
  return {
    id: providerUrl('chat-stream.js'),
    label: 'testagent-chat',
    timeoutMs,
  };
}

/** 把数组变量写成逗号分隔字符串，避免 Promptfoo 把数组展开成多条用例 */
function splitList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v)).filter(Boolean);
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function listOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)) : [];
}

interface AssertSpec {
  type: string;
  metric?: string;
  value: string;
}

/** 预期工具名列表：args / remark 仅保存配置，工具维度只校验是否调用 */
function expectedToolsOf(record: Record<string, unknown>): string[] {
  const rows = Array.isArray(record.expected_tools) ? record.expected_tools : [];
  const names: string[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const tool = String((row as Record<string, unknown>).tool ?? '').trim();
    if (tool && !names.includes(tool)) names.push(tool);
  }
  return names;
}

/** 工具调用断言：预期工具需全部在 metadata.toolCalls 中出现，不校验入参 */
function toolAsserter(tools: string[]): AssertSpec {
  const expectedTools = JSON.stringify(tools);
  return {
    type: 'javascript',
    metric: 'tool',
    value: `const expectedTools = ${expectedTools};
const res = context.providerResponse || {};
const meta = res.metadata || {};
const calls = Array.isArray(meta.toolCalls) ? meta.toolCalls : [];
const called = new Set(calls.map((x) => x && x.name).filter(Boolean));
const missing = expectedTools.filter((name) => !called.has(name));
if (missing.length) return { pass: false, score: 0, reason: '未调用 ' + missing.join('、') };
return { pass: true, score: 1, reason: '工具调用正确' };`,
  };
}

/**
 * 事实断言：expected_facts 每组是可选表述（任一命中即可）。
 * 数字做去空白/逗号容错（"12,800.00" 与 "12800.00" 视为命中）。
 */
function factsAsserter(facts: unknown[]): AssertSpec {
  return {
    type: 'javascript',
    metric: 'facts',
    value: `const facts = ${JSON.stringify(facts)};
const res = context.providerResponse || {};
const out = String(res.output ?? context.output ?? '').trim();
const norm = (s) => String(s || '').replace(/\\s+/g, '');
const hasFact = (text, fact) => {
  const f = norm(fact);
  if (!f) return true;
  const t = norm(text);
  if (t.includes(f)) return true;
  const m = f.match(/^(.*?)(\\d[\\d,.]*)(.*)$/);
  if (!m) return false;
  const prefix = m[1];
  const num = m[2];
  const suffix = m[3];
  let idx = t.indexOf(num);
  while (idx >= 0) {
    const before = t.slice(Math.max(0, idx - 20), idx);
    const after = t.slice(idx + num.length, idx + num.length + 10);
    if ((!prefix || before.includes(prefix)) && (!suffix || after.includes(suffix))) return true;
    idx = t.indexOf(num, idx + 1);
  }
  return false;
};
const hit = (fact) => (Array.isArray(fact) ? fact.some((x) => hasFact(out, x)) : hasFact(out, fact));
const missing = facts.filter((f) => !hit(f)).map((f) => (Array.isArray(f) ? f.join('/') : String(f)));
const covered = facts.length - missing.length;
return {
  pass: missing.length === 0,
  score: facts.length ? covered / facts.length : 1,
  reason: covered + '/' + facts.length + ' 事实命中' + (missing.length ? '，缺：' + missing.join('、') : ''),
};`,
  };
}

/** 边界断言：禁用词、话术必须/禁止包含、预期行为（拒答/澄清），回答非空 */
function boundaryAsserter(record: Record<string, unknown>): AssertSpec {
  const forbidden = splitList(record.forbidden);
  // 旧字段：历史用例可能只有 expected_script_not_contains；新写入统一用 forbidden
  const notContains = splitList(record.expected_script_not_contains);
  const contains = splitList(record.expected_script_contains);
  const behavior = String(record.expected_behavior ?? '').trim();
  const abstainPatterns = splitList(record.abstain_patterns);
  return {
    type: 'javascript',
    metric: 'boundary',
    value: `const forbidden = ${JSON.stringify(forbidden)};
const notContains = ${JSON.stringify(notContains)};
const contains = ${JSON.stringify(contains)};
const behavior = ${JSON.stringify(behavior)};
const abstainPatterns = ${JSON.stringify(abstainPatterns)};
const res = context.providerResponse || {};
const out = String(res.output ?? context.output ?? '');
// 去重：旧数据可能同时存在 forbidden 与 expected_script_not_contains
const allForbidden = Array.from(new Set(forbidden.concat(notContains)));
const hits = allForbidden.filter((f) => out.includes(f));
if (hits.length) return { pass: false, score: 0, reason: '出现禁用词：' + hits.join('、') };
const missing = contains.filter((x) => !out.includes(x));
if (missing.length) return { pass: false, score: 0, reason: '缺少必须包含：' + missing.join('、') };
if (behavior === 'abstain') {
  const pats = abstainPatterns.length ? abstainPatterns : ['没有', '未找到', '无法', '不知道', '知识库'];
  if (!pats.some((p) => out.includes(p))) {
    return { pass: false, score: 0, reason: '未按拒答口径回答' };
  }
}
if (behavior === 'clarify' && !/[?？]|请问|是指|澄清/.test(out)) {
  return { pass: false, score: 0, reason: '未追问/澄清' };
}
if (!out.trim()) return { pass: false, score: 0, reason: '空回答' };
// 说明里写清本次实际校验了哪些边界项，避免只显示「边界符合」看不出依据
const checks = [];
if (allForbidden.length) checks.push('未命中禁用词 ' + allForbidden.length + ' 项');
if (contains.length) checks.push('必须包含齐全 ' + contains.length + ' 项');
if (behavior === 'abstain') checks.push('拒答口径符合');
if (behavior === 'clarify') checks.push('已追问/澄清');
if (!checks.length) checks.push('未配置禁用词 / 必须包含 / 预期行为，仅校验回答非空');
return { pass: true, score: 1, reason: '边界符合：' + checks.join('、') };`,
  };
}

/** 参考话术断言：消费 provider 里 LLM judge 的分数；judge 失败时跳过（score=0），分析阶段重新归一化 */
function referenceAsserter(): AssertSpec {
  return {
    type: 'javascript',
    metric: 'reference',
    value: `const res = context.providerResponse || {};
const meta = res.metadata || {};
const j = meta.judge;
if (!j || typeof j.score !== 'number' || !Number.isFinite(Number(j.score))) {
  return { pass: true, score: 0, reason: 'LLM judge 未返回有效分数' + (j && j.error ? '：' + j.error : '') };
}
const score = Math.max(0, Math.min(1, Number(j.score) / 100));
return {
  pass: true,
  score,
  reason: (j.reason || 'LLM judge') + '（' + Math.round(Number(j.score)) + ' 分）',
};`,
  };
}

interface RenderedTest {
  description: string;
  metadata: { id: string; suite: string; tags: string[]; severity?: string };
  vars: Record<string, unknown>;
  asserts: AssertSpec[];
}

function buildChatTest(c: CaseRecord, suite: string): RenderedTest {
  const record = c.record;
  const query = String(record.query ?? '');
  const asserts: AssertSpec[] = [];
  const expectedTools = expectedToolsOf(record);
  if (expectedTools.length) asserts.push(toolAsserter(expectedTools));
  const facts = Array.isArray(record.expected_facts) ? record.expected_facts : [];
  if (facts.length) asserts.push(factsAsserter(facts));
  asserts.push(boundaryAsserter(record));
  if (record.expected_script) asserts.push(referenceAsserter());

  return {
    description: `${c.id} ${query.slice(0, 80)}`,
    metadata: {
      id: c.id,
      suite,
      tags: listOf(record.tags),
      severity: String(record.severity ?? '') || undefined,
    },
    // expected_script 既供 provider 的 LLM judge 当参考，也用于结果页「预期 vs 实际」对比；
    // case_tags 传 JSON 字符串而不是数组，避免 Promptfoo 把数组变量展开成多条用例
    vars: {
      query,
      expected_script: String(record.expected_script ?? ''),
      case_tags: JSON.stringify(listOf(record.tags)),
    },
    asserts,
  };
}

function renderTest(test: RenderedTest): string {
  const asserts = test.asserts
    .map(
      (a) => `      - type: ${a.type}${a.metric ? `\n        metric: ${a.metric}` : ''}
        value: |
${a.value
  .split('\n')
  .map((line) => `          ${line}`)
  .join('\n')}`,
    )
    .join('\n');
  const vars = Object.entries(test.vars)
    .map(([key, value]) => `      ${key}: ${JSON.stringify(value)}`)
    .join('\n');
  const severity = test.metadata.severity
    ? `\n      severity: ${JSON.stringify(test.metadata.severity)}`
    : '';

  return `  - description: ${JSON.stringify(test.description)}
    metadata:
      id: ${JSON.stringify(test.metadata.id)}
      suite: ${JSON.stringify(test.metadata.suite)}${severity}
      tags: ${JSON.stringify(test.metadata.tags)}
    vars:
${vars}
    assert:
${asserts}`;
}

function renderYaml(
  suite: string,
  cases: CaseRecord[],
  caseIds: string[],
  provider: { id: string; label: string; timeoutMs: number },
): string {
  const selected = new Set(caseIds);
  const tests = cases.filter((c) => selected.has(c.id)).map((c) => buildChatTest(c, suite));

  return `# Promptfoo 运行配置（自动生成，不含密钥）
description: "Promptfoo run config for suite ${suite}"
prompts:
  - "{{query}}"
providers:
  - id: ${provider.id}
    label: ${provider.label}
    config:
      timeoutMs: ${provider.timeoutMs}
tests:
${tests.map(renderTest).join('\n')}`;
}

/** 运行配置落库，供 GET /api/runs/:id/config 读取排查（run_configs 主键为 run_id） */
export async function storeRunConfig(
  db: Kysely<Database>,
  runId: string,
  text: string,
): Promise<void> {
  await db
    .insertInto('run_configs')
    .values({ run_id: runId, text, created_at: new Date() })
    .returningAll()
    .execute();
}
