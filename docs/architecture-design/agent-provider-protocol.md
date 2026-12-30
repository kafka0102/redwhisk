# Agent Provider 协议

RedWhisk 当前正式支持 `codex`、`claude`、OpenCode、Grok、DeepSeek Harness 与 Antigravity 六种 Agent provider。除 DeepSeek Harness 只有 json 外，其余均支持结构化（json）与交互式（tui）两路。json 路径分别是 Codex `codex app-server`、Claude `claude -p --output-format stream-json`、OpenCode `opencode run --format json`、Grok `grok agent stdio`（ACP）、DeepSeek Harness `dsh --profile acp`（ACP）与 Antigravity `agy acp`（ACP）。前端只消费统一的 session command 与（json 路径下的）`AgentStreamEvent`；provider 私有协议必须在 Rust `agent/` 层归一化或在 tui 路径下以交互式 PTY 呈现。

## 统一边界

`AgentSessionHandle` 是**结构化（json）**会话运行时抽象。Core service 负责持久化 session、启动/恢复、turn 状态和审计；provider 负责子进程协议、消息发送、取消及把私有输出映射为统一事件。

交互式（tui）会话不经 `AgentSessionHandle` 消息协议，而经 `PtySessionManager` + 终端 transport 命令/事件与前端 `TerminalSurface` 对接（见 [ADR-0022](../adr/0022-display-mode-runtime-transport.md)）。

```text
# displayMode 快照 = json
Composer / session UI
  → send_agent_message / cancel_agent_turn / respond_agent_permission
  → AgentSessionHandle
  → Codex app-server / Claude stream-json / OpenCode run --format json / Grok agent stdio / DeepSeek dsh --profile acp / Antigravity agy acp
  → AgentStreamEventEnvelope
  → message-stream reducer / timeline

# displayMode 快照 = tui
Agent TUI 会话视图 (xterm)
  → agent session 终端 read/write/resize/restore/subscribe
  → PtySessionManager + 交互式 CLI（descriptor.build_tui_command_snapshot）
  → 进程生命周期 → session closed / crashed / stopped
```

`agent_sessions` 保存跨重启所需的业务快照（含 **Session 展示形式快照** `displayMode`）；运行中的 handle、pending permission、事件序号、PTY 进程属于内存运行时状态，不能由前端伪造或直接更新。

## json / tui 分流

启动 Agent Session 时从 profile 读取 **Agent 展示形式**（`displayMode`），写入 session 快照后分流：

| 快照 | 传输 | 命令构造 | 前端主区 | 状态语义 |
| --- | --- | --- | --- | --- |
| `json` | 结构化 provider（Codex app-server / Claude stream-json / OpenCode run --format json / Grok agent stdio / DeepSeek `dsh --profile acp` / Antigravity `agy acp`） | `build_launch_command_snapshot` 等 structured 路径 API | 消息流 + composer | turn / 权限 / timeline |
| `tui` | 交互式 PTY（`PtySessionManager`） | `build_tui_command_snapshot(raw, mode, dangerous)` | Agent TUI 会话视图（xterm） | 进程级（exit / 重启 reconcile） |

规则：

1. 会话存续期只认 **Session 展示形式快照**，不回读 profile 当前 `displayMode`。
2. TUI 命令**不得**注入 structured 专属参数（Codex 无 `app-server`；Claude 无 `stream-json` / `-p` / `--print` / `--output-format`）。
3. mode / dangerous 映射由 descriptor 按 provider 交互式 CLI 语义处理；service / command 不按 `agentType` 散落 match。
4. codex/claude/opencode/grok/antigravity 都可以 json 与 tui 启动。OpenCode json 使用 `opencode run --format json`；Grok json 使用 `grok agent stdio`（ACP，见 [ADR-0047](../adr/0047-grok-structured-json-mode.md)）；Antigravity json 使用 `agy acp`（ACP，见 [ADR-0063](../adr/0063-antigravity-cli-and-acp-json-mode.md)）。displayMode 默认 `json` 且可切换（ADR-0047 后 Grok 不再锁定 `tui`）。DeepSeek Harness 只有 json，不能切到 tui；结构化进程是 `dsh --profile acp`（见 [ADR-0048](../adr/0048-deepseek-harness-acp-not-sdk.md)）。它的 `agent_message_chunk` / `agent_thought_chunk` 是已提交块，不提供逐字增量。`usage_update` 的 `used` / `size` 是上下文窗口占用，没有输入/输出/缓存数据时不写入 Session Token 消耗。
5. 运行中不得热切换 displayMode。

### TUI 命令映射要点（descriptor）

- **Codex TUI**：`full-access` / `full-auto` /（未知 mode 且 `dangerous`）→ `--dangerously-bypass-approvals-and-sandbox`；`auto` → `--ask-for-approval on-request --sandbox workspace-write`；`read-only` / `read_only` → `--ask-for-approval on-request --sandbox read-only`；已知 mode 优先于 `dangerous`；不重复已有 flag；trim 路径。
- **Claude TUI**：已有 `--permission-mode` 则保留；`full-access` 或 `dangerous` → `--permission-mode bypassPermissions`；`plan` / `acceptEdits` / `auto` 映射对应 permission-mode；trim 路径。
- **OpenCode TUI**：trim；`full-access` 或 `dangerous` → 追加 `--auto`；不注入 `run` / `--format`。
- **Grok TUI**：trim；`full-access` 或 `dangerous` → 追加 `--always-approve`；不注入 `-p` / `--output-format` / `agent stdio` 等结构化参数。
- **Antigravity TUI**：已有 `--dangerously-skip-permissions` 或 `--mode` 时保留原参数；`dangerous` 或 `full-access` → 追加 `--dangerously-skip-permissions`；`accept-edits` / `auto` / `plan` → 追加 `--mode <mode>`；其余原样 trim；不注入 `acp` / `-p` / `--output-format`；模型参数 `--model`；续接命令 `agy -r <id> [原 snapshot 其余参数]`。
- **TUI 首条 prompt**：codex/claude/grok 以位置参数注入；opencode 用 `--prompt`；antigravity 用 `-i`（`InteractivePromptFlag`）；其它/未知回退为 PTY register 后 stdin + `\r`（ADR-0022 / ADR-0063）。

## Session 生命周期 seam（displayMode）

运行时传输选择集中在 `features/agent_session/lifecycle`：

| 意图 | 入口 | 真相来源 |
| --- | --- | --- |
| 启动分流 | service start* → `runtime_transport_from_raw(profile.display_mode)` 后持久化为 session 快照 | profile → session 快照 |
| inject | `lifecycle::inject_prompt(session.display_mode, …)` | **仅** session 快照 |
| timeline 观察 | `lifecycle::read_timeline_for_session` | **仅** session 快照；tui 不返回 structured timeline |
| archive | `build_issue_session_archive(..., display_mode)`（[ADR-0023](../adr/0023-tui-issue-archive-plain-text.md)） | session 快照 |
| UI 能力 | `descriptor.ui_capabilities()` → `list_agent_models.capabilities` | provider descriptor，前端不维护静态双表 |

禁止：用 `pty_sessions.contains` / registry membership **选择**传输层；membership 只表示进程是否仍在。

新增支持 `tui` 展示形式的 Provider 时，除接入命令构造与生命周期外，还须同步核查以下挂载点：

- `src-tauri/src/features/agent_session/tui_provider_session_capture.rs`（启动异步捕获与缺失 `provider_session_id` 单次补查）
- `src-tauri/src/features/agent_session/log_path.rs`（Issue 完成归档读取本机会话记录及终端回退清理）
- `src-tauri/src/features/agent_session/display_mode_switch_backfill.rs`（`tui → json` 展示形式切换轮次回填，并透传补查后的 `provider_session_id`）

## Provider 差异（structured / json）

| 项目      | Codex                                                         | Claude                                                  | Grok                                                             |
| --------- | ------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------- |
| 进程协议  | `codex app-server`，stdio 上 NDJSON JSON-RPC                  | `claude -p --output-format stream-json`，NDJSON 单向流  | `grok agent stdio`，stdio 上 ACP JSON-RPC 2.0（长驻）            |
| 会话模型  | 持久 app-server session，维护 `threadId` / 当前 turn          | 单轮子进程；后续消息用 `--resume <session_id>` 续接     | 持久 ACP session，`sessionID` 经 `ThreadStarted` 回流             |
| 权限      | server→client request；前端经 `respond_agent_permission` 回复 | stream-json 没有等价 request/response 审批通道          | ACP `session/request_permission`（阻塞式反向请求，须写回）        |
| 模型/模式 | 通过 provider 请求与通知同步                                  | 由 Claude provider 能力与配置决定；第三方模型列表可只读 | 仅启动期 `agent -m` 透传；会话内切换未启用                        |
| 输出      | JSON-RPC notification 映射 timeline                           | SDKMessage 流映射 timeline                              | ACP `session/update` 映射 timeline                                |

因此，不能把 Codex 的 JSON-RPC、权限卡片、thread 字段或 effort 假定为所有 provider 都具备。**json 快照**不得为 Claude/Codex 回退重建 xterm 渲染链路；**tui 快照**则必须使用交互式终端主区，不得混用 structured composer / 权限卡。

### ACP 反向请求（Grok / DeepSeek / Antigravity）

ACP 的审批是**阻塞式反向请求**：agent 发 `session/request_permission` 后一直等客户端写回结果，客户端不回，整轮就永久挂住（真机现场：`permission_requested` 之后不再有任何输出，会话停在 `tool_call` + `status: running`）。

- 参数归一与一次性选项在 `src-tauri/src/agent/acp_permission.rs`：按 option `kind`（`allow_once` / `reject_once`）选取，不依赖各 provider 的 optionId 字面量。
- provider 的 `transport` 负责把 server→client 请求转给 handler，并用同一个 `id` 写回 `result` / `error`。**禁止静默丢弃**：未支持的方法要回 JSON-RPC error，让 agent 立即失败并告知模型。
- 策略：profile 为 dangerous 或 mode 为 `full-access` 时自动回一次性允许，不弹卡（Grok 对应启动参数 `--always-approve`，Antigravity 对应 `--dangerously-skip-permissions`）；其余模式弹既有权限卡，用户决策后写回，卡片随 `permission_resolved` 消失。

### DeepSeek Harness

DeepSeek Harness 走 ACP，不走 SDK，也不启动 `dsh web`。

- 进程是长驻 `dsh --profile acp`。stdout 只承载 ACP JSON-RPC。握手后 `session/new`，每条用户消息是一次 `session/prompt`。
- `session/update` 的 `agent_message_chunk` 按 `messageId` 合并成一条助手消息；`agent_thought_chunk` 单独成为推理块。这些 chunk 是已提交内容，不是生成过程中的逐字增量。
- `usage_update` 的 `used` / `size` 表示上下文窗口占用。协议没有输入、输出、缓存三分量时，不发送 Session Token 用量事件。
- 权限走 ACP 反向请求，见上文「ACP 反向请求（Grok / DeepSeek / Antigravity）」。
- 不展示模型切换、推理强度和 mode，也没有技能根。未知 ACP 字段保持忽略，不因此中断会话。

### Antigravity

Antigravity 支持 `json`（`agy acp`，ACP 长驻进程）与 `tui`（交互式 `agy` CLI），默认 `json`，见 [ADR-0063](../adr/0063-antigravity-cli-and-acp-json-mode.md) 与 [ADR-0068](../adr/0068-antigravity-acp-subagent-output-source.md)。

- 进程为长驻 `agy acp`（`dangerous` 或 `full-access` 追加 `--dangerously-skip-permissions`），`cwd` 经 `fs::canonicalize` 规范化以与 TUI 共享会话存储。启动握手与配置同步由 `src-tauri/src/agent/antigravity_streaming/session_startup.rs` 编排：当 `session/new` / `session/load` 因上游 `loadCodeAssist` 瞬时失败返回空模型目录且 `session/set_config_option(model)` 命中 `Unknown model ID` 时，先销毁被 10 秒负缓存污染的子进程并按 `500ms / 1500ms` 最多重启 2 次（新建会话复用首次创建的 `sessionId` 走 `session/load`，失败再回退 `session/new`；显式续接始终只复用原 `resume_session_id`），末次进程仍为空目录时按 `2s / 4s / 5s / 6s`（合计 17 秒 > 10 秒负缓存窗口）同进程退避兜底；目录非空或非 `Unknown model ID` 错误立即失败。
- 权限走 ACP 反向请求，复用 `src-tauri/src/agent/acp_permission.rs`，未知反向请求回 JSON-RPC error（`-32601`）。
- 启动前模型目录由 `antigravity_model_catalog` 通过 `agy models` 实时探测（按推理强度归组，带进程内缓存与 `force_refresh` 穿透，并发单飞）并结合 `~/.gemini/antigravity-cli/settings.json` 标注默认项；TTL 过期或负缓存命中、以及探测失败或返回空/仅注释输出时优先保留上次成功探测结果（重套最新 `settings.json` 默认标定且 `is_fallback = false`）；仅无历史成功探测记录（含冷缓存无子进程热路径）时回退 `antigravity_config` 内置目录，其中 `list_models_catalog_with_refresh` 标记 `is_fallback = true` 并在 `ListAgentModelsResult` 序列化为 `isFallback: true`（非回退省略）。活跃结构化会话优先取 ACP 实时目录，并支持会话内切换模型、推理强度（`thought_level`）与协作模式。
- **单变体无思考等级模型与 `thought_level` 兼容降级**：
  - `AgentModel`（Rust `src-tauri/src/types/agent_session_stream.rs` / TS `src/shared/commands/standalone-agent-session-commands.ts`）携带可选 `supports_reasoning_effort: Option<bool>`（TS `supportsReasoningEffort?: boolean`，非 Antigravity 为 `None` 省略）。内置目录 `BUILTIN_ANTIGRAVITY_MODELS` 中 `gemini-pro-orchestrator-neon`（`Orchestrator (Neon)`）与 `gemini-pro-orchestrator`（`Orchestrator (Carbon)`）标记 `supports_reasoning_effort: Some(false)`、`default_reasoning_effort: None` 与空 `supported_reasoning_efforts`；`src-tauri/src/agent/antigravity_config.rs` 的 `builtin_model_supports_effort` 与 `apply_configured_default_effort` 遇 `Some(false)` 或空支持列表不再强塞 `settings.json` 的 `effort`。`src-tauri/src/agent/antigravity_model_catalog.rs` 对 `agy models` 空支持列表物化为 `supports_reasoning_effort: Some(false)` 与 `default_reasoning_effort: None`（非空标 `Some(true)`）。
  - ACP 目录同步与切模型广播：`src-tauri/src/agent/antigravity_streaming/catalog.rs` 的 `AntigravityCatalog` 维护 `thought_level_known`；收到 `configOptions` 缺失 `thought_level`、显式 `options: []` 或裸 `{"id": "thought_level"}` 时清空 `supported_efforts` 并置 `current_effort = None`（`"options": null` 且带 `currentValue` 时保留既有列表），且不再将当前模型 `supported_efforts` 盲目复制到非当前模型。会话内经 `update_session_model` / `set_model` 切模型后，若 `next_effort != prev_effort`，则在 `AgentStreamEvent::ModelChanged` 之后广播 `AgentStreamEvent::EffortChanged { effort: next_effort }`（含 `effort: None`）。
  - 启动期跳过与不兼容降级：`src-tauri/src/agent/antigravity_streaming/session_control.rs` 的 `sync_startup_config` 配合 `src-tauri/src/agent/antigravity_streaming/effort_guard.rs` 执行保护——当 `should_skip_startup_effort` 为真时跳过 `thought_level` RPC 并推送当前 `EffortChanged`；当 RPC 报错命中 `is_unsupported_thinking_level_error` 时调用 `apply_unsupported_effort_fallback`（清空档位、置 `thought_level_known = true`、`current_effort = None`）并推送 `EffortChanged { effort: None }` 降级而不中断启动。
- **本机只读发现**：仅在活跃 Turn 或仍有运行中子智能体期间以只读方式（`SQLITE_OPEN_READ_ONLY` + `busy_timeout(200ms)`）轮询 `<config_home>/.gemini/antigravity-cli/conversation_summaries.db`（`config_home` 缺失时回退 `HOME` / `USERPROFILE`），用 `WITH RECURSIVE` 沿 `parent_conversation_id` 发现全部子孙与 `swarm` worker，并解析父 `<cli_dir>/brain/<parent_id>/.system_generated/logs/transcript.jsonl` 关联角色；空闲且无活跃子智能体时阻塞休眠（零轮询）。
- **同进程订阅**：对新发现子会话在释放 `SessionState` 锁后，于同一 `agy acp` 传输上调用一次 `session/load`（15 秒超时，失败回退 `session/resume`）回放并实时订阅子流，单会话句柄生命周期内不重复 `session/load`。
- **状态隔离与命名**：`AntigravityStreamMapper` / `apply_catalog_notification` 按 `params.sessionId` 隔离主/子会话，子流带 `subagent_id` 进入时间轴并屏蔽子会话 `usage_update`、`session_info_update`、`user_message_chunk`、`available_commands_update` 与 `config_option_update` / `current_mode_update`；`invoke_subagent` 映射为 `ToolCallDetail::CollabAgent`，展示名优先 `Role` → DB `title` → `TypeName` → `agent_name` → 前端「子智能体 N」。
- **取消与续接基线**：`cancel_turn` 在父或子活跃时向对应活跃会话发 `session/cancel` 并收口花名册（含已取消活跃子智能体 2 秒防抖与 `TurnCanceled` 收尾）；续接旧会话（`resume_session_id` 非空）时以启动时刻已处于 `IDLE` / `killed` 的历史子会话作为 `preexisting_idle` 基线跳过回填，仅在其后续重新唤醒时走 `session/resume` 接入实时流。

- **运行中 Turn 插入**：主 Turn 活跃时，`AntigravitySessionHandle::steer_turn` 通过 `AntigravityStreamingTransport::start_request` 向同一 `sessionId` 发送并发 `session/prompt`（不中断运行中的工具调用），调用 `AntigravityStreamMapper::begin_steer` 递增请求代际 `active_prompt_gen` 与 `steer_segment`，并立即发出 `AgentTimelineItem::UserMessage { text, message_id: Some("user-{local_turn_id}-steer-{next_gen}") }`（不发送 `TurnStarted`）。被交接的旧 `session/prompt` 返回时，仅在 `AntigravityUsageTracker::record_superseded_prompt_result` 中累加步级用量并保持 `turn_open = true`，不触发结束事件；仅最新代际返回时合并所有步级累积提交单次 `TurnCompleted`（保留最新 `usage_update` 上下文窗口占用；若最终结果缺 `usage` 仍保留先前累积）。`begin_steer` 清空前一段 `messages` / `thoughts` 缓冲，后续 `agent_message_chunk` / `agent_thought_chunk` 在 `steer_segment > 0` 时追加 `-s{steer_segment}` 后缀以隔离分段。无活跃主 Turn（含仅子智能体在跑且主 Turn 已结束）时优先返回 `AgentSessionError::NoSteerableTurn`；`images_supported == false` 时带图片附件或传输失败则返回 `AgentSessionError::SteerRejected`。详见 [ADR-0069](../adr/0069-antigravity-and-grok-json-turn-steering.md)。
- **瞬时错误自动退避重试**：主会话单条 `agent_message_chunk` 增量若命中 `agy` 上游可重试瞬时错误（`⚠ NOT_FOUND (code 404): Requested entity was not found.`、`⚠ There was a network issue connecting to the server, please try again.`、`⚠ Our servers are experiencing high traffic right now...` / `⚠ UNAVAILABLE (code 503):...`），且随后 `session/prompt` 以 `stopReason == "end_turn"` 收尾、未处于 `ask_question` 等待态、无用户取消意图且后续思考/工具/正文未清除该错误标记时，由 `antigravity_streaming/transient_retry.rs` 在同一活跃 Turn 内按 `2s / 5s / 10s`（最多 3 次）可中断退避后自动续发内部 `session/prompt`（通过 `begin_steer` 递增代际与分段而不写假 `UserMessage` 气泡，同时累计重试前步级用量）；配额耗尽、模型错误、子会话通知（`is_child_session`）与待答 `ask_question` 均不触发重试。退避期响应 `cancel_turn`（直接收口为 `TurnCanceled`）、`steer_turn`（由用户新消息接管）与 `shutdown`；若退避期收到主会话自恢复进展（非瞬时错误的 `agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`），中止自动重发 `RETRY_CONTINUATION_PROMPT`，并原子交接给 Detached Continuation 状态机继续跟踪（保留已暂存步级用量）。重试耗尽后发出 `AgentStreamEvent::TurnFailed { code: Some("transient_error_exhausted"), .. }` 替代伪 `end_turn`（保留长驻进程供继续提问）。
- **无在途 RPC 续跑（Detached Continuation）与自愈收口**：若 `session/prompt` 已提前返回（`turn_open == false`）但后台任务/子智能体唤醒对话继续向主会话推活跃事件，或主会话已知 `Running` 工具（排除 `ask_question` 与 `CollabAgent`）转为终态，由 `antigravity_streaming/detached_continuation.rs` 激活跟踪并唤醒 `SubagentWatcher`（不阻断子智能体发现与整树用量轮询）。仅当距最近主会话活跃已过静默窗（默认 2 秒）且只读查询 `conversation_summaries.db` 整棵会话树（根会话 + 全部未 `killed` 后代）连续两次确认全树空闲时，合并暂存步级用量与最新整树快照补发合成 `TurnCompleted { stop_reason: None, .. }`；期间 `cancel_turn` 向主会话及活跃子会话发送 `session/cancel` 并收口为 `TurnCanceled`，异常退出补发 `TurnFailed`。此外，`cancel_agent_turn` 在收到 `NoInterruptibleTurn` / `NotRunning` 且 DB 仍处于 `is_turn_in_progress` 时，自动收口日志遗留运行中子智能体并广播 `TurnCanceled { reason: "no_interruptible_turn" }` 将 DB 与 UI 同步回空闲。
- **残留后台 Shell 任务滞留自愈收口**：当模型拉起的后台 `run_command` 进程未退出导致 `agy acp` 将根会话置为 `CASCADE_RUN_STATUS_IDLE` 且 `not_fully_idle = 1` 而不返回 `session/prompt` 响应（或在 Detached Continuation 期间持续保持 `not_fully_idle = 1`）时，由 `src-tauri/src/agent/antigravity_streaming/idle_turn_reconcile.rs`（配合只读探测子模块 `src-tauri/src/agent/antigravity_streaming/idle_turn_reconcile_probe.rs`）在全部守卫同时满足且连续 2 次轮询确认后补发合成 `TurnCompleted { stop_reason: None, .. }` 并忽略后续迟到的旧 RPC 响应：根非 `killed`、`status == CASCADE_RUN_STATUS_IDLE`、`has_waiting_steps == false`、`parent_conversation_id` 与 `spawner_conversation_id` 全部无运行中后代（兼容旧 8 列 schema）、无待审批权限、未处于瞬时错误或退避睡眠、无运行中 `schedule` / `run_workflow` 工具、主会话最后有效输出为非瞬时错误正文、`brain/<id>/.system_generated/tasks` 文件元数据连续 15 秒无变化（`DEFAULT_STALLED_BG_IDLE_QUIET_WINDOW_MS`），且 `transcript.jsonl`（回退 `transcript_full.jsonl`）末尾为不含 `tool_calls`、已完成（`DONE`）且有正文的 `PLANNER_RESPONSE`，并且紧邻前序连续 `GENERIC` 工具批次中不存在 `status == "RUNNING"`，同时本轮尾窗（截断于 `USER_INPUT` 或损坏 JSON 边界，最多回看 24 行）内不存在未被 `finished with result:` / `cancelled.` / `manage_task` 非 `RUNNING` 状态消解的 `SYSTEM_MESSAGE` `Background command is still running` 提醒或 `manage_task` 返回的 `Status: RUNNING`（仅解析 `Log output:` 之前头部；避免误收口仍在等待唤醒的后台 `run_command`，如长耗时编译、变异自证或 `pre-commit`）。

### Grok

Grok 支持 `json`（`grok agent stdio`，ACP 长驻进程）与 `tui`（交互式 `grok` CLI），默认 `json`，见 [ADR-0047](../adr/0047-grok-structured-json-mode.md) 与 [ADR-0069](../adr/0069-antigravity-and-grok-json-turn-steering.md)。

- **运行中 Turn 插入**：主 Turn 活跃时，`GrokSessionHandle::steer_turn` 同步调用 ACP 扩展方法 `_x.ai/interject`（入参 `sessionId`、`text` 经 `append_attachment_paths` 拼接附件路径、`interjectionId`）。
- **立即发射与回显忽略**：通过 `transport.request_with_on_success` 在 stdout 读线程分发响应时、读取下一条通知前调用 `GrokStreamMapper::on_steer` 并立即发射保留原始 `text` 的 `AgentTimelineItem::UserMessage { text, message_id: Some(interjection_id) }`（不发送 `TurnStarted`）；`GrokStreamMapper::on_notification` 忽略服务端回传的 `_x.ai/session/interjection` 通知，避免重复渲染或附件路径后缀污染展示文本。若在途请求期间 Turn 已被用户取消，则返回 `AgentSessionError::SteerRejected`。
- **分段隔离与回落**：`on_steer` 递增 `steer_segment` 并清空 `assistant_text` / `reasoning_text` 缓冲，后续主路 `agent_message_chunk` 使用 `grok-msg-{turn_id}-s{steer_segment}`，不与插入前正文合并；整轮仍由原 `session/prompt`（或迟到续写通知）收口。无活跃主 Turn 时返回 `AgentSessionError::NoSteerableTurn` 且不发送 `_x.ai/interject`；服务端返回 `-32601 Method not found`（如旧版 Grok CLI）或其它协议/通道错误时返回 `AgentSessionError::SteerRejected`，前端统一退回「排队追问」。

### 运行中 Turn 插入支持矩阵（json）

| Agent | 实现方式 | 不支持 / 拒绝时前端行为 |
| --- | --- | --- |
| Codex | `codex app-server` `turn/steer`（[ADR-0056](../adr/0056-codex-json-composer-steers-running-turn.md)） | `NoSteerableTurn` 新开一轮；`SteerRejected` 退回排队追问 |
| Antigravity | `agy acp` 并发 `session/prompt` + 代际交接（[ADR-0069](../adr/0069-antigravity-and-grok-json-turn-steering.md)） | `NoSteerableTurn` 新开一轮；`SteerRejected` 退回排队追问 |
| Grok | `grok agent stdio` `_x.ai/interject`（[ADR-0069](../adr/0069-antigravity-and-grok-json-turn-steering.md)） | `NoSteerableTurn` 新开一轮；`SteerRejected` 退回排队追问 |
| Claude / OpenCode / DeepSeek | 协议不支持运行中无中断注入 | 前端门控关闭，直接进入「排队追问」 |

## 统一输入指令与 `$skill` 显式投递

输入触发菜单在前端 `src/features/agents/composer/` 与 `SingleWindowDraftView` 严格分离两类前缀：ASCII `$`（文本起点或空白前导，排除金额 `$50`/`$10k`、`$HOME/bin` 路径及 `¥`/`€`）仅展示当前 `agentType` 项目 + 全局去重且 `userInvocable == true` 的 Skill；`/`（仅文本开头及水平空白后、无换行与二级 `/` / `\`）仅展示当前 Agent 原生斜杠命令。

### 1. `/` 原生命令发现通道（`list_agent_slash_commands`）

命令发现由 `src-tauri/src/agent/slash_commands.rs` 与 `src-tauri/src/agent/acp_commands.rs` 统一编排，经 `features/agent_session/slash_command_commands.rs` 暴露给前端，输出 `ListAgentSlashCommandsResponse { commands, availability }`（定义见 `src-tauri/src/types/agent_slash_command.rs`）：

- **Codex (`codex app-server`)**：静态能力投影，`availability = "ready"`。Draft（`has_active_session = false`）仅暴露 `[review]`（无活跃 `threadId` 不暴露 `/compact`）；已有会话与活跃句柄 `CodexSessionHandle::available_slash_commands()` 返回 `[compact, review]`（`BuiltIn`）。
- **Claude (`claude -p --output-format stream-json`)**：`availability = "ready"`。合并扫描 `~/.claude/commands/**/*.md`（`UserCustom`）与 `<workspace>/.claude/commands/**/*.md`（`ProjectCustom`，递归子目录转为 `dir:name`、同名忽略大小写项目覆盖用户、拒绝软链越界）+ 运行时命令（活跃句柄或 `AppState.agent_slash_commands` 缓存 `CachedSession`）+ 安全内置基准 `claude_static_commands()`（`clear`、`compact`、`cost`、`doctor`、`init`、`review`，`BuiltIn`）。运行期 `claude_streaming/slash_commands.rs`（`parse_claude_slash_commands` / `map_system_init_commands` / `apply_system_init`）解析首轮 `system/init` 的 `slash_commands` 并广播 `AgentStreamEvent::AvailableCommandsUpdated`。
- **Antigravity (`agy acp`) / Grok (`grok agent stdio`) / DeepSeek Harness (`dsh --profile acp`)**：主会话消费 ACP `session/update` 的 `sessionUpdate == "available_commands_update"`（`parse_acp_available_commands_update` 提取 `availableCommands` / 兼容 `commands` 数组的 `name`、`description`、`input.hint`，空数组同样幂等覆盖旧列表），并由 `EarlyAcpCommandsCollector` + `resolve_early_commands_event` 在握手期接管早到通知。主会话广播 `AgentStreamEvent::AvailableCommandsUpdated` 并经 `AgentEventBroadcaster` 按 `(AgentType, project_id)` 写入 `AppState.agent_slash_commands`；未建立活跃列表前 `list_agent_slash_commands` 回落 `CachedSession`（`ready`），均空时返回 `availability = "pending_connection"`。**子会话屏蔽**：Antigravity（`event_mapper_subagent.rs`，守 [ADR-0068](../adr/0068-antigravity-acp-subagent-output-source.md)）与 Grok（`grok_streaming/event_mapper.rs` 分流至 `grok_streaming/event_mapper_subagent.rs` `map_child_notification`）均彻底忽略子会话 `available_commands_update`。
- **OpenCode (`opencode run --format json`)**：维持 `build_opencode_run_args` 禁用 `--command` 约束，固定返回 `commands = []`、`availability = "unsupported"`。

### 2. `$skill` 与首位 `/` 发送期投递协议矩阵（气泡原文不变量）

`AgentSessionService::send_agent_message` 与 `steer_agent_turn` 通过 `resolve_message_dispatch_context`（优先 `handle.last_known_cwd()` 回落 `session.working_dir`，冷 distinct worktree 单次同步扫描）及 `skill_prompt::extract_resolved_skill_mentions` 识别合法 ASCII `$skill`（排除金额、路径、嵌入式 `foo$bar` 与 `user_invocable == false`；未命中索引的原样保留不拦截），构造 `AgentMessageDispatchContext { resolved_skills }` 传给 `AgentSessionHandle::send_message_with_context` / `steer_turn_with_context`。**不变量**：所有 Provider 发往 `AgentTimelineItem::UserMessage.text` 的回显及独立 Session 首条自动标题（`maybe_update_standalone_title_from_first_prompt`）均严格保留用户原文；Draft 走 `tui` 模式时首条 `initialPrompt` 经 `plan_tui_initial_prompt` 原样透传。

| Provider | `/` 命令发现 | `$skill` 发送期投递（`send_message_with_context` / `steer_turn_with_context`） | 首位 `/` 命令发送处理 | 气泡与 wire 隔离 |
| --- | --- | --- | --- | --- |
| **Codex** (`codex app-server`) | 静态 + 句柄：`ready`（Draft `[review]`；Session `[compact, review]`） | `command_rpc.rs` `build_turn_input_with_skills` 在 `turn/start` 与 `turn/steer` 的 `input` 中保留原 `text`/`localImage` 并追加 `{"type":"skill","name","path"}` 结构块 | `parse_codex_slash_command` 将 `/compact` 路由至 `thread/compact/start`、`/review [instructions]` 路由至 `review/start`（`delivery: "inline"`）；`steer_turn_raw` 拒收 `/` 命令并映射 `SteerRejected` | RPC 分支发原文 `UserMessage`（不发 `turn/start`）；`turn/start` 保留原文 `text` |
| **Claude** (`claude -p --output-format stream-json`) | `ready`：`.claude/commands`（项目/用户）+ `system/init` `slash_commands` + 内置基准 | `claude_streaming/skill_dispatch.rs`（`plan_claude_skill_dispatch`）将末位 `$skill` 及后缀拆至末尾 `/<skill> ...` 块、前置 `$skill` 转 `/<skill>`（`disable_model_invocation == true` 附英文路径提示）；多块或含附件切 `--input-format stream-json` 写 stdin 后 `close_stdin()`；不支持 `steer` | 首位 `/cmd` 作为正文原样透传 CLI | `UserMessage.text` 保持用户原文，不写入重写块或路径提示 |
| **Antigravity** (`agy acp`) | ACP `available_commands_update` + 缓存快照（主会话更新，子会话屏蔽） | `send_message_with_context` 与 `steer_turn_with_context` 均经 `skill_prompt::append_skill_instructions` 在 `session/prompt` wire 文本末尾追加隐藏英文 `SKILL.md` 指引 | 首位 `/cmd` 原样随 `session/prompt` 发送 | `UserMessage.text` 保持原文，隐藏指引仅发往 wire |
| **Grok** (`grok agent stdio`) | ACP `available_commands_update` + 缓存快照（主会话更新，子会话屏蔽） | `send_message_with_context`（`session/prompt`）与 `steer_turn_with_context`（`_x.ai/interject`）均经 `append_skill_instructions` 在 wire 文本末尾追加隐藏英文 `SKILL.md` 指引 | 首位 `/cmd` 原样随 `session/prompt` 发送 | `UserMessage.text` 保持原文，隐藏指引仅发往 wire |
| **DeepSeek Harness** (`dsh --profile acp`) | ACP `available_commands_update` + 缓存快照 | `send_message_with_context` 经 `append_skill_instructions` 在 wire 文本末尾追加隐藏英文 `SKILL.md` 指引（当前无 DeepSeek 技能根，常规索引为空）；不支持 `steer` | 首位 `/cmd` 原样随 `session/prompt` 发送 | `UserMessage.text` 保持原文，隐藏指引仅发往 wire |
| **OpenCode** (`opencode run --format json`) | 禁用 `--command`，返回空列表且 `availability = "unsupported"` | `send_message_with_context` 经 `append_skill_instructions` 在传给 `opencode run --format json <prompt>` 的 wire 文本末尾追加隐藏英文 `SKILL.md` 指引；不支持 `steer` | 始终禁止 `--command`；手输 `/cmd` 仅作普通 prompt 文本透传 | `UserMessage.text` 保持原文，隐藏指引仅发往 wire |

## 生命周期规则

1. 启动 provider（或 TUI PTY）成功后再创建可用 Agent Session，并更新关联 Issue 状态。
2. **json**：`send_agent_message` 开始 turn；`is_turn_running` 仅由 Rust 后端维护。**tui**：进程存活仍决定 Session 四态；Codex / Grok / Antigravity TUI 的 `is_turn_running` 由已注册 hook 的 turn 边沿决定；未注册时保持蓝点。TTY 启发式仍然不做。
3. **json**：正常结束、失败和取消都通过统一 stream event 通知前端，并更新持久化 session 事实。**tui**：进程正常退出 → `closed`；异常退出 → `crashed`；应用重启后无活跃 PTY 的 running tui session → `stopped`。
4. `crashed` / `stopped` 均不自动完成 Issue。
5. **json** timeline 历史使用 `read_agent_timeline`；不能将截断 ANSI 日志作为结构化会话恢复方式。**tui** 恢复为终端 buffer restore，不映射 structured timeline。

## 附件与安全

- Agent 附件先由 `save_agent_attachment` 落盘，后续消息仅传路径、展示名与种类。
- Issue 附件与 Agent 附件有各自 DTO；不要直接把浏览器文件对象穿透 Rust 边界。
- Issue 结构化启动时，后端会把 Issue 附件加载为 `AgentMessageAttachment` 随首条 prompt 下发：
  - **Codex**：图片编码为 app-server `localImage` 输入块（真实视觉输入）；非图片仍为文本路径引用。
  - **Claude**：图片读盘后以 base64 `image` content block 经 `--input-format stream-json` 写入 stdin；非图片为文本路径。
  - **OpenCode**：当前仅支持文本路径说明（无原生多模态输入块）。
  - **Grok**：本期仅文本路径说明（ACP `initialize` 声明不支持图片/音频输入块）。
  - **DeepSeek Harness**：PNG、JPEG、WebP、GIF 读盘后作为同一次 `session/prompt` 的 ACP image 块，`mimeType` 分别为 `image/png`、`image/jpeg`、`image/webp`、`image/gif`，`data` 为 canonical base64。PDF、文本和其它类型只保留路径说明。`initialize` 未把 `promptCapabilities.image` 声明为 true 时，带图片的发送失败，不静默丢图。
  - **Antigravity**：当 `initialize` 声明 `promptCapabilities.image == true` 时，PNG、JPEG、WebP、GIF 编码为 ACP `image` base64 块，非图片保留文本路径；未声明支持时带图片发送必须失败，不静默丢图。agy 调用 `ask_question` 后把该工具置为 `pending` 并以 `end_turn` 结束本轮，下一条 `session/prompt` 被当作答案，带图片会被拒（`-32602`，`Images can't answer the agent's pending question`）。`AntigravityStreamMapper` 按主会话 `ask_question` 的 `pending` 状态跟踪待答问题（后续 `in_progress` / `completed` / `failed` 清除）；问题待答且新消息带图片时，`send_message` 先发 `session/cancel` 撤掉该问题，再把文字与图片作为新消息发出；纯文字消息仍作为答案。
- provider 新能力必须明确：持久化字段、事件映射、取消语义、权限语义、恢复语义及 unsupported 情形。
- TUI 路径下 mode/dangerous 须落到交互式 CLI 参数，避免与 profile 权限策略脱节。

## 纯 TTY 解析方案要点（演进，非本期生产路径）

目标：在不接入 structured JSON 的前提下，从 PTY 输出中识别粗粒度会话信号（例如 turn 起止、等待输入、错误提示），供列表 badge 或 attention 使用。

要点：

1. **输入源**：仅消费 PTY 原始字节流（或已解码的文本环缓），与 xterm 渲染同源；不得另开第二套子进程旁路。
2. **解析层级**：优先可配置的**低耦合启发式**（提示符/已知 banner/明确错误行）；避免把完整 ANSI 状态机嵌进业务 service。
3. **输出契约**：解析结果应映射为窄事件（如 `tui_signal`：`idle` / `busy` / `needs_input` / `error`），不得伪造 `AgentStreamEvent` 的 structured 语义字段。
4. **稳定性**：启发式默认关闭或仅诊断；不得作为完成工作流、自动评论或权限决策的唯一依据。
5. **与 Hook 关系**：TTY 解析是无 SDK 时的兜底；一旦 provider 提供 Hook/回调，应优先切到显式事件通道。

## Hook 预留切点（文档化，本期不实现）

后续 Agent Hook 接入时，建议落在下列切点，避免侵入 UI：

| 切点 | 说明 |
| --- | --- |
| 进程 spawn 后 / 退出前 | 注册与注销 Hook 订阅；绑定 `sessionId` |
| PTY 读写路径旁路 | 只读观测 stdout/stdin 元事件，不改写用户键入 |
| session 状态迁移 | running → closed/crashed/stopped 时触发生命周期 Hook |
| descriptor / factory | 按 agentType 声明是否支持 Hook 与能力位；启动参数可附加 Hook 相关 flag |
| 前端 | 仅消费归一化后的 attention/状态字段；不直接解析 Hook 私有 payload |

本期不实现 Hook 配置 UI、运行时推送或生产路径 ANSI 启发状态机。

## 扩展检查清单

新增 **agentType** 或 **displayMode** 取值时，按序核对：

1. **术语与 ADR**：`CONTEXT.md` 术语是否需要扩展？是否新建/更新 ADR（如传输分流）？
2. **类型与持久化**：Rust / TS 的 `AgentType`、`displayMode`、DTO、migration 默认值与列表字段是否同步？**`AgentType` 的 SQLite 字面量只允许维护在 `AgentType::as_db_str` / `from_db_str`**（见 [agent-development-rules 新增 AgentType 门禁](./agent-development-rules.md#新增-agenttype-门禁)）；禁止在 `agent_session_repository` / `agent_profile_repository` 再写第二份解析表。必须有「含新 agent_type 的 session 能被 list」的回归测试，避免再次出现 `Query is not read-only` 拖垮 Agents 列表。
3. **Descriptor**：`AgentProviderDescriptor` 是否实现 structured 与（若支持）`build_tui_command_snapshot`，以及 `ui_capabilities()`？是否在 `descriptor_for` 注册？`list_agent_models.capabilities` 是否同步？
4. **Factory / 启动分流**：`provider_factory` 与 `start_*_agent_session` 是否经 `lifecycle::runtime_transport_from_raw` 按 session 快照在 structured / PTY 间分流？未支持组合是否明确失败？
5. **命令与参数**：TUI 是否避免 app-server / stream-json？mode/dangerous 映射是否有单测？
6. **传输命令**：agent session 终端 read/write/resize/restore/subscribe（或等价）是否与 project terminal 对称且不混配置表？
7. **前端视图**：Agents 右侧是否按 **Session 展示形式快照** 在消息流与 Agent TUI 会话视图间切换？json 是否仍走 composer / 权限卡？
8. **主题与 I/O**：TUI 是否同步 `COLORFGBG` / xterm theme？resize 与键盘是否直达 PTY？
9. **生命周期**：exit / crash / 应用重启 reconcile 是否覆盖新路径？关闭/删除是否释放 PTY？
10. **事件与错误码**：Tauri command/event 注册表与错误码（`tauri-contract`）是否更新？
11. **测试**：descriptor 命令形态、service 分流、DTO 字段、UI 选视图、structured 回归是否覆盖？
12. **演进**：若依赖状态识别，是否仅文档化 TTY 解析 / Hook 切点，而不把易碎启发写入完成/评论主路径？

### 结构化路径修改检查清单（json）

- 更新 `AgentSessionHandle`、provider 实现、`AgentStreamEvent` 映射与前端 reducer 是否同步？
- 新增或变更 event 是否具备 `sessionId`、`projectId`、`seq`、`epoch` 语义？
- provider 失败、取消、应用重启、附件与不支持操作是否有测试？
- 是否避免将 provider 私有协议泄露到 feature UI？
