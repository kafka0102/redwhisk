# 0070. 已完成 Session 展示 Agent 会话 ID 并在临时终端 Tab 打开原始会话

## 状态

采纳（已执行）。

## 背景

[ADR-0054](./0054-completed-review-interactive-resume.md) 为已完成 Issue 的 Session 引入了归档标签栏右侧的「完成回看」切换按钮（`CompletedSessionReviewButton`）、主区原地互斥切换的只读终端（`CompletedReviewTerminal`）以及后端专用命令 `open_completed_review`。这套机制存在三方面局限：

1. **交互受限与定位不清**：只读终端丢弃字母与回车输入，用户既无法用原生 CLI 的完整交互能力继续探索记录，也无法查看/复制 Provider 会话 ID 后在外部或原生会话中进一步操作。
2. **工作区删除后的目录回落策略未统一**：Issue 完成后 RedWhisk 托管 worktree 往往已合并清理。实测各本机 CLI 在「原 worktree 存在」与「原 worktree 已删除、回落到项目主目录」两种场景下的会话存储与目录绑定边界各不相同：
   - **Codex**：会话按 rollout 全局存储，但默认按启动 `cwd` 匹配或需要明确目录；原 worktree 存在时在原目录执行 `codex resume <id>`，原 worktree 已删时可通过追加 `-C '<repo_path>'` 回落到项目主目录打开。
   - **Claude Code**：支持原目录 `claude --resume <id>`，原 worktree 已删时也支持在项目主目录执行 `claude --resume <id>` 恢复原始会话。
   - **Antigravity（`agy`）**：会话保存在全局 `~/.gemini/antigravity-cli/brain/<id>`，原目录存在或已删时均可在项目主目录以 `agy -r <id>` 打开。
   - **OpenCode**：会话与工作区项目/目录索引绑定；原目录存在时可执行 `opencode ... -s <id>`（剥离 `run` / `--format json`），原目录已删时在项目主目录无法可靠定位原工作区上下文，需显式禁止回落并提示不可用原因。
   - **Grok**：会话按工作区目录归档（`~/.grok/sessions`）；原目录存在时可剥离 `agent` / `stdio` 后执行 `grok --resume <id>`，原目录已删时在项目主目录无法加载原 worktree 会话，需显式禁止回落并提示不可用原因。
   - **DeepSeek Harness（`dsh`）**：仅支持 ACP 结构化流（`supports_tui_resume = false`），无交互式 TUI resume 能力，始终禁用并提示原因。
3. **占用主区归档切换槽位**：原地覆盖归档面板并引入了专用的只读输入拦截、生命周期复位与 `open_completed_review`（`discard_log`）后端命令，增加维护成本，而团队已有可关闭的临时项目终端 Tab 基础设施可承载交互式 CLI。

## 决定

1. **全状态展示 `Agent 会话 ID` 与复制能力**：
   - 后端 `list_agent_sessions` 返回 `AgentSessionListItem.providerSessionId`（空白字符串归一为 `None`）。
   - 右侧「会话信息」卡片（`SessionIssuePanel`）在运行中、待审核、已完成及独立 Session 下统一展示 `Agent 会话 ID`：非空时以等宽代码字体展示并提供复制按钮（调用 `writeClipboardText` 并展示短暂「已复制」反馈，失败走 toast）；为空时展示 `-` 且不渲染复制按钮。

2. **仅完成态展示「打开原始会话」入口与精确不可用门禁**：
   - 列表计算逻辑由 `compute_original_session_unavailable_reason` 统一裁决（仅 `issueStatus === "completed"` 时计算，非完成态固定返回 `None`），按优先级返回 `OriginalSessionUnavailableReason`：
     1. `!descriptor.ui_capabilities().supports_tui_resume` → `tui_resume_not_supported`
     2. 缺失非空 `provider_session_id` → `missing_session_id`
     3. 原工作区目录存在 → `None`（可打开，使用原目录）
     4. `!descriptor.supports_original_session_fallback_cwd()`（OpenCode / Grok / DeepSeek）→ `workspace_missing_unsupported_agent`
     5. 项目主目录 `project.repo_path` 不存在 → `project_dir_missing`
     6. 否则 → `None`（允许 Codex / Claude / Antigravity 回落项目主目录打开）
   - 「会话信息」卡片标题栏右侧仅在 `session.issueStatus === "completed"` 时渲染「打开原始会话」按钮：存在 `originalSessionUnavailableReason` 时禁用并在卡片底部展示本地化不可用原因；**可打开时（含回落项目主目录）不显示目录回落提示文字**。

3. **后端 `open_original_agent_session` 与临时项目终端复用**：
   - 新增 Tauri 命令 `open_original_agent_session`（`OpenOriginalAgentSessionInput` → `OpenOriginalAgentSessionResult`），保留原有未更改状态与归档数据的前提，在服务端复验：关联已完成 Issue、`supports_tui_resume`、解析或通过既有 `backfill_missing_tui_provider_session_id` 单次补查 `provider_session_id`、确定原目录或回落目录（`usedFallbackDir`）。
   - 通过 `AgentProviderDescriptor::build_original_session_resume_command` 构造原生 CLI resume 命令（Codex 回落且命令不含 `-C` / `--cd` 时追加 `-C '<repo_path>'`；OpenCode 剥离 `run` / `--format json` 并支持 `OPENCODE_CONFIG_CONTENT` 启动模型覆盖；Grok 剥离 `agent` / `stdio`）。
   - 复用 `ProjectTerminalService::spawn_temporary_terminal_command` 以 `PtyCommandMode::InteractiveRun` 拉起可交互临时项目终端：
     - **严禁注入 `tui_hook_spawn_env` / `REDWHISK_SESSION_ID`**，避免原生会话误写 RedWhisk 状态；
     - **不修改 `agent_sessions` / `issues` 记录、不改写归档或原运行日志、不广播 `agent-session-list-changed`**；
     - 校验或启动失败统一返回结构化 `CommandError`（`originalSessionRequiresCompletedIssue`、`tuiResumeNotSupported`、`missingResumeSessionId`、`originalSessionWorkspaceMissingUnsupported`、`originalSessionProjectDirMissing`、`originalSessionSpawnFailed`）。

4. **中间主区可关闭临时终端 Tab 与聚焦复用**：
   - `SessionInlineTerminal` 标记 `kind?: "shell" | "original_session"`。点击「打开原始会话」后，若当前 Session 已存在未关闭的 `kind === "original_session"` 终端 Tab，直接聚焦该 Tab，不重复发起后端请求；否则调用 `openOriginalAgentSession` 并在 `SessionWorkspaceTabs` 新增并激活可关闭临时终端 Tab（标题格式为 `<Agent名称> · 原始会话`），原「会话」归档 Tab 保持不变。
   - 关闭该 Tab 走既有 `closeProjectTerminal` 终止 PTY 与清理临时日志，关闭后可再次打开；后端命令失败通过 `AlertDialog`（`showCommandErrorAlert`）提示，不新增空 Tab 也不破坏归档视图。

5. **移除旧只读「完成回看」切换入口与死代码（取代 ADR-0054）**：
   - 移除 `SessionWorkspaceTabs` 右侧针对已完成 Issue 的只读「完成回看」切换按钮（`CompletedSessionReviewButton`）、`CompletedSessionReview`、`CompletedReviewTerminal`、`completed-review-input` 及后端命令 `open_completed_review`。
   - 已完成 Issue 的 Session 主区直接以 `.completed-session-review__surface` 包裹 `AgentTuiArchiveMarkdownView`，保留容器高度约束（`height: 100%`）与滚动位置记忆，同时完整保留 Issue 详情页「查看回看」（`viewReplay`）跳转入口。

## 后果

- [ADR-0054](./0054-completed-review-interactive-resume.md) 被本决策完全取代；[ADR-0053](./0053-session-display-mode-switch-and-completed-review.md) 与 [ADR-0055](./0055-tui-archive-user-prompt-marker-for-review-cards.md) 定义的归档默认展示与分卡规则保留。
- 用户在完成态既可在原「会话」Tab 稳定阅读归档，也可一键复制 `Agent 会话 ID` 或在新开的临时交互终端 Tab 中完整使用原生 CLI（含键盘输入与滚轮）；所有操作不污染 RedWhisk 业务状态机与归档产物。
- 未来若 OpenCode 或 Grok 支持跨目录恢复原 worktree 会话，只需调整对应 descriptor 的 `supports_original_session_fallback_cwd()` 与命令构造，无需改动前端与 IPC 契约。

## 代码事实来源

- `src-tauri/src/agent/provider_descriptor.rs`、`provider_descriptor_command.rs`、`provider_descriptor_opencode.rs`、`provider_descriptor_grok.rs`、`provider_descriptor_antigravity.rs`、`provider_descriptor_deepseek.rs`、`provider_descriptor_resume_tests.rs`：`supports_original_session_fallback_cwd`、`build_original_session_resume_command`
- `src-tauri/src/types/agent_session_original.rs`、`src-tauri/src/types/agent_session.rs`：`OriginalSessionUnavailableReason`、`OpenOriginalAgentSessionInput`、`OpenOriginalAgentSessionResult`、`AgentSessionListItem`
- `src-tauri/src/features/project_terminal/temporary_terminal.rs`：`ProjectTerminalService::spawn_temporary_terminal_command`
- `src-tauri/src/features/agent_session/{original_session.rs,original_session_commands.rs,original_session_tests.rs,service.rs}`、`src-tauri/src/db/agent_session_repository.rs`：`compute_original_session_unavailable_reason`、`open_original_agent_session`
- `src/features/agents/agent-session-commands.ts`、`src/features/agents/use-session-tool-tabs.ts`、`src/features/agents/session-workspace/session-inline-terminal-panel-state.ts`、`src/features/agents/agents-activity.tsx`
- `src/features/agents/session-side-panel/session-issue-panel.tsx`、`src/features/agents/session-pane/session-workspace-pane.tsx`、`src/features/agents/session-workspace/session-workspace-tabs.tsx`
- [tauri-contract.md](../architecture-design/tauri-contract.md)、[agent-development-rules.md](../architecture-design/agent-development-rules.md)、[CONTEXT.md](../../CONTEXT.md)

## 替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 保留主区原地「完成回看」只读切换按钮并开放键盘输入 | 会覆写或遮蔽归档阅读位置、无法与归档并列切换对比，且独立维护一套 PTY 生命周期重复造轮子 |
| 原 worktree 删除后对所有 Agent 统一回落到项目主目录 | 实测 OpenCode 与 Grok 按工作区目录检索会话存储，回落项目主目录无法可靠恢复原会话，必须提前禁用并告知原因 |
| 允许在「打开原始会话」按钮可用时仍展示“目录已回落”提示 | 只要原生会话可正常打开即无需制造额外心理负担，仅在真正不可用时展示原因 |
| 通过「打开原始会话」同步把 Issue 或 Session 改回运行中 | 正式重开开发已有 [ADR-0050](./0050-reopen-completed-issue-by-resuming-session.md) 在 Issue 详情页承担，两者门禁必须保持隔离 |
