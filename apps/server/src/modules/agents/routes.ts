import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentInputSchema, AgentPatchSchema } from '@testagent/shared';
import { ok } from '../../http.js';
import {
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  toPublicAgent,
  updateAgent,
} from './service.js';

const ParamsSchema = z.object({ id: z.string().min(1) });

export function registerAgentRoutes(app: FastifyInstance): void {
  app.get('/api/agents', async () => ok(await listAgents(app.db)));

  app.get('/api/agents/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(toPublicAgent(await getAgent(app.db, id)));
  });

  app.post('/api/agents', async (request, reply) => {
    const input = AgentInputSchema.parse(request.body);
    const row = await createAgent(app.db, input);
    return reply.code(201).send(ok(toPublicAgent(row)));
  });

  app.patch('/api/agents/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    const patch = AgentPatchSchema.parse(request.body);
    return ok(toPublicAgent(await updateAgent(app.db, id, patch)));
  });

  app.delete('/api/agents/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await deleteAgent(app.db, id);
    return ok({ id });
  });
}
