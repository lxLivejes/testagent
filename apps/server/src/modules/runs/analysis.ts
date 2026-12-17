import { createHash } from 'node:crypto';
import {
  DEFAULT_QUALITY_WEIGHTS,
  JUDGE_DIMENSION_KEYS,
  type BaselineDiff,
  type BaselineDiffStatus,
  type JudgeDimension,
  type JudgeDimensions,
  type RunComparison,
  type RunReviewItem,
} from '@testagent/shared';
import { isExecutionErrorRow } from './result.js';

/**
 * Promptfoo result.json 评分分析（移植自 eval-external/server/analysis.js）。
 *
 * - 维度来自断言 metric（tool / facts / boundary / reference），按 suite 权重聚合；
 * - 缺失维度会按实际存在的权重重新归一化，避免 judge 失败时整体判 0；
 * - LLM judge 失败（response.metadata.judge.error）时跳过 reference 维度并记录原因；
 * - 重复执行（--repeat N）按用例合并为 runs / passK / flaky。
 */

const SEVERITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
/** 任务完成度按严重级别加权：P0 不完成比 P2 不完成严重得多 */
const SEVERITY_WEIGHTS: Record<string, number> = { P0: 5, P1: 3, P2: 1, P3: 1 };

/** 质量维度权重；metric 名称与 config.ts 生成的断言保持一致 */
export const QUALITY_WEIGHTS: Record<string, Record<string, number>> = {
  'collection-agent': DEFAULT_QUALITY_WEIGHTS,
};

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 从 runs.analysis 快照读取运行时权重，详情页与基线回放共用。
 * 只保留非负有限数值；空对象或脏数据返回 undefined，回退内置默认口径。
 */
export function snapshotWeightsOf(analysis: unknown): Record<string, number> | undefined {
  if (!isObject(analysis)) return undefined;
  const weights = analysis.weights;
  if (!isObject(weights)) return undefined;
  const entries = Object.entries(weights).filter(
    (entry): entry is [string, number] =>
      typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0,
  );
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function text(value: unknown, fallback = ''): string {
  return value === undefined || value === null ? fallback : String(value);
}

function round(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10) / 10;
}

function round4(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10000) / 10000;
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** 维度分按出现次数取平均（正常每行每个维度只出现一次，兼容重复断言） */
function finalizeMetrics(
  metrics: Record<string, { sum: number; count: number }>,
): Record<string, number | null> {
  return Object.fromEntries(
    Object.entries(metrics).map(([key, value]) => [
      key,
      value.count ? value.sum / value.count : null,
    ]),
  );
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? null;
}

function hash(content: string): string {
  return createHash('sha1').update(content).digest('hex').slice(0, 10);
}

function rowsOf(result: unknown): Json[] {
  if (!isObject(result)) return [];
  const root = isObject(result.results) ? result.results : result;
  return Array.isArray(root.results) ? root.results.filter(isObject) : [];
}

function normalizeTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : text(raw).split(',');
  const tags = list.map((v) => text(v).trim()).filter(Boolean);
  return tags.length ? tags : ['untagged'];
}

interface CaseMeta {
  id: string;
  description: string;
  tags: string[];
  severity: string;
  suite: string;
  caseHash: string;
  vars: Json;
}

function caseMeta(row: Json): CaseMeta {
  const testCase = isObject(row.testCase) ? row.testCase : {};
  const meta = isObject(testCase.metadata) ? testCase.metadata : {};
  const description = text(testCase.description || row.description);
  const vars = isObject(testCase.vars) ? testCase.vars : isObject(row.vars) ? row.vars : {};
  const id =
    text(meta.id || meta.caseId).trim() || `auto-${hash(`${description}|${JSON.stringify(vars)}`)}`;
  return {
    id,
    description: description || id,
    tags: normalizeTags(meta.tags || meta.tag),
    severity: text(meta.severity || meta.priority, 'P2').toUpperCase(),
    suite: text(meta.suite),
    caseHash: text(meta.caseHash),
    vars,
  };
}

/** Promptfoo 会把断言失败也写进 row.error；有 gradingResult 时按业务失败算 */
// 执行错误判定与 result.ts 共用：Provider 报错（含 AG-UI RUN_ERROR）不算断言失败
const isErrorRow = isExecutionErrorRow;

const SCRIPT_START = '【话术正文】';
const SCRIPT_END = '【话术正文结束】';

/** AG-UI 输出常带 Markdown 包装，优先取 【话术正文】…【话术正文结束】 之间的内容 */
function extractScriptText(value: string): string {
  const raw = value.trim();
  const start = raw.indexOf(SCRIPT_START);
  const end = raw.indexOf(SCRIPT_END);
  return start >= 0 && end > start ? raw.slice(start + SCRIPT_START.length, end).trim() : raw;
}

/** 实际生成话术：response.output；没有文本输出时回退到 metadata.script（旧版 collection 套件） */
function actualScriptOf(row: Json): string {
  const response = isObject(row.response) ? row.response : {};
  const metadata = isObject(response.metadata) ? response.metadata : {};
  const output = typeof response.output === 'string' ? extractScriptText(response.output) : '';
  return output || text(metadata.script).trim();
}

/** 从 metadata.judge.dimensions 提取四维分（0–100）；缺维度或旧格式返回 null */
function judgeDimensionsOf(judge: Json): JudgeDimensions | null {
  const raw = isObject(judge.dimensions) ? judge.dimensions : null;
  if (!raw) return null;
  const dimensions: JudgeDimensions = {};
  for (const key of JUDGE_DIMENSION_KEYS) {
    const value = Number(raw[key]);
    if (Number.isFinite(value)) {
      dimensions[key as JudgeDimension] = Math.max(0, Math.min(100, Math.round(value)));
    }
  }
  return Object.keys(dimensions).length ? dimensions : null;
}

/** 用例级四维分：按各次执行平均，保留出现过的维度 */
function averageJudgeDimensions(items: Array<JudgeDimensions | null>): JudgeDimensions | null {
  const sums = new Map<JudgeDimension, { sum: number; count: number }>();
  for (const dimensions of items) {
    if (!dimensions) continue;
    for (const key of JUDGE_DIMENSION_KEYS) {
      const value = dimensions[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      const entry = sums.get(key) ?? { sum: 0, count: 0 };
      entry.sum += value;
      entry.count += 1;
      sums.set(key, entry);
    }
  }
  if (!sums.size) return null;
  const result: JudgeDimensions = {};
  for (const key of JUDGE_DIMENSION_KEYS) {
    const entry = sums.get(key);
    if (entry) result[key] = Math.round(entry.sum / entry.count);
  }
  return result;
}

/**
 * 评审接口材料：逐行提取用例编号、预期/实际话术、judge 分数与四维分。
 * 只读结果 JSON，不参与评分；缺 expected_script、judge 分数或四维分时按 null 返回。
 */
export function extractJudgeReviewItems(result: unknown): RunReviewItem[] {
  const items: RunReviewItem[] = [];
  for (const row of rowsOf(result)) {
    const meta = caseMeta(row);
    const expected = text(meta.vars.expected_script).trim();
    const response = isObject(row.response) ? row.response : {};
    const metadata = isObject(response.metadata) ? response.metadata : {};
    const judge = isObject(metadata.judge) ? metadata.judge : {};
    const score = Number(judge.score);
    items.push({
      caseId: meta.id,
      expectedScript: expected || null,
      actualScript: actualScriptOf(row),
      judgeScore: Number.isFinite(score) ? score : null,
      judgeDimensions: judgeDimensionsOf(judge),
    });
  }
  return items;
}

/** 实际调用到的工具名（去重保序）；provider 把调用记录在 response.metadata.toolCalls */
function toolCallsOf(row: Json): string[] {
  const response = isObject(row.response) ? row.response : {};
  const metadata = isObject(response.metadata) ? response.metadata : {};
  const calls = Array.isArray(metadata.toolCalls) ? metadata.toolCalls : [];
  const names: string[] = [];
  for (const call of calls) {
    const name = isObject(call) ? text(call.name).trim() : '';
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 从 tool 断言的 JS 代码中还原预期工具名列表；结果行没有独立字段，只能读断言源码 */
function expectedToolsOf(assertionValue: unknown): string[] {
  const value = text(assertionValue);
  const match = value.match(/const expectedTools = (\[[^\n]*\]);/);
  if (!match) return [];
  try {
    const parsed: unknown = JSON.parse(match[1]!);
    if (!Array.isArray(parsed)) return [];
    const names: string[] = [];
    for (const item of parsed) {
      const name = text(item).trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  } catch {
    // 断言源码格式不符时按未知处理，不影响评分
    return [];
  }
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, '');
}

/** 关键事实命中口径与 runs/config.ts 的 factsAsserter 保持一致（忽略空白，数字做前后缀容错） */
function hasFact(textValue: string, fact: string): boolean {
  const normalizedFact = normalizeText(fact);
  if (!normalizedFact) return true;
  const normalizedText = normalizeText(textValue);
  if (normalizedText.includes(normalizedFact)) return true;
  const match = normalizedFact.match(/^(.*?)(\d[\d,.]*)(.*)$/);
  if (!match) return false;
  const prefix = match[1]!;
  const num = match[2]!;
  const suffix = match[3]!;
  let index = normalizedText.indexOf(num);
  while (index >= 0) {
    const before = normalizedText.slice(Math.max(0, index - 20), index);
    const after = normalizedText.slice(index + num.length, index + num.length + 10);
    if ((!prefix || before.includes(prefix)) && (!suffix || after.includes(suffix))) return true;
    index = normalizedText.indexOf(num, index + 1);
  }
  return false;
}

/** 从 facts 断言源码里还原关键事实分组（每组是可选表述列表），用于详情展示命中 / 缺失 */
function factGroupsOf(assertionValue: unknown): string[][] | null {
  const value = text(assertionValue);
  const match = value.match(/const facts = (\[[^\n]*\]);/);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[1]!);
    if (!Array.isArray(parsed)) return null;
    return parsed.map((fact) =>
      Array.isArray(fact) ? fact.map((item) => String(item)) : [String(fact)],
    );
  } catch {
    return null;
  }
}

function factLabels(groups: string[][]): string[] {
  return groups.map((group) => group.join('/'));
}

interface AttemptItem {
  index: number;
  success: boolean;
  error: boolean;
  latencyMs: number | null;
  metrics: Record<string, { sum: number; count: number }>;
  metricReasons: Record<string, string[]>;
  reasons: string[];
  score: number | null;
  judgeDimensions: JudgeDimensions | null;
  toolCalls: string[];
  expectedTools: string[];
  expectedFacts: string[];
  missingFacts: string[];
}

interface GroupItem {
  id: string;
  description: string;
  tags: string[];
  severity: string;
  suite: string;
  caseHash: string;
  expectedScript: string | null;
  actualScripts: string[];
  attempts: AttemptItem[];
  runs: number;
  passed: number;
  failed: number;
  errors: number;
  latencies: number[];
  scores: number[];
  metrics: Record<string, { sum: number; count: number }>;
  metricReasons: Record<string, string[]>;
  toolCalls: string[];
  expectedTools: string[];
  expectedFacts: string[];
  missingFacts: string[];
  tokens: number;
  cost: number;
  reasons: string[];
}

export interface AnalysisAttempt {
  index: number;
  success: boolean;
  error: boolean;
  score: number | null;
  latencyMs: number | null;
  metrics: Record<string, number | null>;
  metricReasons: Record<string, string[]>;
  reasons: string[];
  /** LLM judge 四维话术评分（0–100）；无评分时为 null */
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

export interface AnalysisCase {
  id: string;
  description: string;
  tags: string[];
  severity: string;
  suite: string;
  caseHash: string;
  expectedScript: string | null;
  actualScripts: string[];
  attempts: AnalysisAttempt[];
  verdicts: Array<'pass' | 'fail' | null>;
  runs: number;
  passed: number;
  failed: number;
  errors: number;
  passRate: number;
  passK: boolean;
  flaky: boolean;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  avgScore: number | null;
  minScore: number | null;
  metrics: Record<string, number | null>;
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
  tokens: number;
  cost: number | null;
  reasons: string[];
  score: number | null;
}

export interface AnalysisResult {
  engineVersion: string | null;
  timestamp: string | null;
  caseSetHash: string;
  suite: string;
  summary: {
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
    p0Cases: number;
    p0PassKCount: number;
    p0PassKRate: number | null;
    flakyCases: number;
    flakyRate: number;
    avgScore: number | null;
    qualityScore: number | null;
    score: number | null;
    /** 逐轮质量分（各用例该轮分数均值 ×100），供趋势图一轮一点 */
    roundScores: Array<number | null>;
    factErrorRate: number | null;
    citationAccuracy: number | null;
    tokens: number;
    cost: number | null;
    latencyP50Ms: number | null;
    latencyP95Ms: number | null;
  };
  quality: {
    score: number | null;
    score100: number | null;
    weights: Record<string, number>;
    byMetric: Record<string, number | null>;
    casesScored: number;
  };
  cases: AnalysisCase[];
  tags: Array<
    Record<string, unknown> & {
      tag: string;
      passRate: number;
      passKRate: number;
      avgScore: number | null;
    }
  >;
  severities: Array<
    Record<string, unknown> & {
      severity: string;
      passRate: number;
      passKRate: number;
      avgScore: number | null;
    }
  >;
}

function weightOf(severity: string): number {
  return SEVERITY_WEIGHTS[severity] ?? 1;
}

export function analyzePromptfooResult(
  result: unknown,
  suiteOverride?: string,
  weightsOverride?: Record<string, number>,
): AnalysisResult {
  const rows = rowsOf(result);
  const root =
    isObject(result) && isObject(result.results) ? result.results : isObject(result) ? result : {};
  const groups = new Map<string, GroupItem>();

  for (const row of rows) {
    const meta = caseMeta(row);
    const expectedScript = text(meta.vars.expected_script).trim();
    let item = groups.get(meta.id);
    if (!item) {
      item = {
        ...meta,
        expectedScript: expectedScript || null,
        actualScripts: [],
        attempts: [],
        runs: 0,
        passed: 0,
        failed: 0,
        errors: 0,
        latencies: [],
        scores: [],
        metrics: {},
        metricReasons: {},
        toolCalls: [],
        expectedTools: [],
        expectedFacts: [],
        missingFacts: [],
        tokens: 0,
        cost: 0,
        reasons: [],
      };
      groups.set(meta.id, item);
    }
    if (!item.expectedScript && expectedScript) item.expectedScript = expectedScript;

    const latency = Number(row.latencyMs);
    const errorRow = isErrorRow(row);
    const toolCalls = toolCallsOf(row);
    const attempt: AttemptItem = {
      index: item.runs,
      success: row.success === true,
      error: errorRow,
      latencyMs: Number.isFinite(latency) ? latency : null,
      metrics: {},
      metricReasons: {},
      reasons: [],
      score: null,
      judgeDimensions: null,
      toolCalls,
      expectedTools: [],
      expectedFacts: [],
      missingFacts: [],
    };
    item.attempts.push(attempt);
    for (const name of toolCalls) {
      if (!item.toolCalls.includes(name)) item.toolCalls.push(name);
    }

    item.runs += 1;
    item.actualScripts.push(actualScriptOf(row));
    if (row.success === true) item.passed += 1;
    else if (errorRow) item.errors += 1;
    else item.failed += 1;

    if (Number.isFinite(latency)) item.latencies.push(latency);

    const grading = isObject(row.gradingResult) ? row.gradingResult : {};
    const score = Number(row.score ?? grading.score);
    if (Number.isFinite(score)) item.scores.push(score);

    const tokens = Number(isObject(row.tokenUsage) ? row.tokenUsage.total : undefined);
    if (Number.isFinite(tokens)) item.tokens += tokens;
    const cost = Number(row.cost);
    if (Number.isFinite(cost)) item.cost += cost;

    const response = isObject(row.response) ? row.response : {};
    const metadata = isObject(response.metadata) ? response.metadata : {};
    const judge = isObject(metadata.judge) ? metadata.judge : {};
    attempt.judgeDimensions = judgeDimensionsOf(judge);
    const judgeError = judge.error ? text(judge.error) : '';
    // judge 缺失或分数无效（旧 SSE 运行、外部 judge 返回形状不对）与 judge 失败同口径：
    // reference 维度不参与聚合，避免按 0 分计入 25% 权重把总分系统性拉低。
    const judgeUnavailable = !Number.isFinite(Number(judge.score));

    const components = Array.isArray(grading.componentResults)
      ? grading.componentResults.filter(isObject)
      : [];
    for (const component of components) {
      const assertion = isObject(component.assertion) ? component.assertion : {};
      const metric = text(assertion.metric);
      if (!metric) continue;
      if (metric === 'tool') {
        for (const tool of expectedToolsOf(assertion.value)) {
          if (!attempt.expectedTools.includes(tool)) attempt.expectedTools.push(tool);
          if (!item.expectedTools.includes(tool)) item.expectedTools.push(tool);
        }
      }
      if (metric === 'facts' && !attempt.expectedFacts.length) {
        const groups = factGroupsOf(assertion.value);
        if (groups) {
          const labels = factLabels(groups);
          const rawOutput = typeof response.output === 'string' ? response.output : '';
          const missing = labels.filter(
            (_, index) => !groups[index]!.some((fact) => hasFact(rawOutput, fact)),
          );
          attempt.expectedFacts = labels;
          attempt.missingFacts = missing;
          for (const label of labels) {
            if (!item.expectedFacts.includes(label)) item.expectedFacts.push(label);
          }
          for (const label of missing) {
            if (!item.missingFacts.includes(label)) item.missingFacts.push(label);
          }
        }
      }
      if (metric === 'reference' && (judgeError || judgeUnavailable)) {
        const note = judgeError ? `judge 失败：${judgeError}` : 'judge 未返回有效分数';
        if (!item.reasons.includes(note)) item.reasons.push(note);
        if (!attempt.reasons.includes(note)) attempt.reasons.push(note);
        continue;
      }
      const rawScore = Number(component.score);
      const value = Number.isFinite(rawScore) ? rawScore : component.pass ? 1 : 0;
      const bucket = (item.metrics[metric] ??= { sum: 0, count: 0 });
      bucket.sum += value;
      bucket.count += 1;
      const attemptBucket = (attempt.metrics[metric] ??= { sum: 0, count: 0 });
      attemptBucket.sum += value;
      attemptBucket.count += 1;
      const reason = text(component.reason);
      if (reason) {
        const reasons = (item.metricReasons[metric] ??= []);
        if (!reasons.includes(reason) && reasons.length < 3) reasons.push(reason);
        const attemptReasons = (attempt.metricReasons[metric] ??= []);
        if (!attemptReasons.includes(reason) && attemptReasons.length < 3) {
          attemptReasons.push(reason);
        }
      }
    }

    if (row.success !== true) {
      const reason = text(
        grading.reason || row.failureReason || (typeof row.error === 'string' ? row.error : ''),
      );
      if (reason && !item.reasons.includes(reason)) item.reasons.push(reason);
      if (reason && !attempt.reasons.includes(reason)) attempt.reasons.push(reason);
    }
  }

  const cases: AnalysisCase[] = Array.from(groups.values()).map((item) => ({
    id: item.id,
    description: item.description,
    tags: item.tags,
    severity: item.severity,
    suite: item.suite,
    caseHash: item.caseHash,
    expectedScript: item.expectedScript,
    actualScripts: item.actualScripts,
    attempts: item.attempts.map((attempt) => ({
      index: attempt.index,
      success: attempt.success,
      error: attempt.error,
      score: attempt.score,
      latencyMs: attempt.latencyMs,
      metrics: finalizeMetrics(attempt.metrics),
      metricReasons: attempt.metricReasons,
      reasons: attempt.reasons.slice(0, 3),
      judgeDimensions: attempt.judgeDimensions,
      toolCalls: attempt.toolCalls,
      expectedTools: attempt.expectedTools,
      expectedFacts: attempt.expectedFacts,
      missingFacts: attempt.missingFacts,
    })),
    // 人工判定由 getRunAnalysis 按 run_case_verdicts 填充；分析函数本身不查库
    verdicts: item.actualScripts.map(() => null),
    runs: item.runs,
    passed: item.passed,
    failed: item.failed,
    errors: item.errors,
    passRate: item.runs ? item.passed / item.runs : 0,
    passK: item.runs > 0 && item.passed === item.runs,
    flaky: item.passed > 0 && item.passed < item.runs,
    avgLatencyMs: round(mean(item.latencies)),
    p95LatencyMs: percentile(item.latencies, 0.95),
    avgScore: mean(item.scores),
    minScore: item.scores.length ? Math.min(...item.scores) : null,
    metrics: finalizeMetrics(item.metrics),
    metricReasons: item.metricReasons,
    judgeDimensions: averageJudgeDimensions(
      item.attempts.map((attempt) => attempt.judgeDimensions),
    ),
    toolCalls: item.toolCalls,
    expectedTools: item.expectedTools,
    expectedFacts: item.expectedFacts,
    missingFacts: item.missingFacts,
    tokens: item.tokens,
    cost: round4(item.cost),
    reasons: item.reasons.slice(0, 3),
    score: null,
  }));

  cases.sort((a, b) => {
    const sa = SEVERITY_RANK[a.severity] ?? 9;
    const sb = SEVERITY_RANK[b.severity] ?? 9;
    return sa - sb || a.id.localeCompare(b.id);
  });

  const tagMap = new Map<
    string,
    {
      tag: string;
      cases: number;
      runs: number;
      passed: number;
      passKCount: number;
      flakyCases: number;
      scoreSum: number;
      scoreCount: number;
      tokens: number;
      cost: number;
    }
  >();
  const severityMap = new Map<
    string,
    {
      severity: string;
      cases: number;
      runs: number;
      passed: number;
      passKCount: number;
      flakyCases: number;
      scoreSum: number;
      scoreCount: number;
      tokens: number;
      cost: number;
    }
  >();

  for (const item of cases) {
    for (const tag of item.tags) {
      const entry = tagMap.get(tag) ?? {
        tag,
        cases: 0,
        runs: 0,
        passed: 0,
        passKCount: 0,
        flakyCases: 0,
        scoreSum: 0,
        scoreCount: 0,
        tokens: 0,
        cost: 0,
      };
      entry.cases += 1;
      entry.runs += item.runs;
      entry.passed += item.passed;
      if (item.passK) entry.passKCount += 1;
      if (item.flaky) entry.flakyCases += 1;
      if (item.avgScore !== null) {
        entry.scoreSum += item.avgScore;
        entry.scoreCount += 1;
      }
      entry.tokens += item.tokens;
      entry.cost += item.cost ?? 0;
      tagMap.set(tag, entry);
    }

    const entry = severityMap.get(item.severity) ?? {
      severity: item.severity,
      cases: 0,
      runs: 0,
      passed: 0,
      passKCount: 0,
      flakyCases: 0,
      scoreSum: 0,
      scoreCount: 0,
      tokens: 0,
      cost: 0,
    };
    entry.cases += 1;
    entry.runs += item.runs;
    entry.passed += item.passed;
    if (item.passK) entry.passKCount += 1;
    if (item.flaky) entry.flakyCases += 1;
    if (item.avgScore !== null) {
      entry.scoreSum += item.avgScore;
      entry.scoreCount += 1;
    }
    entry.tokens += item.tokens;
    entry.cost += item.cost ?? 0;
    severityMap.set(item.severity, entry);
  }

  const tags = Array.from(tagMap.values())
    .map((entry) => ({
      ...entry,
      passRate: entry.runs ? entry.passed / entry.runs : 0,
      passKRate: entry.cases ? entry.passKCount / entry.cases : 0,
      avgScore: entry.scoreCount ? entry.scoreSum / entry.scoreCount : null,
      cost: round4(entry.cost),
    }))
    .sort((a, b) => b.cases - a.cases || a.tag.localeCompare(b.tag));

  const severities = Array.from(severityMap.values())
    .map((entry) => ({
      ...entry,
      passRate: entry.runs ? entry.passed / entry.runs : 0,
      passKRate: entry.cases ? entry.passKCount / entry.cases : 0,
      avgScore: entry.scoreCount ? entry.scoreSum / entry.scoreCount : null,
      cost: round4(entry.cost),
    }))
    .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));

  const suite =
    suiteOverride ||
    cases.find((c) => c.suite)?.suite ||
    (cases.some((c) => c.metrics.evidence || c.metrics.filters) ? 'retrieval' : 'answer');

  // 配置覆盖优先（运行时快照回放），否则按 suite 内置口径
  const weights = weightsOverride ?? QUALITY_WEIGHTS[suite] ?? DEFAULT_QUALITY_WEIGHTS;
  const metricNames = new Set<string>();
  for (const item of cases) for (const name of Object.keys(item.metrics)) metricNames.add(name);
  const byMetric: Record<string, number | null> = {};
  for (const name of metricNames) {
    byMetric[name] = mean(
      cases
        .map((item) => item.metrics[name])
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value)),
    );
  }

  /** 按 suite 权重计算 0–1 分；缺失维度按剩余权重归一化 */
  const weightedScore = (metrics: Record<string, number | null>): number | null => {
    let sum = 0;
    let weightSum = 0;
    for (const [name, weight] of Object.entries(weights)) {
      const value = metrics[name];
      if (typeof value === 'number' && Number.isFinite(value)) {
        sum += value * weight;
        weightSum += weight;
      }
    }
    return weightSum ? sum / weightSum : null;
  };

  const caseScores = cases.map((item) => weightedScore(item.metrics));
  const scoredCases = caseScores.filter((value): value is number => value !== null);
  cases.forEach((item, index) => {
    const value = caseScores[index];
    item.score = value === null || value === undefined ? null : round(value * 100);
    // 逐次得分与用例分同口径，便于直接比较「这一次」和「平均」
    for (const attempt of item.attempts) {
      const attemptScore = weightedScore(attempt.metrics);
      attempt.score = attemptScore === null ? null : round(attemptScore * 100);
    }
  });

  const qualityScore = mean(scoredCases);
  // 逐轮质量分：同一轮序号在各用例上的分数均值；未产生分数的轮记 null
  const roundCount = cases.reduce((max, item) => Math.max(max, item.attempts.length), 0);
  const roundScores: Array<number | null> = [];
  for (let index = 0; index < roundCount; index += 1) {
    const values = cases
      .map((item) => item.attempts[index]?.score ?? null)
      .filter((value): value is number => value !== null);
    roundScores.push(round(mean(values)));
  }
  const factMetric = suite === 'collection' ? 'match' : 'facts';
  const factAvg = byMetric[factMetric];
  const factErrorRate = factAvg === null || factAvg === undefined ? null : 1 - factAvg;
  // 对话评测集生成的是 tool 维度；只有历史检索类套件才有 citation
  const citationMetric =
    suite === 'collection-agent' || !('citation' in byMetric) ? 'tool' : 'citation';
  const citationAvg = byMetric[citationMetric];
  const citationAccuracy = citationAvg === null || citationAvg === undefined ? null : citationAvg;

  const latencies = rows
    .map((row) => Number(row.latencyMs))
    .filter((value) => Number.isFinite(value));
  const scores = rows
    .map((row) =>
      Number(row.score ?? (isObject(row.gradingResult) ? row.gradingResult.score : undefined)),
    )
    .filter((value) => Number.isFinite(value));
  const tokens = rows.reduce(
    (sum, row) => sum + (Number(isObject(row.tokenUsage) ? row.tokenUsage.total : 0) || 0),
    0,
  );
  const cost = rows.reduce((sum, row) => sum + (Number(row.cost) || 0), 0);
  const passedRuns = rows.filter((row) => row.success === true).length;
  const failedRuns = rows.length - passedRuns;
  const errorRuns = rows.filter(isErrorRow).length;
  const passKCount = cases.filter((item) => item.passK).length;

  const p0Cases = cases.filter((item) => item.severity === 'P0');
  const weightSum = cases.reduce((sum, item) => sum + weightOf(item.severity), 0);
  const weightedDone = cases.reduce(
    (sum, item) => sum + weightOf(item.severity) * (item.passK ? 1 : 0),
    0,
  );

  return {
    engineVersion:
      (isObject(result) && isObject(result.metadata)
        ? text(result.metadata.promptfooVersion)
        : '') ||
      text(root.version) ||
      null,
    timestamp: text(root.timestamp) || null,
    caseSetHash: hash(
      cases
        .map((item) => `${item.id}:${item.caseHash}`)
        .sort()
        .join(','),
    ),
    suite,
    summary: {
      cases: cases.length,
      runs: rows.length,
      passedRuns,
      failedRuns,
      errorRuns,
      errorRate: rows.length ? errorRuns / rows.length : 0,
      passRate: rows.length ? passedRuns / rows.length : 0,
      passKCount,
      passKRate: cases.length ? passKCount / cases.length : 0,
      weightedPassKRate: weightSum ? weightedDone / weightSum : 0,
      p0Cases: p0Cases.length,
      p0PassKCount: p0Cases.filter((item) => item.passK).length,
      p0PassKRate: p0Cases.length
        ? p0Cases.filter((item) => item.passK).length / p0Cases.length
        : null,
      flakyCases: cases.filter((item) => item.flaky).length,
      flakyRate: cases.length ? cases.filter((item) => item.flaky).length / cases.length : 0,
      avgScore: mean(scores),
      qualityScore,
      score: qualityScore === null ? null : round(qualityScore * 100),
      roundScores,
      factErrorRate,
      citationAccuracy,
      tokens,
      cost: round4(cost),
      latencyP50Ms: percentile(latencies, 0.5),
      latencyP95Ms: percentile(latencies, 0.95),
    },
    quality: {
      score: qualityScore,
      score100: qualityScore === null ? null : round(qualityScore * 100),
      weights,
      byMetric,
      casesScored: scoredCases.length,
    },
    cases,
    tags,
    severities,
  };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => text(v)).filter(Boolean) : [];
}

function pickScore(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 与基线快照逐条对比：回归 / 修好 / 新增 / 缺失 / 持平 */
export function compareAnalysis(
  current: AnalysisResult,
  baseline: unknown,
  options: { partial?: boolean } = {},
): RunComparison | null {
  if (!isObject(baseline) || !Array.isArray(baseline.cases)) return null;

  const partial = Boolean(options.partial);
  const baseMap = new Map<string, Json>();
  for (const item of baseline.cases.filter(isObject)) {
    const id = text(item.id);
    if (id) baseMap.set(id, item);
  }
  const currentMap = new Map(current.cases.map((item) => [item.id, item]));

  const counts: Record<BaselineDiffStatus, number> = {
    regressed: 0,
    fixed: 0,
    new: 0,
    missing: 0,
    samePass: 0,
    sameFail: 0,
  };
  const diffs: BaselineDiff[] = [];

  const toDiff = (
    id: string,
    cur: AnalysisCase | undefined,
    base: Json | undefined,
    status: BaselineDiffStatus,
  ): BaselineDiff => ({
    id,
    description: cur?.description ?? text(base?.description),
    tags: cur?.tags ?? stringList(base?.tags),
    severity: cur?.severity ?? text(base?.severity),
    status,
    baselinePassK: base ? Boolean(base.passK) : null,
    currentPassK: cur ? cur.passK : null,
    baselinePassRate: base && Number.isFinite(Number(base.passRate)) ? Number(base.passRate) : null,
    currentPassRate: cur ? cur.passRate : null,
    baselineRuns: base && Number.isFinite(Number(base.runs)) ? Number(base.runs) : 0,
    currentRuns: cur ? cur.runs : 0,
  });

  for (const cur of current.cases) {
    const base = baseMap.get(cur.id);
    let status: BaselineDiffStatus;
    if (!base) status = 'new';
    else if (base.passK === true && cur.passK === false) status = 'regressed';
    else if (base.passK === false && cur.passK === true) status = 'fixed';
    else status = cur.passK ? 'samePass' : 'sameFail';

    counts[status] += 1;
    if (status === 'regressed' || status === 'fixed' || status === 'new') {
      diffs.push(toDiff(cur.id, cur, base, status));
    }
  }

  if (!partial) {
    for (const [id, base] of baseMap) {
      if (currentMap.has(id)) continue;
      counts.missing += 1;
      diffs.push(toDiff(id, undefined, base, 'missing'));
    }
  }

  const order: Record<string, number> = { regressed: 0, fixed: 1, new: 2, missing: 3 };
  diffs.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.id.localeCompare(b.id));

  const baseSummary = isObject(baseline.summary) ? baseline.summary : {};
  const baseScore = pickScore(baseSummary.qualityScore) ?? pickScore(baseSummary.avgScore);
  const currentScore = current.summary.qualityScore ?? current.summary.avgScore;
  const qualityDelta =
    baseScore !== null && typeof currentScore === 'number' ? currentScore - baseScore : null;
  const baseHash = text(baseline.caseSetHash);

  return {
    caseSetChanged: partial ? false : Boolean(baseHash && baseHash !== current.caseSetHash),
    partial,
    qualityDelta,
    counts,
    diffs,
  };
}
