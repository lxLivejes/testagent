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

Agent 单次响应超时默认 3 分钟（Agent 配置 `response.timeoutMs`，未配置回退 180000）。需要全局调整时设置
`AGENT_RESPONSE_TIMEOUT_MS`（毫秒），优先级：环境变量 → Agent 配置 → 180000；该值只用于 provider 的
Agent HTTP 请求超时。整体评测超时由 Runner 计算：
`ceil(用例数 × repeat / EVAL_CASES_CONCURRENCY) × (Agent 超时 + judge 超时) + EVAL_TIMEOUT_BUFFER_MS`，
并受 `EVAL_MAX_TIMEOUT_MS` 上限约束。`EVAL_CASES_CONCURRENCY` 默认 5（1–20，1 为串行），只作用于对话评测的
Promptfoo 用例；P8 链路仍逐条串行。并发调高前先确认被测 Agent 与 judge 的限流能力。

AG-UI 与对话 SSE provider 共用 `providers/judge.js` 的 LLM judge，优先直连 OpenAI 兼容接口：配置 `JUDGE_API_BASE_URL`、`JUDGE_API_KEY`、
`JUDGE_MODEL`（可选 `JUDGE_TIMEOUT_MS`，默认 120s），请求 `POST {base}/chat/completions`，返回
`score / passed / dimensions / reason`；未配置时回退到外部 `JUDGE_BASE_URL`（或 `COLLECTION_BASE_URL`）
的 `/api/judge`。密钥只经环境变量注入，不写 YAML/日志。

judge 的系统提示词可在页面「配置管理 → 提示词配置」修改，存 `app_settings`（key = `judge.prompt`）；
运行开始时由 Runner 通过子进程环境 `EVAL_JUDGE_PROMPT` 注入 provider，不写入 YAML 与日志。
该提示词只对直连 OpenAI 兼容接口生效；回退外部 judge 服务时由该服务自行管理提示词。

### TestAgent-PI 接入（P8 接口测试）

P8 Agent 的环境列表来自 TestAgent-PI；执行走 PI 的 `POST /api/p8-exec`（批量接口传单条 case），
话术轮询走 `POST /api/param-query`。这两个接口在 PI 侧免鉴权；只有环境列表 `GET /api/envs` 需要登录态。

```bash
PI_API_BASE_URL=http://172.24.16.1:8000
# 专用服务账号：需加入要展示/执行的团队，并作为 P8 运行的操作人（报告归属与团队作用域）
# 不要用人账号，PI 同渠道再登录会踢掉网页会话
PI_API_USERNAME=
PI_API_PASSWORD=
# 可选：静态 token 优先于账号密码；仍受 PI 会话有效性约束
# PI_API_TOKEN=
PI_HTTP_TIMEOUT_MS=10000
PI_P8_TIMEOUT_MS=90000
PI_ENV_CACHE_TTL_MS=60000
```

多实例部署时不要共用同一个账号的网页渠道（PI 同渠道再登录会踢掉旧会话）；优先使用 `PI_API_TOKEN` 或 PI 后续提供的服务 token。

配置步骤：

1. 在「配置管理 → Agent 配置」新建类型为「P8 接口测试」的 Agent，选择 PI 执行环境；如果话术库在另一个环境，再选「话术环境」，留空则与执行环境相同。两个环境都需配被测库。
2. 在「配置管理 → 交易配置」保存**全局单条**交易配置：交易码、报文 / 模板、变量、埋数 SQL、检查点。所有 P8 用例共用这一条，用例里不再选择交易配置。
3. 在「评测集」新建 P8 评测集（对话评测则新建「对话式」评测集并录入对话用例），录入 P8 用例（客户编号、测试数据、期望话术）。测试数据一行一个参数，例如 `parm_a = 123`；交易配置的变量值 / 埋数 SQL 里用 `${parm_a}` 或 `{{parm_a}}` 引用，客户编号自动作为 `${custId}`。
4. 在「配置管理 → 话术配置 → 话术查询SQL」保存 SQL，例如
   `select script_content from t_collection_call where cust_id = ${custId}`。仅支持 `select 单列 from 单表 where ... = ${custId}`，可追加 `and 列 = 值`；不支持 `order by / limit / join / 注释 / 分号`。同一页的「话术必须包含 / 禁止出现」可维护全局词库（逗号或换行分隔），新建 / 编辑用例时可一键引用或从下拉中选择。
5. 发起运行时不再填写「PI 操作人」：P8 运行自动使用服务端 `PI_API_USERNAME`（专用服务账号）作为报告归属与团队作用域执行人；未配置时由 PI 端默认。

运行时先用用例的测试数据代入交易配置的变量值 / 埋数 SQL，再交由 PI 渲染报文模板；每条用例调用一次 PI 批量接口（用 Agent 的**执行环境**）。请求发出后每 10 秒查一次话术 SQL（用 Agent 的**话术环境**，未配置则回退执行环境），最多 10 分钟。
取不到话术（超时或连续 3 次查询失败）该用例记 `ERROR`；交易配置引用的参数缺少测试数据时，该用例记 `ERROR`，其余用例继续执行。PI 未写检查点的用例记 `SKIP`（未判定），
不进通过率分母。取到的话术写入 `actualScript`，用于运行详情、人工判定与趋势。

### 容器模式

```bash
cp .env.example .env      # 可选，按需改 API_TOKEN 等
docker compose up -d --build
# 打开 http://127.0.0.1:35110
```

`app` 等待 `db` healthcheck 通过后启动，并在容器内执行迁移；build 阶段生成前端产物，runtime 由 Fastify 托管。
静态资源经 `@fastify/compress` 输出 brotli/gzip（默认排除 `text/event-stream`），`/assets/*` 带 hash 长缓存 immutable，
`index.html` no-cache；SPA fallback 只对 `Accept: text/html` 的页面导航生效，缺失静态资源返回 404。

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
GET    /api/pi/environments      PI 环境目录（仅 p8_exec / enabled；不含 targetDb 凭据）
GET    /api/case-sets            评测集列表
POST   /api/case-sets            { name, kind: promptfoo | p8, description? }
PUT    /api/case-sets/:id        { name?, description? }
DELETE /api/case-sets/:id        集合下有用例/运行时拒绝删除
GET    /api/runs?page=&pageSize=&type=&status=&seq=&tags=
        seq 为运行编号（RUN0000001 中的数字）；tags 逗号分隔，命中运行涉及用例的任一标签
POST   /api/runs                 { type, note?, repeat?, agentId?, caseIds? }
        type 是评测集 id；对话评测集选对话 Agent（collection-agent 仍要求 AG-UI，
        其余按 Agent 的 SSE / AG-UI 响应格式自动匹配），P8 评测集需 P8 Agent
GET    /api/runs/:id
POST   /api/runs/:id/cancel
GET    /api/runs/:id/log?tail=2000
GET    /api/runs/:id/result
GET    /api/runs/:id/analysis   维度分 / passK / flaky / 质量分；附每次执行的维度明细与实际话术、人工判定；有基线时附对比
PUT    /api/runs/:id/verdicts   { caseId, runIndex, verdict: pass|fail|null } 人工判定/清除
POST   /api/runs/:id/baseline   用完整 suite 运行设置/覆盖基线
DELETE /api/runs/:id
GET    /api/runs/:id/config     Promptfoo 生成配置（含 prompts/providers/tests，不含密钥）
GET    /api/runs/:id/streams    请求与流式输出（按用例 / 轮次；旧运行返回空列表）

GET    /api/agents
POST   /api/agents               { name, config }
GET    /api/agents/:id
PATCH  /api/agents/:id
DELETE /api/agents/:id

GET    /api/cases?page=&pageSize=&suite=&q=&tags=
        q 匹配 P8 name / 对话 title、query（忽略大小写包含）；tags 逗号分隔，任一命中
GET    /api/cases/tags?suite=    评测集可用标签（去重）
POST   /api/cases               { suite, record }（record.id 缺省时自动生成 TC-000001；服务端归一化）
PUT    /api/cases/:suite/:id    { record }（id/suite 不可改）
DELETE /api/cases/:suite/:id
GET    /api/baselines?page=&pageSize=
GET    /api/baselines/:type
DELETE /api/baselines/:type

GET    /api/settings/judge          当前生效的 LLM judge 提示词（未保存时返回内置默认）
PUT    /api/settings/judge          { systemPrompt } 保存自定义提示词
DELETE /api/settings/judge          恢复内置默认提示词
GET    /api/settings/script-query   P8 话术查询 SQL（未配置时 sql 为空）
PUT    /api/settings/script-query   { sql } 保存；仅支持 select 单列 from 单表 where ... = ${custId}
DELETE /api/settings/script-query   清除话术查询 SQL
GET    /api/settings/script-rules   全局话术词库（mustContain / forbidden，用例编辑时引用）
PUT    /api/settings/script-rules   { mustContain: string[], forbidden: string[] } 保存并去空去重
DELETE /api/settings/script-rules   清空全局话术词库

GET    /api/trends?days=30&type=  趋势点（运行完成时的分析摘要）
GET    /api/trends/cases?suite=&days=90   用例维度热点数据（逐用例摘要，最多 200 次运行）
```

列表默认每页 20，上限 100。设置 `API_TOKEN` 后，除 `/api/health` 外的接口要求 `Authorization: Bearer <token>`；未配置时本地开发放行。

## 设计说明

- **元数据、日志、结果都在 PG**：`agents / runs / cases / baselines / run_results / run_configs / run_logs / app_settings`。单次结果只有几百 KB，暂不拆对象存储。
- **配置页**：Agent 连接/鉴权配置与 LLM judge 提示词统一放在「配置」页；提示词存 `app_settings`，未保存时使用内置默认值，删除即恢复默认。
- **Agent 密钥**：密码/token 存在 `agents.config`，列表接口只返回 `hasPassword / hasToken`；编辑时留空表示沿用。
- **对话 Agent 请求/响应**：SSE provider 同时兼容标准 `event: chunk` + `content` 和 `data.type` 事件（`type=answer` 累积 `delta`，`thinking` 等忽略，事件间可以没有空行）；`thinking` 事件 id 含 `:tool:` 时，从 `调用工具: <name>` 标记解析工具名写入 `metadata.toolCalls`（流里没有参数）。Agent 表单的「mode 字段」留空时不发送 `mode`（部分接口会按 mode 改变回答风格），开启「每次请求生成 conversationId」后每个用例使用新的 UUID。额外请求字段可通过 `config.request.extraBody` 写入。
- **请求与流式输出留痕**：provider 把请求 URL / 请求体 / HTTP 状态 / 原始 SSE 流写入结果的 `response.metadata`（单个用例最多记录 512,000 字符，超出标记截断）；运行详情「设为基线」右侧的「请求与流式输出详情」弹窗按用例 / 轮次浏览。
- **Agent 类型**：`config.kind = chat`（对话 API，现有评测链路）、`llm`（单轮 LLM，配置项待定，仅记录类型，暂不参与评测）或 `p8`（P8 接口测试，非对话）。P8 绑定执行环境 `p8.envCode`（p8-exec 发报文/埋数）与可选的话术环境 `p8.scriptEnvCode`（param-query 查话术；留空回退执行环境）。未设置 `kind` 的历史配置按 `chat` 处理。P8 Agent 的环境在保存时校验 PI 环境列表，环境不存在/停用直接 400；PI 不可用返回 503。
- **评测集**：`case_sets(id, name, kind, description)`，`kind = promptfoo | p8`；`cases.suite = case_sets.id`，`runs.type = case_sets.id`。迁移 007 预置 `collection-agent`，历史数据口径不变；`runs.executor = promptfoo | p8 | demo` 决定执行器。对话评测集与 P8 评测集都可自由新建：对话评测集的运行配置按用例生成 Promptfoo YAML，Agent 选择不再限制为 AG-UI（内置 `collection-agent` 保持 AG-UI 口径），质量维度沿用默认权重（facts 25 / reference 25 / boundary 10 / tool 5）。
- **P8 执行**：`runs.executor = p8` 时 Runner 逐条调用 PI `POST /api/p8-exec`（`cases` 只放 1 条，报文模板为 `{{body}}` + vars），映射 `PASSED / FAILED / SKIP / ERROR`；结果同时组装成与 Promptfoo 同构的 analysis 行，复用趋势、基线与人工判定。请求已发出才轮询话术；`SKIP` 不进分析。PI 调用超时/参数错误不重试（非幂等），整轮记 failed。P8 用例可配置与对话用例同名的评测字段（`expected_tool` / `expected_tool_args` / `expected_script_contains` / `forbidden` / `expected_facts`；预期事实的备注按索引对齐存 `expected_facts_remarks`，仅展示）；拿到话术后本地执行包含 / 禁止 / 关键事实检查，结果写入 `scriptChecks` 只在运行详情展示，不改变 PI 四态、通过率与分析维度；工具调用在 P8 链路没有元数据，字段仅保存配置、暂不判定。PI 批量结果里的 `serial_num`（平台生成的报文流水号，模板无流水号标签 / 埋数失败时缺省）透传为 `serialNum`，运行详情 P8 明细表以「流水号」列展示（26 位定长、可复制），空值显示 `-`。
- **话术轮询**：业务系统异步写库后，按「配置管理 → 话术配置 → 话术查询SQL」的 SQL 调 PI `/api/param-query`（免鉴权），每 10 秒一次、最多 10 分钟；连续 3 次查询失败直接收口。话术写入 `actualScript`；超时/查询失败该用例记 `ERROR`。SQL 只支持受限的 `select 单列 from 单表 where ... = ${custId}`，保存时即校验。
- **队列**：当前是单进程内存队列 + Demo 执行器，同一时间只跑一个；服务重启会把未完成的运行标为 `interrupted`。
- **日志批写**：`RunLogWriter` 满 20 条或 5 秒 flush，flush 串行，结束时 `close()` 写剩余，避免大字段 O(n²) 重写。
- **鉴权**：除健康检查外的 API 注册在带 `preHandler` 鉴权的 scope 内，新路由自动受保护。
- **迁移**：按文件名排序执行，`_migrations` 记录 checksum，应用时加 PostgreSQL advisory lock，多实例同时启动也安全。
- **用例编辑**：`cases(suite, id, record)` 是用例的唯一来源（由 `packages/db/seeds` 初始化）。`POST/PUT/DELETE /api/cases` 支持新建、编辑、删除；服务端归一化 query 必填、id 安全字符、tags/severity/repeat 默认值，列表字段统一成数组，未在表单中的字段原样保留。新建用例不传 `record.id` 时由全局计数表（`run_counters.name = 'case'`）生成 `TC-000001` 格式编号，计数与插入同事务。列表支持按用例名称（P8 `name` / 对话 `title`、`query`）与标签筛选，标签多选取任一命中。编辑后下一次运行生效，已完成的运行与基线是快照，不受影响。点击「套件」列可直接打开该用例的编辑弹窗。操作列「趋势」会跳到趋势页并定位到该用例（带入 `type` 与 `case` 查询参数）。催收套件的「预期工具」可选「无（不做工具调用评测）」，此时不写 `expected_tool / expected_tool_args`，运行配置不会生成 tool 断言。编辑弹窗还支持「预期行为」（`expected_behavior`：answer / abstain / clarify）、「拒答关键词」（`abstain_patterns`）与「话术必须包含」（`expected_script_contains`，全部命中）。「话术必须包含 / 禁止出现」的全局词库存在 `app_settings` 的 `p8.scriptRules`，仅作为编辑时的可选词与一键引用来源，运行时不自动参与判定；用例保存后仍只写自己的 `expected_script_contains / forbidden`。旧用例里的 `expected_script_not_contains` 在编辑时合并进「禁止出现」，保存后统一写成 `forbidden`；运行配置仍兼容读取旧字段。
- **Promptfoo 真实评测**：任意 `kind=promptfoo` 的评测集按用例生成 Promptfoo YAML；内置 `collection-agent`（催收话术）断言为 tool/facts/boundary/reference（需选择 AG-UI Agent），其他对话评测集按 Agent 的 SSE / AG-UI 响应格式选择 provider，断言带 `metric` 供分析使用；boundary 断言同时检查禁用词（含旧 `expected_script_not_contains`）、话术必须包含、预期行为（abstain 要求命中拒答关键词，clarify 要求有追问）与空回答；未设置预期工具的用例只生成其余断言，评分时按实际维度重新归一化权重。collection-agent 的 `vars` 含 `query` 与 `expected_script`，后者供 provider 的 LLM judge 与结果页话术对比使用。密钥不写进配置，只通过子进程 `EVAL_AGENT_CONFIG` 注入；Agent 鉴权配置由 `providers/*` 的 `resolveAgentConfig` 解析（YAML → 环境变量）。provider 只把模型回复中 `【话术正文】…【话术正文结束】` 的正文作为 `output`（无标记时回退全文），完整原文保留在 `metadata.rawOutput`；断言与 LLM judge 均只评正文，避免把分析前言里的合规声明误判成禁用词。对话 SSE provider 同样按用例 `expected_script` 调用 judge，产品策略从工具结果的 `context.strategy` 取，取不到时传空对象继续评分。运行状态由子进程退出码与结果 JSON 汇总，落库 `exit_code / engine / case_ids / summary`；结果 JSON 产出即按执行完成（`succeeded`）落库，用例失败/执行错误只体现在 summary 与 error 说明（`断言失败 N 条 / 执行错误 M 条：<原始错误>`）；Provider 元数据里的执行错误（如 AG-UI `RUN_ERROR`、目标 Agent 429）按行归入 `errors`，不再混作断言失败，`failed` 仅表示超时、引擎崩溃等平台侧故障。
- **评分分析**：`GET /api/runs/:id/analysis` 读取 `run_results` 里的 Promptfoo 结果，按 suite 权重聚合维度分（collection-agent：facts 25 / reference 25 / boundary 10 / tool 5），并计算 passK、flaky、通过率；judge 失败或未返回有效分数时跳过 reference 维度并重新归一化权重。得分明细里未参与评分的维度（如选择「无」时的 tool）在「计入总分」列显示「不涉及」。同时返回每条用例的预期话术与每次运行的实际话术（从 `response.output` 提取 `【话术正文】…【话术正文结束】`，旧运行回退到 cases 表的 `expected_script`），前端提供并排 diff。若该 suite 已有基线，同时返回基线摘要与逐条对比（回归 / 修好 / 新增 / 缺失）。
- **人工判定**：是否通过由人按每次执行判定（`run_case_verdicts`，主键 `run_id + case_id + run_index`，迁移 004），`PUT /api/runs/:id/verdicts` 设置或清除；未判定的执行不计入通过率与通过/失败汇总。断言 passK、通过率、flaky 仍作为自动参考展示，运行状态只表示执行结果。趋势只使用质量分，不接入人工判定。
- **运行编号**：`runs.seq` 由 `run_counters` 在创建运行的事务内分配，全局递增；页面展示为 `RUN0000001`，运行 ID（UUID）只用于接口寻址，不再出现在列表/详情标题里。历史运行在迁移时按创建时间回填编号。
- **逐次执行明细**：`repeat > 1` 时，运行详情不再展示用例聚合行，直接按次平铺每次执行的结果、本次得分、实际输出、原因与人工判定；展开某次可看该次的维度分。单次执行仍显示用例行；用例级 `passK / 通过率 / 质量分` 仍按多次合并计算，基线口径不变，趋势按逐轮分数展开。
- **基线**：`POST /api/runs/:id/baseline` 用完整 suite 运行的结果生成快照（`baselines.type = suite`），重复设置覆盖；部分用例运行不能设基线。`GET/DELETE /api/baselines/:type` 读取/删除。
- **趋势**：运行完成时把分析摘要（含逐用例 `caseStats`、逐轮分数 `roundScores` / `attemptScores`、`partial`、`caseSetHash`）写入 `runs.analysis`（迁移 003），`GET /api/trends` 按时间窗读取，不重算 result.json。一次运行按轮次展开为一轮一点（同一运行的各轮共用运行时间作为横轴，tooltip 标注第几轮）；历史运行没有逐轮分数，退回整体均分一点。侧边栏不再单列趋势入口，统一从评测集某条用例的「趋势」进入，固定展示该用例的质量分走势；直接访问 `/trends`（不带 `case` 参数）保留 suite 总览与热力图，部分用例运行用菱形标记，避免与整 suite 口径混读。
- **用例趋势**：`GET /api/trends/cases?suite=collection-agent&days=90` 展开各次运行的逐用例摘要，返回用例字典 + 每次运行实际跑到的用例结果（含逐轮 `attemptScores`）；前端以热力图（用例 × 运行，显示该用例均分）展示，点击行查看单用例折线，折线同样一轮一点。历史运行没有逐用例摘要，热力图中显示为空白。
- **单用例运行**：评测集每行「运行」按钮可发起单用例评测（`caseIds`），选 Agent + 重复次数；单用例运行不能设为基线，在趋势中以菱形标记，并只在该用例的热力图/折线中贡献数据。
- **Demo 执行器**：`type=demo`（回滚/排障），保留占位执行器，不代表真实评测。
- **测试**：Vitest 覆盖分页 schema、日志批写、Agent 密钥不回显，以及鉴权/校验/404/健康检查包络、Promptfoo 运行器状态机与运行配置生成（fake db + fake promptfoo 子进程，不依赖 PG）。

## 下一步

1. P8 评测完善：整评测集批量提交、P8 用例编辑器结构化、运行详情回链 PI 报告。
2. 多实例/并行执行：把内存队列换成 `pg-boss`（仍只依赖 PG）；10 分钟轮询会长时间占用单并发队列，优先评估独立 P8 worker。
3. 登录与权限：接公司 SSO/OIDC；PI 操作人可映射到 TestAgent 用户。
4. 补 DB 集成测试与压测；视组织标准决定是否切换 pnpm。
