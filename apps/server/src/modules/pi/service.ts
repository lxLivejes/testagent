/**
 * PI 环境目录：Agent 创建时的环境下拉数据源。
 *
 * 环境列表变化不频繁，缓存 PI_ENV_CACHE_TTL_MS；并发请求共用同一个 inflight Promise，
 * 避免同时登录 PI（同渠道重复登录会互相踢掉会话）。
 */

import { env } from '../../env.js';
import { unavailable, validation } from '../../errors.js';
import { PiError, getPiClient, type PiEnvironment } from '../../integrations/pi/client.js';
import type { PiEnvironmentItem, PiEnvironmentList } from '@testagent/shared';

interface CacheEntry {
  items: PiEnvironment[];
  fetchedAt: number;
}

let cache: CacheEntry | null = null;
let inflight: Promise<CacheEntry> | null = null;

function toResponse(entry: CacheEntry): PiEnvironmentList {
  const items: PiEnvironmentItem[] = entry.items.map((item) => ({
    code: item.code,
    name: item.name,
    mode: item.mode,
    enabled: item.enabled,
    targetDbType: item.targetDbType,
  }));
  return { items, fetchedAt: new Date(entry.fetchedAt).toISOString() };
}

async function fetchEnvironments(): Promise<CacheEntry> {
  if (inflight) return inflight;

  const client = getPiClient();
  if (!client) {
    throw unavailable(
      'PI 未配置：请设置 PI_API_BASE_URL，以及 PI_API_USERNAME / PI_API_PASSWORD（或 PI_API_TOKEN）',
    );
  }

  const request = client
    .listEnvironments()
    .then((items) => {
      const entry = { items, fetchedAt: Date.now() };
      cache = entry;
      return entry;
    })
    .catch((err: unknown) => {
      if (err instanceof PiError) {
        throw unavailable(`获取 PI 环境失败：${err.message}`);
      }
      throw unavailable('获取 PI 环境失败：PI 不可达');
    })
    .finally(() => {
      inflight = null;
    });

  inflight = request;
  return request;
}

export async function listP8Environments(
  options: { refresh?: boolean } = {},
): Promise<PiEnvironmentList> {
  const fresh = cache && Date.now() - cache.fetchedAt < env.PI_ENV_CACHE_TTL_MS;
  if (!options.refresh && fresh && cache) return toResponse(cache);
  return toResponse(await fetchEnvironments());
}

/**
 * 新建/编辑 Agent 时校验 envCode。
 * 先看缓存；缓存里没有就强制刷新一次，避免刚在 PI 建好的环境被 60 秒缓存挡住。
 */
export async function assertP8Environment(code: string): Promise<PiEnvironment> {
  const normalized = code.trim();
  const cached = await listP8Environments();
  let found = cached.items.find((item) => item.code === normalized && item.enabled);
  if (!found) {
    const refreshed = await listP8Environments({ refresh: true });
    found = refreshed.items.find((item) => item.code === normalized && item.enabled);
  }
  if (!found) {
    throw validation(`执行环境 ${normalized} 不存在或已停用，请在 PI「配置管理 → 环境配置」中检查`);
  }
  return {
    code: found.code,
    name: found.name,
    mode: found.mode,
    enabled: found.enabled,
    targetDbType: found.targetDbType,
  };
}

/** 测试用：清掉缓存与飞行中的请求 */
export function resetPiEnvironmentCacheForTests(): void {
  cache = null;
  inflight = null;
}
