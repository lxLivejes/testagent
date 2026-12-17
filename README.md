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
providers/             Promptfoo provider（CommonJS，供 Promptfoo 以 file://providers/*.js 加载）
packages/
  shared/              Zod schema 与前后端共享类型
  db/                  Kysely 类型、连接、SQL 迁移、迁移 CLI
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
```

服务启动时还会按文件名顺序执行 `packages/db/seeds/*.sql`，导入示例数据（当前为催收 `collection-agent` 的 4 条用例）。
`_seeds` 表记录已导入文件，仅首次执行；`SEED_DEMO_DATA=false` 可关闭。seeds 目录随镜像一起发布
（Dockerfile 已 `COPY packages/db/seeds`），新部署无需手工导入。

### Promptfoo 准备

真实评测走 `promptfoo eval` 子进程（`PROMPTFOO_BIN` 指向 Promptfoo 可执行文件，默认 `promptfoo`；
本地未装时设为本地安装路径，或 `PROMPTFOO_BASE_ARGS` 补充安装/启动参数）。providers 目录的 CommonJS provider 由 Promptfoo 直接加载，无需额外配置。

被测 Agent / 登录接口 / judge 不可达时，provider 报错会带上请求地址与底层原因（undici `cause`，如
`ECONNREFUSED 10.0.0.1:8080`），按「执行错误」计入运行说明；请求超时仍以超时口径报出，不混为连接失败。

Agent 单次响应超时默认 3 分钟（Agent 配置 `response.timeoutMs`，未配置回退 180000）。需要全局调整时设置
`AGENT_RESPONSE_TIMEOUT_MS`（毫秒），优先级：环境变量 → Agent 配置 → 180000；该值只用于 provider 的
Agent HTTP 请求超时。整体评测超时由 Runner 计算：
`ceil(用例数 × repeat / EVAL_CASES_CONCURRENCY) × (Agent 超时 + judge 超时) + EVAL_TIMEOUT_BUFFER_MS`，
并受 `EVAL_MAX_TIMEOUT_MS` 上限约束。`EVAL_CASES_CONCURRENCY` 默认 1（1–20），即单个运行内用例逐条执行，
只作用于对话评测的 Promptfoo 用例；P8 运行内部仍逐用例串行。`RUNNER_CONCURRENCY` 控制同时执行的运行数，
默认 5（1–20），P8 与对话评测共用该上限；并发调高前先确认被测 Agent、judge 与 PI / 被测库的承载能力。

AG-UI 与对话 SSE provider 共用 `providers/judge.js` 的 LLM judge，优先直连 OpenAI 兼容接口：配置 `JUDGE_API_BASE_URL`、`JUDGE_API_KEY`、
`JUDGE_MODEL`（可选 `JUDGE_TIMEOUT_MS`，默认 120s），请求 `POST {base}/chat/completions`，返回
`score / passed / dimensions / reason`；未配置时回退到外部 `JUDGE_BASE_URL`（或 `COLLECTION_BASE_URL`）
的 `/api/judge`。密钥只经环境变量注入，不写 YAML/日志。judge 按四个话术维度评分：
`opening`（开场白）、`pressure_point`（核心施压点）、`repayment_guidance`（还款引导）、
`objection_handling`（异议应对）；四维齐全时综合分 `score` 固定取四维等权平均（四舍五入），
缺维度或旧格式回退模型返回的 `score`；四维分写入 `metadata.judge.dimensions`。

judge 的系统提示词可在页面「配置管理 → 提示词配置」修改，存 `app_settings`（key = `judge.prompt`）；
运行开始时由 Runner 通过子进程环境 `EVAL_JUDGE_PROMPT` 注入 provider，不写入 YAML 与日志。
该提示词只对直连 OpenAI 兼容接口生效；回退外部 judge 服务时由该服务自行管理提示词。
若此前保存过自定义提示词，需要同步改为四维输出或恢复默认；旧格式仍兼容（按模型返回的 `score` 计分，但没有四维分）。

### 话术字段配置

对话 API 的 `output` 可先从 delta / answer 文本里提取 JSON，再按字段顺序拼接成话术（如 `coll1 + coll2 + coll3`）。
字段在页面「配置管理 → 话术配置 → 话术字段配置」按行维护（字段名 + 备注，行顺序即拼接顺序），
存 `app_settings`（key = `script.fields`）；运行开始时由 Runner 通过子进程环境 `EVAL_SCRIPT_FIELDS` 注入，
只影响之后启动的运行。未配置字段或提取不到 JSON 时沿用原文；字段缺失按空串跳过，原始回答与提取状态写入
`metadata.rawOutput` / `metadata.scriptExtract`，`output` 即为拼接后的话术（断言与 judge 只读它）。

### 客户标签策略配置

页面「配置管理 → 话术配置 → 策略配置」维护客户标签与策略指标（默认空配置），存 `app_settings`
（key = `script.strategies`），接口 `GET / PUT / DELETE /api/settings/script-strategies`。每条策略包含
`customerTag`（客户标签，唯一）和 `indicators`（指标数组，每项 `{ name, value }`，指标名称与内容均可增删改，
如：催收类型 / 施压强度 / 还款引导策略 / 关键施压点）。运行开始时 Runner 通过子进程环境
`EVAL_SCRIPT_STRATEGIES` 注入快照；运行配置把用例标签写入 `vars.case_tags`（JSON 字符串），provider
按用例标签匹配 `customerTag`，命中后把 `customer_tag` 与 `customer_strategy` 一并传给 judge 作为四维评分依据；
未命中或未配置策略时仍按四维打分，但不下发客户策略字段。LLM judge 四维分数在运行详情（展开维度明细与
人工判定弹窗「评分明细」）展示。

### 运行评审材料接口

`GET /api/runs/review?numbers=RUN0000050`（逗号分隔传多个，最多 20 个，兼容 `50` / `run50`）返回当前生效
judge 提示词与每次执行的 `caseId`、`expectedScript`（预期话术）、`actualScript`（实际话术）、
`judgeScore`（LLM judge 分数）、`judgeDimensions`（四维话术评分，缺省为 `null`），供外部（如 TestAgent-PI）拉取分析。接口只读，走现有鉴权
（`Authorization: Bearer <API_TOKEN>`）；编号不存在返回 404，尚未产生结果的运行 `items` 为空。

### 质量分权重

质量分四维权重（facts 25 / reference 25 / boundary 10 / tool 5）可在页面「配置管理 → 权重配置」覆盖，
存 `app_settings`（key = `eval.weights`）。用例分 = Σ(维度分 × 权重) / Σ权重，总分为用例分平均；
未配置的维度按剩余权重归一化。保存后只影响新运行：运行完成时 Runner 把当时的权重快照进 `runs.analysis`，
历史运行详情与趋势按快照回放，不随配置变化；旧运行没有该字段时回退内置默认。
P0–P3 严重度权重（加权通过率）保持内置口径，不在此配置。
