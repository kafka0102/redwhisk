# 任务 09：统一 Issue 来源抽象（`issue_links`、`TrackerPort`、Outbox 进展回写与远程评论拉取）

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| GitHub Issue | [#22](https://github.com/kafka0102/redwhisk/issues/22) |
| 前置依赖 | [任务 01（`#14`）](./task-01-global-all-issue-bugfix-and-7-stage-model.md)、[任务 05（`#18`）](./task-05-issues-board-pr-flow-detail-and-smart-launch.md)、[任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md) |
| 直接后续 | [任务 10（`#23`）](./task-10-multica-adapter-directives-and-retro-loop.md) |
| 总计划 | [README](./README.md) |

---

## 目标

将现有单一外键 `issue_external_refs` 泛化为多角色 **`issue_links`**（`origin / published / mirror`），扩展 **`TrackerPort`** 为统一能力适配器与能力探测声明，补齐生产路径长期缺失的**远程评论/事件增量拉取**，并落地**「先本地落库、后异步 Outbox 原地更新进展卡」**机制与「本地 Issue 推送到远程 / 关联已有远端」闭环，彻底解决历史评论写回空转与离线/只读阻塞问题。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与前序任务完成记录为唯一基准。
- **承接任务 01（`#14`）**：
  - 7 阶段 SQLite 约束已通过 `0073_issues_seven_stage_status`（`src-tauri/migrations/0073_issues_seven_stage_status.sql`）落地，共享状态解析与枚举位于 `src-tauri/src/types/issue.rs`（`IssueStatus`、`issue_status_from_str`），远端镜像初次同步建单事务入口位于 `src-tauri/src/db/issue_stage_repository.rs`（`IssueStageRepository::insert_remote_mirror_in_transaction`，以 `remote.updated_at > 0` 回落 `now_ms` 写入 `created_at` / `updated_at` / `status_changed_at`）。
  - `src-tauri/src/features/issue/github_issue_mirror/sync.rs` 已固化 7 阶段与远端开/关轴正交规则：`cancelled` 本地状态不被远端 `open` / `closed` 覆盖；`planning` / `blocked` 收到远端 `closed` 时迁入 `completed` 并写 `issue_status_changed`（`running` 收到远端关闭保持 `running` 并标记 `remoteClosedWhileRunning`）。
  - 来源设置修改广播 `project-list-changed`（`reason = "issue_source_settings"`，定义于 `src-tauri/src/features/project/issue_source_commands.rs`）与 `All` 视图跨项目同步钩子（`src/features/issues/use-all-projects-issue-sync.ts`）已落盘；T09 将 `issue_external_refs` 泛化为 `issue_links` 与 `TrackerPort` 时须继承上述 `cancelled` 不被远端覆写、`planning` / `blocked` 远端关闭映射及导入时间戳语义。
- **承接任务 05（`#18`）**：
  - **本地评论命令与前端包装**：后端 `src-tauri/src/features/issue/comment_commands.rs` 已注册 `add_issue_comment`（`AddIssueCommentInput { projectId, issueId, body }` 定义于 `src-tauri/src/types/issue.rs`；校验 `commentBodyEmpty` / `issueNotInProject` / `issueNotFound`，写入 `issue_comments` 与 `IssueCommentAdded` 并广播 `issue-timeline-changed` 与 `project-list-changed` `reason = "issue_activity"`）；前端 `src/features/issues/issue-timeline-commands.ts` 导出 `AddIssueCommentInput` 与 `addIssueComment`。
  - **3 类左置头像与评论输入框**：`IssueTimeline`（`src/features/issues/issue-detail/issue-timeline.tsx`，带 `key` + `epoch` 隔离）已拆出 `IssueTimelineAvatar`（`src/features/issues/issue-detail/issue-timeline-avatar.tsx`，区分 `system` / `agent` / `user` 3 类 `24×24` 圆角左置头像并支持远端 `avatarUrl` 失败回退首字母，供 T09 远程评论与进展卡直接复用）及 `IssueCommentComposer`（`src/features/issues/issue-detail/issue-comment-composer.tsx`）。
  - **右侧「项目与关联」卡片与 `+ 关联远端` 挂点**：`IssueReadOnlyPage`（`src/features/issues/issue-detail/issue-read-only-page.tsx`）对所有只读 Issue 常驻渲染 `IssueDetailSideCards`（`src/features/issues/issue-detail/issue-detail-side-cards.tsx`），其中「项目与关联」卡片右上角已收口 `+ 关联远端` 入口与内部 Portal 弹窗（当前提供前置引导与前往项目 Issue 设置快捷入口，T09 可直接接入推送到远端 / 关联已有远端表单与多 `issue_links` 角色展示）。
- **承接任务 07（`#20`）**：
  - **已落盘 `workflow_run_events` 表与单调 `seq` 幂等游标（`src-tauri/migrations/0077_workflow_runs_and_nodes.sql`）**：
    - 表结构：`seq INTEGER PRIMARY KEY AUTOINCREMENT`、`run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE`、`issue_id INTEGER NOT NULL`、`project_id INTEGER NOT NULL`、`node_id TEXT`（Run 级事件为 `NULL`）、`event_type TEXT NOT NULL`、`attempt INTEGER NOT NULL DEFAULT 0`、`rework_count INTEGER NOT NULL DEFAULT 0`、`payload_json TEXT NOT NULL`、`created_at INTEGER NOT NULL`；索引 `idx_workflow_run_events_run_seq (run_id, seq ASC)` 与 `idx_workflow_run_events_issue_seq (issue_id, seq ASC)`。
    - Outbox 可直接以 `(run_id, seq)` 作为全局唯一幂等序号，并通过 `WorkflowRunRepository` / `list_workflow_run_events`（`afterSeq`, `limit`）断点补拉漏收事件，无需自建第二套事件源。
  - **脱敏载荷格式（`src-tauri/src/features/workflow/engine/sanitize.rs`）**：所有事件在入库前经 `RunEventDraft::sanitized` 调用 `sanitize_event_payload` 递归清洗，将敏感键（`token` / `secret` / `password` / `passwd` / `api_key` / `apikey` / `credential` / `authorization`）、`Bearer ...` 及 `sk-` / `ghp_` / `gho_` / `github_pat_` / `xoxb-` / `xoxp-` / `AKIA` 令牌替换为 `[REDACTED_SECRET]`，并将本机绝对路径替换为 `[REDACTED_PATH]`；T09 Outbox 投递至远端前仍应保留不可外泄路径/凭证的断言验证。
  - **9 种标准化 `WorkflowRunEventType` 枚举（`src-tauri/src/types/workflow_run.rs`）及实测 `payload` 形状**：
    - `run_started`（`{ revision, workflowName, teamName }`）
    - `run_finished`（`{ status: "completed", revision }` 或 `{ status: "cancelled", reason }`）
    - `node_started`（`{ nodeType, attempt }`）
    - `node_succeeded`（`interactive` 为 `{ nodeType: "interactive", decision: "complete", summary }`；`script` 为 `{ nodeType: "script", exitCode: 0, summary }`；`agent` 为 `submit_gate_result` 脱敏 JSON `{ decision, summary, actionRequired, artifacts, findings }`）
    - `node_failed`（`script` 为 `{ nodeType: "script", waitingReason, summary, exitCode? }`；`agent` 经 `submit_gate_result(fail)` 主动失败时载荷为 `gate_json`（`{ decision: "fail", summary, actionRequired, artifacts, findings }`，不含 `nodeType` 与 `waitingReason`）；`agent` 进程/回合异常结束为 `{ nodeType: "agent", waitingReason, summary }`；`agent` 启动失败（`record_node_launch_failure`）为 `{ waitingReason: "agent_process_exited", summary }`（不含 `nodeType`）；应用重启中断恢复为 `{ nodeType, waitingReason: "app_restarted" }`）
    - `node_skipped`（`{ skipReason: "disabled_in_template" | "skipped_at_launch" }`）
    - `gate_waiting`（`approval` 为 `{ nodeType: "approval", waitingReason: "approval_gate" }`；`agent` `require_confirm_after`/`human` 为 `submit_gate_result` 脱敏 JSON；返工目标无效/超限为 `{ decision: "rework", waitingReason: "invalid_reject_target" | "rework_limit_exceeded", ... }`）
    - `gate_decided`（`{ action: "approve" | "rerun" | "reject_to", reason, targetNodeId?, fromReview? }`）
    - `rework`（自动返工为 `{ sourceNodeId, targetNodeId, reason, trigger, exitCode }`；人工打回为 `{ targetNodeId, reason, trigger: "human_reject", revision }`）
  - **事件广播与纯本地建单保护**：`src-tauri/src/features/workflow/engine/runtime_events.rs` 在事务落库后经 `emit_workflow_progress_event` 推送 `workflow-progress-event`（`WorkflowProgressEvent`）；`IssueService::create_local_issue`（`src-tauri/src/features/issue/remote_create.rs`）与 `promote_session_to_workflow`（`src-tauri/src/features/workflow/engine/runtime_promote.rs`）保证自由对话升级新建 Issue 时仅纯本地写库（`source = 'local'`），T09 泛化 `issue_links` 时须保持该纯本地建单与显式推送远端边界。
- 基于现有 [0061 外部引用迁移](../../../../src-tauri/migrations/0061_issue_external_refs.sql)、[完成写回](../../../../src-tauri/src/features/issue/completion/writeback.rs)、[远程时间轴 sync](../../../../src-tauri/src/features/issue/remote_timeline_sync.rs) 与 [ForgeIssuePort](../../../../src-tauri/src/features/issue/github_issue_mirror/port.rs) 展开 expand → contract 演进。

---

## 范围与设计要求

### 1. `issue_links` 与 `project_issue_sources` 数据模型及迁移
- 新建 `issue_links`（支持 `github / gitlab / multica`、`role = origin | published | mirror`、`remote_lifecycle`、`remote_revision`、`text_sync`、`progress_mode`、`capabilities_snapshot`、`sync_status` 含 `read_only`）；从旧表安全回填 `origin` 记录，迁移过渡期双写兼容。
- 新建 `project_issue_sources` 以支持单项目挂接多来源配置（兼顾「项目设置 → Issue 与完成」旧配置兼容）。

### 2. `TrackerPort` 能力探测、改评论与拉取生产评论
- 扩展端口支持 `capabilities()` 能力声明（缺写权限平滑降级为 `read_only` 只落本地并前端提示，不抛阻塞异常）。
- 实测固化 GitHub/GitLab 评论编辑方式（`gh api` / `glab api` PATCH/PUT）为 fixture 测试，补全 `post_comment` 与 `edit_comment`（原地更新进度卡）。
- 打通生产同步管道中缺失的**远程评论与事件增量拉取**，并通过隐藏标记识别过滤我方推送的进展卡避免重复回流成人工评论。

### 3. `issue_sync_outbox` 与进展回写管道
- 新建 `issue_sync_outbox` 与 `issue_comment_remote_posts` 映射表，严格执行「本地先写、Outbox 异步退避投递」与防重复提交幂等键。
- 支持节点进展 `card_plus_milestones`（同一张进度卡原地编辑刷新 + 关键里程碑节点及交付总结追加评论，同时修复现有交付评论空转问题），支持离线入队、恢复后按版本合并补发。
- 支持从详情「项目与关联」发起「本地 Issue 推送到远端（带 `client_token` 崩溃查重与预览确认）」或「关联已有远端条目（明确以远端为准或以本地为准）」。

### 不做项（边界）
- 本任务完成通用端口、Outbox 与 GitHub/GitLab 双适配；**Multica 具体 REST 适配器与 PAT 钥匙串存储**拆入任务 10。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) **Issue 详情右侧「项目与关联」卡片（多 Link 角色显示、`read_only` 只读刷新提醒、`+ 关联远端` 弹窗）** 与 **评论动态流** 为准；业务协议严格依据 [统一 Issue 来源与进度同步设计 §三～§十一](../../specs/2026-12-11-unified-issue-source-and-progress-sync-design.md)。

---

## 下游衔接

- **交付给任务 10**：完整的 `TrackerPort` Trait、`issue_links`、`issue_sync_outbox` 与能力降级/幂等框架，让任务 10 只需专注实现 Multica 适配器而不必重复造轮子。

---

## 验收标准

- [x] `issue_links` 成功从存量 `issue_external_refs` 回填，UI 支持查看主关联 + 镜像关联、`read_only` 降级提醒、推送到远端与关联已有条目。
- [x] 本地工作流节点运行或单 Agent 回合结束后，本地时间轴立刻追加/刷新，Outbox 异步原地刷新远端同一张进展卡；断网或权限只读时不阻塞本地执行，恢复后不发重帖。
- [x] 远程他人评论/状态变更能够正常拉取并带发送者头像展示在 Issue 详情动态中；推送本地 Issue 中途模拟失败重试不产生远端重复单。
- [x] 全量 Rust CLI fixture 集成测试与前后端门禁通过（测试不依赖外网和真实 token）。

---

## 计划校准

（已同步任务 01 `#14`、任务 05 `#18` 与任务 07 `#20` 基线，见「上游承接」；以下记录本任务执行过程中的实际设计与契约校准，并已沉淀至 [ADR-0073](../../../adr/0073-unified-issue-links-tracker-port-and-outbox.md)）

1. **完成与 PR 合并写回一步到位迁入 `issue_sync_outbox`**：
   - **原计划**：重点落地工作流进展卡与里程碑入队 Outbox，并修复单会话交付评论空转。
   - **实际调整**：一步到位将本地完成关闭（`after_local_completion`）、PR/MR 合并写回（`apply_change_request_merge_writeback`，同步修复误读 `issue_writeback_close_on_complete` 而非 `issue_writeback_close_on_pr_merge` 的缺陷）以及 `retry_issue_completion_writeback` 全部迁入 `issue_sync_outbox` 统一调度与退避重试（`src-tauri/src/features/issue/completion/writeback_store.rs`、`merge_writeback.rs`）；旧 `issue_completion_writebacks` 表仅作只读历史兼容（`writeback_legacy.rs`），不再新写；`load_summary` 回读 `issue_comments WHERE kind IN ('delivery', 'progress')` 最新记录。
   - **原因**：彻底消除离线/只读场景下完成收尾与 PR 合并写回的同步阻塞与双轨状态漂移。
   - **对下游影响**：T10（`#23`）接入 Multica 后，所有完成关闭与交付摘要写回自动沿用 `OutboxWorkerHandle` 与 `issue_links` 调度，无需另建完成写回通道。
2. **Issue 详情右侧合并为单张「项目与关联」多 Link 卡与双 Tab `+ 关联远端` 弹窗**：
   - **原计划**：在已有「项目与关联」卡与弹窗入口挂接推送/关联表单与多 Link 角色展示。
   - **实际调整**：彻底移除重复独立的旧 `IssueHostCard`，由 `IssueProjectLinksCard`（`src/features/issues/issue-detail/issue-project-links-card.tsx`）与 `IssueProjectLinkRow`（`src/features/issues/issue-detail/issue-project-link-row.tsx`）统一承载所属项目、多条 `issue_links`（支持 `origin`/`published`/`mirror` 徽标、Outbox 积压计数/错误与重试、`read_only` 单条刷新、解绑、`manual_push` 写透含 `expectedRev` 冲突确认与 `pull` 方向提示，过渡期空 `links` 回退 `projection`）；`IssueLinkRemoteDialog`（`src/features/issues/issue-detail/issue-link-remote-dialog.tsx`）与 `IssueLinkPublishTab`（`src/features/issues/issue-detail/issue-link-publish-tab.tsx`）落地双 Tab（「推送到远端」带 `client_token` 防重、默认 `connection.login` 指派与可选补发进展卡；「关联已有条目」支持 `pull` / `manual_push`），并由 `src/features/issues/issue-detail/issue-link-commands.ts` 统一封装 7 条链路命令。
   - **原因**：对齐交互原型单卡紧凑信息密度，避免主/镜像与宿主卡片重复。
   - **对下游影响**：T10 接入 Multica 只需补充 `availableSources` 与 `TrackerPort` 适配器，即可直接复用现有「项目与关联」多 Link 卡与双 Tab 弹窗。
3. **`project_issue_sources` 后端先行 + 单来源设置页过渡**：
   - **原计划**：落地 `project_issue_sources` 表以支持单项目多来源配置，并兼顾「项目设置 → Issue 与完成」旧配置兼容。
   - **实际调整**：数据库 `0079` 迁移与 `ProjectIssueSourceRepository`（`src-tauri/src/db/project_issue_source_repository.rs`）落地 `project_issue_sources` 与 `projects.issue_progress_mode` 并保持旧列双向同步；前端仅在项目设置页（`IssuesSettingsPanel` / `IssueSourceConnectionCard`，`src/features/settings/settings-issues-panel.tsx`、`settings-issues-connection-card.tsx`）新增「默认进展回写模式」选择器（`card_plus_milestones` 默认 / `card` / `append` / `off`），保持单来源设置流稳定，新建项目向导 `CreateProjectIssuesStep` 未暴露进度模式与多来源选择器。
   - **原因**：T09 仅包含 GitHub/GitLab 双适配且仍与仓库 Git remote 一一对应，过早开放多来源增删 UI 会与单仓库绑定冲突。
   - **对下游影响**：T10（`#23`）接入 Multica 时需在「项目设置 → Issue 与完成」（以及按需 `CreateProjectIssuesStep`）开放多来源管理与两级项目映射配置。
4. **`IssueTimelineEntry.sourceLabel` 稳定 tag + 前端多语言映射**：
   - **原计划**：在时间轴展示 `progress` / `delivery` 评论来源标签。
   - **实际调整**：后端 `src-tauri/src/types/issue.rs`（`IssueTimelineEntry`）与 `src-tauri/src/features/issue/remote_timeline.rs` 仅返回稳定平台或语义 tag（`"GitHub" | "GitLab" | "Multica" | "progress" | "delivery" | "local"`），由前端 `IssueTimeline`（`src/features/issues/issue-detail/issue-timeline.tsx`）经 i18n 映射为本地化展示文案并渲染 Markdown 正文与 `.issue-timeline__entry--progress` 进行中色条。
   - **原因**：严格遵守 Rust 不返回面向 locale 的展示文案边界。
   - **对下游影响**：T10 接入 Multica 远程评论与进展卡时无需改动时间轴前端展示映射（`"Multica"` 已纳入稳定枚举并放行于 `remote_timeline.rs`）。
5. **迁移号顺延至 `0079` 与双端协议实测调整**：
   - **原计划**：未固化迁移序号；原计划分别列 `post_comment` / `edit_comment` 与 `close_issue` 等拆分写法并假设仅 `issue-timeline-changed` 刷新。
   - **实际调整**：因 T08 已占用 `0078`，本任务迁移号顺延至 `src-tauri/migrations/0079_unified_issue_links_sources_and_outbox.sql`（注册于 `src-tauri/src/db/migration_list_tail.rs`）；`TrackerPort`（`src-tauri/src/features/issue/github_issue_mirror/port.rs`）统一由 `set_state(number, target_state: RemoteTargetState)` 承载开启/关闭原因并增加 `has_separate_events_endpoint()` 区分 GitHub 独立事件端点与 GitLab `notes` 内联系统事件；新增 `issue-detail-changed` 事件（由 `outbox_worker.rs` 与 `link_commands.rs` 广播、`issue-read-only-page.tsx` 监听刷新），并在 `issue_link_dual_write.rs` 实现 `issue_links` 与 `issue_external_refs` 过渡期同事务双写兼容；`outbox_tracker.rs` 与 `link_service_helpers.rs` 已为 `multica` 预留适配器接入点（当前返回未支持错误）。
   - **原因**：规避迁移号冲突、适配 GitHub/GitLab API 差异与保护存量 `change_request` 等模块零破坏过渡。
   - **对下游影响**：T10 基于 `0079` 之后的迁移号（如 `0080+`）继续演进，在 `outbox_tracker.rs`、`link_service_helpers.rs` 与设置页挂入 Multica 适配器即可。

## 完成记录

### 真实提交清单与核心交付模块（分支 `issue-520-redwhisk`，基线 `44a74d59..41fc3991`）

1. **`ed2e7930`（`ed2e79304470c0b1c78ad2f05fb75fc0308b4ac2`）**：数据模型、迁移 `0079`、仓储层与双写兼容
   - 新增 `src-tauri/migrations/0079_unified_issue_links_sources_and_outbox.sql`（注册于 `src-tauri/src/db/migration_list_tail.rs`），落盘 `issue_links`、`project_issue_sources`、`issue_sync_outbox`、`issue_comment_remote_posts` 并扩展 `issue_comments`（`kind`/`run_id`/`updated_at`）与 `projects.issue_progress_mode`；
   - 新增/更新 `src-tauri/src/db/{issue_link_repository,issue_link_dual_write,project_issue_source_repository,issue_outbox_repository,issue_external_ref_repository}.rs`、`src-tauri/src/types/project_issue_source.rs`（`IssueProgressMode`）、`src-tauri/src/features/project/{issue_source,create_issue_source}.rs` 与双端 DTO parity。
2. **`54bc22da`（`54bc22dab276115c9a0ea2461b39363e8efc8673`）**：`TrackerPort` 能力探测、评论编辑与生产远程时间轴增量拉取
   - 扩展 `src-tauri/src/features/issue/github_issue_mirror/port.rs`（`TrackerPort`、`TrackerCapabilities`、`RemotePostedComment`、`RemoteCommentPage`、`RemoteEventPage`、`RemoteTargetState`）并新增 `tracker_port.rs`、`tracker_github.rs`、`tracker_gitlab.rs`、`sync_decision.rs`；
   - 更新 `github_issue_mirror/sync.rs`、`remote_timeline.rs`（`ON CONFLICT` 更新正文与头像、放行 `multica`）与 `remote_timeline_sync.rs`（分页增量拉取、隐藏标记过滤与认领补齐）。
3. **`31b03db7`（`31b03db7863fa48f405ed069070b90e55e8bd33d`）**：进展卡渲染、双事件源入队去重与 Outbox 后台投递管道
   - 新增 `src-tauri/src/features/issue/{progress_card,progress_sync,delivery_sync,outbox_worker,outbox_queue,outbox_ops,outbox_tracker}.rs`；
   - 在 `src-tauri/src/app_state.rs` 挂载 `OutboxWorkerHandle`，在 `src-tauri/src/lib.rs` 启停 Worker 并通过 `register_turn_lifecycle_hook` 接入 `TurnCompleted` 单会话交付（过滤工作流节点防重），在 `workflow/engine/` 与 `stage_transition_sessions.rs` 接入工作流事件入队。
4. **`7d54f0fc`（`7d54f0fc4930900d0c16384cfe60eaf7394946f2`）**：完成写回迁入 Outbox 与本地推送/远端关联命令
   - 重构 `src-tauri/src/features/issue/completion/{writeback_store,merge_writeback,writeback_legacy}.rs` 将完成与 PR 合并写回迁入 Outbox 并修复 `issue_writeback_close_on_pr_merge` 开关读取；
   - 新增 `src-tauri/src/features/issue/{link_commands,link_publish_service,link_existing_service,link_service,link_service_helpers}.rs`、扩展 `detail_read.rs` 与 `src-tauri/src/types/issue_detail.rs`（`IssueLinkRecord`、`ProjectIssueSourceSummary`、`IssueDetailRecord`）并更新 `docs/architecture-design/tauri-contract.md`、`rust-dto-signatures.json` 与双语错误 reason。
5. **`2488f041`（`2488f041b6ccc7590f8965a06900e8f0167455b9`）**：合并「项目与关联」多 Link 卡片与双 Tab `+ 关联远端` 弹窗
   - 新增 `src/features/issues/issue-detail/{issue-link-commands.ts,issue-project-links-card.tsx,issue-project-link-row.tsx,issue-link-remote-dialog.tsx,issue-link-publish-tab.tsx}`；
   - 更新 `issue-detail-side-cards.tsx`、`issue-read-only-page.tsx`（订阅 `issue-detail-changed`）、`issue-detail-commands.ts`、`src/shared/styles/issue-detail.css` 与 `src/shared/i18n/locales/{zh,en}.json`。
6. **`d98dd2b9`（`d98dd2b9dadf94b95f7269de54e6e1a983d17474`）**：时间轴进展卡正文渲染与项目默认进展回写模式设置
   - 更新 `src/features/issues/issue-detail/issue-timeline.tsx` 与 `src/features/issues/issue-timeline-commands.ts` 支持 `progress`/`delivery` Markdown 渲染、进行中色条与 `sourceLabel` 多语言映射；
   - 更新 `src/features/settings/{settings-issues-connection-card.tsx,settings-issues-panel.tsx}` 新增项目「默认进展回写模式」选择及双语 i18n。
7. **`41fc3991`（`41fc3991d23d4b20f25024e7017d31ce1a991bec`）**：CLI fixture 端到端集成测试
   - 新增 `src-tauri/src/features/issue/{t09_e2e_fixtures,t09_outbox_e2e_tests,t09_outbox_resilience_e2e_tests,t09_publish_link_sync_e2e_tests,t09_completion_e2e_tests}.rs`（零外网零真 token 全链路覆盖）。

### 门禁实测输出

- **Rust 全量门禁**（Ticket 07 `41fc3991` 终态实测，`bash scripts/check-rust-gates.sh` 与 `bash scripts/run-cargo-filter.sh --lib-all`）：`--lib` **2765 passed**，全部静态契约、DTO parity、文件复杂度与 `check-diff-gate-checklist.mjs` 通过。
- **前端全量门禁**（Ticket 07 `41fc3991` 终态实测，`bash scripts/check-frontend-gates.sh`）：**442 个单元测试文件**与 **18 个浏览器交互测试文件**全绿，格式化/Lint/TypeScript/i18n 键/文件大小检查全部通过。
- **纯文档收尾校验**（Ticket 08）：`node scripts/check-doc-links.mjs` 退出码 `0`（0 断链、0 路径/符号违规）。

### 原型对照结果

对照 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html)（`views-board.js`）核验如下：

- **已完整落地**：Issue 详情右侧合并为单张「项目与关联」多 Link 卡片，展示所属项目、每条 Link 的 `GH #n`/`GL #n` 与角色徽标（`origin` / `published` / `mirror`）、`read_only` 状态下的红色「只读 · 刷新」按钮、Outbox 积压提示与手动重试、解绑二次确认、`manual_push` 写透按钮与 `pull` 方向提示；右上角 `+ 关联远端` 打开双 Tab 弹窗（「推送到远端」与「关联已有条目」）；时间轴支持 `progress` / `delivery` 评论 Markdown 渲染与来源徽标。
- **校准取舍**：设置页仅开放单来源表单内的「默认进展回写模式」，多来源增删与项目映射列表按计划留给 T10（`#23`）随 Multica 一并开放。
