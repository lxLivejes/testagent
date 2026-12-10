import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { ok, VERSION } from '../../http.js';
import { listCaseSets, listRunTypes } from '../case-sets/service.js';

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
  app.get('/api/meta', async () => {
    const [types, caseSets] = await Promise.all([listRunTypes(app.db), listCaseSets(app.db)]);
    return ok({
      version: VERSION,
      types,
      suites: caseSets.map((set) => set.id),
      promptfooEnabled: true,
    });
  });
}
