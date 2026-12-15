# CLAUDE.md — testagent 开发规范

本文件是 testagent 项目的自包含开发规范，由 `../dev-conventions.md`（TestAgent-PI）按本项目技术栈改编。
源规范中与 Vue / Prisma / pnpm 绑定的条目已替换为 React / Kysely / npm workspaces 的等价写法；两者冲突时，以本文件为准。

## 1. 项目与技术栈

Agent 评测平台：创建运行 → 队列执行 → 记录日志/结果 → 基线对比。

| 层 | 选型 | 关键位置 |
|---|---|---|
| 后端 | Node 22 · TypeScript · Fastify 5 · Zod | `apps/server/src` |
| 数据库 | PostgreSQL 17 · Kysely · `pg` | `packages/db` |
| 前端 | React 19 · Vite · Ant Design · TanStack Query · React Router | `apps/web/src` |
| 共享契约 | Zod schema + API 类型 | `packages/shared/src` |
| 工程 | npm workspaces · `tsx` 开发 · `tsc` 构建 | 根 `package.json` |

## 2. 常用命令

```bash
npm install                 # 安装 workspace 依赖
cp .env.example .env        # 本地配置（.env 不入库）
npm run db:up               # 启动 PostgreSQL（宿主机 35101）
npm run dev                 # 构建 shared/db，再启动 API(35110) + Web(5173)
npm run build               # shared → db → server → web
npm run typecheck           # 所有 workspace 类型检查
npm run lint                # ESLint
npm run format / format:check
npm test                    # 单元/契约测试（先构建 shared/db，不依赖 PG）
npm run db:migrate          # 应用未执行的 SQL 迁移
npm start                   # 运行构建后的 API（需先 npm run build）
docker compose up -d --build  # 构建并启动 app + db（生产形态）
```

- 生产托管前端：`WEB_DIST=apps/web/dist npm start`；容器里由 Dockerfile 设置。
- 前端独立部署时可改用 nginx，当前采用 Fastify 托管单容器。

## 3. 目录与分层

```
apps/server/src/
  app.ts                 Fastify 实例、全局错误处理、受保护路由 scope、静态托管
  http.ts                ok() 成功包络
  errors.ts              AppError + notFound / conflict / unauthorized / validation
  common/pagination.ts   统一 page/pageSize schema
  plugins/auth.ts        createAuthenticate() 鉴权 hook
  runner.ts              内存队列 + 执行器（promptfoo 子进程 / p8 接口测试 / demo 回滚）
  log-writer.ts          运行日志攒批写入
  integrations/pi/       TestAgent-PI 客户端（登录 / token 单飞 / 环境列表 / p8-exec / param-query）
  modules/<domain>/
    routes.ts            路由：Zod 校验 → 调 service → 返回包络
    service.ts           业务逻辑、Kysely 查询、事务
    schemas.ts           复杂 schema（可选）
  modules/case-sets/     评测集（cases.suite / runs.type 的归属）
  modules/pi/            PI 环境目录代理（安全投影，不泄露 targetDb 凭据）
  modules/script-query/  话术查询 SQL 受限解析 + param-query 轮询
  modules/settings/      全局配置（judge 提示词 / P8 话术 SQL / 全局话术词库 / P8 交易配置）
  test/*.test.ts         Vitest 单测与路由契约测试
packages/db/
  migrations/NNN_*.sql   只增不改；已应用的迁移禁止编辑
  seeds/NNN_*.sql        示例数据（启动时按 SEED_DEMO_DATA 导入，_seeds 记账，仅首次）
  src/{types,client,migrate,seeds}.ts
packages/shared/src/     Zod schema + 前后端类型；改完先 npm run build:libs
providers/              Promptfoo provider（CommonJS，Promptfoo 以 file://providers/*.js 加载）
apps/web/src/
  api.ts                 唯一 HTTP 出口
  pages/                 页面
  components/            公共组件（当前为空，新增复用组件放这里）
```

- 路由层不写业务逻辑；查询/事务放 `service.ts`。
- 前端组件不得直接 `fetch`，一律经 `api.ts`。
- 相对导入带 `.js` 后缀（server / packages），类型导入用 `import type`。
- `dist/` 是构建产物，只改 `src/`，不要手改。
- Promptfoo provider（`providers/`）是评测链路的一部分：生成的运行配置只含确定性断言，密钥只经子进程环境注入（见 §9）。LLM judge（`providers/judge.js`，AG-UI 与对话 SSE provider 共用）优先直连 OpenAI 兼容接口（`JUDGE_API_BASE_URL` / `JUDGE_API_KEY` / `JUDGE_MODEL`），未配置时回退外部 `/api/judge`；SSE 通路按用例 `expected_script` 打分，产品策略取工具结果的 `context.strategy`，取不到时传空对象。评测对象是模型最终回复的正文：provider 提取 `【话术正文】…【话术正文结束】` 作为 `output`（无标记回退全文），断言与 judge 只读 `output`，完整原文放 `metadata.rawOutput`。
- 两条评测线并存：对话 Agent（`kind=chat` → Promptfoo → AG-UI/SSE 话术）与 P8 接口测试（`kind=p8` → PI `p8-exec` → `param-query` 轮询取话术）。新增能力不要改动现有 Promptfoo 分支的语义；`runs.executor` 决定执行器，P8 结果组装成与 Promptfoo 同构的 analysis 行以复用趋势/基线/人工判定。
- 运行级人工标记：`runs.mark` 取 `candidate`（候选）/ `pending`（待定）/ `null`（未标记），与逐用例判定 `run_case_verdicts` 相互独立；列表 `GET /api/runs?mark=` 过滤，`PUT /api/runs/:id/mark` 设置或清除（body `{ mark }`，null 清除）。
- P8 链路：交易码、报文 / 模板、变量、埋数 SQL、检查点放在「配置管理 → 交易配置」的全局单条配置（`app_settings` key `p8.deal`），P8 用例不选交易配置，运行时自动关联；用例只存客户编号、测试数据（`testData` 的 key/value/remark）和评测字段。运行期先用 `testData + custId` 代入变量值里的 `${name}` / `{{name}}` 和埋数 SQL 的 `${name}`，再交给 PI 渲染模板；交易配置引用的参数缺少测试数据时该用例记 `ERROR`，其余用例继续。批量接口只传 1 条 case（`message_template` + `vars`），完成后按配置 SQL 每 10 秒轮询被测库取话术、最多 10 分钟；`SKIP` 是未判定、不进通过率分母，取不到话术 / 连续 3 次查询失败记 `ERROR`。`p8-exec` 用 Agent 的执行环境 `p8.envCode`，`param-query` 用话术环境 `p8.scriptEnvCode`（未配置回退执行环境）。PI 的 `p8-exec` / `param-query` 免鉴权，只有环境列表需要服务账号登录；环境列表只回传 code/name/mode/enabled/targetDbType。P8 用例与对话用例共用评测字段（`expected_tool` / `expected_tool_args` / `expected_script_contains` / `forbidden` / `expected_facts`）：拿到话术后本地检查包含 / 禁止 / 关键事实，结果写 `scriptChecks` 仅展示，不改变 PI 四态、通过率与分析维度；P8 没有工具调用元数据，工具字段仅保存配置、暂不判定。PI 批量结果里的 `serial_num`（平台生成的报文流水号，模板无流水号标签 / 埋数失败时缺省）透传为 `serialNum`，运行详情 P8 明细表以「流水号」列展示，空值显示 `-`。
- 质量分维度权重：四维（facts 25 / reference 25 / boundary 10 / tool 5）可在「配置管理 → 权重配置」覆盖（`app_settings` key `eval.weights`，接口 `/api/settings/weights`）；`analyzePromptfooResult` 第三参传权重覆盖，运行完成时 Runner / P8 执行器把生效权重快照进 `runs.analysis.weights`，详情与基线回放按快照重算，旧运行回退内置默认。P0–P3 严重度权重（`SEVERITY_WEIGHTS`，加权通过率）保持内置，不可配置。

## 4. 协作与变更纪律

- **先确认再动手（硬性）**：任何非只读操作都必须先说明要做什么、影响范围，等用户明确确认后再开始。包括但不限于：改文件、构建镜像、导出/打包、启动容器、安装依赖、调用外部服务、删除或覆盖文件。
- **只读排查可以直接做**：看代码、搜日志、查状态不用等确认；但结论先报告，不顺手改。用户说「看下 / 查下 / 评估」时只做只读分析并给出建议。
- **未经确认禁止修改**：只改明确要求、已确认的内容；顺手优化、待定项先说明再等确认。
- **review 只报不改**：先列问题、影响、建议，确认后再改。
- **改行为就改文档**：接口/命令/环境变量变化同步 README 与本文件。
- **DB 变更先备份**，部署步骤写进文档。
- 不吞异常：抛语义化错误，或 catch 后记录日志并明确降级行为。

## 5. 接口规范

### 5.1 路径

- REST：`/api/<资源复数>`，子资源路径嵌套；非 CRUD 动作用动词后缀，如 `POST /api/runs/:id/cancel`。
- 静态路由必须注册在参数路由之前，避免被 `/:id` 吃掉（如新增 `GET /api/runs/export`）。
- 列表、详情、导出分开；导出接口不分页，但复用同一套过滤 schema。

### 5.2 响应包络（目标格式）

```json
{ "success": true, "data": { "items": [], "total": 0 } }
{ "success": true }
{ "success": false, "error": "VALIDATION_ERROR", "message": "name: 名称必填" }
```

- 错误码：`VALIDATION_ERROR / UNAUTHORIZED / FORBIDDEN / NOT_FOUND / CONFLICT / INTERNAL_ERROR`。
- 错误处理集中在 `app.ts` 的全局 handler：`AppError` 带 statusCode + code；Zod 错误统一 400（`field: message` 拼接）；未知错误 500 且不泄露堆栈。
- 业务代码抛 `notFound()` / `conflict()` / `unauthorized()` / `validation()` 或自定义 `AppError`，不手写 `reply.status(...).send(...)`。

### 5.3 校验

- 每个入口（body / query / params）都用 Zod `parse()`，禁止 `any`。
- Query 用 `z.coerce` + 显式默认值和上限：`page` ≥ 1，`pageSize` 1–100，默认 20。
- 字符串 `trim()` + 长度上限；枚举用 `z.enum`；下拉“全部”传空串时归一化为 `undefined`。
- 外部接口在边界做 snake_case ↔ camelCase 映射，内部统一 camelCase。

### 5.4 鉴权

- 除 `/api/health` 外，所有 API 路由都注册在带 `preHandler: authenticate` 的 Fastify scope 内；新路由放进该 scope 即自动受保护。
- `API_TOKEN` 配置后要求 `Authorization: Bearer <token>`；未配置时本地开发放行，对外暴露前必须配置，多人环境再接 SSO/OIDC。
- 越权访问按 404 返回，不暴露“存在但无权看”。
- 密钥只进服务端；Agent 的密码/token 不回显、不写日志。

### 5.5 长任务

- 创建运行立即返回 `201 + run`，后台执行，前端轮询 `GET /api/runs/:id`。
- 状态语义：参数错 400、重复/冲突 409、超配额 429、未授权 401。
- 外部集成接口要有超时、请求体大小上限；无配置时返回 503 而不是 500。

## 6. 分页规范

- 所有会持续增长的列表走后端分页；条数有上限的小列表可前端切片。
- 分页信息放在 `data` 内：`{ items, total, page, pageSize }`。
- `pageSize` 上限 100，默认 20；`count` 与 `select` 并发执行，排序字段必须有索引。
- 过滤条件 schema 抽出来，列表与导出共用。
- 前端用 AntD Table 的受控 `pagination`，翻页/筛选重新请求，不缓存整份列表。
- 查询条件区分 `query`（输入中）和 `applied`（已生效）；文本搜索只在点查询/回车时用 `applied` 请求。当前只有下拉筛选，可直接触发。
- 轮询刷新保留旧数据，不闪 loading；只在页面可见时请求（TanStack Query 默认后台暂停，关闭该默认值需显式说明）。

## 7. 性能与写入

### 7.1 查询

- 索引跟着查询走：高频过滤 + 排序建联合索引，如 `(status, created_at)`；业务唯一键加唯一约束。
- 禁止 N+1：关联数据用 `in` 批量查，再在内存 `Map` 拼装。
- 独立查询 `Promise.all` 并发；批量写放事务，事务内复用 `trx`。
- 不拼接 SQL：使用 Kysely 查询构建器或带参数的 `sql` 模板；`sql.raw` 仅用于迁移 SQL 文件。

### 7.2 写入模式

- **禁止对大字段“每条追加、整份重写”**（O(n²)）。
- 日志/大字段用攒批写入器：满 20 条或 5 秒 flush，flush 串行，结束时 `close()` 写剩余；统计值随批次增量更新。
- 运行日志已由 `apps/server/src/log-writer.ts` 的 `RunLogWriter` 实现，新增写日志逻辑复用它，不要直接逐条 `UPDATE`。

### 7.3 异步

- CPU 密集 / 阻塞操作放 worker 线程；长任务走队列，明确并发上限与排队位置。
- 运行级并发由 `RUNNER_CONCURRENCY` 控制（默认 5），单个运行内用例并行度由 `EVAL_CASES_CONCURRENCY` 控制（默认 1 即串行）；同一资源的互斥操作仍需串行。
- 数据库连接池在 `packages/db/src/client.ts`（`max: 10`）；扩容时按机器核数调整。

## 8. 前端交互

- 组件只通过 `api.ts` 调接口；服务端状态交给 TanStack Query，不引入 Redux。
- 错误提示统一：`message.error('加载 Agent 失败：' + err.message)`，优先用后端 `message`；通过 `AntdApp.useApp()` 取 `message`，不用静态方法。
- 弹窗/抽屉底部按钮：需要自定义 footer 的第二个场景出现前，先抽 `components/ModalFooter.tsx`，禁止各写各的；取消按钮与右上角关闭同色，额外按钮排在确认按钮左侧。
- 列表页状态：`page / pageSize / total / loading` 显式管理；筛选变化回第 1 页。
- 轮询间隔按变化频率定：运行状态 3–10s，列表 5–30s；不要 1s 级轮询。
- 大列表服务端分页；详情按需加载；导出走专用接口。
- 间距优先 `gap`；中文术语统一；注释写“为什么”，不写“这行在做什么”。

## 9. 代码风格与评审红线

- TypeScript `strict`，ESM；命名：函数/变量 camelCase，类型/类 PascalCase，常量 UPPER_SNAKE，DB 字段 snake_case。
- 日志用 Fastify 内置 pino，带模块前缀和上下文：`app.log.warn({ err, runId }, '[runner] 写日志失败')`。
- 模块顶部用中文块注释写清业务规则与边界。
- **评审红线**：
  - 新路由必须鉴权（`/api/health` 除外）；
  - 请求入口必须 Zod 校验，不得出现 `any`；
  - 不得拼接 SQL；批量写必须用事务；
  - 文件下载/路径拼接必须用 `path.relative()` 校验目录穿越；
  - 密钥、密码、token 不得返回给前端或写入日志；
  - Promptfoo 运行配置只含确定性断言（contains/forbidden/非空），密钥只经子进程环境注入，不写入 YAML/日志；
  - 不手改 `dist/`，不改已应用的迁移文件。

## 10. 数据库变更流程

1. **备份（必做）**：

   ```bash
   docker compose exec db pg_dump -U testagent testagent > backup_$(date +%Y%m%d_%H%M).sql
   ```

2. 新增 `packages/db/migrations/NNN_描述.sql`，不修改已应用的迁移（`_migrations` 记录 checksum）。
3. 执行迁移：`npm run db:migrate`；服务启动时也会在 `AUTO_MIGRATE=true` 下执行，并加 advisory lock。
4. 同步 `packages/db/src/types.ts` 与 `packages/shared` 的类型/schema。
5. 验证关键接口，再发布。
6. 回退：`cat backup_xxx.sql | docker compose exec -T db psql -U testagent testagent`。

- 新增必填列：先可空或给默认值 → 回填 → 再收紧。
- schema / 依赖变更写进当次发布说明。
- 生产环境建议 `AUTO_MIGRATE=false`，迁移单独执行以便观察和回滚。

## 11. 测试

- 框架：Vitest；测试放 `apps/server/test/*.test.ts`，用例名用中文描述行为；`npm test` 会先构建 shared/db。
- 已有覆盖：
  - 分页 schema、Agent 对外映射（密码/token 不回显）；
  - `RunLogWriter` 批写行为（缓冲、20 条阈值、close flush）；
  - 路由契约：鉴权 401、Zod 400、未知路由 404、健康检查 503 包络（`Fastify().inject()` + fake db）；
  - 趋势映射：逐轮分数透传、历史运行回落整体均分、部分运行不把未选用例补成失败点；
  - Promptfoo 运行器状态机（成功/断言失败/非零退出/用户取消/超时/缺二进制）、运行配置生成（fake db + fake promptfoo 子进程，不依赖 PG）；
  - PI 接入：token 单飞 / 401 重登 / 环境安全投影、P8 执行器四态映射与 SKIP 口径、话术 SQL 解析与轮询（命中 / 超时 / 连续失败 / 取消）、评测集与 P8 运行创建契约；
  - P8 交易配置：settings 读写契约、报文 / 模板二选一、变量与测试数据参数代入、缺参数记 ERROR；
  - 全局话术词库：`p8.scriptRules` 读写契约、去空去重、超长校验。
- DB / 集成测试待补，需单独标记，默认 `npm test` 不依赖外部环境。
- 修 bug 先补能复现的测试；性能相关工具（worker、轮询、批写）也要有测试。
- CI（`.github/workflows/ci.yml`）执行：`format:check → lint → typecheck → test → build`。
- 测试放 `apps/server/test/`，fixtures 在 `apps/server/test/fixtures/`（fake promptfoo 子进程、fake run db）。

## 12. 部署编排

- `docker compose up -d` 起 `app` + `db`；DB 用命名卷，重建不丢数据。
- Dockerfile 多阶段：build 阶段装全量依赖并构建，runtime 只装生产依赖 + 拷贝 `dist` / migrations / providers，并以 `node` 用户运行。运行时可另装 Promptfoo（`PROMPTFOO_BIN` 默认 `promptfoo`）。
- 每个服务都有 healthcheck；`app` 通过 `depends_on.condition: service_healthy` 等 DB 就绪。
- 环境变量三处同步：代码默认值（`apps/server/src/env.ts`）+ `.env.example` + compose 映射；必填项不设默认值。
- PI 接入变量：`PI_API_BASE_URL`、`PI_API_USERNAME`、`PI_API_PASSWORD`（或 `PI_API_TOKEN`）、`PI_HTTP_TIMEOUT_MS`（默认 10000）、`PI_P8_TIMEOUT_MS`（默认 90000）、`PI_ENV_CACHE_TTL_MS`（默认 60000）。服务账号必须是专用账号并加入要展示/执行的团队，同时作为 P8 运行的操作人（报告归属与团队作用域），前端不再填写。PI 同渠道重复登录会踢掉旧会话。
- Agent 响应/评测超时：`AGENT_RESPONSE_TIMEOUT_MS`（毫秒，可选）只用于 provider 的单次 Agent 请求，优先级为环境变量 → Agent 配置 `response.timeoutMs` → 180000。Runner 的整体超时按 `ceil(用例数 × repeat / EVAL_CASES_CONCURRENCY) × (Agent 超时 + judge 超时) + EVAL_TIMEOUT_BUFFER_MS` 计算，并受 `EVAL_MAX_TIMEOUT_MS` 上限约束。`RUNNER_CONCURRENCY` 控制同时执行的运行数（默认 5，1–20），P8 与对话评测共用该上限；单个运行内用例并行度由 `EVAL_CASES_CONCURRENCY` 控制（默认 1，1–20，即逐条串行），P8 运行内部仍逐用例串行。
- 密钥只通过 `.env` / 环境变量 / 只读挂载传入，不进镜像、不进 git。
- 日志轮转：`max-size: 5m`、`max-file: 3`；Node 服务设置堆上限；时区统一 `Asia/Shanghai`。
- DB 端口映射为 `0.0.0.0:35101:5432`（当前为对外暴露，如需仅本机访问改回 `127.0.0.1`），不对外暴露的前提是保持本机绑定；容器访问宿主机加 `host.docker.internal:host-gateway`。
- 当前单容器由 Fastify 托管 Vite 产物：`@fastify/compress`（br+gzip，默认排除 `text/event-stream`），`/assets/*` 带 hash 长缓存 immutable，`index.html` no-cache，SPA fallback 仅对 `Accept: text/html` 的导航回退（缺失静态资源返回 404）。若拆 nginx：`index.html` no-cache、带 hash 的资源长缓存。
- nginx → 后端用 keepalive upstream；SSE 关闭 `proxy_buffering` / `proxy_cache`；每个 location 写全 `Host / X-Real-IP / X-Forwarded-For / X-Forwarded-Proto`。
- 改 `.env` 后：`docker compose up -d --force-recreate <service>`。
- 发版顺序：备份 → 构建镜像 → 迁移（或启动时 AUTO_MIGRATE）→ 重启 → 验证 `/api/health`、首页、关键接口；回滚切上一版镜像 tag。

## 13. 与源规范的差异（现状对照）

| 项 | 源规范 | 本项目实现 | 状态 |
|---|---|---|---|
| 前端框架 | Vue 3 + Element Plus | React 19 + Ant Design | 已按本文件适配 |
| ORM | Prisma | Kysely + SQL 迁移（不用 `db push`） | 已适配 |
| 包管理 | pnpm + `--frozen-lockfile` | npm workspaces + `npm ci` | 待决策（切 pnpm 需重生成并提交 lockfile） |
| 错误包络 | `{ success, error, message }` | 已统一为错误码字符串 + message | 已对齐 |
| 后端分层 | routes / service / schemas | routes 只做校验和包络，查询/事务在 service | 已对齐 |
| 参数校验 | 每个入口 Zod | body / query / params 均 Zod | 已对齐 |
| 列表分页 | 增长列表都分页 | runs / cases / baselines 均 `page/pageSize`，上限 100 | 已对齐 |
| 鉴权 | 逐路由 authenticate | 受保护路由统一挂 `preHandler` scope；`API_TOKEN` 可选 | 已对齐；SSO 待接 |
| 测试 | Vitest 分层 | 121 个单测/契约测试；DB 集成测试待补 | 部分完成 |
| lint / format / CI | 建议补齐 | ESLint + Prettier + GitHub Actions | 已补齐 |
| 部署 | 多服务 compose + Dockerfile + healthcheck | 多阶段 Dockerfile + app/db compose + healthcheck | 已对齐（前端由 Fastify 托管） |
| 日志写入 | 攒批写 | `RunLogWriter` 满 20 条 / 5 秒 flush | 已对齐 |
| 轮询 | 可见时轮询 helper | TanStack Query 默认后台暂停；未额外引入 helper | 可接受，按需补 helper |
| PI 接入 | — | 环境列表代理 + P8 Agent + p8-exec + param-query 话术轮询 | 已接入（P8） |

## 14. 后续开发优先级

1. （P0 已完成）真实评测链路：Promptfoo 子进程执行器 + 运行配置生成 + 结果解析与状态落库（`runner.ts` 的 promptfoo 分支、`modules/runs/`、`providers/`、`packages/db/seeds`、迁移 002、路由与页面）。
2. 多实例/跨进程执行：当前仅单实例内存队列（`RUNNER_CONCURRENCY` 控制本进程并发）；多实例部署需换 `pg-boss` 等共享队列，明确并发上限与资源互斥。
3. 登录与权限：接公司 SSO/OIDC，按团队/用户做数据隔离（越权 404）。
4. 用例编辑、基线设置/对比、趋势图表（ECharts）。
5. 补 DB 集成测试与关键路径压测；视组织标准决定是否切 pnpm。

详细任务拆解、估算与验收标准见 [`docs/development-plan.md`](docs/development-plan.md)。

