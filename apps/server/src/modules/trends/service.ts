import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type {
  RunAnalysisSnapshot,
  RunCaseStat,
  TrendCaseMeta,
  TrendCasePoint,
  TrendCaseResult,
  TrendCasesResponse,
  TrendPoint,
  TrendResponse,
} from '@testagent/shared';

export interface TrendQuery {
  days: number;
  type?: string;
}

export interface CaseTrendQuery {
  suite: string;
  days: number;
}

/** 概览行数上限：时间窗内按时间升序取最近 500 次运行 */
const MAX_POINTS = 500;
/** 热力图上限：列太多不适合阅读，取最近 200 次运行 */
const MAX_CASE_POINTS = 200;

const SEVERITY_ORDER: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

export interface CaseTrendRow {
  id: string;
  seq: number;
  status: string;
  created_at: Date;
  analysis: unknown;
}

export interface TrendRow {
  id: string;
  seq: number;
  type: string;
  status: string;
  created_at: Date;
  analysis: unknown;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** 逐轮分数数组：保留 null（该轮未产生分数），非数组视为历史数据缺失 */
function scores(value: unknown): Array<number | null> | undefined {
  return Array.isArray(value) ? value.map((item) => num(item)) : undefined;
}

/** runs.analysis 是 jsonb，历史行的字段可能缺失，读取时统一做结构校验 */
function asSnapshot(value: unknown): Partial<RunAnalysisSnapshot> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Partial<RunAnalysisSnapshot>)
    : null;
}

function readStat(value: unknown): { stat: RunCaseStat; result: TrendCaseResult } | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const score = num(raw.score);
  const passRate = num(raw.passRate) ?? 0;
  return {
    stat: {
      id,
      description: str(raw.description) ?? id,
      severity: str(raw.severity) ?? 'P2',
      score,
      passRate,
      passK: raw.passK === true,
      flaky: raw.flaky === true,
      runs: num(raw.runs) ?? 1,
    },
    result: {
      score,
      passRate,
      passK: raw.passK === true,
      flaky: raw.flaky === true,
      attemptScores: scores(raw.attemptScores),
    },
  };
}

/**
 * 趋势点：只读运行完成时落库的 analysis 摘要（runner 写入），不重算 result.json。
 * 时间窗内取最近 500 次运行，再翻回升序，供前端按 type 分组成折线；
 * 概览只需要摘要，caseStats 在 SQL 侧剔除，减少传输与 JSON 解析。
 */
export async function listTrendPoints(
  db: Kysely<Database>,
  query: TrendQuery,
): Promise<TrendResponse> {
  const since = new Date(Date.now() - query.days * 24 * 60 * 60 * 1000);
  let base = db
    .selectFrom('runs')
    .select([
      'id',
      'seq',
      'type',
      'status',
      'created_at',
      sql<unknown>`${sql.ref('analysis')} - 'caseStats'`.as('analysis'),
    ])
    .where('analysis', 'is not', null)
    .where('created_at', '>=', since);
  if (query.type) base = base.where('type', '=', query.type);

  const rows = await base.orderBy('created_at', 'desc').limit(MAX_POINTS).execute();

  return { points: buildTrendPoints(rows.reverse()) };
}

/** 纯映射，便于单测；逐轮分数缺失的历史运行退回整体均分 */
export function buildTrendPoints(rows: TrendRow[]): TrendPoint[] {
  const points: TrendPoint[] = [];
  for (const row of rows) {
    const analysis = asSnapshot(row.analysis);
    if (!analysis) continue;
    points.push({
      runId: row.id,
      runSeq: row.seq,
      type: row.type,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      suite: str(analysis.suite),
      partial: analysis.partial === true,
      score: num(analysis.score),
      passRate: num(analysis.passRate),
      passKRate: num(analysis.passKRate),
      passKCount: num(analysis.passKCount) ?? 0,
      cases: num(analysis.cases) ?? 0,
      runs: num(analysis.runs) ?? 0,
      flakyCases: num(analysis.flakyCases) ?? 0,
      errorRate: num(analysis.errorRate),
      weightedPassKRate: num(analysis.weightedPassKRate),
      roundScores: scores(analysis.roundScores),
    });
  }
  return points;
}

/**
 * 用例维度趋势：把每次运行的逐用例摘要展开成热力图数据。
 * 部分用例运行只贡献实际跑到的用例，不会把未跑用例算成失败。
 */
export async function listCaseTrendPoints(
  db: Kysely<Database>,
  query: CaseTrendQuery,
): Promise<TrendCasesResponse> {
  const since = new Date(Date.now() - query.days * 24 * 60 * 60 * 1000);
  const rows = await db
    .selectFrom('runs')
    .select(['id', 'seq', 'status', 'created_at', 'analysis'])
    .where('analysis', 'is not', null)
    .where(sql<string>`${sql.ref('analysis')}->>'suite'`, '=', query.suite)
    .where('created_at', '>=', since)
    // 取最近的 200 次运行，再翻回升序供热力图从左到右阅读
    .orderBy('created_at', 'desc')
    .limit(MAX_CASE_POINTS)
    .execute();

  return buildCaseTrend(rows.reverse(), query.suite);
}

/** 纯映射，便于单测；只保留属于该 suite 且含逐用例摘要的运行 */
export function buildCaseTrend(rows: CaseTrendRow[], suite: string): TrendCasesResponse {
  const meta = new Map<string, TrendCaseMeta>();
  const points: TrendCasePoint[] = [];

  for (const row of rows) {
    const analysis = asSnapshot(row.analysis);
    if (!analysis || analysis.suite !== suite || !Array.isArray(analysis.caseStats)) continue;

    const results: Record<string, TrendCaseResult> = {};
    for (const value of analysis.caseStats) {
      const parsed = readStat(value);
      if (!parsed) continue;
      const { stat, result } = parsed;
      results[stat.id] = result;
      // 以最近一次运行的描述为准
      meta.set(stat.id, { id: stat.id, description: stat.description, severity: stat.severity });
    }
    if (!Object.keys(results).length) continue;

    points.push({
      runId: row.id,
      runSeq: row.seq,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      partial: analysis.partial === true,
      caseSetHash: str(analysis.caseSetHash),
      results,
    });
  }

  const cases = Array.from(meta.values()).sort(
    (a, b) =>
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
      a.id.localeCompare(b.id),
  );

  return { cases, points };
}
