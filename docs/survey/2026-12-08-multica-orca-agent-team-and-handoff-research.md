# Multica、Orca 与多 Agent 协作、工作流交接及双向对接深度调研

> 调研日期：2026-12-08
> 一手源码来源：
> - **Multica**：`/Users/yujianjia/workspace/open/coding/multica`（文中简记为 `multica/...`）
> - **Orca**：`/Users/yujianjia/workspace/open/coding/orca`（`v1.4.214`，文中简记为 `orca/...`）
> - **本地 Skills 工作流**：`/Users/yujianjia/workspace/kafka/skills`（文中简记为 `skills/...`）与 `/Users/yujianjia/workspace/open/coding/mattpocock-skills-zh-CN`（文中简记为 `mattpocock-skills/...`）
> - **其余本地对照仓**（`/Users/yujianjia/workspace/open/coding/` 下）：`routa/...`、`agent-kanban/...`、`t3code/...`、`paseo/...`、`open-vibe-island/...`、`thinkrail/...`、`kanban/...`、`openflow/...` 等 20 仓
> - **RedWhisk 本仓**：当前工作区源码（以相对路径 Markdown 链接指向真实文件）
> - **外部一手官方参考**：Claude Code 官方文档（[code.claude.com](https://code.claude.com)）、Linear Agents 开发者文档（[linear.app/developers/agents](https://linear.app/developers/agents)）、[OpenAI Symphony](https://github.com/openai/symphony)、[Paperclip](https://github.com/paperclipai/paperclip)、[Vibe Kanban](https://github.com/BloopAI/vibe-kanban)、[Roo Code](https://github.com/RooCodeInc/Roo-Code)、[Conductor](https://conductor.build)、[Happy Coder](https://happy.engineering)
>
> 与既有调研的分工衔接：不重复展开 [2026-12-04 执行期更新 Issue 与评论调研](./2026-12-04-agent-issue-update-and-comment-workflow-research.md)（薄 CLI + Unix Socket IPC 写透底座）、[2026-12-05 T3 Code 核心能力调研](./2026-12-05-t3code-capabilities-and-single-window-redesign-research.md)（`AppThread` 1:N `ProviderThread` 切换与 `replay/` 空间治理）与 [2026-12-07 T3 Code 命令语法与 Skill 加载调研](./2026-12-07-t3code-composer-command-syntax-and-skill-loading-research.md)（`$`/`/` 分离与 Skill 索引改造）的源码细节，本文在其基线上聚焦**多 Agent Team（含父子 Issue）、多人协作、产品体验、手机端同步、Matt Pocock 同 Worktree 多 Session 原生交接、以及云端 Multica 双向对接**。

---

## 结论摘要

1. **多 Agent Team 与父子 Issue 编排：Multica 与 Orca 走了两条高度互补的路线，均可为 RedWhisk 吸收**：
   - **Multica** 构建了以 **Issue + Comment + TaskQueue** 为持久化总线的异步团队编排体系：用 `parent_issue_id` + 整型 `stage` 自动派生同阶段并行、跨阶段阻塞（`via: stage`），靠 `issue_child_event` + `child_done` 自动唤醒父 Issue Assignee 验收，并用 **Squad**（`leader` 星形调度 vs `direct` 网状接力 + 3 轮/日 20 次硬熔断 + 失败回退 Leader）与 `TaskSupplement` 运行中 Steer 管住多模型团队（支持 31 种 CLI）。
   - **Orca** 走的是本地优先的**确定性 DAG 编排引擎（`orchestration`）+ 持久自主 `Bots`**：将 `runs`、`tasks(parent_id, deps)`、`worker_dispatches`（10 态）、`decision_gates`、`mutation_receipts` 幂等回执与跨机 `federated_dispatches` 落入 SQLite，严禁主 Agent 轮询，通过 Chat 整封注入或 Terminal 空闲边沿指针自动唤醒主 Agent 验收；另有 `routa`（`ROUTA`/`CRAFTER`/`GATE` 跨模型写验分离）与 `t3code`（子提问反唤醒父线程）提供了现成的验收与交互闭环细节。
2. **任务处理与多人协作：不建议 RedWhisk 自建重型云端协同，而应补足内部轻量协作能力并与云端 Multica 分工**：
   - Multica 的强项是团队控制面（7 类 `status_category`、人机混合 Assignee 与 `originator_user_id` 权限归因、Yjs + `node-diff3` 人机防覆写实时协同、线程化评论/折叠/`Idempotency-Key`、飞书/企微/钉钉/Slack 渠道接入）；Orca 的强项是本地执行容器（4 任务源 + 5 PR 宿主、Multi-Repo `TaskFolder`、`Worktree Checkpoints` 侧栏状态快照、E2EE `Bot Team Share`）。RedWhisk 作为 Tauri 本地工作台，**不应重造多人 SaaS 服务端**，团队级多人协作与审批应通过对接内部云端 Multica 承接。
3. **产品体验：8 项高 ROI 桌面细节可直搬，弥补当前可观测性与审阅短板**：
   - **Multica** 的 **Context Receipt（上下文交付回执）**（直接核验每次启动到底注入了多少 Skill/指令字节、是否送达）、块级语法高亮 Diff、子树耗时/费用汇总极具实用价值；**Orca** 的 **Annotate AI Diff（多行批注一次性打包回传）**、追问队列失败自动暂停、三层版本自对齐 Skill 机制、`orca.yaml` / `.worktreeinclude`（APFS clone + 2GiB/50k 上限）、以及 `thinkrail` 的**压缩后 Skill Carryover 自动回注**可直接解决长任务痛点。
4. **手机端同步展示：Orca 是绝对工程标杆，Multica 可直接充当过渡宿主**：
   - **Multica** 已有原生 iOS/iPad App（`apps/mobile/`）通过 `/ws` 实时查看 `task:message` 执行流，但无 Android、无原生 Push（离线触达主要靠飞书/企微等 IM Channels）。
   - **Orca** 给出了最适合本地桌面端抄作业的**黄金架构**：桌面/Rust 端为唯一事实源，云端用 **Cloudflare Workers + Durable Objects（休眠 `HostRelay` DO 自动应答心跳 + 池化 `SpliceRelay` DO + 0-RTT Header 建连）** 做纯盲中继，传输走 **E2EE v2（X25519 + HKDF-SHA256 + 方向隔离双密钥 + AES-256-GCM 单调计数防重放）**，配合**桌面下发带哈希校验的 `MobileWebShell` Web Bundle** 彻底消除移动端发版错配，并把系统通知弹窗唯一交给独立 APNs/FCM 网关防双弹窗与幽灵角标。
5. **Matt Pocock 上下文管理 × `skills` 仓库原生改造：打破 5 处硬编码，实现“单 Worktree 多 Session 无缝交接”**：
   - `skills/`（`matt-dev-workflow` 等）目前最痛的是到达 ~120k Smart Zone 或进 `/prototype` 时需手工 `/handoff`、手工重开会话贴路径，以及 `.scratch/` 子票与业务 Issue 割裂、强绑 `git origin`。
   - 当前 RedWhisk 全链路把 Issue 与 Session 锁死为 1:1（`0026` 唯一索引、`issue_repository.rs` 9 个标量子查询、`onlyBacklogCanStart`、`IssueWorktreeOccupied` 禁复用、独立会话缺 `existing_workspace_path`）。松绑为 **Issue 1:N Session + Worktree 引用计数复用** 后，可把 `Handoff 交接`、`Prototype 绕行` 与 `Return Handoff 带回结论` 升级为工作台一等动作，结合 `2026-12-07` Skill 注入底座与 `2026-12-04` 薄 CLI 写透通道，让不同阶段/不同模型在同一 Worktree 下无缝接力。
6. **RedWhisk 与内部云端 Multica 双向对接：无需改 Multica 服务端源码，分“A → A+B 双模”落地**：
   - Multica 用单把 `mul_` PAT 即可同时覆盖用户 REST API、`/ws` 实时推送、`/api/search-index/changes`（基于 `pg_snapshot` 的精确增删改游标）和全部 `/api/daemon/*` 协议；且 `DaemonRegister` 对非 `qoder_cloud` 的 `runtime.type` 无硬编码封锁。
   - **Phase 1 落地方案 A（Forge/Issue 适配器）**：在 RedWhisk 解耦“Git 代码宿主（GitHub/GitLab）”与“项目 Issue Source（新增 `multica`）”，1–2 周内打通云端拉单、本地 Worktree 跑 Agent、带 `expected_revision` 和 `Idempotency-Key` 回写状态/评论/PR。
   - **Phase 2 叠加方案 B（Local Daemon Bridge）**：Rust 后端可选将本机注册为 Multica Runtime（按底层真实引擎上报 `claude`/`codex`/`opencode` + `device_name: "RedWhisk (...)"`），以 150ms 批刷实时上报执行流、响应云端/手机端远程 Steer 插话，既保留 RedWhisk 桌面深度交互，又直接接入 Multica 的 Squad 编排、飞书通知与 iOS 手机实时盯盘。

---

## 一、Multica 与 Orca 架构全景及与 RedWhisk 定位对比

| 维度 | Multica (`multica/...`) | Orca (`orca/...`) | RedWhisk (本仓) |
| --- | --- | --- | --- |
| **核心定位** | **团队协同 AI Agent 控制面**（Cloud-first，Web + Electron + iOS） | **本地优先多 Agent IDE 工作台**（Local-first，Electron/Web + `orcad` + iOS/Android + Blind Relay） | **本地 SQLite 为事实源的桌面 Issue & Agent 工作台**（Tauri 2 单仓库桌面端） |
| **端与运行架构** | Go API Server (`chi/v5` + `gorilla/websocket`) + Node `@multica/collab` (`Hocuspocus` + `Yjs`) + Next.js Web + Electron Desktop + Expo iOS + Go CLI/Daemon | Electron 45 (35+ 隔离 Worker) + 无头 `orcad` (Node/Bun) + 20 个 Rust/Swift/C++ 原生模块 (`orca-terminal-host` / `orca-sidecar`) + Expo/MobileWebShell + CF Workers/DO 云中继 | React 19 + Vite + Tailwind 4 + Rust Tauri 2 后端 + `portable-pty` + `~/.redwhisk/tui-hook.sock` |
| **唯一事实源** | PostgreSQL 17（`pgvector` / `pg_trgm` / 120+ 表，禁用 DB 外键全靠应用层事务控制，`multica/AGENTS.md:77-94`） | 宿主机本地多库 SQLite（Profile State 带单调 `revision` 写栅栏、`orchestration`、`bots`、`journal` 等，`orca/src/main/sqlite/sync-database.ts:36-114`） | 本地 SQLite（`~/.redwhisk/redwhisk.sqlite3`，70+ 顺序迁移，见 [data-model.md](../domain/data-model.md)） |
| **任务 / 执行核心单元** | `Issue`（支持 `parent_issue_id` / `stage`）→ `AgentTaskQueue` → 本地/远端 `AgentRuntime` | `WorktreeMeta`（Git Worktree / Plain Folder / Multi-Repo `TaskFolder`）挂载多 Tab/分屏，编排引擎另建 `runs` / `tasks` | `Issue` 1:1 `AgentSession`（或独立 `AgentSession`），关联 `Worktree` / `CurrentBranch` |
| **Agent 驱动数与形式** | 31 种 CLI Runtime（`claude`, `codex`, `cursor-agent`, `opencode`, `copilot`, `kimi`, `qwen`, `pi`, `hermes`, `agy`, `dsh` 等，`multica/README.md:210-235`），结构化消息流为主 | 20+ 种 Agent 统一接入 **Structured Chat UI（ACP + 原生 SDK）↔ Raw Terminal 双向切换**（`orca/src/main/acp/session/acp-structured-agent-definitions.ts:21-62`） | 6 种 Provider（`codex`, `claude`, `opencode`, `grok`, `deepseek`, `antigravity`），`json` / `tui` 双模启动后锁定，见 [agent-provider-protocol.md](../architecture-design/agent-provider-protocol.md) |
| **实时与远程能力** | 服务端 WS `/ws` + Daemon 控制 WS `/api/daemon/ws` + Hocuspocus 协同 + 飞书/企微/钉钉/Slack 等 IM Channel | 本机/LAN + **Cloudflare DO 盲中继** + **E2EE v2** + **Push 网关** + Connector Cloud + 跨机联邦编排 `federated_dispatches` | 纯本地桌面（Tauri Command / Event）；通过 `gh`/`glab` CLI 轮询镜像 GitHub/GitLab Issue 与 PR/MR |

> **底层工程亮点速记（Orca Rust 原生层可参考）**：
> Orca 用 Rust 写了两个非常克制的底层模块：一是 `orca/native/orca-terminal-host/`（仅管 OS PTY 与进程树，不做 VT 仿真；使用 `pty-bridge-v1` 二进制帧和 `CMD_FENCED_WRITE` 前台 pgid 写栅栏防误写；支持 4 MiB 缓冲热交接，升级不断终端）；二是 `orca/native/orca-sidecar/`（macOS FSEvents + `SeenCreatedCache` 去重、支持仅监听 `.git` 白名单的 `shallow` 模式、50ms 防抖与 `canary.rs` 健康金丝雀）。其中 **基于前台 pgid 的写栅栏** 与 **仅监听 `.git` 白名单的 shallow 文件监听**，非常适合优化 RedWhisk 的 `portable-pty` 与工作区变更刷新。

---

## 二、重点方向一：多 Agent（Agent Team）与父子 Issue 协作机制深度对比

围绕用户核心场景——**“主 Agent 先交互分析、拆分任务挂载到主 Issue 下、串行/并行交给不同模型子 Agent 执行、经事件传递由主 Agent 验收后再推进下一阶段”**——逐一拆解 Multica、Orca 及业界/本地对照仓的一手实现。

### 2.1 Multica：Issue/TaskQueue 持久化总线 + Stage 屏障 + Squad 团队

Multica 把多 Agent 协作彻底**数据模型化与异步事件化**，不依赖单个长活会话内存维持编排状态：

1. **父子 Issue 挂载与 `stage` 阶段屏障（极简但极强）**：
   - `Issue` 表（`multica/server/pkg/db/generated/models.go:1192,1206`）原生包含 `parent_issue_id` 与整型 `stage`。Agent 通过内置 CLI 直接拆单挂载：`multica issue create --parent <id> --stage <N> --status todo|backlog --assignee <agent>`（`multica/server/internal/service/builtin_skills/multica-platform/references/sub-issues.md:46-102`）。
   - **同 Stage 自动并行，跨 Stage 自动虚拟阻塞**：同一父 Issue 下相同 `stage` 的子 Issue 无依赖互相并行；后一 `stage` 自动派生 `via: stage` 虚拟阻塞关系，等待前序 Stage 全部进入终态（`done` / `cancelled`）。
   - **自动推进 vs 门控验收两档开关**：如果下一 Stage 的子 Issue 建为 `todo`，前序一完成即自动解除阻塞入队运行；如果建为 `backlog`，前序完成时先停泊，等待父 Agent/人类验收后再把状态推到 `todo` 启动（`sub-issues.md:61-93`）。
   - **跨树显式依赖（`--blocked-by`）**：`issue_blocker` 表与 `effective_issue_blocker` 视图支持跨父 Issue 依赖，提交前运行图环检测防止死锁（`multica/server/internal/service/issue_blocker.go:14-168`）；所有前置解锁时，系统唤醒规则 `blockers_done` 自动激活目标 Assignee。
2. **子任务完成后的事件传递与主 Agent 自动回流验收**：
   - 子 Issue 状态变更/完成/改 Stage 时，写入持久化事件表 `issue_child_event`（`models.go:1225-1235`），由 `IssueWakeupService.ProcessChildEvents` 实时消费，并辅以 `ChildEventSweepJob` 每 30 秒兜底清扫防遗漏（`multica/server/internal/service/issue_wakeup_system.go:146-271`、`multica/server/internal/scheduler/jobs_child_done.go:19-37`）。
   - 系统自动为有子任务的父 Issue 绑定不可删除的 `child_done` 规则（`condition: {"type":"children_done","each_stage":true}`，`issue_wakeup_system.go:34-55,99-139`）：每当某个 Stage 闭合且下阶段有 `backlog` 任务待裁决、或全部子 Issue 闭合时，**自动唤醒父 Issue 的 Assignee（如主 Agent / Squad Leader）进行验收汇总**，若父 Assignee 是人类则发送 Inbox 通知（`issue_wakeup_system.go:316-350`）。
3. **Squad（Agent Team）双模协作与防死循环熔断**：
   - `Squad` 由 1 个 `leader_id`（Agent）与多个 `agent | member`（带 `role` 与绑定 Skills）组成（`models.go:2025-2048`、`references/squads.md`）。指派给 Squad 时任务自动投递给 Leader。
   - **系统 Briefing 协议注入**（`multica/server/internal/handler/squad_briefing.go:36-341`）：Leader 自动注入 `Squad Operating Protocol`（强制协调不直接写代码、按花名册 Skills 用 `[@Name](mention://<type>/<UUID>)` 精准委派、委派后立即结束 Turn 等回调、必须用 `multica squad activity` 写审计理由）及可粘贴花名册；普通成员则收到精简的成员视角 Brief。
   - **两种协作拓扑**（`multica/server/internal/service/squad_handoff.go:17-66`、`multica/server/internal/handler/squad_handoff.go:18-250`）：
     - **`leader` 模式（星形调度，默认）**：成员交差发评论（未 `@` 其他 Agent）→ 自动再次唤醒 Leader 验收并决定下一步。
     - **`direct` 模式（网状直交 + 硬熔断）**：成员可直接 `@` 下游成员接力（如 Coder → Reviewer → QA），但后端强制实施两道熔断——**同一对成员连续互传超 `SquadHandoffRoundLimit = 3` 轮**，或 **24 小时内单 Issue 交接达 `SquadHandoffDailyLimit = 20` 次**——超限立刻拦截并转回 Leader 仲裁；且任何成员任务最终失败，自动把恢复信号路由给 Leader（`service/squad_handoff.go:51-92`）。
4. **异构多模型调度、合并防抖、Workflow 与 Steer**：
   - 支持 **31 种 CLI Runtime**，Squad 内每个角色可分别绑定不同机器上的不同模型（如 Claude 负责 Leader 规划/验收、Codex 负责 Coder、其他模型负责 Review）。
   - 单 Agent/Runtime 设 `MaxConcurrentTasks` 并发槽；同 `(issue, agent, thread)` 建唯一排队索引防重复入队，运行中收到新评论会合并进 `coalesced_comment_ids`（若 PR `head_sha` 前进则触发新评审，`multica/server/pkg/db/queries/agent.sql:1945-1975`）；`local_directory` 支持 `in_place` 互斥排队或 `worktree` 免锁并发（`multica/server/internal/daemon/local_directory.go:19-105`）。
   - **运行中 Steer（`TaskSupplement`）**：`TaskSupplement` 允许人类或 **Squad Leader** 向正在运行的成员 Turn 直接追加指令纠偏，但限制单 Turn 最多接受 10 次 Agent Steer、单个 Agent 对同一 Turn 最多 Steer 3 次（`multica/server/internal/handler/task_supplement.go:159-250`、`squad_briefing.go:250-258`）。
   - 另有状态流转驱动的 `IssueWorkflow`（进入某状态自动改派 Handler 并附带该阶段指令，`multica/server/internal/issueworkflow/issueworkflow.go:1-178`）、通用条件唤醒 `IssueWakeup`（监听 `issue_field`、`children_done`、`pull_request`、`other_issue` 四类条件，`issue_wakeup_condition.go:34-219`）与 Cron/Webhook 驱动的 `Autopilot`。

### 2.2 Orca：确定性 SQLite DAG 编排 + 反轮询事件唤醒 + Bots 群聊

Orca 的设计哲学不同：它没有平台级的云端 Issue 树，而是把**编排引擎本地化并暴露为 CLI/RPC**，让任意一个已在本地运行的主 Agent 直接担当 Coordinator：

1. **SQLite 编排状态机（`orca/src/main/runtime/orchestration/db/schema/`）**：
   - `runs` 绑定 `coordinator_handle` 与防旧消费的 `consumer_generation`；
   - `tasks` 支持 `parent_id`、`deps`（DAG 依赖数组）与 6 态流转（`pending` / `ready` / `dispatched` / `completed` / `failed` / `blocked`）；
   - `worker_dispatches` 追踪每次派发（`creator_dispatch_id`、`retry_of_dispatch_id`、`worktree_id`、10 态生命周期及 `residual_resources` 清理清单）；
   - `messages` 定义 **9 种语义信箱消息**（`status` / `dispatch` / `worker_done` / `merge_ready` / `escalation` / `handoff` / `decision_gate` / `question` / `heartbeat`）与 3 级优先级（`normal` / `high` / `urgent`）；
   - `decision_gates` 支持人工或主 Agent 阻塞审批门控；
   - **`mutation_receipts`**：以 `(caller_fingerprint, request_id)` 做主键的幂等回执表，避免 Agent 因命令超时重试而重复拉起两个相同的 Worker；
   - `federated_dispatches` + `federation_relay_items`：甚至支持本地 Coordinator 把子 Worker 派发到远端配对机器（`--on <server>`）执行，通过双向确认中继防丢包。
2. **异构多模型并行、深度护栏与事件驱动唤醒（禁止轮询！）**：
   - Coordinator 通过 `orca orchestration worker-start --agent <agent> --worktree <current|new-child|new-top-level|selector> --spec "<task>"` 可按需派发任意模型（如 Claude 派 Codex 写代码或做独立 Review），默认并行启动上限 4 个（`orca/skill-guides/orchestration.md:38-80`）。
   - **嵌套深度栅栏**：`NESTED_WORKER_MAX_DEPTH_DEFAULT = 4`（`orca/src/shared/orchestration/workers/nested-worker-depth.ts:9-56`），且该配置仅桌面宿主机可修改，防止失控 Worker 篡改配置无限套娃。
   - **反轮询事件唤醒协议**：Orca 严禁主 Agent 跑 `sleep`/watch 轮询脚本，要求发完子任务就结束当前 Turn（省去全部空转等待 Token）。事件到达后由后台双路唤醒 Coordinator：
     - 目标是 **Structured Chat 会话**：通过 `sendAgentTurn`（`orca/src/main/runtime/orchestration/turn-delivery/send-agent-turn.ts:110-198`）注入带来源凭证的整封邮件（支持 `queue` 或 `--interrupt` 插话），并校验整封报文及图片块送达；
     - 目标是 **CLI 终端会话**：通过 `OrchestrationMailboxPointerDelivery`（`orca/src/main/runtime/orchestration/mailbox/terminal-pointer/mailbox-pointer-delivery.ts:26-120`）结合 `agent-hooks` 等待终端进入空闲边沿，再向 PTY 注入一条简短的 `orca orchestration check` 指针。
   - **不可验证状态严禁自主重试**：Worker 进程出现 `unverifiable` 或超时状态时，绝对禁止自主重派或发信，只允许触发 `escalation` 由 Coordinator/人类裁决，防止产生双写幽灵 Worker（`orca/skill-guides/orchestration.md:122-128`）。
3. **Orca Bots 与 Markdown AST `@mention` 链式交接**：
   - 每个持久自主 Bot 在本地有纯文本 `SOUL.md` 和 `MEMORY.md`，收到 Slack/Linear/GitHub/定时触发任务后，通过上述 `orchestration` 派生独立 git worktree 里的 Worker（Claude/Codex）干活提 PR，把待决事项汇聚到 **Needs you**；夜间还会自动做记忆压缩（支持 Undo）。
   - 多 Bot 群聊使用 `unified + remark-parse` 解析回复的 Markdown AST，遮罩代码块与引用块（`blankMarkdownCode`）后只提取正文真实的 `@BotName` 提及（`orca/src/main/bots/bot-group-mention-handoffs.ts:34-140`），实现不误触发代码注释里 `@` 的自动链式交接。

### 2.3 业内其他软件横向全景（本地 5 仓一手源码 + 业界 7 大主流体系）

除了 Multica 和 Orca，本次同步核查了本地开源对照仓与业界主流系统的实现：

| 项目 / 体系 | 来源类型 | 任务拆分与父子关系 | 串并行与事件机制 | 跨模型 / 验收特色（最可借鉴点） |
| --- | --- | --- | --- | --- |
| **`routa`** | 本地源码 (`routa/src/core/`) | `task-block-parser.ts` 解析 `@@@task ... @@@`；`decomposeTasks` 拆成多张 Backlog 子卡 | `EventBus` 内置 `WaitGroup` 同步 `after_all`；`kanban-session-queue.ts` 队列限流；`MAX_DELEGATION_DEPTH = 2` | **四角色分离（`ROUTA`/`CRAFTER`/`GATE`/`DEVELOPER`）**，支持写手与验收用不同 Provider/模型；`.report_to_parent_*.json` + 进程退出 2s 自动补报双兜底；确定性规则过滤 Review 误报（置信度 `>=7`） |
| **`agent-kanban`** | 本地源码 (`agent-kanban/`) | `created_from` 父子 + `task_dependencies`；SQLite 递归 CTE 检测环并实时算阻塞 | Daemon 按运行时配 `RuntimePool` + 速率限制 + 熔断，每任务独立 Worktree；`prMonitor` 每 30s 轮询 `gh pr view` 合并自动解锁下游 | 每个 Agent 临时 **Ed25519 + `GNUPGHOME` GPG 署名**每次 Commit/PR；打回后复用原 Worktree + `providerResumeToken` 指数退避续跑 |
| **`t3code`** | 本地源码 (`t3code/apps/server/`) | 动态 `delegate_task` 派生子 Thread（不建本地看板树） | 子线程流实时物化进独立子面板；支持跨机器 `environmentId` 派发 | **`DelegatedTaskQuestionReactor.ts`**：子线程阻塞提问时自动排队唤醒父线程代答（答不了才升给人类），极大幅度减少主 Agent 缺席期间的卡死等待 |
| **`thinkrail`** | 本地源码 (`thinkrail/packages/`) | `pi-dag` 持久化强类型 DAG（控制边 + 单生产者数据端口边） | `pi-delegation` 进程内并发信号量（默认 4）+ 递归工具防护 + 超轮次发 `WRAP_UP_INSTRUCTION` 优雅收口 | 支持 **`origin: { kind: "fork" }` 直接克隆父对话分支历史** 启动子代理；修改节点后用 `affectedNodes()` 精确失效重跑下游子图 |
| **`paseo`** | 本地源码 (`paseo/packages/server/`) | 34 项 MCP A2A 工具动态建单/拉 Agent + 多 Agent 聊天室 | `@agentId` 提及唤醒 + 长轮询 `Waiter` | 聊天室多 Agent 协作 + `respond_to_permission` 代理审批权限 |
| **Claude Code Agent Teams** | 官方文档 ([code.claude.com](https://code.claude.com)) | 中心 **Shared Task List**（含状态与依赖阻塞、防冲突认领） | Lead 协调 + 多独立 Teammate 会话并发 + **P2P Mailbox**（Teammate 间可直接点对点通信而不必事事经过 Lead） | 强模型 Lead（如 Opus）+ 经济模型 Teammate（如 Sonnet）；支持 In-Process 切换视角与 tmux/iTerm2 分屏 |
| **OpenAI Codex / Cursor** | 官方文档 | Codex：原生 Subagents + 并行 Worktrees；Cursor：`.cursor/agents/` + Cloud Agents VM | 前台阻塞 vs 后台异步回归汇报（只返文件指针与摘要） | Cursor 按 `.cursor/agents/`（兼容 `.claude/agents/`）声明只读/模型/工具隔离；Codex 用 `.codex/agents/*.toml` 固定推理力度与 MCP |
| **Linear for Agents** | 官方文档 ([linear.app/developers/agents](https://linear.app/developers/agents)) | 独立 **Sub-issues**（每条拥有独立工作流状态与 Owner） | **AgentSessionEvent** Webhook 驱动（要求 5s 响应、10s 内发回首条 Activity，否则标无响应） | 区分 **Human Assignee（最终担责人）** 与 **Delegated Agent（执行者）**，避免 AI 挂名后人类责任模糊 |
| **Gas Town & Beads / Paperclip / Symphony / Vibe Kanban** | 开源生态 | Beads (`bd`) 用 Git/Dolt 存 Epics/Parent-Child/Dependencies 图；Paperclip 建组织架构层（CTO Agent 拆子单） | Gas Town：Mayor → Polecats（一工一 Worktree）→ Refinery 合并队列；Paperclip：Heartbeat 唤醒 + 预算熔断；Symphony：`WORKFLOW.md` 轮询 Tracker | Paperclip 强制 **每 Agent 预算上限 + 审批熔断** 防烧钱；Symphony 维护单条常驻 `## Codex Workpad` 原地更新防评论刷屏 |

### 2.4 对 RedWhisk 的多 Agent Team 落地方案建议

RedWhisk 与 Multica、Orca 的定位都不同：RedWhisk 是本地桌面工作台，**核心资产是「本地 Issue/PR 状态机 + 多 Provider 结构化/TUI 引擎 + 托管 Worktree 生命周期 + 深度代码/Diff 审阅」**。因此最合理的演进不是抄复杂的图形化 DAG 拖拽画布，而是走**“宏观父子 Issue Stage 树 + 微观反轮询事件唤醒 + 跨模型 Gate 验收”**路线：

```mermaid
flowchart TD
    U["用户与主 Agent 交互分析 (Grill / Spec)"] -->|"1. 拆分并挂载子 Issue"| P["父 Issue #100 (Leader / Orchestrator)"]
    P --> S1["Stage 1 子任务 (自动并行)"]
    S1 --> C1["子 Issue #101 (worktree A / Codex)"]
    S1 --> C2["子 Issue #102 (worktree B / Claude)"]
    C1 -->|"worker_done 事件 + 交付摘要"| W["事件唤醒队列 (无轮询)"]
    C2 -->|"worker_done 事件 + 交付摘要"| W
    W -->|"Stage 1 全闭合 (child_done)"| V["主 Agent / Gate 模型验收"]
    V -->|"提问冒泡 (DelegatedTaskQuestion)"| P
    V -->|"打回返工 (复用同 Worktree)"| C1
    V -->|"验收通过: 解锁 Stage 2"| S2["Stage 2 子任务 (如 Gate Review / 集成测试)"]
    S2 --> C3["子 Issue #103 (独立强模型 / 只读验收)"]
    C3 -->|"全子树完成 → 汇总进 Review"| P
```

**推荐落地的 5 个核心机制（按收益与复杂度平衡）**：
1. **父子 Issue + `stage` 阶段屏障（抄 Multica，拒绝复杂手写 DAG UI）**：在 `issues` 表增加可空的 `parent_issue_id` 与 `stage`（辅以可选的 `blocked_by` 关联表防跨组依赖），同 `stage` 自动并行、跨 `stage` 自动计算阻塞；下一 `stage` 设为 `backlog` 即天然停泊等待主 Agent 验收放行。
2. **反轮询事件回流与唤醒（抄 Orca + Multica）**：
   - 子 Issue 完成（或失败升级 / 阻塞提问）时写 `issue_child_event` 与幂等回执，利用 RedWhisk 既有 Turn 排队/Steer 底座（[CONTEXT.md](../../CONTEXT.md)「Turn 插入」与「排队追问」）唤醒主 Agent 验收；
   - **借鉴 `t3code` 的 `DelegatedTaskQuestionReactor`**：当子 Agent 发出 `permission_requested` 或提问卡住时，先尝试向主 Agent 排队发唤醒消息尝试代答（主 Agent 可参考 Spec 决策），实在无法代答再推给人类弹出卡片，避免子代理半夜干等一个简单设计提问。
3. **跨模型“写-验分离”与原生 Worktree 策略**：
   - 每个子 Issue 可独立选派 `AgentProfile`（如 Codex 做主力开发、Claude 做前端/架构或独立 `GATE` 只读验收，参考 `routa`）。
   - 子 Issue 默认获得独立 Worktree（安全并行）；而同一 Issue 内的多阶段（Grill → Prototype → Implement → Review）**共享同一个 Worktree**（见第六章）。
4. **成本/深度/异常三重护栏**：
   - 最大嵌套拆解深度限制（默认 2~3 层，防子 Agent 无限拆孙任务）；
   - 单代理失败自动回流主 Agent 并附带错误摘要，**`unverifiable` 存活态禁止自动重试**（抄 Orca）；
   - 可选记录单子树累计耗时与 Token 消耗（RedWhisk 已有 `token_input`/`token_output`/`token_cache` 三项累计，见 [data-model.md](../domain/data-model.md#L34)）。
5. **明确边界（暂不做）**：拖拽式节点连线 DAG 画布、P2P 自由群聊网状互 `@`（若需要应严格参考 Multica `direct` 模式的 3 轮/日 20 次熔断器）。

---

## 三、重点方向二：任务处理与多人协作能力对比

| 能力维度 | Multica 现状 | Orca 现状 | RedWhisk 现状 | 评估与改进方向 |
| --- | --- | --- | --- | --- |
| **Issue 建模与工作流** | 7 类 `status_category` 映射自定义状态；自定义属性、`metadata`、QuickAction、Triage 收件箱、去重标志、`IssueWorkflow` 按状态自动改派 Handler | 不建自研重型 Issue 库，Worktree 为一等单元；原生接入 **GitHub / GitLab / Linear / Jira**（4 任务源含 ADF↔MD 互转）及 5 家 PR 宿主 | 本地 4 态（`backlog`/`running`/`review`/`completed`）+ 项目标签 + GitHub/GitLab 同步镜像；见 [state-machine.md](../domain/state-machine.md) | 本地保持极简 4 态不变，通过 `parent_issue_id` / `stage` 承接拆解；远端接入 Multica 后直接映射其工作流 |
| **Multi-Repo / 大仓** | 一个 Project 可挂多个 `github_repo` 与 `local_directory` 资源（`ProjectResource`） | 原生支持 **Multi-Repo `TaskFolder`**（把多仓检出进同一父目录供单个 Agent 跨仓改代码）与 **Sparse Checkout**（`orca/src/shared/worktree/meta-types.ts:28-126`） | 1 Project = 1 `repo_path` | **中长期借鉴**：对微服务跨仓联调需求，可在 RedWhisk 评估轻量 `TaskFolder` 或关联仓只读参考目录 |
| **侧栏进展表达** | 看板列 + 执行日志脉冲态 + 排队折叠 | **`Worktree Checkpoints`**（Agent 通过 CLI 写 `comment` + `workspaceStatus`，扫侧栏即知所有并行 Worktree 卡在何处） | 列表展示关联 Issue 状态与 `is_turn_running` / `attention` | **高 ROI 借鉴**：让 Agent 在关键节点写一句极短进度 Checkpoint 挂在卡片上，不用点进会话才知道干到哪了 |
| **人机协同与归因** | **人机混合 Assignee**（`member`/`agent`/`squad`）、`originator_user_id`（鉴权防提权）、`accountable_user_id`（审计）、Agent 密钥静态 AES-256-GCM 密封且限制仅人类可读 | **Connector Cloud**（Slack/Linear/GitHub 触发，默认仅自己、需 **Who can ask** 白名单授权）；**E2EE `Bot Team Share`** 严格按调用方裁剪视图与已读态 | 单机多档案雏形（`user_profile` ID=1），本地/远端评论区分 `actor_kind` | RedWhisk 不建云端账号权限系统；对接 Multica 后，团队鉴权与算力白名单交由 Multica 处理 |
| **评论、协同编辑与防覆盖** | `@multica/collab`（Hocuspocus + Yjs）+ `node-diff3` 人机防覆盖编辑；线程化评论、置顶、`fold` 折叠省 Token、评论一键转子 Issue、`Idempotency-Key` | 不做多人协同富文本编辑器；通过 `orcad` 远程主机实现同宿主机多端共享视图（`HostLayoutOwner`） | 无多人实时协同；**关键缺口**：本地同步会无条件覆盖正文、且生产同步未拉取远端评论（见 [2026-12-04 调研](./2026-12-04-agent-issue-update-and-comment-workflow-research.md#L11-L12)） | **优先修 RedWhisk 自身缺口**：接入远端评论同步与修订乐观锁（`expected_revision`），防止本地手改或澄清被拉取冲掉 |
| **外部渠道与通知** | 飞书/企微/钉钉/Slack/微信/Telegram 统一 Channel 引擎；Inbox 支持 Snooze/归档/退订 | Connector Cloud（Slack/Linear/GitHub `Open in Orca` 直达本地）+ 聚焦感知的 OS/Push 通知 | 无外部 IM Channel；应用内声音提示与卡片标记 | 通过接入云端 Multica 可直接获得飞书/企微审批与汇总入口 |

---

## 四、重点方向三：产品体验亮点对比与高 ROI 借鉴清单

结合 RedWhisk 当前已有的能力（代码工作区、TS/JS 语言智能、图片/PDF 预览、Mermaid 渲染、结构化消息流、`2026-12-05` 调研中的单窗口方案），筛选出**对桌面工作台体验提升最明显、且非重复造轮子**的 10 项高价值设计：

### 4.1 来自 Multica 的高价值体验设计
1. **Context Receipt（上下文交付回执）**（`multica/packages/views/common/task-transcript/context-receipt.tsx:19-160`）：
   - 在每次 Session/Turn 顶部提供一个可折叠小胶囊，清晰列出“本次到底给 Agent 注入了哪些指令、Skill 包、Issue/前置上下文、各多少字节、投递验证状态（`verified` / `unverified` / `not_delivered`）”。
   - **对 RedWhisk 价值极大**：尤其在引入多 Session Handoff 和 Skill 自动投递（`2026-12-07`）后，开发者再也不用盲猜“Agent 到底有没有读到那个 Skill 或 Handoff 文档”。
2. **块级语法高亮 Diff 渲染**（`multica/packages/views/common/task-transcript/diff-highlight.ts:1-134`）：
   - 先对整段源码做语法树解析再按行拆分补齐标签，彻底解决逐行高亮下多行字符串/模板字符串/注释颜色错乱问题。
3. **子树成本聚合与长排队折叠**（`multica/packages/views/issues/components/execution-log-section.tsx:60-195`）：
   - 详情页聚合主/子任务总执行耗时与花费，当排队任务 ≥ 2 个时自动折叠避免撑爆侧边栏。

### 4.2 来自 Orca 的高价值体验设计
4. **行级 AI Diff 批量批注闭环（`Annotate AI Diff`）**（`orca/src/renderer/src/components/diff-comments/`、`orca/docs/site/content/docs/review/annotate-ai-diff.mdx:8-38`）：
   - RedWhisk 的变更审阅和代码文件已有查看器，如果允许用户在 Diff 任意单行或拖拽多行选中后按 `c` 写 Markdown 批注（支持随代码变动追踪行号漂移），攒满一批后一键点击 **Send to agent** 打包成带精准文件路径+行号锚点的单条结构化 Prompt 发给 Agent（并在修复后保留批注核对直到 Resolve），审阅体验会比来回复制文件路径+行号提效一个量级。
5. **队列追问拖拽编辑 + 失败自动暂停队列**（`orca/docs/site/content/docs/agents/native-chat.mdx:98-100`）：
   - RedWhisk 已有基础的队列追问，可补齐：排队的追问支持拖拽重排、就地编辑、合并发送；且**当前轮次一旦失败，队列自动暂停并置为待确认态**，避免把后续指令灌进已经报错的上下文中浪费 Token。
6. **三层版本自对齐 Skill 机制**（`orca/config/scripts/skills/bundle-generation/generate-bundled-skill-guides.mjs:16-200`）：
   - 把完整内置指南（如 `redwhisk-issues` / `redwhisk-handoff` / 编排协议）编译进 Rust 二进制，向外部 CLI 目录安装仅 ~40~50 行的发现桩，让 Agent 按需调 `redwhisk skills get <topic> [--reference ...]` 渐进披露。既**极致节省初始 Context**，又**根治应用升级后磁盘 Skill 过期漂移**。
7. **Worktree 初始化与忽略文件工程化体系（`orca.yaml` & `.worktreeinclude`）**（`orca/src/shared/workspace-setup/orca-yaml.ts:1-90`）：
   - RedWhisk 目前仅有单条「Worktree 初始化命令」，可借鉴三项细节：① 明确区分 **共享目录（symlink）** vs **独立拷贝（`.worktreeinclude`，macOS 优先 APFS `clonefile`，配硬上限 2 GiB / 50k entries 防误拷 `node_modules` 爆盘）**；② 区分**立即启动 Agent** vs **等待初始化完成再启动**（`start-immediately` / `wait-for-setup`）；③ 仓库级配置带安全解析限制与首次信任审批弹窗防恶意仓库命令注入。
8. **Built-in Browser Design Mode DOM 抓取批注**（`orca/src/renderer/src/components/browser-pane/annotate/grab/use-browser-page-grab-annotations.ts:31-100`）：
   - 相比仅内嵌静态 HTML 预览，允许在内置浏览器中点选 DOM 元素直接抓取 HTML、计算样式、Selector 与截图贴回前端 Agent，对前端界面调整极其顺手（可作为 RedWhisk 未来扩展项）。
9. **聚焦感知与注意力分级（`unread` vs `needsPermission`）**（`orca/src/main/notifications/{desktop-away-state,macos-focus-state}.ts`）：
   - 结合 OS 窗口聚焦与当前激活 Session 判定：正在看的会话完成只静默消音；后台会话完成记 `unread` 不狂响；真正需要人审批/提问（`needsPermission`/`question`）才弹窗及推送手机端。

### 4.3 联动本地对照仓的高 ROI 上下文细节
10. **压缩后 Skill Carryover 自动回注 + 悬空 ToolCall 自愈**（`thinkrail/packages/server/src/agent/{skillCarryover,sessionRepair}.ts`）：
    - 长会话触发 `/compact` 时，先前读过的 `SKILL.md` 规范极易被压没导致 Agent 后面不守规矩。`thinkrail` 在后台扫描本次会话读取过的 Skill，压缩后在预算内（`min(25k tokens, contextWindow * 10%)`）自动以自定义消息把有效 Skill 原文回注给模型；同时恢复崩溃/中断会话时自动修补悬空未闭合的 `toolCall`，避免后续对话报错。
11. **限额重置倒计时自动续跑 + 缓存过期前保活压缩**（`orca/src/main/claude-usage/`、`t3code/apps/server/src/orchestration-v2/IdleCompactionService.ts`）：
    - 遭遇 Rate Limit 时若平台返回重置时间戳，提供勾选“重置后自动续跑”；Claude 会话空闲逼近 Prompt Cache TTL 前可选自动保活压缩，减少长休眠后重开冷缓存费用。

---

## 五、重点方向四：手机端同步展示与远程监控架构全景

### 5.1 5 条一手源码路线与业界形态对比

| 方案代表 | 传输与中继形态 | 安全模型 | 移动端形态与交互能力 | 离线触达（Push） | 对 RedWhisk 的适用性 |
| --- | --- | --- | --- | --- | --- |
| **Orca** (`orca/mobile/` + `orca/cloud/`) | LAN 直连 ↔ **Cloudflare DO 盲中继**（休眠 `HostRelay` + 池化 `SpliceRelay`） | **E2EE v2**（X25519 + HKDF-SHA256 + 方向双密钥 + 64-bit 递增计数 AES-GCM） | **Expo 原生壳 + 桌面下发带哈希校验 Mobile Web Bundle**；Chat/Terminal 双视、审批、排队/Steer、Diff、文件、语音听写 | 独立 **APNs/FCM Push 网关**（桌面私钥挑战认证）+ WS 已读回执静默清横幅 | **最佳长期架构模板**（Rust 实现加密与 WS 极具性能优势） |
| **Multica** (`multica/apps/mobile/`) | 中心服务端 `/ws` + REST（无端到端加密） | JWT / `mul_` PAT + `expo-secure-store` | **Expo iOS/iPadOS 原生 App**；实时 `task:message` 执行流、建改单、Chat、附件（无 Android、无终端直连） | **无原生 Push**；靠飞书/企微/钉钉/Slack 渠道通知 | **最佳“零开发”短期过渡方案**（通过方案 B 接入即刻拥有） |
| **`t3code`** (`t3code/apps/mobile/`) | **7 类路由自动竞速切换**（loopback/lan/tailnet/vpn/public/ssh/relay） | **RFC 9449 DPoP** 防重放令牌 + 细粒度 Scope + 一次码配对 | Expo iOS/Android；支持 **iOS 桌面/实时活动 Widget** + **宿主 `localhost` 预览隧道** | 基础远程通知 | 7 路由自动回归局域网直连 + 宿主 `localhost` 预览隧道值得参考 |
| **`paseo`** (`paseo/packages/relay/`) | 出站 WS → 无状态 Cloudflare Workers Relay | Curve25519 + XSalsa20-Poly1305 E2EE | Expo 跨端 + **全双工流式语音控制**（16kHz PCM + STT + TTS） | 独立 Push + 双轨增量防漏历史同步 | 双轨历史回补策略（防后台长跑漏中间态）极有价值 |
| **`open-vibe-island`** (`open-vibe-island/ios/`) | **零云端**：macOS `NWListener` + Bonjour `_openisland._tcp` + SSE | 局域网 4 位配对码换 Bearer Token | iOS App + **Apple Watch 两跳手腕审批**（`ALLOW`/`DENY`/问题选项） | iOS 本地通知横幅直接带审批按钮 | 极轻量局域网伴侣（仅做权限审批与状态卡片时极其轻巧） |
| **Claude Code Remote Control / Happy Coder / Omnara** | Claude 官方云通道 / 开源 E2EE Relay / 云端会话接管 | 官方订阅登录 / E2EE / 云端账户 | `claude.ai/code` 远程看会话；Happy Coder 加密监督多 CLI；Omnara 断网迁移云端继续跑+语音 | Web/App 推送 | 验证了“手机看进度 + 点审批 + 语音发追问”是移动场景最高频 80% 刚需 |

### 5.2 Orca 手机端 + 云端盲中继核心架构拆解（RedWhisk 可直接复用）

```mermaid
sequenceDiagram
    participant Phone as "手机端 (Expo 壳 + 动态 Web Bundle)"
    participant Relay as "Cloudflare Edge (HostRelay DO + 池化 SpliceRelay DO)"
    participant Push as "独立 Push 网关 (APNs / FCM)"
    participant Desk as "RedWhisk 桌面端 (Rust Tauri 唯一事实源)"

    Note over Desk,Phone: "1. 扫码配对 (锚定桌面 X25519 公钥，防恶意 Relay 中间人)"
    Desk->>Relay: "建立常驻 WS (HostRelay Hibernation 自动应答 keepalive)"
    Desk->>Push: "私钥解密挑战完成鉴权，代手机注册 APNs/FCM Token"
    Desk-->>Phone: "后台 Agent 触发需人工审批 → Push 网关弹系统横幅"
    Phone->>Relay: "打开 App: 0-RTT Header 带 Token + e2ee_hello"
    Relay->>Desk: "经池化 SpliceRelay DO 拼接通道，透传 e2ee_hello"
    Desk->>Phone: "回传 e2ee_ready，协商 E2EE v2 (方向隔离 AES-256-GCM)"
    Phone->>Desk: "校验并增量拉取桌面下发的 Mobile Web Bundle (SHA-256)"
    Desk-->>Phone: "双轨同步: 150ms 实时增量流 + 游标缺失回补 + 终端滑动窗口"
    Phone->>Desk: "携带 clientOperationId + runtimeFence 发送追问或审批"
    Desk-->>Phone: "桌面端已读后经 WS 通知手机静默清除推送角标"
```

### 5.3 从 Orca 一手踩坑提炼的“手机端同步 8 大避坑红线”

1. **只走单一系统通知源，绝不 WS/Push 双弹**（`orca/cloud/README.md:45-48`、`orca/mobile/src/notifications/dismissal/push-dismissal-reconciliation.ts:42-84`）：系统弹窗**唯一**走 APNs/FCM Push；WS 重连只做“通知栏已读清理对账（`requestNotificationCatchup`）”，否则用户每条审批都会收到双份弹窗或桌面处理完手机还挂着“幽灵红点”。
2. **后台 PTY 输出必须从 Rust 单一源头扇出**：绝不能让 PTY 输出只进桌面前端再试图从界面转发；必须在 Rust `portable-pty` 读取线程同时扇出给 Tauri Event、Ring Buffer 快照与远程 WS 订阅者，确保桌面上没打开对应 Tab 时手机照样看得到输出（`orca/mobile/terminal-output-streaming-findings.md:22-23`）。
3. **WebView 终端冷启动两级队列防丢帧**：手机内嵌 xterm.js WebView 挂载前发过去的流字节会被吞掉，必须原生侧缓存在 `web-ready` 之前、WebView 侧缓存在 `xterm.init()` 之前（`terminal-output-streaming-findings.md:14-35`）。
4. **单帧大小熔断与 `>=1 KiB` gzip 压缩**：大工作区文件树或大 Diff 极易突破 WS 帧上限触发 `1009` 无限断连死循环；必须做序列化前硬截断分页、对大帧启用二进制 gzip（带解压字节上限防 Zip Bomb）（`orca/cloud/packages/relay-contract/src/protocol-limits.ts:4-6`、`orca/src/shared/remote-runtime/e2ee/paired-e2ee-compressed-frame.ts:20-104`）。
5. **移动端弱网发信与审批必须全链路幂等**：每条手机追问/审批/新建必须附带客户端生成 `clientOperationId` + 预期状态栅栏 `expectedRuntimeFence`；终端输入增加 `InputAck` 三态（`applied` / `delivery-unknown` / `resend`），绝不能在弱网重试时往终端敲两次回车。
6. **切后台僵尸 Socket 对冲探活**：手机进后台 OS 会冻结 TCP 而非立即 FIN，切回前台如果复用旧句柄会卡死 30 秒；必须实现“后台宽限释放 + 回前台立即探活/对冲重拨 + LAN 自动回迁探测”（`orca/mobile/src/transport/connection/mobile-endpoint-supervisor.ts:34-180`）。
7. **防终端带宽失控的焦点节拍与滑动窗口**：手机未停留在终端页时切 `background` 节拍或暂停输出，切回时直接发送最近 1000 行快照整体替换；单流维护 `512 KiB` 滑动窗口 ACK 背压（`orca/src/shared/remote-runtime/terminal/terminal-multiplex-flow-control.ts`）。
8. **安全细节**：云端 Relay **绝不存任何代码、对话或密钥**，日志只记聚合计数不记 URL 路径/IP/Token/通知标题；Deep Link 校验严格匹配 host；Native libsodium 解密前必须断言密文长度 ≥ MAC 长度防止 C 层崩溃。

### 5.4 RedWhisk（Rust Tauri 2）分阶段落地手机端建议

- **Phase 0（0 移动端研发成本，立即可用）**：利用第六章的 Multica 方案 B 把 RedWhisk 接入内部云端 Multica，直接复用 Multica 现成 iOS 客户端 + 飞书/企微渠道查看实时执行流并远程 Steer。
- **Phase 1（轻量自研闭环，2–3 周）**：在 RedWhisk Rust 后端内嵌受 E2EE v2 保护的本地 WS 服务 + 部署极简的 Cloudflare Workers/DO 盲中继（完全无需自建复杂数据库，用 Rust `tokio-tungstenite` + `x25519-dalek` + `aes-gcm` + `hkdf` 性能比 Node 更轻量）；前端在 Vite 新增移动响应式视图 `/mobile`（利用同一套 React + Tailwind 代码），直接以独立 Mobile Web/PWA 形态完成扫码配对、看任务清单/Agent 实时流/Diff/点审批/发追问。
- **Phase 2（原生体验升级）**：套一层极薄 Expo / Capacitor 原生壳，接入独立 APNs/FCM Push 网关与指纹/FaceID 密钥保护，并用 Orca 的「桌面下发带哈希校验 Mobile Web Bundle」机制保证桌面升级时手机功能 0 滞后。

---

## 六、特别场景一：Matt Pocock 上下文管理（Handoff / Prototype / 多 Session）× `skills` 仓库原生工作台改造方案

### 6.1 Matt Pocock 上下文管理原则与 `mattpocock-skills` 机制核实

核心理念源自 Matt Pocock 的分享与 `mattpocock-skills/` 原生技能源码（`mattpocock-skills/skills/engineering/ask-matt/SKILL.md`、`mattpocock-skills/skills/productivity/handoff/SKILL.md:1-16`）：
1. **Smart Zone 与 Dumb Zone**：哪怕拥有 1M 上下文窗口，在约 **12 万 Tokens** 后模型注意力被稀释，回答质量与规则遵守度明显退化。上下文窗口是有限资源，必须主动拆分管理。
2. **Compact vs Handoff 的本质分工**：
   - `/compact`（压缩）：在同一条路线上丢细节保方向往前推，反复压缩会留下上下文“沉积物”；
   - `/handoff`（交接）：**从当前主线分出支线（或跨模型交接、DIY 子代理）**，让新会话以全新干净的 Smart Zone 专注做一件事，完了再把提炼后的结论交接回主线。
3. **`handoff/SKILL.md` 的 4 条硬设计原则**（第 1–16 行）：
   - **存 OS 临时目录（如 `/tmp` / `$TMPDIR`）**：绝不污染项目 git 工作区（是一次性交接介质，不是长期文档）；
   - **用指针代复抄**：已在 specs、plans、ADRs、issues、commits、diffs 存在的内容严禁再抄一遍，只写文件路径或 URL；
   - **明确下一会话焦点**：按用户指定的下一个会话目标定制裁剪；
   - **必含 `"suggested skills"` 章节 + 强制去敏**：告诉新会话该调哪个 skill（如 `prototype`、`grill-with-docs`、`code-review`）并剥离密钥与 PII。
   - 此外，`handoff` 设有 `disable-model-invocation: true`，当前必须由人主动敲 `/handoff` 触发。
4. **Prototype 双向绕行流**：主规划会话聊到必须看运行态/代码效果才能做决定时 → `/handoff` 出去开新会话跑 `/prototype`（Logic 原型产最小状态机/TUI，UI 原型在独立分支做 3 个结构差异变体）→ 拍板后提交到抛弃分支 `prototype/<name>` 并记下 verdict 与精简代码指针 → 再 `/handoff` 回主规划会话完成 Spec 与拆票（`prototype/{SKILL,LOGIC,UI}.md`、`to-spec/SKILL.md:57`）。

### 6.2 `/Users/yujianjia/workspace/kafka/skills` 现状流程与 6 大痛点

通过全量阅读 `skills/GLOSSARY.md`、`skills/docs/adr/*` 与全部 6 个 skill（`matt-dev-workflow`、`matt-direct-dev-workflow`、`github-matt-workflow`、`gitlab-matt-workflow`、`github-issues`、`gitlab-issues`），提炼出当前流程与人工摩擦点：

```text
[远程 Issue 锚点 (GitHub/GitLab)]
   ↓ (阶段 0: grill-with-docs 交互厘清 + 实时整篇替换锚点正文；可选切出去跑 prototype)
[用户喊 go → 冻结锚点、定分支]
   ↓ (阶段 1: 自动生成 .scratch/<slug>/spec.md)
   ↓ (阶段 2: 自动拆分 .scratch/<slug>/issues/NN-*.md + Blocked by + frontier)
[阶段 3: 严格按 frontier 串行执行每张 ticket]
   ├─ 全新实现子代理 (TDD 或 Direct) + 目标门禁
   ├─ 全新只读审查子代理 (Standards + Spec)
   ├─ 失败/误报返工 (记入 ticket ## Comments；同票连续失败 2 次全停交人类)
   └─ 全新提交子代理 commit → 下一张 ticket
```

**当前在 RedWhisk 中运行这套工作流的 6 大人工痛点**：
1. **高摩擦手动交接断档**：逼近 ~120k Token 或需要开 `/prototype` 绕行时，流程要求停下来让用户**手工敲 `/handoff` → 在工作台另开会话 → 手工贴 `/tmp/...` 交接路径 → 拍板后再手工交接回来**（`skills/skills/matt-dev-workflow/SKILL.md:25,118`）。
2. **主协调会话仍会被多票返工撑大 + 盲区**：阶段 1~3 全程挂在同一个主会话下串行调度，多张票往返审查/返工仍不断累积主会话上下文；同时主会话看不到子代理内部摩擦细节（`recovery-and-retro.md:49`）。
3. **同 Worktree 下无法顺滑切换模型或 Session**：例如用强推理模型做 Grill/Spec/Review、用编码专精或更快模型做 Prototype/Implement、或用跨模型做对抗 Review，RedWhisk 目前**从数据库到 UI 全链路堵死了同一 Issue/Worktree 挂第二个 Session**。
4. **“需求锚点（业务 Issue）”与“执行票（`.scratch/`）”双轨割裂**：`go` 之后锚点冻结，真正拆出来的 `NN-*.md` 子票、阻塞边、打回记录全藏在磁盘 `.scratch/` 目录里，RedWhisk 看板既看不见拆票进度，也不能单独对某张子票点重跑/换模型。
5. **Issue 读写强绑定 `git origin` 且只认 GitHub/GitLab**：`scripts/resolve-project.mjs` 只读 `origin` 且硬判 host 含 `github` / `gitlab`，无法直接操作 RedWhisk 本地 Issue 或云端 Multica Issue。
6. **停机与收尾人工介入多**：连续 2 次子代理失败全停需人工清场；`/retro` 无法自动收尾必须人手触发。

### 6.3 RedWhisk 现状 5 处源码级硬阻断核查

要在 RedWhisk 原生支持“**在一个 Worktree 下多 Session 交接开发**”，必须先解除以下 5 处精准定位的硬限制：

1. **SQLite 唯一索引强制 1 Issue 最多 1 条未删除 Session**：
   - [0026_agent_sessions_active_issue_unique_index.sql](../../src-tauri/migrations/0026_agent_sessions_active_issue_unique_index.sql#L3-L5)：`uidx_agent_sessions_issue_id ON agent_sessions (issue_id) WHERE issue_id IS NOT NULL AND del = 0`。甚至连“历史已关闭旧 Session + 新开第二条 Session”都直接报错，必须先软删旧会话。
2. **Issue 列表查询硬假设单行返回（9 个标量子查询）**：
   - [issue_repository.rs](../../src-tauri/src/db/issue_repository.rs#L15-L76) 内含 9 个无 `LIMIT 1` / `ORDER BY` 的 `SELECT agent_sessions.<col> FROM agent_sessions WHERE issue_id = ... AND del = 0` 标量子查询；[agent_session_repository.rs](../../src-tauri/src/db/agent_session_repository.rs#L145-L155) 用 `query_row` 取单行；[issue.rs](../../src-tauri/src/types/issue.rs#L393-L405) 及前端把关联会话拍扁成 `linkedSessionId` 等 9 个单值字段（[issue-commands.ts](../../src/features/issues/issue-commands.ts#L70-L82)、[use-issue-run-dialog.ts](../../src/features/issues/use-issue-run-dialog.ts#L50-L53)、[use-issue-completion-flow.ts](../../src/features/issues/use-issue-completion-flow.ts#L176-L276)）。
3. **Rust 启动校验双重封锁**：
   - [agent_session/service.rs](../../src-tauri/src/features/agent_session/service.rs#L488-L519)（及 `818-849`、`3099-3128`）校验：`find_by_issue_id` 非空即报 `AgentSessionAlreadyExists`，且 `issue.status != IssueStatus::Backlog` 即报 `onlyBacklogCanStart`（所以进入 `running`/`review` 状态的 Issue 根本无法开启下一个新会话）。
4. **Worktree 启动器强排他，不支持“复用已有 Worktree 开新 Session”**：
   - [launch.rs](../../src-tauri/src/features/agent_session/launch.rs#L200-L255) 的 `prepare_issue_session_launch` 只要检测到 `issue_worktree_base_name` 目录已存在就报 `IssueWorktreeOccupied`；
   - [agent_session_standalone.rs](../../src-tauri/src/types/agent_session_standalone.rs#L33-L47) 与 [standalone_prepare.rs](../../src-tauri/src/features/agent_session/standalone_prepare.rs#L109-L202) 中 `WorkspaceMode` 只有 `CurrentBranch` 和 `Worktree`（无 `ExistingWorktree` / `existing_workspace_path` 选项）；
   - **唯一好消息**：SQLite `agent_sessions.workspace_path` 本身**没有 `UNIQUE` 约束**，且 [agent_session_repository.rs](../../src-tauri/src/db/agent_session_repository.rs#L196-L219) 已有 `find_latest_by_workspace_path`，但删 Issue/删独立会话/完成流当前按单会话所有权删磁盘目录（[standalone_complete.rs](../../src-tauri/src/features/agent_session/standalone_complete.rs#L103-L120)、[issue/service.rs](../../src-tauri/src/features/issue/service.rs#L692-L720)），多 Session 共享 Worktree 必须补引用保护防误删。
5. **Skill 注入与 Composer 能力过于薄弱**：
   - 当前仅在前端 [run-prompt-builder.ts](../../src/features/issues/issue-run/run-prompt-builder.ts#L106-L123) 拼接了一句纯文本 `"使用skill xxx 执行任务："`；[provider_factory.rs](../../src-tauri/src/agent/provider_factory.rs#L43-L62) 的 `AgentSessionStartRequest` 既没有 `system_prompt`/`append_system_prompt` 也没有 `handoff_context` 槽位；独立会话甚至连 `workflow_skill_name` 参数都没有（已于 [2026-12-07 调研](./2026-12-07-t3code-composer-command-syntax-and-skill-loading-research.md) 中系统盘点）。

### 6.4 原生「同 Worktree 多 Session 交接开发」工作台改造蓝图

将 Matt Pocock 的思路、`skills` 工作流与各开源对照仓的最佳工程实践融合，形成以下 4 步可落地的原生改造方案：

```mermaid
flowchart LR
    S1["Session 1: 主规划会话 (Claude / Grill+Spec)"] -->|"点击工作台 Handoff 按钮 (选焦点 + 选目标模型/Skill)"| H1["生成隔离 Handoff 包 (指针 + 预算裁剪 + suggested skills + 去敏)"]
    H1 -->|"同 Issue / 同 Worktree 一键拉起"| S2["Session 2: 支线会话 (如 Codex / Prototype)"]
    S2 -->|"支持并行探索或分支验证, 不污染 S1"| S2
    S2 -->|"点击 Return Handoff 带回结论"| H2["提炼 Verdict + 原型指针回注到 S1 排队追问"]
    H2 -->|"继续 S1 或进入执行"| S3["Session 3..N: 按子票/阶段执行与对抗 Review (可跨模型)"]
    S1 -.->|"共享同一托管 Worktree (引用保护防误删) + 共享 Context Receipt"| S2
    S2 -.->|"同上"| S3
```

#### 改造要点一：数据模型松绑（Issue 1:N Sessions + Worktree 引用安全）
- **新增 Migration**：去掉 `uidx_agent_sessions_issue_id` 硬唯一约束，改为保留“当前默认/活跃会话”指针（或按 `created_at DESC` / `is_primary` 给列表拍扁字段兜底，向后兼容现有看板单卡显示）；
- 在 `agent_sessions` 增加交接与阶段元数据：`parent_session_id`（溯源链）、`session_role`（`primary | grill | prototype | implement | review | side_chat`）、`handoff_source_session_id`、`handoff_summary_path`；
- **新增 `WorkspaceMode::ReuseWorktree`（或允许绑定同 Issue / 指定 `worktree_session_id` 已有路径）**：解锁在 `running` / `review` 状态下为同一 Issue 启动关联会话或旁路会话；
- **Worktree 清理引用锁**：删会话或独立完成时校验同一 `workspace_path` 下是否还有其他未归档/运行中 Session，仅在最后一条释放且用户确认时才移除磁盘目录与 Git 分支，且所有共享 Session 共享同一条归档保护链。

#### 改造要点二：工作台一等动作「Handoff 交接 / Prototype 绕行 / Return Handoff」
综合 **Matt Pocock + `t3code` + `orca` + `thinkrail` + `routa`** 各自长处：
1. **一键 Handoff 弹窗（UI 零手工操作）**：
   - 在任何 Session 头部与 Composer 动作栏增加 **「Handoff 到新会话」**（同时当上下文 Token 逼近 ~120k Smart Zone 阈值时弹出柔和提醒条，参考 RedWhisk 已有 `token_input` 累计）。
   - 用户只需选定 **3 件事**（可选语音输入一句话目标）：① **交接焦点**（如 `prototype验证` / `代码实现` / `独立对抗Review` / `自由支线`）；② **目标 Agent 与模型**（可无缝跨 Provider，如 Claude → Codex）；③ **建议注入的 Skill**（自动默认带上匹配焦点的 Skill，如 `prototype` / `code-review` / `matt-dev-workflow`）。
2. **混合型 Handoff 包生成（避免 LLM 总结缓慢与丢失细节）**：
   - **快路径（确定性预算裁剪，抄 `t3code`）**：默认 16k tokens / 64 KiB 预算直接从 SQLite 抽取关键首尾轮次 + 工具变更文件清单 + 关联 Issue/Spec/ADR 路径指针（严格遵守 Matt “指针代复抄”原则），**零额外 LLM 总结等待**；同时附带 `redwhisk session read <sessionId> --offset ...` 分页回读指针。
   - **精炼路径（可选调用源会话或轻量总结生成结构化 `handoff.md`）**：按 `handoff/SKILL.md` 严格模板输出（聚焦目标、引用路径指针、`suggested skills`、已验证事实、待决问题、强制脱敏），落盘在 RedWhisk 应用专属临时目录（`~/.redwhisk/handoffs/<session_id>.md`，参考 `orca/src/main/ai-vault/session-handoff-snapshot.ts` **绝不暴露底层 SQLite 数据库路径，也不污染仓库 Git 工作区**）。
3. **自动注入并激活新 Session**：
   - 新 Session 在同一 Worktree 直接启动，首轮自动加载目标 `suggested skills`（经 `2026-12-07` Rust 层跨 Provider 归一化，解决 Claude `/skill` 与 Codex `$skill` 差异）与 Handoff 指针，并在消息流顶部生成 **Context Receipt** 胶囊确认送达。
4. **Return Handoff（带回结论到原主线）+ 活会话协同（抄 `routa`）**：
   - 支线（如 Prototype）或 Review 会话完成后，面板提供一键 **「交回上游会话」** 按钮：将分支指针、Verdict 结论或 Review Finding 摘要作为结构化消息直接注入原主会话的**排队追问（Queue）**并唤醒它（即使上游是已关闭会话也支持自动 Resume 续跑）。
5. **长会话保活防遗忘（抄 `thinkrail`）**：当长会话触发 `/compact` 后，工作台自动识别该会话历史已加载过的 Skills，在预算内自动补注 `skill-carryover` 防丢规范。

#### 改造要点三：打通 Skill 底座与“本地/远程统一薄 CLI + IPC”消除 `git origin` 限制
- **落地 [2026-12-07 调研](./2026-12-07-t3code-composer-command-syntax-and-skill-loading-research.md) 与 Orca 三层 Skill 方案**：补齐 `AgentSkillIndex` 扫描（含 worktree 增量与 `description`），把 `redwhisk-*` 内置工作流指南编译进 Rust 二进制供按需读取，支持工作台启动时由 Rust 统一注入初始 Skill。
- **落地 [2026-12-04 调研](./2026-12-04-agent-issue-update-and-comment-workflow-research.md) 的薄 CLI + Unix Socket IPC 方案**：
  - 给 Agent 进程注入环境变量（`REDWHISK_SESSION_ID`、`REDWHISK_ISSUE_ID`、`REDWHISK_WORKTREE_PATH`）与 `redwhisk` CLI；
  - 扩展 `redwhisk issue get / update / comment` 与 `redwhisk ticket create / list / transition` / `redwhisk handoff create` 子命令，走 `~/.redwhisk/tui-hook.sock`（或同名新 socket）由 Rust 后端统一裁决并执行“远程写透 + 本地 SQLite 同步”。
  - **收益**：`skills` 仓库里的 `matt-dev-workflow` 与 `*-matt-workflow` 只需将读写调用指向 `redwhisk issue ...`，即可**一次性解除 `git origin` 绑定与仅支持 GitHub/GitLab 的局限**——本地 Issue、GitHub、GitLab、乃至内部云端 Multica Issue 全走同一套命令，并且可把阶段 2 拆出来的执行子票（或状态进度）直接回写为挂在主 Issue 下的本地/云端 Sub-issues，让用户在 RedWhisk UI 上直接看到每张子票的 Frontier 状态、点击单票重跑或跨模型 Review！

---

## 七、特别场景二：RedWhisk 与内部云端自部署 Multica 双向对接方案

用户明确场景：**后续团队将使用内部自部署的云端 Multica 进行协作（Issue 维护在云端 Multica），希望 RedWhisk 能够拉取云端 Multica 的 Issue、在本地用 RedWhisk 处理，并将处理过程/结果回写给云端 Multica。**

### 7.1 Multica 服务端外部 API 与 Daemon 协议一手核实

经逐行核查 `multica/server/cmd/server/router.go`、`multica/server/internal/middleware/{auth,daemon_auth}.go`、`multica/server/internal/handler/{issue,comment,search_index,daemon,daemon_rpc,personal_access_token}.go` 及 `multica/server/internal/realtime/hub.go`，**Multica 拥有极其完备的开放 API，无需魔改服务端**：

1. **认证方式（一把 `mul_` PAT 打通全协议）**：
   - 用户在内部 Multica 生成 **PAT（Personal Access Token，`mul_...` 前缀）**，可设为永不过期或到期前 7 天调用 `POST /api/tokens/current/renew` 原地续期 90 天（`personal_access_token.go:90-96,165-200`）。
   - 该 `mul_` PAT **同时兼容**：用户 REST `/api/*`、客户端 WS `/ws`、**以及全部 Daemon 控制面接口 `/api/daemon/*` 与 `/api/daemon/ws`**（`daemon_auth_test.go:55` 注释确认当前常规本地 Daemon 统一使用 `mul_` PAT）。
2. **Issue CRUD、子任务、增量同步与并发幂等契约**：
   - **核心 CRUD**：`GET/POST /api/issues`、`POST /api/issues/query`、`GET/PUT/DELETE /api/issues/{id}`、`POST /api/issues/{id}/description/edits`、`GET /api/issues/{id}/children`、`GET/POST /api/issues/{id}/comments`（支持 `?since=<RFC3339>` / `?recent=` / `?fold=true`）、`GET/POST/DELETE /api/issues/{id}/pull-requests`、`POST /api/upload-file` / `GET /api/attachments/{id}/download`。
   - **高精度增量同步接口**（默认开启 `FF_LOCAL_SEARCH_INDEX=true`，`featureflags/keys.go:33-37`）：
     - `GET /api/search-index/manifest`（拿 PostgreSQL `pg_current_snapshot()` 初始游标）→ `GET /api/search-index/snapshot`（首次分页全量）→ `POST /api/search-index/changes`（传游标拿精确变更的 `issues`/`comments`/`projects` 及**删除墓碑 `deleted`**，`handler/search_index.go:216-247`）。若自部署实例显式关了该开关导致 404，可平滑降级至 `/ws` + `GET /api/issues?sort=updated_at&direction=desc`。
   - **并发冲突与防重放**：
     - Issue 修改走请求体 **`expected_revision`** 与 **`description_base_revision`**（冲突返回 409，`handler/issue.go:3899,4268-4277`；注意 HTTP `ETag`/`If-Match` 仅限默认关闭的 `/v1/*` Plugin API）。
     - 评论新建原生支持 **`Idempotency-Key` Header**（7 天幂等回放并响应 `Idempotent-Replayed: true`，绝不重复触发 `@mention`）。
3. **实时推送与出站 Webhook 现状**：
   - 支持非浏览器原生客户端连接 **`GET /ws?workspace_id=<uuid>`**：建连首帧发 `{"type":"auth","payload":{"token":"mul_..."}}` 收到 `auth_ack` 即实时接收 `issue:*`、`comment:*`、`task:*`、`pull_request:*` 事件；亦可按 `scope: "task"` 订阅具体运行流（`hub.go:811-1122`）。
   - Multica **无通用用户可配的出站 Webhook**（仅入站 Webhook 与默认关闭的 Plugin Event Hook），因此 RedWhisk 应采用 **“`/ws` 实时接收 + 断线后 `/api/search-index/changes` 对账”**。
4. **Daemon 运行时协议（若要把实时流、Squad 与手机端接进来）**：
   - `POST /api/daemon/register`：注册 `daemon_id`、`device_name` 与本机 `runtimes`；注意服务端对非 `qoder_cloud` 的 `runtime.type` **无硬编码白名单拒绝**（`handler/daemon.go:791-822,913-926`），但为让 Multica Web/Mobile UI 正确显示模型图标与模型列表，建议按底层实际引擎注册标准名（`claude`、`codex`、`opencode` 等），通过 `device_name: "RedWhisk (<hostname>)"` 区分；
   - `GET /api/daemon/ws` + 15s 心跳（超 150s 判离线）；服务端发 `daemon:task_available` / `daemon:task_supplement_available`；
   - `tasks.claim`（WS RPC 优先、HTTP 降级）返回完整 `Task` 上下文、`dispatched_at`（CAS 世代）、以及为本轮签发的 **`mat_` Task Token**（完成即吊销）；
   - `POST /api/daemon/tasks/{id}/prepare-lease`（准备超 15s 续租，防 90s 超时回收）→ `POST .../start`（携带 `capabilities: ["task-supplement-v1"]` 声明支持 Steer）；
   - 运行期：每 150ms 批刷 `POST .../messages`（Web 与 iOS 客户端立刻可见工具调用流！）、每 5s 查 `GET .../status` 感知云端取消、响应 Steer `supplements/claim`、`POST .../usage`、结束调 `POST .../complete`（或 `/fail`）。**注意：`CompleteTask` 若无发评会兜底发 1 条摘要评论，但推进 Issue 状态（如转 `in_review`）与挂接 PR 需在结束前由 Agent 用 `mat_` 或 RedWhisk 显式调用 API 更新**。

```mermaid
sequenceDiagram
    participant MC as "云端 Multica (Web / Mobile / 飞书 / Squad)"
    participant WS as "Multica API & WS (/ws & /api/daemon/ws)"
    participant RW as "RedWhisk 桌面端 (Rust 桥接层 + 本地 Worktree)"
    participant AG as "本地 Agent (Claude / Codex / OpenCode)"

    Note over MC,RW: "方案 A: Issue 适配器模式 (全周期本地主导)"
    WS-->>RW: "1. /ws 推送或 /search-index/changes 拉取云端 Issue & 评论"
    RW->>AG: "2. 开发者在 RedWhisk 本地 Worktree 选单启动 Agent"
    AG-->>RW: "3. 本地完成开发、Diff 审阅与测试"
    RW->>WS: "4. 完工调 PUT /api/issues/{id} (expected_revision) + POST comments (Idempotency-Key) + PR"

    Note over MC,RW: "方案 B: Daemon Runtime 接入模式 (云端派单 + 手机实时盯盘)"
    RW->>WS: "1. 注册为 Runtime (claude/codex) 并保持 /api/daemon/ws 长连"
    MC->>WS: "2. 团队/手机端/Squad Leader 指派或 @RedWhiskRuntime"
    WS-->>RW: "3. 推 daemon:task_available → RW tasks.claim 拿 Task + mat_ Token"
    RW->>AG: "4. 自动建/复用本地 Issue & Worktree 拉起引擎"
    AG-->>RW: "5. 流式事件每 150ms 转换 POST /daemon/tasks/{id}/messages"
    WS-->>MC: "6. 云端 Web + iOS App 实时看到每步工具调用; 手机可发 Steer 插话"
    RW->>WS: "7. 完工上报 /usage + /complete + 更新状态/PR"
```

### 7.2 方案 A vs 方案 B 源码级评估对比

| 评估维度 | 方案 A：Forge / Issue 同步适配器模式 | 方案 B：Local Daemon / Runtime 接入模式 |
| --- | --- | --- |
| **需要修改 Multica 服务端源码吗？** | **不需要（0 改动）** | **不需要（0 改动）** |
| **核心工作机制** | 把云端 Multica 视作继 GitHub/GitLab 后的第三个远端 Issue 源，拉回本地 SQLite、在本地选单开跑、完工写回结果 | RedWhisk Rust 后台充当 Multica Daemon，将本地支持的 Agent 注册上去，接收云端派单并 150ms 实时上送流式日志 |
| **Multica 端身份归属** | 回写评论与状态更新归属为 **`member`（人类）** | 完整归属为 **`agent`**，拥有独立执行日志页、Context Receipt 与 Token 费用统计 |
| **手机端 / 飞书实时观看与 Steer** | ❌ 仅完工后看到一条总结评论 | ✅ **完整支持**：Multica Web/iOS App 实时看流式进度，并可远程发 Steer 插话 |
| **融入 Multica Squad / Stage / Workflow** | ❌ 无法被 Squad Leader 或 Autopilot 自动唤醒调度 | ✅ **完整融入**：Multica 拆子票派发给你的 RedWhisk Runtime 执行 |
| **防反向误触发风险** | ⚠️ 若云端 Issue 当前 Assignee 恰好是 Multica 自己的云 Agent，你回写评论可能误唤醒对方；接入接管时建议先改 Assignee 为当前人类或约定标签过滤 | ✅ 天然由 Multica 调度器统一锁单与发单，不存在重复抢单 |
| **工程复杂度与状态协调** | **低（1–2 周）**：直接扩展 RedWhisk 现有同步与写回流 | **中（3–4 周）**：需处理双向生命周期隔离（区分“云端受托 Session”与“本地自主 Session”）、项目路径自动匹配与每 5s 取消轮询 |

### 7.3 RedWhisk 侧接入 Multica 必须解除的架构硬编码清单

在具体改造 RedWhisk 前，本次源码核查揭示了一个**关键架构事实**：RedWhisk 当前把 **Git 代码宿主（Forge：GitHub/GitLab，负责从 `git remote` 识别并管理 PR/MR）** 与 **远程 Issue 源（Issue Tracker）** 混为同一套字段和枚举！而在云端 Multica 场景下，**代码仓库仍在 GitHub/GitLab（PR 也在 GitHub/GitLab），只有 Issue 来自 Multica**。

因此必须先做一次小而干净的**职责拆分（解耦 `GitForgeHost` 与 `IssueTrackerProvider`）**，并解除以下全仓硬编码点：

1. **SQLite Schema CHECK 约束与字段限制**（需新增 Migration）：
   - [0059_project_forge_host.sql](../../src-tauri/migrations/0059_project_forge_host.sql#L2-L3)：`projects.forge_host IN ('github', 'gitlab', 'other')`（仅管代码宿主即可）；
   - [0060_project_issue_source_settings.sql](../../src-tauri/migrations/0060_project_issue_source_settings.sql#L24-L28)：`project_forge_connections.provider IN ('github', 'gitlab')`、`auth_kind IN ('cli')`（Multica 需允许 `provider = 'multica'`、Token/PAT 凭据存储引用、以及绑定 `multica_workspace_id` / `multica_project_id` / `base_url` 而不依赖 `git remote`）；
   - [0061_issue_external_refs.sql](../../src-tauri/migrations/0061_issue_external_refs.sql#L7) & [0064_issue_external_ref_recovery.sql](../../src-tauri/migrations/0064_issue_external_ref_recovery.sql#L6)：`issue_external_refs.provider IN ('github', 'gitlab')`；且注意 `external_number INTEGER NOT NULL`（Multica 展示类似 `MUL-123` 的字符串 identifier 时，需存解析序号或增加可空 `external_identifier TEXT` 展示字段）；
   - [0065_change_requests.sql](../../src-tauri/migrations/0065_change_requests.sql#L4) 保持仅 `'github' | 'gitlab'` 不变（PR/MR 仍在 Git 宿主）。
2. **Rust 类型、Remote 探测与“二选一默认落 `gh`”高危陷阱**：
   - [project_issue_source.rs](../../src-tauri/src/types/project_issue_source.rs#L111-L131)：`enum ForgeProvider { Github, Gitlab }`；
   - [forge.rs](../../src-tauri/src/git/forge.rs#L15-L55) & [issue_source.rs](../../src-tauri/src/features/project/issue_source.rs#L98-L145)：强依赖从 `git remote` 自动推导与执行 `gh`/`glab auth status`；
   - [cli.rs](../../src-tauri/src/features/issue/github_issue_mirror/cli.rs#L15-L105)：多处写成 `if provider == "gitlab" { ... } else { "gh" ... }`——**新增第三个 provider 时极易漏改并悄悄调用 `gh` 命令！**必须全部改成穷举 `match`；
   - 其余必须扩展为穷举 `match` 的模块：[port.rs](../../src-tauri/src/features/issue/github_issue_mirror/port.rs#L2-L179)（`RemoteIssueState` 仅 `Open|Closed`，接入 Multica 需扩展映射其 `status_category` 与 `parent_issue_id`）、[sync.rs](../../src-tauri/src/features/issue/github_issue_mirror/sync.rs#L74-L84)、[remote_timeline.rs](../../src-tauri/src/features/issue/remote_timeline.rs#L51-L60)（`reject_unknown_provider`）、[writeback_store.rs](../../src-tauri/src/features/issue/completion/writeback_store.rs#L84-L110)、[sync_delete_host.rs](../../src-tauri/src/features/issue/sync_delete_host.rs#L59-L85)、[host_attachment.rs](../../src-tauri/src/features/issue/host_attachment.rs#L74-L95)、[host_attachment_body.rs](../../src-tauri/src/features/issue/host_attachment_body.rs#L63-L76)、[remote_create.rs](../../src-tauri/src/features/issue/remote_create.rs#L119-L124)、[unavailable_recovery.rs](../../src-tauri/src/features/issue/unavailable_recovery.rs#L101-L180)。
3. **前端生产代码硬编码点（共 12 处文件）**：
   - [issue-source-commands.ts](../../src/features/settings/issue-source-commands.ts#L7)（`ForgeProvider` union）、[settings-issues-connection-card.tsx](../../src/features/settings/settings-issues-connection-card.tsx#L29)、[settings-issues-panel.tsx](../../src/features/settings/settings-issues-panel.tsx#L130)、[settings-issues-completion-card.tsx](../../src/features/settings/settings-issues-completion-card.tsx#L48-L50)、[issue-connection.ts](../../src/features/issues/issue-connection.ts#L11)、[issue-mirror-fields.ts](../../src/features/issues/issue-mirror-fields.ts#L84)、[issue-sync-toolbar.tsx](../../src/features/issues/issue-sync-toolbar.tsx#L82-L84)、[linked-issue-delete-dialog.tsx](../../src/features/agents/session-pane/linked-issue-delete-dialog.tsx#L11-L17)、[create-project-dialog.tsx](../../src/features/project/create-project-dialog.tsx#L53)、[app.tsx](../../src/app/app.tsx#L313-L314)、[use-single-window-project-sync.ts](../../src/app/single-window/use-single-window-project-sync.ts#L191)。

### 7.4 推荐实施路线：Phase 1（方案 A）→ Phase 2（叠加方案 B 形成双模）

- **Phase 1（1–2 周，优先上线）**：完成「Git Forge vs Issue Source」解耦与上述硬编码清理，落地 **方案 A（`MulticaIssueAdapter`）**。用户只需在设置页填入内部 Multica 地址、Workspace 与 `mul_` PAT，即可自动增量同步（`/ws` + `/api/search-index/changes`）云端 Issue 与评论，保留本地 Worktree/Diff/Skill 完整体验，并在完成后自动带 `expected_revision` 和 `Idempotency-Key` 回写云端状态、交付摘要与 PR 链接。
- **Phase 2（3–4 周，进阶能力）**：在 Phase 1 之上打开可选开关 **「将本机作为 Multica 执行节点上线」（方案 B Bridge）**。RedWhisk 后台用同一把 `mul_` PAT 连上 `/api/daemon/ws`，立即获得**团队成员从云端/飞书/iOS 手机派单给你的本地 RedWhisk、在手机上实时看每步工具调用、并在途中 Steer 纠偏**的完整多端协同体验。

---

## 八、RedWhisk 综合演进路线图与优先级矩阵

结合贵团队**“内部云端使用 Multica 协作 + 日常开发深度依赖 `skills`（Matt Pocock 流程）+ 希望逐步打通多 Agent Team 与手机端同步”**的明确诉求，建议按如下 4 个阶段推进（同时顺带前置清理 [2026-12-05 调研](./2026-12-05-t3code-capabilities-and-single-window-redesign-research.md) 已定位的 `replay/` 冗余拷贝磁盘泄漏）：

| 阶段 | 优先级 | 核心建设项 | 主要技术来源 / 依据 | 预期解决的核心痛点 |
| --- | --- | --- | --- | --- |
| **Stage 1：底座松绑与内部云端连通**（1–2 周） | **P0** | 1. 解除 `0026` 唯一索引与 `IssueWorktreeOccupied`，实现 **Issue 1:N Session + 同 Worktree 引用计数复用**；<br>2. 修复远程评论拉取断链与 `replay/` 泄漏；<br>3. 解耦 `GitForgeHost` vs `IssueSource`，落地方案 A **Multica Issue 适配器**（含 `mul_` PAT、`expected_revision`、`Idempotency-Key`）。 | 本仓架构核查 + Multica API 契约 + [2026-12-04 调研](./2026-12-04-agent-issue-update-and-comment-workflow-research.md) | 彻底解决同 Worktree 不能开多会话/切模型的结构阻断；立即打通从内部云端 Multica 拉单、本地跑完写回的日用闭环。 |
| **Stage 2：原生 Handoff 与 `skills` 工作台化**（2–3 周） | **P0** | 1. 落地 [2026-12-07 调研](./2026-12-07-t3code-composer-command-syntax-and-skill-loading-research.md) 的 Skill 索引与跨 Provider 归一化，引入 Orca **三层版本自对齐内置指南**；<br>2. 工作台原生 **「Handoff / Prototype 绕行 / Return Handoff」** 动作（预算裁剪 + 隔离快照文件 + 自动注入 `suggested skills` + Smart Zone 提醒）；<br>3. 落地 **`redwhisk issue/ticket` 薄 CLI + Socket IPC**，打通 `skills` 锚点写透（脱离 `git origin` 限制）；<br>4. 上线 **Context Receipt** 与 **Skill Carryover（压缩后自动回注）**。 | Matt `handoff` + `skills/` + `t3code` + `orca` + `thinkrail` + `routa` | 消除手动 `/handoff`、手动重开会话贴路径、模型切来切去不生效及压缩后忘规范的日常痛点，实现同一 Worktree 多模型顺滑交接。 |
| **Stage 3：多 Agent Team、父子 Issue 与方案 B 协同**（3–4 周） | **P1** | 1. 在 `issues` 增加 **`parent_issue_id` + `stage`**，支持 Stage 并行与阻塞；<br>2. 引入**事件驱动唤醒队列（严禁轮询）**：子票结束 `child_done` 自动唤醒主 Agent 验收 + **子代理提问先冒泡主 Agent 代答**（`DelegatedTaskQuestion`）+ `mutation_receipts` 幂等与嵌套深度锁；<br>3. 上线 **Annotate AI Diff** 批量批注闭环与追问队列失败暂停；<br>4. 叠加 **Multica 方案 B（Daemon Bridge）**：开启后直接用 Multica iOS App 与飞书实时看执行流、中途 Steer 并融入 Squad 调度。 | Multica (`parent_issue_id`/`stage`/`child_done`/Squad 熔断) + Orca (`orchestration` 反轮询) + `routa` (写验分离) + `t3code` | 实现“主 Agent 交互拆子票 → 多模型串并行干活 → 事件自动唤醒主 Agent 验收 → 跨阶段推进”完整 Agent Team 闭环，并先借 Multica 获得手机端实时监控。 |
| **Stage 4：RedWhisk 原生手机端同步闭环**（3–4 周） | **P2** | 1. 在 Rust 后端落地 **E2EE v2（X25519 + HKDF + 方向双密钥 + 递增计数 AES-GCM）+ Cloudflare DO 盲中继（休眠 `HostRelay` + 池化 `SpliceRelay`）**；<br>2. 先用响应式 Web/PWA 提供移动端看流/审批/发追问（带 `clientOperationId` + `InputAck` + 窗口流控），后续升级极薄原生壳 + 独立 APNs/FCM Push 网关与动态 Bundle 下发。 | Orca (`cloud/` + `mobile/` + `e2ee v2`) + `paseo` 双轨回补 | 不依赖云端 Multica 时，本地独立任务与任意项目也能实现安全可控的手机实时盯盘、语音/文字追问与离桌权限审批。 |

### 明确不建议做的事项（防过度设计边界）
- ❌ **不做重型自建 SaaS 多人后台 / Yjs 实时富文本协同服务端**：团队协作与多成员协同编辑器直接交给云端 Multica。
- ❌ **不做可视化节点连线拖拽 DAG 画布**：对 Coding Agent 编排而言，`parent_issue_id` + `stage` + `blocked_by` 远比连线画布更轻量、Agent 更容易精准读写维护。
- ❌ **不做无熔断的自由多 Agent 群聊**：一旦引入多 Agent 自动互 `@`，必须像 Multica `direct` 模式一样强制限制连续往返轮数与日上限，并具备一键紧急截断（Stop）和升级给主 Agent/人类的兜底。
- ❌ **不从桌面端自己双轨弹手机本地+Push 双重通知、也不将其他 CLI 账户级数据库路径直接传给 Handoff**：严格遵循 Orca 已踩坑验证的安全与通知边界。
