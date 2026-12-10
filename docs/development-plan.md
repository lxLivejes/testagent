# testagent 开发计划

> 依据：`CLAUDE.md` §14 后续开发优先级
> 基线：`main` @ `550f731` + P0 真实评测链路已完成（`550f731` 之后）：Promptfoo 子进程执行器、运行配置生成、结果解析与状态落库、路由/页面、fake 测试，文档与部署已同步
> 本文覆盖：P1–P3 的路线与验收标准，以及 P0 各任务的状态对照。

## 1. 当前基线

| 项 | 状态 |
|---|---|
| 评测执行 | P0 真实评测链路已实现：Promptfoo 子进程执行 + 运行配置生成 + 结果解析/状态落库，fake 测试覆盖成功/断言失败/非零退出/取消/超时/缺二进制；真实 Agent/真实 Promptfoo 的端到端联调（M2）待做 |
| 数据 | `agents / runs / cases / baselines / run_results / run_configs / run_logs` 已建表；`cases` 由 `eval/cases/smoke.yaml` + `npm run db:seed` 写入 smoke suite（3 条） |
| 前端 | 执行记录可发起 promptfoo 评测（选 Agent，必选）；运行详情展示汇总/日志，有「查看生成配置」入口 |
| 可靠性 | 单进程内存队列、单并发、取消走进程组终止（SIGTERM + 5s SIGKILL）；日志攒批写入；运行状态机 queued→running→succeeded/failed/cancelled |
| 工程 | Vitest（18 个单测/契约测试）、ESLint、Prettier、GitHub Actions、多阶段 Dockerfile、compose（app + db）、Promptfoo providers、迁移 002 |

**核心缺口**：平台已可真实评测 Agent；剩余为真实环境联调（mock/真实 Agent）与 P1–P3 功能。

## 2. 阶段目标与非目标

### 目标

1. 在页面上选择一个真实 Agent 发起评测。
2. 后端启动 Promptfoo，日志实时可见，完成后结果入库并展示通过/失败汇总。
3. 取消、超时、子进程异常都能可靠收敛到明确状态。
4. 全流程不泄露 Agent 密码/token，CI 不依赖真实模型或被测服务。

### 非目标（P0 不做）

- 六层评分卡、基线回归、趋势图表（P1）。
- 多实例、任务重试、定时调度（P2）。
- SSO/多租户权限（P3）。
- 页面编辑用例、通用断言编辑器（P1 起逐步做）。
- 迁移旧项目全部 suite；P0 只做一个 smoke suite。

## 3. 阶段总览

| 阶段 | 目标 | 粗估 | 关键依赖 |
|---|---|---|---|
| **P0** | Promptfoo 真实评测链路 + 一个 smoke suite | 7–9 人日（约 2 周） | 可访问的测试 Agent 或 mock AG-UI |
| **P1** | 用例体系、评分分析、基线对比 | 5–7 人日 | 催收 Demo / LLM judge（若评 collection-agent） |
| **P2** | pg-boss 队列、多实例、定时任务 | 4–6 人日 | P0 稳定的运行状态机 |
| **P3** | SSO、多租户、可观测性与运维 | 4–6 人日 | 公司身份体系 |

> 估算按 1 名熟悉项目的后端/全栈开发计，不含需求等待与联调排期。

## 4. P0：Promptfoo 真实评测链路

### 4.1 交付物

- `promptfoo` 固定版本可运行（本机 / Docker）。
- `providers/`：对话 SSE 与 AG-UI 两个 provider，从旧项目移植。
- 一个 `smoke` suite 的用例种子（3 条，写入 `cases` 表）。
- 运行配置生成器：从数据库用例生成 Promptfoo YAML（不含密钥）。
- Runner：spawn Promptfoo、流式日志、取消、超时、结果解析、状态机。
- 页面：发起运行时选择 Agent；运行详情展示汇总、日志、生成配置入口。
- 测试：fake promptfoo 二进制覆盖成功/失败/取消/超时；provider 解析单测。
- Dockerfile 与 README 同步。

### 4.2 任务拆解

> P0 任务 T1–T7 已于当前版本完成（provider 移植、seed/配置生成、Runner 状态机、迁移与结果入库、接口与页面、fake 测试、文档与部署）；以下保留验收口径与联调建议，真实服务联调（M2）待做。

#### T1 Promptfoo 运行时与 Provider（1–1.5 人日）

- 固定版本：`ARG PROMPTFOO_VERSION` + `ENV PROMPTFOO_BIN`，Dockerfile 全局安装；开发环境用 `.env` 指定 `PROMPTFOO_BIN=promptfoo` 或 `npx --yes promptfoo@<pin>`。
- 新增 `PROMPTFOO_BASE_ARGS`（可选），兼容全局安装与 npx。
- 从旧项目移植 `providers/_client.js`、`chat-stream.js`、`agui-stream.js`：
  - 保持 CommonJS；Promptfoo 以 `file://<绝对路径>` 加载。
  - provider 通过 `EVAL_AGENT_CONFIG` 环境变量读取本次 Agent 配置（baseUrl / 路径 / 鉴权 / 响应格式），**不把 secrets 写入生成的 YAML**。
  - 统一 `timeoutMs`、鉴权失败重试、SSE/JSON/AG-UI 解析。
- Dockerfile runtime 阶段复制 `providers/`；仓库根新增该目录。
- 失败场景要有可读错误：`promptfoo` 不存在（ENOENT）、版本不兼容、provider 抛错。

**验收**：`promptfoo --version` 在镜像与开发环境一致；provider 可用本地 mock 调通并返回 `output` / `metadata`。

#### T2 用例种子与配置生成（1.5–2 人日）

- 定义 P0 的 `smoke` 用例记录：
  ```json
  {
    "query": "…",
    "expected_contains": ["…"],
    "forbidden": ["…"],
    "severity": "P1",
    "tags": ["smoke"]
  }
  ```
- 新增 3 条种子用例，写入 `cases` 表（`suite = "smoke"`）：
  - 通过幂等 `npm run db:seed` 脚本导入（不放进启动流程，避免生产环境意外写入）。
  - 脚本放 `packages/db` 或 `apps/server`，读 `eval/cases/smoke.yaml`；重复执行不产生重复数据。
- 新增 `apps/server/src/modules/runs/config.ts`：
  - 从 `cases` 表读取指定 suite / caseIds。
  - 生成临时 Promptfoo YAML：`prompts: ["{{query}}"]`、provider、tests（vars + 断言）。
  - P0 断言只用确定性规则：`contains` / `not-contains` / `javascript`（长度、非空）。
  - provider 选择：Agent `response.format === "agui"` → AG-UI，否则 → chat-stream。
  - 生成的配置写入 `run_configs`（用于排查），**不含任何密钥**。
- 空用例、未知 caseId、未知 suite 返回 400 `VALIDATION_ERROR`。

**验收**：给定 3 条用例能生成合法 YAML；`promptfoo eval -c <file>` 可执行；配置可从运行详情取回。

#### T3 Runner 执行与生命周期（2 人日）

- 重写 `apps/server/src/runner.ts` 的 `execute`：
  - 临时目录保存配置与 `result.json`，结束时清理。
  - `spawn(PROMPTFOO_BIN, args, { detached: true, cwd, env })`；`args` 包含：
    `eval -c <config> --output <result> --no-progress-bar --max-concurrency 1 [--repeat N]`。
  - 子进程 `stdout` / `stderr` → `RunLogWriter`；日志前缀区分输出与错误。
  - **先挂 `error` / `close` 监听，再 await**，避免快速退出导致卡在 `running`。
  - 子进程环境：`NO_COLOR=1`、`FORCE_COLOR=0`、`PROMPTFOO_DISABLE_TELEMETRY=1`、`EVAL_AGENT_CONFIG=<JSON>`；不把该环境变量写日志。
- 取消：
  - `queued`：移出队列并置 `cancelled`。
  - `running`：`SIGTERM` 进程组，5 秒后 `SIGKILL`；落 `cancelled`。
- 超时：按 suite/agent 的 `timeoutMs`（默认 180s）终止，落 `failed` + 可读错误。
- 服务重启：沿用 `recoverInterrupted`；运行中的 Promptfoo 子进程随容器/进程退出。
- 仍保持全局单并发；`queued` 运行的排队顺序为创建顺序。

**验收**：成功、非零退出、断言失败、取消、超时、二进制缺失 6 种路径都有测试；无残留子进程与临时文件。

#### T4 结果入库与状态（1 人日）

- 解析 `result.json`：
  - `summary = { total, passed, failed, errors, passRate }`
  - P0 不计算加权分数（`score` 留空，P1 接入）。
  - 原始结果写入 `run_results.result`（JSONB）。
- 状态规则（运行状态表示平台侧执行结果，评测结论看 summary）：
  - 结果 JSON 已产出（退出码 0 或失败用例码，默认 100，可用 `PROMPTFOO_FAILED_TEST_EXIT_CODE` 覆盖）→ `succeeded`；
    用例 `failed / errors` 只写入 `summary`，`error` 说明为 `断言失败 N 条 / 执行错误 M 条：<原始错误>`；
    Provider 元数据里的执行错误（含 AG-UI `RUN_ERROR`）按行归入 `errors`，不混作断言失败；
  - 超时、子进程错误、结果缺失或异常退出码 → `failed`；
  - 用户取消 → `cancelled`。
- 新增迁移 `002_promptfoo_runs.sql`：
  ```sql
  alter table runs add column exit_code integer;
  alter table runs add column case_ids jsonb not null default '[]'::jsonb;
  alter table runs add column engine text; -- promptfoo
  create index idx_runs_type_created_at on runs (type, created_at desc);
  create index idx_runs_status_created_at on runs (status, created_at desc);
  ```
- 同步 `packages/db/src/types.ts`、`packages/shared` 的 `Run` 类型和 API 映射。

**验收**：一次真实运行后，`runs`、`run_results`、`run_configs`、`run_logs` 数据一致；`GET /api/runs/:id` 返回汇总；失败原因可定位到配置/鉴权/超时/断言。

#### T5 接口与页面（1 人日）

- `POST /api/runs` 增加/收紧：
  - `agentId` 必填（P0 不提供 `.env` 默认 Agent），校验 Agent 存在；
  - 支持 `caseIds?: string[]`，空表示整 suite；
  - `repeat` 1–5（Promptfoo `--repeat`）。
- 新增 `GET /api/runs/:id/config`（text/plain，读 `run_configs`）。
- `GET /api/meta` 返回 suite 列表与是否启用 Promptfoo。
- 前端「发起评测」弹窗：Agent 下拉（必选）、类型、备注、重复次数；提交后跳转/刷新运行列表。
- 运行详情：显示 `total / passed / failed / errors / passRate`，保留日志；增加「查看生成配置」入口。
- 评测集页面：种子导入后显示 smoke 用例。

**验收**：不选 Agent 时前端阻止提交、后端返回 400；运行详情不刷新整页即可看到状态变化。

#### T6 测试与联调（1.5 人日）

- `apps/server/test/fixtures/fake-promptfoo.js`：可配置退出码、输出日志、写 `result.json`、响应 SIGTERM。
- Runner 测试（不依赖真实 Promptfoo / PG 可用 fake db）：
  - 成功：status `succeeded`，summary 正确；
  - 断言失败：status `failed`，error 含条数；
  - 非零退出：status `failed`；
  - 取消：进程组被杀，status `cancelled`；
  - 超时：status `failed`，error 含超时；
  - 二进制缺失：ENOENT 可读错误。
- Provider 测试：本地 HTTP server 模拟 SSE / JSON / AG-UI，断言 output 与 metadata。
- 路由契约：`agentId` 缺失、未知 caseId、运行不存在、配置读取。
- 手工 E2E：启动 mock AG-UI，创建 Agent，跑 smoke suite，核对日志/结果/取消。
- CI 只跑 fake，不安装/调用真实 Promptfoo，不访问外网。

**验收**：`npm test` 全绿；测试不依赖 PG（DB 集成测试仍作为独立标记）。

#### T7 文档与部署（0.5 人日）

- `README.md`：Promptfoo 版本、`PROMPTFOO_BIN`、seed 命令、mock Agent 联调步骤。
- `CLAUDE.md`：补充 provider/secrets 约束与 runner 规则。
- `.env.example`：`PROMPTFOO_BIN`、`PROMPTFOO_BASE_ARGS`、`JUDGE_*`（P1 预留）。
- Dockerfile：安装 Promptfoo、复制 providers；healthcheck 不变。
- 发布说明：新增迁移 002、seed 步骤、镜像版本。

### 4.3 数据与配置

| 项 | 变更 |
|---|---|
| `runs` | `exit_code`、`case_ids`、`engine`；两个联合索引 |
| `cases` | 新增 smoke 种子（3 条） |
| `run_configs` | 存生成的 YAML（无密钥） |
| `run_results` | 存原始 Promptfoo result JSON |
| 环境变量 | `PROMPTFOO_BIN`、`PROMPTFOO_BASE_ARGS`、`PROMPTFOO_VERSION`（构建）、`EVAL_AGENT_CONFIG`（仅子进程） |
| 密钥 | Agent 配置通过子进程环境注入；不写 YAML / DB / 日志 |

### 4.4 P0 验收标准

1. 选择 Agent 发起 smoke 评测，状态依次为 `queued → running → succeeded`。
2. 日志包含 Promptfoo 输出；运行详情显示 3/3 通过（或对应失败数）。
3. 任意用例失败时状态与错误信息符合第 4.2/T4 的规则，结果仍可查看。
4. 运行中取消：5 秒内结束，状态 `cancelled`，无残留子进程。
5. 超时：按配置终止，状态 `failed`，错误信息可读。
6. 生成的 YAML、日志、数据库、API 响应中均不出现 Agent 密码/token。
7. `npm run format:check && npm run lint && npm run typecheck && npm test && npm run build` 全绿。
8. `docker compose up -d --build` 后可完成同样评测。

### 4.5 风险与依赖

| 风险 | 影响 | 应对 |
|---|---|---|
| Promptfoo 版本漂移 / result schema 变化 | 解析失败、状态误判 | 固定版本；对 `result.json` 做契约测试；升级单独走回归 |
| 被测 Agent 不可用 / 鉴权失败 | 无法联调 | mock AG-UI 先行；错误分类提示；准备可访问测试环境 |
| Provider 旧代码依赖 | 移植遗漏 | 先跑通 chat + AG-UI 各一条 smoke；保留旧项目对照 |
| secrets 泄露 | 安全事故 | 只走子进程 env；日志/配置/DB 三重断言；code review 红线 |
| 长日志 / 大 result | DB 膨胀、页面卡顿 | 日志已批写；result 设大小上限与保留策略（后续接 EVAL_KEEP_RUNS） |
| 取消不彻底 | 孤儿进程 | detached + 进程组 SIGTERM/SIGKILL；测试覆盖 |
| 单并发导致排队体验差 | 用户等待 | P0 接受；P2 用 pg-boss 解决 |

### 4.6 待确认决策

1. **P0 首个 suite**：建议 `smoke`（确定性断言、无 LLM judge），collection-agent 放 P1。若必须首版评催收，需要同时接入 Demo/LLM judge，工期 +2–3 人日。
2. **运行状态语义**：已确认改为“执行完成即 `succeeded`，失败数只体现在 summary”；`failed` 仅表示超时、引擎崩溃等平台侧故障。
3. **Promptfoo 安装方式**：建议镜像内全局固定版本；开发机用同一版本或 `npx --yes promptfoo@<pin>`。
4. **Agent 默认值**：P0 要求显式选择 Agent；是否保留 `.env` 默认 Agent（`__env__`）由产品确认。

## 5. P1：真实用例、评分与基线（5–7 人日）

1. **用例体系**
   - 移植 collection-agent 4 条用例与 `answerAssertions`（tool / facts / citation / boundary / reference / strategy）。
   - smoke 之外的 suite 注册表：suite → provider / timeout / 断言构建器。
   - 页面编辑用例、单条运行、caseIds 过滤。
2. **评分分析**
   - 移植旧 `analysis.js`：按用例分组、严重级别权重、维度分数、pass^k、flaky、错误率。
   - 新 API：`GET /api/runs/:id/analysis`。
   - reference 维度接 LLM judge（`JUDGE_BASE_URL` 或 Demo `/api/judge`）；失败时跳过并重新归一化。
3. **基线与趋势**
   - `POST /api/runs/:id/baseline`、`GET/DELETE /api/baselines/:type`。
   - 逐条对比：回归 / 修好 / 新增 / 缺失 / 持平。
   - 首页趋势图（ECharts）。
4. **验收**：一次 collection-agent 运行能给出 0–100 分与维度分；设为基线后下一次运行显示 diff；页面可编辑用例。

## 6. P2：队列与多实例（4–6 人日）

1. 引入 `pg-boss`：任务入队、worker 拉取、并发上限、重试与超时。
2. Runner 从进程内队列迁到 worker；API 只负责创建运行。
3. 支持多副本部署：同一数据库、多个 worker；运行状态与取消通过 DB 协调。
4. 定时任务：按 cron 触发 suite 评测。
5. 验收：两个 worker 同时运行不重复执行；杀掉 worker 后任务可重试；重启不丢排队任务。

## 7. P3：权限与运维（4–6 人日）

1. 接公司 SSO/OIDC；用户、团队、角色；运行/Agent/用例按团队隔离，越权 404。
2. Agent 密钥加密存储（应用层加密），审计日志。
3. 监控：运行时长、失败率、队列深度、Promptfoo 版本；结构化日志接入。
4. 确定包管理器（npm → pnpm）与 lockfile 策略；补 DB 集成测试与压测。
5. 验收：未登录不可访问；跨团队不可见；关键指标可查。

## 8. 发布与回滚

- 迁移均为 additive（新增列/索引/种子），发布前按 `CLAUDE.md` §10 备份。
- P0 保留 `demo` 类型用于排障与回滚；Promptfoo 链路异常时可切回。
- 镜像打 tag；回滚切上一 tag + DB 备份恢复。
- 每次发布验证：`/api/health`、首页、创建 Agent、跑 smoke、查看日志/结果。

## 9. 里程碑

| 里程碑 | 内容 | 预计 |
|---|---|---|
| M1 | Runner + fake Promptfoo 测试通过（不接真实服务） | 第 1 周 |
| M2 | mock AG-UI 端到端 + Docker 内可跑 smoke | 第 2 周 |
| M3 | 真实 collection-agent 用例 + 评分 + 基线 | 第 3–4 周 |
| M4 | pg-boss 多实例 + 定时任务 | 第 5 周 |
| M5 | SSO/权限与运维收尾 | 第 6 周 |
