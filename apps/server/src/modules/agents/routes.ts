import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import {
  AgentInputSchema,
  AgentPatchSchema,
  type AgentConfig,
  type AgentPublic,
} from '@testagent/shared';
import { httpError, ok } from '../../http.js';

type AgentRow = Selectable<Database['agents']>;

function toPublicAgent(row: AgentRow): AgentPublic {
  const config = row.config as AgentConfig;
  const { password, token, ...auth } = config.auth;
  return {
    id: row.id,
    name: row.name,
    config: { ...config, auth },
    hasPassword: Boolean(password),
    hasToken: Boolean(token),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mergeConfig(existing: AgentConfig, next: AgentConfig): AgentConfig {
  return {
    ...next,
    auth: {
      ...next.auth,
      password: next.auth.password || existing.auth.password,
      token: next.auth.token || existing.auth.token,
    },
  };
}

async function findAgent(app: FastifyInstance, id: string): Promise<AgentRow> {
  const row = await app.db
    .selectFrom('agents')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) httpError(404, 'Agent 不存在');
  return row;
}

export function registerAgentRoutes(app: FastifyInstance): void {
  app.get('/api/agents', async () => {
    const rows = await app.db
      .selectFrom('agents')
      .selectAll()
      .orderBy('created_at', 'asc')
      .execute();
    return ok(rows.map(toPublicAgent));
  });

  app.get('/api/agents/:id', async (request) => {
    const { id } = request.params as { id: string };
    return ok(toPublicAgent(await findAgent(app, id)));
  });

  app.post('/api/agents', async (request, reply) => {
    const input = AgentInputSchema.parse(request.body);
    const now = new Date();
    const row = await app.db
      .insertInto('agents')
      .values({
        id: randomUUID(),
        name: input.name,
        config: input.config,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return reply.code(201).send(ok(toPublicAgent(row)));
  });

  app.patch('/api/agents/:id', async (request) => {
    const { id } = request.params as { id: string };
    const patch = AgentPatchSchema.parse(request.body);
    const existing = await findAgent(app, id);
    const existingConfig = existing.config as AgentConfig;
    const config = patch.config ? mergeConfig(existingConfig, patch.config) : existingConfig;
    const row = await app.db
      .updateTable('agents')
      .set({
        name: patch.name ?? existing.name,
        config,
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return ok(toPublicAgent(row));
  });

  app.delete('/api/agents/:id', async (request) => {
    const { id } = request.params as { id: string };
    const row = await app.db
      .deleteFrom('agents')
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst();
    if (!row) httpError(404, 'Agent 不存在');
    return ok({ id: row.id });
  });
}
