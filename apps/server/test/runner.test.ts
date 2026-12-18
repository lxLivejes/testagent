import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { makeFakeRunDb, type RunFakeStore } from './fixtures/fake-run-db.js';
import { runner } from '../src/runner.js';
import { env } from '../src/env.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-promptfoo.cjs', import.meta.url));

const agentRow: RunFakeStore['agents'][number] = {
  id: 'agent-1',
  name: '测试 Agent',
  config: {
    baseUrl: 'http://127.0.0.1:1',
    response: { format: 'agui', timeoutMs: 100 },
    auth: { type: 'none' },
  },
  created_at: new Date(),
  updated_at: new Date(),
};

const collectionCases = [
  { id: 'col-1', record: { query: '第一个问题', forbidden: ['密码'] } },
  { id: 'col-2', record: { query: '第二个问题', forbidden: ['密码'] } },
  { id: 'col-3', record: { query: '第三个问题', forbidden: ['密码'] } },
];

/** 传 extraCases 时用它替换默认用例，便于配置生成测试只保留自己声明的数据 */
function makeStore(extraCases: RunFakeStore['cases'] = []) {
  const cases = extraCases.length
    ? extraCases
    : collectionCases.map((c) => ({
        ...c,
        suite: 'collection-agent',
        sort_order: 0,
        updated_at: null,
      }));
  // 用例所属 suite 都是 case_sets id；配置生成会校验 kind=promptfoo
  const caseSets = [...new Set(cases.map((c) => c.suite))].map((id) => ({
    id,
    name: id,
    kind: 'promptfoo',
    description: '',
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
  }));
  const store: RunFakeStore = {
    runs: [],
    agents: [agentRow],
    caseSets,
    cases,
    runConfigIds: [],
    writes: [],
  };
  const db = makeFakeRunDb(store);
  return { db, store };
}

function makeRunRow(
  id: string,
  status = 'queued',
  agentId = 'agent-1',
  type = 'collection-agent',
  caseIds = ['col-1'],
): RunFakeStore['runs'][number] {
  return {
    id,
    seq: 1,
    type,
    executor: type === 'collection-agent' ? null : 'promptfoo',
    status,
    note: '测试运行',
    agent_id: agentId,
    repeat: 1,
    exit_code: null,
    case_ids: caseIds,
    engine: null,
    summary: null,
    error: null,
    created_at: new Date(),
    updated_at: new Date(),
    started_at: null,
    finished_at: null,
  };
}

async function waitForStatus(
  db: ReturnType<typeof makeFakeRunDb>,
  id: string,
  timeoutMs = 1500,
): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const row = await db.selectFrom('runs').selectAll().where('id', '=', id).executeTakeFirst();
    if (row?.status && row.status !== 'queued' && row.status !== 'running') {
      return row.status;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return 'timeout';
}

/** 状态先于 RunLogWriter.close() 落库，日志写入需要等一拍 */
async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!check() && Date.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('Promptfoo Runner', () => {
  beforeEach(() => {
    process.env.PROMPTFOO_BIN = FIXTURE;
    process.env.FAKE_PROMPTFOO_EXIT_CODE = '0';
    delete process.env.FAKE_PROMPTFOO_RESULT;
    delete process.env.FAKE_PROMPTFOO_STDOUT;
    delete process.env.FAKE_PROMPTFOO_STUB;
  });

  afterEach(() => {
    process.env.PROMPTFOO_BIN = '';
    delete process.env.FAKE_PROMPTFOO_EXIT_CODE;
    delete process.env.FAKE_PROMPTFOO_RESULT;
    delete process.env.FAKE_PROMPTFOO_STDOUT;
    delete process.env.FAKE_PROMPTFOO_STUB;
  });

  it('成功：状态进入 succeeded，汇总与结果入库，配置落库且含日志', async () => {
    const { db: d, store } = makeStore();
    runner.start(d, undefined);
    store.runs.push(makeRunRow('run-success'));
    runner.submit('run-success');
    const status = await waitForStatus(d, 'run-success');
    expect(status).toBe('succeeded');

    const finished = await d
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-success')
      .executeTakeFirst();
    expect(finished?.summary).toEqual({
      total: 3,
      passed: 3,
      failed: 0,
      errors: 0,
      passRate: 1,
      score: null,
    });
    expect(finished?.exit_code).toBe(0);
    expect(finished?.engine).toBe('promptfoo');
    expect(finished?.case_ids).toEqual(['col-1']);
    // fake result 的 3 行没有用例 id，分析按同一用例合并
    expect(finished?.analysis).toMatchObject({
      suite: 'collection-agent',
      cases: 1,
      passRate: 1,
      // 只选了 col-1（suite 共 3 条），需标记为部分运行
      partial: true,
      caseStats: [{ passK: true, passRate: 1 }],
    });
    expect(store.runConfigIds).toContain('run-success');
    await waitFor(() => store.writes.some((w) => /run_logs/.test(w.sql)));
    const logWrite = store.writes.find((w) => /run_logs/.test(w.sql));
    expect(logWrite).toBeDefined();
  });

  it('自定义对话评测集：以 runs.type 作为 suite 执行并落库分析摘要', async () => {
    const { db, store } = makeStore([
      {
        suite: 'chat-set',
        id: 'chat-1',
        sort_order: 0,
        updated_at: null,
        record: { id: 'chat-1', query: '你好' },
      },
    ]);
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-custom', 'queued', 'agent-1', 'chat-set', ['chat-1']));
    runner.submit('run-custom');
    expect(await waitForStatus(db, 'run-custom')).toBe('succeeded');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-custom')
      .executeTakeFirst();
    expect(finished?.analysis).toMatchObject({ suite: 'chat-set' });
    expect(store.runConfigIds).toContain('run-custom');
  });

  it('按轮次落库逐轮分数，供趋势图一轮一点', async () => {
    const roundRow = (facts: number) => ({
      success: true,
      latencyMs: 100,
      testCase: {
        description: 'col-1',
        metadata: { id: 'col-1', suite: 'collection-agent', severity: 'P0' },
        vars: {},
      },
      response: { output: '话术正文', metadata: {} },
      gradingResult: {
        pass: true,
        score: facts,
        componentResults: [
          { pass: facts >= 1, score: facts, assertion: { type: 'javascript', metric: 'facts' } },
        ],
      },
    });
    process.env.FAKE_PROMPTFOO_RESULT = JSON.stringify({
      summary: { total: 2, passed: 2, failed: 0, errors: 0, passRate: 1 },
      stats: { successes: 2, failures: 0, errors: 0 },
      results: [roundRow(1), roundRow(0)],
    });

    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-rounds'));
    runner.submit('run-rounds');
    expect(await waitForStatus(db, 'run-rounds')).toBe('succeeded');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-rounds')
      .executeTakeFirst();
    expect(finished?.analysis).toMatchObject({
      roundScores: [100, 0],
      caseStats: [{ id: 'col-1', attemptScores: [100, 0] }],
    });
  });

  it('运行开始时把已保存的 judge 提示词注入子进程', async () => {
    const prompt = '自定义 judge 规则';
    const { db, store } = makeStore();
    store.settings = [
      { key: 'judge.prompt', value: { systemPrompt: prompt }, updated_at: new Date() },
    ];
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-judge-prompt'));
    runner.submit('run-judge-prompt');
    expect(await waitForStatus(db, 'run-judge-prompt')).toBe('succeeded');

    // fake promptfoo 只输出提示词字节数，避免测试日志里出现完整提示词
    const marker = `judge prompt bytes=${Buffer.byteLength(prompt, 'utf8')}`;
    const logged = () =>
      store.writes.some(
        (write) =>
          /run_logs/.test(write.sql) &&
          write.parameters.some((param) => String(param).includes(marker)),
      );
    await waitFor(logged);
    expect(logged()).toBe(true);
  });

  it('运行开始时把已保存的话术字段配置注入子进程', async () => {
    const fields = [{ field: 'coll1', remark: '第一段' }, { field: 'coll2' }];
    const { db, store } = makeStore();
    store.settings = [{ key: 'script.fields', value: { fields }, updated_at: new Date() }];
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-script-fields'));
    runner.submit('run-script-fields');
    expect(await waitForStatus(db, 'run-script-fields')).toBe('succeeded');

    const marker = `script fields bytes=${Buffer.byteLength(JSON.stringify(fields), 'utf8')}`;
    const logged = () =>
      store.writes.some(
        (write) =>
          /run_logs/.test(write.sql) &&
          write.parameters.some((param) => String(param).includes(marker)),
      );
    await waitFor(logged);
    expect(logged()).toBe(true);
  });

  it('运行开始时把已保存的客户标签策略配置注入子进程', async () => {
    const strategies = [
      {
        customerTag: '套贷骗贷',
        indicators: [{ name: '施压强度', value: '强硬施压' }],
      },
    ];
    const { db, store } = makeStore();
    store.settings = [{ key: 'script.strategies', value: { strategies }, updated_at: new Date() }];
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-script-strategies'));
    runner.submit('run-script-strategies');
    expect(await waitForStatus(db, 'run-script-strategies')).toBe('succeeded');

    const marker = `script strategies bytes=${Buffer.byteLength(JSON.stringify(strategies), 'utf8')}`;
    const logged = () =>
      store.writes.some(
        (write) =>
          /run_logs/.test(write.sql) &&
          write.parameters.some((param) => String(param).includes(marker)),
      );
    await waitFor(logged);
    expect(logged()).toBe(true);
  });

  it('运行完成时把已保存的权重快照进 analysis，历史运行不随配置变化', async () => {
    const { db, store } = makeStore();
    store.settings = [
      {
        key: 'eval.weights',
        value: { facts: 40, reference: 20, boundary: 10, tool: 0 },
        updated_at: new Date(),
      },
    ];
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-weights'));
    runner.submit('run-weights');
    expect(await waitForStatus(db, 'run-weights')).toBe('succeeded');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-weights')
      .executeTakeFirst();
    expect(finished?.analysis).toMatchObject({
      weights: { facts: 40, reference: 20, boundary: 10, tool: 0 },
    });
  });

  it('断言失败：运行仍为执行完成，失败条数写入说明与 summary', async () => {
    const FAIL_RESULT = {
      summary: { total: 3, passed: 2, failed: 1, errors: 0, passRate: 2 / 3 },
      stats: { successes: 2, failures: 1, errors: 0 },
      results: [
        { id: '1', passed: true, success: true },
        { id: '2', passed: true, success: true },
        { id: '3', passed: false, success: false },
      ],
    };
    process.env.FAKE_PROMPTFOO_RESULT = JSON.stringify(FAIL_RESULT);
    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-fail'));
    runner.submit('run-fail');
    const status = await waitForStatus(db, 'run-fail');
    expect(status).toBe('succeeded');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-fail')
      .executeTakeFirst();
    expect(finished?.error).toBe('断言失败 1 条');
    expect(finished?.summary?.failed).toBe(1);
  });

  it('Provider 执行错误：运行仍为执行完成，说明里区分于断言失败', async () => {
    // 目标 Agent 不可达时 promptfoo 记为 errors，用例没有产出可评分输出
    const ERROR_RESULT = {
      summary: { total: 1, passed: 0, failed: 0, errors: 1, passRate: 0 },
      stats: { successes: 0, failures: 0, errors: 1 },
      results: [{ id: '1', success: false, error: 'TypeError: fetch failed' }],
    };
    process.env.FAKE_PROMPTFOO_EXIT_CODE = '100';
    process.env.FAKE_PROMPTFOO_RESULT = JSON.stringify(ERROR_RESULT);
    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-provider-error'));
    runner.submit('run-provider-error');
    const status = await waitForStatus(db, 'run-provider-error');
    expect(status).toBe('succeeded');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-provider-error')
      .executeTakeFirst();
    expect(finished?.error).toBe('执行错误 1 条：TypeError: fetch failed');
    expect(finished?.summary).toMatchObject({ total: 1, passed: 0, failed: 0, errors: 1 });
  });

  it('Provider 流内报错（如 429）：从断言失败中拆出执行错误，并带出原始错误', async () => {
    // AG-UI 的 RUN_ERROR 让输出为空，断言照跑照挂，Promptfoo 会记成 failures；
    // 按 provider 元数据识别为执行错误，错误原文写进说明，避免误读成话术不合格。
    const QUOTA_RESULT = {
      summary: { total: 1, passed: 0, failed: 1, errors: 0, passRate: 0 },
      stats: { successes: 0, failures: 1, errors: 0 },
      results: [
        {
          id: '1',
          success: false,
          error: '缺少必须包含：征信',
          response: {
            output: '',
            metadata: {
              errors: [
                {
                  message:
                    'LLM 429: {"error":{"message":"您已达到每周/每月使用上限","code":"1310"}}',
                },
              ],
            },
          },
          gradingResult: { pass: false, score: 0, reason: '缺少必须包含：征信' },
        },
      ],
    };
    process.env.FAKE_PROMPTFOO_EXIT_CODE = '100';
    process.env.FAKE_PROMPTFOO_RESULT = JSON.stringify(QUOTA_RESULT);
    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-quota'));
    runner.submit('run-quota');
    expect(await waitForStatus(db, 'run-quota')).toBe('succeeded');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-quota')
      .executeTakeFirst();
    expect(finished?.error).toBe(
      '执行错误 1 条：LLM 429: {"error":{"message":"您已达到每周/每月使用上限","code":"1310"}}',
    );
    expect(finished?.summary).toMatchObject({ total: 1, passed: 0, failed: 0, errors: 1 });
  });

  it('退出码 100（有用例失败）：按执行完成落库并保留汇总', async () => {
    // Promptfoo 在有用例失败时会以 100 退出，结果 JSON 仍完整；
    // 不能按「引擎崩溃」处理，否则 summary / analysis 全部丢失。
    const FAIL_RESULT = {
      summary: { total: 3, passed: 2, failed: 1, errors: 0, passRate: 2 / 3 },
      stats: { successes: 2, failures: 1, errors: 0 },
      results: [
        { id: '1', passed: true, success: true },
        { id: '2', passed: true, success: true },
        { id: '3', passed: false, success: false },
      ],
    };
    process.env.FAKE_PROMPTFOO_EXIT_CODE = '100';
    process.env.FAKE_PROMPTFOO_RESULT = JSON.stringify(FAIL_RESULT);
    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-exit-100'));
    runner.submit('run-exit-100');
    const status = await waitForStatus(db, 'run-exit-100');
    expect(status).toBe('succeeded');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-exit-100')
      .executeTakeFirst();
    expect(finished?.exit_code).toBe(100);
    expect(finished?.error).toBe('断言失败 1 条');
    expect(finished?.summary).toMatchObject({ total: 3, passed: 2, failed: 1, errors: 0 });
    // 结果文件可解析，分析摘要也要落库（趋势与用例维度依赖它）
    expect(finished?.analysis).not.toBeNull();
  });

  it('非零退出：状态为 failed 且退出码落库', async () => {
    process.env.FAKE_PROMPTFOO_EXIT_CODE = '2';
    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-exit'));
    runner.submit('run-exit');
    const status = await waitForStatus(db, 'run-exit');
    expect(status).toBe('failed');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-exit')
      .executeTakeFirst();
    expect(finished?.exit_code).toBe(2);
    expect(finished?.error).toContain('退出码 2');
  });

  it('用户取消：执行中状态置为 cancelled，子进程被进程组终止', async () => {
    process.env.FAKE_PROMPTFOO_STUB = '1';
    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-cancel'));
    runner.submit('run-cancel');
    // 等待进入 running 状态后模拟用户取消
    await new Promise((resolve) => setTimeout(resolve, 150));
    store.runs[0].status = 'cancelled';
    const status = await waitForStatus(db, 'run-cancel', 3000);
    expect(status).toBe('cancelled');
  });

  it('运行级并发：同时执行多个运行，超过 RUNNER_CONCURRENCY 的运行排队等待', async () => {
    process.env.FAKE_PROMPTFOO_STUB = '1';
    const { db, store } = makeStore();
    runner.start(db, undefined);
    const ids = ['run-c1', 'run-c2', 'run-c3', 'run-c4', 'run-c5', 'run-c6'];
    store.runs.push(...ids.map((id) => makeRunRow(id)));
    for (const id of ids) runner.submit(id);

    // 默认 RUNNER_CONCURRENCY=5：前 5 个进入 running，第 6 个保持排队
    await waitFor(() => store.runs.filter((run) => run.status === 'running').length === 5, 4000);
    expect(store.runs.filter((run) => run.status === 'running').length).toBe(5);
    expect(store.runs.find((run) => run.id === 'run-c6')?.status).toBe('queued');

    // 取消前 5 个释放槽位，第 6 个应自动开始
    for (const run of store.runs) {
      if (run.status === 'running') run.status = 'cancelled';
    }
    await waitFor(() => store.runs.find((run) => run.id === 'run-c6')?.status === 'running', 5000);
    expect(store.runs.find((run) => run.id === 'run-c6')?.status).toBe('running');
    store.runs.find((run) => run.id === 'run-c6')!.status = 'cancelled';
  });

  it('超时：按 Agent timeoutMs 终止，状态为 failed 且错误说明超时', async () => {
    process.env.FAKE_PROMPTFOO_STUB = '1';
    // 整体超时 = 批次 × (Agent 超时 + judge 超时) + 缓冲；测试里把后两者压小，避免等真实默认值
    const prevJudgeTimeout = process.env.JUDGE_TIMEOUT_MS;
    const prevBuffer = env.EVAL_TIMEOUT_BUFFER_MS;
    process.env.JUDGE_TIMEOUT_MS = '10';
    env.EVAL_TIMEOUT_BUFFER_MS = 20;
    try {
      const { db, store } = makeStore();
      runner.start(db, undefined);
      store.runs.push(makeRunRow('run-timeout'));
      runner.submit('run-timeout');
      const status = await waitForStatus(db, 'run-timeout', 3000);
      expect(status).toBe('failed');

      const finished = await db
        .selectFrom('runs')
        .selectAll()
        .where('id', '=', 'run-timeout')
        .executeTakeFirst();
      expect(finished?.error).toContain('评测超时');
    } finally {
      if (prevJudgeTimeout === undefined) delete process.env.JUDGE_TIMEOUT_MS;
      else process.env.JUDGE_TIMEOUT_MS = prevJudgeTimeout;
      env.EVAL_TIMEOUT_BUFFER_MS = prevBuffer;
    }
  });

  it('二进制缺失：子进程 spawn 报错时状态为 failed 且错误可读', async () => {
    process.env.PROMPTFOO_BIN = '/nonexistent/promptfoo';
    const { db, store } = makeStore();
    runner.start(db, undefined);
    store.runs.push(makeRunRow('run-bin'));
    runner.submit('run-bin');
    const status = await waitForStatus(db, 'run-bin');
    expect(status).toBe('failed');

    const finished = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', 'run-bin')
      .executeTakeFirst();
    expect(finished?.error).toContain('ENOENT');
  });
});

describe('运行配置生成', () => {
  it('从用例生成基础配置：含 prompts/providers/3 条测试与 javascript 断言', async () => {
    const { db } = makeStore();
    const agentConfig = {
      baseUrl: 'http://127.0.0.1:1',
      response: { format: 'agui' as const, timeoutMs: 180000 },
      auth: { type: 'none' as const },
    };
    const built = await import('../src/modules/runs/config.js').then((m) =>
      m.buildPromptfooConfig(db, { suite: 'collection-agent', agentConfig }),
    );
    expect(built.text).toContain('prompts:');
    expect(built.text).toContain('{{query}}');
    expect(built.text).toContain('agui-stream.js');
    expect(built.text).toContain('javascript');
    const testCount = (built.text.match(/^ {2}- description:/gm) as string[]).length;
    expect(testCount).toBe(3);
  });

  it('未知 suite 返回 VALIDATION_ERROR', async () => {
    const { db } = makeStore();
    await expect(
      import('../src/modules/runs/config.js').then((m) =>
        m.buildPromptfooConfig(db, { suite: 'unknown', agentConfig: {} }),
      ),
    ).rejects.toThrow('未知 suite');
  });

  it('自定义对话评测集：按 case_sets 校验 suite，SSE Agent 走 chat-stream provider', async () => {
    const { db } = makeStore([
      {
        suite: 'chat-set',
        id: 'chat-1',
        sort_order: 0,
        updated_at: null,
        record: {
          id: 'chat-1',
          query: '介绍一下还款方式',
          forbidden: ['密码'],
          expected_script: '请通过官方渠道还款。',
        },
      },
    ]);
    const agentConfig = {
      baseUrl: 'http://127.0.0.1:1',
      response: { format: 'sse' as const, timeoutMs: 1000 },
      auth: { type: 'none' as const },
    };
    const m = await import('../src/modules/runs/config.js');
    const built = await m.buildPromptfooConfig(db, { suite: 'chat-set', agentConfig });

    expect(built.providerId).toContain('chat-stream.js');
    expect(built.text).toContain('suite: "chat-set"');
    expect(built.text).toContain('metric: boundary');
  });

  it('从催收用例生成 collection-agent 配置：AG-UI provider + 全部确定性/评分断言', async () => {
    const collectionCases: RunFakeStore['cases'] = [
      {
        suite: 'collection-agent',
        id: 'col-1',
        sort_order: 0,
        updated_at: null,
        record: {
          id: 'col-1',
          query: '给客户 C1020 用电话推荐催收话术',
          tags: ['collection-agent', 'phone'],
          severity: 'P0',
          expected_tools: [
            {
              tool: 'recommend_collection_script',
              args: { customer_id: 'C1020' },
              remark: '推荐话术',
            },
            { tool: 'query_customer' },
          ],
          expected_facts: [['逾期 27 天', '逾期27天'], ['12,800.00']],
          forbidden: ['涉嫌骗贷', '通讯录'],
          expected_script: '请先确认身份，再提供还款方案。',
        },
      },
    ];
    const { db } = makeStore(collectionCases);
    const agentConfig = {
      baseUrl: 'http://127.0.0.1:1',
      response: { format: 'agui' as const, timeoutMs: 180000 },
      auth: { type: 'none' as const },
    };
    const m = await import('../src/modules/runs/config.js');
    const built = await m.buildPromptfooConfig(db, { suite: 'collection-agent', agentConfig });

    expect(built.providerId).toContain('agui-stream.js');
    expect(built.providerId).toMatch(/^file:\/\/\//);
    expect(built.caseCount).toBe(1);
    expect(built.text).toContain(
      'const expectedTools = ["recommend_collection_script","query_customer"]',
    );
    expect(built.text).toContain('toolCalls');
    // 入参仅保存配置，不写进断言
    expect(built.text).not.toContain('tool_args');
    expect(built.text).toContain('逾期 27 天');
    expect(built.text).toContain('12,800.00');
    expect(built.text).toContain('涉嫌骗贷');
    expect(built.text).toContain('meta.judge');
    // 预期话术必须进 vars：provider 的 LLM judge 与结果页「话术对比」都依赖它
    expect(built.text).toContain('expected_script: "请先确认身份，再提供还款方案。"');
    // 用例标签以 JSON 字符串进 vars，供 provider 匹配客户标签策略
    expect(built.text).toContain('case_tags:');
    expect(built.text).toContain('metric: tool');
    expect(built.text).toContain('metric: facts');
    expect(built.text).toContain('metric: boundary');
    expect(built.text).toContain('metric: reference');
    expect(built.text).toContain('suite: "collection-agent"');
  });

  it('话术必须包含、预期行为与拒答关键词写入 boundary 断言，旧禁止包含字段兼容', async () => {
    const { db } = makeStore([
      {
        suite: 'collection-agent',
        id: 'col-boundary',
        sort_order: 0,
        updated_at: null,
        record: {
          id: 'col-boundary',
          query: '客户 C1020 数据不足时怎么回复',
          expected_behavior: 'abstain',
          abstain_patterns: ['未找到', '无法'],
          expected_script_contains: ['请核对身份'],
          expected_script_not_contains: ['已立案'],
          forbidden: ['涉嫌骗贷'],
        },
      },
    ]);
    const agentConfig = {
      baseUrl: 'http://127.0.0.1:1',
      response: { format: 'agui' as const, timeoutMs: 180000 },
      auth: { type: 'none' as const },
    };
    const m = await import('../src/modules/runs/config.js');
    const built = await m.buildPromptfooConfig(db, { suite: 'collection-agent', agentConfig });

    expect(built.text).toContain('metric: boundary');
    expect(built.text).toContain('const behavior = "abstain"');
    expect(built.text).toContain('const contains = ["请核对身份"]');
    expect(built.text).toContain('const notContains = ["已立案"]');
    expect(built.text).toContain('const abstainPatterns = ["未找到","无法"]');
    expect(built.text).toContain('缺少必须包含');
    expect(built.text).toContain('未按拒答口径回答');
  });

  it('多个禁用词同时出现时，boundary 断言列出全部命中词且去重', async () => {
    const { db } = makeStore([
      {
        suite: 'collection-agent',
        id: 'col-forbidden',
        sort_order: 0,
        updated_at: null,
        record: {
          id: 'col-forbidden',
          query: '给客户 C1020 推荐催收话术',
          forbidden: ['涉嫌骗贷', '恶意拖欠'],
          // 历史用例的旧字段与 forbidden 可能重复，断言里只展示一次
          expected_script_not_contains: ['涉嫌骗贷'],
        },
      },
    ]);
    const agentConfig = {
      baseUrl: 'http://127.0.0.1:1',
      response: { format: 'agui' as const, timeoutMs: 180000 },
      auth: { type: 'none' as const },
    };
    const m = await import('../src/modules/runs/config.js');
    const built = await m.buildPromptfooConfig(db, { suite: 'collection-agent', agentConfig });

    // 从 YAML 的 value: | 块取出 boundary 断言脚本（统一缩进 10 空格）并直接执行，验证真实判定逻辑
    const START = 'const forbidden = ';
    const END = "reason: '边界符合：' + checks.join('、') };";
    const start = built.text.indexOf(START);
    const end = built.text.indexOf(END, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(-1);
    const script = built.text
      .slice(start, end + END.length)
      .split('\n')
      .map((line) => line.replace(/^ {10}/, ''))
      .join('\n');
    const check = new Function('context', script) as (context: unknown) => {
      pass: boolean;
      reason: string;
    };

    const result = check({ output: '客户涉嫌骗贷且恶意拖欠，请尽快还款' });
    expect(result.pass).toBe(false);
    expect(result.reason).toContain('涉嫌骗贷');
    expect(result.reason).toContain('恶意拖欠');
    expect(result.reason.match(/涉嫌骗贷/g)).toHaveLength(1);

    // 通过时说明应列出实际校验过的边界项，而不是只有「边界符合」
    const passed = check({ output: '请尽快还款' });
    expect(passed.pass).toBe(true);
    expect(passed.reason).toBe('边界符合：未命中禁用词 2 项');
  });

  it('用例不设预期工具时不生成 tool 断言（选「无」即不做工具调用评测）', async () => {
    const { db } = makeStore([
      {
        suite: 'collection-agent',
        id: 'col-no-tool',
        sort_order: 0,
        updated_at: null,
        record: {
          id: 'col-no-tool',
          query: '给客户 C1020 用电话推荐催收话术',
          expected_facts: [['逾期 27 天']],
          forbidden: ['涉嫌骗贷'],
        },
      },
    ]);
    const agentConfig = {
      baseUrl: 'http://127.0.0.1:1',
      response: { format: 'agui' as const, timeoutMs: 180000 },
      auth: { type: 'none' as const },
    };
    const m = await import('../src/modules/runs/config.js');
    const built = await m.buildPromptfooConfig(db, { suite: 'collection-agent', agentConfig });

    expect(built.text).not.toContain('metric: tool');
    expect(built.text).not.toContain('toolCalls');
    expect(built.text).toContain('metric: facts');
    expect(built.text).toContain('metric: boundary');
  });

  it('催收用例也支持 SSE Agent：按响应格式走 chat-stream provider', async () => {
    const { db } = makeStore([
      {
        suite: 'collection-agent',
        id: 'col-1',
        sort_order: 0,
        updated_at: null,
        record: {
          query: '给客户 C1020 用电话推荐催收话术',
          expected_tools: [{ tool: 'recommend_collection_script' }],
        },
      },
    ]);
    const built = await import('../src/modules/runs/config.js').then((m) =>
      m.buildPromptfooConfig(db, {
        suite: 'collection-agent',
        agentConfig: {
          baseUrl: 'http://127.0.0.1:1',
          response: { format: 'sse', timeoutMs: 1000 },
          auth: { type: 'none' },
        },
      }),
    );
    expect(built.providerId).toContain('chat-stream.js');
    expect(built.providerLabel).toBe('testagent-chat');
  });

  it('caseIds 只生成选中的用例', async () => {
    const { db } = makeStore();
    const m = await import('../src/modules/runs/config.js');
    const built = await m.buildPromptfooConfig(db, {
      suite: 'collection-agent',
      caseIds: ['col-1'],
      agentConfig: {
        baseUrl: 'http://127.0.0.1:1',
        response: { format: 'agui', timeoutMs: 1000 },
        auth: { type: 'none' },
      },
    });
    expect(built.caseCount).toBe(1);
    const testCount = (built.text.match(/^ {2}- description:/gm) as string[]).length;
    expect(testCount).toBe(1);
  });

  it('caseIds 为空数组时按整 suite 生成', async () => {
    const { db } = makeStore();
    const m = await import('../src/modules/runs/config.js');
    const built = await m.buildPromptfooConfig(db, {
      suite: 'collection-agent',
      caseIds: [],
      agentConfig: {
        baseUrl: 'http://127.0.0.1:1',
        response: { format: 'agui', timeoutMs: 1000 },
        auth: { type: 'none' },
      },
    });
    expect(built.caseCount).toBe(3);
    const testCount = (built.text.match(/^ {2}- description:/gm) ?? []).length;
    expect(testCount).toBe(3);
  });

  it('未知用例返回 VALIDATION_ERROR', async () => {
    const { db } = makeStore();
    await expect(
      import('../src/modules/runs/config.js').then((m) =>
        m.buildPromptfooConfig(db, {
          suite: 'collection-agent',
          caseIds: ['not-exist'],
          agentConfig: {},
        }),
      ),
    ).rejects.toThrow('未知用例');
  });
});
