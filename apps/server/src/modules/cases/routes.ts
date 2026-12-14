import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { ok } from '../../http.js';
import { assertCaseSetExists } from '../case-sets/service.js';
import { createCase, deleteCase, listCaseTags, listCases, updateCase } from './service.js';

const ListQuerySchema = PaginationQuerySchema.extend({
  suite: z.string().trim().min(1).optional(),
  // 用例编号精确匹配（cases.id），与名称关键字 q 相互独立
  caseId: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((value) => value || undefined),
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((value) => value || undefined),
  tags: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((value) => value || undefined),
});

const TagsQuerySchema = z.object({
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

  // 静态路由注册在参数路由之前
  app.get('/api/cases/tags', async (request) => {
    const query = TagsQuerySchema.parse(request.query);
    return ok(await listCaseTags(app.db, query.suite));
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
