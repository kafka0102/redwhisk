# RedWhisk Agent 指令

> 本文件是项目唯一的 AI 指令事实源，不另立规则；工程细节在 `docs/`，外部 skill / workflow 默认行为不得覆盖本文。

## 1. 项目概览

- 形态：Tauri 2 单仓库桌面应用（非 monorepo / 非 SaaS），经 Tauri command / event 通信，不引入 HTTP REST / GraphQL。
- 栈：前端 React 19 + TS + Vite + Vitest + Tailwind CSS 4（`pnpm`）；后端 Rust 2021 + `rusqlite` + `portable-pty`。
- 数据：SQLite（`src-tauri/migrations/`）为业务状态唯一事实源，前端仅经 Tauri command 读写。

## Agent skills

### Issue tracker

开发技能（`to-tickets` / `triage` / `to-spec` / `qa` / `wayfinder`）的 ticket 存仓库 `.scratch/`（linked worktree 先读本区 `.scratch/`，不存在再按 `docs/agents/issue-tracker.md`「Worktree」去主仓读同相对路径，禁止全盘搜索）；交互原型落盘 `.scratch/<slug>/prototype.html`。与业务 Issue（`src/features/issues`）无关，见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认五类 triage 标签，见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文布局：`CONTEXT.md` 与 `docs/adr/`；查术语先看 `CONTEXT.md` 顶部索引或用 `rg` 局部检索，不整篇通读，见 `docs/agents/domain.md`。

## 2. 入口命令速查

| 场景 | 命令（选项、`REDWHISK_GATE_*` / `VITEST_*` / `REDWHISK_CARGO_*` 环境变量见各脚本 `--help` 与 `docs/testing/strategy.md`） |
| --- | --- |
| 前端总门禁 | `bash scripts/check-frontend-gates.sh`（常用：`--static-only` / `--related-only` / `--changed-tests-only` / `--skip-browser` / `--with-browser` / `--from <ref>`；含 Vitest JSON 防早退假绿校验，选项与并发参数见 `--help`） |
| 聚焦单测 / 单文件覆盖率 | `pnpm exec vitest run <file>`（不用 `pnpm test -- <file>`，避免 pnpm 传递 `--` 误跑全量）/ `pnpm exec vitest related --run <prod>` / `node scripts/run-diff-mutations.mjs --tests <test>` / `bash scripts/check-changed-branch-coverage.sh --files <prod> --tests <test>` / `pnpm test:browser <file>` / `pnpm build` |
| Rust 门禁与测试 | `bash scripts/check-rust-gates.sh` / `bash scripts/run-cargo-filter.sh --changed`（中间票可选 `--changed --direct-only`，或 `--lib <f1> [f2 ...]` 空格多 filter / `--lib-all`；负载自适应 `--test-threads` 与选项见 `--help`） |
| 脚本测试与信号量状态 | `pnpm test:scripts --changed`（或 `--all`，不加 `--`；调用 `scripts/run-script-tests.sh` 并行执行）/ `bash scripts/check-shell-scripts.sh`（`pre-commit` 已启用）/ `bash scripts/gate-runtime.sh --status` |
| 纯文档检查 | `node scripts/check-doc-links.mjs`（校验相对链接、现行文档代码路径、显式路径+符号归属及新增裸文件名/未导出符号；提交后复查加 `--from <ref>`） |
| 审查 diff 索引 | `bash scripts/export-review-diff.sh --base <ref> --index-only`（只读审查获取大 diff 索引与直接调用方位置） |
| 复查工作区 | `git status --short`（每次执行 `format` / `lint` / `typecheck` / `test` 后必复查） |

## 3. 目录地图（详见 `docs/architecture-design/agent-development-rules.md`）

```
src/
  app/                                          应用入口、窗口 surface 分流与 single-window/ 主工作台壳层
  features/{project,issues,agents,settings,changes,code,terminals,app-update}/  业务模块
  shared/{commands,agent-skills,i18n,styles,layout,paths,tauri-event,workspace,audio}/       跨 feature 复用（sidebar-width.ts 等）
  components/ui/                                shadcn 基础 UI primitive
  lib/                                          领域无关纯工具（领域逻辑严禁塞入 utils）
src-tauri/src/
  features/{project,issue,agent_session,project_terminal,settings,app_update}/  feature-first 模块
  {agent,agent_skill,git,db,types,logging,commands}/                            横切模块
```

## 4. 按任务类型读 docs

先读 `docs/README.md` 与本文件，再按改动类型叠加：

- TypeScript / TSX：`docs/standards/{engineering-spec,coding-style}.md` 与 `docs/testing/strategy.md`（「验收重点」+ `scripts/check-diff-gate-checklist.mjs` 删掉即红隔离测试）；仅新增源码、拆分或接近/超过 400 行时再读 `docs/architecture-design/frontend-large-component-splitting-rules.md`。调试期依次跑聚焦单测、`pnpm exec vitest related --run <prod>`（提前暴露跨文件既有单测回归，避免持重型门禁锁后才失败）、`--static-only`、`node scripts/check-diff-gate-checklist.mjs --scope frontend --fail-on-stacking`、`node scripts/run-diff-mutations.mjs --tests <test>`（修复幸存项加 `--rerun-survived`，单文件复验加 `--only <file>`，自动补集用 `--auto-tests`）与 `bash scripts/check-changed-branch-coverage.sh --files <prod> --tests <test>` 归零未覆盖分支后再跑总门禁；向既有大测试文件追加用例前先查 `scripts/frontend-test-file-size-allowlist.txt`（余量不足 30 行直接新建聚焦单测文件）。
- Rust（`src-tauri/src/**/*.rs`）：`docs/architecture-design/backend-large-file-splitting-rules.md`、`docs/architecture-design/agent-development-rules.md`（「后端 Rust 文件复杂度」、零新增非注释中文、新增 `#[tauri::command]` 须配 `expect_err` 失败测试）、`docs/architecture-design/tauri-contract.md`（新增 command / DTO / `CommandErrorCode` / reason / `app.emit` 须同票登记并跑 `pnpm parity:update`）及 `docs/testing/strategy.md`（「验收重点」+ `scripts/check-diff-gate-checklist.mjs` 失败路径与碰撞/回退隔离测试）；改动 `issue` / `agent_session` 时先查 `docs/architecture-design/project-map.md`「存量超大模块命令入口索引」。调试期先用 `bash scripts/check-rust-file-size.sh --files <file>`、`bash scripts/check-rust-gates.sh --static-only` 与 `cd src-tauri && cargo check --offline --lib --bins && cargo check --offline --tests`（改动 DTO / 公共签名或删内部调用方后，早抓 `-D dead-code` 与 `tests/*.rs` 失配）排清契约再跑完整门禁；聚焦测试优先跑 `bash scripts/run-cargo-filter.sh --changed` 自动推导受影响模块，仅明确知道真实 `*_tests` 模块名时传 `--lib <mod>`。
- 子进程环境注入（`PATH` / PTY / Git spawn）：`docs/architecture-design/agent-development-rules.md`「交互式 PATH 三条不变量」。
- UI / 页面 / 组件：`docs/architecture-design/design-guide.md`；涉及 Settings 加读 `settings-page-layout.md`。
- Tauri 边界 / 状态机 / Provider 协议：`docs/architecture-design/{agent-development-rules,agent-provider-protocol}.md`。
- 运行时专题诊断（Agent 会话状态、Turn 插入/排队追问、Issue 完成写回等）：按 `docs/README.md`「读取顺序建议」直达对应条目。
- 代码审查：仅读取 `docs/agents/review-standards.md` 并严格按其「阅读边界」按需查规范，不按本节全表通读。
- Git 提交 / 测试 / 发版 / 性能：`docs/standards/git-workflow.md`、`docs/testing/strategy.md`、`docs/standards/{release-workflow,performance}.md`。

## 5. 质量门禁（任务完成判定，缺一不可）

查询非常用门禁选项、执行顺序或自动触发细则时跑对应脚本 `--help`，不读取 `scripts/check-*.{sh,mjs}` 源码（除非本次任务在修改这些脚本）。

- **前端改动**：跑 `bash scripts/check-frontend-gates.sh`（选项、自动触发细则与 `--static-only`/`--related-only`/`--skip-browser`/`--changed-tests-only` 适用条件见 `--help`）。改动 `src/` 源码、测试或 locale（非纯 `rust-dto-signatures.json` 快照）首次交审前须跑完整 `bash scripts/check-frontend-gates.sh`（多票连续系列中间票可用 `--related-only` 跑完整静态+覆盖率+`vitest related`+变更单测，系列收尾票与独立单票须跑默认全量）；同树态全量已通过后的纯单元测试返工按 `--help` 使用 `--changed-tests-only`（与按需 `--skip-browser`），不以 `--static-only` 代替测试；`pnpm lint` 同时检查跨 feature 与 `src/shared -> src/features` 边界棘轮（含 `*.test.ts(x)`，跨 feature 测试 mock 使用 `vi.mock`）。
- **Rust 改动**：跑 `bash scripts/check-rust-gates.sh`（单票定向 + 系列收尾全量按 `docs/testing/strategy.md` 分级走 `scripts/run-cargo-filter.sh`）。改交互式 `PATH` / 子进程环境注入后补跑 `bash scripts/run-cargo-filter.sh --lib agent::command_detector`。格式化未提交改动用 `bash scripts/check-rustfmt.sh --write`（指定文件可加 `--files`）。
- **依赖 / 构建 / 契约 / 文档**：依赖变动后先 `pnpm install`（`pnpm add/remove` 同步 lockfile）再验证构建；改 Tauri command / event / reason / 错误码时同步核查 `docs/architecture-design/tauri-contract.md`；纯文档改动豁免测试构建，但须过 `node scripts/check-doc-links.mjs` 并核查索引引用。

完成判定：上述门禁全部通过（未跑项须说明「未运行什么、为什么、风险」）、`git status --short` 无任务相关残留、零新增 `@ts-ignore` / `@ts-nocheck` / `eslint-disable` / 跳过测试、所有改动前端文件过 `check-frontend-file-size.sh`、每处 diff 可追溯到请求/文档/验证失败。

## 6. 改动纪律（外科手术式）

- **先想清楚再问**：存在多个合理解释时列出默认选择或澄清，关键假设与取舍极简告知。
- **最小且只改相关**：只写本次所需代码，不顺手重构、不改无关注释或格式；发现无关问题只说明。
- **目标与红测驱动**：bugfix 先落失败测试再修；多步任务写明每步验证；有效红测须命中目标行为并因预期缺陷失败。

## 7. 类型与代码风格（细节见 `docs/`）

- 命名：目录/文件 `kebab-case`，变量/函数 `camelCase`，类型/接口/类 `PascalCase`，常量 `SCREAMING_SNAKE_CASE`。
- 类型：导出签名显式类型，外部输入用 `unknown` + 校验；跨边界 DTO（Rust `#[serde(rename_all="camelCase")]` ↔ TS）手动同步。

## 8. Git 提交（详见 `docs/standards/git-workflow.md`）

- 完成并过门禁后由 Agent 手动提交；提交范围仅含任务相关文件（若 `format` 带出无关文件先回退，带出相关文件则并入）。提交前再核 `git status --short`（`pre-commit` 钩子位于 `scripts/hooks`，由 `core.hooksPath` 自动触发增量静态与类型校验）。
- 只向前追加提交，不重写已有历史；默认停在当前分支，未经要求不 `push` / `merge` / `rebase` / `tag`。
- 标题：`<type>: <简体中文描述>`（小写 type、无 scope）；Issue 任务正文末尾追加 `Refs: #<issue-id>`。

## 9. 前端文案国际化

- 所有用户可见文本（含 `placeholder` / `title` / `aria-label` 与空/载/错态）均须国际化，写入 `src/shared/i18n/locales/{zh,en}.json` 全部支持语言并通过 `t("namespace.key")` 读取（冻结接口 `I18nMessages` 仅作存量兼容）。
- 新增 locale 键须与同票生产代码 `t(...)` 引用同步落地，拆票时严禁跨票预埋未消费键；重构替换旧文案时同步清理失去引用的废弃键（`check-unused-i18n-keys.mjs` 同时拦截新增死键与新增孤立旧键）；若废弃键属于存量 `I18nMessages` 接口，同步从 `src/shared/i18n/messages.ts`（或 `src/shared/i18n/messages-agents.ts`）移除，不修改 `src/shared/i18n/__fixtures__/legacy-messages-interface-keys.json`。

## 10. 语言与输出规则

- 主会话与全部 subagent / delegated agents 一律以**简体中文**输出说明（delegation prompt 必显式重申），保留代码/命令/标识符/路径/API 原名。
- 直接交付结果（代码、补丁、命令、结论或极简条目）；仅在用户要求解释、存在阻塞澄清、必要风险或验证汇报时补充最小必要说明。严禁输出内部推理、思考链路或复述铺垫。

## 11. 规范优先级

1. 用户明确要求 ＞ 2. `docs/**` 正式文档 ＞ 3. `AGENTS.md` ＞ 4. 外部 skill / workflow 默认行为（同级按更具体文档优先）。
