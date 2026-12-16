import { sql, type Kysely, type Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import {
  formatRunNumber,
  type BaselineSummary,
  type Paginated,
  type Run,
  type RunCaseVerdict,
  type RunComparison,
  type RunMark,
  type RunReview,
  type RunStreamItem,
  type RunStreamsResponse,
  type SetRunVerdictInput,
  type VerdictSummary,
} from '@testagent/shared';
import { offsetOf, type PaginationQuery } from '../../common/pagination.js';
import { conflict, notFound, validation } from '../../errors.js';
import { getBaseline, toBaselineSummary } from '../baselines/service.js';
import { getJudgePrompt } from '../settings/service.js';
import {
  analyzePromptfooResult,
  compareAnalysis,
  extractJudgeReviewItems,
  snapshotWeightsOf,
  type AnalysisResult,
} from './analysis.js';
import { caseSetIdOfRun, listSuiteCases } from './config.js';

/** 运行读写的公共列；analysis 大 JSONB 仅趋势接口读取，列表/详情不加载 */
export type RunRow = Omit<Selectable<Database['runs']>, 'analysis'>;

const RUN_COLUMNS = [
  'id',
  'seq',
  'type',
  'status',
  'note',
  'agent_id',
  'repeat',
  'exit_code',
  'case_ids',
  'case_names',
  'case_tags',
  'engine',
  'executor',
  'operator',
  'mark',
  'created_at',
  'updated_at',
  'started_at',
  'finished_at',
  'error',
  'summary',
] as const;

export interface RunListQuery extends PaginationQuery {
  type?: string;
  status?: string;
  /** 运行编号（runs.seq），页面展示为 RUN0000001 */
  seq?: number;
  /** 用例编号（cases.id）；返回本次运行涉及该用例的记录，精确匹配 */
  caseId?: string;
  /** 用例名称关键字；对 case_names 快照做忽略大小写的包含匹配 */
  caseName?: string;
  /** 人工判定：pass = 有通过且无失败；fail = 存在失败判定 */
  verdict?: 'pass' | 'fail';
  /** 逗号分隔的标签；命中运行用例快照中的任一标签即返回 */
  tags?: string;
  /** 运行级人工标记；未传表示不按标记过滤 */
  mark?: RunMark;
}

export interface RunCreateInput {
  type: string;
  executor: string;
  note: string;
  agentId: string | undefined;
  caseIds?: string[];
  repeat: number;
  operator?: string;
}

export function toRun(
  row: RunRow,
  verdictSummary: VerdictSummary | null = null,
  tags: string[] = [],
  caseItems: Run['caseItems'] = [],
): Run {
  return {
    id: row.id,
    seq: row.seq,
    type: row.type,
    executor: row.executor ?? null,
    operator: row.operator ?? null,
    status: row.status as Run['status'],
    mark: (row.mark as RunMark | null) ?? null,
    note: row.note,
    agentId: row.agent_id,
    repeat: row.repeat,
    exitCode: row.exit_code ?? null,
    caseIds: Array.isArray(row.case_ids) ? (row.case_ids as string[]) : [],
    caseItems,
    tags,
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

interface RunCaseMeta {
  tags: string[];
  caseItems: Run['caseItems'];
}

function toStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

/**
 * 运行涉及的用例快照：名称与 caseIds 同序（title / name，缺失回退编号），
 * 标签为涉及用例标签的去重并集。筛选与展示都以此为准，不再依赖实时 join。
 */
export async function buildRunCaseSnapshot(
  db: Kysely<Database>,
  suite: string,
  caseIds: string[],
): Promise<{ caseNames: string[]; caseTags: string[] }> {
  if (!caseIds.length) return { caseNames: [], caseTags: [] };
  const rows = await db
    .selectFrom('cases')
    .select(['id', 'record'])
    .where('suite', '=', suite)
    .where('id', 'in', caseIds)
    .execute();
  const recordById = new Map(
    rows.map((row) => [row.id, (row.record as Record<string, unknown> | null) ?? {}]),
  );

  const caseNames: string[] = [];
  const caseTags: string[] = [];
  for (const id of caseIds) {
    const record = recordById.get(id);
    const name = record?.title ?? record?.name;
    caseNames.push(typeof name === 'string' && name.trim() ? name.trim() : id);
    for (const tag of toStringList(record?.tags)) {
      if (!caseTags.includes(tag)) caseTags.push(tag);
    }
  }
  return { caseNames, caseTags };
}

/**
 * 运行涉及用例的标签与展示信息：标签优先取 case_tags 快照，名称优先取 case_names 快照；
 * 快照为空（旧数据或整批运行完成前）时回退当前用例库。
 */
async function runCaseMeta(
  db: Kysely<Database>,
  rows: RunRow[],
): Promise<Map<string, RunCaseMeta>> {
  const idsBySuite = new Map<string, Set<string>>();
  for (const row of rows) {
    const suite = caseSetIdOfRun(row);
    const ids = Array.isArray(row.case_ids) ? (row.case_ids as string[]) : [];
    if (!suite || !ids.length) continue;
    const set = idsBySuite.get(suite) ?? new Set<string>();
    for (const id of ids) set.add(id);
    idsBySuite.set(suite, set);
  }

  const recordByKey = new Map<string, Record<string, unknown>>();
  await Promise.all(
    [...idsBySuite].map(async ([suite, ids]) => {
      const cases = await db
        .selectFrom('cases')
        .select(['id', 'record'])
        .where('suite', '=', suite)
        .where('id', 'in', [...ids])
        .execute();
      for (const item of cases) {
        recordByKey.set(
          `${suite}/${item.id}`,
          (item.record as Record<string, unknown> | null) ?? {},
        );
      }
    }),
  );

  return new Map(
    rows.map((row) => {
      const suite = caseSetIdOfRun(row);
      const ids = Array.isArray(row.case_ids) ? (row.case_ids as string[]) : [];
      const snapshotNames = toStringList(row.case_names);
      const snapshotTags = toStringList(row.case_tags);
      const tags: string[] = [];
      const caseItems: Run['caseItems'] = [];
      if (suite) {
        ids.forEach((id, index) => {
          const record = recordByKey.get(`${suite}/${id}`);
          if (!record) return;
          if (!snapshotTags.length) {
            for (const tag of toStringList(record.tags)) {
              if (!tags.includes(tag)) tags.push(tag);
            }
          }
          // 对话用例：title / query；P8 用例：name / custId
          const liveTitle = record.title ?? record.name;
          const snapshotTitle = snapshotNames[index];
          const title =
            snapshotTitle && snapshotTitle !== id
              ? snapshotTitle
              : typeof liveTitle === 'string' && liveTitle.trim()
                ? liveTitle.trim()
                : null;
          const input = record.query ?? record.custId;
          caseItems.push({
            id,
            title,
            input: typeof input === 'string' && input.trim() ? input.trim() : null,
          });
        });
      }
      return [row.id, { tags: snapshotTags.length ? snapshotTags : tags, caseItems }] as const;
    }),
  );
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
  if (query.seq) base = base.where('seq', '=', query.seq);
  if (query.mark) base = base.where('mark', '=', query.mark);

  // 用例编号 / 名称 / 标签均按运行快照过滤，用例后来改名或删除仍可查历史；
  // 整批运行在完成前快照为空，不会命中（与 case_ids 口径一致）。
  if (query.caseId) {
    base = base.where(
      sql<boolean>`${sql.ref('runs.case_ids')} @> jsonb_build_array(${query.caseId}::text)`,
    );
  }

  // 对 JSON 文本做包含匹配，可命中 idx_runs_case_names_trgm 的 trigram 索引
  if (query.caseName) {
    const pattern = `%${query.caseName}%`;
    base = base.where(sql<boolean>`${sql.ref('runs.case_names')}::text ilike ${pattern}`);
  }

  // 与列表「通过/失败」列同源：通过 = 有判定且无失败；失败 = 存在失败判定
  if (query.verdict === 'pass') {
    base = base
      .where(
        sql<boolean>`exists (
          select 1 from run_case_verdicts v
          where v.run_id = ${sql.ref('runs.id')} and v.verdict = 'pass'
        )`,
      )
      .where(
        sql<boolean>`not exists (
          select 1 from run_case_verdicts v
          where v.run_id = ${sql.ref('runs.id')} and v.verdict = 'fail'
        )`,
      );
  } else if (query.verdict === 'fail') {
    base = base.where(
      sql<boolean>`exists (
        select 1 from run_case_verdicts v
        where v.run_id = ${sql.ref('runs.id')} and v.verdict = 'fail'
      )`,
    );
  }

  // 标签筛选直接查 case_tags 快照，走 idx_runs_case_tags 的 GIN 索引。
  const wantedTags = (query.tags ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  if (wantedTags.length) {
    base = base.where(sql<boolean>`${sql.ref('runs.case_tags')} ?| ${wantedTags}::text[]`);
  }

  const [countRow, rows] = await Promise.all([
    base.select((eb) => eb.fn.countAll().as('count')).executeTakeFirst(),
    base
      .select(RUN_COLUMNS)
      .orderBy('created_at', 'desc')
      .limit(query.pageSize)
      .offset(offsetOf(query))
      .execute(),
  ]);
  const [counts, meta] = await Promise.all([
    verdictCounts(
      db,
      rows.map((row) => row.id),
    ),
    runCaseMeta(db, rows),
  ]);

  return {
    items: rows.map((row) => {
      const itemMeta = meta.get(row.id);
      return toRun(
        row,
        verdictSummaryOf(row, counts.get(row.id)),
        itemMeta?.tags ?? [],
        itemMeta?.caseItems ?? [],
      );
    }),
    total: Number(countRow?.count ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getRun(db: Kysely<Database>, id: string): Promise<RunRow> {
  const row = await db
    .selectFrom('runs')
    .select(RUN_COLUMNS)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound('运行不存在');
  return row;
}

/** 详情接口：附带人工判定汇总，未判定时为 null */
export async function getRunView(db: Kysely<Database>, id: string): Promise<Run> {
  const row = await getRun(db, id);
  const [verdictSummary, meta] = await Promise.all([
    getRunVerdictSummary(db, row),
    runCaseMeta(db, [row]),
  ]);
  const itemMeta = meta.get(row.id);
  return toRun(row, verdictSummary, itemMeta?.tags ?? [], itemMeta?.caseItems ?? []);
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

/** 设置或清除一次运行的人工标记；返回更新后的运行视图，供前端直接刷新 */
export async function setRunMark(
  db: Kysely<Database>,
  runId: string,
  mark: RunMark | null,
): Promise<Run> {
  const row = await db
    .updateTable('runs')
    .set({ mark, updated_at: new Date() })
    .where('id', '=', runId)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw notFound('运行不存在');
  return getRunView(db, row.id);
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
    // 显式选用例时立即写快照；整评测集运行在 runner 完成时再补
    const snapshot = await buildRunCaseSnapshot(trx, input.type, input.caseIds ?? []);
    return trx
      .insertInto('runs')
      .values({
        id,
        seq: Number(counter.value),
        type: input.type,
        executor: input.executor,
        operator: input.operator?.trim() || null,
        status: 'queued',
        note: input.note,
        agent_id: input.agentId ?? null,
        repeat: input.repeat,
        // jsonb：pg 会把 JS 数组写成 PG 数组字面量，必须显式 JSON 序列化
        case_ids: JSON.stringify(input.caseIds ?? []),
        case_names: JSON.stringify(snapshot.caseNames),
        case_tags: JSON.stringify(snapshot.caseTags),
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

const REVIEW_MAX_RUNS = 20;

/** 编号输入归一化：接受 RUN0000001 / run1 / 1，返回去重后的正整数序号（保持输入顺序） */
export function parseRunNumbers(raw: string): number[] {
  const tokens = raw
    .split(/[,，\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (!tokens.length) throw validation('numbers 必填');
  const seqs: number[] = [];
  for (const token of tokens) {
    const match = /^(?:run)?(\d+)$/i.exec(token);
    const seq = match ? Number(match[1]) : NaN;
    if (!Number.isSafeInteger(seq) || seq <= 0) throw validation(`编号格式错误：${token}`);
    if (!seqs.includes(seq)) seqs.push(seq);
  }
  if (seqs.length > REVIEW_MAX_RUNS) {
    throw validation(`numbers 最多 ${REVIEW_MAX_RUNS} 个编号`);
  }
  return seqs;
}

/**
 * 评审材料接口：按运行编号（单个或多个）返回当前生效 judge 提示词，
 * 以及每次执行的预期话术、实际话术与 judge 分数；不修改任何数据。
 * 编号不存在返回 404；运行尚未产生结果时 items 为空。
 */
export async function getRunReview(db: Kysely<Database>, numbers: string): Promise<RunReview> {
  const seqs = parseRunNumbers(numbers);
  const runRows = await db
    .selectFrom('runs')
    .select(['id', 'seq'])
    .where('seq', 'in', seqs)
    .execute();
  const bySeq = new Map(runRows.map((row) => [row.seq, row]));
  const missing = seqs.filter((seq) => !bySeq.has(seq)).map((seq) => formatRunNumber(seq));
  if (missing.length) throw notFound(`运行编号不存在：${missing.join('、')}`);

  const ordered = seqs.map((seq) => bySeq.get(seq)!);
  const resultRows = await db
    .selectFrom('run_results')
    .select(['run_id', 'result'])
    .where(
      'run_id',
      'in',
      ordered.map((row) => row.id),
    )
    .execute();
  const resultByRun = new Map(resultRows.map((row) => [row.run_id, row.result]));

  const judgePrompt = await getJudgePrompt(db);
  const runs = ordered.map((run) => {
    const raw = resultByRun.get(run.id);
    const source =
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as Record<string, unknown>).kind === 'p8'
        ? ((raw as Record<string, unknown>).analysis ?? { results: [] })
        : raw;
    return {
      runNumber: formatRunNumber(run.seq),
      runId: run.id,
      items: raw === undefined ? [] : extractJudgeReviewItems(source),
    };
  });
  return { judgePrompt, runs };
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

/** 运行完成时快照的质量维度权重；历史运行没有该字段，回退内置默认口径 */
async function getRunWeights(
  db: Kysely<Database>,
  id: string,
): Promise<Record<string, number> | undefined> {
  const row = await db
    .selectFrom('runs')
    .select('analysis')
    .where('id', '=', id)
    .executeTakeFirst();
  return snapshotWeightsOf(row?.analysis);
}

/** 读取结果并按 suite 计算维度分，附带基线摘要与逐条对比（分析层，不落库） */
export async function getRunAnalysis(db: Kysely<Database>, id: string): Promise<RunAnalysisView> {
  const run = await getRun(db, id);
  const result = await getRunResult(db, id);
  const suite = caseSetIdOfRun(run);
  // P8 结果外层是 kind=p8 的执行明细，analysis 字段才是与 Promptfoo 同构的判定行
  const analysisSource =
    result &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    (result as Record<string, unknown>).kind === 'p8'
      ? ((result as Record<string, unknown>).analysis ?? { results: [] })
      : result;
  // 回放运行时快照的权重，配置改动不影响历史运行的详情分数
  const weights = await getRunWeights(db, id);
  const analysis = analyzePromptfooResult(analysisSource, suite, weights);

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
        typeof item.record.expected_script === 'string'
          ? item.record.expected_script.trim()
          : typeof item.record.expectedScript === 'string'
            ? item.record.expectedScript.trim()
            : '',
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Promptfoo result.json 的两种形态：{ results: [...] } 或 { results: { results: [...] } } */
function promptfooRows(result: unknown): Record<string, unknown>[] {
  if (!isRecord(result)) return [];
  const root = isRecord(result.results) ? result.results : result;
  return Array.isArray(root.results) ? root.results.filter(isRecord) : [];
}

/**
 * 运行详情「请求与流式输出」：读取 provider 写进 Promptfoo metadata 的请求体与原始流。
 * 按用例 + 轮次返回；旧运行没有记录、P8 / demo 没有 provider 流时返回空列表。
 */
export async function getRunStreams(db: Kysely<Database>, id: string): Promise<RunStreamsResponse> {
  const run = await getRun(db, id);
  const result = await getRunResult(db, id);
  if (run.executor === 'p8' || (isRecord(result) && result.kind === 'p8')) return { items: [] };

  const attempts = new Map<string, number>();
  const items: RunStreamItem[] = [];
  for (const row of promptfooRows(result)) {
    const testCase = isRecord(row.testCase) ? row.testCase : {};
    const metadata = isRecord(testCase.metadata) ? testCase.metadata : {};
    const caseId = String(metadata.id ?? '').trim();
    if (!caseId) continue;

    // 先按用例累计轮次，未记录 metadata 的旧运行也不会让后续轮次错位
    const attemptIndex = attempts.get(caseId) ?? 0;
    attempts.set(caseId, attemptIndex + 1);

    const response = isRecord(row.response) ? row.response : {};
    const responseMeta = isRecord(response.metadata) ? response.metadata : {};
    const request = responseMeta.request ?? null;
    const stream = typeof responseMeta.stream === 'string' ? responseMeta.stream : '';
    const url = typeof responseMeta.url === 'string' ? responseMeta.url : null;
    if (!stream && request === null && !url) continue;

    items.push({
      caseId,
      description: String(testCase.description ?? caseId),
      attemptIndex,
      url,
      request,
      responseStatus:
        typeof responseMeta.responseStatus === 'number' ? responseMeta.responseStatus : null,
      stream,
      truncated: responseMeta.streamTruncated === true,
    });
  }
  return { items };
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
