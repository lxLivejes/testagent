/**
 * 话术轮询：交易完成后业务系统异步写库，按配置的 SQL 反复查环境被测库，
 * 直到取到非空话术 / 超时 / 用户取消。
 *
 * 每次查询都是一次 PI /api/param-query（免鉴权，只读）。连续 3 次查询失败直接收口，
 * 不空等满 10 分钟。
 */

import { PiError, getPiClient } from '../../integrations/pi/client.js';
import { buildParamQuery, parseScriptQuery } from './parser.js';

export type ScriptPollState = 'ready' | 'timeout' | 'cancelled' | 'error';

export interface ScriptPollOutcome {
  state: ScriptPollState;
  script: string;
  attempts: number;
  elapsedMs: number;
  row?: Record<string, unknown>;
  rows?: Record<string, unknown>[];
  error?: string;
}

export interface ScriptPollOptions {
  sql: string;
  custId: string;
  envCode: string;
  operator?: string;
  intervalMs: number;
  timeoutMs: number;
  isCancelled: () => Promise<boolean>;
  log?: (message: string) => void;
}

const MAX_CONSECUTIVE_ERRORS = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function errorText(error: unknown): string {
  if (error instanceof PiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function pollScript(options: ScriptPollOptions): Promise<ScriptPollOutcome> {
  const parsed = parseScriptQuery(options.sql);
  const client = getPiClient();
  if (!client) {
    return {
      state: 'error',
      script: '',
      attempts: 0,
      elapsedMs: 0,
      error: 'PI 未配置：请设置 PI_API_BASE_URL',
    };
  }

  const startedAt = Date.now();
  const intervalMs = Math.max(500, options.intervalMs);
  const timeoutMs = Math.max(1000, options.timeoutMs);
  let attempts = 0;
  let consecutiveErrors = 0;
  let lastError = '';

  while (Date.now() - startedAt < timeoutMs) {
    if (await options.isCancelled()) {
      return {
        state: 'cancelled',
        script: '',
        attempts,
        elapsedMs: Date.now() - startedAt,
      };
    }

    attempts += 1;
    try {
      const response = await client.paramQuery({
        env_code: options.envCode,
        ...(options.operator ? { operator: options.operator } : {}),
        queries: [buildParamQuery(parsed, options.custId)],
      });
      const result = response.results[0];
      if (!result) {
        consecutiveErrors += 1;
        lastError = 'PI 未返回查询结果';
      } else if (result.error) {
        consecutiveErrors += 1;
        lastError = result.error;
      } else {
        consecutiveErrors = 0;
        const rows = result.rows ?? [];
        const first = rows[0];
        const value = first?.[parsed.selectCol];
        const script = value === undefined || value === null ? '' : String(value).trim();
        options.log?.(
          `[script] ${options.custId} 第 ${attempts} 次：rows=${result.row_count}` +
            `${script ? `，取到话术 ${script.length} 字` : ''}\n`,
        );
        if (script) {
          return {
            state: 'ready',
            script,
            attempts,
            elapsedMs: Date.now() - startedAt,
            row: first,
            rows,
          };
        }
      }
    } catch (error) {
      consecutiveErrors += 1;
      lastError = errorText(error);
    }

    if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      options.log?.(
        `[script] ${options.custId} 连续 ${consecutiveErrors} 次查询失败：${lastError}\n`,
      );
      return {
        state: 'error',
        script: '',
        attempts,
        elapsedMs: Date.now() - startedAt,
        error: lastError,
      };
    }

    if (consecutiveErrors > 0) {
      options.log?.(`[script] ${options.custId} 第 ${attempts} 次查询失败：${lastError}\n`);
    }

    await sleep(intervalMs);
  }

  return {
    state: 'timeout',
    script: '',
    attempts,
    elapsedMs: Date.now() - startedAt,
    ...(lastError ? { error: lastError } : {}),
  };
}
