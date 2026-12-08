import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type { BaselineItem, Paginated } from '@testagent/shared';
import { offsetOf, type PaginationQuery } from '../../common/pagination.js';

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

  return {
    items: rows.map((row) => ({
      type: row.type,
      runId: row.run_id,
      record: (row.record as Record<string, unknown>) ?? {},
      createdAt: row.created_at.toISOString(),
    })),
    total: Number(countRow?.count ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}
