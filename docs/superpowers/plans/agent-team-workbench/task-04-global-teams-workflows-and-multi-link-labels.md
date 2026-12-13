# 任务 04：纯全局「小队」「工作流（仅编排进行中）」与「多关联标签」配置体系

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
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

- [x] 「小队」默认表格列表、复制仅在详情、详情页「小队规范与调度」在第一 Tab、「成员配置」在第二 Tab，全部返回按钮纯「返回」。
- [x] 「工作流」菜单点击默认展示列表；流水线轨道无节点间插入与竖线、底部追加并支持拖拽重排；默认返工上限为 `1`；仅包含 4 类原语，无 Issue 状态映射字段。
- [x] 「标签」支持关联多个工作流与多个技能，编辑器采用 `+` 号可搜索多选下拉，列表按序清晰展示；删除存在级联清理与二次确认。
- [x] 全量 Rust / 前端静态检查与单测门禁通过。

---

## 计划校准

1. **提前预置 `projects.default_workflow_id` 与扩展 4 套工作流模板**：
   - 原计划：新建 `agent_teams`、`team_members`、`workflow_definitions` 及 3 套内置模板；项目级默认工作流字段留待下游建设。
   - 实际调整：在 `src-tauri/migrations/0076_agent_teams_workflows_and_multi_link_labels.sql` 提前为 `projects` 增加可空外键 `default_workflow_id INTEGER REFERENCES workflow_definitions(id) ON DELETE SET NULL`，支撑删除工作流时清理引用及 `boundProjectNames` 统计（项目设置 UI 选择入口与 `ProjectSummary` 暴露留待任务 05 `#18` 补齐）；`src-tauri/src/features/workflow/templates.json` 扩展为 4 套内置模板（`fullstack` / `bugfix` / `single` / `blank`「空白流水线」），首次迁移 Seed 仍只落盘前 3 套（`标准研发交付` 为默认）。
   - 原因与下游影响：提前建立外键完整性，避免工作流删除残留悬空项目引用，并为任务 05 与任务 07 提供统一数据基线。
2. **存量重名标签平滑合并、`issues.label_ids` 重映射与 `workflowSkill` 过渡派生**：
   - 原计划：标签改纯全局后去掉作用域列与单技能模型，改为关联多工作流与多技能。
   - 实际调整：`0076` 按 `lower(name)` 合并存量活跃标签（`global` 优先、次小 `id` 胜出），重映射并保序去重 `issues.label_ids`，将原 `workflow_skill` 回填至 `label_skills` 并统一把保留活跃行改为 `scope = 'global', project_id = NULL`（建 `idx_project_labels_global_unique_name`）；后端 `ProjectLabelRecord`（`src-tauri/src/types/project_label.rs`）与 `IssueLabelRecord`（`src-tauri/src/types/issue.rs`）保留 `scope`、`projectId` 与 `workflowSkill` 兼容字段（`workflowSkill` 随 `label_skills` 变更自动重算为首个活跃技能名），`list_project_labels` 统一忽略传入作用域返回全部全局标签。
   - 原因与下游影响：保证历史数据库平滑升级零丢失，同时为仍读取 `workflowSkill` 的 `src/features/issues/issue-run/issue-run-dialog.tsx` 保留过渡期零中断兼容，待任务 05 改造启动弹窗时统一切换消费 `skillIds` 与 `workflowIds`。
3. **`settings/service.rs` 拆瘦退出白名单与浏览器实测修复检查器横向溢出**：
   - 原计划：在设置服务中扩展标签关联接口并落地前端配置页与布局测试。
   - 实际调整：将多关联标签校验与事务逻辑拆入 `src-tauri/src/features/settings/label_links.rs` 与 `src-tauri/src/features/settings/label_links_helpers.rs`，使 `src-tauri/src/features/settings/service.rs` 降至 778 行并从 `scripts/rust-file-size-allowlist.txt` 移除；在 Ticket 07 落地 `src/features/studio/studio-t04-layout.browser.test.tsx` 真实浏览器布局实测期间捕获到节点检查器横向溢出，随手为 `src/features/studio/workflows/studio-workflow-node-inspector.tsx`、`src/features/studio/workflows/studio-workflow-node-primitive-fields.tsx` 与 `src/shared/agent-models/agent-model-combobox.tsx` 补齐 `minmax(0, 1fr)` / `min-w-0` / `overflow-hidden` 截断约束；并彻底删除失去引用的 `src/shared/layout/scope-filter-bar.tsx` 与 `isGlobalLabelOverridden`。
   - 原因与下游影响：消除 `settings/service.rs` 历史文件体积债并确保窄视口下工作流编排检查器不发生横向溢出。

## 完成记录

### 分票交付与 Commit 清单（分支 `issue-515-redwhisk`，基线 `ee53558219acece3bae58257da23305314b523e4`）

1. **Ticket 01（Commit `47b012d23904e24b2d85c50c424f17ca25bfb332`）**：新增小队与工作流数据库迁移及仓储层
   - 新增 `src-tauri/migrations/0076_agent_teams_workflows_and_multi_link_labels.sql`（登记于 `src-tauri/src/db/migration_list_tail.rs`）与 `src-tauri/src/db/migration_0076_tests.rs`，新建 6 张表与 `projects.default_workflow_id`，实现重名标签合并与 `issues.label_ids` 重映射、默认研发小队与 3 套内置工作流幂等播种；
   - 新增 `src-tauri/src/types/{agent_team,workflow}.rs`、仓储 `src-tauri/src/db/{agent_team_repository,agent_team_repository_helpers,agent_team_ref_queries,workflow_repository,workflow_node_codec,workflow_ref_queries,workflow_snapshot_query,project_label_links_repository}.rs` 及对应单元测试，改造 `src-tauri/src/db/project_label_repository.rs`。
2. **Ticket 02（Commit `8a13a7a0dabaa1bda6c8f668a14b653c889e37ed`）**：新增小队后端命令并接通智能体与技能删除影响
   - 新增 `src-tauri/src/features/agent_team/{mod,commands,service,validation,helpers}.rs` 及 `service_tests.rs`、`service_impact_tests.rs`、`service_validation_tests.rs`，注册 8 个命令（`list_agent_teams`、`get_agent_team`、`save_agent_team`、`duplicate_agent_team`、`set_default_agent_team`、`get_agent_team_delete_impact`、`delete_agent_team`、`get_team_member_delete_impact`）；
   - 接通 `src-tauri/src/features/settings/studio_agent_service.rs` 与 `src-tauri/src/agent_skill/managed/lifecycle.rs` 的 `teamMemberRefs` / `labelRefs` 影响统计与删后清理，新增前端 `src/shared/commands/agent-team-commands.ts` 及单测，同步 `src/shared/commands/__parity__/rust-dto-signatures.json`、`docs/architecture-design/tauri-contract.md` 与 i18n。
3. **Ticket 03（Commit `5efc7b2c21f0d29bff4437cbb72eebe8e160aa92`）**：新增工作流后端命令与多关联标签后端接口
   - 新增 `src-tauri/src/features/workflow/{mod,commands,service,validation,templates}.rs`、`templates.json` 及 `service_tests.rs`、`snapshot_tests.rs`、`validation_tests.rs`，注册 10 个命令（`list_workflow_templates`、`list_workflow_definitions`、`get_workflow_definition`、`create_workflow_from_template`、`save_workflow_definition`、`duplicate_workflow_definition`、`set_default_workflow_definition`、`get_workflow_delete_impact`、`delete_workflow_definition`、`get_workflow_execution_snapshot`）；
   - 新增 `src-tauri/src/features/settings/{label_links,label_links_helpers}.rs`，改造 `src-tauri/src/features/settings/commands.rs`（新增 `get_project_label_delete_impact`、`list_project_labels` 忽略作用域、派生兼容 `workflowSkill`）与 `src-tauri/src/features/issue/{service,validation}.rs` 填充 `IssueLabelRecord`，`src-tauri/src/features/settings/service.rs` 降至 778 行并从 `scripts/rust-file-size-allowlist.txt` 移除；新增前端 `src/shared/commands/workflow-commands.ts` 与更新 `src/shared/commands/label-commands.ts`。
4. **Ticket 04（Commit `c2ef50a0989714d8db6a29d91696d3df09ef31c1`）**：新增工作室共享编辑器、有序多选组件与技能深链
   - 新增 `src/features/studio/components/{studio-markdown-editor,ordered-multi-select-chips}.tsx` 及单测，抽离并复用技能 Markdown 预览逻辑，打通 `src/features/studio/skills/{studio-skill-detail,studio-skills-panel}.tsx` 与 `src/features/studio/studio-activity.tsx` 的小队成员跨区深链跳转。
5. **Ticket 05（Commit `c5b93142c0825e18abd65903a1855a3819774dc4`）**：新增工作室小队列表与双标签详情配置界面
   - 新增 `src/features/studio/teams/`（11 个生产文件：`use-studio-teams.ts`、`use-team-member-draft.ts`、`use-team-profile-models.ts`、`team-draft-utils.ts`、`studio-teams-list.tsx`、`studio-team-detail.tsx`、`studio-team-overview-tab.tsx`、`studio-team-members-tab.tsx`、`studio-team-member-editor.tsx`、`studio-team-delete-dialog.tsx`、`studio-teams-panel.tsx` 及 8 个单测）并接入 `src/features/studio/studio-activity.tsx`。
6. **Ticket 06（Commit `c6aa1ee6e7affa24189ab10ef01396fd4d85e061`）**：新增工作室工作流列表与进行中流水线编排界面
   - 新增 `src/features/studio/workflows/`（11 个生产文件：`use-studio-workflows.ts`、`use-workflow-node-draft.ts`、`workflow-draft-utils.ts`、`studio-workflows-list.tsx`、`studio-workflow-create-dialog.tsx`、`studio-workflow-detail.tsx`、`studio-workflow-pipeline-track.tsx`、`studio-workflow-node-inspector.tsx`、`studio-workflow-node-primitive-fields.tsx`、`studio-workflow-delete-dialog.tsx`、`studio-workflows-panel.tsx` 及 8 个单测）并接入 `src/features/studio/studio-activity.tsx`，删除 `src/features/studio/studio-placeholder-panel.tsx` 并更新 `docs/architecture-design/project-map.md`。
7. **Ticket 07（Commit `d2047f2a1daeb79142a646ad3b0e9cc45d9c6083`）**：重构工作室纯全局多关联标签并补充浏览器布局测试
   - 重构 `src/features/studio/{use-studio-labels,studio-labels-panel,studio-label-form}.tsx` 并新建 `src/features/studio/studio-label-delete-dialog.tsx`，收口 `src/features/issues/use-issue-label-catalog.ts` 为单次 `listProjectLabels()` 读取，彻底删除 `src/shared/layout/scope-filter-bar.tsx` 与 `isGlobalLabelOverridden`；新增 `src/features/studio/studio-t04-layout.browser.test.tsx` 并修复节点检查器与 `AgentModelCombobox` 横向溢出。
8. **Ticket 08（纯文档校准与下游交接）**：
   - 核实 Ticket 01–07 提交文件与对外契约，同步更新 `CONTEXT.md`、`docs/domain/data-model.md`、`docs/architecture-design/project-map.md`、`docs/architecture-design/tauri-contract.md`、本任务文档、`docs/superpowers/plans/agent-team-workbench/README.md` 及下游 `task-05` / `task-07` 计划文档与 GitHub Issue `#18` / `#20` 契约交接评论。
   - 门禁记录：Ticket 01–03 逐票通过 `bash scripts/check-rust-gates.sh` 与 `bash scripts/run-cargo-filter.sh --changed`，Ticket 02–07 逐票通过 `bash scripts/check-frontend-gates.sh`（Ticket 07 自动触发并包含 `pnpm test:browser`）；Ticket 08 复核 `node scripts/check-doc-links.mjs` 与 `node scripts/check-doc-links.mjs --from ee53558219acece3bae58257da23305314b523e4` 均 0 断链 0 违规通过（共检查 186 个文件）。
