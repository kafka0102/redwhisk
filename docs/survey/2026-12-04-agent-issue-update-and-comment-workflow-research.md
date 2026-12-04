# 执行期更新本地/远程 Issue 与自动评论策略调研及方案

> 调研日期：2026-12-04。外部事实只采用本次核实的一手仓库源码、官方 SPEC 与官方开发者文档；本仓库行为以当前源码、`CONTEXT.md`、`docs/adr/` 与 git 历史为准。
> 状态：已完成。
> 与既往调研的分工：不重复 [2026-10-31 远程 Issue 与 PR/MR 同步调研](./2026-10-31-remote-issue-and-pr-sync-research.md) 与 [2026-11-20 远程 Issue 正文规范化、完成评论与跨仓库关联调研](./2026-11-20-remote-issue-normalize-comment-and-cross-repo-link-research.md) 已覆盖的 GitHub/GitLab REST API 基础细节；本文聚焦「本地/远程同步与读取真相确认」「历史自动评论默认关闭复盘」「Multica 等工作台在执行期改 Issue 与发评论的机制」以及「RedWhisk 本地与远程统一串联方案」。

## 结论摘要

1. **远程 Issue 读取与同步真相（回答“是不是每次都从远程读取 / 远程改了本地会不会同步”）**：
   - RedWhisk **不是**每次从远程实时读取。看板（`load_issue_board`）、详情页（`read_issue_detail`）与时间轴（`load_issue_timeline`）均**纯读本地 SQLite**。打开详情页触发的 `refresh_issue_remote_availability` 会执行 `gh`/`glab issue view`，但只检查退出码判断可用性（`synced` / `unavailable`），**绝不更新标题、正文或评论**。[`board.rs`](../../src-tauri/src/features/issue/github_issue_mirror/board.rs) [`detail_read.rs`](../../src-tauri/src/features/issue/detail_read.rs) [`unavailable_recovery.rs`](../../src-tauri/src/features/issue/unavailable_recovery.rs)
   - 外部（如 `github-matt-workflow` 调用 `gh issue edit`）修改远程 Issue 后，**标题与正文会同步覆盖回本地**，但受四个条件约束：① 项目 `issue_source_mode` 为 `remote` 或 `mixed` 且 `issue_sync_enabled = 1`；② 该 Issue 命中同步范围（默认 `assigned_to_me`）且未被标为 `kept_local`/`unlinked`；③ 增量查询默认间隔 **90 秒**，且**仅在停留在 Issues 页面且应用窗口可见聚焦时轮询**（停留在 Agents 会话页执行期间轮询暂停，切回 Issues 页或恢复聚焦时立即触发一次）；④ 同步拉回时调用 `update_visible_text` **无条件覆盖本地 `title` 与 `description`**，没有冲突检测。[`sync.rs`](../../src-tauri/src/features/issue/github_issue_mirror/sync.rs) [`use-issue-sync-chrome.tsx`](../../src/features/issues/use-issue-sync-chrome.tsx) [`use-issue-auto-sync.ts`](../../src/features/issues/use-issue-auto-sync.ts)
   - **关键缺口**：① 在 RedWhisk 本地 UI 编辑远程 Issue 只写本地 SQLite、不写回远程，且下次同步会被远端覆盖；② `issue_remote_comments` 表和 `upsert_remote_comments` 已建库，但**生产同步代码从未拉取远程评论或远程事件**，外部追加到 GitHub/GitLab 的评论目前**不会**同步到本地时间轴。[`remote_timeline.rs`](../../src-tauri/src/features/issue/remote_timeline.rs) [`service.rs`](../../src-tauri/src/features/issue/service.rs)
2. **历史“追加评论默认关了”的真相与隐性断链**：
   - RedWhisk 的**本地 Agent Turn 自动交付摘要评论**（管道 A）在 2026-07-15（[ADR-0003](../adr/0003-agent-turn-comment-auto-post.md)）和 2026-07-28（[ADR-0029](../adr/0029-agent-turn-comment-multica-fallback.md)）落地了 `<issue-comment>` 标签优先 + Multica 式兜底机制，但于 **2026-08-30（commit `2a5a3de3`）主动停用**：`src-tauri/src/lib.rs` 移除了 `set_turn_completed_handler` 接线，`run-prompt-builder.ts` 与 `formatting.rs` 移除了 `<issue-comment>` 指令注入（底层解析与写库函数仍保留）。[`lib.rs`](../../src-tauri/src/lib.rs) [`run-prompt-builder.ts`](../../src/features/issues/issue-run/run-prompt-builder.ts) [`formatting.rs`](../../src-tauri/src/features/issue/completion/formatting.rs)
   - 项目的**远程完成评论写回开关** `issue_writeback_comment` 默认其实是**开启（`1`）**的；但 `writeback_store.rs` 的 `load_summary()` 依赖管道 A 写入 `issue_comments`（`linked_session_id IS NOT NULL`），导致管道 A 停用后**远程完成评论写回实际处于空转状态**。此外，`apply_change_request_merge_writeback` 当前复用 `load_switches` 读取 `issue_writeback_close_on_complete`，尚未读取 `issue_writeback_close_on_pr_merge`。[`writeback_store.rs`](../../src-tauri/src/features/issue/completion/writeback_store.rs) [`0060_project_issue_source_settings.sql`](../../src-tauri/migrations/0060_project_issue_source_settings.sql)
3. **当前启动 Prompt 注入现状**：
   - 自 commit `5703fe86`（2026-11-20）起，仅当「**选中了 workflow skill** 且 **Issue 存在 `remoteIssueUrl`**」时，`run-prompt-builder.ts` 会注入 `buildRemoteIssueHint`（给出远程 URL 并约束「如果要创建或更新远程 Issue，只使用这一条，不要另建」）。未选 workflow skill 时不注入 URL；本地 Issue 没有任何 Issue ID/编号或写回通道注入。外部 skill 文档里的字面句「远程 Issue 已创建，更新这一条，不要新建。」不存在于 RedWhisk 源码中。[`run-prompt-builder.ts`](../../src/features/issues/issue-run/run-prompt-builder.ts)
4. **Multica 等工作台的核心做法**：
   - **官方窄写通道 + Skill 协同**：Multica（注入 `MULTICA_CLI_PATH` 调 `multica issue update / edit-description / comment add`）、Paperclip（注入 `PAPERCLIP_*` 调带 `X-Paperclip-Run-Id` 的 `PATCH /api/issues/:id`）、OpenAI Symphony（宿主代持凭证的 `linear_graphql` / `github_api` 工具）、Vibe Kanban（本地 `--mcp` `update_issue`）均向 Agent 提供结构化、有边界的写回通道，而非靠 stdout 标签或裸连数据库。
   - **改正文与发评论明确分层**：Multica 修改标题/正文只在时间轴记轻量 Activity（`title_updated` / `description_updated`）与版本历史，**不额外发评论**；评论留给每轮 1 条最终交付结果，且服务端兜底有 **8000 runes 硬上限**防原始流刷屏。Paperclip 支持在 `PATCH /api/issues/:id` 一次原子修改字段并可选附带 `comment`（配 `commentClientRequestId` 幂等）。Symphony 严禁污染 Issue 描述，统一维护单条常驻 `## Codex Workpad` 原地编辑评论。
5. **可行性与推荐方案**：
   - **完全可行**。RedWhisk 已有 `main.rs` 无 GUI 子命令分发（`redwhisk hook`）、`~/.redwhisk/` Unix Socket IPC、`issue_actions` / `issue_comments` 的 `actor_kind='agent'` 模型及 `gh`/`glab` 封装。
   - 推荐路线：**薄 CLI 子命令（`redwhisk issue get / update / comment add`）+ 本地 Unix Socket IPC（Rust 单口裁决）+ 会话级环境变量注入 + 配套 `redwhisk-issues` / `redwhisk-matt-workflow` Skill**。本地 Issue 直接落库，远程挂载 Issue 走**「先写远端、成功再同笔更新本地 SQLite」写透（Write-through）**；留痕采用**三层模型**（`IssueDescriptionUpdated` 轻量动作 + 可选 `clarification` 修改说明评论 + `delivery` 交付评论），并用 `comment_kind` 字段隔离澄清评论与交付评论，避免误触发完成写回。

---

## 1. RedWhisk 现状一手核实

### 1.1 远程 Issue 存储、读取链路与同步机制

| 维度 | 现状（已核实源码） | 源码出处 |
| --- | --- | --- |
| **SQLite 主表 (`issues`)** | 存 `id`、`project_id`、`number`（项目内序号）、`title`、`description`、`status`（`backlog \| running \| review \| completed`）、`label_ids`、`created_at`、`updated_at`、`status_changed_at`、`del`、`source`（`local \| remote`） | [`0004_issues.sql`](../../src-tauri/migrations/0004_issues.sql) [`0060_project_issue_source_settings.sql`](../../src-tauri/migrations/0060_project_issue_source_settings.sql) [`issue_repository.rs`](../../src-tauri/src/db/issue_repository.rs) |
| **外部映射表 (`issue_external_refs`)** | 存 `issue_id`（PK）、`provider`（`github \| gitlab`）、`host`、`repo`、`external_id`、`external_number`、`external_url`、`remote_state`（`open \| closed`）、`remote_updated_at`、`synced_at`、`sync_status`（`synced \| error \| unavailable \| kept_local \| unlinked`） | [`0061_issue_external_refs.sql`](../../src-tauri/migrations/0061_issue_external_refs.sql) [`0064_issue_external_ref_recovery.sql`](../../src-tauri/migrations/0064_issue_external_ref_recovery.sql) |
| **远程时间轴表 (`issue_remote_comments` / `issue_remote_events`)** | 表结构与 `upsert_remote_comments` / `upsert_remote_events` 已存在，时间轴读取会合并展示；**但生产同步路径从未拉取远程评论或事件**，仅测试与 `unlink` 时写入 `remote_origin` | [`0062_issue_remote_comments.sql`](../../src-tauri/migrations/0062_issue_remote_comments.sql) [`remote_timeline.rs`](../../src-tauri/src/features/issue/remote_timeline.rs) [`unavailable_recovery.rs`](../../src-tauri/src/features/issue/unavailable_recovery.rs) |
| **前端看板 / 详情 / 时间轴读取** | 看板 `list_issues` → `load_issue_board`；详情 `get_issue_detail` → `read_issue_detail`；时间轴 `get_issue_timeline` → `load_issue_timeline`——**三者全部纯读 SQLite，不调 `gh`/`glab`** | [`board.rs`](../../src-tauri/src/features/issue/github_issue_mirror/board.rs) [`detail_read.rs`](../../src-tauri/src/features/issue/detail_read.rs) [`remote_timeline.rs`](../../src-tauri/src/features/issue/remote_timeline.rs) [`issue-timeline.tsx`](../../src/features/issues/issue-detail/issue-timeline.tsx) |
| **详情页可用性探测** | `IssueReadOnlyPage` 打开外部 Issue 后异步调用 `refresh_issue_remote_availability` → `gh/glab issue view`，**丢弃 stdout、仅凭退出码更新 `sync_status`**，不更新标题、正文与评论 | [`issue-read-only-page.tsx`](../../src/features/issues/issue-detail/issue-read-only-page.tsx) [`unavailable_recovery.rs`](../../src-tauri/src/features/issue/unavailable_recovery.rs) [`cli.rs`](../../src-tauri/src/features/issue/github_issue_mirror/cli.rs) |
| **同步触发条件与频率** | `issue_sync_enabled` 默认 `1`，`issue_sync_interval_seconds` 默认 `90`（最小 60，失败指数退避上限 900）；`issue_source_mode` 默认 `'local'`（此时跳过同步）。`useIssueSyncChrome` 仅在 **Issues 页激活 + 窗口可见聚焦 + `remote`/`mixed` + 开启同步** 时拉取；激活即 `tick()` 一次，随后定时轮询；切到 Agents 页执行时轮询暂停，手动刷新按钮可随时触发 | [`create_issue_source.rs`](../../src-tauri/src/features/project/create_issue_source.rs) [`use-issue-sync-chrome.tsx`](../../src/features/issues/use-issue-sync-chrome.tsx) [`use-issue-auto-sync.ts`](../../src/features/issues/use-issue-auto-sync.ts) [`issue-auto-sync.ts`](../../src/features/issues/issue-auto-sync.ts) |
| **远端拉回覆盖逻辑** | `sync_project_issues` 按 `last_issue_synced_at` 增量拉取后，对命中记录调 `refs.update_visible_text` **无条件覆盖本地 `title` 与 `description`**（无冲突检测，无“本地已改跳过”逻辑）；工作流 `status` 受 `decide()` 状态机保护不直接覆盖。仅 `kept_local`/`unlinked`/`del=1`/空标题跳过 | [`sync.rs`](../../src-tauri/src/features/issue/github_issue_mirror/sync.rs) [`issue_external_ref_repository.rs`](../../src-tauri/src/db/issue_external_ref_repository.rs) |
| **本地 UI 编辑远程 Issue** | commit `e5333eca` 起允许直接打开编辑页（待办直接编辑，详情页「更多→编辑」）；但 `IssueService::update_issue` 不区分 `source`，**只改本地 SQLite，不调 `gh`/`glab` 写回远端**；下次同步若该 Issue 在窗口内会被远端覆盖 | [`issue-detail-mode.ts`](../../src/features/issues/issue-detail/issue-detail-mode.ts) [`issue-read-only-page.tsx`](../../src/features/issues/issue-detail/issue-read-only-page.tsx) [`service.rs`](../../src-tauri/src/features/issue/service.rs) |

### 1.2 启动 Prompt 注入与外部 Skill 衔接现状

1. **RedWhisk 派发构造**：前端 `IssueRunDialog` 通过 `useRemoteIssueUrl` 读取 `projection?.externalUrl`，连同描述、附件与选中的 workflow skill 传给 `buildRunPromptPreview` 生成 `promptSnapshot`，再交由后端 `launch.rs`（JSON）或 `plan_tui_initial_prompt`（TUI）原样发送。[`issue-run-dialog.tsx`](../../src/features/issues/issue-run/issue-run-dialog.tsx) [`use-remote-issue-url.ts`](../../src/features/issues/issue-run/use-remote-issue-url.ts) [`run-prompt-builder.ts`](../../src/features/issues/issue-run/run-prompt-builder.ts) [`launch.rs`](../../src-tauri/src/features/agent_session/launch.rs)
2. **远程提示注入条件**：自 commit `5703fe86` 起，只有同时满足「选了 `selectedWorkflowSkill`」且「`remoteIssueUrl` 非空」，才会在 skill 前缀之后插入：
   - 中文语境：`这条任务对应的远程 Issue：\n<url>\n所用的 skill 如果不处理远程 Issue，忽略这个地址。如果要创建或更新远程 Issue，只使用这一条，不要另建。`
   - 英文语境：`Remote issue for this task:\n<url>\nIf the selected skill does not handle remote issues, ignore this address. If it creates or updates a remote issue, use this one and not create another.`
   - 未选中 workflow skill 时不注入 URL；**本地 Issue 在 prompt 中不含项目内编号 `#N`、数据库 `issue_id` 或任何写回通道提示**。[`run-prompt-builder.ts`](../../src/features/issues/issue-run/run-prompt-builder.ts)
3. **外部 Skill 工作流核实**：
   - `/Users/yujianjia/workspace/kafka/skills/skills/github-matt-workflow/SKILL.md` 与 `gitlab-matt-workflow/SKILL.md` 将目标仓库的远程 Issue 定位为**「需求锚点」**，而把仓库本地 `.scratch/`（遵循目标仓 `docs/agents/issue-tracker.md`）作为 `matt-dev-workflow` 的**执行期 ticket tracker**：
     - **落锚与厘清（交互阶段）**：识别消息里的 Issue URL（或口令「远程 Issue 已创建，更新这一条，不要新建。」）作为唯一锚点；每当 grill 厘清一节范围或改变「要做什么」「验收」，立即调用 `github-issues` / `gitlab-issues` 整篇替换更新远程正文（只写正式化的背景/要做什么/验收，不留原始口述与沟通历史）。
     - **`go` 之后冻结远程**：确认远程正文一致后，将锚点 URL 与进入无人阶段时的正文原文写入 `.scratch/<slug>/spec.md`，再拆本地 `.scratch/<slug>/issues/NN-*.md` 跑 TDD 与双轴 review；进入无人阶段后冻结远程 Issue 的标题、正文、评论与开关状态。
   - 外部 `github-issues` / `gitlab-issues` 强依赖当前目录 `git origin`（经 `scripts/resolve-project.mjs`）且仅操作远程宿主；因此**对本地 Issue（无远程锚点）完全无法闭环，对有本地副本但需要离线/非 origin/同步防覆盖的远程 Issue 也缺乏向工作台写透的能力**。

### 1.3 「追加评论」能力演进与停用复盘

RedWhisk 历史上存在两条独立评论管道，现状如下：

| 阶段 / 节点 | 变更内容与真相 | 出处 |
| --- | --- | --- |
| **2026-07-15（ADR-0003）** | 规划并落地本地 `issue_comments` + `issue_actions(IssueCommentAdded)` + Agent actor 模型。落地时主动从 `initial \| completion` **收窄为仅 `completion` turn 且仅认 `<issue-comment>` 标签**（无标签静默，理由：`initial` 轮通常无可交付物，防噪音） | [ADR-0003](../adr/0003-agent-turn-comment-auto-post.md) [2026-07-15 设计](../superpowers/specs/2026-07-15-agent-turn-comment-auto-post-design.md) |
| **2026-07-28（ADR-0029，`7cc7b6e5` + `870c9fe0`）** | 放宽为 `initial \| completion` 均触发，并引入 **Multica 式兜底**（标签优先 → 否则取末条非空助手正文去代码块截断 800 字 → 空/trivial 回退 `"Agent 已完成本轮任务。"`）；同时在 `run-prompt-builder.ts` 与 `formatting.rs` 注入 `<issue-comment>` 指令 | [ADR-0029](../adr/0029-agent-turn-comment-multica-fallback.md) |
| **2026-07-30（`500b832e`）** | 放行任意 `turn_source`（含 `follow_up`）只要显式包含 `<issue-comment>` 就发表；无标签时仍仅 `initial \| completion` 兜底，避免追问刷屏 | [`completion_comment.rs`](../../src-tauri/src/features/issue/completion_comment.rs) |
| **2026-08-30（`2a5a3de3` · 当前状态）** | **「暂时停用 Issue 交付摘要自动评论」**：在 `src-tauri/src/lib.rs:105` 断开 `set_turn_completed_handler` 接线，并停止向 `run-prompt-builder.ts` 与 `formatting.rs` 注入 `<issue-comment>` 指令；`completion_comment.rs` 提取与落库代码保留未删 | [`lib.rs`](../../src-tauri/src/lib.rs) [`run-prompt-builder.ts`](../../src/features/issues/issue-run/run-prompt-builder.ts) [`formatting.rs`](../../src-tauri/src/features/issue/completion/formatting.rs) |
| **2026-10-31 ~ 11-20（远程写回上线）** | 上线远程完成/合并写回：`issue_writeback_comment` 项目开关**默认 `1`（开启）**，`issue_completion_writebacks` 表用 `comment_done` 保证每条 Issue 最多回写一次；**但 `writeback_store.rs` 的 `load_summary()` 依赖管道 A 写出的 `issue_comments`（`linked_session_id IS NOT NULL`）** | [`writeback_store.rs`](../../src-tauri/src/features/issue/completion/writeback_store.rs) [`writeback.rs`](../../src-tauri/src/features/issue/completion/writeback.rs) [`0060_project_issue_source_settings.sql`](../../src-tauri/migrations/0060_project_issue_source_settings.sql) |

复盘得出的两条关键设计教训：
1. **隐性断链**：项目设置里的「完成写回评论」默认是开着的，但由于上游本地自动评论被 `2a5a3de3` 停用且当前生产代码没有任何其它路径向 `issue_comments` 插入 `linked_session_id` 记录，新会话完成时 `load_summary()` 为空，**远程评论实际上发不出去**。
2. **`initial` 轮兜底与交互式 Skill 的根本冲突**：在 `github-matt-workflow` / `matt-dev-workflow` 这类先澄清（grill）再执行的流程里，Agent 的首轮输出是第 1 道澄清多选题。如果原样恢复 ADR-0029 的「`initial` 轮无标签就用末条助手回复发评论」，会把澄清提问直接写进 `issue_comments` 并贴上 `linked_session_id`，甚至在后续完成时被当成“交付摘要”发到 GitHub/GitLab。

### 1.4 现有 Agent ↔ 工作台交互资产

1. **环境变量与 CLI 分发雏形**：
   - TUI 模式已为 `codex` / `grok` / `antigravity` 注入 `REDWHISK_SESSION_ID` 与 `REDWHISK_AGENT_KIND`（`claude` / `opencode` / `deepseek` 与全部 JSON 模式暂未注入）。[`tui_hook_env.rs`](../../src-tauri/src/features/agent_session/tui_hook_env.rs)
   - 主程序 `src-tauri/src/main.rs:4-10` 已实现在 GUI 启动前拦截子命令：`std::env::args_os().nth(1)` 为 `"hook"` 时直接跑轻量 CLI 后退出。[`main.rs`](../../src-tauri/src/main.rs)
2. **本地 Unix Socket IPC 范式**：
   - `~/.redwhisk/tui-hook.sock` + `spawn_tui_hook_listener`（`lib.rs:116`）确立了本项目的跨进程通信基线：**不启 HTTP 服务器、不让外部进程直连 SQLite，而是通过薄 CLI 发一行 JSON 到 Unix Socket，由 Rust 后端在单一事实源内校验权限与状态并写 SQLite + 广播既有 Tauri event**。[`tui_hook_dispatch.rs`](../../src-tauri/src/features/agent_session/tui_hook_dispatch.rs) [`2026-10-14 TUI 状态 Hook 设计`](../superpowers/specs/2026-10-14-tui-session-status-hooks-design.md)
3. **MCP 现状**：全仓无 MCP server，ACP 请求（Grok / DeepSeek / Antigravity）统一显式传 `"mcpServers": []`。
4. **架构红线**：SQLite（`~/.redwhisk/redwhisk.sqlite3`）禁止前端或外部脚本绕过 Rust 后端直接读写；产品业务 Issue 与 `.scratch/` 开发票严禁混用。[`0001-core-architecture-boundaries.md`](../adr/0001-core-architecture-boundaries.md) [`issue-tracker.md`](../agents/issue-tracker.md)

---

## 2. 同类研发工作台一手调研（Multica 等）

下表汇总 5 个典型产品/开源项目的一手代码与文档机制：

| 产品 / 项目 | Issue 定位 | Agent 写回通道 | 执行中改写 Issue 正文 | 改写如何留痕 | 自动评论与防刷屏策略 | 一手出处 |
| --- | --- | --- | --- | --- | --- | --- |
| **Multica** | 平台自建 Issue 为真源（PR 仅关联 GitHub/GitLab） | 运行时注入 `MULTICA_CLI_PATH`，Agent 调 `multica` CLI + 内置 `multica-platform` / 外部 `multica-cli` skill | **支持**：`issue update --description-file`（支持 `--description-base-revision`）与精确补丁 `issue edit-description --old-file --new-file` | **记轻量 Activity + 版本快照，不发评论**：触发 `title_updated` / `description_updated`（live 编辑 30 分钟聚合）与 `issue_description_revisions` | **每轮必交 1 条结果评论**（强制走 `--content-file`，禁过程更新）；若 Agent 未发则服务端 `CompleteTask` 用输出兜底，脱敏 + **8000 runes 硬上限**防 raw stream 刷屏 | [`task_cli.go`](https://github.com/multica-ai/multica/blob/main/server/internal/daemon/task_cli.go) [`runtime_config_sections.go`](https://github.com/multica-ai/multica/blob/main/server/internal/daemon/execenv/runtime_config_sections.go) [`activity_listeners.go`](https://github.com/multica-ai/multica/blob/main/server/cmd/server/activity_listeners.go) [`task.go`](https://github.com/multica-ai/multica/blob/main/server/internal/service/task.go) [`multica-cli SKILL.md`](https://github.com/multica-ai/multica-cli/blob/main/skills/multica-cli/SKILL.md) |
| **Paperclip** | 平台任务 Control Plane | 注入 `PAPERCLIP_API_URL` / `PAPERCLIP_API_KEY`（run JWT）/ `PAPERCLIP_TASK_ID` / `PAPERCLIP_RUN_ID` + `skills/paperclip` | **克制改原描述**：仅临时草稿用 `onlyIfProvisional: true` 命名标题；长方案/报告写版本化 `Issue Documents`（`baseRevisionId` 乐观锁） | 要求每次写带 `X-Paperclip-Run-Id` 审计头 + `logActivity`；脚本强制校验返回 JSON 回显 | **字段变更 + 评论原子一体化**：`PATCH /api/issues/:id` 可同时改字段并带 `comment` + `commentClientRequestId` 幂等键；同写入连败 2 次即止损 | [`skills/paperclip/SKILL.md`](https://github.com/paperclipai/paperclip/blob/master/skills/paperclip/SKILL.md) [`issue-documents.md`](https://github.com/paperclipai/paperclip/blob/master/skills/paperclip/references/issue-documents.md) [`issues.ts`](https://github.com/paperclipai/paperclip/blob/master/server/src/routes/issues.ts) |
| **OpenAI Symphony** | 外部 Tracker（Linear / GitHub / GitLab / Jira / Asana）作状态源 | 宿主代持凭证并注入 provider-native 动态工具（如 `github_api` / `linear_graphql`），剥离原始环境变量凭据 | **禁止过程污染正文**：规范明确不让过程计划和流水账污染 Issue 描述 | Tracker 原生变更记录 | **单条常驻 Workpad 评论**：启动先找 `## Codex Workpad`，存在则原地编辑更新，不存在才新建 1 条；禁止每轮发独立“完成/进度”评论 | [`SPEC.md`](https://github.com/openai/symphony/blob/main/SPEC.md) [`WORKFLOW.md`](https://github.com/openai/symphony/blob/main/elixir/WORKFLOW.md) [`github/agent_tool.ex`](https://github.com/openai/symphony/blob/main/elixir/lib/symphony_elixir/github/agent_tool.ex) |
| **Vibe Kanban** | 本地 Workspace + 云端 Remote Issue | 本地 stdio MCP Server（`vibe-kanban --mcp`）暴露 `get_context` / `create_issue` / `get_issue` / `update_issue` | **支持改字段**：`update_issue` 可改 `title` / `description` / `status` / `priority` / `parent_issue_id`（绑其云端 API，纯本地项目不可用） | 依赖远端服务审计，MCP 工具未返回 revision 乐观锁 | **无评论 MCP 工具**；侧重“规划拆票 + 启动 workspace”，而非执行中向 Issue 追加讨论/留痕评论 | [`remote_issues.rs`](https://github.com/BloopAI/vibe-kanban/blob/main/crates/mcp/src/task_server/tools/remote_issues.rs) [`vibe-kanban-mcp-server.mdx`](https://github.com/BloopAI/vibe-kanban/blob/main/docs/integrations/vibe-kanban-mcp-server.mdx) |
| **Linear Agents** | Linear Issue + 原生 `AgentSession` | OAuth App（`actor=app`）+ GraphQL `agentActivityCreate` / `agentSessionUpdate` | 通过标准 `issueUpdate` 或外部链接同步元数据，不把过程思考写进 Issue 正文 | 区分 `AgentActivity` 时间轴流与 Issue 字段历史 | **建议不以原始人类评论作同步状态**：原始评论易被用户编辑且碎片化；Agent 思考/工具/提问/答复走结构化 `AgentSession` + `AgentActivity` | [`Linear Agents`](https://linear.app/developers/agents) |

### 从竞品中提炼的 4 条共性规律

1. **必须由工作台提供官方写通道 + 配套 Skill，不能靠“模型自觉调 `gh` 或输出 XML 标签”**：Multica 注入 `MULTICA_CLI_PATH` 避免 login shell PATH 漂移；Paperclip 注入短时 run JWT 与 `PAPERCLIP_RUN_ID`；Symphony 由宿主代持 GitHub/Linear 凭据注入窄工具。
2. **「正文更新留痕」和「追加评论」是两回事**：
   - 正文更新（尤其是多轮澄清）应当产生**轻量时间轴事件 + 可回溯历史快照**（Multica `description_updated` + `issue_description_revisions`），**不能每次改几行描述就发一条评论**。
   - 评论留给**关键里程碑或给人看的修改摘要**，并通过**幂等键 / 原子接口 / 限长与内容隔离**（Paperclip `PATCH + comment` + `commentClientRequestId`、Multica 8000 runes 截断、Symphony 单条 Workpad）控制噪音。
3. **文件入参 + 工作区校验 + 防副作用开关是刚需**：Multica 强制 `--description-file` / `--content-file` 且限制路径必须在当前工作目录内，防止 shell 转义吞引号/换行或误读 `/tmp` 陈旧文件；同时提供 `--no-start` 防止 Agent 自己更新状态触发递归派发。
4. **本地真源 vs 远程映射要划清“单向写透”或“冻结边界”**：Vibe Kanban 把 Issue 管理全收进同一后端 API；Multica 自身为 Issue 真源、只镜像 GitHub/GitLab PR；而 RedWhisk 同时存在「纯本地 Issue」与「挂载 GitHub/GitLab 的远程 Issue」，必须由工作台后端做**写透（Write-through）**与冲突前置校验，绝不能让 Agent 与前端各改各的。

---

## 3. RedWhisk 可行性评估与落地方案

RedWhisk **完全具备落地条件**，且不需要推翻已有架构。基于本仓现状（Tauri 单库桌面端、Rust `gh`/`glab` 封装已齐备、Unix Socket IPC 与 `main.rs` CLI 分发已成范式、`issue_actions` / `issue_comments` 模型完备），提出如下统一方案：

### 3.1 核心数据流：本地统一入口 + 远程写透（Write-through）

无论当前 Issue 是 `local` 还是挂载了 GitHub/GitLab 的 `remote`，Agent 与 Skill **只调用 RedWhisk 提供的同一套窄口接口**，由 Rust 后端 `IssueService` 统一裁决落点：

```text
Agent / Skill (redwhisk-issues / redwhisk-matt-workflow)
        │  调用 "$REDWHISK_CLI_PATH" issue get | update | comment add
        ▼
  Unix Socket (~/.redwhisk/agent-ipc.sock，校验 REDWHISK_SESSION_TOKEN)
        │
        ▼
  Rust IssueService（单口裁决）
   ├─ source == "local"（或 kept_local / unlinked）
   │     └─► 直接更新本地 SQLite (issues / issue_comments / issue_actions)
   │         └─► 广播 issue-list-changed / issue-timeline-changed
   │
   └─ source == "remote" 且外部引用有效
         ├─ 1) 前置读校验：查远端当前 title/body/updated_at（有 base 冲突则直接拒绝，不静默覆盖）
         ├─ 2) 写透远端：调 gh issue edit / glab issue update（及可选 gh issue comment / glab issue note）
         └─ 3) 远端成功后同笔更新本地 SQLite：
               - 写 issues.title / issues.description（首次改写先存原始描述快照）
               - 推进 issue_external_refs.remote_updated_at & synced_at（防下轮 90s 同步覆盖/重复）
               - 写 issue_actions (+ 可选 issue_comments) 并广播刷新 UI
```

**为什么远程 Issue 必须「先写远端、成功再同笔改本地」，而不是「先改本地再异步推远端」**：
- 当前 GitHub/GitLab 更新接口均无 `If-Match` / 版本号；若先改本地而远端因断网、无 triage 权限或已被队友编辑而失败，会制造永久脑裂；且下一次 90s 同步（`update_visible_text`）会把本地改好的内容无条件覆盖回远端旧版。
- 写透成功后**立即**更新本地 SQLite 并推进 `synced_at`/`remote_updated_at`、广播 Tauri 事件，用户在 RedWhisk 看板和详情页秒级看到新描述与留痕，不再等 90 秒或受限于 Agents 页轮询暂停。

### 3.2 交互通道选型与接口契约

| 候选通道 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| **A. 薄 CLI 子命令 + Unix Socket IPC（推荐一期）** | 复用 `main.rs` + `~/.redwhisk/*.sock` 成熟范式；不启 HTTP 端口；不直连 SQLite；跨 JSON/TUI 与 6 个 Agent 原生可用；支持传入 `--description-file` 防 shell 转义 | 需要维护 `redwhisk issue` 子命令参数与帮助文本 | **推荐作为一期主通道** |
| **B. 本地 stdio MCP Server（二期增量）** | 对擅长工具调用的模型结构化更好，无需走 bash | 需在 `agent/*/transport` 为 6 个 provider + TUI 分别注入 `mcpServers`（当前 ACP 传空 `[]`），且部分 CLI 对 MCP 兼容有差异 | **二期复用同一 Unix Socket 协议封装 `redwhisk mcp`** |
| **C. `<issue-update>` / `<issue-comment>` 输出标签** | 零环境配置 | 只在 JSON turn 结束生效、TUI 完全不可用、grill 每轮都会误触发、模型漏写或写进代码块即失效、无法先查后改防覆盖 | **明确放弃作主通道** |

#### 会话级注入与安全边界

1. **统一注入（JSON + TUI，仅绑定了非完成态 Issue 的会话，排除「打开原始会话」与独立会话）**：
   - `REDWHISK_CLI_PATH`：当前 `redwhisk` 可执行文件绝对路径（对标 Multica `task_cli.go`，防止 login shell PATH 漂移）。
   - `REDWHISK_SESSION_ID`：当前会话 ID。
   - `REDWHISK_ISSUE_ID`：当前绑定 Issue ID（限定该会话**只能读写这一条 Issue**，越权操作其它 Issue 直接被后端拒绝）。
   - `REDWHISK_SESSION_TOKEN`：进程启动会话时生成的随机短令牌（仅存 Rust 内存映射，`~/.redwhisk/agent-ipc.sock` 设为 `0600`），防止本机无关进程伪造写入。
2. **窄口 CLI 子命令（明确禁止 `close` / `delete` / 改工作流 `status`）**：
   - `redwhisk issue get --json`
     返回 `id`、`number`、`source`、`title`、`description`、`updatedAt`、`remoteUrl`（如有）、`descriptionRevision`、`recentComments`（默认只读最近 N 条，节省上下文）。
   - `redwhisk issue update [--title <t>] --description-file <path> [--expected-updated-at <ts>] [--comment-file <path> | --comment <text>] [--comment-kind clarification|note] [--sync-remote-comment]`
     - 参照 Multica：`--description-file` / `--comment-file` 优先且**校验路径在当前工作区或会话临时目录内**，读写均为 UTF-8 文件。
     - 参照 Paperclip：支持**原子更新正文 + 顺带留一条说明评论**。
     - 前置冲突保护：本地对比 `updatedAt`；远程对比远端 `updatedAt`（或缓存的远端原文哈希），若已被人改过则返回明确冲突提示，由 Agent 先 `get` 合并后再写。
     - 原始描述保护：首次由 Agent 改写时，在本地 `issue_description_revisions`（或 `issue_actions` payload）留存「用户原始输入」修订快照，并在前端详情页提供「查看修订 / 恢复原版」入口，避免像旧远程方案那样为防丢失不得不在正文里硬塞 `## 原始描述`。
   - `redwhisk issue comment add --body-file <path> [--kind clarification|note|delivery] [--idempotency-key <key>] [--sync-remote]`
     - 幂等键沿用 `(issue_id, linked_session_id, idempotency_key)` 唯一约束防重发；发往 GitLab 时自动转义或前置空白，规避行首 `/` quick action 副作用。

### 3.3 Skill 层如何与工作台串联

为了彻底打通「本地 Issue」与「远程 Issue」的用户体验，建议在技能体系中补齐两个平台级 Skill，并与既有 GitHub/GitLab 独立 Skill 清晰分工：

| Skill | 适用场景 | 底层命令 | 正文/执行约定 |
| --- | --- | --- | --- |
| `redwhisk-issues`（新增） | 在 RedWhisk 启动的任意 Issue 会话（无论本地或挂载 GitHub/GitLab） | `"$REDWHISK_CLI_PATH" issue get / update / comment` | 一套口令与规则覆盖本地和远程；由 RedWhisk 宿主处理本地落库、远程写透与修订留痕 |
| `redwhisk-matt-workflow`（新增） | RedWhisk 内跑「先厘清、改写 Issue 锚点、再 `go` 落 `.scratch/` TDD 实现」 | 组合 `redwhisk-issues` + `matt-dev-workflow` | 落锚直接绑定当前 `REDWHISK_ISSUE_ID`（不新建、不靠 `git origin` 猜测）；厘清阶段用 `redwhisk issue update` 更新正文；**即将进入 `go` 无人阶段时原子附带 1 条定稿变更说明评论**；`go` 之后冻结 Issue，在 `.scratch/` 拆票 TDD |
| `github-matt-workflow` / `gitlab-matt-workflow`（保留不变） | 在外部终端脱离 RedWhisk 直接针对 GitHub/GitLab 仓库开发 | `gh` / `glab` | 继续服务独立 CLI 场景；若在 RedWhisk 中误选它们，现有 `run-prompt-builder.ts` 注入的 `remoteIssueUrl` 仍可工作，但推荐通过工作台设置或 skill 提示引导切用 `redwhisk-matt-workflow` |

**派发 Prompt 联动**：当会话绑定了 Issue 且选中了 `redwhisk-issues` / `redwhisk-matt-workflow`（或开启工作台协同开关）时，`run-prompt-builder.ts` 注入一句极简上下文（本地 Issue 也能拿到 `#12` 与可用 CLI 声明，远程 Issue 仍带 `externalUrl`），不再依赖外部 `git origin` 解析脚本。

### 3.4 修改留痕与自动追加评论策略

针对你关注的「修改了 issue 最好能追加一条评论留个记录，同时解释之前默认关闭的问题」，建议采用**三层留痕模型**，彻底解决噪音、误触发与历史断链问题：

#### 第一层：每次改写正文必留「轻量时间轴动作」（零评论噪音）
- 只要 `redwhisk issue update` 实际修改了标题或正文，Rust 后端自动写入 `issue_actions`：
  - 新增动作类型 `IssueTitleUpdated` / `IssueDescriptionUpdated`（`actor_kind = 'agent'`，带 Agent 名称快照与修订版本指针 `{ revisionId, summary }`）。
- 效果：类似 Multica 的 `title_updated` / `description_updated`，**用户在时间轴一眼可见「某 Agent 在何时修改了描述」**，但不会每问一题就弹一条占屏评论。

#### 第二层：澄清定稿时的「修改说明评论」（解决“留一条修改记录评论”的诉求）
- **触发时机**：建议由 `redwhisk-matt-workflow` 在**澄清结束、即将 `go` 切入实施阶段时**（或范围发生实质变化时），随最终 `redwhisk issue update --description-file ... --comment-file ...` **原子追加 1 条精简变更说明评论**（例如：说明补充了哪些约束、确认了哪些验收口径、移除了哪些旧假设），而不是 grill 每回答 1 道单选题就发 1 条评论。
- **关键数据隔离（修复原架构隐患）**：
  - 给 `issue_comments` 新增 `comment_kind TEXT NOT NULL DEFAULT 'delivery'`（枚举：`clarification` | `delivery` | `note`，历史存量行默认 `'delivery'`）。
  - 修改 `writeback_store.rs:load_summary()` 的查询条件，**强制限定 `AND comment_kind = 'delivery'`**！
  - 这样澄清阶段追加的 `clarification` 评论**绝不会**在任务完成写回远端时被误当成“交付摘要”发到 GitHub/GitLab。
- **远程评论同步策略（克制与防回环）**：
  - `clarification` 评论默认**仅写入本地时间轴**（避免合作仓库在需求讨论期收到大量机器人邮件通知）；
  - 可在项目设置新增选项（或由用户/参数显式传入 `--sync-remote-comment`）开启「将 Agent 修改说明同步评论到宿主」；若发往远端成功，同时把远端返回的新评论 ID 预写入 `issue_remote_comments`，避免未来开启远程评论拉取后时间轴出现“一本地一远程”两条重复评论。

#### 第三层：如何处理“之前停用的交付摘要自动评论”
- **不建议原样恢复 `2a5a3de3` 停用的 ADR-0029 逻辑**：ADR-0029 对 `initial` 轮的无条件正文兜底（截取助手末条回复发评论），在如今的多轮交互/Skill 工作流里会把“首轮提问”当成“交付摘要”污染时间轴与远端写回。
- **推荐改造方向**：
  1. 保留 `issue_writeback_comment`（默认开），但其消费的 `delivery` 评论来源改为两条干净路径：
     - **路径 1（主动显式）**：Agent 在实现交付完成时，显式调用 `redwhisk issue comment add --kind delivery --body-file ...`（带幂等键）；
     - **路径 2（兜底仅限真正完成态）**：仅在 `completion`（用户确认完成流程）或确认属于自主交付结束且库内尚无 `delivery` 评论时，才启用类似 Multica `truncateFallbackCommentBody`（带长度上限、排除纯提问句）的整理兜底，不再对 `initial` 轮对话兜底。
  2. 顺手补齐调研中发现的两项历史缺口（已在 1.1 / 2.3 节定位）：
     - 在 `sync_project_issues`（或打开详情按需刷新）中接入已建好表的 `upsert_remote_comments` / `upsert_remote_events`，使外部在 GitHub/GitLab 上新发的评论能真正进入 RedWhisk 时间轴；
     - 让 `apply_change_request_merge_writeback` 正确读取 `issue_writeback_close_on_pr_merge` 字段而非复用 `issue_writeback_close_on_complete`。

### 3.5 分阶段落地建议

1. **P1（最小闭环 · 打通本地与远程统一改写 + 留痕）**：
   - 后端：新增 `~/.redwhisk/agent-ipc.sock`（或扩展通用 IPC）+ `redwhisk issue get / update / comment add` CLI；会期注入 `REDWHISK_CLI_PATH` / `REDWHISK_ISSUE_ID` / `REDWHISK_SESSION_TOKEN`；实现远程写透（先 `gh`/`glab`，成功再落本地并推进 `remote_updated_at`）；新增 `issue_comments.comment_kind` 隔离 `clarification` 与 `delivery`；新增 `IssueDescriptionUpdated` / `IssueTitleUpdated` 时间轴动作与首次改写原文快照。
   - Skill：上线 `redwhisk-issues` 与 `redwhisk-matt-workflow`。
2. **P2（完整体验 · 历史对比与远端同步补全）**：
   - 前端详情页支持查看 `issue_description_revisions` 历史与「原始描述」回溯；
   - 接入 `issue_remote_comments` 拉取同步（含写透防重）；
   - 修复 `issue_writeback_close_on_pr_merge` 开关读取；
   - 项目设置补充「Agent 澄清变更说明同步评论到远端（默认关）」选项。
3. **P3（可选增强 · MCP 与局部编辑）**：
   - 复用同一 Unix Socket IPC 协议暴露 `redwhisk mcp`（stdio MCP Server），供支持 MCP 的 Agent 直接调 tool；
   - 补充 `redwhisk issue edit-description --old-file --new-file` 局部补丁原语（对标 Multica），应对超长文档的增量修改。

---

## 不建议

- **不建议让 Agent 或 Skill 直接读写 `~/.redwhisk/redwhisk.sqlite3`**：违背 [ADR-0001](../adr/0001-core-architecture-boundaries.md)，且无法触发写透远端与前端事件广播，容易产生锁库与状态撕裂。
- **不建议只改本地 SQLite 再异步推远端**：远程更新无原生版本号，并发或无权失败会导致本地与远端长期不一致，甚至在下一次 90s 同步时丢失本地修改。
- **不建议在 grill 的每一轮问答中都向远程发评论**：会对仓库参与者造成严重通知轰炸；应在每次修改正文时记轻量 `IssueDescriptionUpdated` 动作，仅在定稿或阶段切换时发 1 条精简变更说明评论。
- **不建议直接重新接回 `2a5a3de3` 前的 `initial` 轮无标签兜底评论**：会把澄清提问错误写入 `issue_comments` 并被完成写回流程当作交付摘要发往 GitHub/GitLab。
- **不建议用同一无类型字段混存「修改说明评论」与「交付摘要评论」**：必须通过 `comment_kind` 隔离，才能既留变更记录又不污染完成写回。

---

## 未找到 / 核实边界

- **Vibe Kanban 评论工具**：检查 `BloopAI/vibe-kanban` 的 `crates/mcp/src/task_server/tools/` 全部文件与文档，未找到向 Issue 添加或读取评论的 MCP 工具（该仓 MCP 聚焦项目/Issue CRUD 与启动 workspace）。
- **Multica 远程 Issue 正文双向同步**：检索 `multica-ai/multica` 仓库 `github` 相关模块，其 GitHub/GitLab 集成覆盖 PR/MR 镜像、CI 快照、webhook 与关联触发，未找到将外部 GitHub Issue 正文双向同步回 Multica Issue 的机制。
- **Linear `agent-interaction-guidelines` 短路径页面**：直接访问 `https://linear.app/developers/agent-interaction-guidelines` 返回 404，相关规范以 `https://linear.app/developers/agents` 与公开检索页为准。
- **RedWhisk `2a5a3de3` 停用自动评论的原始产品背景文档**：`git show 2a5a3de3` 仅说明「暂时停用、保留代码便于恢复」，仓库 `docs/adr/` 与 `docs/superpowers/` 中未记录更详细的停用决策 ADR。
