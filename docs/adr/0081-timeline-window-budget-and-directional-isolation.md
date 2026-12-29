# 0081. 会话时间轴窗口预算调整、冷工具提前剥离与双向边界方向隔离

## 状态

采纳（已执行）。本决策局部修订 [ADR-0080](./0080-session-log-sliding-window-and-async-chunked-archive.md) 第 3、4 条中的单页/单窗预算与双向边界语义，不修改 ADR-0080 正文。

## 背景

[ADR-0080](./0080-session-log-sliding-window-and-async-chunked-archive.md) 落地双向滑动窗口后，常规开发会话仍出现两类高频缺陷：

1. **首屏过早截断**：真实会话样本实测显示，旧单页工具调用独立上限（`50` 次）成为主瓶颈：
   - `project-8-issue-434-session-538.jsonl`：总大小 `586 KiB`，仅 `4` 条对话消息（2 user + 2 assistant），含 `58` 个 distinct `tool_call`（去重后总载荷 `522 KiB`），因超过旧 `50` 上限被截断。
   - `project-8-issue-434-session-548.jsonl`：总大小 `1.42 MiB`，仅 `3` 条对话消息（1 user + 2 assistant），含 `121` 个 distinct `tool_call`（UI 折叠为 `1` 行 `> 120 项工具调用`，去重后总载荷 `1.26 MiB`），却被切成 `3` 页。
2. **双向翻页边界乒乓与僵尸按钮**：
   - **主根因 A（乒乓源头）**：后端 `Before(cursor)` 返回单页 `hasLater`（几乎恒为 `true`），前端 `useLoadEarlierTimeline` → `PREPEND_HISTORY` 误覆盖整窗 `hasLaterHistory`，导致已全量加载后仍弹出底部「加载更新记录」，并锁入历史窗口态阻断实时事件。
   - **主根因 B（僵尸复活）**：后端 `After(cursor)` 返回单页 `hasEarlier`（即使空页 `items: []` 仍返回 `has_earlier: anchor_renderable == true`、`window_start_offset: None`），前端 `useLoadLaterTimeline` → `APPEND_HISTORY` 误覆盖整窗 `hasEarlierHistory` 与 `earliestLogOffset`，导致顶部复活点不动的「加载更早消息」僵尸按钮。
   - 同时排查确认：多 `epoch` 与 `seq` 重置不是分页边界异常根因；后端窗口读写与游标预检均基于字节偏移 `log_offset` 与 `(message_id/call_id, subagent_id)`。
3. **次生虚假截断与跨作用域提示**：倒序窗口在去重合并前按条数早退、`KeepAll` 下未折叠连续 `Reasoning` / `Todo` 帧、旧单流 `.jsonl.gz` 未校验 `[0, window_start)` 前缀可渲染行，以及 `drop_reasoning` 跨 `viewScope` 误置 `reasoning_omitted`。

## 决定

1. **放宽后端单页预算并取消工具调用独立上限**（局部修订 ADR-0080 第 3 条）：
   - `src-tauri/src/features/agent_session/timeline_filter.rs` 中将内部 `TIMELINE_PAGE_MAX_ITEMS` 调整为 `300`、内部 `TIMELINE_PAGE_MAX_BYTES` 调整为 `8 * 1024 * 1024`（`8 MiB`），新增内部 `TIMELINE_HOT_TOOL_CALL_LIMIT = 40`；移除旧的 `TIMELINE_PAGE_MAX_TOOL_CALLS` 常量与 `TimelineQueryOptions.max_tool_calls` 字段。
   - `validate_timeline_input` 对入参 `max_items` / `max_bytes` 仍仅允许收紧至新上限（不超出 `300` / `8 MiB`）。
2. **扫描期冷已完成工具提前剥离正文（对齐 40 热区）**：
   - 在 `src-tauri/src/features/agent_session/timeline_compact.rs` 新增内部 `ColdToolWindowState` 与内部 `TimelineCompactor` 同步剥离/折叠方法（`strip_tool_call_body_by_key`、`peek_strip_tool_call_bytes`、`tool_call_bytes_by_key`、`push_tool_call_synced`、`try_fold_tail`）。
   - 在 `src-tauri/src/features/agent_session/timeline_window_helpers.rs` 新增内部 `is_completed_tool_call`、`strip_cold_completed_tool_calls`、`merge_existing_tool_frame` 与 `fold_pending_reasoning_timestamp`，并移除内部 `trim_items_tail_by_budget` 的工具调用独立上限。
   - 倒序 `Open`（`!is_before`）维护最新 `40` 个已完成工具调用热区（`status != ToolCallStatus::Running`），超出热区的已完成冷工具提前剥离正文并防止更早偏移的旧 `Running` 帧回灌正文；`Running` 工具不占已完成热区配额并保留正文。
   - 前向 `After` 维护 `40` 热区滑动队列，迟到冷帧无条件合并后剥离并按有符号字节差值同步 `budget_bytes`。
   - 旧单流 `.jsonl.gz`（内部 `read_legacy_gzip_reverse_window`）向 `for_each_gzip_tool_call_window_with_meta_until` 改传 `options.max_items`，并在 `!is_before` 时于预算裁剪前调用内部 `strip_cold_completed_tool_calls`。
3. **修复虚假截断、连续帧折叠与跨作用域 `reasoning_omitted`**：
   - 移除内部 `read_reverse_window` 中早于去重的 `budget_items >= options.max_items` 早退判断，确保凑满条目后仅剩已见旧帧时不产生虚假 `has_earlier`。
   - 倒序与前向扫描在所有策略下均将连续 `Todo` 帧折叠计为 `1` 条，且在 `KeepAll`（`< 10 MiB`）下将连续同 `subagent_id` 的 `Reasoning` 帧折叠计为 `1` 条；倒序 `read_reverse_window` 推进 `earliest_offset`，并对 `Reasoning` 调用内部 `fold_pending_reasoning_timestamp`（对齐文本相等才继承 `duration_ms`）保留最早正时间戳；前向 `read_after_window` 通过内部 `try_fold_tail` 原地替换并按字节差同步 `budget_bytes`。
   - `drop_reasoning` 按当前 `viewScope` 隔离：仅当命中当前 `viewScope` 的 `reasoning` 行被丢弃时才置 `reasoning_omitted = true`，且 `!saw_structured` 早退路径保留已置位标记。
   - 旧单流 `.jsonl.gz` 在 `trimmed == false && scan_meta.window_start > 0` 时，经内部 `has_matching_line_in_range` 校验前缀 `[0, window_start)` 确有当前 `viewScope` 可渲染行后才返回 `has_earlier = true`。
4. **前端窗口预算对齐 `16 MiB` 与防僵尸边界守卫**（局部修订 ADR-0080 第 4 条）：
   - `src/features/agents/message-stream/message-stream-memory.ts` 中导出 `MAX_SESSION_WINDOW_BYTES = 16 * 1024 * 1024`（`16 MiB`），保持 `MAX_SESSION_WINDOW_ENTRIES = 300` 与 `MAX_TOTAL_CACHE_BYTES = 32 * 1024 * 1024`。
   - `applyWindowBudgetToState` 在 `trim_tail` / `trim_head` 时仅当 `budgeted.boundaryOffset != null` 才置位 `hasLaterHistory` / `hasEarlierHistory`；`HYDRATE` 收紧为 `hasLaterHistory: action.hasLater === true && latestOffset != null`，与 `hasEarlierHistory` 严格对称。
5. **前端双向翻页严格方向隔离**：
   - `src/features/agents/message-stream/message-stream-types.ts`：`PREPEND_HISTORY` 移除 `hasLater?: boolean`，`APPEND_HISTORY` 移除 `hasEarlier?: boolean` 与 `windowStartOffset?: number | null`。
   - `useLoadEarlierTimeline` / `prependEarlierHistory` 仅维护头部边界（不透传也不覆写 `hasLaterHistory`）；`useLoadLaterTimeline` / `appendLaterHistoryEntries` 仅维护尾部边界（不透传也不覆写 `hasEarlierHistory` 与 `earliestLogOffset`）。

## 后果

- **首屏完整性**：`session-538`（58 工具 / 586 KiB）与 `session-548`（121 工具 / 1.42 MiB）等百级折叠工具会话可在单页 `Open` 内完整展示，`has_earlier == false`、`has_later == false`，不再被旧 50 工具上限误切多页。
- **内存仍可控**：虽然单页预算放宽到 `300` 条 / `8 MiB` 且前端单窗对齐 `16 MiB`，但扫描期冷已完成工具提前剥离正文把大工具输出压在最新 `40` 个已完成热区内，`MAX_TOTAL_CACHE_BYTES = 32 MiB` 与 `MAX_SESSION_WINDOW_ENTRIES = 300` 硬上限保持不变。
- **翻页边界确定性**：彻底消除 `Before` 误置底部「加载更新记录」、`After` 误复活顶部僵尸「加载更早消息」、去重前早退虚假截断、旧单流 gzip 空控制前缀误判以及跨作用域 `reasoningOmitted` 误报。
- **权衡**：`Open` 首屏 JSON 载荷上限由 `2 MiB` 放宽至 `8 MiB`，单窗 JS 内存上限由 `8 MiB` 放宽至 `16 MiB`；在单页恰好包含大量大体积消息或 `Running` 工具时单次 IPC 传输变大，但常规长工具流因冷剥离实际体积远小于上限。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 保留工具调用独立计数上限并仅上调阈值（如 50 → 150） | 工具调用常被 UI 折叠为单行，独立条数上限仍会误切高密度工具流；以总条数 `300` + 总字节 `8 MiB` + 40 热区冷剥离替代更贴合真实渲染与内存成本 |
| 扫描完成后在后置阶段统一剥离冷工具正文 | 扫描期仍须把全量工具输出保留在内存与 `budget_bytes` 中，既抬高内存峰值又会触发虚假的字节预算截断 |
| 在前端根据返回条数或偏移大小推测覆盖 `hasLaterHistory` / `hasEarlierHistory` | 单页查询接口天然不掌握另一方向整窗边界，跨方向猜测会再次引入乒乓与僵尸按钮；按操作方向严格隔离最简单且可机械验证 |
| 围绕 `epoch` / `seq` 重写分页游标模型 | 已实测确认多 `epoch` 与 `seq` 重置不是边界异常根因，重写会显著扩大协议与兼容风险 |

## 代码事实来源

- 关联决策：[ADR-0080](./0080-session-log-sliding-window-and-async-chunked-archive.md)（本 ADR 局部修订其第 3、4 条）
- 契约与术语：`CONTEXT.md`、`docs/architecture-design/tauri-contract.md`
- 后端（Ticket `5c6940f962d9240a0ad0d8b22c7f39c5ce485555`）：
  - `src-tauri/src/features/agent_session/timeline_filter.rs`（内部 `TIMELINE_PAGE_MAX_ITEMS`、内部 `TIMELINE_PAGE_MAX_BYTES`、内部 `TIMELINE_HOT_TOOL_CALL_LIMIT`、内部 `TimelineQueryOptions`、内部 `validate_timeline_input`）
  - `src-tauri/src/features/agent_session/timeline_compact.rs`（内部 `ColdToolWindowState`、内部 `TimelineCompactor` 及方法 `strip_tool_call_body_by_key`、`peek_strip_tool_call_bytes`、`tool_call_bytes_by_key`、`push_tool_call_synced`、`try_fold_tail`）
  - `src-tauri/src/features/agent_session/timeline_window_helpers.rs`（内部 `is_completed_tool_call`、内部 `strip_cold_completed_tool_calls`、内部 `merge_existing_tool_frame`、内部 `fold_pending_reasoning_timestamp`、内部 `trim_items_tail_by_budget`）
  - `src-tauri/src/features/agent_session/timeline_window_replay.rs`（内部 `read_reverse_window`）
  - `src-tauri/src/features/agent_session/timeline_window_forward.rs`（内部 `read_after_window`、内部 `read_legacy_gzip_reverse_window`）
  - `src-tauri/src/features/agent_session/session_log_window.rs`（内部 `has_matching_line_in_range`）
- 前端（Ticket `a08f1615ad386c3417cb2d3efef3f274b266780e`）：
  - `src/features/agents/message-stream/message-stream-memory.ts`（`MAX_SESSION_WINDOW_BYTES`、`MAX_SESSION_WINDOW_ENTRIES`、`MAX_TOTAL_CACHE_BYTES`、`applyWindowBudgetToState`）
  - `src/features/agents/message-stream/message-stream-types.ts`（`MessageStreamAction`：`PREPEND_HISTORY`、`APPEND_HISTORY`、`HYDRATE`）
  - `src/features/agents/message-stream/message-stream-reducer.ts`（`messageStreamReducer`）
  - `src/features/agents/message-stream/message-stream-prepend.ts`（`prependEarlierHistory`）
  - `src/features/agents/message-stream/message-stream-append.ts`（`appendLaterHistoryEntries`）
  - `src/features/agents/message-stream/use-load-earlier-timeline.ts`（`useLoadEarlierTimeline`）
  - `src/features/agents/message-stream/use-load-later-timeline.ts`（`useLoadLaterTimeline`）
