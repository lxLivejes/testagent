# testagent

Agent 评测平台的新技术栈实现：**Fastify + PostgreSQL + React**。当前是可运行的第一版骨架，用 Demo 执行器打通「页面 → API → 队列 → PG → 日志/结果」链路，Promptfoo 执行器后续替换。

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
    src/modules/       health / agents / runs / cases / baselines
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
docker-compose.yml     app + PostgreSQL 17（宿主 5434 → 容器 5432）
.github/workflows/ci.yml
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
- PostgreSQL：`127.0.0.1:5434`，库/用户/密码均为 `testagent`

首次启动自动执行迁移（`AUTO_MIGRATE=false` 可关闭），也可以手动：

```bash
npm run db:migrate
```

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
POST   /api/runs                 { type, note?, repeat?, agentId? }
GET    /api/runs/:id
POST   /api/runs/:id/cancel
GET    /api/runs/:id/log?tail=2000
GET    /api/runs/:id/result
DELETE /api/runs/:id

GET    /api/agents
POST   /api/agents               { name, config }
GET    /api/agents/:id
PATCH  /api/agents/:id
DELETE /api/agents/:id

GET    /api/cases?page=&pageSize=
GET    /api/baselines?page=&pageSize=
```

列表默认每页 20，上限 100。设置 `API_TOKEN` 后，除 `/api/health` 外的接口要求 `Authorization: Bearer <token>`；未配置时本地开发放行。

## 设计说明

- **元数据、日志、结果都在 PG**：`agents / runs / cases / baselines / run_results / run_configs / run_logs`。单次结果只有几百 KB，暂不拆对象存储。
- **Agent 密钥**：密码/token 存在 `agents.config`，列表接口只返回 `hasPassword / hasToken`；编辑时留空表示沿用。
- **队列**：当前是单进程内存队列 + Demo 执行器，同一时间只跑一个；服务重启会把未完成的运行标为 `interrupted`。
- **日志批写**：`RunLogWriter` 满 20 条或 5 秒 flush，flush 串行，结束时 `close()` 写剩余，避免大字段 O(n²) 重写。
- **鉴权**：除健康检查外的 API 注册在带 `preHandler` 鉴权的 scope 内，新路由自动受保护。
- **迁移**：按文件名排序执行，`_migrations` 记录 checksum，应用时加 PostgreSQL advisory lock，多实例同时启动也安全。
- **Demo 执行器**：`RUN_TYPES` 里只有 `demo`，会写占位结果并完成运行，用于验证链路，不代表真实评测。
- **测试**：Vitest 覆盖分页 schema、日志批写、Agent 密钥不回显，以及鉴权/校验/404/健康检查包络。

## 下一步

1. 接入 Promptfoo 执行器（子进程 + 结果解析），替换 `apps/server/src/runner.ts` 的 Demo 分支。
2. 多实例/并行执行：把内存队列换成 `pg-boss`（仍只依赖 PG）。
3. 用例编辑、基线设置/对比、运行趋势与图表（ECharts）。
4. 登录与权限：接公司 SSO/OIDC。
5. 补 DB 集成测试与压测；视组织标准决定是否切换 pnpm。
