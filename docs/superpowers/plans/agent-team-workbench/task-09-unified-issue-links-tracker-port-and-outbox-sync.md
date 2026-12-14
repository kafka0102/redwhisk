# 任务 09：统一 Issue 来源抽象（`issue_links`、`TrackerPort`、Outbox 进展回写与远程评论拉取）

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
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

- [ ] `issue_links` 成功从存量 `issue_external_refs` 回填，UI 支持查看主关联 + 镜像关联、`read_only` 降级提醒、推送到远端与关联已有条目。
- [ ] 本地工作流节点运行或单 Agent 回合结束后，本地时间轴立刻追加/刷新，Outbox 异步原地刷新远端同一张进展卡；断网或权限只读时不阻塞本地执行，恢复后不发重帖。
- [ ] 远程他人评论/状态变更能够正常拉取并带发送者头像展示在 Issue 详情动态中；推送本地 Issue 中途模拟失败重试不产生远端重复单。
- [ ] 全量 Rust CLI fixture 集成测试与前后端门禁通过（测试不依赖外网和真实 token）。

---

## 计划校准

（待开工校准；已同步任务 01 `#14` 实际交付的 `0073_issues_seven_stage_status`、远端镜像三时间戳导入与 `cancelled` 正交不覆写同步规则基线，任务 05 `#18` 交付的 `add_issue_comment`、`IssueTimelineAvatar`、`IssueCommentComposer` 与 `IssueDetailSideCards`「项目与关联」`+ 关联远端` 挂点，以及任务 07 `#20` 实际交付的 `0077_workflow_runs_and_nodes.sql` 中 `workflow_run_events` 表、`seq` 自增幂等键、脱敏 `payload_json`（`sanitize_event_payload`）、9 种 `WorkflowRunEventType` 枚举、`workflow-progress-event` 与 `IssueService::create_local_issue` 纯本地建单边界，见「上游承接」）

## 完成记录

（尚未开始）
