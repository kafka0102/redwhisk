# RedWhisk 文档索引

本文档是 `docs/` 的总入口。Agent 或开发者进入项目后，应先从这里判断本次任务需要读取哪些规范与知识文档。

## 文档分类

`docs/` 下文档按三类组织：

1. **标准通用类**：与 RedWhisk 具体业务无关，可复用于其他 TypeScript / Git / 协作项目的工程规范。
2. **架构与项目规范类**：与 RedWhisk 项目有关，约束目录边界、运行时架构、UI 布局、组件拆分和项目特定实现方式，但不记录具体业务能力细节。
3. **业务知识类**：描述某个功能、组件、Agent session、业务流程或调研结论的具体能力和行为。

## 标准通用类

- [TypeScript 工程规范](./standards/engineering-spec.md)
- [编码风格](./standards/coding-style.md)
- [Git 工作流规范](./standards/git-workflow.md)
- [发布与打包规范](./standards/release-workflow.md)
- [性能与并发规范](./standards/performance.md)

## 架构与项目规范类

- [Agent 开发通用规则](./architecture-design/agent-development-rules.md)
- [项目代码地图](./architecture-design/project-map.md)
- [Tauri Command 与 Event 契约](./architecture-design/tauri-contract.md)
- [Agent Provider 协议](./architecture-design/agent-provider-protocol.md)
- [Agent 会话诊断入口](./architecture-design/agent-session-diagnostics.md)
- [TUI / 终端渲染架构](./architecture-design/tui-terminal-rendering.md)
- [Worktree 与 Git 生命周期](./architecture-design/worktree-git-lifecycle.md)
- [RedWhisk 设计系统指南](./architecture-design/design-guide.md)
- [Settings 页面布局规范](./architecture-design/settings-page-layout.md)
- [前端大型组件拆分规则](./architecture-design/frontend-large-component-splitting-rules.md)
- [后端 Rust 大文件拆分规则](./architecture-design/backend-large-file-splitting-rules.md)
- [后端 feature-first 重构方案（已完成，历史执行计划）](./architecture-design/backend-feature-first-refactor.md)

## 领域、数据与质量

- [领域状态机](./domain/state-machine.md)
- [数据模型与 Migration](./domain/data-model.md)
- [测试与验证策略](./testing/strategy.md)
- [测试夹具与基线排查](./testing/test-helpers.md)
- [架构决策记录](./adr/README.md)

## Agent 技能与开发流程

- [领域上下文布局](./agents/domain.md)
- [Issue tracker 技能](./agents/issue-tracker.md)
- [Triage 标签](./agents/triage-labels.md)
- [审查必读](./agents/review-standards.md)

## 业务知识类

业务知识文档用于记录具体功能、能力、调研、方案和历史设计事实。读取时应按任务相关性选择，不要求所有任务默认读取。

- `docs/survey/`：调研、竞品分析和能力差距分析。
- `docs/superpowers/specs/`：具体功能设计规格。
- `docs/superpowers/plans/`：具体功能实施计划。

当前进行中的分步实施计划：

- [Agent Team 工作台 10 任务实施计划（进行中）](./superpowers/plans/agent-team-workbench/README.md)
- [单窗口工作台（方案 A）5 任务实施计划（已完成）](./superpowers/plans/single-window-workbench/README.md)
- [远程 Issue 与 PR/MR 工作台 8 任务实施计划（已完成）](./superpowers/plans/remote-issue-pr-workbench/README.md)

## 读取顺序建议

- 所有任务：先读本索引，再按下表选择最小必要文档；代码事实以链接的源码为最终依据。

| 改动类型                      | 必读文档                                                                                       | 追加阅读                           |
| ----------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------- |
| TypeScript / TSX              | 工程规范、编码风格、[前端大型组件拆分规则](./architecture-design/frontend-large-component-splitting-rules.md) | [项目代码地图](./architecture-design/project-map.md)、[测试策略](./testing/strategy.md) |
| Rust（`src-tauri/**/*.rs`）   | [后端 Rust 大文件拆分规则](./architecture-design/backend-large-file-splitting-rules.md)、Agent 开发规则 | [项目代码地图](./architecture-design/project-map.md) |
| UI、页面或组件                | 上述 TypeScript 文档、设计系统指南、大型组件拆分规则                        | Settings 页面布局规范、i18n 章节。改 Issues 设置或 `src/features/issues/issue-pr-workbench.prototype.html` 时，另读 [远程 Issue 与 PR 工作台设计](./superpowers/specs/2026-10-31-remote-issue-and-pr-workbench-design.md) 的「5.5 项目设置」 |
| Agent 消息流 / 工具卡 / 链接   | [结构化消息流渲染链](./architecture-design/agent-development-rules.md#结构化消息流渲染链json-模式)、设计系统指南 | 大型组件拆分规则、测试策略        |
| 完成回看 / 归档回看           | [完成回看](./architecture-design/agent-development-rules.md#完成回看)                                      | [ADR-0055](./adr/0055-tui-archive-user-prompt-marker-for-review-cards.md) |
| 诊断 Agent 会话行为（权限卡、状态点/待确认角标异常、模型/权限不符、重建后续不上） | [Agent 会话诊断入口](./architecture-design/agent-session-diagnostics.md) | [Agent Provider 协议](./architecture-design/agent-provider-protocol.md)、[Tauri 契约](./architecture-design/tauri-contract.md) |
| 诊断小队（Workflow Run）卡片状态、待确认角标或通知异常 | `src/features/agents/workflow-run/workflow-run-projection.ts`、`src/features/agents/workflow-run/workflow-soft-attention.ts`、`src/features/agents/session-notifications/use-agent-session-notifications.ts` | [CONTEXT.md](../CONTEXT.md)（「工作流运行实例」「单卡归并投影」） |
| 诊断项目终端（Ctrl+C 失活、prompt/目录退化、上箭头历史缺失、状态栏 cwd） | `src-tauri/src/agent/pty_keepalive.rs`、`src-tauri/src/agent/pty_cwd.rs`、`src-tauri/src/agent/pty_session_manager.rs` | `src/features/terminals/terminal-surface.tsx`、`src/features/terminals/project-terminal-status-bar.tsx`、[TUI / 终端渲染架构](./architecture-design/tui-terminal-rendering.md) |
| 诊断 Session 输入框运行中发送长时间不进入执行 | [CONTEXT.md](../CONTEXT.md)（「Turn 插入」与「排队追问」） | composer 排队与 Codex `turn/steer` 实现 |
| 诊断完成写回（合并到 base 未关远端、详情有待写回） | [CONTEXT.md](../CONTEXT.md)（「Issue 完成写回」） | `src-tauri/src/features/issue/completion/writeback_store.rs` 的 `after_local_completion` |
| Tauri command、DTO、event     | [Tauri 契约](./architecture-design/tauri-contract.md)                       | Agent 开发规则、测试策略           |
| Issue、Session 或完成流程     | [领域状态机](./domain/state-machine.md)                                     | 数据模型、Worktree 与 Git 生命周期 |
| SQLite、repository、migration | [数据模型与 Migration](./domain/data-model.md)                              | Agent 开发规则、测试策略           |
| Agent provider（Codex / Claude / OpenCode / Grok / DeepSeek Harness / Antigravity / ACP） | [Agent Provider 协议](./architecture-design/agent-provider-protocol.md) | Tauri 契约、状态机 |
| Worktree、Git 完成或清理      | [Worktree 与 Git 生命周期](./architecture-design/worktree-git-lifecycle.md) | 状态机、数据模型                   |
| Git 提交                      | Git 工作流规范                                                              | 测试策略                           |
| 发布或打包                    | 发布与打包规范                                                              | Git 工作流规范                     |
| 后端命令、git 操作、轮询性能   | [性能与并发规范](./standards/performance.md)                                | Tauri 契约、Worktree 与 Git 生命周期 |
| 竞品调研 / 能力评估           | 先检索 `docs/survey/` 已有调研基线与本地对照仓路径，再决定是否联网检索        | [项目代码地图](./architecture-design/project-map.md) |
