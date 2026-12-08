import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import { buildApp } from '../src/app';

const TOKEN = 'test-token';

describe('API 契约', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp({
      db: {} as unknown as Kysely<Database>,
      logger: false,
      apiToken: TOKEN,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('未鉴权访问受保护接口返回 UNAUTHORIZED 包络', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({
      success: false,
      error: 'UNAUTHORIZED',
      message: '未授权',
    });
  });

  it('参数校验失败返回 VALIDATION_ERROR 包络', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('VALIDATION_ERROR');
    expect(body.message).toContain('name');
  });

  it('未知接口返回 NOT_FOUND 包络', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/not-exists' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      success: false,
      error: 'NOT_FOUND',
      message: '接口不存在',
    });
  });

  it('健康检查不经过鉴权，数据库不可用时返回 503', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      success: false,
      error: 'INTERNAL_ERROR',
      message: '数据库不可用',
    });
  });
});
