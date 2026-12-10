import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ok } from '../../http.js';
import { listP8Environments } from './service.js';

const QuerySchema = z.object({
  /** refresh=1 跳过缓存；创建 Agent 时服务端校验会自行强制刷新 */
  refresh: z.enum(['0', '1']).optional(),
});

export function registerPiRoutes(app: FastifyInstance): void {
  // 环境目录：给「新建 Agent → P8 接口测试」的下拉用。
  // 只回传安全字段，targetDb 密码等连接信息不出服务端。
  app.get('/api/pi/environments', async (request) => {
    const query = QuerySchema.parse(request.query);
    return ok(await listP8Environments({ refresh: query.refresh === '1' }));
  });
}
