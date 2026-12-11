# Multica 与 LoopForge 对比：优缺点，以及如何结合出「Issue 驱动 SOP」+「单 Agent 会话」两种场景

> 日期：2026-12-11
> 目的：回答「我们既要 Issue 驱动的 SOP 场景，也要单 Agent 会话场景，Multica 与 LoopForge 各自怎么样，我们怎么结合」。
> 依据：均为已完成的一手核查，不再重复铺陈，只引用结论与出处。
> - Multica：[2026-12-08 Multica/Orca 调研](./2026-12-08-multica-orca-agent-team-and-handoff-research.md)、[2026-12-10 流程集成与调度调研](./2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md)、[2026-12-10 Agent Team 调研](./2026-12-10-agent-team-skill-workflow-space-and-mira-research.md)，以及本轮对源码的补充核查（`multica/...`）。
> - LoopForge：[2026-12-11 LoopForge 深度调研](./2026-12-11-loopforge-deep-dive-research.md)（`loopforge/...`）。
> - 现有方案：[Agent Team 可行性评估与初步方案](../superpowers/specs/2026-12-10-agent-team-feasibility-and-preliminary-proposal.md)。

---

## 结论摘要

1. **两者都同时覆盖「Issue 驱动」与「单 Agent 对话」，但重心相反。** Multica 以 **Issue 为枢纽**：任务类型有 5 种（issue / chat / quick-create / autopilot / doc 评论，`multica/server/internal/daemon/execenv/runtime_config_kind.go:1-56`），流程位置就是 Issue 的状态列；LoopForge 以 **需求 + 确定性运行（Run）** 为核心，对话是另一条并行路径，二者共用需求台账。
2. **Multica 强在「Issue 作为协作与调度总线」，弱在「交互体验与确定性」**：每次评论都是一次排队任务，冷启动、重建 worktree；多 Agent 交接靠 LLM 读花名册后 `@mention`，不可复现且耗 Token。我们自己的实测：一次回复 `"1"` 等待约 24 秒，整轮约 87 秒（见 2026-12-10 调研 §5.1）。
3. **LoopForge 强在「可复现的流程引擎与质量门禁」，弱在「自托管服务形态与交互式澄清」**：Go + MySQL + Docker，面向可信团队；SOP 内节点是批处理，真正的多轮澄清放在对话里；内置评审不通过不会自动打回。
4. **对我们最合适的结合方式：不要二选一，而是「Session 是原子、Issue 是锚点、Run 是可选的编排器」。**
   - 原子 = 现有的真实 Agent Session（可交互、可 TUI/结构化），单 Agent 场景直接用它；
   - 锚点 = Issue（需求台账），也可以不存在（独立会话）；
   - 编排器 = 可选的 Workflow Run：Issue 选择「直接模式」（一个 Session，即现状）或「流程模式」（Run 按节点各开 Session）。
5. **取舍原则**：从 Multica 取「Issue 语义与外部协作」（状态类别、父子/stage/阻塞、完成唤醒、Context Receipt、技能库与导入、进度同步），**不取**它的调度模型与评论即界面；从 LoopForge 取「确定性引擎」（节点/边/跳过/汇合/打回、结构化门禁协议、冻结快照、人工三动作、需求聚合、运行评测、对话→需求→派发的桥），**不取**它的沙箱/服务端/IM 体系。
6. **两个场景之间要有桥**：会话可「保存需求并派发流程」升级为 SOP（沿用工作区）；SOP 的任一节点可「下钻」成一个可交互的单 Agent 会话。这两座桥比任何单一场景更能体现产品价值，也是两个参照物里最值得借的交互。

---

## 一、两者定位一页纸

| | Multica | LoopForge |
| --- | --- | --- |
| 一句话 | 团队协同的 AI Agent **控制面**，Agent 像队友一样被指派 Issue | 自托管的 AI **研发交付流水线**：对话 + 可复用 LOOP + 人工门禁 |
| 形态 | 云优先：Go API + PostgreSQL + Web/Electron/iOS，本机 Daemon 领取任务 | 自托管服务：Go + MySQL + Docker 沙箱（可接入自有执行机器） |
| 核心实体 | Workspace → Project → Issue（含父子、stage、阻塞）；Agent、Squad、Runtime、Skill | 项目 → 需求（含 SOP 链、父子、依赖）；角色、SOP（工作流）、Run、Main Bot |
| 工作单元 | `agent_task_queue` 中的一次任务（评论/指派触发） | Run 里的一个节点调用；或对话里的一轮 |
| 驱动方式 | **事件驱动 + LLM 决策**：状态变更、评论 `@`、唤醒规则触发下一个 Agent | **图驱动 + 确定性**：依赖满足即调度，条件路由与门禁由引擎判定 |
| Agent 间交接 | Squad Leader 读花名册 `@成员`；或 `IssueWorkflow` 状态列自动改派 | 节点间产物与依赖；Main Bot 用 CLI 原生子代理委派角色 |
| 人在回路 | 评论、改状态、Steer 运行中任务、审批类靠状态/评论 | 一等的人工关口节点 + 「待我确认」收件箱 + 三种动作 |
| 单 Agent 对话 | `chat` 任务类型（无 Issue），同样走任务队列 | Main Bot 长驻 CLI 对话，可开工作区、提 PR，自动补建需求 |

---

## 二、逐维度对比

| 维度 | Multica | LoopForge | 对我们的含义 |
| --- | --- | --- | --- |
| **Issue/需求模型** | 7 个内置状态 + 自定义状态，另有 4 个生命周期类别 `unstarted/started/done/closed`（`multica/server/internal/issuestatus/issuestatus.go:27-42`）；`parent_issue_id` + `stage`；阻塞关系；`child_done` 自动唤醒父 Issue | 需求带 `ParentID`、`DependsOn`、**SOP 链**（`IssueSOPBinding`：Order/依赖/交接）、项目级 **套餐**（`SOPPlaybook`）、**泳道**聚合（`loopforge/internal/domain/issue_sop.go:10,29`、`issue_dependency.go:43`） | Issue 层两者都值得借：Multica 的「类别 + 自定义状态」「stage 屏障」；LoopForge 的「一需求多条流程」「按泳道聚合」 |
| **流程定义** | `IssueWorkflow`：状态列即步骤，每步 `Handler`（agent/squad/member/项目负责人/创建者）+ ≤8000 字符阶段指令 + `next/back`；步骤上限 50（`multica/server/internal/issueworkflow/issueworkflow.go:36-188`） | 独立的 DAG 定义：Agent/脚本/人工/子流程/预览 5 类节点，条件边（路由标签/JSON 产物）、汇合规则、`rejectTo`、重试预算（`loopforge/internal/domain/workflow.go:39-146`） | LoopForge 的图更表达力强；Multica 的「列即步骤」对**看板视图**天然友好 |
| **执行确定性** | 低到中：下一步由 Agent 改状态或 `@` 触发，写回靠模型遵守约定；有熔断（同一对成员连续互传 3 轮、24 小时 20 次）兜底（`multica/server/internal/service/squad_handoff.go:34`） | 高：就绪判定、跳过、汇合、打回都在引擎；Agent 只经 `submit_gate_result` 交回结构化决定 | **主干用 LoopForge 式确定性**；LLM 决策只留给异常与规划 |
| **质量门禁** | 核查范围内未见一等的「命令门禁」节点；质量依赖评审 Agent 与人 | 命令退出码门禁、MR 门禁、人工门禁；失败附日志打回；`rejectTo` 必须是严格祖先 | 采纳 LoopForge |
| **人工关口** | 状态/评论层面；Steer 运行中任务（单 Turn 有次数上限） | 专用节点 + 收件箱；通过/补充重跑/退回三动作；节点可限审批人；关页面不超时 | 采纳 LoopForge，并借 Multica 的 Steer |
| **交互体验（单 Agent）** | 每条评论一次排队任务；Daemon 抢单 → 重建 worktree → 冷启 CLI → 结束销毁；WS 不通时退化为 30 秒轮询；多轮澄清显著更慢更费 Token | 对话是长驻 CLI，可排队、Steer、接管 LOOP；暂停后可在线改文件再继续并接续原 CLI 会话 | **单 Agent 场景绝不能走 Multica 式队列**；沿用 RedWhisk 现有长驻 Session |
| **会话连续性** | 尽力按 `(agent, issue)` 复用 `session_id`；物理上每轮冷启 | 工作区与原生会话按 cwd 存放，换环境可续接；失败则全量上下文新建会话（`cli.resume_fallback`） | 我们本地 Session 天然连续，要补的是「节点之间如何交接」 |
| **Agent 身份** | `Description`（花名册/路由）+ `Instructions`（常驻前缀）+ 技能；Squad 为团队 | 角色 = 提示词 + 执行器/模型 + 规则 + 技能 + MCP + 必交产物/门禁；同一角色既当节点负责人也当子代理 | 角色实体借 LoopForge 的「一角色多用」；描述/指令分离借 Multica |
| **Skill** | 数据库存包（含版本与哈希）；支持 URL / ZIP / 本机导入；按 Provider 物化到原生目录，靠清单回滚 | 技能库安装保存版本快照；物化到私有控制目录并用 CLI 原生参数「指向」 | **安装/存储借 Multica；物化借 LoopForge**（优先指向式，写原生目录作退路） |
| **仓库隔离** | 默认一次性 worktree；进程级 `core.excludesFile`；`skip-worktree`；`in_place` 清单回滚 | Docker 沙箱 + `.git/info/exclude`；Linux bwrap / macOS seatbelt 轻沙箱 | 我们本机运行，沿用 Multica 的 worktree + 进程级 excludes |
| **多 Agent 协作** | Squad：Leader 只协调、派完即结束本轮、必须留决策记录；`direct` 模式成员互接力 | **退役了**角色群/自由协作；保留对话态原生子代理 + 确定性 DAG | 不做自由群；Leader 仅作异常仲裁与计划建议 |
| **子任务** | 子 Issue + `stage` 并行/阻塞 + `child_done` 唤醒 | Sub-SOP 节点（`ChildRunID`）+ 子需求（`ParentID`） | 两者结合：子 Issue 承载「可独立验收的任务」，Sub-workflow 承载「节点内的固定子流程」 |
| **复盘/进化** | 无对等机制（核查范围内） | RunEval 六维打分 + 一键回写；RSI 回放/灰度/回滚 | 采纳 RunEval；RSI 暂缓 |
| **可观测** | **Context Receipt**：每次运行记录各上下文来源的字节、哈希、交付方式与「是否被验证加载」 | 全链路遥测（模型/工具/用量/验证）、节点产物 SHA-256、需求→泳道→节点成本聚合 | 两个都要：回执解决「注入了没读」，聚合解决「钱花哪了」 |
| **外部协作** | 多人、IM 渠道、移动端、评论线程、Webhook 唤醒 | 多人共享会话、IM 澄清与审批、GitHub 同步 | 不自建多人服务端；与 Multica 对接作为团队协作面 |
| **工程体量与成熟度** | 120+ 表、31 种 CLI Runtime、云/本地双形态 | 22 万行生产代码 + 22 万行测试、70 个迁移；真实模型验证仅覆盖 CodeBuddy | 都不可整体引入；各取抽象 |

---

## 三、优缺点汇总

### 3.1 Multica

**优点**

- Issue 枢纽模型成熟：状态类别 + 自定义状态、父子 + `stage` 屏障 + 阻塞 + `child_done` 唤醒、唤醒规则（字段/子项/PR/其他 Issue）。
- **人机混合队友模型**：Assignee 可以是人、Agent 或 Squad，权限与归因（originator）清晰。
- 运行时覆盖面广（31 种 CLI），技能有完整的导入/版本/缓存链路，隔离手段成体系，**Context Receipt** 很有价值。
- 外部生态：评论线程、移动端、IM、Autopilot（定时/触发运行）。
- `task kind` 划分清晰，运行简报按类型裁剪，并刻意让简报字节在同一会话的多次恢复间保持稳定以保护提示缓存（`runtime_config_kind.go` 注释，MUL-5377）。

**缺点**

- **交互式单 Agent 体验差**：评论即任务、冷启动、轮询兜底；多轮澄清慢且贵。
- **主干靠 LLM 交接**：不可复现，Token 消耗不可控，需要硬熔断兜底。
- 核查范围内**没有一等的客观门禁节点**与「失败自动打回」闭环。
- 云优先 + PostgreSQL + Daemon 的体系对本地桌面过重；流程位置与 Issue 状态耦合，流程步骤一多状态列就膨胀（上限 50）。
- 一个 Issue 一条评论流，过程信息被迫挂在评论里（这正是我们不想要的界面形态）。

### 3.2 LoopForge

**优点**

- **确定性引擎**：节点/边/跳过/汇合/打回/冻结快照/热更新，行为可预测、可回放。
- **结构化的 Agent→引擎协议**（`submit_gate_result`），门禁客观，失败带日志打回。
- **人工关口体验完整**：三动作、收件箱、审批人限制、IM 内审批。
- **两条路径共用需求台账**，对话改代码也自动补建需求；需求→泳道→节点成本聚合。
- **对话→需求→派发 SOP 的桥**，可沿用对话工作区里的代码与未提交改动。
- 运行评测与自进化；资产版本化、不可变、可回滚。
- 自觉克制：把自由协作整体退役，保留两条清晰路径。

**缺点**

- 自托管服务形态（Docker/MySQL），安全模型面向可信团队；与本地桌面应用定位不同。
- **交互式澄清不在流程内**：SOP 第一个节点是批处理的「需求定型」。
- 内置模板几乎都是单链；**评审不自动打回**；运行中不能改图。
- 项目是唯一分组层，**没有 Space/工作区上层**；`Space` 术语指对话房间，易混淆。
- 真实模型验证仅 CodeBuddy 一个；Local 版已停止维护。

---

## 四、我们的两个场景需要什么

| 场景 | 典型用法 | 关键诉求 |
| --- | --- | --- |
| **A. 单 Agent 会话**（含独立会话与「Issue 绑定单会话」） | 自己指挥一个 Agent：多轮澄清、写代码、调试、临时问答 | 零排队的长驻会话、可 TUI/结构化、可随时接管、保留现有完成流（review→completed / 独立会话归档）、可挂技能与角色 |
| **B. Issue 驱动的 SOP** | 一个 Issue 走：澄清（人工确认）→ 原型 → 拆解 → 实现 → 评审 → 验收 → 复盘；节点由不同 Agent 执行；可裁剪；自动流转 | 确定性流转、人工门禁、客观校验、可打回、可拆子 Issue、需求级汇总、与 Multica 同步 |
| **A↔B 桥** | 会话里聊清楚后「保存需求并派发流程」；SOP 中途「下钻」到某节点的会话接管 | 沿用同一 worktree；会话结论成为需求/规格；节点会话与独立会话同一种东西 |

---

## 五、结合方案

### 5.1 一个原子、一个锚点、一个可选编排器

```mermaid
flowchart TB
    subgraph Anchor["锚点：Issue（可选）"]
        I["Issue / 需求台账<br/>4 态基础生命周期 + 子Issue/依赖"]
    end
    subgraph Orchestrator["可选编排器：Workflow Run"]
        R["Run（冻结的流程快照）"]
        N1["节点：澄清"]
        N2["节点：实现"]
        N3["节点：评审"]
        G["人工关口 / 脚本门禁"]
        R --> N1 --> N2 --> N3 --> G
    end
    subgraph Atom["原子：Agent Session（现有）"]
        S["真实 CLI 会话<br/>TUI / 结构化 · 可交互 · 可续接"]
    end
    I -- "direct 模式：直接绑定 1 个" --> S
    I -- "workflow 模式：启动" --> R
    N1 -- "开会话" --> S
    N2 -- "开会话" --> S
    N3 -- "开会话" --> S
    ST["独立会话（无 Issue）"] --> S
    S -. "保存需求并派发" .-> I
    N2 -. "下钻接管" .-> S
```

三个定义：

- **Agent Session（原子）**：保持现有实现与语义，不为 SOP 另造「节点执行器」。节点只是「带角色、带上下文包、带结构化终态通道的一次 Session」。
- **Issue（锚点）**：新增 `execution_mode = direct | workflow`。`direct` = 今天的行为（一个 Session，4 态）；`workflow` = 挂一个 Run。独立会话仍无 Issue。
- **Run（可选编排器）**：独立实体，**一个 Issue 可有多个 Run**（对应 LoopForge 的泳道、也承接 Multica 的子任务阶段）；Issue 的 4 态由 Run 推导，不另设一套。

### 5.2 五种使用路径

| 路径 | 起点 | 过程 | 终点 |
| --- | --- | --- | --- |
| **S1 独立会话** | 新建 Session | 与 Agent 多轮对话 | 现有「独立会话完成」归档流程 |
| **S2 Issue + 单会话**（现状） | 在 Issue 上「启动」 | 一个 Session；`running → review → completed` | 现有 Issue 完成流程（合入/PR/写回） |
| **S3 Issue + SOP** | 在 Issue 上选择「流程」或「Team」 | 引擎按节点开 Session；人工关口停泊；失败打回；可跳过可选节点 | Run 终态 → Issue 进入 `review`，人工验收后 `completed` |
| **S4 会话 → SOP**（桥 1） | 在 S1/S2 的会话里点「保存需求并派发流程」 | 会话结论存为需求/规格；若无 Issue 自动补建；新 Run 沿用同一 worktree，该会话作为「澄清」节点的已完成结果 | 同 S3 |
| **S5 SOP → 会话**（桥 2） | 在 Team 聊天室点某节点 | 打开该节点的真实 Session 继续对话；点「完成本阶段」生成交接摘要回到聊天室 | 回到 S3 |

> S4 对应 LoopForge 的「对话里理清需求 → 保存需求 → 派发 SOP」（官网场景 S08），并借它的做法：派发时沿用对话工作区的代码与未提交改动，产物版本被记录，后续编辑不改写历史。S5 对应 Mira 的「聊天不等于派活，每件活背后是真实会话」。

### 5.3 概念映射：谁借谁

| 我们的概念 | 借自 | 说明 |
| --- | --- | --- |
| Issue 的 4 态基础生命周期 + 「类别」思想 | Multica `issuestatus` | 保持现有 4 态；把它们视为 `unstarted/started/done/closed` 的本地子集，为将来同步自定义状态留口子 |
| 子 Issue + `stage` + 阻塞 + 完成唤醒 | Multica | 承载「拆成多个可独立开发与验收的任务」 |
| 需求下多条流程（泳道）与成本聚合 | LoopForge | Issue 详情里「执行进展」按 Run 分泳道，汇总耗时/Token |
| 工作流 = 节点 + 边 + 条件 + 汇合 + 打回 | LoopForge | 节点类型：agent / script / human_gate / sub_workflow |
| 节点绑定执行者 | LoopForge（节点绑角色）；Multica `Handler`（按列绑定） | MVP 节点直接绑 Role Agent；Team/槽位后置 |
| 节点终态协议 | LoopForge `submit_gate_result` | 调用级 stdio MCP + 结果文件 |
| 人工关口三动作、HumanContext、审批人 | LoopForge | 通过 / 补充重跑 / 退回祖先节点 |
| 冻结快照 + 更新为最新流程 | LoopForge | Run 启动即冻结；暂停/失败时可显式热更新并从节点重跑 |
| Context Receipt | Multica | 每次启动记录各来源字节/哈希/交付方式/加载证据 |
| 技能库安装、哈希缓存、版本 | Multica | URL/ZIP/本地；库内按内容哈希存 |
| 技能/规则物化 | LoopForge（指向式）+ Multica（worktree、进程级 excludes、回滚） | 优先 CLI 原生指向参数，退路写原生目录 |
| `@角色` 特殊处理 | LoopForge | 注入角色上下文，委派给 Provider 原生子代理；不自建子代理框架 |
| Leader | Multica Squad 协议 | **只做**：澄清后的计划建议、异常仲裁、处理 `@` 指令；每轮留下决策记录；有轮数熔断 |
| 运行后评测 | LoopForge RunEval | 流程级复盘；`retro` 保留为环境级复盘 |
| 与团队 Multica 同步 | Multica API（置顶进度卡原地刷新） | 见 §5.6 |

### 5.4 状态模型：Issue 4 态如何由 Run 推导

| 条件 | Issue 状态 |
| --- | --- |
| 尚未启动任何 Session/Run | `backlog` |
| 任一节点运行中、或 Run 在自动流转中 | `running` |
| Run 停在**最终验收**人工关口，或 `direct` 模式 Agent 已交付 | `review` |
| 经完成流程（合入/PR/写回）确认 | `completed` |
| 中途停在**中间**人工关口（如澄清确认） | 仍为 `running`，但 Issue 带「需介入」标记 |

借 LoopForge 的做法，不手填状态；新增**「需介入」**聚合计数（人工关口、门禁失败、报错、待确认澄清），作为看板与侧栏的首要指标。节点级状态（`pending / running / waiting_approval / succeeded / failed / skipped / stale`）只出现在 Run 视图，不污染 Issue 的 4 态。**是否提供按阶段分列的看板**（Multica 式「列即步骤」）作为可选视图，由 Run 当前节点派生。

### 5.5 数据模型草案（供拍板，不是最终设计）

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `issues`（扩展） | `execution_mode`（`direct`/`workflow`）、`parent_issue_id`、`stage` | 子 Issue 与阶段屏障；`direct` 为默认，兼容存量 |
| `workflow_definitions` | `id`、`scope`、`version`、`status`、`nodes_json`、`edges_json` | 节点含 `type`、`role_agent_id`、`reject_to`、`join_rule`、`max_attempts`、`max_reworks`、产物契约、门禁 |
| `workflow_runs` | `issue_id`、`definition_snapshot_json`、`status`、`revision`、`parent_run_id` | 一个 Issue 多个 Run；快照含已解析的角色与引擎 |
| `run_nodes` | `run_id`、`node_key`、`status`、`attempt`、`rework_count`、`gate_result_json`、`route_json`、`session_id`、`skip_reason` | 节点终态来自结构化通道 |
| `agent_sessions`（扩展） | `run_node_id`（可空） | 取代「Issue 只能有一个活动 Session」的唯一约束：改为「同一 Issue 不得同时有多个**独立于 Run 的** direct 会话」 |
| `role_agents` + `role_agent_skills` | 描述、常驻指令、引擎引用、模型/强度、技能 | 与现有 `agent_profiles`（启动引擎）分层 |
| `skill_packages` | 内容哈希、来源、版本、文件清单 | 安装与缓存 |
| `external_refs`（扩展 provider） | `multica` + 进度卡评论 ID + 最后同步 revision | 见 §5.6 |

前置工程：先松绑 `Issue 1:1 Session`（调研已列 5 处阻断：[0026 唯一索引](../../src-tauri/migrations/0026_agent_sessions_active_issue_unique_index.sql)、[service.rs](../../src-tauri/src/features/agent_session/service.rs)、[launch.rs](../../src-tauri/src/features/agent_session/launch.rs)、[issue_repository.rs](../../src-tauri/src/db/issue_repository.rs) 等）。

### 5.6 与团队 Multica 的关系：做「同步面」，不做「运行面」

- Multica 在这里是**团队看板与通知面**，执行始终发生在本机 RedWhisk（既有调研已论证：全跑本地、只回写过程与结论，完全可行且不改 Multica 服务端）。
- 不采纳 Multica 的 Daemon 领取模型，也不把 RedWhisk 注册成它的 Runtime（那是 Phase 4 之后的可选项）。
- 映射：本地 Issue ↔ Multica Issue；Run 的阶段刷新 Multica 的**置顶进度卡**；子 Issue ↔ Multica 子 Issue（仅作进度展示、不指派 Agent）；评论一律带防误触发保护。
- 因为本地 Run 是确定性的、Issue 4 态由 Run 推导，所以同步只需要「Run 阶段 → 进度卡文案」与「终态 → Multica 状态」两个单向映射，**不依赖 Multica 的 IssueWorkflow**。

### 5.7 两个场景互不拖累的护栏

| 风险 | 护栏 |
| --- | --- |
| SOP 引擎的复杂度拖累单会话体验 | `direct` 模式完全不经过 Run；Session 层不感知 Run；`run_node_id` 可空 |
| 节点会话与独立会话行为不一致 | 节点会话**就是**独立会话的同一实现，只是多了角色上下文包与终态通道 |
| 会话升级为 SOP 时丢上下文 | 派发时固定「规格 + 产物指针 + 同一 worktree」，把原会话作为已完成的澄清节点引用，不重放历史 |
| 单会话也想要角色/技能 | Role Agent 与 Skill 做成**会话级**能力，先于工作流落地（Phase 1），单会话场景立即受益 |
| SOP 里的交互式澄清不顺畅 | 澄清节点定义为**交互节点**：开真实 Session，由人说「完成本阶段」产生终态，而不是批处理 |
| 过度借鉴 Multica 的 LLM 交接 | 主干不由 Leader 驱动；`@` 指令与 Leader 动作都落成「提议 + 版本 + 人工确认」 |

---

## 六、对现有方案文档的修订清单

（与 [LoopForge 深度调研](./2026-12-11-loopforge-deep-dive-research.md) §五 的 ⚠️ 项合并后，建议一次性改进 spec。）

1. 总体架构图改为「Session 原子 + Issue 锚点 + 可选 Run」，并补 `execution_mode`。
2. Team/槽位后置；MVP 用「节点绑角色 + 项目内复制模板」。
3. 组合节点并入 `sub_workflow`；新增「交互节点」定义。
4. 运行中改图降级为「冻结快照 + 热更新 + 从节点重跑」。
5. 物化矩阵改为「指向式优先」；终态通道改为调用级 stdio MCP + 结果文件。
6. 复盘拆为流程级（RunEval 式）与环境级（`retro`）。
7. 路线图调整：**Phase 1（角色 + 技能）直接惠及单会话场景**，应作为最先交付的可见价值；Phase 2 的 Run 引擎先做「线性 + 人工关口 + 打回 + 跳过」，条件路由与汇合放 Phase 3。
8. 新增「会话 → SOP」「SOP → 会话」两座桥的验收标准，作为 Phase 2 的核心用例。

---

## 七、决策（2026-12-11 已确认全部推荐项）

> 以下 5 项均已确认，按推荐项执行。Issue 来源统一、进展回写与本地/远程互推的细化见 [统一 Issue 来源与进展回写设计](../superpowers/specs/2026-12-11-unified-issue-source-and-progress-sync-design.md)。

1. 是否认可「**Session 原子 + Issue 锚点 + 可选 Run**」作为总架构？（推荐：认可）
2. `execution_mode` 的默认值：存量与新建都默认 `direct`，只有显式选「流程」才走 Run？（推荐：是）
3. 是否提供「**按阶段分列的看板**」（Multica 式列即步骤）作为可选视图？（推荐：作为后续可选视图，不进 MVP）
4. 子 Issue 与 Sub-workflow 并存：子 Issue 用于「可独立验收的任务」，Sub-workflow 用于「节点内固定子流程」？（推荐：并存）
5. 与 Multica 的关系定位为「同步面」，RedWhisk 不注册为其 Runtime？（推荐：是，Runtime 方案列为远期可选）

## 八、未核实项

- Multica 是否有等价「命令门禁 / 失败自动打回」：本次核查范围内（`issueworkflow`、`squad_*`、`daemon/execenv`、`issuestatus`）未见，不排除在其他模块（如 Autopilot、wakeup 规则）有近似能力。
- LoopForge 的 `chat` 路径与我们的「长驻 Session」在 TUI 形态上的差异未逐项比对。
- 5.5 的表结构仅为草案，字段与迁移顺序需在原型与 Issue 拆解阶段再定。
