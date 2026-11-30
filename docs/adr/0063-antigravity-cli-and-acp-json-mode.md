# 0063. Antigravity CLI 与 ACP 结构化模式接入

## 状态

采纳（待执行）。

## 背景

需要在 RedWhisk 中正式接入 **Antigravity**（本机 CLI 命令 `agy`），支持与 Codex 对齐的结构化会话体验（消息流、思考块、工具卡、权限审批卡、原生图片多模态、完整 Token 三分量 + context window、实时与回退模型目录、会话内动态切换模型/推理强度/协作模式），同时支持交互式 TUI 与 `json ↔ tui` 双向切换和共享 UUID 会话续接。

接入路径有三种候选：Python SDK（`google-antigravity`）、单向 `agy -p --output-format stream-json`，以及长驻双向 `agy acp`（标准 ACP JSON-RPC 2.0 over stdio）。参考 [ADR-0048](./0048-deepseek-harness-acp-not-sdk.md) 确立的原则，RedWhisk provider 统一由 Rust 拉起本机 CLI 并讲 stdio 协议，不引入外部语言 SDK；而单向 `stream-json` 无法承载双向阻塞式权限审批、会话内动态切换与取消。`agy acp` 原生支持 `initialize`、`session/new`、`session/load`、`session/resume`、`session/prompt`、`session/cancel`、`session/set_config_option`、`session/set_mode` 与 `session/request_permission`。

## 决定

1. **枚举与持久化**：新增 `AgentType::Antigravity`（DB / serde 字面量 `"antigravity"`），通过 migration `0068_agent_profiles_antigravity.sql` 扩展 `agent_profiles.agent_type` CHECK 约束，唯一字符串映射收敛于 `AgentType::as_db_str` / `from_db_str`。
2. **双展示形式与默认模式**：Antigravity 同时支持 `json` 与 `tui`，新建与自动播种默认 `displayMode = "json"`，支持 `json ↔ tui` 切换与共享会话续接。
3. **结构化协议（json）**：固定走 `agy acp`（ACP JSON-RPC 2.0 over stdio 长驻进程），权限反向请求复用 `src-tauri/src/agent/acp_permission.rs`（`dangerous` 或 `mode == "full-access"` 时自动放行并传 `--dangerously-skip-permissions`），未知反向请求回写 JSON-RPC error（`-32601`），`cwd` 经 `fs::canonicalize` 规范化；图片附件仅在 `promptCapabilities.image == true` 时内联 base64 `image` 块。
4. **交互式 CLI（tui）**：
   - 首条 prompt 经 `TuiInitialPromptDelivery::InteractivePromptFlag` 追加 `-i <shell-escaped prompt>`；
   - TUI 续接采用 `agy -r <provider_session_id> [原 snapshot 其余参数]`，模型参数为 `--model`；
   - 权限/模式映射：已有 `--dangerously-skip-permissions` 或 `--mode` 时保留原参数；`dangerous || mode == "full-access"` 追加 `--dangerously-skip-permissions`；`accept-edits` / `auto` / `plan` 追加 `--mode <mode>`；其余原样 trim；
   - TUI 会话 ID 从 `~/.gemini/antigravity-cli/conversation_summaries.db` 按 canonical cwd 对应 `file://` URI 与时间窗捕获。
5. **模型目录与配置**：启动前由 `antigravity_config` 读取 `~/.gemini/antigravity-cli/settings.json` 中的默认模型与 `effort`，缺失或损坏时回退内置模型目录；活跃结构化会话优先返回 ACP 实时模型目录。
6. **自动播种与技能目录**：启动自动播种按 `BUILTIN_AGENT_SEED_ORDER` 末尾探测本机命令 `"agy"`（而非 DB 字面量 `"antigravity"`），检测到且库中无记录（含软删）时插入默认全局 profile；技能扫描纳入 `~/.agents/skills`、项目 `.agents/skills`、`~/.gemini/antigravity/skills`、`~/.gemini/config/skills`，对账排序权重为 `5`。

## 后果

- Antigravity 具备与 Codex 同档的结构化能力及 TUI 双向切换能力，且无需引入 Python 运行时依赖。
- 自动播种需要维护 `builtin_seed_command_name` 映射（`Antigravity -> "agy"`），避免用 DB 字面量误探测不存在的 `antigravity` 命令。
- 未完成结构化接线前（票 01 阶段），`provider_factory` 对 Antigravity 返回明确的未接线错误，避免静默失败。

## 代码事实来源

- `src-tauri/src/types/agent_profile.rs`、`src-tauri/migrations/0068_agent_profiles_antigravity.sql`、`src-tauri/src/db/migration_list_tail.rs`
- `src-tauri/src/agent/{antigravity_config.rs,provider_descriptor.rs,provider_descriptor_antigravity.rs,provider_descriptor_command.rs,provider_factory.rs}`
- `src-tauri/src/features/settings/{builtin_agents.rs,service.rs}`
- `src-tauri/src/agent_skill/{scanner/mod.rs,reconcile.rs}`
- `docs/architecture-design/{agent-provider-protocol.md,tauri-contract.md}`

## 替代方案

- 接入 Python SDK（`google-antigravity`）：被拒绝，违反 RedWhisk 统一由 Rust 拉起本机 CLI 的架构边界并引入额外运行时依赖。
- 走单向 `agy -p --output-format stream-json`：被拒绝，缺少阻塞式权限反向请求、会话内模型/模式切换与取消能力。
- 仅支持 TUI 或仅支持 JSON：被拒绝，无法满足双向展示形式切换与共享会话续接目标。
