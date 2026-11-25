# RedWhisk Agent 指令

> 本文件是项目唯一的 AI 指令事实源，不另立规则。
> 工程细节规范在 `docs/`，本文只负责：定向（读哪些 docs）、门禁（完成判定）、项目特有强约束。
> 外部 skill / workflow / 模板的默认行为，不得覆盖本文。

## 1. 项目概览

- 形态：Tauri 2 单仓库桌面应用（非 monorepo，非 SaaS）。
- 前端：React 19 + TypeScript + Vite + Vitest + ESLint + Prettier + Tailwind CSS 4。
- 桌面核心：Rust 2021 + `rusqlite` + `portable-pty`，经 Tauri command / event 与前端通信，不引入 HTTP REST / GraphQL。
- 数据：SQLite 是业务状态唯一事实源，前端不直接读写。
- 包管理：`pnpm`（若不在 PATH，先加载 node 版本管理器，如 `nvm use` / `fnm use`）。

## Agent skills

### Issue tracker

开发技能（`to-tickets` / `triage` / `to-spec` / `qa` / `wayfinder`）使用的 ticket 以本地 markdown 形式记录在仓库 `.scratch/` 下，不使用 GitHub。详见 `docs/agents/issue-tracker.md`。linked worktree 按该文档「Worktree」节去主仓读同一相对路径，不要全盘搜索。

> 此处的「ticket」与产品业务 Issue（`src/features/issues`，存 SQLite、由应用 UI 管理）是两个无关概念，禁止混用；详见 `docs/agents/issue-tracker.md` 顶部的「范围声明」。

### Triage labels

使用默认五类 triage 标签。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用单上下文布局：根目录 `CONTEXT.md` 与 `docs/adr/`。详见 `docs/agents/domain.md`。

## 2. 常用命令

| 场景 | 命令 |
| --- | --- |
| 格式化 | `pnpm format` |
| Lint | `pnpm lint` |
| 类型检查 | `pnpm typecheck` |
| 前端测试 | `pnpm test`（行为改动跑全量单测；vitest 过滤只用于定位失败，不能当作通过） |
| 真实浏览器测量 | `pnpm test:browser`（需要本机 Chrome；默认 `pnpm test` 不包含） |
| 构建 | `pnpm build` |
| Rust 编译检查 | `bash scripts/check-rust-compile.sh` |
| Rust 测试 | `cd src-tauri && cargo test` |
| 复查工作区 | `git status --short` |

> 每次执行 `pnpm format` / lint / typecheck / test 后，必须复查 `git status --short`，确认是否带出额外文件。

## 3. 目录地图（细节见 `docs/architecture-design/agent-development-rules.md`）

```
src/
  app/                                          应用入口、Activity 路由、Workbench shell
  features/{project,issues,agents,settings,changes,code,terminals,app-update}/  按 surface 组织的业务模块
  shared/{commands,i18n,styles,layout,paths,tauri-event,workspace,audio}/  跨 feature 复用：command client、i18n、token、渲染件
  components/ui/                                基础 UI primitive（shadcn）
  lib/                                          与领域无关的纯工具
src-tauri/src/
  features/{project,issue,agent_session,project_terminal,settings,app_update}/  feature-first 业务模块（service/commands/子模块）
  {agent,agent_skill,git,db,types,logging,commands}/  跨 feature 横切：provider、skill、git 工具、DB、DTO、日志、残留 shell 命令
src-tauri/migrations/                           SQLite migrations（业务状态事实源）
```

> 不得把领域逻辑塞进泛化 `utils`。
>
> `scripts/`：仓库级脚本（构建、发版、`check-rust-compile.sh` 正式构建口径编译检查、`check-rustfmt.sh` 本次改动的 Rust 格式检查、`check-rust-file-size.sh` / `check-frontend-file-size.sh` 单文件大小门禁等）。

## 4. 按任务类型读 docs

执行任务前先读 `docs/README.md` 和本文件；再按任务叠加阅读：

- 改动 TypeScript / TSX / JavaScript：读取 `docs/standards/engineering-spec.md`、`docs/standards/coding-style.md`、`docs/architecture-design/frontend-large-component-splitting-rules.md`。
- 改动 Rust（`src-tauri/src/**/*.rs`）：读取 `docs/architecture-design/backend-large-file-splitting-rules.md`、`docs/architecture-design/agent-development-rules.md`「后端 Rust 文件复杂度」章节。
- 改动子进程环境注入（交互式 `PATH` 解析、终端 / Agent spawn、git 子进程）：读取 `docs/architecture-design/agent-development-rules.md`「Agent Profile 与 Settings 规则」中的「交互式 PATH 三条不变量」。
- 改动 UI、页面或组件：在前端代码规范外，额外读取 `docs/architecture-design/design-guide.md`、`docs/architecture-design/frontend-large-component-splitting-rules.md`。涉及 Settings 时，额外读取 `docs/architecture-design/settings-page-layout.md`。
- 涉及 Tauri 边界、状态机或 Codex session：读取 `docs/architecture-design/agent-development-rules.md`。
- 诊断 Agent 会话行为（权限卡、模型或权限与预期不符、重建后续不上）：读取 `docs/architecture-design/agent-session-diagnostics.md`。
- 诊断 Session 输入框在 Agent 运行中发送后长时间不进入执行：先读 `CONTEXT.md` 的「Turn 插入」与「排队追问」，再看 composer 的排队与 Codex `turn/steer`。
- 诊断完成写回（合并到 base 没关远端、详情有待写回）：先读 `CONTEXT.md` 的「Issue 完成写回」，再看 `src-tauri/src/features/issue/completion/writeback_store.rs` 的 `after_local_completion`。
- 创建 Git 提交：读取 `docs/standards/git-workflow.md`。
- 发布或打包：读取 `docs/standards/release-workflow.md`。
- 涉及后端命令、git 操作或轮询性能：额外读取 `docs/standards/performance.md`。
- 任务类型不明确：先读 `docs/README.md`，再按相关性选择。

## 5. 质量门禁（任务完成判定，缺一不可）

前端改动跑 `bash scripts/check-frontend-gates.sh`。依赖、Vite/Tauri 构建配置、静态资源路径或打包代码变更加 `--with-build`。涉及 `*.browser.test.tsx` 的真实浏览器测量加 `--with-browser`；CI 的 PR 检查会单独跑 `pnpm test:browser`。已提交后复查文件大小加 `--from <ref>`。顺序、豁免和「vitest 过滤不算通过」以脚本 `--help` 为准。过滤名没命中任何用例时，vitest 和 `cargo test` 都退出 0，那不是红。

`src/features/issues/issues-activity.test.tsx` 里导航之后的同步 `getByRole`，在过滤运行下会因同文件时序失败。这种失败先用无 `-t` 的 `pnpm test` 复核，复核不过才算红。细则见 `docs/testing/strategy.md`。

`pnpm lint` 同时检查跨 feature import：新增的 `src/features/<A>` → `src/features/<B>` 依赖会失败，存量依赖由 `scripts/frontend-feature-boundary-allowlist.txt` 作为棘轮管理。

改了 `src-tauri` 后按顺序跑下面的脚本。已提交的 diff 加 `--from <ref>`。细项以各脚本 `--help` 为准。`cargo test` 不能代替 `check-rust-compile.sh`。

- `bash scripts/check-rustfmt.sh`（只检查本次改动的 `src-tauri/**/*.rs` 是否已 `rustfmt --edition 2021`。文件大小门禁只在临时副本上格式化来数行，不代替这条。提交后复查用 `--from <ref>`）
- `bash scripts/check-rust-file-size.sh`（按 `rustfmt --edition 2021` 之后的行数，不按挤行前的原文）
- `bash scripts/check-rust-compile.sh`（正式构建、lib 测试与 `src-tauri/tests/**` 全目标编译口径）
- `bash scripts/check-rust-user-strings.sh`
- `bash scripts/check-rust-command-failure-tests.sh`
- `bash scripts/check-rust-event-emit.sh`
- `bash scripts/check-rust-command-reasons.sh`
- `bash scripts/check-rust-reason-locales.sh`
- `bash scripts/check-rust-command-dto.sh`

改了交互式 `PATH` 或子进程环境注入（`src-tauri/src/agent/command_detector.rs`、`src-tauri/src/agent/pty_session_manager.rs`、`src-tauri/src/git/command.rs`、`src-tauri/src/agent/*/transport.rs`）后，再跑 `cd src-tauri && cargo test --lib agent::command_detector`。规则见 `docs/architecture-design/agent-development-rules.md`「交互式 PATH 三条不变量」。

格式化单个 Rust 文件时用 `rustfmt --edition 2021 --config skip_children=true <该文件的绝对路径>`。这样格式化 `mod.rs` 不会改写子模块。`cargo fmt` 带不带路径都会格式化整个 crate；提交前 `git diff --stat` 里若出现本次任务之外的 Rust 文件，先还原这些文件再继续。细则见 `docs/standards/coding-style.md`「格式与提交前检查」。

依赖与安装前提（跑门禁前必须满足）：

- 工作区 `node_modules` 必须与 `pnpm-lock.yaml` 一致。改动 `package.json` / `pnpm-lock.yaml` 后，或拉取/切换到含依赖变更的提交后，先执行 `pnpm install`，再跑 typecheck / test / build。
- 优先用 `pnpm add <pkg>` / `pnpm remove <pkg>` 改依赖（会同步 lockfile 并安装）；禁止只改 `package.json` 却不安装、不更新 lockfile。
- `vi.mock("某包")` 只替测试运行时，**不能**替代真实依赖安装；缺包时 `pnpm typecheck` / `pnpm build` 仍会报 `Cannot find module`。
- 若 typecheck 报 `Cannot find module 'X'` 且 `X` 已在 `package.json` 声明：先 `pnpm install` 再重跑，不要把它当成源码逻辑 bug 去改 import 或加 `@ts-ignore`。
- Rust 定向测试使用 `bash scripts/run-cargo-filter.sh --lib <filter>` 或 `bash scripts/run-cargo-filter.sh --test <target> [filter]`；过滤零命中必须失败。全量 Rust 测试仍直接使用 `cargo test`。

纯文档改动（`docs/**`、`*.md`、`AGENTS.md`）豁免 lint / typecheck / test / build，但须复查内部相对链接、索引与引用是否一致（如 `rg -n "目标路径" docs`）。

完成判定（缺一不可）：

- 上述命令全部通过（文档改动按豁免规则）；未跑的项必须在最终说明写明「未运行什么、为什么、风险」。
- `git status --short` 无残留本次任务相关的未提交文件。
- 无新增 `@ts-ignore` / `@ts-nocheck` / `eslint-disable` / 跳过测试。
- 每一处 diff 可追溯到用户请求、项目文档或验证失败。
- 改动 Rust 时，`scripts/check-rust-compile.sh` 通过（正式构建口径的增量检查，不是整包构建）。
- 改动 Rust 时，`scripts/check-rustfmt.sh` 通过（本次改动的 `.rs` 已格式化，不是全仓）。
- 改动 Rust 时，`scripts/check-rust-file-size.sh` 通过（越界文件已拆分或属白名单存量）。
- 改动前端源码时，`scripts/check-frontend-file-size.sh` 通过（越界文件已拆分或属白名单存量）。
- 改动依赖或构建配置时，`bash scripts/check-frontend-gates.sh --with-build` 通过。
- 改动 Tauri command / event / 错误码时，复查 `docs/architecture-design/tauri-contract.md` 注册表与错误码分类是否同步。

> 本门禁是 `docs/architecture-design/agent-development-rules.md`「测试与验证规则」与 `docs/standards/{coding-style,git-workflow}.md` 的执行入口；冲突时以本门禁命令顺序为准。

## 6. 改动纪律（外科手术式）

- **先想清楚再问**：实现前内部完成必要思考；存在多个合理解释时，列出默认选择或直接澄清，不静默猜测。关键假设、歧义、取舍用最简说明告知。
- **最小方案**：只实现当前任务需要的代码；不提前加未被要求的抽象、配置、扩展点、缓存、通知或兼容层。
- **只改相关代码**：只动与任务直接相关的文件，保持既有风格；不顺手重构、不改无关注释、不格式化无关文件；发现无关问题只说明，不擅自处理。
- **目标驱动**：bugfix 先复现或补失败测试再修；功能开发说明验收标准；多步任务为每步写明验证方式。
- 有效红测必须命中目标行为并因预期行为失败；测试过滤零命中、无关 import/编译错误或 fixture 路径错误都不能算红。
- 明显的一行 typo / 格式修正可按常识快速处理，但仍不得混入无关改动。

## 7. 类型与代码风格（要点，细节见 docs）

- 命名：目录/文件 `kebab-case`，变量/函数 `camelCase`，类型/接口/类 `PascalCase`，常量 `SCREAMING_SNAKE_CASE`。
- 类型：导出的函数 / 类型 / 返回值必须显式类型；外部未知输入用 `unknown` + 类型守卫或 schema 校验；跨边界 DTO 显式建模。
- 遇到类型错误：修根因或定义正确接口；确实需单行豁免须注释说明，不得用 `@ts-ignore` / `@ts-nocheck` / `any` 作为常规手段。
- 跨 Tauri 边界 DTO：Rust `#[serde(rename_all="camelCase")]` 与前端 TS 类型必须手动同步。
- 详见 `docs/standards/engineering-spec.md`、`docs/standards/coding-style.md`。

## 8. Git 提交

- 任务完成并按 §5 验证后，由 Agent 手动创建 commit；提交范围只含本次任务直接相关文件，禁止混入无关改动。
- 提交历史只向前追加：前序提交有问题时用后续提交修正，不重写已有提交。
- `pnpm format` / 验证命令若改写了任务相关文件，一并纳入本次提交；若改写了无关文件，先回退再提交。
- 提交前必须 `git status --short` 复查，确认无残留任务相关未提交文件。
- 标题：`<type>: <简体中文描述>`，`type` 小写（feat/fix/docs/refactor/test/chore/style/perf/build/ci/revert），不用 scope；禁止「更新源码」「更新文档」等泛化措辞。
- 来自 Issue 的任务，正文尾部追加 `Refs: #<issue-id>`。
- 默认停留在当前分支；未经要求不 `push` / `merge` / `rebase` / `tag` / 改写历史。
- 详见 `docs/standards/git-workflow.md`。

## 9. 前端文案国际化

- 所有用户可见文本（页面、弹窗、Drawer、Popover、空/载/错态、按钮、表单、`placeholder`、`title`、`aria-label`）默认必须接入 `src/shared/i18n/**`，不新增散落硬编码文案。
- 新增 / 改动页面时，相邻区域未国际化文本在本次任务范围内一并处理。
- 所有支持的 locale 必须提供完整文案，缺失在实现阶段补齐，不留空或不回退硬编码。
- 详见 `docs/architecture-design/agent-development-rules.md`「文案与国际化」。

## 10. 语言与输出规则

- 默认简体中文输出所有说明文字；代码、命令、标识符、路径、API 名称保持原样不翻译。
- 适用于主 Agent 与所有子 Agent / delegated agents；用 skill / workflow / subagent 不改变此规则。delegation prompt 中必须显式重复「默认简体中文」「不要输出思考过程」。
- 生成到 `docs/` 的 Markdown，正文 / 标题 / 结论用简体中文。

### 禁止思考过程外露

- 严禁输出内部思考、推理链路、逐步心路、长篇分析草稿或类似 thinking / reasoning 内容。
- 默认直接给结果：代码、补丁、命令、结论或最简说明。
- 仅在用户明确要求解释、存在阻塞需澄清、存在必须告知的风险、或必须汇报验证结果时，才补最小必要说明。
- 说明用短句或极简条目；不重复需求、不复述上下文、不做教学式铺垫。

## 11. 规范优先级

1. 用户明确要求
2. `docs/**` 正式文档
3. 本文件（AGENTS.md）
4. 外部 skill / workflow / 模板默认行为

冲突时以更具体的文档为准：`docs/architecture-design/agent-development-rules.md` 特定规则 > 本文通用规则；`docs/standards/**` 专项规范 > 概括性说明。
