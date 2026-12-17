import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_JUDGE_PROMPT } from '@testagent/shared';
import { buildApp } from '../src/app';
import { makeFakeRunDb, type RunFakeStore, type RunRowLike } from './fixtures/fake-run-db.js';

const TOKEN = 'test-token';
const auth = { authorization: `Bearer ${TOKEN}` };

function makeRun(seq: number): RunRowLike {
  const id = `run-${seq}`;
  return {
    id,
    seq,
    type: 'collection-agent',
    status: 'succeeded',
    note: '',
    agent_id: 'agent-1',
    repeat: 1,
    exit_code: 0,
    case_ids: ['col-1'],
    engine: 'promptfoo',
    executor: 'promptfoo',
    summary: null,
    error: null,
    created_at: new Date('2026-12-15T00:00:00Z'),
    updated_at: new Date('2026-12-15T00:00:00Z'),
    started_at: null,
    finished_at: null,
  };
}

describe('运行评审材料接口 GET /api/runs/review', () => {
  let store: RunFakeStore;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    store = {
      runs: [makeRun(48), makeRun(49), makeRun(50)],
      agents: [],
      cases: [],
      runConfigIds: [],
      writes: [],
      settings: [],
      runResults: [
        {
          run_id: 'run-50',
          result: {
            results: {
              results: [
                {
                  testCase: {
                    metadata: { id: 'col-agent-fraud-phone-001' },
                    vars: { expected_script: '预期话术一' },
                  },
                  response: {
                    output: '【话术正文】实际话术一【话术正文结束】',
                    metadata: {
                      judge: {
                        score: 90,
                        passed: true,
                        reason: '基本一致',
                        dimensions: {
                          opening: 88,
                          pressure_point: 92,
                          repayment_guidance: 90,
                          objection_handling: 90,
                        },
                      },
                    },
                  },
                },
                {
                  testCase: {
                    metadata: { id: 'col-2' },
                    vars: { expected_script: '预期话术二' },
                  },
                  response: {
                    output: '实际话术二',
                    metadata: { judge: { score: 42 } },
                  },
                },
              ],
            },
          },
          created_at: new Date('2026-12-15T00:00:00Z'),
        },
        {
          run_id: 'run-49',
          result: {
            results: {
              results: [
                {
                  testCase: { metadata: { id: 'col-3' }, vars: {} },
                  response: { output: '实际话术三', metadata: {} },
                },
              ],
            },
          },
          created_at: new Date('2026-12-15T00:00:00Z'),
        },
      ],
    };
    app = await buildApp({ db: makeFakeRunDb(store), logger: false, apiToken: TOKEN });
  });

  afterAll(async () => {
    await app.close();
  });

  it('未鉴权访问返回 UNAUTHORIZED', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs/review?numbers=RUN0000050' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('UNAUTHORIZED');
  });

  it('单个编号返回提示词、预期/实际话术与 judge 分数', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/runs/review?numbers=RUN0000050',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      success: true,
      data: {
        judgePrompt: DEFAULT_JUDGE_PROMPT,
        runs: [
          {
            runNumber: 'RUN0000050',
            runId: 'run-50',
            items: [
              {
                caseId: 'col-agent-fraud-phone-001',
                expectedScript: '预期话术一',
                actualScript: '实际话术一',
                judgeScore: 90,
                judgeDimensions: {
                  opening: 88,
                  pressure_point: 92,
                  repayment_guidance: 90,
                  objection_handling: 90,
                },
              },
              {
                caseId: 'col-2',
                expectedScript: '预期话术二',
                actualScript: '实际话术二',
                judgeScore: 42,
                judgeDimensions: null,
              },
            ],
          },
        ],
      },
    });
  });

  it('支持多个编号、兼容数字/run 简写，保持请求顺序并去重', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/runs/review?numbers=RUN0000049,50,run49',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    const runs = res.json().data.runs;
    expect(runs.map((run: { runNumber: string }) => run.runNumber)).toEqual([
      'RUN0000049',
      'RUN0000050',
    ]);
    expect(runs[0].items).toEqual([
      {
        caseId: 'col-3',
        expectedScript: null,
        actualScript: '实际话术三',
        judgeScore: null,
        judgeDimensions: null,
      },
    ]);
  });

  it('运行尚无结果时 items 为空', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/runs/review?numbers=RUN0000048',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.runs[0]).toEqual({
      runNumber: 'RUN0000048',
      runId: 'run-48',
      items: [],
    });
  });

  it('返回当前保存的自定义 judge 提示词', async () => {
    store.settings = [
      { key: 'judge.prompt', value: { systemPrompt: '自定义评审提示词' }, updated_at: new Date() },
    ];
    const res = await app.inject({
      method: 'GET',
      url: '/api/runs/review?numbers=RUN0000050',
      headers: auth,
    });
    expect(res.json().data.judgePrompt).toBe('自定义评审提示词');
    store.settings = [];
  });

  it('编号格式错误 / 缺少 numbers 返回 VALIDATION_ERROR', async () => {
    const bad = await app.inject({
      method: 'GET',
      url: '/api/runs/review?numbers=RUNabc',
      headers: auth,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('VALIDATION_ERROR');
    expect(bad.json().message).toContain('编号格式错误');

    const missing = await app.inject({ method: 'GET', url: '/api/runs/review', headers: auth });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe('VALIDATION_ERROR');
    expect(missing.json().message).toContain('numbers');
  });

  it('编号超过 20 个返回 VALIDATION_ERROR', async () => {
    const numbers = Array.from({ length: 21 }, (_, i) => i + 1).join(',');
    const res = await app.inject({
      method: 'GET',
      url: `/api/runs/review?numbers=${numbers}`,
      headers: auth,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('最多 20 个');
  });

  it('编号不存在返回 NOT_FOUND 并列出缺失编号', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/runs/review?numbers=RUN0000050,RUN0000099',
      headers: auth,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
    expect(res.json().message).toContain('RUN0000099');
  });
});
