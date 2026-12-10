# T3 Code Session 能力、存储归档与消息流交互差距调研（Issue #443）

> - **初次调研日期**：2026-12-08；**合并 `main` 重梳日期**：2026-12-10
> - **一手源码基准**：
>   - T3 Code：`/Users/yujianjia/workspace/open/coding/t3code`（`@t3tools/desktop` `0.1.13` 快照，文件时间停留在 `2026-12-05 10:45`，无新增变更）。
>   - RedWhisk：合并 `main`（`ae51e8fb`）后的当前工作区（包含 Issue #475、#477、#480、#481 等全部最新改动）。

---

## 既有调研与近期落地盘点（截至 2026-12-10 `main`）

仓库内已有 **3 份前序关联文档**，且 `12-06`～`12-10` 合入 `main` 的改动已解决一部分旧差距：

1. **前序 T3 Code 与竞品调研**：
   - [2026-12-05 T3 Code 深度能力调研与单窗口改版分析](./2026-12-05-t3code-capabilities-and-single-window-redesign-research.md)：覆盖单窗口模型、运行中切 Agent、存储膨胀初诊、渲染对比、Subagent、HTML/截图内联与编排。
   - [2026-12-07 T3 Code 输入框命令语法与 Skill 加载调研](./2026-12-07-t3code-composer-command-syntax-and-skill-loading-research.md)：覆盖 `/` `$` `@` `#` 触发器与跨 Provider Skill 投递。
   - [2026-12-08 Multica、Orca 与多 Agent 协作调研](./2026-12-08-multica-orca-agent-team-and-handoff-research.md)：覆盖多 Agent Team、Worktree 交接与远端协同。
   - 性能分析参考：[单窗口多会话与多终端性能优化方案](../superpowers/plans/2026-12-08-single-window-performance-optimization.md)。
2. **`main` 最新已落地项（相对 `12-08` 初次调研时的增量变化）**：
   - **Composer `$` Skill 与 `/` 原生指令补全已落地（Issue #475）**：新增 [composer-trigger.ts](../../src/features/agents/composer/composer-trigger.ts)、[composer-trigger-menu.tsx](../../src/features/agents/composer/composer-trigger-menu.tsx)、[use-composer-trigger-menu.ts](../../src/features/agents/composer/use-composer-trigger-menu.ts) 并接入 [agent-composer.tsx](../../src/features/agents/composer/agent-composer.tsx#L180-L278)；后端新增 [slash_commands.rs](../../src-tauri/src/agent/slash_commands.rs)、[acp_commands.rs](../../src-tauri/src/agent/acp_commands.rs)、[skill_prompt.rs](../../src-tauri/src/agent/skill_prompt.rs) 与 [skill_dispatch.rs](../../src-tauri/src/agent/claude_streaming/skill_dispatch.rs)，支持跨 Provider 原生 `/` 命令实时发现、Worktree SWR Skill 缓存与 `$skill` 发送期归一化投递。
   - **纯单窗口工作台全面收敛（Issue #477 / [ADR-0072](../adr/0072-remove-multi-window-mode.md)）**：彻底移除多窗口模式、窗口切换与孤儿旧壳层，收敛为纯单窗口主工作台 + `session-monitor` 浮窗；重构顶栏与左侧 6 图标栏、Issue/PR 常驻双 Tab、折叠终端面板与所有项目 MRU 活跃树、跨项目会话通知与提示音；同步落地 LRU 不淘汰当前选中非运行会话、Antigravity 用量计入子代理、变更冲突一键起会话、中文右侧 Tab 改为「子代理」及顶栏错误统一居中弹窗。
   - **停滞检测修复（Issue #481）**：[parent-output-stall.ts](../../src/features/agents/message-stream/parent-output-stall.ts#L1-L40) 与 [agent-message-stream.tsx](../../src/features/agents/message-stream/agent-message-stream.tsx#L155-L158) 将无新输出停滞阈值从 `3` 分钟调至 `5` 分钟，主会话监测全量流（计入子代理输出）避免等待子代理误报停滞，子代理独立 Tab 仅监测自身输出。
   - 更早（`12-06`）已落地见 [任务 5 完成记录](../superpowers/plans/single-window-workbench/task-05-storage-cleanup-and-stream-enhancements.md)：停止拷贝 `replay/`、部分删除清理、JSONL `Shell`/`Unknown` 64 KiB 截尾、WorkLog 折叠组、内联图片 Lightbox、沙箱 HTML 预览卡、中区 Subagent Tab 与独立会话完成归档。
3. **本分支核心议题“零变化项”确认**：
   - **存储与归档机制**（JSON 有损单文件与 512 KB 尾读、TUI 原生会话 ID 捕获缺失与 256 KiB / 48 行 PTY 刮屏、4 处磁盘孤儿泄漏与 JSONL 部分字段漏截尾）在 `main` 上**未改动**；
   - **任务二**（用户消息卡片右上角复制按钮）与 **任务三**（AI「正在思考…」不随后续执行更新）在 `main` 上**均未改动**，原诊断结论与改造方案 100% 有效。

---

## 一页核心结论

1. **Session 处理能力**：合并 `main` 后，RedWhisk 已补齐纯单窗口工作台（[ADR-0072](../adr/0072-remove-multi-window-mode.md)）、`$`/`/` 指令与 Skill 补全及 5 分钟含子代理停滞检测；相对 T3 Code，核心处理差距集中在**多条可编辑/插队排队、Checkpoint 回滚重编辑、Fork/Side chat、运行中 4 档权限切换与 `Ask-User`/`Secret` 专用交互卡、跨 Provider Context Handoff、限额自动续跑**。
2. **存储与归档痛点根因（`main` 未变）**：T3 Code **以 SQLite 投影为唯一事实源 + 写入截尾 + 自动裁剪/增量回收 + 归档只停进程不删数据**，回看 100% 无损；RedWhisk 把对话全放**磁盘单文件**，归档时被迫有损裁成极简文本/Markdown 并删掉原文件——尤其 **TUI 模式下 Claude/OpenCode 原生 TUI 根本不捕获 `provider_session_id`（100% 退化至末尾 256 KiB / 仅留最后一帧 48 行的脆弱 PTY 刮屏）**，导致归档质量严重不稳定。
3. **用户消息复制按钮（任务二，`main` 未变）**：RedWhisk 当前仅代码块和右侧栏详情支持复制，实时流 `UserMessageCard` 与归档回看 `ReviewCardView` 均缺复制按钮；可复用 [copyTextToClipboard](../../src/shared/commands/copy-text-to-clipboard.ts) 在用户气泡右上角补 icon 按钮。
4. **AI「正在思考」状态更新（任务三，`main` 未变）**：截图连续出现 7 个「正在思考…」的根因是前端把整轮 `isTurnActive` 透传给全部历史 `ReasoningCard`，而除 Claude 流式块外各 Provider 实时推送均不带 `durationMs`。参考 T3 Code `settleSupersededReasoning`，**前端只需在非末尾条目或轮次结束时立即将推理块结算为「完成思考」**即可根治。
5. **Session 执行页面 Diff（任务四）**：已按合并 `main` 后最新现状更新第四节 7 大区能力对比表及第六节**新开 Session 执行提示词**。

---

## 一、任务一（上）：T3 Code Session 处理能力与 RedWhisk 不足

### 1.1 T3 Code 核心 Session 处理能力清单

| 能力域 | T3 Code 实现与核心指令 | 源码位置 |
| :--- | :--- | :--- |
| **生命周期与状态整理** | `thread.create` / `archive` / `unarchive` / `delete` / `metadata.update`（改名）/ `pin` / `settle`（已完成留在列表）/ `snooze` / `tag.set` / `mark-unread` / `workspace.move` / `adopt-folder` | `t3code/packages/contracts/src/orchestrationV2.ts:3450-3636, 4024-4043` |
| **运行中五模调度与队列** | `message.dispatch` 支持 `start_immediately`、`steer_active`、`restart_active`、`queue_after_active`、`defer_start`；多条队列支持 `queued-run.edit` / `cancel` / `reorder` / `promote-to-steer` | `t3code/packages/contracts/src/orchestrationV2.ts:3751-3888`<br>`t3code/apps/web/src/components/chat/QueuedRunsControl.tsx:115-263` |
| **中断、强杀与自动续跑** | 软中断 `run.interrupt` + 无响应检测与 `forceStopThread`；中断后一键 Resume；服务重启 `ProviderRuntimeRecoveryService` 回收孤儿；`UsageLimitRecoveryWorker` 限额到期自动续跑 | `t3code/packages/contracts/src/orchestrationV2.ts:3826-3846`<br>`t3code/apps/server/src/orchestration-v2/{ProviderRuntimeRecoveryService,UsageLimitRecoveryWorker}.ts` |
| **权限与专用交互卡** | `runtimeMode` 4 档随时切换（Supervised / Auto-accept edits / Auto / Full access）；`runtime-request.respond`（支持“本会话始终允许”与带反馈拒绝）；`user_input_request`（多题问答卡 + 1-9 快选）；`secret_request`（密钥安全输入不落记录）；子线程审批冒泡父界面 | `t3code/apps/web/src/components/chat/{runtimeModeConfig,ComposerPendingUserInputPanel,SecretRequestCard,ChildThreadApprovals}.tsx` |
| **跨 Provider 切换与交接** | 同线程 `1:N` 绑定 `ProviderThread`；支持同 Provider 热换模型、不支持打断的降级间隙切换、支持 `interrupt_restart` 的即时中断接管；`ContextHandoffService` 按 16K tokens / 64 KiB 确定性裁剪交接 | `t3code/apps/server/src/orchestration-v2/{ProviderSwitchService,ProviderSessionTransitionPolicy,ContextHandoffService}.ts` |
| **Checkpoint 回滚 / Fork / 多模型起跑** | 每轮捕获 Git 隐藏 ref 检查点，`checkpoint.rollback` 支持“仅回会话或连工作树一起还原”并回填输入框；任意助手回复可 Fork 新线程；草稿支持一次勾选多模型并行在多 worktree 起跑 | `t3code/apps/web/src/components/chat/{useTimelineRewind,TimelineAssistantRows,useMultipleModelSend}.ts` |
| **内置 Slash 命令** | `/model`、`/clear`（同线程开启新原生会话，旧记录保留）、`/side` & `/btw`（派生右侧边聊）、`/compact`（手动 + 缓存到期前 `IdleCompactionService` 自动压缩）、`/goal`（目标循环）、`/usage` | `t3code/apps/web/src/components/chat/{useComposerMenuItems,useSideChat}.ts`<br>`t3code/apps/server/src/orchestration-v2/IdleCompactionService.ts` |

### 1.2 与 T3 Code 相比，RedWhisk 的 Session 处理不足（`main` 对齐后）

1. **排队追问仅 1 条内存槽且无实时编辑**：[use-agent-composer.ts](../../src/features/agents/composer/use-agent-composer.ts#L108-L254) 的 `queuedFollowUpCache` 同一 Session 只存 1 条，仅支持取消、不支持多条排队、重排、进框编辑或一键转为 Steer；刷新/重启即丢失。
2. **缺少 Checkpoint 回滚与从任意回复 Fork**：用户消息无法“从此轮回滚并重新编辑”，Assistant 回复无法 Fork 分叉探索，仅支持全局 Worktree/Changes 管理或关闭重构会话。
3. **运行中权限档位与提问交互较单薄**：[permission-card.tsx](../../src/features/agents/message-stream/permission-card.tsx#L149-L160) 仅映射 `accept / decline / cancel` 固定按钮，缺少运行中 4 档权限实时切换、结构化多题 `Ask-User` 卡片、拒绝附带原因及 `Secret` 安全输入卡。
4. **运行中仅能同 Agent 切模型，不能跨 Provider 无缝切换**：当前会话 `agent_sessions` 与单 `provider_session_id` 1:1 绑定，草稿态可任选 Agent，进入会话后受 [composer-controls.tsx](../../src/features/agents/composer/composer-controls.tsx#L123-L145) `mode="session"` 限制只能同 Agent 切模型，无 Context Handoff。
5. **指令与上下文触发剩余差距**：`$` Skill 与 `/` 原生命令已落地，但仍缺少**客户端内置会话命令**（`/clear`、`/side`、`/btw`、`/goal`）、**`@`（文件/线程/模型）与 `#`（PR）上下文触发**、缓存到期前自动 `/compact` 以及限额自动续跑。
6. **无响应强杀兜底仍缺失**：已有停止按键与 `5` 分钟无新输出停滞提示（已计入子代理输出，见 [parent-output-stall.ts](../../src/features/agents/message-stream/parent-output-stall.ts#L1-L40)），但仍缺少对卡死 CLI 进程的强杀确认弹窗与强制终止链路。

---

## 二、任务一（下）：存储与归档机制深度对比

### 2.1 T3 Code 存储架构：为什么既能控制体积又不降归档质量？

| 层级 | T3 Code 存储设计 | 精确体积治理参数 |
| :--- | :--- | :--- |
| **SQLite 事件与投影**<br>（`statev2.sqlite`） | 统一 `orchestration_events` 事件流 + `orchestration_v2_projection_*` 关系投影（前端只读投影）+ contentless FTS5 全文索引 `orchestration_v2_message_search` | • **写入端硬截尾**：`file_change` diff `32 KiB`（`t3code/apps/server/src/orchestration-v2/ProviderEventIngestor.ts:613`）、`command_execution` 走内存旁路并落盘截尾 `64 KiB`（`t3code/apps/server/src/orchestration-v2/CommandOutputHub.ts:29-41`）、动态工具摘要 `16 KiB`（`t3code/apps/server/src/orchestration-v2/WireProjection.ts:28`）、展开按需 `256 KiB`<br>• **事件定时裁剪**：每 `6 小时` 以 `<=10%` CPU 占空比删除超过 **`1 天`** 的历史事件，只留投影与流头（`t3code/apps/server/src/persistence/DatabaseStorage.ts:24, 143-189`、`t3code/apps/server/src/orchestration-v2/ProjectionMaintenance.ts:55`）<br>• **空间回收**：`PRAGMA auto_vacuum = INCREMENTAL`，每 `1 分钟` 回收最多 `1024` 页（`t3code/apps/server/src/persistence/DatabaseStorage.ts:23, 120-138`）；`WAL` 封顶 **`128 MiB`**（`t3code/apps/server/src/persistence/Sqlite.ts:89`） |
| **Git Checkpoint** | 代码快照与 diff 存在目标仓库隐藏 `refs/t3/orchestration-v2/checkpoints/...`，不进 SQLite | 由 `StorageCleanup` 每 `1 小时` 扫描清理已删线程 refs 与孤儿 worktree（`t3code/apps/server/src/storageCleanup.ts:2052-2162`） |
| **磁盘独立目录** | `attachments/`（用户上传与 HTML render 产物）、`logs/provider/`、`browser-artifacts/` | Provider NDJSON 日志单文件 `10 MiB` × `10` 轮转，总计封顶 `512 MiB` / `14 天`（`t3code/apps/server/src/provider/EventNdjsonLogger.ts:28-40`）；`StorageCleanup` 按保留天数清理；`t3 doctor` 阈值 `1 GiB` 离线 `VACUUM` + FTS 重建（`t3code/apps/server/src/cli/doctor.ts:65-193`） |

**核心差异**：T3 Code 的 **`thread.archive` 根本不销毁、不降级历史数据**（`t3code/apps/server/src/orchestration-v2/Orchestrator.ts:5341-5349, 6098-6268`）：
- 归档只把线程标为 `archivedAt = now`、取消未启动 run、释放后台 Provider 进程/MCP 凭据、关闭交互终端缓冲；
- 所有投影消息、工具卡片、思考、子代理、附件与 Git checkpoint **100% 保留**（仅 `deleted_at IS NOT NULL` 软删线程才由 `ThreadDeletion` 清理 11 张内容表与磁盘附件）；
- 取消归档或设为 `Settled` 后，直接复用同一套 `<ChatView>` 渲染，**零失真**。

---

### 2.2 RedWhisk（`main = ae51e8fb`）为什么归档只留一个文件且效果差？

RedWhisk 的 SQLite（[connection.rs](../../src-tauri/src/db/connection.rs#L56-L62)）仅开启 WAL、未配置 `auto_vacuum` 与 `journal_size_limit`；`agent_sessions` 与 `session_events` **不存任何对话内容**，全部对话正文依赖 `session-logs/runtime/project-{id}/` 下的单个文件。归档时为释放运行日志体积并适配旧回看器，采取了**“单文件有损摘要 + 删除原运行日志”**策略，导致 JSON 与 TUI 双双失真（`main` 上未对此做任何修改）：

#### (A) JSON 模式归档：主动裁掉结构化内容 + 回看强制降级与 512 KB 截尾

1. **后端只留 3 类纯文本**：[session_log_archive.rs](../../src-tauri/src/features/agent_session/session_log_archive.rs#L35-L94) 扫描 `.jsonl` 时仅保留 `user_message`、`assistant_message`、`error`，**直接丢弃**全部 `ToolCall`（命令/输出/读写/diff）、`Reasoning`、`Todo`、`Compaction`、`SubagentRoster` 与权限/用量/模型事件，时间戳硬编码置 `0`（[log_path.rs](../../src-tauri/src/features/agent_session/log_path.rs#L308-L351)），随后**删除 `runtime/*.jsonl`**（[issue/service.rs](../../src-tauri/src/features/issue/service.rs#L1695)、[standalone_complete_archive.rs](../../src-tauri/src/features/agent_session/standalone_complete_archive.rs#L94-L96)）。
2. **前端强制切入极简回看组件**：[session-workspace-pane.tsx](../../src/features/agents/session-pane/session-workspace-pane.tsx#L103-L149) 一旦判定完成态，一律不挂载 `JsonSessionWorkspaceHost`，清空 subagents，强制渲染 [AgentTuiArchiveMarkdownView](../../src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx#L100-L133)：
   - 无工具卡、无思考块、无工作区文件跳转链接、无附件图片展示，且带 `subagentId` 的助手输出会直接混排成普通主回复；
   - 通过 `readAgentSessionTerminal` 只读**文件末尾 `512_000` 字节**（[agent-tui-archive-path.ts](../../src/features/agents/session-pane/agent-tui-archive-path.ts#L235)）：超 512 KB 的长会话**早期轮次静默丢失**，截断处的那一行 JSON 还会因半截失效被静默跳过。

#### (B) TUI 模式归档：外挂本机记录缺失严重 + 极脆的 PTY 兜底刮屏

[build_tui_session_archive](../../src-tauri/src/features/agent_session/log_path.rs#L232-L262) 优先尝试 5 家 CLI 的本机私有会话文件（按只抽「用户 `›` 块 + 每轮最后结论」口径），全部失败则退化读原始 PTY `.log`。**两条路径都会丢光过程与工具**，且提取链路极脆弱：

| Provider | 源码依据 | 实际提取依赖与高发失败/退化根因 |
| :--- | :--- | :--- |
| **Claude Code** | [claude_tui_archive.rs](../../src-tauri/src/features/agent_session/claude_tui_archive.rs#L18-L214)<br>[tui_provider_session_capture.rs](../../src-tauri/src/features/agent_session/tui_provider_session_capture.rs#L59-L74) | 1. **原生 TUI 启动根本不捕获 `provider_session_id`**：捕获分发函数只处理 Codex / Grok / Antigravity，且未传 `--session-id`。**原生 TUI 启动的 Claude `provider_session_id` 恒为 `NULL`，100% 退化走 PTY！**<br>2. 任一损坏 JSON 行（如强杀半截行）即 `ok()?` 整份作废退回 PTY；路径编码硬编码。 |
| **OpenCode** | [opencode_tui_archive.rs](../../src-tauri/src/features/agent_session/opencode_tui_archive.rs#L18-L87)<br>[tui_provider_session_capture.rs](../../src-tauri/src/features/agent_session/tui_provider_session_capture.rs#L59-L74) | 1. **同 Claude：原生 TUI 没有任何 `provider_session_id` 捕获或回填路径**，100% 退化 PTY！<br>2. `opencode.db` 严格字面比对 `session.directory == cwd`（未 `canonicalize`，macOS symlink 易失配）。 |
| **Codex** | [codex_tui_archive.rs](../../src-tauri/src/features/agent_session/codex_tui_archive.rs#L104-L127)<br>[codex_session_id_capture.rs](../../src-tauri/src/features/agent_session/codex_session_id_capture.rs#L18-L20) | 1. 启动后仅 **5 秒** 轮询捕获窗，慢启动即失配退化 PTY；同目录并发易串话。<br>2. 只取每轮最后一条 `AgentMessage`，丢弃同轮前置说明与工具过程。 |
| **Grok** | [grok_tui_archive.rs](../../src-tauri/src/features/agent_session/grok_tui_archive.rs#L185-L290)<br>[issue/service.rs](../../src-tauri/src/features/issue/service.rs#L2036) | 1. 归档前未调用 `backfill_missing_tui_provider_session_id`，若启动 30s 内未捕获即直接退化 PTY。<br>2. 强依赖 `<user_query>` 标签，无标签或单行 JSON 损坏全盘作废；`internal_user` 会截断后续结论。 |
| **Antigravity** | [antigravity_tui_archive.rs](../../src-tauri/src/features/agent_session/antigravity_tui_archive.rs#L75-L205) | 强依赖 `<USER_REQUEST>` 与 `PLANNER_RESPONSE` 字段，单行 JSON 损坏即作废。 |
| **PTY 兜底提取** | [log_path.rs](../../src-tauri/src/features/agent_session/log_path.rs#L23,L245-L306)<br>[terminal_archive_render.rs](../../src-tauri/src/features/agent_session/terminal_archive_render.rs#L6-L31,L288-L292)<br>[terminal_archive_clean.rs](../../src-tauri/src/features/agent_session/terminal_archive_clean.rs#L210-L243) | **最不稳定根因（三重失真）**：<br>1. **只读末尾 `256 KiB`**：全屏 TUI 频繁重绘几秒写满 256 KiB，前序多轮已掉出窗口。<br>2. **48×400 自研 VT 只留最后一帧**：不支持 scroll region，且 `join_frames` **直接丢弃历史帧只返回最后一屏（48 行）**。<br>3. **启发式符号识别脆**：只认 `›`/`❯` 与 `•`/`⏺`（不匹配 OpenCode/Grok/Antigravity 等输出时掉进裸清洗），易残存控制符碎片、折行断句或误删 Markdown 表格/代码块。 |

#### (C) 任务 5 之后仍残留的存储漏洞（`main` 合入后再次核实）

1. **列表超限裁剪只软删 DB 不删磁盘**：[agent_session/service.rs](../../src-tauri/src/features/agent_session/service.rs#L1046-L1056) 裁剪超出 50 条的已完成会话及异常结构化会话时仅写 `del = 1`，遗留 `archive/*.log`、`runtime/*` 与 `agent-attachments/{session_id}`。
2. **Issue 退回 Backlog 漏删附件**：[issue/service.rs](../../src-tauri/src/features/issue/service.rs#L1841-L1844) 只删 `linked_session_log_path`，未删 `agent-attachments/{session_id}`。
3. **归档完成未清附件**：完成流只删 `runtime` 日志，附件永留磁盘而归档视图又不渲染。
4. **JSON ↔ TUI 模式切换孤儿与串写**：[display_mode_switch.rs](../../src-tauri/src/features/agent_session/display_mode_switch.rs#L77-L107) 中，`TUI → JSON` 会丢下最大 32 MiB 旧 TUI `.log` 成永久孤儿；`JSON → TUI` 直接复用 `.jsonl` 路径导致裸 ANSI 字节追加写入结构化日志。
5. **JSONL 写入仍无总上限与部分字段未截尾**：[session_log_coalesce.rs](../../src-tauri/src/agent/session_log_coalesce.rs#L151-L180) 仅截尾 `Shell.output` 与 `Unknown.{raw_input,raw_output}`，未覆盖超大 `Read.content` / `Edit.diff` / `Write.content` / `Search.matches`；且单文件无总大小封顶。

### 2.3 存储与归档改进建议（简明路线）

| 优先级 | 动作 | 目标效果 |
| :--- | :--- | :--- |
| **P0 止血** | 补齐列表裁剪/退回 Backlog/TUI→JSON 切换的磁盘与附件清理；`JSON → TUI` 新建 `.log` 不复用 `.jsonl`；JSONL 截尾扩至 `Read/Edit/Write/Search`；取消归档回看 512 KB 尾截断；SQLite 加 `auto_vacuum = INCREMENTAL` 与 `journal_size_limit` | 彻底消除孤儿文件与尾部截断丢历史，控制库体积增长 |
| **P1 JSON 归档无损化** | JSON 模式不再转写有损 3 类文本后删原文件——直接保留经截尾压缩后的结构化 `.jsonl`（或同步精简写入 SQLite 投影表），归档态复用只读 `AgentMessageStreamView` 渲染 | **归档回看效果直接对齐 T3 Code**：保留 WorkLog 折叠、思考过程、文件链接、图片、子代理 Tab |
| **P2 TUI 归档补短与降期望** | 为 Claude/OpenCode 补齐 `provider_session_id` 捕获（Claude TUI 启动传 `--session-id`），Grok 归档前补查，放宽 JSONL 解析容错跳过单行坏数据；不再堆砌脆弱 ANSI 屏刮规则，引导重交互任务优先使用 JSON 模式 + TUI 靠「打开原始会话」回看 | 本机结构化提取命中率接近 100%，避免无底洞修补 VT 刮屏 |

---

## 三、任务二 & 任务三：界面与状态优化调研及调整方案

### 3.1 任务二：用户输入卡片右上角增加复制图标按钮

- **现状核对（`main` 未改动）**：
  - 实时流 [UserMessageCard](../../src/features/agents/message-stream/agent-message-cards.tsx#L275-L309) 与归档回看 [ReviewCardView](../../src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx#L100-L116) 均仅渲染 `.agents-message__bubble--user` + `ExpandableText` + 附件，无复制按钮（全消息流仅代码块 [MessageCodeBlock](../../src/features/agents/message-stream/message-code-block.tsx#L118-L162) 有复制按钮）。
- **T3 Code 参考**：`t3code/apps/web/src/components/chat/TimelineUserMessageRow.tsx:937-949` 与 `t3code/apps/web/src/components/chat/MessageCopyButton.tsx:32-59`——按钮支持鼠标 Hover/Focus 淡入（触控常驻），点击后复制纯文本（含附件上下文引用），成功将图标切为 `CheckIcon` 持续 `1000ms`，失败弹锚定错误 Toast。
- **RedWhisk 推荐调整方案**：
  1. 抽取轻量复用按钮（或直接在 `UserMessageCard` 与 `ReviewCardView` 共享的 `UserMessageBubble` 中实现）：气泡右上角放置 `Copy` 小图标按钮，调用已有 [copyTextToClipboard](../../src/shared/commands/copy-text-to-clipboard.ts)。
  2. **视觉与防遮挡**：`.agents-message__bubble--user`（[message-stream.css](../../src/shared/styles/message-stream.css#L208-L214)）设为 `position: relative`，右上角预留 `padding-right` 或将复制按钮放在气泡右上角悬浮胶囊位（平时浅隐/hover 或 `focus-within` 清晰显现，触控屏常显），确保不遮挡首行文字。
  3. **反馈**：复制成功图标切 `Check`（1.5s 后恢复），失败复用 `toast.error(t("agentsFeature.copyFailed"))`；同步补齐 [zh.json](../../src/shared/i18n/locales/zh.json) / [en.json](../../src/shared/i18n/locales/en.json) `copyUserMessage` 文案键。

### 3.2 任务三：AI「正在思考」状态在思考完毕后更新

- **截图问题根因定位（`main` 未改动，仅行号随合并微调）**：
  1. **前端把整轮活跃态直接映射给所有历史思考卡**：[agent-message-stream.tsx](../../src/features/agents/message-stream/agent-message-stream.tsx#L276-L288) 与 [agent-message-cards.tsx](../../src/features/agents/message-stream/agent-message-cards.tsx#L123-L126) 将轮次级的 `isTurnActive` 传给列表里**每一张** `ReasoningCard`；而 [ReasoningCard](../../src/features/agents/message-stream/agent-message-cards.tsx#L337-L376) 判断逻辑是 `item.durationMs != null ? completedLabel(...) : inProgress ? thinkingLabel : settledLabel`。
  2. **后端仅 Claude 流式强 flush 填 `duration_ms`**：[claude_streaming/session.rs](../../src-tauri/src/agent/claude_streaming/session.rs#L1125-L1148) 会计算 `duration_ms`，而 Codex（[codex_app_server/session.rs](../../src-tauri/src/agent/codex_app_server/session.rs#L1400-L1414)）、Antigravity（[antigravity_streaming/event_mapper.rs](../../src-tauri/src/agent/antigravity_streaming/event_mapper.rs#L315-L320)）、Grok（[grok_streaming/event_mapper.rs](../../src-tauri/src/agent/grok_streaming/event_mapper.rs#L358-L363)）、OpenCode（[opencode_streaming/event_mapper.rs](../../src-tauri/src/agent/opencode_streaming/event_mapper.rs#L81-L86)）实时推送均固定写 `duration_ms: None`（仅重放文件时 [timeline_replay.rs](../../src-tauri/src/features/agent_session/timeline_replay.rs#L227-L233) 靠前后事件时间戳推算）。
  - **直接后果**：当同一轮连续出现 `思考 → 工具 → 思考 → 命令` 时，只要前一段思考没有 `durationMs` 且整轮还在跑，所有历史思考卡都会一直卡在「正在思考…」（甚至发下一轮消息时，上一轮无时长的思考卡还会倒退回「正在思考…」）。

- **T3 Code 是怎么做的**：
  1. **后端闭合**：各 Provider Adapter 在思考块结束或切换至工具/正文时置 `streaming: false, status: "completed"`（Claude `content_block_stop`、Codex `item/completed`、ACP `closeTextStream`）。
  2. **前端兜底自动结算（最关键）**：`t3code/apps/web/src/components/chat/MessagesTimeline.logic.ts:1564-1583` 的 `settleSupersededReasoning` 规定——**只要某条 `reasoning` 不是 timeline 最后一条条目（`index !== entries.length - 1`），无论后端状态是否及时关闭，前端一律直接覆盖为 `"completed"`**；同时快路径保留已结算态，防止后续流式帧冲回进行中。
  3. **文案与视觉**：T3 Code **不给单条思考显示秒数**（仅整轮顶部/折叠条显示 `Working for Xs` → `Worked for Xs`）；单条思考进行中显示 `"Thinking"`（带扫光动效），结束后切为 **`"Thought"`**（静态图标 + 首行摘要）；运行中尾行进入工具执行时，主状态自动切到当前工具。

- **RedWhisk 推荐调整方案**：
  1. **前端精准判定（必做，立即可彻底解决截图现象）**：
     - 在 [agent-message-cards.tsx](../../src/features/agents/message-stream/agent-message-cards.tsx#L337-L376)（或基于原始条目的派生顺序）判定每条 `ReasoningCard` 是否为“正在活跃思考”：
       $$\text{isActiveReasoning} = \text{reasoningInProgress} \land (\text{item.durationMs} == \text{null}) \land \text{isTrailingEntry}$$
       其中 `isTrailingEntry` 要求该 `reasoning` 在当前未裁剪消息序列中位于**最末尾**（之后未出现任何 `tool_call` / `worklog_group` / `subagent_group` / `assistant_message` / `todo` / `error` / 新 `reasoning`）。一旦 Agent 往下执行工具或输出正文，前序思考卡**立即**脱离进行中状态！
  2. **文案与状态视觉（二选一，推荐选项 A）**：
     - 当前 [zh.json](../../src/shared/i18n/locales/zh.json#L938-L940) / [en.json](../../src/shared/i18n/locales/en.json#L938-L940) 为：`reasoningTitle: "正在思考…"` / `"Thinking"`、`reasoningSettled: "思考过程"` / `"Thought process"`、`reasoningDuration: "思考过程（共进行了 {{seconds}} 秒）"` / `"Thought process ({{seconds}}s)"`。
     - **选项 A（贴合需求 + 对齐 T3 Code）**：无时长完成态改为 **`完成思考`**（英文 `Thought`），有时长改为 **`完成思考（{{seconds}} 秒）`**（英文 `Thought for {{seconds}}s`）；进行中的 `正在思考…` 配脉冲动效，完成后切静态图标（或 `Check`），状态一目了然。
     - **选项 B（仅修逻辑）**：保留现有 `思考过程` 文案，仅加 `isTrailingEntry` 结算逻辑。
  3. **后端计时补全（P1 增强）**：复用 [timeline_replay.rs](../../src-tauri/src/features/agent_session/timeline_replay.rs#L227-L233) 的做法，在事件广播或各 Provider mapper 收到非 `Reasoning` 事件时为刚结束的 `Reasoning` 补发 `duration_ms`，让所有 Agent 都能一致显示思考用时。

---

## 四、任务四：Session 执行页面能力 Diff 对比表

> 对比范围：T3 Code（`ChatView` 完整执行页面） vs RedWhisk（合并 `main = ae51e8fb` 后的纯单窗口工作台 Session 执行页）。

| 区域 | 能力项 | T3 Code | RedWhisk 当前现状（`main` 对齐后） | 差距与优化建议（优先级） |
| :--- | :--- | :--- | :--- | :--- |
| **1. 顶栏与会话头** | **面包屑 / 标题编辑** | 项目图标(+快速新建)、父线程面包屑、双击原地重命名、线程操作菜单 | 纯单窗口单行 Tab + `...` 菜单改名弹窗 + 错误统一居中弹窗（[agents-session-pane.tsx](../../src/features/agents/session-pane/agents-session-pane.tsx#L152-L210)） | 基本对齐；可补充标题双击快速重命名（**P2**） |
| | **状态流转与双模** | 无本地 Issue 状态机；有 `Settled` / `Archive` / `Snooze`；无终端 TUI 原生模式 | **RedWhisk 优势**：纯单窗口收敛（[ADR-0072](../adr/0072-remove-multi-window-mode.md)）、绑定 Issue/PR 常驻双 Tab、独立会话完成流、JSON ↔ TUI 切换、打开原始 CLI 会话、跨项目通知 | 保留并做强已有优势 |
| | **会话详情入口** | 顶栏可弹窗打开可定制 `Thread Details`（Worktree/Scripts/Git/Stats/Usage/负载） | 右侧栏第一个 Tab（会话信息 / Issue 详情）固定展示参数、Token 与原始会话按钮 | 补齐项目快速脚本入口与更丰富运行指标（**P2**） |
| **2. 消息流主区** | **虚拟滚动与选区保护** | `LegendList` 双层虚拟化 + `Selection Pinning` 跨行拖选防回收丢失 + 分段历史懒加载 | 无虚拟列表，靠渲染最近 50 项 + `logOffset` 展开回读 + [selection-drag-clamp.ts](../../src/features/agents/message-stream/selection-drag-clamp.ts) 修选区端点 | 上百轮长对话 DOM 累积卡顿风险；中长期引虚拟化（**P2**） |
| | **流式重渲染隔离** | 单行流式回复独立订阅增量文本，不重排整条 Timeline | `useAgentMessageStream` 更新整份 state 经 memo 卡片树传递 | 高频吐字下可拆分末尾活跃条目订阅（**P2**） |
| | **Markdown 与代码块** | `@pierre/words` WASM + 块级 LRU + Shiki 增量高亮 + Mermaid + 代码围栏一键进终端运行 | `react-markdown` + `highlight.js` + [MessageCodeBlock](../../src/features/agents/message-stream/message-code-block.tsx) 语法高亮与复制 | 补代码围栏「发送到终端运行」与 Mermaid 渲染（**P2**） |
| | **工具组聚合与 Turn 折叠** | 同轮 WorkLog 折叠（带外露图片条）+ Turn 结束自动折叠为 `Worked for Xs` + Steer 覆盖折为 `Superseded attempt` | 已落地 [WorklogGroupCard](../../src/features/agents/message-stream/worklog-group-card.tsx)（含外露截图条）；缺少 Turn 结束自动整轮折叠与 Steer 覆盖折叠 | 新增历史 Turn 一键收起/自动折叠成 `Worked for Xs`（**P1**） |
| | **思考态更新与耗时** | 非尾部条目自动从 `Thinking` 结算为 `Thought`；有整轮 `Working / Worked for Xs` 计时 | **当前缺陷**：整轮活跃时所有无 `durationMs` 思考卡均停在「正在思考…」 | **立即修复（任务三，P0）**：非尾部或轮次结束即结算为「完成思考」 |
| | **图片与 HTML 原型内联** | 5 通道签名资产路由 + 图片编辑标注 + `html_preview/render` 沙箱 iframe + MCP Apps | 已落地工作区/附件内联图片 + Lightbox + `html-preview`/`.html` 沙箱预览卡与全屏弹窗 | 补图片画笔标注发回 Composer（**P2**） |
| | **归档回看保真度** | 归档保留完整投影，Unarchive/Settled 原样渲染全量卡片与工具 | **当前短板**：压缩为单文件且只留 3 类纯文本（TUI 更易退化为 48 行屏刮），并限尾读 512 KB | **优先改造（P0/P1）**：放开 512 KB 截断、保留结构化归档 |
| **3. 消息卡片交互** | **用户消息卡片操作** | Hover 操作栏：复制（含上下文）、回滚编辑（`Edit from here`）、复制分享链接；超长折叠 | 仅有超长折叠 + 附件缩略图，**无右上角复制图标，无回滚编辑** | **立即修复（任务二，P0）**：气泡右上角加复制图标；后续加 Checkpoint 回滚编辑（**P2**） |
| | **Assistant 卡片交互** | Hover 元信息栏：复制、Fork 分叉、引用回复；划词弹出「引用」浮条进 Composer | 仅 Markdown 正文内代码块带复制，无整条回复复制、无 Fork、无划词引用浮条 | 为 Assistant 气泡补复制按钮与划词引用进 Composer（**P1**） |
| **4. 运行调度与交互卡** | **运行中排队与插话** | 多条排队支持编辑/排序/取消/一键提为 Steer；支持 `interrupt_restart` 切换 Provider | 支持 Steer（Codex/Antigravity/Grok），不支持的 Agent 降级为**单条**内存排队（仅可取消） | 支持多条排队、行内编辑与排队消息取消重发（**P1**） |
| | **权限模式与审批卡** | 4 档实时权限随时切；支持「本会话始终允许」/带反馈拒绝；子线程审批冒泡父聊 | [PermissionCard](../../src/features/agents/message-stream/permission-card.tsx) 仅 `accept/decline/cancel`；无运行时一键切换 4 档权限、无子线程审批冒泡 | 增加「本会话允许」与子线程权限冒泡（**P1**） |
| | **Ask-User / Secret 交互卡** | 独立多题向导问答卡（1-9 快选）+ Secret 安全密钥卡（不落对话历史） | 无专用多题问答卡与密钥输入卡，依赖文本或通用审批卡 | 增加结构化 `Ask-User` 多题交互卡（**P1**） |
| | **异常停滞与强杀** | Stop 超时提示 + `Force stop` 强杀确认；限额后自动倒计时续跑 | **已更新**：5 分钟无新输出停滞提示（计入子代理输出 + 子代理 Tab 独立监测，[parent-output-stall.ts](../../src/features/agents/message-stream/parent-output-stall.ts)），仍缺无响应强杀弹窗 | 补停止超时后「强制终止进程」入口（**P2**） |
| **5. Composer 输入区** | **多触发符号补全** | `/`（命令）、`$`（Skill）、`@`（文件/线程/机器/模型）、`#`（PR）四类触发与防误触 | **已落地**：`$` Skill 与首行首位 `/` 原生命令补全 + 防误触 + 跨 Provider 投递（[composer-trigger.ts](../../src/features/agents/composer/composer-trigger.ts)）；暂缺 `@` 与 `#` | 补充 `@`（文件/目录/线程）与 `#`（PR 引用）及客户端内置命令（**P1**） |
| | **草稿管理与辅助输入** | 多条草稿 Stash 暂存箱、粘贴长文本转附件、语音听写、Prompt 建议 `Tab` 补全 | 内存单条草稿缓存（`Map`）、文件选择器加附件、Enter/Shift+Enter + WebKit IME 守卫 | 补粘贴长文本自动折叠为附件与剪贴板图片直接粘贴（**P1**） |
| | **模型与环境控件** | Provider + Model + Effort + Fast 联合选择器（运行中支持跨 Provider）+ 分支/Worktree 栏 | 已对齐双栏 `AgentModelPicker`（会期内同 Agent 切模型）+ Think Effort 菜单 + 上下文用量条 | 后续升级支持会期内跨 Provider Context Handoff（**P2**） |
| **6. 辅助面板与工具** | **Subagent 实时查看** | 点击卡片在右侧打开完整嵌入式 `<ChatView>`（`app_owned` 支持直接发消息插话） | 点击卡片在中区打开独立 [SessionSubagentTabView](../../src/features/agents/session-workspace/session-subagent-tab-view.tsx) 只读回看，复用同一消息流组件 | 补从右侧/Tab 直接向持久化 Subagent 续发消息（**P2**） |
| | **工作区 Tab 与终端/浏览器** | 右侧 12 种 Surface（含内置浏览器标注、iOS/Android 模拟器、Diff 评论进框）+ 底部 Ghostty 抽屉分屏与终端选区注入 | 中区多 Tab（Session/Subagent/终端/内置浏览器/文件/Diff）+ 右侧 4 Tab（详情/变更/文件/「子代理」）+ **优势**：项目级 Monaco（LSP）、Issue/PR 工作台、变更冲突一键起会话、终端折叠面板 + MRU 活跃树 | 在终端与 Diff 中增加「选中内容/评论添加到 Composer」（**P1**） |
| **7. 导览、搜索与热键** | **时间线导览与页内搜索** | 左侧鱼眼刻度 `Minimap` 悬停预览直达 + 右上渐进式页内查找（自动展开折叠块） | 仅右下角单向回顶/回底按钮 [ScrollNavButton](../../src/features/agents/message-stream/scroll-nav-button.tsx)，无 Minimap，无 Session 内查找 | 增加 `⌘F` 会话消息流查找 + 轻量 Turn 导览刻度条（**P1**） |
| | **快捷键系统** | 键入即聚焦、中断、队列操作、跳转 1-9、分屏终端等全套可配置键位 | 基础快捷键，缺丰富 Session 内快捷操作 | 逐步补齐队列操作、滚动/聚焦与面板切换热键（**P2**） |

---

## 五、优先优化建议汇总（按性价比排序）

1. **P0（立刻可落）**：修复**任务三（思考态随后续执行自动更新为「完成思考」）**与**任务二（用户消息卡片右上角加复制小图标）**，直接消除截图可见的交互瑕疵。
2. **P0（止血）**：修补 RedWhisk 4 处磁盘孤儿泄漏（列表超 50 裁剪、退回 Backlog、切模式、完成态附件）+ JSONL 全工具字段 64 KiB 截尾 + 移除归档回看 512 KB 尾读限制 + SQLite 启用增量 vacuum。
3. **P1（体验跃升）**：**JSON 归档无损化**（保留轻量结构化 JSONL 并复用只读 `AgentMessageStreamView`，彻底告别有损纯文本降级）；TUI 补齐 Claude/OpenCode `provider_session_id` 捕获与 Grok 归档前补查。
4. **P1（高频效率）**：补齐 `@` 文件与 `#` PR 触发补全（`$`/`/` 已在 `main` 落地）及剪贴板贴图；为 Assistant 回复补复制与划词引用进 Composer；支持 `⌘F` 会话内搜索；增加历史 Turn 一键/自动折叠与计时。
5. **P2（架构演进）**：多条可编辑排队消息、Ask-User 结构化问答卡、Checkpoint 回滚编辑、跨 Provider Context Handoff。

---

## 六、新开 Session 执行提示词（可直接复用）

```text
请先阅读以下项目上下文与调研结论（不要跳过门禁与源码核对）：
1. AGENTS.md、docs/testing/strategy.md、docs/architecture-design/design-guide.md
2. 调研报告：docs/survey/2026-12-08-t3code-session-storage-and-ux-gap-research.md

当前工作区已合并最新 main（含单窗口收敛 ADR-0072、$ Skill / / 命令补全、5 分钟停滞检测），我们要基于调研结论分步落地优化。

【开工前先向我确认两件事】
1. 本轮范围确认：先只做「工作包 A（前端 P0 交互修复）」，还是同时启动「工作包 B（P0 存储与归档止血 / P1 无损化）」？
2. 任务三文案确认：无时长完成态用「完成思考」（英文 Thought，有时长显示「完成思考（{{seconds}} 秒）」 / Thought for {{seconds}}s），还是沿用现有「思考过程」？

【工作包 A：前端 P0 交互修复（任务二 + 任务三）】
1. 任务二 — 用户消息卡片右上角复制按钮：
   - 覆盖实时消息流 UserMessageCard（src/features/agents/message-stream/agent-message-cards.tsx）与归档回看 ReviewCardView（src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx），抽取共享气泡头部/复制按钮，复用 copyTextToClipboard。
   - 右上角放轻量 icon-only Copy 按钮，保证不遮挡首行文字；点击成功短暂切换为 Check 图标，失败 toast 报错；补齐 zh.json / en.json 文案键与单元测试（需覆盖删掉即红的分支断言）。
2. 任务三 — 思考块随后续执行自动结算：
   - 修改 src/features/agents/message-stream/agent-message-cards.tsx（按需配合 message-stream-blocks / worklog-blocks 顺序），仅当 reasoning 条目处于当前渲染序列最末尾、且当前 turn 仍在运行、且 durationMs == null 时才显示「正在思考…」；一旦后续出现工具调用、WorkLog、Subagent、正文或新思考块，或 turn 结束，立即更新为完成态（「完成思考」/「完成思考（Xs）」），并用静态图标与进行中状态区分。
   - 补齐单元测试覆盖“同轮多段 reasoning 与工具/命令行交替出现时，前序 reasoning 立即转为完成态、仅末位活跃段保留正在思考”。
   - （可选 P1）评估在 Rust 流式 mapper / agent_event_broadcaster 中为非 Claude provider 的刚结束 reasoning 补算 duration_ms，对齐 timeline_replay.rs。

【工作包 B：存储与归档治理（如确认一并推进，按 P0 → P1 拆分实现）】
1. P0 止血：
   - 修复 4 处磁盘孤儿泄漏：列表超 50 条裁剪（src-tauri/src/features/agent_session/service.rs）、Issue 退回 Backlog 漏删附件（src-tauri/src/features/issue/service.rs）、完成归档附件滞留清理（仅当确认归档视图不展示附件或改为随归档清理）、TUI↔JSON 模式切换清理旧 TUI 日志且 JSON→TUI 不复用 .jsonl 路径（src-tauri/src/features/agent_session/display_mode_switch.rs）。
   - 补全 JSONL 写入截尾（src-tauri/src/agent/session_log_coalesce.rs）覆盖 Read/Edit/Write/Search；取消归档回看 512 KB 尾截断（src/features/agents/session-pane/agent-tui-archive-path.ts）；SQLite（src-tauri/src/db/connection.rs）开启增量 vacuum 与 WAL 大小上限。
2. P1 无损化与 TUI 补强：
   - JSON 模式归档保留截尾后的结构化 JSONL（不压成 3 类纯文本），完成态复用只读 AgentMessageStreamView 渲染。
   - 为 Claude（如启动传 --session-id）与 OpenCode 补齐 TUI 原生 provider_session_id 捕获，Grok 归档前补查 backfill_missing_tui_provider_session_id，JSONL 行解析容错跳过坏行。

【门禁与规范约束】
- 全程遵守红测驱动与文件行数门禁；若修改/新增弹窗必须符合 local/require-dialog-portal，修改文档须过 node scripts/check-doc-links.mjs。
- 前端改动必须跑通完整 bash scripts/check-frontend-gates.sh；Rust 改动必须跑通 bash scripts/check-rust-gates.sh 与相关过滤单测。
```
