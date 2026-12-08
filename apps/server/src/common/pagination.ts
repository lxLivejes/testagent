import { z } from 'zod';

/** 列表接口统一分页参数：默认 20，上限 100 */
export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export function offsetOf(query: PaginationQuery): number {
  return (query.page - 1) * query.pageSize;
}
