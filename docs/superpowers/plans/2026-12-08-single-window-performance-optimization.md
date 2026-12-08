# 单窗口模式多会话与多终端整体卡顿分析及性能优化方案

## 1. 背景、适用范围与新 Session 接手指引

### 1.1 问题背景与适用范围

- **现象**：当单窗口模式下运行的 Agent Session 或打开的终端（项目终端 / Session 附带终端）数量增多后，界面整体出现明显卡顿、操作响应迟缓、CPU/IPC 占用持续居高不下。
- **适用范围**：聚焦**单窗口模式**（`SingleWindowWorkbenchApp` 及其直接复用的 Session、终端与 Rust 后端链路）。修改共享前端组件或后端 command / broadcaster 时，须保持对多窗口模式的兼容与既有契约。
- **参考规范**：[性能与并发规范](../../standards/performance.md)、[TUI / 终端渲染架构](../../architecture-design/tui-terminal-rendering.md)、[Agent 开发通用规则](../../architecture-design/agent-development-rules.md)、[Tauri Command 与 Event 契约](../../architecture-design/tauri-contract.md)、[测试与验证策略](../../testing/strategy.md)。

### 1.2 新 Session 接手执行指引

建议新开 Session 按 **第一批 → 第二批 → 第三批** 分批推进，每批独立完成改造、补齐回归测试并过完门禁后再提交：

1. **第一批（纯低风险缺陷修复，立竿见影）**：修复 `memo` 击穿链、render 期同步双渲染、终端 `isActive` 漏传、同步阻塞 command（含 `lsof`）及原生事件监听器 $O(N)$ 扇出。几乎不改动业务状态语义，引入回归风险最低。
2. **第二批（治本：消除隐藏 JSON 会话后台渲染与列表风暴）**：在隐藏态暂停高开销渲染与计时器、收敛单窗口列表刷新噪音、消除后端读中带写与全局写锁串行化。
3. **第三批（按需控内存：大数量终端与重型 Tab 减负）**：项目终端卡片与隐藏会话内的 Monaco 查看器按可见态懒挂载/释放。

---

## 2. 已核实的 6 大性能瓶颈

### 瓶颈 1：`allSessions` 高频全量刷新 + 4 层 `memo` 失效引发整树级联重渲染（主因）

1. **高频全量拉取与无效引用替换**
   - 后端 `src-tauri/src/agent/agent_event_broadcaster.rs`（`LATEST_OUTPUT_UPDATE_INTERVAL = 750ms`、`emit_stream_event` L163-L176）以及 `src-tauri/src/features/agent_session/active_time_heartbeat.rs`（每 5s 同步 TUI 时长）持续广播 `agent-session-list-changed`。
   - 前端 `src/app/single-window/use-single-window-workbench.ts`（`SESSION_LIST_REFRESH_DEBOUNCE_MS = 120`，L54、L157-L222）在防抖后全量拉取 `listAgentSessions(null)`，并直接执行 `setAllSessions(response.sessions)`。即便每个 session 的展示字段均未改变，整组对象引用也会被全部替换，引发 `SingleWindowWorkbenchApp`（`src/app/single-window/single-window-workbench-app.tsx` L39）整树重渲染。
   - **关键冗余**：单窗口侧栏 `src/app/single-window/single-window-sidebar-session-row.tsx`（L99-L149）根本**不渲染** `latestOutput`（该字段仅在多窗口旧列表 `src/features/agents/session-list/agents-session-list.tsx` L107 使用），但前端每 750ms 就因 `latest_output` 更新触发全量会话重拉与整树渲染。
2. **整条渲染链 4 层 `memo` 全部击穿**
   - **第 1 层**：`src/features/agents/single-window/use-single-window-session-actions.tsx`（L94-L159）中 `sessionWorkspaces` 的 `useMemo` 依赖 `sessionsById`，每次 `allSessions` 更新都为实例池内**所有常驻会话**重新创建 `SessionWorkspaceEntry` 与 `toolTabs` JSX 元素，直接击穿 `SessionWorkspacePane`（`src/features/agents/session-pane/session-workspace-pane.tsx` L87）的 `memo`。
   - **第 2 层**：`src/features/agents/message-stream/use-agent-message-stream.ts`（L439）每次渲染都返回全新字面量对象 `{ state, dispatch }`，直接击穿 `AgentSessionView`（`src/features/agents/session-pane/agent-session-view.tsx` L90）的 `memo`。
   - **第 3 层**：`src/features/agents/message-stream/output-source.ts`（L216-L224）的 `projectMessageStream` 每次调用都会执行 `.filter(...)` 返回新数组；导致 `src/features/agents/session-pane/agent-session-view.tsx`（L215-L219）中 `outputView.entries === state.entries` 恒为 `false`，每次都构造新的 `{ ...state, entries: outputView.entries }` 对象，直接击穿 `AgentMessageStreamView`（`src/features/agents/message-stream/agent-message-stream.tsx` L106）的 `memo`。
   - **第 4 层**：`src/features/agents/message-stream/use-expand-timeline-entry.ts`（L31）返回的回调未包 `useCallback`，每次渲染都是新函数引用，直接击穿 `AgentMessageStreamView`、`AgentMessageCards`（`src/features/agents/message-stream/agent-message-cards.tsx` L54）、`areMessageCardPropsEqual`（`src/features/agents/message-stream/agent-message-cards.tsx` L200）以及 `JsonSessionWorkspaceHost`（`src/features/agents/session-pane/session-workspace-pane.tsx` L318）的 `subagentTabs` `useMemo`，使**所有常驻会话的所有历史 `MessageCard` 全量重跑 diff**。
3. **连带波及终端与看板**
   - `SingleWindowTerminalsHost`（`src/app/single-window/single-window-terminals-host.tsx` L63-L219）、`ProjectTerminalsActivity`（`src/features/terminals/project-terminals-activity.tsx` L58）、`ProjectTerminal`（`src/features/terminals/project-terminal.tsx` L25-L69，内联 `transport={{...}}`）、`SingleWindowSidebarSessionRow`、`SingleWindowTransitionalViews`（`src/app/single-window/single-window-transitional-views.tsx` L43）均无 `memo` 隔离，每次 `allSessions` 刷新都会跟着重渲染。
   - 处于全局 Issues 看板时，`SingleWindowGlobalIssuesBoard`（`src/app/single-window/single-window-global-issues-board.tsx` L153-L159）订阅 `AGENT_SESSION_LIST_CHANGED_EVENT` 时不区分 `reason`，每次 `session_stream_updated` 都会重拉全项目 `listIssues`。

### 瓶颈 2：隐藏的运行中 JSON Session 仍在后台 60fps 全速收流、解析 Markdown 和重渲染

1. **运行中实例只增不减，但前端 unmount 并不杀进程**
   - `src/features/agents/session-pane/use-session-pane-cache.ts`（L66-L72）对所有 `status === "running"` 的会话免疫淘汰，用户点开过多少个运行中会话就会常驻多少个 `SessionWorkspacePane`。
   - 注：该文件顶部注释曾称「一旦卸载实例，底层 handle 会被 drop 导致 claude 进程被杀」；经核查，前端组件 unmount 只会取消事件监听与释放视图（不会调用 `closeAgentSession` / `deleteAgentSession` / `cancelAgentTurn`），运行中 Agent 句柄与生命周期实际由 Rust `AppState` 持有。
2. **隐藏态下（`isCurrent === false`）依然满负荷解析与渲染**
   - 后端 `AgentEventBroadcaster::emit_stream_event`（`src-tauri/src/agent/agent_event_broadcaster.rs` L166）无条件向前端广播每个运行中会话的每一帧事件（且 Codex / Grok 每帧携带**完整累积正文**）。
   - 前端 `useAgentMessageStream`（`src/features/agents/message-stream/use-agent-message-stream.ts` L228-L283）在隐藏态下依然按 `rAF` 不断 `dispatch`，驱动隐藏容器里的 `AgentMarkdown`（`src/features/agents/message-stream/agent-markdown.tsx` L307-L362）反复重建 AST、`MessageCodeBlock`（`src/features/agents/message-stream/message-code-block.tsx` L121）同步执行 `hljs.highlight`、`useWorkspaceFileExistence`（`src/features/agents/message-stream/use-workspace-file-existence.ts` L124）发起路径探测 IPC，以及 `AgentMessageStreamView`（`src/features/agents/message-stream/agent-message-stream.tsx` L187、L210）读写 `scrollHeight` 和调度 `measureNav` `rAF`。
3. **render 期同步双渲染 + 隐藏计时器空转 + 容量错配**
   - `src/features/agents/message-stream/parent-output-stall.ts`（L38-L41）在流式文本长度每次变化时于 **render 期同步调用 `setTrackedKey` / `setStalled`**，导致每帧同步双渲染整棵 `AgentMessageStreamView` 并反复销毁重建 3 分钟定时器。
   - `src/features/agents/message-stream/subagent-activity-card.tsx`（L47）与 `src/features/agents/session-workspace/session-subagent-tab-view.tsx`（L54）的 1 秒 `setInterval` 在面板隐藏时不暂停。
   - 当运行中会话 > 5 个时，实例池全部保留但 `use-agent-message-stream.ts`（L44）的 `MAX_CACHED_SESSIONS = 5` 会导致缓存条目每帧互相淘汰并反复扫描 `coveredLogOffset`。
   - `src/features/agents/message-stream/output-source.ts`（L168-L174）的 `closeEndedCollabLaunches` 在未命中分支仍执行 `return [...entries]`，导致 `HYDRATE` 遍历存在 $O(N^2)$ 浅拷贝。

### 瓶颈 3：隐藏终端漏传 `isActive` + 同步 Tauri 命令里执行 `lsof` 阻塞后端线程

1. **`isActive` 未穿透导致隐藏终端持续高频轮询与延后退订**
   - `src/features/agents/session-workspace/session-terminal-tab.tsx`（L20）渲染 `<ProjectTerminal>` 时**未传 `isActive`**（默认 `true`），导致每个常驻会话里打开过的终端 Tab 即使切换回消息 Tab、切换到其他会话、切换到 Issues 视图或窗口失焦，其 `ProjectTerminalStatusBar`（`src/features/terminals/project-terminal-status-bar.tsx` L118-L149）仍每 2 秒轮询一次 `readProjectTerminalCwd`（且状态栏本身缺失 `useWindowFocus()` / `document.visibilityState` 门控与在途去重）。
   - `src/features/terminals/project-terminal.tsx`（L34-L69）渲染 `<TerminalSurface>` 时也**未透传 `isActive`**，绕过了 `terminal-surface-return-scroll.ts`（L369-L382）在 `useLayoutEffect` 中的同步退订与卸载 WebGL 路径，只能等 `ResizeObserver` 异步触发才收口。
2. **同步 command 内执行 `lsof` / SQLite / PTY IO**
   - `src-tauri/src/features/project_terminal/commands.rs`（L24-L269）全部为同步 `#[tauri::command] pub fn`，`src-tauri/src/features/agent_session/tui_terminal_commands.rs`（L56-L65）的 `read_agent_session_terminal` 也为同步 `pub fn`（违反 [性能与并发规范](../../standards/performance.md) §1）。
   - 其中 `read_project_terminal_cwd` 在 macOS 上每次调用都会同步 fork/exec `Command::new("lsof")`（`src-tauri/src/agent/pty_session_manager.rs` L1391-L1394）；当多个常驻隐藏终端每 2 秒并发触发时，会直接阻塞 Tauri 命令工作线程。

### 瓶颈 4：项目终端预先全量挂载 & 隐藏会话中 Monaco 长期驻留

1. **项目终端全量预挂载与重复请求**
   - `src/app/single-window/single-window-terminals-host.tsx`（L154-L177）的 `visitedProjectIds` 只增不减；访问过多少个项目的终端页，就一直保活多少个项目。
   - 进入任一项目终端页时，`src/features/terminals/project-terminals-activity.tsx`（L562-L581）会立即将该项目下的**所有** `terminalCards`（包括从未点击激活过的卡片）全部渲染成真实 `<ProjectTerminal>` + xterm 实例，并且每个实例挂载时都会各自发起一次 `listProjectTerminalShortcutCommands`。
2. **重型编辑器驻留隐藏会话**
   - `src/features/agents/session-workspace/session-workspace-tabs.tsx`（L271-L304）中，隐藏会话里曾经打开过的 `fileTab`（`SessionFileViewer` 中的 Monaco `Editor`）与 `changeTab`（`SessionChangeDiff` / `MultiDiffViewer` 中的 Monaco `DiffEditor`）会持续驻留在 DOM 与内存中。

### 瓶颈 5：$O(N \times M)$ 原生事件监听扇出

- 每挂载一个会话或终端实例，都会单独向 Tauri 注册一次原生监听：
  - `src/features/agents/message-stream/agent-stream-events.ts`（L20）每次订阅调用 `listen("agent-session-stream-event", ...)`；
  - `src/features/agents/agent-terminal-events.ts`（L14）每次订阅调用 `listen("agent-session-terminal-output", ...)`；
  - `src/features/terminals/terminal-drag-drop.ts`（L34）每个终端调用 `getCurrentWebview().onDragDropEvent(...)`；
  - `src/shared/window/use-window-focus.ts`（L17）非全局单例，每个 `TerminalSurface`、`AgentMessageStreamView`、`useSessionWorkspaceCache` 都会单独注册一次 `getCurrentWindow().onFocusChanged(...)`。
- 跨桥事件到达时必须遍历唤醒全部监听回调，随实例数线性恶化。

### 瓶颈 6：后端读中带写 + 全局互斥锁竞争

1. **`list_agent_sessions` 读路径夹带全项目写事务与无效磁盘读取**
   - 单窗口 `list_agent_sessions(null)` 进入 `src-tauri/src/features/agent_session/cross_project_list.rs`（L24-L89）遍历全部项目并调用 `list_agent_sessions_with_order`（`src-tauri/src/features/agent_session/service.rs` L1030-L1163）：
     - 每个项目每次查询都会执行两次 `UPDATE` 写库（`prune_broken_structured_standalone_sessions` 与 `prune_completed_over_limit`，`src-tauri/src/db/agent_session_repository.rs` L287-L338），高频抢占 SQLite 写锁；
     - 对所有 `running` 会话做 N+1 `find_by_id` 查询并调用 `reconcile_running_session_attention`（`src-tauri/src/features/agent_session/service.rs` L1366-L1416），一旦日志 `mtime > last_active_at` 就读取末尾 32KB 并剥离 ANSI（连 JSONL 日志也无差别读盘解析，而 JSONL 永远不可能以 Codex TUI 输入提示符 `›` 结尾）。
2. **`AgentEventBroadcaster` 全局写锁串行化**
   - `src-tauri/src/agent/agent_event_broadcaster.rs`（L248-L390）使用一把跨全部会话共享的 `log_write_lock`，同时包裹文件写入以及整段 `DatabaseConfig::open()` 与 SQLite 写入操作。多会话并发输出时，所有会话的日志落盘与 DB 更新被强制串行排队。

---

## 3. 分批安全优化方案

### 第一批：纯低风险缺陷修复（优先实施，改善最直观）

#### 1.1 彻底打通 `memo` 链路并消除无意义重渲染

- **改造点**：
  1. `src/features/agents/message-stream/use-expand-timeline-entry.ts`：用 `useCallback` + ref 稳定返回回调引用；`src/features/agents/message-stream/use-agent-message-stream.ts`：用 `useMemo(() => ({ state, dispatch }), [state])` 稳定返回值。
  2. `src/features/agents/message-stream/output-source.ts`：`projectMessageStream`（`selection === "main"` 或 `"all"`）在 `state.entries` 不含 `turn_boundary` / `subagent_roster` 或过滤结果未变时尽量保持引用一致，或在 `AgentSessionViewInner`（`src/features/agents/session-pane/agent-session-view.tsx`）中用 `useMemo` 按 `state` 稳定构造投影 `state` 对象，且 `onMessageSent` 用 `useCallback` 稳定引用；给 `AgentComposer`（`src/features/agents/composer/agent-composer.tsx`）加 `memo`。
  3. `src/features/agents/message-stream/parent-output-stall.ts`：将「render 期比较 `trackedKey` 并同步 `setState`」改为仅存 `stalledForKey: string | null`，派生 `stalled = isTurnActive && stalledForKey === activityKey`，只在 3 分钟定时器到期时 `setStalledForKey(activityKey)`，彻底消除流式每帧同步双渲染与定时器抖动。
  4. `src/features/agents/message-stream/output-source.ts`：`closeEndedCollabLaunches` 未发生修改时直接返回原数组引用（要求调用方不原地 mutate），消除 `HYDRATE` $O(N^2)$ 拷贝。
  5. 单窗口 `allSessions` 保引用合并与组件隔离：
     - 在 `src/app/single-window/use-single-window-workbench.ts` 刷新 `allSessions` 时，按 `sessionId` 对上一批快照做浅比较合并——所有展示/状态字段相等的条目复用旧对象引用；针对单窗口侧栏不展示 `latestOutput` 的场景，避免仅因隐藏会话输出预览变动使所有未变会话和池内工作区重新渲染（注意保留 `attention` / `status` / `isTurnRunning` / `issueStatus` / `title` 等字段实时更新）。
     - 在 `src/features/agents/single-window/use-single-window-session-actions.tsx` 中对池内各 `sessionId` 缓存稳定的 `SessionWorkspaceEntry` 与 `toolTabs`，单会话状态变化时不重建其余会话对象。
     - 为 `SingleWindowSidebarSessionRow`、`ProjectTerminalHostPane`、`ProjectTerminalsActivity`、`ProjectTerminal`（对其 `transport` 加 `useMemo`）、`SingleWindowTransitionalViews` 补齐 `React.memo` 隔离。
- **验证点**：
  - 单元测试锁定：任一会话列表刷新或某一条消息流变化时，其它常驻 `MessageCard` / `SessionWorkspacePane` / `ProjectTerminal` 不触发重渲染；`useParentOutputStalled` 不会在文本增长时反复重置 stall 判断之外的组件重渲染。

#### 1.2 修补隐藏终端 `isActive` 透传、状态栏门控与异步命令化

- **改造点**：
  1. `src/features/agents/session-workspace/session-terminal-tab.tsx` 接收 `isActive` 并透传给 `<ProjectTerminal isActive={isActive} ... />`；调用方（`use-single-window-session-actions.tsx` / `SessionWorkspaceTabs` / 多窗口兼容处）传入 `isCurrent && activeWorkspaceTab === tabId`。
  2. `src/features/terminals/project-terminal.tsx` 将 `isActive` 透传给 `<TerminalSurface isActive={isActive} ... />`。
  3. `src/features/terminals/project-terminal-status-bar.tsx`：
     - 引入 `useWindowFocus()` 与页面可见性门控，仅 `isActive && isWindowFocused && document.visibilityState === "visible"` 时启动 2s cwd 轮询；重新激活时立即补拉一次并做在途去重（上一轮 `readProjectTerminalCwd` 未结算时不叠加）；
     - 同一 `projectId` 已有 `listProjectTerminalShortcutCommands` 缓存或请求在途时不重复发起请求。
  4. 后端 `src-tauri/src/features/project_terminal/commands.rs` 与 `src-tauri/src/features/agent_session/tui_terminal_commands.rs`：将涉及 `lsof`、SQLite、文件读写、PTY spawn/close 的 command 转为 `async fn` + `tauri::async_runtime::spawn_blocking`（同步按 [性能与并发规范](../../standards/performance.md) §1 自检；纯内存快速查找/写入保持轻锁无阻塞）。
  5. `src-tauri/src/agent/pty_session_manager.rs`：macOS `read_cwd_for_pid` 优先通过原生系统调用（如 `libc::proc_pidinfo` `PROC_PIDVNODEPATHINFO`）读取进程 cwd，失败时再回退 `lsof`，彻底消除每 2s fork/exec `lsof` 的进程开销。
- **验证点**：
  - 终端切换或窗口失焦时 `read_project_terminal_cwd` 立即停表且 `TerminalSurface` 同步执行 `becomeHidden` 与 WebGL 卸载；Rust 单测覆盖 macOS `read_cwd_for_pid` 原生路径获取有效工作目录。

#### 1.3 前端原生事件监听单例化（$O(N) \to O(1)$）

- **改造点**：
  1. `src/features/agents/message-stream/agent-stream-events.ts`：模块级维护单次 `listen("agent-session-stream-event")` 与按 `projectId:sessionId` 分组的监听器 `Map<string, Set<Handler>>`，仅在首条订阅进入时建立原生监听、全部退订时释放。
  2. `src/features/agents/agent-terminal-events.ts`：同理维护模块级单次 `listen("agent-session-terminal-output")`，按 `projectId:sessionId` 精准路由（零遍历无关终端）。
  3. `src/shared/window/use-window-focus.ts`：改为模块级 `useSyncExternalStore` 单例状态源，整个窗口只注册 1 次 `getCurrentWindow().onFocusChanged()`。
  4. `src/features/terminals/terminal-drag-drop.ts`：改为模块级单次 `getCurrentWebview().onDragDropEvent()` 分发，仅检查当前可见且非 disposed 的终端宿主 `getBoundingClientRect()`。
- **验证点**：
  - 已有测试环境（含 `listen` / `onFocusChanged` mock）确认多组件同时挂载只注册 1 条全局原生监听，且退订最后一个订阅者后正确 unlisten，无测试泄漏。

---

### 第二批：消除隐藏 JSON 会话后台渲染与高频列表风暴（核心治本项）

#### 2.1 隐藏 JSON Session 暂停后台 Markdown / DOM 重渲染，切回增量补齐

- **改造点**：
  1. 向 `useAgentMessageStream` 传入 `isActive`（单窗口下 `isCurrent = isActivityVisible && workspace.sessionId === currentSessionId`）：
     - 当 `isActive === false` 时：
       - **不卸载组件**，保留已有 DOM 与滚动位置；
       - 收到高频 `timeline` / `usage_updated` 等展示类事件时跳过 `rAF` 批处理与 `dispatch`，仅标记 dirty / 保留游标；
       - **必须保留轻量控制状态更新**：处理 `turn_started` / `turn_completed` / `turn_failed` / `turn_canceled` / `permission_requested` / `permission_resolved`（以及不触发卡片重构的 `turnStatus` / `pendingPermissions` 更新），确保 `AgentComposer` 的 `queuedFollowUp`（`src/features/agents/composer/use-agent-composer.ts` L332-L342）在隐藏期 turn 结束时仍能按预期自动发出；
     - 当 `isActive` 从 `false` 切回 `true` 时，自动调用既有的 `readAgentTimeline({ projectId, sessionId, sinceLogOffset })` 增量补齐离开期间漏掉的时间轴，若 `resetRequired` 则回退全量重水合。
  2. `SubagentActivityGroupCard`（`src/features/agents/message-stream/subagent-activity-card.tsx`）与 `SessionSubagentTabView`（`src/features/agents/session-workspace/session-subagent-tab-view.tsx`）接入 `isActive`：隐藏态下暂停 1 秒 `nowMs` `setInterval`，重新可见时立即 `setNowMs(Date.now())` 刷新耗时。
  3. `AgentMessageStreamView`（`src/features/agents/message-stream/agent-message-stream.tsx`）在 `isActive === false` 时跳过自动贴底的 `scrollHeight` 读取与 `measureNav` `rAF` 测量；切回可见时已由 `useMessageStreamReturnScroll` 与 `ResizeObserver` 负责对齐。
  4. 对齐 `use-agent-message-stream.ts` 的 `MAX_CACHED_SESSIONS` 淘汰策略与实例池一致（或按需调高/对池内会话豁免淘汰），消除「运行会话 > 5 个时每帧互逐 cache」的问题；并优化 `coveredLogOffset` 为仅在追加有 `logOffset` 项时 $O(1)$ 递增记录，避免每次全量扫描 `entries`。
  5. **可选进阶（若隐藏会话跨 IPC 大正文事件仍造成序列化压力）**：仿照 PTY `subscribe_project_terminal_output` 模式，为 `AgentEventBroadcaster` 增加按 `sessionId` 的可见流订阅，隐藏 JSON 会话只发送极轻量的控制事件（`turn_*` / `permission_*`）而跳过大段正文 `timeline` 跨进程 IPC，切回时从日志文件增量读取。
- **防回归验证点**：
  - 隐藏运行中 JSON 会话存在 `queuedFollowUp` 时，turn 结束后仍能自动触发 follow-up 提交；
  - 隐藏期间产生的新消息、工具调用、审批请求，切回 `isActive = true` 后立即通过增量 `sinceLogOffset` 完整补齐，无丢失或重复。

#### 2.2 单窗口列表去噪 + 后端锁与读路径减负

- **改造点**：
  1. `src/app/single-window/single-window-global-issues-board.tsx`：订阅 `AGENT_SESSION_LIST_CHANGED_EVENT` 时按 `event.reason` 过滤，忽略 `session_stream_updated`、`tui_processing_duration`、`session_title_updated` 等不会改变 Issue 状态或看板卡片的噪音事件。
  2. `src/app/single-window/use-single-window-workbench.ts`：对纯 `session_stream_updated` 拉长防抖（或仅在 `session_started` / `turn_grace_finalized` / `tui_hook_turn` / `session_title_updated` / attention / 删除完成等影响单窗口列表展示的事件上触发 `listAgentSessions(null)`），进一步降低全量拉取频率。
  3. 后端 `list_agent_sessions_with_order`（`src-tauri/src/features/agent_session/service.rs`）：
     - 将 `prune_broken_structured_standalone_sessions` 与 `prune_completed_over_limit` 写操作移出高频只读查询路径（改为在会话结束/启动/应用初始化等生命周期写操作时执行，或先做极廉价只读 `EXISTS` / `COUNT` 检查仅命中时才 `UPDATE`）；
     - `reconcile_running_session_attention` 跳过 `display_mode != "tui"` 的 JSON 会话（JSON 会话不会产出 Codex TUI 输入提示符 `›`），并直接使用已有查询行构造所需上下文，消除每个 running 会话额外的 N+1 `find_by_id`。
  4. 后端 `AgentEventBroadcaster`（`src-tauri/src/agent/agent_event_broadcaster.rs`）：将全局 `log_write_lock` 拆分为**按 `session_id` 的细粒度文件锁**，并把 `DatabaseConfig::open()` 与 SQLite 更新移出文件写锁临界区（且同一 broadcaster 或后台单线程可复用连接 / 批量节流写入），消除多会话并发输出时的串行阻塞。
- **验证点**：
  - Rust 全量单测与多会话并发广播/列表读取下 SQLite 不发生 `SQLITE_BUSY` 或串行堵死；TUI attention 自动检测与 completed 上限裁剪行为保持不变。

---

### 第三批：按需控内存（大数量终端与重型 Tab 减负）

#### 3.1 项目终端按需懒挂载

- **改造点**：
  - `src/features/terminals/project-terminals-activity.tsx`（L562-L581）：把 `terminalCards` 的渲染逻辑改为与 `mountedSessionTerminals` 一致的**首次选中懒挂载**（只为当前激活过或用户点击过的卡片挂载 `<ProjectTerminal>`，已挂载实例仍保持保活不卸载）；后端 PTY 仍可按既有 `ensureProjectTerminals` 逻辑管理，不因前端未激活而关闭或杀进程。
- **验证点**：
  - 打开含有多个配置终端的项目时，首屏仅挂载选中终端的 1 个 xterm 实例；切换到其他终端卡片时正常挂载并从日志/restore 缓冲区完整恢复历史输出。

#### 3.2 隐藏 Session 的 Monaco Tab 按可见态挂载

- **改造点**：
  - `SessionFileViewer`（`src/features/agents/session-workspace/session-file-viewer.tsx`）与 `SessionChangeDiff`（`src/features/agents/session-workspace/session-change-diff.tsx`）已在内存 cache 中保存文件内容并持久化阅读位置（`useEditorReadingPosition` / `useMarkdownPreviewReadingPosition`）。
  - 在 `SessionWorkspaceTabs`（`src/features/agents/session-workspace/session-workspace-tabs.tsx`）或子组件中传入 `isVisible = isCurrent && selectedTab === "file" | "changes"`：不可见时卸载 Monaco `Editor` / `DiffEditor` 实例以释放文本模型与 WebWorker 内存，保留 Tab 元数据与滚动缓存；重新切回可见时挂载并瞬间恢复原滚动行号。
- **验证点**：
  - 打开大文件 / Diff 后切到其他会话或切回消息流再切回，阅读行号与预览模式（源码 / Markdown 预览 / SVG 预览）准确还原。

---

## 4. 防 Bug 红线（明确禁止的做法）

1. **禁止强制淘汰或卸载运行中 TUI 会话与活跃项目终端的 xterm**：
   - 按 [TUI / 终端渲染架构](../../architecture-design/tui-terminal-rendering.md) §4.3，Codex 等 in-place TUI 在稳态后只发送 CUP 局部补丁，一旦卸载 xterm 再回放 2MB tail 会导致整屏空白只剩底下一行状态栏。应通过「正确透传 `isActive` 退订 live + 卸载 WebGL + 停轮询 + 懒挂载」把隐藏终端开销压到接近零。
2. **禁止在隐藏 JSON 会话期间吞掉 `turn_*` 与 `permission_*` 控制事件**：
   - `useAgentComposer`（`src/features/agents/composer/use-agent-composer.ts` L332-L342）依赖 `turnStatus` 离开 `running` 的水平触发来自动发送 `queuedFollowUp`；审批卡片依赖 `pendingPermissions` 同步。隐藏态优化只能暂停高频正文渲染与排版，不能丢失控制态收敛。
3. **禁止自动卸载 `SessionBrowserTab` 的 `<iframe>`**：
   - 卸载会导致内嵌页面导航历史、滚动与表单输入全部丢失。
4. **保持 WebGL 仅对当前唯一可见终端挂载**：
   - 严格遵循 [TUI / 终端渲染架构](../../architecture-design/tui-terminal-rendering.md) §4.2，不可在隐藏终端保留 WebGL 上下文，以免共享 `CharAtlasCache` 导致「一个花屏全家花屏」。
5. **保持双模式与契约兼容**：
   - 修改共享组件（`AgentsSessionPane`、`SessionWorkspacePane`、`TerminalSurface`、`ProjectTerminal`）及后端 command 时，不得破坏多窗口模式既有行为与全部测试。

---

## 5. 验证与门禁基线

每批落地前均需满足以下仓库门禁（详见 [AGENTS.md](../../../AGENTS.md) §5 与 [测试与验证策略](../../testing/strategy.md)）：

- **前端改动**：交审前必须执行完整 `bash scripts/check-frontend-gates.sh`（覆盖 `format`、`lint`、跨 feature 边界棘轮、`typecheck`、全量 `pnpm test`、改动分支覆盖率、`check-frontend-file-size.sh` 等）；涉及 CSS/DOM/交互行为时追加 `--with-browser`。
- **Rust 改动**：执行 `bash scripts/check-rust-gates.sh` 与全量 `bash scripts/run-cargo-filter.sh --lib-all`；修改 Tauri command / event / DTO 签名时同步核对 [Tauri Command 与 Event 契约](../../architecture-design/tauri-contract.md) 与 DTO 签名校验。
- **文档链接**：`node scripts/check-doc-links.mjs`。
- **零新增违规项**：零 `@ts-ignore` / `@ts-nocheck` / `eslint-disable` / 跳过测试；`git status --short` 无任务外残留。
