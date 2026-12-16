import { describe, expect, it } from 'vitest';
import { normalizeCaseRecord, normalizeP8CaseRecord } from '../src/modules/cases/service.js';

describe('用例 record 归一化', () => {
  it('补默认值并把逗号分隔字符串拆成数组', () => {
    const record = normalizeCaseRecord('collection-agent', {
      id: ' c1 ',
      query: ' q ',
      tags: '催收, 新增',
      severity: 'p0',
      expected_script_contains: 'a, b',
    });

    expect(record).toMatchObject({
      id: 'c1',
      suite: 'collection-agent',
      query: 'q',
      tags: ['催收', '新增'],
      severity: 'P0',
      repeat: 1,
      expected_script_contains: ['a', 'b'],
    });
  });

  it('预期事实备注按索引保留，全空时不落库', () => {
    const record = normalizeCaseRecord('collection-agent', {
      id: 'c-remarks',
      query: 'q',
      expected_facts: [['逾期 27 天', '逾期27天'], '12,800.00'],
      expected_facts_remarks: [' 逾期天数 ', '金额'],
    });
    expect(record.expected_facts_remarks).toEqual(['逾期天数', '金额']);

    const cleared = normalizeCaseRecord('collection-agent', {
      id: 'c-remarks-2',
      query: 'q',
      expected_facts: ['12,800.00'],
      expected_facts_remarks: ['', ' '],
    });
    expect(cleared).not.toHaveProperty('expected_facts_remarks');
  });

  it('保留高级字段，并强制 id/suite 与路径一致', () => {
    const record = normalizeCaseRecord('collection-agent', {
      id: 'c2',
      suite: 'legacy',
      query: 'q',
      custom_field: { keep: true },
    });

    expect(record.suite).toBe('collection-agent');
    expect(record.id).toBe('c2');
    expect(record.custom_field).toEqual({ keep: true });
    expect(record.repeat).toBe(1);
    expect(record.tags).toEqual(['untagged']);
  });

  it('预期工具按行保存，参数与备注保留，整行留空跳过，旧单工具字段丢弃', () => {
    const record = normalizeCaseRecord('collection-agent', {
      id: 'c-tools',
      query: 'q',
      expected_tool: 'legacy_tool',
      expected_tool_args: { customer_id: 'C1' },
      expected_tools: [
        { tool: ' query_customer ', args: { customer_id: 'C1' }, remark: ' 查客户 ' },
        { tool: 'recommend_collection_script' },
        { tool: '', args: '', remark: '' },
      ],
    });

    expect(record.expected_tools).toEqual([
      { tool: 'query_customer', args: { customer_id: 'C1' }, remark: '查客户' },
      { tool: 'recommend_collection_script' },
    ]);
    expect(record).not.toHaveProperty('expected_tool');
    expect(record).not.toHaveProperty('expected_tool_args');

    const cleared = normalizeCaseRecord('collection-agent', {
      id: 'c-tools-2',
      query: 'q',
      expected_tools: [{ tool: '', args: '', remark: '' }],
    });
    expect(cleared).not.toHaveProperty('expected_tools');
  });

  it('query 必填、id 只允许安全字符', () => {
    expect(() => normalizeCaseRecord('collection-agent', { id: 'c3', query: '  ' })).toThrow(
      'record.query',
    );
    expect(() => normalizeCaseRecord('collection-agent', { id: 'bad id', query: 'q' })).toThrow(
      'record.id',
    );
  });

  it('归一化预期行为与话术包含/拒答关键词', () => {
    const record = normalizeCaseRecord('collection-agent', {
      id: 'c6',
      query: 'q',
      expected_behavior: ' abstain ',
      expected_script_contains: '逾期, 还款',
      expected_script_not_contains: ['已立案'],
      abstain_patterns: '未找到，无法',
    });

    expect(record.expected_behavior).toBe('abstain');
    expect(record.expected_script_contains).toEqual(['逾期', '还款']);
    expect(record.expected_script_not_contains).toEqual(['已立案']);
    expect(record.abstain_patterns).toEqual(['未找到', '无法']);
  });

  it('expected_behavior 只接受 answer / abstain / clarify', () => {
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c7',
        query: 'q',
        expected_behavior: 'unknown',
      }),
    ).toThrow('expected_behavior');
  });

  it('expected_tools / expected_facts 做类型与唯一性校验', () => {
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c4',
        query: 'q',
        expected_tools: 'not-array',
      }),
    ).toThrow('expected_tools');
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c4b',
        query: 'q',
        expected_tools: [{ tool: 'a', args: ['not', 'object'] }],
      }),
    ).toThrow('expected_tools');
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c4c',
        query: 'q',
        expected_tools: [{ tool: 'a' }, { tool: 'a' }],
      }),
    ).toThrow('工具名重复');
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c4d',
        query: 'q',
        expected_tools: [{ tool: '', remark: '缺工具名' }],
      }),
    ).toThrow('工具名必填');
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c5',
        query: 'q',
        expected_facts: 'not-array',
      }),
    ).toThrow('expected_facts');
  });
});

describe('P8 用例 record 归一化', () => {
  const base = {
    id: 'p8-1',
    custId: 'C001',
    testData: [],
  };

  it('保留与对话用例同名的评测字段', () => {
    const record = normalizeP8CaseRecord('p8-set', {
      ...base,
      expected_tools: [
        { tool: ' recommend_collection_script ', args: { customer_id: 'C1' }, remark: '推荐' },
      ],
      expected_script_contains: ['还款'],
      forbidden: ['起诉'],
      expected_facts: [['逾期 27 天', '逾期27天'], '12,800.00'],
    });

    expect(record).toMatchObject({
      id: 'p8-1',
      suite: 'p8-set',
      expected_tools: [
        { tool: 'recommend_collection_script', args: { customer_id: 'C1' }, remark: '推荐' },
      ],
      expected_script_contains: ['还款'],
      forbidden: ['起诉'],
      expected_facts: [['逾期 27 天', '逾期27天'], '12,800.00'],
    });

    expect(() =>
      normalizeP8CaseRecord('p8-set', {
        ...base,
        expected_tools: [{ tool: 'a' }, { tool: 'a' }],
      }),
    ).toThrow('工具名重复');
  });

  it('评测字段缺省时给空数组，事实结构不合法直接报错', () => {
    const record = normalizeP8CaseRecord('p8-set', base);
    expect(record.expected_tools).toEqual([]);
    expect(record.expected_script_contains).toEqual([]);
    expect(record.forbidden).toEqual([]);
    expect(record.expected_facts).toEqual([]);
    expect(record.testData).toEqual([]);

    expect(() => normalizeP8CaseRecord('p8-set', { ...base, expected_facts: [[1]] })).toThrow();
  });

  it('预期事实备注与事实一起保存', () => {
    const record = normalizeP8CaseRecord('p8-set', {
      ...base,
      expected_facts: ['逾期 27 天', ['本金', '贷款本金']],
      expected_facts_remarks: ['核心事实', ''],
    });
    expect(record.expected_facts).toEqual(['逾期 27 天', ['本金', '贷款本金']]);
    expect(record.expected_facts_remarks).toEqual(['核心事实', '']);
  });

  it('交易字段已移到全局配置，用例只保留测试数据', () => {
    const record = normalizeP8CaseRecord('p8-set', {
      ...base,
      txCode: 'LN010013',
      message: '<REQUEST/>',
      vars: { body: 'x' },
      testData: [{ key: 'parm_a', value: '123', remark: '参数1' }],
    });

    expect(record.txCode).toBeUndefined();
    expect(record.message).toBeUndefined();
    expect(record.vars).toBeUndefined();
    expect(record.testData).toEqual([{ key: 'parm_a', value: '123', remark: '参数1' }]);
  });

  it('测试数据参数重复或占用 custId 时直接报错', () => {
    expect(() =>
      normalizeP8CaseRecord('p8-set', {
        ...base,
        testData: [
          { key: 'parm_a', value: '1' },
          { key: 'parm_a', value: '2' },
        ],
      }),
    ).toThrow('参数字段重复');

    expect(() =>
      normalizeP8CaseRecord('p8-set', {
        ...base,
        testData: [{ key: 'custId', value: 'C1' }],
      }),
    ).toThrow('custId');
  });
});
