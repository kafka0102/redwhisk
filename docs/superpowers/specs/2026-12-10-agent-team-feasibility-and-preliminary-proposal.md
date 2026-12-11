# Agent Team 可行性评估与初步方案

> 设计日期：2026-12-10（补充 2026-12-11：LoopForge 与框架调研、三项补充需求）
> 定位：面向架构拍板与后续 GitHub Issue 拆解的**初步方案**，不是最终设计；偏差在开发中回写本文与 ADR。
> 配套调研：[Agent Team 调研](../../survey/2026-12-10-agent-team-skill-workflow-space-and-mira-research.md)；前置基线：[Multica/Orca 多 Agent 调研](../../survey/2026-12-08-multica-orca-agent-team-and-handoff-research.md)、[Multica 流程集成与调度调研](../../survey/2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md)。
> 工作量估算均为**粗估**，仅用于排序与拍板，不作承诺。
>
> **2026-12-11 修订（已合并三份后续调研的已确认结论）**：[LoopForge 深度调研](../../survey/2026-12-11-loopforge-deep-dive-research.md)、[Multica × LoopForge 对比与融合设计](../../survey/2026-12-11-multica-vs-loopforge-comparison-and-hybrid-design.md)、[统一 Issue 来源与进度同步设计](./2026-12-11-unified-issue-source-and-progress-sync-design.md)。**冲突时以修订后的正文为准**；原稿中被取代的设计在对应小节以「修订」标出。要点见下节 §0。

---

## 0、修订总览（2026-12-11）

| # | 原稿 | 修订后（已确认） | 影响章节 |
| --- | --- | --- | --- |
| 1 | 一切走 Run，Issue 启动即进入工作流 | **Session 为原子、Issue 为锚点、Run 为可选**：`execution_mode = direct`（默认，单 Agent 会话，等同现状）`| workflow`；两个方向的桥（会话→SOP、SOP→会话）都要有验收 | §3.0、§3.3、§四 |
| 2 | 模板 + 槽位 + Team 三层间接 | MVP **不做 Team/槽位层**：节点直接绑定 Role Agent，项目级模板复制后裁剪；Team 作为后续把「一组绑定」打包复用的可选层 | §3.3、§3.5 |
| 3 | 组合节点（节点内子节点链） | 改为 **子工作流节点** + **交互节点**（真实 Session，人说「完成本阶段」才流转） | §3.3、§3.4 |
| 4 | 运行中改计划（插入/改绑/重排） | 降级：Run 启动时**冻结快照**；显式「更新到最新模板」；从某节点重跑；`@` 指令改未执行节点仍须人工确认 | §3.3、§3.6 |
| 5 | 按 Provider 写原生发现目录物化 Skill | **指针式优先**（Claude `--system-prompt-file` / `--plugin-dir` / `--setting-sources user` / `--strict-mcp-config`；Codex `-c developer_instructions` / `skills.config` / `mcp_servers`），写原生目录仅作兜底；私有控制目录；仅 worktree 模式 | §3.1 |
| 6 | 节点结论靠解析最后一条消息 | 节点终态通道：**每次调用独立的 stdio MCP `submit_gate_result`**（decision = pass / rework / fail / human）+ 结果文件；平台写操作（建子 Issue 等）走 hook socket / 薄 CLI，MCP 化后评 | §3.3、§3.6 |
| 7 | Retro 仅「用户触发聚合复盘」 | 拆两层：**流程级**（RunEval 式多维打分、一键应用建议）+ **环境级**（`retro`，用户显式触发）；内置评审节点必须带 `rejectTo` 自动返工（LoopForge 缺口） | §3.3、§3.8 |
| 8 | Issue 4 态由 Run 推导 | 维持 4 态；增加「需介入」聚合标记（等人工门禁、失败、同步异常），不新增状态值 | §3.3 |
| 9 | Multica 联动靠 Run 阶段钩子 | **统一 Issue 来源**：GitHub / GitLab / Multica / 本地 同为 Issue（`source` 不同）；`IssueLink` 多链接（`origin` / `published` / `mirror`）；进度经 Outbox 回写（进度卡 + 里程碑）；Multica **仅作同步面**，RedWhisk 不注册为其 Runtime | §3.10、§四 |
| 10 | 路线图 Phase 0–4 串行 | 新增 **T0–T4** 轨道（统一来源/进度）与 Role+Skill 并行；Run 引擎 MVP = 线性 + 人工门禁 + 返工 + skip，条件路由与汇合规则后置 | §四 |

---

## 一、背景与要解决的问题

RedWhisk 现在是「一个 Issue 对应一个 Agent Session」的本地工作台。要升级为能跑研发流水线的 **Agent Team**，需要同时解决下列问题：

| # | 问题 | 现状 |
| --- | --- | --- |
| 1 | Skill 只能本地加载，不能安装；Agent 运行时到哪找 Skill、会不会污染仓库说不清 | 仅扫描目录并存路径，见 [0029](../../../src-tauri/migrations/0029_saved_agent_skills.sql) |
| 2 | Agent 与 Skill 无关系，没有角色描述 | `agent_profiles` 只是 CLI 启动器，见 [agent_profile.rs](../../../src-tauri/src/types/agent_profile.rs) |
| 3 | 研发流程（需求澄清→原型→拆解→实现→评审→复盘）无法由多个 Agent 接力，也不能按场景裁剪 | 无工作流实体 |
| 4 | 流程节点要固定走不同 Agent，不同 Team 可裁剪节点（如无需 code review 就跳过） | 无 |
| 5 | 同一节点内可有多个 Agent 协作（开发=澄清+规划+实现+测试） | 无 |
| 6 | 人工要能 `@` 某个 Agent 做特殊处理：拆子 issue、动态调整流程 | 无 |
| 7 | 需要「团队聊天室」总览 + 能下钻到某 Agent 的真实 Session 交互 | 只有单 Session 视图 |
| 8 | 状态流转：澄清必须人工确认，拆解/实现/评审自动流转；Issue 状态固定 4 个 | `Backlog/Running/Review/Completed` 写死，见 [issue.rs](../../../src-tauri/src/types/issue.rs) |
| 9 | 多 Session 下 `retro` 只能看单个 session，存在盲区 | 见调研 §七 |
| 10 | 需要 Space（空间）概念：个人默认看全部项目，将来可分组、可接云端 | 仅平级 `projects` |
| 11 | 与团队 Multica 联动：澄清后建单、后续阶段回写同一 Issue | `issue_external_refs` 仅支持 github/gitlab |

---

## 二、总体可行性结论

**结论：可行，建议自研一个薄的工作流引擎，复用协议与既有资产，借鉴 LoopForge / Multica 的数据模型。**

### 2.1 为什么不直接用现成框架

调研（[§四、§五](../../survey/2026-12-10-agent-team-skill-workflow-space-and-mira-research.md)）的判断：

- **LoopForge**（最接近）是 Go + MySQL + Docker 的自托管服务端，与 RedWhisk「本地 Tauri + SQLite + 直接驱动 CLI Agent + 保留 TUI 交互」不同形态（MIT 许可，深入分析见 [LoopForge 深度调研](../../survey/2026-12-11-loopforge-deep-dive-research.md)，其中列出了对本方案的修订建议）。**借鉴模型，不引入代码**。
- **LangGraph / OpenAI Agents SDK / Google ADK / CrewAI / Microsoft Agent Framework** 是 Python 进程内的 LLM 编排，面向「自己调模型、自己的工具」；我们编排的是外部 CLI Agent 会话（各带 session、worktree、权限卡）。**借鉴语义，不引入运行时**。
- **Temporal** 需要独立服务端；**`graph-flow`** 社区小。均不适合本地桌面。
- **可直接复用**的是：Agent Skills 文件约定、ACP / MCP 协议、`petgraph` 之类图校验库、以及后续可评估的官方 `agent-client-protocol` Rust crate（与本次工作解耦，单独立项）。

| 借鉴项 | 来源 | 落点 |
| --- | --- | --- |
| 节点 `skipped`、汇合规则 `all_success` / `none_failed_min_one_success`、默认边、route 标签、退回时旧分支 stale | LoopForge | §3.3 |
| 暂停必须落库、副作用在恢复点之后/幂等 | LangGraph | §3.3 |
| handler 绑状态列、父子 Issue + stage 屏障、`child_done` 唤醒 | Multica | §3.3、§3.6 |
| Leader 只协调、花名册路由、硬熔断 | Multica Squad | §3.5 |
| 外层确定性流程 + 内层协作团队 | CrewAI | 总体架构 |
| Role 同时用于节点与子代理 | LoopForge | §3.2 |
| 交付回执 | Multica Context Receipt | §3.1 |

### 2.2 分维度评估

| 维度 | 可行性 | 可复用资产 | 主要难点 |
| --- | --- | --- | --- |
| Skill 安装与零污染物化 | 高 | `AgentSkillIndex`、扫描器、对账 | 各 Provider 发现目录差异；回滚 |
| Role Agent | 高 | `agent_profiles` 作为引擎层 | 常驻提示词注入通道（需统一到 Rust `agent/` 层） |
| 工作流引擎 + 节点—Agent 映射 | 高 | `TurnCompleted` 订阅点（[agent_event_broadcaster.rs](../../../src-tauri/src/agent/agent_event_broadcaster.rs)） | 状态机正确性、重启恢复 |
| 同节点多 Agent / 子 Issue | 中高 | worktree 管理 | worktree 引用计数、并行冲突 |
| 人工 `@` 指令与计划修订 | 中 | 本机 hook socket 通道 | 工具通道设计、防失控 |
| Team 聊天室 + Session 下钻 | 中高 | 单窗口工作台 | 信息架构与不冗余存储 |
| Space | 高（先做最小） | 项目列表与侧栏 | 避免打扰个人默认体验 |
| Multica 联动 | 高 | 既有调研的 REST 方案 | 防误触发、锚点持久化 |

**前置条件**：先松绑 `Issue 1:1 Session` 的硬阻断（唯一索引 [0026](../../../src-tauri/migrations/0026_agent_sessions_active_issue_unique_index.sql)、[service.rs](../../../src-tauri/src/features/agent_session/service.rs) 的 `AgentSessionAlreadyExists` 与 `onlyBacklogCanStart`、[launch.rs](../../../src-tauri/src/features/agent_session/launch.rs) 的 `IssueWorktreeOccupied`、[issue_repository.rs](../../../src-tauri/src/db/issue_repository.rs) 中按 issue 取 session 的子查询）。

---

## 三、模块方案

### 3.0 总体架构

```mermaid
flowchart TB
    subgraph Assets["资产层"]
        SK["Skill 包库<br/>(安装 + 本地扫描)"]
        RA["Role Agent<br/>(描述 + 引擎 + Skills)"]
        WT["Workflow 模板<br/>(节点 + 槽位)"]
    end
    TM["Agent Team<br/>槽位绑定 + 节点裁剪"]
    SK --> RA
    RA --> TM
    WT --> TM
    TM -->|"启动 Issue 时解析并快照"| RUN["Workflow Run<br/>节点状态机 (SQLite)"]
    RUN -->|"为节点开真实会话"| SES["Agent Session<br/>(现有 provider 层)"]
    RUN <--> ROOM["Team 聊天室<br/>事件 + 摘要 + 门禁"]
    ROOM -->|"下钻"| SES
    RUN -->|"阶段回写"| MUL["Multica 适配器 (可选)"]
```

> **修订（§0 #1）**：上图的 Run 是**可选层**。默认 `direct` 模式下 Issue 直接挂单 Agent Session（与现状一致）；用户给 Issue 选定工作流模板后才进入 `workflow` 模式。会话内可「提升为工作流」，工作流节点可「下钻成真实会话」。图中「Agent Team 槽位绑定」在 MVP 简化为节点直接绑定 Role Agent。

外层是**确定性的节点状态机**，内层是**真实 CLI Agent 会话**。Leader（一个 Role Agent）只在少数点上参与：澄清结束时给出「保留哪些可选节点」的计划建议、异常仲裁、处理人工 `@` 指令，**不逐步驱动主干**，避免每步都花一次 LLM 调用且结果不可复现。

### 3.1 Skill：本地加载 + 安装并存，零污染物化

- **双轨**：保留现有本地扫描；新增「托管安装」——来源支持 URL（GitHub 目录/仓库）、`.zip` / `.skill` 压缩包；校验路径穿越、大小与文件数上限，冲突策略 `fail / overwrite / rename / skip`（对齐 Multica）；落盘到 `~/.redwhisk/` 下的技能库目录并在 SQLite 记录元数据与内容哈希。
- **运行时物化**（回答「AI 去哪找 Skill」）：启动角色会话前，按该角色挂载的 Skill，生成**任务级物化**。

> **修订（§0 #5）**：下表为原稿方案，现调整为「**指针式优先**」——把 Skill 与角色指令放在 RedWhisk 私有控制目录，用各 CLI 原生的「指针」参数指向它（Claude：`--system-prompt-file`、`--plugin-dir`、`--setting-sources user`、`--strict-mcp-config`；Codex：`-c developer_instructions` / `skills.config` / `mcp_servers`，配合任务级 `CODEX_HOME`），不往仓库写 `.claude/skills` 之类目录；无指针能力的 Provider 才退回下表的写原生目录并配合防污染四件套。依据见 [LoopForge 深度调研](../../survey/2026-12-11-loopforge-deep-dive-research.md)。

| Provider | 物化方式 | 是否碰仓库 |
| --- | --- | --- |
| Codex | 任务级 `CODEX_HOME` 内的 `skills/` | 否 |
| Claude / OpenCode / Grok / Antigravity | 在该会话的 worktree 内写原生发现目录，撞名则改名后缀 | 仅在一次性 worktree 内 |
| DeepSeek Harness | 随 Provider 能力决定（方案阶段核查） | 待核 |

- **防污染四件套**（来自 Multica）：① 会话在独立 worktree 内运行；② 通过进程级 `GIT_CONFIG_*` 注入 `core.excludesFile`，不改仓库 `.gitignore`；③ 若需写入已跟踪的指令文件，用标记块 + `skip-worktree`，结束前精确还原；④ 若允许在主目录内直接运行，用「写入前不覆盖 + 清单回滚」。**默认只在 worktree 模式开放物化**，主目录模式先不做，降低风险。
- **交付回执**：每次启动记录各来源（角色指令 / Skill / 任务提示）的字节数、哈希、交付方式与是否被验证，解决「注入了但 CLI 没读」。
- 可选「导出到仓库 `.agents/skills`」作为显式动作，用户自愿提交。

### 3.2 Role Agent：描述、引擎、技能三层

保留现有 `agent_profiles` 作为**引擎层**（用哪个 CLI、什么模式、什么模型）。新增**角色层** Role Agent：

| 字段 | 说明 |
| --- | --- |
| 名称 / 头像 | 展示 |
| `summary` | 一句话职责，给 Leader 路由与团队花名册看 |
| `instructions` | 短而硬的角色指令，作为**常驻系统前缀**注入，不做成 Skill |
| 引擎引用 + 模型/推理强度覆盖 | 指向 `agent_profiles` |
| 挂载 Skills | 区分 `required`（强制物化并在指令中点名）与 `available`（可用） |
| 工具权限 | 例如评审角色只读 |
| 可委派角色 | 限定该角色（尤其 Leader）可调用哪些角色 |

同一个 Role 既可作为流程节点的执行者，也可作为聊天里被 `@` 的子代理（对齐 LoopForge）。

### 3.3 工作流引擎：模板、槽位、团队绑定、裁剪

> **修订（§0 #2、#3、#4）**：MVP 不做第 2 层 Team。节点直接绑定 Role Agent；项目级模板「复制后裁剪」（跳过 / 改绑 / 改门禁）。`composite` 节点改为 **子工作流节点**（引用另一模板，整体复用）与 **交互节点**（开真实 Session，用户确认「完成本阶段」后流转）。Run 启动时冻结快照，之后仅允许显式「更新到最新模板」或「从某节点重跑」。Run 引擎 MVP 能力：线性主干 + 人工门禁三动作 + 返工（`rejectTo` 必须是严格祖先）+ `skipped`；条件路由、汇合规则 `none_failed_min_one_success` 后置。节点终态通过 `submit_gate_result`（pass / rework / fail / human）上报。

原稿三层间接（保留作后续演进参考）：

1. **Workflow 模板**：节点 + 边。节点只写**槽位名**，不写具体 Agent。
2. **Agent Team**：槽位 → Role Agent 的绑定；节点级覆盖（启用/跳过、改绑）；指定 Leader 与默认引擎。
3. **Run**：启动 Issue 时按「节点覆盖 > 团队槽位绑定 > 项目默认 > 报错」解析，并把解析结果**快照**进 Run；之后模板或团队再改不影响在途 Run（对齐 LoopForge 复制副本、Multica 的 workflow 固定语义）。

**内置场景模板**（可复制后改）：标准研发、Bug 修复、调研；每个模板标注哪些节点 `optional`。

```mermaid
flowchart LR
    C["需求澄清<br/>(人工确认才流转)"] --> P{"需要原型?"}
    P -->|是| PR["画原型"]
    P -->|否 skipped| S
    PR --> S["拆解为 spec/tickets"]
    S --> D["开发 (组合节点)"]
    D --> R{"需要评审?"}
    R -->|是| CR["Code Review"]
    R -->|否 skipped| A
    CR -->|不通过, 退回| D
    CR --> A["验收 (人工)"]
    A --> E["完成"]
```

**节点类型**：`agent`、`composite`（组合）、`script`（确定性命令，如测试）、`human_gate`、`child_issues`（子 Issue 屏障）。

**门禁与流转**（借鉴 LoopForge/LangGraph/Multica）：

- 每个节点声明 `gate_mode`：`human_approval`（停泊等人）/ `auto_advance`（自动流转）/ `conditional`（按 route 标签或产物 JSON 字段分支）。
- 人工动作三种：**批准继续**、**补充上下文后重跑本节点**、**退回指定上游节点**。
- 被跳过的节点标 `skipped`；汇合默认「任一上游被跳过则不执行」，需要时选「至少一个成功且无失败」。退回或重跑时重新评估路由，旧分支结果标 `stale` 并从下游输入排除。
- **暂停与恢复必须落 SQLite**（等待人工、等待子 Issue 都是持久状态），重启后可恢复；节点恢复可能重执行，故副作用（建单、推送）需幂等键。
- 返工环路设上限（默认 3 轮），超限升级到人工。

**Issue 状态**（修订 §0 #8：保持 4 态，另加「需介入」聚合标记，不新增状态值）：保持现有 4 态作为**基础生命周期**（兼容全局看板、GitHub/GitLab 同步与完成写回流程），由 Run 推导——任一节点在跑→`running`，停在最终验收门禁→`review`，Run 结束→`completed`。Run 的阶段视图（Stepper）作为**另一层**展示，不替代 4 态。这样不必一次性重写所有依赖 `IssueStatus` 的代码。

### 3.4 同一节点内多 Agent 协作

> **修订（§0 #3）**：下表「组合节点」由 **子工作流节点 / 交互节点** 取代；其余两种模式不变。

三种模式，按场景选：

| 模式 | 适用 | 说明 |
| --- | --- | --- |
| **组合节点** | 开发 = 澄清→规划→实现→测试，顺序固定 | 节点内含子节点链，每个子节点有自己的槽位；共享同一 worktree 与节点级交接摘要；对外仍是一个节点（一个门禁/一次跳过） |
| **子 Issue** | 拆分后各自独立开发与验收 | 见 §3.6 |
| **Leader + 成员** | 节点内需动态分工 | 该节点的 Leader 角色在**同一会话内**把成员当子代理调用（上下文隔离、只回传摘要）；或用 `@` 委派；设轮数/次数硬熔断 |

默认推荐**组合节点**：可裁剪、可复现、成本可预期；Leader+成员留给确有动态需求的节点。

### 3.5 Team 路由：谁知道叫谁、谁能跳过谁

采用**混合路由**：

1. 主干与可选节点由**模板**确定（确定性）；
2. 需求澄清结束时，Leader 依据结论产出一份**执行计划确认卡**：列出将执行的节点、建议跳过的可选节点（如「无 UI 变更，跳过画原型」）及理由；
3. 人在人工门禁处确认或勾选调整，点 Go；
4. 之后严格按已确认计划自动流转，Leader 只负责异常仲裁与处理人工指令。

这样既用到 LLM 的判断力，又保证后续可复现、可审计。Leader 的花名册协议借鉴 Multica：只协调不干活、派完即结束本轮、每轮必须留下决策记录。

### 3.6 人工 `@` 指令：建子 Issue 与动态调整流程

在 Team 聊天室里 `@某角色` + 指令，产生一条 **Directive** 事件：引擎为该角色开一个会话，带上最小上下文包（Run 摘要、相关产物指针），并向它暴露一组**受控平台工具**：

| 工具 | 作用 | 护栏 |
| --- | --- | --- |
| 创建子 Issue | 指定标题、描述、模板、`stage`、可选依赖 | 子 Issue 是独立 Run；同 `stage` 并行，跨 `stage` 阻塞；父节点等待全部子 Issue 终态后唤醒验收 |
| 提议计划修订 | 在**未执行**节点上插入 / 跳过 / 改绑槽位 / 重排 | 不得修改已完成或进行中的节点（需走「退回」）；每次修订产生新版本号；默认要过人工确认，用户可对特定团队放开 |
| 查询 Run 状态 | 只读 | — |

- **工具通道**（修订 §0 #6：节点终态走每次调用独立的 stdio MCP，平台写操作仍走下述通道）：优先复用本机已有的 hook socket 与薄 CLI 思路（见 [2026-12-04 调研](../../survey/2026-12-04-agent-issue-update-and-comment-workflow-research.md)），由 Rust 后端执行写入，令牌与权限不经过 Agent；是否改为 MCP 服务在 Phase 3 评估。
- 子 Issue 并行需要 **worktree 引用计数与互斥**，这是 Phase 0 的前置改造。

### 3.7 交互：Team 聊天室 + 真实 Session 下钻

遵循 [design-guide.md](../../architecture-design/design-guide.md)（黑白灰、紧凑、无装饰、状态不能只靠颜色）。

- **Team 聊天室**（Issue 启动后进入）：顶部紧凑阶段步骤条；主体是统一消息流——Leader 的计划卡、各角色的阶段总结卡、人工门禁卡（批准/补充/退回）、流转与打回事件、人的 `@` 指令。
- **下钻**：点击任意角色卡或阶段，打开该角色**真实的** Agent Session（沿用现有 Session 视图，保留多轮交互、TUI/结构化两种形态）。早期需求澄清通常在此多轮对话；完成后点「完成本阶段」，生成结构化交接摘要回到聊天室，门禁卡出现等待确认。
- **数据归属**：工具调用流与日志留在 `agent_sessions` 与日志文件；聊天室只存协作事件、摘要与指向 Session 的指针，不复制内容。
- 对应 Mira「聊天不等于派活，每件活背后是真实会话」的做法；与 Multica 把一切挂评论流不同，满足「不要挂在评论里，也不想牺牲 Session 交互顺畅度」。

### 3.8 多 Session 复盘（Retro）

> **修订（§0 #7）**：复盘分两层——**流程级**（每个 Run 结束自动出多维评分与「一键应用」的流程改进建议，借鉴 LoopForge RunEval）与**环境级**（本节下述的 `retro` 聚合，仍由用户显式触发）。

- 平台为每个 Run 自动沉淀 Telemetry：各 Session 耗时、Token、打回次数与原因、失败形态、工具调用统计，并与 Run 关联。
- 验收后，由**用户显式触发**一次聚合复盘（尊重 `retro` 的 `disable-model-invocation`）：仅对高摩擦或返工的 Session 读取日志取证，汇总为去重的环境改进建议（导航、自动化检查、规范、AGENTS.md、工具经济性等 7 个维度），交用户确认。
- 不在每个 Agent 上各跑一次 `retro`（重复、缺跨 Agent 视角）。

### 3.9 Space：渐进扩展

- 新增 `spaces`，`projects` 增加归属字段；初始只有一个本地默认空间，**界面与现在完全一致**（`All` / 单项目）。
- 当存在 ≥2 个空间，或接入云端 / Multica 工作区时，顶部才显露「全部空间 → 空间 → 空间内项目」选择。
- 配置继承 `全局 → 空间 → 项目` 三层（Skill、Role、Team、模板可放在任一层）。
- `spaces` 预留 `kind`（本地 / 云端 / Multica 工作区）与远端绑定字段，本阶段不实现云端。

### 3.10 与团队 Multica 联动

> **修订（§0 #9）**：本节被 [统一 Issue 来源与进度同步设计](./2026-12-11-unified-issue-source-and-progress-sync-design.md) 取代并扩展为一般化抽象（`IssueLink` / `TrackerPort` / Outbox / 看板多来源投影）。下列条目作为 Multica 适配器的约束保留。

- **两级绑定**：项目 ↔ Multica 项目（首次自动探测，歧义时让用户选一次并缓存）；本地 Issue ↔ Multica Issue。
- 扩展外部引用以支持 `multica` provider，并持久化 Multica Issue ID、标识符、**进度卡评论 ID** 与最后同步 revision（现有 [0061](../../../src-tauri/migrations/0061_issue_external_refs.sql) 的 CHECK 只允许 github/gitlab，需迁移）。
- **时机**：需求澄清并经人工确认后，由 Rust 后端建单并置顶一张「进度卡」；之后每个阶段原地刷新同一张卡、关键结论追加楼中楼、结束时发结论评论并改状态。PAT 不暴露给 Agent。
- **防误触发 4 条红线**（来自既有调研）：不指派给 Agent；带 workflow 的项目写状态时显式传 `assignee_type`；评论一律带 `suppress_agent_ids` 或 `/note` 前缀；统一卡片头标明「RedWhisk 同步汇报」。
- **短期验证**：先用独立 Skill 跑通（1–2 天），中期沉淀为 Run 的阶段钩子。

---

## 四、分阶段路线图

> **修订（§0 #10）**：路线图并行化——T0（来源抽象重构）、T1（GitHub/GitLab 进度回写）与 Phase 1（Role + Skill）可同时起步，不等待 Run 引擎；Phase 2 的 Run 引擎按 §3.3 修订的 MVP 范围交付；T2（发布/关联）、T3（Multica 适配器）在 Phase 2 后接入；Phase 4 含 RunEval 与 Space。各轨道工期见统一来源设计 §十二。另需新增两项验收：**会话→SOP**（单会话提升为工作流）与 **SOP→会话**（节点下钻真实会话并返回）。

| 阶段 | 目标 | 核心交付 | 粗估 | 独立价值 |
| --- | --- | --- | --- | --- |
| **0 地基** | 松绑 Issue 1:1 Session | 会话与 Run 节点关联；worktree 引用计数；兼容旧数据（先扩展、后收缩迁移） | 2 周 | 一个 Issue 可有多个 Session |
| **1 Skill + Role** | 安装、物化、角色 | Skill 安装与哈希库；任务级物化与回滚；Role Agent 实体与设置页；交付回执 | 3 周 | 单角色即可用，Skill 可安装且不污染仓库 |
| **2 工作流 + Team MVP** | 固定模板跑通接力 | 模板（节点绑定 Role Agent，复制后裁剪）；Run 状态机与持久暂停；人工门禁三动作 + 返工 `rejectTo`；`submit_gate_result`；Team 聊天室与下钻；Issue 状态推导 + 需介入标记；会话↔SOP 双向桥 | 5 周 | 标准研发流程端到端 |
| **3 协作增强** | 子工作流/交互节点、子 Issue、`@` 指令 | 子工作流与交互节点；子 Issue + stage 屏障；Directive 与受控工具；计划修订版本化；熔断 | 4 周 | 拆分任务与动态调整流程 |
| **4 复盘 + Multica + Space** | 闭环 | Run Telemetry、RunEval 与环境级复盘；Multica 适配器（T3）；Space 最小实现 | 3–4 周 | 团队联动与空间分层 |

衔接约定的后续流程：**你确认本方案 → 创建总纲 GitHub Issue（引用已合入 base 分支的两份文档）→ 先产出交互原型 → 按阶段拆成多个子 Issue → 逐个走 `matt-dev-workflow` 实施**；实施中如与本文有偏差，同步回写本文与 ADR。

---

## 五、风险与护栏

| 风险 | 对策 |
| --- | --- |
| worktree 被误删或并行互相踩 | 引用计数；同 `stage` 并行各用独立 worktree；清理前核对引用 |
| Skill / 指令注入污染 `git status` | 默认仅 worktree 模式物化；进程级 excludes；结束清单式回滚；不做主目录模式 |
| 评审与实现死循环烧 Token | 返工上限 3 轮；Agent 间 `@` 的连发限流与乒乓熔断；超限升人工 |
| 向 Multica 写回误唤醒远端 Agent | 4 条红线；写回走 Rust 适配器而非 Agent |
| 动态改计划导致状态错乱 | 只改未执行节点；修订版本化；默认需人工确认；已执行节点只能「退回」 |
| 聊天室信息过载、与 Session 重复 | 聊天室只存摘要与指针；工具流只在 Session 内 |
| 与现有 4 态与 GitHub/GitLab 同步冲突 | 4 态保持为基础层，由 Run 推导；阶段视图独立 |
| 暂停态在重启后丢失 | 所有等待态落库；节点副作用带幂等键 |
| 许可证与依赖风险 | 不引入 LoopForge 代码；引入第三方库前核对许可证 |

---

## 六、决策（2026-12-11 全部确认）

> 下列 8 项均已按推荐项确认；后续补充确认见 [对比文档 §七](../../survey/2026-12-11-multica-vs-loopforge-comparison-and-hybrid-design.md) 与 [统一来源设计 §十五](./2026-12-11-unified-issue-source-and-progress-sync-design.md)。其中第 3 项（组合节点）已被 §0 #3 修订取代，第 5 项（工具通道）按 §0 #6 细化。

1. **自研薄引擎、不引入编排框架**（借鉴 LoopForge/Multica/LangGraph 语义）——是否同意？（推荐：同意）
2. **Issue 状态**：保持现有 4 态为基础层，工作流阶段作为另一层视图——是否同意？（推荐：同意；备选：直接改为可自定义状态，改动面大得多）
3. **同节点多 Agent 默认用组合节点**，Leader+成员与子 Issue 作为补充——是否同意？（推荐：同意）
4. **计划修订默认需要人工确认**，并只允许改未执行节点——是否同意？（推荐：同意）
5. **平台工具通道**：先复用本机 hook socket 与薄 CLI，MCP 留到 Phase 3 评估——是否同意？（推荐：同意）
6. **Skill 物化先只做 worktree 模式**，暂不支持在主目录内直接运行——是否同意？（推荐：同意）
7. **Space**：先只做数据模型与默认单空间，不做云端——是否同意？（推荐：同意）
8. **LoopForge**：不作为依赖；是否需要后续评估将它作为「远端执行后端」互通？（推荐：暂不）
