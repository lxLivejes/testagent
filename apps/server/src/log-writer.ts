import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '@testagent/db';

const FLUSH_EVERY = 20;
const FLUSH_INTERVAL_MS = 5000;

/**
 * 运行日志攒批写入器。
 * 每 20 条或 5 秒 flush 一次，flush 串行，避免每条日志整份重写 text 字段（O(n²)）。
 */
export class RunLogWriter {
  private buffer: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly db: Kysely<Database>,
    private readonly runId: string,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  append(text: string): void {
    if (this.closed || !text) return;
    this.buffer.push(text);
    if (this.buffer.length >= FLUSH_EVERY) {
      void this.flush();
      return;
    }
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, FLUSH_INTERVAL_MS);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.buffer.length) {
      const text = this.buffer.join('');
      this.buffer = [];
      this.chain = this.chain.then(async () => {
        try {
          await this.write(text);
        } catch (err) {
          this.logger?.error({ err, runId: this.runId }, '[runner] 写运行日志失败');
        }
      });
    }
    await this.chain;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
  }

  private async write(text: string): Promise<void> {
    await sql`
      insert into run_logs (run_id, text, updated_at)
      values (${this.runId}, ${text}, now())
      on conflict (run_id) do update
        set text = run_logs.text || excluded.text,
            updated_at = now()
    `.execute(this.db);
  }
}
