# 0072. 移除「窗口模式」与多窗口能力，收敛为纯单窗口工作台

## 状态

采纳（已执行）。局部修订 [ADR-0004](./0004-app-update-check-via-github-release.md) 第 5 条、[ADR-0030](./0030-global-theme-preference-cross-window-sync.md) 第 2 条窗口同步范围，以及 [ADR-0067](./0067-agents-activity-keep-alive-and-tui-return-scroll.md) 第 1、5 条保活宿主与删除清理触发点。

## 背景

单窗口工作台（`src/app/single-window/`）落地后已将 Issues/PRs、跨项目 Sessions、Code/Changes/Terminals 与统一设置页 `UnifiedSettingsActivity` 整合进同一主窗口；但此前应用仍长期保留「窗口模式」（`single` / `multi`）切换开关与整套多项目多窗口基础设施：

1. **双壳并存与重启切换心智成本**：设置页通用面板提供「窗口模式」下拉，切换后需重启应用（`hasPendingRestart` / `restart_app`）才能生效；前后端不得不同时维护 `SingleWindowWorkbenchApp` 与旧多窗口壳层（`AppShell` / `ActivityRouter` / `ProjectApp` / `WindowModeRouter` / `ProjectHome` / `ProjectSwitcher`），且 `UnifiedSettingsActivity` / `UnifiedSettingsMenu` 与 `ProjectTerminalsActivity` 内部被迫保留双模式分支。
2. **多窗口运行态守卫与级联复杂度**：后端 `AppState` 维护 `project_windows` 与 `running_window_mode`，在项目设置保存与移除时校验 `caller_window` 作用域与 `has_open_window`，同时 `session-monitor` 需走多窗口目标路由回退；旧 `ActivityRouter` 独占挂载的 `AgentsActivity`、`AgentsSessionList`、`SessionCreateDialog` 等链路在单窗口下成为孤儿代码。
3. **单窗口会话通知缺口**：`useAgentSessionNotifications` 仍绑定单项目 ID 与自建 5s `listAgentSessions` 轮询且仅挂于旧 `ProjectApp`，导致单窗口工作台无法触发跨项目 Turn 完成/失败/权限请求通知及「通知提醒」提示音。

为消除双轨维护成本、收敛运行时窗口模型并补齐单窗口通知闭环，决定彻底移除「窗口模式」设置与多项目多窗口能力，将应用收敛为纯单窗口主工作台 + 按需 `session-monitor` 浮窗。

## 决定

1. **移除「窗口模式」设置与开关基础设施**：
   - 后端删除 `window_mode_commands.rs` 与 `types/window_mode.rs`，从 `src-tauri/src/lib.rs` 移除启动读取 `window_mode` 逻辑及 `get_window_mode`、`set_window_mode`、`restart_app`、`open_project_window` 4 条 Tauri command。
   - 前端删除 `src/shared/window-mode/` 全目录、`src/shared/commands/app-commands.ts` 的窗口模式与重启封装（保留 `setAppTheme` 与 `APP_THEME_PREFERENCE_CHANGED_EVENT`），移除通用设置面板 `UnifiedSettingsGeneralPanel` 中的「窗口模式」选择器与待重启横幅、`UnifiedSettingsActivity` / `UnifiedSettingsMenu` 的 `runningWindowMode` 分支，以及 `SingleWindowActivityBar` 的 `hasPendingRestart` prop 与待重启红点。
2. **移除多窗口壳层、项目切换器与窗口作用域守卫**：
   - 前端 `src/app/app.tsx` 移除 `ProjectApp`、`WindowModeRouter` 与 `?projectId=` 加载分支，仅经 `src/app/app-surface.ts`（`resolveAppSurface`）区分 `SessionMonitorSurface` 与主工作台 `SingleWindowWorkbenchApp`；删除 `app-shell.tsx`、`activity-router.tsx`、`project-home.tsx`、`project-list.tsx`、`project-switcher.tsx`、`project-remove-menu.tsx` 及对应测试与样式。**保留** `src/app/single-window/` 与 `src/features/agents/single-window/` 目录结构及既有 `SingleWindow*` 命名，避免无收益 rename churn。
   - 后端 `AppState`（`src-tauri/src/app_state.rs`）移除 `project_windows`、`running_window_mode`、`verify_window_project_scope` 与窗口映射操作；`cleanup_runtimes_on_window_destroyed(window_label)` 保留并固定为仅当 `window_label == "main"` 时清理全部项目运行态（记录 `close_main_window` 日志），非主窗口（如 `"session-monitor"`）返回空集合。
   - `src-tauri/src/features/project/commands_guard.rs` 移除 `ensure_project_window_not_open`（保留 `reconcile_and_check_running_turn` 与 `perform_project_removal`）；移除 `ProjectListItem.has_open_window`、`OpenProjectWindowResponse`、`openProjectWindow` 与 `ProjectSummary.hasOpenWindow`（`SettingsProjectsTableRow` 移除按钮仅受 `isRowPending` 禁用）；`ProjectService::open_project_for_window` / `open_project_for_window_in_data_dir` 因仍被 `agent_skill_swr.rs` 与 `agent_skill_commands.rs` 复用而保留，删除仅服务于 `open_project_window` 的 `project_for_window_in_data_dir`；同步重生成 `src/shared/commands/__parity__/rust-dto-signatures.json`。
3. **保留独立浮窗 `session-monitor` 并收敛目标窗口路由与权限边界**：
   - 保留 `session-monitor` 浮窗、`SessionMonitorSurface`、`open-agent-session` 事件与 `app-theme-preference-changed` 主题同步；`src-tauri/src/features/agent_session/session_monitor_commands.rs` 的 `resolve_monitored_session_target_window` 删除多窗口回退链，固定定位 `"main"` 主窗口（缺失时仍返回 `CommandErrorCode::ProjectPersistenceFailed` + reason `"targetWindowNotFound"`）。
   - `src-tauri/capabilities/default.json` 的 `windows` 数组收敛为 `["main", "session-monitor"]`。
4. **会话通知改造为跨项目模式并接入单窗口工作台**：
   - `src/features/agents/session-notifications/use-agent-session-notifications.ts` 改造为接收跨项目 `{ projects, sessions, transport? }`，移除单项目过滤与自建 5s `listAgentSessions` 轮询；流式事件（`turn_completed` / `turn_failed` / `permission_requested`）按 `projects` → `sessions[sessionId].projectName` 解析项目名与 `issueNumber`，并直接受设置页「通知提醒」控制播放提示音；基于 `sessions` props 检测 `running → closed`（未聚焦时）或 `crashed` 状态迁移并拉取时间轴发送通知。
   - 在 `src/app/single-window/single-window-workbench-app.tsx` 顶层挂载 `useAgentSessionNotifications({ projects: workbench.projects, sessions: workbench.allSessions })`。
5. **清理级联孤儿 `AgentsActivity` 链路与终端旧平铺分支**：
   - 删除仅由旧 `ActivityRouter` 挂载的 `agents-activity.tsx`、`use-agent-session-list.ts`、`session-list/`、`session-create/session-create-dialog.tsx`、`session-create/use-standalone-session-launch.ts`、`session-return-cache.ts` 等孤儿模块；保留独立会话命令/事件/偏好/进度/删除与合并弹窗等共享模块。
   - `src/features/terminals/project-terminals-activity.tsx` 移除旧平铺侧栏分支，始终渲染工作区双折叠侧栏 `ProjectTerminalsWorkspaceSidebar`（`sessionTerminals` 默认为 `EMPTY_SESSION_TERMINALS`）；`src/features/agents/use-splitter-drag.ts` 精简为仅保留右侧栏拖拽与键盘缩放。
6. **数据库、既有 ADR 局部修订与历史文档保留策略**：
   - 保留 `src-tauri/migrations/0070_app_preferences.sql` 与 `app_preferences` 通用 KV 表（当前活跃服务于 `last_used_agent_launch`）；`src-tauri/src/db/app_preferences_repository.rs` 移除 `window_mode` 读写常量与方法，不改写已发布迁移、不新增删行迁移，老库残余 `window_mode` 行无害忽略。
   - 局部修订 [ADR-0004](./0004-app-update-check-via-github-release.md) 第 5 条（版本提醒收敛为单窗口顶栏统一展示，不再涉及多窗口与 Project Home）、[ADR-0030](./0030-global-theme-preference-cross-window-sync.md) 第 2 条（跨窗口同步范围收敛为 `"main"` 与 `"session-monitor"`），以及 [ADR-0067](./0067-agents-activity-keep-alive-and-tui-return-scroll.md) 第 1、5 条（保活宿主迁移至 `SingleWindowSessionsPane` 与 `SingleWindowTerminalsHost`）；历史 `docs/superpowers/` 与 `docs/survey/` 保持原样不动。

## 后果

- 运行时窗口模型固定为单主窗口 `"main"` + 按需浮窗 `"session-monitor"`，彻底消除多窗口作用域越权、多窗口并存轮询竞争、模式切换重启与两套壳层长期漂移风险。
- 单窗口工作台下的全项目 Turn 完成/失败/权限通知与声音提醒实时生效，且不再额外维护自建 5s `listAgentSessions` 轮询。
- `src/app/main-entry-budget.test.ts`、现行架构/性能/契约/数据模型文档同步收敛到单一真实入口路径。
- 未来若重新引入多项目多窗口能力，须作为全新能力重新设计跨窗口状态同步与生命周期边界，而不直接还原本次删除的旧多窗口壳层。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 仅在设置页隐藏「窗口模式」选项，保留后端与旧 `AppShell` 代码 | 仍残留大量未覆盖分支、窗口守卫与双设置页代码，无法消除双轨维护负担 |
| 同步将 `src/app/single-window/` 与 `SingleWindow*` 全部重命名 | 会引入大范围无实质收益的文件重命名与合并冲突，不改善架构清晰度 |
| 新增 SQLite migration 删除 `app_preferences` 中历史 `window_mode` 行 | `app_preferences` 仍活跃存储 `last_used_agent_launch`，忽略未知旧键即可无损兼容老库 |
| 连同移除 `session-monitor` 独立浮窗 | 浮窗提供跨桌面状态观测与一键定位回主窗口能力，在纯单窗口工作台下仍有明确价值 |

## 代码事实来源

- 跨项目会话通知与单窗口接入：`src/features/agents/session-notifications/use-agent-session-notifications.ts`、`src/features/agents/session-notifications/use-agent-session-notifications.test.tsx`、`src/app/single-window/single-window-workbench-app.tsx`
- 入口 surface 分流与懒加载预算：`src/app/app.tsx`、`src/app/app-surface.ts`、`src/app/main-entry-budget.test.ts`、`src/app/single-window/single-window-workspace-project-view.tsx`、`src/app/single-window/single-window-terminal-host-pane.tsx`
- 单窗口活动栏、设置页与终端工作区：`src/app/single-window/single-window-activity-bar.tsx`、`src/features/settings/unified-settings-activity.tsx`、`src/features/settings/unified-settings-menu.tsx`、`src/features/settings/unified-settings-general-panel.tsx`、`src/features/settings/settings-projects-table-row.tsx`、`src/features/terminals/project-terminals-activity.tsx`、`src/features/agents/use-splitter-drag.ts`、`src/shared/commands/app-commands.ts`
- 后端窗口清理、守卫、偏好仓库、浮窗路由与权限：`src-tauri/src/lib.rs`、`src-tauri/src/app_state.rs`、`src-tauri/src/db/app_preferences_repository.rs`、`src-tauri/migrations/0070_app_preferences.sql`、`src-tauri/src/features/project/commands.rs`、`src-tauri/src/features/project/commands_guard.rs`、`src-tauri/src/features/project/service.rs`、`src-tauri/src/features/agent_session/session_monitor_commands.rs`、`src-tauri/capabilities/default.json`、`src/shared/commands/__parity__/rust-dto-signatures.json`
- 相关规范与修订 ADR：`AGENTS.md`、`CONTEXT.md`、`docs/architecture-design/tauri-contract.md`、`docs/architecture-design/project-map.md`、`docs/architecture-design/settings-page-layout.md`、`docs/standards/performance.md`、`docs/domain/data-model.md`、[ADR-0004](./0004-app-update-check-via-github-release.md)、[ADR-0030](./0030-global-theme-preference-cross-window-sync.md)、[ADR-0067](./0067-agents-activity-keep-alive-and-tui-return-scroll.md)
