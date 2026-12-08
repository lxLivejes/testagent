import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import type { Database } from './types.js';

/**
 * 执行 packages/db/migrations 下未应用的 SQL。
 * 使用会话级 advisory lock，保证多实例同时启动时只有一个在迁移。
 */
export async function migrate(db: Kysely<Database>): Promise<string[]> {
  await sql`
    create table if not exists _migrations (
      name       text primary key,
      checksum   text not null,
      applied_at timestamptz not null default now()
    )
  `.execute(db);

  const ran: string[] = [];

  await db.connection().execute(async (conn) => {
    await sql`select pg_advisory_lock(728419)`.execute(conn);
    try {
      const applied = new Set(
        (await sql<{ name: string }>`select name from _migrations`.execute(conn)).rows.map(
          (row) => row.name,
        ),
      );
      const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
      const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();

      for (const file of files) {
        if (applied.has(file)) continue;
        const body = await readFile(path.join(dir, file), 'utf8');
        const checksum = createHash('sha256').update(body).digest('hex');
        await conn.transaction().execute(async (trx) => {
          await sql.raw(body).execute(trx);
          await sql`insert into _migrations (name, checksum) values (${file}, ${checksum})`.execute(
            trx,
          );
        });
        ran.push(file);
      }
    } finally {
      await sql`select pg_advisory_unlock(728419)`.execute(conn);
    }
  });

  return ran;
}
