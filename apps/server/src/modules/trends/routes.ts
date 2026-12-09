import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ok } from '../../http.js';
import { listCaseTrendPoints, listTrendPoints } from './service.js';

const TrendQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  type: z.string().min(1).optional(),
});

const CaseTrendQuerySchema = z.object({
  suite: z.string().trim().min(1).max(64),
  days: z.coerce.number().int().min(1).max(365).default(90),
});

export function registerTrendRoutes(app: FastifyInstance): void {
  app.get('/api/trends', async (request) => {
    const query = TrendQuerySchema.parse(request.query);
    return ok(await listTrendPoints(app.db, query));
  });

  app.get('/api/trends/cases', async (request) => {
    const query = CaseTrendQuerySchema.parse(request.query);
    return ok(await listCaseTrendPoints(app.db, query));
  });
}
