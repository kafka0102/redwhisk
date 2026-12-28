# RedWhisk 全屏跨窗口常驻待介入通知小组件与通知链路优化调研（2026-12-28）

> 调研日期：2026-12-28
> 源码基线：`HEAD = f606455f`（RedWhisk `0.0.23`，`tauri 2.11.2` / `tao 0.35.3` / `wry 0.55.1` / `tauri-plugin-notification 2.3.3` / `notify-rust 4.18.0` / `mac-notification-sys 0.6.15` / `objc2-app-kit 0.3.2`）
> 调研目标：分析全屏切窗场景下现有声音、Toast 与系统通知漏达根因，核实左侧 Session 菜单角标事实源与 Sub-agent 过滤机制，评估屏幕常驻待介入通知小组件的应用内实现与独立伴侣软件（协议打通）方案
> 关联文档：[Tauri Command 与 Event 契约](../architecture-design/tauri-contract.md)、[项目代码地图](../architecture-design/project-map.md)、[TUI Session 状态 Hook 调研](./tui-session-status-via-agent-hooks.md)、[性能与并发规范](../standards/performance.md)

## 结论摘要

**明确结论：现有通知漏达并非偶发问题，而是「前端默认静音与事件漏接 + Web Audio 后台挂起 + WKWebView 未禁用后台节流 + `tauri-plugin-notification` 桌面端实现缺陷」多层叠加所致；而「全屏跨 Space 可见、自定义屏幕角落、不点击不消失、与 Session 菜单数字 100% 同步、点击直达目标 Session」在应用内和独立伴侣软件中均可实现，建议先通过 1 小时 macOS 全屏 Space POC 闸门在方案 A 与方案 B 之间拍板。**

1. **现有声音、Toast 与系统通知漏达根因已全部实锤**：声音默认关闭且仅在 `turn_completed` 与 Workflow 状态更新时播放（漏掉权限审批、失败与全部 TUI 会话）；Web Audio 单例 `AudioContext` 未 `await resume()` 且在 `740ms` 后主动 `suspend()`，叠加 `src-tauri/tauri.conf.json:13-33` 未配置 `backgroundThrottling: "disabled"`；`tauri-plugin-notification 2.3.3` 在 macOS 桌面端实际调用已废弃的 `NSUserNotificationCenter`（经 `notify-rust 4.18.0` → `mac-notification-sys 0.6.15`），权限查询硬编码假返回 `Granted`、开发态强设发件人为 `com.apple.Terminal`、后台 `spawn` 吞掉发送错误、无点击回调且不支持 `removeActive`。
2. **RedWhisk 内部不误报 Sub-agent，准确性显著优于外部 Hook 工具**：四大结构化 Provider（Codex / Claude / Antigravity / Grok）、Broadcaster 生命周期兜底、TUI Hook 与 Workflow 节点抑制层均在协议与广播层将子代理与主 Turn 严格隔离；而 Open Vibe Island（`Octane0411/open-vibe-island`）通过 CLI Hook 监听终端进程生命周期，缺乏任务编排上下文，容易在多 Sub-agent 场景下提前触发提示。即时止血可利用其官方旁路环境变量 `OPEN_ISLAND_SKIP_HOOKS=1`（兼容别名 `VIBE_ISLAND_SKIP=1`）。
3. **与左侧 Session 菜单数字 100% 一致的前提，是建立后端单一事实源 `AttentionHub`**：当前 `workflowBridge.attentionBadgeCount` 的组成中，权限挂起集合 `pendingPermissionSessionIds` 仅在前端 React 内存聚合、软待确认未读集合（`unreadSoftConfirmSessionIds` / `softUnreadSyntheticIds`）完全靠前端快照 diff 维护，且叠加了前端 `projectScope` 视角。同时现有副窗口跳转入口 `OPEN_AGENT_SESSION_EVENT` 绕过了 `workflowBridge.handleOpenSessionById`，无法正确打开 Workflow 成员子会话或合成 `-run.id` 卡，必须一并收口。
4. **两条主力浮窗路线的取舍集中在 macOS 原生全屏 Space 覆盖行为**：
   - **方案 A（应用内升级既有 `session-monitor` 为 macOS 原生 `NSPanel` 悬浮小组件）**：复用仓库已开启的 `macOSPrivateApi: true`、已锁定在依赖树中的 `objc2-app-kit 0.3.2`、既有 `session-monitor` 副窗口及 `open_monitored_agent_session` 跳转链路，单包分发且跨平台复用 React UI，性价比最高；唯一需实机验证的风险点是 Regular App（带 Dock 图标且主窗口本身处于全屏 Space）的同进程 `NSPanel` 跨入其他 App 原生全屏 Space 是否零闪烁、零误切 Space。
   - **方案 B（内嵌或独立 `LSUIElement=true` Swift 原生伴侣 App + 本地 UDS Attention 协议）**：这是 Open Island、Raycast 等工具在 macOS 上穿透所有全屏 Space 最稳妥的系统级架构，常驻内存仅约 `20–35 MiB`（零额外 WKWebView 开销）、与主窗口崩溃重载完全隔离；且复用仓库现有 Unix Domain Socket 范式即可打通，可作为 App 内嵌 Helper 无感拉起，也可独立运行或开放生态。
5. **共享底座最先落地收益最高且零浪费**：原生音频提醒、全量待介入事件补齐（含权限审批、失败与 TUI 会话）、`backgroundThrottling: "disabled"`、后端 `AttentionHub` 与 Workflow 跳转路由修复，是方案 A 与方案 B 的 100% 共享前置工作。

---

## 一、需求拆解与 Open Island 误报根因对比

### 1.1 用户核心诉求清单

| 编号 | 核心诉求 | 验收含义 |
| --- | --- | --- |
| R1 | 全屏跨 Space 可见 | RedWhisk 最大化全屏后切到其他原生全屏 App 或桌面 Space，仍能立即看到提醒 |
| R2 | 自定义屏幕位置 | 不强制占用顶部刘海（灵动岛），支持左上角、右上角等预设位置与记忆拖拽位置 |
| R3 | 仅真正需要人工介入时出现 | 子代理中间进展或任务未达到阶段性完成时不打扰 |
| R4 | 不点击屏幕不自动关闭 | 无自动倒计时消失逻辑；点击空白折叠列表后常驻徽标仍保留，直至人工介入处理 |
| R5 | 数字与 Session 菜单角标 100% 一致 | 展示数字与左侧 `SingleWindowActivityBar` 的 Session 角标严格同步（如 2 → 1 → 0） |
| R6 | 点击直达目标 Session | 浮窗有 2 条通知时可展开列表，点击某条直接切回 RedWhisk 并打开对应 Session（含 Workflow） |

### 1.2 为什么 Open Island 会因 Sub-agent 频繁误报

根据 `Octane0411/open-vibe-island` 官方仓库说明与 Anthropic Claude Code Hooks 官方文档：

1. **架构原理**：Open Vibe Island 分为 4 个 Swift Package target：`OpenIslandApp`（SwiftUI/AppKit 灵动岛壳层）、`OpenIslandCore`（数据模型、Unix Socket 服务端 `BridgeServer` 与持久化）、`OpenIslandHooks`（被 Agent CLI Hook 调用的转发 CLI）与 `OpenIslandSetup`（环境写入工具）。
2. **误报根因**：
   - 外部灵动岛只能通过 Agent CLI 注入的 Hook（如 `SessionStart`、`PreToolUse`、`PermissionRequest`、`Stop`）经 Unix Socket 收到孤立生命周期载荷，缺乏工作台层的编排上下文（不知道某个进程是不是 Workflow 中间节点、是否只是主会话派生的一棵 Sub-agent 子树）。
   - Claude Code 官方区分了主对话轮次结束事件 `Stop` 与子代理结束事件 `SubagentStop`；而在独立子代理前导配置里声明的 `Stop` Hook 会自动映射为 `SubagentStop`，一旦外部 Hook 解析器或终端监听逻辑未能严格过滤子树/工作流节点，就会在多 Sub-agent 并发期间频繁弹窗提示。
3. **即时止血方案（旁路环境变量）**：Open Vibe Island 官方文档明确提供 `OPEN_ISLAND_SKIP_HOOKS=1`（及其兼容别名 `VIBE_ISLAND_SKIP=1`），设置后 `OpenIslandHooks` CLI 会直接退出而不转发事件。RedWhisk 可在设置页提供可选开关，在派生托管 Agent 子进程时注入 `OPEN_ISLAND_SKIP_HOOKS=1`，立即消除与 RedWhisk 自身的重复/误报通知。

### 1.3 为什么 RedWhisk 内部不会误报 Sub-agent（源码核实）

RedWhisk 通过「协议层显式隔离 + 广播层二次兜底 + Workflow 节点归口」三层机制避免子代理误报：

| 层次 / Provider | 关键源码位置 | 隔离与过滤机制 |
| --- | --- | --- |
| Codex App Server（结构化） | `src-tauri/src/agent/codex_app_server/session.rs:804-812`、`src-tauri/src/agent/codex_app_server/session.rs:933-1029` | 内部比对通知 `threadId` 与主会话 `thread_id`；子线程 `TurnStarted`/`TurnCompleted` 仅维护内部 `active_child_turns` 并发出 `SubagentRoster`（`Running`/`Ended`），绝不发出 `AgentStreamEvent::TurnCompleted` |
| Claude Streaming（结构化） | `src-tauri/src/agent/claude_streaming/session.rs:733-863`、`src-tauri/src/agent/claude_streaming/event_mapper.rs:141-155`、`src-tauri/src/agent/claude_streaming/event_mapper.rs:242-255` | 整轮主对话结束时 Claude CLI 才输出顶层 `type: "result"` 并映射为 `TurnCompleted`/`TurnFailed`；派生子代理的 `tool_result` 保持 `ToolCallStatus::Running`，结束/中断通过 `system/task_notification` 仅更新对应工具卡状态 |
| Antigravity ACP（结构化） | `src-tauri/src/agent/antigravity_streaming/event_mapper.rs:163-260`、`src-tauri/src/agent/antigravity_streaming/event_mapper_subagent.rs:177-199`、`src-tauri/src/agent/antigravity_streaming/subagent_tracker.rs:121-208`、`src-tauri/src/agent/antigravity_streaming/detached_continuation.rs:94-150` | 子会话通知经内部 `child_session_id` 分流并标记 `subagent_id`；子代理追踪仅发 `SubagentRoster`；主 `TurnCompleted` 仅在主 `session/prompt` 返回（带代际校验）或整棵对话树确认空闲后才发出 |
| Grok ACP（结构化） | `src-tauri/src/agent/grok_streaming/event_mapper.rs:160-240`、`src-tauri/src/agent/grok_streaming/event_mapper_subagent.rs:17-70` | `subagent_spawned` 将子会话 ID 记入内部集合，后续通知走子代理映射并打 `subagent_id`；`subagent_finished` 仅发 `SubagentRoster(Ended)`；`TurnCompleted` 仅由主 prompt 返回触发 |
| Broadcaster 兜底层 | `src-tauri/src/agent/broadcaster_lifecycle.rs:106-152` | 内部 `timeline_item_indicates_active_work` 与 `turn_running_from_stream_event` 显式忽略带 `subagent_id` 的流事件与 `CollabAgent` 工具卡，防止子代理活动误翻转主会话 `is_turn_running` |
| TUI Hook 层 | `src-tauri/src/features/agent_session/tui_hook_turn.rs:306-389`、`src-tauri/src/features/agent_session/tui_hook_install.rs:20-87` | Antigravity TUI Hook 内部校验 `conversationId` 与 `rootConversationId`/已存 `provider_session_id` 并要求 `fullyIdle != Some(false)` 才结束 Turn；Codex/Grok Hook 安装清单不含 `SubagentStop`，Grok `Stop` 仅在 `reason` 缺省或为 `"end_turn"` 时结束 Turn |
| Workflow 节点归口 | `src/features/agents/session-notifications/use-agent-session-notifications.ts:253-258`、`src/features/agents/session-notifications/use-agent-session-notifications.ts:355-356` | Workflow 成员节点各自拥有真实 `sessionId`（`sessionKind === "workflow_node"`）；前端显式抑制其 `turn_completed` 与 `running -> closed` 通知，统一归口到 `WORKFLOW_RUN_UPDATED_EVENT`（保留 `permission_requested` 与 `crashed`） |

---

## 二、现有通知体系全链路诊断与优化方案

### 2.1 现有调用拓扑

```text
后端事件源
 ├─ 结构化 AgentEventBroadcaster（src-tauri/src/agent/broadcaster_control_events.rs:32-55, 85-97）
 │    └─ 仅提取 4 类事件并仅 emit_to("main", "agent-session-control-event")
 ├─ Workflow 运行态事件（src-tauri/src/features/workflow/engine/runtime_events.rs:92）
 │    └─ 全局 app_handle.emit("workflow-run-updated")
 └─ TUI Hook / PTY 心跳探测
      └─ 仅发 "agent-session-list-changed"（不发 "agent-session-control-event"）

前端单一挂载点：SingleWindowWorkbenchApp（src/app/single-window/single-window-workbench-app.tsx:158-163, 407-412）
 └─ useAgentSessionNotifications（src/features/agents/session-notifications/use-agent-session-notifications.ts:161-374）
      ├─ 声音：playNotificationSound()（仅 turn_completed 与 workflow intent，且受 notificationReminder 开关门控）
      ├─ 窗口聚焦（getCurrentWindow().isFocused()）→ 应用内 Sonner Toast（默认 3000ms，仅主窗口可见）
      └─ 窗口失焦 → requestUserAttention(Dock 弹跳) + @tauri-apps/plugin-notification sendNotification()
```

### 2.2 「声音 / Toast / 系统通知收不到（尤其切窗后）」的 12 条实锤根因

| # | 问题现象 / 机制 | 精确一手来源 | 影响 |
| --- | --- | --- | --- |
| 1 | 声音提醒**默认关闭** | `src/shared/i18n/i18n-constants.ts:87`（`DEFAULT_NOTIFICATION_REMINDER = false`） | 未手动开启设置前永远静音 |
| 2 | 声音触发事件**严重残缺**（与文案矛盾） | `src/shared/i18n/locales/zh.json:50` 写明「完成或需要用户确认时发出声音」，但 `src/features/agents/session-notifications/use-agent-session-notifications.ts:280-285` 仅在 `turn_completed` 播音（另有 `:331-333` Workflow 事件） | `permission_requested`（权限审批）、`turn_failed`、`running -> closed/crashed` 全程静音 |
| 3 | Web Audio 未 `await resume()` 且 `740ms` 激进 `suspend()` | `src/shared/audio/notification-sound.ts:12-15`、`src/shared/audio/notification-sound.ts:60-99`（未等 `resume()` 完成即调用内部函数 `scheduleTwoToneBeep` 排入 240ms 双音，且 `.catch(() => {})` 静默吞错） | 未经用户手势解锁时完全无声；空闲 740ms 后切后台，WKWebView 挂起音频渲染线程导致后台通知吞音或截断 |
| 4 | 全部 TUI 会话与 `attention === "requested"` **完全绕开通知链** | `src-tauri/src/features/agent_session/tui_hook_dispatch.rs:84-97`、`src-tauri/src/features/agent_session/active_time_heartbeat.rs:41-55`、`src-tauri/src/features/agent_session/active_time_heartbeat.rs:134-216` 仅广播 `agent-session-list-changed`；`src/features/agents/session-notifications/use-agent-session-notifications.ts:249-374` 未监听 `isTurnRunning` 下降沿或 `attention === "requested"` | Codex/Grok/Antigravity/Claude/OpenCode 的 TUI 会话结束或待确认时，角标会 +1，但声音、Toast、系统通知、Dock 弹跳全部为零 |
| 5 | 主窗口 WKWebView **未禁用后台节流** | `wry 0.55.1` 的 WKWebView 模块已支持将 `BackgroundThrottlingPolicy` 映射到 macOS 14+ `WKPreferences.inactiveSchedulingPolicy`（`None`/`Suspend`/`Throttle`），但 `src-tauri/tauri.conf.json:13-33` 未配置 `backgroundThrottling` | 全屏切走或窗口被完全遮挡后，WebKit 与 macOS App Nap 会节流/挂起 JS 定时器、异步 IPC 和 Web Audio |
| 6 | Toast 与系统通知**绝对互斥**，且 Toast 3 秒即灭 | `src/features/agents/session-notifications/use-agent-session-notifications.ts:386-411`（内部函数 `deliverNotification` 按 `isWindowFocused()` 严格二选一，且异常回落 `true`）；`src/shared/toast.ts:19-104` 默认 `duration: 3000`；`src/features/agents/session-notifications/agent-session-notification-transport.ts:65-81` 故意忽略 `300_000ms` 的 `intent.durationMs` | 切窗瞬间或看副屏时到达的事件只弹 3 秒 Toast 即消失，无历史且不发系统通知；IPC 异常时直接丢弃系统通知 |
| 7 | `tauri-plugin-notification 2.3.3` 桌面端**权限查询假返回** | `tauri-plugin-notification 2.3.3` 桌面端实现硬编码 `request_permission()` 与 `permission_state()` 恒返回 `Ok(PermissionState::Granted)` | 无法感知 macOS 系统级通知权限拒绝或 Focus 专注模式屏蔽，前端不会提示或降级 |
| 8 | `tauri-plugin-notification 2.3.3` macOS 走**已废弃 `NSUserNotificationCenter`** | 经 `notify-rust 4.18.0` → `mac-notification-sys 0.6.15` 的 ObjC 桥接层调用 `NSUserNotificationCenter`；dev 模式强设发件人为 `com.apple.Terminal`；`show()` 在后台异步任务中直接 `let _ = notification.show()` 吞掉全部错误；委托对象未实现 `userNotificationCenter:shouldPresentNotification:` | 开发态未给 Terminal 开通知权限即被静默丢弃；正式态错误无日志无兜底；macOS 系统默认 Banner 自动收起且受专注模式制约 |
| 9 | 桌面端**字段忽略、无点击回调且 `removeActive` 无注册** | `tauri-plugin-notification 2.3.3` 插件初始化仅注册 `notify`、`request_permission`、`is_permission_granted` 3 个 command；`src/features/agents/session-notifications/agent-session-notification-transport.ts:43-63` 传入的 `id`、`largeBody` 桌面端未消费，5 分钟后调用 `removeActive` 的错误被 `.catch` 吞掉，且全仓无任何通知点击监听器 | 系统通知无法点击直达对应 Session，且无法在用户处理后精确撤回对应条目 |
| 10 | **Dock 弹跳在原生全屏模式下不可见** | `src/features/agents/session-notifications/agent-session-notification-transport.ts:35-41` 调用 `getCurrentWindow().requestUserAttention(...)`，在 `tao 0.35.3` macOS 窗口实现中仅调用 `NSApp.requestUserAttention` | 用户处于其他 App 的原生全屏 Space 时，Dock 默认隐藏，几乎无法察觉弹跳 |
| 11 | Workflow 快照竞态吞事件 & 聚焦吞 `closed` | `src/features/agents/session-notifications/use-agent-session-notifications.ts:210-237` 与 `:312-316`（列表刷新先到达会预填 `lastWorkflowStatusByRunIdRef` 导致后续事件同状态去重丢弃）；`:449-453`（内部函数 `deliverSessionStatusNotification` 在 `closed` 且窗口聚焦时直接返回） | 偶发漏发 Workflow 提醒或会话关闭提醒 |
| 12 | 既有 `session-monitor` 浮窗为**无入口孤岛且无法覆盖全屏 Space** | `src/features/agents/session-notifications/session-monitor-preferences.ts:4-6` 硬编码 `false` 且全仓生产代码无任何 `openSessionMonitorWindow` 调用；`src-tauri/src/features/agent_session/session_monitor_commands.rs:76-96` 创建的是普通 `NSWindow`（`tao 0.35.3` 的 `set_always_on_top` 仅设 `NSFloatingWindowLevel = 3`，`set_visible_on_all_workspaces` 仅加 `CanJoinAllSpaces`） | 既无法在 UI 打开，即便打开后切到其他原生全屏 App 也会被隔离在原 Space 不可见 |

此外，单窗口架构下 `src-tauri/src/agent/broadcaster_control_events.rs:85-97` 将控制事件仅 `emit_to("main", ...)`；一旦主窗口 WebContent 进程崩溃重载（`src-tauri/src/webview_recovery.rs:465-496`），前端内存中的去重集合与快照边沿状态将全部清零。

### 2.3 现有通知链路立即可落地的共享底座优化（不依赖具体浮窗方案）

1. **声音播放迁至 Rust 后端原生音频**：macOS 上通过 `NSSound` 或 `AudioServicesPlayAlertSound` / `AudioServicesPlaySystemSound` 异步播放短促提示音（绕开 WebKit `AudioContext` 后台挂起与用户手势限制），同时统一触发条件涵盖 `turn_completed`、`permission_requested`、`turn_failed`、`crashed`、TUI `attention="requested"` 与 `isTurnRunning: true -> false`、Workflow `waiting_approval`/`failed`/`completed`；若短期保留前端播放，至少须先 `await audioContext.resume()` 并移除或拉长 `740ms` 的激进 `suspend()`。
2. **启用 `backgroundThrottling: "disabled"` 并按需防 App Nap**：在 `src-tauri/tauri.conf.json` 的主窗口（及未来的通知副窗口）配置 `backgroundThrottling: "disabled"`（Tauri v2 / `wry 0.55.1` 已原生支持 macOS 14+）；在后端存在活跃运行会话期间按需持有 `NSProcessInfo.beginActivity`（会话全空闲后释放，避免无谓耗电）。
3. **补齐 TUI 与 `attention === "requested"` 通知入口**：在后端状态变更汇聚处统一发通知意图，不再只依赖结构化流的 `agent-session-control-event`。
4. **系统通知通道纠偏（若继续保留作为兜底）**：放弃 `tauri-plugin-notification` 在 macOS 上的废弃 `NSUserNotificationCenter` 实现，改用原生 `UNUserNotificationCenter`（真权限检测、前后台呈现控制、`.timeSensitive` 突破 Focus、点击回调跳转 Session、按 `sessionId` 撤回）。

---

## 三、Session 菜单待介入角标（`attentionBadgeCount`）精确定义与单一事实源设计

### 3.1 现行精确计算口径

左导航栏 `SingleWindowActivityBar`（`src/app/single-window/single-window-activity-bar.tsx:37-69`）展示的数字来自 `src/app/single-window/single-window-workbench-app.tsx:249-253` 传入的 `workflowBridge.attentionBadgeCount`，由两段相加而成：

1. **真实活跃会话部分**：`useExecutionAttention`（`src/app/single-window/use-execution-attention.ts:471-480`）调用 `countExecutionSessions(visibleSessions, projectScope, attentionContext, hiddenProjectIds).confirm`（`src/features/agents/single-window/execution-attention.ts:52-88`）。
   - `visibleSessions` 已剔除 `hiddenSessionIds`（由工作流投影器归并隐藏的成员/子代理会话）。
   - `filterSessionsByProjectScope`（`src/features/agents/single-window/single-window-session-grouping.ts:55-68`）在 `projectScope === "all"` 时剔除 `hiddenInAll` 项目；在单项目模式下仅统计该项目。
   - `getSingleWindowSessionStatusTab`（`src/features/agents/single-window/single-window-session-grouping.ts:30-53`）排除 `backlog`/`planning` 与终态 `completed`/`cancelled`（或已归档独立会话）。
2. **合成工作流卡部分**：对于尚未创建 `anchorSessionId` 的主 Workflow Run，投影器生成负 ID 合成会话 `-run.id`（`src/features/agents/workflow-run/workflow-run-projection.ts:171-208`）；`useSingleWindowWorkflowBridge`（`src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx:199-225`）在同口径项目过滤下加上命中 `externalWaitingConfirmSessionIds` 或 `softUnreadSyntheticIds` 的 `-run.id` 数量。

### 3.2 六类待介入状态来源与清零规则表

| 类别 | 判定条件与源码位置 | 现状事实源位置 | 减少 / 清零条件 |
| --- | --- | --- | --- |
| 1. 硬待确认：权限审批 | `pendingPermissionSessionIds.has(sessionId)`（`src/features/agents/single-window/execution-attention.ts:52-60`） | **仅前端 React 内存**（`src/app/single-window/use-execution-attention.ts:223-256` 监听控制事件维护；后端虽有各 Provider 私有 `pending_permissions`，但未在 `AgentSessionHandle` 聚合暴露） | 仅当对应 `requestId` 收到 `permission_resolved` 且无剩余 pending；点击或获焦**不清**角标（仅停扫光） |
| 2. 硬待确认：Workflow 外部等待 | `externalWaitingConfirmSessionIds.has(displayId)`（`src/features/agents/workflow-run/workflow-run-projection.ts:276-286`） | **混合来源**：`run.status` 来自 SQLite（`waiting_approval`/`failed`），但「运行中且子会话有权限审批」依赖前端 `pendingPermissionSessionIds` | Run 离开 `waiting_approval`/`failed` 且无关联子会话 pending permission |
| 3. 软待确认：Turn 结束转空闲 | `prev.isTurnActivelyRunning && session.status === "running" && !turnRunning && sessionKind !== "workflow_node"`（`src/features/agents/single-window/execution-attention.ts:365-370`） | **前端内存快照 diff**（对比 SQLite `is_turn_running` 的 `true -> false` 边沿） | 切中该会话、失焦回焦且正选中该会话（`clearedByFocus`）、新一轮 Turn 启动或进入 `completed` |
| 4. 软待确认：`attention === "requested"` | `session.attention === "requested" && prev?.attention !== "requested"`（`src/features/agents/single-window/execution-attention.ts:371-372`） | **SQLite 持久化列**（TUI 提问对账、Codex 提示符心跳探测或前端命令写入） | 切中或获焦后乐观置 `"none"` 并调 `set_agent_session_attention` 落库（`src/app/single-window/use-execution-attention.ts:94-116`、`src/app/single-window/use-execution-attention.ts:182-197`），或后端清除 |
| 5. 软待确认：进入空闲 Review | `prev !== undefined && prev.issueStatus !== "review" && session.issueStatus === "review" && !turnRunning`（`src/features/agents/single-window/execution-attention.ts:373-376`） | **前端内存快照 diff** | 同类别 3 |
| 6. 软待确认：主 Workflow Run 完成边沿 | Run 从活跃态跃迁 `completed` 且关联 Issue 非终态（`src/features/agents/workflow-run/use-workflow-completion-attention.ts:74-227`） | **前端内存快照 diff**（正数 `anchorSessionId` 与负数 `-run.id` 分别追踪） | 点击卡片/交互调 `acknowledgeCompleted`、获焦切入该卡，或 Run 离开 `completed`/Issue 终态 |

### 3.3 事实源缺口、范围口径与 100% 同步架构

**现状 3 大缺口**：
1. `pendingPermissionSessionIds` 分散在各 Provider 句柄私有状态中，`AgentSessionHandle`（`src-tauri/src/agent/session_handle.rs:72-194`）和 `AgentSessionListItem`（`src-tauri/src/types/agent_session.rs:156-225`）均未暴露。
2. 软待确认的「未读/已读」集合及边沿快照完全存在于主窗口 React 内存，后端与副窗口无法独立计算。
3. 当前查看视角（`projectScope`、当前选中会话、窗口焦点）仅前端感知。

> **关键产品口径确认**：当主窗口切到单项目视图时，左栏角标仅统计该项目；全局悬浮小组件推荐默认按「全部未隐藏项目（扣除 `hiddenInAll`）」统计（或提供「跟随当前项目范围 / 全局」开关），并在 UI 明确区分，避免用户误判数字差异。在默认「全部项目」视角下，两者严格 100% 相等。

**两阶段 `AttentionHub` 演进设计**：

```text
阶段 1（最快零漂移落地）
  主窗口（useExecutionAttention + workflowBridge）
    ── 每次变化同步结构化 AttentionSnapshot ──► Rust AppState::AttentionHub
                                                   ├─► Tauri 事件广播给悬浮副窗口（方案 A）
                                                   └─► UDS NDJSON 推送给伴侣 App（方案 B）

阶段 2（完全后端权威，脱离 WebView 存活）
  AgentEventBroadcaster / WorkflowRuntime / TUI Hook / AgentSessionHandle::has_pending_permissions
    ── 直接写入状态与边沿 ──► Rust AppState::AttentionHub（单一事实源）
                               ├─► 主窗口（仅上报聚焦/选中/已读 ACK）
                               ├─► 悬浮副窗口 / 伴侣 App（实时收到快照与声音指令）
                               └─► 原生音频 / TrayIcon / UNUserNotificationCenter
```

`AttentionSnapshot` 建议最小载荷：
- `revision`: 单调递增版本号（防乱序覆盖）
- `badgeCount`: 当前口径待介入总数（与左栏角标严格同源）
- `items[]`: `{ sessionId, projectId, projectName, title, kind, urgency, summary, updatedAt, isSyntheticWorkflow }`

### 3.4 必须修复的点击直达路由缺口

现有跳转链为：`open_monitored_agent_session`（`src-tauri/src/features/agent_session/session_monitor_commands.rs:153-209`；其内部路由辅助函数 `resolve_monitored_session_target_window` 位于 `:211-223`，固定路由到 `"main"` 窗口）→ `unminimize()` / `show()` / `set_focus()` → `emit_to("main", "open-agent-session", { projectId, sessionId })` → 主窗口 `useSingleWindowSessionLifecycle`（`src/app/single-window/use-single-window-session-lifecycle.ts:262-272`）直接调用 `openSessionById`。

**缺陷**：该监听入口绕过了 `workflowBridge.handleOpenSessionById`（`src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx:316-346`），导致点击 **Workflow 成员子会话或合成 `-run.id` 会话** 时无法正确归并到主卡、展开成员 Tab 或调用 `acknowledgeCompleted`。改造时只需将事件消费入口统一收口到 `workflowBridge.handleOpenSessionById`，即可完整覆盖普通会话与 Workflow 会话直达及自动消数（2 → 1）。

---

## 四、屏幕常驻通知小组件实现方案全景调研

### 4.1 方案 A：应用内升级既有 `session-monitor` 副窗口为 macOS 原生 `NSPanel`（主选，需过 POC）

- **复用仓库既有资产**：
  - `src-tauri/tauri.conf.json:14` 已开启 `macOSPrivateApi: true`，`src-tauri/Cargo.toml:25` 已启用 `macos-private-api`；
  - `src-tauri/Cargo.lock` 依赖树已锁定 `objc2-app-kit 0.3.2`（无需强绑可能滞后的第三方封装，也可对比 `ahkohd/tauri-nspanel` v2）；
  - `src-tauri/capabilities/default.json:5` 已登记 `"session-monitor"`，`src/app/app-surface.ts:1-25` 与 `src/app/app.tsx:48-93` 已有透明副窗口分流，`src/features/agents/session-notifications/session-monitor-surface.tsx:12-38` 与 `src/features/agents/session-notifications/agent-session-monitor-button.tsx:26-30`、`src/features/agents/session-notifications/agent-session-monitor-button.tsx:224-255`（含内部窗口定位调整函数 `resizeDesktopMonitorWindow`）已具备基础形态。
  - 注意：`src-tauri/src/app_state.rs:103-122` 中销毁非 `"main"` 副窗口不会杀死后台 Agent 或终端。
- **macOS 原生 `NSPanel` 关键参数（经 `objc2-app-kit 0.3.2` 绑定核实）**：
  - 窗口类须为 `NSPanel`（而非普通 `NSWindow`）；
  - `styleMask`：`Borderless | NonactivatingPanel`（`1 << 7`）——确保点击展开列表时不激活主应用、不拉走当前全屏 Space；
  - `collectionBehavior`：`CanJoinAllSpaces (1 << 0) | FullScreenAuxiliary (1 << 8) | Stationary (1 << 4) | IgnoresCycle (1 << 6)` —— **严禁**与 `MoveToActiveSpace (1 << 1)` 混用，且不要把 `FullScreenAuxiliary (1 << 8)` 误写成 `FullScreenPrimary (1 << 7)`；
  - `level`：`NSStatusWindowLevel`（`25`），高于 `NSFloatingWindowLevel`（`3`）与全屏内容层；
  - `hidesOnDeactivate = false`（关键陷阱：`NSPanel` 默认 `true`，切到其他窗口即隐身）；
  - 浮现方式：调用 `orderFrontRegardless()` 而不抢焦点；用户点击某条 Session 时再通过 `open_monitored_agent_session` 主动激活 `"main"` 窗口切回 RedWhisk Space。
- **交互与防误关设计**：
  - 无自动隐藏定时器；`badgeCount > 0` 时在用户配置角落显示紧凑徽标胶囊（如红色圆点 + 数字 `2`）；
  - 点击胶囊原地展开待介入列表（不切 Space），点击空白仅折叠回胶囊而**不消失、不减数**；只有点进对应 Session（或显式点「已读」）才减数（2 → 1 → 0 自动收起）；
  - 位置设置：预设 4 角（左上 / 右上 / 左下 / 右下）+ 拖拽吸边微调，按显示器与安全区相对偏移持久化；同步补齐 `src-tauri/capabilities/default.json` 中副窗口所需的 `core:window:allow-*` 权限。
- **核心风险与跨平台表现**：
  - **macOS 风险**：当宿主进程处于 `NSApplicationActivationPolicy::Regular`（有 Dock 图标）且主窗口自身在原生全屏 Space 时，同一进程内的 `NSPanel` 跨入其他 App 的原生全屏 Space 在 macOS Sonoma / Sequoia 上存在已知边界兼容差异（需在 Phase 0 实机核验是否会偶发失显、闪烁或误切 Space）。
  - **内存开销**：额外常驻一个 WKWebView 副窗口约多占 `60–120 MiB`（可通过仅在 `badgeCount > 0` 时创建/显示缓解）。
  - **Windows / Linux**：Windows 可借助 `WS_EX_TOPMOST | WS_EX_NOACTIVATE`（无边框顶层非激活窗口）稳定覆盖无边框全屏窗口；Linux X11 可置顶，Wayland 受协议安全模型限制退化为托盘与系统通知。

### 4.2 方案 B：独立/内嵌 `LSUIElement=true` Swift 原生伴侣 App + 本地 UDS 协议

- **为什么 macOS 原生全屏工具普遍采用独立进程**：macOS WindowServer 对 `LSUIElement = true`（`ActivationPolicy::Accessory`，无 Dock 图标、无全屏主窗口包袱）的 `NSPanel` 具有最彻底的跨全屏 Space 支持，这正是 Open Island、Raycast 等常驻浮窗稳定覆盖所有原生全屏 App 的架构根源。
- **两种分发形态**：
  - **B1 内嵌 Helper（推荐）**：将轻量 Swift/AppKit 伴侣打包进应用包内部 Helper 目录，由 RedWhisk 后端自动拉起、心跳保活与随主进程退出清理，用户零额外安装感知（需同步更新 macOS 签名与公证脚本）。
  - **B2 独立伴侣软件 / 开放协议**：单独仓库发布与迭代，通过开放本地协议连接 RedWhisk，未来可扩展灵动岛形态、全局快捷键或聚合多个工作台。
- **本地通信协议评估与选型（对比 5 种 IPC）**：

| IPC 方式 | 双向控制 | 实时延迟 | 安全性 / 权限 | 与 RedWhisk 架构契合度 |
| --- | --- | --- | --- | --- |
| **Unix Domain Socket + NDJSON（推荐）** | 双向长连接 | 亚毫秒级 | `0600` 文件权限 + 随机 Token | **极高**（直接复用 `src-tauri/src/features/agent_session/tui_hook_socket.rs` 与 `src-tauri/src/features/workflow/gate_mcp/socket.rs` 成熟模式，且不引入 HTTP/GraphQL） |
| Localhost WebSocket / HTTP | 双向 | 毫秒级 | 端口占用与本地 CSRF/Token | 低（违背 `AGENTS.md` 不引入 HTTP REST 的约束） |
| macOS `DistributedNotificationCenter` | 弱单向广播 | 低 | 同用户进程可见，无强鉴权 | 低（不适合可靠双向快照与大载荷） |
| XPC (`NSXPCConnection`) | 双向强类型 | 亚毫秒级 | 系统级极高 | 中（签名/entitlement 绑死 macOS，无法跨平台扩展） |
| SQLite WAL 轮询 | 单向只读 | 高（轮询延迟） | 文件共享 | 低（缺乏事件实时性与点击回调通道，增加锁竞争） |

- **UDS Attention v1 最小消息协议草案**：
  - 端点：`~/.redwhisk/run/attention-v1.sock`（权限 `0600`）+ 同目录随机鉴权 Token 文件（`0600`）；
  - 设计原则：**Fail-open + 指数退避重连 + 全量快照幂等对账**（断线重连后 1 帧恢复 100% 数字一致，永不漏减或负计数）：

```json
// 客户端 -> 服务端（握手）
{"type":"hello","protocolVersion":1,"token":"<token>"}
// 服务端 -> 客户端（全量幂等快照）
{"type":"attention_snapshot","revision":42,"badgeCount":2,"items":[{"sessionId":102,"projectId":1,"projectName":"redwhisk","title":"修复鉴权","kind":"permission_requested","urgency":"urgent","summary":"请求执行命令","updatedAt":1735390000000,"isSyntheticWorkflow":false}]}
// 服务端 -> 客户端（新到达提醒，可选触发原生声音/脉动动画）
{"type":"attention_alert","revision":42,"sessionId":102,"urgency":"urgent","playSound":true}
// 客户端 -> 服务端（用户点击某条 Session 或手动标已读）
{"type":"open_session","projectId":1,"sessionId":102}
{"type":"dismiss_item","sessionId":102}
```

- **优缺点**：
  - 优势：100% 穿透所有 macOS 全屏 Space；内存仅约 `20–35 MiB`；与主窗口 WebView 彻底故障隔离；原生毛玻璃/动效手感最优，可自由切换角落胶囊与灵动岛形态。
  - 短板：引入 Swift/AppKit 第二技术栈（仅覆盖 macOS，Windows/Linux 仍需方案 A 或托盘）；增加构建签名公证和双端协议维护成本。

### 4.3 方案 C：Tauri 菜单栏状态图标（`TrayIcon` + 数字 Title）+ Dock Badge

- 通过为 `tauri` 开启 `tray-icon` feature 使用 `TrayIconBuilder`（macOS/Linux 原生支持 `set_title` 在图标旁展示数字）并结合 `window.set_badge_count(Some(count))` 同步 Dock 角标。
- **核心局限**：macOS 原生全屏 App 默认隐藏顶部菜单栏与 Dock，用户不移动鼠标到屏幕边缘就完全看不到，**无法单独满足 R1/R2/R4**；但开发成本极低（1–2 天），非常适合作为方案 A/B 的辅助常驻入口。

### 4.4 方案 D：升级为 macOS 原生 `UNUserNotificationCenter` 系统通知

- 替代 `tauri-plugin-notification 2.3.3` 的废弃 `NSUserNotificationCenter`，获得真实权限探测、`shouldPresent` 前台展示、`.timeSensitive` 穿透 Focus 专注模式、`didReceiveNotificationResponse` 点击直达 Session 及按 `sessionId` 撤回能力。
- **核心局限**：位置锁死系统右上角（不满足 R2）、默认 Banner 会自动收起且代码不能强制常驻（不满足 R4，需用户手动改系统 Alerts 样式）、无法展示同步数字胶囊与可展开多条待介入列表（不满足 R5/R6）。
- **定位**：作为用户暂时隐藏浮窗时的后台兜底通道优化，而非小组件主方案。

### 4.5 方案 E：对接 Open Island 等第三方灵动岛工具

- 优点：现成灵动岛 UI，无需维护浮窗渲染；
- 短板：受制于顶部刘海形态（不满足 R2）、不掌握 RedWhisk 内部 Workflow 合成卡与精确已读清零（不满足 R5/R6）、依赖第三方仓库协议变更。相比之下，RedWhisk 自身提供稳定 UDS 协议（方案 B）并在子进程可选注入 `OPEN_ISLAND_SKIP_HOOKS=1` 止血更加可控。

---

## 五、五套方案综合评估矩阵

| 评估维度 | 方案 A：内置 `NSPanel` 升级 `session-monitor` | 方案 B：内嵌/独立 `LSUIElement` Swift 伴侣 + UDS | 方案 C：`TrayIcon` + Dock Badge | 方案 D：原生 `UNUserNotificationCenter` | 方案 E：对接第三方灵动岛 |
| --- | --- | --- | --- | --- | --- |
| 全屏跨 Space 可靠性（R1） | 中–高（需 POC 验证 Regular App 边界） | **极高**（`Accessory` 系统级最佳） | 低（全屏隐藏菜单栏/Dock） | 中（受 Focus 与系统样式影响） | 高（受刘海位置约束） |
| 自定义屏幕位置（R2） | **完全支持**（4 角 + 拖拽记忆） | **完全支持**（4 角 + 拖拽 / 可选灵动岛） | 不支持 | 不支持（固定右上角） | 不支持（固定顶部刘海） |
| 不点击不消失（R4） | **完全支持**（无自灭，折叠保胶囊） | **完全支持**（无自灭，折叠保胶囊） | 仅被动图标 | 弱（默认 Banner 自动消失） | 部分支持 |
| 与菜单数字 100% 同步（R5） | **极易**（同进程 `AttentionHub`） | **极易**（UDS 全量快照幂等对账） | 极易（仅数字） | 不支持聚合数字卡片 | 困难（缺乏业务已读语义） |
| 展开列表并直达 Session（R6） | **完全支持**（复用 React 列表与跳转） | **完全支持**（原生列表 + UDS `open_session`） | 菜单可支持，交互较弱 | 单条点击回调（无多条常驻列表） | 需定制协议且不稳定 |
| 额外内存占用 | 约 `60–120 MiB`（副 WKWebView） | **约 `20–35 MiB`**（纯原生） | 极低（`< 5 MiB`） | 极低 | 依赖外部 App |
| 主窗口 WebView 故障隔离 | 共享主进程，独立 WebView 进程 | **完全独立进程隔离** | 后端常驻 | 后端常驻 | 完全隔离 |
| 跨平台覆盖 | **高**（macOS / Windows 共用 UI，Linux X11 可用） | 低（仅 macOS，他端需退回 A/C） | 高 | 高 | 仅 macOS |
| 构建/签名复杂度与估算周期 | 低–中（约 3–5 天，含底座） | 中–高（约 5–10 天，含 Helper 签名公证） | 低（约 1–2 天） | 中（约 2–3 天） | 低（但体验不可控） |
| 推荐定位 | **首选主方案（POC 通过即落地）** | **macOS 终极稳妥方案（POC 不达标启用）** | 配套低成本辅助入口 | 配套系统兜底通知升级 | 不推荐为主方案 |

---

## 六、推荐演进路线与最小可行性验证（POC Gate）

### Phase 0：1 小时决策闸门（决定方案 A 还是方案 B）

在当前仓库对 `session-monitor` 副窗口做最小原生 `NSPanel` 试验（使用 `objc2-app-kit 0.3.2` 加上 `NonactivatingPanel`、`CanJoinAllSpaces | FullScreenAuxiliary | Stationary | IgnoresCycle`、`NSStatusWindowLevel`、`hidesOnDeactivate = false`、`orderFrontRegardless()`），在目标 macOS 实机验证以下 **5 项必过用例**：

1. RedWhisk 全屏后切到另一个全屏 App（如 Chrome / 编辑器），浮窗是否立即且持续可见；
2. 在桌面 Space 与多个全屏 Space 间左右滑动切换，浮窗是否跟随无闪烁、不掉层、不消失；
3. 点击浮窗胶囊展开待介入列表，是否停留在当前全屏 App，不会误把画面拉回 RedWhisk Space；
4. 点击列表中某条 Session，是否平滑切回 RedWhisk 全屏 Space 并准确打开对应 Session（数字 2 → 1）；
5. 连续后台运行 30 分钟（触发 App Nap 或锁屏解锁）后产生新待介入事件，声音与浮窗是否秒级触达无丢包。

### Phase 1：共享底座建设（约 2–3 天，无论 A/B 均必做）

1. 将提醒音迁至 Rust 后端原生音频并补齐 `permission_requested`、`turn_failed`、`crashed`、TUI `attention === "requested"` 与 `isTurnRunning` 下降沿、Workflow 状态变化全口径触发；
2. 在 `src-tauri/tauri.conf.json` 主窗口（及副窗口）开启 `backgroundThrottling: "disabled"`，并按活跃会话生命周期按需持有防 App Nap Activity；
3. 在 `AppState` 引入轻量 `AttentionHub` 与统一 `AttentionSnapshot` 推送（先走阶段 1 前端同步确保零漂移，后续演进至阶段 2 后端权威）；
4. 将 `OPEN_AGENT_SESSION_EVENT` 消费入口收口到 `workflowBridge.handleOpenSessionById`，补齐 Workflow 成员与合成卡跳转；
5. （可选快捷止血）增加开关，在派生托管 Agent 子进程时注入 `OPEN_ISLAND_SKIP_HOOKS=1` 避免 Open Island 子代理误报。

### Phase 2：浮窗落地（二选一）

- **若 Phase 0 全部通过 → 方案 A**：升级 `session-monitor` 为常驻待介入小组件（支持 4 角预设 + 拖拽吸边记忆 + `badgeCount > 0` 自动浮现 + 不点击不消失 + 列表直达 Session + 可选顺带启用 `TrayIcon` 数字与 Dock Badge）。
- **若 Phase 0 暴露 macOS Regular App 全屏兼容瑕疵，或团队偏好更低内存与更强故障隔离 → 方案 B（内嵌 `LSUIElement` Swift Helper + UDS Attention 协议）**：在后端新增 `~/.redwhisk/run/attention-v1.sock` 协议服务（复用 `src-tauri/src/features/agent_session/tui_hook_socket.rs` 范式），交付轻量 SwiftUI/AppKit 悬浮伴侣（支持角落卡片与可选灵动岛双形态）。

### Phase 3：可选增强

- 将 macOS 系统通知升级为原生 `UNUserNotificationCenter`，作为用户临时隐藏悬浮窗时的兜底通道；
- 在浮窗展开列表中支持对简单权限审批一键跳转并定位到待确认卡片（后续按需评估浮窗内直接允许/拒绝）。

---

## 七、一手来源与参考索引

### 7.1 本地仓库源码基线（`HEAD = f606455f`）

- 窗口、构建与权限：`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/capabilities/default.json`、`src-tauri/src/lib.rs`、`src-tauri/src/app_state.rs`、`src-tauri/src/webview_recovery.rs`、`src/app/app-surface.ts`、`src/app/app.tsx`
- 现有通知与声音：`src/features/agents/session-notifications/use-agent-session-notifications.ts`、`src/features/agents/session-notifications/agent-session-notification-transport.ts`、`src/features/agents/session-notifications/agent-session-notification-rules.ts`、`src/features/agents/session-notifications/workflow-run-notification-rules.ts`、`src/features/agents/session-notifications/session-monitor-rules.ts`、`src/features/agents/session-notifications/session-monitor-preferences.ts`、`src/features/agents/session-notifications/session-monitor-surface.tsx`、`src/features/agents/session-notifications/agent-session-monitor-button.tsx`、`src/features/agents/session-notifications/session-monitor-commands.ts`、`src/features/agents/session-notifications/use-agent-session-monitor.ts`、`src/shared/audio/notification-sound.ts`、`src/shared/toast.ts`、`src/shared/window/use-app-window-focus.ts`、`src/shared/i18n/i18n-constants.ts`、`src/shared/i18n/locales/zh.json`、`src-tauri/src/features/agent_session/session_monitor_commands.rs`
- 角标与待确认事实源：`src/app/single-window/single-window-workbench-app.tsx`、`src/app/single-window/single-window-activity-bar.tsx`、`src/app/single-window/use-execution-attention.ts`、`src/app/single-window/use-single-window-session-lifecycle.ts`、`src/features/agents/single-window/execution-attention.ts`、`src/features/agents/single-window/single-window-session-grouping.ts`、`src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx`、`src/features/agents/workflow-run/use-workflow-completion-attention.ts`、`src/features/agents/workflow-run/workflow-run-projection.ts`、`src-tauri/src/agent/session_handle.rs`、`src-tauri/src/types/agent_session.rs`
- Sub-agent 隔离与 UDS 范式：`src-tauri/src/agent/broadcaster_control_events.rs`、`src-tauri/src/agent/broadcaster_lifecycle.rs`、`src-tauri/src/agent/codex_app_server/session.rs`、`src-tauri/src/agent/claude_streaming/session.rs`、`src-tauri/src/agent/claude_streaming/event_mapper.rs`、`src-tauri/src/agent/antigravity_streaming/event_mapper.rs`、`src-tauri/src/agent/antigravity_streaming/event_mapper_subagent.rs`、`src-tauri/src/agent/antigravity_streaming/subagent_tracker.rs`、`src-tauri/src/agent/antigravity_streaming/detached_continuation.rs`、`src-tauri/src/agent/grok_streaming/event_mapper.rs`、`src-tauri/src/agent/grok_streaming/event_mapper_subagent.rs`、`src-tauri/src/features/agent_session/tui_hook_socket.rs`、`src-tauri/src/features/agent_session/tui_hook_dispatch.rs`、`src-tauri/src/features/agent_session/tui_hook_turn.rs`、`src-tauri/src/features/agent_session/tui_hook_install.rs`、`src-tauri/src/features/agent_session/active_time_heartbeat.rs`、`src-tauri/src/features/workflow/gate_mcp/socket.rs`、`src-tauri/src/features/workflow/engine/runtime_events.rs`

### 7.2 本机依赖 Crate 一手源码（`src-tauri/Cargo.lock` 锁定）

- `tauri 2.11.2`（`WebviewWindowBuilder`、`TrayIconBuilder`、`BackgroundThrottlingPolicy`、`macos-private-api`、`tray-icon` feature）
- `tao 0.35.3`（macOS `set_always_on_top` → `NSFloatingWindowLevel`、`set_visible_on_all_workspaces` → `CanJoinAllSpaces`、`request_user_attention` → `NSApp.requestUserAttention`）
- `wry 0.55.1`（WKWebView `background_throttling` → macOS 14+ `WKPreferences.inactiveSchedulingPolicy`）
- `tauri-plugin-notification 2.3.3`（桌面端 `request_permission` / `permission_state` 硬编码 `Granted`、dev 模式 `com.apple.Terminal`、异步 `spawn` 吞错、仅注册 3 个桌面端 command）
- `notify-rust 4.18.0` 与 `mac-notification-sys 0.6.15`（默认经 `NSUserNotificationCenter` 发送通知，ObjC 委托未实现前台呈现回调 `userNotificationCenter:shouldPresentNotification:`）
- `objc2-app-kit 0.3.2`（`NSPanel`、`NSWindowStyleMask::NonactivatingPanel = 1 << 7`、`NSWindowCollectionBehavior::CanJoinAllSpaces = 1 << 0`、`MoveToActiveSpace = 1 << 1`、`Stationary = 1 << 4`、`IgnoresCycle = 1 << 6`、`FullScreenPrimary = 1 << 7`、`FullScreenAuxiliary = 1 << 8`、`NSFloatingWindowLevel = 3`、`NSMainMenuWindowLevel = 24`、`NSStatusWindowLevel = 25`）

### 7.3 外部官方一手文档与开源仓库

- Apple Developer Documentation：`NSPanel`、`NSWindow.StyleMask.nonactivatingPanel`、`NSWindow.CollectionBehavior`（`canJoinAllSpaces` / `fullScreenAuxiliary`）、`NSProcessInfo.beginActivity(options:reason:)`、`NSSound`、`AudioServicesPlayAlertSound`、`UNUserNotificationCenter`、`UNNotificationInterruptionLevel`、`WKPreferences.inactiveSchedulingPolicy`
- Tauri v2 官方文档与 `docs.rs`：`WebviewWindowBuilder`、`WebviewWindow::set_badge_count`、`WebviewWindow::request_user_attention`、`TrayIconBuilder`、`BackgroundThrottlingPolicy`
- Open Vibe Island（`Octane0411/open-vibe-island`）：四 target Swift Package 架构、Unix Socket `BridgeServer`、Fail-open 与 `OPEN_ISLAND_SKIP_HOOKS=1`（兼容 `VIBE_ISLAND_SKIP=1`）旁路环境变量
- Anthropic Claude Code 文档：Hooks 生命周期（`Stop` 与 `SubagentStop` 区分）
- `ahkohd/tauri-nspanel` 与 `ahkohd/tauri-macos-spotlight-example`（Tauri v2 macOS `NSPanel` 全屏覆盖参考实现）
- Microsoft Learn：Win32 `HWND_TOPMOST` 与 `WS_EX_NOACTIVATE`（Windows 无边框置顶非激活窗口参考）
