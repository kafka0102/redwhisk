# 任务 02：松绑 Issue 1:1 Session 硬约束与 Worktree 引用计数

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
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

- [ ] 数据库与 Rust 服务支持同一 Issue 绑定多条并发或历史 `agent_sessions`，旧的单会话快捷接口保持向后兼容。
- [ ] 多 Session 共享同一 Issue Worktree 时，`refcount > 0` 期间关闭或删除其中任意一个 Session 均不会误清理磁盘 Worktree；最后一个引用结束且满足清理条件时方可安全回收。
- [ ] 补充针对多 Session 并发、返工重开、Subagent 引用计数与失败清理的 Rust 单元/集成测试并通过 `bash scripts/check-rust-gates.sh` 与 `bash scripts/check-frontend-gates.sh`。

---

## 计划校准

（待开工校准；已同步任务 01 `#14` 实际交付的 `0073_issues_seven_stage_status`、`blocked` 保留 `stopped` Session 与 `cancelled` 释放 worktree 分支基线，见「上游承接」）

## 完成记录

（尚未开始）
