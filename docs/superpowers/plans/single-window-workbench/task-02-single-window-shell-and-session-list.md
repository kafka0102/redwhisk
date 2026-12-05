# 任务 2：单窗口主壳、左侧边栏、Draft 流程与 Agent/Model 联合下拉

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
| 依赖 | [任务 1](./task-01-window-mode-and-unified-settings.md) |
| 直接后续 | [任务 3](./task-03-session-topbar-and-subagent-tabs.md)、[任务 4](./task-04-global-issues-prs-and-workspace.md) |
| 最近更新 | 2026-12-05 |
| 总计划 | [README](./README.md) |

---

## 目标

1. 落地**方案 A 单窗口工作台主壳**，并将 `window_mode` 未配置时的默认值正式切为 `'single'`（保留 `'multi'` 经统一设置页切换并重启生效）。
2. 实现左侧边栏完整交互：顶部低调 `All ▾` 项目下拉 + 右侧 `+` 下方项目选择下拉（搜索框在列表下方）+ `运行中 / Review / 已完成` 三态 Tab + 跨项目 Session 列表 + 底部 4 个平级入口（`Issues / PRs / 工作区 / 设置`）。
3. 实现**未运行的新建 Session（Draft）不出现在左侧列表**的流程，发送首条消息启动运行后再入列。
4. 将 Session 底部 Composer 的 Agent/模型选择升级为**对标 T3 Code 的双栏联合下拉选择器**（一期：Draft 态全放开选任意 Agent + Model；已有会话放开同 Agent 切模型）。

---

## 当前基线

> 开工前务必核对任务 1 的「完成记录」「计划校准」以及本节最新更新内容。

- **任务 1 已落地基线（已验证并提交：`91c1cc17`、`53d90560`、`a171c3b8`）**：
  - **SQLite 与后端命令**：
    - 迁移 [`src-tauri/migrations/0070_app_preferences.sql`](../../../../src-tauri/migrations/0070_app_preferences.sql) 与仓储 [`src-tauri/src/db/app_preferences_repository.rs`](../../../../src-tauri/src/db/app_preferences_repository.rs)（`app_preferences` 表，`window_mode` 键）。
    - DTO [`src-tauri/src/types/window_mode.rs`](../../../../src-tauri/src/types/window_mode.rs)（`WindowMode`、`WindowModeState`、`SetWindowModeInput`）与命令 [`src-tauri/src/features/settings/window_mode_commands.rs`](../../../../src-tauri/src/features/settings/window_mode_commands.rs)（`get_window_mode`、`set_window_mode`、`restart_app`、`read_saved_window_mode_for_startup`）。
    - **任务 2 默认值切为 `'single'` 的精确改动点**：
      1. `src-tauri/src/features/settings/window_mode_commands.rs`：`get_window_mode_in_data_dir` 与 `read_saved_window_mode_for_startup` 中未配置记录的 `.unwrap_or(WindowMode::Multi)` 切为 `WindowMode::Single`；
      2. `src-tauri/src/app_state.rs`：`AppState::new` 默认 `running_window_mode` 与 `setup` 回退保持对齐；
      3. `src/shared/commands/app-commands.ts`：`getInitialWindowMode()` 缺省回退由 `"multi"` 切为 `"single"`；
      4. `src/shared/window-mode/use-window-mode.ts`：`DEFAULT_WINDOW_MODE_CONTEXT` 按需对齐。
    - 后端单窗口运行态保护（`open_project` 切项目不杀其他项目运行态、`WindowEvent::Destroyed` 仅 `"main"` 销毁清理全部运行态、`open_monitored_agent_session` 直指 `"main"` 窗口）及多窗口项目保存越权校验（`projectWindowScopeMismatch`）均已到位。
  - **前端窗口模式状态与命令**：
    - 命令与镜像 [`src/shared/commands/app-commands.ts`](../../../../src/shared/commands/app-commands.ts)：导出 `WindowMode`、`WindowModeState`、`SetWindowModeInput`、`WINDOW_MODE_STORAGE_KEY`（`"redwhisk.window-mode"`）、`getWindowMode`、`setWindowMode`、`restartApp`、`getInitialWindowMode`、`writeWindowModeMirror`。
    - 共享 Context [`src/shared/window-mode/window-mode-context.tsx`](../../../../src/shared/window-mode/window-mode-context.tsx) 与 [`src/shared/window-mode/use-window-mode.ts`](../../../../src/shared/window-mode/use-window-mode.ts)：`WindowModeProvider` 已挂载在 [`src/app/app.tsx`](../../../../src/app/app.tsx) 顶层（位于 `<I18nProvider>` 内、`ProjectApp` 外）；`useWindowMode()` 返回 `{ runningWindowMode, savedWindowMode, hasPendingRestart, isSaving, errorMessage, selectWindowMode, undoWindowMode, restartApplication }`。任务 2 可直接在 `App` 顶层读取 `runningWindowMode` 分流 `SingleWindowWorkbenchApp` / `LegacyProjectApp`。
  - **统一设置页与共享组件**：
    - 入口组件 [`src/features/settings/unified-settings-activity.tsx`](../../../../src/features/settings/unified-settings-activity.tsx)，类型见 [`src/features/settings/unified-settings-types.ts`](../../../../src/features/settings/unified-settings-types.ts)：
      ```ts
      interface UnifiedSettingsActivityProps {
        activeSection?: UnifiedSettingsSection; // 默认 "general"
        onSectionChange?: (section: UnifiedSettingsSection) => void;
        activeProject?: ProjectSummary | null;  // 默认 null，完整支持无项目空态
        projects?: ProjectSummary[];            // 单窗口模式用于项目组顶部下拉切换
        onProjectUpdated?: (project: ProjectSummary) => void;
        runningWindowMode?: WindowMode;         // 缺省自动读取 useWindowMode().runningWindowMode
      }
      ```
    - 旧 `global-settings-activity.tsx` 与 `project-settings-activity.tsx` 已删除；多窗口 `AppShell` 已收敛为底部单一 `Bolt` 设置入口并支持 `hasPendingRestart` 圆点提示；项目色点纯函数已下沉至 [`src/shared/project/project-icon-color.ts`](../../../../src/shared/project/project-icon-color.ts) 供跨 feature 复用。
    - 任务 1 确认 `ProjectHome` 保持多窗口原有流程不加设置入口，单窗口无项目启动直接进入工作台并点击左下角 `Bolt` 打开 `UnifiedSettingsActivity`（无项目空态已就绪，任务 2 无顺延遗留项）。
- 现有入口与会话源码：
  - [`src/app/app.tsx`](../../../../src/app/app.tsx)（`ProjectApp`、项目列表加载、URL `?projectId=`）
  - [`src/features/agents/agents-activity.tsx`](../../../../src/features/agents/agents-activity.tsx)（单项目会话列表、LRU 缓存池 `MAX_CACHED_SESSION_VIEWS = 5`）
  - [`src/features/agents/session-list/agents-session-list.tsx`](../../../../src/features/agents/session-list/agents-session-list.tsx)
  - [`src/features/agents/composer/composer-controls.tsx`](../../../../src/features/agents/composer/composer-controls.tsx)
  - [`src/shared/agent-models/agent-model-combobox.tsx`](../../../../src/shared/agent-models/agent-model-combobox.tsx)（既有 `ModelCatalog`、OpenCode `costTier` 筛选、强制刷新、手动输入）
  - [`src-tauri/src/features/agent_session/commands.rs`](../../../../src-tauri/src/features/agent_session/commands.rs)（`list_agent_sessions`、独立会话创建与首条消息启动）
  - [`src-tauri/src/features/agent_session/session_monitor_commands.rs`](../../../../src-tauri/src/features/agent_session/session_monitor_commands.rs)（参考跨项目聚合查询实现）

---

## 本任务范围

### 1. 跨项目 Session 列表后端接口与默认单窗口模式激活

- 将 `window_mode` 默认值正式设为 `'single'`（老用户已显式存过 `'multi'` 的保持不变）。
- 扩展/新增跨项目 Session 列表命令（支持 `projectId?: number | null`，传 `null` 返回所有未移除项目的 Session 聚合列表，每条附带 `projectId`、`projectName`、`projectColor`、`issueStatus`、`sessionStatus`、`agentType`、`model`、`title`、最新更新时间），与现有单项目查询共用同一底层投影逻辑；同步更新 Rust/TS DTO 与 [`tauri-contract.md`](../../../architecture-design/tauri-contract.md)。
- 单窗口模式下，收到 `open-agent-session`（如从 Session Monitor 浮窗或通知点击跳转）时，主窗口直接切到 `sessions` 视图、按状态切到对应三态 Tab 并选中目标 Session。

### 2. 单窗口主壳（`SingleWindowWorkbenchApp`）与左侧边栏

在 [`src/app/app.tsx`](../../../../src/app/app.tsx) 顶层按启动期 `runningWindowMode` 分流：`'multi'` 走既有 `LegacyProjectApp`，`'single'` 走新建 `SingleWindowWorkbenchApp`。

左侧边栏（默认宽度 `260px`，支持拖拽调宽）严格对齐原型：

- **顶部项目选择器（`All ▾`）**：
  - 默认展示 `All`，视觉呈低调按钮态（无厚重下拉边框，Hover 显 `--color-surface-muted`）；
  - 点击展开 Popover 下拉菜单：上方为 `All` + 全部未移除项目（带项目色点）+ 「添加项目…」，底部为项目搜索框；
  - 选中单个项目后同步更新 `anchoredProjectId`（供工作区与设置页默认锚定）。
- **右侧 `+` 新建 Session 图标**：
  - 若当前选中单个项目：直接在中区打开该项目的本地 Draft 新建视图；
  - 若当前选中 `All`：**不弹居中模态框**，直接在 `+` 正下方展开轻量 Popover 下拉菜单：**上方从上往下直接展示项目列表，项目列表最下方提供关键词搜索框**（输入即过滤，支持上下键与回车选择），选定后中区打开该项目的本地 Draft 视图。
- **三态状态 Tab（替代「运行中 / 已归档」折叠分组）**：
  - 项目选择器正下方放置三态分段 Tab：**`运行中` · `Review` · `已完成`**（配状态微点 `--color-lane-{running,review,completed}-marker` 与当前过滤范围内的数量）；
  - 状态映射规则清晰一致：
    - 关联 Issue 的 Session：跟随 Issue 状态（`running` → 运行中、`review` → Review、`completed` → 已完成）；
    - 独立 Session（`issue_id IS NULL`）：活跃/运行/等待归入 `运行中`，已结束/归档归入 `已完成`（如支持独立 Session 标记完成则同步归位，保持与现有状态机一致）。
  - `All` 态下每条 Session 展示极简项目色点与项目短名；选中单个项目时隐藏冗余项目名。
- **底部 4 个纯图标主入口（对齐 T3 Code）**：
  - `Issues`、`PRs`、`工作区`、`设置` 在最底部**同一行等距排列为 4 个纯图标按钮**，无文字、无数量角标（左侧不显示 Issue/PR 数量），仅用 `title`/`aria-label` 提供名称，选中态为底色高亮；`工作区` 的锚定项目名只放在悬停提示里：
    - `设置` 图标必须沿用 `app-shell.tsx` 现有项目设置的 lucide `Bolt`（六边形+圆心），禁止使用太阳/齿轮形图标；
    - 点击 `设置` 直接渲染任务 1 完成的 `UnifiedSettingsActivity`（存在待重启窗口模式变更时仅在设置图标右上角显示一个小圆点）；
    - 点击 `Issues` / `PRs` / `工作区` 切入对应主区视图（任务 2 阶段可先挂载现有单项目组件配合当前锚定项目作为可运行过渡，完整全局 Issues、独立 PRs 拆出与工作区三合一由**任务 4** 深化）。

### 3. 本地 Draft 流程（未运行前绝不入左侧列表）

- 新建 Session 未发送首条消息前仅作为前端内存态 `draftSession`（含 `projectId`、`agentProfileId`、`model`、`worktreeMode: "worktree" | "current"`、`baseBranch`），**绝不插入左侧 Session 列表，也不提前写入 SQLite `agent_sessions`**。
- Draft 态中区顶栏仅展示目标项目徽标 + 工作目录模式切换（`Worktree` / `当前分支`），不展示空右侧抽屉。
- 用户在底部 Composer 输入并发送首条消息时，调用后端创建并启动独立 Session、发送首条消息，成功后清除 `draftSession`、将新 Session 插入左侧「运行中」顶部并切入标准 Session 视图。
- 若未发消息即点击左侧已有 Session，平滑切走且不污染左侧列表。

### 4. Composer 双栏「Agent + 模型」联合下拉选择器（一期）

- 复刻 T3 Code `ProviderModelPicker` 交互体验，融合现有 `AgentProfile` 选择与 [`AgentModelCombobox`](../../../../src/shared/agent-models/agent-model-combobox.tsx)：
  - 触发器位于 Composer 左下角：`[ 图标 Agent名称 · modelId ▾ ]`；
  - 向上弹出双栏 Popover：
    - **左栏**：按全应用「智能体显示顺序」列出全部已启用的 Agent Profile；
    - **右栏**：模型搜索框 + OpenCode 等 `costTier` 筛选（全部/免费/收费）+ 刷新目录按钮 + 模型 ID 原文列表（严格遵守 `ADR-0042` 展示模型 ID 原文）+ 支持手动输入自定义模型 ID；
  - **一期行为边界**：
    - Draft 草稿态：自由同时选择任意已启用 Agent Profile 与任意 Model；
    - 已有会话态：允许在当前 Agent 下切换模型（复用既有会话内切模型能力）；其余不同 Agent Profile 显示为不可跨切态并 Tooltip 说明原因（跨 Provider Handoff 属后续独立计划，不在本 5 任务范围内）。

---

## 原型外既有功能保真清单（必须 100% 保留）

1. **多窗口旧版完全不受破坏**：`window_mode === "multi"` 时仍完整运行既有 `LegacyProjectApp` + 统一设置页。
2. **添加/打开项目流程**：项目下拉中的「添加项目…」必须复用既有 `CreateProjectDialog`（含仓库路径校验、Worktree 位置/初始化命令、Issue 来源模式）。
3. **独立 Session 全部既有能力**：列表中标题内联改名与锁定（`title_source = 'user'`）、删除确认框（默认勾选清理托管 Worktree + running turn 拒绝删除保护）、Session 输入草稿按 Session 隔离保留。
4. **消息流与 Composer 既有能力**：Turn 插入（Codex/Antigravity/Grok）与排队追问（Claude/OpenCode/DeepSeek）、权限审批卡片（`PermissionCard`）、附件上传与粘贴、消息流与 TUI 返回滚动位置记忆、LRU 实例保活池（running 会话免疫淘汰，切 Session 不卸载 xterm 或重放消息流）。
5. **模型目录规则（`CONTEXT.md`「模型目录」）**：5 家 Agent 探测、120s TTL 缓存、`forceRefresh`、内置回退目录与 `wireModel`/原文 ID 展示规则不得破坏。

---

## 非目标

- 不在本任务重构 Session 顶部单行工作区控制栏或实现 Subagent 中区开 Tab（留给任务 3）。
- 不在本任务实现跨项目全局 Issues/PRs 聚合查询与工作区三合一完整改造（留给任务 4）。
- 不在本任务实现已有会话的跨 Provider（Codex ↔ Claude）Handoff 切换。

---

## 原型对照

主原型：[2026-12-05-single-window-workbench.prototype.html](../../specs/2026-12-05-single-window-workbench.prototype.html)

| 原型位置 | 核对要点 |
| --- | --- |
| 左上角 `All ▾` 按钮与下拉 | 低调无厚重边框、Hover 显底色、下拉包含 `All` + 项目列表 + 底部搜索框 |
| 右上角 `+` 下拉与 Draft 流程 | `All` 态在 `+` 正下方弹出（列表在上、搜索框在下）；选中项目进入 Draft 时左侧列表**不出现**占位项；发消息后立刻入列「运行中」顶部 |
| 三态 Tab + 底部 4 项 | `运行中 / Review / 已完成` 带状态点与计数；底部 `Issues / PRs / 工作区 / 设置` 为同一行 4 个纯图标按钮，无文字与数量 |
| Composer 左下角联合下拉 | 向上弹出双栏 Popover（左 Agent / 右模型搜索与列表），选用后触发器实时更新 |

---

## 验收标准

1. Rust 测试覆盖跨项目 Session 列表查询（`projectId = None` 排除已移除项目、`projectId = Some(id)` 行为不变）、`window_mode` 默认 `'single'`。
2. 前端测试覆盖：`All` / 单项目切换过滤、`+` 下方下拉搜索选项目、Draft 未发送不出现在左侧列表且发送后入列、三态 Tab 过滤、双栏 `Agent + Model` 联合下拉在 Draft 与已有会话态的行为。
3. 跑通 `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh`、`node scripts/check-doc-links.mjs`。

---

## 完成前必做的核对与校准清单

1. 对照本任务文档逐条检查差异，填写下方 `## 完成记录` 与 `## 计划校准`。
2. 同步更新 [任务 3 文档](./task-03-session-topbar-and-subagent-tabs.md) 与 [任务 4 文档](./task-04-global-issues-prs-and-workspace.md) 的 `## 当前基线`（写入实际的单窗口 Shell 组件路径、跨项目 Session 状态管理方式、锚定项目上下文 `anchoredProjectId` 传递方式及任何遗留项）。
3. 更新 [README.md](./README.md) 状态表：任务 2 标为 `已完成`，任务 3 标为 `可开始`。
4. 跑 `node scripts/check-doc-links.mjs` 与 `git status --short`。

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
