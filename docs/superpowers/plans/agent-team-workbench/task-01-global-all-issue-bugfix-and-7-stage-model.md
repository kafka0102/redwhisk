# 任务 01：All 项目远端 Issue 不可见缺陷修复、Issue 7 阶段模型与全局裁剪

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| GitHub Issue | [#14](https://github.com/kafka0102/redwhisk/issues/14) |
| 前置依赖 | 无（承接总纲 `#13` 与 `base` 分支当前代码基线） |
| 直接后续 | [任务 02（`#15`）](./task-02-loosen-issue-session-1to1-and-worktree-refcount.md)、[任务 05（`#18`）](./task-05-issues-board-pr-flow-detail-and-smart-launch.md)、[任务 09（`#22`）](./task-09-unified-issue-links-tracker-port-and-outbox-sync.md) |
| 总计划 | [README](./README.md) |

---

## 目标

1. 根治用户实测反馈缺陷：在软件内创建 GitHub Issue 且提示同步完成后，全局 `All` 项目看板仍看不到该非本地 Issue 的生产 Bug。
2. 将底层 Issue 生命周期正式扩展为 **固定 7 阶段（4 必选 + 3 全局可裁剪）**：`待规划 planning（可选）` → `待办 backlog（必选）` → `进行中 running（必选）` → `待验收 review（必选）` → `已阻塞 blocked（可选）` → `已完成 completed（必选）` / `已取消 cancelled（可选）`。
3. 在全局设置「Issue 看板」落地 3 项可选阶段的开关配置及关闭迁移策略（关闭 `planning` / `blocked` 且存在存量 Issue 时弹窗确认迁入 `backlog`）。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入的代码与文档事实为唯一基准。
- 直接承接当前主仓 `issue` 表（4 态 `backlog / running / review / completed`）与全局跨项目看板实现，核心涉及 [跨项目看板查询](../../../../src-tauri/src/features/issue/cross_project_board.rs)、[全局看板组件](../../../../src/app/single-window/single-window-global-issues-board.tsx) 与 [设置页面布局规范](../../../architecture-design/settings-page-layout.md)。
- 遵循总定位：看板阶段裁剪配置为**纯全局**设置，不拆项目级阶段配置。

---

## 范围与设计要求

### 1. `All` 项目远端 Issue 不可见缺陷定位与修复
- 按报错链路排查 `hidden_in_all`、跨项目合并分页/limit 截断、远端创建后镜像写库以及前端刷新订阅事件（参考 [统一来源设计 §十六](../../specs/2026-12-11-unified-issue-source-and-progress-sync-design.md)）。
- 补齐「先落失败红测 → 修复 → 覆盖远程创建与同步刷新后全局 `All` 视图立即可见」的端到端回归测试。

### 2. SQLite 7 阶段模型与全局偏好持久化
- 新增数据库迁移，放宽或扩展 Issue 状态枚举约束以支持 `planning`、`blocked`、`cancelled` 三个可选状态（保持历史 4 态数据零破坏升级）。
- 在全局偏好设置中新增并持久化 `enablePlanningStage`、`enableBlockedStage`、`enableCancelledStage` 三个布尔开关（默认开启，可独立关闭）。
- 同步更新 Rust/TS 状态枚举映射、状态流转校验、以及 `docs/domain/state-machine.md`、`docs/architecture-design/tauri-contract.md`。

### 3. 设置页「Issue 看板」与现有看板兼容
- 在现有设置入口下新增全局「Issue 看板」配置页：顶部实时预览当前启用的 4～7 列顺序（含各自阶段颜色标记），下方 3 个 Switch 控制可选列显隐。
- 若存在处于 `planning` 或 `blocked` 的存量 Issue，关闭对应开关前弹出确认弹窗，确认后批量将对应 Issue 安全迁回 `backlog`；关闭 `cancelled` 时仅隐藏列表与看板列，保留历史记录。
- 现有看板、列表与状态下拉框同步适配新状态展示名称与样式（大改版看板样式留待任务 05）。

### 不做项（边界）
- 本任务不新增「工作室」二级导航，不改「小队/工作流」配置，不做 PR 全宽改版（分别由任务 03、04、05 承接）。
- 不重做 `issue_external_refs` 结构（留待任务 09）。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 以下页面为准：
- **设置 → Issue 看板**：全局阶段预览条、3 项可裁剪开关与迁移确认弹窗；
- **Issues 看板 / 状态徽标**：7 阶段名称、顺序与状态标记色。

---

## 下游衔接

- **交付给任务 02**：稳定的 7 阶段 `issues` 表基线，避免后续 Session 关联或引用计数迁移踩状态约束。
- **交付给任务 05**：`getEnabledStages()` 同款全局阶段裁剪查询接口及 7 态状态更新命令，供新版看板/列表双模式与 Issue 详情常驻状态下拉直接消费。
- **交付给任务 09**：明确只有 `进行中` 对应 AI 处理、远程 `open/closed` 与本地 7 阶段互相独立正交的投影规则。

---

## 验收标准

- [x] 复现并修复 `All` 项目看板不可见刚同步/刚创建的 GitHub Issue 缺陷，前后端回归测试在无此修复时先红、修复后全绿。
- [x] Issue 状态完整支持 `planning / backlog / running / review / blocked / completed / cancelled`，仅 `running` 为 AI 执行阶段。
- [x] 设置「Issue 看板」支持裁剪 3 个可选阶段；关闭带存量任务的 `planning` 或 `blocked` 触发确认迁入 `backlog`。
- [x] 前后端 i18n、Tauri DTO 契约及 `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh` 全部通过。

---

## 计划校准

1. **迁移 `0073` 原地改写 `sqlite_schema`**：
   - 原计划：放宽或扩展 Issue 状态枚举约束。
   - 实际调整：`src-tauri/migrations/0073_issues_seven_stage_status.sql` 沿用 `0068` 的 `writable_schema` 豁免模式（在 `src-tauri/src/db/migration_list_tail.rs` 登记并在 `src-tauri/src/db/migrations.rs` 追加豁免），原地改写 `sqlite_schema` 中 `issues.status` 的 CHECK 约束至 7 态并将 `PRAGMA schema_version` 设为 `730000`，零表重建、零历史数据改写。
   - 原因与下游影响：避免重建 `issues` 表引发外键级联风险；T02/T09 扩展 Schema 时可直接基于 7 态 CHECK 约束演进。
2. **`All` 看板远端可见性与跨项目同步全链补齐**：
   - 原计划：排查远端创建同步后全局 `All` 看板不可见的链路。
   - 实际调整：除修正 `src-tauri/src/features/issue/github_issue_mirror/create_cli.rs` 补齐 GitHub `issue view --json` `updatedAt`、经 `src-tauri/src/db/issue_stage_repository.rs`（`IssueStageRepository::insert_remote_mirror_in_transaction`）与 `src-tauri/src/features/issue/github_issue_mirror/sync.rs` 优先按 `remote.updated_at > 0`（否则 `now_ms`）写入三时间戳外，同步修复了 `src-tauri/src/features/project/issue_source_commands.rs`（`update_project_issue_source_settings` 保存后广播 `project-list-changed` `reason = "issue_source_settings"`）、`src/app/single-window/single-window-global-issues-board.tsx`（`SingleWindowGlobalIssuesCreateButton` 过滤 `!project.hiddenInAll`、`SingleWindowGlobalIssuesBoard` 首屏加载纳入串行防竞态）并在 `src/app/single-window/single-window-issues-view.tsx`（`SingleWindowIssuesView`）通过 `src/features/issues/use-all-projects-issue-sync.ts`（`useAllProjectsIssueSync`）为 `All` 视图 `Issues` Tab 补齐仅面向未隐藏 `remote` / `mixed` 项目的跨项目同步工具栏。
   - 原因与下游影响：根治新建远端 Issue 后因时间戳为导入时刻被分页截断、项目来源配置变化未触发重载以及 `All` 缺同步入口的问题；T05 改版 `Issues` 双模式顶栏时可直接复用 `useAllProjectsIssueSync`。
3. **`blocked` 与 `cancelled` 的 Session / Worktree 细粒度语义**：
   - 原计划：笼统约定阶段流转与确认迁移。
   - 实际调整：在 `src-tauri/src/features/issue/stage_transition.rs`、`src-tauri/src/features/issue/stage_transition_execution.rs` 与 `src-tauri/src/features/issue/session_runtime_cleanup.rs` 固化差异化语义：仅 `backlog` 允许 `start_agent_session`；退回 `planning` 按退回待办关闭并软删关联 Session 与日志（无 Session 时可直接在编辑页修改、删除或切换状态）；切入 `blocked` 时若存在运行中 Session 则标 `stopped`（写 `SessionExited`）并停活运行时，**保留 Session 记录与运行日志不软删**，由 `src-tauri/src/features/agent_session/seven_stage_resume.rs` 与 `src-tauri/src/features/agent_session/display_mode_switch.rs` 放行 `blocked` 续接与展示形式切换（续接成功同步推回 `running`）；切入 `cancelled` 将非 `closed` Session 置为 `closed`（写 `SessionClosed`）并停活运行时、保留记录不走合并流、在 `src-tauri/src/features/agent_session/workspace_checkout_filter.rs` 按 `Completed | Cancelled` 释放托管 worktree 分支占用，同时前端 `src/features/agents/` 与 `src/app/single-window/` 对 `cancelled` 终态只读拦截并拒绝直接完成流（`alreadyCancelled`），远端同步对 `cancelled` 保持正交不覆盖。
   - 原因与下游影响：T02 松绑 1:1 Session 与引入 Worktree 引用计数时须保留 `blocked` 停泊不误删与 `cancelled` 不走合并流且正确释放计数；T09 设计 `TrackerPort` 时须继承 `cancelled` 不被远端覆盖及 `planning` / `blocked` 收到远端 `closed` 迁入 `completed` 规则。
4. **`src/shared/issues/` 共享边界落点与大文件拆分**：
   - 原计划：在前端 `issues` / `settings` 直接落地阶段模型。
   - 实际调整：遵循跨 feature 边界规则，将共享 7 阶段元数据与状态工具（`ISSUE_STAGES`、`ISSUE_STAGE_ORDER`、`ISSUE_STAGE_RANK`、`DEFAULT_ISSUE_BOARD_STAGE_SETTINGS`、`getEnabledStages`、`getIssueStageLabel`、`isTerminalIssueStatus`）置于 `src/shared/issues/issue-stages.ts`，配置命令与订阅置于 `src/shared/issues/issue-board-stage-commands.ts` 与 `src/shared/issues/use-issue-board-stage-settings.ts`（`useIssueBoardStageSettings`），供 `settings`、`issues`、`agents` 与 `app/single-window` 四方复用；同时拆分后端 `src-tauri/src/db/issue_stage_repository.rs`、`src-tauri/src/types/issue_board_stage.rs`、`src-tauri/src/types/issue_attachment.rs`、`src-tauri/src/features/settings/issue_board_stage_settings.rs`、`src-tauri/src/features/issue/stage_transition.rs`、`src-tauri/src/features/issue/stage_transition_execution.rs` 与前端 `src/features/issues/issue-detail/issue-initial-stage-field.tsx`、`src/features/issues/issue-detail/issue-status-transition-helpers.ts`、`src/features/settings/settings-issue-board-panel.tsx`、`src/features/settings/settings-issue-board-disable-dialog.tsx`，严守大文件行数棘轮。
   - 原因与下游影响：T05 改造双模式看板、精简详情与常驻纯状态下拉时可直接复用 `src/shared/issues/` 导出。

## 完成记录

### 分票交付与 Commit 清单（分支 `issue-510-redwhisk`，基线 `919bb119714257354b29ad63d2486fbc2c59888c`）

1. **Ticket 01（Commit `6e50a0bb033e9b9cf060aa2e53a703b3929ce718`，13 个文件）**：`All` 看板远端可见性 4 项全修与跨项目同步工具栏
   - 后端：`src-tauri/src/features/issue/github_issue_mirror/create_cli.rs` 补齐 `updatedAt`；`src-tauri/src/db/issue_stage_repository.rs`（`IssueStageRepository::insert_remote_mirror_in_transaction`）与 `src-tauri/src/features/issue/github_issue_mirror/sync.rs` 优先按 `remote.updated_at > 0`（否则 `now_ms`）写入三时间戳；`src-tauri/src/features/issue/cross_project_board.rs` 与 `src-tauri/src/features/issue/cross_project_board_remote_tests.rs` 覆盖端到端查询回归；`src-tauri/src/features/project/issue_source_commands.rs`（`update_project_issue_source_settings`）保存后广播 `project-list-changed`（`reason = "issue_source_settings"`）。
   - 前端：`src/app/single-window/single-window-global-issues-board.tsx`（`SingleWindowGlobalIssuesCreateButton` 过滤 `!project.hiddenInAll`、`SingleWindowGlobalIssuesBoard` 首屏串行重载保护）、`src/features/issues/use-all-projects-issue-sync.ts`（`useAllProjectsIssueSync`）与 `src/app/single-window/single-window-issues-view.tsx`（`SingleWindowIssuesView` 在 `All` 视图 `Issues` Tab 未下钻时渲染跨项目同步工具栏）。
   - 实测门禁：`bash scripts/check-rust-gates.sh` 与 `bash scripts/run-cargo-filter.sh --changed`（`db::` 80、`features::issue::` 313、`features::project::` 67）、`pnpm test:coverage-changed`（6 文件 65/65 用例，0 未覆盖分支）与 `bash scripts/check-frontend-gates.sh`（343 文件 3732 用例）全部通过；Re-Review #2 `Standards: PASS`、`Spec: PASS`。

2. **Ticket 02（Commit `9dec3952b9ab27cfcd6651713adca1cb48ca92ef`，76 个文件）**：SQLite 迁移 `0073` 与 7 阶段状态机后端底座
   - 迁移与 DTO：`src-tauri/migrations/0073_issues_seven_stage_status.sql`、`src-tauri/src/db/migration_list_tail.rs` 与 `src-tauri/src/db/migrations.rs` 原地扩展 `issues.status` CHECK 至 7 态（`PRAGMA schema_version = 730000`）；`src-tauri/src/types/issue.rs` 扩展 `IssueStatus` 7 枚举、`IssueStatusTotals` 7 字段、`CreateIssueInput.status` 与统一 `issue_status_from_str`；拆分 `src-tauri/src/types/issue_attachment.rs`；`src-tauri/src/db/app_preferences_repository.rs` 读取 `enable_planning_stage` / `enable_blocked_stage` / `enable_cancelled_stage`（默认全 `true`）。
   - 状态机与会话联动：`src-tauri/src/features/issue/stage_transition.rs`、`src-tauri/src/features/issue/stage_transition_execution.rs`、`src-tauri/src/features/issue/session_runtime_cleanup.rs` 实现 7 态流转规则与运行时收口；`src-tauri/src/features/agent_session/seven_stage_resume.rs`、`src-tauri/src/features/agent_session/display_mode_switch.rs`、`src-tauri/src/features/agent_session/workspace_checkout_filter.rs` 完成 `blocked` 续接/切展示形式、`planning`/`cancelled` 拒接与托管 worktree 分支释放（保持既有 `src-tauri/src/features/agent_session/original_session.rs` 的 `Completed` 独占判定不变）；`src-tauri/src/features/issue/github_issue_mirror/sync.rs` 固化 `cancelled` 不被远端覆盖及 `planning`/`blocked` 远端关闭迁 `completed`。
   - 实测门禁：`pnpm parity:update`、`bash scripts/check-rust-gates.sh`、`bash scripts/run-cargo-filter.sh --changed`（`--lib` 2421 passed / 1 ignored + `agent_session` 56 + `issue` 70）、`bash scripts/check-frontend-gates.sh`（343 文件 3735 用例，0 未覆盖分支）与 `node scripts/check-doc-links.mjs`（186 文件 0 断链）全部通过；Re-Review #2 `Standards: PASS`、`Spec: PASS`。

3. **Ticket 03（Commit `a37791847162becfcab7660dbaf9d5517c0554e8`，35 个文件）**：全局设置「Issue 看板」持久化、存量迁移与界面
   - 后端：`src-tauri/src/types/issue_board_stage.rs` 新增 `IssueBoardStageSettingsRecord`、`UpdateIssueBoardStageSettingsInput`、`IssueBoardStageSettingsChangedEvent` 与 `ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT`；`src-tauri/src/types/errors.rs` 新增 `CommandErrorCode::SettingsValidationFailed`；`src-tauri/src/features/settings/issue_board_stage_settings.rs` 与 `src-tauri/src/features/settings/commands.rs` 实现 `get_issue_board_stage_settings` 与 `update_issue_board_stage_settings`（未确认触发 `stageMigrationConfirmationRequired`，确认后单事务迁入 `backlog` + 清理关联 Session/日志/运行时 + 广播三类事件）。
   - 前端：`src/shared/issues/issue-stages.ts`、`src/shared/issues/issue-board-stage-commands.ts`、`src/shared/issues/use-issue-board-stage-settings.ts` 落地共享模型与订阅；`src/shared/styles/tokens.css` 新增 7 阶段背景/标记色 token；`src/features/settings/settings-issue-board-panel.tsx`（`SettingsIssueBoardPanel`）、`src/features/settings/settings-issue-board-disable-dialog.tsx`（`SettingsIssueBoardDisableDialog`）与 `src/shared/styles/settings.css` 落地设置「全局 → Issue 看板」。
   - 实测门禁：`pnpm parity:update`、`node scripts/check-doc-links.mjs`、`bash scripts/check-rust-gates.sh`、`bash scripts/run-cargo-filter.sh --changed`（`--lib` 2429 passed / 1 ignored + `--test settings` 24 passed）、`pnpm test:coverage-changed`（7 文件 55 用例，0 未覆盖分支）与 `bash scripts/check-frontend-gates.sh`（347 文件 3748 用例 + `pnpm test:browser` 10 文件 29 用例）全部通过；Review #1 `Standards: PASS`、`Spec: PASS`。

4. **Ticket 04（Commit `6f8b40ecce88f326e87dedd131228d1610d8b3b3`，58 个文件）**：前端 7 阶段看板、列表、详情、新建与会话全视图适配
   - 共享与样式：`src/shared/issues/issue-stages.ts` 统一 `ISSUE_STAGE_ORDER`、`ISSUE_STAGE_RANK`、`getIssueStageLabel`、`isTerminalIssueStatus`；复用 Ticket 03 在 `src/shared/styles/tokens.css` 新增的阶段色 token，经 `src/shared/styles/issues-board.css`、`src/shared/styles/global-responsive.css` 与 `src/shared/styles/issue-detail.css` 实现 4–7 列自适应横向滚动看板、初始阶段选择样式及 Chrome 浏览器实测（`src/features/issues/issues-stage-board.browser.test.tsx`）。
   - 看板、列表与详情/新建：`src/features/issues/use-issue-board-data.ts` 与 `src/app/single-window/single-window-global-issues-board.tsx` 实现动态列与迁移事件重载；`src/features/issues/issue-board-list-model.ts`、`src/features/issues/issue-board-list.tsx`、`src/features/issues/issues-activity-board.tsx` 实现列表按开关隐藏 `cancelled` 与带色点状态徽标；`src/features/issues/issue-detail/issue-status-transition-helpers.ts`、`src/features/issues/issue-detail/issue-status-menu.tsx`（`IssueStatusMenu`）、`src/features/issues/issue-detail/issue-detail-mode.ts`、`src/features/issues/issue-detail/issue-initial-stage-field.tsx`（`IssueInitialStageField`）与 `src/features/issues/issue-detail/issue-labels-picker.tsx`（`IssueLabelsPicker`）落地状态下拉裁剪与确认、`planning` 无 Session 直接可编辑与删/切状态及新建可选初始阶段。
   - 会话侧收口：`src/features/agents/session-pane/agent-tui-session-view.tsx`、`src/features/agents/session-pane/session-workspace-pane.tsx`、`src/features/agents/agent-session-overlays.ts`、`src/features/agents/use-session-lifecycle-actions.ts` 与 `src/features/agents/single-window/single-window-session-grouping.ts` 完成 `cancelled` 终态只读拦截与 7 态归类收口。
   - 实测门禁：`pnpm test:coverage-changed`（40 文件 626 用例，30 聚焦文件 0 未覆盖分支）与 `bash scripts/check-frontend-gates.sh`（355 文件 3788 用例 + `pnpm test:browser` 11 文件 30 用例）全部通过；Re-Review #2 `Standards: PASS`、`Spec: PASS`。

5. **Ticket 05（纯文档票）**：领域文档、Tauri 契约、完成记录与下游计划校准
   - 同步更新 `CONTEXT.md`、`docs/domain/state-machine.md`、`docs/domain/data-model.md`、`docs/architecture-design/tauri-contract.md`、本任务文档、`docs/superpowers/plans/agent-team-workbench/README.md` 与下游 `task-02` / `task-05` / `task-09` 计划文档（只读核验 `docs/architecture-design/settings-page-layout.md` 已对齐）。
   - 文档校验结果：通过 `node scripts/check-doc-links.mjs`、`node scripts/check-doc-links.mjs --from 919bb119` 与 `bash scripts/check-frontend-gates.sh --static-only`；本地 `docs/superpowers/plans/agent-team-workbench/README.md` 与 `task-02` / `task-05` / `task-09` 文档已校准完成，远端 GitHub Issue `#15`、`#18`、`#22` 的交接评论将在 Ticket 05 文档提交后由编排者执行 `gh issue comment` 写入。

### 原型对照结论

对照 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html)（重点核对 `docs/superpowers/specs/agent-team-workbench-prototype/views-settings.js`、`docs/superpowers/specs/agent-team-workbench-prototype/views-board.js`、`docs/superpowers/specs/agent-team-workbench-prototype/data.js` 与 `docs/superpowers/specs/agent-team-workbench-prototype/actions.js`）：
- **设置 → 全局 → Issue 看板**：位于「个人资料」与「项目管理」之间，展示「阶段顺序与全局裁剪」4–7 列带色点预览条、三项 Switch 开关与存量数量提示，以及关闭非空 `planning` / `blocked` 时的迁移至待办确认弹窗，与原型一致。
- **7 阶段模型与现有界面适配**：7 阶段顺序（`planning` → `backlog` → `running` → `review` → `blocked` → `completed` / `cancelled`）、语言标签、4–7 列横向自适应看板、列表模式隐藏 `cancelled` 与带色点状态徽标、详情受控状态流转菜单以及新建页启用 `planning` 时的初始阶段选择均与原型一致；看板大改版（移除来源筛选条、列头角色文案与全宽 PR 列表→详情流）严格按不做项边界留待 T05。
