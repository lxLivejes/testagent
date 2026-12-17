import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Kysely } from 'kysely';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '@testagent/db';
import type { RunAnalysisSnapshot } from '@testagent/shared';
import { formatRunNumber } from '@testagent/shared';
import type { AgentConfig } from '@testagent/shared';
import { RunLogWriter } from './log-writer.js';
import { env } from './env.js';
import { buildPromptfooConfig, storeRunConfig } from './modules/runs/config.js';
import { analyzePromptfooResult } from './modules/runs/analysis.js';
import { executeP8Run } from './modules/runs/p8-executor.js';
import {
  collectExecutionErrors,
  summarizePromptfooResult,
  type ResultSummary,
} from './modules/runs/result.js';
import { buildRunCaseSnapshot, type RunRow } from './modules/runs/service.js';
import {
  getJudgePrompt,
  getQualityWeights,
  getScriptFields,
  getScriptStrategies,
} from './modules/settings/service.js';

type OutcomeRecord = { code: number | null; signal: string | null; error: Error | null };

/**
 * 整体评测超时（毫秒）：
 * - 每批预算 = 单次 Agent 响应超时 + judge 超时（judge 在 provider 调用内串行执行）；
 * - 批次数 = ceil(用例数 × repeat / 并发度)；
 * - 再加启动 / 登录缓冲，并以绝对上限收口，避免大用例集算出过大的预算。
 */
export function computeEvalTimeout(input: {
  perCaseTimeoutMs: number;
  caseCount: number;
  repeat: number;
  concurrency: number;
  judgeTimeoutMs?: number;
  bufferMs?: number;
  maxMs?: number;
}): number {
  // judge 超时与 providers/judge.js 保持一致（JUDGE_TIMEOUT_MS，默认 120s）
  const judgeTimeoutMs = input.judgeTimeoutMs ?? (Number(process.env.JUDGE_TIMEOUT_MS) || 120_000);
  const bufferMs = input.bufferMs ?? env.EVAL_TIMEOUT_BUFFER_MS;
  const maxMs = input.maxMs ?? env.EVAL_MAX_TIMEOUT_MS;
  const calls = Math.max(1, input.caseCount) * Math.max(1, input.repeat);
  const concurrency = Math.max(1, input.concurrency);
  const total =
    Math.ceil(calls / concurrency) * (input.perCaseTimeoutMs + judgeTimeoutMs) + bufferMs;
  return Math.min(total, maxMs);
}

class Runner {
  private db: Kysely<Database> | null = null;
  private logger: FastifyBaseLogger | null = null;
  private queue: string[] = [];
  /** 正在执行的运行；上限由 RUNNER_CONCURRENCY 控制，单运行内用例并行度另见 EVAL_CASES_CONCURRENCY */
  private active = new Set<string>();
  private stopped = false;

  start(db: Kysely<Database>, logger?: FastifyBaseLogger): void {
    this.db = db;
    this.logger = logger ?? null;
    this.stopped = false;
    void this.pump();
  }

  stop(): void {
    this.stopped = true;
  }

  submit(id: string): void {
    // 同一运行只排一次；重复提交（如前端重试）不应占用两个并发槽
    if (this.queue.includes(id) || this.active.has(id)) return;
    this.queue.push(id);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.stopped || !this.db) return;
    // 填满并发槽：每个运行独立执行，单个运行失败不影响其他运行
    while (!this.stopped && this.active.size < env.RUNNER_CONCURRENCY) {
      const id = this.queue.shift();
      if (!id) return;
      if (this.active.has(id)) continue;

      this.active.add(id);
      void this.execute(id)
        .catch((err) => {
          // execute 内部已落库失败状态；这里兜底避免槽位泄漏与队列停摆
          this.logger?.error({ err, runId: id }, '[runner] 运行执行崩溃');
        })
        .finally(() => {
          this.active.delete(id);
          if (!this.stopped) void this.pump();
        });
    }
  }

  private async execute(id: string): Promise<void> {
    const db = this.db!;
    const run = await db.selectFrom('runs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!run || run.status !== 'queued') return;

    const writer = new RunLogWriter(db, id, this.logger ?? undefined);
    try {
      await db
        .updateTable('runs')
        .set({ status: 'running', started_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'queued')
        .execute();
      writer.append(
        `[${new Date().toISOString()}] 运行 ${formatRunNumber(run.seq)} (${run.type}) started\n`,
      );

      const executor = run.executor ?? (run.type === 'demo' ? 'demo' : 'promptfoo');
      if (executor === 'demo') {
        // Demo 执行器保留：链路排障与回滚用，不代表真实评测
        await this.runDemo(id, writer);
      } else if (executor === 'p8') {
        await this.runP8(id, run, writer);
      } else {
        // 对话评测的 runs.type 就是 case_set.id；具体 kind 校验在配置生成阶段完成
        await this.runPromptfoo(id, run, run.type, writer);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      writer.append(`error: ${message}\n`);
      await db
        .updateTable('runs')
        .set({
          status: 'failed',
          finished_at: new Date(),
          updated_at: new Date(),
          error: message,
        })
        .where('id', '=', id)
        .where('status', '=', 'running')
        .execute();
    } finally {
      await writer.close();
    }
  }

  private async runDemo(id: string, writer: RunLogWriter): Promise<void> {
    const db = this.db!;
    const finishedAt = new Date();
    const summary = { total: 1, passed: 1, score: 100 };
    const result = {
      kind: 'demo',
      runId: id,
      generatedAt: finishedAt.toISOString(),
      results: [{ caseId: 'demo-1', score: 100, note: '占位结果，接入 Promptfoo 后替换' }],
    };

    const succeeded = await db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('runs')
        .set({
          status: 'succeeded',
          finished_at: finishedAt,
          updated_at: finishedAt,
          summary,
        })
        .where('id', '=', id)
        .where('status', '=', 'running')
        .returning('id')
        .executeTakeFirst();
      if (!updated) return false;

      await trx
        .insertInto('run_results')
        .values({ run_id: id, result, created_at: finishedAt })
        .onConflict((oc) => oc.column('run_id').doUpdateSet({ result, created_at: finishedAt }))
        .execute();
      return true;
    });

    if (succeeded) writer.append(`demo: 完成，score=${summary.score}\n`);
  }

  private async runPromptfoo(
    id: string,
    run: RunRow,
    suite: string,
    writer: RunLogWriter,
  ): Promise<void> {
    const db = this.db!;
    // Agent 配置含密钥，只用于构建子进程环境；不写日志、不落配置
    const agent = await db
      .selectFrom('agents')
      .selectAll()
      .where('id', '=', run.agent_id)
      .executeTakeFirst();
    if (!agent) throw new Error(`Agent 不存在：${run.agent_id}`);
    const agentConfig = (agent.config ?? {}) as AgentConfig | undefined;
    // 提示词属运行配置，经子进程环境注入，不写 YAML / 日志
    const judgePrompt = await getJudgePrompt(db);
    // 话术字段配置同样在运行开始时读取并注入，改配置只影响之后启动的运行
    const scriptFields = await getScriptFields(db);
    // 客户标签策略配置与话术字段同口径：运行开始时快照，按用例标签在 provider 内匹配
    const scriptStrategies = await getScriptStrategies(db);
    // 权重在运行开始时读取并随 analysis 快照落库，改配置不影响历史运行
    const qualityWeights = await getQualityWeights(db);

    const { text, providerLabel, selectedCaseIds, suiteCaseCount, timeoutMs } =
      await buildPromptfooConfig(db, {
        suite,
        caseIds: Array.isArray(run.case_ids) ? (run.case_ids as string[]) : undefined,
        agentConfig,
      });
    storeRunConfig(db, id, text);

    const repeat = Math.max(1, run.repeat);
    const concurrency = env.EVAL_CASES_CONCURRENCY;
    const totalTimeoutMs = computeEvalTimeout({
      perCaseTimeoutMs: timeoutMs,
      caseCount: selectedCaseIds.length,
      repeat,
      concurrency,
    });

    const configPath = path.join(os.tmpdir(), `promptfoo-${id}.yaml`);
    const resultPath = path.join(os.tmpdir(), `promptfoo-${id}-result.json`);
    try {
      await fs.writeFile(configPath, text, 'utf8');
      writer.append(
        `promptfoo: 配置已生成（provider=${providerLabel}, cases=${selectedCaseIds.length}, repeat=${repeat}, concurrency=${concurrency}, timeoutMs=${timeoutMs}, totalTimeoutMs=${totalTimeoutMs}）\n`,
      );

      const bin = process.env.PROMPTFOO_BIN ?? 'promptfoo';
      const explicitBaseArgs = process.env.PROMPTFOO_BASE_ARGS;
      const baseArgs =
        explicitBaseArgs !== undefined
          ? explicitBaseArgs
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : bin === 'npx'
            ? ['--yes', 'promptfoo@latest']
            : [];

      const args = [
        ...baseArgs,
        'eval',
        '-c',
        configPath,
        '--output',
        resultPath,
        '--no-progress-bar',
        '--max-concurrency',
        String(concurrency),
      ];
      if (repeat > 1) args.push('--repeat', String(repeat));

      const child = spawn(bin, args, {
        cwd: process.cwd(),
        env: {
          ...process.env,
          FORCE_COLOR: '0',
          NO_COLOR: '1',
          PROMPTFOO_DISABLE_TELEMETRY: '1',
          EVAL_AGENT_CONFIG: JSON.stringify(agentConfig),
          EVAL_JUDGE_PROMPT: judgePrompt,
          EVAL_SCRIPT_FIELDS: JSON.stringify(scriptFields),
          EVAL_SCRIPT_STRATEGIES: JSON.stringify(scriptStrategies),
        },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      // 监听要在任何 await 之前挂上：子进程可能很快退出，错过 close 会永远卡在 running
      let outcome: OutcomeRecord = { code: null, signal: null, error: null };
      let settled = false;
      let cancelWatch: ReturnType<typeof setInterval> | null = null;
      const stopCancelWatch = (): void => {
        if (cancelWatch) {
          clearInterval(cancelWatch);
          cancelWatch = null;
        }
      };
      const settleOutcome = (record: OutcomeRecord): void => {
        if (settled) return;
        settled = true;
        stopCancelWatch();
        outcome = record;
      };
      child.on('error', (err) => {
        if (settled) return;
        settleOutcome({ code: null, signal: null, error: err });
      });
      child.on('close', (code, signal) => {
        if (settled) return;
        settleOutcome({ code, signal, error: null });
      });

      // 运行期间每 2 秒轮询取消状态：用户取消要尽快杀掉子进程组，又不过度占用 DB 连接
      cancelWatch = setInterval(() => {
        if (settled) {
          stopCancelWatch();
          return;
        }
        db.selectFrom('runs')
          .select('status')
          .where('id', '=', id)
          .executeTakeFirst()
          .then((cur) => {
            if (cur?.status === 'cancelled') {
              stopCancelWatch();
              killProcessGroup(child, 5000);
            }
          })
          .catch(() => {});
      }, 2000);
      cancelWatch.unref?.();

      const cancelled = false;
      let timedOut = false;
      const cancelTimer = setTimeout(() => {
        // 评测超时按超时失败处理，不置 cancelled（用户取消才是 cancelled 语义）
        timedOut = true;
        killProcessGroup(child, 5000);
      }, totalTimeoutMs);
      cancelTimer.unref?.();

      child.stdout.on('data', (chunk) => writer.append(chunk.toString()));
      child.stderr.on('data', (chunk) => writer.append(chunk.toString()));

      // 子进程结束后以数据库状态为准：用户可能在执行中取消运行
      const currentStatus = await db
        .selectFrom('runs')
        .select('status')
        .where('id', '=', id)
        .executeTakeFirst();
      const userCancelled = currentStatus?.status === 'cancelled';
      // 等待子进程以 error / close 结束，避免错误事件（如 spawn 失败）早于状态判定丢失
      await new Promise<void>((resolve) => {
        child.once('error', () => resolve());
        child.once('close', () => resolve());
      });

      const outcomeCode = outcome.code;
      const outcomeError = outcome.error;
      const outcomeSignal = outcome.signal;

      const succeeded = true;
      // 先解析结果文件再按退出码归类：Promptfoo 有用例失败时以 100 退出（可用
      // PROMPTFOO_FAILED_TEST_EXIT_CODE 改），结果 JSON 仍完整；不能把 100 当引擎崩溃，
      // 否则汇总/分析全部丢失，页面只剩一句无信息量的退出码。
      const json = await safeReadJson(resultPath);
      const payload: unknown | null = outcomeError ? null : json;
      const hasResult = payload !== null;
      const summary: ResultSummary = summarizePromptfooResult(payload);
      const assertFailCount = summary.failed ?? 0;
      // Provider 调用失败（如目标 Agent 额度用尽、不可达）会以 errors 计数，用例根本
      // 没产出可评分输出；与断言失败混在一起会误导排障方向，所以分开口径统计。
      // 错误原文一并带出，避免页面只剩「执行错误 1 条」看不出原因。
      const errorCount = summary.errors ?? 0;
      const executionErrors = collectExecutionErrors(payload);
      const errorDetail = formatErrorDetail(executionErrors);
      const failedCount = assertFailCount + errorCount;
      // Promptfoo 正常完成的退出码：0（全部通过）或失败用例码（默认 100，可用
      // PROMPTFOO_FAILED_TEST_EXIT_CODE 覆盖）；其他非零码仍按引擎错误处理
      const failedTestExitCode = Number(process.env.PROMPTFOO_FAILED_TEST_EXIT_CODE ?? 100);
      const completed = hasResult && (outcomeCode === 0 || outcomeCode === failedTestExitCode);

      let status = 'succeeded' as RunRow['status'];
      let errorMessage: string | null = null;
      if (userCancelled || cancelled) {
        status = 'cancelled';
        errorMessage = '已取消';
      } else if (timedOut) {
        status = 'failed';
        errorMessage = `评测超时（totalTimeoutMs=${totalTimeoutMs}, cases=${selectedCaseIds.length}, repeat=${repeat}, concurrency=${concurrency}）`;
      } else if (outcomeError) {
        status = 'failed';
        errorMessage = outcomeError.message;
      } else if (completed) {
        // 结果 JSON 已产出即视为执行完成；用例失败/执行错误只体现在 summary 和说明里，
        // failed 保留给超时、引擎崩溃等平台侧故障，避免把评测结论误读成平台故障
        status = 'succeeded';
        if (failedCount > 0) {
          const parts: string[] = [];
          if (assertFailCount > 0) parts.push(`断言失败 ${assertFailCount} 条`);
          if (errorCount > 0) {
            parts.push(`执行错误 ${errorCount} 条${errorDetail ? `：${errorDetail}` : ''}`);
          }
          errorMessage = parts.join(' / ');
        }
      } else if (outcomeCode !== 0) {
        // 结果缺失或退出码异常：按引擎错误处理，保留原始退出码便于排障
        status = 'failed';
        errorMessage = `Promptfoo 退出码 ${outcomeCode ?? '未知'}（${outcomeSignal}）`;
      }

      // 分析摘要落库，趋势图与列表直接读取，不重算 result.json
      const analysis = payload ? analyzePromptfooResult(payload, suite, qualityWeights) : null;
      const analysisSummary: RunAnalysisSnapshot | null = analysis
        ? {
            suite,
            score: analysis.summary.score,
            passRate: analysis.summary.passRate,
            passKRate: analysis.summary.passKRate,
            passKCount: analysis.summary.passKCount,
            cases: analysis.summary.cases,
            runs: analysis.summary.runs,
            flakyCases: analysis.summary.flakyCases,
            errorRate: analysis.summary.errorRate,
            weightedPassKRate: analysis.summary.weightedPassKRate,
            engineVersion: analysis.engineVersion,
            caseSetHash: analysis.caseSetHash,
            partial: selectedCaseIds.length < suiteCaseCount,
            // 逐用例摘要用于用例维度趋势；字段保持紧凑，避免趋势查询解析大 JSON
            caseStats: analysis.cases.map((item) => ({
              id: item.id,
              description: item.description,
              severity: item.severity,
              score: item.score,
              passRate: item.passRate,
              passK: item.passK,
              flaky: item.flaky,
              runs: item.runs,
              // 逐轮分数，供趋势图一轮一点；老运行没有该字段
              attemptScores: item.attempts.map((attempt) => attempt.score),
            })),
            roundScores: analysis.summary.roundScores,
            // 运行时权重快照：详情页 / 基线回放按此重算，历史运行不随配置变化
            weights: analysis.quality.weights,
          }
        : null;

      // 错误原文写入运行日志，详情页可直接看到根因（如上游模型 429 额度提示）
      if (errorCount > 0 && errorDetail) {
        writer.append(`promptfoo: 执行错误 ${errorCount} 条：${errorDetail}\n`);
      }

      // 与 case_ids 同批写快照，列表按名称 / 标签筛选时不依赖实时 join
      const snapshot = await buildRunCaseSnapshot(db, suite, selectedCaseIds);
      await db.transaction().execute(async (trx) => {
        const updated = await trx
          .updateTable('runs')
          .set({
            status,
            finished_at: new Date(),
            updated_at: new Date(),
            exit_code: outcomeCode,
            engine: 'promptfoo',
            case_ids: JSON.stringify(selectedCaseIds),
            case_names: JSON.stringify(snapshot.caseNames),
            case_tags: JSON.stringify(snapshot.caseTags),
            error: errorMessage,
            analysis: analysisSummary,
            summary: {
              total: summary.total,
              passed: summary.passed,
              failed: summary.failed,
              errors: summary.errors,
              passRate: summary.passRate,
              score: null,
            },
          })
          .where('id', '=', id)
          .where('status', '=', 'running')
          .returning('id')
          .executeTakeFirst();
        if (!updated) return false;

        const finalResult = payload ?? {
          kind: 'promptfoo',
          runId: id,
          generatedAt: new Date().toISOString(),
          summary,
        };
        await trx
          .insertInto('run_results')
          .values({ run_id: id, result: finalResult, created_at: new Date() })
          .onConflict((oc) =>
            oc.column('run_id').doUpdateSet({ result: finalResult, created_at: new Date() }),
          )
          .execute();
        return true;
      });

      if (succeeded) {
        writer.append(`promptfoo: 完成，status=${status}, code=${outcome.code}\n`);
      }
    } finally {
      await fs.rm(configPath, { force: true }).catch(() => {});
    }
  }

  /** P8 接口测试：逐条调 PI 批量接口，结果按 Promptfoo 同构结构落库供趋势复用 */
  private async runP8(id: string, run: RunRow, writer: RunLogWriter): Promise<void> {
    const db = this.db!;
    if (!run.agent_id) throw new Error('P8 评测集必须选择 Agent');
    const agent = await db
      .selectFrom('agents')
      .selectAll()
      .where('id', '=', run.agent_id)
      .executeTakeFirst();
    if (!agent) throw new Error(`Agent 不存在：${run.agent_id}`);

    const agentConfig = (agent.config ?? {}) as AgentConfig;
    if ((agentConfig.kind ?? 'chat') !== 'p8') {
      throw new Error('P8 评测集只能使用 P8 类型的 Agent');
    }

    const outcome = await executeP8Run({
      db,
      run,
      agentConfig,
      writer,
      isCancelled: () => this.isCancelled(id),
    });

    // 用户取消时 cancelRun 已经把状态写成 cancelled；这里不再覆盖，也不落结果
    if (outcome.status === 'cancelled') {
      writer.append('p8: 已取消\n');
      return;
    }

    const now = new Date();
    // 与 case_ids 同批写快照，列表按名称 / 标签筛选时不依赖实时 join
    const snapshot = await buildRunCaseSnapshot(db, run.type, outcome.selectedCaseIds);
    const written = await db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('runs')
        .set({
          status: outcome.status,
          finished_at: now,
          updated_at: now,
          engine: 'p8-exec',
          case_ids: JSON.stringify(outcome.selectedCaseIds),
          case_names: JSON.stringify(snapshot.caseNames),
          case_tags: JSON.stringify(snapshot.caseTags),
          error: outcome.error,
          analysis: outcome.analysis,
          summary: outcome.summary,
        })
        .where('id', '=', id)
        .where('status', '=', 'running')
        .returning('id')
        .executeTakeFirst();
      if (!updated) return false;

      await trx
        .insertInto('run_results')
        .values({ run_id: id, result: outcome.payload, created_at: now })
        .onConflict((oc) =>
          oc.column('run_id').doUpdateSet({ result: outcome.payload, created_at: now }),
        )
        .execute();
      return true;
    });

    if (written) {
      writer.append(`p8: 完成，status=${outcome.status}\n`);
    }
  }

  private async isCancelled(id: string): Promise<boolean> {
    const row = await this.db!.selectFrom('runs')
      .select('status')
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.status === 'cancelled';
  }
}

/** 进程组终止：先 SIGTERM，5 秒后 SIGKILL，确保取消不残留孤儿进程 */
function killProcessGroup(child: ReturnType<typeof spawn>, timeoutMs: number): void {
  const pid = child?.pid;
  if (!pid) return;
  const kill = (signal: string): void => {
    try {
      process.kill(-pid, signal as 'SIGTERM' | 'SIGKILL');
    } catch {
      try {
        child.kill(signal as 'SIGTERM' | 'SIGKILL');
      } catch {
        // 已退出
      }
    }
  };
  kill('SIGTERM');
  const timer = setTimeout(() => kill('SIGKILL'), timeoutMs);
  timer.unref?.();
}

/** 错误详情截断：最多取前 3 条，避免长堆栈撑爆列表与日志 */
function formatErrorDetail(messages: string[]): string {
  const detail = messages
    .slice(0, 3)
    .map((message) => message.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('；');
  return detail.length > 400 ? `${detail.slice(0, 400)}…` : detail;
}

async function safeReadJson(filePath: string): Promise<unknown | null> {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const runner = new Runner();

export async function recoverInterrupted(db: Kysely<Database>): Promise<void> {
  await db
    .updateTable('runs')
    .set({
      status: 'interrupted',
      finished_at: new Date(),
      updated_at: new Date(),
      error: '评测服务重启，运行被中断',
    })
    .where('status', 'in', ['queued', 'running'])
    .execute();
}
