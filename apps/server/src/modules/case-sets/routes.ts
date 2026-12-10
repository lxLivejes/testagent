import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateCaseSetInputSchema, UpdateCaseSetInputSchema } from '@testagent/shared';
import { ok } from '../../http.js';
import { createCaseSet, deleteCaseSet, listCaseSets, toCaseSet, updateCaseSet } from './service.js';

const ParamsSchema = z.object({ id: z.string().min(1) });

export function registerCaseSetRoutes(app: FastifyInstance): void {
  app.get('/api/case-sets', async () => ok(await listCaseSets(app.db)));

  app.post('/api/case-sets', async (request, reply) => {
    const input = CreateCaseSetInputSchema.parse(request.body);
    const row = await createCaseSet(app.db, input);
    return reply.code(201).send(ok(toCaseSet(row)));
  });

  app.put('/api/case-sets/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    const patch = UpdateCaseSetInputSchema.parse(request.body);
    return ok(toCaseSet(await updateCaseSet(app.db, id, patch)));
  });

  app.delete('/api/case-sets/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await deleteCaseSet(app.db, id);
    return ok({ id });
  });
}
