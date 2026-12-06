# RedWhisk 单窗口工作台改版方案设计（方案 A 定案与细化）

> 设计日期：2026-12-05（已按确认反馈收敛为**方案 A**并细化统一设置页、重启生效切换、`+` 下拉选项目、Agent+Model 联合下拉与 Subagent 中区独立 Tab 展示）。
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
| **4. 底部 4 个平级极简主入口** | 将全局域、项目工作区与设置统一收敛到左侧最底部，对齐 T3 Code：**同一行 4 个纯图标按钮（等距排布，无文字、无数量角标，悬停 `title` 提示名称）**，不再分四行：<br>1. **`Issues`** 图标（`All` 态展示全局跨项目聚合看板、单项目态展示完整 `IssuesActivity`；`All` 态下点击卡片 /「启动」或通过右上角项目选择 Popover 新建时下钻至目标项目完整 `IssuesActivity` 并附顶部极简返回条）；<br>2. **`PRs`** 图标（按顶部项目范围过滤的独立一等 PR/MR 视图，支持 `All` 跨项目聚合、详情内按 `row.projectId` 完整渲染并与 Issue 双向跨项目跳转，进入详情自动隐藏外层顶栏）；<br>3. **`工作区`** 图标（项目工具三合一：`代码 · 分支 · 终端`；锚定项目名仅在悬停提示中体现，不占版面，`All` 态默认自动锚定当前 Session 所属项目，进入后顶部可 1 秒切换其他项目或按 `⌘K` 跨项目直达任意项目的终端/分支/代码）；<br>4. **`设置`** 图标（沿用现有项目设置入口的 lucide `Bolt` 图标，不用太阳/齿轮形以免被误认为主题切换；点击**直接进入合并后的统一设置页**；存在待重启窗口模式变更时仅在图标右上角显示一个小圆点，不显示文字徽标）。<br>**左侧所有入口不显示 Issue/PR 数量**；三态 Session Tab 的状态计数保持不变。 |

---

## 2. 统一设置页重新设计（全局 + 项目设置合一，单/多窗口共用）

### 2.1 合并动机与范围核对

当前多窗口模式下原本存在两个割裂的设置入口：`GlobalSettingsActivity`（原 `src/features/settings/global-settings-activity.tsx`，`Profile / Preferences / About`）和 `ProjectSettingsActivity`（原 `src/features/settings/project-settings-activity.tsx`，`General / Issues / Agents / Skills / Labels`，其中后三项原本就已经是「全局 + 项目同屏混排」），已在任务 1 合并为 [`UnifiedSettingsActivity`](../../../src/features/settings/unified-settings-activity.tsx)。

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
| **项目** | *(顶部紧凑项目选择器)* | 在「项目」分组上方或右侧卡片顶部提供**项目切换下拉**（`[ ● redwhisk ▾ ]`）：**仅单窗口模式**可下拉切换：`All` 态默认选中当前锚定项目、单项目态默认选中当前项目；**多窗口模式下不渲染该选择器（不显示项目名、无提示文案），只能配置本窗口对应项目，无法切换到其他项目**，从而保证多窗口下设置作用域必然等于当前窗口项目 |
| | **项目常规** | 原项目 `General`（项目名称、仓库路径、Worktree 存放位置、Worktree 初始化命令、从列表移除/删除项目） |
| | **Issue 与完成** | 原项目 `Issues`（Issue 来源模式本地/远程/混合、GitHub/GitLab Forge 连接探测、同步范围与周期、完成后动作与远端写回策略） |
| **其他** | **关于** | 原 `About`（应用标识、当前版本与检查更新） |

> **关键设计取舍**：`智能体`、`技能`、`标签` 在 RedWhisk 现有数据模型中本就是全局与项目混排共享同一列表（见 `CONTEXT.md`「智能体显示顺序」与 [`unified-settings-activity.tsx`](../../../src/features/settings/unified-settings-activity.tsx)），因此将它们提升至「全局」组并辅以 Scope 筛选器最为自然；真正强绑定单一仓库的配置只剩「项目常规」和「Issue 与完成」，统一收拢到「项目」分组并配一个项目下拉切换器，既保持菜单极简（共 8 项），又能在单窗口下无痛配置所有项目；多窗口下项目分组锁定为本窗口项目（后端保存命令亦须以窗口项目为准，不接受前端传入其他项目 id）。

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

### 5.1 去掉冗余的顶部 Session 名称/ID 栏，融合为单行工作区控制栏

在单窗口模式下，左侧 Session 列表已经清晰高亮了当前 Session 名称与所属项目，因此**彻底移除原顶部单独占一行的「Session 名称 / ID」标题栏**（避免信息重复与高度浪费；独立 Session 改名通过左侧列表内联双击或工具栏 `⋯` 菜单完成）。

右侧主区最上方收敛为**唯一一行紧凑（40px）的工作区控制栏**，全部承载 RedWhisk 已有高频能力（来源：[`session-workspace-tabs.tsx`](../../../src/features/agents/session-workspace/session-workspace-tabs.tsx)、[`session-display-mode-switch.tsx`](../../../src/features/agents/session-workspace/session-display-mode-switch.tsx)、[`agents-session-pane.tsx`](../../../src/features/agents/session-pane/agents-session-pane.tsx)）：

- **已运行 Session 顶栏**：
  - **左侧（工作区多 Tab）**：固定 `会话` Tab（带 Agent 图标，**只展示主 Agent 消息流**）+ 可通过 `+` 新增的可关闭 `终端` / `浏览器` Tab + 点击右侧打开的单槽 `文件` / `变更` Tab + **点击子智能体打开的可关闭 `Subagent` 独立 Tab**；
  - **右侧（高频操作区）**：
    1. **展示形式切换图标（`ArrowLeftRight`）**：沿用现有 [`SessionDisplayModeSwitch`](../../../src/features/agents/session-workspace/session-display-mode-switch.tsx) 图标形态，不再裸露 `JSON / TUI` 术语；Tooltip 显示「切换为终端视图 / 切换为消息视图」，运行中点击弹出确认对话框提示；
    2. **状态流转主按钮**：关联 Issue 时展示主推进拆分按钮（运行中显示 `移至 Review ▾`，Review 态显示 `标记完成 ▾` 触发完成流程；已完成态隐藏流转按钮）；独立 Session 展示 `⋯` 菜单（重命名、删除并清理托管 Worktree）；
    3. **右侧抽屉折叠开关**（`PanelRight` 图标）：随时展开/收起右侧面板。
- **新建 Draft 未运行态顶栏**：
  - 左侧仅提供本次启动的**项目徽标 + 工作目录选择**（`新建托管 Worktree` / `当前分支`），不展示右侧空抽屉；发送首条消息真正运行后自动入列左侧「运行中」并切入标准控制栏。

### 5.2 Subagent 展示方案评估与定案（右栏列表导航 → 中区独立 Tab）

针对「点击 Subagent 后是在右侧窄栏展示，还是在中区新开页面展示」的评估结论如下：

| 方案 | 体验与架构评估 | 结论 |
| :--- | :--- | :--- |
| **在右侧窄栏（~340px）内嵌展示消息流** | 宽度过窄导致代码块、长 Markdown、工具输出拥挤难读；且打破 RedWhisk「右栏只做导航列表、中区 Tab 承接正文」的既有规则（[`project-map.md`](../../architecture-design/project-map.md)） | 不采用 |
| **另开操作系统独立窗口** | 破坏单窗口工作台心智，多窗口管理负担重 | 不采用 |
| **右栏 `Subagent` Tab 作导航列表 + 点击在中区新开可关闭 Tab（推荐）** | ① 主 `会话` Tab 永远纯净，只展示主 Agent；② 右侧 `Subagent` 列表聚焦状态监控（运行中置顶）；③ 点击列表项或主消息流中的 Subagent 卡片，即在中区 `SessionWorkspaceTabs` 新开独立宽屏 Tab，复用现有 `AgentMessageStreamView`（传入 `outputSource = subagentId`）展示该子智能体完整推理、工具调用与消息流，看完一键关闭 | **正式采用** |

### 5.3 右侧面板结构与 Subagent Tab 显隐/排序规则

- **Tab 组成**：`Issue / 信息` | `变更` | `文件` | `Subagent`（统一拼写为 **`Subagent`**，不带连字符）。
- **按需显隐**：当当前 Session **没有**任何 Subagent 时，**不显示 `Subagent` Tab**；仅当存在至少 1 个 Subagent 时才显示该 Tab（有运行中子智能体时附状态数量微标）。
- **右侧 `Subagent` 列表排序规则（强制约束）**：
  1. **状态优先**：`running`（运行中）永远排在最上方，`waiting / queued` 次之，`completed / failed / ended`（已结束）排在下方，禁止按创建顺序固定排列；
  2. **同状态内排序**：运行中按最近活跃/启动时间倒序；已结束按完成时间倒序；
  3. **阅读焦点不跳动**：正在中区 Tab 查看某 Subagent 时，其状态由运行中变为已结束仅在右侧列表自动下沉，不关闭或切换当前中区 Tab。

---

## 6. 工作区（代码 / 分支 / 终端）与现有能力对齐规范

工作区作为单窗口模式下的项目级工具容器，**必须 100% 保持与 RedWhisk 现有 [`CodeActivity`](../../../src/features/code/code-activity.tsx)、[`ChangesActivity`](../../../src/features/changes/changes-activity.tsx)、[`ProjectTerminalsActivity`](../../../src/features/terminals/project-terminals-activity.tsx) 功能与交互一致**，且严禁在子页面重复出现顶部已展示的项目名等冗余文案：

1. **未选项目时的初始化与懒加载逻辑**：
   - 若刚打开应用、既未在左上角选定单个项目，也尚无运行中/打开过的 Session（无锚定项目），进入「工作区」时**不自动盲载任何项目的终端进程**，而是展示极简项目选择列表；
   - 仅当用户已锚定项目且显式点击进入工作区的「终端」页签（含经 `⌘K` 直达终端）时，才按需挂载对应项目的 `ProjectTerminalsActivity` 并触发 `ensure_project_terminals`；已访问项目的终端由主壳保活宿主通过 `hidden` 常驻不卸载，停留在 `代码` / `分支` 页签时同样不提前预载终端。
2. **终端子视图（双折叠面板 + 保留完整编辑/快捷命令能力）**：
   - 左侧栏改为两个**可折叠面板**：
     - **`项目终端`**（右侧带 `+` 新建按钮）：完全沿用现有 [`ProjectTerminalsActivity`](../../../src/features/terminals/project-terminals-activity.tsx)——每条终端展示名称与工作目录，支持**编辑（名称、工作目录、启动命令持久化保存，项目加载时按配置恢复）**、删除，并保留底部快捷命令入口；标题仅写 `项目终端`，不重复拼接项目名。
     - **`Session 终端`**（不限 Worktree，故统一称 `Session 终端`）：折叠列出当前项目下活跃 Session 打开的终端，按对应 Session 标题与序号清晰命名（如 `#430 · 终端 1`），点击可直接在右栏查看。
3. **分支子视图（完全复刻 [`ChangesActivity`](../../../src/features/changes/changes-activity.tsx)）**：
   - 复用 `WorkspaceShell` 两栏结构：左栏顶部为**分支 / Worktree 下拉** + **`更多（⋯）` 菜单**（主 checkout 提供签出、拉取、推送、创建分支、合并分支；linked worktree 提供删除），下方为 `未提交变更 (N)`（无改动且主 checkout 需同步时展示「同步更改」按钮）与 `已提交变更` 两个可折叠面板；右栏为完整 `DiffViewer` / `MultiDiffViewer`。
4. **代码子视图（完全复刻 [`CodeActivity`](../../../src/features/code/code-activity.tsx)）**：
   - 复用 `WorkspaceShell` 两栏结构：左栏顶部为**分支 / Worktree 下拉** + **`搜索` 切换图标**（在文件树与工作区内容搜索间互斥切换）；右栏为多文件 Tab 栏（未保存圆点）+ 路径面包屑行（只读/编辑开关、Markdown 预览、HTML 外开）+ 代码编辑器主体。

---

## 7. 配套实施里程碑建议

1. **阶段 0（磁盘止血）**：移除归档时的 `session-logs/replay/` 冗余全量拷贝并增加启动异步清理历史 `replay/` 目录、补齐删除/回滚路径对 `replay/` 与 `agent-attachments/` 的清理、JSONL 工具输出增加 `64 KiB` 截尾。
2. **阶段 1（方案 A 单窗口 + 统一设置页 + 窗口模式重启开关）**：
   - 合并 `GlobalSettingsActivity` 与 `ProjectSettingsActivity` 为单一 `UnifiedSettingsActivity`（单/多窗口共用）；
   - 落地 `window_mode` 下拉配置与重启生效提示，启动期按模式初始化单/多窗口运行时；
   - 落地方案 A 左栏（`All ▾` + `+` 下拉选项目含底部搜索 + 三态 Tab + 底部 4 项 `Issues / PRs / 工作区 / 设置`）、跨项目查询与双栏 `Agent + Model` 联合下拉（草稿态全放开）。
3. **阶段 2（Session 体验跃升）**：
   - 右侧 `Subagent` 列表（运行中置顶、无子智能体时隐藏）+ 点击在中区工作区新开可关闭独立 Tab 展示子智能体完整执行流；
   - `AgentMarkdown` 与用户附件内联图片 / 统一 `MessageImageLightbox` + WorkLog 工具组聚合折叠（保留 `Subagent` 分组边界与 `logOffset` 回读、折叠外露缩略图条）+ `html-preview` 围栏块与工作区 `.html`/`.htm` 引用安全沙箱（`sandbox="allow-scripts allow-forms"`）原型预览卡与全屏弹窗。
4. **阶段 3（会话内跨 Agent 切换）**：拆表 `session_provider_threads` + 确定性预算裁剪 Context Handoff，彻底放开双栏下拉在已有会话中的跨 Provider 切换。
