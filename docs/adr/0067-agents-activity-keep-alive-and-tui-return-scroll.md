# 0067. Agents Activity 保活与 TUI/归档返回滚动位置

> **状态补充**：[ADR-0072](./0072-remove-multi-window-mode.md) 移除旧多窗口壳层（`AppShell` / `ActivityRouter`）及孤儿 `AgentsActivity` 后，本 ADR 第 1 条与第 5 条中 TUI/归档保活宿主与删除清理触发点已迁移至单窗口宿主 `src/features/agents/single-window/single-window-sessions-pane.tsx`（经 `src/app/single-window/single-window-workbench-app.tsx` 保活挂载）与 `src/app/single-window/single-window-terminals-host.tsx`（及内嵌 `ProjectTerminalsActivity`）；第 2–4 条的返回滚动状态机、分级策略与写者代际清理机制继续有效。
>
> **状态补充（Issue #597）**：第 2–3 条返回滚动策略已按两项规则修订：(a) `resolveReturnScrollDecision` 与 `resolvePendingReturnScroll`（现 `resolveReturnScrollForSession`）不再因 `saved.wasTurnRunning === true` 在返回非运行态时强制滚底，仅返回时当前处于活跃运行态且无待确认权限/提问才定位到底部；(b) `resolveTuiScrollToBottomOnReturn` 保留 `TUI_TURN_HOOK_AGENT_TYPES`（`codex` / `grok` / `antigravity`）与无 Turn Hook（`claude` / `claude_code` / `opencode`，后端 `is_turn_running` 恒为 `false`）分级策略，双轨统一在只读、`attention === "requested"` 或非 `running` 进程态返回 `false`，无 Hook 分支额外对 `issueStatus === "review"` 与省略 `sessionStatus` 返回 `false` 并保留存活运行态 `undefined` 序号回退（已知边界：补齐对应 CLI 后端 Turn Hook 前，若无 Hook 会话仍处 `issueStatus === "running"` 或独立会话且 `attention === "none"` 时在终端内等待输入，PTY 心跳/状态栏重绘推进序号仍会触发滚底）。
>
> **状态补充（Issue #601）**：在 Issue #597 常驻运行态策略之上叠加一次性外部橘红切入滚底意图层（`src/features/agents/single-window/confirm-return-scroll-intent.ts`）：绿点维持现有常驻自动滚底；橘红待确认态（与 `src/features/agents/single-window/execution-card-model.ts` 的 `isExecutionCardConfirmStatus` 同源，含软待确认与硬阻塞）经工作台 `useConfirmReturnScroll`（`src/app/single-window/use-confirm-return-scroll.ts`）与 `useExecutionAttention`（`src/app/single-window/use-execution-attention.ts`）在全部外部切入入口（侧栏点击含已选中卡片、`OPEN_AGENT_SESSION_EVENT` 与 Issue/Code/Changes 跳转打开、其他导航页切回 Sessions、合并 `useDocumentFocus() && useWindowFocus()` 重聚焦）且于软待确认清零前下发递增 token，覆盖 JSON 消息流、非只读 Agent TUI 终端（隐藏/`catchingUp` 期不提前消费，只读归档忽略 token）及小队协作总览流（`src/features/agents/workflow-run/team-collab/use-team-collab-return-scroll.ts` 与 `src/features/agents/workflow-run/team-collab/team-collab-return-state.ts`，按 `runId` 持久化返回偏移）；切离旧 Session 时清理其与所属小队 Run/成员的未消费意图；消费后（软待确认变蓝或硬阻塞同 Session 切子 Tab 返回）与蓝点首次打开均保持阅读位置。
>
> **状态补充（Issue #39）**：为消除切卡 commit 期同步强制回流并压降常驻内存，在保留本 ADR 状态机语义与 `src/app/single-window/use-confirm-return-scroll.ts` 的 `useLayoutEffect` 时序前提下完成五项收敛：(a) **保活池与消息流缓存协同**：`src/features/agents/single-window/use-single-window-session-actions.tsx` 的 `MAX_CACHED_SESSION_VIEWS` / `MAX_HARD_CACHED_SESSION_VIEWS` 下调至 `3` / `5`；`src/features/agents/message-stream/message-stream-cache.ts` 保持 `MAX_CACHED_SESSIONS = 8`，`getCachedSessionState` 读命中刷新 LRU，新增 `syncProtectedMessageStreamSessionIds` 由 `src/features/agents/session-workspace/session-workspace-cache-store.ts` 的 `syncProtectedSessionWorkspaceIds` 联动，优先驱逐未受保护最旧项（全保护时回退全局最旧项）；(b) **后台 `HtmlPrototypeCard` 卸载**：`src/features/agents/message-stream/html-prototype-card.tsx` 消费 `useMessageStreamActive`，内联卡片键改为 `src/features/agents/message-stream/html-prototype-utils.ts` 的 `createInlineHtmlCardKey`（长度 + 双 32 位 FNV-1a 短键），`!isActive` 时阻断后台读取、注销 `window.message` 监听、`srcDoc`/`fullscreenSrcDoc` 置 `null`、卸载 `iframe` 并以 `html-prototype-card-placeholder` 保留已测量高度占位且隐藏全屏弹窗；(c) **4 处切回恢复单帧 `rAF` 与双帧延后 WebGL 重建**：新增 `src/features/agents/message-stream/return-scroll-geometry.ts`（`readScrollContainerMetrics` / `computeOffsetRestoreResult`，零写后读），`src/features/agents/message-stream/message-stream-return-scroll.ts`、`src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx`、`src/features/agents/workflow-run/team-collab/use-team-collab-return-scroll.ts` 的 `useLayoutEffect` 迁为 `useEffect` 并收口至单实例可取消 `rAF`；`src/features/terminals/terminal-visibility-frame.ts` 的 `createTerminalVisibilityFrameScheduler` 执行双帧恢复（Frame 1 尺寸测量与可见切换，Frame 2 启用/按需重建 WebGL；切离与页面隐藏保持同步卸载 WebGL），现专用于 `document.visibilitychange` 休眠恢复的双帧延后 WebGL 重建；因 `@xterm/xterm@6` 在 `display: none` 下卸载 WebGL 回退 `DomRenderer` 时 `WidthCache` 测得 `offsetWidth === 0` 会导致短暂乱码闪屏，`src/features/terminals/terminal-surface-return-scroll.ts` 的 `useTerminalSurfaceReturnScroll` 维持 `useLayoutEffect` 在首帧绘制前同步 `syncSize()` 与挂载 WebGL（并取消挂起的休眠恢复调度）；(d) **反向分页窗口与代码块延迟高亮**：拆分 `src/features/agents/message-stream/message-stream-simple-cards.tsx`，新建 `src/features/agents/message-stream/message-stream-render-window.ts`（初始 `48` 块、扩窗步长 `40` 块、前向触发阈值 `240px`、稳态收窄阈值 `96` 块）与 `src/features/agents/message-stream/use-message-stream-render-window.ts`（零估算高度，上滚精确 `delta` 锚定，贴底切离或稳态无非折叠选区收窄，历史偏移协同 `onNeedEarlierContent`）；`src/features/agents/message-stream/code-highlight-cache.ts`（上限 `200` 条 / `2_000_000` 字符、`DEFERRED_HIGHLIGHT_CHAR_THRESHOLD = 2_000`）配合 `src/features/agents/message-stream/message-code-block.tsx` 保留流式 150ms 节流写缓存，超长未命中首帧纯文本、`rAF` 异步高亮；(e) **工作区缓存分层裁剪与 xterm `scrollback` 分级**：维持 `20` 条轻量元信息与 Tab 布局，`src/features/agents/session-workspace/session-workspace-payload-trim.ts` 的 `trimHeavySessionWorkspacePayloads` 经 `syncProtectedSessionWorkspaceIds` 在切离非当前会话时释放 `fileTab.content`、单文件 `changeTab.diff` 与 `multiDiff.files[].diff` 并标 `needsRehydrate: true`（同步 `bumpMultiDiffGeneration`），切回激活 Tab 由 `src/features/agents/session-workspace/use-session-workspace-payload-rehydrate.ts` 静默重读；`src/features/terminals/terminal-xterm-options.ts` 导出 `PROJECT_TERMINAL_SCROLLBACK = 3_000`、`AGENT_TUI_TERMINAL_SCROLLBACK = 5_000` 与 `TerminalScrollbackProfile`（项目终端与 Session 内联/工具终端默认 `3_000`，`src/features/agents/session-pane/agent-tui-session-view.tsx` 传 `"agent-tui"` 为 `5_000`）。
>
> **状态补充（Issue #634）**：项目终端与全部 Agent TUI 会话统一改为「离底必保、贴底才跟」策略（取代上文 Issue #597 / #601 中的 TUI 分级返回与外部橘红切入消费分支；JSON 结构化消息流与小队协作总览流保持不变）：(a) `src/shared/terminal/terminal-view-state.ts` 持久化精确 `isAtBottom`，`resolveReturnScrollDecision` 与 `resolveHistoryScrollViewportY` 收敛为单参数——离底（`isAtBottom === false` 或存量缺省记录）一律恢复离开前 `viewportY`，贴底（`isAtBottom === true`）或无历史记录时定位到底部并跟随新输出；(b) `resolveViewportSnapshotToPersist` 在折叠态上报 `0` 时同时保留已记录的 `viewportY` 与 `isAtBottom`，`src/features/terminals/terminal-surface-return-scroll.ts` 在终端可见、已加载、非 `catchingUp` 且非对齐中时记录 macOS 多屏未聚焦滚动采样，并由 `canReconcileReturnViewport` 五重守卫门控重聚焦对齐；(c) 退场原 Agent TUI 分级返回策略模块及终端层 `confirmReturnScroll` / `scrollToBottomOnReturn` / `wasTurnRunning` 透传链路，同时保持 `AgentTuiSessionViewProps` 向上兼容。

## 状态

采纳（已执行）。

## 背景

Session 页面在 `tui` 展示形式下以 `TerminalSurface`（xterm.js）承载交互终端，已完成 Issue 则默认展示归档回看 `AgentTuiArchiveMarkdownView` 并可切换只读回看终端 `CompletedReviewTerminal`。此前存在三类导致切走再返回丢失阅读位置的缺口：

1. **顶层页切离卸载**：`ActivityRouter` 仅对 `ProjectTerminalsActivity` 做了 `keep-alive + hidden`，切离 `AgentsActivity` 或打开全局设置会整棵卸载会话实例池与 xterm 实例；切回重放 2 MiB 磁盘日志时，in-place TUI 行数变化且 `AgentTuiSessionView` 将 `surfaceEpoch` 拼入 `transportKey`，导致续接重挂载无法命中视口缓存。
2. **终端视口采样与状态机缺口**：未监听 `terminal.onScroll` 实时记录、`viewportYToPersist(0, 0, 0, 0)` 把真实滚到顶部 `0` 误判为折叠态丢弃、`TerminalViewState` 未记录 `wasTurnRunning`、`TerminalLivePipeline` 对已加载历史的非活跃会话每次仍走 `reset` 重放、`skipRewrite` 分支未按策略对齐返回视口、切回可见仍按相同行列调 `transport.resize` 引发多余重绘、未接入 `useWindowFocus()` 处理窗口失焦→聚焦、删除 Session 时未清理终端视口缓存。
3. **无 Hook TUI 与已完成回看未闭环**：`claude`、`claude_code`、`opencode` 等无 Turn Hook 的智能体无法通过 `isTurnRunning` 反映执行状态；已完成 Issue 归档页 `AgentTuiArchiveMarkdownView` 未记住滚动位置，`CompletedReviewTerminal` 未固定为非运行态保持位置。

## 决定

1. **`AgentsActivity` 首次访问后保活隐藏**：
   - `ActivityRouter`（`src/app/activity-router.tsx`）对 `AgentsActivity` 采用与 `ProjectTerminalsActivity` 一致的 `agentsMounted` + `<div className="activity-keep-alive-host" hidden={!isAgentsVisible}>` 常驻隐藏；`AppShell`（`src/app/app-shell.tsx`）打开全局设置时保持 `<ActivityRouter isHidden={isGlobalSettingsOpen} ... />` 挂载。
   - `AgentsActivity` 接收可选 `isActivityVisible`（默认 `true`），隐藏时停止侧栏与工作区轮询，并在外部传入新 `activeSessionId` 时同步选中项；`AgentsSessionPane` 以 `isCurrent = isActivityVisible && workspace.sessionId === currentSessionId` 控制会话活跃态；遵循 [ADR-0054](./0054-completed-review-interactive-resume.md) 第 8 条，`SessionWorkspacePane` 在已完成会话失去 `isCurrent` 时将 `completedReview` 重置为 `"archive"` 并卸载 `CompletedReviewTerminal`。
2. **共享终端视口状态与 `TerminalSurface` 返回滚动链路**：
   - 终端视口状态模块下沉至 `src/shared/terminal/terminal-view-state.ts`（`src/features/terminals/terminal-view-state.ts` 保留全量 re-export），新增 `wasTurnRunning`、`agentTuiTerminalViewKey(projectId, sessionId)`、`resolveReturnScrollDecision` 与带代际检查的 `createTerminalViewStateWriter` / `writeTerminalViewState` / `clearTerminalViewState`，并修正 `viewportYToPersist(0, 0, 0, 0) === 0`。
   - `TerminalLivePipeline` 追踪 `hasLoadedHistory`：对已加载历史且 `sequence` 未变的会话（含 `restoreResult.isActive === false`）跳过 `readSnapshot` 与 `reset`，在 `skipRewrite` 时调用 `reconcileReturnViewport` 对齐视口；`syncTerminalSurfaceSize` 记录 `lastSentSizeRef` 对相同 `rows`/`cols` 去重跳过 `resize`。
   - `terminal-surface-return-scroll.ts` 与 `TerminalSurface` 支持可选 `viewStateKey`（默认 `String(transportKey)`）与 `isActive`（默认 `true`），接入 `terminal.onScroll`（仅可见、聚焦、已加载且非 `catchingUp` 时落盘）、`useWindowFocus()` 失焦锁存/聚焦恢复、`isActive` `true → false` 同步落盘并退订 live。
3. **Agent TUI 分级返回策略与稳定键**：
   - `src/features/agents/session-pane/agent-tui-return-scroll.ts` 定义 `TUI_TURN_HOOK_AGENT_TYPES`（`codex`、`grok`、`antigravity`）：有 Turn Hook 能力时 `resolveTuiScrollToBottomOnReturn` 返回 `isTurnRunning`，完全对齐 JSON「消息流返回位置」（含离开运行、返回已结束滚到底）；无 Turn Hook 智能体（如 `claude`、`claude_code`、`opencode`）在 `sessionStatus === "running"` 时返回 `undefined`（回退按输出序号是否前进判定），非存活态返回 `false` 保持离开前视口。
   - `AgentTuiSessionView` 传 `isActive`、解析后的 `scrollToBottomOnReturn`（未传 `agentType` 时向后兼容 `isTurnRunning`）及不含 `surfaceEpoch` 的 `viewStateKey={agentTuiTerminalViewKey(projectId, sessionId)}`。
4. **已完成归档与只读回看终端滚动保持**：
   - 新建 `src/features/agents/session-pane/archive-review-scroll-state.ts`，按 `sessionId` 记录归档滚动偏移（clamp ≥ 0）与写者代际。
   - `AgentTuiArchiveMarkdownView` 接收可选 `isActive`（默认 `true`），经 `CompletedSessionReview` 传入 `isActive && !showingSession`（`SessionWorkspacePane` 传入 `isActive={isCurrent}`），结合 `useWindowFocus()` 与 `ResizeObserver` 在内容就绪（`ready` / `cards`）、`isActive` 切换、同 Session 切工作区 Tab（`0 → >0`）、切只读终端再回归档、窗口失焦聚焦、同实例切换 `sessionId` 及卸载重挂载时恢复 `scrollTop`；`clientHeight === 0` 或等待恢复期间不覆写有效偏移。
   - `CompletedReviewTerminal` 向 `TerminalSurface` 传递 `scrollToBottomOnReturn={false}` 与 `viewStateKey={`completed-review:${projectId}:${sessionId}`}`。
5. **Session 删除清理防 id 复用串用**：
   - 遵循 [ADR-0006](./0006-composer-draft-in-memory-cache.md)，`AgentsActivity.executeDeleteSession` 同步调用 `clearTerminalViewState(agentTuiTerminalViewKey(projectId, deletedSessionId))` 与 `clearArchiveReviewScrollState(deletedSessionId)`，递增对应写者代际，防止已挂载组件随后的卸载 cleanup 复活已删除会话状态。

## 后果

- 切顶层页面、切 Session、切工作区 Tab、切换只读回看与窗口失焦→聚焦时，Agent TUI 终端、项目终端与已完成归档视图均可稳定保留阅读位置，并避免隐藏期 WebGL 共享 atlas 串扰与后台无效轮询。
- 首次访问 `AgentsActivity` 后常驻内存保留该实例，受 `MAX_CACHED_SESSION_VIEWS = 5` 实例池上限约束（修订注记：已由顶部「状态补充（Issue #39）」下调为软上限 `MAX_CACHED_SESSION_VIEWS = 3` / 硬上限 `MAX_HARD_CACHED_SESSION_VIEWS = 5`）；所有位置状态仅存运行期内存、不改写 SQLite 与 Rust 后端契约。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 仅依赖 `AgentsActivity` keep-alive 而不建内存视口缓存与代际清理 | 同 Session 内切换工具 Tab 导致容器 `display: none` 归零、窗口失焦或自动续接递增 `surfaceEpoch` 重挂载时仍会丢位置；无法解决 `sessionId` 复用串用 |
| 对无 Turn Hook 智能体统一按 `isTurnRunning=false` 或一律滚到底 | 前者导致 `claude` / `opencode` 运行中切回不跟随新输出，后者导致非运行态查看历史被强制拉回底部 |
| 继续在 `AgentTuiSessionView` 复用 `transportKey` 作为视口缓存键 | `transportKey` 含 `surfaceEpoch`，自动续接重挂载后缓存键变化导致丢失滚动位置 |

## 代码事实来源

- `src/app/activity-router.tsx`、`src/app/app-shell.tsx`
- `src/shared/terminal/terminal-view-state.ts`、`src/shared/window/use-window-focus.ts`
- `src/features/terminals/{terminal-surface.tsx,terminal-surface-return-scroll.ts,terminal-live-pipeline.ts,terminal-history-writer.ts,terminal-surface-live-handlers.ts,terminal-surface-size.ts,terminal-view-state.ts}`
- `src/features/agents/agents-activity.tsx`
- `src/features/agents/session-pane/{agents-session-pane.tsx,session-workspace-pane.tsx,agent-tui-session-view.tsx,agent-tui-return-scroll.ts,archive-review-scroll-state.ts,agent-tui-archive-markdown-view.tsx,completed-session-review.tsx,completed-review-terminal.tsx}`
- `CONTEXT.md`、`docs/architecture-design/tui-terminal-rendering.md`
- `docs/adr/0006-composer-draft-in-memory-cache.md`、`docs/adr/0054-completed-review-interactive-resume.md`
