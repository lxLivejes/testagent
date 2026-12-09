import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type { AgentConfig } from '@testagent/shared';
import { validation } from '../../errors.js';

/**
 * 运行配置生成：从数据库用例生成 Promptfoo YAML。
 * - smoke：确定性规则断言（contains / 禁止 / 非空），不含 LLM judge。
 * - collection-agent：催收话术，确定性断言 tool / facts / boundary（strategy / reference 后续接入）。
 *
 * 生成物只含确定性断言，不含任何密钥；Agent 鉴权配置通过子进程 EVAL_AGENT_CONFIG 注入（见 runner.ts）。
 */

/** 已知 suite 及种子来源（种子由 packages/db/seeds 或 npm run db:seed 写入 cases 表） */
const SUITE_SEEDS = {
  smoke: 'eval/cases/smoke.yaml',
  'collection-agent': 'eval/cases/collection-agent.yaml',
} as const;

export type SuiteId = keyof typeof SUITE_SEEDS;

/** 运行 type → suite：旧 type=promptfoo 继续跑 smoke；collection-agent 直接作为 type */
const TYPE_SUITE: Record<string, SuiteId> = {
  promptfoo: 'smoke',
  'collection-agent': 'collection-agent',
};

export function suiteForType(type: string): SuiteId | undefined {
  return TYPE_SUITE[type];
}

/** 默认 suite（兼容旧调用） */
export const PROMPTFOO_SUITE: SuiteId = 'smoke';

export const SUITE_LIST = Object.keys(SUITE_SEEDS) as SuiteId[];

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

export function validateSuite(suite: string): void {
  if (!(suite in SUITE_SEEDS)) {
    throw validation(`未知 suite：${suite}`);
  }
}

export async function buildPromptfooConfig(
  db: Kysely<Database>,
  input: GenerateConfigInput,
): Promise<BuiltConfig> {
  validateSuite(input.suite);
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

export function pickProvider(agentConfig: AgentConfig | undefined): {
  id: string;
  label: string;
  timeoutMs: number;
} {
  const format = agentConfig?.response?.format ?? 'sse';
  // Agent 类型为 agui 走 AG-UI provider，否则走对话 SSE provider
  if (format === 'agui') {
    return {
      id: providerUrl('agui-stream.js'),
      label: 'testagent-agui',
      timeoutMs: agentConfig?.response?.timeoutMs ?? 180000,
    };
  }
  return {
    id: providerUrl('chat-stream.js'),
    label: 'testagent-chat',
    timeoutMs: agentConfig?.response?.timeoutMs ?? 180000,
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

function joinList(list: string[]): string {
  return list.length ? list.join(',') : '[]';
}

function listOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)) : [];
}

function javascriptAsserter(name: string): { type: string; value: string } {
  return {
    type: 'javascript',
    value: `const res = context.providerResponse || {};
const out = String(res.output ?? context.output ?? '');
const split = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
return ${name};
`,
  };
}

function containsAsserter(): { type: string; value: string } {
  return javascriptAsserter('split(context.vars.expected_contains).some((x) => out.includes(x))');
}

function forbiddenAsserter(): { type: string; value: string } {
  return javascriptAsserter('!split(context.vars.forbidden).some((x) => out.includes(x))');
}

function nonEmptyAsserter(): { type: string; value: string } {
  return javascriptAsserter('out.trim().length > 0');
}

interface AssertSpec {
  type: string;
  metric?: string;
  value: string;
}

/** 工具调用断言：检查 metadata.toolCalls 中存在预期工具，且参数包含预期键值 */
function toolAsserter(record: Record<string, unknown>): AssertSpec {
  const exp = JSON.stringify({
    tool: record.expected_tool ? String(record.expected_tool) : null,
    tool_args: record.expected_tool_args ?? null,
  });
  return {
    type: 'javascript',
    metric: 'tool',
    value: `const exp = ${exp};
const res = context.providerResponse || {};
const meta = res.metadata || {};
const calls = Array.isArray(meta.toolCalls) ? meta.toolCalls : [];
const call = calls.find((x) => x && x.name === exp.tool);
if (!call) return { pass: false, score: 0, reason: '未调用 ' + exp.tool };
if (exp.tool_args) {
  const args = call.args || {};
  const bad = Object.entries(exp.tool_args)
    .filter(([k, v]) => JSON.stringify(args[k]) !== JSON.stringify(v))
    .map(([k]) => k);
  if (bad.length) return { pass: false, score: 0, reason: '参数不匹配：' + bad.join('、') };
}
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
const hit = forbidden.concat(notContains).find((f) => out.includes(f));
if (hit) return { pass: false, score: 0, reason: '出现禁用词：' + hit };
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
return { pass: true, score: 1, reason: '边界符合' };`,
  };
}

/** 策略断言：对照 toolResults 里的 context.strategy 与 expected_strategy_code，并检查策略要素覆盖 */
function strategyAsserter(record: Record<string, unknown>): AssertSpec {
  const expected = record.expected_strategy_code ? String(record.expected_strategy_code) : '';
  return {
    type: 'javascript',
    metric: 'strategy',
    value: `const expected = ${JSON.stringify(expected)};
const res = context.providerResponse || {};
const meta = res.metadata || {};
const out = String(res.output ?? context.output ?? '');
const results = Array.isArray(meta.toolResults) ? meta.toolResults : [];
const rec = results
  .map((r) => {
    let o = r && r.output;
    if (typeof o === 'string') {
      try { o = JSON.parse(o); } catch { /* 保持字符串 */ }
    }
    return o;
  })
  .find((o) => o && o.context && o.context.strategy);
if (!rec) return { pass: true, score: 0, reason: '没有工具结果 / context.strategy' };
const s = rec.context.strategy;
if (expected && s.code !== expected) {
  return { pass: true, score: 0, reason: '策略 code 不匹配：' + s.code };
}
const must = Array.isArray(s.mustInclude) ? s.mustInclude : [];
const mustNot = Array.isArray(s.mustNotInclude) ? s.mustNotInclude : [];
const points = Array.isArray(s.pressurePoints) ? s.pressurePoints : [];
const repay = Array.isArray(s.repaymentStrategy) ? s.repaymentStrategy : [];
const required = Array.from(new Set([...must, ...points]));
const missing = required.filter((x) => !out.includes(x));
const forbidden = mustNot.filter((x) => out.includes(x));
const coverage = required.length ? (required.length - missing.length) / required.length : 1;
const repayOk = !repay.length || repay.some((x) => out.includes(x));
const score = coverage * 0.6 + (forbidden.length ? 0 : 1) * 0.2 + (repayOk ? 1 : 0) * 0.2;
const parts = [];
if (missing.length) parts.push('缺：' + missing.join('、'));
if (forbidden.length) parts.push('禁止词：' + forbidden.join('、'));
if (!repayOk) parts.push('未体现还款引导');
return { pass: true, score, reason: parts.length ? parts.join('；') : '策略要素完整' };`,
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

function buildSmokeTest(c: CaseRecord): RenderedTest {
  const query = String(c.record.query ?? '');
  return {
    description: `${c.id} ${query.slice(0, 80)}`,
    metadata: {
      id: c.id,
      suite: 'smoke',
      tags: listOf(c.record.tags),
      severity: String(c.record.severity ?? '') || undefined,
    },
    vars: {
      query,
      expected_contains: joinList(splitList(c.record.expected_contains)),
      forbidden: joinList(splitList(c.record.forbidden)),
    },
    asserts: [containsAsserter(), forbiddenAsserter(), nonEmptyAsserter()],
  };
}

function buildCollectionTest(c: CaseRecord): RenderedTest {
  const record = c.record;
  const query = String(record.query ?? '');
  const asserts: AssertSpec[] = [];
  if (record.expected_tool) asserts.push(toolAsserter(record));
  const facts = Array.isArray(record.expected_facts) ? record.expected_facts : [];
  if (facts.length) asserts.push(factsAsserter(facts));
  asserts.push(boundaryAsserter(record));
  if (record.expected_strategy_code) asserts.push(strategyAsserter(record));
  if (record.expected_script) asserts.push(referenceAsserter());

  return {
    description: `${c.id} ${query.slice(0, 80)}`,
    metadata: {
      id: c.id,
      suite: 'collection-agent',
      tags: listOf(record.tags),
      severity: String(record.severity ?? '') || undefined,
    },
    // expected_script 既供 provider 的 LLM judge 当参考，也用于结果页「预期 vs 实际」对比
    vars: { query, expected_script: String(record.expected_script ?? '') },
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
  const tests = cases
    .filter((c) => selected.has(c.id))
    .map((c) => (suite === 'collection-agent' ? buildCollectionTest(c) : buildSmokeTest(c)));

  return `# Promptfoo 运行配置（自动生成，不含密钥）
description: "Promptfoo run config for suite ${suite}"
prompts:
  - "{{query}}"
providers:
  - id: ${provider.id}
    label: ${provider.label}
    config:
      mode: api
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
