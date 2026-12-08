import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import type { RunTypeInfo } from '@testagent/shared';

/** 可跑的评测类型。Demo 执行器用于打通链路，Promptfoo 执行器后续接入 */
export const RUN_TYPES: RunTypeInfo[] = [
  { id: 'demo', label: 'Demo 评测（占位执行器）', kind: 'demo' },
];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

class Runner {
  private db: Kysely<Database> | null = null;
  private queue: string[] = [];
  private active: string | null = null;
  private stopped = false;

  start(db: Kysely<Database>): void {
    this.db = db;
    this.stopped = false;
    void this.pump();
  }

  stop(): void {
    this.stopped = true;
  }

  submit(id: string): void {
    this.queue.push(id);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.stopped || this.active || !this.db) return;
    const id = this.queue.shift();
    if (!id) return;

    this.active = id;
    try {
      await this.execute(id);
    } catch (err) {
      // execute 内部已落库失败状态；这里兜底避免队列停摆
      console.error('runner crashed', err);
    } finally {
      this.active = null;
      if (!this.stopped) void this.pump();
    }
  }

  private async execute(id: string): Promise<void> {
    const db = this.db!;
    const run = await db
      .selectFrom('runs')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!run || run.status !== 'queued') return;

    await db
      .updateTable('runs')
      .set({ status: 'running', started_at: new Date(), updated_at: new Date() })
      .where('id', '=', id)
      .execute();
    await this.log(id, `[${new Date().toISOString()}] run ${id} (${run.type}) started\n`);

    try {
      if (run.type !== 'demo') {
        throw new Error(`评测类型 ${run.type} 的执行器尚未接入`);
      }

      await sleep(300);
      await this.log(id, 'demo: 准备评测配置\n');
      if (await this.isCancelled(id)) return;

      await sleep(300);
      await this.log(id, 'demo: 执行占位用例 1/1\n');
      if (await this.isCancelled(id)) return;

      const finishedAt = new Date();
      const summary = { total: 1, passed: 1, score: 100 };
      const result = {
        kind: 'demo',
        runId: id,
        generatedAt: finishedAt.toISOString(),
        results: [
          { caseId: 'demo-1', score: 100, note: '占位结果，接入 Promptfoo 后替换' },
        ],
      };

      const succeeded = await db.transaction().execute(async (trx) => {
        const updated = await trx
          .updateTable('runs')
          .set({
            status: 'succeeded',
            finished_at: finishedAt,
            updated_at: finishedAt,
            summary,
          })
          .where('id', '=', id)
          .where('status', '=', 'running')
          .returning('id')
          .executeTakeFirst();
        if (!updated) return false;

        await trx
          .insertInto('run_results')
          .values({ run_id: id, result, created_at: finishedAt })
          .onConflict((oc) =>
            oc.column('run_id').doUpdateSet({ result, created_at: finishedAt }),
          )
          .execute();
        return true;
      });

      if (succeeded) {
        await this.log(id, `demo: 完成，score=${summary.score}\n`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.log(id, `error: ${message}\n`);
      await db
        .updateTable('runs')
        .set({
          status: 'failed',
          finished_at: new Date(),
          updated_at: new Date(),
          error: message,
        })
        .where('id', '=', id)
        .where('status', '=', 'running')
        .execute();
    }
  }

  private async isCancelled(id: string): Promise<boolean> {
    const row = await this.db!
      .selectFrom('runs')
      .select('status')
      .where('id', '=', id)
      .executeTakeFirst();
    if (row?.status === 'cancelled') {
      await this.log(id, 'cancelled by user\n');
      return true;
    }
    return false;
  }

  private async log(id: string, text: string): Promise<void> {
    await sql`
      insert into run_logs (run_id, text, updated_at)
      values (${id}, ${text}, now())
      on conflict (run_id) do update
        set text = run_logs.text || excluded.text,
            updated_at = now()
    `.execute(this.db!);
  }
}

export const runner = new Runner();

export async function recoverInterrupted(db: Kysely<Database>): Promise<void> {
  await db
    .updateTable('runs')
    .set({
      status: 'interrupted',
      finished_at: new Date(),
      updated_at: new Date(),
      error: '评测服务重启，运行被中断',
    })
    .where('status', 'in', ['queued', 'running'])
    .execute();
}
