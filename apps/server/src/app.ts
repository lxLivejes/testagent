import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import { ZodError } from 'zod';
import { AppError, type ErrorCode } from './errors.js';
import { registerAgentRoutes } from './modules/agents/routes.js';
import { registerBaselineRoutes } from './modules/baselines/routes.js';
import { registerCaseRoutes } from './modules/cases/routes.js';
import { registerCaseSetRoutes } from './modules/case-sets/routes.js';
import { registerHealthRoutes, registerMetaRoutes } from './modules/health/routes.js';
import { registerPiRoutes } from './modules/pi/routes.js';
import { registerRunRoutes } from './modules/runs/routes.js';
import { registerSettingsRoutes } from './modules/settings/routes.js';
import { registerTrendRoutes } from './modules/trends/routes.js';
import { createAuthenticate } from './plugins/auth.js';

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

function zodMessage(error: ZodError): string {
  return error.issues
    .map((issue) => {
      const field = issue.path.join('.');
      return field ? `${field}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

function codeForStatus(statusCode: number): ErrorCode {
  if (statusCode === 400) return 'VALIDATION_ERROR';
  if (statusCode === 401) return 'UNAUTHORIZED';
  if (statusCode === 403) return 'FORBIDDEN';
  if (statusCode === 404) return 'NOT_FOUND';
  if (statusCode === 409) return 'CONFLICT';
  return 'INTERNAL_ERROR';
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? true });
  app.decorate('db', options.db);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        success: false,
        error: 'VALIDATION_ERROR',
        message: zodMessage(error),
      });
    }
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        success: false,
        error: error.code,
        message: error.message,
      });
    }

    const statusCode = (error as { statusCode?: number }).statusCode ?? 500;
    if (statusCode >= 500) request.log.error(error);
    return reply.code(statusCode).send({
      success: false,
      error: codeForStatus(statusCode),
      message:
        statusCode >= 500 ? '服务内部错误' : error instanceof Error ? error.message : String(error),
    });
  });

  registerHealthRoutes(app);

  // 除健康检查外的 API 统一挂鉴权；新路由注册到这个 scope 内即自动受保护
  await app.register(async (api) => {
    api.addHook('preHandler', createAuthenticate(options.apiToken));
    registerMetaRoutes(api);
    registerAgentRoutes(api);
    registerPiRoutes(api);
    registerRunRoutes(api);
    registerCaseSetRoutes(api);
    registerCaseRoutes(api);
    registerBaselineRoutes(api);
    registerTrendRoutes(api);
    registerSettingsRoutes(api);
  });

  const webDist = options.webDist ? path.resolve(options.webDist) : null;
  if (webDist && fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false });
  }

  app.setNotFoundHandler((request, reply) => {
    if (webDist && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({
      success: false,
      error: 'NOT_FOUND',
      message: '接口不存在',
    });
  });

  return app;
}
