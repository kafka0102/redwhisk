# 0079. 全局共享持久化模型目录缓存（SWR）与静默失败

## 状态

采纳（已执行）。

## 背景

随着 OpenCode、Grok 与 Antigravity 支持 CLI 模型探测（见 [ADR-0065](./0065-opencode-grok-cli-model-discovery-and-switching.md)），Antigravity 的 `agy models` 在冷启动或进程内缓存过期时耗时较长且易因本机网络/鉴权状态波动失败。此前各前端入口的模型缓存相互隔离（仅组件内存 state/ref 或打开即清空列表），且遵循 [ADR-0036](./0036-agent-model-list-from-local-config.md) 第 9 条的早期显示口径，导致两类体验问题：

1. 重开执行 Issue 弹窗、切换单窗口新建 Session 草稿页或重启应用后，用户需重新等待加载占位，或已有列表被加载态/错误态替换；
2. 自动加载或后台刷新失败时直接报错并隐藏下拉框，干扰启动决策；而后端 Antigravity 内存缓存过期后若探测失败会退回内置静态目录，易抹平历史真实探测到的新模型。

因此需要在前端建立跨弹窗、跨页面、跨重启的共享持久化 SWR 模型目录缓存，并在后端配合过期保旧与冷启动回退标记。

## 决定

1. **共享持久化 SWR Store**：在 `src/shared/agent-models/agent-profile-models-cache-store.ts` 建立纯 TypeScript 持久化缓存，键为 `String(agentProfileId)`，存储于 `localStorage`（键名 `redwhisk.agentProfileModelsCache.v1`），上限 100 条并按 `updatedAt` 淘汰最旧条目；读写采用懒水合与严格 schema 校验，`window === undefined`、`localStorage` 不可用/抛错、JSON 损坏或结构非法时静默降级至纯内存缓存。测试环境在 `src/test/setup.ts` 的后置清理钩子中调用 `clearAgentProfileModelsCache()` 防止跨用例污染。
2. **统一覆盖全部 4 类入口**：
   - 共享 Hook `useAgentProfileModelsCache`（服务 Studio Teams 与 Workflows）；
   - Issue Run 直接模式（`useRunAgentModel` + `RunModelSelect`）与工作流高级配置模式（`useLaunchProfileModelsCache`）；
   - 单窗口新建 Session 草稿页（`useSingleWindowDraftModels`）；
   - Studio Agent 详情（`useStudioAgentModels` + `StudioAgentModelsCard`）。
3. **SWR 刷新与加载态策略**：命中持久化缓存时 0ms 直接渲染可交互模型列表（不再替换为禁用加载占位），同时在后台发起常规异步刷新（`forceRefresh: false`，沿用后端缓存 TTL：OpenCode/Grok 120s、Antigravity 300s）；仅冷启动无缓存加载中保留既有加载占位（例如 `RunModelSelect` 仅在 `isLoading && models.length === 0` 时渲染 loading 占位，`StudioAgentModelsCard` 无缓存加载中保留 `modelsLoading`）。手动刷新（`forceRefresh: true`）期间保留旧列表显示，仅按钮呈现刷新中状态。
4. **失败分级策略（演进 [ADR-0036](./0036-agent-model-list-from-local-config.md) 第 9 条）**：
   - **自动加载与后台刷新失败一律静默不报错**：有缓存时保留旧列表；无缓存时隐藏下拉或显示 `modelsEmpty` 空态（非 `role="alert"`），均不阻断启动；各入口须防失败后无限重试（工作流模式允许收起再展开重试，单窗口草稿页按项目会话记录已尝试集合，切换项目时重置）。
   - **仅手动刷新失败显错**：保留旧列表不隐藏选择器/徽章，在下拉下方或卡片内（`role="alert"`）展示错误文案。
5. **选择态保护与自定义模型兼容**：后台刷新返回新列表时，若用户期间已手动改选且该模型仍在新列表中，保留用户选择与 touched 标志；若已被移除，回落默认选择并重置 touched 标志。单窗口新建 Session 草稿页中不在目录内的自定义模型输入保持不被默认选择覆盖。
6. **后端过期保旧与 `isFallback` 反覆盖**：
   - `src-tauri/src/agent/provider_descriptor.rs` 新增 `ModelCatalogFetch` 与默认 trait 方法 `list_models_catalog_with_refresh`（默认 `is_fallback: false` 委托 `list_models_with_refresh`），`src-tauri/src/agent/provider_descriptor_antigravity.rs` 覆写该方法委托 `antigravity_model_catalog::list_antigravity_models_with_status`。
   - `src-tauri/src/agent/antigravity_model_catalog.rs` 在正缓存过期、负缓存命中（30s）或 `agy models` 返回错误/空输出时，优先保留内存历史真实探测结果并重套最新 `settings.json` 默认标定（`is_fallback: false`）；仅冷启动无历史成功探测时才回退 `antigravity_config::resolve_models` 并标记 `is_fallback: true`。
   - `ListAgentModelsResult`（Rust `is_fallback: Option<bool>` 配合 `skip_serializing_if = "Option::is_none"`，TS `isFallback?: boolean`）仅在 `is_fallback == true` 时输出字段，活跃句柄非空目录与非回退结果省略该字段。
   - 前端 `writeCachedProfileModels` 收到 `isFallback: true` 时执行反覆盖：已有非空缓存则不覆写并返回旧缓存；无非空缓存时仅返回本次回退结果供当次展示，不写入 `localStorage` 或永久内存缓存。
7. **不回写历史 ADR 正文**：保留 [ADR-0036](./0036-agent-model-list-from-local-config.md) 原决策正文，仅在其顶部「状态补充」追加局部演进说明与链接，并在 [ADR 索引](./README.md) 登记本 ADR。

## 后果

- 弹窗重开、页面切换与应用重启后均能 0ms 呈现上次真实模型列表，消除冷启动/过期探测导致的等待阻塞与无意义报错弹窗。
- Antigravity 探测瞬时抖动不再抹平历史真实模型目录，冷启动回退亦不会污染持久化缓存。
- 各入口严格区分自动静默与手动显错，降低无感网络/CLI 失败对启动主流程的干扰。
- `localStorage` 持久化引入受控的 schema 校验与 100 条淘汰上限；若用户确实想强制绕过后端 TTL 与失败缓存，仍可通过手动刷新触发 `forceRefresh: true`。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 仅在后端持久化模型缓存，前端保持组件内存状态 | 应用重启或前端首帧仍需经 Tauri IPC 异步等待，无法实现同步 0ms 秒显 |
| 每次打开选择器都发起 `forceRefresh: true` 穿透刷新 | 重复拉起外部 CLI 子进程，放大慢探测与限流风险，浪费后端 120s/300s TTL 缓存 |
| 自动刷新与手动刷新失败均展示错误文案并隐藏下拉 | 瞬时探测波动会反复打断启动流程并遮挡仍可用的旧模型列表 |
| 所有刷新失败均完全静默（含手动刷新） | 用户主动点击刷新后若无失败反馈，无法得知当前列表未更新及失败原因 |
| 允许冷启动静态回退写入持久化缓存 | 一旦冷启动探测失败，后续即使有历史真实缓存也可能被缩水静态目录覆盖或永久滞留 |

## 代码事实来源

- 共享缓存 Store 与 Hook：`src/shared/agent-models/agent-profile-models-cache-store.ts`（`readCachedProfileModels`、`writeCachedProfileModels`、`clearAgentProfileModelsCache`、`resetAgentProfileModelsMemoryCacheForTests`）、`src/shared/agent-models/use-agent-profile-models-cache.ts`（`useAgentProfileModelsCache`）、`src/test/setup.ts`
- Issue Run 入口：`src/features/issues/issue-run/use-run-agent-model.ts`（`useRunAgentModel`）、`src/features/issues/issue-run/run-model-select.tsx`（`RunModelSelect`）、`src/features/issues/issue-run/use-launch-profile-models-cache.ts`（`useLaunchProfileModelsCache`）
- 单窗口草稿与 Studio 入口：`src/features/agents/single-window/use-single-window-draft-models.ts`（`useSingleWindowDraftModels`）、`src/features/studio/agents/use-studio-agent-models.ts`（`useStudioAgentModels`）、`src/features/studio/agents/studio-agent-models-card.tsx`（`StudioAgentModelsCard`）
- 跨边界 DTO 与契约：`src/shared/commands/standalone-agent-session-commands.ts`（`ListAgentModelsResult`、`listAgentProfileModels`）、`src-tauri/src/types/agent_session.rs`（`ListAgentModelsResult`）、`src/shared/commands/__parity__/rust-dto-signatures.json`、`docs/architecture-design/tauri-contract.md`、`docs/architecture-design/agent-provider-protocol.md`
- 后端探测与回退保护：`src-tauri/src/agent/provider_descriptor.rs`（`ModelCatalogFetch`）、`src-tauri/src/agent/provider_descriptor_antigravity.rs`、`src-tauri/src/agent/antigravity_model_catalog.rs`（`list_antigravity_models_with_status`）、`src-tauri/src/agent/antigravity_model_catalog_parser.rs`、`src-tauri/src/agent/antigravity_config.rs`（`resolve_models`）、`src-tauri/src/features/agent_session/startup_model.rs`
- 演进与相关决策：[ADR-0036](./0036-agent-model-list-from-local-config.md)、[ADR-0065](./0065-opencode-grok-cli-model-discovery-and-switching.md)、[ADR-0076](./0076-model-label-prefers-display-name.md)
- 领域术语：`CONTEXT.md`（「模型目录」「内置模型回退列表」）
