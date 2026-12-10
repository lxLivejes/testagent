import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { ok } from '../../http.js';
import { assertCaseSetExists } from '../case-sets/service.js';
import { createCase, deleteCase, listCases, updateCase } from './service.js';

const ListQuerySchema = PaginationQuerySchema.extend({
  suite: z.string().trim().min(1).optional(),
});

const ParamsSchema = z.object({
  suite: z.string().min(1),
  id: z.string().min(1),
});

const CreateSchema = z.object({
  suite: z.string().trim().min(1),
  record: z.record(z.unknown()),
});

const UpdateSchema = z.object({ record: z.record(z.unknown()) });

export function registerCaseRoutes(app: FastifyInstance): void {
  app.get('/api/cases', async (request) => {
    const query = ListQuerySchema.parse(request.query);
    return ok(await listCases(app.db, query));
  });

  app.post('/api/cases', async (request, reply) => {
    const input = CreateSchema.parse(request.body);
    const set = await assertCaseSetExists(app.db, input.suite);
    const created = await createCase(app.db, input, set.kind);
    return reply.code(201).send(ok(created));
  });

  app.put('/api/cases/:suite/:id', async (request) => {
    const params = ParamsSchema.parse(request.params);
    const input = UpdateSchema.parse(request.body);
    const set = await assertCaseSetExists(app.db, params.suite);
    return ok(await updateCase(app.db, params.suite, params.id, input, set.kind));
  });

  app.delete('/api/cases/:suite/:id', async (request) => {
    const params = ParamsSchema.parse(request.params);
    await assertCaseSetExists(app.db, params.suite);
    return ok(await deleteCase(app.db, params.suite, params.id));
  });
}
