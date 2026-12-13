# 任务 08：小队协作流式交互、运行中插话回执与完成后自动折叠重排

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 待开始 |
| GitHub Issue | [#21](https://github.com/kafka0102/redwhisk/issues/21) |
| 前置依赖 | [任务 06（`#19`）](./task-06-execution-workbench-tabs-rail-and-unified-composer.md)、[任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md) |
| 直接后续 | [任务 10（`#23`）](./task-10-multica-adapter-directives-and-retro-loop.md) |
| 总计划 | [README](./README.md) |

---

## 目标

按照最终定案的 **Multica + LoopForge 融合体验** 打造「执行 → 小队协作」默认主 Tab：所有小队成员像统一评论流一样左侧带头像/名称接力输出；运行中持续实时展开结构化思考/工具调用并支持底部统一 Composer 随时发送 **`↳ 插话给 <成员>` + `✓ <成员> 已读取` 回执**（同步嵌回步骤流）；阶段完成后思考与工具自动原地折成 1 行 `已完成 · 已处理 … ▸` 分隔线并重排为干净的 Markdown 结论与产物卡片，标题栏提供 `📄` 一键在多 Tab 栏打开该成员的完整会话。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与前序任务完成记录为唯一基准。
- **承接任务 06（`#19`）**：
  - **「小队协作」Tab 与 `member:${number}` 保活宿主**：`SessionWorkspaceTabs`（`src/features/agents/session-workspace/session-workspace-tabs.tsx`）、`AgentsSessionPane`（`src/features/agents/session-pane/agents-session-pane.tsx`）与 `SingleWindowSessionsPane`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）已支持 `executionKind="team"` 时首 Tab 展示为「小队协作」并渲染 `teamCollabContent` 槽位（注意当前 `SingleWindowSessionsPaneProps` 接收单槽位 `teamCollabContent?: ReactNode`，T08 可按 `selectedSession` 动态生成传入或扩展按 `sessionId` 映射），同时支持 `memberTabs` / `memberTabsBySessionId` 渲染 `member:${number}` 保活成员 Tab；右侧 `ExecutionRightDock` / `SessionSidePanel` / `SessionSubagentPanel`（`src/features/agents/session-side-panel/session-subagent-panel.tsx`）已提供 `TeamMemberCardItem` 三段分层卡片与 `onOpenMemberTab` 点击直接打开/聚焦对应成员 Tab（小队协作成员日志 `📄` 按钮可直接复用 `makeMemberWorkspaceTab(memberSessionId)` 与同一跳转链）。
  - **全场景统一 Composer 与运行中插话接口**：`UnifiedComposerShell`（`src/features/agents/composer/unified-composer-shell.tsx`）与 `AgentComposer`（`src/features/agents/composer/agent-composer.tsx`，`AgentComposerProps` 定义于 `src/features/agents/composer/composer-types.ts`）已提供 `steerTargetName?: string | null`（非空时顶部渲染 `.composer-steer-bar` 插话提示条）与 `onCustomSubmit?: (payload: { message: string; attachments: ComposerAttachment[] }) => Promise<void> | void`（拦截默认会话发送链供小队协作流或成员插话自定义发送），并内置 `EffortSignalIcon`（`src/features/agents/composer/effort-level-icon.tsx`）4 格渐进信号柱推理等级、多附件与模型切换能力。
- **承接任务 07（`#20`）**：订阅确定性引擎广播的节点启动、阶段完成、人工门禁停泊与底层节点 Session 的实时流式事件流（参考 [消息流归约器](../../../../src/features/agents/message-stream/message-stream-reducer.ts) 与 [运行中插话机制](../../../../src/features/agents/composer/steer-running-turn.ts)）。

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

- [ ] 小队协作主 Tab 准确呈现每条发言的左侧头像（呼吸点/完成点/确认点）+ 成员名、1 行极简引擎交接条与阶段完成后自动折叠重排为结论正文。
- [ ] 运行中插话真正通过后端 `steer` 通道生效，UI 准确展示 `正在送达… → ✓ <成员> 已读取` 并在展开步骤里按顺序嵌入插话行。
- [ ] 点击 1 行折叠条可原地展开/收起保存的过程；点击 `📄` 可直接在中间多 Tab 栏打开该成员独立 Session Tab；产物快捷卡可直达文件/Diff Tab。
- [ ] 全量前端单测、浏览器交互测试及 Rust 门禁全部通过。

---

## 计划校准

（待开工校准；已同步任务 06 `#19` 实际交付的 `SessionWorkspaceTabs` `executionKind="team"` / `teamCollabContent` / `member:${number}` 槽位、`TeamMemberCardItem` / `onOpenMemberTab` 与 `UnifiedComposerShell` / `AgentComposer` `steerTargetName` + `onCustomSubmit` 契约，见「上游承接」）

## 完成记录

（尚未开始）
