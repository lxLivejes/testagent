import type { FastifyInstance } from 'fastify';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { ok } from '../../http.js';
import { listBaselines } from './service.js';

export function registerBaselineRoutes(app: FastifyInstance): void {
  app.get('/api/baselines', async (request) => {
    const query = PaginationQuerySchema.parse(request.query);
    return ok(await listBaselines(app.db, query));
  });
}
