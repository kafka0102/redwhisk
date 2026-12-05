# RedWhisk 单窗口工作台改版方案设计（方案 A 定案与细化）

> 设计日期：2026-12-05（已按确认反馈收敛为**方案 A**并细化统一设置页、重启生效切换、`+` 下拉选项目、Agent+Model 联合下拉与 Sub-agent 排序规则）。
> 配套调研报告：[T3 Code 深度能力调研与 RedWhisk 对比分析](../../survey/2026-12-05-t3code-capabilities-and-single-window-redesign-research.md)。
> 配套可交互高保真原型：[单窗口工作台交互原型（方案 A 定案版）](./2026-12-05-single-window-workbench.prototype.html)。

---

## 1. 选型定案与核心交互基线（方案 A）

经方案对比（方案 A 左侧精简底栏 / 方案 B 顶部导航 / 方案 C 渐进披露），正式定案采用**方案 A**，并严格遵循 [`design-guide.md`](../../architecture-design/design-guide.md)「黑白灰优先、紧凑清晰、1px 边框、无渐变无装饰阴影」与 [`settings-page-layout.md`](../../architecture-design/settings-page-layout.md) 两栏布局规范。

### 1.1 左侧边栏拓扑（单窗口模式）

左侧边栏宽度默认 `260px`（可拖拽），自上而下分为四段：

| 区域 | 设计细则 |
| :--- | :--- |
| **1. 顶部项目选择器 + 新建图标** | • 左侧为低调按钮态的项目名，默认显示 `All`（无厚重下拉边框，Hover 显 `--color-surface-muted`），点击展开项目切换下拉；<br>• 右侧紧贴 `+` 新建 Session 小图标：<br>&nbsp;&nbsp;- **已选单个项目**：中区直接进入该项目的**本地 Draft 新建态**（**未真正运行前绝不在左侧 Session 列表出现占位项**）；<br>&nbsp;&nbsp;- **当前选中 `All`**：**不弹居中模态框**，直接在 `+` 按钮正下方展开轻量下拉菜单（Popover），**上方从上往下直接展示项目列表**，**项目列表下方提供关键词搜索框**（实时过滤项目，支持键盘上下选择与回车），选定后中区进入该项目的本地 Draft 新建态。<br>• **入列时机**：只有当用户在 Draft 态真正发送首条消息并启动 Agent 运行后，才正式落盘并出现在左侧「运行中」Tab 的 Session 列表顶部（自动以首条消息摘要命名）。 |
| **2. 状态三态分段 Tab** | 取消「运行中 / 已归档」折叠分组，改为三态 Tab：**`运行中` · `Review` · `已完成`**（配状态微点 `--color-lane-{running,review,completed}-marker`）。`All` 态下 Session 行显示项目色点与短名，单项目态隐藏冗余项目名。 |
| **3. Session 列表主区** | 独占左侧主体垂直空间，点击直接切换 Session；运行中项展示状态微点与活跃时间。 |
| **4. 底部 4 个平级极简主入口** | 将全局域、项目工作区与设置统一收敛到左侧最底部，4 项样式完全对齐：<br>1. **`Issues`**（全局，跨项目看板/列表，带未完成计数；Issue 仍是核心任务入口，可一键启动 Session）；<br>2. **`PRs`**（全局，与 Issue 独立的独立一等视图，带待评审计数）；<br>3. **`工作区`**（项目工具三合一：`代码 · 分支 · 终端`；副标微显当前锚定项目名，`All` 态默认自动锚定当前 Session 所属项目，进入后顶部可 1 秒切换其他项目或按 `⌘K` 跨项目直达任意项目的终端/分支/代码）；<br>4. **`设置`**（点击**直接进入合并后的统一设置页**，不再弹独立窗口模式切换窗）。 |

---

## 2. 统一设置页重新设计（全局 + 项目设置合一，单/多窗口共用）

### 2.1 合并动机与范围核对

当前多窗口模式下存在两个割裂的设置入口：[`GlobalSettingsActivity`](../../../src/features/settings/global-settings-activity.tsx)（`Profile / Preferences / About`）和 [`ProjectSettingsActivity`](../../../src/features/settings/project-settings-activity.tsx)（`General / Issues / Agents / Skills / Labels`，其中后三项原本就已经是「全局 + 项目同屏混排」）。

改版后，**无论用户处于单窗口模式还是多窗口模式，全应用只保留一个统一设置页**：
- 单窗口模式：通过左侧最底部 `设置` 进入；
- 多窗口旧版：移除左侧 Activity Bar 中重复的「项目设置」与底部「全局设置」双入口，统一收敛为底部 1 个 `设置` 入口，指向同一页面（默认将项目上下文预选为当前窗口对应项目）。

### 2.2 统一设置页信息架构（严格复用两栏布局规范）

保留 [`settings-page-layout.md`](../../architecture-design/settings-page-layout.md) 的左右两栏 + 可拖分割线（默认 `180px`~`200px`）+ 右侧 `80%` 居中卡片容器；左侧菜单按「**全局**」与「**项目**」两组清晰分隔，完整承接原有全部 8 个配置模块且零遗漏：

| 分组 | 左侧菜单项 | 承载内容（对标原有模块与新增项） |
| :--- | :--- | :--- |
| **全局** | **通用设置**（默认选中） | 原 `Preferences`（主题 Light/Dark/System、界面语言、内容字号、通知提醒）+ **新增「窗口模式」下拉框（单窗口工作台 / 多窗口独立项目，切换后提示重启生效）** |
| | **个人资料** | 原 `Profile`（本地用户档案：头像、昵称、邮箱） |
| | **智能体** | 原 `Agents`（全局 + 各项目 Agent Profile 统一列表、启停开关、全应用拖拽显示顺序、内置自动播种项；顶部支持按「全部 / 全局 / 指定项目」筛选） |
| | **技能** | 原 `Skills`（全局 + 各项目已添加技能、支持智能体图标与 preferred 路径、一键刷新对账；支持 Scope 筛选） |
| | **标签** | 原 `Labels`（全局 + 各项目标签统一管理；支持 Scope 筛选） |
| **项目** | *(顶部紧凑项目选择器)* | 在「项目」分组上方或右侧卡片顶部提供**项目切换下拉**（`[ ● redwhisk ▾ ]`）：单窗口 `All` 态默认选中当前锚定项目、单项目态默认选中当前项目、多窗口态默认选中本窗项目；可随时下拉切换其他已接入项目进行配置 |
| | **项目常规** | 原项目 `General`（项目名称、仓库路径、Worktree 存放位置、Worktree 初始化命令、从列表移除/删除项目） |
| | **Issue 与完成** | 原项目 `Issues`（Issue 来源模式本地/远程/混合、GitHub/GitLab Forge 连接探测、同步范围与周期、完成后动作与远端写回策略） |
| **其他** | **关于** | 原 `About`（应用标识、当前版本与检查更新） |

> **关键设计取舍**：`智能体`、`技能`、`标签` 在 RedWhisk 现有数据模型中本就是全局与项目混排共享同一列表（见 `CONTEXT.md`「智能体显示顺序」与 [`project-settings-activity.tsx`](../../../src/features/settings/project-settings-activity.tsx)），因此将它们提升至「全局」组并辅以 Scope 筛选器最为自然；真正强绑定单一仓库的配置只剩「项目常规」和「Issue 与完成」，统一收拢到「项目」分组并配一个项目下拉切换器，既保持菜单极简（共 8 项），又能在单窗口下无痛配置所有项目。

---

## 3. 窗口模式切换与「重启生效」机制

### 3.1 交互与提示设计

- **位置**：统一设置页 → **通用设置** → **窗口模式**（使用 `Select` 下拉控件，遵循 [`design-guide.md`](../../architecture-design/design-guide.md) 禁用原生 `<select>`）：
  - `单窗口工作台（默认）`：单窗口聚合全部项目的 Session、Issue、PR 与工作区。
  - `多窗口独立项目`：每个项目打开一个独立窗口（仍共用合并后的统一设置页）。
- **保存与重启提示**：
  - 用户选择与**当前正在运行的模式**不同的选项后，后端立即将新值持久化到 SQLite（`app_preferences.window_mode`）并同步写入 `localStorage` 镜像，**不执行运行期强制热切窗口**；
  - 紧贴下拉框下方立刻出现克制的语义提示条：
    > **需要重启才能生效**：窗口模式已保存为「多窗口独立项目」，请重启 RedWhisk 以应用新布局。
    > 右侧附操作按钮：`[ 立即重启 ]`（调用 Tauri `app.restart()`，退出前正常检查或提醒运行中的 Agent）与 `[ 撤销更改 ]`（恢复为当前运行模式并隐藏提示条）。
  - 若用户在重启前再次改回当前运行模式，提示条自动收起。

### 3.2 为什么「重启生效」大幅优于「运行中热切」？

1. **后端运行态边界极其干净**：应用启动阶段只读取一次 `window_mode` 决定本次进程运行在单窗口模式还是多窗口模式：
   - **单窗口进程**：[`project/commands.rs`](../../../src-tauri/src/features/project/commands.rs) 的项目切换不再调用 `terminate_project_runtime` 杀掉其他项目的 Agent 与终端；[`session_monitor_commands.rs`](../../../src-tauri/src/features/agent_session/session_monitor_commands.rs) 点击浮窗直接聚焦 `main` 主窗口并定向派发事件；
   - **多窗口进程**：完整保留既有 `project-{id}` 独立窗口与生命周期逻辑。
2. **杜绝中途窗口合并丢状态**：无需处理“用户开了 4 个项目窗口、每个窗口各有 2 个运行中 PTY/Agent 时如何把 4 个 WebView 合并为 1 个而不丢失终端缓冲区”的极端边界，工程复杂度下降一个数量级。

---

## 4. Composer「Agent + 模型」联合下拉选择器（对标 T3 Code）

### 4.1 交互结构（借鉴 T3 Code `ProviderModelPicker`）

取消新建 Session 时主区笨重的卡片式按钮选择，改为在 Session 底部 Composer 工具栏左侧放置一个紧凑的联合下拉触发器：

```text
触发器形态： [ ● Codex · gpt-5.3-codex ▾ ]
```

点击向上弹出双栏联合 Popover（宽约 `400px`，严格黑白灰 1px 边框）：

1. **左栏（Agent Profile 列表，约 `136px`）**：
   - 按 RedWhisk 全局「智能体显示顺序」列出全部已启用的 Agent Profile（图标 + Profile 名称，如 `Codex`、`Claude`、`OpenCode`、`Grok`、`Antigravity` 及自定义网关 Profile）；
   - 悬停或点击某 Agent 时，右侧立刻切换为该 Agent 的模型目录；未就绪/禁用的 Profile 灰显并 Tooltip 说明原因。
2. **右栏（模型目录，约 `264px`）**：
   - **顶部**：模型关键词搜索框 + 费用筛选（全部 / 免费 / 收费，仅 OpenCode 等带 `costTier` 的 Agent 展示）+ 手动刷新模型目录按钮（`forceRefresh: true`）；
   - **中部**：该 Agent 下的可选模型列表，遵循 `ADR-0042` 展示**模型 ID 原文**（含当前选中对勾、默认标记与费用标签），底部支持直接输入自定义模型 ID 回车选用；
   - **底部提示栏**（按会话状态自动切换文案）：
     - 新建草稿 Session：实时直接生效；
     - 已有会话且跨 Agent：明确提示当前阶段能力（见下节可行性评估）。

### 4.2 RedWhisk 可行性评估与分期落地

**结论：完全可以实现同样的视觉与交互效果，且 UI 与模型目录底座在 RedWhisk 中已经就绪 80%。**

- **已就绪底座**：RedWhisk 已完整接入 Codex / Claude / OpenCode / Grok / Antigravity 的本地模型目录探测、120s 进程内缓存、`costTier` 标注与自定义模型 ID 输入（[`agent-model-combobox.tsx`](../../../src/shared/agent-models/agent-model-combobox.tsx) 与 `CONTEXT.md`「模型目录」）。只需将现有的 `AgentProfile` 选择器与 `AgentModelCombobox` 融合为单个双栏 Popover 组件即可达成与 T3 Code 相同的丝滑体验。
- **两期能力边界（实事求是、不画饼）**：
  - **第一期（随单窗口改版直接上线）**：
    - **新建 Session 草稿态**：可自由通过双栏联合下拉同时选择任意 Agent Profile + 任意 Model（含自定义输入），发首条消息即按所选启动；
    - **已有 Session 态**：左侧保留展示当前 Agent（可自由切换同 Agent 下的可用 Model，支持热切或下轮生效）；其余不同 Agent 在第一期标注「跨 Agent 切换需开启 Handoff（规划中）」或提供「以此 Agent 新开衍生会话」快捷入口。
  - **第二期（跨 Agent 切换 + Context Handoff 落地后无缝放开）**：
    - 后端将 `agent_sessions.provider_session_id` 扩展为 `1:N` 子表 `session_provider_threads`，并引入 T3 Code 同款确定性预算裁剪（16K tokens / 64 KiB）Context Handoff；
    - 前端双栏下拉无需改 UI，直接解除已有会话的跨 Agent 限制，选中其他 Agent + Model 后在发下条消息时自动完成 Handoff 交接并保留原 Agent 会话随时可回切。

---

## 5. Session 主区顶栏重构与右侧面板设计（基于 RedWhisk 已有能力）

### 5.1 去掉冗余的顶部 Session 名称/ID 栏，融合为单行工作区控制栏

在单窗口模式下，左侧 Session 列表已经清晰高亮了当前 Session 名称与所属项目，因此**彻底移除原顶部单独占一行的「Session 名称 / ID」标题栏**（避免信息重复与高度浪费；独立 Session 改名通过左侧列表内联双击或工具栏 `⋯` 菜单完成）。

右侧主区最上方收敛为**唯一一行紧凑（40px）的工作区控制栏**，全部承载 RedWhisk 已有高频能力（来源：[`session-workspace-tabs.tsx`](../../../src/features/agents/session-workspace/session-workspace-tabs.tsx)、[`agents-session-pane.tsx`](../../../src/features/agents/session-pane/agents-session-pane.tsx)）：

- **已运行 Session 顶栏**：
  - **左侧（工作区多 Tab）**：固定 `会话` Tab（带 Agent 图标）+ 可通过 `+` 随时新增的可关闭 `终端`（当前 Worktree 终端）/ `浏览器`（本地预览）Tab + 点击右侧变更/文件打开的单槽 `文件查看器` / `变更 Diff` Tab；
  - **右侧（高频操作区）**：
    1. **`JSON | TUI`** 展示形式切换（仅支持双模式的 Agent 展示）；
    2. **状态流转主按钮**：关联 Issue 时展示主推进拆分按钮（运行中显示 `移至 Review ▾`，Review 态显示 `标记完成 ▾` 触发完成流程；已完成态隐藏流转按钮，保留右侧「打开原始会话」入口）；独立 Session 展示 `⋯` 菜单（重命名、删除并清理托管 Worktree）；
    3. **右侧抽屉折叠开关**（`PanelRight` 图标）：随时展开/收起右侧面板，为长消息流或代码 Diff 让出最大横向空间。
- **新建 Draft 未运行态顶栏**：
  - 左侧直接提供本次启动的**项目徽标 + 工作目录选择**（`自动创建托管 Worktree（基于 main）` / `在当前分支运行`），取消右侧信息抽屉（尚未启动无会话元数据），整个主区保持极简聚焦；发送首条消息真正运行起来后，自动入列左侧「运行中」并切换为标准工作区控制栏。

### 5.2 右侧面板结构与 Sub-agent Tab 排序规则

右侧面板保留 RedWhisk 现有三元核心能力并新增 `Sub-agents` Tab：**`Issue/信息 | 变更 | 文件 | Sub-agents`**（点击右侧变更/文件行时，直接在中区工作区 Tab 打开对应 Diff / 文件查看器；存在运行中子代理时角标显示实时运行数，如 `Sub-agents · 2`）。

- **`Issue / 信息` Tab**（复用 [`session-issue-panel.tsx`](../../../src/features/agents/session-side-panel/session-issue-panel.tsx)）：关联 Issue 时展示 Issue 卡片（标题、折叠描述、标签、一键跳 Issue 详情）+ 运行参数（Agent、模型、分支）+ 会话信息（起止时间、累计处理时长、Token 用量与缓存命中率、Provider Session ID 复制、已完成态提供「打开原始会话」按钮）；独立 Session 隐藏 Issue 卡。
- **`变更` Tab**（复用 `SessionChangesPanel`）：未提交变更文件列表 + 提交历史时间轴（点击打开中区单文件 Diff / 提交全部更改 / 变更摘要，右键「打开文件」）。
- **`文件` Tab**（复用 `SessionFileTreePanel`）：当前 Session Worktree 文件树（含变更着色徽标，点击在中区文件查看器打开）。
- **`Sub-agents` Tab 排序规则（强制约束）**：

在右侧 `Sub-agents` Tab（以及消息流并行分组展示中），**禁止按创建时间升序固定排列**，必须严格执行状态优先排序：

1. **第一排序键（状态优先级，高者居顶）**：
   - 第 1 梯队：**运行中（`running`）** — 永远置顶，配琥珀色状态微点与实时计时；
   - 第 2 梯队：**等待审批 / 排队中（`waiting` / `queued`）**；
   - 第 3 梯队：**已结束（`completed` / `failed` / `stopped` / `ended`）** — 统一沉底归位。
2. **第二排序键（同状态内排序）**：
   - 运行中组内：按**最新活跃时间 / 启动时间倒序**（刚启动或最新有输出的排在最前面）；
   - 已结束组内：按**结束时间倒序**（刚完成的排在最上面，方便立刻复核结果）。
3. **详情防跳动保护**：当用户正在阅读某个 Sub-agent 的实时输出、而它恰好从 `running` 变为 `completed` 时，列表顺序动态将其移至下方「已结束」区，但**右侧详情焦点仍保持锁定在当前选中的 `subagentId`**，不强行跳走打断阅读。

---

## 6. 配套实施里程碑建议

1. **阶段 0（磁盘止血）**：移除归档时的 `session-logs/replay/` 冗余全量拷贝、补齐删除路径对 `replay/` 与 `agent-attachments/` 的清理、JSONL 工具输出增加 `64 KiB` 截尾。
2. **阶段 1（方案 A 单窗口 + 统一设置页 + 窗口模式重启开关）**：
   - 合并 `GlobalSettingsActivity` 与 `ProjectSettingsActivity` 为单一 `UnifiedSettingsActivity`（单/多窗口共用）；
   - 落地 `window_mode` 下拉配置与重启生效提示，启动期按模式初始化单/多窗口运行时；
   - 落地方案 A 左栏（`All ▾` + `+` 下拉选项目含底部搜索 + 三态 Tab + 底部 4 项 `Issues / PRs / 工作区 / 设置`）、跨项目查询与双栏 `Agent + Model` 联合下拉（草稿态全放开）。
3. **阶段 2（Session 体验跃升）**：
   - 右侧 `Sub-agents` Tab 实时流与「运行中置顶」排序；
   - `AgentMarkdown` 内联图片/Lightbox + 工具组聚合折叠（折叠不藏图）+ 安全 `sandbox="allow-scripts"` HTML 原型内联卡。
4. **阶段 3（会话内跨 Agent 切换）**：拆表 `session_provider_threads` + 确定性预算裁剪 Context Handoff，彻底放开双栏下拉在已有会话中的跨 Provider 切换。
