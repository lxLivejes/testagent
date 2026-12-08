import path from 'node:path';
import { createDb } from './client.js';
import { migrate } from './migrate.js';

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

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('缺少 DATABASE_URL，请先 cp .env.example .env');
}

const db = createDb(connectionString);
try {
  const ran = await migrate(db);
  console.log(ran.length ? `已应用迁移：${ran.join(', ')}` : '没有待应用的迁移');
} finally {
  await db.destroy();
}
