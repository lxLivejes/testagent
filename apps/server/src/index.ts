import { migrate, runSeeds } from '@testagent/db';
import { buildApp } from './app.js';
import { db } from './db.js';
import { env } from './env.js';
import { recoverInterrupted, runner } from './runner.js';

if (env.AUTO_MIGRATE !== 'false') {
  const ran = await migrate(db);
  if (ran.length) console.log(`已应用迁移：${ran.join(', ')}`);
}

if (env.SEED_DEMO_DATA !== 'false') {
  const seeded = await runSeeds(db);
  if (seeded.length) console.log(`已导入示例数据：${seeded.join(', ')}`);
}

await recoverInterrupted(db);

const app = await buildApp({
  db,
  apiToken: env.API_TOKEN || undefined,
  webDist: env.WEB_DIST,
});

await app.listen({ host: env.HOST, port: env.PORT });
runner.start(db, app.log);

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down');
  runner.stop();
  await app.close();
  await db.destroy();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
