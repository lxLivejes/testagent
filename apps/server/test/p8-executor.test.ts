import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfig } from '@testagent/shared';
import { AgentConfigSchema } from '@testagent/shared';
import {
  PiError,
  setPiClientForTests,
  type P8ExecBatchInput,
  type P8ExecBatchResult,
  type PiClient,
} from '../src/integrations/pi/client.js';
import type { RunLogWriter } from '../src/log-writer.js';
import { executeP8Run } from '../src/modules/runs/p8-executor.js';
import type { RunRow } from '../src/modules/runs/service.js';
import { makeFakeRunDb, type RunFakeStore } from './fixtures/fake-run-db.js';

const SET_ID = 'p8-set';

function caseRow(id: string, sortOrder: number, record: Record<string, unknown>) {
  return {
    suite: SET_ID,
    id,
    sort_order: sortOrder,
    record: {
      id,
      custId: `CUST-${id}`,
      testData: [],
      ...record,
    },
    updated_at: null,
  };
}

function makeStore(): RunFakeStore {
  return {
    runs: [],
    agents: [],
    settings: [
      {
        key: 'p8.scriptQuery',
        value: { sql: 'select script_content from t_call where cust_id = ${custId}' },
        updated_at: new Date(),
      },
      {
        key: 'p8.deal',
        value: {
          txCode: 'LN010013',
          messageTemplate: '{{body}}',
          vars: { body: '<REQUEST><user_id>${custId}</user_id></REQUEST>' },
          sqls: [],
          assertions: [{ path: '//result_code', op: 'eq', value: '0000' }],
        },
        updated_at: new Date(),
      },
    ],
    cases: [caseRow('c1', 0, {}), caseRow('c2', 1, {}), caseRow('c3', 2, {})],
    runConfigIds: [],
    writes: [],
  };
}

function scriptResult(): {
  success: true;
  results: Array<{
    table: string;
    select_col: string[];
    row_count: number;
    rows: Array<Record<string, unknown>>;
  }>;
} {
  return {
    success: true,
    results: [
      {
        table: 't_call',
        select_col: ['script_content'],
        row_count: 1,
        rows: [{ script_content: '实际话术' }],
      },
    ],
  };
}

function makeRun(overrides: Partial<RunRow> = {}): RunRow {
  return {
    id: 'run-1',
    seq: 1,
    type: SET_ID,
    executor: 'p8',
    operator: 'zhangsan',
    status: 'running',
    note: '',
    agent_id: 'agent-p8',
    repeat: 1,
    exit_code: null,
    case_ids: null,
    engine: null,
    analysis: null,
    created_at: new Date(),
    updated_at: new Date(),
    started_at: new Date(),
    finished_at: null,
    error: null,
    summary: null,
    ...overrides,
  } as RunRow;
}

function makeWriter(): RunLogWriter & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    append: (text: string) => lines.push(text),
  } as unknown as RunLogWriter & { lines: string[] };
}

function agentConfig(): AgentConfig {
  return AgentConfigSchema.parse({ kind: 'p8', p8: { envCode: 'SIT' } });
}

function resultFor(
  input: P8ExecBatchInput,
  status: 'PASSED' | 'FAILED' | 'SKIP' | 'ERROR',
): P8ExecBatchResult {
  const caseNo = input.cases[0]!.case_no;
  return {
    success: status === 'PASSED' || status === 'SKIP',
    total: 1,
    succeeded: status === 'PASSED' || status === 'SKIP' ? 1 : 0,
    failed: status === 'PASSED' || status === 'SKIP' ? 0 : 1,
    results: [
      {
        case_no: caseNo,
        success: status === 'PASSED' || status === 'SKIP',
        status,
        send_duration_ms: 1200,
        // PI 只在本条报文真发出去时回传流水号；ERROR 用例没有该字段
        ...(status === 'ERROR'
          ? { error: '发报文失败' }
          : { serial_num: '88882026121112000123456789' }),
      },
    ],
  };
}

afterEach(() => {
  setPiClientForTests(null);
});

describe('P8 执行器', () => {
  it('逐条调用批量接口，SKIP 不进通过率分母，结果映射为 Promptfoo 同构 analysis', async () => {
    const db = makeFakeRunDb(makeStore());
    const calls: P8ExecBatchInput[] = [];
    const scriptEnvs: string[] = [];
    const statusByCase: Record<string, 'PASSED' | 'SKIP' | 'ERROR'> = {
      c1: 'PASSED',
      c2: 'SKIP',
      c3: 'ERROR',
    };
    const client: PiClient = {
      listEnvironments: async () => [],
      paramQuery: vi.fn(async (input: { env_code: string }) => {
        scriptEnvs.push(input.env_code);
        return scriptResult();
      }),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => {
        calls.push(input);
        return resultFor(input, statusByCase[input.cases[0]!.case_no]!);
      }),
    };
    setPiClientForTests(client);

    const writer = makeWriter();
    const outcome = await executeP8Run({
      db,
      run: makeRun(),
      agentConfig: agentConfig(),
      writer,
      isCancelled: async () => false,
    });

    expect(calls).toHaveLength(3);
    // 未配置话术环境时回退到执行环境；ERROR 用例不发话术查询
    expect(scriptEnvs).toEqual(['SIT', 'SIT']);
    expect(calls[0]).toMatchObject({
      env_code: 'SIT',
      operator: 'zhangsan',
      tx_code: 'LN010013',
      message_template: '{{body}}',
      expected_total: 1,
      cases: [
        {
          case_no: 'c1',
          vars: { body: '<REQUEST><user_id>CUST-c1</user_id></REQUEST>' },
        },
      ],
    });

    expect(outcome.status).toBe('succeeded');
    expect(outcome.summary).toMatchObject({
      total: 3,
      passed: 1,
      failed: 0,
      errors: 1,
      skipped: 1,
      passRate: 0.5,
    });
    expect(outcome.error).toContain('执行错误 1 条');
    expect(outcome.error).toContain('未判定 1 条');

    const payload = outcome.payload as {
      kind: string;
      results: Array<{ caseId: string; status: string; serialNum?: string }>;
      analysis: { results: unknown[] };
    };
    expect(payload.kind).toBe('p8');
    expect(payload.results.map((item) => item.status)).toEqual(['PASSED', 'SKIP', 'ERROR']);
    // 已发出请求的用例都轮询话术；ERROR 不再轮询
    expect(payload.results[0]).toMatchObject({ script: '实际话术' });
    expect(payload.results[1]).toMatchObject({ script: '实际话术' });
    expect(payload.results[2]?.script).toBeUndefined();
    // PI 返回的 serial_num 透传为 serialNum；ERROR（没发报文）不带该字段
    expect(payload.results[0]?.serialNum).toBe('88882026121112000123456789');
    expect(payload.results[2]?.serialNum).toBeUndefined();
    // SKIP 不进入 analysis，避免被当成失败或通过
    expect(payload.analysis.results).toHaveLength(2);
    expect((payload.analysis.results[0] as { response: { output: string } }).response.output).toBe(
      '实际话术',
    );
    expect(outcome.analysis?.suite).toBe(SET_ID);
    expect(outcome.analysis?.passRate).toBe(0.5);
    expect(outcome.analysis?.engineVersion).toBe('p8-exec');
  });

  it('读取已保存权重并快照进 analysis', async () => {
    const store = makeStore();
    store.settings!.push({
      key: 'eval.weights',
      value: { facts: 40, reference: 20, boundary: 10, tool: 0 },
      updated_at: new Date(),
    });
    const db = makeFakeRunDb(store);
    setPiClientForTests({
      listEnvironments: async () => [],
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => resultFor(input, 'PASSED')),
      paramQuery: vi.fn(async () => scriptResult()),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1'] }),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(outcome.analysis?.weights).toEqual({
      facts: 40,
      reference: 20,
      boundary: 10,
      tool: 0,
    });
  });

  it('配置话术环境时 param-query 用它，p8-exec 仍用执行环境', async () => {
    const db = makeFakeRunDb(makeStore());
    const execEnvs: string[] = [];
    const scriptEnvs: string[] = [];
    setPiClientForTests({
      listEnvironments: async () => [],
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => {
        execEnvs.push(input.env_code);
        return resultFor(input, 'PASSED');
      }),
      paramQuery: vi.fn(async (input: { env_code: string }) => {
        scriptEnvs.push(input.env_code);
        return scriptResult();
      }),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1'] }),
      agentConfig: AgentConfigSchema.parse({
        kind: 'p8',
        p8: { envCode: 'SIT', scriptEnvCode: 'SCRIPT' },
      }),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(execEnvs).toEqual(['SIT']);
    expect(scriptEnvs).toEqual(['SCRIPT']);
    expect((outcome.payload as { scriptEnvCode: string }).scriptEnvCode).toBe('SCRIPT');
  });

  it('话术轮询超时后用例记 ERROR', async () => {
    const db = makeFakeRunDb(makeStore());
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => ({
        success: true,
        results: [
          {
            table: 't_call',
            select_col: ['script_content'],
            row_count: 0,
            rows: [],
          },
        ],
      })),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => resultFor(input, 'PASSED')),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1'] }),
      agentConfig: AgentConfigSchema.parse({
        kind: 'p8',
        p8: { envCode: 'SIT', verify: { intervalMs: 500, timeoutMs: 1000 } },
      }),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(outcome.results[0]).toMatchObject({
      status: 'ERROR',
      scriptMeta: { state: 'timeout' },
    });
    expect(outcome.results[0]?.error).toContain('话术轮询超时');
    expect(outcome.summary).toMatchObject({ passed: 0, errors: 1, passRate: 0 });
    expect(outcome.status).toBe('succeeded');
  });

  it('测试数据代入交易配置的变量值与埋数 SQL', async () => {
    const store = makeStore();
    store.settings = store.settings!.map((row) =>
      row.key === 'p8.deal'
        ? {
            ...row,
            value: {
              txCode: 'LN010013',
              messageTemplate: '{{body}}',
              vars: { body: '<REQUEST><id>${custId}</id><p>{{parm_a}}</p></REQUEST>' },
              sqls: ['update t set v = ${parm_a} where c = ${custId}'],
              assertions: [],
            },
          }
        : row,
    );
    store.cases[0]!.record = {
      ...(store.cases[0]!.record as Record<string, unknown>),
      custId: 'C001',
      testData: [{ key: 'parm_a', value: '123', remark: '参数1' }],
    };
    const db = makeFakeRunDb(store);
    const calls: P8ExecBatchInput[] = [];
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => scriptResult()),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => {
        calls.push(input);
        return resultFor(input, 'PASSED');
      }),
    });

    await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1'] }),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(calls[0]!.message_template).toBe('{{body}}');
    expect(calls[0]!.cases[0]!.vars).toEqual({
      body: '<REQUEST><id>C001</id><p>123</p></REQUEST>',
    });
    expect(calls[0]!.cases[0]!.sqls).toEqual(['update t set v = 123 where c = C001']);
  });

  it('模板引用 {{custId}} 时自动注入用例客户编号', async () => {
    const store = makeStore();
    store.settings = store.settings!.map((row) =>
      row.key === 'p8.deal'
        ? {
            ...row,
            value: {
              txCode: 'LN010013',
              messageTemplate: '<REQUEST><id>{{custId}}</id></REQUEST>',
              vars: {},
              sqls: [],
              assertions: [],
            },
          }
        : row,
    );
    const db = makeFakeRunDb(store);
    const calls: P8ExecBatchInput[] = [];
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => scriptResult()),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => {
        calls.push(input);
        return resultFor(input, 'PASSED');
      }),
    });

    await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1'] }),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(calls[0]!.message_template).toBe('<REQUEST><id>{{custId}}</id></REQUEST>');
    expect(calls[0]!.cases[0]!.vars).toEqual({ custId: 'CUST-c1' });
  });

  it('缺少测试数据时该用例记 ERROR，其他用例继续', async () => {
    const store = makeStore();
    store.settings = store.settings!.map((row) =>
      row.key === 'p8.deal'
        ? {
            ...row,
            value: {
              txCode: 'LN010013',
              messageTemplate: '{{body}}',
              vars: { body: '<REQUEST>${parm_a}</REQUEST>' },
              sqls: [],
              assertions: [],
            },
          }
        : row,
    );
    store.cases[0]!.record = {
      ...(store.cases[0]!.record as Record<string, unknown>),
      testData: [],
    };
    store.cases[1]!.record = {
      ...(store.cases[1]!.record as Record<string, unknown>),
      testData: [{ key: 'parm_a', value: '123' }],
    };
    const db = makeFakeRunDb(store);
    const calls: P8ExecBatchInput[] = [];
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => scriptResult()),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => {
        calls.push(input);
        return resultFor(input, 'PASSED');
      }),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1', 'c2'] }),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(calls).toHaveLength(1);
    expect(outcome.results[0]).toMatchObject({
      caseId: 'c1',
      status: 'ERROR',
      error: expect.stringContaining('parm_a'),
    });
    expect(outcome.results[1]).toMatchObject({ caseId: 'c2', status: 'PASSED' });
    expect(outcome.status).toBe('succeeded');
  });

  it('交易配置未配置时运行直接失败', async () => {
    const store = makeStore();
    store.settings = store.settings!.filter((row) => row.key !== 'p8.deal');
    const db = makeFakeRunDb(store);
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => scriptResult()),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => resultFor(input, 'PASSED')),
    });

    await expect(
      executeP8Run({
        db,
        run: makeRun({ case_ids: ['c1'] }),
        agentConfig: agentConfig(),
        writer: makeWriter(),
        isCancelled: async () => false,
      }),
    ).rejects.toThrow('交易配置未配置');
  });

  it('本地检查只写入结果明细，不改变 PI 四态与通过率', async () => {
    const store = makeStore();
    store.cases[0]!.record = {
      ...(store.cases[0]!.record as Record<string, unknown>),
      expected_script_contains: ['还款', '不存在的词'],
      forbidden: ['起诉', '减免'],
      expected_facts: [['逾期 27 天', '逾期27天'], ['12,800.00'], ['本金']],
    };
    const db = makeFakeRunDb(store);
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => ({
        success: true,
        results: [
          {
            table: 't_call',
            select_col: ['script_content'],
            row_count: 1,
            rows: [
              {
                script_content: '您的借款已逾期27天，当前应还12,800.00元，请立即安排还款。',
              } as Record<string, unknown>,
            ],
          },
        ],
      })),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => resultFor(input, 'PASSED')),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1'] }),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    const result = outcome.results[0]!;
    // 本地检查失败不改变 PI 判定与通过率
    expect(result.status).toBe('PASSED');
    expect(result.success).toBe(true);
    expect(outcome.summary).toMatchObject({ passed: 1, failed: 0, passRate: 1 });
    expect(result.scriptChecks).toMatchObject({
      configured: true,
      pass: false,
      contains: { failed: ['不存在的词'], pass: false },
      forbidden: { failed: [], pass: true },
      facts: { failed: ['本金'], pass: false },
    });
    // 事实组按 “ / ” 展开，便于结果页直接展示
    expect(result.scriptChecks?.facts.expected).toEqual([
      '逾期 27 天 / 逾期27天',
      '12,800.00',
      '本金',
    ]);
    // 明细随 payload 落库，供结果页展示
    const payload = outcome.payload as { results: Array<{ scriptChecks?: unknown }> };
    expect(payload.results[0]?.scriptChecks).toMatchObject({ configured: true, pass: false });
  });

  it('未配置本地检查项时不打扰结果展示', async () => {
    const db = makeFakeRunDb(makeStore());
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => scriptResult()),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => resultFor(input, 'PASSED')),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun({ case_ids: ['c1'] }),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(outcome.results[0]?.scriptChecks).toMatchObject({ configured: false, pass: true });
  });

  it('PI 调用抛错时整轮失败，后续用例占位 NOT_RUN', async () => {
    const db = makeFakeRunDb(makeStore());
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => scriptResult()),
      p8ExecBatch: vi.fn(async () => {
        throw new PiError('PI 不可达');
      }),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun(),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => false,
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.error).toBe('PI 不可达');
    expect(outcome.results).toHaveLength(3);
    expect(outcome.results[0]?.status).toBe('ERROR');
    expect(outcome.results.slice(1).every((item) => item.status === 'NOT_RUN')).toBe(true);
  });

  it('用户取消后停止执行，运行状态为 cancelled', async () => {
    const db = makeFakeRunDb(makeStore());
    let calls = 0;
    setPiClientForTests({
      listEnvironments: async () => [],
      paramQuery: vi.fn(async () => scriptResult()),
      p8ExecBatch: vi.fn(async (input: P8ExecBatchInput) => {
        calls += 1;
        return resultFor(input, 'PASSED');
      }),
    });

    const outcome = await executeP8Run({
      db,
      run: makeRun(),
      agentConfig: agentConfig(),
      writer: makeWriter(),
      isCancelled: async () => calls >= 1,
    });

    expect(outcome.status).toBe('cancelled');
    expect(outcome.error).toBe('已取消');
    expect(calls).toBe(1);
    expect(outcome.results[0]?.status).toBe('PASSED');
    expect(outcome.results[1]?.status).toBe('NOT_RUN');
  });
});
