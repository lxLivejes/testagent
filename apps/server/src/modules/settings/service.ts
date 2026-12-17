import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import {
  DEFAULT_JUDGE_PROMPT,
  DEFAULT_QUALITY_WEIGHTS,
  P8DealConfigSchema,
  QualityWeightsSettingsSchema,
  ScriptFieldsSettingsSchema,
  ScriptRulesSettingsSchema,
  ScriptStrategiesSettingsSchema,
  type JudgePromptSettings,
  type JudgePromptSettingsInput,
  type P8DealConfig,
  type P8DealSettings,
  type QualityWeights,
  type QualityWeightsSettings,
  type QualityWeightsSettingsInput,
  type ScriptField,
  type ScriptFieldsInput,
  type ScriptFieldsSettings,
  type ScriptQuerySettings,
  type ScriptStrategiesInput,
  type ScriptStrategiesSettings,
  type ScriptStrategy,
  type ScriptQuerySettingsInput,
  type ScriptRulesInput,
  type ScriptRulesSettings,
} from '@testagent/shared';
import { parseScriptQuery } from '../script-query/parser.js';

/**
 * 全局配置读写。
 * - judge.prompt：LLM judge 提示词，未保存时回退内置默认值；
 * - p8.scriptQuery：P8 话术轮询 SQL；
 * - p8.scriptRules：全局话术词库（必须包含 / 禁止出现），仅作用例编辑时引用；
 * - script.fields：对话 API 话术字段配置，运行开始时注入 provider 用于从 JSON 拼接话术；
 * - script.strategies：客户标签策略配置，运行开始时注入 provider，按用例标签匹配策略指标供 judge 四维评分；
 * - p8.deal：P8 交易配置（全局单条），运行 P8 时自动关联；
 * - eval.weights：质量分维度权重，运行完成时快照进 runs.analysis。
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

/* ── 全局话术词库（话术必须包含 / 禁止出现） ─────────────── */

export const SCRIPT_RULES_KEY = 'p8.scriptRules';

interface ScriptRules {
  mustContain: string[];
  forbidden: string[];
}

/** 保存前规范化：去首尾空格、去空项、去重，避免同一词重复出现在下拉里 */
function normalizeRuleList(items: string[]): string[] {
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
}

function normalizeScriptRules(input: ScriptRulesInput): ScriptRules {
  const parsed = ScriptRulesSettingsSchema.parse(input);
  return {
    mustContain: normalizeRuleList(parsed.mustContain),
    forbidden: normalizeRuleList(parsed.forbidden),
  };
}

function savedScriptRules(value: unknown): ScriptRules {
  // 手工改坏或历史结构一律当空词库，避免前端拿到半截数据
  const parsed = ScriptRulesSettingsSchema.safeParse(value);
  return parsed.success
    ? {
        mustContain: normalizeRuleList(parsed.data.mustContain),
        forbidden: normalizeRuleList(parsed.data.forbidden),
      }
    : { mustContain: [], forbidden: [] };
}

export async function getScriptRulesSettings(db: Kysely<Database>): Promise<ScriptRulesSettings> {
  const row = await db
    .selectFrom('app_settings')
    .selectAll()
    .where('key', '=', SCRIPT_RULES_KEY)
    .executeTakeFirst();
  const rules = savedScriptRules(row?.value);
  return {
    ...rules,
    configured: rules.mustContain.length > 0 || rules.forbidden.length > 0,
    updatedAt: row ? row.updated_at.toISOString() : null,
  };
}

export async function saveScriptRulesSettings(
  db: Kysely<Database>,
  input: ScriptRulesInput,
): Promise<ScriptRulesSettings> {
  const value = normalizeScriptRules(input);
  // 两项都为空等同于未配置，删行避免留下空对象
  if (!value.mustContain.length && !value.forbidden.length) {
    await db.deleteFrom('app_settings').where('key', '=', SCRIPT_RULES_KEY).execute();
    return getScriptRulesSettings(db);
  }
  const now = new Date();
  await db
    .insertInto('app_settings')
    .values({ key: SCRIPT_RULES_KEY, value, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
    .execute();
  return getScriptRulesSettings(db);
}

export async function resetScriptRulesSettings(db: Kysely<Database>): Promise<ScriptRulesSettings> {
  await db.deleteFrom('app_settings').where('key', '=', SCRIPT_RULES_KEY).execute();
  return getScriptRulesSettings(db);
}

/* ── 对话 API 话术字段配置 ───────────────────────────────── */

export const SCRIPT_FIELDS_KEY = 'script.fields';

/** 规范化字段列表：去空、同名字段只保留首次出现，保持配置顺序 */
function normalizeFieldList(items: ScriptField[]): ScriptField[] {
  const seen = new Set<string>();
  const fields: ScriptField[] = [];
  for (const item of items) {
    const field = item.field.trim();
    if (!field || seen.has(field)) continue;
    seen.add(field);
    const remark = item.remark?.trim();
    fields.push(remark ? { field, remark } : { field });
  }
  return fields;
}

function normalizeScriptFields(input: ScriptFieldsInput): ScriptField[] {
  const parsed = ScriptFieldsSettingsSchema.parse(input);
  return normalizeFieldList(parsed.fields);
}

function savedScriptFields(value: unknown): ScriptField[] {
  // 手工改坏或历史结构一律当空配置，避免运行期按错误字段拼接话术
  const parsed = ScriptFieldsSettingsSchema.safeParse(value);
  return parsed.success ? normalizeFieldList(parsed.data.fields) : [];
}

export async function getScriptFieldsSettings(db: Kysely<Database>): Promise<ScriptFieldsSettings> {
  const row = await db
    .selectFrom('app_settings')
    .selectAll()
    .where('key', '=', SCRIPT_FIELDS_KEY)
    .executeTakeFirst();
  const fields = savedScriptFields(row?.value);
  return {
    fields,
    configured: fields.length > 0,
    updatedAt: row ? row.updated_at.toISOString() : null,
  };
}

export async function saveScriptFieldsSettings(
  db: Kysely<Database>,
  input: ScriptFieldsInput,
): Promise<ScriptFieldsSettings> {
  const fields = normalizeScriptFields(input);
  // 全部为空等同于未配置，删行避免留下空对象
  if (!fields.length) {
    await db.deleteFrom('app_settings').where('key', '=', SCRIPT_FIELDS_KEY).execute();
    return getScriptFieldsSettings(db);
  }
  const value = { fields };
  const now = new Date();
  await db
    .insertInto('app_settings')
    .values({ key: SCRIPT_FIELDS_KEY, value, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
    .execute();
  return getScriptFieldsSettings(db);
}

export async function resetScriptFieldsSettings(
  db: Kysely<Database>,
): Promise<ScriptFieldsSettings> {
  await db.deleteFrom('app_settings').where('key', '=', SCRIPT_FIELDS_KEY).execute();
  return getScriptFieldsSettings(db);
}

/** 运行开始时取话术字段配置；未配置返回空数组，provider 沿用原有提取口径 */
export async function getScriptFields(db: Kysely<Database>): Promise<ScriptField[]> {
  return (await getScriptFieldsSettings(db)).fields;
}

/* ── 客户标签策略配置 ─────────────────────────────────────── */

export const SCRIPT_STRATEGIES_KEY = 'script.strategies';

function normalizeStrategies(input: ScriptStrategiesInput): ScriptStrategy[] {
  const parsed = ScriptStrategiesSettingsSchema.parse(input);
  return parsed.strategies.map((strategy) => ({
    customerTag: strategy.customerTag.trim(),
    indicators: strategy.indicators.map((indicator) => ({
      name: indicator.name.trim(),
      value: indicator.value.trim(),
    })),
  }));
}

function savedStrategies(value: unknown): ScriptStrategy[] {
  // 手工改坏或历史结构一律当未配置，避免运行期拿到半截策略
  const parsed = ScriptStrategiesSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data.strategies : [];
}

export async function getScriptStrategiesSettings(
  db: Kysely<Database>,
): Promise<ScriptStrategiesSettings> {
  const row = await db
    .selectFrom('app_settings')
    .selectAll()
    .where('key', '=', SCRIPT_STRATEGIES_KEY)
    .executeTakeFirst();
  const strategies = savedStrategies(row?.value);
  return {
    strategies,
    configured: strategies.length > 0,
    updatedAt: row ? row.updated_at.toISOString() : null,
  };
}

export async function saveScriptStrategiesSettings(
  db: Kysely<Database>,
  input: ScriptStrategiesInput,
): Promise<ScriptStrategiesSettings> {
  const strategies = normalizeStrategies(input);
  // 空列表等同于未配置，删行避免留下空对象
  if (!strategies.length) {
    await db.deleteFrom('app_settings').where('key', '=', SCRIPT_STRATEGIES_KEY).execute();
    return getScriptStrategiesSettings(db);
  }
  const value = { strategies };
  const now = new Date();
  await db
    .insertInto('app_settings')
    .values({ key: SCRIPT_STRATEGIES_KEY, value, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
    .execute();
  return getScriptStrategiesSettings(db);
}

export async function resetScriptStrategiesSettings(
  db: Kysely<Database>,
): Promise<ScriptStrategiesSettings> {
  await db.deleteFrom('app_settings').where('key', '=', SCRIPT_STRATEGIES_KEY).execute();
  return getScriptStrategiesSettings(db);
}

/** 运行开始时取策略配置；未配置返回空数组，judge 仅按四维打分不带策略指标 */
export async function getScriptStrategies(db: Kysely<Database>): Promise<ScriptStrategy[]> {
  return (await getScriptStrategiesSettings(db)).strategies;
}

/* ── P8 交易配置（全局单条） ─────────────────────────────── */

export const P8_DEAL_KEY = 'p8.deal';

function savedDeal(value: unknown): P8DealConfig | null {
  // 历史配置或手工改坏的 JSON 一律当成未配置，避免运行期拿到半截结构
  const parsed = P8DealConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function getP8DealSettings(db: Kysely<Database>): Promise<P8DealSettings> {
  const row = await db
    .selectFrom('app_settings')
    .selectAll()
    .where('key', '=', P8_DEAL_KEY)
    .executeTakeFirst();
  const config = savedDeal(row?.value);
  return {
    configured: Boolean(config),
    config,
    updatedAt: row ? row.updated_at.toISOString() : null,
  };
}

export async function saveP8DealSettings(
  db: Kysely<Database>,
  input: P8DealConfig,
): Promise<P8DealSettings> {
  // 路由已 parse 过；这里再 parse 一次，保证写入的一定是规范化后的结构
  const value = P8DealConfigSchema.parse(input);
  const now = new Date();
  await db
    .insertInto('app_settings')
    .values({ key: P8_DEAL_KEY, value, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
    .execute();
  return getP8DealSettings(db);
}

export async function resetP8DealSettings(db: Kysely<Database>): Promise<P8DealSettings> {
  await db.deleteFrom('app_settings').where('key', '=', P8_DEAL_KEY).execute();
  return getP8DealSettings(db);
}

/** P8 运行开始时读取交易配置；未配置返回 null，由执行器给出可读错误 */
export async function getP8DealConfig(db: Kysely<Database>): Promise<P8DealConfig | null> {
  return (await getP8DealSettings(db)).config;
}

/* ── 质量分维度权重 ──────────────────────────────────────── */

export const QUALITY_WEIGHTS_KEY = 'eval.weights';

function savedWeights(value: unknown): QualityWeights | null {
  // 历史配置或手工改坏的 JSON 一律当成未配置，避免运行期拿到半截结构
  const parsed = QualityWeightsSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function getQualityWeightsSettings(
  db: Kysely<Database>,
): Promise<QualityWeightsSettings> {
  const row = await db
    .selectFrom('app_settings')
    .selectAll()
    .where('key', '=', QUALITY_WEIGHTS_KEY)
    .executeTakeFirst();
  const weights = savedWeights(row?.value);
  return {
    weights: weights ?? { ...DEFAULT_QUALITY_WEIGHTS },
    isDefault: !weights,
    updatedAt: row ? row.updated_at.toISOString() : null,
  };
}

export async function saveQualityWeightsSettings(
  db: Kysely<Database>,
  input: QualityWeightsSettingsInput,
): Promise<QualityWeightsSettings> {
  const value = QualityWeightsSettingsSchema.parse(input);
  const now = new Date();
  await db
    .insertInto('app_settings')
    .values({ key: QUALITY_WEIGHTS_KEY, value, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
    .execute();
  return getQualityWeightsSettings(db);
}

/** 删除已保存的权重，恢复内置默认值 */
export async function resetQualityWeightsSettings(
  db: Kysely<Database>,
): Promise<QualityWeightsSettings> {
  await db.deleteFrom('app_settings').where('key', '=', QUALITY_WEIGHTS_KEY).execute();
  return getQualityWeightsSettings(db);
}

/**
 * 运行开始时取生效权重，传给 analyzePromptfooResult 并随 analysis 快照落库；
 * 未配置返回内置默认值，历史运行详情与趋势不受后续修改影响。
 */
export async function getQualityWeights(db: Kysely<Database>): Promise<Record<string, number>> {
  return (await getQualityWeightsSettings(db)).weights;
}
