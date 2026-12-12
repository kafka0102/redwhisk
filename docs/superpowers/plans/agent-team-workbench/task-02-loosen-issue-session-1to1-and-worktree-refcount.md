# 任务 02：松绑 Issue 1:1 Session 硬约束与 Worktree 引用计数

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| GitHub Issue | [#15](https://github.com/kafka0102/redwhisk/issues/15) |
| 前置依赖 | [任务 01（`#14`）](./task-01-global-all-issue-bugfix-and-7-stage-model.md) |
| 直接后续 | [任务 03（`#16`）](./task-03-studio-nav-global-agents-and-dual-track-skills.md)、[任务 06（`#19`）](./task-06-execution-workbench-tabs-rail-and-unified-composer.md)、[任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md) |
| 总计划 | [README](./README.md) |

---

## 目标

解除现有「一个 Issue 只能拥有一个活跃 Agent Session」的数据库唯一索引、后端服务校验与 Worktree 独占约束，落地 Worktree 引用计数（refcount）机制，使一个 Issue 可按工作流节点、自由子代理或返工轮次安全拥有多个并发或历史 Session 而不互相误删 Worktree。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与任务 01（`#14`）完成记录为唯一基准。
- **承接任务 01（`#14`）**：
  - 7 阶段 SQLite 基线已通过 `0073_issues_seven_stage_status`（`src-tauri/migrations/0073_issues_seven_stage_status.sql`，原地改写 `sqlite_schema` 更新 `issues.status` CHECK 至 `planning / backlog / running / review / blocked / completed / cancelled`，登记于 `src-tauri/src/db/migration_list_tail.rs`）落盘，共享状态解析与枚举定义位于 `src-tauri/src/types/issue.rs`（`IssueStatus`、`IssueStatusTotals`、`issue_status_from_str`）。
  - 7 阶段流转与 Session 联动已由 `src-tauri/src/features/issue/stage_transition.rs`、`src-tauri/src/features/issue/stage_transition_execution.rs`、`src-tauri/src/features/issue/session_runtime_cleanup.rs` 与 `src-tauri/src/features/agent_session/seven_stage_resume.rs` 固化：仅 `backlog` 允许 `start_agent_session`（`onlyBacklogCanStart`）；切入 `blocked` 将运行中 Session 标为 `stopped` 并停活运行时但**保留 Session 记录与运行日志不软删**（`resume_agent_session` 与 `src-tauri/src/features/agent_session/display_mode_switch.rs` 均放行 `blocked` 并支持续接恢复 `running`）；切入 `cancelled` 将非 `closed` Session 置为 `closed` 并保留记录不走合并流；`src-tauri/src/features/agent_session/workspace_checkout_filter.rs` 已按 `Completed | Cancelled` 释放 RedWhisk 托管 worktree 分支占用。
  - 全局设置 `update_issue_board_stage_settings`（`src-tauri/src/features/settings/issue_board_stage_settings.rs`、`src-tauri/src/features/settings/commands.rs`）在关闭非空 `planning` / `blocked` 时会通过 `IssueStageRepository::migrate_disabled_stages_to_backlog_in_transaction`（`src-tauri/src/db/issue_stage_repository.rs`）批量迁入 `backlog` 并清理关联 Session；T02 松绑 1:1 约束与引入 Worktree 引用计数时，需同步兼容该批量迁移多 Session 清理路径并守护 `blocked` 不误删日志、`cancelled` 不走合并且正确递减引用计数。
- 针对既有阻断点展开重构（核对 [会话服务](../../../../src-tauri/src/features/agent_session/service.rs)、[会话启动](../../../../src-tauri/src/features/agent_session/launch.rs)、[仓库查询](../../../../src-tauri/src/db/issue_repository.rs) 及 [0026 唯一索引迁移](../../../../src-tauri/migrations/0026_agent_sessions_active_issue_unique_index.sql) 与 [Worktree 生命周期文档](../../../architecture-design/worktree-git-lifecycle.md)）。

---

## 范围与设计要求

### 1. 松绑 1:1 Session 硬阻断（Expand-then-Keep-Compat 迁移）
- 新增数据库迁移重建或移除活跃 Issue 唯一索引，允许同一 `issue_id` 存在多条 `agent_sessions`（按项目或全局维度保留向后兼容的「主/最近会话」查询函数）。
- 为 `agent_sessions` 预留可选关联字段：`session_kind`（如单执行、自由对话、工作流节点、Subagent）、`parent_session_id`（供 Subagent 归属）及可空 `workflow_run_node_id`。
- 移除或放宽 `AgentSessionAlreadyExists`、`onlyBacklogCanStart`、`IssueWorktreeOccupied` 中的 1:1 排他断言，改为仅限制单会话节点自身不重复冲突启动。

### 2. Worktree 引用计数与安全清理
- 引入 Worktree 记录表/引用计数逻辑：同一 Worktree 被多个节点或子代理复用时递增引用；单个节点结束或会话被删除时不直接删除底层目录，仅递减计数。
- 仅在引用计数归零且通过既有脏检查/安全门禁后才允许清理 Worktree；返工重跑新开 Session 可复用同一 Issue Worktree 并继承引用。
- 同步修复删除单一关联 Session 时的级联清理逻辑，防止误删 Issue 下其他仍在运行或归档的历史 Session。

### 不做项（边界）
- 本任务**不引入**工作流 Run 状态机表与调度循环（由任务 07 实现）。
- 本任务**不做**「执行」多 Tab 界面改造（由任务 06 实现，但本任务需提供多 Session 列表读取 API）。

---

## 原型对照

- 本任务偏底层基础设施，对应交互原型中单个 Issue（如 `#128`）同时关联多个节点 Session、单个 Session 关联多个 Subagent Tab、以及 Worktree 在多个成员会话间共享而不冲突的数据底座。

---

## 下游衔接

- **交付给任务 03**：稳定的 Worktree 隔离路径与会话生命周期，作为技能「任务级指针物化与防污染回滚」的安全落盘环境。
- **交付给任务 06**：支持返回单执行项下多成员/多 Subagent 会话列表及共享 Worktree 信息，支撑多 Tab 打开真实 Session。
- **交付给任务 07**：允许工作流引擎在同一 Issue 的每次节点启动、打回重跑或交互会话中反复创建与绑定独立 Session。

---

## 验收标准

- [x] 数据库与 Rust 服务支持同一 Issue 绑定多条并发或历史 `agent_sessions`，旧的单会话快捷接口保持向后兼容。
- [x] 多 Session 共享同一 Issue Worktree 时，`refcount > 0` 期间关闭或删除其中任意一个 Session 均不会误清理磁盘 Worktree；最后一个引用结束且满足清理条件时方可安全回收。
- [x] 补充针对多 Session 并发、返工重开、Subagent 引用计数与失败清理的 Rust 单元/集成测试并通过 `bash scripts/check-rust-gates.sh` 与 `bash scripts/check-frontend-gates.sh`。

---

## 计划校准

1. **`start_agent_session` 分级放宽与向后兼容**：
   - 原计划：移除或放宽 `AgentSessionAlreadyExists`、`onlyBacklogCanStart`、`IssueWorktreeOccupied` 中的 1:1 排他断言。
   - 实际调整：在 `src-tauri/src/types/agent_session.rs`（与前端 `src/features/issues/issue-commands.ts`）为 `StartAgentSessionInput` 新增 4 个缺省可选字段（`session_kind`、`parent_session_id`、`workflow_run_node_id`、`reuse_existing_worktree`），并在 `src-tauri/src/features/agent_session/multi_session_launch.rs` 以 `is_multi_session_launch` 区分传统单执行与多会话启动：默认单执行调用保持 1:1 排重与仅 `backlog` 准入；命中任意多会话信号时放行 `backlog` / `running` / `review`（启动后迁回或维持 `running`），`planning` / `blocked` / `cancelled` / `completed` 始终拒绝为 `onlyBacklogCanStart`；`parent_session_id` 校验 `parentSessionNotFound` / `parentSessionMismatch`；同 `(issue_id, workflow_run_node_id)` 仅对 `del = 0 AND status != 'closed'` 排重。
   - 原因与下游影响：既守住既有单执行路径与 T01 七阶段约束，又使 T07 工作流引擎可在节点结束（`closed`）后对同一节点重开/返工或在 `running`/`review` 阶段启动新节点与子代理。
2. **Worktree 复用边界与归零不自动删盘**：
   - 原计划：多会话/返工重开共享 Worktree，引用计数归零后允许清理。
   - 实际调整：在 `src-tauri/migrations/0074_multi_session_and_worktree_refcount.sql`、`src-tauri/src/db/worktree_refcount_repository.rs` 与 `src-tauri/src/features/agent_session/worktree_cleanup_gate.rs` 建立 `managed_worktrees` + `worktree_session_refs` 持久化租约模型（仅 `del = 0 AND status IN ('running', 'stopped', 'crashed')` 持有租约；`blocked` 保留租约；`closed` / `del = 1` 释放租约）。多会话 `WorkspaceMode::Worktree` 优先复用同 Issue 已登记有效 RedWhisk 托管 worktree，未知残留目录仍报 `IssueWorktreeOccupied`；`ref_count` 归零仅标 `'released'` 而**不自动删盘**，所有显式删盘/完成清盘入口（`delete_agent_session(deleteWorktree = true)`、`delete_issue_worktree`、`delete_code_workspace_worktree`、`delete_issue`、`complete_issue_flow`、`OwnedWorktreeCleanupGuard`）统一经门禁校验无其他活跃租约与 running turn 后才删盘并标 `'cleaned'`（否则跳过或返回 `worktreeInUse`）。
   - 原因与下游影响：保护工作流节点交接、`review` 验收及打回返工复用，同时严守未知目录不静默复用的安全边界；T03 技能指针物化与 T07 节点/返工调度直接承接该租约契约。
3. **存量超大模块拆瘦与独立子模块落点**：
   - 原计划：在既有 `service.rs`、`launch.rs`、`issue_repository.rs`、`agent_session_repository.rs` 等处扩展多会话与引用计数逻辑。
   - 实际调整：为守住 `rust-file-size-allowlist.txt` 与 500 行文件阈值，新增逻辑拆分为独立模块：`src-tauri/src/types/agent_session_multi.rs`、`src-tauri/src/db/worktree_refcount_repository.rs`、`src-tauri/src/db/agent_session_multi_repository.rs`、`src-tauri/src/db/issue_session_query.rs`、`src-tauri/src/features/agent_session/multi_session_launch.rs`、`src-tauri/src/features/agent_session/worktree_cleanup_gate.rs`、`src-tauri/src/features/agent_session/issue_sessions.rs`、`src-tauri/src/features/agent_session/issue_sessions_commands.rs` 与 `src-tauri/src/features/issue/stage_transition_sessions.rs`。
   - 原因与下游影响：控制存量白名单文件行数并提升领域边界清晰度；下游 T06 / T07 直接对接 `agent_session_multi` DTO 与 `issue_sessions_commands.rs`。

## 完成记录

### 分票交付与 Commit 清单（分支 `issue-511-redwhisk`，基线 `b037374fbd1be89d800f162dcdc3e01d3dbce686`）

1. **Ticket 01（Commit `421399414db339536dc0aa5b7bf1af573aa9a640`，26 个文件）**：迁移 `0074`、Worktree 引用计数仓库与主会话确定性排序
   - 迁移与数据层：`src-tauri/migrations/0074_multi_session_and_worktree_refcount.sql`（登记在 `src-tauri/src/db/migration_list_tail.rs`）移除 `uidx_agent_sessions_issue_id`，为 `agent_sessions` 增加 `session_kind` / `parent_session_id` / `workflow_run_node_id` 并回填 `standalone`，新建非唯一部分索引、`managed_worktrees` 与 `worktree_session_refs` 并回填存量租约；新增 `src-tauri/src/types/agent_session_multi.rs`（`AgentSessionKind`、`ManagedWorktreeStatus`）、`src-tauri/src/db/worktree_refcount_repository.rs`（`WorktreeRefcountRepository`、`ManagedWorktreeRecord`）、`src-tauri/src/db/agent_session_multi_repository.rs`（`AgentSessionMultiRepository`）、`src-tauri/src/db/issue_session_query.rs`（`PRIMARY_SESSION_ORDER_SQL`），同步调整 `src-tauri/src/db/{mod,issue_repository,agent_session_repository,agent_session_standalone_repository}.rs`、`src-tauri/src/types/{mod,agent_session}.rs`、`src-tauri/src/features/agent_session/{service,lifecycle/observe}.rs`、`src-tauri/src/features/issue/service.rs` 与前端 `src/features/agents/agent-session-commands.ts`、`src/shared/commands/__parity__/rust-dto-signatures.json` 及对应测试文件。
   - 实测门禁：`pnpm parity:update`、`bash scripts/check-rust-gates.sh`、`bash scripts/run-cargo-filter.sh --changed`、`bash scripts/check-frontend-gates.sh`（356 files / 3790 passed）全绿；Re-Review #2 PASS。

2. **Ticket 02（Commit `02a4e16de64a64c93ee3563233b67e1214a0e6a2`，28 个文件）**：多会话分级准入、Worktree 复用与租约生命周期接入
   - 后端与前端：`StartAgentSessionInput` 扩展 4 个可选多会话字段（`src-tauri/src/types/agent_session.rs` ↔ `src/features/issues/issue-commands.ts`、`src/shared/commands/__parity__/rust-dto-signatures.json`）；`src-tauri/src/features/agent_session/multi_session_launch.rs` 实现分级准入校验、`parentSessionNotFound` / `parentSessionMismatch` 检查、同 `(issue_id, workflow_run_node_id)` 活跃排重与同 Issue RedWhisk 托管 Worktree 复用；`launch.rs`、`service.rs`、`standalone_launch.rs`、`standalone_prepare.rs`、`seven_stage_resume.rs`、`display_mode_switch_relaunch.rs`、`claude_tui_session_id.rs` 接入租约获取与 `OwnedWorktreeCleanupGuard` 复用保护；同步更新 `docs/architecture-design/tauri-contract.md`、`src/shared/i18n/locales/{zh,en}.json` 及 `multi_session_*_tests.rs` 等测试文件。
   - 实测门禁：`multi_session_` 24 passed、`pnpm parity:update`、`bash scripts/check-rust-gates.sh`、`bash scripts/run-cargo-filter.sh --changed`（`agent_session` 747、`types` 13、`--test agent_session` 56）、`bash scripts/check-frontend-gates.sh`（356 files / 3790 passed）、`node scripts/check-doc-links.mjs` 全绿；Review #1 PASS。

3. **Ticket 03（Commit `01282f2a82b1373141e245840f8456b92aa4b300`，26 个文件）**：Worktree 引用计数清理门禁、单会话安全删除与 7 阶段多会话联动
   - 后端与契约：新增 `src-tauri/src/features/agent_session/worktree_cleanup_gate.rs` 统一校验剩余租约与 running turn（返回 `worktreeInUse` reason，同步 `src/shared/i18n/locales/{zh,en}.json` 与 `docs/architecture-design/tauri-contract.md`）；`standalone_delete.rs` 实现 4 条件复合门控 `linkedSessionCannotDelete` 与保护兄弟会话的跳过删盘；`workspace_remote_ops.rs`、`standalone_complete*.rs`、`features/issue/commands.rs`、`features/issue/completion/{effect_interpreter,git_reconcile,transaction}.rs` 接入清理/对账门禁；新增 `src-tauri/src/features/issue/stage_transition_sessions.rs` 协同 `stage_transition.rs`、`db/issue_stage_repository.rs`、`features/issue/session_runtime_cleanup.rs`、`features/issue/service.rs` 与 `features/issue/archive.rs` 实现 7 阶段流转、批量迁移与删除 Issue 全量多会话遍历及租约释放；新增 `worktree_refcount_cleanup_tests.rs`、`multi_session_completion_cleanup_tests.rs`、`multi_session_stage_cleanup_tests.rs` 隔离测试。
   - 实测门禁：`bash scripts/check-rust-gates.sh`、`bash scripts/run-cargo-filter.sh --changed`（`db::` 99、`features::agent_session::` 752、`features::issue::` 324）、`bash scripts/check-frontend-gates.sh`、`node scripts/check-doc-links.mjs` 全绿；Review #1 PASS。

4. **Ticket 04（Commit `00d2972dfb746bca61764f3d62d11b396f524963`，17 个文件）**：单 Issue 多会话只读查询命令与前端 DTO 契约
   - 后端与前端：`src-tauri/src/types/agent_session_multi.rs` 与 `agent_session.rs` 新增 `ListIssueAgentSessionsInput`、`IssueSharedWorktreeInfo`、`ListIssueAgentSessionsResponse` 及 `AgentSessionListItem` 三字段（`session_kind`、`parent_session_id`、`workflow_run_node_id`）；新增 `src-tauri/src/features/agent_session/issue_sessions.rs` 与 `issue_sessions_commands.rs` 并在 `src-tauri/src/lib.rs` 注册 `list_issue_agent_sessions`；`db/issue_session_query.rs`、`db/agent_session_repository.rs` 与 `service.rs` 补齐列表字段投影；前端同步 `src/features/agents/agent-session-commands.ts`（`listIssueAgentSessions`）、`src/test/agent-session-fixture.ts`、`src/shared/commands/__parity__/rust-dto-signatures.json`、`src/features/agents/issue-agent-sessions-commands.test.ts` 与 `src/features/issues/issue-start-session-commands.test.ts`，同步更新 `docs/architecture-design/tauri-contract.md`。
   - 实测门禁：`pnpm parity:update`、`bash scripts/check-rust-gates.sh`、`bash scripts/run-cargo-filter.sh --lib-all`（2488 passed / 1 ignored）、`--test agent_session`（56）、`--test issue`（70）、`--test settings`（24）、`pnpm test:coverage-changed`（13 files / 92 tests, 0 未覆盖分支）、`bash scripts/check-frontend-gates.sh`（358 files / 3793 passed）全绿；Review #1 PASS。

5. **Ticket 05（纯文档票）**：领域/契约文档同步与下游计划校准
   - 同步更新 `CONTEXT.md`、`docs/domain/data-model.md`、`docs/domain/state-machine.md`、`docs/architecture-design/tauri-contract.md`、`docs/architecture-design/worktree-git-lifecycle.md`、本任务文档、`docs/superpowers/plans/agent-team-workbench/README.md` 与下游 `task-03` / `task-06` / `task-07` 计划文档。
   - 文档校验结果：`node scripts/check-doc-links.mjs` 与 `node scripts/check-doc-links.mjs --from b037374fbd1be89d800f162dcdc3e01d3dbce686` 均 0 断链 0 违规通过；远端下游 GitHub Issue 交接评论按流程在提交后执行。

### 原型对照结论

- 本任务为纯底层数据模型、Worktree 引用计数与服务/查询底座重构，对应交互原型中同一 Issue 下并发/历史多节点与 Subagent 会话、共享 Worktree 信息及安全清理的底层事实源，不包含独立前端 UI 页面改造（页面与流式交互分别留待 T05/T06/T07/T08）。
