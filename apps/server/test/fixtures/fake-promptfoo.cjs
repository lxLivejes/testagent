#!/usr/bin/env node
/**
 * 测试用 fake promptfoo：模拟 Promptfoo `eval` 子进程。
 * 行为由环境变量配置，便于 Runner 测试覆盖成功/失败/取消/超时/缺二进制等路径：
 *   FAKE_PROMPTFOO_EXIT_CODE  退出码（默认 0）
 *   FAKE_PROMPTFOO_RESULT    result.json 内容（JSON 字符串，默认成功 3 条）
 *   FAKE_PROMPTFOO_STDOUT    stdout 内容（默认一行）
 *   FAKE_PROMPTFOO_STUB=1    只写 result.json 后挂住（模拟执行中不退出，用于超时测试）
 * 收到 SIGTERM/SIGINT 时以 130 退出，便于验证取消杀进程组。
 */
const EXIT_CODE = Number(process.env.FAKE_PROMPTFOO_EXIT_CODE ?? 0);
const RESULT = process.env.FAKE_PROMPTFOO_RESULT
  ? JSON.parse(process.env.FAKE_PROMPTFOO_RESULT)
  : null;
const STDOUT = process.env.FAKE_PROMPTFOO_STDOUT ?? 'fake promptfoo stdout\n';

const defaultResult = {
  summary: { total: 3, passed: 3, failed: 0, errors: 0, passRate: 1 },
  metadata: { provider: 'fake' },
  tests: [],
  stats: { successes: 3, failures: 0, errors: 0 },
  results: [
    { id: '1', passed: true, success: true },
    { id: '2', passed: true, success: true },
    { id: '3', passed: true, success: true },
  ],
};
const result = RESULT && RESULT.summary ? RESULT : defaultResult;

process.on('SIGTERM', () => {
  process.exit(130);
});
process.on('SIGINT', () => {
  process.exit(130);
});

for (const arg of process.argv.slice(2)) {
  const index = process.argv.indexOf(arg);
  const next = process.argv[index + 1];
  if (arg === '--output' && next) {
    process.stdout.write(`fake promptfoo: running eval ${process.argv.join(' ')}\n`);
    require('node:fs').writeFileSync(next, JSON.stringify(result, null, 2));
  }
  if (arg === '--no-progress-bar') {
    // 无操作
  }
}
process.stdout.write(
  `fake promptfoo: judge prompt bytes=${Buffer.byteLength(process.env.EVAL_JUDGE_PROMPT ?? '', 'utf8')}\n`,
);
process.stdout.write(
  `fake promptfoo: script fields bytes=${Buffer.byteLength(process.env.EVAL_SCRIPT_FIELDS ?? '', 'utf8')}\n`,
);
process.stdout.write(
  `fake promptfoo: script strategies bytes=${Buffer.byteLength(process.env.EVAL_SCRIPT_STRATEGIES ?? '', 'utf8')}\n`,
);
process.stdout.write(STDOUT);
if (process.env.FAKE_PROMPTFOO_STUB) {
  // 不退出，挂住等待取消/超时杀进程；需要持续监听以保持进程存活
  const keepAlive = setInterval(() => {}, 1000);
  // 清理定时器：进程正常退出（如取消杀进程组）时不再残留句柄
  process.on('exit', () => clearInterval(keepAlive));
  process.exitCode = EXIT_CODE;
} else {
  process.exit(EXIT_CODE);
}
