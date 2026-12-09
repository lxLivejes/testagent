import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import { buildApp } from '../src/app';
import { makeFakeRunDb } from './fixtures/fake-run-db.js';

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

describe('运行接口契约（fake db）', () => {
  const TOKEN = 'test-token';
  let store: import('./fixtures/fake-run-db.js').RunFakeStore;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    store = {
      runs: [],
      agents: [
        {
          id: 'agent-1',
          name: '测试 Agent',
          config: {
            baseUrl: 'http://127.0.0.1:1',
            response: { format: 'sse', timeoutMs: 180000 },
            auth: { type: 'none' },
          },
          created_at: new Date(),
          updated_at: new Date(),
        },
      ],
      cases: [
        {
          suite: 'smoke',
          id: 'smoke-1',
          sort_order: 0,
          record: { query: 'q', expected_contains: ['a'], forbidden: [] },
          updated_at: null,
        },
        {
          suite: 'smoke',
          id: 'smoke-2',
          sort_order: 1,
          record: { query: 'q', expected_contains: ['b'], forbidden: [] },
          updated_at: null,
        },
        {
          suite: 'smoke',
          id: 'smoke-3',
          sort_order: 2,
          record: { query: 'q', expected_contains: ['c'], forbidden: [] },
          updated_at: null,
        },
      ],
      runConfigIds: [],
      writes: [],
    };
    app = await buildApp({
      db: makeFakeRunDb(store),
      logger: false,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('发起 Promptfoo 评测未选 Agent 返回 VALIDATION_ERROR', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { type: 'promptfoo', note: '' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('VALIDATION_ERROR');
    expect(res.json().message).toContain('agentId');
  });

  it('发起 Promptfoo 评测（agentId 存在）返回 201', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        type: 'promptfoo',
        agentId: 'agent-1',
        note: '测试',
        repeat: 1,
        caseIds: ['smoke-1'],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().success).toBe(true);
    expect(res.json().data.id).toBeTruthy();
    expect(res.json().data.caseIds).toEqual(['smoke-1']);
  });

  it('运行详情不存在返回 NOT_FOUND', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs/not-exist' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
  });

  it('配置读取不存在运行返回 NOT_FOUND', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs/not-exist/config' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
  });

  it('运行分析：无结果返回 NOT_FOUND', async () => {
    store.runs.push({
      id: 'run-no-result',
      type: 'promptfoo',
      status: 'succeeded',
      note: '',
      agent_id: null,
      repeat: 1,
      exit_code: 0,
      case_ids: [],
      engine: 'promptfoo',
      summary: null,
      error: null,
      created_at: new Date(),
      updated_at: new Date(),
      started_at: null,
      finished_at: null,
    });
    const res = await app.inject({ method: 'GET', url: '/api/runs/run-no-result/analysis' });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toContain('暂无结果');
  });

  it('设置基线并在分析结果中返回对比', async () => {
    store.runs.push({
      id: 'run-base',
      type: 'promptfoo',
      status: 'succeeded',
      note: '基线运行',
      agent_id: null,
      repeat: 1,
      exit_code: 0,
      case_ids: [],
      engine: 'promptfoo',
      summary: null,
      error: null,
      created_at: new Date(),
      updated_at: new Date(),
      started_at: null,
      finished_at: null,
    });
    store.runResults = [
      {
        run_id: 'run-base',
        result: {
          results: {
            version: '0.127.0',
            results: [
              {
                success: true,
                testCase: {
                  metadata: { id: 'smoke-1', suite: 'smoke', severity: 'P0', tags: ['smoke'] },
                },
                gradingResult: {
                  componentResults: [
                    { score: 1, assertion: { type: 'javascript', metric: 'contains' } },
                  ],
                },
              },
            ],
          },
        },
        created_at: new Date(),
      },
    ];

    const created = await app.inject({ method: 'POST', url: '/api/runs/run-base/baseline' });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.type).toBe('smoke');

    const analysis = await app.inject({ method: 'GET', url: '/api/runs/run-base/analysis' });
    expect(analysis.statusCode).toBe(200);
    const data = analysis.json().data;
    expect(data.available).toBe(true);
    expect(data.baseline.type).toBe('smoke');
    expect(data.comparison.counts.samePass).toBe(1);

    const detail = await app.inject({ method: 'GET', url: '/api/baselines/smoke' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.type).toBe('smoke');

    const removed = await app.inject({ method: 'DELETE', url: '/api/baselines/smoke' });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.type).toBe('smoke');
  });

  it('趋势接口：默认 30 天，days 超范围返回 VALIDATION_ERROR', async () => {
    const okRes = await app.inject({ method: 'GET', url: '/api/trends' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data.points).toEqual([]);

    const bad = await app.inject({ method: 'GET', url: '/api/trends?days=0' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('VALIDATION_ERROR');
  });

  it('用例趋势接口：suite 必填，返回用例字典与运行点', async () => {
    const okRes = await app.inject({ method: 'GET', url: '/api/trends/cases?suite=smoke' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data).toEqual({ cases: [], points: [] });

    const missing = await app.inject({ method: 'GET', url: '/api/trends/cases' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe('VALIDATION_ERROR');
    expect(missing.json().message).toContain('suite');
  });

  it('meta 返回 suite 列表与 Promptfoo 启用状态', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.suites).toEqual(['smoke', 'collection-agent']);
    expect(data.promptfooEnabled).toBe(true);
    expect(data.types.map((t: { id: string }) => t.id)).toContain('promptfoo');
    expect(data.types.map((t: { id: string }) => t.id)).toContain('collection-agent');
    expect(
      data.types.find((t: { id: string; suite?: string }) => t.id === 'collection-agent')?.suite,
    ).toBe('collection-agent');
  });
});
