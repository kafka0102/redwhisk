# 0068. Antigravity ACP 子智能体发现、同进程订阅与输出来源隔离

## 状态

采纳（已执行）。

## 背景

[ADR-0063](./0063-antigravity-cli-and-acp-json-mode.md) 确立了 Antigravity 结构化模式通过长驻 `agy acp` 进程（ACP JSON-RPC 2.0 over stdio）接入，但 Antigravity 在执行期间拉起子智能体（`invoke_subagent`、多层嵌套子智能体及 `swarm` worker）时，会将每个子智能体记录在本机 `<config_home>/.gemini/antigravity-cli/conversation_summaries.db` 的独立 `conversation_id` 上，而非由 `agy acp` 在父会话流中自动转发。

参考 [ADR-0049](./0049-codex-subagent-output-source-on-timeline.md) 确立的「输出来源」产品契约，Antigravity `json` 会话需要让用户在同一条消息流与底部输出来源选择器中平级查看主智能体与各子智能体（含运行状态、角色名称与重开后的持久化筛选），同时避免：
1. 在 `SessionState` 持锁状态下同步发起子会话加载导致通知处理与权限交互死锁；
2. 子会话通知污染父会话正文缓冲、Token 用量、会话标题与模型/模式目录；
3. 续接旧会话时重复回填历史已结束子会话日志，或父 Turn 结束后仍活跃的子智能体无法被 `cancel_turn` 停止；
4. 会话空闲期持续轮询 SQLite 带来不必要的磁盘与 CPU 开销。

## 决定

1. **本机 DB 与 `transcript.jsonl` 只读发现（空闲零轮询）**：
   - `subagent_discovery::resolve_antigravity_cli_dir` 优先使用 `AntigravitySessionConfig.config_home` 定位 `<config_home>/.gemini/antigravity-cli`（缺失时回退 `HOME` / `USERPROFILE`），由 `provider_factory::start_antigravity_session` 透传 `request.config_home`。
   - `discover_descendants` 使用 `SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX` 与 `busy_timeout(200ms)` 打开 `conversation_summaries.db`，通过 `WITH RECURSIVE` 单条查询沿 `parent_conversation_id` 发现全部直接子会话、多层嵌套子孙（`depth < 16` 防环）及 `swarm` worker；结果排除根会话自身并按 `conversation_id` 去重。运行态判定规则：`killed` 为真时强制 `is_running = false`，否则 `status` 忽略大小写等于 `"CASCADE_RUN_STATUS_RUNNING"` 或 `not_fully_idle` 为真时 `is_running = true`。
   - `parse_transcript_subagent_roles` 只读解析父会话 `<cli_dir>/brain/<parent_id>/.system_generated/logs/transcript.jsonl`，扫描 `PLANNER_RESPONSE` 中 `invoke_subagent` 的 `Role` / `TypeName`（兼容双层 JSON 字符串解引号），并与后续包含 `"Created the following subagent:"` 的 `GENERIC` 步骤里的 `conversationId` 关联。
   - `SubagentWatcher` 默认轮询间隔 200ms（`DEFAULT_SUBAGENT_POLL_INTERVAL_MS`），通过 `Condvar` 仅在父 Turn 活跃或仍有运行中子智能体时轮询；父 Turn 结束时触发一次收尾扫描，空闲且无活跃子智能体时阻塞休眠（零轮询）。
2. **无锁同进程 `session/load` 订阅、`session/resume` 回退与单次加载**：
   - 对新发现的子会话 `C`，在短锁内通过 `SubagentTracker` 记入 `known_children`（每条会话句柄生命周期最多加载一次），调用 `AntigravityStreamMapper::register_child_session` 与 `bind_subagent_launch` 产出 `CollabAgent` 与 `SubagentRoster(Running)` 事件后**释放 `SessionState` 锁**，再在同一条 `AntigravityStreamingTransport` 上调用一次 `session/load`（15 秒超时，失败回退 `session/resume`）回放历史步骤并订阅实时通知。
   - 首次发现时已 `!is_running` 的极快子会话同样先执行一次 `session/load`（回退 `session/resume`）回放输出，随后补发 `SubagentRoster(Ended)`；已 `Ended` 子会话后续再次变为 `is_running` 时仅发出 `SubagentRoster(Running)`，不再重复调用 `session/load`。
3. **主/子 `params.sessionId` 隔离与非时间轴通知屏蔽**：
   - `AntigravityStreamMapper` 维护 `parent_session_id` 与 `child_sessions`（`set_parent_session_id`、`register_child_session`、`is_child_session`），命中已注册子会话或非空且不同于 `parent_session_id` 的通知路由到独立 `ChildStreamState`（`parent_session_id` 为空时保持单流兼容）。
   - 子流仅映射 `agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update` 并携带 `subagent_id: Some(child_id)` 进入统一时间轴；无显式 `messageId` 的连续正文按 `antigravity-msg-{child_id}-{seq}` 合并并在穿插工具/思考块后分段。
   - 对子会话的 `usage_update`、`session_info_update`、`user_message_chunk`、`available_commands_update` 严格忽略；`session_control::apply_catalog_notification` 对非父会话的 `config_option_update`、`current_mode_update` 严格忽略，不修改父会话 Token 用量、标题、模型、推理强度或模式目录。
4. **`CollabAgent` 绑定、并发关联与展示名优先级**：
   - `tool_detail::map_antigravity_tool_detail_with_name` 将 `name == "invoke_subagent"` 或 `title == "Run invoke_subagent"`（忽略大小写，按 `args` 后 `rawInput` 覆盖合并）映射为 `ToolCallDetail::CollabAgent`（展示名 `"invoke_subagent"`）。
   - `process_descendants` 优先按 `transcript.jsonl` 解析出的 `conversationId` 元数据匹配待绑定的父 `invoke_subagent` `toolCallId`（`transcript.jsonl` 尚未落盘时按 FIFO 回退），通过 `AntigravityStreamMapper::bind_subagent_launch` 回写 `receiver_thread_ids` 与 `prompt` 并在后续 `tool_call_update` 中保护已绑定字段；无父调用的嵌套子孙与 `swarm` worker 发出合成 `CollabAgent`（`call_id = "antigravity-subagent-{child_id}"`），全部子智能体在底部输出来源选择器中平级展示（对齐 [ADR-0049](./0049-codex-subagent-output-source-on-timeline.md)）。
   - `resolve_subagent_label` 严格按 `Role` → DB `title` → `TypeName` → DB `agent_name` → `None` 解析展示名（由前端回退「子智能体 N」与同名序号）。
5. **`cancel_turn` 取消与进程退出收口**：
   - `cancel_active_turn_runtime` 在 `mapper.is_turn_active()` 或 `active_subagents` 非空时向活跃子会话与活跃父会话发送 `session/cancel` 通知，为被取消的活跃子智能体立即发出 `SubagentRoster(Ended)` 并启用 2 秒防抖窗口（`CANCEL_DEBOUNCE_WINDOW`）防止 DB 未及时刷新造成瞬时回弹；父 Turn 已结束但仍有活跃子智能体时返回 `Ok(())` 并发出 `TurnCanceled { turn_id: None, reason: "canceled" }`；两者均为空时返回 `AgentSessionError::NoInterruptibleTurn`。
   - `attach_transport_handlers` 的进程退出回调与 `AntigravitySessionHandle::shutdown` 会停止（并 join）`SubagentWatcher`，为所有未结束的活跃子智能体补发 `SubagentRoster(Ended)`。
6. **续接旧会话的 `preexisting_idle` 基线**：
   - 当 `resume_session_id` 非空时，`SubagentTracker::seed_baseline` 在启动时刻扫描已有后代，将已处于 `IDLE` / `killed`（`!is_running`）的历史子会话记入 `preexisting_idle` 基线：不调用 `session/load`，不向时间轴回填旧日志；仅当其中某个子会话后续被唤醒为 `is_running` 时，以 `SubscriptionMode::ResumeOnly` 调用 `session/resume` 接入实时流并发出 `SubagentRoster(Running)`。

## 后果

- Antigravity `json`（`agy acp`）会话具备与 Codex 对齐的子智能体发现、实时/历史「输出来源」筛选与取消语义，覆盖并发 `invoke_subagent`、嵌套子孙与 `swarm` worker；`tui` 路径不受影响。
- 所有 `session/load` / `session/resume` 均在释放 `SessionState` 锁后执行，避免长锁阻塞入站通知与权限响应；空闲期零轮询控制了后台 I/O 与 CPU 占用。
- 发现与角色解析依赖本机 `conversation_summaries.db` schema 与 `transcript.jsonl` 步骤结构；若上游 `agy` CLI 调整本地存储格式，需集中更新 `subagent_discovery`。

## 代码事实来源

- `src-tauri/src/agent/antigravity_streaming/tool_detail.rs`：`map_antigravity_tool_detail`、`map_antigravity_tool_detail_with_name`、`merge_raw_input_and_args`。
- `src-tauri/src/agent/antigravity_streaming/event_mapper.rs`：`AntigravityStreamMapper`、`apply_tool_update_to_state`、`METHOD_SESSION_UPDATE`。
- `src-tauri/src/agent/antigravity_streaming/event_mapper_subagent.rs`：`ChildStreamState`、`PendingCollabLaunch`、`CollabLaunchState`、`set_parent_session_id`、`register_child_session`、`is_child_session`、`bind_subagent_launch`、`subagent_roster_event`、`on_child_notification`。
- `src-tauri/src/agent/antigravity_streaming/session_control.rs`：`open_session`、`resume_session_id_from`、`apply_catalog_notification`。
- `src-tauri/src/agent/antigravity_streaming/subagent_discovery.rs`：`resolve_antigravity_cli_dir`、`discover_descendants`、`parse_transcript_subagent_roles`、`resolve_subagent_label`、`DiscoveredSubagent`、`TranscriptSubagentMeta`。
- `src-tauri/src/agent/antigravity_streaming/subagent_tracker.rs`：`SubagentTracker`（`seed_baseline`、`drain_active_for_cancel`）、`process_descendants`、`PendingSubscription`、`SubscriptionMode`。
- `src-tauri/src/agent/antigravity_streaming/subagent_watcher.rs`：`SubagentWatcher`、`DEFAULT_SUBAGENT_POLL_INTERVAL_MS`、`start`、`notify_turn_started`、`notify_turn_finished`、`stop_and_join`。
- `src-tauri/src/agent/antigravity_streaming/session.rs`：`AntigravitySessionConfig`、`AntigravitySessionHandle`、`shutdown`。
- `src-tauri/src/agent/antigravity_streaming/session_runtime.rs`：`SessionState`、`attach_transport_handlers`、`cancel_active_turn_runtime`、`drain_ended_subagent_events`。
- `src-tauri/src/agent/provider_factory.rs`：`start_antigravity_session`。
- `src/features/agents/session-pane/agent-session-view.test.tsx`：Antigravity `json` 输出来源显示、切换、重挂载回 `All` 与无子智能体隐藏选择器用例。
- `CONTEXT.md`「子智能体」词条与 [agent-provider-protocol.md](../architecture-design/agent-provider-protocol.md)「Antigravity」小节。

## 替代方案

- **仅依赖父会话 ACP 流自动下发子智能体事件**：被拒绝，当前 `agy acp` 不自动向父会话传输广播未显式订阅的子会话历史与实时输出，且无法稳定携带 `Role` 元数据。
- **为每个子会话另起独立的 `agy acp` 进程**：被拒绝，不仅放大进程启动成本，还会破坏同一传输通道上的统一取消、状态跟踪与生命周期收口。
- **续接旧会话时对全部历史子会话全量调用 `session/load` 回填**：被拒绝，会造成持久化时间轴重复写入旧记录，与 [ADR-0049](./0049-codex-subagent-output-source-on-timeline.md) 从已落盘 timeline 日志恢复历史的约定冲突。
