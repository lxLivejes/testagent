import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import { CreateRunInputSchema, type Run } from '@testagent/shared';
import { z } from 'zod';
import { httpError, ok } from '../../http.js';
import { RUN_TYPES, runner } from '../../runner.js';

type RunRow = Selectable<Database['runs']>;

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  type: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
});

const ParamsSchema = z.object({ id: z.string().min(1) });
const LogQuerySchema = z.object({ tail: z.coerce.number().int().min(0).default(2000) });

function toRun(row: RunRow): Run {
  return {
    id: row.id,
    type: row.type,
    status: row.status as Run['status'],
    note: row.note,
    agentId: row.agent_id,
    repeat: row.repeat,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    error: row.error,
    summary: (row.summary as Record<string, unknown> | null) ?? null,
  };
}

async function findRun(app: FastifyInstance, id: string): Promise<RunRow> {
  const row = await app.db
    .selectFrom('runs')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) httpError(404, '运行不存在');
  return row;
}

export function registerRunRoutes(app: FastifyInstance): void {
  app.get('/api/runs', async (request) => {
    const query = ListQuerySchema.parse(request.query);

    let base = app.db.selectFrom('runs');
    if (query.type) base = base.where('type', '=', query.type);
    if (query.status) base = base.where('status', '=', query.status);

    const countRow = await base
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirst();
    const total = Number(countRow?.count ?? 0);

    const rows = await base
      .selectAll()
      .orderBy('created_at', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)
      .execute();

    return ok({
      items: rows.map(toRun),
      total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  app.post('/api/runs', async (request, reply) => {
    const input = CreateRunInputSchema.parse(request.body);
    if (!RUN_TYPES.some((type) => type.id === input.type)) {
      httpError(400, `未知的评测类型：${input.type}`);
    }

    const now = new Date();
    const row = await app.db
      .insertInto('runs')
      .values({
        id: randomUUID(),
        type: input.type,
        status: 'queued',
        note: input.note ?? '',
        agent_id: input.agentId ?? null,
        repeat: input.repeat ?? 1,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    runner.submit(row.id);
    return reply.code(201).send(ok(toRun(row)));
  });

  app.get('/api/runs/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(toRun(await findRun(app, id)));
  });

  app.post('/api/runs/:id/cancel', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    const run = await findRun(app, id);
    if (run.status !== 'queued' && run.status !== 'running') {
      httpError(409, '当前状态不可取消');
    }

    const row = await app.db
      .updateTable('runs')
      .set({ status: 'cancelled', finished_at: new Date(), updated_at: new Date() })
      .where('id', '=', id)
      .where('status', 'in', ['queued', 'running'])
      .returningAll()
      .executeTakeFirst();
    if (!row) httpError(409, '运行已结束');
    return ok(toRun(row));
  });

  app.get('/api/runs/:id/log', async (request, reply) => {
    const { id } = ParamsSchema.parse(request.params);
    const { tail } = LogQuerySchema.parse(request.query);
    await findRun(app, id);

    const row = await app.db
      .selectFrom('run_logs')
      .select('text')
      .where('run_id', '=', id)
      .executeTakeFirst();

    let text = row?.text ?? '';
    if (tail > 0) text = text.split(/\r?\n/).slice(-tail).join('\n');
    return reply.type('text/plain; charset=utf-8').send(text);
  });

  app.get('/api/runs/:id/result', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await findRun(app, id);
    const row = await app.db
      .selectFrom('run_results')
      .select('result')
      .where('run_id', '=', id)
      .executeTakeFirst();
    if (!row) httpError(404, '该运行暂无结果');
    return ok(row.result);
  });

  app.delete('/api/runs/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await findRun(app, id);
    await app.db.transaction().execute(async (trx) => {
      await sql`delete from run_logs where run_id = ${id}`.execute(trx);
      await sql`delete from run_configs where run_id = ${id}`.execute(trx);
      await sql`delete from run_results where run_id = ${id}`.execute(trx);
      await trx.deleteFrom('baselines').where('run_id', '=', id).execute();
      await trx.deleteFrom('runs').where('id', '=', id).execute();
    });
    return ok({ id });
  });
}
