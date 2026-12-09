/** Promptfoo 结果汇总：total/passed/failed/errors/passRate，P0 不计算加权分数（score 留空） */
export interface ResultSummary {
  total: number | null;
  passed: number | null;
  failed: number | null;
  errors: number | null;
  passRate: number | null;
}

export function summarizePromptfooResult(payload: unknown): ResultSummary {
  if (!isObject(payload)) {
    return { total: null, passed: null, failed: null, errors: null, passRate: null };
  }
  const root = isObject(payload.results) ? (payload.results as Record<string, unknown>) : payload;
  const stats = isObject(root.stats) ? (root.stats as Record<string, unknown>) : {};
  let passed = num(stats.successes ?? stats.passed);
  let failed = num(stats.failures ?? stats.failed);
  let errors = num(stats.errors);

  if (passed === null || failed === null) {
    const rows = Array.isArray(root.results)
      ? root.results
      : Array.isArray(payload.results)
        ? payload.results
        : [];
    if (rows.length) {
      passed = rows.filter((row) => row && row.success === true).length;
      failed = rows.length - passed;
      if (errors === null) errors = 0;
    }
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

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
