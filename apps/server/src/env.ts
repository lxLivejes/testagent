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
});

export const env = EnvSchema.parse(process.env);
