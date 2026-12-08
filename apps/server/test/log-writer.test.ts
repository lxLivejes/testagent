import { describe, expect, it } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type Driver,
} from 'kysely';
import type { Database } from '@testagent/db';
import { RunLogWriter } from '../src/log-writer';

interface Write {
  sql: string;
  parameters: readonly unknown[];
}

class RecordingDriver implements Driver {
  constructor(private readonly writes: Write[]) {}

  async init(): Promise<void> {}
  async beginTransaction(): Promise<void> {}
  async commitTransaction(): Promise<void> {}
  async rollbackTransaction(): Promise<void> {}
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}

  async acquireConnection(): Promise<DatabaseConnection> {
    const writes = this.writes;
    return {
      async executeQuery(compiled: { sql: string; parameters: readonly unknown[] }) {
        writes.push(compiled);
        return { rows: [] };
      },
      async *streamQuery() {
        // 测试不需要流式查询
      },
    } as unknown as DatabaseConnection;
  }
}

function recordingDb(writes: Write[]): Kysely<Database> {
  return new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new RecordingDriver(writes),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

describe('RunLogWriter', () => {
  it('未达到批次时先缓冲，close 时一次写出', async () => {
    const writes: Write[] = [];
    const db = recordingDb(writes);
    const writer = new RunLogWriter(db, 'run-1');

    writer.append('a\n');
    writer.append('b\n');
    expect(writes).toHaveLength(0);

    await writer.close();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toContain('run_logs');
    expect(writes[0]?.parameters).toEqual(['run-1', 'a\nb\n']);
    await db.destroy();
  });

  it('满 20 条自动 flush，只写一次', async () => {
    const writes: Write[] = [];
    const db = recordingDb(writes);
    const writer = new RunLogWriter(db, 'run-2');

    const lines = Array.from({ length: 20 }, (_, i) => `line-${i}\n`);
    for (const line of lines) writer.append(line);
    await writer.flush();
    await writer.close();

    expect(writes).toHaveLength(1);
    expect(writes[0]?.parameters[1]).toBe(lines.join(''));
    await db.destroy();
  });
});
