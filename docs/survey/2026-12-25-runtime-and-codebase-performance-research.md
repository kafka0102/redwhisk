# RedWhisk 运行时与源码性能深度调研（2026-12-25 复验）

> 调研日期：2026-12-25
> 源码基线：`HEAD = 70bc0806`（相对 `docs/survey/2026-12-21-runtime-performance-and-session-switch-research.md` 的基线 `aa360f5a` 前进 `111` 个提交，已含 Batch 1 全部性能提交与 `876eb5dc`）
> 运行态基线：`/Applications/RedWhisk.app/Contents/MacOS/redwhisk`（PID `1703`，`0.0.23`，二进制修改时间 `2026-12-24 22:32:09`，启动时间 `2026-12-25 08:47:04 +0800`，数据目录 `~/.redwhisk/`）
> 运行二进制与源码差：`876eb5dc`（`2026-12-25 11:55:59 +0800`，将 `write_project_terminal` 移至阻塞线程池）与 `70bc0806`（`2026-12-25 11:20:41 +0800`）均**晚于**运行态二进制构建时间 `2026-12-24 22:32:09`，尚未进入当前运行实例
> 关联规范：[性能与并发规范](../standards/performance.md)、[项目代码地图](../architecture-design/project-map.md)、[2026-12-21 运行时性能调研](./2026-12-21-runtime-performance-and-session-switch-research.md)

## 结论摘要

**明确结论：性能上仍有很大优化空间。** Batch 1 优化已产生明显收益（主进程平均 CPU 占比下降约 5 倍、`issue-attachment-drafts` 归零、部分热路径索引生效），但当前运行态与 `HEAD = 70bc0806` 源码仍存在多处 **P0 级** 内存、子进程回收、回流与 `React.memo` 击穿问题：

1. **后端平均 CPU 占比显著回落，但 SQLite 与文件系统元数据仍是绝对非阻塞热点**：`redwhisk`（PID `1703`）累计 CPU 从 2026-12-21 的 `18m37.98s / 1h31m`（约 `20.5%`）降至 `8m20.65s / 3h29m52s`（约 `4.0%`）。但 `sample 1703 1` 仍捕获到 `__getattrlist`（`858`）、`purgeableCacheUnpin`（`315`）、`__open`（`305`）、`close`（`257`）、`walChecksumBytes`（`253`）、`deleteTable`（`253`）、`balance`（`245`）等热点；且 `2026-12-25 12:07:33.683` 运行日志仍记录了 `database is locked` 导致 `start_agent_session` 失败。
2. **5 个 streaming/ACP 传输层存在 `Arc::strong_count` 引用环，叠加无上限注册表导致 `12` 个 `agy acp` 常驻 `2.125 GiB` RSS**：`0680d95d` 仅修复了 `CodexTransport`，其余 5 个传输层（Antigravity、Claude、DeepSeek、Grok、OpenCode）仍在 `Drop` 中检查 `Arc::strong_count(&self.child) == 1`，而后台读线程同时持有 `child` 与含 `stdin` 的共享状态，引用计数恒 `>= 2`，导致 `Drop` 永不触发 `shutdown()`。此外 `AgentSessionRegistry` 无空闲淘汰且覆盖写入不关旧句柄，运行态常驻 `12` 个 `agy acp`（合计 `2.125 GiB` RSS）及 `12` 个孙进程 `uvx code-review-graph serve`；同时 PID `1703` 下仍观测到 `1` 个 `<defunct>` 僵尸进程（PID `80401`，持续 `45m41s`）。
3. **前端内存与磁盘继续膨胀**：`WebKit.WebContent`（PID `1713`）当前 Physical footprint **`1,209 MB`（峰值 `1,722 MB`）**，其中未映射图形内存占 `552 MB`、`WebKit malloc` 占 `457 MB`；`~/.redwhisk/session-logs` 在 4 天内从 `731 MB` 增至 **`1.0G`（`1,064.08 MiB`）**（`runtime` `291.50 MiB` + `archive` `772.58 MiB`），增长约 `45%`；外部 `~/.gemini/antigravity-cli/conversation_summaries.db` 从 `42 MB`（`3,906` 行）增至 **`57.48 MiB` + `10.89 MiB` `-wal`（`5,812` 行，`parent_conversation_id` 仍无索引）**。
4. **切卡路径出现 1 处 Batch 1 被二次击穿与 2 处新功能性能退化**：
   - `buildAgentsSessionPaneProps`（`src/features/agents/single-window/single-window-sessions-pane-props.ts:276-283`）对已经解析过的 `memberTabs` **重复调用** `resolveMemberTabsForPane` 且漏传 Subagent 参数，直接击穿 WeakMap 缓存、重建 `<Suspense>` 树、击穿 `SessionWorkspacePane` 的 `memo`，并丢失 Subagent 上下文；
   - `IssueCardLabelRow`（`src/features/issues/issue-card-label-row.tsx:78-115`）为每张看板卡片挂载独立 `ResizeObserver`，并在循环中反复写 `data-label-text` 后立刻读 `getBoundingClientRect().width`（因 CSS `content: attr(data-label-text)` 触发典型 Layout Thrashing）；
   - `ForgeMarkdown`（`src/shared/markdown/forge-markdown.tsx:45-73`）未 `memo` 且插件数组与 `components` 每次 render 新建，反复重跑 `remarkGfm + rehypeRaw + rehypeSanitize`。
5. **Batch 2–4 后端核心遗留仍未收口**：`outbox_worker` 主循环仍每 10s 调 `open_or_migrate_with`；新增 RunEval/Retro 命令（`src-tauri/src/features/workflow/eval_commands.rs:51-58`）每次冷开连接跑全量迁移；`initialize_shared_local_data` 无无锁快路径；`read_agent_timeline` 仍缺 `seek`、缺字节预筛、保留双重 `Value::clone()` 与 effort/model 双读；`read_workspace_changes` 与提交历史仍串行 fork `4–5` / `3–7+` 个 `git` 子进程；`write_agent_session_terminal` 与两个终端订阅命令仍为同步 `#[tauri::command]`。
6. **长消息流虚拟滚动与同步回流未根治**：`AgentMessageCards` 仍全量渲染无虚拟滚动，`display: none` 切回时仍有 4 处 `useLayoutEffect` 同步读写几何属性强制回流（含新增的小队总览返回滚动），保活池硬上限 `8` 与 `message-stream-cache` 上限 `5` 仍错配。

---

## 一、Batch 1 优化成效复验（2026-12-21 vs 2026-12-25）

### 1.1 关键运行态指标对比

| 指标 | 2026-12-21（`aa360f5a`） | 2026-12-25（运行态 `2026-12-24 22:32:09`） | 变化判断 |
| --- | --- | --- | --- |
| `redwhisk` 累计 CPU / 运行时长 | `18m37.98s` / `1h31m`（均 `20.5%`） | `8m20.65s` / `3h29m52s`（均 `4.0%`） | **明显改善**（均占比降约 `5x`） |
| `redwhisk` 线程数 / FD 数 | `106` 线程 / `239` FD | `112–118` 线程（`sample` 抓 `125`）/ `282–284` FD | 随常驻子进程增加小幅上升 |
| `redwhisk` RSS / Physical footprint | RSS `219 MB` / footprint `103.5 MB`（峰 `136.5 MB`） | RSS `99.5–108.0 MiB` / footprint `109 MB`（峰 `200 MB`） | 常驻 RSS 减半，峰值升高 |
| `WebKit.WebContent` footprint / 峰值 | `1,148 MB` / `1.7 GB` | `1,209 MB` / `1,722 MB` | **未改善**（仍为最大单一内存大户） |
| 常驻 `agy acp` 子进程数 / 合计 RSS | `9` 个 / 约 `2.91 GiB` | `12` 个 / `2.125 GiB`（另有 `12` 个 `uvx` 孙进程） | **数量继续增加**，平均单进程 RSS 略降 |
| 归属主进程的 `<defunct>` 僵尸 | `2` 个 | `1` 个（PID `80401`，持续 `45m41s`） | 仍未清零 |
| `~/.redwhisk/issue-attachment-drafts` | `535 MB` | `0B`（`0` 文件） | **彻底修复** |
| `~/.redwhisk/session-logs` | `731 MB` | `1.0G`（`runtime` `291.50 MiB` + `archive` `772.58 MiB`） | **恶化**（4 天增长约 `45%`） |
| `conversation_summaries.db` 体积 / 行数 | `42 MB`（`-wal` `523 KB`）/ `3,906` 行 | `57.48 MiB`（`-wal` `10.89 MiB`）/ `5,812` 行 | **持续膨胀**，仍无 `parent_conversation_id` 索引 |
| `redwhisk.sqlite3` 体积 / 软删占比 | `14.45 MB` / `1,342` ÷ `1,854`（`72.4%`） | `15.05 MiB`（`-wal` `4.03 MiB`）/ `1,443` ÷ `1,966`（`73.40%`） | 死行比例小幅升高 |
| 宿主机采样 Load Avg | `77.85` | `123.03`–`268.90`（`PhysMem: 31G used, 14G compressor`） | 宿主机高竞争，绝对耗时仅作参考 |

### 1.2 Batch 1 各提交源码与运行态验收

| 提交 | 目标 | 复验状态 | 实测 / 源码残余 |
| --- | --- | --- | --- |
| `93ce64ec` | 复用 Antigravity 外部 SQLite 只读连接并按签名跳过 | **部分生效** | `SummariesDbCache`（`src-tauri/src/agent/antigravity_streaming/summaries_db_cache.rs:163-256`）与 5s 心跳签名缓存生效，CPU 占比大降；但全局 `-wal` 任何写入都会清空全部缓存并重置退避回 `500ms`，且候选子代理仍全量解析 `transcript.jsonl` |
| `0680d95d` | 修复 `CodexTransport` 与 `LanguageHost` 子进程退出回收 | **仅修局部** | `CodexTransport` 改用独立 `owner: Arc<()>`（`src-tauri/src/agent/codex_app_server/transport.rs:84, 307-314`）已生效；但其余 **5 个传输层**仍存在 `Arc::strong_count` 引用环 |
| `9e20f3e6` | 池化 `outbox_worker`、新增 `0086` 部分索引并短路空队列 | **部分生效** | `idx_outbox_status_updated_at` 在运行库已生效且被 `EXPLAIN QUERY PLAN` 命中；但主循环每 10s 调用（`src-tauri/src/features/issue/outbox_worker.rs:236-237`）与启动恢复（`:113`）仍调 `open_or_migrate_with` |
| `ae18ca13` | 流式事件单事务落库并解耦 `latest_output` 与 `last_active_at` | **部分生效** | 单事务合并已落地；但 `BroadcasterDbPool`（`src-tauri/src/agent/broadcaster_persistence.rs:62-70`）仍绕过连接池自建单连接并用全局 `Mutex` 串行化并发落库 |
| `d8e004cb` | 清理已消费附件草稿并启动 24h TTL 回收 | **已生效** | 运行目录已降为 `0B`；`src-tauri/src/features/agent_session/attachment_storage.rs:92` 与 `src-tauri/src/features/agent_session/attachment_draft_cleanup.rs:23-77` 均已就位 |
| `3d3ea6ce` | 稳定切卡上游回调、共享右键菜单与隐藏弹窗短路 | **部分生效** | `SingleWindowQuickJumpDialog`、`SingleWindowSidebarSessionRow`、`useSingleWindowIssueNavigation`、`useSingleWindowProjectMru` 均已修复；但 `SingleWindowWorkbenchApp`、`projectWorkflowRuns`、`useWorkflowBridgeActions`、`SingleWindowSessionsPane`、`AgentsSessionPane` 仍存在击穿 |
| `70f535c2` | 工作区缓存请求序号外移消除空转重渲染 | **已生效** | 请求序号已外移至 `src/features/agents/session-workspace/session-workspace-cache-store.ts:34-36`，`src/features/agents/session-workspace/use-session-workspace-cache.ts:216-233` 在引用未变时跳过 `setCacheVersion` |
| `f65fd9cd` | 全量会话列表结构共享与稳定成员 Tab 回调 | **被二次击穿** | `useSingleWindowSessionLifecycle` 已接入 `mergeSessionsWithStructuralSharing`（`src/app/single-window/session-list-structural-sharing.ts:25`）；但 `useSingleWindowWorkbench` 的 `refreshSessions` 未接入，且 `buildAgentsSessionPaneProps` 重复调用 `resolveMemberTabsForPane` 击穿 WeakMap 缓存 |

---

## 二、当前本机运行态深度基线（2026-12-25 12:13–12:19 实测）

### 2.1 进程树、WebKit 归属与 FD 分布

**直接子进程（严格按 `PPID == 1703` 过滤，共 `31` 个）**：

- **`agy` 子进程**：**`12` 个**，合计 RSS **`2,228,192 KB`（`2.125 GiB`）**，单个 RSS 介于 `75.91 MiB`–`302.48 MiB`（与活跃 `del=0` 的 `running | json | antigravity` 会话数 `12` 完全一致）；另带 `12` 个孙进程 `uv tool uvx code-review-graph serve`。
- **`/bin/zsh` 终端子进程**：**`17` 个**（合计 `20.00 MiB` RSS），含 `8` 个交互式 `-li` 与 `9` 个 dev server `-lc`（另带 `9` 个 `pnpm *:dev` node 孙进程）。
- **瞬态 `git` 子进程**：`1` 个（PID `20293`，`git diff --numstat -z --no-renames HEAD`）。
- **归属 RedWhisk 的 `<defunct>` 僵尸进程**：**`1` 个**（PID `80401`，`PPID=1703`，`STARTED=2026-12-25 11:31:15`，持续 `45m41s`）。已排除宿主机其余无关僵尸（PPID `306` 共 `9` 个、`20006` `1` 个、`89785` `1` 个）。
  - **来源追查**：`2026-12-25` 当天 `session_events` 共 `17` 条且 `session_exited = 0`；在 **`11:20–11:45`** 窗口内零 `session_events`、零 `completion_attempts`、零 `workflow_run_events`（最邻近为 `11:27:03` 启动的 `sess=2004` 与 `11:30:21` 的 `issue_actions`）。由此推断 PID `80401` 高度指向主进程派生的瞬态子进程（如 `git` / `worktree` / shell 探测早返回路径）未及时 `wait()` 回收；因僵尸已释放进程镜像，无法仅凭 `ps` 反查原命令名。

**归属 RedWhisk 的 WebKit 进程（经 `lsappinfo list` 的 `parentASN`/`childASNs` 与 `checkin time = 2026/12/25 08:47:05` 确认）**：

| PID | 名称 | 累计 CPU | `%CPU` | RSS | Physical footprint / 峰值 | 主要 VM region（`footprint`） |
| ---: | --- | --- | --- | --- | --- | --- |
| `1713` | `RedWhisk Web Content` | `3:55.93` | `0.0–2.1%` | `151–246 MiB` | **`1,209 MB` / `1,722 MB`** | 未映射图形内存 `552 MB`、`WebKit malloc` `457 MB`、`MALLOC_SMALL` `31 MB`、`JS JIT` `23 MB`、`JS VM Gigacage` `18 MB` |
| `1708` | `RedWhisk Graphics and Media` | `1:01.52` | `0.0–0.8%` | `54–59 MiB` | `110 MB` / `205 MB` | 未映射图形内存 `54 MB`、`MALLOC_SMALL` `29 MB`、`IOAccelerator` `15 MB`（`Reclaimable=356 MB`） |
| `1710` | `RedWhisk Networking` | `0:03.21` | `0.0%` | `10.4–11.1 MiB` | `8.2 MB` / `8.8 MB` | — |
| `2922` | `AutoFill (RedWhisk)` | `0:01.60` | `0.0%` | `25.8 MiB` | `13 MB` / `13 MB` | — |

合计 `phys_footprint`（不含 `12` 个 `agy` 子进程 `2.125 GiB` RSS）约 **`1.45 GiB`**。

**主进程 FD 分类（`lsof -n -P -p 1703`，共 `282–284` 条）**：
- `redwhisk.sqlite3`：**`36`** + `-wal`: **`9`** + `-shm`: `2`；
- `~/.gemini/antigravity-cli/conversation_summaries.db`：**`12`** + `-wal`: **`12`** + `-shm`: `2`（与 `12` 个 `agy` 的 `SummariesDbCache` 一一对应）；
- `session-logs/runtime/*.jsonl`: `12`；`project-terminal-logs/*.log`: `17`；
- `/dev/ptmx`: `51`（经核验为 `17` 个 zsh 终端 × `3` 个 dup FD，共享相同 device minor 号如 `15,1`、`15,2`，即 `portable_pty` 的 `master` / `reader` / `writer`，**非 FD 泄漏**）；
- `PIPE`: `38`、`unix`: `4`、`mapped_txt_libs`: `76`、`IPv4/IPv6`: `0`。

**主进程异常日志信号**：
- `~/.redwhisk/logs/2026-12.error.log` 记录 `2026-12-25 12:07:33.683 [ERROR] [start_agent_session]` 出现 `AGENT_SESSION_PERSISTENCE_FAILED`（原因 `database is locked`），证明并发写锁冲突在真实运行中仍有发生。

### 2.2 CPU 热点（`sample 1703 1` 与 `ps -M -p 1703`）

- 注：`sample 1703 3` 连续两次因宿主机高竞争（`Load Avg 268.90`）触发 `failed to get thread state` 返回空栈；`sample 1703 1` 成功采得 `125` 线程完整调用栈（主线程 `666` 样本；`redwhisk` release 二进制已 strip 自身符号，系统库与 `libsqlite3.dylib` 符号完整）。
- `ps -M -p 1703` 存活 `118` 线程合计累计 CPU `306.71s`（主线程 `79.66s`，前 6 个工作线程分别为 `37.25s`、`32.50s`、`28.84s`、`22.99s`、`22.29s`、`15.96s`；其余约 `3.2 min` 来自已退出的短命线程）。
- 顶层非阻塞叶子频次（排除纯等待类系统调用）：
  - 文件系统元数据与分配：`__getattrlist`（`858`）、`_xzm_free`（`687`）、`objc_autoreleasePoolPop`（`666`）、`__bzero`（`628`）、`__open`（`305`）、`_platform_memset`（`299`）、`_xzm_segment_group_find_and_allocate_chunk`（`271`）、`close`（`257`）、`madvise`（`252`）、`_platform_memmove`（`197`）；
  - **`libsqlite3.dylib` 热点**：`purgeableCacheUnpin`（`315`）、`walChecksumBytes`（`253`）、`deleteTable`（`253`）、`balance`（`245`）、`purgeableCacheFetch`（`203`）、`sqlite3VdbeExec`（`51`）、`sqlite3BtreeIndexMoveto`（`46`）、`btreeParseCellPtr`（`31`）、`walFindFrame`（`25`）、`purgeableCachePagePin`（`23`）、`sqlite3WhereBegin`（`20`）。
- 关键特征：`deleteTable`（`253`）、`balance`（`245`）与 `walChecksumBytes`（`253`）表明稳态下仍在频繁执行写事务 B-tree 维护或自动临时索引构建销毁；`__getattrlist`（`858`）与 `__open`/`close` 对应连接池路径校验、日志轮转 `metadata`、原始会话 `is_dir()` 及候选文件扫描。

### 2.3 SQLite 业务库、外部库与 `EXPLAIN QUERY PLAN` 实测

**`~/.redwhisk/redwhisk.sqlite3`（只读 URI，SQLite `3.51.0`）**：
- 主库 `15.05 MiB`（`page_size=4096`，`page_count=3852`，`freelist_count=1`，`journal_mode=wal`，`wal_autocheckpoint=1000`），`-wal` `4.03 MiB`，`-shm` `32 KiB`。
- 共 `49` 张表、`76` 个索引、`87` 条已应用迁移（`0084` / `0085` / `0086` / `0087` 均已生效）。
- 核心表行数：`projects` `45`（未移除 `39`）、`agent_sessions` **`1,966`**（`del=0`: `523` / `26.60%`；**`del=1`: `1,443` / `73.40%`**，含 `29` 条软删但仍 `status='running'` 的脏记录；另有 `2` 条 `del=0` 孤儿 `running`：`claude` `id=222` 始于 `2026-07-16`、`codex` `id=474` 始于 `2026-08-20`）、`issues` `1,872`（`del=0`: `1,723`）、`issue_actions` **`7,620`**（含 `commentId` JSON 字段 `536` 行）、`completion_attempts` `1,635`、`session_events` `4,640`、`managed_worktrees` `645`、`issue_comments` `536`、`issue_sync_outbox` `120`（`sent=119`, `dead=1`）、`workflow_runs` `5`、`workflow_run_nodes` `18`、`workflow_run_events` `96`、`workflow_run_node_telemetry` `33`、`workflow_run_evals` `5`、`retro_reports` `1`。

**`EXPLAIN QUERY PLAN` 命中 `SCAN` / `USE TEMP B-TREE` 的重点查询**：

| 真实 SQL 来源 | 查询计划问题 |
| --- | --- |
| `src-tauri/src/db/agent_session_repository.rs:193, 214`（按 Issue 查最新会话 / worktree 会话，未带 `del=0`） | `SCAN agent_sessions`（无法利用部分索引 `idx_agent_sessions_issue_active`） |
| `src-tauri/src/features/issue/outbox_queue.rs:143`（按到期时间取 `link_id`） | `SCAN issue_sync_outbox USING COVERING INDEX idx_outbox_link_status_next` |
| `src-tauri/src/features/issue/outbox_queue.rs:164`（取指定 `link_id` 到期项） | `USE TEMP B-TREE FOR ORDER BY` |
| `src-tauri/src/db/workflow_run_repository.rs:120`（无过滤 / 按 `project_id` / 按 `project_id+status`） | 无过滤：`SCAN workflow_runs` + `USE TEMP B-TREE FOR ORDER BY`；有过滤：索引缺 `id DESC` 致 `USE TEMP B-TREE` |
| `src-tauri/src/db/issue_session_query.rs:150`（看板主会话关联子查询） | 子查询虽命中 `idx_agent_sessions_issue_active`，因 `ORDER BY CASE ...` 每行触发 `USE TEMP B-TREE FOR ORDER BY` |
| `src-tauri/src/db/agent_session_repository.rs:270`（不带 status 的项目会话列表） | 走 `uidx_agent_sessions_project_id_number` + `USE TEMP B-TREE FOR ORDER BY` |
| `src-tauri/src/db/issue_external_ref_repository.rs:146`（查询已关闭远端关联的活跃 Issue） | `USE TEMP B-TREE FOR ORDER BY` |
| 跨项目 `GROUP BY project_id`（`WHERE del=0 AND status='running'`） | `USE TEMP B-TREE FOR GROUP BY` |

> 已确认命中索引且无 `SCAN`/`TEMP B-TREE` 的查询：`0086` 的 `idx_outbox_status_updated_at`（`src-tauri/src/db/issue_outbox_repository.rs:110, 130`）、`0084` 的 `idx_agent_sessions_project_workspace_active` 与 `idx_issues_board_*`、以及 `src-tauri/src/db/event_repository.rs:87`（按 `issue_id` 驱动、`issue_comments` 走 `INTEGER PRIMARY KEY` 左连接）。

**`~/.gemini/antigravity-cli/conversation_summaries.db`（只读 URI）**：
- 主库 **`57.48 MiB`**（`page_count=14715`，`freelist_count=356`），`-wal` **`10.89 MiB`**。
- `conversation_summaries` 表 **`5,812`** 行（较 12-21 增 `48.8%`），其中 **`4,061` 行（`69.87%`）`parent_conversation_id != ''`**，近 24 小时变更 `279` 行。
- 索引仍仅覆盖 `conversation_id`、`last_user_input_time` 与各类 `recency`，**依然缺失 `parent_conversation_id` 索引**。
- 递归 CTE `EXPLAIN QUERY PLAN`（对照 `src-tauri/src/agent/antigravity_streaming/subagent_discovery.rs`）退化为 `SCAN cs` + `SEARCH cs USING AUTOMATIC PARTIAL COVERING INDEX (parent_conversation_id=?)` + `USE TEMP B-TREE FOR ORDER BY`。
- 宿主机高负载下 Python 只读单次实测：`open_ms = 7.55 ms`；活跃顶层根（`143` 个子孙）`query_ms = 295.74 ms`（冷开+双查 `210.41 ms`）；叶子根（`0` 个子孙）`query_ms = 16.55 ms`。

### 2.4 `~/.redwhisk/` 磁盘目录体积分布

| 目录 / 文件 | 文件数 | 体积 | 备注 |
| --- | ---: | --- | --- |
| `session-logs/archive` | `1,398` | **`772.58 MiB`** | 最大单文件 `47.61 MiB`（`project-8/archive-project-8-issue-449-session-452.jsonl`），前 10 大均在 `15–48 MiB` |
| `session-logs/runtime` | `84` | **`291.50 MiB`** | 最大单文件 `63.66 MiB`（`project-3/project-3-issue-9-session-7.jsonl`），前 10 大均在 `9–64 MiB` |
| `issues` | `375` | `509.15 MiB` | 正式 Issue 附件 |
| `agent-attachments` | `62` | `95.54 MiB` | 会话附件 |
| `redwhisk.sqlite3.bak-*` | `12` | **`70.09 MiB`** | 含 2 对 `-shm`/`-wal` 伴生文件，3 个 2026-07 备份与 5 个 2026-12 备份 |
| `redwhisk.sqlite3` + `-wal` + `-shm` | `3` | `19.11 MiB` | 主库 `15.05 MiB` + `-wal` `4.03 MiB` |
| `project-terminal-logs` | `18` | `2.40 MiB` | — |
| `avatars` | — | `1.3M` | — |
| `logs` | `12` | `1.08 MiB` | — |
| `issue-attachment-drafts` / `runtime` / `redwhisk.db` | `0` | `0B` | Batch 1 草稿清理已生效 |

---

## 三、剩余与新增性能瓶颈全景分析

### 3.1 P0 级瓶颈（立即影响稳定性、内存峰值或热路径卡顿）

1. **【后端・遗留未修】5 个 ACP/Streaming 传输层 `Drop` 存在 `Arc::strong_count` 引用环**
   - `0680d95d` 为 `CodexTransport` 引入独立 `owner: Arc<()>`（`src-tauri/src/agent/codex_app_server/transport.rs:84, 307-314`），但以下 5 个 `pub` 结构体在 `Drop` 中仍判断 `Arc::strong_count(&self.child) == 1`，而各自后台 stdout 读线程同时持有 `child` 与含 `stdin` 的状态 `Arc`，引用计数恒 `>= 2`：
     - `src-tauri/src/agent/antigravity_streaming/transport.rs:371-375`（`AntigravityStreamingTransport`；且 `src-tauri/src/agent/antigravity_streaming/session.rs:180-189` 还把 `transport.clone()` 传给后台 `SubagentWatcher`）
     - `src-tauri/src/agent/claude_streaming/transport.rs:242-249`（`ClaudeTransport`）
     - `src-tauri/src/agent/deepseek_streaming/transport.rs:259-264`（`DeepSeekStreamingTransport`）
     - `src-tauri/src/agent/grok_streaming/transport.rs:348-353`（`GrokStreamingTransport`）
     - `src-tauri/src/agent/opencode_streaming/transport.rs:181-186`（`OpenCodeTransport`）
   - 后果：业务句柄释放时不关闭 `stdin`、不 `shutdown()`，子进程永久常驻；若子进程先退但孙进程仍握 `stdout` FD，则永久滞留 `<defunct>`。叠加 `AgentSessionRegistry`（`src-tauri/src/agent/session_registry.rs:64-67`）覆盖插入不关旧句柄、无空闲 TTL/LRU 上限，以及 `src-tauri/src/features/agent_session/cancel_turn.rs:44` 在未运行分支丢弃 `unregister` 返回值未调用 `shutdown()`，直接解释了 `12` 个 `agy acp`（`2.125 GiB` RSS）长期常驻。
2. **【后端・部分修复】同步 `#[tauri::command]` 仍直接写 PTY / 刷盘**
   - `876eb5dc` 仅移走了 `write_project_terminal`（尚未进入当前 `2026-12-24 22:32:09` 二进制）。其余终端命令仍为同步 `pub fn`：
     - `src-tauri/src/features/agent_session/tui_terminal_commands.rs:22, 30, 38, 46, 54`（`write_agent_session_terminal` 持 `writer` 锁阻塞写+flush；`subscribe_agent_session_terminal_output` 触发同步 `flush_log`；`resize_agent_session_terminal` 调 ioctl）
     - `src-tauri/src/features/project_terminal/commands.rs:79, 174, 182, 194, 206`（`subscribe_project_terminal_output` 同上触发同步 `flush_log`；其余涉及 `restore` / `resize` / `set_app_theme`）
3. **【前端・新功能退化 / Batch 1 被二次击穿】`buildAgentsSessionPaneProps` 重复调用 `resolveMemberTabsForPane`**
   - `src/features/agents/single-window/use-team-subagent-workspace.tsx:274-289`（`useTeamSubagentWorkspace`）已完成一次 `resolveMemberTabsForPane` 解析并传入 `activeSubagentTarget`、`onOpenSubagentTab`、`onSessionSubagentsChange`。
   - `src/features/agents/single-window/single-window-sessions-pane-props.ts:276-283`（`buildAgentsSessionPaneProps`）对**已解析过的** `a.memberTabs` 再次调用 `resolveMemberTabsForPane` 且漏传上述 3 个 Subagent 参数：一方面以新对象为 key 必然 miss `WeakMap` 缓存并重建 `<Suspense><WorkflowMemberTabHost .../></Suspense>`，击穿 `SessionWorkspacePane` 的 `memo`；另一方面覆盖了 `content`，丢弃 Subagent 上下文。
4. **【前端・新功能退化】`IssueCardLabelRow` 每卡独立 `ResizeObserver` + 循环读写交替强制回流**
   - `src/features/issues/issue-card-label-row.tsx:78-115`（`IssueCardLabelRow`）、`src/features/issues/issue-card-label-layout.ts:34-47`（`computeCardLabelLayout`）与 `src/shared/styles/issues-board.css:438-441`（`content: attr(data-label-text)`）。
   - 看板每张含标签卡片各挂一个 `ResizeObserver`，每次测量在循环内交替执行 `overflowEl.setAttribute("data-label-text", "+${hiddenCount}")` 与 `overflowEl.getBoundingClientRect().width`，构成典型的 Layout Thrashing；且 `src/features/issues/issue-label-partition.ts:4-18`（`partitionIssueLabels`）在 `source === "remote"` 时每次返回新数组。
5. **【前端・遗留未修】切卡上游/中区多处 `React.memo` 仍被击穿**
   - `src/app/single-window/single-window-workbench-app.tsx:116` 无条件订阅 `useAppWindowFocus()`（仅通过 ref 读取），每次窗口聚焦/失焦重渲染整棵工作台树；L184-199 存在 render 期 `setState` 二次渲染；L321/L360/L376/L434/L444 仍传内联回调；
   - `src/app/single-window/use-single-window-workbench.ts:107-112`（`useSingleWindowWorkbench` 的 `refreshSessions` 分支）未接入 `mergeSessionsWithStructuralSharing`；L471 错误关闭回调每 render 新建；
   - `src/features/agents/workflow-run/use-workflow-runs-workbench.ts:76` 未做结构共享，`src/features/agents/workflow-run/workflow-run-projection.ts:209-323`（`projectWorkflowRuns`）每次重算全量新建 `executionMetaBySessionId` / `projectedSessions` / `runsByDisplaySessionId`，任意后台会话 `permission_requested` 都会击穿全部可见侧栏行 `memo`；
   - `src/features/agents/workflow-run/use-workflow-bridge-actions.tsx:171-251, 317-395`（`useWorkflowBridgeActions`）每渲染新建 7 个内联回调与 `dialogsNode` JSX；
   - `src/features/agents/single-window/single-window-sessions-pane.tsx:107`（`SingleWindowSessionsPane`）、`src/features/agents/session-pane/agents-session-pane.tsx:120`（`AgentsSessionPane`）及 `src/features/agents/session-side-panel/execution-right-dock.tsx:66`（`ExecutionRightDock`）均未包裹 `React.memo`，且 `src/features/agents/single-window/single-window-sessions-pane-props.ts:154-198, 321-334` 每次新建回调闭包；`src/features/agents/single-window/use-single-window-session-actions.tsx:266-268` 在 render 期调 `setWorkspaceState`。
6. **【前端・遗留未修】长消息流无虚拟滚动 + 4 处 `display: none` 切回同步强制回流**
   - `src/features/agents/message-stream/agent-message-cards.tsx:100-156`（`AgentMessageCards`）仍全量渲染；`src/shared/styles/message-stream.css:169-174` 已移除 `content-visibility: auto`；`src/shared/styles/session-shell.css:81-82, 501-502` 隐藏保活会话使用 `display: none`。
   - 切回可见时在 `useLayoutEffect` 中同步读写几何属性强制回流的 4 处位置：`src/features/agents/message-stream/message-stream-return-scroll.ts:173-367`、`src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx:170-322`、`src/features/terminals/terminal-surface-return-scroll.ts:242-470`，以及**新增**的 `src/features/agents/workflow-run/team-collab/use-team-collab-return-scroll.ts:132-318`（`useTeamCollabReturnScroll`）。这直接叠加推高了 `WebKit.WebContent` 的 `1,209 MB` footprint 与长会话切卡卡顿。

### 3.2 P1 级瓶颈（显著拖慢冷开、并发响应与内存稳定性）

1. **【后端・新发现】子进程派生早返回 / 错误路径遗漏 `kill()` + `wait()`**
   - `src-tauri/src/agent/command_lookup_process.rs:69`（`output_with_timeout`）：`try_wait()` 返回 `Err` 时直接早返回，未执行 `kill()` + `wait()`（同文件 PTY 版本已正确回收）；
   - 6 个 transport 的 `spawn_with_env` 在 `stdin/stdout/stderr.take()` 失败早返回时直接 drop `child`；
   - `src-tauri/src/agent/pty_session_manager.rs:607-657`（`PtySessionManager`）：`spawn_command` 成功后在构造 `PendingPtySession` 前若任意 `?` 早返回会直接丢弃 `child`。
   - 上述早返回路径均与 PID `80401`（无会话退出记录的瞬态僵尸）高度吻合。另注：`CodexTransport` 与 `LanguageHost` 若遇孙进程继续持有 `stdout` 管道，reader 永不 EOF 仍可能滞留 `<defunct>`。
2. **【后端・遗留+新增】连接池绕过、每请求全量迁移检查与锁争抢**
   - 生产源码仍有 **11 处** 直接 `DatabaseConfig::new(...).open()` 绕过连接池（含高频 TUI hook 入口 `src-tauri/src/features/agent_session/tui_hook_dispatch.rs:85`、`src-tauri/src/features/issue/session_runtime_cleanup.rs:85, 337`、`src-tauri/src/features/issue/stage_transition_sessions.rs:351, 378`、`src-tauri/src/features/agent_session/tui_provider_session_capture.rs:250`、`src-tauri/src/features/issue/completion_comment.rs:56`、`src-tauri/src/features/issue/delivery_sync.rs:151`、`src-tauri/src/features/app_update/service.rs:267`、`src-tauri/src/features/agent_session/active_time_heartbeat.rs:82` 与冷初始化 `src-tauri/src/local_data_service.rs:45`）；
   - `src-tauri/src/features/issue/outbox_worker.rs:113, 236-237` 主循环每 10s 仍调 `open_or_migrate_with`；
   - **新增热点**：`src-tauri/src/features/workflow/eval_commands.rs:51-58` 每次调用 6 个 RunEval/Retro 命令都冷开连接跑完整 `MigrationRunner::default().run()`；
   - `src-tauri/src/agent/broadcaster_persistence.rs:62-70` 绕过连接池自建单连接，并以全局 `Mutex` 串行化全部并发会话落库；
   - `src-tauri/src/local_data_service.rs:72-80`（`initialize_shared_local_data`）无无锁快路径，每条命令进 `spawn_blocking` 前必争抢全局 `Mutex` 并调用 `exists()`；`src-tauri/src/db/connection_pool.rs:13-14, 81, 140, 219-245` 上限 `MAX_IDLE_PER_BUCKET = 6`，热命中仍执行 `fs::canonicalize` + `fs::metadata`，释放再 `metadata`（与 `sample` 中 `__getattrlist` `858` 样本呼应）。
3. **【后端・`93ce64ec` 残余】Antigravity 外部 SQLite 缓存失效放大与 `transcript.jsonl` 全量重扫**
   - `src-tauri/src/agent/antigravity_streaming/summaries_db_cache.rs:235`（`SummariesDbCache`）：共享全局 `-wal` 的**任意无关写入**都会清空全部会话缓存并重跑无索引递归 CTE（高负载下顶层根单次 `210–296ms`），同时 `src-tauri/src/agent/antigravity_streaming/subagent_watcher.rs:335-340, 389` 把缓存刷新误视为变更，重置退避回 `500ms`；
   - `src-tauri/src/agent/antigravity_streaming/subagent_discovery.rs:265-305`（`parse_transcript_subagent_roles`）：新候选子代理每轮从字节 0 全量读盘并逐行 `serde_json::from_str`，无字节预筛和偏移缓存；
   - `src-tauri/src/features/agent_session/tui_antigravity_question.rs:84-90`：末尾 64KB 无 `\n` 时退化为整文件读取；`src-tauri/src/agent/antigravity_streaming/transcript_usage.rs:180-200`（`AntigravityTreeUsageTracker`）：不淘汰已结束子会话的 `stat`。
4. **【后端・遗留未修】`read_agent_timeline` 多遍扫盘、无 `seek` 与双重 `Value::clone()`**
   - `src-tauri/src/features/agent_session/timeline_orphan_subagents.rs:22-80`（`close_running_subagents_in_log`）：缺 `b"\"type\":\"subagent_roster\""` 字节预筛，逐行全量 JSON 解析；
   - `src-tauri/src/features/agent_session/timeline_replay.rs:25-78`（`read_structured_timeline_log`）：`since_log_offset` 未直接 `seek`，先扫窗口再 `retain`；且 `:64-66` 从字节 0 扫至 `window_start` 查找花名册；
   - `src-tauri/src/features/agent_session/timeline.rs:284-291`：每行仍做 `Value::clone()` 双重反序列化；`:321-341`（`latest_effort_from_session_log` / `latest_model_from_session_log`）被 `src-tauri/src/features/agent_session/lifecycle/observe.rs:86-87, 100-101` 连续调用引发双读。
5. **【后端・遗留未修】跨项目串行循环 N+1、只读路径写库与同步 `is_dir()`**
   - `src-tauri/src/features/agent_session/cross_project_list.rs:85-95, 183-205, 333-348`：只读列表路径内执行清理（含 `fs::canonicalize`），按项目串行 `reconcile_unrecoverable_running_sessions` 写库 + 查询 + 逐行 attention 纠偏（与运行日志 `database is locked` 与 `sample` 的 `balance`/`walChecksumBytes` 呼应）；
   - `src-tauri/src/features/agent_session/issue_sessions.rs:41-61`（`project_agent_session_list_item`）：逐行缺 `latest_output` 时读盘/stat，已完成会话逐行最多 2 次 `is_dir()`（`src-tauri/src/features/agent_session/original_session.rs:68, 77`）；
   - `src-tauri/src/features/issue/cross_project_board.rs:79-91`（`load_issue_board_for_scope_in_data_dir`）：跨项目看板按项目循环写库 reconcile 再加载。（另确认 `github_issue_mirror/board.rs`、`workflow_run_repository.rs`、`retro_aggregator.rs` 的列表查询已批量化无 N+1。）
6. **【后端・遗留未修】全局广播扇出、裸线程 `sleep` 与 `AcpTextAccumulator` $O(L^2)$ 克隆**
   - `src-tauri/src/agent/agent_event_broadcaster.rs:344-354` 仍全局 `app_handle.emit(...)`；`:480-496` 每次 `TurnCompleted` 仍裸起 OS 线程 `sleep(4s)` 并再起线程回调；
   - `src-tauri/src/agent/acp_text_accumulator.rs:64, 134`（`AcpTextAccumulator`）每次 flush 仍全量 `entry.buf.clone()` 发射完整正文快照（$O(L^2 / \Delta t)$）。
7. **【前端・新功能退化】`ForgeMarkdown` 零 `memo` 且插件数组每次重建**
   - `src/shared/markdown/forge-markdown.tsx:45-73`（`ForgeMarkdown`）被 Issue 描述、动态时间线、CR 概览与讨论引用；未包裹 `memo`，且每次 render 新建 `remarkPlugins`、`rehypePlugins`（含 `rehypeRaw` + `rehypeSanitize`）与 `mergedComponents`，导致父组件任意状态变化都重跑完整 Markdown/HTML 净化管线。
8. **【前端・新功能退化】`useAppWindowFocus()` 无条件挂载 7 份独立 `focus`/`blur` 监听**
   - `src/shared/window/use-app-window-focus.ts:9-13`（`useAppWindowFocus`）无论原生窗口焦点是否可用均调用 `useDocumentFocus()`（`src/shared/window/use-document-focus.ts:13-33`），不同于共享 store 的 `useWindowFocusState`，导致 7 个调用点（含每个保活 JSON 会话 2 份）各自注册 DOM 监听并触发独立 `setState`。
9. **【前端・遗留未修】保活池容量错配、$O(N^2)$ `HYDRATE`、首次 IPC 风暴与后台常驻 `iframe`**
   - 保活池软上限 `5` / 硬上限 `8`（`src/features/agents/single-window/use-single-window-session-actions.tsx:28-29`）与 `message-stream-cache` 上限 `5`（`src/features/agents/message-stream/message-stream-cache.ts:17`）仍错配；
   - `src/features/agents/message-stream/message-stream-reducer.ts:146-198` 的 `HYDRATE` 仍为 $O(N^2)$，`EVENT_BATCH` 批内仍为 $O(B \cdot N)$；`src/features/agents/message-stream/message-stream-fold.ts:28-55`（`foldColdCollapsibleEntries`）全量遍历；
   - 重复 IPC：`src/features/agents/composer/use-agent-models.ts:102-119`（无缓存，且与 `src/features/agents/session-pane/use-agent-tui-session-resume.ts:126-143` 重复拉取）、`src/features/agents/composer/use-agent-slash-commands.ts:75-130`（无缓存）、`src/features/agents/message-stream/use-workspace-file-existence.ts:180-200`（已有 2000 LRU 与去重，但仍逐路径并发无批量命令）、`src/features/agents/session-side-panel/session-issue-panel.tsx:78-112`（拉全项目 Issue 再 `.find()`）、`src/features/agents/session-side-panel/session-skill-receipts-section.tsx:41-60`（无缓存）；
   - `src/features/agents/message-stream/agent-markdown.tsx:381-445`（非流式首帧同步解析）与 `src/features/agents/message-stream/message-code-block.tsx:136-139`（非流式首帧同步 `hljs.highlight`）；
   - `src/features/agents/message-stream/html-prototype-card.tsx:118-392`（`HtmlPrototypeCard`）未接入后台卸载，隐藏保活时 `iframe`、`srcDoc` 与 `message` 监听持续驻留；`src/features/terminals/terminal-xterm-options.ts:34`（`createTerminalXtermOptions`）仍为 `scrollback: 10_000`；
   - `src/features/studio/studio-activity.tsx:15-20`（`StudioActivity`）虽已顶层懒加载，但内部静态聚合 5 个面板与 `react-markdown`；`src/features/agents/workflow-run/team-collab/team-collab-run-eval-card.tsx:96-148`（`TeamCollabRunEvalCard`）未 `memo` 且未缓存聚合统计；`src/features/agents/workflow-run/team-collab/use-team-collab-events.ts:116-124` 每次 `MERGE_EVENTS` 全量 `Set + sort`。

### 3.3 P2 级长效治理项

1. **Git 子进程串行 fork**：
   - `src-tauri/src/features/agent_session/workspace.rs:361, 369, 396` 每次串行 fork `4–5` 个 `git`（含 `src-tauri/src/git/branch_sync.rs:27-62` 无 upstream 时 3 次）；
   - `src-tauri/src/features/agent_session/workspace_commit_history.rs:80-138, 217-365` 每次串行 fork `3–7+` 个 `git`；
   - `src-tauri/src/git/worktree.rs:145-157`（`is_additional_worktree`）分 2 次调用 `git rev-parse --git-dir` 与 `--git-common-dir`，可合并为单次调用。
2. **SQLite 真实缺失索引（核对至迁移 `0087`）**：
   - `issue_actions`：缺 `json_extract(payload_json, '$.commentId')` 表达式索引或外键列（`src-tauri/src/db/event_repository.rs:109`）；
   - `agent_sessions`：缺 `provider_session_id` 索引（`src-tauri/src/db/agent_session_tui_hook.rs:145`），以及缺 `WHERE del = 0 AND status = 'running'` 部分索引（当前 `del=1` 死行占 `73.40%`）；
   - `workflow_runs`：缺 `(project_id, updated_at DESC, id DESC)` 与 `(project_id, workflow_definition_id)` 复合索引；
   - `retro_reports`：缺含 `workflow_definition_id` / `run_id` 的复合索引；
   - `workflow_run_nodes` / `workflow_run_events`：缺 `(session_id, updated_at DESC, id DESC)` 与 `seq` 单独索引。
   - 注：经核验 `issue_pull_requests` 已由 `src-tauri/migrations/0057_project_completion_closeout.sql:6-10` 声明 `issue_id INTEGER PRIMARY KEY`，不存在主键索引缺失。
3. **日志与备份治理**：`session-logs`（`1.0G`）仍无单文件上限、全局容量上限与归档 gzip 压缩，`src-tauri/src/agent/session_log_coalesce.rs:144` 仍整份 `envelope.clone()`，`src-tauri/src/agent/session_log_handle.rs:88-115` 每次落盘做 1 次 `fs::metadata`；`redwhisk.sqlite3.bak-*` 累积 `12` 个（`70.09 MiB`）无自动清理。
4. **前端无界模块缓存清单**：`src/shared/agent-skills/use-agent-skills.ts:65-67`、`src/shared/workspace/use-workspace-commit-avatars.ts:19`、`src/shared/workspace/file-tree-scroll-offset.ts:5`、`src/features/issues/issues-activity-cache.ts:22-26`、`src/features/agents/session-pane/archive-review-scroll-state.ts:15-16`、`src/features/agents/composer/use-agent-composer.ts:111-112`、`src/features/agents/session-create/standalone-session-preferences.ts:42`、`src/features/code/code-language-markers.ts:8`、`src/features/terminals/project-terminal-shortcut-command-cache.ts:15-17`；另 `src/shared/workspace/lru-map.ts:24`（`evictLruEntries`）每次淘汰全量拷贝 entries；`src/features/agents/session-notifications/use-agent-session-notifications.ts:183-191` 的去重集合只增不减且每条流式事件均执行 `console.info`。
5. **前端微开销**：`src/shared/tauri-event/shared-tauri-event-bus.ts:39-43, 129-141` 每次派发 `Array.from(handlers)`；`src/shared/i18n/i18n-provider.tsx:241-271`（`useI18n`）在无 Provider 兜底时重建 Proxy，且主题/字号变更会广播重渲染全部 `useI18n()` 消费者；`src/features/agents/message-stream/highlighted-diff-block.tsx:287-327`（`HighlightedDiffBlock`）逐字符位置匹配未缓存的动态 `RegExp` 数组；`src/shared/use-monaco-editor-ready.ts:7-32`（`useMonacoEditorReady`）缺少模块级 `configured` 短路初值。
6. **其余非 `spawn_blocking` 命令核查**：`src-tauri/src/features/settings/agent_skill_commands.rs:28`（`list_agent_skills`）为纯内存 SWR 索引查询并异步调度后台刷新，无阻塞；`src-tauri/src/commands/core_commands.rs:153, 173` 与 `src-tauri/src/features/agent_session/session_monitor_commands.rs:153` 不查 SQLite；`src-tauri/src/features/workflow/commands.rs:22` 为静态列表。

### 3.4 前端定时器、轮询与首屏 Bundle 审计摘要

| 位置 | 周期 / 触发 | 门控 | 是否随项目/会话放大 |
| --- | --- | --- | --- |
| `src/features/agents/session-workspace/use-session-workspace-cache.ts:1097, 1103, 1109` | 变更 2s（抽屉）/ 5s（徽标）、提交历史 5s、文件树 5s | 可见 + 聚焦 + 有效会话 | 文件树随展开目录数 |
| `src/features/agents/message-stream/subagent-activity-card.tsx:94` | 1s | 运行中 subagent + 可见 + 聚焦 | **随当前消息流运行中卡片数** |
| `src/features/agents/session-side-panel/session-subagent-panel.tsx:101` / `src/features/agents/session-workspace/session-subagent-tab-view.tsx:56` | 1s | 运行中 subagent + 可见 + 聚焦 | 否（1 路 / 当前 Tab） |
| `src/features/agents/session-notifications/use-agent-session-monitor.ts:226` | 10s | 悬浮监看展开 + 可见 + 聚焦 | 否（但后端按 44 项目扫） |
| `src/features/terminals/terminal-surface.tsx:393` / `src/features/terminals/project-terminal-status-bar.tsx:183` | 2s | 仅可见终端 + 聚焦 | 否 |
| `src/features/changes/use-changes-auto-refresh.ts:80, 249, 295` | running 5s / 变更 4s–8s / fetch 60s | 聚焦 + 可见 | 否（单窗口 1 路） |
| `src/features/code/use-code-workspace-file-tree.ts:423, 434` / `src/shared/workspace/use-code-workspace-roots.ts:137` | 10s / 15s / 15s | 聚焦 + 可见 | 否 |
| `src/features/issues/use-change-request-detail.ts:57` | 30s | PR 详情页 + 聚焦 + 可见 | 否 |

- **全局事件总线**：唯一底层 `listen()` 位于 `src/shared/tauri-event/shared-tauri-event-bus.ts:36`；`use-execution-attention.ts:228` 与 `use-agent-session-notifications.ts:159` 仍直接接收全量 `AGENT_SESSION_STREAM_EVENT` 广播（未拆分轻量控制事件通道）。
- **首屏 Bundle 预算实测（`pnpm exec vitest run src/app/main-entry-budget.test.ts`）**：`8` 个 AST / 静态闭包隔离测试全部通过（无重依赖泄漏进入口或监控浮窗）；但 `vite.build({ write: false })` 子进程受宿主机高负载（`Load Avg > 120`）影响超过 `210s` 超时，未能取得 `HEAD = 70bc0806` 的实时 entry/monitor chunk 字节数（预算上限为入口 `450 KiB`、监控浮窗 `30 KiB`），建议低负载时复跑确认。

---

## 四、下一阶段优先级优化路线图（按 ROI 排序）

| 批次 | 优先级 / 风险 | 核心改动项 | 关键涉及路径 | 预期量化收益与验收指标 |
| --- | --- | --- | --- | --- |
| **A（止血）** | **P0・高 ROI / 低风险** | 1) 修复 5 个 transport 的 `Arc::strong_count` 引用环（统一改为独立 `owner: Arc<()>` + 关 `stdin` + 杀进程组），修复 `cancel_turn` 丢弃句柄与 `register` 覆盖泄漏；<br>2) 修复 `output_with_timeout` / `spawn_pending` / `spawn_with_env` 早返回漏 `kill()+wait()`；<br>3) 移除 `buildAgentsSessionPaneProps` 对 `resolveMemberTabsForPane` 的二次调用；<br>4) 修复 `IssueCardLabelRow` 测宽 Layout Thrashing（离屏复用测量 / 预估字符宽或批量读写分离）；<br>5) `ForgeMarkdown` 加 `memo` 与模块级插件常量；<br>6) 将 `write_agent_session_terminal` 与 2 个终端订阅命令移入 `spawn_blocking`（并打包发布含 `876eb5dc` 的新二进制） | `src-tauri/src/agent/{antigravity,claude,deepseek,grok,opencode}_streaming/transport.rs`、`src-tauri/src/agent/session_registry.rs`、`src-tauri/src/features/agent_session/cancel_turn.rs`、`src-tauri/src/agent/command_lookup_process.rs`、`src-tauri/src/agent/pty_session_manager.rs`、`src-tauri/src/features/agent_session/tui_terminal_commands.rs`、`src-tauri/src/features/project_terminal/commands.rs`、`src/features/agents/single-window/single-window-sessions-pane-props.ts`、`src/features/issues/issue-card-label-row.tsx`、`src/shared/markdown/forge-markdown.tsx` | 消除 ACP/Streaming 永久常驻与 `<defunct>` 僵尸；恢复 Subagent 上下文与 WeakMap 命中；消除看板重排风暴与 `ForgeMarkdown` 重复净化 |
| **B（去锁与降 I/O）** | **P1・中低风险** | 1) `eval_commands.rs`、`outbox_worker.rs` 主循环及 `tui_hook_dispatch.rs` 等 11 处切至 `open_initialized`，`initialize_shared_local_data` 加无锁快路径，缓存 `canonicalize` 后 `data_dir`；<br>2) `SummariesDbCache` 退避与失效条件收紧（仅目标根子孙变更时重置退避），`parse_transcript_subagent_roles` 加字节预筛与偏移缓存；<br>3) `read_agent_timeline` 实现 `since_log_offset` 直接 `seek`、字节预筛、消除 `Value::clone()` 与 effort/model 双读；<br>4) `workspace.rs` / `branch_sync.rs` / `worktree.rs` 合并 `git` 调用（`status --porcelain=v2 --branch`、`rev-parse --git-dir --git-common-dir`） | `src-tauri/src/local_data_service.rs`、`src-tauri/src/db/connection_pool.rs`、`src-tauri/src/features/workflow/eval_commands.rs`、`src-tauri/src/features/issue/outbox_worker.rs`、`src-tauri/src/agent/antigravity_streaming/summaries_db_cache.rs`、`src-tauri/src/agent/antigravity_streaming/subagent_discovery.rs`、`src-tauri/src/features/agent_session/timeline_replay.rs`、`src-tauri/src/features/agent_session/timeline.rs`、`src-tauri/src/features/agent_session/workspace.rs`、`src-tauri/src/git/branch_sync.rs`、`src-tauri/src/git/worktree.rs` | 消除 `database is locked` 报错；`__getattrlist` 与 `libsqlite3` 热点显著下降；大 `.jsonl` 增量/冷开大幅提速；单次变更刷新 `git` fork 降至 `1–2` 个 |
| **C（切卡与内存根治）** | **P1・中高复杂度** | 1) 切卡上游收敛：`useDocumentFocus` 改为共享 `useSyncExternalStore`、`SingleWindowWorkbenchApp` 移除顶层无谓订阅、`refreshSessions` 与 `useWorkflowRunsWorkbench` 接入结构共享、`projectWorkflowRuns` 精细化稳定引用、为 `SingleWindowSessionsPane` / `AgentsSessionPane` / `ExecutionRightDock` 补 `memo`；<br>2) `AgentMessageCards` 虚拟滚动或反向分页窗口，并把 4 处 `useLayoutEffect` 几何读写收口单帧；<br>3) 保活池上限（`8`）与 `message-stream-cache`（`5`）对齐，接入 `HtmlPrototypeCard` 后台卸载 iframe；<br>4) `HYDRATE` $O(N)$ 化、批量 `stat_project_worktree_file`、Composer 模型与 slash 命令缓存 | `src/shared/window/use-document-focus.ts`、`src/app/single-window/single-window-workbench-app.tsx`、`src/features/agents/workflow-run/workflow-run-projection.ts`、`src/features/agents/message-stream/agent-message-cards.tsx`、`src/features/agents/message-stream/message-stream-return-scroll.ts`、`src/features/agents/message-stream/message-stream-cache.ts`、`src/features/agents/message-stream/message-stream-reducer.ts`、`src/features/agents/message-stream/html-prototype-card.tsx` | `WebKit.WebContent` footprint 由 `1.21 GB` 明显回落；消除长会话切卡同步回流与首次 IPC 风暴 |
| **D（长效治理）** | **P2・低紧急度** | 1) `AgentSessionRegistry` 增加空闲 TTL / 槽位上限休眠与透明 `resume`；<br>2) `session-logs` 归档 gzip 压缩、单文件/全局容量预算、`redwhisk.sqlite3.bak-*` 保留数量上限；<br>3) 跨项目会话列表与看板去项目循环写库 reconcile，将清理移出只读路径并补齐 `issue_actions` / `provider_session_id` / `running` 部分索引 / `workflow_runs` 等索引；<br>4) 事件流改 `emit_to` 定向投递与 delta 增量协议、`TurnCompleted` 定时轮化、`HighlightedDiffBlock` 预编译正则、为 9 个无界模块缓存补 LRU 上限 | `src-tauri/src/agent/agent_event_broadcaster.rs`、`src-tauri/src/agent/acp_text_accumulator.rs`、`src-tauri/src/features/agent_session/cross_project_list.rs`、`src-tauri/src/features/issue/cross_project_board.rs`、`src-tauri/src/features/agent_session/session_log_archive.rs`、`src-tauri/migrations/`、`src/features/agents/message-stream/highlighted-diff-block.tsx` | 回收 `GB` 级空闲 `agy` RSS 与数百 MB 归档日志；降低长期运行的线程、WAL 体积与死行维护成本 |
