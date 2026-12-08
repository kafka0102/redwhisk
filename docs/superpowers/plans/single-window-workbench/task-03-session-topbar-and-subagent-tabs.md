# 任务 3：Session 单行顶栏重构、主 Agent 纯净流与 Subagent 独立 Tab

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| 依赖 | [任务 2](./task-02-single-window-shell-and-session-list.md) |
| 直接后续 | [任务 4](./task-04-global-issues-prs-and-workspace.md)、[任务 5](./task-05-storage-cleanup-and-stream-enhancements.md) |
| 最近更新 | 2026-12-05 |
| 总计划 | [README](./README.md) |

---

## 目标

1. **去掉 Session 主区顶部冗余的「Session 名称 / ID」标题栏**，将工作区 Tabs、展示形式图标切换、生命周期流转按钮与右侧抽屉开关融合为唯一一行紧凑控制栏（40px），释放纵向阅读空间。
2. **主 `会话` Tab 只展示主 Agent 消息流**，主消息流中的子智能体调用以可点击的 `Subagent` 卡片呈现。
3. **右侧 `Subagent` Tab（拼写无连字符、无子智能体时隐藏、运行中永远置顶）作为导航列表**，点击任意项或主消息流 Subagent 卡片即在中区工作区新开可关闭独立 Tab，以完整宽屏实时展示该 Subagent 的消息与工具流。

---

## 当前基线

> 开工前务必先读任务 2 的「完成记录」与「计划校准」，确认单窗口 Shell 中 `SingleWindowSessionsPane` 与 `AgentsSessionPane` 的挂载方式。

- **任务 2 已落地基线（已验证并提交：`0e91b2e1`、`60b0df45`、`bd88e39c`、`39637f3c`）**：
  - **单窗口主壳与左侧边栏**：
    - 主壳 [`src/app/single-window/single-window-workbench-app.tsx`](../../../../src/app/single-window/single-window-workbench-app.tsx)、状态编排 [`src/app/single-window/use-single-window-workbench.ts`](../../../../src/app/single-window/use-single-window-workbench.ts)、左侧边栏 [`src/app/single-window/single-window-sidebar.tsx`](../../../../src/app/single-window/single-window-sidebar.tsx) 与 Popover [`src/app/single-window/single-window-sidebar-popovers.tsx`](../../../../src/app/single-window/single-window-sidebar-popovers.tsx)。
    - `useSingleWindowWorkbench` 内部维护 `anchoredProjectId` / `draftSession`，统一管理 `projectScope`、`activeView`、`statusTab`、`selectedSessionId`，对外返回并向子视图透传派生后的 `anchoredProject` / `draftProject`；同时监听 `open-agent-session` 事件自动切回 `sessions` 视图、对应三态 Tab、选中目标 Session 并同步更新 `anchoredProjectId`。
  - **跨项目 Session 宿主与路由**：
    - 宿主组件 [`src/features/agents/single-window/single-window-sessions-pane.tsx`](../../../../src/features/agents/single-window/single-window-sessions-pane.tsx)（在 `SingleWindowWorkbenchApp` 中通过 `.activity-keep-alive-host` + `hidden` 保活挂载）、会话动作 Hook [`src/features/agents/single-window/use-single-window-session-actions.tsx`](../../../../src/features/agents/single-window/use-single-window-session-actions.tsx) 与 Draft 视图 [`src/features/agents/single-window/single-window-draft-view.tsx`](../../../../src/features/agents/single-window/single-window-draft-view.tsx)。
    - [`SessionWorkspaceEntry`](../../../../src/features/agents/session-pane/session-workspace-pane.tsx) 已支持可选 `projectId?: number`（省略时回退顶层 `projectId`），[`useSessionWorkspaceCache`](../../../../src/features/agents/session-workspace/use-session-workspace-cache.ts) 已支持 `resolveProjectIdForSession?: (sessionId: number) => number | undefined`，所有工作区/工具 Tab/完成流命令均按每条 Session 自身 `projectId` 路由。
    - `SingleWindowSessionsPane` 通过 `onOpenIssue` 回调与 `renderCompletionPrompts` render prop 与 `features/issues` 解耦，任务 3 改动时须继续保持 0 新增跨 feature 依赖。
  - **Composer 联合下拉与旧 `outputSource` 清理接入点**：
    - 双栏 `Agent + Model` 选择器 [`src/features/agents/composer/agent-model-picker.tsx`](../../../../src/features/agents/composer/agent-model-picker.tsx) 已在 `AgentComposer` 中单/多窗口共用；该文件当前正好为 **500 行**（触及前端单文件行数上限），若任务 3 需要修改请先拆分再增代码。
    - 移除旧 `outputSource` 下拉控件的精确接入点在 [`src/features/agents/composer/composer-controls.tsx`](../../../../src/features/agents/composer/composer-controls.tsx)、[`src/features/agents/composer/agent-composer.tsx`](../../../../src/features/agents/composer/agent-composer.tsx) 与 [`src/features/agents/session-pane/agent-session-view.tsx`](../../../../src/features/agents/session-pane/agent-session-view.tsx)。

核心源码参考：

- [`src/features/agents/session-pane/agents-session-pane.tsx`](../../../../src/features/agents/session-pane/agents-session-pane.tsx)（原顶部工具栏、独立会话改名/删除、Issue 状态拆分推进按钮）
- [`src/features/agents/session-workspace/session-workspace-tabs.tsx`](../../../../src/features/agents/session-workspace/session-workspace-tabs.tsx)（`会话` / `终端` / `浏览器` / `文件` / `变更` 常驻 `hidden` 保活 Tab 栏）
- `src/features/agents/session-workspace/session-display-mode-switch.tsx`（历史组件，现已并入 [`src/features/agents/session-pane/session-topbar-actions.tsx`](../../../../src/features/agents/session-pane/session-topbar-actions.tsx)；原 `ArrowLeftRight` 图标切换 + 运行中确认弹窗）
- [`src/features/agents/session-side-panel/session-side-panel.tsx`](../../../../src/features/agents/session-side-panel/session-side-panel.tsx) 与 [`session-issue-panel.tsx`](../../../../src/features/agents/session-side-panel/session-issue-panel.tsx)
- [`src/features/agents/message-stream/output-source.ts`](../../../../src/features/agents/message-stream/output-source.ts)（现有 `projectMessageStream` 按 `subagentId` 过滤逻辑）
- [`src/features/agents/message-stream/message-stream-reducer.ts`](../../../../src/features/agents/message-stream/message-stream-reducer.ts)（现有 `state.subagents` 花名册与 `scopedTimelineId`）
- [`src/features/agents/message-stream/tool-call-detail.tsx`](../../../../src/features/agents/message-stream/tool-call-detail.tsx)（现有 `sub_agent` / `collab_agent` 卡片）

---

## 本任务范围

### 1. Session 单行融合工作区控制栏（40px）

- 在单窗口模式下移除原单独占一行的 `agents-session-toolbar` 标题区（Session 标题已在左侧列表高亮，独立 Session 改名保留在左侧列表内联/右键及顶栏右侧 `⋯` 菜单中；多窗口旧版保持兼容）。
- 将所有高频操作融合进同一行 `SessionWorkspaceTabs` 顶栏：
  - **左侧（Tab 区）**：
    - 固定 `会话` Tab（带 Agent 图标）；
    - 动态可关闭 `Subagent` 独立 Tab（点击右侧列表或主消息流 Subagent 卡片打开，可同时打开多个，支持点 `×` 关闭）；
    - 动态可关闭 `终端` / `浏览器` 工具 Tab（通过 `+` 下拉新增）；
    - 单槽可关闭 `文件` / `变更` Tab（点击右侧抽屉文件树或变更列表打开）。
  - **右侧（动作区）**：
    1. **展示形式切换图标**：严格复用既有 `SessionDisplayModeSwitch`（已移出为 [`SessionTopbarActions`](../../../../src/features/agents/session-pane/session-topbar-actions.tsx) 菜单项；原 `ArrowLeftRight` 双向切换图标 + Tooltip「切换为终端视图 / 切换为消息视图」+ 运行中确认弹窗），**禁止改成 `JSON | TUI` 生涩文字分段**；
    2. **生命周期推进动作**：关联 Issue 的会话保留拆分推进按钮（运行中：`移至 Review ▾`；Review 态：`标记完成 ▾` 走完成流程；已完成态隐藏）；独立 Session 保留 `⋯` 菜单（重命名、删除并同步清理托管 Worktree）；
    3. **右侧抽屉折叠开关**（`PanelRight` 图标）：随时展开/收起 `SessionSidePanel`。

### 2. 主会话纯净展示主 Agent + 主消息流 Subagent 卡片

- `会话` Tab 中的 `AgentMessageStreamView` 固定仅渲染主智能体条目（`outputSource = "main"`），不再将主/子智能体消息混排在一起。
- 将主消息流中的 `sub_agent` / `collab_agent` 工具调用卡片升级为紧凑可点击的 **Subagent 卡片**（或同轮并行多子代理成组）：展示状态微点、名称、Agent 标识、最新摘要与耗时，点击直接在中区新开并聚焦该 Subagent 的独立 Tab。
- 移除 Composer 底部旧的 `outputSource` 下拉过滤控件（已由右侧 `Subagent` Tab 与中区独立 Tab 取代）。

### 3. 右侧 `Subagent` Tab（拼写、显隐、排序）+ 中区独立 Tab 宽屏流

- **命名与拼写**：Tab 统一写作 **`Subagent`**（不带连字符，英文 `Subagent`，中文可保持 `Subagent` 或按 i18n 规范统一；禁止写作 `Sub-agent`）。
- **显隐门禁**：当 `state.subagents.length === 0` 时，**完全不渲染右侧 `Subagent` Tab**（右侧仅显示 `Issue/信息 | 变更 | 文件`）；仅当当前 Session 存在至少 1 个 Subagent 时才显示（有运行中项时附运行中计数微标）。
- **强制排序规则**（右侧列表与主消息流并行分组共用同一纯函数排序器）：
  1. **状态优先级**：`running` 永远排在最上方 → `waiting` / `queued` 次之 → `completed` / `failed` / `stopped` / `ended` 排在下方；**严禁按创建顺序排列**；
  2. **同状态内排序**：运行中按最近活跃/启动时间倒序；已结束按完成时间倒序；
  3. **焦点防跳动**：当用户正在中区 Tab 阅读某 Subagent 时，其状态由运行中变为已结束只在右侧列表平滑下沉，**不得关闭或强行切走当前中区 Tab**。
- **中区独立 Subagent Tab 内容**：
  - 复用 `SessionWorkspaceTabs` 的常驻 `hidden` 保活机制，不因切回 `会话` Tab 卸载消息流；
  - 顶部带极简状态条（状态微点 + Subagent 名 + Agent + 运行状态/耗时 + 「返回主会话」按钮）；
  - 主体直接复用 `AgentMessageStreamView` 传入该 `subagentId` 过滤结果，完整宽屏渲染其推理、工具调用与输出（只读，不挂底部 Composer）。

---

## 原型外既有功能保真清单（必须 100% 保留）

1. **右侧 `Issue / 信息` Tab 完整信息**：关联 Issue 时的 Issue 详情卡（标题、折叠描述、标签、跳转 Issue 详情）、运行参数卡、会话信息卡（Provider Session ID 一键复制、起止时间、累计处理时长、Token 五项消耗与缓存命中率、日志路径、**已完成态「打开原始会话」按钮**）。
2. **右侧 `变更` Tab 完整能力**：未提交变更 + 已提交历史时间轴、工作区基分支标签、分页加载、点击打开中区单文件 Diff / 提交全部更改 / 提交变更摘要、右键「打开文件」打开源文件查看器、失焦/聚焦 2s/5s 刷新与在途防重登记。
3. **右侧 `文件` Tab 完整能力**：Worktree 文件树（带变更着色徽标）、点击在中区打开 `SessionFileViewer`（3 秒静默签名刷新、Markdown 渲染预览 + Mermaid、图片/PDF/SVG 可视文件预览、HTML 系统浏览器外开）。
4. **常驻保活不卸载原则**：切 Tab（`会话` ↔ `Subagent` ↔ `终端` ↔ `文件` ↔ `变更`）必须使用 `hidden` 切换，**严禁卸载 `AgentSessionView` 或 xterm 实例**。
5. **完成态归档回看**：已完成 Issue 关联 Session 主区仍直接渲染 `AgentTuiArchiveMarkdownView` 归档回看，点击「打开原始会话」在工作区新开可关闭临时终端 Tab。

---

## 非目标

- 不在本任务重构全局 Issues、独立 PRs 或项目工作区（留给任务 4）。
- 不在本任务改动 `session-logs` 存储/清理或实现 WorkLog 工具组聚合/内联图片/HTML 原型卡（留给任务 5）。

---

## 原型对照

主原型：[2026-12-05-single-window-workbench.prototype.html](../../specs/2026-12-05-single-window-workbench.prototype.html)

| 原型位置 | 核对要点 |
| --- | --- |
| Session 顶栏（`#430`） | 去掉冗余名称/ID 栏，单行融合左侧 Tabs + 右侧 `ArrowLeftRight` 图标（运行中点击弹确认弹窗）+ `移至 Review ▾` + 右侧抽屉开关 |
| 切换到无 Subagent 的 Session（`#118`） | 右侧抽屉**完全不显示** `Subagent` Tab |
| `#430` 右侧 `Subagent` Tab | 运行中置顶（#4、#2 在前）、已完成沉底（#3、#1 在后）；点「模拟状态变化」动态重排且不打断当前阅读 |
| 点击任意 Subagent 卡片或右侧项 | 中区顶部新开可关闭独立 Tab 宽屏展示该 Subagent 执行流，主 `会话` Tab 始终仅展示主 Agent |

---

## 验收标准

1. 单元测试覆盖 `sortSubagents` 排序纯函数（运行中置顶、同态倒序、状态变化重排稳定性）以及 `Subagent` Tab 显隐判定。
2. 组件测试覆盖：单行顶栏移除冗余标题、`ArrowLeftRight` 运行中弹出确认框、主会话仅渲染主 Agent、点击 Subagent 在中区新开/切换/关闭独立 Tab、右侧变更/文件/Issue 既有交互无回归。
3. 跑通 `bash scripts/check-frontend-gates.sh`（如涉及 Rust 改动加 `check-rust-gates.sh`）与 `node scripts/check-doc-links.mjs`。

---

## 完成前必做的核对与校准清单

1. 逐条对照本任务文档核验实现差异，填写 `## 完成记录` 与 `## 计划校准`。
2. 同步校准 [任务 4 文档](./task-04-global-issues-prs-and-workspace.md) 与 [任务 5 文档](./task-05-storage-cleanup-and-stream-enhancements.md) 的 `## 当前基线`（写入新的顶栏结构、Subagent Tab 组件名、主消息流过滤方式及任何遗留项）。
3. 更新 [README.md](./README.md) 状态表：任务 3 标为 `已完成`，任务 4 标为 `可开始`。
4. 运行 `node scripts/check-doc-links.mjs` 与 `git status --short`。

---

## 计划校准

> 按 `README.md` §5 记录与原计划存在调整的 4 项事实与决策。

1. **单/多窗口 Subagent 方案统一，仅顶栏按模式区分**
   - **原计划**：明确单窗口主会话固定只看主 Agent、右侧按需显隐 `Subagent` Tab 与中区独立 Tab，未明确多窗口旧版（`AgentsActivity`）是否保留 Composer 旧 `outputSource` 下拉。
   - **实际情况**：经与用户确认，单窗口（`SingleWindowSessionsPane`）与多窗口旧版（`AgentsActivity`）统一升级为新 Subagent 方案——共同移除 [`AgentComposer`](../../../../src/features/agents/composer/agent-composer.tsx) / [`ComposerControls`](../../../../src/features/agents/composer/composer-controls.tsx) 旧 `outputSource` 下拉，主 `会话` Tab 固定使用 `projectMessageStream(state, "main", ...)`，共同启用 [`SubagentActivityGroupCard`](../../../../src/features/agents/message-stream/subagent-activity-card.tsx)、[`SessionSubagentPanel`](../../../../src/features/agents/session-side-panel/session-subagent-panel.tsx) 与 [`SessionSubagentTabView`](../../../../src/features/agents/session-workspace/session-subagent-tab-view.tsx)；**仅顶栏布局通过 `AgentsSessionPane.layoutMode?: "legacy" | "single-row"` 区分**（单窗口为 `"single-row"` 融合 40px 单行控制栏，多窗口默认 `"legacy"` 保留两行 `.agents-session-toolbar`）。
   - **原因**：避免维护两套 Subagent 数据过滤与 Composer 下拉分支，保持核心对话与导航心智一致。
   - **决策**：单/多窗口统一走 [`useSessionSubagentsState`](../../../../src/features/agents/session-pane/use-session-subagents-state.ts) 与 `JsonSessionWorkspaceHost`（[`session-workspace-pane.tsx`](../../../../src/features/agents/session-pane/session-workspace-pane.tsx)）单点流订阅。

2. **独立 Session 改名双入口（顶栏 `⋯` 弹窗 + 左侧列表内联/右键）**
   - **原计划**：在单窗口移除 `.agents-session-toolbar` 标题行后，独立 Session 改名保留在左侧列表内联/右键及顶栏右侧 `⋯` 菜单中，但未规定顶栏 `⋯` 点击后的具体 UI 承载。
   - **实际情况**：经与用户确认，采用双入口落地：
     - 顶栏右侧 `⋯` →「修改会话标题」弹出独立对话框 [`StandaloneSessionRenameDialog`](../../../../src/features/agents/session-pane/standalone-session-rename-dialog.tsx)（经 [`SessionTopbarActions`](../../../../src/features/agents/session-pane/session-topbar-actions.tsx) 触发）；
     - 左侧列表 [`SingleWindowSidebarSessionRow`](../../../../src/app/single-window/single-window-sidebar-session-row.tsx) / [`SidebarSessionTitleEditor`](../../../../src/app/single-window/single-window-sidebar-session-edit.tsx) 支持独立 Session（`issueId === null`）双击或右键 `ContextMenu`「修改会话标题」行内 `<Input>` 编辑，经 [`useSingleWindowSessionRename`](../../../../src/app/single-window/use-single-window-session-rename.ts) 提交并刷新。
   - **原因**：当左侧列表被筛选或滚动离开当前选中会话时，顶栏 `⋯` 弹窗仍能稳定完成改名。
   - **决策**：保留双入口，关联 Issue Session（`issueId !== null`）不触发重命名。

3. **中区 Subagent Tab 标识前缀与流单订阅复用**
   - **原计划**：原型示例使用 `sub:${subId}` 前缀，并提出由中区 Tab 复用 `AgentMessageStreamView`。
   - **实际情况**：生产类型 [`SessionWorkspaceSubagentTabKind`](../../../../src/features/agents/session-workspace/session-workspace-types.ts) 采用更语义化的 `` `subagent:${string}` ``，并由 `useSessionWorkspaceCache` 新增 `openSubagentIds`、`openSubagentTabForSession` 与 `closeWorkspaceTabForSession` 统一持久化在工作区缓存中；`JsonSessionWorkspaceHost` 单点调用 `useAgentMessageStream` 后经可选 `stream` prop 注入 `AgentSessionView` 并同步供给 `SessionSubagentTabView`，彻底避免双订阅重复调用 `readAgentTimeline`。
   - **原因**：与已有 `terminal:${number}` / `browser:${number}` 命名对称，且保证切回主会话与打开多个 Subagent Tab 时零冗余拉取。
   - **决策**：保持 `subagent:${string}` 与 `AgentSessionView.stream` 单点注入模式作为任务 4/5 基线。

4. **前端单文件体积与 lint 规则拆分调整**
   - **原计划**：直接在 `agent-message-cards.tsx`、`agents-session-pane.tsx`、`use-single-window-workbench.ts` 等现有文件内叠加改造。
   - **实际情况**：为严格满足 500/800 行门禁、白名单棘轮及禁用新增 `eslint-disable` / 原生表单元素规则，将普通工具卡片拆出至 [`tool-call-card.tsx`](../../../../src/features/agents/message-stream/tool-call-card.tsx)，将 Subagent 分组/行投影纯函数拆至 [`subagent-activity-rows.ts`](../../../../src/features/agents/message-stream/subagent-activity-rows.ts)，将耗时/状态映射下沉至 [`subagent-roster.ts`](../../../../src/features/agents/message-stream/subagent-roster.ts)，并将单行动作区、重命名弹窗、侧栏改名 hook 与列表行分别拆为独立组件文件（`use-single-window-workbench.ts` 保持 491 行、`agents-activity.tsx` 773 行、`use-session-workspace-cache.ts` 1321 ≤ 1368、`message-stream-reducer.ts` 982 ≤ 988）。
   - **原因**：遵守 `AGENTS.md` §5 门禁与 `frontend-large-component-splitting-rules.md`。
   - **决策**：保持按 UI 边界拆分的模块化布局，无 Rust 改动，所有 107 条跨 feature import 存量未新增 1 条。

## 完成记录

```text
日期：2026-12-05
状态：已完成
提交：
  - 3002733f980f64683e45db8f2802584e85b4091a（feat: 新增 Subagent 花名册元数据折叠与状态优先排序纯函数）
  - 63cb7a6891fe0a342c566c85a2cad24f30b7c0c0（feat: 主会话固定仅渲染主 Agent、升级 Subagent 卡片并移除旧来源下拉）
  - 2e71fd4c7c33cc630bb5434d4b28ed97e93431f6（feat: 新增右侧按需显隐 Subagent 列表与中区可关闭保活独立 Tab）
  - bf50f661463ce675c56be9a732001695d3fe92b9（feat: 单窗口融合 40px 单行 Session 顶栏并补齐双入口重命名）
  - 后续紧跟本轮双向文档校准 docs 提交
实际改动：
  - 花名册元数据与排序：扩展 SubagentStatus 与 SubagentRosterEntry 可选字段（message-stream-types.ts）；新增 subagent-roster.ts（getSubagentStatusPriority、resolveSubagentStatus、sortSubagents、buildSortedSubagentItems、shouldShowSubagentSidePanelTab、formatSubagentElapsed、SUBAGENT_STATUS_I18N_KEY、getSubagentStatusDotClass）；扩展 output-source.ts 的 foldSubagentRoster 与 nextSubagentOrder 并在 message-stream-reducer.ts 的 HYDRATE/turn_canceled/EVENT(timeline) 传入单调序位与有效时间戳。
  - 主会话纯净与 Subagent 卡片：新增 subagent-activity-rows.ts、subagent-activity-card.tsx（SubagentActivityGroupCard）与 tool-call-card.tsx；agent-session-view.tsx 拆出 ConnectedAgentSessionView/AgentSessionViewInner 支持可选 stream 复用并固定传入 "main" 投影；彻底移除 agent-composer.tsx、composer-controls.tsx、composer-types.ts 与 composer.css 的旧 outputSource 下拉与样式。
  - 右侧 Subagent 导航与中区独立 Tab：扩展 session-workspace-types.ts（SessionWorkspaceSubagentTabKind、SessionSidePanelTab 加入 "subagent"）与 use-session-workspace-cache.ts（openSubagentIds、openSubagentTabForSession、closeWorkspaceTabForSession）；新增 session-subagent-tab-view.tsx、session-subagent-panel.tsx、use-session-subagents-state.ts；更新 session-workspace-tabs.tsx、session-workspace-pane.tsx（JsonSessionWorkspaceHost）、session-side-panel.tsx（shouldShowSubagentSidePanelTab 门禁与回退 issue）、single-window-sessions-pane.tsx 与 agents-activity.tsx；补齐 session-shell.css / session-side-panel.css / message-stream.css。
  - 40px 单行融合顶栏与双入口重命名：新增 session-topbar-actions.tsx（SessionTopbarActions，含生命周期拆分按钮、独立 Session ⋯ 菜单与 PanelRight 抽屉开关）、standalone-session-rename-dialog.tsx；session-display-mode-switch.tsx 补充 Tooltip 并完整保留 ArrowLeftRight 与运行中确认弹窗；session-workspace-tabs.tsx 新增 singleRowTopbar/rightActions；agents-session-pane.tsx 新增 layoutMode?: "legacy" | "single-row"（SingleWindowSessionsPane 传 "single-row"，旧多窗口默认 "legacy"）；新增 single-window-sidebar-session-row.tsx、single-window-sidebar-session-edit.tsx、use-single-window-session-rename.ts 接入 SingleWindowSidebar 与 SingleWindowWorkbenchApp；补齐 zh/en 双语 i18n 与测试。
验证命令与结果：
  - 分票红测与实现：4 张 ticket 均先跑通红测再 TDD 转绿，每票提交前均通过独立双轴 /code-review（Standards + Spec 全通过）。
  - bash scripts/check-frontend-gates.sh --from 5275775d：通过（format、lint 0 error / 107 存量 0 新增跨 feature 依赖、typecheck、file-size 无违规、test-case-deletions 无净删、css-reduced-motion 0 违规、doc-links 161 文件 0 断链、全量 pnpm test 256 test files / 2970 tests passed）。
  - node scripts/check-doc-links.mjs：通过（0 断链）。
  - 未运行项：pnpm test:browser（未修改 *.browser.test.tsx）、pnpm build（未修改依赖/构建配置）、bash scripts/check-rust-gates.sh（未修改 src-tauri/）。
原型场景对照：
  - Session 顶栏（#430）：单窗口模式移除冗余名称/ID 栏，40px 单行融合左侧 Tabs（会话 / Subagent / 终端 / 浏览器 / 文件 / 变更 + +）与右侧 ArrowLeftRight 切换图标（运行中点击弹确认弹窗）+ 移至 Review ▾ / 标记完成 ▾（或独立 Session ⋯ 菜单）+ PanelRight 抽屉开关，对齐原型。
  - 无 Subagent 会话（#118）：右侧 SessionSidePanel 完全不渲染 Subagent Tab，且 activeTab="subagent" 自动回退 issue，对齐原型。
  - 右侧 Subagent Tab（#430）：运行中置顶、等待/排队次之、已结束沉底；动态状态变化后平滑重排且中区当前激活 Tab 不关闭不跳走，对齐原型。
  - 点击 Subagent 卡片或右侧项：在中区新开可关闭独立 Tab（hidden 保活），顶部状态条+「返回主会话」+ 只读子流，主会话始终仅展示主 Agent，对齐原型。
与原计划的差异：
  - 详见上方「计划校准」4 条（单/多窗口统一 Subagent 升级、顶栏 ⋯ 重命名弹窗与左侧内联/右键双入口、subagent:${string} 前缀与 stream 单订阅复用、按门禁拆分独立子模块）。
对后续任务的影响：
  - 任务 4：SingleWindowSessionsPane 已切换为 layoutMode="single-row"，左侧边栏已拆出 SingleWindowSidebarSessionRow 与 SidebarSessionTitleEditor 支持独立 Session 双击/右键改名；useSingleWindowWorkbench 仍为 491 行，任务 4 扩展工作区/全局视图状态时应继续保持独立 hook 拆分或控制在 500 行内。
  - 任务 5：AgentSessionView 主流已固定 projectMessageStream(state, "main", ...)，主消息流中的连续 collab_agent / sub_agent 已由 groupMainStreamSubagentBlocks 聚合为 SubagentActivityGroupCard（不再按普通 ToolCallCard 渲染）；任务 5 实现同轮连续工具 WorkLog 折叠时应跳过或保持与 SubagentActivityGroupCard 分块兼容，且 SessionSubagentTabView 复用 AgentMessageStreamView 时可自动继承消息流渲染增强。
已同步更新的后续文档：
  - docs/superpowers/plans/single-window-workbench/README.md（任务 3 → 已完成，任务 4 → 可开始，更新顶部状态与阶段核对）
  - docs/superpowers/plans/single-window-workbench/task-04-global-issues-prs-and-workspace.md（更新当前基线）
  - docs/superpowers/plans/single-window-workbench/task-05-storage-cleanup-and-stream-enhancements.md（更新当前基线）
未完成项及承接任务：
  - 无任务 3 遗留项；全局 Issues / 独立 PRs / 工作区三合一深化由任务 4 承接；存储瘦身与 WorkLog / 内联图片 / HTML 原型预览卡由任务 5 承接。
```
