# 0069. Antigravity 与 Grok 结构化会话运行中 Turn 插入及六种 Agent 边界裁决

## 状态

采纳（已执行）。

## 背景

[ADR-0056](./0056-codex-json-composer-steers-running-turn.md) 在 Codex json（`codex app-server` `turn/steer`）开放了运行中「Turn 插入」：当前 Turn 仍运行时，用户在 Session 底部输入框提交的消息直接插入当前轮次而不中断工具调用、也不排队到本轮结束后再新开一轮；其余 Agent 暂一律走前端「排队追问」。

针对当前正式接入的全部六种 Agent（Codex、Antigravity、Grok、OpenCode、Claude、DeepSeek Harness）逐一做协议规范与本机 CLI 行为调研后，确认：

1. **Antigravity（`agy acp`）**：长驻 ACP 进程支持运行中向同一 `sessionId` 发送并发 `session/prompt`。服务端不中断运行中的工具调用，直接将新指令注入当前 Turn；被交接的旧 `session/prompt` 立即返回 `{"stopReason":"end_turn"}` 并携带截至交接点的步级 `usage`，最新一次 `session/prompt` 持有最终完成响应；服务端不回显 `user_message_chunk`。
2. **Grok（`grok agent stdio`）**：长驻 ACP 进程支持扩展方法 `_x.ai/interject`（入参 `sessionId`、`text`、`interjectionId`，同步返回 `{"status":"queued"}`），在下一个安全点注入当前 Turn，并广播 `_x.ai/session/interjection` 通知；若并发撞上原 Turn 刚结束，服务端会继续产出续写内容。
3. **OpenCode（当前 `opencode run --format json`）**：RedWhisk 当前采用每轮单发子进程 + `-s`/`--continue` 续接，非长驻双向连接，当前传输架构不支持运行中无中断注入；若未来整体迁移至 `opencode acp`，可再单独评估 `_session/steering`。
4. **Claude（`claude -p --output-format stream-json`）**：当前采用单轮子进程 + `--resume <session_id>`，单向流协议无运行中无中断 Turn 插入入口。
5. **DeepSeek Harness（`dsh --profile acp`）**：ACP 协议仅呈现已提交正文与思考块，不支持运行中无中断 Turn 插入。

## 决定

1. **运行中 Turn 插入开放范围与前端门控**：
   - 开放 `codex`、`antigravity` 与 `grok` 三类结构化会话在运行中支持 Turn 插入；`claude`、`claude_code`、`opencode` 与 `deepseek` 继续走「排队追问」。
   - 在 `src/features/agents/composer/steer-running-turn.ts` 新增纯函数 `canSteerRunningTurnForAgent(agentType: AgentType): boolean` 作为前端唯一门控来源，`AgentSessionView` 通过该方法驱动 `AgentComposer` 的 `canSteerRunningTurn` prop，替换原有的 `agentType === "codex"` 硬编码。
   - 不修改 `AgentUiCapabilities` 或 Tauri command / DTO 签名；后端继续通过 `AgentSessionHandle::steer_turn` 的 `NoSteerableTurn`（前端回落 `sendAgentMessage` 新开一轮）与 `SteerRejected`（前端回落「排队追问」）兜底边界状态。
   - Issue 完成提示与 `inject_agent_session_prompt` 保持新开一轮，不走 `steer_turn`。
2. **Antigravity（`agy acp`）并发 `session/prompt` 协议适配**：
   - `AntigravityStreamingTransport::start_request` 返回 `PendingRpcResponse`，将请求写入与等待响应解耦以允许并发 `session/prompt`。
   - `AntigravitySessionHandle::steer_turn` 先检查主 Turn 是否活跃（`mapper.is_turn_active()`）：无活跃主 Turn（含仅子智能体在跑且主 Turn 已结束）时优先返回 `AgentSessionError::NoSteerableTurn` 且不发送请求（优先于附件能力校验，避免空闲带图误入排队）；活跃 Turn 内若 `images_supported == false` 且含图片附件或传输失败，则返回 `AgentSessionError::SteerRejected`。
   - 写入新 `session/prompt` 后调用 `AntigravityStreamMapper::begin_steer` 递增请求代际 `active_prompt_gen` 与 `steer_segment`，立即向 `broadcaster` 发出 `AgentTimelineItem::UserMessage { text, message_id: Some("user-{local_turn_id}-steer-{next_gen}") }`（不发 `TurnStarted`），并由 `spawn_prompt_waiter` 监听对应代际响应。
   - **代际交接与步级用量合并**：`on_prompt_result_for_gen` 对非最新代际（`prompt_gen != active_prompt_gen`）仅调用 `AntigravityUsageTracker::record_superseded_prompt_result` 累加步级用量并保持 `turn_open = true`，不发送结束事件；仅最新代际收口时合并先前步级累积并提交单次 `TurnCompleted`（保留最新 `usage_update` 上下文窗口占用；若最终结果缺失 `usage` 仍保留已累积步级用量）。`cancel_turn` 与最新代际错误正常收口或清理累积。
   - **分段隔离**：`begin_steer` 清空前一段 `messages` / `thoughts` 缓冲（保留 `tools` 与子智能体状态），后续 `agent_message_chunk` / `agent_thought_chunk` 在 `steer_segment > 0` 时追加 `-s{steer_segment}` 后缀，防止插入前后的文本/思考块合并或相互覆盖。
3. **Grok（`grok agent stdio`）`_x.ai/interject` 协议适配**：
   - `GrokSessionHandle::steer_turn`（`steer::steer_active_turn`）在主 Turn 活跃时同步请求 `_x.ai/interject`（入参 `sessionId`、`text` 经 `append_attachment_paths` 拼接附件路径、`interjectionId`）。
   - 通过 `transport.request_with_on_success` 在 stdout 读线程分发响应时、读取下一条通知前调用 `GrokStreamMapper::on_steer` 递增 `steer_segment` 并清空 `assistant_text` / `reasoning_text` 缓冲，同时立即发出保留原始用户输入 `text` 与 `message_id: Some(interjection_id)` 的 `UserMessage`（不发 `TurnStarted`）。
   - `GrokStreamMapper::on_notification` 忽略服务端回传的 `_x.ai/session/interjection` 通知，避免重复展示用户消息或被附件路径后缀污染；后续主路 `agent_message_chunk` 在 `steer_segment > 0` 时使用 `grok-msg-{turn_id}-s{steer_segment}`，不与插入前正文合并。
   - 若在途请求返回时 Turn 已被用户取消（`is_user_canceled()`），不推进分段也不发射 `UserMessage`，返回 `AgentSessionError::SteerRejected`；无活跃主 Turn 返回 `NoSteerableTurn` 且不发请求；旧版 Grok CLI 返回 `-32601 Method not found`、其它服务端错误或传输关闭时返回 `SteerRejected`，前端自动退回排队追问。

## 后果

- Codex、Antigravity 与 Grok 三类支持长驻双工通道的结构化会话现提供一致的运行中 Turn 插入体验，消息流在发送后立即呈现用户消息，不中断正在进行的工具调用。
- OpenCode、Claude 与 DeepSeek 保持「排队追问」语义；Grok 旧版本或协议拒绝场景可无感退回排队追问，不丢失用户输入。
- 当前以 `AgentType` 静态门控决定前端是否尝试 `steer_turn`；若未来 OpenCode 迁移至 `opencode acp` 或有 provider 需按具体版本特性动态开关，可再评估扩展 `AgentUiCapabilities`。

## 代码事实来源

- `src-tauri/src/agent/session_handle.rs`：`AgentSessionHandle::steer_turn`、`AgentSessionError::{NoSteerableTurn, SteerRejected}`
- `src-tauri/src/agent/antigravity_streaming/{transport.rs,event_mapper.rs,usage.rs,session_runtime.rs,session.rs}`：`PendingRpcResponse`、`AntigravityStreamMapper::begin_steer`、`on_prompt_result_for_gen`、`AntigravityUsageTracker::record_superseded_prompt_result`、`steer_active_turn_runtime`、`AntigravitySessionHandle::steer_turn`
- `src-tauri/src/agent/grok_streaming/{steer.rs,transport.rs,transport_dispatch.rs,event_mapper.rs,session.rs}`：`SESSION_INTERJECT_METHOD`（`"_x.ai/interject"`）、`steer_active_turn`、`request_with_on_success`、`GrokStreamMapper::on_steer`、`METHOD_SESSION_INTERJECTION`（`"_x.ai/session/interjection"`）、`GrokSessionHandle::steer_turn`
- `src/features/agents/composer/steer-running-turn.ts`：`canSteerRunningTurnForAgent`、`steerOrStartRunningTurn`
- `src/features/agents/session-pane/agent-session-view.tsx`：`AgentSessionView`
- `src/features/agents/composer/steer-running-turn.test.ts`、`src/features/agents/session-pane/agent-session-view.test.tsx`
- [ADR-0056](./0056-codex-json-composer-steers-running-turn.md)、[agent-provider-protocol.md](../architecture-design/agent-provider-protocol.md)、`CONTEXT.md`

## 替代方案

- **同步把 OpenCode 迁移到 `opencode acp` 并接入 `_session/steering`**：被拒绝，涉及会话生命周期、权限审批与模型注入体系的跨传输重构，超出本次范围；留待后续单独评估迁移。
- **扩展 `AgentUiCapabilities` 从后端下发 `canSteerRunningTurn` 字段**：被推迟，目前插入支持边界由 `AgentType` 唯一确定，且协议版本差异已由 `SteerRejected` 实时回退排队追问覆盖，无需改动跨 Tauri DTO 契约。
- **收到新输入时自动发 `session/cancel` 再拼接提示重开新 Turn**：被拒绝，会中断运行中的工具调用并丢失执行上下文，违背「不中断当前 Turn」的产品语义。
