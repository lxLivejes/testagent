import type { FastifyInstance } from 'fastify';
import type { BaselineItem } from '@testagent/shared';
import { ok } from '../../http.js';

export function registerBaselineRoutes(app: FastifyInstance): void {
  app.get('/api/baselines', async () => {
    const rows = await app.db
      .selectFrom('baselines')
      .selectAll()
      .orderBy('type', 'asc')
      .execute();

    return ok(
      rows.map(
        (row): BaselineItem => ({
          type: row.type,
          runId: row.run_id,
          record: (row.record as Record<string, unknown>) ?? {},
          createdAt: row.created_at.toISOString(),
        }),
      ),
    );
  });
}
