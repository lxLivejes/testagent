# testagent

Agent 评测平台：**Fastify + PostgreSQL + React**。支持真实评测链路（Promptfoo 子进程执行）与 Demo 回滚执行器：创建运行 → 队列执行 → 记录日志/结果 → 基线对比。

## 技术栈

| 层 | 选型 |
|---|---|
| 后端 | Node 22 · TypeScript · Fastify 5 · Zod |
| 数据库 | PostgreSQL 17 · Kysely · `pg`（SQL 迁移在 `packages/db/migrations`） |
| 前端 | React 19 · Vite · Ant Design · TanStack Query · React Router |
| 共享 | `@testagent/shared`：Zod schema + API 类型，前后端共用 |
| 工程 | npm workspaces · `tsx` 开发 · `tsc` 构建 · Vitest · ESLint + Prettier · GitHub Actions |
| 部署 | 多阶段 Dockerfile · Docker Compose（app + db）· healthcheck |

## 目录

```
apps/
  server/              Fastify API、运行队列、Demo 执行器
    src/modules/       health / agents / runs / cases / baselines / trends / settings
      <domain>/        routes.ts（薄路由）+ service.ts（业务/查询）
    src/common/        分页等公共能力
    src/plugins/       鉴权 hook
    src/log-writer.ts  运行日志攒批写入
    test/              Vitest 单测与路由契约测试
  web/                 React SPA（Vite，/api 代理到 5173 → 35110）
packages/
  shared/              Zod schema 与前后端共享类型
  db/                  Kysely 类型、连接、SQL 迁移、迁移 CLI
Dockerfile             多阶段构建（API + 静态前端）
docker-compose.yml     app + PostgreSQL 17（宿主 35101 → 容器 5432）
.github/workflows/ci.yml
eval/                 用例种子：eval/cases/*.yaml → npm run db:seed 写入 cases 表
providers/             Promptfoo provider（CommonJS，供 Promptfoo 以 file://providers/*.js 加载）
packages/
  shared/              Zod schema 与前后端共享类型
  db/                  Kysely 类型、连接、SQL 迁移、迁移 CLI、种子脚本
```

## 快速开始

### 开发模式

要求：Node 22+、Docker。

```bash
npm install
cp .env.example .env
npm run db:up                 # 只启动 PostgreSQL
npm run dev                   # 构建 shared/db 后启动 API + Web
```

- Web：<http://127.0.0.1:5173>
- API：<http://127.0.0.1:35110>
- PostgreSQL：`127.0.0.1:35101`，库/用户/密码均为 `testagent`

首次启动自动执行迁移（`AUTO_MIGRATE=false` 可关闭），也可以手动：

```bash
npm run db:migrate
# 写入 smoke suite 用例（幂等，从 eval/cases/smoke.yaml 生成）
npm run db:seed
```

服务启动时还会按文件名顺序执行 `packages/db/seeds/*.sql`，导入示例数据（当前为催收 `collection-agent` 的 4 条用例）。
`_seeds` 表记录已导入文件，仅首次执行；`SEED_DEMO_DATA=false` 可关闭。seeds 目录随镜像一起发布
（Dockerfile 已 `COPY packages/db/seeds`），新部署无需手工导入。

### Promptfoo 准备

真实评测走 `promptfoo eval` 子进程（`PROMPTFOO_BIN` 指向 Promptfoo 可执行文件，默认 `promptfoo`；
本地未装时设为本地安装路径，或 `PROMPTFOO_BASE_ARGS` 补充安装/启动参数）。providers 目录的 CommonJS provider 由 Promptfoo 直接加载，无需额外配置。

AG-UI provider 的 LLM judge 优先直连 OpenAI 兼容接口：配置 `JUDGE_API_BASE_URL`、`JUDGE_API_KEY`、
`JUDGE_MODEL`（可选 `JUDGE_TIMEOUT_MS`，默认 120s），请求 `POST {base}/chat/completions`，返回
`score / passed / dimensions / reason`；未配置时回退到外部 `JUDGE_BASE_URL`（或 `COLLECTION_BASE_URL`）
的 `/api/judge`。密钥只经环境变量注入，不写 YAML/日志。

judge 的系统提示词可在页面「配置 → 提示词配置」修改，存 `app_settings`（key = `judge.prompt`）；
运行开始时由 Runner 通过子进程环境 `EVAL_JUDGE_PROMPT` 注入 provider，不写入 YAML 与日志。
该提示词只对直连 OpenAI 兼容接口生效；回退外部 judge 服务时由该服务自行管理提示词。

### 容器模式

```bash
cp .env.example .env      # 可选，按需改 API_TOKEN 等
docker compose up -d --build
# 打开 http://127.0.0.1:35110
```

`app` 等待 `db` healthcheck 通过后启动，并在容器内执行迁移；build 阶段生成前端产物，runtime 由 Fastify 托管。

## 常用脚本

| 命令 | 说明 |
|---|---|
| `npm run dev` | 构建 shared/db 后同时启动 API 与 Web |
| `npm run dev:api` / `npm run dev:web` | 单独启动 |
| `npm run build` | 依次构建 shared → db → server → web |
| `npm run typecheck` | 所有 workspace 类型检查 |
| `npm run lint` / `format` / `format:check` | ESLint / Prettier |
| `npm test` | Vitest（先构建 shared/db，不依赖 PG） |
| `npm run db:up` / `db:down` | 启停 PostgreSQL |
| `npm run db:migrate` | 执行未应用的 SQL 迁移 |
| `npm start` | 运行构建后的 API（需先 `npm run build`） |

生产模式也可本机运行并托管前端产物：

```bash
npm run build
WEB_DIST=apps/web/dist npm start
```

## API

统一响应：

```json
{ "success": true, "data": {} }
{ "success": false, "error": "VALIDATION_ERROR", "message": "name: Required" }
```

错误码：`VALIDATION_ERROR / UNAUTHORIZED / FORBIDDEN / NOT_FOUND / CONFLICT / INTERNAL_ERROR`。

```http
GET    /api/health
GET    /api/meta
GET    /api/runs?page=&pageSize=&type=&status=
POST   /api/runs                 { type, note?, repeat?, agentId?, caseIds? }
        type=promptfoo / collection-agent 时 agentId 必填（collection-agent 需 AG-UI Agent）
GET    /api/runs/:id
POST   /api/runs/:id/cancel
GET    /api/runs/:id/log?tail=2000
GET    /api/runs/:id/result
GET    /api/runs/:id/analysis   维度分 / passK / flaky / 质量分；附每次执行的维度明细与实际话术、人工判定；有基线时附对比
PUT    /api/runs/:id/verdicts   { caseId, runIndex, verdict: pass|fail|null } 人工判定/清除
POST   /api/runs/:id/baseline   用完整 suite 运行设置/覆盖基线
DELETE /api/runs/:id
GET    /api/runs/:id/config     Promptfoo 生成配置（含 prompts/providers/tests，不含密钥）

GET    /api/agents
POST   /api/agents               { name, config }
GET    /api/agents/:id
PATCH  /api/agents/:id
DELETE /api/agents/:id

GET    /api/cases?page=&pageSize=&suite=
POST   /api/cases               { suite, record }（id 在 record 内；服务端归一化）
PUT    /api/cases/:suite/:id    { record }（id/suite 不可改）
DELETE /api/cases/:suite/:id
GET    /api/baselines?page=&pageSize=
GET    /api/baselines/:type
DELETE /api/baselines/:type

GET    /api/settings/judge          当前生效的 LLM judge 提示词（未保存时返回内置默认）
PUT    /api/settings/judge          { systemPrompt } 保存自定义提示词
DELETE /api/settings/judge          恢复内置默认提示词

GET    /api/trends?days=30&type=  趋势点（运行完成时的分析摘要）
GET    /api/trends/cases?suite=&days=90   用例维度热点数据（逐用例摘要，最多 200 次运行）
```

列表默认每页 20，上限 100。设置 `API_TOKEN` 后，除 `/api/health` 外的接口要求 `Authorization: Bearer <token>`；未配置时本地开发放行。

## 设计说明

- **元数据、日志、结果都在 PG**：`agents / runs / cases / baselines / run_results / run_configs / run_logs / app_settings`。单次结果只有几百 KB，暂不拆对象存储。
- **配置页**：Agent 连接/鉴权配置与 LLM judge 提示词统一放在「配置」页；提示词存 `app_settings`，未保存时使用内置默认值，删除即恢复默认。
- **Agent 密钥**：密码/token 存在 `agents.config`，列表接口只返回 `hasPassword / hasToken`；编辑时留空表示沿用。
- **Agent 类型**：`config.kind = chat`（对话 API，现有评测链路）或 `llm`（单轮 LLM，配置项待定，仅记录类型，暂不参与评测）。未设置 `kind` 的历史配置按 `chat` 处理。
- **队列**：当前是单进程内存队列 + Demo 执行器，同一时间只跑一个；服务重启会把未完成的运行标为 `interrupted`。
- **日志批写**：`RunLogWriter` 满 20 条或 5 秒 flush，flush 串行，结束时 `close()` 写剩余，避免大字段 O(n²) 重写。
- **鉴权**：除健康检查外的 API 注册在带 `preHandler` 鉴权的 scope 内，新路由自动受保护。
- **迁移**：按文件名排序执行，`_migrations` 记录 checksum，应用时加 PostgreSQL advisory lock，多实例同时启动也安全。
- **用例编辑**：`cases(suite, id, record)` 是用例的唯一来源（YAML 只在首次初始化时导入）。`POST/PUT/DELETE /api/cases` 支持新建、编辑、删除；服务端归一化 query 必填、id 安全字符、tags/severity/repeat 默认值，列表字段统一成数组，未在表单中的字段原样保留。编辑后下一次运行生效，已完成的运行与基线是快照，不受影响。点击「套件」列可直接打开该用例的编辑弹窗。操作列「趋势」会跳到趋势页并定位到该用例（带入 `type` 与 `case` 查询参数）。催收套件的「预期工具」可选「无（不做工具调用评测）」，此时不写 `expected_tool / expected_tool_args`，运行配置不会生成 tool 断言。编辑弹窗还支持「预期行为」（`expected_behavior`：answer / abstain / clarify）、「拒答关键词」（`abstain_patterns`）与「话术必须包含」（`expected_script_contains`，全部命中）。旧用例里的 `expected_script_not_contains` 在编辑时合并进「禁止出现」，保存后统一写成 `forbidden`；运行配置仍兼容读取旧字段。
- **Promptfoo 真实评测**：`type=promptfoo`（冒烟）与 `type=collection-agent`（催收话术）的运行生成 Promptfoo YAML。smoke 断言为 contains/forbidden/非空；collection-agent 断言为 tool/facts/boundary/strategy/reference（需选择 AG-UI Agent），断言带 `metric` 供分析使用；boundary 断言同时检查禁用词（含旧 `expected_script_not_contains`）、话术必须包含、预期行为（abstain 要求命中拒答关键词，clarify 要求有追问）与空回答；未设置预期工具的用例只生成其余断言，评分时按实际维度重新归一化权重。collection-agent 的 `vars` 含 `query` 与 `expected_script`，后者供 provider 的 LLM judge 与结果页话术对比使用。密钥不写进配置，只通过子进程 `EVAL_AGENT_CONFIG` 注入；Agent 鉴权配置由 `providers/*` 的 `resolveAgentConfig` 解析（YAML → 环境变量）。provider 只把模型回复中 `【话术正文】…【话术正文结束】` 的正文作为 `output`（无标记时回退全文），完整原文保留在 `metadata.rawOutput`；断言与 LLM judge 均只评正文，避免把分析前言里的合规声明误判成禁用词。运行状态由子进程退出码与结果 JSON 汇总，落库 `exit_code / engine / case_ids / summary`；结果 JSON 产出即按执行完成（`succeeded`）落库，用例失败/执行错误只体现在 summary 与 error 说明（`断言失败 N 条 / 执行错误 M 条`），`failed` 仅表示超时、引擎崩溃等平台侧故障。
- **评分分析**：`GET /api/runs/:id/analysis` 读取 `run_results` 里的 Promptfoo 结果，按 suite 权重聚合维度分（collection-agent：strategy 35 / facts 25 / reference 25 / boundary 10 / tool 5），并计算 passK、flaky、通过率；judge 失败时跳过 reference 维度并重新归一化权重。得分明细里未参与评分的维度（如选择「无」时的 tool）在「计入总分」列显示「不涉及」。同时返回每条用例的预期话术与每次运行的实际话术（从 `response.output` 提取 `【话术正文】…【话术正文结束】`，旧运行回退到 cases 表的 `expected_script`），前端提供并排 diff。若该 suite 已有基线，同时返回基线摘要与逐条对比（回归 / 修好 / 新增 / 缺失）。
- **人工判定**：是否通过由人按每次执行判定（`run_case_verdicts`，主键 `run_id + case_id + run_index`，迁移 004），`PUT /api/runs/:id/verdicts` 设置或清除；未判定的执行不计入通过率与通过/失败汇总。断言 passK、通过率、flaky 仍作为自动参考展示，运行状态只表示执行结果。趋势只使用质量分，不接入人工判定。
- **运行编号**：`runs.seq` 由 `run_counters` 在创建运行的事务内分配，全局递增；页面展示为 `RUN0000001`，运行 ID（UUID）只用于接口寻址，不再出现在列表/详情标题里。历史运行在迁移时按创建时间回填编号。
- **逐次执行明细**：`repeat > 1` 时，运行详情不再展示用例聚合行，直接按次平铺每次执行的结果、本次得分、实际输出、原因与人工判定；展开某次可看该次的维度分。单次执行仍显示用例行；用例级 `passK / 通过率 / 质量分` 仍按多次合并计算，基线与趋势口径不变。
- **基线**：`POST /api/runs/:id/baseline` 用完整 suite 运行的结果生成快照（`baselines.type = suite`），重复设置覆盖；部分用例运行不能设基线。`GET/DELETE /api/baselines/:type` 读取/删除。
- **趋势**：运行完成时把分析摘要（含逐用例 `caseStats`、`partial`、`caseSetHash`）写入 `runs.analysis`（迁移 003），`GET /api/trends` 按时间窗读取，不重算 result.json。侧边栏不再单列趋势入口，统一从评测集某条用例的「趋势」进入，固定展示该用例的质量分走势；直接访问 `/trends`（不带 `case` 参数）保留 suite 总览与热力图，部分用例运行用菱形标记，避免与整 suite 口径混读。
- **用例趋势**：`GET /api/trends/cases?suite=smoke&days=90` 展开各次运行的逐用例摘要，返回用例字典 + 每次运行实际跑到的用例结果；前端以热力图（用例 × 运行）展示，点击行查看单用例折线。历史运行没有逐用例摘要，热力图中显示为空白。
- **单用例运行**：评测集每行「运行」按钮可发起单用例评测（`caseIds`），选 Agent + 重复次数；单用例运行不能设为基线，在趋势中以菱形标记，并只在该用例的热力图/折线中贡献数据。
- **Demo 执行器**：`type=demo`（回滚/排障），保留占位执行器，不代表真实评测。
- **测试**：Vitest 覆盖分页 schema、日志批写、Agent 密钥不回显，以及鉴权/校验/404/健康检查包络、Promptfoo 运行器状态机与运行配置生成（fake db + fake promptfoo 子进程，不依赖 PG）。

## 下一步

1. 接入 Promptfoo 执行器（子进程 + 结果解析），替换 `apps/server/src/runner.ts` 的 Demo 分支。
2. 多实例/并行执行：把内存队列换成 `pg-boss`（仍只依赖 PG）。
3. 用例编辑、基线设置/对比、运行趋势与图表（ECharts）。
4. 登录与权限：接公司 SSO/OIDC。
5. 补 DB 集成测试与压测；视组织标准决定是否切换 pnpm。
