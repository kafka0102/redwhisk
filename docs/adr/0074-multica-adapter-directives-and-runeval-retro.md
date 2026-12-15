# 0074. Multica 适配器、`@` 协作指令、子工作流编排与 RunEval / Retro 闭环

## 状态

采纳（已执行）。

## 背景

在完成 [ADR-0073](./0073-unified-issue-links-tracker-port-and-outbox.md) 建立的 `issue_links`、`TrackerPort` 与 `issue_sync_outbox` 基线以及 T07–T08 工作流引擎与小队协作流之后，Agent Team 系列（总纲 `#13`）的最终收官任务 T10（`#23`）需要打通四类端到端能力：

1. **Multica 多来源适配与凭据隔离**：`TrackerPort` 原以 `number: i64` 定位远程 Issue，无法直接适配使用 UUID 与 `MUL-<n>` 键的 Multica；同时 `mul_` PAT 必须隔离于 SQLite、日志、前端 DTO 与 Agent 子进程环境变量，且写评论/改状态必须防误触发远端自治 Agent/Squad。
2. **子工作流与子 Issue 阶段屏障**：此前 `WorkflowNodeType` 仅支持 4 类原语，无法引用子工作流模板或按 `stage` 阻塞并行拆分后的子 Issue。
3. **非 `user_steer` 的 `@成员` 协作指令与受控修订**：`steer_workflow_run_node` 仅面向运行中节点实时插话，无法满足在 `waiting_approval` / `failed` / `running` 态经 `@成员` 发起独立调度、安全修订未执行节点并防止成员互调死循环的需要。
4. **双层复盘闭环**：缺乏 attempt 级遥测采集、Run 终态确定性评分与不改历史冻结快照的模板微调机制，以及按需高摩擦日志脱敏取证的跨会话环境级复盘。

为落地上述闭环并保持个人·本地·全局定位与零云端复杂度，制定本架构决策。

## 决定

1. **跨平台 `SecretStore` 抽象、`TrackerPort` 泛化与 Multica 防误触发 4 条红线**：
   - 新增 `src-tauri/src/secret_store.rs` 定义 `SecretStore` Trait（`KeyringSecretStore` 使用 `keyring` crate，服务名 `DEFAULT_KEYRING_SERVICE = "com.redwhisk.multica"`；单测使用 `InMemorySecretStore`，严禁碰真实钥匙串），并挂载至 `AppState.secret_store`。`src-tauri/src/agent/provider_spawn.rs` 对子进程环境剥离全部 `MULTICA_*` 环境变量；PAT 永不落入 SQLite、`app_preferences`、日志或序列化返回前端的 DTO（前端仅收 `hasPat` / `authStatus` / `accountLogin`）。
   - 泛化 `src-tauri/src/features/issue/github_issue_mirror/port.rs` 中的 `TrackerPort` 与 `RemoteTargetState`：定位参数由 `number: i64` 改为 `issue_ref: &str`，新增 `RemoteTargetState::Custom(String)` 与默认方法 `pin_comment` / `set_parent`，`ForgeIssueDraft` 扩展可选 `parent_issue_ref` 与 `stage`。
   - 新增迁移 `0080_multica_multi_source_and_cursors.sql` 扩展 `project_issue_sources`（`base_url`、`workspace_id`、`remote_project_id`、`credential_ref`、`auth_status`、`sync_cursor` 等），在 `src-tauri/src/features/issue/multica/` 基于 `ureq` 实现 `MulticaClient` / `MulticaTrackerClient` 与游标增量拉取（不双写旧 `issue_external_refs`），并在 `redlines.rs` 强制落实 4 条防误触红线：
     1. 建单剥离 `agent:` / `squad:` 指派（`sanitize_create_assignees` / `validate_assignee_type`）；
     2. 更新状态显式传 `"assignee_type": "member"`（`build_set_state_payload`）；
     3. 发/改评论一律带 `suppress_agent_ids: ["*"]` 并在正文含 `@` 时前置 `/note `（`build_comment_payload` / `protect_comment_mentions`）；
     4. 同步进展卡由 `ensure_progress_card_header` 确保卡首带 `PROGRESS_CARD_HEADER`（`> 🤖 **[RedWhisk 同步汇报]**`）并置顶。
   - 前端「项目设置 → Issue 与完成」通过 `SettingsIssueSourcesListCard` 与 `SettingsMulticaSourceDialog` 开放多来源列表与 `Workspace -> Project` 两级映射；`CreateProjectIssuesStep` 维持简洁单来源向导；遵循五轮原型定案，不恢复看板顶部来源筛选芯片条。

2. **6 原语工作流扩展：`SubWorkflow` 与 `ChildIssues` `stage` 屏障**：
   - 新增迁移 `0081_subworkflow_and_child_issues_stage.sql` 为 `issues` 增加 `parent_issue_id` / `stage`、为 `workflow_runs` 增加 `parent_run_id` / `parent_node_id` / `nesting_depth` 并重建扩展 `workflow_run_nodes` / `workflow_run_events`。
   - `WorkflowNodeType`（`src-tauri/src/types/workflow.rs`）由 4 原语扩充为 6 原语（新增 `SubWorkflow` / `ChildIssues`）。`validation.rs` 与前端 `workflow-draft-utils.ts` 对 `SubWorkflow` 执行自引用与 DFS 传递环校验；运行期在 `subworkflow_runtime.rs` / `subworkflow_barrier.rs` 限制最大嵌套深度为 3，子 Run 豁免同 Issue 单活跃 Run 检查并共享父 `workspacePath`，终态自动回流父节点。
   - `ChildIssues` 节点按子 Issue `stage` 升序分批以独立 worktree 并发启动各自 Run，当前 `stage` 全部进入终态（`completed` / `cancelled`）前保持 `waiting_children` 严格阻塞后续 `stage`，全部完成后唤醒父节点；创建带支持父子链接父 Issue 的子 Issue 时，同事务入队 Outbox `create_issue` + `set_parent`。

3. **`@成员` 协作指令、复用 `gate-mcp` 双模式与双层乒乓熔断**：
   - 新增迁移 `0082_directives_and_plan_revisions.sql` 与命令 `dispatch_workflow_directive`、`decide_workflow_plan_revision`、`list_workflow_plan_revisions`（`src-tauri/src/features/workflow/directive_commands.rs`）。`@成员` Directive 完全独立于 `user_steer`，在除 `completed` / `cancelled` 外的活跃及停泊态（含 `running`、`waiting_approval`、`failed`）均可经 `TeamCollabComposer` 的 `@` 成员补全菜单派发。
   - 复用单二进制 `gate-mcp` 通道，依据环境变量切换 `GateMcpMode::Node` 与 `GateMcpMode::Directive`（`src-tauri/src/features/workflow/gate_mcp/protocol.rs`），暴露 5 个受控工具：`get_run_status`、`create_child_issue`、`propose_plan_revision`、`dispatch_member_directive`、`complete_directive`。
   - `propose_plan_revision` 硬拦截任何非 `pending` 节点（拒绝改写已完成、运行中或停泊节点），合法操作（`insert_node` / `skip_node` / `rebind_member` / `reorder_pending`）落库 `workflow_plan_revisions` 等待人工通过 `decide_workflow_plan_revision` 确认并在批准时校验 `base_revision == run.revision` 后递增 `revision`。
   - `circuit_breaker.rs` 消费冻结快照中的 `max_dispatch_rounds`（`DEFAULT_MAX_DISPATCH_ROUNDS = 6`）与同对连续乒乓上限（`MAX_CONSECUTIVE_PAIR_ROUNDS = 3`），任一超限立即拒绝派发、写 `circuit_breaker_tripped` 事件并将 Run 停靠 `waiting_approval`（`waiting_reason = "directive_circuit_breaker"`）升级人工裁决。

4. **Attempt 级 Telemetry、确定性 6 维 `RunEval` 与环境级 7 维 `retro`**：
   - 新增迁移 `0083_run_telemetry_eval_and_retro.sql` 与模块 `src-tauri/src/features/workflow/telemetry/`。`AgentEventBroadcaster` 注册 `ToolCallCounter` 统计工具调用与失败次数，在每次节点 attempt 结束时写入 `workflow_run_node_telemetry`（重跑保留历史 attempt 行）。
   - Run 终态由 `run_eval::evaluate_and_persist_run_eval` 确定性计算 6 维评分（控制流健康 25%、耗时效率 20%、工具经济性 20%、Token 经济性 15%、错误恢复 10%、交付完整度 10%；准入线 `>= 70`）并生成结构化模板建议；`apply_run_eval_recommendation` 原子更新全局 `workflow_definitions` 或 `agent_teams.max_dispatch_rounds`，**绝不改写任何历史 `workflow_runs.snapshot_json`**。
   - 用户显式触发 `generate_retro_report` 时，严格过滤高摩擦 Session（`rework_triggered > 0`、`outcome IN ('failed','waiting_approval')`、`tool_calls_failed >= 3` 或 `processing_ms >= 300_000`），**跳过干净 Session 不读其日志文件**；高摩擦日志每文件最多读取 80 行并经 `redact_secret_text` 脱敏，归类去重为 7 维证据（`navigation`、`automation_checks`、`conventions`、`agents_md`、`tool_economy`、`gate_config`、`error_recovery`），提供按需 `launch_retro_deep_dive_session` 创建独立复盘会话。
   - UI 就地内嵌于 `TeamCollabRunEvalCard` 与共用 `RetroReportDialog`（同时挂载在执行页小队协作顶栏与工作室工作流详情顶栏）。

## 后果

- **安全与防误触可验证**：PAT 与宿主 `MULTICA_*` 环境完全隔离；Multica 四条红线与游标同步在 `InMemorySecretStore` + 本地 `TcpListener` mock 下可零外网稳定测试。
- **架构复用且无状态漂移**：复用既有 `TrackerPort` / `OutboxWorkerHandle`、`gate-mcp` Socket 与 `AgentSession` 会话基础设施，避免引入第二套权限通道或额外后台轮询服务；历史冻结 `snapshot_json` 与全局模板严格分离。
- **遗留演进边界**：云端 Space 同步与多人协作、特定小队免确认直改计划修订、以及脱离 `issue_external_refs` 的收缩迁移留待后续独立演进。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 将 `mul_` PAT 存入 SQLite 或 `app_preferences` 并复用 `user_steer` 发送 `@` 指令 | PAT 明文落盘违反安全红线；`user_steer` 仅限运行中节点实时插话，无法覆盖停泊态独立上下文会话、受控工具鉴权与熔断 |
| 为 `@` 指令独立开发第二套 HTTP/MCP Daemon 服务 | 增加端口与进程管理复杂度；复用已有 `workflow-gate.sock` 按 `GateMcpMode` 切换工具列表更简单且统一鉴权 |
| 每次 Run 结束自动读取全部 Session 全量日志跑 LLM 复盘 | 成本不可控且易混入干净会话噪音与密钥泄漏；确定性 6 维 `RunEval` + 显式触发高摩擦 7 维脱敏 `retro` 兼顾即时性与可控成本 |
| 恢复看板顶部多来源筛选芯片条或允许任意节点在线改写 | 与五轮定案及 `2026-12-10` 定稿冲突；允许修改已完成/运行中节点会破坏工作流状态机确定性与审计可追溯性 |

## 代码事实来源

- 凭据存储与防泄漏：`src-tauri/Cargo.toml`（`keyring`、`ureq`）、`src-tauri/src/secret_store.rs`（`SecretStore`、`KeyringSecretStore`、`InMemorySecretStore`、`DEFAULT_KEYRING_SERVICE`）、`src-tauri/src/app_state.rs`、`src-tauri/src/agent/provider_spawn.rs`
- Multica 适配器、迁移与多来源管理：`src-tauri/migrations/0080_multica_multi_source_and_cursors.sql`、`src-tauri/src/db/project_issue_source_multi_repository.rs`、`src-tauri/src/types/project_issue_source_multi.rs`、`src-tauri/src/features/issue/github_issue_mirror/port.rs`、`src-tauri/src/features/issue/multica/{mod,client,http,parse,redlines,sync,sync_upsert,types}.rs`、`src-tauri/src/features/issue/{outbox_ops,outbox_tracker,link_service_helpers,remote_timeline_sync}.rs`、`src-tauri/src/features/project/{issue_source_multi_commands,issue_source_multi_service,issue_source_multi_remote}.rs`、`src/features/settings/{settings-issue-sources-list-card,settings-multica-source-dialog,settings-multica-source-fields,issue-source-multi-commands}.ts*`、`src/features/issues/{issue-source-mark,issue-detail/issue-link-remote-dialog,issue-detail/issue-project-links-card}.tsx`
- 子工作流、子 Issue 屏障、`@` 指令与熔断：`src-tauri/migrations/0081_subworkflow_and_child_issues_stage.sql`、`src-tauri/migrations/0082_directives_and_plan_revisions.sql`、`src-tauri/src/db/workflow_plan_revision_repository.rs`、`src-tauri/src/types/{workflow,child_issue,workflow_directive,workflow_run}.rs`、`src-tauri/src/features/issue/{child_issue_commands,child_issue_service}.rs`、`src-tauri/src/features/workflow/{validation,directive_commands}.rs`、`src-tauri/src/features/workflow/engine/{subworkflow_barrier,subworkflow_runtime,circuit_breaker,directive_service,directive_tools_handler,plan_revision_service,plan_revision_apply}.rs`、`src-tauri/src/features/workflow/gate_mcp/{protocol,directive_tools,server,socket,provider_injection}.rs`、`src/features/agents/workflow-run/team-collab/{team-collab-directive-card,team-collab-plan-revision-card,team-collab-child-barrier-card,team-collab-composer,team-collab-mention-menu,use-team-collab-directives}.ts*`、`src/features/studio/workflows/{studio-workflow-node-primitive-fields,workflow-draft-utils}.ts*`、`src/shared/commands/workflow-directive-commands.ts`
- Telemetry、RunEval 与 Retro：`src-tauri/migrations/0083_run_telemetry_eval_and_retro.sql`、`src-tauri/src/agent/agent_event_broadcaster.rs`、`src-tauri/src/types/workflow_eval.rs`、`src-tauri/src/features/workflow/eval_commands.rs`、`src-tauri/src/features/workflow/telemetry/{mod,tool_counter,collector,run_eval,run_eval_apply,retro_aggregator,retro_evidence,retro_deep_dive}.rs`、`src/features/agents/workflow-run/team-collab/{team-collab-run-eval-card,use-workflow-run-eval}.ts*`、`src/shared/workflow-eval/{retro-report-dialog,use-retro-report-dialog,retro-markdown}.ts*`、`src/shared/commands/workflow-eval-commands.ts`
- 端到端与专项测试：`src-tauri/src/features/workflow/{t10_full_loop_e2e_tests,t10_e2e_fixtures,t10_e2e_http_mock,subworkflow_and_barrier_tests,child_issue_barrier_tests,directive_and_circuit_breaker_tests,directive_socket_tests,plan_revision_service_tests,eval_commands_tests}.rs`、`src-tauri/src/features/issue/multica/{multica_client_tests,multica_redlines_tests,multica_sync_tests,multica_outbox_link_tests}.rs`
- 规范与计划：`CONTEXT.md`、`docs/architecture-design/tauri-contract.md`、[T10 计划校准](../superpowers/plans/agent-team-workbench/task-10-multica-adapter-directives-and-retro-loop.md)
