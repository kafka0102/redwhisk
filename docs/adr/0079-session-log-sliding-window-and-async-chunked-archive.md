# 0079. 会话日志双向滑动窗口、分块多成员 gzip 与异步归档

## 状态

采纳（已执行）。

## 背景

在多子代理长会话场景下，真实 JSON 会话归档已可达数百 MiB（典型样本 `archive-project-8-issue-493-session-517.jsonl.gz` 为 894 MB）。旧链路存在四类系统性瓶颈：

1. **归档格式不可随机寻址**：单流 `.jsonl.gz` 只能顺序解压，首屏尾窗与懒展开回读被迫全量扫盘；同时完成路径同步执行流式压缩，将 `Reasoning`、`UsageUpdated` 与临时审批事件一并入档，既拖慢完成交互又放大磁盘体积。
2. **回放无上限与全前缀冷扫**：归档回放跳过 `50` 次工具调用配额从头全量读入，且运行态/归档在读取 `model`/`effort` 与孤儿 `SubagentRoster` 时扫描整个前缀。
3. **前端内存与子代理耦合**：主消息流同时持有全量历史、全量工具正文（热区仅看 50 Turn 不限单 Turn 工具数）、全量推理与全部子代理详情，缺少字节与条数硬上限以及向上/向下双向窗口。
4. **完成后多余回放**：会话或关联 Issue 完成瞬间仍保持当前选中态，列表刷新立即触发只读 `read_agent_timeline` 重新回放刚落盘的大归档。

## 决定

1. **分块多成员 gzip 随机寻址（`RWIDX001`）**：
   - 新增 `src-tauri/src/features/agent_session/session_log_chunked_gzip.rs`（`ChunkedGzipWriter`）：按 `\n` 边界切块（目标 `CHUNK_TARGET_UNCOMPRESSED_BYTES = 256 KiB`，上限 `MAX_INDEX_CHUNKS = 8_000`），每块写入标准 RFC 1952 `GzEncoder` member，并在文件末尾附加零字节负载 `FEXTRA` `RWIDX001` 索引 member（兼容 `flate2::read::MultiGzDecoder` 与 `gunzip -c`）。
   - `read_session_log_line_at` 改为 `16 KiB` `BufReader` 与 `SESSION_LOG_LINE_MAX_BYTES = 32 MiB` 有界读取；历史归档合并改用 `TimelineCompactor`（`HashMap` O(1) 归并）；旧单流 `.gz` 维持兼容，经 `for_each_gzip_tool_call_window_with_meta_until` 单遍读并在队列超 `64 MiB` 时回落第二遍。
2. **归档剔除推理/遥测 + 同步 `rename` 暂存与异步分块压缩**：
   - `should_retain_archive_event` 在归档合并前永久剔除 `UsageUpdated`、`Timeline(Reasoning)`、`PermissionRequested`、`PermissionResolved`、`TimelineDelta`、`ModeChanged`、`SessionTitleUpdated` 与 `AvailableCommandsUpdated`。
   - JSON 完成路径拆为两阶段：`stage_json_session_archive_sync` 先从尾部 `64 KiB` 提取 `latest_output` 并原子 `fs::rename` 至 `archive/*.jsonl`（`EXDEV` 安全回落拷贝，源缺失写空文件），由 `ArchiveRollbackGuard` RAII 守卫覆盖提交前全部 `?` 早退回滚；提交后由 `enqueue_async_json_archive_compression` 在后台线程写入分块 `.jsonl.gz`，CAS 更新 DB 路径（`update_archive_log_path_if_matches`：`Ok(true)` 删源，`Ok(false)` / `Err` 删 `.gz` 保源）。
   - 异步压缩与 `src-tauri/src/features/agent_session/session_log_gc.rs`（`compress_legacy_plain_archives`、`evict_over_quota`）经 `ActiveAsyncArchiveRegistry` 严格互斥，并升级 GC 存量压缩为去推理分块 gzip；TUI 归档保持既有同步逻辑不变。
3. **后端双向滑动窗口、推理分级裁剪与 `viewScope` 隔离**：
   - `ReadAgentTimelineInput` 新增 `afterLogOffset`、`viewScope`（`TimelineViewScope`: `all` / `main` / `subagent`）、`subagentId`、`maxBytes` 与 `maxItems`；`ReadAgentTimelineResult` 新增 `hasLater`、`logSizeBytes`、`reasoningOmitted` 与 `subagentSummaries`（`TimelineSubagentSummary`）。`beforeLogOffset` 与 `afterLogOffset` 同传，或 `viewScope == "subagent"` 缺少有效 `subagentId`，均返回 `AgentSessionValidationFailed`。
   - 单页默认预算：`TIMELINE_PAGE_MAX_ITEMS = 80`、`TIMELINE_PAGE_MAX_TOOL_CALLS = 50`、`TIMELINE_PAGE_MAX_BYTES = 2 MiB`。
   - 推理裁剪策略：归档零反序列化跳过全部 `reasoning`（实际跳过至少一条时置 `reasoningOmitted = true`）；运行态 `< 10 MiB` 全留、`>= 10 MiB` 保留尾部最多 5 条且累计 `<= 1 MiB`；全模式跳过 `usage_updated`。
   - 归档或非 `running` 会话仅在缺 `model`/`effort` 时探测头部 `PREFIX_HEADER_PROBE_BYTES = 64 KiB` 与尾部最多 `PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES = 4 MiB`，孤儿 `Running` 子代理仅内存收口为 `Ended` 不再 append 磁盘。
4. **前端双向窗口、内存硬上限与 Subagent Tab 独立加载**：
   - 消息流硬上限：`MAX_SESSION_WINDOW_ENTRIES = 300`、`MAX_SESSION_WINDOW_BYTES = 8 MiB`（`trim_tail` / `trim_head` 均保底 `>= 1` 条），缓存采用 `${projectId}:${sessionId}:${viewScope}:${subagentId ?? ""}` 复合键、`MAX_CACHED_SESSIONS = 8` 与 `MAX_TOTAL_CACHE_BYTES = 32 MiB` LRU；`coveredLogOffset` 优先 O(1) 读取 `latestLogOffset`。
   - 折叠热区在既有 `FOLD_HOT_TURN_LIMIT = 50` 基础上叠加单 Turn `FOLD_HOT_TOOL_CALL_LIMIT = 40` 已完成工具正文限制。
   - `JsonSessionWorkspaceHost` 传 `viewScope: "main"`（带 `subagentId` 的完整 `timeline` 仅更新 `subagentRoster`，`timeline_delta` 仅隔离 `entries` 并推进 `logSizeBytes`）；`SessionSubagentTabView` 与 `TeamSubagentTabHost` 独立挂载 `viewScope: "subagent"` 并接入 `useLoadLaterTimeline` / `LoadLaterHistoryBar`（`hasLaterHistory === true` 时强制禁用「正在思考…」）。
   - `src/features/agents/message-stream/use-prepend-scroll-anchor.ts` 兼容头部裁剪高度缩小补偿；`src/features/agents/message-stream/agent-message-cards.tsx` 中 `expandedEntryIds` 转为 `Set` 做 O(1) 查找。
5. **完成后清理缓存并关闭当前视图**：
   - 新增 `cleanupAndCloseCompletedSessionView`，复用 `clearLinkedSessionClientState` 与 `deleteCachedSessionStatesForSession`，在列表刷新前执行；仅当 `currentSessionIdRef.current === completedSessionId` 时调用 `onSelectSession?.(null)` 回到空态，防止误关用户已切换的新会话并消除完成后多余的只读 `read_agent_timeline`。

## 后果

- **实测首屏收益**（894 MB 真实归档 `archive-project-8-issue-493-session-517.jsonl.gz`，`viewScope = Main`、`is_archive_log = true`，debug unoptimized 高负载）：旧单流 gzip 为 `202.6s`，分块 gzip 为 `13.85s`（`14.6×`），明文为 `5.73s`（`35.3×`）；三种格式均返回 `71` 条主内容、`0` 条推理、`58,251` 字节 JSON 与 `28` 条子代理摘要。
- **兼容性**：分块 `.jsonl.gz` 严格符合 RFC 1952 多成员规范，现有解压工具与历史单流 `.gz`、明文 `.jsonl` 均可透明读取；`reasoningOmitted` 与 `LoadLaterHistoryBar` 显式告知用户当前窗口边界与推理省略状态。
- **完成延迟下降**：同步阶段仅做尾部 `64 KiB` 读取与 `rename`，重压缩移出主事务并受 `ArchiveRollbackGuard` 与 `ActiveAsyncArchiveRegistry` 保护，避免事务失败遗留孤儿归档或与 GC 竞态。
- **权衡**：归档不再保存 `reasoning`、`usage_updated` 与临时审批帧，历史回看不再还原思考过程；需要查原生完整记录时仍走 [ADR-0070](./0070-open-original-agent-session-tab.md) 的「打开原始会话」入口。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 另建独立侧车索引文件（如 `.jsonl.gz.idx`） | 增大文件移动、GC、孤儿清理与原子替换的一致性负担；尾标 `FEXTRA` `RWIDX001` 单文件自包含且兼容标准 gzip 工具 |
| 将全部历史迁移进 SQLite 或启用虚拟列表重构 | 违背会话日志文件系统存储边界且改动面过宽；双向窗口 + 300 条 / 8 MiB 硬上限已把单视图内存和渲染规模封顶 |
| 完成时在事务内同步执行去推理分块 gzip 压缩 | 数百 MiB 日志会导致完成弹窗长阻塞；同步 `rename` + 后台压缩 CAS 既保持即时完成又保住原子回滚 |
| 归档回看保留全量 `reasoning` 与从头全量加载 | 实测长会话归档体积与首屏解析被推理与子代理明细主导，导致内存峰值失控与数十秒卡顿 |
| 完成后保留当前会话选中态直接展示归档回看 | 会在完成瞬间触发多余的只读 `read_agent_timeline` 全量重水合，用户主动回看时再按需加载即可 |

## 代码事实来源

- 相关决策：[ADR-0025](./0025-tui-issue-archive-conclusion-only.md)、[ADR-0070](./0070-open-original-agent-session-tab.md)
- 契约与术语：`docs/architecture-design/tauri-contract.md`、`CONTEXT.md`
- 后端分块压缩、归档与 GC：`src-tauri/src/features/agent_session/session_log_chunked_gzip.rs`（`CHUNK_TARGET_UNCOMPRESSED_BYTES`、`MAX_INDEX_CHUNKS`、`ChunkedGzipWriter`、`for_each_chunked_gzip_line_forward`、`with_atomic_chunked_gzip_writer`）、`src-tauri/src/features/agent_session/session_log_line.rs`（`SESSION_LOG_LINE_MAX_BYTES`、`read_session_log_line_at`）、`src-tauri/src/features/agent_session/timeline_compact.rs`（`TimelineCompactor`）、`src-tauri/src/features/agent_session/session_log_gzip_window.rs`（`GzipWindowScanMeta`、`for_each_gzip_tool_call_window_with_meta_until`）、`src-tauri/src/features/agent_session/session_log_archive_filter.rs`（`should_retain_archive_event`）、`src-tauri/src/features/agent_session/session_log_archive.rs`（`build_lossless_json_archive`）、`src-tauri/src/features/agent_session/async_archive.rs`（`stage_json_session_archive_sync`、`enqueue_async_json_archive_compression`、`rollback_staged_or_temp_archive`）、`src-tauri/src/features/agent_session/archive_rollback_guard.rs`（`ArchiveRollbackGuard`）、`src-tauri/src/features/agent_session/session_log_gc.rs`（`run_session_log_gc_with`）
- 后端双向窗口与 DTO：`src-tauri/src/types/agent_session_timeline.rs`（`TimelineViewScope`、`TimelineSubagentSummary`、`ReadAgentTimelineInput`、`ReadAgentTimelineResult`）、`src-tauri/src/features/agent_session/timeline_filter.rs`（`RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES`、`RUNTIME_COMPACT_MAX_REASONING_COUNT`、`RUNTIME_COMPACT_MAX_REASONING_BYTES`、`TIMELINE_PAGE_MAX_ITEMS`、`TIMELINE_PAGE_MAX_TOOL_CALLS`、`TIMELINE_PAGE_MAX_BYTES`、`PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES`、`PREFIX_HEADER_PROBE_BYTES`、`validate_timeline_input`）、`src-tauri/src/features/agent_session/session_log_window.rs`（`log_logical_size`、`for_each_log_line_reverse`、`for_each_log_line_forward`）、`src-tauri/src/features/agent_session/lifecycle/observe.rs`
- 前端窗口、缓存、Hook 与收尾关闭：`src/features/agents/agent-session-commands.ts`（`readAgentTimeline`）、`src/features/agents/agent-stream-types.ts`（`TimelineViewScope`、`TimelineSubagentSummary`）、`src/features/agents/message-stream/message-stream-memory.ts`（`MAX_SESSION_WINDOW_ENTRIES`、`MAX_SESSION_WINDOW_BYTES`、`MAX_TOTAL_CACHE_BYTES`、`pruneRuntimeReasoningEntries`、`enforceWindowMemoryBudget`）、`src/features/agents/message-stream/message-stream-fold.ts`（`FOLD_HOT_TURN_LIMIT`、`FOLD_HOT_TOOL_CALL_LIMIT`）、`src/features/agents/message-stream/message-stream-append.ts`（`appendLaterHistoryEntries`）、`src/features/agents/message-stream/message-stream-cache.ts`（`deleteCachedSessionStatesForSession`、`coveredLogOffset`）、`src/features/agents/message-stream/use-load-later-timeline.ts`（`useLoadLaterTimeline`）、`src/features/agents/message-stream/load-later-history-bar.tsx`、`src/features/agents/message-stream/use-agent-message-stream.ts`、`src/features/agents/message-stream/use-prepend-scroll-anchor.ts`、`src/features/agents/message-stream/agent-message-cards.tsx`、`src/features/agents/session-pane/json-session-workspace-host.tsx`、`src/features/agents/session-workspace/session-subagent-tab-view.tsx`、`src/features/agents/workflow-run/team-subagent-tab-host.tsx`、`src/features/agents/close-completed-session-view.ts`（`cleanupAndCloseCompletedSessionView`）、`src/features/agents/use-session-lifecycle-actions.ts`、`src/features/agents/single-window/single-window-sessions-pane.tsx`
