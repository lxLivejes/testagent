import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentInputSchema, AgentPatchSchema, type AgentConfig } from '@testagent/shared';
import { ok } from '../../http.js';
import { assertP8Environment } from '../pi/service.js';
import {
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  toPublicAgent,
  updateAgent,
} from './service.js';

const ParamsSchema = z.object({ id: z.string().min(1) });

/** P8 Agent 的执行环境 / 话术环境都必须存在且启用；其它类型不碰 PI */
async function validateAgentEnvironment(config: AgentConfig): Promise<void> {
  if ((config.kind ?? 'chat') !== 'p8' || !config.p8?.envCode) return;
  const execution = await assertP8Environment(config.p8.envCode);
  const scriptEnvCode = config.p8.scriptEnvCode?.trim();
  if (scriptEnvCode && scriptEnvCode !== execution.code) {
    await assertP8Environment(scriptEnvCode);
  }
}

export function registerAgentRoutes(app: FastifyInstance): void {
  app.get('/api/agents', async () => ok(await listAgents(app.db)));

  app.get('/api/agents/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(toPublicAgent(await getAgent(app.db, id)));
  });

  app.post('/api/agents', async (request, reply) => {
    const input = AgentInputSchema.parse(request.body);
    await validateAgentEnvironment(input.config);
    const row = await createAgent(app.db, input);
    return reply.code(201).send(ok(toPublicAgent(row)));
  });

  app.patch('/api/agents/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    const patch = AgentPatchSchema.parse(request.body);
    if (patch.config) await validateAgentEnvironment(patch.config);
    return ok(toPublicAgent(await updateAgent(app.db, id, patch)));
  });

  app.delete('/api/agents/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await deleteAgent(app.db, id);
    return ok({ id });
  });
}
