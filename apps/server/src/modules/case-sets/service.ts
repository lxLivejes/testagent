/**
 * 评测集：用例（cases.suite）与运行（runs.type）的共同归属。
 *
 * - collection-agent 由迁移预置，保留历史数据口径；
 * - kind 决定执行器：promptfoo（对话 Agent 评测）/ p8（接口测试）；
 * - 对话评测集与 P8 评测集都可以自由新建，运行配置按 agent 的响应格式生成；
 * - 评测集下有用例或运行记录时不允许删除，避免留下孤儿数据。
 */

import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { Database } from '@testagent/db';
import type {
  CaseSet,
  CaseSetKind,
  CreateCaseSetInput,
  RunTypeInfo,
  UpdateCaseSetInput,
} from '@testagent/shared';
import { conflict, notFound, validation } from '../../errors.js';

export type CaseSetRow = Selectable<Database['case_sets']>;

export function toCaseSet(row: CaseSetRow): CaseSet {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as CaseSetKind,
    description: row.description,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listCaseSets(db: Kysely<Database>): Promise<CaseSet[]> {
  // 最近编辑的评测集排在前面；id 作为稳定次序，避免同一时间戳顺序抖动
  const rows = await db
    .selectFrom('case_sets')
    .selectAll()
    .orderBy('updated_at', 'desc')
    .orderBy('id', 'asc')
    .execute();
  return rows.map(toCaseSet);
}

export async function getCaseSet(db: Kysely<Database>, id: string): Promise<CaseSetRow> {
  const row = await db.selectFrom('case_sets').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw notFound('评测集不存在');
  return row;
}

/** 用例/运行入口的统一校验：请求体里的评测集 id 不存在属于参数错误，返回 400 */
export async function assertCaseSetExists(db: Kysely<Database>, id: string): Promise<CaseSetRow> {
  const row = await db.selectFrom('case_sets').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw validation(`评测集不存在：${id}`);
  return row;
}

export async function createCaseSet(
  db: Kysely<Database>,
  input: CreateCaseSetInput,
): Promise<CaseSetRow> {
  const now = new Date();
  return db
    .insertInto('case_sets')
    .values({
      id: randomUUID(),
      name: input.name,
      kind: input.kind,
      description: input.description ?? '',
      created_at: now,
      updated_at: now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function updateCaseSet(
  db: Kysely<Database>,
  id: string,
  patch: UpdateCaseSetInput,
): Promise<CaseSetRow> {
  const existing = await getCaseSet(db, id);
  return db
    .updateTable('case_sets')
    .set({
      name: patch.name ?? existing.name,
      description: patch.description ?? existing.description,
      updated_at: new Date(),
    })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function deleteCaseSet(db: Kysely<Database>, id: string): Promise<void> {
  await getCaseSet(db, id);

  const [caseRow, runRow] = await Promise.all([
    db.selectFrom('cases').select('id').where('suite', '=', id).limit(1).executeTakeFirst(),
    db.selectFrom('runs').select('id').where('type', '=', id).limit(1).executeTakeFirst(),
  ]);
  if (caseRow) throw conflict('评测集下还有用例，不能删除');
  if (runRow) throw conflict('评测集已有运行记录，不能删除');

  await db.deleteFrom('case_sets').where('id', '=', id).execute();
}

/** 前端「评测类型」下拉：动态评测集 + 固定 demo */
export async function listRunTypes(db: Kysely<Database>): Promise<RunTypeInfo[]> {
  const sets = await listCaseSets(db);
  return [
    ...sets.map((set) => ({
      id: set.id,
      label: set.name,
      kind: set.kind,
      suite: set.id,
    })),
    { id: 'demo', label: 'Demo 评测（占位执行器，用于排障与回滚）', kind: 'demo' },
  ];
}
