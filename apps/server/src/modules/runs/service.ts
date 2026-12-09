import type { Kysely, Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import type {
  BaselineSummary,
  Paginated,
  Run,
  RunCaseVerdict,
  RunComparison,
  SetRunVerdictInput,
  VerdictSummary,
} from '@testagent/shared';
import { offsetOf, type PaginationQuery } from '../../common/pagination.js';
import { conflict, notFound } from '../../errors.js';
import { getBaseline, toBaselineSummary } from '../baselines/service.js';
import { analyzePromptfooResult, compareAnalysis, type AnalysisResult } from './analysis.js';
import { listSuiteCases, suiteForType } from './config.js';

export type RunRow = Selectable<Database['runs']>;

export interface RunListQuery extends PaginationQuery {
  type?: string;
  status?: string;
}

export interface RunCreateInput {
  type: string;
  note: string;
  agentId: string | undefined;
  caseIds?: string[];
  repeat: number;
}

export function toRun(row: RunRow, verdictSummary: VerdictSummary | null = null): Run {
  return {
    id: row.id,
    seq: row.seq,
    type: row.type,
    status: row.status as Run['status'],
    note: row.note,
    agentId: row.agent_id,
    repeat: row.repeat,
    exitCode: row.exit_code ?? null,
    caseIds: Array.isArray(row.case_ids) ? (row.case_ids as string[]) : [],
    engine: row.engine ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    error: row.error,
    summary: row.summary as Run['summary'] | null,
    verdictSummary,
  };
}

interface VerdictCount {
  judged: number;
  passed: number;
  failed: number;
}

/** 批量读取人工判定数，未判定的执行不计入 judged */
async function verdictCounts(
  db: Kysely<Database>,
  runIds: string[],
): Promise<Map<string, VerdictCount>> {
  const counts = new Map<string, VerdictCount>();
  if (!runIds.length) return counts;
  const rows = await db
    .selectFrom('run_case_verdicts')
    .select(['run_id', 'verdict'])
    .where('run_id', 'in', runIds)
    .execute();
  for (const row of rows) {
    const entry = counts.get(row.run_id) ?? { judged: 0, passed: 0, failed: 0 };
    entry.judged += 1;
    if (row.verdict === 'pass') entry.passed += 1;
    else entry.failed += 1;
    counts.set(row.run_id, entry);
  }
  return counts;
}

function verdictSummaryOf(row: RunRow, count: VerdictCount | undefined): VerdictSummary | null {
  if (!count || count.judged === 0) return null;
  const summary = row.summary as Run['summary'] | null;
  return { total: summary?.total ?? count.judged, ...count };
}

/** 单次运行的人工判定汇总；没有任何判定时返回 null */
export async function getRunVerdictSummary(
  db: Kysely<Database>,
  row: RunRow,
): Promise<VerdictSummary | null> {
  const counts = await verdictCounts(db, [row.id]);
  return verdictSummaryOf(row, counts.get(row.id));
}

export async function listRuns(db: Kysely<Database>, query: RunListQuery): Promise<Paginated<Run>> {
  let base = db.selectFrom('runs');
  if (query.type) base = base.where('type', '=', query.type);
  if (query.status) base = base.where('status', '=', query.status);

  const [countRow, rows] = await Promise.all([
    base.select((eb) => eb.fn.countAll().as('count')).executeTakeFirst(),
    base
      .selectAll()
      .orderBy('created_at', 'desc')
      .limit(query.pageSize)
      .offset(offsetOf(query))
      .execute(),
  ]);
  const counts = await verdictCounts(
    db,
    rows.map((row) => row.id),
  );

  return {
    items: rows.map((row) => toRun(row, verdictSummaryOf(row, counts.get(row.id)))),
    total: Number(countRow?.count ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getRun(db: Kysely<Database>, id: string): Promise<RunRow> {
  const row = await db.selectFrom('runs').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw notFound('运行不存在');
  return row;
}

/** 详情接口：附带人工判定汇总，未判定时为 null */
export async function getRunView(db: Kysely<Database>, id: string): Promise<Run> {
  const row = await getRun(db, id);
  return toRun(row, await getRunVerdictSummary(db, row));
}

/** 设置或清除一次执行的人工判定；verdict=null 时删除该条记录 */
export async function setRunVerdict(
  db: Kysely<Database>,
  runId: string,
  input: SetRunVerdictInput,
): Promise<void> {
  await getRun(db, runId);
  if (input.verdict === null) {
    await db
      .deleteFrom('run_case_verdicts')
      .where('run_id', '=', runId)
      .where('case_id', '=', input.caseId)
      .where('run_index', '=', input.runIndex)
      .execute();
    return;
  }

  const now = new Date();
  await db
    .insertInto('run_case_verdicts')
    .values({
      run_id: runId,
      case_id: input.caseId,
      run_index: input.runIndex,
      verdict: input.verdict,
      updated_at: now,
    })
    .onConflict((oc) =>
      oc.columns(['run_id', 'case_id', 'run_index']).doUpdateSet({
        verdict: input.verdict as RunCaseVerdict,
        updated_at: now,
      }),
    )
    .execute();
}

export async function createRun(
  db: Kysely<Database>,
  id: string,
  input: RunCreateInput,
): Promise<RunRow> {
  const now = new Date();
  return db.transaction().execute(async (trx) => {
    // 计数与插入同事务：要么同时成功，要么回滚，编号不跳号也不重复
    const counter = await trx
      .updateTable('run_counters')
      .set((eb) => ({ value: eb('value', '+', 1) }))
      .where('name', '=', 'run')
      .returning('value')
      .executeTakeFirstOrThrow();
    return trx
      .insertInto('runs')
      .values({
        id,
        seq: Number(counter.value),
        type: input.type,
        status: 'queued',
        note: input.note,
        agent_id: input.agentId ?? null,
        repeat: input.repeat,
        // jsonb：pg 会把 JS 数组写成 PG 数组字面量，必须显式 JSON 序列化
        case_ids: JSON.stringify(input.caseIds ?? []),
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  });
}

export async function cancelRun(db: Kysely<Database>, id: string): Promise<RunRow> {
  const run = await getRun(db, id);
  if (run.status !== 'queued' && run.status !== 'running') {
    throw conflict('当前状态不可取消');
  }

  const row = await db
    .updateTable('runs')
    .set({ status: 'cancelled', finished_at: new Date(), updated_at: new Date() })
    .where('id', '=', id)
    .where('status', 'in', ['queued', 'running'])
    .returningAll()
    .executeTakeFirst();
  if (!row) throw conflict('运行已结束');
  return row;
}

export async function getRunLog(db: Kysely<Database>, id: string, tail: number): Promise<string> {
  await getRun(db, id);
  const row = await db
    .selectFrom('run_logs')
    .select('text')
    .where('run_id', '=', id)
    .executeTakeFirst();

  let text = row?.text ?? '';
  if (tail > 0) text = text.split(/\r?\n/).slice(-tail).join('\n');
  return text;
}

export async function getRunResult(db: Kysely<Database>, id: string): Promise<unknown> {
  await getRun(db, id);
  const row = await db
    .selectFrom('run_results')
    .select('result')
    .where('run_id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound('该运行暂无结果');
  return row.result;
}

export interface RunAnalysisView {
  available: boolean;
  analysis: AnalysisResult;
  baseline: BaselineSummary | null;
  comparison: RunComparison | null;
}

/** 读取结果并按 suite 计算维度分，附带基线摘要与逐条对比（分析层，不落库） */
export async function getRunAnalysis(db: Kysely<Database>, id: string): Promise<RunAnalysisView> {
  const run = await getRun(db, id);
  const result = await getRunResult(db, id);
  const suite = suiteForType(run.type);
  const analysis = analyzePromptfooResult(result, suite);

  const baselineRow = suite ? await getBaseline(db, suite) : null;
  const baselineRecord = baselineRow
    ? ((baselineRow.record ?? {}) as Record<string, unknown>)
    : null;

  // 人工判定按 (case_id, run_index) 读取，未判定的保持 null
  const verdictRows = await db
    .selectFrom('run_case_verdicts')
    .select(['case_id', 'run_index', 'verdict'])
    .where('run_id', '=', id)
    .execute();
  const verdictByKey = new Map(
    verdictRows.map((row) => [`${row.case_id}:${row.run_index}`, row.verdict as RunCaseVerdict]),
  );
  for (const item of analysis.cases) {
    item.verdicts = item.actualScripts.map(
      (_, index) => verdictByKey.get(`${item.id}:${index}`) ?? null,
    );
  }

  // 部分用例运行（caseIds 少于 suite 全量）不做 missing 对比，避免误报缺失
  const suiteCases = suite ? await listSuiteCases(db, suite) : [];
  // 旧运行的结果里没有 expected_script 变量，回退到用例库当前配置，保证「话术对比」可用
  if (suiteCases.length) {
    const expectedById = new Map(
      suiteCases.map((item) => [
        item.id,
        typeof item.record.expected_script === 'string' ? item.record.expected_script.trim() : '',
      ]),
    );
    for (const item of analysis.cases) {
      if (!item.expectedScript) item.expectedScript = expectedById.get(item.id) || null;
    }
  }
  const caseIds = Array.isArray(run.case_ids) ? (run.case_ids as string[]) : [];
  const partial = caseIds.length > 0 && suiteCases.length > 0 && caseIds.length < suiteCases.length;

  return {
    available: true,
    analysis,
    baseline: baselineRow ? toBaselineSummary(baselineRow) : null,
    comparison: baselineRecord ? compareAnalysis(analysis, baselineRecord, { partial }) : null,
  };
}

/** 读取运行生成并入库的 Promptfoo 配置（text/plain 接口使用） */
export async function getRunConfig(db: Kysely<Database>, id: string): Promise<string> {
  await getRun(db, id);
  const row = await db
    .selectFrom('run_configs')
    .selectAll()
    .where('run_id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound('该运行暂无生成配置');
  return row.text as string;
}

/** 关联表都有 on delete cascade，删除运行即可 */
export async function deleteRun(db: Kysely<Database>, id: string): Promise<void> {
  const row = await db.deleteFrom('runs').where('id', '=', id).returning('id').executeTakeFirst();
  if (!row) throw notFound('运行不存在');
}
