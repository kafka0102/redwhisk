# 0065. OpenCode 与 Grok CLI 模型探测、费用标注及启动/会话内切换

## 状态

采纳（已执行，2026-12-01）。局部取代 [ADR-0036](./0036-agent-model-list-from-local-config.md) 第 1 条「严禁调用任何 Agent 模型 CLI 命令」及第 5 条中「Grok 无别名表时仅返回只读单条默认模型」的限制。

## 背景

[ADR-0036](./0036-agent-model-list-from-local-config.md) 确立了模型目录优先读取本机配置的基线，但在 OpenCode 与 Grok 接入后暴露两处现实问题：
1. **OpenCode** 本身支持多 provider 聚合模型（含免费与付费模型），用户通常只在 `~/.config/opencode/opencode.json` 写一个当前 `model`，完整可用模型由本机 `opencode models` 与 `~/.cache/opencode/models.json` 给出；按原规则不跑 `opencode models` 会导致 OpenCode 几乎没有模型列表、也无法按免费/付费筛选或切换模型。
2. **Grok** 在没有手动编写 `[model.<别名>]` 表时，同样通过 `grok models` 暴露可用模型目录，并在 ACP `session/new` 返回 `models.availableModels`、支持 `session/set_model`；同时，OpenCode CLI 顶层 TUI 命令不识别 `-m`，直接追加 `-m` 会启动失败。

此外，Claude 官方未在 `~/.claude/settings.json` 配置 `model` 时，列表未明确标出默认项 `sonnet`。

## 决定

1. **局部放开受控 CLI 模型探测（带进程内 TTL 缓存与超时降级）**：
   - 保留 Codex（三级本地目录/缓存/内置回退）与 Claude（`settings.json` 官方别名 / 第三方单条只读）不拉起 CLI 的原则；Claude 官方配置未显式指定 `model` 时将 `sonnet` 标为 `is_default: Some(true)`。
   - **OpenCode**（`src-tauri/src/agent/opencode_config.rs`）：读取 `~/.config/opencode/opencode.json` 的当前 `model`（兼容字符串与 `{ providerID, model }` 对象格式）；经可注入 runner 异步调用 `opencode models`（4 秒超时、120 秒进程内 TTL 缓存），失败或超时静默降级至已配置模型或空列表而不阻塞启动；结合 `~/.cache/opencode/models.json` 中 `cost.input == 0 && cost.output == 0` 或模型 ID `-free` 后缀标注 `AgentModel.costTier`（`ModelCostTier::Free` / `ModelCostTier::Paid`，JSON 序列化 `"free"` / `"paid"`）。默认模型优先取 `opencode.json` 命中项，否则列表首项。
   - **Grok**（`src-tauri/src/agent/grok_model_catalog.rs`）：优先读取 `~/.grok/config.toml` 的 `[model.<alias>]` 别名表与 `[models].default`；当无别名表时调用 `grok models`（4 秒超时、120 秒进程内 TTL 缓存），解析 `* <id> (default)` 与 `- <id>`。默认模型优先级为 `[models].default` → CLI `(default)` → 首项；CLI 失败时回退 `[models].default` 单条或空列表。
   - **穿透刷新**：`ListAgentProfileModelsInput` 新增可选 `forceRefresh: bool`（透传至 `AgentProviderDescriptor::list_models_with_refresh`），供前端选择器刷新按钮穿透进程内缓存重新探测。
2. **OpenCode TUI 启动期模型透传与双路径模型切换**：
   - `AgentProviderDescriptor` 新增 `tui_launch_overrides(command, model)`：OpenCode TUI 指定模型时追加 `--standalone`（若缺失）并在 `PtySpawnRequest.extra_env` 中注入 `OPENCODE_CONFIG_CONTENT={"model":"<model>"}`，**不追加 `-m`**、**不改写**用户全局 `~/.config/opencode/opencode.json`；未指定模型时保持原命令且不注入环境变量。
   - OpenCode JSON 路径仍走 `opencode run --format json -m <model>`；开启 `OpenCodeDescriptor` `supports_model_switching = true` 与 `is_model_list_read_only = false`，`OpenCodeSessionHandle::list_models` 返回本机解析列表并标注当前模型，`set_model` 发出 `ModelChanged` 并在下一轮 `send_message` 携带新 `-m`。
3. **Grok ACP 会话内模型发现与切换**：
   - 开启 `GrokDescriptor` `supports_model_switching = true` 与 `is_model_list_read_only = false`。
   - `GrokSessionHandle` 在 `session/new` 时吸收服务端返回的 `models.availableModels` 供 `list_models` 优先使用，并实装 ACP `session/set_model`：请求成功更新内存列表并广播 `ModelChanged`，失败直接返回错误且不广播切换成功。
4. **前端共享模型选择器（`AgentModelCombobox`）**：
   - 抽取 `src/shared/agent-models/agent-model-combobox.tsx` 供 `SessionCreateDialog` 与 `IssueRunDialog` 共用，支持关键词搜索、在存在 `costTier` 时显示「全部 / 仅免费 / 收费」筛选胶囊与角标、刷新按钮（触发 `forceRefresh: true`）以及手动输入任意自定义模型 ID。

## 后果

- OpenCode 与 Grok 用户在无须手改配置文件的情况下即可浏览本机可用模型、区分免费/付费模型并完成启动期选择与会话内切换。
- OpenCode TUI 依赖 `OPENCODE_CONFIG_CONTENT` 与 `--standalone` 隔离启动模型，避免污染全局配置文件；若上游 OpenCode CLI 改动该环境变量语义，只需在 `build_opencode_tui_launch_overrides` 集中调整。
- 进程内 120s 缓存与 4s 超时保证频繁切换 Profile 时不致重复拉起慢速 CLI；用户需要实时拉取新安装模型时可通过 UI 刷新按钮穿透缓存。

## 代码事实来源

- `src-tauri/src/agent/{opencode_config.rs,grok_model_catalog.rs,provider_descriptor.rs,provider_descriptor_command.rs,provider_descriptor_opencode.rs,provider_descriptor_grok.rs}`
- `src-tauri/src/agent/opencode_streaming/{session.rs,models.rs}`、`src-tauri/src/agent/grok_streaming/session.rs`
- `src-tauri/src/features/agent_session/{tui_hook_env.rs,startup_model.rs,commands.rs}`
- `src-tauri/src/types/{agent_session.rs,agent_session_stream.rs}`
- `src/shared/agent-models/agent-model-combobox.tsx`、`src/features/agents/{agent-session-commands.ts,agent-stream-types.ts}`
- `CONTEXT.md`、`docs/architecture-design/tauri-contract.md`

## 替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 坚持不调用 `opencode models` / `grok models` | OpenCode 多 provider 模型列表完全依赖 CLI/缓存聚合，不探测则几乎无可选模型 |
| 启动 OpenCode TUI 前改写 `~/.config/opencode/opencode.json` | 违反 [ADR-0036](./0036-agent-model-list-from-local-config.md)「启动期选择不写回全局配置」原则，且多会话并发会互相覆盖 |
| 在 OpenCode / Grok 启动时直接给 TUI 塞 `-m`（含 OpenCode） | 本机实测 `opencode` 顶层 TUI 不识别 `-m` 参数会导致进程报错退出 |
