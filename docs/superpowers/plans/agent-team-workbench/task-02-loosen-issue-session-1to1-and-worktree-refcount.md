# 任务 02：松绑 Issue 1:1 Session 硬约束与 Worktree 引用计数

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 待开始 |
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
- **承接任务 01（`#14`）**：稳定的 7 阶段 Issue 状态基线与 `planning / backlog / running / review / blocked / completed / cancelled` 流转语义，确保释放约束时不误破坏新状态机校验。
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

（待开工校准）

## 完成记录

（尚未开始）
