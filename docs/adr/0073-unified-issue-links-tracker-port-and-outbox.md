# 0073. 统一 Issue 关联模型、TrackerPort 能力抽象与 Outbox 异步回写架构

## 状态

采纳（已执行）。

## 背景

此前 RedWhisk 的远端 Issue 同步与写回依赖单一外键表 `issue_external_refs`、单来源项目配置列与阻塞式完成写回模型，存在四类结构性瓶颈：

1. **单关联与单向镜像限制**：本地新建或远端导入的 Issue 只能绑定单条 `issue_external_refs`，无法同时关联多个问题追踪源（`origin` / `published` / `mirror`），也不支持本地 Issue 推送建单或关联已有远端条目时的正文冲突策略选择。
2. **完成与进展写回阻塞及空转**：`completion/writeback_store.rs` 在完成收尾与 PR/MR 合并路径中同步阻塞调用 `gh` / `glab`（且曾误读 `issue_writeback_close_on_complete` 而非 `issue_writeback_close_on_pr_merge`），无写入权限或离线时容易阻断用户流程；单会话交付总结与工作流节点进展缺少统一、幂等、可折叠的原地更新通道。
3. **能力探测与评论增量缺失**：`ForgeIssuePort` 缺少 `capabilities()` 能力探测与 `edit_comment` 原地改评能力，无法区分「无写权限只读仓库（`read_only`）」与离线/未登录；生产远程时间轴拉取长期缺失对评论编辑、分页与我方回灌评论的过滤认领。
4. **多来源演进与前端配置兼容**：在接入 Multica 等多追踪源（T10）前，需要先行落盘通用 `project_issue_sources` 与 `issue_links` 契约，同时保持现有单来源设置流与跨模块存量查询平稳过渡。

为解耦本地工作流执行与远端同步、打通双向关联与进展卡回写并铺平后续 Multica 接入路径，制定本架构决策。

## 决定

1. **完成与 PR 合并写回一步到位迁入 `issue_sync_outbox`**：
   - 新增迁移 `src-tauri/migrations/0079_unified_issue_links_sources_and_outbox.sql`（注册于 `src-tauri/src/db/migration_list_tail.rs`），引入 `issue_sync_outbox`（支持 `post_comment` / `edit_comment` / `set_state` / `create_issue` / `update_fields` / `set_parent` 及 `pending` / `sending` / `sent` / `failed` / `dead` / `paused_read_only`）与 `issue_comment_remote_posts` 映射表，并在 `AppState`（`outbox_worker: OutboxWorkerHandle`）与 `src-tauri/src/lib.rs` 生命周期中启停后台 `OutboxWorkerHandle`。
   - `completion/writeback_store.rs`（`after_local_completion` 与 `apply_change_request_merge_writeback`，修正读取 `issue_writeback_close_on_pr_merge`）与 `retry_issue_completion_writeback` 全部迁入 `issue_sync_outbox` 异步退避投递；旧 `issue_completion_writebacks` 仅作只读历史兼容，不再新写。`load_summary` 支持回读 `issue_comments` 中 `kind IN ('delivery', 'progress')` 的最新记录。
   - `progress_sync.rs` 订阅 `workflow_run_events`（含 `stage_transition_sessions.rs` 取消旁路），`delivery_sync.rs` 经 `AgentEventBroadcaster::register_turn_lifecycle_hook` 订阅单会话 `TurnCompleted` 并过滤归属 `workflow_run_nodes` 的会话以防重复生成；所有进展卡经 `sanitize_text` 脱敏、限制 `DEFAULT_PROGRESS_CARD_MAX_CHARS = 8000` 并带隐藏标记（`<!-- redwhisk:progress ... -->` / `<!-- redwhisk:delivery ... -->`），由 `remote_timeline_sync.rs` 识别过滤并自动补齐映射，防止反回灌。
2. **Issue 详情右侧合并为单张「项目与关联」多 Link 卡与双 Tab `+ 关联远端` 弹窗**：
   - 移除独立的旧 `IssueHostCard`，由 `IssueProjectLinksCard` 与 `IssueProjectLinkRow` 在单张「项目与关联」卡片中统一展示所属项目与多条 `issue_links`（支持 `origin` / `published` / `mirror` 徽标、`read_only` 单条权限刷新、Outbox 积压展示与重试、`manual_push` 写透及解绑，并在过渡期兼容回退 `projection`）。
   - `+ 关联远端` 弹窗（`IssueLinkRemoteDialog` 与 `IssueLinkPublishTab`）采用双 Tab：Tab 1「推送到远端」（预览脱敏正文、默认带入 `project_forge_connections.login` 指派、可选勾选补发进展卡并带 `client_token` 崩溃查重）；Tab 2「关联已有条目」（支持 `pull` 以远端为准覆写或 `manual_push` 保留本地）。
   - 新增命令统一由 `src-tauri/src/features/issue/link_commands.rs`（前端 `src/features/issues/issue-detail/issue-link-commands.ts`）暴露，写操作与 Outbox 降级广播 `issue-detail-changed` 事件由 `IssueReadOnlyPage` 刷新。
3. **`project_issue_sources` 后端先行 + 单来源设置页过渡**：
   - 迁移 `0079` 落盘 `project_issue_sources` 与 `projects.issue_progress_mode`（默认 `card_plus_milestones`），并从 `projects` + `project_forge_connections` 回填默认来源；`ProjectIssueSourceRepository` 与 `ProjectIssueSourceSettings` 读写 `issueProgressMode` 并双向同步 `project_issue_sources`。
   - 前端「项目设置 → Issue 与完成」（`IssuesSettingsPanel` / `IssueSourceConnectionCard`）暂维持单来源表单结构，仅新增「默认进展回写模式」选择器（`card_plus_milestones` / `card` / `append` / `off`）；新建项目向导 `CreateProjectIssuesStep` 暂不暴露进度模式选择，多来源增删与项目映射 UI 留给 T10（`#23`）接入 Multica 时开放。
4. **`issue_links` 与 `issue_external_refs` 过渡期同事务双写兼容**：
   - `src-tauri/src/db/issue_link_dual_write.rs` 与 `issue_external_ref_repository.rs` 确保所有写入 `issue_links` 的核心路径在目标为 `github` / `gitlab` 且 `role IN ('origin', 'published')` 并具备正整数 `external_number` 时，于同一 SQLite 事务内同步维护 `issue_external_refs`（将 `read_only` / `creating` / `stale` 映射至旧表允许枚举），保护 `features/change_request/` 等存量关联读取路径零破坏过渡。
5. **`IssueTimelineEntry.sourceLabel` 稳定 tag + 前端多语言映射**：
   - `src-tauri/src/types/issue.rs` 中 `IssueTimelineEntry` 新增 `commentKind`、`sourceLabel` 与 `runId`；后端 `remote_timeline.rs` 仅返回稳定平台或语义 tag（`"GitHub" | "GitLab" | "Multica" | "progress" | "delivery" | "local"`），由前端 `IssueTimeline` 映射多语言展示文案并渲染 Markdown 正文与进行中色条。

## 后果

- **本地优先、离线与只读韧性**：工作流运行、单会话完成与 Issue 完成收尾不再受远端网络、限流或只读权限阻塞；`403` / `can_write = false` 自动降级单条 Link 为 `read_only` 并暂停其队列，权限恢复后按单条 `linkId` 探测并补发积压。
- **幂等与不重复建单/刷屏**：`create_issue` 经 `client_token` 先查后写避免崩溃重发重复建单；工作流更新经 `coalesce_key` 合并最新卡版本原地编辑；工作流节点结束不与单会话 `TurnCompleted` 重复发表 `delivery`。
- **Multica 扩展就绪**：`0079` Schema、`TrackerPort` Trait（`port.rs`）、`remote_timeline.rs` 及 `outbox_tracker.rs` 均已为 `multica` 预留通道与能力位，T10 可直接聚焦适配器实现、PAT 钥匙串存储与多来源 UI。
- **过渡期双写债务**：未来在全部模块迁完 `issue_external_refs` 依赖后，可由后续清理迁移正式退场旧外键表与旧写回表 `issue_completion_writebacks`。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 保留旧 `issue_completion_writebacks` 同步执行完成写回，仅让工作流进展走 Outbox | 会导致完成关闭与 PR 合并写回继续在离线或只读仓库下阻塞且无法统一退避重试与多 Link 调度 |
| 在详情右侧保留 `IssueHostCard` 并额外叠放第二张「关联列表」卡 | 导致主/镜像信息重复、空间拥挤，与交互原型单张「项目与关联」多 Link 卡不一致 |
| 在 T09 同步开放设置页多来源增删与复杂来源管理 UI | 当前仅 GitHub/GitLab 双适配且与 Git remote 绑定，过早暴露多来源增删会在 Multica 落地前增加无意义表单复杂度 |
| 放弃 `issue_external_refs` 双写，直接一次性改写全仓库全部旧查询 | 改造波及 `change_request` 与大量既有测试，风险过高；同事务双写可平滑按步骤过渡 |
| 后端 `sourceLabel` 直接返回本地化中文文案 | 违背前后端 i18n 边界约定，无法跟随切换英文界面的动态展示 |

## 代码事实来源

- 数据库迁移与仓库：`src-tauri/migrations/0079_unified_issue_links_sources_and_outbox.sql`、`src-tauri/src/db/migration_list_tail.rs`、`src-tauri/src/db/issue_link_repository.rs`、`src-tauri/src/db/issue_link_dual_write.rs`、`src-tauri/src/db/project_issue_source_repository.rs`、`src-tauri/src/db/issue_outbox_repository.rs`
- `TrackerPort` 与适配器：`src-tauri/src/features/issue/github_issue_mirror/port.rs`（`TrackerPort`、`TrackerCapabilities`、`RemotePostedComment`、`RemoteCommentPage`、`RemoteEventPage`、`RemoteTargetState`）、`src-tauri/src/features/issue/github_issue_mirror/tracker_port.rs`、`src-tauri/src/features/issue/github_issue_mirror/tracker_github.rs`、`src-tauri/src/features/issue/github_issue_mirror/tracker_gitlab.rs`、`src-tauri/src/features/issue/github_issue_mirror/sync.rs`、`src-tauri/src/features/issue/github_issue_mirror/sync_decision.rs`
- Outbox、进展卡、时间轴与完成写回：`src-tauri/src/app_state.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/features/issue/outbox_worker.rs`（`OutboxWorkerHandle`）、`src-tauri/src/features/issue/outbox_queue.rs`、`src-tauri/src/features/issue/outbox_ops.rs`、`src-tauri/src/features/issue/outbox_tracker.rs`、`src-tauri/src/features/issue/progress_card.rs`（`PROGRESS_CARD_HEADER`、`DEFAULT_PROGRESS_CARD_MAX_CHARS`）、`src-tauri/src/features/issue/progress_sync.rs`、`src-tauri/src/features/issue/delivery_sync.rs`、`src-tauri/src/features/issue/remote_timeline.rs`、`src-tauri/src/features/issue/remote_timeline_sync.rs`、`src-tauri/src/features/issue/detail_read.rs`、`src-tauri/src/features/issue/completion/writeback_store.rs`、`src-tauri/src/features/issue/completion/merge_writeback.rs`、`src-tauri/src/features/issue/completion/writeback_legacy.rs`、`src-tauri/src/features/issue/link_commands.rs`
- 跨端 DTO 与前端实现：`src-tauri/src/types/issue.rs`（`IssueTimelineEntry`）、`src-tauri/src/types/issue_detail.rs`（`IssueDetailRecord`、`IssueLinkRecord`、`ProjectIssueSourceSummary`）、`src-tauri/src/types/project_issue_source.rs`、`src/features/issues/issue-detail/issue-link-commands.ts`、`src/features/issues/issue-detail/issue-project-links-card.tsx`（`IssueProjectLinksCard`）、`src/features/issues/issue-detail/issue-project-link-row.tsx`（`IssueProjectLinkRow`）、`src/features/issues/issue-detail/issue-link-remote-dialog.tsx`（`IssueLinkRemoteDialog`）、`src/features/issues/issue-detail/issue-link-publish-tab.tsx`、`src/features/issues/issue-detail/issue-detail-side-cards.tsx`（`IssueDetailSideCards`）、`src/features/issues/issue-detail/issue-read-only-page.tsx`、`src/features/issues/issue-detail/issue-timeline.tsx`（`IssueTimeline`）、`src/features/settings/issue-source-commands.ts`（`IssueProgressMode`、`ProjectIssueSourceSettings`）、`src/features/settings/settings-issues-connection-card.tsx`（`IssueSourceConnectionCard`）、`src/features/settings/settings-issues-panel.tsx`（`IssuesSettingsPanel`）
- 端到端集成测试：`src-tauri/src/features/issue/t09_e2e_fixtures.rs`、`src-tauri/src/features/issue/t09_outbox_e2e_tests.rs`、`src-tauri/src/features/issue/t09_outbox_resilience_e2e_tests.rs`、`src-tauri/src/features/issue/t09_publish_link_sync_e2e_tests.rs`、`src-tauri/src/features/issue/t09_completion_e2e_tests.rs`
- 规范与计划：`CONTEXT.md`、`docs/architecture-design/tauri-contract.md`、[T09 计划校准](../superpowers/plans/agent-team-workbench/task-09-unified-issue-links-tracker-port-and-outbox-sync.md)
