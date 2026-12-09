import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import type { Database } from './types.js';

/**
 * 执行 packages/db/seeds 下的示例数据 SQL（如催收用例）。
 *
 * 与 schema 迁移分开记账（`_seeds`），只在首次启动 / 新部署时导入；
 * 使用 advisory lock 避免多实例同时启动重复写入。SQL 仍需自幂等（on conflict do nothing）。
 * 由服务启动流程按 `SEED_DEMO_DATA` 开关调用；失败直接抛出，不静默降级。
 */
export async function runSeeds(db: Kysely<Database>): Promise<string[]> {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seeds');
  let files: string[];
  try {
    files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
  } catch {
    return [];
  }
  if (!files.length) return [];

  await sql`
    create table if not exists _seeds (
      name       text primary key,
      checksum   text not null,
      applied_at timestamptz not null default now()
    )
  `.execute(db);

  const ran: string[] = [];

  await db.connection().execute(async (conn) => {
    await sql`select pg_advisory_lock(728420)`.execute(conn);
    try {
      const applied = new Set(
        (await sql<{ name: string }>`select name from _seeds`.execute(conn)).rows.map(
          (row) => row.name,
        ),
      );

      for (const file of files) {
        if (applied.has(file)) continue;
        const body = await readFile(path.join(dir, file), 'utf8');
        const checksum = createHash('sha256').update(body).digest('hex');
        await conn.transaction().execute(async (trx) => {
          await sql.raw(body).execute(trx);
          await sql`insert into _seeds (name, checksum) values (${file}, ${checksum})`.execute(trx);
        });
        ran.push(file);
      }
    } finally {
      await sql`select pg_advisory_unlock(728420)`.execute(conn);
    }
  });

  return ran;
}
