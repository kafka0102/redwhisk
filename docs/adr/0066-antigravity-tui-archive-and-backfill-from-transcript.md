# 0066. Antigravity TUI 完成归档与展示形式切换回填读取本机 transcript

## 状态

采纳（已执行）。

## 背景

[ADR-0063](./0063-antigravity-cli-and-acp-json-mode.md) 接入了 Antigravity（`agent_type = "antigravity"`）的 `json`（`agy acp`）与 `tui`（交互式 `agy` CLI）双展示形式，但 TUI 侧的归档与展示形式切换回填仍存在缺口：

1. **TUI 完成归档信息丢失**：`build_tui_issue_session_archive` 尚未接入 Antigravity 本机会话记录，直接回退读取 PTY 原始运行日志并截取尾部 `TUI_ARCHIVE_SNAPSHOT_MAX_BYTES`（256 KiB）做终端提取（`extract_tui_archive_text_from_snapshot`）。交互式 `agy` TUI 采用全屏重绘，大体积运行日志截取尾部后往往只剩最后一句输出与底部 `? for shortcuts` 状态栏，无法还原完整多轮问答与结论。
2. **`tui → json` 展示形式切换为空白**：[ADR-0053](./0053-session-display-mode-switch-and-completed-review.md) 要求切到 `json` 时从本机会话记录回填已完成轮次，但 `display_mode_switch_backfill::completed_turns` 对 `AgentType::Antigravity` 未接入读取逻辑，且会话在库内缺失 `provider_session_id` 时也需现场单次补查并透传给回填器。

Antigravity CLI 在本机 `~/.gemini/antigravity-cli/brain/<provider_session_id>/.system_generated/logs/` 下落盘了结构化 `transcript_full.jsonl`（未截断全量记录）与 `transcript.jsonl`，并在 `~/.gemini/antigravity-cli/conversation_summaries.db` 维护会话摘要索引，可直接作为统一的本机事实源。

## 决定

1. **统一读取器与适用边界（`antigravity_tui_archive`）**：
   - 新增 `antigravity_tui_archive` 模块，对外提供 `antigravity_session_turns`（输出 `Vec<AntigravityTurn>`）与 `antigravity_session_archive_text`，供 TUI Issue 完成归档与 `tui → json` 轮次回填共用。
   - 仅当 `source.agent_type == Some(&AgentType::Antigravity)` 且 `source.antigravity_cli_root` 存在（生产由 `user_home` 拼接 `ANTIGRAVITY_CLI_DIR = ".gemini/antigravity-cli"`，测试经 `TuiSessionLogSource::with_antigravity_cli` 注入临时目录）时尝试读取本机 transcript；其余类型与缺少根目录的调用直接返回 `None`。
2. **本机事实源路径与优先级**：
   - 目标日志目录固定为 `<cli_root>/brain/<provider_session_id>/.system_generated/logs/`：
     1. 优先读取未截断的 `transcript_full.jsonl`（`primary.is_file()`）；
     2. 仅当 `transcript_full.jsonl` 不存在时，回退读取同目录 `transcript.jsonl`。
   - 若两文件均不存在、文件无任何非空行、或任一非空行 `serde_json::from_str::<Value>` 解析失败，整体返回 `None` 触发终端提取回退，避免半残 JSONL 生成残缺归档。
3. **安全路径分量校验（防路径穿越）**：
   - `is_safe_provider_session_id` 对 `provider_session_id` 执行 `trim()` 后校验：必须非空，不得包含 `/`、`\`、`..`、`\0`，且 `Path::new(id).components()` 必须恰好仅有一个 `Component::Normal(_)`。
   - 不合法的标识直接拒绝拼路径并返回 `None`，绝不读取 `brain/` 目录之外的任意文件。
4. **缺失 `provider_session_id` 时的单次补查**：
   - 当 `source.provider_session_id` 为 `None` 或仅含空白，且 `session_cwd`（非空）与 `session_started_at`（`Some(ts)`）同时存在时，`resolve_antigravity_session_id` 调用 `antigravity_session_id_capture::resolve_once(&cli_root.join("conversation_summaries.db"), &cwd.to_string_lossy(), started_at)` 单次匹配会话 ID，再经安全校验与路径优先级读取 transcript。
   - 若调用方传入了非空 `provider_session_id`（即便校验非法或对应 transcript 缺失），绝不越权去 `conversation_summaries.db` 匹配其他会话，直接返回 `None` 交由终端提取回退。
5. **JSONL 逐轮提取口径与 [ADR-0055](./0055-tui-archive-user-prompt-marker-for-review-cards.md) 排版**：
   - **用户轮**：仅识别 `type == "USER_INPUT"` 且 `source == "USER_EXPLICIT"` 的记录；从 `content` 中截取第一个 `<USER_REQUEST>` 与最后一个 `</USER_REQUEST>` 之间的文本并 `trim()`（保留内部段落空行）。缺失成对标签或提取后为空时跳过，不泄露 `<ADDITIONAL_METADATA>`、`<USER_SETTINGS_CHANGE>`、`<SYSTEM_MESSAGE>` 等包装标签。
   - **助手结论**：仅识别 `type == "PLANNER_RESPONSE"` 且 `source` 为 `None` 或 `Some("MODEL")` 的记录；忽略 `thinking` 字段与 `tool_calls` 参数详情；`tool_calls` 为 `None`、`Value::Null` 或空数组 `[]` 时记为无工具调用（`tool_calls_present_and_nonempty == false`）。
   - **忽略无关记录**：`GENERIC`、`SYSTEM_MESSAGE`、`CHECKPOINT`、`ERROR_MESSAGE` 与其它未知 `type` 一律忽略。
   - **逐轮配对**：对相邻两个有效用户轮之间（末轮至文件末尾）的切片，倒序寻找第一条无非空 `tool_calls` 且 `content.trim()` 非空的助手记录作为该轮 `conclusion`；某轮缺少合格结论时保留该轮用户块、`conclusion = None`，不跨轮借取结论也不混入 `ERROR_MESSAGE`；若全文件无任何有效用户轮则返回 `None`。
   - **纯文本归档排版**：复用 `codex_tui_archive::{push_user_archive_block, normalize_archive_block}`，用户块每行（含原文空行）加 `› ` / `›` 引导符，结论块去除 `<issue-comment>` / `</issue-comment>` 标签并保留 `#` 标题与段落空行，块间以 `"\n\n"` 拼接并由 `log_path.rs` 在文件末尾统一补 `"\n"`。
6. **完成归档接线与终端页脚 `? for shortcuts` 清理**：
   - `build_tui_issue_session_archive`（`log_path.rs`）在原生来源链末尾追加 `.or_else(|| antigravity_session_archive_text(source))`；定位或解析失败时静默回退终端快照提取，不阻塞 Issue 完成事务。
   - `terminal_archive_clean_classify::is_tui_footer_chrome_line` 新增 `|| line.trim_start().starts_with("? for shortcuts")`，清理 `? for shortcuts` 与 `? for shortcutsaccept-edits` 等 Antigravity 底部状态栏，确保终端回退路径下的归档与 `latest_output` 不落为页脚噪声。
7. **`tui → json` 展示形式切换轮次回填与 ID 透传**：
   - `display_mode_switch_backfill::completed_turns` 在构造 `TuiArchiveSource` 后显式链式调用 `.with_provider_session_id(Some(provider_session_id.to_string()))`，将 `AgentSessionService::switch_agent_session_display_mode` 通过 `backfill_missing_tui_provider_session_id` 现场补查并落库的 `provider_session_id` 透传给读取器（不依赖可能为空的旧 `session.provider_session_id`）。
   - `completed_turns` 将 `AgentType::Antigravity` 映射到 `antigravity_session_turns(source)`，由 `write_backfill_jsonl` 写出仅包含 `AgentTimelineItem::UserMessage` 与 `AgentTimelineItem::AssistantMessage` 的结构化 JSONL（不含思考过程与工具调用）；缺失 transcript 时切换仍成功并生成空 JSONL。
8. **不自动迁移存量归档**：
   - 沿用 [ADR-0045](./0045-tui-codex-archive-and-usage-from-session-log.md)、[ADR-0052](./0052-grok-tui-archive-from-session-store.md)、[ADR-0053](./0053-session-display-mode-switch-and-completed-review.md) 与 [ADR-0055](./0055-tui-archive-user-prompt-marker-for-review-cards.md) 策略，产品代码不自动扫描或重写已落盘历史归档；对已归档的 Issue 再次走完成流程时保持幂等不覆盖。

## 后果

- Antigravity TUI 会话在 Issue 完成后能够按轮输出带 `›` 分卡的用户请求与最终结论正文，避免大日志截取尾部后只剩底部 `? for shortcuts` 栏。
- Antigravity 从 `tui` 切到 `json` 时可同步回填切换前已完成的对话轮次，且在库内原缺 `provider_session_id` 时仍可经单次补查完成回填。
- 严格的路径分量校验与整体回退机制确保缺失本机目录、非法 ID 或损坏 JSONL 时安全降级，不破坏现有完成与切换事务。
- 提取逻辑依赖 Antigravity CLI 本机 JSONL 事件结构（`USER_INPUT` / `USER_EXPLICIT` / `<USER_REQUEST>`、`PLANNER_RESPONSE` / `MODEL` / `tool_calls`）；若 CLI 上游变更存储格式，在解析器适配前将自动降级为终端提取。
- 存量历史错误归档保持原样，不引入隐式批处理或库表迁移开销。

## 替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 仅增强终端快照提取与状态栏过滤、不读本机 transcript | 全屏 TUI 重绘与 256 KiB 尾部截断仍会导致早期轮次和完整正文永久丢失 |
| 优先读取 `transcript.jsonl` 而非 `transcript_full.jsonl` | `transcript.jsonl` 为紧凑/截断副本，长会话无法保留完整历史轮次 |
| 显式 `provider_session_id` 无效或缺失文件时继续查询 `conversation_summaries.db` | 可能误命中同目录其它会话，导致跨会话串档与目录穿越校验旁路 |
| 完成归档与 `tui → json` 回填各自解析 transcript JSONL | 两套解析逻辑容易产生提取口径分歧，增加维护与回归成本 |
| 启动或完成时自动迁移历史已落盘的错误 TUI 归档 | 违反历史归档只读不可变约定（ADR-0045 / 0052 / 0053 / 0055），且旧会话本机记录可能已不存在 |

## 代码事实来源

- `src-tauri/src/features/agent_session/antigravity_tui_archive.rs`（`ANTIGRAVITY_CLI_DIR`、`antigravity_session_archive_text`、`antigravity_session_turns`、`resolve_antigravity_session_id`、`is_safe_provider_session_id`、`antigravity_transcript_path`、`parse_antigravity_records`、`extract_user_request_body`、`antigravity_turns`、`last_finished_assistant`）
- `src-tauri/src/features/agent_session/codex_tui_archive.rs`（`TuiSessionLogSource`、`with_antigravity_cli`、`push_user_archive_block`、`normalize_archive_block`）
- `src-tauri/src/features/agent_session/grok_tui_archive.rs`（`TuiArchiveSource`、`with_provider_session_id`、`as_log_source`）
- `src-tauri/src/features/agent_session/log_path.rs`（`build_issue_session_archive`、`build_tui_issue_session_archive`、`TUI_ARCHIVE_SNAPSHOT_MAX_BYTES`、`extract_tui_archive_text_from_snapshot`）
- `src-tauri/src/features/agent_session/terminal_archive_clean_classify.rs`（`is_tui_footer_chrome_line`）
- `src-tauri/src/features/agent_session/display_mode_switch_backfill.rs`（`completed_turns`、`write_backfill_jsonl`）
- `src-tauri/src/features/agent_session/display_mode_switch.rs`（`AgentSessionService::switch_agent_session_display_mode`、`NativeSessionHomes`）
- `src-tauri/src/features/agent_session/antigravity_session_id_capture.rs`（`resolve_once`）
- `src-tauri/src/features/agent_session/tui_provider_session_capture.rs`（`backfill_missing_tui_provider_session_id`）
- `src-tauri/src/features/agent_session/mod.rs`、`src-tauri/src/features/issue/service.rs`（`production_grok_user_home` 与完成归档调用路径）
- 测试：`src-tauri/src/features/agent_session/log_path_antigravity_archive_tests.rs`、`src-tauri/src/features/agent_session/tui_start_tests/switch/switch_antigravity.rs`、`src-tauri/src/features/issue/antigravity_tui_archive_tests.rs`
- 相关文档：`CONTEXT.md`（「Issue Session 归档」「展示形式切换」「Antigravity」）、[ADR-0045](./0045-tui-codex-archive-and-usage-from-session-log.md)、[ADR-0052](./0052-grok-tui-archive-from-session-store.md)、[ADR-0053](./0053-session-display-mode-switch-and-completed-review.md)、[ADR-0055](./0055-tui-archive-user-prompt-marker-for-review-cards.md)、[ADR-0063](./0063-antigravity-cli-and-acp-json-mode.md)
