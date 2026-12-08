import type { FastifyInstance } from 'fastify';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { ok } from '../../http.js';
import { listCases } from './service.js';

export function registerCaseRoutes(app: FastifyInstance): void {
  app.get('/api/cases', async (request) => {
    const query = PaginationQuerySchema.parse(request.query);
    return ok(await listCases(app.db, query));
  });
}
