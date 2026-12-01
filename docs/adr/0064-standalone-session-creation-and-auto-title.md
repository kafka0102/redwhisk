# 0064. 恢复独立 Agent Session 新建与标题自动捕获机制

## 状态

采纳（已执行，2026-12-01）。取代 [ADR-0024](./0024-agent-session-must-link-issue.md) 中「禁止新建无 Issue Agent Session」及「历史独立 Session 仅保留清理路径」的结论，并放宽 [ADR-0033](./0033-tui-session-resume-after-restart.md) / [ADR-0053](./0053-session-display-mode-switch-and-completed-review.md) 对 `issue_id IS NULL` 会话在续接与展示形式切换上的限制。

## 背景

[ADR-0024](./0024-agent-session-must-link-issue.md) 曾取消独立 Agent Session 新建入口，要求所有新会话必须先创建并绑定 Issue。在实际工作台使用中，轻量调研、临时排查或跨任务讨论并不总是需要落成看板 Issue；强迫创建 Issue 反而污染看板任务流。

同时，独立 Session 没有关联 Issue 的标题作为锚点：如果统一落成静态占位名，多会话并存时无法快速分辨；而如果仅依赖前端内存命名或覆盖用户改名，又会出现标题丢失或被终端转义序列冲掉的问题。因此需要一套覆盖入口、启动分流、托管 Worktree 命名与清理、标题来源锁定以及前端展示的完整独立 Session 机制。

## 决定

1. **数据库迁移与标题来源状态机（`0069_standalone_session_title_source`）**：
   - 在 `agent_sessions` 新增 `title_source TEXT NOT NULL DEFAULT 'user'`；存量记录自动落为 `'user'`，保证历史标题不被自动覆写。
   - 合法来源枚举 `SessionTitleSource` 为 `'placeholder'` | `'prompt'` | `'auto'` | `'user'`：新建未命名独立 Session 写入 `'placeholder'`（前端占位展示「新会话」）；显式指定标题或用户手动改名后写入 `'user'` 锁定。
2. **独立 Session 新建入口与命令契约（`start_standalone_agent_session`）**：
   - `AgentsSessionList` 在「Session」标题栏最右侧提供 `+` 按钮：无启用可见 Agent 时引导前往设置，有可用 Agent 时打开 `SessionCreateDialog`（选择启用 Agent Profile、启动期模型、工作目录模式与基分支）。
   - 后端新增 `start_standalone_agent_session`（`StartStandaloneAgentSessionInput` → `StartStandaloneAgentSessionResult`），按会话 `displayMode` 分流：
     - `tui` 路径以 `initial_prompt: None` 直启交互式 PTY；
     - `json` 路径注册空对话结构化句柄，落库 `status = 'running'`、`is_turn_running = 0`，不发送首条占位 prompt，等待用户在 composer 发送首条消息后再开轮；
     - 两条路径均沿用 [ADR-0038](./0038-session-startup-model-snapshot.md) 在启动时一次性认定并冻结 `startup_model`，不写回 Agent 全局配置。
3. **独立托管 Worktree 命名与安全清理**：
   - 新增 `session_worktree_base_name` 与 `is_session_worktree_branch`（位于 `src-tauri/src/git/worktree_name.rs`）：为独立 Session 创建的 RedWhisk 托管 worktree 使用 `session-{项目内编号}-{仓库名 slug}`（空 slug 退回 `session-{项目内编号}`），复用 Issue Worktree 的本地 slug 规范；`list_local_branches` 过滤 `session-<数字>...` 与 `issue-<数字>...` 托管工作分支。
   - `workspace_mode = "worktree"` 启动流程沿用 `OwnedWorktreeCleanupGuard`，在后续启动失败时自动回滚已建 worktree。
   - `DeleteAgentSessionInput` 新增 `deleteWorktree: bool`（默认 `false`）：删除带 `WorktreeOwner::Redwhisk` 托管 worktree 的独立 Session 时，前端确认框默认勾选「同时删除关联 Worktree 及工作分支」；为 `true` 时先校验同 `workspace_path` 无 running turn（存在则返回 `AgentSessionValidationFailed`，`reason = "standaloneWorktreeTurnRunning"`），通过后再停运行态、清理 worktree 目录及工作分支（目录已缺失仍清理分支并软删 Session）；为 `false` 时保留磁盘目录与分支。
4. **独立 Session 续接、展示形式切换与工作台面板**：
   - `resume_agent_session` 与 `switch_agent_session_display_mode` 对 `issue_id IS NULL` 放行；切到 `json` 时独立 Session 的结构化日志写入 `build_standalone_runtime_structured_log_path`，并从本机会话记录回填已完成轮次；前端 `shouldAutoResumeTuiSession` 与 `SessionDisplayModeSwitch` 对 `issueStatus === null` 放行。
   - `AgentsSessionPane` 隐藏无 Issue 时的状态下拉，支持点击标题/编辑图标直接内联编辑并锁定；`SessionSidePanel` 与 `SessionIssuePanel` 对独立 Session 首 Tab 显式展示 `Session`（`Session | 变更 | 文件`），默认定位到 `Session` Tab，隐藏「Issue 信息」卡片且不拉取 `listIssues`。
5. **标题自动捕获与手动锁定优先级**：
   - **PTY OSC 标题捕获**：`OscTitleScanner` 在 `PtySessionManager` 读线程中跨 chunk 状态机解析 `ESC]0;...BEL/ST` 与 `ESC]2;...BEL/ST`，忽略非标题 OSC（7/8/10/11/12）与 >512B 畸形帧；经 `PtyTitleWriter` 按 `800ms` 防抖且经 `sanitize_auto_session_title`（剥离 spinner/Braille 前缀、过滤空串/裸 CLI 名/状态词/裸路径、截断 ≤ 80 字符）后，仅更新 `issue_id IS NULL AND title_source != 'user'` 的行并写 `title_source = 'auto'`，通过 `emit_agent_session_list_changed_from_title` 发出 `agent-session-list-changed`（`reason = "session_title_updated"`）。
   - **结构化协议标题捕获**：Codex `thread/name/updated`、Grok ACP `session_info_update` / `session_summary_generated`、Antigravity ACP `session_info_update` 归一为 `AgentStreamEvent::SessionTitleUpdated { title }`；`AgentEventBroadcaster` 清洗后更新未锁定独立 Session 并广播 `agent-session-list-changed`。
   - **JSON 首句摘要**：`send_agent_message` 对 `issue_id IS NULL AND title_source == 'placeholder'` 的独立 Session 使用 `summarize_first_prompt_title`（取首非空行折叠空白、≤ 40 字符加 `…`）落库为 `'prompt'` 并刷新列表。
   - **用户锁定优先**：新建指定非空标题或调用 `update_agent_session_title` 均写 `title_source = 'user'`，阻止后续 `'prompt'` / `'auto'` 自动更新覆写。

## 后果

- 用户无需先建占位 Issue 即可在任意项目下快速拉起多条并行的独立 Agent Session，并保留完整的 Worktree 隔离、展示形式切换、续接与删除收尾能力。
- 自动标题（首句摘要、OSC、协议事件）仅在用户未手动命名时协助辨识会话；一旦用户重命名即永久锁定。
- `agent_sessions` 增加 `title_source` 列，新增独立的 `agent_session_standalone_repository.rs`、`standalone_commands.rs`、`standalone_prepare.rs`、`standalone_launch.rs`、`standalone_delete.rs` 等子模块以守住单文件行数上限。

## 代码事实来源

- `src-tauri/migrations/0069_standalone_session_title_source.sql`、`src-tauri/src/db/migration_list_tail.rs`、`src-tauri/src/db/agent_session_standalone_repository.rs`
- `src-tauri/src/types/{agent_session.rs,agent_session_standalone.rs,agent_session_stream.rs}`
- `src-tauri/src/git/{worktree_name.rs,worktree.rs}`
- `src-tauri/src/features/agent_session/{standalone_commands.rs,standalone_prepare.rs,standalone_launch.rs,standalone_delete.rs,display_mode_switch.rs,commands.rs,service.rs}`
- `src-tauri/src/agent/{session_title.rs,pty_title_writer.rs,session_title_persist.rs,pty_session_manager.rs,agent_event_broadcaster.rs}`
- `src-tauri/src/agent/codex_app_server/title_event.rs`、`src-tauri/src/agent/grok_streaming/event_mapper.rs`、`src-tauri/src/agent/antigravity_streaming/event_mapper.rs`、`src-tauri/src/lib.rs`
- `src/features/agents/session-list/agents-session-list.tsx`、`src/features/agents/session-create/{session-create-dialog.tsx,use-standalone-session-launch.ts,standalone-session-commands.ts}`
- `src/features/agents/session-pane/{agents-session-pane.tsx,standalone-session-delete-dialog.tsx,agent-tui-session-resume.ts}`、`src/features/agents/session-side-panel/{session-side-panel.tsx,session-issue-panel.tsx}`
- `CONTEXT.md`、`docs/domain/data-model.md`、`docs/architecture-design/tauri-contract.md`

## 替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 复用「隐藏系统 Issue」承载无 Issue Session | 污染看板编号与 Issue 生命周期，且仍需特殊过滤所有 Issue 视图 |
| 前端内存自动生成临时标题不写库 | 刷新或重启后丢失，跨窗与 Session 监控列表标题不一致 |
| 删除独立 Session 时一律删除或一律保留 worktree | 托管 worktree 长期无人清理会残留大量孤儿目录与分支；非托管/当前分支强删则有破坏工作区风险 |
| 用户重命名后仍允许协议或 OSC 覆盖 | 会导致用户主动整理的标题在下一轮输出或终端刷新时被改回噪点文本 |
