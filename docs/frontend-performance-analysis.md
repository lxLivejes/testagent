# 前端加载性能分析

> 分析日期：2026-12-11
> 范围：Web 构建产物、静态托管/缓存策略、首屏加载路径、运行时轮询
> 状态：三步优化已落地（服务端压缩/缓存、前端拆包按需、查询与轮询优化）；清单与实测结果见文末。

## 1. 结论

首屏慢的主因在**构建/托管层**，不在业务接口：

1. `/cases` 首屏要下载**一个 2.5MB 的单 JS 文件**，且线上实测**没有 gzip/br 压缩**；
2. 这个文件里约 **45% 是 ECharts 全量**，而 ECharts 只有 `/trends` 页用，首屏根本不需要；
3. 带 hash 的资源返回 `Cache-Control: public, max-age=0`，二次访问仍要回源校验。

## 2. 实测数据

测量对象：本机运行实例 `http://127.0.0.1:35100`（`testagent-app` 容器）+ `apps/web/dist` 构建产物。

| 指标 | 实测 |
|---|---|
| JS 产物 | 1 个 `index-*.js`：**2,501,406 B**（单 chunk，已压缩混淆） |
| gzip 后 | **780 KB**（约 3.2:1） |
| 线上响应头 | 无 `content-encoding`；`cache-control: public, max-age=0` |
| ECharts 全量 | `echarts.min.js` 1.1MB / **360KB gzip** ≈ 总包 46% |
| CSS | 8KB（gzip 2.2KB），不是瓶颈 |
| API | `/api/cases` 7.7KB、`/api/runs` 12.3KB，本身很小 |

实测响应头（`Accept-Encoding: gzip, br` 请求下仍然如此）：

```http
HTTP/1.1 200 OK
cache-control: public, max-age=0
content-type: application/javascript; charset=utf-8
content-length: 2501406
```

在 10Mbps 链路上，首屏白屏约 2s 传输 + 0.5~1s 解析执行；内网下感知不明显，外网/慢网明显。

## 3. 问题清单（按收益排序）

### P0-1 静态资源未压缩

- `apps/server/src/app.ts:99` 只注册了 `@fastify/static`；`apps/server/package.json` 没有 `@fastify/compress`。
- `docker-compose.yml` 直接暴露 Fastify，前面没有 nginx。
- 影响：2.5MB 全量传输。加压缩后约 780KB gzip / ~650KB brotli；轮询的 API JSON 也一并受益。
- 建议：`@fastify/compress`（br+gzip），或构建时预压缩 + `@fastify/static` 的 `preCompressed`（v8 已支持）。
- 服务端目前没有 SSE 端点，压缩无兼容风险；后续若加 SSE 需排除 `text/event-stream`。

### P0-2 单 chunk + ECharts 全量 + 无路由懒加载

- `apps/web/src/App.tsx:12-16` 静态引入全部页面，路由在 `App.tsx:67-75`。
- `apps/web/src/pages/TrendsPage.tsx:4` 的 `import * as echarts from 'echarts'` 直接进主 chunk。
- `/trends` 不在左侧菜单，入口在 `apps/web/src/pages/CasesPage.tsx:804`；首屏 `/cases` 完全不需要 ECharts。
- 影响：首屏多下 1.1MB（360KB gzip）；单文件意味着任何改动都会让整份缓存失效。
- 建议：
  - `React.lazy` 拆页面（至少 TrendsPage）；
  - ECharts 改 `echarts/core` 按需：实际只用了 line、heatmap + grid/tooltip/legend/visualMap + CanvasRenderer，预计图表部分 1.1MB → ~0.4MB（gzip ~130KB）；
  - `apps/web/vite.config.ts` 加 `manualChunks`（react / antd / echarts vendor 分包）。

### P1 缓存策略

- 带 hash 的静态资源应长缓存，但现在是 `max-age=0`（`@fastify/send` 默认值）。
- 建议 `@fastify/static` 的 `setHeaders`：
  - `/assets/*` → `public, max-age=31536000, immutable`
  - `index.html` 用 `sendFile` 单独设 `no-cache`
- `CLAUDE.md:228` 已写了「index.html no-cache、带 hash 资源长缓存」的原则，但 Fastify 直出这边没落实。
- 顺带隐患：SPA fallback（`apps/server/src/app.ts:102-107`）对不存在的 `/assets/*.js` 也返回 200 的 index.html（实测旧 hash 返回 465B HTML）。部署窗口内旧页面引用旧资源会得到 MIME 错误，应仅在 `Accept` 含 `text/html` 时回退，否则 404。

### P2 运行时/交互

- `apps/web/src/main.tsx:14` 全局 `staleTime` 默认 0，每次进入页面都重新请求；`meta / agents / case-tags / p8 配置` 这类低频数据可设 30–60s。
- `apps/web/src/pages/RunsPage.tsx:377/383` 列表和详情固定 5s 轮询，不管有没有运行中任务、所选运行是否已结束。建议改成 function 形式，只在存在 queued/running 时轮询。
- `apps/web/index.html` 只有一个空 div，JS 到达前是白屏；可加一段内联 skeleton 提升体感。

### P3 开发态（不影响生产）

- 首次 `npm run dev` 要预构建 antd/echarts/整包 `@ant-design/icons`（barrel 导入），冷启动偏慢。
- 生产构建已正确 tree-shake 图标（只用了 6 个）。

## 4. 预期收益（粗估）

| 措施 | 首屏冷加载 |
|---|---|
| 现状（优化前） | 单 JS 2.5MB，无压缩 |
| + 压缩 | ~780KB gzip / ~650KB brotli |
| + 路由懒加载 & ECharts 按需 | 初始 ~405KB gzip；`/trends` 再按需 ~193KB |
| + immutable 缓存 | 二次访问资源 0 字节、仅 index 一次 304 |

落地后构建实测（gzip）：antd 353KB、react 14KB、入口与公共块约 30KB、页面 chunk 1–9KB；
ECharts 经 `echarts/core` 按需注册后随 `/trends` 懒加载为 193KB（原全量约 360KB）。

宽带下首屏约 2–4s → **1s 内**，二次访问接近瞬时。

## 5. 后续落地清单

按收益/风险排序，三步可独立验收：

- [x] **1. 服务端压缩与缓存**
  - `@fastify/compress`（br + gzip；默认 compressibleTypes 已排除 `text/event-stream`）
  - 两个 `@fastify/static` 实例：根实例 `index.html` 等 no-cache；`/assets/*` 单独挂前缀，`max-age=1y, immutable`
  - SPA fallback 仅对 `Accept: text/html` 的导航回退；缺失静态资源（`Accept: */*`）返回 404
  - 涉及：`apps/server/src/app.ts`、`apps/server/package.json`、`package-lock.json`
  - 契约测试：`apps/server/test/static-hosting.test.ts`
- [x] **2. 前端拆包与按需引入**
  - 全部页面 `React.lazy` + `Suspense`（`apps/web/src/App.tsx`）
  - ECharts 改 `echarts/core` 按需注册（line / heatmap / grid / tooltip / legend / visualMap / CanvasRenderer）
  - `vite.config.ts` 配置 `manualChunks`：react / antd 独立 vendor 块
- [x] **3. 交互与请求优化**
  - `staleTime: 60s`：meta / agents / case-tags / p8 交易配置 / judge 与话术配置
  - RunsPage 列表与详情轮询条件化（仅存在 queued/running 时 5s，否则停止）
  - 可选的首屏 skeleton 未做
- [x] **4. 复测**
  - `npm test` 覆盖缓存头、压缩、SPA fallback 行为；`npm run build` 确认拆包体积
  - 容器部署后建议再执行一次 `curl -H 'Accept-Encoding: br,gzip' -I /assets/<hash>.js`，确认线上响应头

## 6. 备注

- 本次已按清单完成三步优化，并新增 `static-hosting.test.ts` 锁定缓存/压缩/fallback 契约。
- `setHeaders` 会被 `@fastify/static` 内部的 `reply.headers()` 覆盖，因此 assets 长缓存通过独立前缀实例的 `maxAge`/`immutable` 实现，根实例关闭 `cacheControl` 后由 `setHeaders` 写 no-cache。
- 尚未重建镜像；部署时按 `docker compose up -d --build` 生效，并复测线上响应头。
- 如果后续在 Fastify 前加 nginx，压缩/缓存可下放到 nginx，本清单第 1 步可相应简化。
