/**
 * P8 接口测试执行器。
 *
 * 每条用例调用一次 PI 的批量接口（只传 1 条 case），拿到 PI 的四态判定后，
 * 再组装成与 Promptfoo 同构的 analysis 行，复用现有趋势 / 运行详情 / 人工判定。
 *
 * 话术轮询（param-query）在 P3 接入；本文件先保留 script 字段，分析行的 output 暂为空。
 */

import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type {
  AgentConfig,
  P8CaseRecord,
  P8ScriptChecks,
  RunAnalysisSnapshot,
} from '@testagent/shared';
import { P8CaseRecordSchema } from '@testagent/shared';
import {
  getPiClient,
  PiError,
  type P8ExecBatchResult,
  type P8ExecCaseResult,
} from '../../integrations/pi/client.js';
import type { RunLogWriter } from '../../log-writer.js';
import { parseScriptQuery } from '../script-query/parser.js';
import { pollScript } from '../script-query/service.js';
import { getScriptQuerySql } from '../settings/service.js';
import { analyzePromptfooResult } from './analysis.js';
import type { RunRow } from './service.js';

export type P8CaseStatus = 'PASSED' | 'FAILED' | 'SKIP' | 'ERROR' | 'NOT_RUN';

export interface P8CaseResult {
  caseId: string;
  description: string;
  txCode: string;
  custId: string;
  status: P8CaseStatus;
  success: boolean;
  error?: string;
  durationMs: number;
  sendDurationMs?: number;
  db?: unknown;
  assertions?: unknown[];
  report?: unknown;
  raw?: P8ExecCaseResult;
  /** P3 接入 param-query 后填充 */
  script?: string;
  scriptMeta?: unknown;
  /** 本地话术检查结果：仅展示，不改变 PI 四态 / 通过率 / 分析维度 */
  scriptChecks?: P8ScriptChecks;
}

export interface P8RunOutcome {
  selectedCaseIds: string[];
  results: P8CaseResult[];
  payload: unknown;
  analysis: RunAnalysisSnapshot | null;
  summary: {
    total: number;
    passed: number;
    failed: number;
    errors: number;
    skipped: number;
    passRate: number | null;
    score: null;
  };
  status: 'succeeded' | 'failed' | 'cancelled';
  error: string | null;
}

interface ExecuteP8Args {
  db: Kysely<Database>;
  run: RunRow;
  agentConfig: AgentConfig | undefined;
  writer: RunLogWriter;
  isCancelled: () => Promise<boolean>;
}

function validateCase(row: { id: string; record: unknown }): P8CaseRecord {
  const record = (row.record ?? {}) as Record<string, unknown>;
  const parsed = P8CaseRecordSchema.safeParse({ ...record, id: row.id });
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'record'}: ${issue.message}`)
      .join('; ');
    throw new Error(`用例 ${row.id} 配置不合法：${detail}`);
  }
  return parsed.data;
}

function templateOf(record: P8CaseRecord): {
  messageTemplate: string;
  vars: Record<string, string>;
} {
  if (record.message) {
    return { messageTemplate: '{{body}}', vars: { ...record.vars, body: record.message } };
  }
  return { messageTemplate: record.messageTemplate ?? '', vars: record.vars };
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, '');
}

/** 关键事实命中口径与 runs/config.ts 的 factsAsserter 保持一致（忽略空白，数字做前后缀容错） */
function hasFact(text: string, fact: string): boolean {
  const normalizedFact = normalizeText(fact);
  if (!normalizedFact) return true;
  const normalizedText = normalizeText(text);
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
    if ((!prefix || before.includes(prefix)) && (!suffix || after.includes(suffix))) {
      return true;
    }
    index = normalizedText.indexOf(num, index + 1);
  }
  return false;
}

/**
 * 本地话术检查：包含 / 禁止 / 关键事实。
 * 只随运行明细落库用于结果页展示，不参与 PI 四态、通过率与分析评分；
 * 工具调用在 P8 链路没有元数据，字段仅保存配置，不在此判定。
 */
export function checkScript(record: P8CaseRecord, script: string): P8ScriptChecks {
  const contains = record.expected_script_contains;
  const missedContains = contains.filter((item) => !script.includes(item));
  const forbidden = record.forbidden;
  const hitForbidden = forbidden.filter((item) => script.includes(item));

  const factGroups = record.expected_facts.map((fact) => (Array.isArray(fact) ? fact : [fact]));
  const factLabels = factGroups.map((group) => group.join(' / '));
  const missedFacts: string[] = [];
  factGroups.forEach((group, index) => {
    if (!group.some((item) => hasFact(script, item))) missedFacts.push(factLabels[index]!);
  });

  const configured = contains.length > 0 || forbidden.length > 0 || factGroups.length > 0;
  const containsPass = missedContains.length === 0;
  const forbiddenPass = hitForbidden.length === 0;
  const factsPass = missedFacts.length === 0;
  return {
    configured,
    pass: containsPass && forbiddenPass && factsPass,
    contains: { expected: [...contains], failed: missedContains, pass: containsPass },
    forbidden: { expected: [...forbidden], failed: hitForbidden, pass: forbiddenPass },
    facts: { expected: factLabels, failed: missedFacts, pass: factsPass },
  };
}

function analysisRow(
  record: P8CaseRecord,
  result: P8CaseResult,
  caseSetId: string,
): Record<string, unknown> | null {
  // SKIP 是未判定：不进分析，也不进通过率分母
  if (result.status === 'SKIP') return null;

  const passed = result.status === 'PASSED';
  const isError = result.status === 'ERROR';
  const expectedScript = record.expectedScript?.trim() ?? '';
  const metadata = {
    id: record.id,
    tags: record.tags?.length ? record.tags : [caseSetId],
    severity: record.severity,
    suite: caseSetId,
  };

  return {
    testCase: {
      description: record.name || record.id,
      metadata,
      vars: {
        expected_script: expectedScript,
        cust_id: record.custId,
        tx_code: record.txCode,
      },
    },
    vars: {
      expected_script: expectedScript,
      cust_id: record.custId,
      tx_code: record.txCode,
    },
    success: passed,
    score: passed ? 1 : 0,
    latencyMs: result.sendDurationMs ?? result.durationMs,
    response: {
      output: result.script ?? '',
      latencyMs: result.sendDurationMs ?? result.durationMs,
      metadata: {
        p8: {
          caseId: result.caseId,
          status: result.status,
          txCode: result.txCode,
          custId: result.custId,
          db: result.db,
          assertions: result.assertions,
          report: result.report,
        },
        ...(isError && result.error ? { errors: [result.error] } : {}),
      },
      ...(isError && result.error ? { error: result.error } : {}),
    },
    // 有 gradingResult 的失败是业务断言失败，不是执行错误；ERROR 不写，交给 isExecutionErrorRow 归类
    ...(isError
      ? { error: result.error ?? 'PI 执行错误' }
      : {
          gradingResult: {
            pass: passed,
            score: passed ? 1 : 0,
            reason: result.error ?? '',
            componentResults: [],
          },
        }),
  };
}

function snapshotOf(
  analysis: ReturnType<typeof analyzePromptfooResult>,
  caseSetId: string,
  partial: boolean,
): RunAnalysisSnapshot {
  return {
    suite: caseSetId,
    score: analysis.summary.score,
    passRate: analysis.summary.passRate,
    passKRate: analysis.summary.passKRate,
    passKCount: analysis.summary.passKCount,
    cases: analysis.summary.cases,
    runs: analysis.summary.runs,
    flakyCases: analysis.summary.flakyCases,
    errorRate: analysis.summary.errorRate,
    weightedPassKRate: analysis.summary.weightedPassKRate,
    engineVersion: 'p8-exec',
    caseSetHash: analysis.caseSetHash,
    partial,
    caseStats: analysis.cases.map((item) => ({
      id: item.id,
      description: item.description,
      severity: item.severity,
      score: item.score,
      passRate: item.passRate,
      passK: item.passK,
      flaky: item.flaky,
      runs: item.runs,
      attemptScores: item.attempts.map((attempt) => attempt.score),
    })),
    roundScores: analysis.summary.roundScores,
  };
}

export async function executeP8Run(args: ExecuteP8Args): Promise<P8RunOutcome> {
  const { db, run, agentConfig, writer } = args;
  const envCode = agentConfig?.p8?.envCode?.trim();
  if (!envCode) throw new Error('P8 Agent 未配置执行环境');
  // 话术环境未配置时回退到执行环境；两者可以是不同环境的不同库
  const scriptEnvCode = agentConfig?.p8?.scriptEnvCode?.trim() || envCode;

  const client = getPiClient();
  if (!client) throw new Error('PI 未配置：请设置 PI_API_BASE_URL');

  // 话术查询 SQL 是运行输入的一部分；没配 / 语法不对在动数据库之前就报出来
  const scriptSql = await getScriptQuerySql(db);
  if (!scriptSql) {
    throw new Error('P8 话术查询 SQL 未配置，请在「配置 → 话术查询」中设置');
  }
  parseScriptQuery(scriptSql);
  const intervalMs = agentConfig?.p8?.verify?.intervalMs ?? 10_000;
  const timeoutMs = agentConfig?.p8?.verify?.timeoutMs ?? 600_000;
  writer.append(`[p8] 执行环境=${envCode}，话术环境=${scriptEnvCode}\n`);

  const allRows = await db.selectFrom('cases').selectAll().where('suite', '=', run.type).execute();
  const allIds = allRows.map((row) => row.id);
  const selectedIds =
    Array.isArray(run.case_ids) && run.case_ids.length > 0 ? (run.case_ids as string[]) : allIds;
  const missing = selectedIds.filter((id) => !allIds.includes(id));
  if (missing.length) throw new Error(`用例不存在：${missing.join(', ')}`);

  const selected = allRows
    .filter((row) => selectedIds.includes(row.id))
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  if (selected.length === 0) throw new Error('评测集下没有可执行的用例');

  const cases = selected.map((row) => validateCase(row));
  const repeats = Math.max(1, run.repeat || 1);
  const results: P8CaseResult[] = [];
  const analysisRows: Record<string, unknown>[] = [];
  let fatalError: string | null = null;
  let cancelled = false;

  const pushNotRun = (record: P8CaseRecord, reason: string): void => {
    results.push({
      caseId: record.id,
      description: record.name || record.id,
      txCode: record.txCode,
      custId: record.custId,
      status: 'NOT_RUN',
      success: false,
      error: reason,
      durationMs: 0,
    });
  };

  outer: for (const record of cases) {
    for (let round = 0; round < repeats; round += 1) {
      if (await args.isCancelled()) {
        cancelled = true;
        pushNotRun(record, '已取消');
        break outer;
      }

      const startedAt = Date.now();
      const { messageTemplate, vars } = templateOf(record);
      let response: P8ExecBatchResult | null = null;
      let raw: P8ExecCaseResult | undefined;
      let errorText: string | undefined;

      try {
        response = await client.p8ExecBatch({
          env_code: envCode,
          ...(run.operator ? { operator: run.operator } : {}),
          tx_code: record.txCode,
          report_name: `${record.id}${record.name ? ` ${record.name}` : ''}`,
          expected_total: 1,
          message_template: messageTemplate,
          stop_on_error: false,
          cases: [
            {
              case_no: record.id,
              ...(record.name ? { name: record.name } : {}),
              ...(record.coveragePoint ? { coverage_point: record.coveragePoint } : {}),
              vars,
              sqls: record.sqls,
              assertions: record.assertions,
            },
          ],
        });

        raw = response.results[0];
        if (!raw) errorText = 'PI 未返回该用例结果';
      } catch (err) {
        errorText =
          err instanceof PiError ? err.message : err instanceof Error ? err.message : String(err);
        fatalError = errorText;
      }

      const piStatus = raw?.status;
      const status: P8CaseStatus = piStatus ?? (raw?.success ? 'PASSED' : 'ERROR');
      const resultError = errorText ?? raw?.error ?? raw?.send_error;
      const success = status === 'PASSED';

      const result: P8CaseResult = {
        caseId: record.id,
        description: record.name || record.id,
        txCode: record.txCode,
        custId: record.custId,
        status,
        success,
        ...(resultError ? { error: resultError } : {}),
        durationMs: Date.now() - startedAt,
        ...(raw?.send_duration_ms !== undefined ? { sendDurationMs: raw.send_duration_ms } : {}),
        ...(raw?.db !== undefined ? { db: raw.db } : {}),
        ...(raw?.assertions !== undefined ? { assertions: raw.assertions } : {}),
        ...(response?.report !== undefined ? { report: response.report } : {}),
        ...(raw ? { raw } : {}),
      };
      // 交易已发出才轮询话术；埋数 / 发送失败（ERROR）不会产生新话术
      if (result.status !== 'ERROR' && !fatalError) {
        const polled = await pollScript({
          sql: scriptSql,
          custId: record.custId,
          envCode: scriptEnvCode,
          ...(run.operator ? { operator: run.operator } : {}),
          intervalMs,
          timeoutMs,
          isCancelled: args.isCancelled,
          log: (message) => writer.append(message),
        });
        result.scriptMeta = {
          state: polled.state,
          attempts: polled.attempts,
          elapsedMs: polled.elapsedMs,
          ...(polled.row ? { row: polled.row } : {}),
          ...(polled.error ? { error: polled.error } : {}),
        };

        if (polled.state === 'ready') {
          result.script = polled.script;
          // 只算展示用的本地检查，不碰 status / success / analysis
          result.scriptChecks = checkScript(record, polled.script);
        } else if (polled.state === 'cancelled') {
          cancelled = true;
        } else {
          // 用户口径：10 分钟取不到话术、或查询连续失败，用例记 ERROR
          result.status = 'ERROR';
          result.success = false;
          result.error =
            polled.state === 'timeout'
              ? `话术轮询超时（${Math.round(timeoutMs / 60_000)} 分钟未取到）`
              : `话术轮询失败：${polled.error ?? '未知错误'}`;
        }
      }

      results.push(result);

      const row = analysisRow(record, result, run.type);
      if (row) analysisRows.push(row);

      writer.append(
        `[p8] ${record.id}${repeats > 1 ? ` 第 ${round + 1}/${repeats} 次` : ''} ${result.status}` +
          `${raw?.send_duration_ms !== undefined ? ` ${raw.send_duration_ms}ms` : ''}` +
          `${result.error ? `：${result.error}` : ''}\n`,
      );

      if (cancelled) {
        writer.append(`[p8] ${record.id} 话术轮询时用户取消，停止后续用例\n`);
        for (const rest of cases.slice(cases.indexOf(record) + 1)) {
          pushNotRun(rest, '已取消');
        }
        break outer;
      }

      if (fatalError) {
        // PI 不可达 / 参数校验失败：后续用例不再尝试，但保留占位，避免结果看起来像跑全了
        for (const rest of cases.slice(cases.indexOf(record) + 1)) {
          pushNotRun(rest, '前序用例调用 PI 失败，未执行');
        }
        break outer;
      }
    }
  }

  const passed = results.filter((item) => item.status === 'PASSED').length;
  const failed = results.filter((item) => item.status === 'FAILED').length;
  const errors = results.filter((item) => item.status === 'ERROR').length;
  const skipped = results.filter((item) => item.status === 'SKIP').length;
  const denominator = passed + failed + errors;
  const summary = {
    total: results.length,
    passed,
    failed,
    errors,
    skipped,
    passRate: denominator ? passed / denominator : null,
    score: null as null,
  };

  const analysisSource = { results: analysisRows };
  const analysisResult = analyzePromptfooResult(analysisSource, run.type);
  const analysis = snapshotOf(analysisResult, run.type, selectedIds.length < allIds.length);

  const status: P8RunOutcome['status'] = cancelled
    ? 'cancelled'
    : fatalError
      ? 'failed'
      : 'succeeded';
  const notes: string[] = [];
  if (failed > 0) notes.push(`断言失败 ${failed} 条`);
  if (errors > 0) notes.push(`执行错误 ${errors} 条`);
  if (skipped > 0) notes.push(`未判定 ${skipped} 条`);
  const error =
    status === 'cancelled' ? '已取消' : (fatalError ?? (notes.length ? notes.join(' / ') : null));

  const payload = {
    kind: 'p8',
    runId: run.id,
    generatedAt: new Date().toISOString(),
    envCode,
    scriptEnvCode,
    operator: run.operator ?? null,
    caseSetId: run.type,
    results,
    analysis: analysisSource,
    summary,
  };

  return {
    selectedCaseIds: selectedIds,
    results,
    payload,
    analysis,
    summary,
    status,
    error,
  };
}
