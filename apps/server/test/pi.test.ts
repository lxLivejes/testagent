import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import { buildApp } from '../src/app';
import { createPiClient, PiError, setPiClientForTests } from '../src/integrations/pi/client.js';
import { assertP8Environment, resetPiEnvironmentCacheForTests } from '../src/modules/pi/service.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const PI_ROW = {
  id: 'env-1',
  code: 'SIT',
  name: 'SIT 环境',
  mode: 'p8_exec',
  enabled: true,
  sendConfig: { p8_sender_hosts: 'secret-host', p8_sender_user: 'secret-user' },
  targetDb: { type: 'mysql', host: '10.0.0.1', password: 'secret-pass' },
};

describe('PI 客户端', () => {
  it('环境列表只保留安全字段，不泄露 targetDb / sendConfig', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        success: true,
        data: [PI_ROW, { ...PI_ROW, code: 'DISABLED', enabled: false }],
      }),
    );
    const client = createPiClient(
      { baseUrl: 'http://pi.test', staticToken: 'token-1', timeoutMs: 1000 },
      fetchImpl as unknown as typeof fetch,
    );

    const environments = await client.listEnvironments();
    expect(environments).toEqual([
      { code: 'SIT', name: 'SIT 环境', mode: 'p8_exec', enabled: true, targetDbType: 'mysql' },
    ]);
    const serialized = JSON.stringify(environments);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('sendConfig');
    expect(serialized).not.toContain('password');

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://pi.test/api/envs?mode=p8_exec&enabled=true');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer token-1' });
  });

  it('并发请求只登录一次（避免 PI 会话互相踢掉）', async () => {
    let loginCalls = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/auth/login')) {
        loginCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse({ access_token: 'token-1', expires_in: 3600 });
      }
      return jsonResponse({ success: true, data: [] });
    });
    const client = createPiClient(
      { baseUrl: 'http://pi.test', username: 'bot', password: 'pw', timeoutMs: 1000 },
      fetchImpl as unknown as typeof fetch,
    );

    await Promise.all([
      client.listEnvironments(),
      client.listEnvironments(),
      client.listEnvironments(),
    ]);
    expect(loginCalls).toBe(1);
  });

  it('环境列表 401 时重登一次再重试', async () => {
    let loginCalls = 0;
    let envCalls = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/auth/login')) {
        loginCalls += 1;
        return jsonResponse({ access_token: `token-${loginCalls}`, expires_in: 3600 });
      }
      envCalls += 1;
      if (envCalls === 1) return new Response('', { status: 401 });
      return jsonResponse({ success: true, data: [] });
    });
    const client = createPiClient(
      { baseUrl: 'http://pi.test', username: 'bot', password: 'pw', timeoutMs: 1000 },
      fetchImpl as unknown as typeof fetch,
    );

    await expect(client.listEnvironments()).resolves.toEqual([]);
    expect(loginCalls).toBe(2);
  });

  it('PI 返回错误时抛 PiError 并带可读信息', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ success: false, error: '会话已失效，请重新登录' }, 401),
    );
    const client = createPiClient(
      { baseUrl: 'http://pi.test', staticToken: 'token-1', timeoutMs: 1000 },
      fetchImpl as unknown as typeof fetch,
    );

    await expect(client.listEnvironments()).rejects.toMatchObject({
      name: 'PiError',
      message: '会话已失效，请重新登录',
    } satisfies Partial<PiError>);
  });
});

describe('PI 环境接口', () => {
  afterEach(() => {
    resetPiEnvironmentCacheForTests();
    setPiClientForTests(null);
  });

  it('未配置 PI 时返回 503 而不是 500', async () => {
    setPiClientForTests(null);
    resetPiEnvironmentCacheForTests();
    const app = await buildApp({
      db: {} as unknown as Kysely<Database>,
      logger: false,
    });
    const res = await app.inject({ method: 'GET', url: '/api/pi/environments' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ success: false, error: 'INTERNAL_ERROR' });
    expect(res.json().message).toContain('PI 未配置');
    await app.close();
  });

  it('保存 P8 Agent 时校验环境：缓存未命中会强制刷新一次', async () => {
    let calls = 0;
    setPiClientForTests({
      listEnvironments: async () => {
        calls += 1;
        return calls === 1
          ? []
          : [
              {
                code: 'SIT',
                name: 'SIT 环境',
                mode: 'p8_exec',
                enabled: true,
                targetDbType: 'mysql',
              },
            ];
      },
    });
    resetPiEnvironmentCacheForTests();

    await expect(assertP8Environment('SIT')).resolves.toMatchObject({ code: 'SIT' });
    expect(calls).toBe(2);
  });

  it('保存 P8 Agent 时环境不存在返回 VALIDATION_ERROR', async () => {
    setPiClientForTests({ listEnvironments: async () => [] });
    resetPiEnvironmentCacheForTests();

    await expect(assertP8Environment('NOPE')).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
  });

  it('环境列表走缓存，refresh=1 强制刷新', async () => {
    let calls = 0;
    setPiClientForTests({
      listEnvironments: async () => {
        calls += 1;
        return [
          {
            code: 'SIT',
            name: 'SIT 环境',
            mode: 'p8_exec',
            enabled: true,
            targetDbType: 'mysql',
          },
        ];
      },
    });
    resetPiEnvironmentCacheForTests();
    const app = await buildApp({
      db: {} as unknown as Kysely<Database>,
      logger: false,
    });

    const first = await app.inject({ method: 'GET', url: '/api/pi/environments' });
    const second = await app.inject({ method: 'GET', url: '/api/pi/environments' });
    const refreshed = await app.inject({ method: 'GET', url: '/api/pi/environments?refresh=1' });

    expect(first.statusCode).toBe(200);
    expect(first.json().data.items).toEqual([
      { code: 'SIT', name: 'SIT 环境', mode: 'p8_exec', enabled: true, targetDbType: 'mysql' },
    ]);
    expect(second.statusCode).toBe(200);
    expect(calls).toBe(2); // 第一次 + refresh；第二次命中缓存
    expect(refreshed.statusCode).toBe(200);
    await app.close();
  });
});
