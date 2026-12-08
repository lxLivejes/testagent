import type { Kysely, Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import type { Paginated, Run } from '@testagent/shared';
import { offsetOf, type PaginationQuery } from '../../common/pagination.js';
import { conflict, notFound } from '../../errors.js';

export type RunRow = Selectable<Database['runs']>;

export interface RunListQuery extends PaginationQuery {
  type?: string;
  status?: string;
}

export interface RunCreateInput {
  type: string;
  note: string;
  agentId?: string;
  repeat: number;
}

export function toRun(row: RunRow): Run {
  return {
    id: row.id,
    type: row.type,
    status: row.status as Run['status'],
    note: row.note,
    agentId: row.agent_id,
    repeat: row.repeat,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    error: row.error,
    summary: (row.summary as Record<string, unknown> | null) ?? null,
  };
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

  return {
    items: rows.map(toRun),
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

export async function createRun(
  db: Kysely<Database>,
  id: string,
  input: RunCreateInput,
): Promise<RunRow> {
  const now = new Date();
  return db
    .insertInto('runs')
    .values({
      id,
      type: input.type,
      status: 'queued',
      note: input.note,
      agent_id: input.agentId ?? null,
      repeat: input.repeat,
      created_at: now,
      updated_at: now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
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

/** 关联表都有 on delete cascade，删除运行即可 */
export async function deleteRun(db: Kysely<Database>, id: string): Promise<void> {
  const row = await db.deleteFrom('runs').where('id', '=', id).returning('id').executeTakeFirst();
  if (!row) throw notFound('运行不存在');
}
