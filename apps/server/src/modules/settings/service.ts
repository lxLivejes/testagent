import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import {
  DEFAULT_JUDGE_PROMPT,
  type JudgePromptSettings,
  type JudgePromptSettingsInput,
  type ScriptQuerySettings,
  type ScriptQuerySettingsInput,
} from '@testagent/shared';
import { parseScriptQuery } from '../script-query/parser.js';

/**
 * 全局配置读写。
 * 目前只有 LLM judge 提示词一项：存 app_settings 单行（key = judge.prompt），
 * 未保存或值为空时回退到 shared 包里的默认提示词。
 */
export const JUDGE_PROMPT_KEY = 'judge.prompt';

function savedPrompt(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const prompt = (value as { systemPrompt?: unknown }).systemPrompt;
  return typeof prompt === 'string' ? prompt.trim() : '';
}

export async function getJudgePromptSettings(db: Kysely<Database>): Promise<JudgePromptSettings> {
  const row = await db
    .selectFrom('app_settings')
    .selectAll()
    .where('key', '=', JUDGE_PROMPT_KEY)
    .executeTakeFirst();

  const prompt = savedPrompt(row?.value);
  return {
    systemPrompt: prompt || DEFAULT_JUDGE_PROMPT,
    isDefault: !prompt,
    updatedAt: row ? row.updated_at.toISOString() : null,
  };
}

/** 运行开始时取生效提示词，注入 Promptfoo 子进程环境（EVAL_JUDGE_PROMPT） */
export async function getJudgePrompt(db: Kysely<Database>): Promise<string> {
  return (await getJudgePromptSettings(db)).systemPrompt;
}

export async function saveJudgePromptSettings(
  db: Kysely<Database>,
  input: JudgePromptSettingsInput,
): Promise<JudgePromptSettings> {
  const value = { systemPrompt: input.systemPrompt };
  const now = new Date();
  await db
    .insertInto('app_settings')
    .values({ key: JUDGE_PROMPT_KEY, value, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
    .execute();
  return getJudgePromptSettings(db);
}

/** 删除已保存的提示词，恢复内置默认值 */
export async function resetJudgePromptSettings(db: Kysely<Database>): Promise<JudgePromptSettings> {
  await db.deleteFrom('app_settings').where('key', '=', JUDGE_PROMPT_KEY).execute();
  return getJudgePromptSettings(db);
}

/* ── P8 话术查询 SQL ─────────────────────────────────────── */

export const SCRIPT_QUERY_KEY = 'p8.scriptQuery';

function savedSql(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const sql = (value as { sql?: unknown }).sql;
  return typeof sql === 'string' ? sql.trim() : '';
}

export async function getScriptQuerySettings(db: Kysely<Database>): Promise<ScriptQuerySettings> {
  const row = await db
    .selectFrom('app_settings')
    .selectAll()
    .where('key', '=', SCRIPT_QUERY_KEY)
    .executeTakeFirst();
  const sql = savedSql(row?.value);
  return {
    sql,
    configured: Boolean(sql),
    updatedAt: row ? row.updated_at.toISOString() : null,
  };
}

export async function saveScriptQuerySettings(
  db: Kysely<Database>,
  input: ScriptQuerySettingsInput,
): Promise<ScriptQuerySettings> {
  // 保存时就校验受限语法，避免运行到第 10 分钟才发现 SQL 不支持
  parseScriptQuery(input.sql);
  const value = { sql: input.sql.trim() };
  const now = new Date();
  await db
    .insertInto('app_settings')
    .values({ key: SCRIPT_QUERY_KEY, value, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
    .execute();
  return getScriptQuerySettings(db);
}

export async function resetScriptQuerySettings(db: Kysely<Database>): Promise<ScriptQuerySettings> {
  await db.deleteFrom('app_settings').where('key', '=', SCRIPT_QUERY_KEY).execute();
  return getScriptQuerySettings(db);
}

/** 运行开始时取话术 SQL；未配置返回空串，由执行器给出可读错误 */
export async function getScriptQuerySql(db: Kysely<Database>): Promise<string> {
  return (await getScriptQuerySettings(db)).sql;
}
