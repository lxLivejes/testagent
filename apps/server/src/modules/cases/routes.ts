import type { FastifyInstance } from 'fastify';
import type { CaseItem } from '@testagent/shared';
import { ok } from '../../http.js';

export function registerCaseRoutes(app: FastifyInstance): void {
  app.get('/api/cases', async () => {
    const rows = await app.db
      .selectFrom('cases')
      .selectAll()
      .orderBy('suite', 'asc')
      .orderBy('sort_order', 'asc')
      .execute();

    return ok(
      rows.map(
        (row): CaseItem => ({
          suite: row.suite,
          id: row.id,
          sortOrder: row.sort_order,
          record: (row.record as Record<string, unknown>) ?? {},
          updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
        }),
      ),
    );
  });
}
