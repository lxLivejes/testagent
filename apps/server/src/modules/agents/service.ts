import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import type { AgentConfig, AgentPublic } from '@testagent/shared';
import { notFound } from '../../errors.js';

export type AgentRow = Selectable<Database['agents']>;

export interface AgentWriteInput {
  name: string;
  config: AgentConfig;
}

export interface AgentPatchInput {
  name?: string;
  config?: AgentConfig;
}

export function toPublicAgent(row: AgentRow): AgentPublic {
  const config = row.config as AgentConfig;
  const { password, token, ...auth } = config.auth;
  return {
    id: row.id,
    name: row.name,
    config: { ...config, kind: config.kind ?? 'chat', auth },
    hasPassword: Boolean(password),
    hasToken: Boolean(token),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mergeConfig(existing: AgentConfig, next: AgentConfig): AgentConfig {
  return {
    ...next,
    kind: next.kind ?? existing.kind ?? 'chat',
    auth: {
      ...next.auth,
      password: next.auth.password || existing.auth.password,
      token: next.auth.token || existing.auth.token,
    },
  };
}

export async function listAgents(db: Kysely<Database>): Promise<AgentPublic[]> {
  const rows = await db.selectFrom('agents').selectAll().orderBy('created_at', 'asc').execute();
  return rows.map(toPublicAgent);
}

export async function getAgent(db: Kysely<Database>, id: string): Promise<AgentRow> {
  const row = await db.selectFrom('agents').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw notFound('Agent 不存在');
  return row;
}

export async function createAgent(db: Kysely<Database>, input: AgentWriteInput): Promise<AgentRow> {
  const now = new Date();
  return db
    .insertInto('agents')
    .values({
      id: randomUUID(),
      name: input.name,
      config: { ...input.config, kind: input.config.kind ?? 'chat' },
      created_at: now,
      updated_at: now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function updateAgent(
  db: Kysely<Database>,
  id: string,
  patch: AgentPatchInput,
): Promise<AgentRow> {
  const existing = await getAgent(db, id);
  const existingConfig = existing.config as AgentConfig;
  const config = patch.config ? mergeConfig(existingConfig, patch.config) : existingConfig;

  return db
    .updateTable('agents')
    .set({
      name: patch.name ?? existing.name,
      config,
      updated_at: new Date(),
    })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function deleteAgent(db: Kysely<Database>, id: string): Promise<void> {
  const row = await db.deleteFrom('agents').where('id', '=', id).returning('id').executeTakeFirst();
  if (!row) throw notFound('Agent 不存在');
}
