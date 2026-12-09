import { Typography } from 'antd';

/**
 * 预期话术 vs 实际话术的并排 diff。
 *
 * 中文话术没有空格，按句末标点（。！？；）与换行切句，再用 LCS 对齐；
 * 左侧红底表示预期被删除/改写，右侧绿底表示实际新增，便于快速看出 Agent 偏在哪。
 */

interface DiffRow {
  left: string | null;
  right: string | null;
  kind: 'equal' | 'delete' | 'insert' | 'replace';
}

interface DiffOp {
  kind: 'equal' | 'delete' | 'insert';
  text: string;
}

function splitSentences(value: string): string[] {
  const text = value.trim();
  if (!text) return [];
  const parts = text.match(/[^。！？；\n]+[。！？；]?|\n/g) ?? [];
  return parts.map((part) => part.trim()).filter(Boolean);
}

function diffOps(left: string[], right: string[]): DiffOp[] {
  const n = left.length;
  const m = right.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] =
        left[i] === right[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      ops.push({ kind: 'equal', text: left[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ kind: 'delete', text: left[i]! });
      i += 1;
    } else {
      ops.push({ kind: 'insert', text: right[j]! });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ kind: 'delete', text: left[i]! });
    i += 1;
  }
  while (j < m) {
    ops.push({ kind: 'insert', text: right[j]! });
    j += 1;
  }
  return ops;
}

/** 把相邻的删除/新增配对成同一行，并排展示更紧凑 */
function toRows(ops: DiffOp[]): DiffRow[] {
  const rows: DiffRow[] = [];
  let index = 0;
  while (index < ops.length) {
    const op = ops[index]!;
    if (op.kind === 'equal') {
      rows.push({ left: op.text, right: op.text, kind: 'equal' });
      index += 1;
      continue;
    }

    const deletes: string[] = [];
    const inserts: string[] = [];
    while (index < ops.length && ops[index]!.kind !== 'equal') {
      const current = ops[index]!;
      if (current.kind === 'delete') deletes.push(current.text);
      else inserts.push(current.text);
      index += 1;
    }
    const count = Math.max(deletes.length, inserts.length);
    for (let k = 0; k < count; k += 1) {
      const left = deletes[k] ?? null;
      const right = inserts[k] ?? null;
      rows.push({
        left,
        right,
        kind: left !== null && right !== null ? 'replace' : left !== null ? 'delete' : 'insert',
      });
    }
  }
  return rows;
}

function leftCellClass(row: DiffRow): string {
  if (row.kind === 'delete' || row.kind === 'replace') return 'diff-del';
  if (row.kind === 'insert') return 'diff-empty';
  return '';
}

function rightCellClass(row: DiffRow): string {
  if (row.kind === 'insert' || row.kind === 'replace') return 'diff-ins';
  if (row.kind === 'delete') return 'diff-empty';
  return '';
}

function cellText(value: string | null, sign: string): string {
  if (value === null) return '';
  return sign ? `${sign} ${value}` : value;
}

export interface ScriptDiffProps {
  expected: string;
  actual: string;
}

export default function ScriptDiff({ expected, actual }: ScriptDiffProps) {
  const rows = toRows(diffOps(splitSentences(expected), splitSentences(actual)));
  if (!rows.length) {
    return <Typography.Text type="secondary">两侧都没有话术内容。</Typography.Text>;
  }
  return (
    <table className="script-diff">
      <colgroup>
        <col />
        <col />
      </colgroup>
      <thead>
        <tr>
          <th>预期生成话术</th>
          <th>实际生成话术</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            <td className={leftCellClass(row)}>
              {cellText(row.left, row.kind === 'delete' || row.kind === 'replace' ? '−' : '')}
            </td>
            <td className={rightCellClass(row)}>
              {cellText(row.right, row.kind === 'insert' || row.kind === 'replace' ? '+' : '')}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
