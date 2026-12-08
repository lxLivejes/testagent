import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type { CaseItem, Paginated } from '@testagent/shared';
import { offsetOf, type PaginationQuery } from '../../common/pagination.js';

export async function listCases(
  db: Kysely<Database>,
  query: PaginationQuery,
): Promise<Paginated<CaseItem>> {
  const [countRow, rows] = await Promise.all([
    db
      .selectFrom('cases')
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirst(),
    db
      .selectFrom('cases')
      .selectAll()
      .orderBy('suite', 'asc')
      .orderBy('sort_order', 'asc')
      .limit(query.pageSize)
      .offset(offsetOf(query))
      .execute(),
  ]);

  return {
    items: rows.map((row) => ({
      suite: row.suite,
      id: row.id,
      sortOrder: row.sort_order,
      record: (row.record as Record<string, unknown>) ?? {},
      updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
    })),
    total: Number(countRow?.count ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}
