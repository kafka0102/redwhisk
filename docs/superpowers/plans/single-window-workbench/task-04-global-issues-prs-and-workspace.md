# 任务 4：全局 Issues、独立 PRs 与工作区三合一（代码 / 分支 / 终端）

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
| 依赖 | [任务 2](./task-02-single-window-shell-and-session-list.md)、[任务 3](./task-03-session-topbar-and-subagent-tabs.md) |
| 直接后续 | [任务 5](./task-05-storage-cleanup-and-stream-enhancements.md) |
| 最近更新 | 2026-12-05 |
| 总计划 | [README](./README.md) |

---

## 目标

1. 将单窗口底栏的 **`Issues`** 与 **`PRs`** 升级为独立的全局一等视图（支持 `All` 跨项目聚合与单项目自动过滤，PR 与 Issue 彻底拆开）。
2. 落地**项目工作区三合一（`代码 | 分支 | 终端`）**及全局 `⌘K` 跨项目速达面板：
   - 冷启动尚未选定任何项目时，进入工作区先由用户选择项目，**绝不提前盲载所有项目的终端**；
   - **零冗余文本**：顶栏已有项目名时，子面板标题绝不再重复项目名；
   - **100% 保持与现有 `ProjectTerminalsActivity`、`ChangesActivity`、`CodeActivity` 功能与展示效果完全一致**。

---

## 当前基线

> 开工前务必先读任务 2、任务 3 的「完成记录」与「计划校准」。

- **任务 2 已落地基线（已验证并提交：`0e91b2e1`、`60b0df45`、`bd88e39c`、`39637f3c`）**：
  - **单窗口过渡视图与壳状态传递**：
    - 过渡视图组件 [`src/app/single-window/single-window-transitional-views.tsx`](../../../../src/app/single-window/single-window-transitional-views.tsx) 当前承接 `activeView` 为 `"issues" | "prs" | "workspace"` 时的可运行过渡（含单项目 `IssuesActivity`、独立 `ChangeRequestPanel` 与 `CodeActivity` / `ChangesActivity` / `ProjectTerminalsActivity` 懒加载切换）。
    - 状态编排 [`src/app/single-window/use-single-window-workbench.ts`](../../../../src/app/single-window/use-single-window-workbench.ts)（当前 **491 行**，接近 500 行上限，任务 4 新增编排逻辑须拆出独立 hook）内部维护 `anchoredProjectId` / `draftSession`，对外返回并由主壳 [`src/app/single-window/single-window-workbench-app.tsx`](../../../../src/app/single-window/single-window-workbench-app.tsx) 向 `SingleWindowSidebar` / `SingleWindowTransitionalViews` / `UnifiedSettingsActivity` 透传派生后的 `anchoredProject: ProjectSummary | null`（`SingleWindowTransitionalViews` 内部再经 `anchoredProject?.id ?? null` 取得当前锚定项目 id），并同步提供 `projectScope`、`activeView`、`workspaceTab`、`requestedIssue`、`projectTerminalsStateByProjectId` 与 `openSettingsSection` 状态传递；切到某单项目、打开某 Session 或从过渡页选项目时均会更新 `anchoredProjectId`。
    - **冷启动未选项目保护已占位**：当 `anchoredProjectId === null` 时，进入 `issues` / `prs` / `workspace` 过渡视图仅展示项目选择引导列表，**不会挂载 `ProjectTerminalsActivity` 也不会触发 `ensureProjectTerminals`**；任务 4 在深化工作区三合一与 `All` 全局 Issues/PRs 时须延续该冷启动按需加载约束。
  - **跨项目后端查询对照参考**：
    - [`src-tauri/src/features/agent_session/cross_project_list.rs`](../../../../src-tauri/src/features/agent_session/cross_project_list.rs) 已落地 `list_agent_sessions(project_id: Option<i64>)` 跨项目聚合查询（`Some(id)` 保持单项目原行为与错误语义，`None` 聚合全部未移除项目并补充 `projectName`；前端项目色点统一复用 [`src/shared/project/project-icon-color.ts`](../../../../src/shared/project/project-icon-color.ts) 的 `getProjectIconColor`，不冗余存色），任务 4 扩展 `list_issues` 与 `list_change_requests` 时可直接对照该契约与拆分模式。
- **任务 3 已落地基线（已验证并提交：`3002733f`、`63cb7a68`、`2e71fd4c`、`bf50f661`）**：
  - **单窗口 Session 单行顶栏与双入口改名**：
    - [`SingleWindowSessionsPane`](../../../../src/features/agents/single-window/single-window-sessions-pane.tsx) 已启用 `AgentsSessionPane` 的 `layoutMode="single-row"`，移除 `.agents-session-toolbar` 标题行，将 `SessionDisplayModeSwitch`（`ArrowLeftRight` + 运行中确认弹窗）与 [`SessionTopbarActions`](../../../../src/features/agents/session-pane/session-topbar-actions.tsx)（生命周期拆分按钮 / 独立 Session `⋯` + [`StandaloneSessionRenameDialog`](../../../../src/features/agents/session-pane/standalone-session-rename-dialog.tsx) / `PanelRight` 抽屉开关）融合进 [`SessionWorkspaceTabs`](../../../../src/features/agents/session-workspace/session-workspace-tabs.tsx) 的 40px 单行顶栏（`singleRowTopbar` + `rightActions`）。
    - [`SingleWindowSidebar`](../../../../src/app/single-window/single-window-sidebar.tsx) 接受可选 `onRenameSession?: (sessionId: number, title: string) => Promise<void>`，通过 [`SingleWindowSidebarSessionRow`](../../../../src/app/single-window/single-window-sidebar-session-row.tsx) 与 [`SidebarSessionTitleEditor`](../../../../src/app/single-window/single-window-sidebar-session-edit.tsx)（配合 [`useSingleWindowSessionRename`](../../../../src/app/single-window/use-single-window-session-rename.ts)）为独立 Session（`issueId === null`）提供双击/右键内联改名。
  - **Session 工具与 Subagent 标签状态来源（供工作区「Session 终端」读取参考）**：
    - 各 Session 打开的临时/原始会话终端仍由 [`useSessionToolTabs`](../../../../src/features/agents/use-session-tool-tabs.ts) 的 `terminalPanelStateBySessionId` 维护（模块级 store `terminalPanelStateBySessionIdStore` 保活）；`SessionWorkspaceTabKind` 已扩展 `SessionWorkspaceSubagentTabKind`（`` `subagent:${string}` ``），由 [`useSessionWorkspaceCache`](../../../../src/features/agents/session-workspace/use-session-workspace-cache.ts) 的 `openSubagentIds`、`openSubagentTabForSession`、`closeWorkspaceTabForSession` 与 [`useSessionSubagentsState`](../../../../src/features/agents/session-pane/use-session-subagents-state.ts) 协同管理。
    - 多窗口与单窗口统一走 `JsonSessionWorkspaceHost`（[`session-workspace-pane.tsx`](../../../../src/features/agents/session-pane/session-workspace-pane.tsx)）单订阅与 [`SessionSidePanel`](../../../../src/features/agents/session-side-panel/session-side-panel.tsx) 按需显隐 `Subagent` Tab（[`session-subagent-panel.tsx`](../../../../src/features/agents/session-side-panel/session-subagent-panel.tsx)），均无新增跨 feature 依赖。

核心源码参考：

- Issues & PRs：
  - [`src/features/issues/issues-activity.tsx`](../../../../src/features/issues/issues-activity.tsx)、[`issues-activity-board.tsx`](../../../../src/features/issues/issues-activity-board.tsx)
  - [`src-tauri/src/features/issue/commands.rs`](../../../../src-tauri/src/features/issue/commands.rs)（`list_issues`）
  - [`src-tauri/src/features/change_request/`](../../../../src-tauri/src/features/change_request/)（PR/MR 列表、详情与合并命令）
- 项目终端：
  - [`src/features/terminals/project-terminals-activity.tsx`](../../../../src/features/terminals/project-terminals-activity.tsx)（持久化终端卡片、编辑名称/目录/启动命令弹窗、删除、底部快捷命令状态栏、`ensureProjectTerminals`）
- 分支与变更：
  - [`src/features/changes/changes-activity.tsx`](../../../../src/features/changes/changes-activity.tsx)（`WorkspaceShell`、分支下拉、`ChangesBranchMoreMenu`、`CodeWorkspaceChangesView`、`DiffViewer` / `MultiDiffViewer`）
- 代码工作区：
  - [`src/features/code/code-activity.tsx`](../../../../src/features/code/code-activity.tsx)（`WorkspaceShell`、分支下拉、文件树/搜索互斥切换、多 Tab 编辑器、面包屑含编辑开关/Markdown 预览/HTML 外开、TS/JS 语言智能）

---

## 本任务范围

### 1. 跨项目后端查询（Issues & PRs & Session 终端汇总）

- 扩展 `list_issues` 与 `list_change_requests` 支持可选 `projectId?: number | null`：
  - 传入具体 `projectId`：行为与现有完全一致（保证多窗口旧版零破坏）；
  - 传 `null`（`All` 全局态）：返回所有未移除项目的聚合记录，每条附带 `projectId`、`projectName`、`projectColor`。
- 提供当前项目下活跃 Session 已打开终端的查询能力（供工作区「终端」的 `Session 终端` 折叠面板读取；前端已持有活跃 Session 终端列表时可直连共享状态，避免重复建 PTY）。
- 同步 Rust/TS DTO 与 [`tauri-contract.md`](../../../architecture-design/tauri-contract.md)。

### 2. 全局 `Issues` 与独立 `PRs` 一等视图（单窗口模式）

- **独立 `PRs` 入口**：单窗口模式下点击左侧底栏 `PRs` 直接渲染独立 `ChangeRequestPanel`（列表 + 详情 + 刷新 + 合并门禁 + 关联 Issue 跳转），不再挂在 Issues 页内部 Tab 下；点击 `Issues` 专注于 Issue 看板/列表/详情（多窗口旧版仍维持原有 `Issues | Pull requests` 兼容）。
- **`All` 态跨项目体验**：
  - Issue 看板与列表卡片附极简项目色点与项目短名；从 Issue 点击「启动 Agent」创建的 Session 自动挂载到该 Issue 所属项目并跳入执行；
  - `All` 态点击「新建 Issue」时在新建页顶部提供项目选择器，单项目态自动锁定当前项目。

### 3. 项目工作区三合一（`代码 | 分支 | 终端`）与冷启动按需加载

- **顶部唯一控制栏（零冗余文本）**：
  - 左侧：紧凑项目切换下拉 `[ ● redwhisk ▾ ]`（`All` 态时默认自动锚定当前正在查看的 Session 所属项目；切换项目即刻切换工作区目标）；
  - 右侧：三态分段切换 `[ 代码 | 分支 | 终端 ]`；
  - 全局快捷键 `⌘K`（`Cmd/Ctrl+K`）：弹出轻量「跨项目工具速达」面板，按项目一行直达 `代码 / 分支 / 终端`。
- **冷启动未选项目逻辑（关键要求）**：
  - 当左上角为 `All` 且尚未选中/运行任何 Session（`anchoredProjectId === null`）时，点击「工作区」展示极简「选择项目」列表（不自动挑第一个项目、**不自动触发任何项目的 `ensureProjectTerminals`**）；
  - 当用户明确点选某项目进入其工作区（尤其是进入其「终端」）时，才按需触发 `ensureProjectTerminals` 加载该项目保存的全部持久化终端。
- **终端子视图（双折叠面板 + 100% 保留原有能力）**：
  - 左侧栏改为两个**可折叠面板**（无多余项目名副标）：
    1. **`项目终端 (N)`**（可折叠，标题行右侧带 `+` 新建按钮）：完整保留 [`ProjectTerminalsActivity`](../../../../src/features/terminals/project-terminals-activity.tsx) 的全部能力——每条持久化终端卡片展示名称与工作目录/启动命令，带 **编辑图标（弹出 `ProjectTerminalEditDialog` 修改名称、工作目录、启动命令并持久化保存）** 与 **删除（`×`）**，底部保留 `ProjectTerminalStatusBar` 与快捷命令弹窗；
    2. **`Session 终端 (N)`**（可折叠，**统一称 `Session 终端`，不写 worktree**）：列出当前项目下活跃 Session 中打开的终端，按对应 Session 清晰命名（如 `#430 · 终端 1` 或 `<独立会话标题> · 终端 1`），点击即可在右栏查看实时 PTY。
- **分支子视图（100% 复挂载并保真 `ChangesActivity`）**：
  - 直接承载现有 [`ChangesActivity`](../../../../src/features/changes/changes-activity.tsx)，展示效果与交互与现有完全一致：左栏分支/Worktree 下拉 + `更多（⋯）` 菜单 + `未提交变更 (N)`（含空态「同步更改」）+ `已提交变更` 双折叠面板（紫/蓝远端圆点与 upstream Tag），右栏完整 `DiffViewer` / `MultiDiffViewer`。
- **代码子视图（100% 复挂载并保真 `CodeActivity`）**：
  - 直接承载现有 [`CodeActivity`](../../../../src/features/code/code-activity.tsx)，展示效果与交互与现有完全一致：左栏分支/Worktree 下拉 + `搜索` 图标互斥切换文件树/内容搜索，右栏多文件 Tab 栏（未保存圆点）+ 路径面包屑（编辑开关、Markdown 预览、HTML 外开）+ 代码编辑器主体。

---

## 原型外既有功能保真清单（必须 100% 保留，禁止简化丢失）

1. **项目终端保真**：
   - Shell 类项目终端自动拉起（`CONTEXT.md`「Shell 类项目终端」）、命令型终端编辑与恢复、PTY 常驻 `hidden` 保活不卸载 xterm、终端返回滚动位置、拖拽文件路径输入、`ProjectTerminalEditDialog` 与快捷命令配置。
2. **分支与变更（`ChangesActivity`）保真**：
   - 主 checkout 5 项操作（签出、拉取、安全推送、创建分支、合并分支）与 linked worktree 删除（含 running turn 阻断检查）、SWR 内存缓存、条件轮询（4s/8s）与 60s 后台 fetch、右键打开源文件 / 提交全部更改 / 提交变更摘要 / GitHub 外链。
3. **代码工作区（`CodeActivity`）保真**：
   - 文件树右键新建/重命名/剪切/复制/粘贴/删除/Finder 打开、10 Tab LRU 淘汰与未保存三键确认、3 秒静默签名刷新与冲突提示、Markdown 渲染预览（含 Mermaid）、图片/PDF/SVG 可视预览、HTML 浏览器外开、TS/JS 语言智能（诊断/定义跳转/查引用）。
4. **Issues & PRs 保真**：
   - 混合/远程同步轮询、Issue 完成流程状态机、远端写回、PR 详情四 Tab（概览/Checks/讨论/变更）与宿主合并门禁（squash/merge/rebase、删源分支、合并写回）。

---

## 非目标

- 不在本任务重构 `session-logs` 存储或实现消息流 WorkLog/内联图片/HTML 原型卡（留给任务 5）。
- 不在本任务把 `ChangesActivity` / `CodeActivity` 拆成全新重写，必须优先复用既有组件与缓存层。

---

## 原型对照

主原型：[2026-12-05-single-window-workbench.prototype.html](../../specs/2026-12-05-single-window-workbench.prototype.html)

| 原型位置 | 核对要点 |
| --- | --- |
| 顶栏「模拟未选项目进工作区」 | 未锚定项目时进入工作区先展示极简项目选择页，选定后才加载终端 |
| 工作区 → `终端` | 顶部仅显示项目名下拉，左侧为 `项目终端 (N)`（含 `+`、铅笔编辑弹窗、`×` 删除）与 `Session 终端 (N)` 双折叠面板，底部保留快捷命令栏，零冗余文本 |
| 工作区 → `分支` | 与现有 `ChangesActivity` 完全一致：分支下拉 + `⋯` 更多菜单 + `未提交变更` / `已提交变更` 双折叠 + Diff |
| 工作区 → `代码` | 与现有 `CodeActivity` 完全一致：分支下拉 + 搜索切换 + 文件树 + 多文件 Tab + 面包屑含编辑开关 |
| 左下 `Issues` / `PRs` 与 `⌘K` | PR 与 Issue 独立，`All` 态展示项目色点与短名，`⌘K` 一步直达任意项目工具 |

---

## 验收标准

1. Rust 测试覆盖跨项目 `list_issues` 与 `list_change_requests`（`projectId = None` 聚合过滤已移除项目、`Some(id)` 行为不变）。
2. 前端测试覆盖：未选项目进工作区不调用 `ensureProjectTerminals` 直到选中项目；终端双折叠与编辑保存；分支/代码完整复挂载与切项目切换根；独立 PR 入口与 `All` 态 Issues 筛选；`⌘K` 跳转。
3. 跑通 `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh`、`node scripts/check-doc-links.mjs`。

---

## 完成前必做的核对与校准清单

1. 逐条对照本任务文档核验实现差异，填写 `## 完成记录` 与 `## 计划校准`。
2. 检查是否对 [任务 5 文档](./task-05-storage-cleanup-and-stream-enhancements.md) 有交叉影响，如有则更新其 `## 当前基线`。
3. 更新 [README.md](./README.md) 状态表：任务 4 标为 `已完成`，任务 5 标为 `可开始`。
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
