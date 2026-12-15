# 任务 10：Multica 适配器、子工作流 / `@` 协作指令与 RunEval / Retro 闭环

## 元数据

| 项目         | 内容                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 状态         | 可开始                                                                                                                                                        |
| GitHub Issue | [#23](https://github.com/kafka0102/redwhisk/issues/23)                                                                                                        |
| 前置依赖     | [任务 08（`#21`）](./task-08-team-collab-streaming-steer-and-auto-fold.md)、[任务 09（`#22`）](./task-09-unified-issue-links-tracker-port-and-outbox-sync.md) |
| 直接后续     | 无（本系列收官，并核验收口总纲 `#13`）                                                                                                                        |
| 总计划       | [README](./README.md)                                                                                                                                         |

---

## 目标

完成整个 Agent Team 与统一来源版图的最终收官拼图：

1. 基于 `TrackerPort` 实现 **Multica 适配器**（系统钥匙串保存 PAT、项目映射、增量游标拉取、进展卡编辑及四条防误触红线）。
2. 为工作流与小队补齐高级编排：**子工作流节点**、**人工 `@某成员` 动态指令（建子 Issue + `stage` 屏障 / 提议调整未执行节点计划）**与连发限流熔断。
3. 落地两层复盘闭环：**Run Telemetry + 流程级 RunEval**（跑完自动多维评分与模板建议）与**环境级 `retro` 聚合**（跨高摩擦/返工 Session 提取证据沉淀环境改进建议）。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与前序任务完成记录为唯一基准。
- **承接任务 08（`#21`）**：
  - **后端事件与实时插话契约**：`src-tauri/migrations/0078_workflow_run_events_user_steer.sql` 与 `src-tauri/src/types/workflow_run.rs` 已新增 `WorkflowRunEventType::UserSteer`（`"user_steer"`）、`WorkflowSteerDeliveryMode`（`"steered" | "sent"`）、`SteerWorkflowRunNodeInput`、`SteerWorkflowRunNodeResponse`；`src-tauri/src/features/workflow/run_commands.rs` 与 `src/shared/commands/workflow-run-commands.ts` 已提供 `steer_workflow_run_node`（`steerWorkflowRunNode`），仅用于 `running` 态的 `agent`/`interactive` 节点实时插话（`codex` / `antigravity` / `grok` 原生 steer，`interactive` 空闲回落发消息，不支持 `claude` / `claude_code` / `opencode` / `deepseek` 与非 `json` 会话）。T10 新增 `@成员` Directive 需新增独立指令事件与命令，不复用 `user_steer` 语义。
  - **小队协作流数据装配与扩展点**：核心模块位于 `src/features/agents/workflow-run/team-collab/`：
    - `team-collab-types.ts` 定义联合条目 `TeamCollabFeedItem`（当前含 `TeamCollabMemberSlotItem` / `TeamCollabEngineHandoffItem` / `TeamCollabUserSteerItem`）、槽位阶段 `TeamCollabSlotPhase`（`"streaming" | "gate" | "settled"`）与底栏状态 `TeamCollabComposerState`（5 态 `TeamCollabComposerMode` + `TeamCollabComposerReason`）；T10 可在此扩展 `@成员` Directive 卡片与子 Issue 屏障唤醒条目。
    - `team-collab-assembler.ts`（`assembleTeamCollabFeed`）、`team-collab-artifacts.ts`（`parseWorkflowArtifacts`）与 `team-collab-steps-and-composer.ts`（`mapTimelineEntriesToCollabSteps`、`resolveTeamCollabComposerState`）负责事件装配、产物解析与底栏模式判定；`use-team-collab-events.ts`（`useTeamCollabEvents`）与 `use-team-collab-fold-trace.ts`（`useTeamCollabFoldTrace`）负责 `WORKFLOW_PROGRESS_EVENT`（已在 `src/features/agents/workflow-run/workflow-run-events.ts` 重导出）增量合并与按需折叠回读。
  - **组件、Composer 与工作区跳转桥**：
    - `TeamCollabOverviewPanel`（`src/features/agents/workflow-run/team-collab-overview-panel.tsx`）与 `TeamCollabComposer`（`src/features/agents/workflow-run/team-collab/team-collab-composer.tsx`）承载主 Tab 评论流与底栏统一输入框；注意底栏 5 态目前由 `resolveTeamCollabComposerState` 控制运行中 `steer` / `interactive_idle` 与停机禁用原因，T10 接入 `@成员` 指令时需在 Run 非 `running` 或无运行中可插话节点时保留 `@` 指令发送路径。
    - 工作区跳转经 `TeamCollabWorkspaceActions`（`src/features/agents/single-window/single-window-sessions-pane-props.ts`）与 `renderTeamCollabContent`（`src/features/agents/workflow-run/use-workflow-bridge-actions.tsx`）注入；文件/Diff 打开逻辑（`openWorkspaceFileTab` / `openWorkspaceChangePathTab`）已通过 `readSessionId` 隔离 `-run.id` 合成负 ID，且 `waiting_approval` 与 `failed` 两种停泊态均已对称内嵌三动作门禁操作条，T10 新增卡片须延续 `sessionId <= 0` IPC 拦截与对称门禁约束。
- **承接任务 09（`#22`）**：
  - **数据库 Schema 与仓库（迁移 `0079`）**：`src-tauri/migrations/0079_unified_issue_links_sources_and_outbox.sql`（注册于 `src-tauri/src/db/migration_list_tail.rs`）已落盘：`issue_links`（支持 `tracker_kind IN ('github','gitlab','multica')`、`role IN ('origin','published','mirror')`、`remote_lifecycle`、`remote_revision`、`text_sync`、`progress_mode`、`sync_status` 含 `creating` / `read_only` / `kept_local` / `unlinked`、`client_token`）、`project_issue_sources`（含 `tracker_kind='multica'`、`sync_scope IN ('assigned_to_me','all_open','label','all','project','status')`、`sync_filter_json`、`default_progress_mode`）、`issue_sync_outbox`（含 `op IN ('post_comment','edit_comment','set_state','create_issue','update_fields','set_parent')` 与 `status IN ('pending','sending','sent','failed','dead','paused_read_only')`）、`issue_comment_remote_posts`、`issue_comments` 扩展列（`kind` / `run_id` / `updated_at`）以及 `projects.issue_progress_mode`（默认 `card_plus_milestones`）。仓库层由 `src-tauri/src/db/{issue_link_repository,issue_link_dual_write,project_issue_source_repository,issue_outbox_repository}.rs` 承载，过渡期同事务双写 `issue_external_refs`。T10 新增表或列须从 `0080` 及之后迁移号起编。
  - **`TrackerPort` 端口与 Multica 预留挂点**：`TrackerPort` Trait 与 `TrackerCapabilities`（含 `can_write`、`can_edit_comment`、`can_pin_comment`、`supports_custom_status`、`supports_parent_child`、`max_comment_chars`）定义于 `src-tauri/src/features/issue/github_issue_mirror/port.rs`（经 `features/issue/mod.rs` 重导出），方法包括 `capabilities`、`get_issue`、`find_issue_by_token`、`create_issue_with_token`、`set_state`（接收 `RemoteTargetState`）、`update_fields`、`post_comment`、`edit_comment`、`list_comments`、`list_events`、`has_separate_events_endpoint`。`src-tauri/src/features/issue/remote_timeline.rs` 已放行 `"multica"` 并将 `sourceLabel` 映射为 `"Multica"`（前端 `IssueTimeline` 无需改造即可展示）；`src-tauri/src/features/issue/outbox_tracker.rs` 与 `src-tauri/src/features/issue/link_service_helpers.rs` 已预留 `multica` 适配器扩展位（当前返回未支持 error），T10 只需实现 Multica REST 适配器并接入此处及同步/发布服务，即可复用全部能力降级与幂等投递框架。
  - **Outbox 后台管道、完成写回与事件**：`OutboxWorkerHandle`（`src-tauri/src/features/issue/outbox_worker.rs`，挂于 `AppState.outbox_worker` 并在 `src-tauri/src/lib.rs` 启停与经 `register_turn_lifecycle_hook` 订阅 `TurnCompleted`）、`progress_sync.rs`、`delivery_sync.rs` 以及 `completion/writeback_store.rs`（`after_local_completion` / `apply_change_request_merge_writeback` 与 `retry_issue_completion_writeback`）已全部迁入 `issue_sync_outbox` 统一异步调度（旧 `issue_completion_writebacks` 仅只读兼容）；链路命令位于 `src-tauri/src/features/issue/link_commands.rs`（前端 `src/features/issues/issue-detail/issue-link-commands.ts`），写操作与 Outbox `read_only` 降级广播 `issue-detail-changed` 与 `issue-timeline-changed`，供 `IssueReadOnlyPage` 实时刷新。
  - **前端设置与详情挂点**：`src/features/settings/settings-issues-panel.tsx`（`IssuesSettingsPanel`）与 `src/features/settings/settings-issues-connection-card.tsx`（`IssueSourceConnectionCard`）目前维持单来源表单 + `issueProgressMode` 配置，`src/features/project/create-project-issues-step.tsx`（`CreateProjectIssuesStep`）暂未开放多来源或进度模式字段；Issue 详情侧单张「项目与关联」卡片（`IssueProjectLinksCard`）与双 Tab 弹窗（`IssueLinkRemoteDialog`）已从 `IssueDetailRecord.availableSources` 读取启用的 `project_issue_sources` 列表。T10 接入 Multica 时需在设置页开放多来源增删与两级项目映射 UI，并与 `CreateProjectIssuesStep` 按需对齐。

---

## 范围与设计要求

### 1. Multica `TrackerPort` 适配器与安全红线

- 凭据管理：使用系统钥匙串存储 `mul_` PAT，严禁进明文偏好配置或注入 Agent 子进程环境变量；在「项目设置 → Issue 与完成」接入 Multica 来源连接配置与两级项目映射。
- 严格落实 **防误触发 4 条红线**（见 [可行性方案 §3.10](../../specs/2026-12-10-agent-team-feasibility-and-preliminary-proposal.md) 与 [统一来源设计 §七/§九](../../specs/2026-12-11-unified-issue-source-and-progress-sync-design.md)）：写状态时显式传递非 Agent 指派语义、不将任务指派给远端 Agent、评论一律带抑制触发标志或安全前缀、卡首注明同步汇报身份。

### 2. 子工作流、子 Issue `stage` 屏障与 `@` 指令

- 扩展工作流原语支持 **子工作流节点**（引用另一全局工作流模板片段冻结执行）与 `child_issues` 同 `stage` 并行、跨 `stage` 阻塞屏障。
- 在小队协作页支持输入 `@成员名 + 指令`，引擎为该成员新开隔离上下文会话并提供受控工具通道（只允许**创建子 Issue**、**对未执行节点提议插入/跳过/改绑并默认经人工确认**、**只读查询 Run 状态**），绝不直接改写已完成或进行中节点；配置 Agent 间互调乒乓熔断上限。

### 3. Run Telemetry、流程级 RunEval 与环境级 `retro`

- 汇总每次 Run 下全部节点与重跑 Session 的耗时、Tokens、工具调用及 `rejectTo` 返工原因至 Telemetry 存储。
- **流程级 RunEval**：Run 结束自动生成流程健康度总结与模板微调建议（一键采纳更新全局工作流模板）；
- **环境级 `retro` 聚合**：由用户显式触发，仅读取高摩擦/打回过节点的日志证据，汇总跨 Session 环境/规范改进清单交用户确认。

### 不做项（边界）

- 按「个人·本地·全局」产品定位与原决策，**暂不开放云端 Space 同步与多人权限协作**（可保留最小默认单本地空间数据 compatibility 占位，前端维持现状零打扰）。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 与两份主设计文档（[可行性方案 §3.4/§3.6/§3.8/§3.10](../../specs/2026-12-10-agent-team-feasibility-and-preliminary-proposal.md)、[统一来源设计 §七/§十四](../../specs/2026-12-11-unified-issue-source-and-progress-sync-design.md)）为准；若原型未画具体 `@`/RunEval 二级弹层细节，严格遵守 `docs/architecture-design/design-guide.md`。

---

## 下游衔接

- 本任务是当前 10 任务计划的收官里程碑；完成后逐项核对 [README](./README.md) 全部验收与总纲 GitHub Issue `#13`，汇总实际落地偏差回写主设计文档与 ADR，并由用户决定是否收口关闭 `#13`。

---

## 验收标准

- [ ] Multica 来源可增量拉取、作为主来源或 `mirror` 接收 Outbox 原地更新进展卡；四条防误触发红线均有独立自动化测试覆盖；PAT 不暴露在明文与子进程环境。
- [ ] 子工作流与 `@成员` 指令（含建子 Issue + `stage` 阻塞唤醒、未执行节点修改确认与熔断）有完整端到端集成测试验证。
- [ ] Run 完成后自动产出流程级 RunEval 评分摘要；用户可触发跨 Session 聚合 `retro` 提取证据清单。
- [ ] 全量前后端静态检查、单测、Rust 测试、文档链接检查（`node scripts/check-doc-links.mjs`）全部通过。

---

## 计划校准

（待开工校准）

## 完成记录

（尚未开始）
