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
      caseSets: [
        {
          id: 'collection-agent',
          name: '催收话术评测',
          kind: 'promptfoo',
          description: '',
          created_at: new Date(),
          updated_at: new Date(),
        },
      ],
      agents: [
        {
          id: 'agent-1',
          name: '测试 Agent',
          config: {
            baseUrl: 'http://127.0.0.1:1',
            response: { format: 'agui', timeoutMs: 180000 },
            auth: { type: 'none' },
          },
          created_at: new Date(),
          updated_at: new Date(),
        },
      ],
      cases: [
        {
          suite: 'collection-agent',
          id: 'col-1',
          sort_order: 0,
          record: { query: 'q', forbidden: [] },
          updated_at: null,
        },
        {
          suite: 'collection-agent',
          id: 'col-2',
          sort_order: 1,
          record: { query: 'q', forbidden: [] },
          updated_at: null,
        },
        {
          suite: 'collection-agent',
          id: 'col-3',
          sort_order: 2,
          record: { query: 'q', forbidden: [] },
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

  it('发起催收话术评测未选 Agent 返回 VALIDATION_ERROR', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { type: 'collection-agent', note: '' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('VALIDATION_ERROR');
    expect(res.json().message).toContain('agentId');
  });

  it('发起催收话术评测（agentId 存在）返回 201', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        type: 'collection-agent',
        agentId: 'agent-1',
        note: '测试',
        repeat: 1,
        caseIds: ['col-1'],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().success).toBe(true);
    expect(res.json().data.id).toBeTruthy();
    expect(res.json().data.seq).toBe(1);
    expect(res.json().data.caseIds).toEqual(['col-1']);

    // 显式选用例时创建即写名称 / 标签快照；col-1 没有 title，名称回退编号
    const createdRow = store.runs.find((row) => row.id === res.json().data.id);
    expect(createdRow?.case_names).toEqual(['col-1']);
    expect(createdRow?.case_tags).toEqual([]);
  });

  it('每次发起评测分配新的递增编号', async () => {
    const before = store.runCounters?.[0]?.value ?? 0;
    const create = () =>
      app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { type: 'demo', note: '编号测试', repeat: 1 },
      });

    const first = await create();
    const second = await create();

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(first.json().data.seq).toBe(before + 1);
    expect(second.json().data.seq).toBe(before + 2);
  });

  it('运行列表按编号、类型、标签筛选，非法编号返回 400', async () => {
    store.cases.push(
      {
        suite: 'filter-suite',
        id: 'filter-a',
        sort_order: 10,
        record: { query: '筛选用例 A 输入', title: '筛选用例 A', tags: ['筛选A'] },
        updated_at: null,
      },
      {
        suite: 'filter-suite',
        id: 'filter-b',
        sort_order: 11,
        record: { query: '筛选用例 B 输入', title: '筛选用例 B', tags: ['筛选B'] },
        updated_at: null,
      },
    );
    const now = new Date();
    const filterRun = (
      id: string,
      seq: number,
      caseIds: string[],
    ): import('./fixtures/fake-run-db.js').RunRowLike => ({
      id,
      seq,
      type: 'filter-suite',
      status: 'succeeded',
      note: '',
      agent_id: null,
      repeat: 1,
      exit_code: 0,
      case_ids: caseIds,
      engine: 'promptfoo',
      executor: 'promptfoo',
      operator: null,
      summary: null,
      error: null,
      created_at: now,
      updated_at: now,
      started_at: null,
      finished_at: null,
    });
    store.runs.push(
      {
        ...filterRun('run-filter-a', 9001, ['filter-a']),
        case_names: ['筛选用例 A'],
        case_tags: ['筛选A'],
      },
      {
        ...filterRun('run-filter-b', 9002, ['filter-b']),
        case_names: ['筛选用例 B'],
        case_tags: ['筛选B'],
      },
    );
    store.verdicts = [
      {
        run_id: 'run-filter-a',
        case_id: 'filter-a',
        run_index: 0,
        verdict: 'pass',
        updated_at: now,
      },
      {
        run_id: 'run-filter-b',
        case_id: 'filter-b',
        run_index: 0,
        verdict: 'fail',
        updated_at: now,
      },
    ];

    const bySeq = await app.inject({ method: 'GET', url: '/api/runs?seq=9002' });
    expect(bySeq.statusCode).toBe(200);
    expect(bySeq.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'run-filter-b',
    ]);
    // 外层运行列表按 caseIds 补用例编号 / 名称 / 输入
    expect(bySeq.json().data.items[0].caseItems).toEqual([
      { id: 'filter-b', title: '筛选用例 B', input: '筛选用例 B 输入' },
    ]);

    const byTypeAndSeq = await app.inject({
      method: 'GET',
      url: '/api/runs?type=filter-suite&seq=9001',
    });
    expect(byTypeAndSeq.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'run-filter-a',
    ]);

    const byTag = await app.inject({
      method: 'GET',
      url: `/api/runs?tags=${encodeURIComponent('筛选A')}`,
    });
    expect(byTag.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'run-filter-a',
    ]);

    // 用例编号精确匹配：只返回涉及该用例的运行
    const byCaseId = await app.inject({ method: 'GET', url: '/api/runs?caseId=filter-b' });
    expect(byCaseId.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'run-filter-b',
    ]);

    const missCaseId = await app.inject({ method: 'GET', url: '/api/runs?caseId=filter-zzz' });
    expect(missCaseId.json().data.total).toBe(0);

    // 用例名称按 case_names 快照模糊匹配
    const byCaseName = await app.inject({
      method: 'GET',
      url: `/api/runs?type=filter-suite&caseName=${encodeURIComponent('用例 B')}`,
    });
    expect(byCaseName.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'run-filter-b',
    ]);

    const missCaseName = await app.inject({
      method: 'GET',
      url: `/api/runs?type=filter-suite&caseName=${encodeURIComponent('不存在')}`,
    });
    expect(missCaseName.json().data.total).toBe(0);

    // 人工判定：pass = 有通过且无失败，fail = 存在失败
    const byPass = await app.inject({
      method: 'GET',
      url: '/api/runs?type=filter-suite&verdict=pass',
    });
    expect(byPass.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'run-filter-a',
    ]);

    const byFail = await app.inject({
      method: 'GET',
      url: '/api/runs?type=filter-suite&verdict=fail',
    });
    expect(byFail.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'run-filter-b',
    ]);

    const invalidVerdict = await app.inject({
      method: 'GET',
      url: '/api/runs?verdict=other',
    });
    expect(invalidVerdict.statusCode).toBe(400);
    expect(invalidVerdict.json().error).toBe('VALIDATION_ERROR');

    const invalid = await app.inject({ method: 'GET', url: '/api/runs?seq=abc' });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toBe('VALIDATION_ERROR');
  });

  it('运行可设置、清除标记并按标记筛选，非法标记返回 400', async () => {
    const now = new Date();
    store.runs.push({
      id: 'run-mark',
      seq: 9100,
      type: 'filter-suite',
      status: 'succeeded',
      note: '',
      agent_id: null,
      repeat: 1,
      exit_code: 0,
      case_ids: [],
      engine: 'promptfoo',
      executor: 'promptfoo',
      operator: null,
      mark: null,
      summary: null,
      error: null,
      created_at: now,
      updated_at: now,
      started_at: null,
      finished_at: null,
    });

    const set = await app.inject({
      method: 'PUT',
      url: '/api/runs/run-mark/mark',
      payload: { mark: 'candidate' },
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().data.mark).toBe('candidate');
    expect(store.runs.find((row) => row.id === 'run-mark')?.mark).toBe('candidate');

    const byMark = await app.inject({ method: 'GET', url: '/api/runs?mark=candidate' });
    expect(byMark.statusCode).toBe(200);
    const ids = byMark.json().data.items.map((item: { id: string }) => item.id);
    expect(ids).toContain('run-mark');
    // 未标记的运行不应命中
    expect(ids.every((id: string) => id === 'run-mark')).toBe(true);

    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/runs/run-mark/mark',
      payload: { mark: 'other' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toBe('VALIDATION_ERROR');

    const missing = await app.inject({
      method: 'PUT',
      url: '/api/runs/not-exist/mark',
      payload: { mark: 'pending' },
    });
    expect(missing.statusCode).toBe(404);

    const clear = await app.inject({
      method: 'PUT',
      url: '/api/runs/run-mark/mark',
      payload: { mark: null },
    });
    expect(clear.statusCode).toBe(200);
    expect(clear.json().data.mark).toBeNull();
  });

  it('新建用例不传编号时自动生成 TC-000001 并递增', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/cases',
      payload: { suite: 'collection-agent', record: { query: '自动编号 1' } },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().data.id).toBe('TC-000001');
    expect(first.json().data.record.id).toBe('TC-000001');

    const second = await app.inject({
      method: 'POST',
      url: '/api/cases',
      payload: { suite: 'collection-agent', record: { query: '自动编号 2' } },
    });
    expect(second.statusCode).toBe(201);
    expect(second.json().data.id).toBe('TC-000002');

    // 清理：避免自动生成的用例带入 untagged 标签，影响后续标签字典断言
    store.cases = store.cases.filter((row) => row.id !== 'TC-000001' && row.id !== 'TC-000002');
  });

  it('运行详情不存在返回 NOT_FOUND', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs/not-exist' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
  });

  it('单轮 LLM Agent 暂不支持发起评测', async () => {
    store.agents.push({
      id: 'agent-llm',
      name: '单轮 LLM',
      config: { kind: 'llm' },
      created_at: new Date(),
      updated_at: new Date(),
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: {
        type: 'collection-agent',
        agentId: 'agent-llm',
        note: '',
        repeat: 1,
        caseIds: ['col-1'],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('VALIDATION_ERROR');
    expect(res.json().message).toContain('单轮 LLM');
  });

  it('配置读取不存在运行返回 NOT_FOUND', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs/not-exist/config' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
  });

  it('运行分析：无结果返回 NOT_FOUND', async () => {
    store.runs.push({
      id: 'run-no-result',
      seq: 1,
      type: 'collection-agent',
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
      seq: 2,
      type: 'collection-agent',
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
                  metadata: {
                    id: 'col-1',
                    suite: 'collection-agent',
                    severity: 'P0',
                    tags: ['collection-agent'],
                  },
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
    expect(created.json().data.type).toBe('collection-agent');

    const analysis = await app.inject({ method: 'GET', url: '/api/runs/run-base/analysis' });
    expect(analysis.statusCode).toBe(200);
    const data = analysis.json().data;
    expect(data.available).toBe(true);
    expect(data.baseline.type).toBe('collection-agent');
    expect(data.comparison.counts.samePass).toBe(1);

    const detail = await app.inject({ method: 'GET', url: '/api/baselines/collection-agent' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.type).toBe('collection-agent');

    const removed = await app.inject({ method: 'DELETE', url: '/api/baselines/collection-agent' });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.type).toBe('collection-agent');
  });

  it('运行详情与基线回放按快照权重计算，脏快照回退内置默认', async () => {
    const weightsResult = {
      results: {
        version: '0.127.0',
        results: [
          {
            success: true,
            testCase: {
              metadata: {
                id: 'col-1',
                suite: 'collection-agent',
                severity: 'P0',
                tags: ['collection-agent'],
              },
            },
            response: { metadata: { judge: { score: 0.9 } } },
            gradingResult: {
              componentResults: [
                { score: 0.5, assertion: { type: 'javascript', metric: 'facts' } },
                { score: 0.9, assertion: { type: 'javascript', metric: 'reference' } },
                { score: 1, assertion: { type: 'javascript', metric: 'boundary' } },
                { score: 1, assertion: { type: 'javascript', metric: 'tool' } },
              ],
            },
          },
        ],
      },
    };
    const baseRun = {
      type: 'collection-agent',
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
    };
    store.runs.push(
      {
        ...baseRun,
        id: 'run-weights-snap',
        seq: 30,
        analysis: { weights: { facts: 40, reference: 10, boundary: 10, tool: 0 } },
      },
      {
        ...baseRun,
        id: 'run-weights-dirty',
        seq: 31,
        analysis: { weights: { facts: '40', reference: -1 } },
      },
    );
    (store.runResults ??= []).push(
      { run_id: 'run-weights-snap', result: weightsResult, created_at: new Date() },
      { run_id: 'run-weights-dirty', result: weightsResult, created_at: new Date() },
    );

    // 快照权重 40/10/10/0：(0.5*40 + 0.9*10 + 1*10 + 1*0) / 60 = 65
    const detail = await app.inject({ method: 'GET', url: '/api/runs/run-weights-snap/analysis' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.analysis.summary.score).toBe(65);

    // 基线快照必须与详情页同口径
    const created = await app.inject({
      method: 'POST',
      url: '/api/runs/run-weights-snap/baseline',
    });
    expect(created.statusCode).toBe(200);
    const baseline = await app.inject({ method: 'GET', url: '/api/baselines/collection-agent' });
    expect(baseline.json().data.record.summary.score).toBe(65);

    // 脏快照按缺省权重 25/25/10/5 回放：(0.5*25 + 0.9*25 + 1*10 + 1*5) / 65 = 76.9
    const dirty = await app.inject({ method: 'GET', url: '/api/runs/run-weights-dirty/analysis' });
    expect(dirty.json().data.analysis.summary.score).toBe(76.9);

    const removed = await app.inject({ method: 'DELETE', url: '/api/baselines/collection-agent' });
    expect(removed.statusCode).toBe(200);

    // 清理带 analysis 快照的运行，避免后续趋势断言看到测试数据
    store.runs = store.runs.filter(
      (row) => row.id !== 'run-weights-snap' && row.id !== 'run-weights-dirty',
    );
    store.runResults = store.runResults?.filter(
      (row) => row.run_id !== 'run-weights-snap' && row.run_id !== 'run-weights-dirty',
    );
  });

  it('请求与流式输出接口返回 provider 记录的请求与原始流', async () => {
    store.runs.push({
      id: 'run-streams',
      seq: 4,
      type: 'collection-agent',
      status: 'succeeded',
      note: '',
      agent_id: null,
      repeat: 1,
      exit_code: 0,
      case_ids: ['col-1'],
      engine: 'promptfoo',
      executor: 'promptfoo',
      summary: null,
      error: null,
      created_at: new Date(),
      updated_at: new Date(),
      started_at: null,
      finished_at: null,
    });
    (store.runResults ??= []).push({
      run_id: 'run-streams',
      result: {
        results: {
          results: [
            {
              testCase: {
                description: 'col-1 用例',
                metadata: { id: 'col-1', suite: 'collection-agent' },
              },
              response: {
                metadata: {
                  url: 'http://agent.local/api/chat/stream',
                  request: { message: '你好', conversationId: 'c-1' },
                  responseStatus: 200,
                  stream: 'data:{"type":"answer","delta":"你好"}\n',
                  streamTruncated: false,
                },
              },
            },
          ],
        },
      },
      created_at: new Date(),
    });

    const res = await app.inject({ method: 'GET', url: '/api/runs/run-streams/streams' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.items).toEqual([
      {
        caseId: 'col-1',
        description: 'col-1 用例',
        attemptIndex: 0,
        url: 'http://agent.local/api/chat/stream',
        request: { message: '你好', conversationId: 'c-1' },
        responseStatus: 200,
        stream: 'data:{"type":"answer","delta":"你好"}\n',
        truncated: false,
      },
    ]);
  });

  it('人工判定：按执行保存、未判定不计入、可清除', async () => {
    const row = {
      success: true,
      testCase: {
        metadata: {
          id: 'col-1',
          suite: 'collection-agent',
          severity: 'P0',
          tags: ['collection-agent'],
        },
        vars: {},
      },
      response: { output: '话术正文' },
      gradingResult: { pass: true, score: 1, componentResults: [] },
    };
    store.runs.push({
      id: 'run-verdict',
      seq: 3,
      type: 'collection-agent',
      status: 'succeeded',
      note: '',
      agent_id: null,
      repeat: 2,
      exit_code: 0,
      case_ids: ['col-1'],
      engine: 'promptfoo',
      summary: { total: 2, passed: 2, failed: 0, errors: 0, passRate: 1 },
      error: null,
      created_at: new Date(),
      updated_at: new Date(),
      started_at: null,
      finished_at: null,
    });
    store.runResults = [
      {
        run_id: 'run-verdict',
        result: { results: { results: [row, row] } },
        created_at: new Date(),
      },
    ];

    const passRes = await app.inject({
      method: 'PUT',
      url: '/api/runs/run-verdict/verdicts',
      payload: { caseId: 'col-1', runIndex: 0, verdict: 'pass' },
    });
    expect(passRes.statusCode).toBe(200);

    const analysis1 = await app.inject({ method: 'GET', url: '/api/runs/run-verdict/analysis' });
    expect(analysis1.json().data.analysis.cases[0].verdicts).toEqual(['pass', null]);

    // 未判定的执行不计入通过率
    const detail1 = await app.inject({ method: 'GET', url: '/api/runs/run-verdict' });
    expect(detail1.json().data.verdictSummary).toEqual({
      total: 2,
      judged: 1,
      passed: 1,
      failed: 0,
    });

    await app.inject({
      method: 'PUT',
      url: '/api/runs/run-verdict/verdicts',
      payload: { caseId: 'col-1', runIndex: 1, verdict: 'fail' },
    });
    const detail2 = await app.inject({ method: 'GET', url: '/api/runs/run-verdict' });
    expect(detail2.json().data.verdictSummary).toEqual({
      total: 2,
      judged: 2,
      passed: 1,
      failed: 1,
    });

    // null 清除判定
    await app.inject({
      method: 'PUT',
      url: '/api/runs/run-verdict/verdicts',
      payload: { caseId: 'col-1', runIndex: 1, verdict: null },
    });
    const analysis2 = await app.inject({ method: 'GET', url: '/api/runs/run-verdict/analysis' });
    expect(analysis2.json().data.analysis.cases[0].verdicts).toEqual(['pass', null]);

    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/runs/run-verdict/verdicts',
      payload: { caseId: 'col-1', runIndex: 0, verdict: 'maybe' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toBe('VALIDATION_ERROR');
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
    const okRes = await app.inject({
      method: 'GET',
      url: '/api/trends/cases?suite=collection-agent',
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data).toEqual({ cases: [], points: [] });

    const missing = await app.inject({ method: 'GET', url: '/api/trends/cases' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe('VALIDATION_ERROR');
    expect(missing.json().message).toContain('suite');
  });

  it('用例 CRUD：新建归一化、重复 409、更新/删除与不存在 404', async () => {
    const payload = {
      suite: 'collection-agent',
      record: {
        id: 'col-new',
        query: '新问题',
        tags: '催收,新增',
        severity: 'p1',
        expected_script_contains: 'a,b',
      },
    };

    const created = await app.inject({ method: 'POST', url: '/api/cases', payload });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.record).toMatchObject({
      id: 'col-new',
      suite: 'collection-agent',
      query: '新问题',
      tags: ['催收', '新增'],
      severity: 'P1',
      expected_script_contains: ['a', 'b'],
      repeat: 1,
    });
    expect(store.cases.some((row) => row.id === 'col-new')).toBe(true);

    const duplicate = await app.inject({ method: 'POST', url: '/api/cases', payload });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toBe('CONFLICT');

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/cases',
      payload: { suite: 'collection-agent', record: { id: 'no-query' } },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().message).toContain('query');

    const unknownSuite = await app.inject({
      method: 'POST',
      url: '/api/cases',
      payload: { suite: 'nope', record: { id: 'x', query: 'q' } },
    });
    expect(unknownSuite.statusCode).toBe(400);
    expect(unknownSuite.json().message).toContain('评测集');

    const updated = await app.inject({
      method: 'PUT',
      url: '/api/cases/collection-agent/col-new',
      payload: { record: { id: 'ignored', query: '更新后', severity: 'P0' } },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.record).toMatchObject({
      id: 'col-new',
      query: '更新后',
      severity: 'P0',
    });

    const missingUpdate = await app.inject({
      method: 'PUT',
      url: '/api/cases/collection-agent/not-exist',
      payload: { record: { id: 'not-exist', query: 'q' } },
    });
    expect(missingUpdate.statusCode).toBe(404);
    expect(missingUpdate.json().error).toBe('NOT_FOUND');

    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/cases/collection-agent/col-new',
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data).toEqual({ suite: 'collection-agent', id: 'col-new' });
    expect(store.cases.some((row) => row.id === 'col-new')).toBe(false);

    const removedAgain = await app.inject({
      method: 'DELETE',
      url: '/api/cases/collection-agent/col-new',
    });
    expect(removedAgain.statusCode).toBe(404);
  });

  it('用例列表支持 suite 过滤', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/cases?suite=collection-agent&pageSize=100',
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.items.length).toBeGreaterThan(0);
    expect(data.items.every((item: { suite: string }) => item.suite === 'collection-agent')).toBe(
      true,
    );
    expect(data.total).toBe(data.items.length);
  });

  it('用例列表支持名称与标签筛选', async () => {
    store.cases[0]!.record = { query: '逾期多少天', title: '逾期天数', tags: ['催收', '高频'] };
    store.cases[1]!.record = { query: '减免政策', name: '减免咨询', tags: ['减免'] };
    store.cases[2]!.record = { query: '其他问题', title: '其他', tags: ['催收'] };

    const byName = await app.inject({
      method: 'GET',
      url: `/api/cases?q=${encodeURIComponent('减免')}&pageSize=100`,
    });
    expect(byName.statusCode).toBe(200);
    expect(byName.json().data.items.map((item: { id: string }) => item.id)).toEqual(['col-2']);
    expect(byName.json().data.total).toBe(1);

    // 名称关键字同时覆盖对话用例的 query
    const byQuery = await app.inject({
      method: 'GET',
      url: `/api/cases?q=${encodeURIComponent('逾期')}&pageSize=100`,
    });
    expect(byQuery.json().data.items.map((item: { id: string }) => item.id)).toEqual(['col-1']);

    // 标签任一命中
    const byTag = await app.inject({
      method: 'GET',
      url: `/api/cases?tags=${encodeURIComponent('催收')}&pageSize=100`,
    });
    expect(byTag.json().data.items.map((item: { id: string }) => item.id)).toEqual([
      'col-1',
      'col-3',
    ]);

    const byAnyTag = await app.inject({
      method: 'GET',
      url: `/api/cases?tags=${encodeURIComponent('减免,催收')}&pageSize=100`,
    });
    expect(byAnyTag.json().data.total).toBe(3);

    // 名称与标签同时生效取交集
    const combined = await app.inject({
      method: 'GET',
      url: `/api/cases?q=${encodeURIComponent('其他')}&tags=${encodeURIComponent('催收')}&pageSize=100`,
    });
    expect(combined.json().data.items.map((item: { id: string }) => item.id)).toEqual(['col-3']);

    // 用例编号精确匹配，不做前缀/模糊匹配
    const byCaseId = await app.inject({
      method: 'GET',
      url: '/api/cases?caseId=col-2&pageSize=100',
    });
    expect(byCaseId.json().data.items.map((item: { id: string }) => item.id)).toEqual(['col-2']);

    const byCaseIdPrefix = await app.inject({
      method: 'GET',
      url: '/api/cases?caseId=col&pageSize=100',
    });
    expect(byCaseIdPrefix.json().data.total).toBe(0);
  });

  it('标签字典接口去重返回可用标签', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/cases/tags?suite=collection-agent',
    });
    expect(res.statusCode).toBe(200);
    const tags = res.json().data as string[];
    expect(tags).toHaveLength(3);
    expect(tags).toEqual(expect.arrayContaining(['催收', '减免', '高频']));
  });

  it('运行列表按 case_ids 汇总当前用例库标签并去重', async () => {
    store.cases[0]!.record = { query: 'q', forbidden: [], tags: ['fraud', 'phone'] };
    store.cases[1]!.record = { query: 'q', forbidden: [], tags: ['fraud', 'strategy'] };
    store.runs.push({
      id: 'run-tags',
      seq: 900,
      type: 'collection-agent',
      status: 'succeeded',
      note: '',
      agent_id: 'agent-1',
      repeat: 1,
      exit_code: 0,
      case_ids: ['col-1', 'col-2'],
      engine: 'promptfoo',
      summary: null,
      error: null,
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
      started_at: null,
      finished_at: null,
    });

    const res = await app.inject({ method: 'GET', url: '/api/runs?pageSize=100' });
    expect(res.statusCode).toBe(200);
    const run = res.json().data.items.find((item: { id: string }) => item.id === 'run-tags') as
      { tags: string[] } | undefined;
    expect(run?.tags).toEqual(['fraud', 'phone', 'strategy']);
  });

  it('meta 返回 suite 列表与 Promptfoo 启用状态', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.suites).toEqual(['collection-agent']);
    expect(data.promptfooEnabled).toBe(true);
    expect(data.types.map((t: { id: string }) => t.id)).not.toContain('promptfoo');
    expect(data.types.map((t: { id: string }) => t.id)).toContain('collection-agent');
    expect(
      data.types.find((t: { id: string; suite?: string }) => t.id === 'collection-agent')?.suite,
    ).toBe('collection-agent');
  });
});
