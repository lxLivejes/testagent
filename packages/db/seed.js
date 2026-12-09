import path from 'node:path';
import { readFile } from 'node:fs/promises';
import yaml from 'js-yaml';
import { createDb } from './client.js';

/**
 * P0 用例种子：从 eval/cases/smoke.yaml 把 smoke 用例导入 cases 表。
 * 重复执行不产生重复数据（按 (suite, id) 主键冲突 doNothing 跳过）。
 * 不在启动流程中执行，避免生产环境意外写入。
 */
const SUITE = 'smoke';

async function main() {
  const yamlPath = path.resolve(process.cwd(), 'eval', 'cases', 'smoke.yaml');
  const source = await readFile(yamlPath, 'utf8');
  const doc = yaml.load(source);
  const cases = doc.cases;
  if (!Array.isArray(cases) || !cases.length) {
    throw new Error('smoke.yaml 里没有 cases 数组');
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('缺少 DATABASE_URL，请先 cp .env.example .env');

  const db = createDb(connectionString);
  try {
    const inserted = await db
      .insertInto('cases')
      .values((row) => ({
        suite: SUITE,
        id: row.id,
        sort_order: row.sort_order,
        record: row.record,
        updated_at: new Date(),
      }))
      .onConflict((oc) => oc.column('suite').and(oc.column('id')).doNothing())
      .execute();
    if (!inserted.length) {
      console.log(`smoke 用例已存在，跳过：${SUITE}（${cases.length} 条）`);
      return;
    }
    console.log(`已导入 smoke 用例：${cases.length} 条（${SUITE}）`);
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
