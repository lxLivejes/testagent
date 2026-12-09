import { describe, expect, it } from 'vitest';
import { buildCaseTrend, type CaseTrendRow } from '../src/modules/trends/service.js';

function row(id: string, createdAt: string, analysis: unknown): CaseTrendRow {
  return { id, seq: 1, status: 'succeeded', created_at: new Date(createdAt), analysis };
}

describe('用例维度趋势映射', () => {
  it('按 suite 过滤，展开逐用例结果并按严重级别排序', () => {
    const rows = [
      row('run-1', '2026-01-01T00:00:00Z', {
        suite: 'smoke',
        partial: false,
        caseSetHash: 'abc',
        caseStats: [
          {
            id: 'smoke-2',
            description: '第二个用例',
            severity: 'P1',
            score: 40,
            passRate: 0.5,
            passK: false,
            flaky: true,
            runs: 2,
          },
          {
            id: 'smoke-1',
            description: '第一个用例',
            severity: 'P0',
            score: 90,
            passRate: 1,
            passK: true,
            flaky: false,
            runs: 1,
          },
        ],
      }),
      row('run-other', '2026-01-01T00:00:00Z', {
        suite: 'collection-agent',
        caseStats: [{ id: 'col-1', passK: true, passRate: 1 }],
      }),
      row('run-2', '2026-01-02T00:00:00Z', {
        suite: 'smoke',
        partial: true,
        caseSetHash: 'def',
        caseStats: [{ id: 'smoke-2', description: '第二个用例', severity: 'P1', passK: true }],
      }),
    ];

    const result = buildCaseTrend(rows, 'smoke');

    expect(result.cases.map((item) => item.id)).toEqual(['smoke-1', 'smoke-2']);
    expect(result.points.map((point) => point.runId)).toEqual(['run-1', 'run-2']);
    expect(result.points[0]).toMatchObject({
      partial: false,
      caseSetHash: 'abc',
      results: { 'smoke-1': { score: 90, passRate: 1, passK: true, flaky: false } },
    });
    expect(result.points[1]).toMatchObject({
      partial: true,
      caseSetHash: 'def',
      results: { 'smoke-2': { passK: true } },
    });
    // 部分运行未跑到的用例不能补成失败点
    expect(result.points[1]?.results['smoke-1']).toBeUndefined();
  });

  it('跳过无逐用例摘要的历史运行与畸形条目', () => {
    const result = buildCaseTrend(
      [
        row('legacy', '2026-01-01T00:00:00Z', { suite: 'smoke', score: 80, passRate: 1 }),
        row('bad', '2026-01-02T00:00:00Z', {
          suite: 'smoke',
          caseStats: [null, { description: '缺 id' }, { id: 'ok', passK: true, passRate: 0.5 }],
        }),
      ],
      'smoke',
    );

    expect(result.points.map((point) => point.runId)).toEqual(['bad']);
    expect(result.cases).toEqual([{ id: 'ok', description: 'ok', severity: 'P2' }]);
    expect(result.points[0]?.results['ok']).toEqual({
      score: null,
      passRate: 0.5,
      passK: true,
      flaky: false,
    });
  });
});
