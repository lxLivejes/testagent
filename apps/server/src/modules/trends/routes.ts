import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ok } from '../../http.js';
import { listTrendPoints } from './service.js';

const TrendQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  type: z.string().min(1).optional(),
});

export function registerTrendRoutes(app: FastifyInstance): void {
  app.get('/api/trends', async (request) => {
    const query = TrendQuerySchema.parse(request.query);
    return ok(await listTrendPoints(app.db, query));
  });
}
