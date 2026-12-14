# 需求文档生成评测用例 · 评估记录

> 日期：2026-12-12
> 范围：testagent 当前 Promptfoo 使用情况；「输入需求文档 → 生成多个评测用例」并与 TestAgent-PI 对话式打通的可行性评估。
> 性质：只读评估记录，未改代码。文中的行号基于当时代码，后续可能漂移。

## 0. 结论速览

1. **Promptfoo 没有"用全"，但当前用法是对的**：把它当"确定性断言执行器 + 自定义 provider 壳"在用，只用了 eval 循环、provider 扩展、javascript 断言、repeat/concurrency/JSON 输出。业务语义（权重、pass^k、flaky、四态、基线、趋势、人工判定）都留在 testagent 自己的 `analysis.ts` / UI 里。
2. **「需求文档 → 用例」可行，但难点不在 Promptfoo**，而在：用例结构化契约、目标 Agent 的真实工具清单、人工确认。Promptfoo 的 `generate dataset` 面向 prompt 变体生成输入，输出它自己的断言结构，落不到 `cases.record`，不适合当主生成器。
3. **落点建议**：TestAgent-PI 已有合适的基础设施（输入框 `ToolModeSwitch`、mode 管道、文件上传/docx、SSE、用例库、审核 UI），"评测Agent"最自然是 `ToolModeSwitch` 的第三种模式。
4. **两平台目前只有 testagent → PI 单向调用**（PI 客户端）；PI → testagent 没有客户端，需要新增。
5. **关键歧义**：TestAgent-PI 的 `src/eval/` 评测的是 **PI 自己的 Agent 行为**（工具轨迹、final state、回放）；testagent 评测的是 **业务 Agent 的最终回复**（话术/答案）。新功能必须先定清楚生成的用例给谁跑。

---

## 1. Promptfoo 使用盘点

### 1.1 当前实际用到

| 能力 | 说明 | 关键位置 |
|---|---|---|
| `promptfoo eval -c` | 子进程执行，YAML 由 DB 用例生成 | `apps/server/src/runner.ts` |
| 自定义 provider（`file://providers/*.js`） | 对话 SSE / AG-UI，Promptfoo 的关键扩展点 | `apps/server/src/modules/runs/config.ts`、`providers/` |
| `prompts: ["{{query}}"]` | 单模板，query 即用例输入 | `config.ts` 的 `renderYaml()` |
| `tests` 的 vars / metadata / assert | id/suite/tags/severity 进 metadata | `config.ts` |
| javascript 断言 | tool / facts / boundary / reference 四个 metric | `config.ts` |
| `--repeat` / `--max-concurrency` / `--output` / `--no-progress-bar` | 重复、并发、JSON 结果 | `runner.ts` |
| 退出码语义（0 / 100） | 用例失败不当作引擎崩溃 | `runner.ts` |
| 结果 JSON 自行解析 | 汇总、维度、pass^k、flaky 等 | `modules/runs/analysis.ts` |
| 自定义 LLM judge | 带 `expected_script` / `strategy` / dimensions | `providers/judge.js` |

### 1.2 没有用到（且短期不建议硬上）

- 内置断言（`contains` / `equals` / `regex` / `latency` / `cost` 等）——现有 JS 断言同时产出 metric/reason，分析要用。
- 模型评分断言（`llm-rubric` / `g-eval` / `factuality` / `similar` / `classifier`）——已有 `providers/judge.js`，带领域上下文和展示字段，换内置会丢信息。
- 多 prompt 对比、`defaultTest` / `assert-set`、scenarios、dynamic tests。
- `generate dataset` / `generate tests`、`redteam`、`view` / HTML/CSV/share、cache/resume/import/export。

### 1.3 建议

- **固定 Promptfoo 版本**：`Dockerfile:38` 当前是 `promptfoo@latest`，结果 JSON 结构一变，`analysis.ts` 的解析就可能崩。建议 pin 到与开发环境一致的版本。
- `defaultTest` 可减少每条 test 重复的 boundary 断言，降低 YAML 体积（低优先）。
- 后续若要做"对抗用例生成"，Promptfoo 的 `redteam` 可作为补充来源，映射到 `forbidden` / `expected_behavior=abstain`；它不是"需求文档→业务用例"的主生成器。

---

## 2. 需求文档 → 用例：真正的难点

### 2.1 用例契约不统一

- 对话用例目前是自由 JSON，校验写在 `apps/server/src/modules/cases/service.ts` 的 `normalizeCaseRecord()` 里。
- `packages/shared` 只有 `P8CaseRecordSchema`，没有对话用例的 Zod schema。
- 生成器、前端表单、服务端校验会变成三份规则，必然漂移。
- **建议**：把 `ChatCaseRecordSchema` 抽到 `packages/shared`，三处共用。

### 2.2 每条用例必须"可判定"

`analysis.ts` 的权重是 facts 25 / reference 25 / boundary 10 / tool 5，缺失维度会按剩余权重重归一化。生成器至少要保证每条用例有：

- `expected_facts`、`forbidden`、`expected_script_contains`、`expected_behavior` 之一；
- 有 `expected_script` 才会走 judge 的 reference 维度。

### 2.3 工具清单是最大缺口

- `expected_tool` 必须是目标 Agent 的真实工具名。
- testagent 前端是硬编码的 `TOOL_OPTIONS`（`recommend_collection_script`），后端不存工具目录。
- 没有工具清单就会生成错误断言，产生假失败。
- **需要定**：用户随需求文档提供工具列表 / 从 PI 拉取 / 给 Agent 配置新增"能力清单"字段。

### 2.4 必须人工确认

- 生成质量不稳定。
- TestAgent-PI 已有 `CaseChangesPanel` 的"AI 只生成建议，验证通过才落库"模式，可直接复用为"草稿 → 预览 → 勾选 → 写入"。

### 2.5 敏感信息与文档解析

- 需求文档可能含业务数据。
- TestAgent-PI 的 `src/eval/drafts.ts` 已有 `maskSensitive()`（手机号/身份证/卡号/邮箱），新链路要复用。
- 文档内容不要写日志。
- 上传走 `POST /api/chat/upload`（50MB multipart）；`.docx` 已有 pandoc 读取。

### 2.6 LLM 归属

- testagent 有 `JUDGE_API_BASE_URL` / `JUDGE_API_KEY` / `JUDGE_MODEL`。
- TestAgent-PI 有自己的 `LlmModel`（含故障转移）。
- **建议**：生成用 TestAgent-PI 的模型（对话里已有模型选择），testagent 只负责校验/落库；不要两边各配一套。

---

## 3. 落点与架构建议

### 3.1 TestAgent-PI 侧（入口）

首选：在 `ToolModeSwitch` 增加第三种模式 `eval`，label「评测Agent」。

现有 mode 管道已经完整，扩展成本低：

- 前端 `frontend/src/components/ToolModeSwitch.vue:31-34` 的 `MODES`。
- 两处输入框操作栏 `frontend/src/views/ChatView.vue:63` 和 `:439`（同一个组件，自动生效；但欢迎页和底部是两份重复结构，建议顺手抽公共 composer）。
- 后端 `src/server/modules/chat/chat.schemas.ts:7` 的 `TOOL_MODES`。
- `src/server/modules/prompt/prompt.service.ts` 的 `mode:eval` 专有提示词。
- `src/server/modules/chat/chat.service.ts:816-854` 的 `toolModeParams` 增加 `eval` 分支，注册评测用例工具。
- `src/agent-core/` 新增 `evalcase-tools.ts`，在 `runner.ts:381-396` 注册。

注意联动：

- `schedule.service.ts` 的 mode 枚举。
- `src/eval/case.ts:27` 的 mode 枚举（web/api）。
- 命名建议叫「评测用例生成 / eval-case」，避免和现有 `/api/agent-eval`（Agent 自身回归评测）混淆。

备选：

- 独立 `EvalAgentSelect`（如果评测Agent 与 web/api 要能同时选）。
- Skill `/评测`（轻量，但不能在输入框下方常驻）。

### 3.2 testagent 侧（契约与落库）

新增反向接口（目前没有）：

```text
POST /api/case-drafts/generate   # 需求文本 + kind + count + 覆盖维度 + 可选 toolCatalog/existingCases
                                 # 返回 Zod 校验过的草稿，不落库
POST /api/cases/batch            # 事务批量 upsert；PK (suite,id) 已支持
                                 # 静态路由必须注册在 /api/cases/:suite/:id 之前
POST /api/runs                   # 已有，确认写入后可一键发起评测
```

要点：

- **鉴权**：`API_TOKEN` Bearer；由 TestAgent-PI 服务端调用，不要把 token 暴露到浏览器。
- **审计**：testagent 目前没有用户模型，跨平台写入无法归属到人。可加 `X-Operator` 头记录操作人（TestAgent-PI 有 JWT 用户），正式的用户/团队隔离等 P3 SSO。
- **幂等**：批量 upsert + 客户端确定性 case id / requestId，避免重试重复写入。
- **bodyLimit**：Fastify 默认 1 MiB；建议由 PI 解析文档后传文本，或路由级提高上限 + Zod 长度上限。
- **新建评测集**：`POST /api/case-sets` 返回 UUID，PI 侧要保存这个 id 以便回链和后续发起运行。

### 3.3 推荐数据流

```text
TestAgent-PI ChatView（评测Agent 模式）
  → 上传/粘贴需求文档，LLM 生成草稿（用 PI 的模型）
  → 前端预览/编辑/勾选（复用 CaseChangesPanel 的审核模式）
  → PI 服务端 POST testagent /api/cases/batch（Bearer + X-Operator）
  → 可选 POST /api/runs 发起评测，返回运行链接

testagent：schema 校验、去重、事务落库、运行、结果
TestAgent-PI：文档上传、对话澄清、草稿预览、确认、跳转
```

为什么不把生成完全放 testagent：

- 对话式交互、文件上传、模型选择、用例库和审核 UI 都在 PI。
- PI 已有 testcase / report 入库链路。

为什么不把落库放 PI：

- testagent 的 `cases.record` 是评测执行的事实来源，必须由 testagent 校验/落库。
- 否则两套 schema 必然漂移。

---

## 4. 风险清单

1. **语义混淆**：PI 的 `src/eval` 评测自己的 Agent（工具轨迹/final state）；testagent 评测业务 Agent 的最终回复。先定目标。
2. **工具清单缺失** → 错误工具断言 → 假失败（最高风险）。
3. **`expected_script` 质量** → judge 偏置；可要求人工确认，或第一版只生成 facts/forbidden/contains。
4. **重复用例/重复写入**：批量接口必须幂等。
5. **敏感需求文档**：脱敏、不落日志、控制大小。
6. **跨平台鉴权/审计**：`API_TOKEN` 是共享服务 token；PI 的 `/api/executions` 等集成路由目前应用层没挂鉴权，新接口别照抄。
7. **Promptfoo `@latest`** 版本漂移，建议先 pin。
8. **P8 用例结构不同**（custId / testData / 全局交易配置），第一版建议只做对话用例。
9. PI 的 `chatFilesIndex` 是进程内 Map，重启后会丢；评测场景以"本轮上传"或落库元数据为准。

---

## 5. 落地顺序与粗估

| 阶段 | 内容 | 估时 |
|---|---|---|
| P0 spike | 不接 UI：一段需求文档 + LLM 生成 10 条 → 用 `normalizeCaseRecord` 校验 → 人工看质量，验证"文档是否够生成可用断言" | 1–2 天 |
| P1 | shared 抽 `ChatCaseRecordSchema`；testagent 增加 draft generate + batch upsert + 测试 | 3–5 天 |
| P2 | TestAgent-PI 增加 eval 模式 + 工具 + 预览确认 + 调用 testagent；两处输入框同步/抽 composer | 5–8 天 |
| P3 | 工具目录、去重、自动发起运行、P8、redteam 补充 | 按需 |

MVP 约 2–3 周（1 人）。

---

## 6. 待确认决策

1. "评测Agent"是**生成用例的 Agent**，还是**把当前对话的 Agent 交给 testagent 评测**？（当前理解：前者）
2. 生成的用例给谁跑：**testagent 的业务 Agent 评测**，还是 **TestAgent-PI 自身的 `src/eval`**？
3. 第一版只做对话用例，还是 P8 也要？
4. 生成用哪套模型：TestAgent-PI 的 `LlmModel`，还是 testagent 的 `JUDGE_*`？
5. 是否必须人工确认后才写入（建议必须）？
6. 目标 Agent 的工具清单从哪里来？

确认后建议先做 P0 spike，用真实需求文档验证生成质量，再决定是否进入 P1/P2。

---

## 附：关键文件索引

### testagent

- `apps/server/src/runner.ts` — Promptfoo 子进程执行、退出码/超时/取消、结果落库。
- `apps/server/src/modules/runs/config.ts` — DB 用例 → Promptfoo YAML、断言生成。
- `apps/server/src/modules/runs/analysis.ts` — 维度权重、pass^k、flaky、汇总。
- `providers/judge.js` — 自定义 LLM judge。
- `apps/server/src/modules/cases/service.ts` — `normalizeCaseRecord()` / `normalizeP8CaseRecord()`。
- `packages/shared/src/index.ts` — 目前只有 `P8CaseRecordSchema`。
- `packages/db/migrations/001_init.sql` — `cases` 主键 `(suite, id)`。
- `Dockerfile:38` — `promptfoo@latest`。
- `apps/server/src/app.ts` — 鉴权 scope、全局错误处理、静态托管（无 CORS / multipart）。

### TestAgent-PI

- `frontend/src/components/ToolModeSwitch.vue` — 输入框模式按钮（web/api）。
- `frontend/src/views/ChatView.vue:63`、`:439` — 两处输入框操作栏。
- `src/server/modules/chat/chat.schemas.ts:7` — `TOOL_MODES`。
- `src/server/modules/chat/chat.service.ts:816-854` — `toolModeParams` 注册各模式工具。
- `src/server/modules/prompt/prompt.service.ts` — `mode:web` / `mode:api` 专有提示词。
- `src/agent-core/runner.ts:381-396` — Agent 工具组装。
- `src/eval/` — Agent 自身回归评测（YAML 用例、回放、judge、基线、报告）。
- `src/server/modules/testcase/` — 用例库 CRUD。
- `src/server/modules/report/report.service.ts:836` — 报告入库生成案例集/用例。
- `src/server/modules/integration/integration.routes.ts` — 对外集成接口（当前应用层未挂鉴权）。
- `frontend/src/components/CaseChangesPanel.vue` — AI 建议 → 审核 → 落库的交互范式。
