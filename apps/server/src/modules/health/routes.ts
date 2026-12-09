import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { ok, VERSION } from '../../http.js';
import { RUN_TYPES } from '../../runner.js';
import { SUITE_LIST } from '../runs/config.js';

export function registerHealthRoutes(app: FastifyInstance): void {
  app.get('/api/health', async (request, reply) => {
    try {
      await sql`select 1`.execute(app.db);
      return ok({ ok: true, db: true, version: VERSION });
    } catch (err) {
      request.log.error(err);
      return reply.code(503).send({
        success: false,
        error: 'INTERNAL_ERROR',
        message: '数据库不可用',
      });
    }
  });
}

export function registerMetaRoutes(app: FastifyInstance): void {
  app.get('/api/meta', async () =>
    ok({
      version: VERSION,
      types: RUN_TYPES,
      suites: SUITE_LIST,
      promptfooEnabled: true,
    }),
  );
}
