import { describe, expect, it } from 'vitest';
import { normalizeCaseRecord } from '../src/modules/cases/service.js';

describe('用例 record 归一化', () => {
  it('补默认值并把逗号分隔字符串拆成数组', () => {
    const record = normalizeCaseRecord('smoke', {
      id: ' c1 ',
      query: ' q ',
      tags: 'smoke, 新增',
      severity: 'p0',
      expected_contains: 'a, b',
    });

    expect(record).toMatchObject({
      id: 'c1',
      suite: 'smoke',
      query: 'q',
      tags: ['smoke', '新增'],
      severity: 'P0',
      repeat: 1,
      expected_contains: ['a', 'b'],
    });
  });

  it('保留高级字段，并强制 id/suite 与路径一致', () => {
    const record = normalizeCaseRecord('collection-agent', {
      id: 'c2',
      suite: 'smoke',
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
    expect(() => normalizeCaseRecord('smoke', { id: 'c3', query: '  ' })).toThrow('record.query');
    expect(() => normalizeCaseRecord('smoke', { id: 'bad id', query: 'q' })).toThrow('record.id');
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
