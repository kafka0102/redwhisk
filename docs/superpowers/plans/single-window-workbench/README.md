# RedWhisk 单窗口工作台（方案 A）分步实施计划

> 这是本次单窗口改版工作的**唯一串行执行入口**。每个任务由新开会话的 Agent 独立领取、实现、验证、对照原型，并在提交前完成**双向文档校准**，确保下一任务永远基于最新代码事实开工。

---

## 1. 基本信息

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成（任务 1–5 全部完成） |
| 初始基线 | `issue-430-redwhisk`，`51cf0abc` |
| 调研报告 | [T3 Code 深度能力调研与 RedWhisk 对比](../../../survey/2026-12-05-t3code-capabilities-and-single-window-redesign-research.md) |
| 设计规格 | [单窗口工作台改版方案设计（方案 A 定案）](../../specs/2026-12-05-single-window-workbench-redesign-proposals.md) |
| 交互原型 | [2026-12-05-single-window-workbench.prototype.html](../../specs/2026-12-05-single-window-workbench.prototype.html) |
| 最近更新 | 2026-12-06 |

---

## 2. 任务总览与当前状态

| 编号 | 任务 | 状态 | 依赖 | 核心交付 |
| --- | --- | --- | --- | --- |
| 1 | [窗口模式双轨底座与统一设置页](./task-01-window-mode-and-unified-settings.md) | 已完成 | 无 | 已落地 SQLite `0070_app_preferences` 与 `get_window_mode`/`set_window_mode`/`restart_app`、后端单窗口保护与多窗口保存作用域校验、`WindowModeProvider`、`UnifiedSettingsActivity` 统一设置页，以及多窗口 `AppShell` 单一底部 `Bolt` 入口（旧双设置页已清理） |
| 2 | [单窗口主壳、左侧边栏、Draft 与 Agent/Model 联合下拉](./task-02-single-window-shell-and-session-list.md) | 已完成 | 1 | 已默认启用单窗口模式（`WindowMode::Single`）；落地 `SingleWindowWorkbenchApp` 主壳、左侧 `All ▾` + `+` 轻量下拉（列表在上/搜索在下）+ 三态 Tab + 底部 4 个纯图标（含 `Bolt` 设置入口）；扩展跨项目 `list_agent_sessions(project_id: Option<i64>)` 与独立 TUI `initial_prompt`；完成未运行 Draft 不入左栏流程与 `AgentComposer` 双栏 `Agent + Model` 联合下拉 |
| 3 | [Session 单行顶栏、主 Agent 纯净流与 Subagent 独立 Tab](./task-03-session-topbar-and-subagent-tabs.md) | 已完成 | 2 | 已统一移除单/多窗口 Composer 旧 `outputSource` 下拉，主会话固定仅展示主 Agent 并将 `collab_agent`/`sub_agent` 聚合成可点击 `SubagentActivityGroupCard`；单窗口 via `layoutMode="single-row"` 融合 40px 单行工作区控制栏（保真 `ArrowLeftRight` 切换/运行中确认弹窗、生命周期拆分按钮、`⋯` 重命名弹窗与 `PanelRight` 抽屉开关）及左侧独立 Session 双击/右键内联改名；落地按状态优先级排序（运行中置顶）的右侧按需显隐 `Subagent` 列表与中区可关闭保活独立 Tab |
| 4 | [全局 Issues、独立 PRs 与工作区三合一（代码/分支/终端）](./task-04-global-issues-prs-and-workspace.md) | 已完成 | 2、3 | 已扩展 `list_issues` 与 `list_project_change_requests` 跨项目聚合查询；落地全局 Issues 聚合看板与项目下钻（含先选项目新建、Issue↔PR 双向跳转）、独立 PRs 一等视图（`All` 跨项目聚合与逐项目同步）、工作区三合一顶栏与 `SingleWindowTerminalsHost` 常驻保活宿主（冷启动按需加载、双折叠「项目终端 / Session 终端」完整保真）、以及 `⌘K` 跨项目工具速达面板 |
| 5 | [Session 存储瘦身止血与消息流体验增强](./task-05-storage-cleanup-and-stream-enhancements.md) | 已完成 | 3 | 已停止归档拷贝 `replay/` 并增加启动异步清除 + 补齐删除/回滚清理与 JSONL 64 KiB 截尾；新增受控 `read_session_image_preview` 与 Rust 头字节尺寸探测；落地 `AgentMarkdown`/`UserMessageAttachments` 内联图片与统一 `MessageImageLightbox`；落地同轮 `WorklogGroupCard` 折叠与外露缩略图条；落地严格沙箱 `sandbox="allow-scripts allow-forms"` HTML 原型预览卡与全屏弹窗 |

> **阶段核对（2026-12-06）**：任务 1 已在 `issue-431-redwhisk` 分支完成（代码提交：`91c1cc17`、`53d90560`、`a171c3b8`）；任务 2 已在 `issue-432-redwhisk` 分支完成全部实现、门禁与双向文档校准（代码提交：`0e91b2e1`、`60b0df45`、`bd88e39c`、`39637f3c`）；任务 3 已在 `issue-433-redwhisk` 分支完成全部实现、门禁与双向文档校准（代码提交：`3002733f`、`63cb7a68`、`2e71fd4c`、`bf50f661`）；任务 4 已在 `issue-434-redwhisk` 分支完成全部实现、门禁与双向文档校准（代码提交：`ab9a823d`、`2768850a`、`234896f6`、`e3d5494b`、`225ffa91`）；任务 5 已在 `issue-435-redwhisk` 分支完成全部实现、门禁与双向文档校准（代码提交：`4b36542d`、`5daa675a`、`42eac907`、`34a28774`、`d7713734`）；当前：任务 1–5 = 全部已完成。

状态仅允许使用以下值：

- `可开始`：所有前置依赖已完成，可由新 Agent 会话领取。
- `进行中`：Agent 已领取并开始修改。
- `待开始`：前置依赖尚未满足。
- `已完成`：实现、门禁验证、原型对照、完成记录与**后续文档校准**均已提交。
- `阻塞`：外部条件或架构冲突未解；必须在任务文档写明原因与恢复条件。

---

## 3. 串行依赖关系

```text
Task 1（双轨底座 + 统一设置页）
  └──▶ Task 2（单窗口壳 + 左栏 + Draft + Agent/Model 联合下拉）
        └──▶ Task 3（Session 单行顶栏 + 主 Agent 纯净流 + Subagent 中区 Tab）
              ├──▶ Task 4（全局 Issues / 独立 PRs / 工作区三合一）
              └──▶ Task 5（存储瘦身 + WorkLog / 内联图片 / 原型卡）
```

> 建议严格按 **1 → 2 → 3 → 4 → 5** 串行执行，每次完成后校准后续文档再开启下一会话（Task 4 与 Task 5 在 Task 3 完成后理论上解耦，但串行可最大程度减少合并冲突与基线漂移）。

---

## 4. 全局硬约束（所有任务共同遵守）

1. **原型对齐与既有功能零丢失（重中之重）**：
   - 凡原型中已明确画出的布局、导航层级、按钮位置、隐藏/显现条件、排序规则，必须严格以原型与设计规格为准，不得自由发挥或塞入冗余文本（如顶栏已有项目名时，子侧栏禁止重复显示项目名）。
   - **原型因示意篇幅未逐一展开的 RedWhisk 既有功能，必须 100% 与当前生产能力保持一致**，禁止因套用原型简化外壳而砍掉现有功能（详见每个任务文档的「原型外既有功能保真清单」）。
2. **新旧窗口模式双轨安全**：
   - 窗口模式切换仅保存配置并提示重启生效，不做运行期热切窗口。
   - Task 1 完成后应用默认仍安全运行在既有模式（直到 Task 2 单窗口壳就绪后才将默认值切换为 `'single'`），保证任意单个任务提交后主分支始终可运行、可构建、可测试。
   - 多窗口旧版必须持续可用，且与单窗口共用统一设置页。
3. **RedWhisk 工程红线（遵守根目录 `AGENTS.md`）**：
   - 视觉严格遵守 [`design-guide.md`](../../../architecture-design/design-guide.md)（黑白灰优先、13px 字体、1px 边框、无渐变无卡片阴影、使用 shadcn `Select` 禁用原生 `<select>`）与 [`settings-page-layout.md`](../../../architecture-design/settings-page-layout.md)。
   - 所有新增用户可见文案必须双语补齐 `src/shared/i18n/locales/{zh,en}.json`。
   - 跨 Tauri 边界 DTO 保持 Rust `camelCase` 与 TypeScript 同步，同步更新 [`tauri-contract.md`](../../../architecture-design/tauri-contract.md)。
   - 前端改动过 `bash scripts/check-frontend-gates.sh`（涉及构建配置加 `--with-build`），Rust 改动过 `bash scripts/check-rust-gates.sh`，文档改动过 `node scripts/check-doc-links.mjs`。
   - 默认停留在当前分支提交，未经要求不 `push` / `merge` / `rebase` / `tag`。

---

## 5. 跨任务交接与文档双向校准协议（强制执行）

由于每个任务由新开会话独立开发，**实际实现与原计划出现细微偏差在所难免**。为避免后续任务依据过期文档施工，每个执行 Agent 必须严格遵守以下五步闭环：

### 步骤 1：开工核对
1. 依次阅读：本文件 `README.md` → **紧邻前序任务的「完成记录」与「计划校准」** → 本任务文档 → [设计规格](../../specs/2026-12-05-single-window-workbench-redesign-proposals.md) → [原型](../../specs/2026-12-05-single-window-workbench.prototype.html) → 根目录 `AGENTS.md`。
2. 核对本任务「当前基线」与仓库最新代码是否一致；将本任务在 `README.md` 与任务文档中的状态更新为 `进行中`。

### 步骤 2：范围内实现与既有能力保真
1. 严格按本任务「本任务范围」与「原型外既有功能保真清单」实现，不提前偷跑后续任务，也不顺手重构范围外代码。
2. 如遇必须调整既有设计的技术约束，先在任务文档「计划校准」写明原因与决策再改代码。

### 步骤 3：验证与原型逐项对照
1. 跑通对应代码门禁（前端 `check-frontend-gates.sh` / Rust `check-rust-gates.sh`）与行为测试。
2. 逐条核对本任务「原型对照」和「验收标准」，确保无遗漏项、无多余文本。

### 步骤 4：双向文档校准（提交前必做，缺一不可！）
在创建本地提交**之前**，执行 Agent 必须把**当前真实代码实现**与**原任务文档 + 下一任务文档**逐条比对，并同步更新以下 3 处文档：
1. **更新当前任务文档**：
   - 将元数据状态改为 `已完成`（或 `阻塞`）；
   - 如实填写 `## 完成记录`（含实际改动文件、验证命令与结果、原型对照、**与原计划的所有差异**、未完成遗留项）；
   - 若有差异或范围变动，填写 `## 计划校准`（原计划 / 实际情况 / 原因 / 决策）。
2. **更新下一任务（及所有受影响的后续任务）文档**：
   - 更新其 `## 当前基线`：把本任务实际落地的新文件、命令名、DTO 字段、状态管理方式、以及已提前吸收或遗留未做的项写进去；**文档中写出的每个组件名、Hook 返回字段与 Props 签名必须用 `rg` 对照现行源码核验一致，禁止沿用原计划草案命名或把内部 state 误写为对外透传字段**；
   - 若本任务提前实现了下一任务的某小项 → 在下一任务划除或标注「已在任务 X 落地，不重复做」；
   - 若本任务留下了必须顺延的遗留项 → 明确写入唯一承接任务的「本任务范围」与「验收标准」；
   - 若原型交互或文案因真实约束发生合理微调 → 同步修订设计规格对应段落，保持文档与代码单一真相。
3. **更新本文件 `README.md`**：
   - 在第 2 节状态表中把当前任务改为 `已完成`（附简明实际说明）、把下一个依赖已解除的任务改为 `可开始`，更新「最近更新」日期。

### 步骤 5：检查与提交
1. 运行 `node scripts/check-doc-links.mjs` 与 `git status --short`。
2. 将代码变更与校准后的文档一起创建清晰本地提交（或分“代码提交 + 文档校准提交”，但必须全部提交干净，工作区无残留）。

---

## 6. 各任务直接可用提示词（新开会话复制即用）

> 每完成一个任务并提交后，开新会话复制下一条提示词即可；Agent 会自动读取前序任务的最新校准记录。

### 任务 1 提示词
```text
请严格按照 docs/superpowers/plans/single-window-workbench/README.md 的执行协议，完成任务 1：docs/superpowers/plans/single-window-workbench/task-01-window-mode-and-unified-settings.md。
开工前先核对当前代码基线、设计规格与原型；实现中必须 100% 保留文档中列出的原型外既有设置与窗口能力，不丢失原有功能。
开发并跑通全部门禁验证后、提交之前，必须逐条对照原任务 1 文档核验实际实现差异：如实回写 task-01 的「完成记录」与「计划校准」，更新 README.md 状态表，并同步校准 task-02（及受影响的后续任务文档）的「当前基线」与范围，确保下一任务接手时看到的是最新真实状态。
```

### 任务 2 提示词
```text
请严格按照 docs/superpowers/plans/single-window-workbench/README.md 的执行协议，完成任务 2：docs/superpowers/plans/single-window-workbench/task-02-single-window-shell-and-session-list.md。
开工前务必先读 task-01 的「完成记录」与「计划校准」，再核对本任务文档、设计规格与原型；实现中必须保持原型视觉交互一致，同时 100% 保真原有独立 Session、输入草稿、权限与消息流能力。
开发并跑通全部门禁验证后、提交之前，必须逐条对照原任务 2 文档核验实际实现差异：如实回写 task-02 的「完成记录」与「计划校准」，更新 README.md 状态表，并同步校准 task-03（及受影响的后续任务文档）的「当前基线」与范围，确保下一任务看到最新事实。
```

### 任务 3 提示词
```text
请严格按照 docs/superpowers/plans/single-window-workbench/README.md 的执行协议，完成任务 3：docs/superpowers/plans/single-window-workbench/task-03-session-topbar-and-subagent-tabs.md。
开工前务必先读 task-02 的「完成记录」与「计划校准」，再核对本任务文档、设计规格与原型；重点保真既有 ArrowLeftRight 展示形式切换与确认弹窗、生命周期推进、以及右侧抽屉原有全部信息/变更/文件能力，并确保主会话纯净与 Subagent 中区独立 Tab 体验一致。
开发并跑通全部门禁验证后、提交之前，必须逐条对照原任务 3 文档核验实际实现差异：如实回写 task-03 的「完成记录」与「计划校准」，更新 README.md 状态表，并同步校准 task-04 与 task-05 的「当前基线」与范围，确保后续任务看到最新事实。
```

### 任务 4 提示词
```text
请严格按照 docs/superpowers/plans/single-window-workbench/README.md 的执行协议，完成任务 4：docs/superpowers/plans/single-window-workbench/task-04-global-issues-prs-and-workspace.md。
开工前务必先读 task-02、task-03 的「完成记录」与「计划校准」，再核对本任务文档、设计规格与原型；重点做到零冗余文本、冷启动未选项目时不盲载终端，同时 100% 保持既有 Issues、PR/MR、ProjectTerminalsActivity（含编辑启动命令与快捷命令）、ChangesActivity（分支/更多菜单/未提交/已提交/同步更改）和 CodeActivity（文件树/搜索/多 Tab/编辑/LSP）的全部真实能力。
开发并跑通全部门禁验证后、提交之前，必须逐条对照原任务 4 文档核验实际实现差异：如实回写 task-04 的「完成记录」与「计划校准」，更新 README.md 状态表，并同步校准 task-05（如有交叉影响）的「当前基线」，确保下一任务看到最新事实。
```

### 任务 5 提示词
```text
请严格按照 docs/superpowers/plans/single-window-workbench/README.md 的执行协议，完成任务 5：docs/superpowers/plans/single-window-workbench/task-05-storage-cleanup-and-stream-enhancements.md。
开工前务必先读 task-03、task-04 的「完成记录」与「计划校准」，再核对本任务文档、调研报告与原型；完成存储瘦身止血（去 replay 冗余拷贝、补全删除清理、JSONL 64KB 截尾）与消息流增强（WorkLog 聚合折叠、内联图片/Lightbox、沙箱 HTML 原型卡），同时不破坏既有归档回看、「打开原始会话」与日志字节偏移回读能力。
开发并跑通全部门禁验证后、提交之前，必须逐条对照原任务 5 文档核验实际实现差异，回写 task-05 的「完成记录」与「计划校准」，将 README.md 总状态更新为已完成并同步必要的规格文档与 docs/README.md。
```
