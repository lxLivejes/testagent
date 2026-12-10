/**
 * 话术查询 SQL 的受限解析器。
 *
 * PI 的 /api/param-query 只接受 table / where / select_col，不接受原始 SQL，
 * 所以配置里只允许下面这种形状，保存时即校验，运行前再解析一次：
 *
 *   select <话术列> from <表> where <客户编号列> = ${custId} [and <列> = <字面量> ...]
 *
 * 不支持 order by / limit / join / 子查询 / 函数 / schema 前缀 / 注释 / 多语句。
 */

import { validation } from '../../errors.js';

const NAME_RE = /^[A-Za-z0-9_$#]+$/;
const CUST_ID = '${custId}';
/** 兼容用户习惯的 ${} 写法；两种都表示运行时填入客户编号 */
const CUST_ID_TOKENS = new Set([CUST_ID, '${}']);

export type ScriptLiteral = string | number | boolean | null;

export interface ScriptCondition {
  column: string;
  /** null 表示该条件用运行时的 custId 填充 */
  literal: ScriptLiteral | null;
  isCustId: boolean;
}

export interface ParsedScriptQuery {
  table: string;
  selectCol: string;
  conditions: ScriptCondition[];
}

function fail(message: string): never {
  throw validation(`话术查询 SQL：${message}`);
}

function parseLiteral(raw: string): ScriptLiteral {
  const text = raw.trim();
  if (!text) fail('条件值不能为空');
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text.toLowerCase() === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (text.startsWith("'") && text.endsWith("'")) {
    // SQL 字符串里的单引号用 '' 转义
    return text.slice(1, -1).replace(/''/g, "'");
  }
  fail(`条件值 ${text} 只支持 '字符串'、数字、true/false / null 或 \${custId}`);
}

export function parseScriptQuery(sql: string): ParsedScriptQuery {
  const text = sql.trim();
  if (!text) fail('内容不能为空');

  // 这些字符/关键字会把受限语法撑开，直接拒绝，避免“保存成功但运行期才报错”
  if (/;/.test(text)) fail('不支持分号或多条语句');
  if (/--|\/\*|\*\//.test(text)) fail('不支持注释');
  if (/\border\s+by\b|\blimit\b|\bjoin\b|\bunion\b|\binto\b/i.test(text)) {
    fail('不支持 order by / limit / join / union / into');
  }

  const match = text.match(/^select\s+(\S+)\s+from\s+(\S+)\s+where\s+([\s\S]+)$/i);
  if (!match) fail('只支持 select 单列 from 单表 where ... 的形式');

  const selectCol = match[1]!.trim();
  const table = match[2]!.trim();
  if (!NAME_RE.test(selectCol)) fail('话术列名只能包含字母、数字、下划线、$ 和 #');
  if (!NAME_RE.test(table)) fail('表名只能包含字母、数字、下划线、$ 和 #（不支持 schema 前缀）');

  const parts = match[3]!.split(/\s+and\s+/i);
  const conditions: ScriptCondition[] = [];
  let custIdCount = 0;

  for (const part of parts) {
    const condition = part.match(/^\s*([A-Za-z0-9_$#]+)\s*=\s*([\s\S]+?)\s*$/);
    if (!condition) fail(`条件「${part.trim()}」只支持 列 = 值 的等值形式`);
    const column = condition[1]!;
    const value = condition[2]!.trim();
    if (CUST_ID_TOKENS.has(value)) {
      custIdCount += 1;
      conditions.push({ column, literal: null, isCustId: true });
    } else {
      conditions.push({ column, literal: parseLiteral(value), isCustId: false });
    }
  }

  if (custIdCount === 0) fail(`where 里必须有且只有一个 ${CUST_ID}`);
  if (custIdCount > 1) fail(`${CUST_ID} 只能出现一次`);

  return { table, selectCol, conditions };
}

/** 转成 PI /api/param-query 的 queries[0] */
export function buildParamQuery(
  parsed: ParsedScriptQuery,
  custId: string,
): {
  table: string;
  where: Record<string, string | number | boolean | null>;
  select_col: string[];
} {
  const where: Record<string, string | number | boolean | null> = {};
  for (const condition of parsed.conditions) {
    where[condition.column] = condition.isCustId ? custId : condition.literal;
  }
  return { table: parsed.table, where, select_col: [parsed.selectCol] };
}
