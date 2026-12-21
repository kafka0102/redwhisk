# 0076. 模型展示标签优先 displayName，执行与记忆仍传递实际模型 ID

## 状态

采纳（已执行）。

## 背景

[ADR-0042](./0042-model-option-label-shows-raw-model-id.md) 曾决定模型下拉与运行参数直接展示 `wireModel` 或 `modelId` 原文而不使用 `display_name`。在实际使用中，Antigravity（如 `gemini-pro-orchestrator-neon` 对应 `Orchestrator (Neon)`）、Claude（如 `sonnet` 对应 `Sonnet`）、Codex（如 `gpt-5.5` 对应 `GPT-5.5`）及 OpenCode 等 Agent 的模型目录均提供面向用户的可读显示名，继续在选择器按钮、下拉选项、步骤进度弹窗与右侧「运行参数」直接堆叠内部模型 ID 降低了可读性与一致性。

用户明确要求展示层优先显示模型显示名称，同时严格保持启动、切换模型、记忆偏好与会话续接传递实际模型 ID。

## 决定

1. **统一显示名优先级（取代 [ADR-0042](./0042-model-option-label-shows-raw-model-id.md)）**：全部前端模型展示入口统一按 `displayName?.trim() || wireModel?.trim() || modelId?.trim() || fallbackId?.trim() || ""` 取展示标签，经共享纯函数模块 `src/shared/agent-models/agent-model-label.ts` 的 `getAgentModelDisplayLabel` 输出。
2. **显示名与实际 ID 严格分离**：执行启动、会话内切换模型、最近启动偏好记忆及会话续接等调用参数仍严格传递实际 `modelId` / `startup_model`，绝不以显示名替换运行参数；`AgentModelCombobox`、`AgentModelPicker`、`ComposerControls`（含只读标签）与 `LaunchWorkflowPanel` 的触发器/选项仅在 `actualId` 非空且与展示名不同时通过 `getAgentModelIdTooltip` 附 `title` 悬停提示实际模型 ID。
3. **搜索与自定义模型去重口径**：模型搜索继续同时匹配 `displayName` / `wireModel` / `modelId`；`resolveCustomModelCandidate` 精确匹配检查同步包含 `displayName`，避免输入已有显示名时误出「自定义」行。
4. **独立会话启动进度弹窗与提交解耦**：`useSingleWindowDraft` 构造步骤进度弹窗上下文 `startContext.modelId` 时使用模型展示名（缺省回退 `selectedModelId`），调用 `buildStartStandaloneAgentSessionInput` 时入参字段为 `modelId`，提交给后端的输出字段 `baseInput.model` 仍严格传递实际 `selectedModelId`。
5. **会话运行参数快照与只读回退**：SQLite `agent_sessions` 记录 `startup_model_display_name` 快照，列表 DTO `AgentSessionListItem` 以可选字段 `startupModelDisplayName` 下发（对历史 `NULL` 行仅按 DB 非空快照 → 经 `src-tauri/src/agent/session_handle.rs::AgentSessionHandle` 的 `cached_models()` 纯内存读取活跃句柄缓存，未实现内存缓存的 `OpenCode` / `Codex` / `Claude` / `DeepSeek` 等句柄默认返回 `None` 以避免磁盘或子进程 I/O → 纯内存静态表 Antigravity/Claude/Codex → 省略字段顺序回退）；右侧「运行参数」与执行状态卡片统一经 `formatSessionStartupModel` / `getSessionStartupModelTooltip` 渲染显示名并在不同时附 `title={startupModel}`。
6. **不回写历史 ADR**：保留 [ADR-0042](./0042-model-option-label-shows-raw-model-id.md) 原文，仅在 [ADR 索引](./README.md) 标注已由本 ADR 取代。

## 后果

- 模型选择器按钮、下拉项、步骤进度弹窗与右侧「运行参数」口径完全统一，优先展示可读显示名且不丢失底层 ID 可排查性（悬停即可查看实际 ID）。
- 执行、模型切换、记忆偏好与会话续接参数语义与此前完全一致，零破坏性变更。
- 历史 `startup_model_display_name IS NULL` 会话零子进程探测即可通过静态表回退可读显示名，其余场景自然回退 `startupModel`。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 继续遵循 ADR-0042 仅展示 `wireModel` / `modelId` | 与可读显示名诉求相悖，长内部 ID（如 `gemini-pro-orchestrator-neon`）难以辨认 |
| 在选项文案中同时拼接「显示名 (modelId)」 | 窄选择器与右侧元信息列频繁截断，视觉噪声过高 |
| 将显示名直接写入 `startup_model` 或作为执行参数传递 | 破坏 CLI 参数、偏好记忆与会话续接的唯一标识契约 |
| 在 `list_agent_sessions` 热路径调用 `list_models()` 反查显示名 | 会为历史会话派生外部 CLI 子进程，严重拖慢列表查询 |

## 代码事实来源

- 共享标签工具：`src/shared/agent-models/agent-model-label.ts`（`getAgentModelDisplayLabel`、`getAgentModelIdTooltip`、`formatSessionStartupModel`、`getSessionStartupModelTooltip`）
- 模型选择器：`src/shared/agent-models/agent-model-combobox.tsx`（`AgentModelCombobox`）、`src/features/agents/composer/agent-model-picker-types.ts`（`getPickerModelLabel`、`resolveCustomModelCandidate`）、`src/features/agents/composer/agent-model-picker.tsx`（`AgentModelPicker`）、`src/features/agents/composer/composer-controls.tsx`（`ComposerControls`）、`src/features/issues/issue-run/launch-workflow-panel.tsx`（`LaunchWorkflowPanel`）
- 草稿启动弹窗与提交：`src/features/agents/single-window/use-single-window-draft.ts`（`useSingleWindowDraft`）
- 会话运行参数展示：`src/features/agents/agent-session-formatters.ts`（`buildRuntimeParameterItems`）、`src/features/agents/session-side-panel/session-issue-panel.tsx`（`SessionIssuePanel`）、`src/features/issues/issue-detail/issue-readonly-session-panel.tsx`（`IssueReadonlySessionPanel`）
- 被取代决策：[0042](./0042-model-option-label-shows-raw-model-id.md)
- 相关决策：[0036](./0036-agent-model-list-from-local-config.md)、[0038](./0038-session-startup-model-snapshot.md)、[0065](./0065-opencode-grok-cli-model-discovery-and-switching.md)
- 领域语言与契约：`CONTEXT.md`（「模型目录」「运行参数模型」）、`docs/architecture-design/tauri-contract.md`
