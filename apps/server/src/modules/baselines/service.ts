import type { Kysely, Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import type { BaselineItem, BaselineSummary, Paginated } from '@testagent/shared';
import { offsetOf, type PaginationQuery } from '../../common/pagination.js';
import { notFound, validation } from '../../errors.js';
import {
  analyzePromptfooResult,
  snapshotWeightsOf,
  type AnalysisResult,
} from '../runs/analysis.js';
import { caseSetIdOfRun, listSuiteCases } from '../runs/config.js';

export type BaselineRow = Selectable<Database['baselines']>;

interface BaselineCaseSnapshot {
  id: string;
  description: string;
  tags: string[];
  severity: string;
  runs: number;
  passed: number;
  passRate: number;
  passK: boolean;
  avgScore: number | null;
  metrics: Record<string, number | null>;
  tokens: number;
  cost: number | null;
}

export interface BaselineSnapshot {
  type: string;
  runId: string;
  label: string;
  createdAt: string;
  agent: { id: string; name: string } | null;
  engineVersion: string | null;
  caseSetHash: string;
  summary: AnalysisResult['summary'];
  cases: BaselineCaseSnapshot[];
}

export async function listBaselines(
  db: Kysely<Database>,
  query: PaginationQuery,
): Promise<Paginated<BaselineItem>> {
  const [countRow, rows] = await Promise.all([
    db
      .selectFrom('baselines')
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirst(),
    db
      .selectFrom('baselines')
      .selectAll()
      .orderBy('type', 'asc')
      .limit(query.pageSize)
      .offset(offsetOf(query))
      .execute(),
  ]);

  const runIds = Array.from(new Set(rows.map((row) => row.run_id)));
  const seqRows = runIds.length
    ? await db.selectFrom('runs').select(['id', 'seq']).where('id', 'in', runIds).execute()
    : [];
  const seqById = new Map(seqRows.map((row) => [row.id, row.seq]));

  return {
    items: rows.map((row) => ({
      type: row.type,
      runId: row.run_id,
      runSeq: seqById.get(row.run_id) ?? 0,
      record: (row.record as Record<string, unknown>) ?? {},
      createdAt: row.created_at.toISOString(),
    })),
    total: Number(countRow?.count ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getBaseline(db: Kysely<Database>, type: string): Promise<BaselineRow | null> {
  const row = await db
    .selectFrom('baselines')
    .selectAll()
    .where('type', '=', type)
    .executeTakeFirst();
  return row ?? null;
}

/** 基线摘要（GET /api/runs/:id/analysis 使用） */
export function toBaselineSummary(row: BaselineRow): BaselineSummary {
  const record = (row.record ?? {}) as Record<string, unknown>;
  return {
    type: row.type,
    runId: row.run_id,
    label: String(record.label ?? ''),
    createdAt: row.created_at.toISOString(),
    engineVersion: (record.engineVersion as string | null) ?? null,
    caseSetHash: String(record.caseSetHash ?? ''),
    summary: record.summary as BaselineSummary['summary'],
  };
}

/**
 * 用一次完成的运行设置/覆盖某 suite 的基线。
 * 只允许完整 suite 运行：部分用例（caseIds 少于 suite 全量）不能设为基线。
 */
export async function setBaseline(db: Kysely<Database>, runId: string): Promise<BaselineSnapshot> {
  const run = await db.selectFrom('runs').selectAll().where('id', '=', runId).executeTakeFirst();
  if (!run) throw notFound('运行不存在');

  const suite = caseSetIdOfRun(run);
  if (!suite) throw validation(`评测类型 ${run.type} 不支持设置基线`);

  const resultRow = await db
    .selectFrom('run_results')
    .select('result')
    .where('run_id', '=', runId)
    .executeTakeFirst();
  if (!resultRow) throw validation('运行结果尚未生成，不能设为基线');

  const suiteCases = await listSuiteCases(db, suite);
  const caseIds = Array.isArray(run.case_ids) ? (run.case_ids as string[]) : [];
  if (caseIds.length > 0 && suiteCases.length > 0 && caseIds.length < suiteCases.length) {
    throw validation('部分用例运行不能设为基线，请跑完整 suite 后再设');
  }

  const result = resultRow.result as Record<string, unknown> | null;
  // P8 结果外层是执行明细，analysis 字段才是与 Promptfoo 同构的判定行
  const analysisSource =
    result && typeof result === 'object' && result.kind === 'p8'
      ? (result.analysis ?? { results: [] })
      : resultRow.result;
  // 回放该运行快照的权重：基线分必须与运行详情页一致，配置改动不漂移
  const analysis = analyzePromptfooResult(analysisSource, suite, snapshotWeightsOf(run.analysis));
  const agent = run.agent_id
    ? await db
        .selectFrom('agents')
        .select(['id', 'name'])
        .where('id', '=', run.agent_id)
        .executeTakeFirst()
    : null;

  const now = new Date();
  const snapshot: BaselineSnapshot = {
    type: suite,
    runId,
    label: run.note || runId,
    createdAt: now.toISOString(),
    agent: agent ? { id: agent.id, name: agent.name } : null,
    engineVersion: analysis.engineVersion,
    caseSetHash: analysis.caseSetHash,
    summary: analysis.summary,
    cases: analysis.cases.map((item) => ({
      id: item.id,
      description: item.description,
      tags: item.tags,
      severity: item.severity,
      runs: item.runs,
      passed: item.passed,
      passRate: item.passRate,
      passK: item.passK,
      avgScore: item.avgScore,
      metrics: item.metrics,
      tokens: item.tokens,
      cost: item.cost,
    })),
  };

  await db
    .insertInto('baselines')
    .values({ type: suite, run_id: runId, record: snapshot, created_at: now })
    .onConflict((oc) =>
      oc.column('type').doUpdateSet({ run_id: runId, record: snapshot, created_at: now }),
    )
    .execute();

  return snapshot;
}

export async function deleteBaseline(db: Kysely<Database>, type: string): Promise<void> {
  const row = await db
    .deleteFrom('baselines')
    .where('type', '=', type)
    .returning('type')
    .executeTakeFirst();
  if (!row) throw notFound('没有该类型的基线');
}
