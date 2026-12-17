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

describe('配置接口：质量分维度权重', () => {
  let store: RunFakeStore;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    store = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    app = await buildApp({ db: makeFakeRunDb(store), logger: false });
  });

  afterAll(async () => {
    await app.close();
  });

  it('未保存时返回内置默认权重', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/settings/weights' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      success: true,
      data: {
        weights: { facts: 25, reference: 25, boundary: 10, tool: 5 },
        isDefault: true,
        updatedAt: null,
      },
    });
  });

  it('权重之和为零返回 VALIDATION_ERROR', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings/weights',
      payload: { facts: 0, reference: 0, boundary: 0, tool: 0 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('VALIDATION_ERROR');
    expect(res.json().message).toContain('权重之和');
  });

  it('负数与小数权重返回 VALIDATION_ERROR', async () => {
    const negative = await app.inject({
      method: 'PUT',
      url: '/api/settings/weights',
      payload: { facts: -1, reference: 25, boundary: 10, tool: 5 },
    });
    expect(negative.statusCode).toBe(400);
    expect(negative.json().message).toContain('负');

    const decimal = await app.inject({
      method: 'PUT',
      url: '/api/settings/weights',
      payload: { facts: 25.5, reference: 25, boundary: 10, tool: 5 },
    });
    expect(decimal.statusCode).toBe(400);
    expect(decimal.json().message).toContain('整数');
  });

  it('保存自定义权重后生效，删除后恢复默认', async () => {
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/weights',
      payload: { facts: 40, reference: 20, boundary: 10, tool: 0 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      weights: { facts: 40, reference: 20, boundary: 10, tool: 0 },
      isDefault: false,
    });

    const read = await app.inject({ method: 'GET', url: '/api/settings/weights' });
    expect(read.json().data.weights).toEqual({ facts: 40, reference: 20, boundary: 10, tool: 0 });

    const reset = await app.inject({ method: 'DELETE', url: '/api/settings/weights' });
    expect(reset.json().data).toMatchObject({
      weights: { facts: 25, reference: 25, boundary: 10, tool: 5 },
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
});

describe('配置接口：全局话术词库', () => {
  it('保存时去空去重，读取与清空', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const empty = await app.inject({ method: 'GET', url: '/api/settings/script-rules' });
    expect(empty.json().data).toEqual({
      mustContain: [],
      forbidden: [],
      configured: false,
      updatedAt: null,
    });

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-rules',
      payload: {
        mustContain: [' 逾期金额 ', '逾期金额', ''],
        forbidden: ['保证下款', '保证下款', '暴力催收'],
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      mustContain: ['逾期金额'],
      forbidden: ['保证下款', '暴力催收'],
      configured: true,
    });

    const read = await app.inject({ method: 'GET', url: '/api/settings/script-rules' });
    expect(read.json().data.mustContain).toEqual(['逾期金额']);
    expect(read.json().data.forbidden).toEqual(['保证下款', '暴力催收']);

    // 两项都为空等同于未配置：删除记录，前端回到未配置状态
    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-rules',
      payload: { mustContain: [], forbidden: [] },
    });
    expect(cleared.json().data).toEqual({
      mustContain: [],
      forbidden: [],
      configured: false,
      updatedAt: null,
    });
    expect(store.settings).toEqual([]);

    await app.close();
  });

  it('单个词超长返回 VALIDATION_ERROR，DELETE 清空', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-rules',
      payload: { mustContain: ['x'.repeat(201)], forbidden: [] },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toBe('VALIDATION_ERROR');
    expect(invalid.json().message).toContain('200');

    await app.inject({
      method: 'PUT',
      url: '/api/settings/script-rules',
      payload: { mustContain: ['逾期'], forbidden: ['保证下款'] },
    });
    const reset = await app.inject({ method: 'DELETE', url: '/api/settings/script-rules' });
    expect(reset.json().data).toEqual({
      mustContain: [],
      forbidden: [],
      configured: false,
      updatedAt: null,
    });

    await app.close();
  });
});

describe('配置接口：对话 API 话术字段配置', () => {
  it('保存时去空去重并保持顺序，读取、清空与 DELETE', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const empty = await app.inject({ method: 'GET', url: '/api/settings/script-fields' });
    expect(empty.json().data).toEqual({ fields: [], configured: false, updatedAt: null });

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-fields',
      payload: {
        fields: [
          { field: ' coll1 ', remark: ' 第一段 ' },
          { field: 'coll2', remark: '   ' },
          { field: 'coll1', remark: '重复字段' },
          { field: 'coll3' },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      fields: [{ field: 'coll1', remark: '第一段' }, { field: 'coll2' }, { field: 'coll3' }],
      configured: true,
    });

    const read = await app.inject({ method: 'GET', url: '/api/settings/script-fields' });
    expect(read.json().data.fields.map((item: { field: string }) => item.field)).toEqual([
      'coll1',
      'coll2',
      'coll3',
    ]);

    // 空字段列表等同于未配置：删除记录，前端回到未配置状态
    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-fields',
      payload: { fields: [] },
    });
    expect(cleared.json().data).toEqual({ fields: [], configured: false, updatedAt: null });
    expect(store.settings).toEqual([]);

    await app.inject({
      method: 'PUT',
      url: '/api/settings/script-fields',
      payload: { fields: [{ field: 'coll1' }] },
    });
    const reset = await app.inject({ method: 'DELETE', url: '/api/settings/script-fields' });
    expect(reset.json().data).toEqual({ fields: [], configured: false, updatedAt: null });

    await app.close();
  });

  it('空字段名、超长字段名与备注返回 VALIDATION_ERROR', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const blank = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-fields',
      payload: { fields: [{ field: '   ' }] },
    });
    expect(blank.statusCode).toBe(400);
    expect(blank.json().error).toBe('VALIDATION_ERROR');
    expect(blank.json().message).toContain('字段名');

    const longField = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-fields',
      payload: { fields: [{ field: 'x'.repeat(101) }] },
    });
    expect(longField.statusCode).toBe(400);
    expect(longField.json().message).toContain('100');

    const longRemark = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-fields',
      payload: { fields: [{ field: 'coll1', remark: 'x'.repeat(201) }] },
    });
    expect(longRemark.statusCode).toBe(400);
    expect(longRemark.json().message).toContain('200');

    await app.close();
  });
});

describe('配置接口：客户标签策略配置', () => {
  it('默认空配置；保存时去空格、支持自定义指标增删改，清空后恢复未配置', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const empty = await app.inject({ method: 'GET', url: '/api/settings/script-strategies' });
    expect(empty.json().data).toEqual({ strategies: [], configured: false, updatedAt: null });

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: {
        strategies: [
          {
            customerTag: ' 套贷骗贷 ',
            indicators: [
              { name: ' 催收类型 ', value: ' 电话（适用）、上门（适用）、诉讼（主要） ' },
              { name: '施压强度', value: '强硬施压' },
              { name: '自定义指标', value: '自定义内容' },
            ],
          },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      strategies: [
        {
          customerTag: '套贷骗贷',
          indicators: [
            { name: '催收类型', value: '电话（适用）、上门（适用）、诉讼（主要）' },
            { name: '施压强度', value: '强硬施压' },
            { name: '自定义指标', value: '自定义内容' },
          ],
        },
      ],
      configured: true,
    });

    const read = await app.inject({ method: 'GET', url: '/api/settings/script-strategies' });
    expect(read.json().data.strategies).toHaveLength(1);

    // 空列表等同于未配置：删除记录，前端回到未配置状态
    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: { strategies: [] },
    });
    expect(cleared.json().data).toEqual({ strategies: [], configured: false, updatedAt: null });
    expect(store.settings).toEqual([]);

    await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: {
        strategies: [
          { customerTag: '完全失联', indicators: [{ name: '施压强度', value: '强硬施压' }] },
        ],
      },
    });
    const reset = await app.inject({ method: 'DELETE', url: '/api/settings/script-strategies' });
    expect(reset.json().data).toEqual({ strategies: [], configured: false, updatedAt: null });

    await app.close();
  });

  it('空客户标签、空指标、重复标签与重复指标名称返回 VALIDATION_ERROR', async () => {
    const store: RunFakeStore = { runs: [], agents: [], cases: [], runConfigIds: [], writes: [] };
    const app = await buildApp({ db: makeFakeRunDb(store), logger: false });

    const blankTag = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: {
        strategies: [{ customerTag: '   ', indicators: [{ name: '施压强度', value: '强硬施压' }] }],
      },
    });
    expect(blankTag.statusCode).toBe(400);
    expect(blankTag.json().error).toBe('VALIDATION_ERROR');
    expect(blankTag.json().message).toContain('客户标签');

    const noIndicators = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: { strategies: [{ customerTag: '套贷骗贷', indicators: [] }] },
    });
    expect(noIndicators.statusCode).toBe(400);
    expect(noIndicators.json().message).toContain('至少配置一个指标');

    const blankValue = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: {
        strategies: [{ customerTag: '套贷骗贷', indicators: [{ name: '施压强度', value: ' ' }] }],
      },
    });
    expect(blankValue.statusCode).toBe(400);
    expect(blankValue.json().message).toContain('指标内容');

    const duplicateTag = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: {
        strategies: [
          { customerTag: '套贷骗贷', indicators: [{ name: '施压强度', value: '强硬施压' }] },
          { customerTag: '套贷骗贷', indicators: [{ name: '施压强度', value: '强硬施压' }] },
        ],
      },
    });
    expect(duplicateTag.statusCode).toBe(400);
    expect(duplicateTag.json().message).toContain('客户标签重复');

    const duplicateName = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-strategies',
      payload: {
        strategies: [
          {
            customerTag: '套贷骗贷',
            indicators: [
              { name: '施压强度', value: '强硬施压' },
              { name: '施压强度', value: '柔性施压' },
            ],
          },
        ],
      },
    });
    expect(duplicateName.statusCode).toBe(400);
    expect(duplicateName.json().message).toContain('指标名称重复');

    await app.close();
  });
});
