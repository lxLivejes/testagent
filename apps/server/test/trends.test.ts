import { describe, expect, it } from 'vitest';
import { buildCaseTrend, type CaseTrendRow } from '../src/modules/trends/service.js';

function row(id: string, createdAt: string, analysis: unknown): CaseTrendRow {
  return { id, seq: 1, status: 'succeeded', created_at: new Date(createdAt), analysis };
}

describe('用例维度趋势映射', () => {
  it('按 suite 过滤，展开逐用例结果并按严重级别排序', () => {
    const rows = [
      row('run-1', '2026-01-01T00:00:00Z', {
        suite: 'collection-agent',
        partial: false,
        caseSetHash: 'abc',
        caseStats: [
          {
            id: 'col-2',
            description: '第二个用例',
            severity: 'P1',
            score: 40,
            passRate: 0.5,
            passK: false,
            flaky: true,
            runs: 2,
          },
          {
            id: 'col-1',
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
        suite: 'legacy',
        caseStats: [{ id: 'legacy-1', passK: true, passRate: 1 }],
      }),
      row('run-2', '2026-01-02T00:00:00Z', {
        suite: 'collection-agent',
        partial: true,
        caseSetHash: 'def',
        caseStats: [{ id: 'col-2', description: '第二个用例', severity: 'P1', passK: true }],
      }),
    ];

    const result = buildCaseTrend(rows, 'collection-agent');

    expect(result.cases.map((item) => item.id)).toEqual(['col-1', 'col-2']);
    expect(result.points.map((point) => point.runId)).toEqual(['run-1', 'run-2']);
    expect(result.points[0]).toMatchObject({
      partial: false,
      caseSetHash: 'abc',
      results: { 'col-1': { score: 90, passRate: 1, passK: true, flaky: false } },
    });
    expect(result.points[1]).toMatchObject({
      partial: true,
      caseSetHash: 'def',
      results: { 'col-2': { passK: true } },
    });
    // 部分运行未跑到的用例不能补成失败点
    expect(result.points[1]?.results['col-1']).toBeUndefined();
  });

  it('跳过无逐用例摘要的历史运行与畸形条目', () => {
    const result = buildCaseTrend(
      [
        row('legacy', '2026-01-01T00:00:00Z', {
          suite: 'collection-agent',
          score: 80,
          passRate: 1,
        }),
        row('bad', '2026-01-02T00:00:00Z', {
          suite: 'collection-agent',
          caseStats: [null, { description: '缺 id' }, { id: 'ok', passK: true, passRate: 0.5 }],
        }),
      ],
      'collection-agent',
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
