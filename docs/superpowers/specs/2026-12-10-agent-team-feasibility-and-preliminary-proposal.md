# Agent Team 可行性评估与初步方案

> 设计日期：2026-12-10（补充 2026-12-11：LoopForge 与框架调研、三项补充需求）
> 定位：面向架构拍板与后续 GitHub Issue 拆解的**初步方案**，不是最终设计；偏差在开发中回写本文与 ADR。
> 配套调研：[Agent Team 调研](../../survey/2026-12-10-agent-team-skill-workflow-space-and-mira-research.md)；前置基线：[Multica/Orca 多 Agent 调研](../../survey/2026-12-08-multica-orca-agent-team-and-handoff-research.md)、[Multica 流程集成与调度调研](../../survey/2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md)。
> 工作量估算均为**粗估**，仅用于排序与拍板，不作承诺。
>
> **2026-12-11 修订（已合并三份后续调研的已确认结论）**：[LoopForge 深度调研](../../survey/2026-12-11-loopforge-deep-dive-research.md)、[Multica × LoopForge 对比与融合设计](../../survey/2026-12-11-multica-vs-loopforge-comparison-and-hybrid-design.md)、[统一 Issue 来源与进度同步设计](./2026-12-11-unified-issue-source-and-progress-sync-design.md)；交互原型归档：[Agent Team 工作台交互原型](./agent-team-workbench-prototype/index.html)。**冲突时以修订后的正文为准**；原稿中被取代的设计在对应小节以「修订」标出。要点见下节 §0（含二轮与三轮原型评审确认的 Issue 固定 6 阶段、工作流仅编排「进行中」及「工作室」一级入口架构）。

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

### 0.1 二轮修订（2026-12-11，原型评审与 Multica 编排对比后已确认）

| # | 一轮口径 | 二轮修订（已确认） | 影响章节 |
| --- | --- | --- | --- |
| 11 | 节点直绑 Role（Role 写死引擎），MVP 不做 Team | **恢复小队（Team）层与三层解耦**：`智能体 (Agents，沿用现有配置，不指定模型) ← 小队成员 (Team Members，在小队内定义各角色成员并指定智能体、默认模型、技能、职责与权限) ← 工作流 (Workflows，绑定所属小队，步骤直选小队成员或人工)`；启动/执行时支持按 Provider 能力切换模型或临时改绑智能体 | §3.2、§3.3、§3.5、§四 |
| 12 | Issue 未区分人类负责人与执行者 | **负责人与执行者分离**：Issue `Assignee`（负责人）始终归「人」（本地可选，推远端明确指派给人类账号）；本地执行者（单 Agent `direct` 或工作流 + 小队）独立管理，互不覆盖 | §3.3、统一来源设计 §七 |
| 13 | Issue 固定 4 态且工作流与看板阶段脱节 | **底层 5 态类别 + 工作流阶段映射（取消独立全局状态库）**：补齐 **`cancelled`（已取消）** 终态（`backlog / running / review / completed / cancelled`）；工作流支持先列表后详情、按模板创建、步骤内置阶段名与 5 态归属类别；节点采用三选一交接（`不交接` / `交给小队成员` / `交给成员（人工）`）+ 流转与 `rejectTo` 打回；单项目看板按工作流阶段分列（拖拽/换列触发交接），`All` 跨项目视图按 5 大类别无损聚合 | §3.3、统一来源设计 §五/§七 |
| 14 | Team 聊天室中调度权归属不够显性 | **确定性引擎负责主干调度**：状态推进、阶段唤醒、打回与熔断始终由 Rust 确定性工作流引擎执行；Leader 为小队可选项（无 Leader 同样完整自动流转），仅负责澄清裁剪建议、人工 `@` 指令与异常仲裁 | §3.5 |
| 15 | 智能体引擎与角色混在同一设置页 | **Settings 分组调整**：`全局`（通用设置 / 个人资料 / 项目管理 / 智能体 / 技能 / 标签，标签可选关联工作流）、`任务编排`（小队 / 工作流）、`项目`（项目常规 / Issue 与完成）、`其他`（关于）；不拆独立角色库与状态库 | §3.2、§3.3 |

### 0.2 三轮修订（2026-12-11，确立「个人 · 本地 · 全局」工作台定位与三项重构，已确认）

> **产品总定位**：RedWhisk 是**个人的、本地的、全局的 AI 研发工作台**——本地默认即用户本人使用（不做多人指派选择器与团队权限管理，仅推送远端 Tracker 时按个人资料映射 Assignee）、以本机 CLI 与 SQLite + worktree 闭环为主体、核心 AI 资产（智能体 / 小队 / 工作流）与看板裁剪均为全局统一配置。

| # | 二轮口径 | 三轮修订（已确认，取代二轮冲突项） | 影响章节 |
| --- | --- | --- | --- |
| 16 | 单项目看板按工作流步骤分列（含 `待规划 / 待办 / 人工验收 / 已完成 / 已取消`） | **Issue 回归固定 6 阶段（4 必选 + 2 全局可裁剪）**：固定顺序 `规划中 (planning，可裁剪，人工)` → `待办 (backlog，必选，人工)` → `进行中 (running，必选，唯一 AI Agent 处理阶段)` → `待验收 (review，必选，人工)` → `已完成 (completed，必选，人工)` / `已取消 (cancelled，可裁剪，人工)`；`规划中` 与 `已取消` 开关置于全局设置 `Issue 看板`；单项目与 `All` 看板统一为固定 4～6 列 | §3.3、统一来源设计 §五/§七 |
| 17 | 工作流步骤内置 Issue 状态类别与交接停泊 | **工作流与 Issue 彻底解耦，仅编排「进行中」**：移除工作流内的 `待规划 / 待办 / 人工验收 / 已完成 / 已取消` 与 5 态映射字段；入口固定为「Issue 进入进行中」，出口固定为「流转至待验收」；节点名称/数量/顺序由用户自定义，系统固定 4 类原语（`interactive` / `agent` / `script` / `approval`），由 Rust 确定性引擎经 `submit_gate_result` / 人工完成信号 / 脚本退出码调度 | §3.3、§3.5、§四 |
| 18 | 智能体、技能、标签、小队、工作流留在 Settings 中 | **主导航拆出独立一级入口「工作室」+ 设置沉底**：左侧 48px 主导航业务区新增同级入口 **`工作室`**（智能体 / 技能 / 小队 / 工作流 / 标签），`设置` 齿轮图标沉底至左下角（仅保留系统与项目配置）；`智能体 / 技能 / 小队 / 工作流` 均为**纯全局**资产 | §3.1、§3.2、§3.3、§6.2 |
| 19 | 智能体宽表、小队单行简介+窄表、工作流阶段表 | **三页交互定案**：`智能体`改为左窄列表+右宽详情（含本机 CLI 探测与只读模型能力）；`小队`改为全宽 Markdown 简介+结构化成员卡片+右侧 580px 抽屉编辑长指令；`工作流`改为结构化流水线轨道（只读起止锚点 + 返工回环标识）+ 右侧动态节点检查器 | §3.2、§3.3、§6.2 |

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

- **纯全局与双轨机制**（三轮修订）：`技能` 取消「项目」作用域，统一为**纯全局**资产，分两条来源轨道并存：
  1. **托管安装（Git 仓库地址 / 上传 `.zip`·`.skill` 压缩包）**：校验路径穿越、大小与文件数上限，冲突策略 `overwrite / rename / skip`，解压/拉取落盘到 `~/.redwhisk/skills/<name>` 并在 SQLite 记录元数据与内容哈希。因为是遵循开放 `Agent Skills` 标准（`SKILL.md`）由平台统一托管并按指针/原生目录物化，**天然支持全部智能体类型**；删除时同时移除托管目录副本。
  2. **本地安装 / 本机扫描**：沿用现有本机全局目录扫描与指定（`~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills` 等），仅建立引用、不复制到 `~/.redwhisk/skills/`；支持类型按所选本机全局目录自动归属；删除时仅移除列表引用与小队挂载，不删本机原文件。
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

### 3.2 智能体（Agent Profiles）与小队成员（Team Members）

> **三轮修订（§0.2 #18、#19）**：`智能体`、`技能`、`小队`、`工作流`、`标签` 从 Settings 抽离，组成左侧主导航独立一级入口 **「工作室」**；其中 **智能体、小队、工作流均为纯全局资产**（项目仅按需绑定选用），彻底取消 `智能体` 的全局/项目作用域区分。
> - **智能体页面**：采用「左窄列表（拖拽排序 + 行内启用开关 + 本机发现一键添加）+ 右宽详情（基础配置、只读模型能力探测、TUI Hook 状态）」，取代原 8 列宽表。
> - **小队页面**：采用「左窄小队列表 + 右宽详情画布」，小队名与状态栏下方提供**独立全宽的 Markdown 富文本简介编辑器**；小队成员采用结构化卡片流，点击编辑/添加滑出**右侧宽抽屉（580px）**配置名称、花名册摘要、智能体+默认模型、权限、必选/可用技能及大面积 Markdown 角色指令。

> **二轮修订（§0.1 #11、#15）**：沿用现有 **智能体（`agent_profiles`）** 命名与配置能力（类型、自定义名称、命令、展示形式、启用），**智能体配置本身不指定模型**（是否支持切换模型及可选列表取决于运行时探测到的 Provider 能力，与现有 `useRunAgentModel` 一致）。不另设独立「角色库」页面，**角色职责直接作为小队（Team）的成员配置**：每个小队成员绑定一个智能体、指定默认模型（支持切换时可选）、工具权限、挂载技能与职责指令。

保留现有 `agent_profiles` 作为可自定义**智能体**定义。在「工作室 → 小队」中组织多个**小队成员**（例如：`需求澄清`、`原型设计`、`开发实现`、`Code Review`、`View 走查`、`集成测试`）：

| 字段 | 说明 |
| --- | --- |
| 名称 / 头像 | 展示 |
| `summary` | 一句话职责，给 Leader 路由与团队花名册看 |
| `instructions` | 短而硬的角色指令，作为**常驻系统前缀**注入，不做成 Skill |
| 引擎引用 + 模型/推理强度覆盖 | 在小队成员中指定：智能体 + 默认模型（若 Provider 支持切换，启动/运行时仍可临时覆盖） |
| 挂载 Skills | 区分 `required`（强制物化并在指令中点名）与 `available`（可用） |
| 工具权限 | 例如评审角色只读 |
| 可委派角色 | 限定该角色（尤其 Leader）可调用哪些角色 |

**小队层（Agent Team）**：包含小队名称、简介、默认小队设置、可选 Leader 开关及一组小队成员；工作流绑定所属小队后，各步骤即可直接指派给该小队里的具体成员，启动时支持临时更换小队或覆盖单步智能体与模型。

### 3.3 工作流引擎：仅编排「进行中」的确定性流水线

> **三轮修订（§0.2 #16、#17、#18、#19）**：
> - **Issue 固定 6 阶段（4 必选 + 2 全局可裁剪）**：`规划中 (planning，可裁剪，人工)` → `待办 (backlog，必选，人工)` → `进行中 (running，必选，唯一 AI Agent 处理阶段)` → `待验收 (review，必选，人工)` → `已完成 (completed，必选，人工)` / `已取消 (cancelled，可裁剪，人工)`。全局设置 `Issue 看板` 控制「规划中」「已取消」的启用；单项目与 `All` 看板统一展示这 4～6 个固定列。
> - **工作流仅编排「进行中」**：彻底剥离工作流与 Issue 状态列的耦合，移除 `待规划 / 待办 / 人工验收 / 已完成 / 已取消` 步骤与 5 态归属类别字段。工作流入口固定为「Issue 进入进行中」，出口固定为「全部启用节点完成后自动进入待验收」（若在「待验收」被人工打回，则回到「进行中」指定节点返工）。
> - **自定义节点与 4 类原语**：步骤名称、数量与顺序由用户完全自由定义；引擎固定的不是业务阶段名，而是 4 种节点原语：`interactive`（交互节点，真实 Session，由人点「完成本阶段」推进）、`agent`（AI 自动节点，通过一次性 stdio MCP `submit_gate_result(pass | rework | fail | human)` 交卷）、`script`（脚本门禁节点，按退出码判定）、`approval`（人工关口节点，批准/补充重跑/退回）。
> - **流水线编排界面**：纯全局资产（`工作室 → 工作流`），列表页展示流水线节点概览；详情页采用「顶部工具栏 + 中左结构化流水线轨道（只读起止锚点 + 节点卡 + 插入/排序 + `⏸`/`↺` 标记）+ 右侧动态节点检查器（含全宽 Markdown 节点指令）」。
> - **负责人分离与冻结快照**：Issue `Assignee`（负责人）始终归「人」，与执行小队/单节点临时模型覆盖分离；启动时冻结「工作流 + 小队 + 临时覆盖」快照。

> **一轮修订（§0 #2、#3、#4）**：`composite` 节点改为 **子工作流节点**（引用另一模板，整体复用）与 **交互节点**（开真实 Session，用户确认「完成本阶段」后流转）。Run 启动时冻结快照，之后仅允许显式「更新到最新模板」或「从某节点重跑」。Run 引擎 MVP 能力：线性主干 + 人工门禁三动作 + 返工（`rejectTo` 必须是严格祖先）+ `skipped`；条件路由、汇合规则 `none_failed_min_one_success` 后置。节点终态通过 `submit_gate_result`（pass / rework / fail / human）上报。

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

**Issue 状态**（三轮修订 §0.2 #16：回归固定 6 阶段、全局裁剪）：固定为 **`planning`（规划中，可裁剪）/ `backlog`（待办）/ `running`（进行中）/ `review`（待验收）/ `completed`（已完成）/ `cancelled`（已取消，可裁剪）** +「需介入」聚合标记。仅「进行中（`running`）」由 AI Agent（`direct` 单会话或 `workflow` 多节点流水线）驱动，其余阶段均由人工处理。单项目与 `All` 看板统一按全局启用的 4～6 列展示，「进行中」卡片内嵌当前工作流节点进度与「需介入」徽标；工作流中的「需求澄清」或中间人工停泊仍在 `running` 列内，通过「需介入」与「待我确认」收件箱提示人处理。

### 3.4 同一节点内多 Agent 协作

> **修订（§0 #3）**：下表「组合节点」由 **子工作流节点 / 交互节点** 取代；其余两种模式不变。

三种模式，按场景选：

| 模式 | 适用 | 说明 |
| --- | --- | --- |
| **组合节点** | 开发 = 澄清→规划→实现→测试，顺序固定 | 节点内含子节点链，每个子节点有自己的槽位；共享同一 worktree 与节点级交接摘要；对外仍是一个节点（一个门禁/一次跳过） |
| **子 Issue** | 拆分后各自独立开发与验收 | 见 §3.6 |
| **Leader + 成员** | 节点内需动态分工 | 该节点的 Leader 角色在**同一会话内**把成员当子代理调用（上下文隔离、只回传摘要）；或用 `@` 委派；设轮数/次数硬熔断 |

默认推荐**组合节点**：可裁剪、可复现、成本可预期；Leader+成员留给确有动态需求的节点。

### 3.5 调度权归属与 Team 路由：确定性引擎主干 + 可选 Leader

> **三轮修订（§0.2 #17）**：主干流转（`进行中` 内部的节点推进、打回与熔断，以及跑完后自动推进至 `待验收`）**始终由 Rust 确定性工作流引擎负责调度**——引擎不理解节点业务名称，只根据 DAG 边、`rejectTo` 严格上游祖先与节点原语终态通道（`submit_gate_result` / 交互节点「完成本阶段」按钮 / 脚本退出码）驱动流转；Team 聊天室显式区分 `[确定性引擎调度]` 与 `[Leader 提议]`。**Leader 是小队的可选角色**：未配置 Leader 的小队同样完整自动推进与打回。

采用**确定性主干 + 可选 Leader 辅助**：

1. 主干步骤、阶段交接与可选节点由**工作流**确定（确定性，不依赖 LLM 决定下一步）；
2. 若小队配置了 Leader，需求澄清结束时 Leader 依据结论产出一份**执行计划确认卡**：列出将执行的节点、建议跳过的可选节点（如「无 UI 变更，跳过方案设计」）及理由；
3. 人在人工门禁处确认工作流、小队（可临时覆盖单节点引擎）及跳过项，点 Go；
4. 之后严格由 Rust 引擎按冻结快照自动流转并更新 Issue 阶段与看板列；Leader 仅负责异常仲裁与处理人工 `@` 指令，不逐步驱动主干，每轮必须留下决策记录。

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
| **1 技能 + 工作室基础与小队** | 工作室入口、智能体/小队重构与技能物化 | 左侧主导航新增独立「工作室」入口与「设置」沉底拆分；智能体左列表+右详情重构（纯全局、本机探测）；Skill 安装与哈希库、任务级物化与回滚；小队成员与全宽 Markdown 简介重构；交付回执 | 3 周 | 单会话与工作室资产配置就绪 |
| **2 固定阶段看板 + 进行中流水线 MVP** | 固定 6 阶段裁剪、流水线编排与确定性接力 | Issue 固定 6 阶段（`planning`/`cancelled` 全局可裁剪）；工作流彻底剥离 Issue 状态，仅编排「进行中」的 4 类节点原语；结构化流水线轨道+右侧检查器；Run 状态机与持久暂停；人工门禁三动作 + `rejectTo`；`submit_gate_result`；固定 4～6 列看板；Team 聊天室与下钻；会话↔SOP 双向桥 | 5–6 周 | 标准研发流程端到端 + 确定性自动流转 |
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
| 与现有底层生命周期及 GitHub/GitLab 同步冲突 | 回归固定 6 阶段（4 必选 + 2 全局可裁剪），工作流只编排「进行中」内部节点，看板与远端映射保持正交 |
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

### 6.1 二轮原型评审决策与下阶段交接（2026-12-11）

- **交互原型归档**：[Agent Team 工作台交互原型](./agent-team-workbench-prototype/index.html)（同步保留本机 `.scratch/agent-team-workbench/index.html` 多文件目录副本），下个 session 可直接基于该原型与本文件继续评审收口。
- **已确认设计决策**：
  1. **智能体不指定模型 & 按 Provider 能力切换**：智能体（`agent_profiles`）仅配置类型、名称、命令、展示形式与作用域，不绑定模型；模型列表与是否支持切换由运行时按 Provider 能力探测决定（`isReadOnly` 控制只读），在小队成员或单次执行时选择/切换。
  2. **三层解耦（取消独立角色库与全局状态库）**：收敛为 `智能体 ← 小队成员（在小队内定义各成员：智能体 + 默认模型 + 技能 + 职责 + 权限） ← 工作流（先列表后详情、按模板创建、绑定所属小队、步骤直选小队成员或人工）`；支持在启动或执行时切换小队或临时覆盖单步智能体与模型。
  3. **Settings 四分组菜单（无序号）**：`全局`（通用设置 / 个人资料 / 项目管理 / 智能体 / 技能 / 标签）、`任务编排`（小队 / 工作流）、`项目`（项目常规 / Issue 与完成）、`其他`（关于）；小队与工作流编排均采用左窄列表、右宽详情，编排界面定案为 Multica 风格（方案 A）。
  4. **Issue 补齐 `cancelled` 5 态与阶段分列看板**：底层生命周期扩为 `backlog / running / review / completed / cancelled`；单项目看板按绑定工作流的启用阶段分列（拖拽或换列触发进入交接或停泊），`All` 跨项目视图按 5 态类别无损聚合；标签支持可选关联工作流。
  5. **人类负责人与执行者分离**：Issue `Assignee` 始终归属人类成员（本地可选、推远端只指派人类账号），本地执行小队/智能体独立管理。
  6. **确定性引擎调度**：主干阶段流转、打回与硬熔断始终由 Rust 确定性工作流引擎负责；Leader 为小队可选配置（无 Leader 同样完整自动流转）。
  7. **原型示范标准**：产品原型界面保持真实紧凑、零冗余解释文案，以「全栈研发标准小队（6 成员：需求澄清 / 原型设计 / 开发实现 / Code Review / View 走查 / 集成测试）」与 11 步研发工作流作为默认示例。
- **待最终拍板的 3 组 UI 多版对比（留在原型底部切换条供下个 session 确认）**：
  1. **核心协作工作区 `W-A / W-B / W-C`**：Issue 内 Tab+同页下钻 vs Sessions 侧栏任务组树 vs Issue 执行三栏分屏。
  2. **「待我确认」收件箱入口 `I-A / I-B / I-C`**：左侧独立一级图标 vs 顶栏全局抽屉 vs Issues 顶部 Tab。
  3. **Issue 启动 SOP 入口 `L-A / L-B`**：统一启动弹窗内切模式 vs 拆分按钮直接分流。

### 6.2 三轮原型评审决策（2026-12-11）

1. **产品总定位（个人 · 本地 · 全局）**：本地工作台面向单人开发者日常使用——看板、Issue 详情与启动流程默认归属本人，不展示多人 Assignee 下拉或多人权限体系（仅「推送/关联远端」时映射个人资料账号）；核心 AI 资产（`智能体 / 小队 / 工作流`）与看板阶段开关均为**纯全局**配置，项目设置仅聚焦仓库路径与远端接入。
2. **Issue 固定 6 阶段与全局裁剪**：固定 `规划中 (planning，可裁剪)` → `待办 (backlog)` → `进行中 (running)` → `待验收 (review)` → `已完成 (completed)` / `已取消 (cancelled，可裁剪)`；仅「进行中」由 AI Agent 执行，其余阶段均为人工处理。开关放在全局设置「Issue 看板」，单项目与 `All` 看板统一展示启用后的 4～6 列。
3. **工作流与 Issue 解耦**：工作流仅编排「进行中」的 AI 执行流水线，完全剔除 `待规划 / 待办 / 人工验收 / 已完成 / 已取消` 等 Issue 状态步骤及 5 态归属字段；固定入口「Issue 进入进行中」、固定出口「流转至待验收」；节点由用户自由命名和编排，系统提供 4 类原语（交互 / AI 自动 / 脚本 / 人工关口），由 Rust 确定性引擎经 `submit_gate_result` / 人工完成信号 / 脚本退出码调度流转。
4. **左侧主导航拆分「工作室」与沉底「设置」**：在左侧 48px 主导航中新增与业务菜单同级的一级入口 **`工作室`**（集中管理 `智能体 / 技能 / 小队 / 工作流 / 标签`），`设置` 齿轮图标沉底到左下角并精简为系统与项目配置（全局：`通用设置 / 个人资料 / Issue 看板 / 项目管理`；项目：`项目常规 / Issue 与完成`；`关于`）。
5. **纯全局边界**：`智能体`、`技能`、`小队`、`工作流` 统一为**纯全局**配置（`技能` 分为「Git/ZIP 托管安装，保存至 `~/.redwhisk/skills/` 并支持全部类型」与「本机全局目录扫描/引用，按目录归属类型」双轨）；仅 `标签` 保留全局/项目筛选。
6. **三页重构定案**：`智能体`改为左列表+右详情与本机探测；`小队`改为全宽 Markdown 简介+成员卡片流+右侧宽抽屉编辑角色指令；`工作流`改为结构化流水线轨道（只读起止锚点+节点插入/排序+返工回环标识）+右侧动态节点检查器。
