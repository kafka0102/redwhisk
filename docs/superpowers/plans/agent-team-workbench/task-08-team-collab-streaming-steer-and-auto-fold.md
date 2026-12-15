# 任务 08：小队协作流式交互、运行中插话回执与完成后自动折叠重排

## 元数据

| 项目         | 内容                                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 状态         | 已完成                                                                                                                                                              |
| GitHub Issue | [#21](https://github.com/kafka0102/redwhisk/issues/21)                                                                                                              |
| 前置依赖     | [任务 06（`#19`）](./task-06-execution-workbench-tabs-rail-and-unified-composer.md)、[任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md) |
| 直接后续     | [任务 10（`#23`）](./task-10-multica-adapter-directives-and-retro-loop.md)                                                                                          |
| 总计划       | [README](./README.md)                                                                                                                                               |

---

## 目标

按照最终定案的 **Multica + LoopForge 融合体验** 打造「执行 → 小队协作」默认主 Tab：所有小队成员像统一评论流一样左侧带头像/名称接力输出；运行中持续实时展开结构化思考/工具调用并支持底部统一 Composer 随时发送 **`↳ 插话给 <成员>` + `✓ <成员> 已读取` 回执**（同步嵌回步骤流）；阶段完成后思考与工具自动原地折成 1 行 `已完成 · 已处理 … ▸` 分隔线并重排为干净的 Markdown 结论与产物卡片，标题栏提供 `📄` 一键在多 Tab 栏打开该成员的完整会话。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与前序任务完成记录为唯一基准。
- **承接任务 06（`#19`）**：
  - **「小队协作」Tab 与 `member:${number}` 保活宿主**：`SessionWorkspaceTabs`（`src/features/agents/session-workspace/session-workspace-tabs.tsx`）、`AgentsSessionPane`（`src/features/agents/session-pane/agents-session-pane.tsx`）与 `SingleWindowSessionsPane`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）已支持 `executionKind="team"` 时首 Tab 展示为「小队协作」并渲染 `teamCollabContent` 槽位（注意当前 `SingleWindowSessionsPaneProps` 接收单槽位 `teamCollabContent?: ReactNode`，T08 可按 `selectedSession` 动态生成传入或扩展按 `sessionId` 映射），同时支持 `memberTabs` / `memberTabsBySessionId` 渲染 `member:${number}` 保活成员 Tab；右侧 `ExecutionRightDock` / `SessionSidePanel` / `SessionSubagentPanel`（`src/features/agents/session-side-panel/session-subagent-panel.tsx`）已提供 `TeamMemberCardItem` 三段分层卡片与 `onOpenMemberTab` 点击直接打开/聚焦对应成员 Tab（小队协作成员日志 `📄` 按钮可直接复用 `makeMemberWorkspaceTab(memberSessionId)` 与同一跳转链）。
  - **全场景统一 Composer 与运行中插话接口**：`UnifiedComposerShell`（`src/features/agents/composer/unified-composer-shell.tsx`）与 `AgentComposer`（`src/features/agents/composer/agent-composer.tsx`，`AgentComposerProps` 定义于 `src/features/agents/composer/composer-types.ts`）已提供 `steerTargetName?: string | null`（非空时顶部渲染 `.composer-steer-bar` 插话提示条）与 `onCustomSubmit?: (payload: { message: string; attachments: ComposerAttachment[] }) => Promise<void> | void`（拦截默认会话发送链供小队协作流或成员插话自定义发送），并内置 `EffortSignalIcon`（`src/features/agents/composer/effort-level-icon.tsx`）4 格渐进信号柱推理等级、多附件与模型切换能力。
- **承接任务 07（`#20`）**：
  - **已落盘 Run / Event 通道与增量拉取契约**：跨边界 DTO 与事件常量定义于 `src-tauri/src/types/workflow_run.rs` 与 `src/shared/commands/workflow-run-commands.ts`，包括 `WORKFLOW_RUN_UPDATED_EVENT`（`WorkflowRunUpdatedEvent`: `{ projectId, issueId, runId, status, activeNodeId, anchorSessionId }`）、`WORKFLOW_NODE_UPDATED_EVENT`（`WorkflowNodeUpdatedEvent`: `{ projectId, issueId, runId, nodeId, status, attempt, sessionId }`）、`WORKFLOW_PROGRESS_EVENT`（`WorkflowProgressEvent`: `{ seq, runId, issueId, projectId, nodeId, eventType, attempt, reworkCount, payload, createdAt }`）及 `listWorkflowRunEvents`（`list_workflow_run_events`）。注意 `src/features/agents/workflow-run/workflow-run-events.ts` 当前仅重导出 `WORKFLOW_RUN_UPDATED_EVENT`、`WORKFLOW_NODE_UPDATED_EVENT` 与 `isWorkflowRunEventForProject`；T08 订阅 `WORKFLOW_PROGRESS_EVENT` 时须从 `src/shared/commands/workflow-run-commands.ts` 导入或在该文件中补充重导出。
  - **单卡投影、`-run.id` 合成卡与成员 Tab 锚定**：`projectWorkflowRuns`（`src/features/agents/workflow-run/workflow-run-projection.ts`）以 `displaySessionId = run.anchorSessionId ?? -run.id` 投影小队卡（`isSyntheticWorkflowSessionId` 判定 `sessionId <= 0`），首节点为 `approval` / `script` 时注入 `-run.id` 合成会话，待首个 AI 节点就绪产生 `anchorSessionId` 后由 `useWorkflowRunsWorkbench`（`src/features/agents/workflow-run/use-workflow-runs-workbench.ts`）自动无缝迁移选中态；`useWorkflowRunsWorkbench` 同时暴露 `runs`、`openMemberSessionIdsByRunId`、`openMemberTab(runId, sessionId)`、`closeMemberTab(runId, sessionId)` 与 `refreshRuns`。任何 `sessionId <= 0` 的合成卡严禁发起真实 `agent_sessions` Tauri 命令调用。
  - **工作流总桥与「小队协作」MVP 组件接口**：`useSingleWindowWorkflowBridge`（`src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx`）与 `useWorkflowBridgeActions`（`src/features/agents/workflow-run/use-workflow-bridge-actions.tsx`）已组装 `teamCollabContent`、`memberTabsBySessionId` 与 `dialogsNode`。其中：
    - `TeamCollabOverviewPanel`（`src/features/agents/workflow-run/team-collab-overview-panel.tsx`，`TeamCollabOverviewPanelProps`）接收 `detail: WorkflowRunDetail`、`activeMemberSessionId?`、`pendingNodeId?` 及回调 `onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void`、`onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void`、`onApproveGate?: (node: WorkflowRunNodeRecord) => void`、`onRerunNode?: (node: WorkflowRunNodeRecord) => void`、`onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void`；
    - `WorkflowRunStepper`（`src/features/agents/workflow-run/workflow-run-stepper.tsx`，`WorkflowRunStepperProps`）接收 `{ nodes, activeNodeId?, onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void }`；
    - `WorkflowGateDialogs`（`src/features/agents/workflow-run/workflow-gate-dialogs.tsx`，`WorkflowGateDialogsProps`）精确签名为 `onConfirmRerun: (node: WorkflowRunNodeRecord, reason: string) => Promise<void> | void` 与 `onConfirmRejectTo: (node: WorkflowRunNodeRecord, targetNodeId: string, reason: string | null) => Promise<void> | void`（附 `reviewMode?`、`isSubmitting?`、`errorMessage?`、`onOpenChange`）；
    - `WorkflowMemberTabHost`（`src/features/agents/workflow-run/workflow-member-tab-host.tsx`）承载 `member:${number}` 保活 Tab；`SessionSubagentPanel`（`src/features/agents/session-side-panel/session-subagent-panel.tsx`）已将 `"failed"` 纳入小队成员确认态分组。
  - 实时流与插话基础机制参考 [消息流归约器](../../../../src/features/agents/message-stream/message-stream-reducer.ts) 与 [运行中插话机制](../../../../src/features/agents/composer/steer-running-turn.ts)。

---

## 范围与设计要求

### 1. 多 Agent 统一评论式事件流持久化与装配

- 为 Workflow Run 建立轻量化消息/事件装配视图模型：仅保存用户发起/插话、引擎 1 行极简交接分隔条、节点槽位结论、折叠元数据与关联产物指针；完整思考和工具明细仍归属对应节点 `agent_sessions` 与既有日志文件，**不冗余复制原始大日志进协作流**。
- 左侧固定展示小队成员专属头像（含状态点：运行中呼吸绿点 / 完成绿点 / 待人工确认红点）+ 成员名称 + 阶段徽章 + 时间。

### 2. 运行中实时流与 `↳ 插话 / ✓ 已读取` 回执

- 当节点处于 `streaming` 运行态时，该槽位实时展开展示处理状态与结构化步骤（思考、命令/文件工具调用、流式正文草稿与耗时）。
- 底部统一 Composer 在检测到有运行中成员时，自动切换为「`↳ 插话给 <当前成员>`」模式；提交后立即显示用户插话条目与 `正在送达…` 提示，底层调用现有 turn steer 通道在下一次推理步注入后，状态翻转为绿色 **`✓ <成员名> 已读取`**，同时将 `↳ 已读取用户插话` 节点按交付时间戳精准嵌回展开步骤的对应位置。

### 3. 阶段完成自动折叠重排与内嵌门禁/快捷卡

- 一旦节点到达终态（`pass` 完成或停在 `human / approval`），前端原地自动将该槽位的思考与工具流收起为 **1 行 LoopForge 风格折叠分隔条**（`已完成 · 已处理 <耗时> · <N> 步 ▸`，点击可随时原地展开回看历史细节与插话记录），正文只留清爽渲染的 Markdown 结论与可点击跳转的产物快捷卡（文件 / Diff / 关联 PR）。
- 槽位头部右置 **`📄` 完整日志按钮**，点击直接在中间多 Tab 栏打开对应成员的完整 Session Tab。
- 需人工确认的节点槽位底部直接内嵌「批准继续」「退回上游」「在 Tab 打开会话 →」操作条，无需跳出流之外寻找按钮。

### 不做项（边界）

- 本任务先实现用户主动插话给当前运行中的小队成员；多 Agent 间 `@` 自动派发与修改未执行节点计划指令留待任务 10 实现。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) **执行 → `#128`（完成折叠与门禁）/ `#131`（一键「演示流式→重排」三段动态效果）** 为 100% 视觉与交互基准。

---

## 下游衔接

- **交付给任务 10**：成熟的多 Agent 统一流式/折叠渲染组件与底栏 Composer 上下文接口，供任务 10 无缝接入 `@某成员` 指令卡片与子 Issue 屏障结果汇报。

---

## 验收标准

- [x] 小队协作主 Tab 准确呈现每条发言的左侧头像（呼吸点/完成点/确认点）+ 成员名、1 行极简引擎交接条与阶段完成后自动折叠重排为结论正文。
- [x] 运行中插话真正通过后端 `steer` 通道生效，UI 准确展示 `正在送达… → ✓ <成员> 已读取` 并在展开步骤里按顺序嵌入插话行。
- [x] 点击 1 行折叠条可原地展开/收起保存的过程；点击 `📄` 可直接在中间多 Tab 栏打开该成员独立 Session Tab；产物快捷卡可直达文件/Diff Tab。
- [x] 全量前端单测、浏览器交互测试及 Rust 门禁全部通过。

---

## 计划校准

1. **事件持久化与 `steer_workflow_run_node` 通道落地**：
   - **原计划**：运行中插话沿用前端现有 turn steer 机制并同步嵌入步骤流，未单列后端迁移与专属命令。
   - **实际调整**：新增数据库迁移 `src-tauri/migrations/0078_workflow_run_events_user_steer.sql` 扩展 `workflow_run_events` 支持 `user_steer` 事件类型；在 `src-tauri/src/types/workflow_run.rs` 与 `src-tauri/src/features/workflow/engine/runtime_steer.rs` 新增 `WorkflowRunEventType::UserSteer`、`WorkflowSteerDeliveryMode`、`SteerWorkflowRunNodeInput`、`SteerWorkflowRunNodeResponse` 与 `steer_workflow_run_node` 命令（`codex` / `antigravity` / `grok` 走原生运行中 steer，`interactive` 空闲时回落 `send_agent_message`，`claude` / `claude_code` / `opencode` / `deepseek` 与非 `json` 会话拒绝并抛出明确 reason：`workflowSteerMessageRequired` / `workflowNodeNotRunning` / `workflowNodeNotSteerable` / `workflowNodeSessionMissing` / `workflowSteerRequiresStructuredSession` / `workflowSteerUnsupported`），并在 `src/features/agents/workflow-run/workflow-run-events.ts` 补齐 `WORKFLOW_PROGRESS_EVENT` 重导出。
   - **原因**：保证运行中插话与 `✓ <成员> 已读取` 回执能通过单调 `seq` 持久化并在刷新/重进后确定性还原，同时按引擎能力与节点模式显式分流。
   - **对下游影响**：T10（`#23`）可在 `steer_workflow_run_node` 之外独立构建 `@成员` Directive 通道，两者职责清晰分离。
2. **产物快捷卡沿用 `artifacts: string[]` 规则推断**：
   - **原计划**：在槽位结论下方展示文件 / Diff / 关联 PR 快捷跳转卡。
   - **实际调整**：保持后端 `gate_result.artifacts` 既有 `string[]` 契约不变，在 `src/features/agents/workflow-run/team-collab/team-collab-artifacts.ts` 实现 `parseWorkflowArtifacts` 按 `diff:<path>`、`http(s)://`（识别 PR/MR 链接）与普通文件路径自动归类并去重，同时兼容解析 `findings` 与 `actionRequired`。
   - **原因**：零破坏既有 `submit_gate_result` Schema 与已落盘数据。
   - **对下游影响**：T10 新增子 Issue / `@成员` 卡片或扩展快捷卡类型时无需更改既有 `gate_result` 协议。
3. **底栏统一 Composer 五态交互引导**：
   - **原计划**：检测到运行中成员时展示 `↳ 插话给 <当前成员>`，其余状态禁用。
   - **实际调整**：`resolveTeamCollabComposerState`（`src/features/agents/workflow-run/team-collab/team-collab-steps-and-composer.ts`）与 `TeamCollabComposer`（`src/features/agents/workflow-run/team-collab/team-collab-composer.tsx`）细分 5 种交互状态：`steer`（`steer_ready`）、`interactive_idle`（`interactive_ready`）、`disabled_unsupported`（`tui_mode` / `provider_unsupported`）与 `disabled_status`（`no_detail` / `run_not_running` / `no_running_node` / `non_steerable_node` / `synthetic_or_missing_session`）。
   - **原因**：在 TUI 模式、不支持原生 steer 的引擎或 `-run.id` 合成卡上明确解释禁用原因并拦截误发 IPC，同时允许 `interactive` 节点空闲态续发消息。
   - **对下游影响**：T10 在 Composer 接入 `@成员` 指令时，可与该 5 态判定解耦叠加，Run 非 `running` 或无运行中可插话节点时仍支持派发 `@成员` Directive。
4. **工作区回调注入 `TeamCollabWorkspaceActions` 与 `readSessionId` 写读分离**：
   - **原计划**：沿用单槽位 `teamCollabContent` 直接触发文件/Diff 跳转。
   - **实际调整**：在 `src/features/agents/single-window/single-window-sessions-pane-props.ts` 新增 `TeamCollabWorkspaceActions` 与 `MemberTabRenderContext` 接口，在 `src/features/agents/workflow-run/use-workflow-bridge-actions.tsx` 提供 `renderTeamCollabContent` 与 `renderMemberTabContent`，并在 `openWorkspaceFileTab`（`src/features/agents/session-workspace/session-workspace-file-tab.ts`）、`openWorkspaceChangePathTab`（`src/features/agents/session-workspace/session-workspace-change-path-tab.ts`）与 `useSessionWorkspaceCache`（`src/features/agents/session-workspace/use-session-workspace-cache.ts`）将宿主缓存键 `sessionId`（可为 `-run.id` 合成负 ID）与读盘 `readSessionId`（拦截 `<= 0`，取产物来源节点真实 `sessionId`）分离；同步补全 `WorkflowMemberTabHost` 的 `isActive` 与 `onOpenFilePath`。
   - **原因**：解决首节点为 `approval` / `script` 的 `-run.id` 合成卡点击文件/Diff 快捷卡时因 `sessionId <= 0` 无法挂载缓存或误发起后端读盘的问题。
   - **对下游影响**：T10 新增任何卡片触发文件/Diff/变更抽屉跳转时直接复用 `TeamCollabWorkspaceActions` 回调即可。
5. **原型对照取舍（移除模拟演示按钮）**：
   - **原计划**：对照原型 `#128` 与 `#131` 动态效果。
   - **实际调整**：原型中的「演示流式→重排 / 完成并重排」模拟按钮为静态演示脚手架，不落入生产 UI；生产态完全由真实 `WORKFLOW_PROGRESS_EVENT` 与 `WORKFLOW_NODE_UPDATED_EVENT` 驱动实时展开、`↳ 插话 / ✓ 已读取` 嵌回、1 行折叠重排及 `waiting_approval` / `failed` 对称门禁操作条。
   - **原因**：保持生产工作台语义纯净，杜绝伪造运行态事件。
   - **对下游影响**：无负面影响，后续验证均以真实后端事件驱动为准。

## 完成记录

### 真实提交清单与核心改动模块（分支 `issue-519-redwhisk`，基线 `b9ebc506` 止）

1. **`88c6ef73`（`88c6ef736254c01e7ec94de66df7ec63e211252f`）**：工作流节点实时插话持久化命令与双端契约
   - 新增 `src-tauri/migrations/0078_workflow_run_events_user_steer.sql`、`src-tauri/src/db/migration_0078_tests.rs`、`src-tauri/src/features/workflow/engine/runtime_steer.rs`（`steer_run_node`）、`src-tauri/src/features/workflow/engine/runtime_steer_tests.rs` 与 `src-tauri/src/features/workflow/engine/runtime_steer_fallback_tests.rs`；
   - 更新 `src-tauri/src/types/workflow_run.rs`（`WorkflowRunEventType::UserSteer`、`WorkflowSteerDeliveryMode`、`SteerWorkflowRunNodeInput`、`SteerWorkflowRunNodeResponse`）、`src-tauri/src/features/workflow/run_commands.rs`（注册 `steer_workflow_run_node`）、`src-tauri/src/lib.rs`、`src/shared/commands/workflow-run-commands.ts`（新增 `steerWorkflowRunNode`）、`src/features/agents/workflow-run/workflow-run-events.ts`（重导出 `WORKFLOW_PROGRESS_EVENT`）、`docs/architecture-design/tauri-contract.md`、`src/shared/commands/__parity__/rust-dto-signatures.json` 与双语错误文案 `src/shared/i18n/locales/{zh,en}.json`。
2. **`4a96e4d4`（`4a96e4d49c3121052a8f169b864492cf04c16c4f`）**：小队协作流数据装配、产物解析与自动折叠 hooks
   - 新增 `src/features/agents/workflow-run/team-collab/team-collab-types.ts`（`TeamCollabFeedItem`、`TeamCollabSlotPhase`、`TeamCollabComposerState` 等）、`team-collab-artifacts.ts`（`parseWorkflowArtifacts`）、`team-collab-assembler.ts`（`assembleTeamCollabFeed`）、`team-collab-steps-and-composer.ts`（`mapTimelineEntriesToCollabSteps`、`resolveTeamCollabComposerState`）、`use-team-collab-events.ts`（`useTeamCollabEvents`）与 `use-team-collab-fold-trace.ts`（`useTeamCollabFoldTrace`），并配套 100% 分支覆盖单元测试。
3. **`b5ae07ca`（`b5ae07cac0e381a461e057d4950253a760be9096`）**：工作区回调桥与 `readSessionId` 写读分离
   - 更新 `src/features/agents/single-window/single-window-sessions-pane-props.ts`（`TeamCollabWorkspaceActions`、`MemberTabRenderContext`）、`src/features/agents/single-window/single-window-sessions-pane.tsx`、`src/features/agents/session-workspace/session-workspace-file-tab.ts`（`openWorkspaceFileTab`）、`src/features/agents/session-workspace/session-workspace-change-path-tab.ts`（`openWorkspaceChangePathTab`）、`src/features/agents/session-workspace/use-session-workspace-cache.ts`（`openChangePathForSession`）、`src/features/agents/workflow-run/use-workflow-bridge-actions.tsx`（`renderTeamCollabContent`、`renderMemberTabContent`）、`src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx` 与 `src/features/agents/workflow-run/team-collab-overview-panel.tsx`。
4. **`098e663e`（`098e663e4c348bddc4ecef57379e2ec408fbf4b9`）**：小队协作评论式流式 UI、插话回执、自动折叠与统一输入框
   - 新增 `src/features/agents/workflow-run/team-collab/team-collab-member-card.tsx`（`TeamCollabMemberCard`）、`team-collab-live-slot-body.tsx`（`TeamCollabLiveSlotBody`）、`team-collab-engine-row.tsx`（`TeamCollabEngineRow`）、`team-collab-steer-row.tsx`（`TeamCollabSteerRow`）、`team-collab-steps-list.tsx`（`TeamCollabStepsList`）、`team-collab-composer.tsx`（`TeamCollabComposer`）与 `team-collab.css`；
   - 更新 `src/features/agents/workflow-run/team-collab-overview-panel.tsx`（`TeamCollabOverviewPanel`）、`use-workflow-bridge-actions.tsx`、`workflow-run-node-labels.ts`、`workflow-run.css` 与 `src/shared/i18n/locales/{zh,en}.json`（新增 42 个双语键），并补齐主从切换复位与组件隔离单测。
5. **`b9ebc506`（`b9ebc506524ecb7b0c797f5c2be81b6c1d9c83ef`）**：Chromium 端到端交互测试
   - 新增 `src/app/single-window/single-window-team-collab-stream.browser.test.tsx`，覆盖默认折叠/按需展开、实时流与插话 `正在送达… → ✓ 已读取` 回执及步骤嵌回、`waiting_approval`/`failed` 自动折叠与门禁操作、成员 Tab 与文件/Diff/PR 跳转。

### 门禁实测输出

- 前端全量门禁（`bash scripts/check-frontend-gates.sh --with-browser`，于 `b9ebc506` 生产与测试终态实测通过）：
  - 单元测试：438 个测试文件 / 4137 条用例全部通过；
  - 浏览器交互测试：18 个测试文件 / 49 条用例全部通过；
  - 静态检查（`format` / `lint` / `typecheck` / `check-frontend-file-size.sh` / `check-unused-i18n-keys.mjs` / `check-diff-gate-checklist.mjs`）全部通过。
- Rust 全量门禁（`bash scripts/check-rust-gates.sh && bash scripts/run-cargo-filter.sh --lib-all`）：
  - 全量单元测试：`2695 passed; 0 failed; 1 ignored`；
  - Rust 静态契约、文件复杂度与 `check-diff-gate-checklist.mjs` 全部通过。
- 纯文档收尾检查（本票）：`node scripts/check-doc-links.mjs` 与 `node scripts/check-doc-links.mjs --from b9ebc506524ecb7b0c797f5c2be81b6c1d9c83ef` 均 0 违规通过。

### 原型对照结果

对照 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) **执行 → `#128` / `#131`** 核验如下：

- **已完整落地**：左侧成员头像（运行中呼吸点 / 完成点 / 待确认点）+ 成员名 + 阶段徽章与耗时、1 行极简引擎交接分隔条、运行中步骤流实时展开、`↳ 插话给 <成员>` 与 `✓ <成员> 已读取` 回执（含按时间戳嵌回步骤列表）、阶段完成后自动原地折叠为 1 行分隔线（点击可按需回读历史步骤）+ Markdown 结论正文 + 文件/Diff/PR 产物快捷卡、槽位右上角 `📄` 按钮开成员独立 Tab、以及 `waiting_approval`/`failed` 内嵌三动作门禁操作条。
- **校准取舍**：原型用于演示动态效果的「演示流式→重排 / 完成并重排」模拟按钮不落入生产 UI，全部流转由真实后端事件驱动。
