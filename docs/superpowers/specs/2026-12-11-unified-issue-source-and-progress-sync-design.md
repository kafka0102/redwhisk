# 统一 Issue 来源、进展回写与本地/远程互推：抽象与逻辑设计

> 日期：2026-12-11（2026-12-12 五轮原型定案收口：固定 7 阶段与全局裁剪、全宽 PR 列表→详情、全站统一「返回」、详情纯状态下拉与评论头像、单 Agent 技能与标签多关联排序、执行工作区与 Multica+LoopForge 融合流）
> 状态：已确认并拆解为 10 任务分步实施计划 → [Agent Team 工作台 10 任务实施计划](../plans/agent-team-workbench/README.md)；最终交互原型归档见 [Agent Team 工作台交互原型](./agent-team-workbench-prototype/index.html)。
> 背景：总架构已确认为「Session 原子 + Issue 锚点 + 可选 Run」（见 [Multica 与 LoopForge 对比](../../survey/2026-12-11-multica-vs-loopforge-comparison-and-hybrid-design.md)）。本文细化其中「Issue」这一层：GitHub / GitLab 的 Issue、Multica 的任务都统一成我们的 Issue，只是来源不同；工作流每一步能以评论回写进展；看板能处理远程 Issue；本地 Issue 能推到远程并关联。
> 本文**建立在现有实现之上**，不推翻它：
> - 设计与现状基线：[远程 Issue 与 PR/MR 工作台设计](./2026-10-31-remote-issue-and-pr-workbench-design.md)（两条状态轴、来源模式、编号与身份、写回、冲突与删除）
> - 现有代码：[`ForgeIssuePort`](../../../src-tauri/src/features/issue/github_issue_mirror/port.rs)、[同步](../../../src-tauri/src/features/issue/github_issue_mirror/sync.rs)、[看板](../../../src-tauri/src/features/issue/github_issue_mirror/board.rs)、[远程创建](../../../src-tauri/src/features/issue/remote_create.rs)、[完成写回](../../../src-tauri/src/features/issue/completion/writeback.rs)、[远程时间轴](../../../src-tauri/src/features/issue/remote_timeline.rs)、[失联恢复](../../../src-tauri/src/features/issue/unavailable_recovery.rs)
> - 现有表：[0061 外部引用](../../../src-tauri/migrations/0061_issue_external_refs.sql)、[0062 远程评论](../../../src-tauri/migrations/0062_issue_remote_comments.sql)、[0063 完成写回](../../../src-tauri/migrations/0063_issue_completion_writeback.sql)、[0064 引用恢复](../../../src-tauri/migrations/0064_issue_external_ref_recovery.sql)
> - Multica 写回的接口事实与防误触发红线：[2026-12-10 Multica 流程集成调研 §四](../../survey/2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md)；执行期评论策略：[2026-12-04 执行期更新 Issue 与评论调研](../../survey/2026-12-04-agent-issue-update-and-comment-workflow-research.md)

---

## 一、现状盘点：已有什么，缺什么

| 能力 | 现状 | 缺口 |
| --- | --- | --- |
| 远程 Issue 进本地 | ✅ GitHub/GitLab 经 `gh`/`glab` 增量镜像为本地 Issue（`source=remote`）；按范围/标签/指派过滤；看板有来源筛选；远端关闭/重开有明确状态规则 | 仅 `github`/`gitlab`；**没有 Multica** |
| 身份与关联 | ✅ `issue_external_refs`：`(provider, host, repo, external_number)` + `external_id`，`issue_id` 为主键 | **一个 Issue 只能有一条关联**；`provider` 被 CHECK 限定为 github/gitlab |
| 在远程新建 | ✅ 新建时选「远程」会在宿主创建并落本地镜像 | **本地已存在的 Issue 不能「推到远程并关联」** |
| 回写 | ✅ 仅完成时：合并到 base 则关闭远端；PR 合并后关闭；回写交付摘要评论 | **没有执行期进展回写**；现有交付评论管道已于 2026-08 停用，完成评论回写实际空转（见 2026-12-04 调研 §结论 2） |
| 远程评论读取 | ⚠️ 表与 upsert 已有，时间轴会合并展示 | 生产同步**未拉取**远程评论/事件（2026-12-04 调研已指出）；仅在 `unlink` 时落入 |
| 失联/删除 | ✅ `unavailable`、保留为本地、移除关联、重试 | 需推广到多来源 |
| 发送可靠性 | ⚠️ 写回靠完成流程里的 `WritebackBook` 记账 | **没有通用的「待发送队列」**，进展回写不能阻塞工作流，也不能丢 |

结论：**读侧基本齐了，写侧与多来源是新增的主体。** 设计目标是把现有零散能力收成一套抽象，而不是另起炉灶。

---

## 二、核心抽象

### 2.1 五个概念

| 概念 | 一句话 | 对应现有 |
| --- | --- | --- |
| **Issue** | 我们的本地事实源，唯一的工作单元台账；`source` 只说明**它从哪来**（`local` / `remote`） | `issues` |
| **Tracker** | 一个外部追踪系统实例：`github` / `gitlab` / `multica`，加上实例地址（host 或服务器 URL） | `provider` + `host` |
| **IssueLink（关联）** | 本地 Issue 与某 Tracker 上某个远端条目的绑定，带**角色**、同步策略、版本水位、状态 | 现 `issue_external_refs`（泛化） |
| **TrackerPort（适配器）** | 对 Tracker 的统一能力接口，带**能力声明**；各 Tracker 各一个实现 | 现 `ForgeIssuePort`（扩展） |
| **ProgressEvent / Outbox** | 工作流或会话产生的「进展事实」，经**待发送队列**可靠投递到各个 Link | 新增 |

### 2.2 关系图

```mermaid
flowchart LR
    subgraph Local["本地事实源 (SQLite)"]
        I["Issue<br/>source: local | remote"]
        C["本地评论 issue_comments<br/>kind: user / agent / progress / delivery"]
        R["Workflow Run / Session"]
    end
    subgraph Link["关联层"]
        L1["IssueLink #1<br/>role=origin · GitHub #128"]
        L2["IssueLink #2<br/>role=mirror · Multica MUL-12"]
    end
    subgraph Adapters["TrackerPort 适配器"]
        A1["GitHub (gh → HTTP)"]
        A2["GitLab (glab → HTTP)"]
        A3["Multica (REST + PAT)"]
    end
    OB["Outbox<br/>待发送队列"]
    R -- "ProgressEvent" --> C
    C -- "fan-out" --> OB
    OB --> L1 --> A1
    OB --> L2 --> A3
    A1 -- "拉取 + 增量" --> I
    A3 -- "拉取 + 增量" --> I
    I --- L1
    I --- L2
```

三条原则：

1. **本地先落、远端后发**：任何进展先写本地评论/动作（时间轴立刻可见），再由 Outbox 异步投递；网络故障不影响工作流。
2. **来源只决定默认行为，不决定能力**：同一个 Issue 的看板、详情、工作流、进展回写对 `local / GitHub / GitLab / Multica` 一视同仁，差异由适配器的**能力声明**吸收。
3. **同步不覆盖本地工作流状态**（沿用既有原则）：远端只能通过明确规则改本地状态；本地的工作流状态永远是本地事实。

---

## 三、IssueLink：把「一条引用」泛化为「多条、有角色的关联」

### 3.1 字段

| 字段 | 说明 |
| --- | --- |
| `issue_id` | 本地 Issue |
| `tracker_kind` | `github` / `gitlab` / `multica` |
| `tracker_instance` | GitHub/GitLab 为小写 host；Multica 为服务器 URL 规范化 |
| `scope` | GitHub/GitLab 为 `owner/repo`（或 GitLab 项目路径）；Multica 为 `workspace_id` + 可选 `project_id` |
| `external_id` | 稳定 ID（跨重命名） |
| `external_key` | 人类可读键：`#128` / `MUL-12`；界面带来源前缀显示（`GH #128`、`GL #7`、`MUL-12`） |
| `external_url` | 网页地址 |
| `role` | `origin`（Issue 从这里来）/ `published`（本地推过去的）/ `mirror`（同一事项在另一个系统的镜像） |
| `remote_lifecycle` | 归一化的远端生命周期类别：`unstarted` / `started` / `done` / `closed`（GitHub/GitLab 只会落在 `unstarted`（open）与 `closed`），并保留原始状态字符串 `remote_status_raw` |
| `remote_revision` | 版本水位：`updated_at` + ETag（GitHub/GitLab），或 Multica 的修订号/游标 |
| `text_sync` | 正文同步方向：`pull`（远端为准，沿用现状）/ `manual_push`（本地为准，用户显式推）/ `none` |
| `progress_mode` | 进展投递方式：`card` / `card_plus_milestones` / `append` / `off` |
| `capabilities_snapshot` | 探测到的能力（能否写、能否改评论…）与权限，写失败时降级 |
| `sync_status` | `synced / stale / error / unavailable / read_only / kept_local / unlinked`（在现有取值上新增 `read_only`） |
| `last_error`、`synced_at` | 沿用 |

唯一约束沿用：同一 Tracker 的同一远端条目，在一个项目里只能关联到一个本地 Issue；一个本地 Issue 对同一 Tracker **至多一条**关联（避免歧义）。

### 3.2 角色与行为

| 角色 | 产生方式 | 默认 `text_sync` | 默认 `progress_mode` | 完成写回 |
| --- | --- | --- | --- | --- |
| `origin` | 从远端导入 | `pull` | `card_plus_milestones` | 按项目开关：合并后关闭远端 / PR 合并后关闭 / 交付摘要评论（沿用） |
| `published` | 本地「推到远程」 | `manual_push` | `card_plus_milestones` | 同上 |
| `mirror` | 在第二个 Tracker 上登记镜像（如 GitLab 的 Issue 同时在 Multica 上有任务） | `none` | `card` | 仅在项目开关打开时 |

> **多关联放在数据模型里，UI 先只开放一条主关联 + 可选一条 Multica 镜像。** 因为你们的真实场景很可能是「代码与 Issue 在 GitLab/GitHub，团队任务看板在 Multica」，一个 Issue 同时挂两个系统是常态而不是例外。

### 3.3 迁移策略（expand → contract）

- 新建 `issue_links`，用现有 `issue_external_refs` 回填（`role=origin`，镜像字段原样搬运），旧表在若干版本内保留并双写，之后收缩。
- 不改写既有迁移；现有的 `unavailable` / `kept_local` / `unlinked` 语义原样保留。
- SQLite 无法直接修改主键，所以用「新表 + 回填」而不是就地改 `issue_external_refs`。

---

## 四、TrackerPort：统一能力接口与能力声明

在现有 `ForgeIssuePort` 上扩展，保持「CLI 适配先行、HTTP 后置」的原则（见 2026-10-31 设计 §7）。

### 4.1 接口

| 能力 | 方法（概念） | GitHub | GitLab | Multica |
| --- | --- | --- | --- | --- |
| 身份 | `viewer()` | `gh api user` | `glab api user` | `GET /api/me`（`mul_` PAT） |
| 列表（增量） | `list_issues(scope, since)` | `gh issue list` / API `since` | `glab issue list` / `updated_after` | `GET /api/issues` + 变更游标 |
| 读取 | `get_issue(key)` | `gh issue view` | `glab issue view` | `GET /api/issues/{id}` |
| 新建 | `create_issue(draft)` | `gh issue create` | `glab issue create` | `POST /api/issues` |
| 改状态 | `set_state(target)` | `close` / `reopen` | `close` / `reopen` | `PUT /api/issues/{id}`（带显式 `assignee_type`，见 §七） |
| 改正文/标题 | `update_fields(patch, expected_rev)` | `gh issue edit` | `glab issue update` | `PUT` + `expected_revision` |
| 读评论/事件 | `list_comments(since)` / `list_events(since)` | `gh issue view --json comments` / timeline | notes / state events | `GET .../comments` |
| **发评论** | `post_comment(body, idem_key)` | `gh issue comment` | `glab issue note` | `POST .../comments`（`Idempotency-Key`） |
| **改评论（原地更新）** | `edit_comment(id, body, expected_rev)` | `PATCH /repos/{o}/{r}/issues/comments/{id}`（经 `gh api`） | `PUT /projects/:id/issues/:iid/notes/:note_id`（经 `glab api`） | `PUT /api/comments/{id}` |
| 置顶评论 | `pin_comment(id)` | ✗ | ✗ | ✓ |
| 父子关系 | `set_parent(child, parent)` | 近期有 sub-issues，按实测 | 仅 Epic/关联 | ✓（`parent_issue_id` + `stage`） |
| 评论长度上限 | `max_comment_chars` | 65,536 | 约 1,000,000 | 65,536 |

> GitHub/GitLab 的「改评论」接口来自两家官方 REST 文档，Multica 的 `PUT /api/comments/{id}` 已在 2026-12-10 调研中核实。**所有 CLI 开关与字段以实测 fixture 为准**（沿用既有硬约束：不靠字符串猜输出、版本差异进能力探测）。

### 4.2 能力声明

适配器返回一份 `TrackerCapabilities`，上层据此**降级而不是报错**：

| 能力位 | 含义 | 缺失时的降级 |
| --- | --- | --- |
| `can_write` | 当前账号有写权限 | 链接置为 `read_only`，进展只落本地并在界面提示「未同步到远端」 |
| `can_edit_comment` | 能改自己发的评论 | 进展卡退化为 `append`（每次追加新评论，节流合并） |
| `can_pin_comment` | 能置顶 | 不置顶，靠固定标记识别 |
| `supports_custom_status` | 有自定义状态列（Multica） | 只用 open/closed 两态 |
| `supports_parent_child` | 有父子 | 子 Issue 仅在本地建立关系，远端以描述里的链接表达 |
| `rate_limit` | 限流信息 | 退避（沿用 `min(2^n·30s, 30min)`） |

---

## 五、状态归一化

沿用既有的「两条状态轴」，加上**第三条：投递状态**。

| 轴 | 取值 | 事实源 | 谁能改 |
| --- | --- | --- | --- |
| ① 本地工作流状态（固定 4 必选 + 3 全局可裁剪） | `planning`（待规划，可裁剪）/ `backlog`（待办，必选）/ `running`（进行中，必选，唯一 AI Agent 处理阶段）/ `review`（待验收，必选）/ `blocked`（已阻塞，可裁剪，位于已完成前）/ `completed`（已完成，必选）/ `cancelled`（已取消，可裁剪） | 本地 | 引擎（`running` 内流转与跑完推进至 `review`）、完成/取消流程、用户 |
| ② 远端生命周期 | 归一化为 `unstarted / started / done / closed`，保留原始值 | 各 Tracker | 宿主用户；RedWhisk 的显式写回 |
| ③ 投递状态 | 每个 Link 上的 Outbox 积压/失败/最近成功时间 | 本地 | 引擎自动 |

> 工作流不再包含 `待规划 / 待办 / 待验收 / 已完成 / 已取消` 步骤，仅编排进入 `running`（进行中）后的节点流水线；全局设置 `Issue 看板` 控制 `planning`、`blocked` 与 `cancelled` 的启用/隐藏（关闭 `planning` 或 `blocked` 时存量卡片需批量移入 `backlog`）。

远端 → 本地的规则沿用 2026-10-31 设计 §4.6，对 Multica 只需把 `done`/`closed` 类别视同 GitHub 的 `closed`、`unstarted/started` 视同 `open`。

本地 → 远端（写回）的目标映射可配置，默认：

| 本地事件 | GitHub / GitLab | Multica |
| --- | --- | --- |
| 停留在 `planning`（待规划） | 不改状态（可选 `triage`/`planning` 标签） | `triage`（或映射为 `backlog`） |
| Run/会话开始（进入 `running`） | 不改状态（可选加标签） | `in_progress` |
| 工作流跑完进入 `review`（待验收） | 不改状态 | `in_review` |
| 本地完成（合并到 base） | 关闭 | `done` |
| 本地完成（开 PR） | 不关闭，记录 PR 链接；PR 合并后关闭 | `in_review`，附 PR；合并后 `done` |
| 本地退回待办 | 重开（若曾由我们关闭） | `todo` |
| 本地取消（`cancelled`） | 关闭（GitHub 优先传 `state_reason: not_planned`） | `cancelled` |

注：本地执行取消（`cancelled`）时同时终止在途 Run/Session 并按完成/取消流决定 worktree 清理策略；推送或改状态时 `Assignee` 始终保持人类负责人（不指派给 Agent），天然对齐 Multica 红线 #1 与 #2。

Multica 的自定义状态通过「状态映射」配置（本地固定阶段 → 工作区里的状态键），映射不到时只写评论不改状态。

---

## 六、进展回写：工作流的每一步如何变成评论

### 6.1 ProgressEvent

由引擎与会话层产生的事实，**不直接决定评论长什么样**：

| 事件 | 触发 | 携带 |
| --- | --- | --- |
| `run_started` / `run_finished` | Run 启动 / 终态 | 流程名、版本、模板、结论 |
| `node_started` | 节点开始 | 节点名、角色、第几次尝试 |
| `node_succeeded` / `node_failed` | 节点终态 | 摘要、产物清单、耗时、Token（可选） |
| `node_skipped` | 节点被跳过 | 原因 |
| `gate_waiting` | 停在人工关口 | 要确认什么、可用动作 |
| `gate_decided` | 人工通过/补充重跑/退回 | 决定与批注 |
| `rework` | 打回上游 | 目标节点、第几次、原因摘要 |
| `child_issue_created` | 创建子 Issue | 子 Issue 链接 |
| `plan_revised` | 流程热更新/计划修订 | 版本变化 |
| `session_turn_completed` | 直接模式下一轮结束 | 交付摘要（复用现有 TurnCompleted 订阅点） |

> 直接模式（单会话）也产生进展：`session_turn_completed` 经同一条管线回写，所以**这套机制对「Issue + 单会话」同样有用**，不依赖工作流引擎。

### 6.2 渲染：进展卡（Progress Card）

核心设计：**进展卡是一条「本地评论」**（`issue_comments` 增加 `kind = progress` 与 `run_id`），本地时间轴把它渲染成可原地更新的卡；每个 Link 各有一条对应的远端评论，由 Outbox 保持同步。

一张卡的内容（Markdown，固定模板，版本号递增）：

```text
> 🤖 RedWhisk 自动更新 · 本评论由 RedWhisk 维护，请勿手动编辑
<!-- redwhisk:progress run=<run-id> v=<n> -->

**流程**：通用后端交付 v3　**状态**：进行中（实现 · 第 2 次）
| 步骤 | 执行者 | 状态 | 说明 |
| --- | --- | --- | --- |
| 需求定型 | 需求分析师 | ✅ 已完成 | 结论：… |
| 方案设计 | 架构师 | ✅ 已完成 | |
| 开发实现 | 后端工程师 | ⏳ 进行中 | 已打回 1 次：评审发现… |
| 独立评审 | 评审员 | ⏸ 等待 | |
| 人工验收 | — | ⏸ 等待 | **需要你确认** |
**交付**：PR #45 ｜ **耗时** 37 分钟
```

规则：

- **每个 Run 一张卡**，一个 Issue 多个 Run 就有多张卡（对应多条泳道）。
- 卡首行固定声明身份并带**隐藏标记**（`<!-- redwhisk:progress run=… v=… -->`），用于：断点后在远端找回这条评论、避免把它当成人的评论再导入、识别被谁改过。
- 正文上限按最小的 Tracker 取（保守 8000 字符），超限则折叠历史步骤并给出本地跳转提示。
- **不暴露本地路径、令牌、会话内部 ID**；详细级别可配：`brief`（只显示阶段）/ `normal`（默认）/ `verbose`（含摘要与产物）。

### 6.3 投递策略

| `progress_mode` | 行为 | 适用 |
| --- | --- | --- |
| `card` | 每个 Run 一条评论，事件发生时**原地更新** | 想保持评论区干净 |
| `card_plus_milestones`（默认） | `card` + 在**需要人关注**的时刻**另发一条新评论**：停在人工关口、打回超限、Run 结束、需要补充信息 | 评论编辑**不会触发通知**，所以需要人介入的事件必须追加新评论 |
| `append` | 每个事件追加一条新评论（节流合并） | 平台不支持改评论时的退路 |
| `off` | 不回写 | 敏感项目 / 离线 |

- 节点可单独设置 `report`：`none`（不进卡）/ `card`（默认）/ `comment`（该节点的**结论**单独发一条评论，如「需求定型」结论、「评审」报告）。这满足「每一步都能通过评论发回进展」，同时避免刷屏。
- 子 Issue 创建时，父 Issue 的卡里放子 Issue 链接与阶段；Multica 上同步建子 Issue（仅作展示，不指派 Agent）。

### 6.4 Outbox：保证可靠、可恢复、不重复

新增 `issue_sync_outbox`（概念字段）：

| 字段 | 说明 |
| --- | --- |
| `link_id`、`issue_id` | 目标 |
| `op` | `post_comment` / `edit_comment` / `set_state` / `create_issue` / `update_fields` / `set_parent` |
| `payload_json` | 请求体 |
| `idempotency_key` | 稳定幂等键：`(run, node, event, version)` 派生；Multica 用 `Idempotency-Key` 头，GitHub/GitLab 靠标记 + 先查后写 |
| `coalesce_key` | 合并键：同一张卡的多次更新只保留最新一次 |
| `status` | `pending / sending / sent / failed / dead` |
| `attempts`、`next_attempt_at`、`last_error` | 退避重试（沿用 `min(2^n·30s, 30min)`，手动重试清零） |

处理规则：

1. **每个 Link 内串行，Link 之间并行**；同一 Link 上同一张卡的更新**合并**（只发最新渲染），避免几十次编辑。
2. **先本地、后远端**：事件先写本地评论与 `issue_actions`，再入队；入队与本地写入**同一事务**，崩溃不丢。
3. **发送前核对**：`edit_comment` 带 `expected_rev`；远端 404（评论被删）→ 重建一条新卡并更新记录的远端评论 ID（旧标记保留以便识别）；权限不足 → 链接转 `read_only`，队列暂停并提示。
4. **反回灌**：同步拉取远端评论时，带 RedWhisk 标记的评论**不当作用户评论导入**，只用来校对「我们发过什么」。
5. **不阻塞工作流**：引擎永远不等待 Outbox；失败只在 Issue 上显示「N 条进展未同步」徽标与重试入口。
6. **本地到远端的映射表**：`issue_comment_remote_posts(comment_id, link_id, remote_comment_id, last_synced_hash, remote_rev)`，一条本地评论可对应多个 Link 上的多条远端评论。

### 6.5 Multica 的专项约束（沿用 2026-12-10 调研的四条红线）

1. Issue 的指派**不指向 Agent/Squad**，保持未指派或人类成员。
2. 项目绑定了 `IssueWorkflow` 时，改状态必须**显式传 `assignee_type`/`assignee_id`**，旁路自动交接。
3. 发/改评论一律带 `suppress_agent_ids`，或以 `/note` 开头（改评论同样会触发 Agent，必须同样处理）。
4. 统一卡片头标明「RedWhisk 同步汇报」，与人工讨论区分。

---

## 七、看板：远程 Issue 与本地 Issue 同台处理

### 7.1 项目级「来源」配置：从单一模式到多来源

现状：`issue_source_mode`（local/remote/mixed）+ 一个 Forge 连接。目标：**一个项目可启用多个来源**。

新增 `project_issue_sources`（概念）：

| 字段 | 说明 |
| --- | --- |
| `project_id`、`tracker_kind`、`tracker_instance`、`scope` | 哪个系统、哪个仓库/工作区项目 |
| `enabled` | 是否参与看板与同步 |
| `sync_scope` | 拉取范围：指派给我 / 全部 open / 按标签 / 全量（沿用）；Multica 增加「某项目」「某状态」 |
| `interval`、`create_default`、写回开关、`progress_mode` 默认值 | 沿用并泛化 |

兼容：现有项目的 `issue_source_mode` 等列映射为一条 `project_issue_sources` 记录；`local` 模式 = 没有启用任何远程来源；`mixed` = 至少一个启用来源且保留本地新建。

### 7.2 看板卡片的统一投影

所有来源的 Issue 用同一个卡片结构，差异只在徽标：

| 区域 | 内容 |
| --- | --- |
| 标题行 | 来源前缀键（`#12` / `GH #128` / `GL #7` / `MUL-12`）+ 标题 +（`All` 态项目圆点）+ 更新时间 |
| 泳道 | **单项目与 `All` 视图统一**：按全局启用的固定 4～7 个 Issue 阶段分列（`待规划[可选] / 待办 / 进行中 / 待验收 / 已阻塞[可选] / 已完成 / 已取消[可选]`），支持**看板 / 列表**双模式；列头仅展示阶段点、阶段名与计数（不显示`人工`/`AI Agent`）；「进行中」卡片内嵌当前执行方式与进度（如 `Code Review · 4/6`） |
| 顶栏与入口 | 顶部移除独立 `Pull Requests` Tab 与来源筛选条，仅保留**同步状态 + 刷新按钮**、搜索框、**看板/列表切换**、**`+ 新建 Issue`** 以及最右侧 **PR 图标按钮**（点击进入 PR 视图）；Issue 卡片不再渲染「需介入」角标或入口 |
| 附加 | 标题下展示正文首行摘要、标签（带工作流联动）、关联 PR 徽标、`backlog` 状态提供直接启动按钮 |

- **按项目聚焦**：看板不再额外渲染「全部/仅本地/GitHub/GitLab/Multica」过滤芯片条，直接复用顶栏项目选择器做作用域切换。
- **跨项目 `All` 视图**沿用现有跨项目看板，Issue 仍属于它所在的项目；Multica 的工作区项目通过「项目映射」落到某个 RedWhisk 项目。
- **在看板里「接单」**：对远程 Issue 直接「启动小队工作流」或「启动单 Agent」，进展默认回写到它的 `origin` 链接，不需要先转成本地 Issue。
- **详情与执行解耦**：Issue 详情页不嵌入 Team 聊天室，仅保留标题、标签、正文 Markdown、追加在正文下方的评论与进展流，以及跳转到「执行」页对应条目的入口（无论是小队任务还是单 Agent 任务，均在「执行」页统一交互与审批）。

### 7.3 编号与身份

延续既有决定：`issues.number` 仍是本地内部编号（worktree 命名、附件目录依赖它）；远端身份由 `(tracker_kind, instance, scope, external_id)` 判定；界面一律带来源前缀显示远端键。Multica 的 `MUL-12` 是其工作区前缀 + 序号，同样只作展示键。

---

## 八、本地 Issue 推到远程并关联

### 8.1 三个操作

| 操作 | 说明 |
| --- | --- |
| **推送（publish）** | 把本地 Issue 在某个 Tracker 上创建出来并建立 `role=published` 关联 |
| **关联（link）** | 把本地 Issue 与**已存在**的远端条目绑定（粘贴 URL 或从候选列表选择） |
| **解除 / 保留为本地** | 沿用现有语义；对 `published` 角色解除后远端条目保留，仅断开关联 |

### 8.2 推送流程（防重复、可恢复）

```mermaid
sequenceDiagram
    participant U as 用户
    participant S as IssueService
    participant D as SQLite
    participant O as Outbox
    participant T as TrackerPort

    U->>S: 推送 Issue 到 GitHub/Multica（预览后确认）
    S->>S: 规范化标题/正文（附件、本地令牌、标签映射、指派映射）
    S->>D: 写 Link(role=published, state=creating, client_token)
    S->>O: 入队 create_issue（payload 含 client_token 标记）
    O->>T: create_issue(draft + 隐藏标记)
    alt 成功
        T-->>O: 远端 ID / 键 / URL
        O->>D: 补全 Link（state=synced），记录首个 remote_revision
        O->>D: 把已存在的本地评论按设置选择性补发
    else 崩溃/超时
        O->>T: 按 client_token 搜索是否已创建（先查后写）
        T-->>O: 已存在则认领；不存在则重试
    end
```

要点：

- **先落 Link、后发请求**，请求体里带隐藏 `client_token`；崩溃恢复时先按标记搜索，避免重复创建。
- **预览确认**：推送前展示将发送的标题、正文、标签、指派；本地附件按既有 `host_attachment` 规则处理（超限或不支持则以文字说明）。
- **默认不回灌历史评论**；可选「同时补发进展卡」。推送后工作流进展按 `progress_mode` 回写。
- **目标选择**：来自项目启用的来源；Multica 还需选择目标项目与（可选）父 Issue。

### 8.3 关联已有远端条目

- 校验：存在、有权限、**未被本项目其他本地 Issue 占用**（唯一约束）。
- **正文冲突**：二选一并写入 `text_sync`——「以远端为准」（拉取覆盖本地，沿用现状）或「以本地为准」（本地保留，之后 `manual_push`）。不做静默合并。
- 关联后立即做一次拉取，以建立 `remote_revision` 水位与评论/事件时间轴。

### 8.4 正文编辑与 `manual_push`

沿用 2026-12-04 调研的结论：**写透（先写远端，成功后同笔更新本地）**，并带 `expected_rev`；水位不一致时不覆盖，提示「远端有更新」，让用户选择拉取或强制推送。`text_sync=pull` 的链接，本地编辑给出明确提示：下次同步会被远端覆盖，并提供「改为以本地为准」的开关（这正是现状里「本地改了会被悄悄覆盖」的缺口，见 2026-12-04 调研）。

---

## 九、同步（拉取）：多来源统一调度

| 项 | 规则 |
| --- | --- |
| 触发 | 沿用：Issues 页激活 + 窗口可见 + 开启同步；定时（默认 90 秒，最小 60）+ 手动；Multica 用其变更游标做增量 |
| 并发 | 单个来源同一时刻最多一个同步请求；全局最多两个适配器并发 |
| 评论/事件 | **补上生产路径的远程评论与事件拉取**（现状缺口），带标记的我方评论只校对不展示为人工评论 |
| Upsert | 沿用「同步只改允许改的字段」：远端文本在 `pull` 下覆盖；工作流状态按 §五 规则；`unavailable` 与 `kept_local` 不更新 |
| 失败 | 退避；凭据过期/CLI 缺失/离线/限流分别给出可操作提示（沿用 `ForgeIssueError` 分类，新增 Multica 的鉴权与权限错误） |
| 凭据 | GitHub/GitLab 继续复用 CLI 登录态；**Multica 的 `mul_` PAT 需要安全存储**（系统钥匙串），不进 `app_preferences` 明文，也不暴露给 Agent |

---

## 十、与工作流、会话的接缝

1. **工作流引擎只发 ProgressEvent**，不知道任何 Tracker；Issue 层订阅并渲染、入队。直接模式的会话同理（订阅 `TurnCompleted`）。
2. **「执行」工作区、卡片对齐与待确认提醒**：原「会话」页命名为「执行」（侧栏不占行展示大标题），左侧 48px 主导航「执行」图标角标展示需用户确认的任务数，并在左栏对应卡片上呈现低调**银白色**从左到右扫光直至点击处理。左侧卡片三行左侧 `15px` 垂直对齐（第 1 行三色类型图标+项目名 / 右置时间；第 2 行状态点+纯实际标题；第 3 行当前 Agent 真实品牌矢量图标 + 单 Agent/对话展示 worktree 或小队展示「阶段 · 截断 worktree」 / 最右 `#ID`）。`All 项目` 点击 `+` 先选项目再建对话，具体项目直接新建。中间区统一采用「纯标题栏 + 拆分动作按钮 + 多 Tab 栏 + 统一 Composer（`+` 号附件、Agent/模型切换、带信号柱图标推理等级低/中/高/极高）」，小队默认 Tab 升级为 **Multica + LoopForge 融合流**（运行中流式输出与 `↳ 插话 / ✓ 已读取`、阶段完成原地折成 1 行分隔条 + 干净结论 + 头部 `📄` 开独立 Tab）。最右侧固定 38px 窄工具图标列（任务信息 / 代码目录 / 变更 / 小队成员或 Subagent）。详情页顶栏仅留常驻纯状态下拉（含「已取消」），取消独立取消与顶栏推送按钮（「关联远端」收进右侧卡片），评论与动态每条左侧带人/Agent/系统头像；PR 改为全宽列表 → 详情页，全站返回按钮统一为纯「返回」。启动弹窗精简为「小队工作流 / 单 Agent」双模式（小队默认折叠分阶段模型覆盖，单 Agent 恢复技能选择），并按 Issue 标签多关联的工作流/技能顺序优先排前、默认命中首项。
3. **完成写回**：现有 `WritebackBook`（关闭、交付摘要）先保持不动；工作流的最终结论作为 `run_finished` 里程碑评论投递。待 Outbox 稳定后，再把 `close`/`comment_summary` 迁成 Outbox 操作，统一重试与记账。
4. **子 Issue**：本地创建 → 若父 Issue 有链接且能力允许，则在同一 Tracker 上建子 Issue 并关联（`role=published`）；不支持父子的 Tracker 用描述链接表达。
5. **Skill / 平台工具**：Agent 需要读写 Issue 时，经平台工具通道（薄 CLI / hook socket）走**同一套 IssueService**，由 Rust 后端执行 Link 与 Outbox 逻辑，凭据不出后端；这也修复「历史评论管道停用后写回空转」的问题。

---

## 十一、异常与边界

| 情形 | 处理 |
| --- | --- |
| 远端删除 / 权限被撤销 | 标记 `unavailable`，不自动删；沿用三个动作（保留为本地 / 移除关联 / 重试）；Outbox 暂停该 Link |
| 进展卡被远端删除 | 下次更新重建一张并替换记录的远端 ID |
| 进展卡被人手动编辑 | 下次更新覆盖；卡首行已声明「请勿手动编辑」；评论讨论请另发 |
| 同一事项在两台机器上都跑 | 标记里含 Run ID；第二台发现已有同标记评论时认领而不重复创建（有限度，需搜索评论） |
| 远端仓库重命名/迁移 | `external_id` 不变，更新 `scope` 与 URL |
| GitHub 的 PR 混入 Issue 列表 | 继续过滤 `pull_request` |
| 评论过长/限流 | 折叠历史、合并更新、退避 |
| 无写权限 | `read_only`：进展仅本地，界面明确提示，不静默丢弃 |
| 离线 | 入队；恢复后按序补发，卡片只发最新版本 |

---

## 十二、数据模型汇总（草案）

| 变更 | 说明 |
| --- | --- |
| `issue_links`（新） | 见 §3，取代 `issue_external_refs` 的单条绑定；回填后双写、再收缩 |
| `project_issue_sources`（新） | 多来源配置，兼容旧项目设置 |
| `issue_sync_outbox`（新） | 待发送队列 |
| `issue_comments`（扩展） | `kind` 增加 `progress`；`run_id` 可空 |
| `issue_comment_remote_posts`（新） | 本地评论 ↔ 各 Link 远端评论映射 |
| `issues.source` | 保持 `local / remote`，语义为**来源**；关联信息在 `issue_links`；`status` 固定为 `planning / backlog / running / review / blocked / completed / cancelled`（由全局看板设置裁剪展示列），工作流当前节点由活跃 `workflow_runs` 派生；补充 `assignee_member`（人类负责人）与 `team_id` |
| `app_preferences`（扩展） | 全局看板阶段裁剪开关（`enable_planning_stage`、`enable_blocked_stage`、`enable_cancelled_stage`） |
| `agent_teams` / `workflow_definitions`（新） | **纯全局**小队与仅编排「进行中」的流水线定义（含节点类型 `interactive / agent / script / approval`、小队成员绑定、`rejectTo` 与 `max_reworks`） |
| 不改 | `issue_remote_comments` / `issue_remote_events`（继续用于展示远端评论与事件）、完成写回表 |

---

## 十三、分阶段落地（统一收口至 10 任务实施计划）

> **最终拆解入口**：与 Agent Team 工作台整体联动后的 10 任务执行顺序、前后承接关系与逐条 GitHub Issue 见 **[Agent Team 工作台 10 任务实施计划](../plans/agent-team-workbench/README.md)**（其中本设计覆盖范围主要落在任务 01 缺陷修复、任务 05 看板/PR/详情、任务 09 `issue_links`/`TrackerPort`/Outbox 以及任务 10 Multica 适配器）。以下保留 T0–T4 轨道划分作域内模块参考：

| 阶段 | 内容 | 独立价值 | 粗估 |
| --- | --- | --- | --- |
| **T0 抽象重构** | `TrackerPort` 扩展（能力声明、发评论/改评论）；`issue_links` 回填与双写；`project_issue_sources` 兼容层；补上远程评论拉取 | 不改行为，打好地基；远程评论时间轴首次可用 | 2–3 周 |
| **T1 进展回写（GitHub/GitLab）** | ProgressEvent → 本地进展卡 → Outbox → 远端卡；`card_plus_milestones`；直接模式的 `TurnCompleted` 先接入 | **不依赖工作流引擎即可交付**：单会话 Issue 也有进展回写 | 3 周 |
| **T2 推送与关联** | 本地 Issue 推送、关联已有、正文冲突策略、`manual_push`、预览与幂等恢复 | 本地任务能进团队系统 | 2–3 周 |
| **T3 Multica 适配器** | 基于 `keyring` 抽象 `SecretStore`（`KeyringSecretStore` / `InMemorySecretStore`）、`ureq` REST 客户端、`Workspace -> Project` 两级映射、游标增量拉取、状态映射、进展卡 `PUT` + 置顶、防误触发四条红线与设置页多来源 UI（`CreateProjectIssuesStep` 维持简洁单来源） | 团队 Multica 联动 | 3 周 |
| **T4 看板多来源投影** | 多来源统一进入看板投影并以来源图标/徽标区分（遵循五轮交互原型定案，不恢复看板顶部来源筛选芯片条与「需介入」标记，聚焦范围统一走顶栏项目选择器）、Outbox 积压展示与重试 | 远程 Issue 同台处理 | 与 T1–T3 并行穿插 |

与工作流路线的关系：**T0、T1 可与「角色 + 技能」阶段并行，不必等 Run 引擎**；工作流引擎上线后只需把节点事件接入 T1 已有的管线。

---

## 十四、验收要点（节选）

- 同一 Issue 关联 GitHub 与 Multica 时，工作流每个节点事件在两边各只出现**一张**原地更新的进展卡；断网后恢复只补发最新版本。
- 推送本地 Issue 中途崩溃重启，不会在远端产生重复条目。
- 无写权限的仓库：进展仅本地保存并有明确提示，工作流不受影响。
- 带 RedWhisk 标记的评论不会被同步为用户评论，也不会触发循环。
- 远端关闭/重开、失联、重命名按既有规则处理，对 Multica 同样生效。
- Multica 回写不触发其 Agent/Squad（四条红线均有独立测试）。
- 多来源 Issue 统一进入看板投影并以平台来源图标（GitHub / GitLab / Multica `MUL`）区分，不恢复看板顶部来源筛选芯片条与「需介入」角标（遵循 [2026-12-10 方案 §0.3 / §0.4](./2026-12-10-agent-team-feasibility-and-preliminary-proposal.md) 五轮定案，统一通过顶栏项目选择器聚焦；`TrackerPort` 已泛化为 `issue_ref: &str` 适配非数字外部 ID，且 Multica 同步仅写 `issue_links` 不双写 `issue_external_refs`）。

---

## 十五、待你确认

1. **多关联进数据模型**，UI 先开放「一条主关联 + 可选一条 Multica 镜像」？（推荐：是）
2. **进展卡默认 `card_plus_milestones`**（原地更新 + 需要人的时刻追加新评论）？（推荐：是）
3. **节点可单独设置 `report`**（none / card / comment）以控制哪些步骤发独立评论？（推荐：是，默认 card）
4. **推送后正文以本地为准、仅手动推送**，`origin` 保持以远端为准？（推荐：是）
5. **Multica PAT 存系统钥匙串**，不进 `app_preferences`？（推荐：是）
6. **T0/T1 与「角色 + 技能」并行启动**，不等工作流引擎？（推荐：是）
7. 远端评论回复**不作为**人工关口的入口（MVP）？（推荐：是，避免双入口）

## 十六、未核实项

- GitHub/GitLab 「改评论」在 `gh`/`glab` CLI 的具体用法（`gh issue comment --edit-last` 仅能改最后一条）：设计假定用 `gh api` / `glab api` 直接调 REST，需实测并沉淀为 fixture。
- GitHub sub-issues 与 GitLab Epic 的 API 可用性随版本变化，需能力探测。
- Multica 的变更游标接口细节取自既有调研，未重新实测；Multica 评论上限、`Idempotency-Key` 保留期沿用 2026-12-10 调研结论。
- `issue_links` 双写期间的并发与一致性策略需要在拆票时单独设计与测试。
- **待排查实测缺陷（生产代码 Bug，非原型问题）**：用户实测在 RedWhisk 内创建 GitHub Issue 且同步提示完成后，切换至全局 `All` 项目看板仍看不到该非本地 Issue（单项目视角外合并展示丢失）。后续立项需优先联调 [SingleWindowGlobalIssuesBoard](../../../src/app/single-window/single-window-global-issues-board.tsx) 与 [cross_project_board.rs](../../../src-tauri/src/features/issue/cross_project_board.rs)，排查 `hidden_in_all`、跨项目合并分页截断与同步刷新事件触发链路。
