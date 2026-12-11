import { describe, expect, it } from 'vitest';
import { extractP8Params, renderP8Template, resolveP8Params } from '@testagent/shared';

describe('P8 参数占位符', () => {
  it('变量值同时识别 ${name} 和 {{name}}', () => {
    expect(resolveP8Params('<a>${parm_a}</a>{{parm_b}}', { parm_a: '1', parm_b: '2' })).toEqual({
      text: '<a>1</a>2',
      missing: [],
    });
    expect(extractP8Params('${parm_a}{{parm_a}}{{parm_b}}')).toEqual(['parm_a', 'parm_b']);
  });

  it('埋数 SQL 只替换 ${name}，保留 {{name}}', () => {
    expect(
      resolveP8Params(
        'update t set a = ${parm_a}, b = {{parm_b}}',
        { parm_a: '1', parm_b: '2' },
        {
          braces: false,
        },
      ),
    ).toEqual({ text: 'update t set a = 1, b = {{parm_b}}', missing: [] });
    expect(extractP8Params('${parm_a} {{parm_b}}', { braces: false })).toEqual(['parm_a']);
  });

  it('没有测试数据时保持原样并返回缺失参数', () => {
    expect(resolveP8Params('${parm_a}-${parm_b}', { parm_a: '1' })).toEqual({
      text: '1-${parm_b}',
      missing: ['parm_b'],
    });
  });

  it('空值参数也算已提供', () => {
    expect(resolveP8Params('${parm_a}', { parm_a: '' })).toEqual({ text: '', missing: [] });
  });

  it('模板预览只替换 {{变量名}}', () => {
    expect(renderP8Template('<id>{{custId}}</id>{{missing}}', { custId: 'C001' })).toBe(
      '<id>C001</id>{{missing}}',
    );
  });
});
