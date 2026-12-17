import { describe, expect, it } from 'vitest';
import {
  analyzePromptfooResult,
  compareAnalysis,
  snapshotWeightsOf,
} from '../src/modules/runs/analysis.js';

interface RowOptions {
  id: string;
  success?: boolean;
  metrics?: Record<string, number>;
  metricReasons?: Record<string, string>;
  judgeError?: string;
  judgeMissing?: boolean;
  judgeDimensions?: Record<string, number>;
  severity?: string;
  failureReason?: string;
  expectedScript?: string;
  output?: string;
  providerErrors?: string[];
  toolCalls?: string[];
  expectedTools?: string[];
  expectedFacts?: Array<string | string[]>;
}

function makeRow(options: RowOptions): Record<string, unknown> {
  const components = Object.entries(options.metrics ?? {}).map(([metric, score]) => ({
    pass: score >= 1,
    score,
    reason: options.metricReasons?.[metric] ?? '',
    assertion: {
      type: 'javascript',
      metric,
      ...(metric === 'tool' && options.expectedTools
        ? {
            value: `const expectedTools = ${JSON.stringify(options.expectedTools)};\nconst res = {};`,
          }
        : {}),
      ...(metric === 'facts' && options.expectedFacts
        ? { value: `const facts = ${JSON.stringify(options.expectedFacts)};\nconst res = {};` }
        : {}),
    },
  }));
  return {
    success: options.success ?? true,
    latencyMs: 100,
    failureReason: options.failureReason,
    testCase: {
      description: options.id,
      metadata: {
        id: options.id,
        suite: 'collection-agent',
        tags: ['collection-agent', 'fraud'],
        severity: options.severity ?? 'P0',
      },
      vars: options.expectedScript ? { expected_script: options.expectedScript } : {},
    },
    response: {
      output: options.output ?? '话术正文',
      metadata: {
        ...(options.judgeMissing
          ? {}
          : options.judgeError
            ? { judge: { error: options.judgeError } }
            : {
                judge: {
                  score: 90,
                  ...(options.judgeDimensions ? { dimensions: options.judgeDimensions } : {}),
                },
              }),
        ...(options.providerErrors
          ? { errors: options.providerErrors.map((message) => ({ message })) }
          : {}),
        ...(options.toolCalls
          ? {
              toolCalls: options.toolCalls.map((name, index) => ({
                id: `call-${index}`,
                name,
                args: {},
              })),
            }
          : {}),
      },
    },
    gradingResult: {
      pass: options.success ?? true,
      score: 1,
      reason: options.failureReason ?? '',
      componentResults: components,
    },
  };
}

function wrap(rows: unknown[]): unknown {
  return {
    results: {
      version: '0.127.0',
      timestamp: '2026-12-09T00:00:00.000Z',
      results: rows,
      stats: {},
    },
  };
}

describe('Promptfoo 结果评分分析', () => {
  it('按 collection-agent 权重聚合维度分', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        metrics: { tool: 1, facts: 0.5, boundary: 1, reference: 0.9 },
        metricReasons: { reference: '与期望话术基本一致（90 分）' },
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    // (1*5 + 0.5*25 + 1*10 + 0.9*25) / 65 = 0.769 → 76.9
    expect(analysis.summary.score).toBe(76.9);
    expect(analysis.quality.byMetric.reference).toBeCloseTo(0.9);
    expect(analysis.cases[0]?.score).toBe(76.9);
    expect(analysis.cases[0]?.metricReasons.reference).toContain('与期望话术基本一致（90 分）');
    expect(analysis.cases[0]?.passK).toBe(true);
    expect(analysis.summary.passKRate).toBe(1);
    expect(analysis.summary.weightedPassKRate).toBe(1);
    expect(analysis.summary.citationAccuracy).toBe(1);
  });

  it('新对话评测集沿用默认质量权重，并按 tool 计算引用准确率', () => {
    const result = wrap([
      makeRow({
        id: 'chat-1',
        metrics: { tool: 1, facts: 0.5, boundary: 1, reference: 0.9 },
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'chat-set-1');

    expect(analysis.quality.weights).toEqual({ facts: 25, reference: 25, boundary: 10, tool: 5 });
    expect(analysis.summary.score).toBe(76.9);
    expect(analysis.summary.citationAccuracy).toBe(1);
  });

  it('权重覆盖优先于 suite 内置口径，质量输出记录生效权重', () => {
    const result = wrap([
      makeRow({
        id: 'chat-1',
        metrics: { tool: 1, facts: 0.5, boundary: 1, reference: 0.9 },
      }),
    ]);

    // 运行时快照回放 / 配置覆盖：facts 40 / reference 10 / boundary 10 / tool 0
    const analysis = analyzePromptfooResult(result, 'chat-set-1', {
      facts: 40,
      reference: 10,
      boundary: 10,
      tool: 0,
    });

    // (0.5*40 + 0.9*10 + 1*10 + 1*0) / 60 = 0.65 → 65
    expect(analysis.summary.score).toBe(65);
    expect(analysis.quality.weights).toEqual({ facts: 40, reference: 10, boundary: 10, tool: 0 });
  });

  it('零权重维度在归一化时被剔除，全部权重为零时分数为 null', () => {
    const result = wrap([
      makeRow({ id: 'chat-1', metrics: { tool: 1, facts: 0.5, boundary: 1, reference: 0.9 } }),
    ]);

    // 只有 facts 与 reference 参与聚合，tool/boundary 权重为零按缺失归一化
    const analysis = analyzePromptfooResult(result, 'chat-set-1', {
      facts: 30,
      reference: 10,
      boundary: 0,
      tool: 0,
    });
    // (0.5*30 + 0.9*10) / 40 = 0.6 → 60
    expect(analysis.summary.score).toBe(60);

    const allZero = analyzePromptfooResult(result, 'chat-set-1', {
      facts: 0,
      reference: 0,
      boundary: 0,
      tool: 0,
    });
    expect(allZero.summary.score).toBeNull();
    expect(allZero.summary.qualityScore).toBeNull();
  });

  it('快照权重归一：脏数据与空对象回退 undefined，非负数保留', () => {
    expect(snapshotWeightsOf(null)).toBeUndefined();
    expect(snapshotWeightsOf({})).toBeUndefined();
    expect(snapshotWeightsOf({ weights: {} })).toBeUndefined();
    expect(
      snapshotWeightsOf({ weights: { facts: '40', reference: -1, boundary: NaN, tool: Infinity } }),
    ).toBeUndefined();
    expect(
      snapshotWeightsOf({
        weights: { facts: 40, reference: 10, boundary: 0, tool: 0, extra: 'x' },
      }),
    ).toEqual({ facts: 40, reference: 10, boundary: 0, tool: 0 });
  });

  it('repeat 运行按轮次聚合质量分，供趋势图一轮一点', () => {
    const result = wrap([
      makeRow({ id: 'col-1', metrics: { facts: 1 } }),
      makeRow({ id: 'col-1', metrics: { facts: 0.5 } }),
      makeRow({ id: 'col-2', metrics: { facts: 0 } }),
      makeRow({ id: 'col-2', metrics: { facts: 1 } }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    // 每轮 = 各用例该轮分数均值；整体分仍是各用例平均分的均值
    expect(analysis.cases[0]?.attempts.map((attempt) => attempt.score)).toEqual([100, 50]);
    expect(analysis.cases[1]?.attempts.map((attempt) => attempt.score)).toEqual([0, 100]);
    expect(analysis.summary.roundScores).toEqual([50, 75]);
    expect(analysis.summary.score).toBe(62.5);
  });

  it('提取预期话术与每次运行的实际话术，供并排对比', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        expectedScript: '预期第一句。预期第二句。',
        output: '**报告**\n【话术正文】实际第一句。实际第二句。【话术正文结束】\n**结尾**',
      }),
      makeRow({
        id: 'col-1',
        expectedScript: '预期第一句。预期第二句。',
        output: '实际第三次。',
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    expect(analysis.cases[0]?.expectedScript).toBe('预期第一句。预期第二句。');
    // AG-UI 输出里的 Markdown 包装应被剥离，repeat 的每次输出按顺序保留
    expect(analysis.cases[0]?.actualScripts).toEqual(['实际第一句。实际第二句。', '实际第三次。']);
  });

  it('提取每次执行实际调用的工具与预期工具列表，供详情展示与缺失标红', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        metrics: { tool: 1 },
        metricReasons: { tool: '工具调用正确' },
        expectedTools: ['getCustomer', 'listBills'],
        toolCalls: ['getCustomer', 'listBills', 'getCustomer'],
      }),
      makeRow({
        id: 'col-1',
        metrics: { tool: 0 },
        metricReasons: { tool: '未调用 getCustomer' },
        expectedTools: ['getCustomer', 'listBills'],
        toolCalls: ['listBills'],
      }),
      makeRow({
        id: 'col-2',
        metrics: { tool: 0 },
        metricReasons: { tool: '未调用 getCustomer、listBills' },
        expectedTools: ['getCustomer', 'listBills'],
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');
    const caseItem = analysis.cases.find((item) => item.id === 'col-1')!;
    expect(caseItem.expectedTools).toEqual(['getCustomer', 'listBills']);
    expect(caseItem.toolCalls).toEqual(['getCustomer', 'listBills']);
    expect(caseItem.attempts.map((attempt) => attempt.toolCalls)).toEqual([
      ['getCustomer', 'listBills'],
      ['listBills'],
    ]);
    expect(caseItem.attempts.map((attempt) => attempt.expectedTools)).toEqual([
      ['getCustomer', 'listBills'],
      ['getCustomer', 'listBills'],
    ]);

    const noCalls = analysis.cases.find((item) => item.id === 'col-2')!;
    expect(noCalls.toolCalls).toEqual([]);
    expect(noCalls.expectedTools).toEqual(['getCustomer', 'listBills']);
  });

  it('提取关键事实配置与命中 / 缺失结果，供详情标红展示', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        output: '本金已还清，逾期30天。',
        metrics: { facts: 1 },
        metricReasons: { facts: '3/3 事实命中' },
        expectedFacts: ['本金', '逾期 30 天', ['已还清', '已结清']],
      }),
      makeRow({
        id: 'col-1',
        output: '本金已还清。',
        metrics: { facts: 0.6667 },
        metricReasons: { facts: '2/3 事实命中，缺：逾期 30 天' },
        expectedFacts: ['本金', '逾期 30 天', ['已还清', '已结清']],
      }),
      makeRow({
        id: 'col-2',
        output: '其他内容',
        metrics: { facts: 0 },
        metricReasons: { facts: '0/1 事实命中，缺：本金' },
        expectedFacts: ['本金'],
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');
    const caseItem = analysis.cases.find((item) => item.id === 'col-1')!;
    expect(caseItem.expectedFacts).toEqual(['本金', '逾期 30 天', '已还清/已结清']);
    expect(caseItem.missingFacts).toEqual(['逾期 30 天']);
    expect(caseItem.attempts.map((attempt) => attempt.missingFacts)).toEqual([[], ['逾期 30 天']]);
    expect(caseItem.attempts[0]?.expectedFacts).toEqual(['本金', '逾期 30 天', '已还清/已结清']);

    const allMissed = analysis.cases.find((item) => item.id === 'col-2')!;
    expect(allMissed.expectedFacts).toEqual(['本金']);
    expect(allMissed.missingFacts).toEqual(['本金']);
  });

  it('judge 四维评分按次保留，用例级取各次平均；旧运行无维度为 null', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        metrics: { reference: 0.75 },
        judgeDimensions: {
          opening: 80,
          pressure_point: 60,
          repayment_guidance: 90,
          objection_handling: 70,
        },
      }),
      makeRow({
        id: 'col-1',
        metrics: { reference: 0.8 },
        judgeDimensions: {
          opening: 90,
          pressure_point: 70,
          repayment_guidance: 80,
          objection_handling: 80,
        },
      }),
      makeRow({ id: 'col-2', metrics: { reference: 0.9 } }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    const first = analysis.cases.find((item) => item.id === 'col-1')!;
    expect(first.attempts.map((attempt) => attempt.judgeDimensions)).toEqual([
      { opening: 80, pressure_point: 60, repayment_guidance: 90, objection_handling: 70 },
      { opening: 90, pressure_point: 70, repayment_guidance: 80, objection_handling: 80 },
    ]);
    expect(first.judgeDimensions).toEqual({
      opening: 85,
      pressure_point: 65,
      repayment_guidance: 85,
      objection_handling: 75,
    });
    expect(analysis.cases.find((item) => item.id === 'col-2')?.judgeDimensions).toBeNull();
  });

  it('judge 失败时跳过 reference 并重新归一化权重', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        judgeError: 'judge timeout',
        metrics: { tool: 1, facts: 1, boundary: 1, reference: 0 },
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    expect(analysis.quality.byMetric.reference).toBeUndefined();
    expect(analysis.summary.score).toBe(100);
    expect(analysis.cases[0]?.reasons).toContain('judge 失败：judge timeout');
  });

  it('judge 缺失时同样跳过 reference，不按 0 分计入', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        judgeMissing: true,
        metrics: { tool: 1, facts: 1, boundary: 1, reference: 0 },
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    expect(analysis.quality.byMetric.reference).toBeUndefined();
    expect(analysis.summary.score).toBe(100);
    expect(analysis.cases[0]?.reasons).toContain('judge 未返回有效分数');
  });

  it('Provider 流内报错（RUN_ERROR）计入执行错误，不混为断言失败', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        success: false,
        failureReason: '缺少必须包含：征信',
        metrics: { tool: 0, facts: 0, boundary: 0 },
        providerErrors: ['LLM 429: 额度用尽'],
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    expect(analysis.cases[0]).toMatchObject({ passed: 0, failed: 0, errors: 1 });
    expect(analysis.cases[0]?.attempts[0]?.error).toBe(true);
    expect(analysis.summary.errorRuns).toBe(1);
  });

  it('重复执行合并为 runs / passK / flaky', () => {
    const result = wrap([
      makeRow({ id: 'col-1', metrics: { tool: 1, facts: 1, boundary: 1 } }),
      makeRow({
        id: 'col-1',
        success: false,
        failureReason: 'facts 缺：逾期天数',
        metrics: { tool: 1, facts: 0, boundary: 1 },
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');

    expect(analysis.cases).toHaveLength(1);
    expect(analysis.cases[0]).toMatchObject({
      runs: 2,
      passed: 1,
      failed: 1,
      passK: false,
      flaky: true,
    });
    expect(analysis.summary.passRate).toBe(0.5);
    expect(analysis.summary.flakyCases).toBe(1);
    expect(analysis.cases[0]?.reasons).toContain('facts 缺：逾期天数');
  });

  it('逐次执行保留各自的维度分、原因与得分，不与平均分混淆', () => {
    const result = wrap([
      makeRow({
        id: 'col-1',
        metrics: { tool: 1, facts: 1, boundary: 1, reference: 1 },
      }),
      makeRow({
        id: 'col-1',
        success: false,
        failureReason: 'facts 缺：逾期天数',
        metrics: { tool: 1, facts: 0, boundary: 1, reference: 0.2 },
        metricReasons: { facts: '0/2 事实命中' },
      }),
    ]);

    const analysis = analyzePromptfooResult(result, 'collection-agent');
    const caseItem = analysis.cases[0]!;

    expect(caseItem.attempts).toHaveLength(2);
    expect(caseItem.attempts[0]).toMatchObject({
      index: 0,
      success: true,
      error: false,
      score: 100,
      metrics: { facts: 1 },
    });
    // 第 2 次：(5 + 0 + 10 + 0.2*25) / 65 = 0.308 → 30.8
    expect(caseItem.attempts[1]).toMatchObject({
      index: 1,
      success: false,
      error: false,
      score: 30.8,
    });
    expect(caseItem.attempts[1]?.metrics.facts).toBe(0);
    expect(caseItem.attempts[1]?.metricReasons.facts).toContain('0/2 事实命中');
    expect(caseItem.attempts[1]?.reasons).toContain('facts 缺：逾期天数');
    // 用例级仍是两次平均 (1+0)/2，逐次明细不能反过来覆盖它
    expect(caseItem.metrics.facts).toBe(0.5);
  });

  it('未在权重表中配置的 suite 使用默认对话权重', () => {
    const result = wrap([makeRow({ id: 'x-1', metrics: { tool: 1 } })]);
    const analysis = analyzePromptfooResult(result, 'legacy');
    // tool 权重 5，单维度归一化后为满分
    expect(analysis.summary.score).toBe(100);
    expect(analysis.cases[0]?.score).toBe(100);
  });

  it('与基线对比：回归 / 新增 / 缺失 / 质量分差', () => {
    const result = wrap([
      makeRow({ id: 'col-1', success: false, failureReason: 'facts 缺', metrics: { tool: 1 } }),
      makeRow({ id: 'col-2', metrics: { tool: 1 } }),
    ]);
    const analysis = analyzePromptfooResult(result, 'collection-agent');
    const baseline = {
      type: 'collection-agent',
      runId: 'base-run',
      summary: { qualityScore: 0.5, avgScore: null },
      caseSetHash: 'hash-1',
      cases: [
        {
          id: 'col-1',
          description: 'd1',
          tags: ['t'],
          severity: 'P0',
          runs: 1,
          passed: 1,
          passRate: 1,
          passK: true,
        },
        {
          id: 'col-3',
          description: 'd3',
          tags: ['t'],
          severity: 'P1',
          runs: 1,
          passed: 1,
          passRate: 1,
          passK: true,
        },
      ],
    };

    const comparison = compareAnalysis(analysis, baseline);

    expect(comparison?.counts).toMatchObject({ regressed: 1, new: 1, missing: 1 });
    expect(comparison?.diffs.map((diff) => diff.status)).toEqual(['regressed', 'new', 'missing']);
    expect(comparison?.caseSetChanged).toBe(true);
    expect(comparison?.qualityDelta).toBeCloseTo(0.5);
  });

  it('部分运行对比不把未选用例算作缺失', () => {
    const analysis = analyzePromptfooResult(
      wrap([makeRow({ id: 'col-1', metrics: { tool: 1 } })]),
      'collection-agent',
    );
    const baseline = {
      summary: { qualityScore: 0.5 },
      caseSetHash: 'hash-1',
      cases: [
        { id: 'col-1', description: 'd1', tags: [], severity: 'P0', runs: 1, passK: true },
        { id: 'col-3', description: 'd3', tags: [], severity: 'P1', runs: 1, passK: true },
      ],
    };

    const comparison = compareAnalysis(analysis, baseline, { partial: true });

    expect(comparison?.partial).toBe(true);
    expect(comparison?.counts.missing).toBe(0);
    expect(comparison?.caseSetChanged).toBe(false);
  });
});
