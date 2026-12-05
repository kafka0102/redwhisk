# 任务 3：Session 单行顶栏重构、主 Agent 纯净流与 Subagent 独立 Tab

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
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
- [`src/features/agents/session-workspace/session-display-mode-switch.tsx`](../../../../src/features/agents/session-workspace/session-display-mode-switch.tsx)（`ArrowLeftRight` 图标切换 + 运行中确认弹窗）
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
    1. **展示形式切换图标**：严格复用既有 [`SessionDisplayModeSwitch`](../../../../src/features/agents/session-workspace/session-display-mode-switch.tsx)（`ArrowLeftRight` 双向切换图标 + Tooltip「切换为终端视图 / 切换为消息视图」+ 运行中确认弹窗），**禁止改成 `JSON | TUI` 生涩文字分段**；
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

（待执行 Agent 填写）

## 完成记录

```text
日期：
状态：
提交：
实际改动：
验证命令与结果：
原型场景对照：
与原计划的差异：
对后续任务的影响：
已同步更新的后续文档：
未完成项及承接任务：
```
