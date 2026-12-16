import { sql, type Kysely, type Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import {
  P8CaseRecordSchema,
  type CaseInput,
  type CaseItem,
  type Paginated,
} from '@testagent/shared';
import { conflict, notFound, validation } from '../../errors.js';
import { offsetOf, type PaginationQuery } from '../../common/pagination.js';

type CaseRow = Selectable<Database['cases']>;

/**
 * 用例读写的归一化规则（参考旧项目 eval-external 的 case-store）：
 * - query 必填；id 只允许安全字符，更新时 id/suite 以路径为准不可改；
 * - tags 缺省 untagged；severity 缺省 P2；repeat 限制 1–5；
 * - 列表/包含类字段统一成字符串数组，空值从 record 中删除；
 * - 未在表单中的字段原样保留（高级 JSON），保证历史字段不丢。
 */

export interface CaseListQuery extends PaginationQuery {
  suite?: string;
  /** 用例编号（cases.id）精确匹配 */
  caseId?: string;
  /** 名称关键字：P8 的 name、对话用例的 title / query，忽略大小写包含匹配 */
  q?: string;
  /** 逗号分隔的标签；任一命中即保留 */
  tags?: string;
}

function toCaseItem(row: CaseRow): CaseItem {
  return {
    suite: row.suite,
    id: row.id,
    sortOrder: row.sort_order,
    record: (row.record as Record<string, unknown>) ?? {},
    updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
  };
}

function splitList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value ?? '')
    .split(/[\n,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

interface ExpectedToolRow {
  tool: string;
  args?: Record<string, unknown>;
  remark?: string;
}

/** 预期工具：一行一个工具，整行留空跳过；工具名不可重复，args/remark 仅保存不参与判定 */
function normalizeExpectedTools(value: unknown): ExpectedToolRow[] {
  if (!Array.isArray(value)) {
    throw validation('record.expected_tools: 必须是数组');
  }
  const result: ExpectedToolRow[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isPlainObject(item)) {
      throw validation('record.expected_tools: 每项必须是对象');
    }
    const tool = String(item.tool ?? '').trim();
    const remark = String(item.remark ?? '').trim();
    const hasArgs = item.args !== undefined && item.args !== null && item.args !== '';
    // 与测试数据配置一致：整行留空视为未填写，允许保留空行
    if (!tool && !remark && !hasArgs) continue;
    if (!tool) throw validation('record.expected_tools: 工具名必填');
    if (tool.length > 200) throw validation('record.expected_tools: 工具名不能超过 200 个字符');
    if (remark.length > 200) throw validation('record.expected_tools: 备注不能超过 200 个字符');
    if (seen.has(tool)) throw validation(`record.expected_tools: 工具名重复：${tool}`);
    seen.add(tool);
    const entry: ExpectedToolRow = { tool };
    if (hasArgs) {
      if (!isPlainObject(item.args)) {
        throw validation('record.expected_tools: 工具参数必须是 JSON 对象');
      }
      entry.args = item.args;
    }
    if (remark) entry.remark = remark;
    result.push(entry);
  }
  return result;
}

/** 归一化 record；校验失败抛 VALIDATION_ERROR，由全局 handler 输出 400 */
export function normalizeCaseRecord(
  suite: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const id = String(input.id ?? '').trim();
  if (!id) throw validation('record.id: 用例 ID 必填');
  if (!/^[A-Za-z0-9._-]+$/.test(id)) {
    throw validation('record.id: 只能包含字母、数字、点、下划线和短横线');
  }
  const query = String(input.query ?? '').trim();
  if (!query) throw validation('record.query: 输入不能为空');

  const record: Record<string, unknown> = { ...input, id, suite, query };

  const tags = splitList(input.tags);
  record.tags = tags.length ? tags : ['untagged'];

  const severity = String(input.severity ?? 'P2')
    .trim()
    .toUpperCase();
  record.severity = /^P[0-3]$/.test(severity) ? severity : 'P2';

  const repeat = Number(input.repeat);
  record.repeat = Number.isFinite(repeat) ? Math.min(5, Math.max(1, Math.trunc(repeat))) : 1;

  // 策略维度已下线：旧数据里的字段一并丢弃，避免继续参与运行配置
  delete record.expected_strategy_code;

  for (const key of ['title', 'source'] as const) {
    if (input[key] === undefined) continue;
    const value = String(input[key]).trim();
    if (value) record[key] = value;
    else delete record[key];
  }

  if (input.expected_behavior !== undefined) {
    const behavior = String(input.expected_behavior).trim();
    if (!behavior) delete record.expected_behavior;
    else if (behavior === 'answer' || behavior === 'abstain' || behavior === 'clarify')
      record.expected_behavior = behavior;
    else throw validation('record.expected_behavior: 只能是 answer / abstain / clarify');
  }

  for (const key of [
    'expected_contains',
    'forbidden',
    'expected_script_contains',
    'expected_script_not_contains',
    'abstain_patterns',
  ] as const) {
    if (input[key] === undefined) continue;
    const list = splitList(input[key]);
    if (list.length) record[key] = list;
    else delete record[key];
  }

  if (input.expected_script !== undefined) {
    const script = String(input.expected_script).trim();
    if (script) record.expected_script = script;
    else delete record.expected_script;
  }

  // 旧版单工具字段已由 expected_tools 取代
  delete record.expected_tool;
  delete record.expected_tool_args;
  if (input.expected_tools !== undefined) {
    const tools = normalizeExpectedTools(input.expected_tools);
    if (tools.length) record.expected_tools = tools;
    else delete record.expected_tools;
  }

  if (input.expected_facts !== undefined) {
    if (!Array.isArray(input.expected_facts)) {
      throw validation('record.expected_facts: 必须是数组');
    }
    record.expected_facts = input.expected_facts
      .map((item) => (Array.isArray(item) ? splitList(item) : String(item ?? '').trim()))
      .filter((item) => item.length > 0);
  }

  // 备注与 expected_facts 按索引对齐，仅展示用；全空时不落库，保持历史形状
  if (input.expected_facts_remarks !== undefined) {
    if (!Array.isArray(input.expected_facts_remarks)) {
      throw validation('record.expected_facts_remarks: 必须是数组');
    }
    const remarks = input.expected_facts_remarks.map((item) => String(item ?? '').trim());
    if (remarks.some(Boolean)) record.expected_facts_remarks = remarks;
    else delete record.expected_facts_remarks;
  }

  return record;
}

/** P8 用例归一化：严格按 P8 结构校验，不走对话用例的 query 必填规则 */
export function normalizeP8CaseRecord(
  suite: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const parsed = P8CaseRecordSchema.safeParse({ ...input, id: String(input.id ?? '') });
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'record'}: ${issue.message}`)
      .join('; ');
    throw validation(detail);
  }
  return { ...parsed.data, suite };
}

export async function listCases(
  db: Kysely<Database>,
  query: CaseListQuery,
): Promise<Paginated<CaseItem>> {
  let base = db.selectFrom('cases');
  if (query.suite) base = base.where('suite', '=', query.suite);
  if (query.caseId) base = base.where('id', '=', query.caseId);

  if (query.q) {
    // 用例名称在不同链路字段不同：P8 写 name，对话用例写 title / query
    const pattern = `%${query.q}%`;
    base = base.where((eb) =>
      eb.or([
        sql<boolean>`${sql.ref('record')}->>'name' ilike ${pattern}`,
        sql<boolean>`${sql.ref('record')}->>'title' ilike ${pattern}`,
        sql<boolean>`${sql.ref('record')}->>'query' ilike ${pattern}`,
      ]),
    );
  }

  const tags = splitList(query.tags);
  if (tags.length) {
    // ?| 是 JSONB 数组重叠：只要包含任意一个所选标签就命中
    base = base.where(sql<boolean>`${sql.ref('record')}->'tags' ?| ${tags}::text[]`);
  }

  const [countRow, rows] = await Promise.all([
    base.select((eb) => eb.fn.countAll().as('count')).executeTakeFirst(),
    base
      .selectAll()
      // 最近更新的用例排在前面；更新时间缺失的历史数据排最后，并保留原 suite/顺序兜底
      .orderBy(sql`${sql.ref('updated_at')} desc nulls last`)
      .orderBy('suite', 'asc')
      .orderBy('sort_order', 'asc')
      .orderBy('id', 'asc')
      .limit(query.pageSize)
      .offset(offsetOf(query))
      .execute(),
  ]);

  return {
    items: rows.map(toCaseItem),
    total: Number(countRow?.count ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** 标签字典：从 record->'tags' 展开去重；缺少 tags 的用例不产生行 */
export async function listCaseTags(db: Kysely<Database>, suite?: string): Promise<string[]> {
  let base = db.selectFrom('cases');
  if (suite) base = base.where('suite', '=', suite);

  const rows = await base
    .select(sql<string>`jsonb_array_elements_text(${sql.ref('record')}->'tags')`.as('tag'))
    .distinct()
    .orderBy('tag', 'asc')
    .execute();

  return rows.map((row) => String(row.tag)).filter(Boolean);
}

async function getCaseRow(
  db: Kysely<Database>,
  suite: string,
  id: string,
): Promise<CaseRow | undefined> {
  return db
    .selectFrom('cases')
    .selectAll()
    .where('suite', '=', suite)
    .where('id', '=', id)
    .executeTakeFirst();
}

function normalizeFor(
  kind: string | undefined,
  suite: string,
  record: Record<string, unknown>,
): Record<string, unknown> {
  return kind === 'p8' ? normalizeP8CaseRecord(suite, record) : normalizeCaseRecord(suite, record);
}

/** 用例编号格式：TC-000001；全局自增，不回收 */
function formatCaseId(value: number): string {
  return `TC-${String(value).padStart(6, '0')}`;
}

export async function createCase(
  db: Kysely<Database>,
  input: CaseInput,
  kind?: string,
): Promise<CaseItem> {
  const providedId = String(input.record.id ?? '').trim();

  return db.transaction().execute(async (trx) => {
    // 未指定编号时自动分配：计数与用例插入同事务，失败一起回滚，不跳号也不重复
    let id = providedId;
    if (!id) {
      const counter = await trx
        .updateTable('run_counters')
        .set((eb) => ({ value: eb('value', '+', 1) }))
        .where('name', '=', 'case')
        .returning('value')
        .executeTakeFirstOrThrow();
      id = formatCaseId(Number(counter.value));
    }

    const record = normalizeFor(kind, input.suite, { ...input.record, id });

    const existing = await trx
      .selectFrom('cases')
      .select('id')
      .where('suite', '=', input.suite)
      .where('id', '=', id)
      .executeTakeFirst();
    if (existing) throw conflict(`用例已存在：${input.suite}/${id}`);

    const maxRow = await trx
      .selectFrom('cases')
      .select((eb) => eb.fn.max('sort_order').as('max'))
      .where('suite', '=', input.suite)
      .executeTakeFirst();
    const sortOrder = Number(maxRow?.max ?? -1) + 1;

    const row = await trx
      .insertInto('cases')
      .values({
        suite: input.suite,
        id,
        sort_order: sortOrder,
        record,
        updated_at: new Date(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    return toCaseItem(row);
  });
}

export async function updateCase(
  db: Kysely<Database>,
  suite: string,
  id: string,
  input: { record: Record<string, unknown> },
  kind?: string,
): Promise<CaseItem> {
  if (!(await getCaseRow(db, suite, id))) {
    throw notFound(`用例不存在：${suite}/${id}`);
  }
  const record = normalizeFor(kind, suite, { ...input.record, id });

  const row = await db
    .updateTable('cases')
    .set({ record, updated_at: new Date() })
    .where('suite', '=', suite)
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw notFound(`用例不存在：${suite}/${id}`);

  return toCaseItem(row);
}

export async function deleteCase(
  db: Kysely<Database>,
  suite: string,
  id: string,
): Promise<{ suite: string; id: string }> {
  const row = await db
    .deleteFrom('cases')
    .where('suite', '=', suite)
    .where('id', '=', id)
    .returning(['suite', 'id'])
    .executeTakeFirst();
  if (!row) throw notFound(`用例不存在：${suite}/${id}`);
  return { suite: row.suite, id: row.id };
}
