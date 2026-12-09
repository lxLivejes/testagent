import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { notFound } from '../../errors.js';
import { ok } from '../../http.js';
import { deleteBaseline, getBaseline, listBaselines, setBaseline } from './service.js';

const ParamsSchema = z.object({ id: z.string().min(1) });
const TypeParamsSchema = z.object({ type: z.string().min(1) });

export function registerBaselineRoutes(app: FastifyInstance): void {
  // 静态路径注册在参数路径之前，避免 /api/baselines/:type 吃掉列表
  app.get('/api/baselines', async (request) => {
    const query = PaginationQuerySchema.parse(request.query);
    return ok(await listBaselines(app.db, query));
  });

  app.get('/api/baselines/:type', async (request) => {
    const { type } = TypeParamsSchema.parse(request.params);
    const row = await getBaseline(app.db, type);
    if (!row) throw notFound('没有该类型的基线');
    return ok({
      type: row.type,
      runId: row.run_id,
      record: (row.record as Record<string, unknown>) ?? {},
      createdAt: row.created_at.toISOString(),
    });
  });

  app.delete('/api/baselines/:type', async (request) => {
    const { type } = TypeParamsSchema.parse(request.params);
    await deleteBaseline(app.db, type);
    return ok({ type });
  });

  app.post('/api/runs/:id/baseline', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(await setBaseline(app.db, id));
  });
}
