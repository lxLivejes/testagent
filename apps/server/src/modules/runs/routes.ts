import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateRunInputSchema } from '@testagent/shared';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { validation } from '../../errors.js';
import { ok } from '../../http.js';
import { RUN_TYPES, runner } from '../../runner.js';
import {
  cancelRun,
  createRun,
  deleteRun,
  getRun,
  getRunLog,
  getRunResult,
  listRuns,
  toRun,
} from './service.js';

const ListQuerySchema = PaginationQuerySchema.extend({
  type: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
});

const ParamsSchema = z.object({ id: z.string().min(1) });
const LogQuerySchema = z.object({ tail: z.coerce.number().int().min(0).default(2000) });

export function registerRunRoutes(app: FastifyInstance): void {
  app.get('/api/runs', async (request) => {
    const query = ListQuerySchema.parse(request.query);
    return ok(await listRuns(app.db, query));
  });

  app.post('/api/runs', async (request, reply) => {
    const input = CreateRunInputSchema.parse(request.body);
    if (!RUN_TYPES.some((type) => type.id === input.type)) {
      throw validation(`未知的评测类型：${input.type}`);
    }

    const row = await createRun(app.db, randomUUID(), input);
    runner.submit(row.id);
    return reply.code(201).send(ok(toRun(row)));
  });

  app.get('/api/runs/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(toRun(await getRun(app.db, id)));
  });

  app.post('/api/runs/:id/cancel', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(toRun(await cancelRun(app.db, id)));
  });

  app.get('/api/runs/:id/log', async (request, reply) => {
    const { id } = ParamsSchema.parse(request.params);
    const { tail } = LogQuerySchema.parse(request.query);
    const text = await getRunLog(app.db, id, tail);
    return reply.type('text/plain; charset=utf-8').send(text);
  });

  app.get('/api/runs/:id/result', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(await getRunResult(app.db, id));
  });

  app.delete('/api/runs/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await deleteRun(app.db, id);
    return ok({ id });
  });
}
