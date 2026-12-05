# T3 Code 深度能力调研与 RedWhisk 对比分析

> 调研日期：2026-12-05。
> 一手源码来源：
> - T3 Code 本地仓库：`/Users/yujianjia/workspace/open/coding/t3code`（文中简记为 `t3code/...`，全部结论均已逐行核对源码）。
> - RedWhisk 当前仓库：本工作区源码（以相对路径链接指向真实文件）。
> 关联改版方案与交互原型：[单窗口工作台改版方案设计](../superpowers/specs/2026-12-05-single-window-workbench-redesign-proposals.md)、[多方案交互原型（HTML）](../superpowers/specs/2026-12-05-single-window-workbench.prototype.html)。

---

## 结论摘要

1. **单窗口多项目架构**：T3 Code 采用 **Electron 44 单主窗口 + 内嵌独立 Node Server 子进程** 架构，前端领域按 **Environment（机器/Server）→ Project → Thread → Session/Run** 四层组织。新建线程先在前端零延迟生成本地 Draft，首条消息发送后晋升为 Server Thread 且通过固定挂载的 `ChatView` 避免界面闪烁；侧边栏支持 `All` / 单选 / `Shift+Click` 多选项目过滤，并提供扁平时间流与项目文件夹双视图。
2. **运行中切换 Agent（如 Codex ↔ Claude）的真相**：**确实可以做到**，但并非神奇地让两个厂商共享同一个原生会话，而是依赖**三层解耦模型（`AppThread` 1:N `ProviderThread` M:N `ProviderSession`）** + **确定性预算裁剪交接（Context Handoff）**：
   - **对应哪个底层 Session**：一个 T3 Thread 在底层可以先后绑定**多个**不同 Provider 的原生 Session（每个 `ProviderThread` 记录各自的 `nativeThreadRef`）。例如 `Codex → Claude → Codex` 会在同 Thread 下存在两条 `ProviderThread`：首次切到 Claude 时新建 Claude 原生会话；再切回 Codex 时**能精准找回并 resume 原 Codex 会话**，只需把中间 Claude 跑过的增量轮次同步回去。
   - **运行中途真的能切吗**：取决于当前运行中 Provider 是否声明 `supportsSteeringByInterruptRestart`。**Codex / Cursor / OpenCode 为 `true`**，发消息并携带新 Provider 会直接将当前 attempt 标为 `superseded`、中断旧轮次、立刻由新 Provider 接管（`interrupt_restart`）；**Claude / Pi / Muse / ACP Registry 为 `false`**，自动降级为 `queue_after_active`，等当前 turn 结束后的间隙再切走。
   - **上下文如何交接**：**不是调 LLM 做总结**，而是按默认 `16,000` tokens / `64 KiB` 硬上限从 SQLite 投影中确定性筛选历史对话与工具活动（保底首/尾用户消息、最后助手消息、关键活动），并附带最多 20 个被省略条目的 ID，指示新 Agent 需要细节时调用内置 MCP 工具 `t3_thread_read` 按需懒加载。投递方式上，Codex 优先调用原生 RPC `thread/inject_items` 注入历史；Claude 及其他 Provider 走 inline 拼接进下一条用户消息。
3. **Session 存储与归档体积控制（并直击 RedWhisk 当前膨胀根因）**：
   - T3 Code **自建完整事实源**（`statev2.sqlite` 事件溯源 + 关系投影 + 磁盘附件目录 + Git Refs 存 Checkpoint，不依赖读底层 Agent 原生日志）。
   - T3 Code **归档（Archive）只停活进程，不删历史数据**；但内置了**五层体积治理**：① 落库截尾（命令输出 ≤ 64 KiB、工具摘要 ≤ 16 KiB）；② 每 6 小时自动裁剪超过 **1 天** 的历史 `orchestration_events`（保留投影与流头）；③ 每分钟执行 `PRAGMA incremental_vacuum` 回收空闲页，WAL 封顶 128 MiB；④ 删除线程时按批清洗 11 张内容表、磁盘附件与 Git Checkpoint Refs；⑤ `t3 doctor` 离线全量 `VACUUM` + FTS 重建。
   - **反观 RedWhisk 现状的隐蔽根因**：RedWhisk 归档时虽然生成了精简的 `session-logs/archive/*.log`，但 `build_issue_session_archive` 同时执行 `copy_runtime_log_for_replay` **把整份原始运行日志（无上限 JSONL 或最高 32 MiB TUI 日志）完整复制到了 `session-logs/replay/`**，导致净释放空间为 0；且生产 UI 已废弃 `runtimeReplay` 只读回放，而 `delete_issue`、`rollback_issue_archive`、`delete_standalone_session`、`delete_project` **全部漏删了 `replay/` 与 `agent-attachments/`**。这是 RedWhisk 磁盘越用越大的最直接原因。
4. **Session 渲染体验为何更优**：T3 Code 采用 `LegendList` 双层虚拟化 + **Selection Pinning**（选区覆盖的行强制 `alwaysRender` 防止虚拟回收丢选区）+ `@pierre/words` WASM Markdown + 流式块级 LRU 缓存 + **Islands 静态化**（纯排版直出 HTML，仅交互元素挂 React 组件）+ Shiki 增量行高亮 + 三层渲染隔离（流式正文 delta 不触发整条 Timeline 重排）+ 三层折叠（单工具 / 工作组 / 历史 Turn 与被 Steer 覆盖的 Attempt）+ 右侧 Turn 级 Minimap。
5. **Sub-agent 点击右侧看实时执行**：T3 Code 并非从父流过滤嵌套事件，而是**服务端把每个 Sub-agent 实时物化为独立子 Thread（`childThreadId`）**——Claude SDK 的 `parent_tool_use_id` 帧和 Codex App Server 的子线程事件均被实时路由写入子线程的 EventStore。点击父消息流中的 Sub-agent 卡片后，右侧面板直接挂载一个嵌入式完整 `<ChatView>` 订阅该子线程流（`app_owned` 子代理还带 Composer 可直接插话，`provider_native` 底部挂只读状态条）。
6. **原型与截图在 Session 消息流中内联渲染**：
   - **原型渲染**：内置两套原生沙箱 iframe 机制——① 自研 MCP 工具 `html_preview`（Headless Chrome 渲染并截屏返回 PNG + 高度 + 控制台日志供 Agent 视觉自检）+ `html_render`（9 个响应式宽度预测量高度，通过签名路由 `/api/assets/<token>` 渲染在**严禁 `allow-same-origin`** 的 `<iframe sandbox="allow-scripts allow-forms">` 中，并用 `ResizeObserver` 动态撑高消除双滚动条）；② `McpAppFrame` 双向宿主桥接外部 MCP UI 应用；另含 Mermaid SVG 与 Artifact Template 卡片。
   - **截图/图片渲染**：统一走签名 HTTP 资产路由并同步返回 `imageDimensions`（加载前锁定占位宽高防虚拟滚动抖动），打通 5 条通道（用户上传、OS 窗口 SnapShot、内置浏览器标注截图、Agent Markdown 本地/私仓图片 + `workspaceMutationId` 覆写自动刷新、以及**工具读图 `ViewedImagesTimelineRow`**——哪怕工具组折叠也直接露出缩略图）。
7. **Agent 编排能力**：T3 Code **具备极强的双层编排**：① 应用层 `orchestration-v2` 事件溯源 + SQLite 事务 Outbox + Steer/Queue 调度；② AI 多 Agent 协作编排——包含**跨 Provider / 独立 Worktree / 跨机器的 `delegate_task` 动态子代理委派**（含提问自动唤醒父 Agent、权限审批冒泡父 UI）、基于 `effect/workflow` + `effect/cluster` 的**代码级持久化 Durable Workflow 引擎**（`step`/`agent`/`ask`/`invoke`/`within` 并发池 + 定时/Webhook/Issue/PR 触发 + 人工 Inbox），以及无代码 Scheduled Tasks。它**没有**拖拽式节点连线 DAG 画布，也**没有**本地自托管 Issue 看板数据库。

---

## 一、T3 Code 架构全景与单窗口多项目模型

### 1.1 技术栈与工程结构

- **工程与运行基座**：`pnpm` Monorepo，全栈重度采用 **Effect**（`effect` / `@effect/platform-node` / `@effect/atom-react` / `effect/workflow` / `effect/cluster`）统一 DI、状态流、RPC 与持久化（`t3code/package.json:2-78`、`t3code/docs/internals/01_architecture.md:10-18`）。
- **桌面壳实现**：并非 Tauri，而是 **Electron 44 单主窗口 + 内嵌独立 Server 子进程池**（`t3code/apps/desktop/src/main.ts:133-259`、`DesktopBackendPool.ts:98-111`）。渲染进程经自定义协议 `t3code://app/` 加载 React/Vite SPA，与本地/远端 Server 均走统一的认证 WebSocket/HTTP RPC，因此 Web（`apps/web`）、Desktop（`apps/desktop`）与 Mobile（`apps/mobile` Expo）共享同一套前端运行时包 `packages/client-runtime`。
- **核心子包分层**：
  - `packages/provider-*`（10 包）+ `effect-acp` + `effect-codex-app-server`：Provider 驱动层。
  - `packages/source-control-*`（11 包）：支持 GitHub、GitLab、Bitbucket、Azure DevOps、Forgejo、GitCafe、Cursor Origin、TanStack Source 共 8 个 Git 宿主。
  - `packages/issue-tracker-linear` / `issue-tracker-jira`：外部 Issue Tracker 聚合。
  - `native/`：把易阻塞/易崩溃的原生能力拆为独立子进程或 WASM（`libghostty-vt` WASM 终端、`apple-speech` Swift 听写、`resource-monitor` Rust 进程监控、Wayland 截图等）。

### 1.2 单窗口多项目组织方式

- **四层领域模型**（`t3code/docs/internals/00_glossary.md:8-42`）：
  `Environment（机器/Server）` → `Project（目录/仓库）` → `Thread（持久化对话与工作历史）` → `Session / Run（可启停切换的 Provider 运行实例与轮次）`。
- **单例窗口与无闪烁保活路由**：
  - Electron `DesktopWindow` 维护单例主窗口（`t3code/apps/desktop/src/window/DesktopWindow.ts:132-157`）。
  - 前端路由 `_chat.tsx`（`t3code/apps/web/src/routes/_chat.tsx:12-31`）与 `ThreadRouteView.tsx:52-64, 176-250` 始终复挂载同一个无 `key` 的 `<ChatView>`：从 `/draft/$draftId` 晋升到 `/$environmentId/$threadId`，或打开叠加模态层 Settings / Usage 时，主画布均不卸载，不丢光标与滚动位置。
- **侧边栏项目切换与线程分组**：
  - 顶部 `SidebarThreadHeader` 内嵌搜索式多选 `Combobox`（`t3code/apps/web/src/components/Sidebar.tsx:1204-1247, 3225-3320`），支持 `All`、单选项目、`Shift+Click` 多选项目与 `Add project` 入口。
  - 跨机器同仓库项目可经 `buildSidebarProjectSnapshots`（`t3code/apps/web/src/sidebarProjectGrouping.ts:19-55`）合并为逻辑项目组。
  - 线程列表按 `Pinned / Active / Snoozed / Settled` 分区（`Sidebar.logic.ts:207-225`）；支持开启 `boringSidebarEnabled` 将 `Active` 按项目文件夹折叠，并在项目头右侧提供悬浮 `+` 新建按钮（`SidebarProjectFolderHeader.tsx:42-154`）。
  - 侧边栏底部固定放全局低频入口：`Settings`、`Pull requests`、`Issues`、`Usage`（`SidebarChrome.tsx:229-332`）。
- **零延迟新建流程（Draft → Server Promotion）**：
  - 点击新建后，`createNewThreadHandler`（`t3code/apps/web/src/hooks/useHandleNewThread.ts:100-250`）读取项目默认配置、上次模型/交互模式与 `t3.json`，先在前端 `useComposerDraftStore` 创建本地 Draft 并立即导航至 `/draft/$draftId`，零后端往返延迟；发送首条消息时才落盘为正式 Server Thread 并通过 `handoffKey` 无缝接管视图。

---

## 二、运行中切换 Agent（Codex ↔ Claude）与底层 Session 映射真相

### 2.1 三层解耦映射：一个 Thread 对应几个底层 Session？

T3 Code **彻底打破了「1 个 UI Session = 1 个底层 CLI Session」的 1:1 绑定**，在 SQLite（`t3code/apps/server/src/persistence/Migrations/055_OrchestrationV2.ts:55-175`）中拆为三层：

```mermaid
flowchart LR
    AT["AppThread（UI 对话线程）"] -->|"1 : N（切 Provider / clear / subagent 建新行）"| PT["ProviderThread（含 nativeThreadRef）"]
    PT -->|"M : N（经 bindings 表关联）"| PS["ProviderSession（底层进程 / 长连接）"]
    AT -->|"1 : N"| RUN["Run → RunAttempt → ProviderTurn"]
    RUN -.->|"指向本次执行的"| PT
```

1. **`AppThread`（`orchestration_v2_projection_threads`）**：用户看到的对话线程，持有当前 `providerInstanceId`、`modelSelection`、`runtimeMode`、`interactionMode` 与 `activeProviderThreadId`。
2. **`ProviderThread`（`orchestration_v2_projection_provider_threads`）**：与 `AppThread` 是 **`N:1`**。每当切换到新的 Provider 实例、执行 `/clear` 或产生原生 subagent，都会在同 `AppThread` 下新增一条 `ProviderThread`，保存该厂商真实的 **`nativeThreadRef`**（原生 thread/session ID）及该 Provider 覆盖的 `firstRunOrdinal` ~ `lastRunOrdinal`。
3. **`ProviderSession`（`orchestration_v2_projection_provider_sessions` + `bindings`）**：代表底层运行进程/连接。Codex 与 OpenCode v2 声明 `supportsMultipleProviderThreadsPerSession = true`，多个 `AppThread` **共享同一个长驻 App Server 进程**；Claude、Cursor、ACP、Pi、Muse 为 `false`，按 `(providerInstanceId, threadId)` 独占会话进程（`Orchestrator.ts:1864-1882`）。

**因此，当你在同一线程里先用 Codex、切 Claude、再切回 Codex 时**：
- 底层分别存在一条 Codex 的 `ProviderThread`（持原 Codex `nativeThreadRef`）和一条 Claude 的 `ProviderThread`（持新 Claude `nativeThreadRef`）；
- 切回 Codex 时，`rootProviderThreadsForProvider` 按 `lastRunOrdinal` 倒序精准找回旧的 Codex `ProviderThread` 并 **resume 原生 Codex 会话**（`Orchestrator.ts:1675-1696, 9479-9482`）；若原生会话已被外部清理导致 resume 失败，`prepareRecoveryHandoff` 自动新建原生线程并用全量历史回放兜底（`ProviderTurnStartService.ts:1662-1708`）。

### 2.2 运行中途真的可以切换吗？两条路径的精确规则

| 触发方式 | 切换类型 | 运行中（Active Run）行为 | 源码依据 |
| :--- | :--- | :--- | :--- |
| **仅在下拉框选新选项**（尚未发消息） | 同 Provider 换 Model | 立即下发 `thread.model-selection.set`；支持热更新的 session 直接派发 `provider-session.apply-model-selection` | `useApplyThreadModelPick.ts:31-37`、`Orchestrator.ts:6032-6070` |
| **仅在下拉框选新选项**（尚未发消息） | **跨 Provider（如 Codex → Claude）** | **前端刻意不立即下发切换命令**（防止拆掉当前挂着待答问题的 live session），只暂存 composer draft，等发消息时一起提交；直接调后端切换命令会在活跃态返回 `OrchestratorProviderSelectionBusyError` | `useComposerSelection.ts:234-240`、`Orchestrator.ts:5087-5119` |
| **运行中发送消息并携带新 Provider**（`message.dispatch`） | 当前 Provider **支持** `interrupt_restart`（Codex / Cursor / OpenCode / ACP） | **真正运行中途打断接管**：将当前 `RunAttempt` 标为 `superseded`、当前执行节点标为 `interrupted`，生成 `full_thread_summary` handoff，发射 `thread.provider-switched`，派发 `provider-turn.restart` 立即由新 Provider 接手 | `CommandPolicy.ts:181-188, 320-341`、`Orchestrator.ts:7076-7624` |
| **运行中发送消息并携带新 Provider**（`message.dispatch`） | 当前 Provider **不支持** `interrupt_restart`（**Claude** / Pi / Muse / ACP Registry） | 自动将 `steer_active` 降级为 `queue_after_active`：**不强杀当前 turn，等本轮结束后在轮次间隙切换到新 Provider 并执行** | `ClaudeAdapterV2.ts:701`、`Orchestrator.ts:8209-8232` |
| **运行中发送消息并携带同 Provider 新 Model** | `apply_on_next_turn` | 不重启 turn（避免误杀原生 subagent），走 `provider-turn.steer` 携带新 `modelSelection` | `Orchestrator.ts:7073-7149` |

### 2.3 上下文交接（Context Handoff）实现细节

1. **两种生成策略**（`ProviderSessionTransitionPolicy.ts:46-51`、`Orchestrator.ts:3020-3169`）：
   - **首次切到某 Provider**：`full_thread_summary`——提取自最近一次 `/clear` 边界（`contextBoundary`）以来的全部可见历史。
   - **切回曾用过的 Provider**：`delta_since_target_last_seen`——比对 `lastDeliveredRunForProviderThread`，**仅截取中间由其他 Provider 跑过的增量轮次**。
2. **不是调 LLM 总结，而是确定性预算裁剪回放**（`t3code/packages/provider-core/src/server/handoffBudget.ts:15-20, 89-323`）：
   - 预算上限：默认 `16,000` tokens（可用 `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` 调），硬字节上限 `64,000` 字节；投递前再按目标模型上下文窗口、已有原生占用、当前消息/附件估算动态收紧。
   - 优先级保底（`selectHistory`）：最后一条用户消息 → 最后一条助手消息 → 第一条用户消息 → 最后一条非对话活动 → 倒序填充对话项 → 倒序填充工具活动（单条命令输出截尾保留最后 2,000 字符）。
   - **MCP 懒加载兜底**：头部附上最多 20 个被省略项的 `omittedItemIds`，并注入指令告知目标 Agent 仅在需要细节时调用 `t3_thread_read({ threadId, view: "activity", itemId, maxCharsPerItem: 4000 })`。
3. **两种底层投递方式**（`ContextHandoffDelivery.ts:18-163`、`ProviderTurnStartService.ts:2517-2625`）：
   - **原生历史注入（仅 Codex 支持）**：`CodexAdapterV2.ts:9029-9054` 调用 Codex App Server 的 `thread/inject_items` RPC 直接写入原生对话历史；旧版返回 `-32601` 时自动降级为 inline。
   - **Inline Prompt 拼接（Claude 等其余全部 Provider）**：按 `${context}\n\nUser message:\n${userText}` 拼接进下一条用户消息，并对历史文本中的 `/command` 插入 U+2060 零宽字符防误触发。

### 2.4 T3 Code 内置 10 个 Provider 能力矩阵

来源：`t3code/apps/server/src/provider/builtInDrivers.ts:31-42` 及各适配器源码。

| Provider | 适配协议 / SDK | 单进程多 Thread | Active Steer | 运行中 Interrupt-Restart 切换 | 原生 `injectHistory` |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Codex** | `effect-codex-app-server` 持久 JSON-RPC | 是 | 是 | 是 | **是** |
| **Claude** | `@anthropic-ai/claude-agent-sdk` | 否 | 是 | **否**（等本轮结束） | 否 |
| **Cursor** | `@cursor/sdk` | 否 | 是 | 是 | 否 |
| **OpenCode** | `@opencode-ai/sdk/v2` / `@opencode/client/effect` | v2 是 | 是 | 是 | 否 |
| **Antigravity** | 通用 ACP（`makeAcpAdapterV2`） | 否 | 协商 | 是 | 否 |
| **Fx / Kiro** | 通用 ACP（`makeAcpAdapterV2`） | 否 | 协商 / 是 | 是 | 否 |
| **ACP Registry** | 通用 ACP（如 Copilot CLI） | 否 | 协商 | 否 | 否 |
| **Pi / Muse** | 自研 stdio JSON-RPC / `@muse-code/sdk` | 否 | 是 | 否 | 否 |

---

## 三、Session 数据存储、归档策略与体积控制对比

### 3.1 T3 Code 怎么存？会不会无限变大？

- **独立自建事实源**：T3 Code **自己存了一份完整数据**，日常展示、搜索、handoff、fork 全部读自身 `<stateDir>/statev2.sqlite`（仅 Claude 原生 fork、用量聚合、会话导入三个边缘路径会读外部原生文件）。
- **分层存储设计避免单库爆炸**：
  - **SQLite（`statev2.sqlite`）**：存事件流（`orchestration_events`）、关系投影（`threads`/`runs`/`messages`/`turn_items`/`subagents`/`handoffs`）与 FTS 搜索索引。**写入端硬截尾**：实时命令流绕过事件表，落库截尾至 `64 KiB`（`TERMINAL_OUTPUT_TAIL_CHARS`，`CommandOutputHub.ts:29-89`）；工具解析结果截尾至 `16 KiB`（`toolOutput.ts:24-25`）。
  - **Git Refs 存 Diff / Checkpoint**：SQLite 不存大段 diff，快照存于目标仓库隐藏引用 `refs/t3/checkpoints/...`，查看 Diff 时实时调 `git diff`（`CheckpointStore.ts:41-116`）。
  - **磁盘独立目录**：附件落 `<stateDir>/attachments/`，日志落 `<stateDir>/logs/`，浏览器产物落 `<stateDir>/browser-artifacts/`。
- **归档 vs 删除 vs 五层体积治理**：
  - **Archive（归档）**：**只停活、不删历史**（释放 Provider 进程、撤销 MCP 凭据、清理终端；消息、附件、Checkpoint 全部保留以便随时 unarchive；`Orchestrator.ts:6098-6268`）。
  - **Delete（删除）**：派发 5 类清理 effect，按 50 行分批清除 **11 张内容表**、磁盘附件、终端历史与 Git Checkpoint Refs（先用递归 CTE 避开被存活 fork 引用的祖先），仅保留极轻量的墓碑与用量统计行（`ProjectionMaintenance.ts:300-535`、`storageCleanup.ts:2118-2229`）。
  - **后台持续瘦身**：① 每 6 小时以 ≤10% CPU 占空比裁剪超过 **1 天** 的历史 `orchestration_events`（`DatabaseStorage.ts:144-189`、`ProjectionMaintenance.ts:55`）；② 开启 `PRAGMA auto_vacuum = INCREMENTAL` 并**每分钟回收至多 1024 空闲页**（`DatabaseStorage.ts:120-138`）；③ WAL 封顶 `128 MiB`（`Sqlite.ts:89`）；④ `StorageCleanup` 按配置天数清理旧日志、浏览器产物和已结束 worktree；⑤ `t3 doctor` / 设置页提供离线 `VACUUM` + FTS 重建（`DatabaseMaintenance.ts:114-278`）。
- **残余增长面**：长期仅 Archive 不 Delete 的线程，其投影消息、磁盘附件和 Git refs 仍会累积；删除线程后的少量墓碑/计量行与 `orchestration_command_receipts` 会线性慢增；底层 Agent 自身目录（`~/.claude`、`~/.codex`）不由 T3 清理。

### 3.2 RedWhisk 现状诊断：为什么归档后磁盘仍会非常大？

通过源码核实，RedWhisk 的 Session 正文不入 SQLite，而是写盘在 `~/.redwhisk/session-logs/`，但当前存在**三个叠加的体积膨胀漏斗**：

| 环节 | RedWhisk 当前源码行为 | 后果 | 源码依据 |
| :--- | :--- | :--- | :--- |
| **1. 归档时全量拷贝至 `replay/`（最大元凶）** | `build_issue_session_archive` 在写出精简 `archive/*.log` 的同时，无论 JSON 还是 TUI 都调用 `copy_runtime_log_for_replay`，把**整份原始运行日志**（无上限 JSONL 或最高 32 MiB TUI 日志）完整拷贝到 `session-logs/replay/`，随后再删 `runtime/` | **归档净释放空间为 0，反而多了一份 `archive/`！** 更关键的是生产 UI 完成态统一走 `AgentTuiArchiveMarkdownView`，`runtimeReplay` 基本已是死代码 | [`log_path.rs`](../../src-tauri/src/features/agent_session/log_path.rs)、[`service.rs`](../../src-tauri/src/features/issue/service.rs)、[`session-workspace-pane.tsx`](../../src/features/agents/session-pane/session-workspace-pane.tsx) |
| **2. 四处删除路径全漏删 `replay/` 与附件** | `delete_issue` 只删 `archive/` 不删 `replay/` 与 `agent-attachments/`；`rollback_issue_archive` 不删 `replay/`；`delete_standalone_session_with_runtime` 不删 `agent-attachments/`；`delete_project` 只删 SQLite 不删任何磁盘目录 | 删除 Issue / Session / Project 后，磁盘留下永久孤儿大文件 | [`commands.rs`](../../src-tauri/src/features/issue/commands.rs)、[`archive.rs`](../../src-tauri/src/features/issue/archive.rs)、[`standalone_delete.rs`](../../src-tauri/src/features/agent_session/standalone_delete.rs)、[`project/service.rs`](../../src-tauri/src/features/project/service.rs) |
| **3. JSONL 运行日志无大小封顶且独立 Session 永不归档** | TUI 日志有 32 MiB 裁剪上限，但 JSON `.jsonl` 按 16 KiB 步长追加写入完整工具输出与 diff 且**无单文件截尾与总大小上限**；独立 Session（`issue_id IS NULL`）无归档流程 | 单个重度 JSON Session 可达数十至上百 MB 且永久滞留 `runtime/` | [`session_log_coalesce.rs`](../../src-tauri/src/agent/session_log_coalesce.rs)、[`pty_session_manager.rs`](../../src-tauri/src/agent/pty_session_manager.rs) |

**给 RedWhisk 的立即可落地瘦身建议**：
1. 停止归档时向 `session-logs/replay/` 复制全量原始日志（既然已完成会话已通过「打开原始会话」直接调原生 CLI resume，无需保留冗余 `replay/`），并增加一次性迁移清理历史 `replay/` 孤儿文件；
2. 补齐 `delete_issue` / `delete_standalone_session` / `delete_project` 对 `agent-attachments/{session_id}` 与对应日志目录的同步删除；
3. 借鉴 T3 Code 的写入端护栏：JSONL 落盘对单条 `shell` / `unknown` 工具输出设置 `64 KiB` 截尾上限，并为独立 Session 引入「已完成 / 归档」生命周期压缩为精简 archive。

---

## 四、Session 信息流自渲染架构对比

### 4.1 为什么 T3 Code 的渲染效果和流畅度显著更好？

| 维度 | T3 Code 实现（一手证据） | RedWhisk 当前实现（一手证据） | 体验差距与成因 |
| :--- | :--- | :--- | :--- |
| **虚拟滚动与长选区保护** | `@legendapp/list/react` 主列表虚拟化 + 折叠工具组内**双层嵌套虚拟化** + **Selection Pinning**（监听 `selectionchange` 将选区行加入 `alwaysRender`，`MessagesTimeline.tsx:1451-1651`） | 未做虚拟列表，靠「打开回放最近 50 次工具调用 + 热区外折叠项占位 + 指针夹持修复选区端点」（[`agent-message-stream.tsx`](../../src/features/agents/message-stream/agent-message-stream.tsx)） | 超长对话（上百轮常驻正文）下 RedWhisk DOM 节点持续累积；T3 Code 既虚拟化又天然保选区 |
| **流式重渲染隔离** | **三级隔离**：`ChatView` 静默订阅 Shell；`ThreadTimeline` 增量派生条目；流式正文由单行 `AssistantTimelineRow` 独立订阅 `useAssistantMessageText`，不重排整条 Timeline（`TimelineAssistantRows.tsx:28-36`） | `useAgentMessageStream` 驱动 reducer 更新整份 `state` 下传至 `AgentMessageStreamView`（[`agent-session-view.tsx`](../../src/features/agents/session-pane/agent-session-view.tsx)） | 高频 token 流式输出时 T3 Code 帧率更稳、滚动不抖 |
| **Markdown 与代码高亮** | **`@pierre/words` WASM Markdown** + `splitMarkdownBlocks` 块级 LRU（500K 字符，流式仅重解析末块）+ **Islands 静态化**（纯排版直出静态 HTML，仅链接/图片/代码块/表格挂 React）+ **Shiki 增量逐行高亮** + 原生 Mermaid/Alert/LaTeX（`ChatMarkdown.tsx:2113-2282`、`MarkdownCodeBlock.tsx:279-374`） | `react-markdown` + `highlight.js`，支持基础 GFM 与自定义链接（[`agent-markdown.tsx`](../../src/features/agents/message-stream/agent-markdown.tsx)） | T3 Code 语法高亮质量（Shiki TextMate）、流式不闪烁与排版丰富度（Alerts/Insight/Mermaid/代码一键在终端运行）全面领先 |
| **工具调用聚合与视觉层次** | **三层折叠**：① 单工具卡；② 同轮连续工具聚合成紧凑 `WorkLog` 折叠组（`min-h-6` 高密度），组折叠时自动抽离查看过的图片保持可见；③ 历史完成轮次 `turn-fold` & 被 steer 打断的 `attempt-fold`（"Cut off by a steer"） | 单条工具调用可折叠（`ToolCallCard`），缺少同轮多工具自动聚合成工作组、缺少历史轮次折叠（[`agent-message-cards.tsx`](../../src/features/agents/message-stream/agent-message-cards.tsx)） | Agent 连续调 20 次读文件/搜索时，RedWhisk 会铺满一整屏工具卡片，T3 Code 自动压成一行清爽摘要 |
| **长会话导览** | 右侧 **Turn 级 Minimap**（`TimelineMinimap`，悬浮预览轮次、一键跳转）+ 顶部/中间分段历史加载 | 无 Minimap | 几十轮会话快速回溯效率差距大 |
| **数据按需加载** | `outputOmitted: true` 大输出展开才拉 + 折叠历史工作组 `deferredWork` 分页懒加载 | 已具备类似机制：`logOffset` 折叠项展开按字节偏移回读（[`use-expand-timeline-entry.ts`](../../src/features/agents/message-stream/use-expand-timeline-entry.ts)） | 两者思路一致，RedWhisk 在按字节回读上做得非常扎实 |

---

## 五、Sub-agent 点击右侧实时执行详情机制

### 5.1 T3 Code 的完整实现链路

T3 Code 之所以能做到「消息流里点击 Sub-agent 卡片，右侧面板直接看到跟主会话一模一样的实时执行流」，关键在**服务端物化为独立子线程**：

1. **服务端事件分流物化**：
   - **Claude Code**：捕获 Agent/Task tool 启动时派生确定性 `childThreadId`；Claude SDK 在父流里带 `parent_tool_use_id` 的所有嵌套帧（`tool_use`、`thinking`、`assistant`/`user`），由 `ClaudeAdapterV2` 实时查找对应子任务并以 `threadId: childThreadId` 写入独立的子线程 EventStore 与 Projection（`ClaudeAdapterV2.ts:8009-8026, 9509-9595, 12606-12662`）。
   - **Codex**：处理 `collabAgentToolCall` / `subAgentActivity` 时派生 `childThreadId`，并将 Codex App Server 推送的子线程事件直接路由到该 `childThreadId`（`CodexAdapterV2.ts:3896-4115`）。
   - **例外兜底**：仅 Antigravity 的嵌套孙子任务不支持实时流，通过 `NativeChildWorkQuery.ts` 在用户点开弹窗时按需读本机日志。
2. **父消息流呈现**：
   - 单个 Sub-agent 渲染为 `SubagentTimelineLink`（Provider 图标 + 实时状态点 + 标题 + 单行最新进度 + 计时器 + 右箭头 + 悬浮详情 Tooltip，`V2LifecycleRow.tsx:442-596`）。
   - 同一轮并行拉起多个 Sub-agent 自动聚合为 `V2SubagentGroup`（叠放头像 + 汇总状态 + 整体耗时，`TimelineV2EventRow.tsx:85-205`）。
   - 子 Agent 遇到权限审批，自动通过 `ChildThreadApprovals` 冒泡到父聊天底部直接审批（`ChildThreadApprovals.tsx:21-113`）。
3. **点击后右侧打开**：
   - 点击卡片 → `useSideThreadTrigger` → `useRightPanelStore.openThread(panelRef, childThreadId)` → `RightPanelSurfaceContent` 渲染 `SideThreadPane` → **直接嵌套一个完整 `<ChatView embedded={parentPanel} />` 订阅该 `childThreadId`**（`SideThreadPane.tsx:50-224`）。
   - `app_owned` 子代理底部保留完整 Composer 可直接对话；`provider_native` 子代理底部换为只读状态栏 `ProviderSubagentBar`（`ProviderSubagentBar.tsx:20-91`）。

### 5.2 RedWhisk 如何低成本落地同款体验？

RedWhisk 现状其实**已经打通了 70% 的数据底座**：[`agent-stream-types.ts`](../../src/features/agents/agent-stream-types.ts) 里每条 `assistant_message` / `reasoning` / `tool_call` 都已带 `subagentId`，[`message-stream-reducer.ts`](../../src/features/agents/message-stream/message-stream-reducer.ts) 已维护 `state.subagents` 花名册，只是前端目前把子代理消息混排在主流中、靠 Composer 底部下拉框筛选（[`output-source.ts`](../../src/features/agents/message-stream/output-source.ts)、[`composer-controls.tsx`](../../src/features/agents/composer/composer-controls.tsx)）。

**无需改写为 Event Sourcing，RedWhisk 可用极小代价落地**：
1. 主流默认仅渲染主智能体条目，并将 `sub_agent` / `collab_agent` 工具卡升级为带状态点、耗时与最新一步摘要的 **Sub-agent 可点击卡片**（并行多个可成组）；
2. 点击卡片时，在右侧 `SessionSidePanel` 中新增/切入一个动态抽屉视图 **`Sub-agent 执行详情`**（与「信息 / 变更 / 文件」共存，或作为可关闭的子标签），**直接复用 `AgentMessageStreamView` 并传入 `outputSource = subagentId`** 过滤渲染该子智能体的实时流！

---

## 六、原型与截图在 Session 信息流中的内联渲染机制

### 6.1 原型（HTML / Mockup / 交互应用）内联渲染

T3 Code 并不是靠解析 Markdown 链接，而是**服务端内置了专门的 MCP 工具 + 安全沙箱 iframe 渲染链**：

1. **`html_preview` + `html_render` 闭环**（`t3code/apps/server/src/mcp/toolkits/html/tools.ts:30-120`、`apps/server/src/htmlRender/HtmlRender.ts:150-702`）：
   - Agent 先调 `html_preview` 提交 HTML（≤512KB）或 `.html` 文件路径，服务端用 **Headless Chrome** 渲染并截屏返回 PNG base64、`contentHeight`、`consoleMessages` 与 `missingImages`，让 Agent 先视觉自检；
   - 自检通过后调 `html_render`，服务端会：① 拒绝 `vh`/`vb`/`vmax` 防高度死循环；② 将引用的本地图片自动 base64 内联（单图 ≤10MiB、整页 ≤25MiB）；③ 注入主题/高度/图片放大引导脚本；④ 用 Headless Chrome 在 **9 个宽度断点** `[320..1144]` 预测量高度数组；⑤ 落盘为线程附件并返回 `HtmlRenderReference`。
   - 前端 `HtmlRenderFrame` / `BrowserDocumentFrame.tsx:302-475` 将其作为独立时间线行渲染在 `<iframe sandbox="allow-scripts allow-forms">` 中（HTTP 头同步强加 `CSP: sandbox ...`，**严禁 `allow-same-origin`**），通过 URL hash 传初始主题防闪白、`postMessage` + `ResizeObserver` 动态撑高消除双滚动条，右上角支持全屏弹窗（50%–200% 缩放，`HtmlRenderDialog.tsx:17-110`）。
2. **MCP Apps（`McpAppFrame.tsx:84-528`）**：支持外部 MCP 工具返回带 UI resource 的交互组件，经 `makeMcpAppHost` 双向桥接调用工具、同步主题与切换全屏。
3. **Mermaid 图表**：`ChatMarkdown` 直接渲染 SVG 并支持点击放大/源码切换。

### 6.2 截图 / 图片内联渲染

T3 Code 彻底避开了不稳定且受限的 `file://`，所有图片走统一签名路由 `/api/assets/<token>/<filename>`（`t3code/apps/server/src/http.ts:177-260`），签发 URL 时同步返回服务端探测的 `imageDimensions`（避免加载前高度未知导致虚拟滚动跳动），覆盖 **5 条通道**：
1. **用户上传/粘贴/拖拽图片**：自适应 1/2/3+ 拼图网格（`TimelineUserMessageRow.tsx:800-890`）。
2. **OS 窗口 SnapShot 截图**：带无障碍树文本详情（`chatAttachment.ts:63-156`）。
3. **内置 Browser Preview 标注截图**：右侧实时浏览器圈选元素与画笔标注直接发回聊天流（`ChatView.tsx:3389-3394`）。
4. **Agent Markdown 引用的本地/工作区/私仓图片**：`ChatMarkdownAssetImage` 支持工作区相对路径与绝对路径，并绑定 `workspaceMutationId`（Agent 覆盖同名截图文件时前端自动破缓存刷新，`ChatMarkdownMedia.tsx:409-525`）。
5. **Agent 工具读取的图片 & MCP/Playwright 截图输出**：
   - Claude `Read` / Codex `view-image` 读图时标出 `viewedImagePath`，即使工具组处于折叠态，时间线也会把图片抽离成独立可见的 **`ViewedImagesTimelineRow`** 缩略图条（`MessagesTimeline.logic.ts:745-754`）！
   - Playwright 等 MCP 工具直接返回的 image content block 走 `tool-output-image` 在 `V2ItemInspector` 内联展示（`V2ItemInspector.tsx:178-190`）。
- 所有通道点击统一进入 `ExpandedImageDialog`（画廊切图 + 缩放拖拽 + 原地画笔标注）。

### 6.3 RedWhisk 现状差距与 Tauri 落地路径

- **RedWhisk 现状**：[`agent-markdown.tsx`](../../src/features/agents/message-stream/agent-markdown.tsx) 未自定义 `img` 渲染器且未接入资产转换；[`tauri.conf.json`](../../src-tauri/tauri.conf.json) 的 `assetProtocol.scope` 仅放行 `$HOME/.redwhisk/**/*`，无法直接访问项目 worktree 中的截图；HTML 原型仅在文件查看器提供「在系统浏览器中打开」。
- **RedWhisk 落地路径（适配 Tauri 架构，无需引 Headless Chrome 也能完成 90% 价值）**：
  1. **消息流图片内联**：后端新增受控图片读取命令（复用已有 `VisualFilePreview` 校验逻辑，限制在当前 Session worktree 与 `~/.redwhisk/agent-attachments/` 白名单内，或注册自定义 Tauri URI Scheme 如 `redwhisk-asset://` 携带会话 token 与图片宽高），在 `AgentMarkdown` 中自定义 `img` 组件，并在工具组折叠时抽离图片缩略图条 + 统一 Lightbox 放大。
  2. **消息流 HTML 原型内联**：不需要一开始就打进重型 Headless Chrome；可在 RedWhisk 识别 Agent 产出的 `.html` 原型文件（或约定薄 CLI / MCP 工具上报原型路径）后，在消息流渲染一张**沙箱预览卡**（通过 `srcdoc` 或受控自定义协议 + `<iframe sandbox="allow-scripts">` 严禁 `allow-same-origin`，注入轻量高度上报脚本 + 浅/深主题 CSS 变量 + 一键全屏弹窗 / 外部浏览器打开）。

---

## 七、T3 Code 其他核心能力与 Agent 编排全景

### 7.1 核心工作台能力版图

- **终端（Terminal）**：严格归属 `Thread`（跟随 worktree `cwd`），采用 `node-pty` + **`libghostty-vt` WASM** 渲染；没有独立顶层侧栏路由，而是以「底部持久化多标签/分屏抽屉 + 右侧面板 Tab」双形态存在，并支持选中输出直接作为 Composer 上下文（`ChatTerminalDrawers.tsx:41-107`、`terminalUiStateStore.ts:13-20`）。
- **Git / Worktree / PR**：内置 8 个 Git Forge 驱动，支持一键堆叠动作（`commit + push + pr`）、防共享 Checkout 冲突保护、`t3.json` setup 脚本、隐藏 Git Ref Checkpoint 回滚，以及独立 `/pull-requests` 全局页 + 右侧 PR 详情面板（含 AI 评审导览 `guide` Tab 与 PR Watch 自动唤醒）。
- **外部 Issue 聚合**：无本地 Issue 看板数据库，通过 `IssueTrackerRegistry` 统一对接 GitHub/GitLab/Forgejo 等内置 Issue 与 Linear/Jira，提供 `/issues` 全局页和右侧 Issue 详情 Tab，支持 Issue ↔ Thread 双向绑定。
- **Plan Mode 与权限正交**：`interactionMode`（`default | plan`）与 4 级 `runtimeMode`（`approval-required` / `auto-accept-edits` / `auto` / `full-access`）独立正交；支持 Git Push Hook 审批、私密密钥安全输入框（`request_secret` 不落聊天记录）。
- **内置 Preview 浏览器 & 移动设备预览**：右侧面板支持内嵌 Electron Guest WebContents（含画中画、元素拾取/标注、人机/Agent 控制权切换）与 iOS/Android 模拟器设备预览。

### 7.2 Agent 编排能力深度拆解（两层分离）

T3 Code 同时具备成熟的应用层编排与真正的 AI 多 Agent 协作编排：

1. **应用层事件溯源编排（`apps/server/src/orchestration-v2/`）**：
   - `OrchestratorV2`（无 I/O 纯决策）→ `EventSinkV2`（单 SQLite 事务原子写事件 + 投影 + 幂等回执 + Outbox）→ `EffectWorker`（per-thread lane 异步执行副作用）。
   - 原生支持 `queue`（多条排队可编辑/重排/提升为 steer）、`steer`、`interrupt_restart` 与进程崩溃收敛。
2. **AI 多 Agent 协作编排（3 套互补机制）**：
   - **① 内置 MCP `delegate_task` 动态子代理委派**（`t3code/apps/server/src/mcp/toolkits/orchestrator/tools.ts:92-340`）：父 Agent 可并行派发多个子 Agent，**自由跨 Provider/Model（如 Claude 派发 Codex）**、可选 `isolation: "worktree"` 独立分支开发、甚至经 `target.environmentId` **跨机器派发**；子任务受 `DispatchModeLimit` 权限上限约束；子任务完成自动唤醒父 Agent，遇到提问由 `DelegatedTaskQuestionReactor` 通知父 Agent 代答或转问用户，遇到审批自动冒泡父 UI。
   - **② 代码级持久化 Durable Workflow 引擎**（`t3code/apps/server/src/workflows/`，基于 `effect/workflow` + `effect/cluster`）：用热重载 TypeScript 文件编写可断点续跑的编排流，提供 `workflow`、`step`（幂等）、`agent`（拉起或续接指定项目/模型/worktree 的线程并校验强类型 `returns` Schema）、`ask`/`wait`（挂起进入 `/workflows` 人工收件箱）、`invoke`（嵌套子工作流）、`within`（并发池限流）原语，支持定时、Webhook、新 Issue/PR 自动触发。
   - **③ 无代码 Scheduled Tasks**（`apps/server/src/scheduledTasks/`）：定时与 Webhook 驱动，自动创建/复用线程执行 Prompt。
3. **能力边界（没有的东西）**：没有可视化拖拽连线 DAG 画布；没有固定多角色群聊辩论室；没有本地自建 Issue 看板状态机。

---

## 八、T3 Code vs RedWhisk 能力对比矩阵与借鉴优先级

| 能力域 | T3 Code | RedWhisk 当前 | 建议决策与优先级 |
| :--- | :--- | :--- | :--- |
| **窗口模型** | 单窗口管理多项目与多环境 | 每项目一独立 Tauri 窗口（切项目会杀旧项目进程） | **P0 落地**：新增单窗口工作台模式，并与多窗口旧版通过全局设置双轨共存 |
| **项目/Session 导航** | 顶部项目筛选 + 扁平/文件夹列表 + 底部低频工具 | 左侧窄 Activity Bar + 项目内 Session 列表 | **P0 落地**：顶部极简 `All` 下拉 + `+` 新建 + 三态 Tab（运行中/Review/已完成），详见[改版方案](../superpowers/specs/2026-12-05-single-window-workbench-redesign-proposals.md) |
| **Issue / PR 体系** | 无本地看板，纯聚合外部 Issue/PR | **RedWhisk 强项**：本地 SQLite Issue 状态机 + 远程镜像 + PR/MR 缓存 + 完成写回 | **保留并放大优势**：保持 Issue 作为核心任务入口，将 PR 升级为与 Issue 并列的全局一等入口 |
| **终端 / 代码 / 分支** | 终端仅跟 Thread 走；Diff/Files 在右侧面板 | **RedWhisk 强项**：独立 Code（含 Monaco + TS/JS LSP）、独立 Changes/分支管理、独立项目终端 | **整合提效**：在单窗口下整合为项目级「工作区（代码/分支/终端）」工具组，解决入口过多与 `All` 态定位难题 |
| **Session 存储与归档瘦身** | 64KB 截尾 + 1 天事件裁剪 + 每分钟增量回收 + 删帖清 11 表 | 归档全量拷贝 `replay/` 导致净释放为 0 + 多处删除漏清 | **P0 修复**：立刻止血移除 `replay/` 冗余拷贝、补全删除清理、JSONL 工具输出 64KB 截尾 |
| **Sub-agent 右侧详情** | 服务端物化独立子 Thread，右侧嵌套完整 `ChatView` | 已有 `subagentId` 与花名册，但前端仅平铺+下拉筛选 | **P1 借鉴**：复用现有 `subagentId` 与 `AgentMessageStreamView`，点击卡片在右侧抽屉实时展示子代理执行流 |
| **消息流截图/原型内联** | `html_preview/render` + 沙箱 iframe + 5 通道签名资产路由 | `AgentMarkdown` 无图片渲染，HTML 仅外开浏览器 | **P1 借鉴**：优先补齐消息流内联图片/Lightbox + 工具读图缩略图，再加安全 `sandbox="allow-scripts"` HTML 原型内联卡 |
| **消息流渲染性能与折叠** | `LegendList` + WASM Markdown + Islands + Shiki + 工作组聚合 | 无虚拟滚动，工具逐条展开 | **P1/P2 渐进借鉴**：先做「同轮连续工具聚合成 WorkLog 折叠组」与 Shiki/增量渲染，再引入虚拟列表与 Selection Pinning |
| **运行中切换 Agent** | 三层模型 + 16K 确定性 Handoff + Codex 原生注入 | `agent_sessions` 与单 `provider_session_id` 1:1 绑定 | **P2 中期架构升级**：需把 `provider_session_id` 拆为 1:N `session_provider_threads` 子表，先支持回合间隙切换 + 确定性预算裁剪 Handoff，再评估运行中打断 |
| **多 Agent 编排 / Workflow** | MCP `delegate_task` + `effect/workflow` 代码工作流 | 依赖各 CLI 原生 subagent | **P3 远期观察**：待单窗口、存储治理、渲染与跨 Provider Handoff 稳定后再评估轻量 MCP 委派 |
