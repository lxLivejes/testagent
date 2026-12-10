/** Promptfoo 结果汇总：total/passed/failed/errors/passRate，P0 不计算加权分数（score 留空） */
export interface ResultSummary {
  total: number | null;
  passed: number | null;
  failed: number | null;
  errors: number | null;
  passRate: number | null;
}

/**
 * 汇总 Promptfoo 结果。
 *
 * Promptfoo 会把「Provider 执行出错」也走完断言流程：目标 Agent 返回空输出时，
 * 断言照常判定失败，结果 JSON 里记成 failures 而不是 errors。只看 stats 会把执行
 * 错误误读成话术不合格，因此有行数据时按行重新归类，执行错误计入 errors。
 */
export function summarizePromptfooResult(payload: unknown): ResultSummary {
  if (!isObject(payload)) {
    return { total: null, passed: null, failed: null, errors: null, passRate: null };
  }
  const root = isObject(payload.results) ? payload.results : payload;
  const stats = isObject(root.stats) ? root.stats : {};
  const rows = rowsOf(payload);

  let passed = num(stats.successes ?? stats.passed);
  let failed = num(stats.failures ?? stats.failed);
  let errors = num(stats.errors);

  if (rows.length && rows.every((row) => typeof row.success === 'boolean')) {
    passed = rows.filter((row) => row.success === true).length;
    errors = rows.filter(isExecutionErrorRow).length;
    failed = rows.length - passed - errors;
  } else if (rows.length && (passed === null || failed === null)) {
    // stats 缺失时退回行数据；无法识别为执行错误的失败一律按断言失败计
    passed = rows.filter((row) => row.success === true).length;
    errors = rows.filter(isExecutionErrorRow).length;
    failed = rows.length - passed - errors;
  }

  const total = (passed || 0) + (failed || 0) + (errors || 0);
  return {
    total: total || null,
    passed,
    failed,
    errors,
    passRate: total ? (passed || 0) / total : null,
  };
}

/**
 * 是否属于「执行错误」而非断言失败：
 * - Provider 直接返回 error（子进程/网络层失败）；
 * - Promptfoo 记录 error 且没有 gradingResult（用例没进入评分）；
 * - Provider 元数据里带 errors（AG-UI 的 RUN_ERROR，如目标 Agent 额度用尽）。
 *
 * 注意：断言失败时 Promptfoo 也会写 row.error，但会同时带 gradingResult，不能算执行错误。
 */
export function isExecutionErrorRow(row: unknown): boolean {
  if (!isObject(row)) return false;
  const response = isObject(row.response) ? row.response : {};
  if (response.error) return true;
  if (row.error && !row.gradingResult) return true;
  return streamErrorsOf(row).length > 0;
}

/** 从结果里提取去重后的执行错误原文，供运行说明与日志展示 */
export function collectExecutionErrors(payload: unknown): string[] {
  const messages: string[] = [];
  for (const row of rowsOf(payload)) {
    if (!isExecutionErrorRow(row)) continue;
    const own = streamErrorsOf(row);
    const response = isObject(row.response) ? row.response : {};
    const fallback = [response.error, row.error]
      .map(errorText)
      .filter((value): value is string => Boolean(value));
    for (const message of own.length ? own : fallback) {
      if (!messages.includes(message)) messages.push(message);
    }
  }
  return messages;
}

/** Provider 元数据里上报的执行错误（response.metadata.errors 优先，row.metadata 是副本） */
function streamErrorsOf(row: Record<string, unknown>): string[] {
  const response = isObject(row.response) ? row.response : {};
  const metas = [
    isObject(response.metadata) ? response.metadata : {},
    isObject(row.metadata) ? row.metadata : {},
  ];
  const messages: string[] = [];
  for (const meta of metas) {
    const errors = Array.isArray(meta.errors) ? meta.errors : [];
    for (const item of errors) {
      const message = errorText(item);
      if (message && !messages.includes(message)) messages.push(message);
    }
  }
  return messages;
}

function errorText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (isObject(value)) {
    const message = value.message ?? value.error;
    return typeof message === 'string' ? message.trim() : '';
  }
  return '';
}

function rowsOf(payload: unknown): Record<string, unknown>[] {
  if (!isObject(payload)) return [];
  const root = isObject(payload.results) ? payload.results : payload;
  const rows = Array.isArray(root.results) ? root.results : [];
  return rows.filter(isObject);
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
