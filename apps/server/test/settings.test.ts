import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_JUDGE_PROMPT } from '@testagent/shared';
import { buildApp } from '../src/app';
import { makeFakeRunDb, type RunFakeStore } from './fixtures/fake-run-db.js';

describe('配置接口：LLM judge 提示词', () => {
  let store: RunFakeStore;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    store = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    app = await buildApp({ db: makeFakeRunDb(store), logger: false });
  });

  afterAll(async () => {
    await app.close();
  });

  it('未保存时返回内置默认提示词', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/settings/judge' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      success: true,
      data: {
        systemPrompt: DEFAULT_JUDGE_PROMPT,
        isDefault: true,
        updatedAt: null,
      },
    });
  });

  it('空提示词返回 VALIDATION_ERROR', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings/judge',
      payload: { systemPrompt: '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('VALIDATION_ERROR');
    expect(res.json().message).toContain('提示词');
  });

  it('保存自定义提示词后生效，删除后恢复默认', async () => {
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/judge',
      payload: { systemPrompt: '自定义评审规则' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      systemPrompt: '自定义评审规则',
      isDefault: false,
    });

    const read = await app.inject({ method: 'GET', url: '/api/settings/judge' });
    expect(read.json().data.systemPrompt).toBe('自定义评审规则');

    const reset = await app.inject({ method: 'DELETE', url: '/api/settings/judge' });
    expect(reset.json().data).toMatchObject({
      systemPrompt: DEFAULT_JUDGE_PROMPT,
      isDefault: true,
    });
    expect(store.settings).toEqual([]);
  });
});

describe('配置接口：P8 交易配置', () => {
  it('保存、读取与清除全局交易配置', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const empty = await app.inject({ method: 'GET', url: '/api/settings/p8-deal' });
    expect(empty.json().data).toEqual({ configured: false, config: null, updatedAt: null });

    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/settings/p8-deal',
      payload: { txCode: 'LN010013', messageTemplate: '{{body}}', vars: {} },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().message).toContain('变量缺少模板占位符');

    const both = await app.inject({
      method: 'PUT',
      url: '/api/settings/p8-deal',
      payload: {
        txCode: 'LN010013',
        message: '<REQUEST/>',
        messageTemplate: '{{body}}',
        vars: { body: 'x' },
      },
    });
    expect(both.statusCode).toBe(400);
    expect(both.json().message).toContain('二选一');

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/p8-deal',
      payload: {
        txCode: 'LN010013',
        messageTemplate: '{{body}}',
        vars: { body: '<abc>${parm_a}<abc/>' },
        sqls: ['update t set v = ${parm_a} where c = ${custId}'],
        assertions: [{ path: '//result_code', op: 'eq', value: '0000' }],
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      configured: true,
      config: {
        txCode: 'LN010013',
        messageTemplate: '{{body}}',
        vars: { body: '<abc>${parm_a}<abc/>' },
        sqls: ['update t set v = ${parm_a} where c = ${custId}'],
      },
    });

    const read = await app.inject({ method: 'GET', url: '/api/settings/p8-deal' });
    expect(read.json().data.config.txCode).toBe('LN010013');

    const reset = await app.inject({ method: 'DELETE', url: '/api/settings/p8-deal' });
    expect(reset.json().data).toEqual({ configured: false, config: null, updatedAt: null });
    await app.close();
  });

  it('模板直接引用 {{custId}} 时允许变量为空', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/p8-deal',
      payload: { txCode: 'T1', messageTemplate: '<id>{{custId}}</id>', vars: {} },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.config.messageTemplate).toBe('<id>{{custId}}</id>');

    await app.close();
  });
});
