/**
 * P8 参数占位符工具。
 *
 * 交易配置的「变量值」和「埋数 SQL」可以用 ${name} 引用用例测试数据；
 * 变量值额外兼容 {{name}}。报文模板里的 {{变量名}} 由 PI 渲染，不在这里处理。
 */

function paramRegex(braces: boolean): RegExp {
  return braces ? /\$\{([^{}]+)\}|\{\{([^{}]+)\}\}/g : /\$\{([^{}]+)\}/g;
}

function nameOf(match: RegExpMatchArray): string {
  return String(match[1] ?? match[2] ?? '').trim();
}

/** 提取文本里引用的参数名（去重，保持首次出现顺序） */
export function extractP8Params(text: string, options: { braces?: boolean } = {}): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(paramRegex(options.braces ?? true))) {
    const name = nameOf(match);
    if (name) names.add(name);
  }
  return [...names];
}

export interface P8ResolveResult {
  text: string;
  /** 没有测试数据提供、保持原样的参数名 */
  missing: string[];
}

/**
 * 用测试数据替换参数占位符。
 * - braces=true：同时识别 ${name} 和 {{name}}（变量值）；
 * - braces=false：只识别 ${name}（埋数 SQL，避免和 PI 的 {{变量}} 冲突）。
 */
export function resolveP8Params(
  text: string,
  params: Record<string, string>,
  options: { braces?: boolean } = {},
): P8ResolveResult {
  const missing = new Set<string>();
  const resolved = text.replace(paramRegex(options.braces ?? true), (match, dollar, braces) => {
    const name = String(dollar ?? braces ?? '').trim();
    if (!name) return match;
    if (Object.prototype.hasOwnProperty.call(params, name)) return params[name]!;
    missing.add(name);
    return match;
  });
  return { text: resolved, missing: [...missing] };
}

/** 报文模板预览：仅替换 {{变量名}}，不做测试数据代入 */
export function renderP8Template(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([^{}]+)\}\}/g, (match, raw) => {
    const name = String(raw).trim();
    return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name]! : match;
  });
}
