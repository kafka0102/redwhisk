# 数据模型与 Migration

SQLite 位于 `~/.redwhisk/redwhisk.sqlite3`，是业务状态唯一事实源。迁移文件位于 `src-tauri/migrations/`，由 `db/migrations.rs` 在 `BEGIN IMMEDIATE` 事务中按版本顺序执行。

## 核心实体关系

```text
projects
 ├─ issues ── issue_actions
 │     ├─ issue_attachments
 │     ├─ issue_comments
 │     ├─ issue_remote_comments
 │     ├─ issue_remote_events
 │     └─ issue_completion_flows
 ├─ project_forge_connections
 ├─ agent_profiles（自 0075 起存量活跃 project 提升为 global）
 ├─ agent_sessions ── session_events
 │                 └─ skill_delivery_receipts（ON DELETE CASCADE）
 ├─ managed_worktrees ── worktree_session_refs
 ├─ project_terminal_configs
 ├─ project_terminal_shortcut_commands
 └─ default_workflow_id -> workflow_definitions(id)（ON DELETE SET NULL）

agent_teams ── team_members ── team_member_skills
workflow_definitions（default_team_id -> agent_teams(id)）
project_labels（自 0076 起合并为纯全局唯一）── label_workflows & label_skills
saved_agent_skills 自 0075 起为纯全局双轨技能表（source_kind: managed/local；存量 project 提升为 global）；issues.label_ids 保存标签 ID JSON。
completion_attempts 保留历史完成尝试审计。
```

## 表与责任边界

| 表                                      | 责任                     | 关键约束/事实                                                                                |
| --------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------- |
| `projects`                              | 项目仓库与 worktree 配置 | `repo_path` 唯一；worktree root 策略与 setup command 属于项目。Issue 来源另有 `issue_display_mode`（`board` / `list`，默认 `board`）、`issue_source_mode`（`local` / `remote` / `mixed`，默认 `local`）、`issue_sync_scope`（默认 `all_open`）、`issue_sync_label`、`issue_sync_enabled`、`issue_sync_interval_seconds`（≥ 60，默认 90）、三个写回开关和 `issue_create_source`；管理与排序字段含 `hidden_in_all`（`0/1` CHECK，默认 `0`）、`pinned_at`（可空毫秒戳）与 `last_issue_activity_at`（可空毫秒戳）；`0076` 新增可空 `default_workflow_id INTEGER REFERENCES workflow_definitions(id) ON DELETE SET NULL`（项目默认工作流外键，删除工作流时清零并作绑定项目统计，前端项目设置选择器待 T05 接通）。默认 `list_recent` 按 `pinned_at IS NOT NULL` 在前 → `pinned_at DESC` → `COALESCE(last_issue_activity_at, created_at) DESC` → `created_at DESC` → `name ASC` 排序；同 `repo_path` 从 `removed_at` 恢复时清零 `hidden_in_all = 0`、`pinned_at = NULL` 并保留 `last_issue_activity_at` |
| `issues`                                | 项目内任务               | `project_id` 外键；`status` 受 `0073_issues_seven_stage_status` 扩展的 7 态 CHECK（`'planning'` / `'backlog'` / `'running'` / `'review'` / `'blocked'` / `'completed'` / `'cancelled'`）；`number` 在项目内唯一；`del` 为软删除；`source` 为 `local` 或 `remote`，默认 `local`，远端镜像初次同步 `created_at` 优先取 `remote.created_at > 0`（缺失时依次回退 `remote.updated_at > 0` / `now_ms`），`updated_at` 与初始 `status_changed_at` 优先取 `remote.updated_at > 0`（不早于 `created_at`，缺失时回退 `created_at`）；本地编辑/改态不改写 `created_at`，存量 `source = 'remote'` 镜像在同步或单条探测获得 `remote.created_at > 0` 时纠偏（Multica 仅限 `role = 'origin'`）；迁移不改写已有标题、状态和删除标记 |
| `issue_external_refs`                   | GitHub / GitLab Issue 外部身份 | `issue_id` 主键并级联删除。`(provider, host, external_id)` 唯一，`(project_id, provider, host, repo, external_number)` 也唯一。`host` 是小写主机名。`sync_status` 由 `0064_issue_external_ref_recovery` 扩展为 `synced`、`error`、`unavailable`、`kept_local`、`unlinked`。同步成功写 `projects.last_issue_synced_at` 并清空 `last_issue_sync_error`；凭据过期或缓存失败只更新错误码，不删除 Issue。`kept_local` 与 `unlinked` 后续同步跳过 |
| `project_forge_connections`             | 项目 Forge 连接快照      | `project_id` 主键并级联删除；`provider` 仅 `github` / `gitlab` 或空；`auth_status` 为 `unknown` / `ready` / `expired` / `unauthenticated` / `cli_missing` / `not_forge`；未探测则没有行。不存 token |
| `agent_sessions`                        | Agent 业务会话快照       | 可关联 Issue（自 `0074_multi_session_and_worktree_refcount` 起移除 `uidx_agent_sessions_issue_id`，允许同 Issue 关联多条并发或历史会话；新增 `session_kind`：`'single_execution'` / `'standalone'` / `'workflow_node'` / `'subagent'`、`parent_session_id` 与 `workflow_run_node_id`，并建非唯一部分索引 `idx_agent_sessions_issue_active`、`idx_agent_sessions_parent_session_id` 与 `idx_agent_sessions_workflow_run_node`；兼容主会话投影按 `PRIMARY_SESSION_ORDER_SQL` 确定性排序）或为独立 Agent Session（`issue_id IS NULL`）；记录 workspace（独立 Session 托管分支为 `session-{number}-{repo_slug}`）、provider、turn、`title_source`（`0069_standalone_session_title_source` 新增，合法值为 `'placeholder'` / `'prompt'` / `'auto'` / `'user'`，表列默认 `'user'`；仅 `issue_id IS NULL` 参与自动/首句标题更新，`'user'` 锁定不被覆盖）、处理时长（json 由后台心跳按活跃时长累加、含进行中的 Turn；Codex 的 tui 取 session log 各 turn 处理耗时之和）与 Session Token 消耗三项累计（`token_input` / `token_output` / `token_cache`，json 来自结构化用量事件、Codex 的 tui 来自 session log 线程累计快照，尚未收到用量为 NULL） |
| `managed_worktrees`                     | Worktree 持久化元数据与引用计数 | `0074_multi_session_and_worktree_refcount` 新增；`workspace_path` 唯一，归属 `project_id` 与可选 `issue_id`；`worktree_owner` 为 `'redwhisk'` / `'external'`；`status` 为 `'active'` / `'released'` / `'cleaned'`；`ref_count >= 0` 由 `worktree_session_refs` 实时重算，归零落为 `'released'` 且不自动删盘，显式清理/对账后标 `'cleaned'` |
| `worktree_session_refs`                 | Worktree 与会话租约关系  | `0074_multi_session_and_worktree_refcount` 新增；复合主键 `(worktree_id, session_id)` 级联删除，保障同一会话租约幂等获取与释放；仅 `del = 0 AND status IN ('running', 'stopped', 'crashed')` 的 worktree 模式会话持有租约 |
| `issue_actions` / `session_events`      | 审计                     | payload 为 JSON 字符串，按实体与时间索引                                                     |
| `issue_comments`                        | 本地评论正文             | `UNIQUE(linked_session_id, linked_turn_id)` 只约束本地 Agent 评论。正文不进 `issue_actions` 负载 |
| `issue_remote_comments`                 | 远程评论                 | `(issue_id, remote_comment_id)` 唯一；可空 `author_avatar_url` 仅存安全 `http(s)` URL，重复同步仅在传入非空安全 URL 且既有值为空或变更时回填（不改写既有 `body`、`remote_created_at` 与 `remote_updated_at`）。不写入 `issue_comments`，不进入本地评论唯一键 |
| `issue_remote_events`                   | 远程系统事件             | `(issue_id, remote_event_id)` 唯一；`0072_issue_remote_event_avatar` 新增可空 `actor_avatar_url`（与 `issue_remote_comments.author_avatar_url` 均仅存安全 `http(s)` URL，重复同步仅在传入非空安全 URL 且既有值为空或变更时回填，不改写既有 `event_type`、`actor_login`、`payload_json` 与 `remote_created_at`）。不写入 `issue_actions`，也不进入本地评论唯一键 |
| `issue_completion_flows`                | 完成流程状态             | 每 Issue 最多一条；phase 见状态机                                                            |
| `issue_completion_writebacks`           | 完成写回幂等与待写回     | 每 Issue 一条。`completion_method` 为 `merge_to_base` 或 `open_pull_request`。失败把 `error_code` 留下，不改 `issues.status`。成功关闭或评论后不重复执行 |
| `agent_profiles`                        | provider 配置            | `agent_type` 支持 `codex` / `claude` / `opencode` / `grok` / `deepseek` / `antigravity`；自 `0075` 起存量活跃 `project` 配置提升为 `global`（`project_id = NULL`），界面仅管理全局配置；保留兼容列与软删除 |
| `issue_attachments`                     | Issue 落盘附件元数据     | 路径、种类、大小和 preview 能力；Issue 删除级联                                              |
| `project_labels`                        | 纯全局标签配置           | 自 `0076` 起按 `lower(name)` 合并重名行（`global` 优先、次小 `id` 胜出）并重映射去重 `issues.label_ids`，软删重复行并将活跃行统一为 `scope = 'global', project_id = NULL`，建偏唯一索引 `idx_project_labels_global_unique_name ON project_labels (lower(name)) WHERE del = 0`；保留 `scope`/`project_id`/`workflow_skill` 兼容列，其中 `workflow_skill` 随 `label_skills` 变更重算为首个活跃技能名 |
| `agent_teams`                           | 纯全局智能体小队         | `0076` 新增；含 `name`、`description`、`is_default`（偏唯一索引 `idx_agent_teams_single_default` 约束全局最多 1 支默认）、`enable_leader`、`leader_member_id`、`max_dispatch_rounds`（CHECK `>= 1`，默认 `6`）、`del`、`created_at`、`updated_at` |
| `team_members`                          | 小队成员角色编制         | `0076` 新增；`team_id` 外键 `ON DELETE CASCADE` 到 `agent_teams`；含 `name`、`abbr`、`avatar_color`、`summary`、`agent_profile_id`（`ON DELETE SET NULL` 到 `agent_profiles`）、`default_model`、`tool_permission`（CHECK `'read_only'` / `'read_write'`）、`instructions`、`sort_order`、`del`；索引 `idx_team_members_team_id` |
| `team_member_skills`                    | 成员技能挂载关系         | `0076` 新增；复合主键 `(member_id, skill_id)`，分别级联到 `team_members` 与 `saved_agent_skills`；`requirement_kind` CHECK `'required'` / `'available'`，`sort_order` 保序 |
| `workflow_definitions`                  | 纯全局工作流定义         | `0076` 新增（仅编排 `running` 阶段内部步骤）；`default_team_id` 外键 `REFERENCES agent_teams(id)`、`template_key`、`is_default`（偏唯一索引 `idx_workflow_definitions_single_default` 约束全局最多 1 条默认）、`nodes_json`、`del` |
| `label_workflows`                       | 标签有序关联工作流       | `0076` 新增；复合主键 `(label_id, workflow_id)`，级联到 `project_labels` 与 `workflow_definitions`；`sort_order` 保序 |
| `label_skills`                          | 标签有序关联技能         | `0076` 新增；复合主键 `(label_id, skill_id)`，级联到 `project_labels` 与 `saved_agent_skills`；`sort_order` 保序 |
| `saved_agent_skills`                    | 双轨全局技能库           | 自 `0075_dual_track_skills_and_delivery_receipts` 起扩展 `source_kind`（`'managed'` / `'local'`）、`source_origin`（`'git'` / `'zip'` / `'local_scan'` / `'local_manual'`）、`source_url`、`managed_path`、`content_sha256`、`summary`；存量活跃 `project` 行按 `lower(name)` 去重并提升为 `global`（保留 `scope`/`project_id` 兼容列） |
| `skill_delivery_receipts`               | 会话技能物化交付回执     | `0075_dual_track_skills_and_delivery_receipts` 新增；`session_id` 外键关联 `agent_sessions(id) ON DELETE CASCADE`；记录 `skill_id`、`source_kind`（`'managed'` / `'local'`）、`skill_name`、`delivery_mode`（`'pointer_cli'` / `'codex_home'` / `'worktree_native_fallback'`）、`materialized_path`、`byte_size`、`content_sha256`、`verified`（`0/1`）与 `created_at`；索引 `idx_skill_delivery_receipts_session_id (session_id, id)` |
| `skill_usage_stats`                     | 双场景技能使用统计       | `0089_skill_usage_stats` 新增；复合主键 `(scene, skill_key)`，`scene` CHECK `'issue_launch'` / `'session_composer'`，`usage_count` CHECK `>= 1`；各场景独立按 `last_used_at DESC, skill_key ASC LIMIT 10` 裁剪保留最近 10 条；索引 `idx_skill_usage_stats_scene_recent`、`idx_skill_usage_stats_scene_rank` |
| 终端配置两表                            | 项目终端声明与快捷命令   | 项目删除级联                                                                                 |
| `change_requests`                       | PR/MR 列表快照           | `0065_change_requests` 新增。`state` 为 `open` / `draft` / `merged` / `closed`。唯一键是项目、provider、host、repo、number，另有 `(provider, host, external_id)`。`host` 小写。检查计数可空，三者都空表示未知。`remote_updated_at` 是 epoch milliseconds |
| `change_request_issue_links`            | PR/MR 与 Issue 多对多    | 主键是 `(change_request_id, issue_id)`。`link_kind` 为 `closing` / `mentioned` / `branch` / `manual` |
| `change_request_details`                | PR/MR 详情快照           | 每个 change request 一条。未拉详情时四个 JSON 列是 `[]`。拉过详情后 `files_json` 是快照对象，含 `files`、`labels`、`commitCount`、`additions`、`deletions`、`blockingReasons`、`reviewers`、`mergeMethod`、`mergeCommitSha`，不是裸文件数组。`checks_json`、`reviews_json`、`comments_json` 仍是数组 |
| `projects.last_change_request_synced_at` / `last_change_request_sync_error` | PR/MR 同步水位 | `0066_change_request_sync_status` 新增。错误码为 `credential_expired`、`cli_missing`、`offline`、`rate_limited`、`cache_failed` |
| `issue_pull_requests.change_request_id` | 历史 URL 升级            | 可空，引用 `change_requests`。解析失败保持 null，URL 原文不变 |
| `app_preferences`                       | 应用级键值偏好           | `0070_app_preferences` 新增（`key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL`）。当前活跃持久化 `last_used_agent_launch`（JSON，记录最近一次成功启动的 `agentProfileId` 与 `modelId`）与全局看板阶段裁剪三键 `enable_planning_stage` / `enable_blocked_stage` / `enable_cancelled_stage`（`"true"` / `"false"`，缺失或非 `"false"` 时默认启用 `true`）；历史键 `window_mode` 已随 [ADR-0072](../adr/0072-remove-multi-window-mode.md) 退役，老库残余行无害忽略 |

## 数据约定

- 表名为复数 snake_case；主键 `id INTEGER PRIMARY KEY`；外键使用 `{entity}_id`。
- 跨 Tauri 边界字段用 camelCase；全局 `id` 和 epoch milliseconds 时间用 `number`。
- 业务缺失值为 `null`，空集合为 `[]`；JSON 列以 `*_json` 命名。
- 历史表中 `project_labels.created_at/updated_at` 使用 ISO 文本；不要据此把其他实体的 epoch milliseconds 约定改掉。
- `number` 用于项目内展示和命名，不能替代跨边界的全局 `id`。

## 新增或修改 Migration

1. 只新增按序编号的 SQL 文件，不修改已发布 migration。
2. 在 `db/migrations.rs` 注册版本和 `include_str!`，保证 `default_migrations()` 的顺序正确。
3. 设计历史数据回填、`NOT NULL` 默认值、CHECK/索引与失败回滚；需要表重建时保留全部仍有效字段和索引。
4. 同步 repository、Rust DTO、前端类型、状态机文档和必要测试。
5. 用新库与已迁移库验证升级；迁移执行后检查唯一索引和外键行为。
6. `0060_project_issue_source_settings` 给已有项目和 Issue 补默认来源，并新建 `project_forge_connections`。不修改已发布 migration。
7. `0061_issue_external_refs` 只新增项目同步水位、最后错误和 `issue_external_refs`。不修改 `0060`，也不回写已有 Issue 的标题、状态、`del` 或 `source`。
8. `0062_issue_remote_comments` 新增 `issue_remote_comments` 与 `issue_remote_events`。两表都不进入本地 `issue_comments` 的唯一键。重复的远程 id 不新增第二行，失败写入不清空已有行。
9. `0063_issue_completion_writeback` 新增 `issue_completion_writebacks`。不修改已发布 migration，也不回滚已经成立的本地完成。
10. `0065_change_requests` 新增 `change_requests`、`change_request_issue_links`、`change_request_details`，并给 `issue_pull_requests` 增加可空 `change_request_id`。不修改已发布 migration。登记列表从 `0059` 起移到 `db/migration_list_tail.rs`。
11. `0066_change_request_sync_status` 只给 `projects` 增加 PR/MR 同步水位和最后错误。不修改 `0065`。登记仍在 `db/migration_list_tail.rs`。
12. `0067_project_issue_display_mode` 只给 `projects` 增加项目级 `issue_display_mode`，合法值为 `board` / `list`，已有项目默认 `board`；不修改已发布 migration，也不改 Issue、会话、PR/MR 或其他项目设置。
13. `0069_standalone_session_title_source` 给 `agent_sessions` 增加 `title_source TEXT NOT NULL DEFAULT 'user'`（紧接 `0068_agent_profiles_antigravity` 登记在 `db/migration_list_tail.rs`）。存量行自动落为 `'user'` 以锁定既有标题不被覆盖；新建未命名独立 Session 写入 `'placeholder'`，合法来源集合为 `'placeholder'` | `'prompt'` | `'auto'` | `'user'`（语义见 `SessionTitleSource`）。不修改已发布 migration。
14. `0070_app_preferences` 新建通用键值表 `app_preferences`（`key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL`，登记在 `src-tauri/src/db/migration_list_tail.rs`），当前由 `src-tauri/src/db/app_preferences_repository.rs` 用于存储 `last_used_agent_launch` 偏好；原 `window_mode` 键已随 [ADR-0072](../adr/0072-remove-multi-window-mode.md) 退役，不修改已发布 migration，也不新增删行迁移，老库残余 `window_mode` 行无害忽略。
15. `0071_project_management_settings` 给 `projects` 增加 `hidden_in_all INTEGER NOT NULL DEFAULT 0 CHECK (hidden_in_all IN (0, 1))`、`pinned_at INTEGER` 与 `last_issue_activity_at INTEGER`（登记在 `db/migration_list_tail.rs`），并将存量 `last_issue_activity_at` 回填为 `issues.updated_at` 与 `issue_actions.created_at` 最大值（无 Issue 时回退 `last_opened_at` / `created_at`）。不修改已发布 migration。
16. `0072_issue_remote_event_avatar` 给 `issue_remote_events` 增加可空 `actor_avatar_url TEXT`（登记在 `db/migration_list_tail.rs`），存量记录保持 `NULL`；重复同步时，`issue_remote_events` 仅在传入非空安全 URL 且既有 `actor_avatar_url` 为空或变更时回填，不改写既有 `event_type`、`actor_login`、`payload_json` 与 `remote_created_at`；`issue_remote_comments` 仅在传入非空安全 URL 且既有 `author_avatar_url` 为空或变更时回填 `author_avatar_url`，不改写既有 `body`、`remote_created_at` 与 `remote_updated_at`。不修改已发布 migration。
17. `0073_issues_seven_stage_status` 沿用 `0068_agent_profiles_antigravity` 与 SQLite `PRAGMA writable_schema` 豁免机制（由 `src-tauri/src/db/migrations.rs` 执行，登记在 `src-tauri/src/db/migration_list_tail.rs`），原地改写 `sqlite_schema` 将 `issues.status` CHECK 约束从 4 态（`backlog` / `running` / `review` / `completed`）扩展为 7 态（`planning` / `backlog` / `running` / `review` / `blocked` / `completed` / `cancelled`）并将 `PRAGMA schema_version` 设为 `730000`，不重建表、不改写存量行与外键关联。不修改已发布 migration。
18. `0074_multi_session_and_worktree_refcount`（登记在 `src-tauri/src/db/migration_list_tail.rs`）执行：`DROP INDEX IF EXISTS uidx_agent_sessions_issue_id`；为 `agent_sessions` 增加 `session_kind`（默认 `'single_execution'`，CHECK 约束为 `'single_execution'` / `'standalone'` / `'workflow_node'` / `'subagent'`）、`parent_session_id`（可空自引用外键 `ON DELETE SET NULL`）与 `workflow_run_node_id`（可空 TEXT）；将 `issue_id IS NULL` 存量行回填为 `session_kind = 'standalone'`；新建非唯一部分索引 `idx_agent_sessions_issue_active`、`idx_agent_sessions_parent_session_id` 与 `idx_agent_sessions_workflow_run_node`；新建 `managed_worktrees` 与 `worktree_session_refs`，将存量 `del = 0 AND workspace_mode = 'worktree'` 会话按 `workspace_path` 去重（取最新 `id`）登记到 `managed_worktrees`，仅为其中 `status IN ('running', 'stopped', 'crashed')` 会话插入 `worktree_session_refs` 租约，并同步重算 `ref_count` 与 `status`（`ref_count > 0` 为 `'active'`，否则 `'released'`）。不修改已发布 migration。
19. `0075_dual_track_skills_and_delivery_receipts`（登记在 `src-tauri/src/db/migration_list_tail.rs`）执行：为 `saved_agent_skills` 新增 `source_kind`（`NOT NULL DEFAULT 'local'`，CHECK `'managed'` / `'local'`）、`source_origin`（`NOT NULL DEFAULT 'local_scan'`）、`source_url`、`managed_path`、`content_sha256`、`summary`（`NOT NULL DEFAULT ''`）6 列；按 `lower(name)` 对与现存活跃 `global` 重名或同 `lower(name)` 且 `id` 非最小的活跃 `project` 技能置 `del = 1` 后，将剩余 `scope = 'project' AND del = 0` 的 `saved_agent_skills` 与 `agent_profiles` 平滑提升为 `scope = 'global', project_id = NULL`；新建 `skill_delivery_receipts` 表（`session_id` 外键 `ON DELETE CASCADE` 到 `agent_sessions`，`delivery_mode` CHECK `'pointer_cli'` / `'codex_home'` / `'worktree_native_fallback'`）及索引 `idx_skill_delivery_receipts_session_id`。不修改已发布 migration。
20. `0076_agent_teams_workflows_and_multi_link_labels`（登记在 `src-tauri/src/db/migration_list_tail.rs`）执行：新建 `agent_teams`、`team_members`、`team_member_skills`、`workflow_definitions`、`label_workflows`、`label_skills` 6 张表及全局单默认/成员索引；为 `projects` 增加 `default_workflow_id INTEGER REFERENCES workflow_definitions(id) ON DELETE SET NULL`；按 `lower(name)` 合并存量活跃 `project_labels`（`global` 优先、次小 `id` 胜出），重映射并保序去重 `issues.label_ids`，软删非胜出重名行并将活跃行统一为 `scope = 'global', project_id = NULL` 后建 `idx_project_labels_global_unique_name`，同时把有效 `workflow_skill` 回填至 `label_skills`；最后在空库时幂等播种 1 支「默认研发小队」（含「需求澄清」Leader、「开发实现」、「Code Review」、「集成测试」4 名成员）与 3 套内置工作流（「标准研发交付」[默认]、「Bug 快速修复」、「单步直出」，全量 `maxReworks = 1` 且仅含 4 类原语）。不修改已发布 migration。
21. `0088_scale_perf_indexes_and_soft_delete_gc`（登记在 `src-tauri/src/db/migration_list_tail.rs`）执行：为 `agent_sessions` 新增可空 `deleted_at INTEGER`（存量 `del = 1 AND deleted_at IS NULL` 回填 `last_active_at`），收敛存量 `del = 1 AND status = 'running'` 为 `closed`（清零 `is_turn_running` 及 turn 时间戳并补 `closed_at`），回填 `del = 0 AND list_inserted_at IS NULL` 为 `started_at`；补齐 `agent_sessions`（含保留 `del = 1` 历史查询语义的 `idx_agent_sessions_issue_id_desc` / `idx_agent_sessions_issue_worktree_id_desc`、运行态/TUI Hook/GC/列表排序/子会话等索引）、外键子表（`completion_attempts`、`issue_completion_flows`、`retro_reports`、`workflow_runs`）、`workflow_runs`/`workflow_run_nodes`/`retro_reports` 复合索引以及 `idx_outbox_link_due_next_id`（`WHERE status = 'pending' OR status = 'failed'`）与 `idx_issue_external_refs_project_closed_active` 等 32 条真实缺失索引（不建无查询消费的 `issue_actions` `commentId` 表达式索引与冗余 `workflow_run_events.seq` 单列索引）。应用启动流水线 `run_startup_database_pipeline` 先全局收敛孤儿 `running`（排除活跃会话），再按 30 天 TTL（`COALESCE(deleted_at, last_active_at)`，分批 batch=100、上限=500）物理清理死行，严格保护每项目 `MAX(number)`、未删 Issue 最新历史/worktree 会话及仍被 `completion_attempts` / `issue_comments` / `workflow_run_node_telemetry` / `retro_reports` 引用的审计行，并在删除前释放 `worktree_session_refs` 重算 `managed_worktrees.ref_count`。不修改已发布 migration。
22. `0089_skill_usage_stats`（登记在 `src-tauri/src/db/migration_list_tail.rs`）执行：新建 `skill_usage_stats` 表（主键 `(scene, skill_key)`，`scene` CHECK `'issue_launch'` / `'session_composer'`，`usage_count` CHECK `>= 1`，`last_used_at` 为毫秒戳）及索引 `idx_skill_usage_stats_scene_recent (scene, last_used_at DESC, skill_key ASC)`、`idx_skill_usage_stats_scene_rank (scene, usage_count DESC, last_used_at DESC, skill_key ASC)`。不修改已发布 migration。
23. `0090_default_issue_sync_scope_all_open`（登记在 `src-tauri/src/db/migration_list_tail.rs`，经 `src-tauri/src/db/migrations.rs` 启用 `SQLITE_DBCONFIG_WRITABLE_SCHEMA`）执行：先将未启用远端且从未同步（`issue_source_mode = 'local' AND issue_sync_scope = 'assigned_to_me' AND last_issue_synced_at IS NULL`）的 `projects` 及其关联 `github` / `gitlab` 的 `project_issue_sources` 行回填为 `'all_open'`（不动已启用 `remote`/`mixed`、曾同步过、非 `'assigned_to_me'` 或 `multica` 行），再原地改写 `sqlite_schema` 将 `projects.issue_sync_scope` 与 `project_issue_sources.sync_scope` 的列 `DEFAULT` 从 `'assigned_to_me'` 调整为 `'all_open'` 并置 `PRAGMA schema_version = 900000`。不修改已发布的 `0060` / `0079`。

不得从 React 直接读写 SQLite，也不得用前端缓存替代状态事实源。
