# 项目代码地图

本文档帮助开发 Agent 从用户可见能力快速定位实现入口。它描述当前代码事实；数据结构、状态与跨边界载荷以对应契约文档和源码为准。

## 从界面到代码

| 能力                                    | 前端入口                            | 跨边界与 Rust 核心                                                                              | 持久化                                                                   |
| --------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 应用壳、窗口 surface 与主视图壳层     | `src/app/`（主工作台 `src/app/single-window/`） | `features/project/commands.rs`、`features/agent_session/session_monitor_commands.rs`                     | `projects`                                                               |
| 项目创建、信息表单与命令封装            | `src/features/project/`             | `features/project/service.rs`                                                                       | `projects`                                                               |
| Issue、变更请求、附件、标签与完成流程   | `src/features/issues/`（全局阶段模型/裁剪与 `All` 跨项目同步：`src/shared/issues/issue-stages.ts`、`src/shared/issues/issue-board-stage-commands.ts`、`src/shared/issues/use-issue-board-stage-settings.ts`、`src/features/issues/use-all-projects-issue-sync.ts`） | `src-tauri/src/features/issue/commands.rs`、`src-tauri/src/features/issue/service.rs`、`src-tauri/src/features/issue/stage_transition.rs`、`src-tauri/src/db/issue_stage_repository.rs` | `issues`、`issue_attachments`、`issue_actions`、`issue_completion_flows` |
| 智能体会话、消息流、权限与工作区查看器  | `src/features/agents/`（输入框与 `$` Skill / `/` 斜杠命令补全见 `composer/`；消息流内部链路见 [结构化消息流渲染链](./agent-development-rules.md#结构化消息流渲染链json-模式)） | `features/agent_session/commands.rs`、`features/agent_session/issue_sessions_commands.rs`、`features/agent_session/slash_command_commands.rs`、`features/agent_session/service.rs` | `agent_sessions`、`session_events`、`managed_worktrees`、`worktree_session_refs` |
| Agent provider 协议适配                 | 无直接 UI 入口                      | `src-tauri/src/agent/`：`codex_app_server/`、`claude_streaming/`、ACP 三家（`antigravity_streaming/`、`grok_streaming/`、`deepseek_streaming/`、`acp_commands.rs`）、`opencode_streaming/`，以及 `session_handle.rs`、`provider_descriptor*.rs`、`slash_commands.rs`、`skill_prompt.rs`   | session 快照与运行时日志                                                 |
| 项目终端与快捷命令                      | `src/features/terminals/`           | `features/project_terminal/commands.rs`、`features/project_terminal/service.rs`                     | `project_terminal_configs`、`project_terminal_shortcut_commands`         |
| 应用版本检测与更新提示                  | `src/features/app-update/`           | `features/app_update/commands.rs`                                                                  | 无本地持久化（GitHub Release 外链引导）                                 |
| 变更视图（Changes Activity）            | `src/features/changes/`（复用 `src/shared/workspace/`） | `features/agent_session/workspace_commands.rs`、`git/`                                              | 无                                                                       |
| 代码工作区（Code Workspace Activity）   | `src/features/code/`（复用 `src/shared/workspace/`） | `features/agent_session/workspace_commands.rs`（`list_code_workspace_roots`）、`git/`               | 无                                                                       |
| 统一设置页（全局与项目设置）、配置、标签、保存的 skill | `src/features/settings/`、`src/shared/agent-skills/`、`src/shared/issues/issue-board-stage-commands.ts` | `features/settings/commands.rs`、`features/settings/agent_skill_commands.rs`、`features/settings/agent_skill_swr.rs`、`features/settings/service.rs`、`src-tauri/src/features/settings/issue_board_stage_settings.rs`、`src-tauri/src/types/issue_board_stage.rs`、`src-tauri/src/agent_skill/` | `agent_profiles`、`project_labels`、`saved_agent_skills`、`app_preferences` |
| 基础 UI、i18n、命令错误和全局样式       | `src/components/ui/`、`src/shared/` | 前端边界；`types/errors.rs` 定义错误契约                                                        | locale JSON、浏览器偏好                                                  |

**Session 页面三栏归属**（`src/features/agents/single-window/single-window-sessions-pane.tsx`）：左栏跨项目会话导航（`src/app/single-window/single-window-sidebar.tsx`）；主区 `AgentsSessionPane` → `SessionWorkspaceTabs` 承载会话流、终端/浏览器、文件查看器（`SessionFileViewer`）与变更查看器（`SessionChangeDiff` / `MultiDiffViewer`）；右侧栏 `SessionSidePanel`（`isSidePanelOpen` 仅控此栏显隐）承载 Issue、变更列表与文件树导航，不承载文件或变更正文查看器。

**工作台壳层与共享工作区目录映射**：
- **应用壳与单窗口主壳**：入口 `src/app/app.tsx` 经 `src/app/app-surface.ts`（`resolveAppSurface`）分流 `SessionMonitorSurface` 与单窗口主壳 `SingleWindowWorkbenchApp`（`src/app/single-window/single-window-workbench-app.tsx`）；`SingleWindowWorkbenchApp` 在顶层挂载跨项目通知 `useAgentSessionNotifications`（`src/features/agents/session-notifications/use-agent-session-notifications.ts`）监听全项目 Turn 完成/失败/权限请求与会话状态迁移；40px 通栏顶栏 `SingleWindowHeader` 定义于 `src/app/single-window/single-window-header.tsx`（集成渲染项目选择器 `ProjectScopePopover` 与更新徽标 `UpdatePromptBadge`，二者分别定义于 `src/app/single-window/single-window-sidebar-popovers.tsx` 与 `src/features/app-update/update-prompt-badge.tsx`）；48px 左侧 6 图标栏 `SingleWindowActivityBar` 定义于 `src/app/single-window/single-window-activity-bar.tsx`（自上而下放置 5 大 Activity 与紧跟 `terminals` 下方的唯一 `Bolt` 设置入口）。
- **工作台状态编排与视图**：`useSingleWindowWorkbench`（`src/app/single-window/use-single-window-workbench.ts`）维护主壳状态与代码/变更共用局部记忆 `workspaceProjectId`；`useSingleWindowProjectMru` 与 `sortActiveTerminalProjectsByMru`（`src/app/single-window/use-single-window-project-mru.ts`）维护纯内存态 `mruProjectIds` 与 `openedTerminalProjectIds`；其余拆分 hook 包括 `useSingleWindowProjectSync`（`src/app/single-window/use-single-window-project-sync.ts`）、`useSingleWindowSessionLifecycle`（`src/app/single-window/use-single-window-session-lifecycle.ts`）与 `useSingleWindowIssueNavigation`（`src/app/single-window/use-single-window-issue-navigation.ts`）。一级视图对应：`SingleWindowIssuesView`（`src/app/single-window/single-window-issues-view.tsx`，已合并 PR 视图并配合 `src/app/single-window/single-window-global-issues-board.tsx` 中的 `SingleWindowGlobalIssuesBoard`）、`SingleWindowSidebar`（`src/app/single-window/single-window-sidebar.tsx`，仅 `sessions` 视图显示）、`SingleWindowWorkspaceProjectView`（`src/app/single-window/single-window-workspace-project-view.tsx`，独立承载 `code`/`changes`，未选局部记忆项目时渲染定义于 `src/app/single-window/single-window-project-guide.tsx` 的 `SingleWindowProjectGuide`）与 `SingleWindowTerminalsHost`（`src/app/single-window/single-window-terminals-host.tsx`，配合定义于 `src/app/single-window/single-window-terminals-host-model.ts` 的 `buildAllProjectsTerminalsGroups` / `resolveActiveAllTerminalProjectId` / `resolveActiveAllConfigId` / `buildRenderedTerminalProjects`，以及定义于 `src/app/single-window/single-window-terminal-host-pane.tsx` 的 `ProjectTerminalHostPane`）。
- **Issue & PR 常驻 Tab**：`IssueBoardHeader` 与 `IssueBoardPane`（`src/features/issues/issue-board-header.tsx`）在 `IssuesActivity`（`src/features/issues/issues-activity.tsx`）、`IssuesActivityHeader` / `IssuesActivityBoard`（`src/features/issues/issues-activity-board.tsx`）与 `ChangeRequestPanel`（`src/features/issues/change-request-panel.tsx`）中保持常驻双 Tab，页签切换、重点击回列表及脏表单未保存确认由 `useIssuePaneNavigation`（`src/features/issues/use-issue-pane-navigation.ts`）配合 `useIssueDialogLifecycle`（`src/features/issues/use-issue-dialog-lifecycle.ts`）协调。
- **终端卡片与双视角侧栏**：`ProjectTerminalCard`（`src/features/terminals/project-terminal-card.tsx`）承载两行终端卡片；`ProjectTerminalsWorkspaceSidebar`（`src/features/terminals/project-terminals-workspace-sidebar.tsx`）承载单项目视角双带边框折叠列表；`AllProjectsTerminalsSidebar`（`src/features/terminals/all-projects-terminals-sidebar.tsx`）承载「所有项目」视角 MRU 活跃项目终端折叠树；`ProjectTerminalsActivity`（`src/features/terminals/project-terminals-activity.tsx`）始终渲染工作区双折叠侧栏 `ProjectTerminalsWorkspaceSidebar`（经 `src/app/single-window/single-window-terminal-host-pane.tsx` 透传 `sessionTerminals`，省略时默认为空数组）。
- **共享工作区外壳与侧栏宽度**：`useWorkspaceShell` 与 `DEFAULT_SIDEBAR_WIDTH = 320`（`src/shared/workspace/use-workspace-shell.ts`，范围 `[230, 640]`）以及 `WorkspaceShell`（`src/shared/workspace/workspace-shell.tsx`，支持 `branchPrefix`、`branchPrefixDotColor`、`onBackToProjectList` 透传）为 `CodeActivity`（`src/features/code/code-activity.tsx`）与 `ChangesActivity`（`src/features/changes/changes-activity.tsx`）提供共享外壳；`DEFAULT_ACTIVITY_SIDEBAR_WIDTH = 230` 与 `SIDEBAR_RESIZE_STEP = 16` 定义于 `src/shared/layout/sidebar-width.ts`。

## 分层与依赖方向

```text
React feature / shared command wrapper
        ↓ Tauri command（参数承接、状态注入、错误映射）
features/<feature>/service（业务规则、状态流转、事务编排）
        ↓
repository / git / agent provider / PTY / 文件系统
        ↓
SQLite、Git worktree、子进程、~/.redwhisk
```

`commands/` 不承载业务状态机；`features/<feature>/` 不让前端绕过；`db/` 只负责连接、migration、SQL 映射。新增共享逻辑必须归属明确领域，不能扩充 `src/lib/utils.ts`。 `agent_skill/`、`logging/` 为跨 feature 横切能力，按顶层模块独立组织。

## 存量超大模块命令入口索引（issue / agent_session）

改动 `issue` 或 `agent_session` 的跨入口规则时，先查下表直达命令与编排入口，避免在超长服务文件中盲目检索；查阅 `src-tauri/src/features/issue/service.rs` 或 `src-tauri/src/features/agent_session/service.rs`（存量超大文件）前先用 `rg -n "fn <关键字>"` 定位行号再局部读取，避免通读全文。修改已登记在 `scripts/rust-file-size-allowlist.txt`、`scripts/frontend-file-size-allowlist.txt`、`scripts/frontend-test-file-size-allowlist.txt` 的文件或 400+/500+ 行临界大文件前，先核对剩余行数余量，优先新建兄弟模块或独立聚焦测试文件。

| 模块 | 命令 / 子模块入口 | 职责范围 |
| --- | --- | --- |
| `issue` | [`commands.rs`](../../src-tauri/src/features/issue/commands.rs) | 列表、同步、创建/编辑、标签/附件导出预览、流转、完成、详情/时间线、删除与 worktree 清理 |
| `issue` | [`stage_transition.rs`](../../src-tauri/src/features/issue/stage_transition.rs) / [`stage_transition_execution.rs`](../../src-tauri/src/features/issue/stage_transition_execution.rs) / [`stage_transition_sessions.rs`](../../src-tauri/src/features/issue/stage_transition_sessions.rs) / [`issue_stage_repository.rs`](../../src-tauri/src/db/issue_stage_repository.rs) | 7 阶段状态流转校验、规则执行、多会话与租约联动、`blocked`/`cancelled` 会话处置与全局看板阶段禁用批量迁入 `backlog` |
| `issue` | [`remote_create.rs`](../../src-tauri/src/features/issue/remote_create.rs) / [`host_attachment.rs`](../../src-tauri/src/features/issue/host_attachment.rs) / [`unavailable_recovery.rs`](../../src-tauri/src/features/issue/unavailable_recovery.rs) / [`session_runtime_cleanup.rs`](../../src-tauri/src/features/issue/session_runtime_cleanup.rs) | 远程 Issue 创建、托管附件上传、远程不可用探测与恢复命令、删除 Issue 运行时清理与 worktree 根变更广播 |
| `issue` | [`service.rs`](../../src-tauri/src/features/issue/service.rs) / [`cross_project_board.rs`](../../src-tauri/src/features/issue/cross_project_board.rs) / `completion/` | 领域编排、`add_issue_comment`、跨项目全局看板查询与完成写回流程 |
| `agent_session` | [`commands.rs`](../../src-tauri/src/features/agent_session/commands.rs) / [`issue_sessions_commands.rs`](../../src-tauri/src/features/agent_session/issue_sessions_commands.rs) / [`steer_command.rs`](../../src-tauri/src/features/agent_session/steer_command.rs) / [`slash_command_commands.rs`](../../src-tauri/src/features/agent_session/slash_command_commands.rs) / [`standalone_commands.rs`](../../src-tauri/src/features/agent_session/standalone_commands.rs) / [`standalone_complete_commands.rs`](../../src-tauri/src/features/agent_session/standalone_complete_commands.rs) / [`launch_preference_commands.rs`](../../src-tauri/src/features/agent_session/launch_preference_commands.rs) | 会话列表、单 Issue 多会话查询、Issue/独立会话启动、发消息、运行中 `steer_agent_turn`、追问、恢复、权限/模型控制、运行时/静态斜杠命令查询、独立会话完成命令与全局最近使用 Agent 偏好查询 |
| `agent_session` | [`multi_session_launch.rs`](../../src-tauri/src/features/agent_session/multi_session_launch.rs) / [`worktree_cleanup_gate.rs`](../../src-tauri/src/features/agent_session/worktree_cleanup_gate.rs) / [`issue_sessions.rs`](../../src-tauri/src/features/agent_session/issue_sessions.rs) / [`worktree_refcount_repository.rs`](../../src-tauri/src/db/worktree_refcount_repository.rs) / [`agent_session_multi_repository.rs`](../../src-tauri/src/db/agent_session_multi_repository.rs) / [`issue_session_query.rs`](../../src-tauri/src/db/issue_session_query.rs) | 多会话分级准入与 Worktree 复用、持久化引用计数租约与统一清理门禁、单 Issue 多会话查询投影与主会话确定性排序 |
| `agent_session` | [`seven_stage_resume.rs`](../../src-tauri/src/features/agent_session/seven_stage_resume.rs) / [`workspace_checkout_filter.rs`](../../src-tauri/src/features/agent_session/workspace_checkout_filter.rs) | 7 阶段下 `resume_agent_session` 状态准入（放行 `blocked` 推进回 `running`、拒绝 `planning` / `cancelled`）与终态 worktree 分支占用过滤 |
| `agent_session` | [`standalone_launch.rs`](../../src-tauri/src/features/agent_session/standalone_launch.rs) / [`standalone_prepare.rs`](../../src-tauri/src/features/agent_session/standalone_prepare.rs) / [`launch_preference.rs`](../../src-tauri/src/features/agent_session/launch_preference.rs) / [`attachment_storage.rs`](../../src-tauri/src/features/agent_session/attachment_storage.rs) | 独立会话启动与进度事件、全局最近使用 Agent/模型偏好持久化、会话附件去重落盘与 TUI 初始附件拼接（`tui_start_tests/` 为 TUI 启动测试子目录） |
| `agent_session` | [`standalone_complete.rs`](../../src-tauri/src/features/agent_session/standalone_complete.rs) / [`standalone_complete_git.rs`](../../src-tauri/src/features/agent_session/standalone_complete_git.rs) / [`standalone_complete_archive.rs`](../../src-tauri/src/features/agent_session/standalone_complete_archive.rs) | 独立会话无迁移完成流（工作分支与基分支合入/清理、`ignoreDirty` 透传、事务归档关闭） |
| `agent_session` | [`display_mode_switch.rs`](../../src-tauri/src/features/agent_session/display_mode_switch.rs) / [`original_session.rs`](../../src-tauri/src/features/agent_session/original_session.rs) / [`log_path.rs`](../../src-tauri/src/features/agent_session/log_path.rs) | 展示形式双向切换校验与重拉起、打开原始会话校验及 `runtime`/`archive` 归档路径判定 |
| `agent_session` | [`original_session_commands.rs`](../../src-tauri/src/features/agent_session/original_session_commands.rs) / [`tui_terminal_commands.rs`](../../src-tauri/src/features/agent_session/tui_terminal_commands.rs) / [`session_monitor_commands.rs`](../../src-tauri/src/features/agent_session/session_monitor_commands.rs) | 原始会话回看/打开、TUI 终端恢复、会话监控窗口命令 |
| `agent_session` | [`workspace_commands.rs`](../../src-tauri/src/features/agent_session/workspace_commands.rs) | Worktree 文件树/读写/搜索/diff、分支切换/创建/合并及 Git push/pull 命令 |
| `agent_session` | [`service.rs`](../../src-tauri/src/features/agent_session/service.rs) / [`issue_activity.rs`](../../src-tauri/src/features/agent_session/issue_activity.rs) / [`cross_project_list.rs`](../../src-tauri/src/features/agent_session/cross_project_list.rs) | 会话运行时编排、Issue 绑定活动时间触达与跨项目会话查询 |

## 按改动定位

| 改动类型                        | 先读                                                    | 最小核对范围                                                         |
| ------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| 页面或交互                      | 本文、设计指南、i18n 规则                               | 相邻 feature、对应 `*-commands.ts`、组件测试                         |
| 大型样式表（看板 / 单窗口）     | `issues-board.css` 与 `single-window-workbench.css` 顶部区块索引 | 先用 `rg -n "<选择器>"` 定位后局部读取，再改对应规则与浏览器测量测试 |
| Tauri command / DTO / event     | [Tauri 契约](./tauri-contract.md)                       | Rust command、`generate_handler!`、前端 wrapper、Rust/前端类型、测试 |
| Issue 或会话状态                | [状态机](../domain/state-machine.md)                    | features/<feature>/service、审计表、相关 dialog 与列表                             |
| SQLite / repository / migration | [数据模型](../domain/data-model.md)                     | migration runner、repository、DTO、历史升级测试                      |
| Agent Provider 会话与补全       | [Provider 协议](./agent-provider-protocol.md)           | `AgentSessionHandle`、对应 provider `session`/`event_mapper*`、slash/skill 派发、timeline reducer、权限与取消路径   |
| Worktree / 完成流程             | [Worktree 与 Git 生命周期](./worktree-git-lifecycle.md) | `git/worktree.rs`、完成 flow、Issue UI、清理与阻断路径               |
| 测试或验证                      | [测试策略](../testing/strategy.md)                      | 最接近的现有测试与相应命令                                           |

## 运行时数据边界

- 业务 SQLite：`~/.redwhisk/redwhisk.sqlite3`。
- 后端操作日志：`~/.redwhisk/logs/YYYY-MM.log`。
- Agent session 日志：`~/.redwhisk/session-logs/`，含 runtime 与 archive 子目录。
- SQLite 是业务状态事实源；前端只能通过 Tauri command 修改业务状态。
- `src-tauri/tauri.conf.json` 的 asset protocol 仅允许 `~/.redwhisk/**/*`，修改本地文件访问方式时必须同步核对该 scope。

## 保鲜规则

修改 command、事件、状态枚举、migration、provider 能力或目录归属时，同次变更更新本文指向的事实文档。文档只记录稳定契约与导航；完整字段定义始终链接到 Rust DTO、前端类型和 migration，避免复制整份类型后漂移。
