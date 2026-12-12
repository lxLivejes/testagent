import { describe, expect, it } from 'vitest';
import { computeEvalTimeout } from '../src/runner.js';

const base = {
  perCaseTimeoutMs: 180_000,
  judgeTimeoutMs: 120_000,
  bufferMs: 60_000,
  maxMs: 4 * 60 * 60 * 1000,
};

describe('整体评测超时计算', () => {
  it('用例数不超过并发度时按一批计算', () => {
    // ceil(4/5)=1 批 × (180s + 120s) + 60s
    expect(computeEvalTimeout({ ...base, caseCount: 4, repeat: 1, concurrency: 5 })).toBe(360_000);
  });

  it('用例数超过并发度时按批次数放大', () => {
    // ceil(10/5)=2 批 × 300s + 60s
    expect(computeEvalTimeout({ ...base, caseCount: 10, repeat: 1, concurrency: 5 })).toBe(660_000);
  });

  it('repeat 计入总执行次数', () => {
    // ceil(5×2/5)=2 批 × 300s + 60s
    expect(computeEvalTimeout({ ...base, caseCount: 5, repeat: 2, concurrency: 5 })).toBe(660_000);
  });

  it('并发度小于 1 时按串行处理', () => {
    expect(computeEvalTimeout({ ...base, caseCount: 2, repeat: 1, concurrency: 0 })).toBe(660_000);
  });

  it('受绝对上限约束', () => {
    expect(
      computeEvalTimeout({
        perCaseTimeoutMs: 180_000,
        caseCount: 100,
        repeat: 5,
        concurrency: 1,
        judgeTimeoutMs: 120_000,
        bufferMs: 60_000,
        maxMs: 60_000,
      }),
    ).toBe(60_000);
  });
});
