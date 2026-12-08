import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import { ZodError } from 'zod';
import { HttpError } from './http.js';
import { registerAgentRoutes } from './modules/agents/routes.js';
import { registerBaselineRoutes } from './modules/baselines/routes.js';
import { registerCaseRoutes } from './modules/cases/routes.js';
import { registerHealthRoutes } from './modules/health/routes.js';
import { registerRunRoutes } from './modules/runs/routes.js';

export interface BuildAppOptions {
  db: Kysely<Database>;
  logger?: boolean;
  apiToken?: string;
  webDist?: string;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Kysely<Database>;
  }
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? true });
  app.decorate('db', options.db);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        success: false,
        error: { message: '参数校验失败', issues: error.issues },
      });
    }
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({
        success: false,
        error: { message: error.message },
      });
    }
    const statusCode = (error as { statusCode?: number }).statusCode ?? 500;
    if (statusCode >= 500) request.log.error(error);
    const message = error instanceof Error ? error.message : String(error);
    return reply.code(statusCode).send({
      success: false,
      error: { message: statusCode >= 500 ? '服务内部错误' : message },
    });
  });

  if (options.apiToken) {
    const token = options.apiToken;
    app.addHook('onRequest', async (request, reply) => {
      if (!request.url.startsWith('/api/') || request.url.startsWith('/api/health')) return;
      if (request.headers.authorization !== `Bearer ${token}`) {
        reply.code(401).send({ success: false, error: { message: '未授权' } });
      }
    });
  }

  registerHealthRoutes(app);
  registerAgentRoutes(app);
  registerRunRoutes(app);
  registerCaseRoutes(app);
  registerBaselineRoutes(app);

  if (options.webDist && fs.existsSync(options.webDist)) {
    await app.register(fastifyStatic, { root: path.resolve(options.webDist), wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ success: false, error: { message: 'Not found' } });
    });
  }

  return app;
}
