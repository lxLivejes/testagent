import { describe, expect, it } from 'vitest';
import { PaginationQuerySchema } from '../src/common/pagination';

describe('分页参数', () => {
  it('缺省为第 1 页、每页 20 条', () => {
    expect(PaginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it('pageSize 超过 100 直接拒绝', () => {
    expect(() => PaginationQuerySchema.parse({ pageSize: '101' })).toThrow();
  });

  it('接受字符串形式的 query 参数', () => {
    expect(PaginationQuerySchema.parse({ page: '2', pageSize: '50' })).toEqual({
      page: 2,
      pageSize: 50,
    });
  });
});
