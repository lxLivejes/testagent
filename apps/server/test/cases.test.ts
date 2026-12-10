import { describe, expect, it } from 'vitest';
import { normalizeCaseRecord } from '../src/modules/cases/service.js';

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

  it('保留高级字段，并强制 id/suite 与路径一致', () => {
    const record = normalizeCaseRecord('collection-agent', {
      id: 'c2',
      suite: 'legacy',
      query: 'q',
      expected_tool_args: { customer_id: 'C1' },
      custom_field: { keep: true },
    });

    expect(record.suite).toBe('collection-agent');
    expect(record.id).toBe('c2');
    expect(record.expected_tool_args).toEqual({ customer_id: 'C1' });
    expect(record.custom_field).toEqual({ keep: true });
    expect(record.repeat).toBe(1);
    expect(record.tags).toEqual(['untagged']);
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

  it('expected_tool_args / expected_facts 做类型校验', () => {
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c4',
        query: 'q',
        expected_tool_args: ['not', 'object'],
      }),
    ).toThrow('expected_tool_args');
    expect(() =>
      normalizeCaseRecord('collection-agent', {
        id: 'c5',
        query: 'q',
        expected_facts: 'not-array',
      }),
    ).toThrow('expected_facts');
  });
});
