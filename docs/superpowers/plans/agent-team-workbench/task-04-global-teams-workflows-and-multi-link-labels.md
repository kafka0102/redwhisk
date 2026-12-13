# 任务 04：纯全局「小队」「工作流（仅编排进行中）」与「多关联标签」配置体系

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
| GitHub Issue | [#17](https://github.com/kafka0102/redwhisk/issues/17) |
| 前置依赖 | [任务 03（`#16`）](./task-03-studio-nav-global-agents-and-dual-track-skills.md) |
| 直接后续 | [任务 05（`#18`）](./task-05-issues-board-pr-flow-detail-and-smart-launch.md)、[任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md) |
| 总计划 | [README](./README.md) |

---

## 目标

完成「工作室」剩余三大核心配置体系与持久化：
1. **小队（Agent Teams）**：三层解耦中连接「智能体」与「工作流」的中间层，支持表格列表 + 全宽双 Tab 详情工作区（`小队规范与调度` / `成员配置`）。
2. **工作流（Workflows）**：与 Issue 状态彻底解耦、**仅编排「进行中（`running`）」阶段**的 4 类原语流水线配置，默认进列表、点进拖拽轨道编排，默认返工上限 **`1` 轮**。
3. **标签（Labels）**：纯全局标签升级为支持按优先级有序关联**多个工作流**与**多个技能**，采用 `+` 号可搜索多选选择器，避免标签关联项过多撑爆表单。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与任务 03（`#16`）完成记录为唯一基准。
- **承接任务 03（`#16`）**：
  - **「工作室」双栏导航与标签承载**：一级入口 `studio` 路由至 `StudioActivity`（`src/features/studio/studio-activity.tsx`），`StudioSection`（`src/features/studio/studio-types.ts`）固定为 `"agents" | "skills" | "teams" | "workflows" | "labels"`，由 `StudioMenu`（`src/features/studio/studio-menu.tsx`）无分组小标题直排；当前 `"labels"` 已由 `StudioLabelsSection`（`src/features/studio/studio-labels-panel.tsx`）承接，`"teams"` 与 `"workflows"` 先由 `StudioPlaceholderPanel`（`src/features/studio/studio-placeholder-panel.tsx`）占位，T04 直接替换为正式面板。
  - **纯全局智能体与双轨技能注册表**：`0075_dual_track_skills_and_delivery_receipts`（`src-tauri/migrations/0075_dual_track_skills_and_delivery_receipts.sql`）已将存量活跃 `project` 级 `agent_profiles` 与 `saved_agent_skills` 平滑提升为 `scope = 'global', project_id = NULL`（技能重名按 `lower(name)` 软删重复项），并在 `saved_agent_skills` 扩展 `source_kind`（`'managed'` / `'local'`）、`source_origin`、`source_url`、`managed_path`、`content_sha256`、`summary` 字段；`list_agent_profile_models` 支持 `projectId: null` 查询全局智能体运行时模型列表。
  - **共享层入口与预留小队引用契约**：前端跨 feature 共享层已落于 `src/shared/agents/`（`agent-visuals.ts`、`agent-profile-order.ts`、`agent-profile-visibility.ts`、`agent-display-mode.ts`）、`src/shared/agent-skills/`（`managed-skill-commands.ts`、`saved-agent-skill-display.ts`）与 `src/shared/commands/{agent-profile-commands,studio-agent-commands,tui-hook-commands,label-commands}.ts`（严禁从 `src/features/studio/` 跨导入 `src/features/settings/` 或 `issues/`）；后端 `AgentProfileDeleteImpact.teamMemberRefs`（`src-tauri/src/types/studio_agent.rs`）与 `SavedAgentSkillDeleteImpact.teamMemberRefs`（`src-tauri/src/types/managed_skill.rs`）已预留空数组结构供 T04 落地 `agent_teams` / `team_members` 后接入删除影响查询。
- 严格遵循设计约束：工作流内绝不出现 `待规划 / 待办 / 人工验收 / 已完成 / 已取消` 等 Issue 状态节点，且默认返工上限为 `1` 轮（用户可在节点检查器内调整）。

---

## 范围与设计要求

### 1. 纯全局「小队」数据模型与界面
- 落库 `agent_teams` 与 `team_members`：小队含名称、Markdown 简介规范、是否默认、可选 Leader 成员开关及成员调度轮数熔断上限；成员含头像单字徽标与色值、一句话摘要、绑定智能体、默认模型（随智能体能力切换或只读）、只读/读写工具权限、挂载必选/可用技能、Markdown 常驻职责指令。
- **列表页**：采用紧凑表格（不平铺卡片、列表不放复制按钮），保留「编辑」「删除（带确认）」与「新建小队」。
- **详情页**：左上角统一点「返回」回列表，右上方提供「复制」「设为默认」「删除（带确认）」「保存」；下方双 Tab：**Tab 1「小队规范与调度」**放前（全宽 Markdown 简介编辑器 + Leader 与熔断配置 + 关联工作流），**Tab 2「成员配置」**放后（左花名册排序与增删复制 + 右全宽成员直接编辑）。

### 2. 纯全局「工作流」数据模型与流水线编排
- 落库 `workflow_definitions` 与内置基础模板（标准研发交付 / Bug 快速修复 / 单步直出），仅绑定默认小队，仅编排 `running` 阶段内部步骤，出入口锚点固定（入口 `Issue 进入进行中` → 出口 `流转至待验收`）。
- **列表页**：点击「工作流」菜单默认先进入列表表格（含名称、默认小队、节点链概览、绑定项目），保留「编排」「删除（带确认）」与「新建工作流（选模板）」。
- **详情编排页**：左键仅保留纯「返回」；中左采用紧凑序列化流水线轨道（只读起止锚点、节点间紧邻串联不留间隙加号和竖线、底部单按钮「添加节点」追加至末尾 + 拖拽排序调整位置、可选节点直接复选开关）；右侧动态检查器随所选原语类型（`interactive` 交互会话 / `agent` AI 自动 / `script` 脚本门禁 / `approval` 人工关口）切换字段，包含 `rejectTo`（仅限严格上游祖先）与 **返工上限默认 `1` 轮**。

### 3. 「多关联标签」配置重构
- 去掉任何全局/项目作用域列与筛选。
- 支持为每个标签按有序数组关联 **0..N 个工作流** 与 **0..N 个技能**；工作室列表展示两列有序徽标（关联工作流 / 关联技能）。
- 新建/编辑标签弹窗使用**左侧已选有序徽标（支持点 `×` 取消）+ 末尾 `+` 号打开带搜索框的多选下拉**，配合固定定位防底栏遮挡；删除标签、删除工作流、删除技能时交叉校验并清理关联引用。

### 不做项（边界）
- 本任务完成配置态保存，不执行真实工作流 Run 与引擎调度（由任务 07 负责），也不改 Issues 看板和执行工作区（由任务 05、06 负责）。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 以下页面为准：
- **工作室 → 小队**（列表表格 → 双 Tab 详情）；
- **工作室 → 工作流**（默认列表态 → 详情拖拽流水线与节点检查器，默认返工上限 1）；
- **工作室 → 标签**（双关联列 + 新建/编辑 `+` 号可搜索多选弹窗）。

---

## 下游衔接

- **交付给任务 05**：全局工作流列表、小队列表及标签的有序 `workflowIds` / `skillIds`，用于驱动「启动执行」弹窗的按标签排序与默认首项命中。
- **交付给任务 07**：冻结快照所需的 `agent_teams`、`team_members`、`workflow_definitions` 完整 Schema 与只读快照查询接口。

---

## 验收标准

- [ ] 「小队」默认表格列表、复制仅在详情、详情页「小队规范与调度」在第一 Tab、「成员配置」在第二 Tab，全部返回按钮纯「返回」。
- [ ] 「工作流」菜单点击默认展示列表；流水线轨道无节点间插入与竖线、底部追加并支持拖拽重排；默认返工上限为 `1`；仅包含 4 类原语，无 Issue 状态映射字段。
- [ ] 「标签」支持关联多个工作流与多个技能，编辑器采用 `+` 号可搜索多选下拉，列表按序清晰展示；删除存在级联清理与二次确认。
- [ ] 全量 Rust / 前端静态检查与单测门禁通过。

---

## 计划校准

（待开工校准）

## 完成记录

（尚未开始）
