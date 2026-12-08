import type { FastifyRequest } from 'fastify';
import { unauthorized } from '../errors.js';

/**
 * 受保护路由的鉴权 hook。
 * 未配置 Token 时（本地开发）放行；配置后要求 Bearer Token。
 */
export function createAuthenticate(token?: string) {
  return async function authenticate(request: FastifyRequest): Promise<void> {
    if (!token) return;
    if (request.headers.authorization !== `Bearer ${token}`) {
      throw unauthorized('未授权');
    }
  };
}
