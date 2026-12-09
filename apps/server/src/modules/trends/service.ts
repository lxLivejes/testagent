import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type { TrendPoint, TrendResponse } from '@testagent/shared';

export interface TrendQuery {
  days: number;
  type?: string;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 趋势点：只读运行完成时落库的 analysis 摘要（runner 写入），不重算 result.json。
 * 时间窗内最多返回 500 个运行点，按时间升序，供前端按 type 分组成折线。
 */
export async function listTrendPoints(
  db: Kysely<Database>,
  query: TrendQuery,
): Promise<TrendResponse> {
  const since = new Date(Date.now() - query.days * 24 * 60 * 60 * 1000);
  let base = db
    .selectFrom('runs')
    .select(['id', 'type', 'status', 'created_at', 'analysis'])
    .where('analysis', 'is not', null)
    .where('created_at', '>=', since);
  if (query.type) base = base.where('type', '=', query.type);

  const rows = await base.orderBy('created_at', 'asc').limit(500).execute();

  const points: TrendPoint[] = [];
  for (const row of rows) {
    const analysis = row.analysis as Record<string, unknown> | null;
    if (!analysis || typeof analysis !== 'object') continue;
    points.push({
      runId: row.id,
      type: row.type,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      score: num(analysis.score),
      passRate: num(analysis.passRate),
      passKRate: num(analysis.passKRate),
      passKCount: num(analysis.passKCount) ?? 0,
      cases: num(analysis.cases) ?? 0,
      runs: num(analysis.runs) ?? 0,
      flakyCases: num(analysis.flakyCases) ?? 0,
      errorRate: num(analysis.errorRate),
      weightedPassKRate: num(analysis.weightedPassKRate),
    });
  }

  return { points };
}
