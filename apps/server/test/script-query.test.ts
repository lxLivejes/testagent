import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import { buildApp } from '../src/app';
import { setPiClientForTests, type PiClient } from '../src/integrations/pi/client.js';
import { buildParamQuery, parseScriptQuery } from '../src/modules/script-query/parser.js';
import { pollScript } from '../src/modules/script-query/service.js';
import { makeFakeRunDb, type RunFakeStore } from './fixtures/fake-run-db.js';

function fakeClient(paramQuery: PiClient['paramQuery']): PiClient {
  return {
    listEnvironments: async () => [],
    p8ExecBatch: async () => {
      throw new Error('not used in script query tests');
    },
    paramQuery,
  };
}

function rowsResponse(rows: Array<Record<string, unknown>>) {
  return {
    success: true,
    results: [
      {
        table: 't_call',
        select_col: ['script_content'],
        row_count: rows.length,
        rows,
      },
    ],
  };
}

afterEach(() => {
  setPiClientForTests(null);
});

describe('话术查询 SQL 解析', () => {
  it('支持 ${custId} 与额外等值条件', () => {
    const parsed = parseScriptQuery(
      "select script_content from t_call where cust_id = ${custId} and status = 'SUCCESS'",
    );
    expect(parsed).toMatchObject({ table: 't_call', selectCol: 'script_content' });
    expect(buildParamQuery(parsed, 'C001')).toEqual({
      table: 't_call',
      where: { cust_id: 'C001', status: 'SUCCESS' },
      select_col: ['script_content'],
    });
  });

  it('拒绝 order by / limit / join / 多语句 / 无占位符', () => {
    expect(() => parseScriptQuery('select a from t where id = 1')).toThrow(/\$\{custId\}/);
    expect(() =>
      parseScriptQuery('select a from t where cust_id = ${custId} order by id desc'),
    ).toThrow(/order by/);
    expect(() => parseScriptQuery('select a from t where cust_id = ${custId} limit 1')).toThrow(
      /limit/,
    );
    expect(() =>
      parseScriptQuery('select a from t join x on x.id = t.id where id = ${custId}'),
    ).toThrow(/单表|join/);
    expect(() =>
      parseScriptQuery('select a from t where cust_id = ${custId}; drop table t'),
    ).toThrow(/分号/);
  });

  it('拒绝多列 / 函数 / schema 前缀', () => {
    expect(() => parseScriptQuery('select a, b from t where cust_id = ${custId}')).toThrow(
      /单列|列名/,
    );
    expect(() => parseScriptQuery('select count(a) from t where cust_id = ${custId}')).toThrow(
      /列名|单表/,
    );
    expect(() => parseScriptQuery('select a from schema.t where cust_id = ${custId}')).toThrow(
      /表名/,
    );
  });
});

describe('话术轮询', () => {
  it('前几次没数据，取到非空话术后停止并返回尝试次数', async () => {
    let calls = 0;
    setPiClientForTests(
      fakeClient(async () => {
        calls += 1;
        return calls < 3 ? rowsResponse([]) : rowsResponse([{ script_content: '实际话术' }]);
      }),
    );

    const outcome = await pollScript({
      sql: 'select script_content from t_call where cust_id = ${custId}',
      custId: 'C001',
      envCode: 'SIT',
      intervalMs: 500,
      timeoutMs: 2000,
      isCancelled: async () => false,
    });

    expect(outcome).toMatchObject({ state: 'ready', script: '实际话术', attempts: 3 });
  });

  it('超时返回 timeout，不把空话术当成功', async () => {
    setPiClientForTests(fakeClient(async () => rowsResponse([])));

    const outcome = await pollScript({
      sql: 'select script_content from t_call where cust_id = ${custId}',
      custId: 'C001',
      envCode: 'SIT',
      intervalMs: 1,
      timeoutMs: 20,
      isCancelled: async () => false,
    });

    expect(outcome.state).toBe('timeout');
    expect(outcome.script).toBe('');
  });

  it('连续 3 次查询失败直接收口为 error', async () => {
    setPiClientForTests(
      fakeClient(async () => {
        throw new Error('数据库连接失败');
      }),
    );

    const outcome = await pollScript({
      sql: 'select script_content from t_call where cust_id = ${custId}',
      custId: 'C001',
      envCode: 'SIT',
      intervalMs: 1,
      timeoutMs: 10_000,
      isCancelled: async () => false,
    });

    expect(outcome.state).toBe('error');
    expect(outcome.attempts).toBe(3);
    expect(outcome.error).toContain('数据库连接失败');
  });

  it('取消时不发查询', async () => {
    const paramQuery = vi.fn(async () => rowsResponse([]));
    setPiClientForTests(fakeClient(paramQuery));

    const outcome = await pollScript({
      sql: 'select script_content from t_call where cust_id = ${custId}',
      custId: 'C001',
      envCode: 'SIT',
      intervalMs: 1,
      timeoutMs: 1000,
      isCancelled: async () => true,
    });

    expect(outcome.state).toBe('cancelled');
    expect(paramQuery).not.toHaveBeenCalled();
  });
});

describe('话术查询配置接口', () => {
  it('保存时校验 SQL，读取与清除正常', async () => {
    const store: RunFakeStore = {
      runs: [],
      agents: [],
      cases: [],
      runConfigIds: [],
      writes: [],
    };
    const app = await buildApp({
      db: makeFakeRunDb(store) as unknown as Kysely<Database>,
      logger: false,
    });

    const empty = await app.inject({ method: 'GET', url: '/api/settings/script-query' });
    expect(empty.json().data).toMatchObject({ sql: '', configured: false, updatedAt: null });

    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-query',
      payload: { sql: 'select * from t where cust_id = ${custId}' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().message).toContain('话术列名');

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings/script-query',
      payload: { sql: 'select script_content from t_call where cust_id = ${custId}' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.configured).toBe(true);

    const read = await app.inject({ method: 'GET', url: '/api/settings/script-query' });
    expect(read.json().data.sql).toContain('script_content');

    const reset = await app.inject({ method: 'DELETE', url: '/api/settings/script-query' });
    expect(reset.json().data).toMatchObject({ sql: '', configured: false });
    await app.close();
  });
});
