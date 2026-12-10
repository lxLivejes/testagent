import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { makeFakeRunDb, type RunFakeStore } from './fixtures/fake-run-db.js';

function baseStore(): RunFakeStore {
  return {
    runs: [],
    agents: [
      {
        id: 'agent-chat',
        name: '对话 Agent',
        config: {
          kind: 'chat',
          baseUrl: 'http://127.0.0.1:1',
          auth: { type: 'none' },
          response: { format: 'agui' },
        },
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 'agent-p8',
        name: 'P8 Agent',
        config: {
          kind: 'p8',
          p8: { envCode: 'SIT' },
          auth: { type: 'none' },
          response: { format: 'sse' },
        },
        created_at: new Date(),
        updated_at: new Date(),
      },
    ],
    caseSets: [
      {
        id: 'collection-agent',
        name: '催收话术评测',
        kind: 'promptfoo',
        description: '',
        created_at: new Date('2026-01-01T00:00:00Z'),
        updated_at: new Date('2026-01-01T00:00:00Z'),
      },
    ],
    cases: [
      {
        suite: 'p8-set',
        id: 'p8-1',
        sort_order: 0,
        record: {
          id: 'p8-1',
          custId: 'C001',
          txCode: 'LN010013',
          message: '<REQUEST/>',
          sqls: [],
          assertions: [],
        },
        updated_at: null,
      },
    ],
    runConfigIds: [],
    writes: [],
  };
}

describe('评测集与 P8 运行创建', () => {
  let store: RunFakeStore;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    store = baseStore();
    app = await buildApp({ db: makeFakeRunDb(store), logger: false });
  });

  it('创建 P8 评测集后 meta 能读到', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/case-sets',
      payload: { name: '额度准入回归', kind: 'p8', description: '测试' },
    });
    expect(created.statusCode).toBe(201);
    const set = created.json().data as { id: string; kind: string };
    expect(set.kind).toBe('p8');

    const meta = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(meta.json().data.types.map((item: { id: string }) => item.id)).toContain(set.id);
    expect(meta.json().data.suites).toContain(set.id);
  });

  it('暂不允许新建 promptfoo 评测集', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/case-sets',
      payload: { name: '重复对话集', kind: 'promptfoo' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('内置 collection-agent');
  });

  it('P8 评测集发起运行：Agent 必须是 p8，executor/operator 落库', async () => {
    store.caseSets!.push({
      id: 'p8-set',
      name: 'P8 回归',
      kind: 'p8',
      description: '',
      created_at: new Date(),
      updated_at: new Date(),
    });

    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: { type: 'p8-set', agentId: 'agent-chat', repeat: 1 },
    });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().message).toContain('P8 类型');

    const created = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: {
        type: 'p8-set',
        agentId: 'agent-p8',
        operator: 'zhangsan',
        caseIds: ['p8-1'],
        repeat: 1,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().data).toMatchObject({
      type: 'p8-set',
      executor: 'p8',
      operator: 'zhangsan',
    });
  });

  it('P8 用例必须关联已存在的评测集', async () => {
    store.caseSets!.push({
      id: 'p8-set-2',
      name: 'P8 回归 2',
      kind: 'p8',
      description: '',
      created_at: new Date(),
      updated_at: new Date(),
    });
    const ok = await app.inject({
      method: 'POST',
      url: '/api/cases',
      payload: {
        suite: 'p8-set-2',
        record: {
          id: 'p8-2',
          custId: 'C002',
          txCode: 'LN010013',
          message: '<REQUEST/>',
          sqls: [],
          assertions: [],
        },
      },
    });
    expect(ok.statusCode).toBe(201);

    const bad = await app.inject({
      method: 'POST',
      url: '/api/cases',
      payload: {
        suite: 'missing-set',
        record: { id: 'x', custId: 'C', txCode: 'T', message: '<R/>' },
      },
    });
    expect(bad.statusCode).toBe(400);
  });
});
