import path from 'node:path';
import { z } from 'zod';

for (const file of [
  path.resolve(process.cwd(), '.env'),
  path.resolve(process.cwd(), '../../.env'),
]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // 没有该文件就继续尝试下一个
  }
}

/** .env 里留空的项按未配置处理，避免 z.string().url() 把空串判成非法 */
const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().optional(),
);

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(35110),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://testagent:testagent@127.0.0.1:5434/testagent'),
  API_TOKEN: z.string().optional(),
  AUTO_MIGRATE: z.string().default('true'),
  SEED_DEMO_DATA: z.string().default('true'),
  WEB_DIST: z.string().optional(),

  // TestAgent-PI 接入：p8-exec / param-query 免鉴权，只有环境列表需要登录态
  PI_API_BASE_URL: optionalString,
  PI_API_USERNAME: optionalString,
  PI_API_PASSWORD: optionalString,
  PI_API_TOKEN: optionalString,
  PI_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  PI_P8_TIMEOUT_MS: z.coerce.number().int().positive().default(90000),
  PI_ENV_CACHE_TTL_MS: z.coerce.number().int().nonnegative().default(60000),
});

export const env = EnvSchema.parse(process.env);
