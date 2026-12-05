# RedWhisk 单窗口工作台改版方案设计（含双轨共存开关）

> 设计日期：2026-12-05。
> 配套调研报告：[T3 Code 深度能力调研与 RedWhisk 对比分析](../../survey/2026-12-05-t3code-capabilities-and-single-window-redesign-research.md)。
> 配套可交互高保真原型：[单窗口工作台多方案交互原型（HTML）](./2026-12-05-single-window-workbench.prototype.html)（浏览器直接打开即可点选体验 3 套方案、全局设置模式开关、Sub-agent 右侧详情、内联原型/截图与 `All` 态快速定位项目）。

---

## 1. 背景与核心设计共识

RedWhisk 当前采用「每项目一独立窗口」模式（[`app_state.rs`](../../../src-tauri/src/app_state.rs)、[`project/commands.rs`](../../../src-tauri/src/features/project/commands.rs)），多项目并行时窗口分散且切项目切换成本高。本次改版引入**单窗口多项目工作台**作为默认模式，并与旧版多窗口模式**通过全局设置开关双轨共存**，便于灰度验证与体验对比。

以下交互约束为所有方案的**共同基线**，严格遵守 [`design-guide.md`](../../architecture-design/design-guide.md)「黑白灰优先、紧凑清晰、1px 边框、无渐变无装饰阴影」的极简原则：

| 区域 | 共同基线设计 |
| :--- | :--- |
| **左上角项目选择器** | 位于左侧边栏最顶部，默认显示 `All`；视觉呈**低调按钮态**（无厚重下拉框边框，仅项目名 + 轻量小箭头，Hover 微显 `--color-surface-muted` 底色），点击展开搜索式下拉菜单，支持 `All`、单项目切换与「添加/管理项目」。 |
| **新建 Session 图标** | 紧贴项目选择器右侧（`+` 小图标按钮）：<br>• **当前已选单个项目**：直接在该项目下创建新 Session，左栏列表即刻出现，主区直接进入选择 Agent / 模型并开始操作；<br>• **当前选中 `All`**：弹出极简「选择项目」轻量弹窗（支持键盘上下与搜索），选定项目后立即挂载到该项目并进入新 Session 选择 Agent。 |
| **左栏 Session 状态 Tab** | 取消「当前正在运行 / 已归档」折叠分组，在项目选择器正下方放置三态分段 Tab：**`运行中` · `Review` · `已完成`**（复用 RedWhisk 三条状态色 token `--color-lane-{running,review,completed}-marker` 作为微点指示）。在 `All` 态下每条 Session 附带极简项目色点与短名；选中单项目后隐藏冗余项目名。 |
| **全局域 vs 项目域划分** | • **全局域（支持 `All` 跨项目聚合，选中单项目自动过滤）**：`Sessions`、`Issues`、`PRs`（**PR 从 Issue 中独立为一等入口**；Issue 仍作为核心任务入口，可一键启动关联 Session）；<br>• **项目域（按具体项目及工作区根运作）**：`代码（Code）`、`分支与变更（Branches / Changes）`、`终端（Terminals）`。 |
| **Session 右侧面板** | 保留 `信息 | 变更(含分支) | 文件` 三元组织；当点击消息流中的 **Sub-agent 卡片**时，右侧面板动态切入 `Sub-agent 实时执行` 视图（支持多子代理切换与一键返回三元 Tab）。消息流同步规划支持内联截图缩略图（含 Lightbox）与沙箱 HTML 原型预览卡。 |
| **新旧模式双轨开关** | 全局设置 → 偏好设置新增「窗口模式」开关：**单窗口工作台（新版 · 默认） / 多窗口独立项目（旧版）**，随时可切回旧版对比。 |

---

## 2. 三个核心信息架构难题的解法

### 难题一：终端、分支、代码能不能合成一组功能？

**结论：强烈建议合并为一个「项目工作区（Workspace）」工具组，内部以轻量子标签切换 `代码 | 分支 | 终端`。**

理由如下：
1. **心智模型高度一致**：三者全部强绑定「某个项目 + 某个工作区根（主仓或 Worktree）」，且工程上 RedWhisk 的 [`CodeActivity`](../../../src/features/code/code-activity.tsx) 与 [`ChangesActivity`](../../../src/features/changes/changes-activity.tsx) 本就共用 `WorkspaceShell` 与 `roots` 列表。
2. **解决终端的双重归属**：
   - **跟着 Session 走**：在 Session 主区顶部 Tab 栏保留当前 Session 关联 Worktree 的轻量临时终端（现已存在），随对话即开即用；
   - **独立集中查看**：进入「工作区 → 终端」即可像现在一样查看和管理该项目下所有持久化项目终端与快捷命令，并可分组折叠看到当前项目下各 Worktree 的活跃终端。
3. **保住极简视觉**：把 `代码 + 分支 + 终端` 收拢为 1 个一级入口后，导航项从 6~7 个直接减为 **3 个业务入口（Issues / PRs / 工作区）+ 设置**，彻底避免侧边栏底部臃肿。

### 难题二：底部菜单过多时，放下面还是放上面？

我们把「放下面（收拢后）」与「放上面（顶部极简分段条）」以及「两层渐进披露」分别做成 **3 套独立方案**，便于对比取舍（详见第 3 节与可交互原型）。

### 难题三：在全局 `All` 模式下，终端、代码、分支怎么快速找到某一个项目？

采用**三层零摩擦定位机制**（三套方案均可共用，用户 80% 的场景甚至不需要手动挑项目）：

1. **隐式上下文锚定（默认零点击）**：用户在 `All` 态正在查看 `redwhisk` 的某个 Session / Issue / PR 时，点进「工作区（代码/分支/终端）」，**自动默认锚定到 `redwhisk`**，顶部极简面包屑清楚标出当前项目 `redwhisk ▾`，无需弹窗阻断！
2. **工作区顶部项目速切栏 + 实时活动信号**：顶部项目下拉列出全部项目，并附带轻量指标（如 `2 终端运行中`、`5 未提交`、`3 worktrees`），键盘搜索或一键直切；旁边提供最近活跃的 2~3 个项目小胶囊单点切换。
3. **跨项目工具速达弹窗（方案 C 特色 / 全方案可复用 `⌘K`）**：点击项目工具或按 `⌘K` 时，按项目分组一行呈现 `[项目名] → [终端(2)] [分支(5改动)] [代码]`，一步直达任意项目的任意工具。

---

## 3. 三套单窗口极简布局方案对比

### 方案 A（推荐）：左侧精简底栏 +「项目工作区」三合一

- **布局结构**：
  - **左侧栏（260px）**：
    - 顶行：`[ All ▾ ]`（低调按钮） + `[ + ]`（新建 Session）
    - 次行：三态分段 Tab `运行中 (4) | Review (2) | 已完成`
    - 主体：Session 列表（独占 75%+ 高度）
    - 底栏（仅 3 行极简导航 + 底部工具行，高度紧凑）：
      - `Issues`（全局，带待办/运行计数）
      - `PRs`（全局，独立一等入口，带待评审计数）
      - `工作区`（项目工具三合一：副标微显 `代码 · 分支 · 终端` 或当前锚定项目短名）
      - 最底细条：左侧 `设置` 图标 + 右侧当前锚定项目状态/主题快捷切换
  - **主内容区**：
    - 处于 `Sessions` 时：Session 主对话区（含内联原型卡、内联截图、Sub-agent 卡片）+ 右侧三元抽屉（`信息 | 变更 | 文件`，点 Sub-agent 切入实时执行流）。
    - 处于 `Issues` / `PRs` 时：跨项目全局看板/列表（左上 `All` 时展示项目筛选胶囊，选单项目时自动锁定该项目）。
    - 处于 `工作区` 时：顶栏左侧 `[ 项目速切: redwhisk ▾ ]` + 中部极简分段 `[ 代码 | 分支 | 终端 ]` + 右侧 Worktree/分支选择器，下方直接复挂载原有 `CodeActivity` / `ChangesActivity` / `ProjectTerminalsActivity`。
- **优点**：最贴近 T3 Code 的稳定心智；底部只有 3 个主项非常克制；从「全局视角」到「项目工作区」语义边界极清晰。
- **权衡**：底部仍占约 136px 垂直高度；同时维护 15+ 活跃 Session 时列表略需滚动。

### 方案 B：顶部极简分段导航条 + 100% 纯净左侧 Session 栏

> 正面回答「如果不放在下面，放在上面可不可以？怎么放？」

- **布局结构**：
  - **顶部标题栏（38px，融合 macOS Overlay Titlebar）**：
    - 交通灯右侧留白后，居中放置**全局分段导航条**：`Sessions | Issues | PRs`；
    - 分隔线右侧放置**项目工具分组**：`[ ● redwhisk ▾ ]`（锚定项目胶囊，单项目态与左栏同步，`All` 态自动跟随当前 Session 并可一键切换）紧接 3 个紧凑图标/文字按钮：`代码`、`分支`、`终端`（点击直接进入对应页面，无需二次切换子 Tab）；
    - 最右侧：更新提醒徽标 + 全局设置小图标。
  - **左侧栏（256px）**：**100% 释放给 Session 工作流**——顶部 `[ All ▾ ] [ + ]` + 三态 Tab `运行中 | Review | 已完成` + 通到底部的 Session 列表（底部仅保留极细的一行状态/快速新建提示，不再堆叠菜单）。
- **优点**：视觉极度通透克制；Session 列表纵向空间最大化；代码/分支/终端三个项目工具一键直达且天然紧挨着「当前项目胶囊」，在 `All` 态下一目了然知道自己在看哪个项目的终端或分支。
- **权衡**：顶部标题栏同时承载拖动热区与导航按钮，窄窗口（如 960px）下需将右侧项目工具收拢为纯图标 + Tooltip；切到 Issues/PRs 时左侧栏若保持常驻 Session 列表需注意宽屏占比（窄屏可自动折叠左栏）。

### 方案 C：两层渐进披露（`All` 态跨项目工具速达面板 + 单项目态展开工具行）

- **布局结构**：
  - **左侧栏（260px）**：
    - 顶部与中部同方案 A（`[ All ▾ ] [ + ]` + 三态 Tab + Session 列表）。
    - 底部导航**根据左上角是否选定具体项目动态适配**：
      - **`All` 态**：底部只显示极简三项：`Issues`、`PRs`、`项目工具 ⌘J`（+ 设置图标）。点击 `项目工具` 不直接跳空页，而是展开一个**居中/侧滑「跨项目工具速达面板」**——列出所有项目，每行右侧直接给出 `[终端 · 2]` `[分支 · 5]` `[代码]` 三个一键直达按钮，解决 `All` 态下「我要立刻去看项目 B 的终端」最高频痛点！
      - **单项目态（例如已选 `redwhisk`）**：底部柔和展示该项目的紧凑一行三键条：`[ 代码 ] [ 分支 ] [ 终端 ]`（占单行 30px 高度，不垂直堆三行！），与 `Issues`、`PRs` 上下清晰分层。
- **优点**：在 `All` 态下把“跨项目快速直达某项目终端/分支/代码”的点击路径压缩到最短（1 次打开 + 1 次直达目标工具）；在单项目态下又无需再进二级 Tab，单行三键极其省空间。
- **权衡**：底栏形态会随 `All` / 单项目切换发生轻度变化，学习成本略高于方案 A 的静态结构。

### 三套方案横向对比

| 维度 | 方案 A（左侧精简底栏 + 三合一工作区） | 方案 B（顶部极简导航 + 纯净左栏） | 方案 C（两层渐进披露 + 跨项目速达） |
| :--- | :--- | :--- | :--- |
| **极简克制感** | ★★★★★（结构最稳、零视觉噪音） | ★★★★★（左栏最纯净、接近原生 macOS 极简风） | ★★★★☆（交互最聪明、动态态略多） |
| **左侧 Session 列表高度** | 高（底栏约 136px） | **最高（几乎 100% 高度）** | 较高（底栏约 118px） |
| **`All` 态找某项目终端/分支的速度** | 快（自动锚定当前项目 + 顶栏速切） | **极快（顶栏右侧项目胶囊 + 三键直达）** | **极快（跨项目速达面板一步到位）** |
| **窄窗口（≤1024px）适应性** | **最好**（顶栏完全干净） | 中等（顶栏需收拢为图标） | 好 |
| **实现改造成本（基于现有 RedWhisk）** | **最低**（直接复用现有 5 个 Activity 组件） | 中等（需改造 `AppShell` 顶栏与窄屏响应） | 较低（仅多一个速达弹层组件） |

> **落地建议**：推荐以 **方案 A** 为主干，并吸收 **方案 C** 的「跨项目工具速达弹窗（`⌘K` / 快捷入口）」与 **方案 B** 的「工作区顶栏锚定项目胶囊」，在原型中三套方案均完整可点，可直接体感对比后拍板。

---

## 4. 新旧模式双轨共存架构与切换开关设计

### 4.1 全局设置入口与存储契约

- **设置入口**：落在 [`GlobalSettingsActivity`](../../../src/features/settings/global-settings-activity.tsx) 的「偏好设置（Preferences）」卡片中，紧邻「主题 / 语言 / 字号」：
  - 字段名：**窗口模式（Window Mode）**
  - 选项：
    1. **单窗口工作台（默认 · 新版）**：在一个窗口内管理全部项目的 Session、Issue、PR 与项目工作区。
    2. **多窗口独立项目（经典旧版）**：保持每个项目一个独立窗口与经典左侧图标栏。
- **双写持久化（防闪烁 + 后端可感知）**：
  1. **SQLite 全局偏好表**（新增迁移，如 `app_preferences(key PRIMARY KEY, value TEXT)`，存储 `window_mode = 'single' | 'multi'`，默认 `'single'`）+ Tauri command `get_window_mode` / `set_window_mode` + 广播事件 `app-window-mode-changed`；
  2. **前端 `localStorage` 镜像**（`redwhisk.window-mode`），保证窗口首帧同步判断入口壳子不闪屏，应用启动后再与后端 SQLite 对齐。
- **切换生效体验**：
  - **单窗口 → 多窗口**：立即切回旧版 `ProjectHome` / `AppShell`（若当前有锚定项目则直接进该项目旧工作台，其他后台仍在运行的项目保留运行态，用户可从左上 `ProjectSwitcher` 再开独立窗）。
  - **多窗口 → 单窗口**：若当前仅开 1 个主窗，原地热切换为单窗口新壳；若同时开了多个项目窗，弹窗提示「将关闭其余项目窗口并在当前窗口合并展示所有项目（后台运行中的 Agent 与终端不受影响）」，确认后关闭多余 webview 窗口而不触发 `terminate_project_runtime`。

### 4.2 必须同步解耦的 4 处后端/前端关键点

单窗口模式不是纯换皮，摸底源码发现以下 4 处强假设「一窗一项目」的代码必须在双轨层做模式分流：

| 位置 | 当前多窗口强假设 | 单窗口模式下的正确改造 |
| :--- | :--- | :--- |
| **[`project/commands.rs`](../../../src-tauri/src/features/project/commands.rs) (`open_project`)** | `record_project_window` 顶掉旧项目后，立即调用 `terminate_project_runtime(displaced_project_id)` **杀掉旧项目全部 Agent 与终端进程** | 单窗口模式下，切换当前选中的项目（或切到 `All`）属于**视图范围切换**，**严禁终止其他项目的运行态**！仅在显式停止会话/关闭终端/删除项目/应用整体退出时清理进程。 |
| **[`lib.rs`](../../../src-tauri/src/lib.rs) (`WindowEvent::Destroyed`)** | 窗口关闭时按 `take_projects_for_window(label)` 终止该窗下项目进程 | 单窗口模式下，主窗口关闭才终止全部运行态；多窗口切换回单窗口主动关闭多余旧窗时，跳过进程终止逻辑。 |
| **跨项目列表查询接口** | 当前 `list_issues`、`list_agent_sessions`、`list_change_requests` 大多要求必传单个 `projectId`（仅 `list_monitored_agent_sessions` 支持跨项目） | 新增/扩展可选 `projectId?: number` 参数（传 `null` 表示 `All` 返回所有未移除项目聚合记录，每条附带 `projectId` / `projectName` / `projectColor`），旧多窗口模式继续传单 `projectId` 零破坏。 |
| **[`session_monitor_commands.rs`](../../../src-tauri/src/features/agent_session/session_monitor_commands.rs)** | 点击浮窗会话后按 `project-{id}` 聚焦独立项目窗 | 单窗口模式下直接聚焦 `main` 主窗口并 `emit_to("main", "open-agent-session", { projectId, sessionId })`，主窗口自动定位到对应 Session。 |

### 4.3 前端双轨路由隔离策略

在 [`src/app/app.tsx`](../../../src/app/app.tsx) 顶层按 `windowMode` 分流，**两套 Shell 共享全部业务 Feature 组件与 Hook，不复制业务逻辑**：

```text
src/app/app.tsx
├── windowMode === "multi"  ──▶ LegacyProjectApp（零改动保留现有 ProjectHome + AppShell + 多窗跳转）
└── windowMode === "single" ──▶ SingleWindowWorkbenchApp（新单窗口壳：全局 ProjectScope + 三态 Session 栏 + 复用现有 Agents/Issues/PR/Code/Changes/Terminals/Settings）
```

这样做的好处是：
1. 老模式代码路径几乎零侵入，随时切回即可对照排查回归；
2. 新模式直接复用现有的 `AgentsSessionPane`、`SessionSidePanel`、`IssuesActivityBoard`、`ChangeRequestPanel`、`CodeActivity`、`ChangesActivity`、`ProjectTerminalsActivity`，将工程风险严格收敛在「Shell 导航层 + 跨项目列表查询 + 后端运行态解耦」三块。

---

## 5. 分阶段实施路线建议

1. **阶段 0（立即止血，独立小 PR）**：修复 `session-logs/replay/` 归档冗余全量拷贝与删除漏清 `replay/` / `agent-attachments/`，为 JSONL 写入增加单条输出 `64 KiB` 截尾（解决当前磁盘膨胀痛点）。
2. **阶段 1（单窗口双轨骨架 + 开关落地）**：落地 `window_mode` 偏好开关、后端单窗口进程保活解耦、跨项目 Sessions/Issues/PRs 列表查询，以及选定方案（A / B / C）的单窗口 Shell。
3. **阶段 2（Session 渲染体验升级）**：
   - 利用现有 `subagentId` 实现点击 Sub-agent 卡片在右侧抽屉实时查看执行流；
   - 补齐 `AgentMarkdown` 内联图片渲染 + `ViewedImagesTimelineRow` 折叠不藏图 + Lightbox；
   - 实现同轮连续工具调用聚合折叠（WorkLog 分组）与安全沙箱 HTML 原型内联预览卡。
4. **阶段 3（跨 Provider 切换探索）**：将 `agent_sessions.provider_session_id` 演进为 1:N `session_provider_threads` 子表，先支持回合间隙切换 Provider + 16K token 预算裁剪 Handoff，再按需评估 Codex/ACP 运行中打断接管。
