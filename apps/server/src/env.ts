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
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().trim().optional());

/** 数字型可选配置同样把空串按未配置处理（coerce('') 会得到 0） */
const optionalPositiveInt = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().positive().optional(),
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

  /** 单次 Agent 响应/评测超时；设置后覆盖 Agent 配置里的 response.timeoutMs */
  AGENT_RESPONSE_TIMEOUT_MS: optionalPositiveInt,

  /** 同时执行的运行数（内存队列并发上限，1–20）；P8 与对话评测共用该上限 */
  RUNNER_CONCURRENCY: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(20).default(5),
  ),
  /** 单个运行内用例的并行度（Promptfoo --max-concurrency，1–20）；默认 1 即逐条串行 */
  EVAL_CASES_CONCURRENCY: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(20).default(1),
  ),
  /** 整体评测超时的额外缓冲（毫秒），覆盖 Promptfoo 启动 / 登录等固定开销 */
  EVAL_TIMEOUT_BUFFER_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().nonnegative().default(60_000),
  ),
  /** 整体评测超时的绝对上限（毫秒），防止大用例集 / repeat 下算出过大预算 */
  EVAL_MAX_TIMEOUT_MS: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number()
      .int()
      .positive()
      .default(4 * 60 * 60 * 1000),
  ),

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
