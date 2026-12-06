# 任务 5：Session 存储瘦身止血与消息流体验增强

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| 依赖 | [任务 3](./task-03-session-topbar-and-subagent-tabs.md)（建议在[任务 4](./task-04-global-issues-prs-and-workspace.md) 完成后串行执行） |
| 直接后续 | 无（本系列收官任务） |
| 最近更新 | 2026-12-06 |
| 总计划 | [README](./README.md) |

---

## 目标

结合 T3 Code 调研结论，彻底修复 RedWhisk 当前 Session 归档磁盘膨胀漏洞，并将结构化消息流升级到接近 T3 Code 的阅读体验：

1. **存储瘦身止血（P0）**：停止归档时向 `session-logs/replay/` 全量拷贝原始日志、补齐所有删除路径对 `replay/` 与 `agent-attachments/` 的清理、为 JSONL 工具输出增加 `64 KiB` 落盘截尾护栏。
2. **消息流体验增强（P1）**：
   - 同轮连续工具调用自动聚合为紧凑 **WorkLog 折叠组**，且折叠时把 Agent 查看过的图片抽离外露成缩略图条；
   - `AgentMarkdown` 与工具输出支持**内联图片预览与统一 Lightbox 放大**；
   - 支持在消息流内渲染**安全沙箱 HTML 原型预览卡**（严禁 `allow-same-origin`）与全屏预览弹窗。

---

## 当前基线

> 开工前务必先读任务 3、任务 4 的「完成记录」与「计划校准」以及调研报告 [2026-12-05-t3code-capabilities-and-single-window-redesign-research.md](../../../survey/2026-12-05-t3code-capabilities-and-single-window-redesign-research.md) 第三、四、六章。

- **任务 3 已落地基线（已验证并提交：`3002733f`、`63cb7a68`、`2e71fd4c`、`bf50f661`）**：
  - **主会话纯净流与单订阅模型**：
    - [`AgentSessionView`](../../../../src/features/agents/session-pane/agent-session-view.tsx) 已拆为 `ConnectedAgentSessionView` 与 `AgentSessionViewInner`，支持可选 `stream?: { state: MessageStreamState; dispatch: Dispatch<MessageStreamAction> }`（省略时自调 `useAgentMessageStream`，传入时复用外部流避免双订阅）；主会话固定调用 `projectMessageStream(state, "main", effectiveTurnStatus === "running")` 过滤条目，旧 Composer `outputSource` 下拉已彻底移除。
    - 非完成态 JSON 会话在 [`SessionWorkspacePane`](../../../../src/features/agents/session-pane/session-workspace-pane.tsx) 经 `JsonSessionWorkspaceHost` 单次订阅 `useAgentMessageStream`，同时向主会话 `AgentSessionView` 与中区独立 Subagent Tab（[`SessionSubagentTabView`](../../../../src/features/agents/session-workspace/session-subagent-tab-view.tsx)）供给同一个 `MessageStreamState`、`useExpandTimelineEntry` 与 `SessionFileLinks`。任务 5 增强 [`AgentMessageStreamView`](../../../../src/features/agents/message-stream/agent-message-stream.tsx)、[`AgentMessageCards`](../../../../src/features/agents/message-stream/agent-message-cards.tsx) 与 [`AgentMarkdown`](../../../../src/features/agents/message-stream/agent-markdown.tsx) 时，主会话与 Subagent 独立 Tab 会共同继承全部渲染增强。
  - **消息流卡片分块与 WorkLog 边界（重要）**：
    - 普通工具卡片已从 [`agent-message-cards.tsx`](../../../../src/features/agents/message-stream/agent-message-cards.tsx) 拆出至 [`tool-call-card.tsx`](../../../../src/features/agents/message-stream/tool-call-card.tsx)；连续的 `collab_agent` / `sub_agent` 条目由 [`groupMainStreamSubagentBlocks`](../../../../src/features/agents/message-stream/subagent-activity-rows.ts) 聚合成 [`SubagentActivityGroupCard`](../../../../src/features/agents/message-stream/subagent-activity-card.tsx)（按 [`sortSubagents`](../../../../src/features/agents/message-stream/subagent-roster.ts) 排序、点击打开中区 `subagent:<id>` Tab）。
    - 任务 5 实现同轮连续工具调用 WorkLog 折叠聚合时，**必须保留 `collab_agent` / `sub_agent` 经 `groupMainStreamSubagentBlocks` 聚合成可点击 Subagent 卡片的边界，不得将 `collab_agent` / `sub_agent` 吞并进普通 WorkLog 折叠组**，同时保持 `logOffset` 字节偏移回读与 `useExpandTimelineEntry` 兼容。
    - [`message-stream-reducer.ts`](../../../../src/features/agents/message-stream/message-stream-reducer.ts) 当前为 **982 行**（白名单上限 988 行，距硬上限仅差 6 行），任务 5 若需改 reducer 必须先拆分。
- **任务 4 已落地基线（已验证并提交：`ab9a823d`、`2768850a`、`234896f6`、`e3d5494b`、`225ffa91`）**：
  - **跨项目聚合后端查询**：[`list_issues`](../../../../src-tauri/src/features/issue/commands.rs) 已支持 `project_id: Option<i64>`（[`cross_project_board.rs`](../../../../src-tauri/src/features/issue/cross_project_board.rs)）与 [`list_project_change_requests`](../../../../src-tauri/src/features/change_request/commands.rs) 已支持 `project_id: Option<i64>`（[`cross_project_list.rs`](../../../../src-tauri/src/features/change_request/cross_project_list.rs) + [`ChangeRequestListRow.project_id`](../../../../src-tauri/src/types/change_request.rs)）。
  - **Session 终端面板 store 抽离**：[`useSessionToolTabs`](../../../../src/features/agents/use-session-tool-tabs.ts) 的终端面板状态已抽离为可订阅 store [`session-terminal-panels-store.ts`](../../../../src/features/agents/session-workspace/session-terminal-panels-store.ts)（`getSessionTerminalPanelsState`、`setSessionTerminalPanelsState`、`subscribeSessionTerminalPanelsState`、`useSessionTerminalPanelsSnapshot`），供工作区「Session 终端」直连订阅；该改动与任务 5 无直接冲突，但若任务 5 涉及会话删除/清理路径，应注意或继续复用 [`useSessionToolTabs`](../../../../src/features/agents/use-session-tool-tabs.ts) 既有的 `clearToolTabsForSession` 清理逻辑。
  - **主壳与 Issues/工作区模块分布**：[`IssuesActivity`](../../../../src/features/issues/issues-activity.tsx) 已拆出 [`useIssueBoardData`](../../../../src/features/issues/use-issue-board-data.ts)（当前 695 行），[`SingleWindowWorkbenchApp`](../../../../src/app/single-window/single-window-workbench-app.tsx) 已挂载 [`SingleWindowTerminalsHost`](../../../../src/app/single-window/single-window-terminals-host.tsx) 与 [`SingleWindowQuickJumpDialog`](../../../../src/app/single-window/single-window-quick-jump-dialog.tsx)。任务 4 改动主要集中在 `src/app/single-window/`、`src/features/issues/` 与 `src/features/terminals/`，与任务 5 的 `agent_session` 存储清理及 `message-stream` 增强无文件冲突。

核心源码参考：

- Session 存储与删除清理：
  - [`src-tauri/src/features/agent_session/log_path.rs`](../../../../src-tauri/src/features/agent_session/log_path.rs)（`build_issue_session_archive`、`copy_runtime_log_for_replay`）
  - [`src-tauri/src/features/issue/service.rs`](../../../../src-tauri/src/features/issue/service.rs)（`archive_issue_session_in_transaction`）、[`archive.rs`](../../../../src-tauri/src/features/issue/archive.rs)、[`commands.rs`](../../../../src-tauri/src/features/issue/commands.rs)（`delete_issue`）
  - [`src-tauri/src/features/agent_session/standalone_delete.rs`](../../../../src-tauri/src/features/agent_session/standalone_delete.rs)
  - [`src-tauri/src/features/project/service.rs`](../../../../src-tauri/src/features/project/service.rs)（`delete_project`）
  - [`src-tauri/src/agent/session_log_coalesce.rs`](../../../../src-tauri/src/agent/session_log_coalesce.rs)
- 消息流渲染与资产预览：
  - [`src/features/agents/message-stream/agent-message-stream.tsx`](../../../../src/features/agents/message-stream/agent-message-stream.tsx)
  - [`src/features/agents/message-stream/agent-message-cards.tsx`](../../../../src/features/agents/message-stream/agent-message-cards.tsx)
  - [`src/features/agents/message-stream/agent-markdown.tsx`](../../../../src/features/agents/message-stream/agent-markdown.tsx)
  - [`src/features/agents/message-stream/use-expand-timeline-entry.ts`](../../../../src/features/agents/message-stream/use-expand-timeline-entry.ts)
  - [`src/shared/workspace/visual-file-preview.tsx`](../../../../src/shared/workspace/visual-file-preview.tsx)
  - [`src-tauri/tauri.conf.json`](../../../../src-tauri/tauri.conf.json)（`assetProtocol.scope`）

---

## 本任务范围

### 1. Session 存储与归档瘦身止血（Rust）

- **停止归档全量拷贝 `replay/`**：
  - 修改 `build_issue_session_archive`（[`log_path.rs`](../../../../src-tauri/src/features/agent_session/log_path.rs)）：归档只产出精简 `session-logs/archive/*.log`，不再向 `session-logs/replay/` 全量复制原始运行日志；将 `agent_sessions.runtime_log_path` 留空或标记废弃，确保归档完成后删除 `runtime/` 立即产生真实的磁盘空间释放。
  - 增加安全的一次性孤儿清理或删除清理，逐步清理历史遗留在 `~/.redwhisk/session-logs/replay/` 中的旧副本（不触碰仍在运行中的 `runtime/` 与已归档的 `archive/`）。
- **补齐全部删除路径的磁盘文件清理**：
  - `delete_issue`：除 `archive/` 外，同步删除关联会话的 `agent-attachments/{session_id}` 与可能残留的旧 `replay/` 文件；
  - `rollback_issue_archive`：确保回滚不遗留临时归档产物；
  - `delete_standalone_session_with_runtime`：同步删除 `agent-attachments/{session_id}`；
  - `delete_project`：同步删除磁盘上的 `session-logs/{runtime,archive,replay}/project-{id}` 及该项目下属会话的 `agent-attachments/` 目录（**严禁删除用户的本地 Git 仓库与外部目录**）。
- **JSONL 写入端截尾护栏**：
  - 在结构化日志落盘链中，对单条 `shell` 输出与 `unknown` 原始载荷施加 `64 KiB` 尾部截断保护（保留头部/尾部可读提示），防止单次构建日志把单个 `.jsonl` 撑到几十 MB。

### 2. 消息流同轮工具调用聚合折叠（WorkLog 分组）

- 在消息流渲染派生层（不改动既有 JSONL 事件格式），将同一轮次内连续出现的工具调用（`read` / `search` / `shell` / `edit` / `write` 等）自动聚合成一个紧凑 **WorkLog 折叠组**：
  - 折叠态显示单行摘要（如 `14 项工具调用` + 展开/收起按钮）；展开后呈现各条工具调用并继续兼容原有按 `logOffset` 懒加载回读全文的能力；
  - 处于当前正在执行中的最新一条工具调用保持可见，历史连续工具自动折叠；
  - **折叠不藏图**：如果工具组内包含 Agent 读取/生成的图片路径，折叠态下方自动抽离为一行可见缩略图条（借鉴 T3 Code `ViewedImagesTimelineRow`）。

### 3. 消息流内联图片与 Lightbox

- **后端受控图片读取**：新增受控 Tauri 命令（或复用带路径边界校验的文件读取命令），仅允许读取**当前 Session 工作区目录内**或 **`~/.redwhisk/agent-attachments/{session_id}/`** 下的位图/SVG（单文件上限沿用 20MB 规则），返回图片数据/URL 以及探测到的 `width` / `height`（避免图片加载前高度跳动）；绝不盲目放开全盘 `assetProtocol.scope`。
- **前端渲染**：
  - 在 [`agent-markdown.tsx`](../../../../src/features/agents/message-stream/agent-markdown.tsx) 中新增自定义 `img` 渲染器：支持相对工作区路径、绝对工作区路径与附件图片内联渲染，提前锁定宽高比占位；
  - 点击消息流内任意内联图片、工具抽离截图或用户附件缩略图，统一弹出简洁 **Lightbox 大图预览**（支持左右切图与缩放）。

### 4. 消息流安全沙箱 HTML 原型预览卡

- 当 Agent 在消息中产出独立 `.html` / `.htm` 原型文件引用（或符合约定的 HTML 原型块）时，在消息流渲染一张紧凑的**原型内联预览卡**：
  - 头部显示文件名 + 「全屏」按钮 + 「在浏览器中打开」按钮；
  - 卡片主体使用严格沙箱 `<iframe sandbox="allow-scripts allow-forms">`（**严禁 `allow-same-origin`**），通过受控注入轻量引导脚本将当前浅/深色主题变量与 `ResizeObserver` 内容高度回传给宿主动态撑高（设合理最大高度上限防止超长页面撑爆流）；
  - 点击「全屏」打开弹窗大视图预览。

---

## 原型外既有功能保真清单（必须 100% 保留）

1. **归档回看与「打开原始会话」**：已完成 Issue 仍正常渲染 `AgentTuiArchiveMarkdownView`（含滚动位置记忆），右侧「会话信息 → 打开原始会话」仍正常调用原生 CLI resume 打开临时终端 Tab，绝不受移除 `replay/` 影响。
2. **折叠项按 `logOffset` 字节偏移回读与 50 次工具热区**：WorkLog 聚合仅作展示层分组，不得破坏 [`use-expand-timeline-entry.ts`](../../../../src/features/agents/message-stream/use-expand-timeline-entry.ts) 的按字节位置回读与热区占位释放。
3. **消息流选区端点夹持与返回滚动位置**：`CONTEXT.md` 中的「消息流选择端点」与「消息流返回位置」行为保持完整不退化。
4. **安全边界**：`delete_project` 绝不删除本地 Git 仓库；内联 HTML iframe 严禁 `allow-same-origin`；图片读取严禁越出工作区与附件白名单目录（防路径穿越）。

---

## 非目标

- 不在本任务引入 Headless Chrome 截图服务或 MCP Server 服务端（待后续独立规划）。
- 不在本任务引入 `@legendapp/list` 虚拟列表重构或 `@pierre/words` WASM Markdown 替换（先以低风险高收益的 WorkLog 聚合 + 图片/原型内联交付，后续按性能实测再立专项）。

---

## 原型对照

主原型：[2026-12-05-single-window-workbench.prototype.html](../../specs/2026-12-05-single-window-workbench.prototype.html)

| 原型位置 | 核对要点 |
| --- | --- |
| `#430` 主消息流 WorkLog 卡片 | 连续工具默认折叠为单行计数摘要，可展开明细，折叠态下方仍外露截图缩略图 |
| 点击截图缩略图 | 弹出简洁 Lightbox 大图预览 |
| `#430` 内联 HTML 原型卡 | 头部文件名 + 全屏按钮，主体紧凑预览，严禁 `allow-same-origin` |

---

## 验收标准

1. Rust 单元/集成测试覆盖：归档不再创建 `replay/` 副本且 `runtime/` 被清除、`delete_issue` / `delete_standalone_session` / `delete_project` 同步清理附件与日志目录（且保留仓库目录）、JSONL 64 KiB 截尾、受控图片读取拒绝路径穿越。
2. 前端测试覆盖：WorkLog 同轮工具聚合与折叠外露图片、Markdown 内联图片与 Lightbox、HTML 原型卡沙箱属性断言（不含 `allow-same-origin`）与全屏弹窗。
3. 跑通 `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh`（涉及 `tauri.conf.json` 或依赖变动加 `--with-build`）与 `node scripts/check-doc-links.mjs`。

---

## 完成前必做的核对与校准清单

1. 逐条对照本任务文档核验实现差异，填写 `## 完成记录` 与 `## 计划校准`。
2. 核对 [设计规格](../../specs/2026-12-05-single-window-workbench-redesign-proposals.md) 与 `CONTEXT.md` 中相关领域术语（如「Issue Session 归档」「窗口模式」「子智能体」等），确保文档与最终代码完全一致。
3. 更新 [README.md](./README.md) 状态表与顶部状态为 `已完成`。
4. 运行 `node scripts/check-doc-links.mjs` 与 `git status --short`。

---

## 计划校准

1. **历史 `session-logs/replay/` 清理时机与 `runtime_log_path` 兼容性**
   - **原计划**：停止归档拷贝 `replay/` 后将 `agent_sessions.runtime_log_path` 留空或标记废弃，并增加一次性孤儿清理逐步清除历史 `replay/` 副本。
   - **实际情况**：在 [`src-tauri/src/lib.rs`](../../../../src-tauri/src/lib.rs) `.setup()` 中通过 `tauri::async_runtime::spawn_blocking` 启动时后台异步调用 [`purge_legacy_replay_log_dir`](../../../../src-tauri/src/features/agent_session/log_path.rs) 清理历史 `session-logs/replay/`；同时保留 `agent_sessions.runtime_log_path` 数据库列及 [`tui_terminal.rs`](../../../../src-tauri/src/features/agent_session/tui_terminal.rs) 对历史空值/缺失的安全空读兼容路径；[`DeleteIssueResult`](../../../../src-tauri/src/types/issue.rs) 新增两个 `#[serde(skip)]` 字段（`cleanup_session_ids`、`cleanup_session_log_paths`）向 command 层传递清理上下文，并同步覆盖 `IssueService::delete_issue` 直调路径。
   - **原因**：启动后台异步清理不阻塞冷启动且覆盖所有历史实例；保留既有数据库列与空读路径可避免破坏存量表结构与测试夹具；`#[serde(skip)]` 上下文字段能在不改变前端 DTO 契约的前提下同时覆盖 command 与 service 直调清理路径。
   - **决策**：保持启动异步 `purge_legacy_replay_log_dir`、`runtime_log_path` 兼容读与 `DeleteIssueResult` `#[serde(skip)]` 清理上下文方案。

2. **JSONL `64 KiB` 截尾护栏细节**
   - **原计划**：在结构化日志落盘链中对单条 `shell` 输出与 `unknown` 原始载荷施加 `64 KiB` 尾部截断保护（保留头部/尾部可读提示）。
   - **实际情况**：在 [`src-tauri/src/agent/session_log_coalesce.rs`](../../../../src-tauri/src/agent/session_log_coalesce.rs) 的 `append_line` 前置对超过 `64 * 1024` 字节的 `ToolCallDetail::Shell.output` 与 `ToolCallDetail::Unknown.{raw_input, raw_output}` 执行 [`truncate_utf8_middle`](../../../../src-tauri/src/agent/session_log_coalesce.rs)（按 `is_char_boundary` 安全切分保留头尾并附 `\n... [truncated N bytes] ...\n` 提示），不改内存事件对象与 `logOffset` 字节偏移语义，并将单测拆出至 [`session_log_coalesce_tests.rs`](../../../../src-tauri/src/agent/session_log_coalesce_tests.rs)。
   - **原因**：按 UTF-8 字符边界做头尾截断可保留首尾诊断信息且避免切破多字节字符；只作用于落盘副本可确保实时流内存事件与既有 `logOffset` 回读语义零偏移；拆分测试文件以满足后端 Rust 文件复杂度门禁。
   - **决策**：固化 `truncate_utf8_middle` 落盘前截断方案与独立测试文件拆分。

3. **受控图片读取零新依赖与 `workspace-commands.ts` 拆行**
   - **原计划**：新增受控图片读取命令（或复用现有文件命令）并探测图片 `width` / `height`，保持 `assetProtocol.scope` 受限。
   - **实际情况**：新增命令 [`read_session_image_preview`](../../../../src-tauri/src/features/agent_session/workspace_commands.rs)（入参 `ReadSessionImagePreviewInput`、返回 `SessionImagePreviewResponse`，实现于 [`session_image_preview.rs`](../../../../src-tauri/src/features/agent_session/session_image_preview.rs)）+ [`src-tauri/src/features/agent_session/session_image_dimensions.rs`](../../../../src-tauri/src/features/agent_session/session_image_dimensions.rs)（纯 Rust 解析 PNG/GIF/BMP/JPEG/WebP/SVG 宽高，零新增 Cargo crate，不改动 `tauri.conf.json` 的 `assetProtocol.scope`）；前端 [`src/shared/workspace/workspace-commands.ts`](../../../../src/shared/workspace/workspace-commands.ts) 拆出 [`workspace-branch-commands.ts`](../../../../src/shared/workspace/workspace-branch-commands.ts) 并原位 re-export 以满足 500 行门禁；本地图片在 `URL.createObjectURL` 不可用时安全回退 `data:` URL。
   - **原因**：手写常见格式头字节宽高探测可避免引入额外 crate 与构建配置变动；`workspace-commands.ts` 接近 500 行门禁需拆分分支命令；`jsdom` 或受限环境下 `URL.createObjectURL` 可能不可用，回退 `data:` URL 可保障渲染与测试稳定。
   - **决策**：保留零新依赖纯 Rust 图片头探测、`workspace-branch-commands.ts` re-export 拆分与 `data:` URL 回退策略。

4. **WorkLog 分组边界与统一 Lightbox 架构**
   - **原计划**：在消息流渲染派生层将同轮连续工具调用聚合成 WorkLog 折叠组并外露缩略图条，同时为内联图片、工具截图与用户附件提供统一 Lightbox。
   - **实际情况**：保留 `collab_agent` / `sub_agent` 经 [`groupMainStreamSubagentBlocks`](../../../../src/features/agents/message-stream/subagent-activity-rows.ts) 分组边界且同步排除 `plan`，[`groupMessageStreamBlocks`](../../../../src/features/agents/message-stream/worklog-blocks.ts) 仅在渲染派生层聚合连续 `>= 2` 条同 `turnId` 普通工具并剥离尾部 `running` 条目；严格未触碰 [`message-stream-reducer.ts`](../../../../src/features/agents/message-stream/message-stream-reducer.ts)（982/988 行）；Lightbox 状态由 [`AgentMessageCards`](../../../../src/features/agents/message-stream/agent-message-cards.tsx) 统一托管（[`MessageImageLightbox`](../../../../src/features/agents/message-stream/message-image-lightbox.tsx) + [`buildLoadedImageGallery`](../../../../src/features/agents/message-stream/use-session-image-preview.ts)），使 [`AgentMarkdown`](../../../../src/features/agents/message-stream/agent-markdown.tsx) 内联图片、[`UserMessageAttachments`](../../../../src/features/agents/message-stream/user-message-attachments.tsx) 与 [`WorklogGroupCard`](../../../../src/features/agents/message-stream/worklog-group-card.tsx) 折叠外露缩略图条共享统一画廊，并同步使 [`SessionSubagentTabView`](../../../../src/features/agents/session-workspace/session-subagent-tab-view.tsx) 自动继承。
   - **原因**：`message-stream-reducer.ts` 已逼近 988 行硬上限且 WorkLog/Lightbox 纯属视图呈现关注点；由 `AgentMessageCards` 统一托管 Lightbox 状态可避免每张卡片各自维护弹层并在主会话与 Subagent Tab 间天然复用。
   - **决策**：坚持零改动 `message-stream-reducer.ts`、`groupMessageStreamBlocks` 纯派生分层与 `AgentMessageCards` 统一 Lightbox 托管方案。

5. **沙箱 HTML 原型预览卡精确触发口径**
   - **原计划**：当 Agent 在消息中产出独立 `.html` / `.htm` 原型文件引用（或符合约定的 HTML 原型块）时，渲染带严格沙箱 iframe 的内联原型预览卡与全屏弹窗。
   - **实际情况**：[`extractMarkdownHtmlFilePaths`](../../../../src/features/agents/message-stream/html-prototype-utils.ts) 提取助理消息中经 [`useWorkspaceFileExistence`](../../../../src/features/agents/message-stream/use-workspace-file-existence.ts) 确认真实存在的工作区 `.html`/`.htm` 引用（按单条消息去重，无 `sessionFileLinks` 时不探测不渲染），[`AgentMarkdown`](../../../../src/features/agents/message-stream/agent-markdown.tsx) 仅对显式 ```` ```html-preview ```` 围栏块渲染内联 [`HtmlPrototypeCard`](../../../../src/features/agents/message-stream/html-prototype-card.tsx)（普通 ```` ```html ```` 保持 [`MessageCodeBlock`](../../../../src/features/agents/message-stream/message-code-block.tsx)）；卡片与全屏弹窗 [`HtmlPrototypeFullscreenDialog`](../../../../src/features/agents/message-stream/html-prototype-card.tsx) 均强制 `HTML_PREVIEW_IFRAME_SANDBOX = "allow-scripts allow-forms"`，严禁 `allow-same-origin`，并夹持高度至 `[120, 560]` px。
   - **原因**：普通 ```` ```html ```` 围栏块在技术回答中常用于代码片段展示而非可运行原型，仅针对显式 ```` ```html-preview ```` 与经存在性校验的 `.html`/`.htm` 文件引用渲染预览卡可避免误触发与空文件报错。
   - **决策**：锁定 `html-preview` 围栏块 + 工作区存在性校验双触发口径，及 `[120, 560]` px 高度夹持与严格 `allow-scripts allow-forms` 沙箱策略。

## 完成记录

```text
日期：2026-12-06
状态：已完成
提交：
  - 4b36542da2ce5cc4c7d5c4f5c1fd16632565ecc8（feat: 停止归档复制 replay 日志并补齐存储清理与 JSONL 截尾）
  - 5daa675a3a5f42449e26ef1cf3d2bb1cb323dddf（feat: 新增受控会话图片预览读取命令与边界校验）
  - 42eac90789a4ae9a5c5d25ba6fc71ae7e395a51d（feat: 新增消息流受控内联图片渲染与统一 Lightbox）
  - 34a287743f56b2f62c35a269ce312fc11e69eb93（feat: 新增消息流 WorkLog 工具聚合折叠与外露图片预览）
  - d77137344af4e5398f8b705909298cd2a4c55ded（feat: 新增消息流安全沙箱 HTML 原型预览卡）
  - 后续紧跟本轮双向文档校准 docs 提交
实际改动：
  - 后端存储清理与 JSONL 截尾：
    - 修改 src-tauri/src/features/agent_session/{log_path.rs,log_path_tests.rs,mod.rs,standalone_delete.rs}、src-tauri/src/db/agent_session_repository.rs、src-tauri/src/features/issue/{archive.rs,commands.rs,mod.rs,service.rs}、src-tauri/src/types/issue.rs、src-tauri/src/features/project/{mod.rs,service.rs} 与 src-tauri/src/lib.rs（停止归档拷贝 replay/、启动异步 purge_legacy_replay_log_dir、补齐 delete_issue / rollback_issue_archive / delete_standalone_session_with_runtime / delete_project 磁盘清理）；
    - 新增 src-tauri/src/features/agent_session/{log_path_cleanup_tests.rs,standalone_delete_cleanup_tests.rs}、src-tauri/src/features/issue/delete_cleanup_tests.rs、src-tauri/src/features/project/delete_storage_tests.rs；
    - 修改 src-tauri/src/agent/session_log_coalesce.rs（落盘前 64 KiB truncate_utf8_middle）并拆出 src-tauri/src/agent/session_log_coalesce_tests.rs。
  - 后端受控图片读取与边界校验：
    - 新增 src-tauri/src/features/agent_session/{session_image_preview.rs,session_image_preview_tests.rs,session_image_dimensions.rs}；
    - 修改 src-tauri/src/features/agent_session/workspace_commands.rs（新增 read_session_image_preview）、src-tauri/src/types/session_workspace.rs（ReadSessionImagePreviewInput / SessionImagePreviewResponse）、src-tauri/src/lib.rs（注册 handler）、docs/architecture-design/tauri-contract.md；
    - 拆分 src/shared/workspace/workspace-branch-commands.ts 并更新 src/shared/workspace/{workspace-commands.ts,workspace-commands.test.ts}，同步 src/shared/commands/__parity__/{dto-parity.test.ts,rust-dto-signatures.json}。
  - 前端内联图片、Lightbox、WorkLog 折叠与沙箱 HTML 原型预览卡：
    - 新增 src/features/agents/message-stream/{session-image-source.ts,use-session-image-preview.ts,use-session-image-preview.test.ts,markdown-inline-image.tsx,message-image-lightbox.tsx,message-image-lightbox.test.tsx,user-message-attachments.tsx,worklog-blocks.ts,worklog-blocks.test.ts,worklog-group-card.tsx,worklog-group-card.test.tsx,html-prototype-utils.ts,html-prototype-utils.test.ts,html-prototype-card.tsx,html-prototype-card.test.tsx,use-workspace-file-existence.ts,use-workspace-file-existence.test.ts}；
    - 修改 src/features/agents/message-stream/{agent-markdown.tsx,agent-markdown.test.tsx,agent-message-cards.tsx,agent-message-stream.test.tsx}、src/shared/styles/message-stream.css、src/shared/i18n/locales/{zh,en}.json（严格未触碰 message-stream-reducer.ts）。
验证命令与结果：
  - Rust 门禁：bash scripts/check-rust-gates.sh --from a42420de 通过；
  - Rust 全量单测：bash scripts/run-cargo-filter.sh --lib-all 通过（1967 passed; 0 failed; 1 ignored）；
  - 前端门禁：bash scripts/check-frontend-gates.sh 通过（format、lint、typecheck、file-size、全量 pnpm test 272 test files / 3091 tests passed）；
  - 文档链接校验（本轮校准后）：node scripts/check-doc-links.mjs 通过；
  - 未运行项：pnpm test:browser（未改动 *.browser.test.tsx）、pnpm build（未改动依赖或 Vite/Tauri 构建配置）。
原型场景对照：
  - #430 主消息流 WorkLog 卡片：同轮连续 >= 2 条已完成普通工具默认聚合成单行计数摘要，可展开明细并兼容 logOffset 懒加载回读，尾部运行中工具与 SubagentActivityGroupCard 边界保持独立，折叠态下方外露图片缩略图条，对齐原型；
  - 点击截图缩略图：Markdown 内联图片、WorkLog 外露缩略图与用户附件缩略图统一打开 MessageImageLightbox 大图预览（支持左右切换与缩放），对齐原型；
  - #430 内联 HTML 原型卡：显式 html-preview 围栏块与经存在性确认的 .html/.htm 引用渲染紧凑原型预览卡（文件名 + 全屏 + 浏览器打开），使用 sandbox="allow-scripts allow-forms"（不含 allow-same-origin）与 [120, 560] px 自适应高度及全屏弹窗，对齐原型。
与原计划的差异：
  - 详见上方「计划校准」5 条（启动异步清理 replay/ 与 runtime_log_path 兼容、UTF-8 边界 64 KiB 截尾、纯 Rust 头字节宽高探测与 workspace-branch-commands 拆分、纯派生层 WorkLog 与 AgentMessageCards 统一 Lightbox、html-preview 围栏块与工作区文件存在性双重口径）。
对后续任务的影响：
  - 无（系列收官任务完成）。
已同步更新的后续文档：
  - docs/superpowers/plans/single-window-workbench/README.md（第 1 节总状态 → 已完成，第 2 节任务 5 → 已完成并更新阶段核对）
  - docs/README.md（第 60 行单窗口工作台实施计划标注已完成）
  - docs/superpowers/specs/2026-12-05-single-window-workbench-redesign-proposals.md（校准 §7 第 3 条沙箱属性与触发口径描述）
  - CONTEXT.md（微调「Issue Session 归档」明确不再向 session-logs/replay/ 复制运行日志）
  - docs/architecture-design/tauri-contract.md（已于 Ticket 02 同步 read_session_image_preview，核对无遗漏）
未完成项及承接任务：
  - 无
```
