# LoopForge 深度调研：能力、实现方式、产品组织与实际效果，及对 RedWhisk 改版的启示

> 调研日期：2026-12-11
> 前置文档：[Agent Team 调研](./2026-12-10-agent-team-skill-workflow-space-and-mira-research.md)（§四 为 LoopForge 初步调研，本文是其深入版并**修正**其中若干判断）、[Agent Team 可行性评估与初步方案](../superpowers/specs/2026-12-10-agent-team-feasibility-and-preliminary-proposal.md)
>
> **一手来源与口径**
> - **官方文档站** [loopforge.cn/docs](https://loopforge.cn/docs/)：站点是前端渲染的单页应用，页面正文全部在其 `content.js` 内容包里。本文直接下载该内容包，解析出 35 个中文页面（快速开始 / 日常工作区 / 流程编排 / 系统配置 / 排障 / 8 个真实场景）逐页阅读。
> - **本地源码** `/Users/yujianjia/workspace/open/coding/LoopForge`（简记 `loopforge/...`）：无 `.git` 的快照，对应 CHANGELOG 的 **v0.4.5**；行号均取自该快照。
> - **GitHub 仓库** [Tencent/LoopForge](https://github.com/Tencent/LoopForge)：星数、创建时间等取 2026-12-11 的 REST API。
> - 官网与源码有出入时，以源码为准并注明。
>
> **本文不重复** 2026-12-10 调研 §四 已写的内容（README 层面的 Role / LOOP / Main Bot 定义、条件路由语义、不适合直接引入的理由）。

---

## 结论摘要

1. **LoopForge 的真正核心是一台「确定性工作流引擎」，不是多 Agent 自由对话。** 它曾经做过「角色群 / 自由协作 / 群清单」，后来**整体退役**：迁移脚本把所有旧角色群取消，文档标注「旧角色群协作、群清单、自动跟进及切回 LOOP 写入口已移除」，发布说明还写明 PR #47 的「room-crew 提案」被官方否决且「无需后续移植」（`loopforge/migrations/020_conversation_workspaces.sql`、`loopforge/docs/bot-sop-controls.md` 第 3 行、`loopforge/docs/release-readiness.md` 第 49 行）。保留下来的只有两条路：**对话（Main Bot + CLI 原生子代理）** 与 **LOOP（确定性 DAG）**。这强力支持我们「主干确定性、Leader 限权」的设计取向。
2. **产品组织以「需求」为中心，而不是以 Agent 或会话为中心。** 一个需求可以挂**多条有序的 SOP 链**（产品 → 前端 → 后端，各自一次 Run，带依赖与交接），并有**父子需求**和**依赖需求**；对话、LOOP 都回链到需求，成本/耗时/Token 按「需求 → 泳道（lane）→ 节点」汇总（`loopforge/internal/domain/issue_sop.go:10,29`、`loopforge/internal/domain/requirement.go:15`、`loopforge/internal/domain/issue_dependency.go:43`）。
3. **Agent 与引擎之间只有一个极窄的结构化协议**：每个 Agent 节点启动时注入一个只有 316 行的 stdio MCP 小服务，暴露**唯一工具** `submit_gate_result`（`decision ∈ pass | rework | fail | human`、`reason`、`actionRequired`、`summary`、`findings[]`、`route`），结果写文件交回引擎（`loopforge/internal/gatemcp/server.go`）。引擎不解析自然语言来判断「做完没有」。
4. **「角色」资产的落地方式比 Multica 更干净**：不往仓库的 `.claude/skills` 写文件，而是把规则、技能、MCP 配置放进专用控制目录 `.agentflow/`，再用**各 CLI 的原生启动参数去“指向”它**——Claude 用 `--system-prompt-file` + `--plugin-dir` + `--setting-sources user` + `--strict-mcp-config`；Codex 用 `-c developer_instructions=…`、`-c skills.config=[{path,enabled}]`、`-c mcp_servers.*`，**零文件落进仓库**（`loopforge/internal/runtime/provider_claude.go:16-47,100-126`、`loopforge/internal/runtime/provider_codex.go:298-310`）。这需要**修正**我们此前方案 §3.1 的物化矩阵。
5. **「人工 `@` 角色」在 LoopForge 里很便宜**：并没有自建子代理框架，而是在 Main Bot 本轮上下文里写入「用户 @ 了这些角色，请用当前 CLI 的**原生子 Agent 工具**派发」，角色提示词与绑定技能随任务带上；CLI 不支持就退化为 Main Bot 自己按角色说明做（`loopforge/internal/httpapi/assistant_workbench.go:285,432,462-492`）。「动态调整流程」则是让 Main Bot 调平台 MCP 的 `workflows_save` / `issues_dispatch` 等工具。
6. **质量来自「客观门禁 + 失败自动打回 + 人工关口」三件套，而不是 Agent 自评**：节点可配命令门禁（退出码 0 才算过）、`rejectTo` 必须是**严格上游祖先**（防止回到未产出该工作的节点）、人工关口提供「通过 / 补充上下文重跑本节点 / 退回指定上游」三动作（`loopforge/internal/domain/workflow_reject.go:10`、官网「待我确认」「流程设计器」）。**但内置的「独立评审」节点没有 `rejectTo`**，评审不通过不会自动打回，需要人把问题补进需求再重派（官网场景 S08）——这是实测暴露的体验缺口。
7. **有一套现成的「运行后自动复盘」范式，比我们设想的多 Session Retro 更产品化**：RunEval 用 0–100 分六维打分（控制流 25%、耗时 20%、工具浪费 20%、Token 15%、错误恢复 10%、交付完整 10%，准入线 70），可一键把建议写回 SOP 或角色并生成新版本；另有 RSI 工作台做「监测 → 优化（历史回放）→ 灰度 → 发布/回滚」闭环（官网「运行记录」、`loopforge/docs/rsi-workbench.md`、`loopforge/internal/runeval/apply.go`）。
8. **工程成熟度较高但形态与我们不同**：Go 生产代码约 22.5 万行、测试代码约 22.2 万行（1093 个测试文件），70 个 SQL 迁移，MySQL + Docker 沙箱 + 可接入自有「执行机器」。它面向**可信团队的自托管服务**（默认监听全部网卡），不是本地桌面应用。
9. **术语陷阱**：LoopForge 的 `Space` 指「带成员、版本化产物与侧线程的对话房间」（`loopforge/internal/domain/space.go:16`），与我们打算引入的「Space = 项目分组/云端空间」**不是一回事**；它没有项目分组上层概念，只有「项目」。

---

## 一、项目画像

| 项 | 内容 | 出处 |
| --- | --- | --- |
| 定位 | 自托管的团队级 AI 研发协作平台：对话 + 可复用交付流程（LOOP/SOP）+ 人工门禁 | 官网「认识 LoopForge」 |
| 来源 | 腾讯内部平台的公开适配版；仓库 2026-07-28 创建，v0.4.5，2026-12-10 仍在提交；GitHub 6.6k star | GitHub API；`loopforge/docs/open-source-scope.md` |
| 许可证 | **MIT**（`LICENSE` 首段声明 MIT，第三方组件另列）。GitHub API 返回 `NOASSERTION` 是因为文件含腾讯声明头，不是许可证不明——**修正**此前「需核对许可证」的提示 | `loopforge/LICENSE`、`loopforge/THIRD_PARTY_NOTICES.md` |
| 技术栈 | Go 1.26（gin、gorm、MySQL；本地测试可用 SQLite）；前端 React（`chatbot/`）；Docker Compose 部署 | `loopforge/go.mod`、`loopforge/AGENTS.md` |
| 规模 | Go 生产代码约 224.7k 行 / 测试约 222.1k 行 / 1093 个测试文件；最大包 `httpapi` 75k 行、`repo` 32.6k、`runtime` 29.9k、`engine` 20.9k、`domain` 14.5k | 本地统计 |
| 驱动的 CLI | CodeBuddy、Codex、Claude Code、OpenCode、Cursor CLI、Antigravity、Kimi Code、Pi、DeepSeek Harness（官网称 9 种；README 另列 ZCode） | 官网「核心概念」、README |
| 部署形态 | 平台（Web 工作台，多人）；Local（命令行插件，**已宣布停止维护**）；可绑定自有「执行机器」 | README「LoopForge Local」 |
| 迁移与 seed | 代码里不做迁移和 seed，全部写成 `migrations/NNN_*.sql`（共 70 个）；启动只做 gorm 增量 DDL | `loopforge/AGENTS.md`「迁移与 seed」 |

---

## 二、产品组织

### 2.1 信息架构（官网「界面布局与导航速览」）

- **三块布局**：左侧 56px 全局图标栏（默认收起）、中间二级面板（仅「AI 工作台」显示对话列表与运行中的任务；进设置显示设置菜单；其余页面自动收起让表格/画布占满）、右侧主工作区。
- **七个一级入口**：AI 工作台 / 统计 / 需求列表 / **待我确认**（红色角标）/ 流程模板 / 运行记录 / AI 定时任务；底部是设置与头像（主题）。
- **项目是唯一的作用域切换**：右上角项目切换器；需求、待确认、运行、模板都按项目隔离。没有项目之上的分组层。
- **全局搜索** `⌘K` 可跳页面、需求、运行、SOP、角色。

### 2.2 概念词典（官网「核心概念白话词典」）

项目（独立工作间）→ 需求/Issue（一张任务单）→ Main Bot（对话入口）→ 角色（专科同事）→ 执行器 + API Key（底层 CLI 与钥匙）→ SOP/LOOP（流程模板）→ 人工关口 → 云端沙箱 → 产物 → MCP / 规则 / 技能。**「对话」与「运行（Run）」被明确区分**：对话是与 Main Bot 的聊天；Run 是某条 SOP 从第一个到最后一个节点的完整执行记录，带节点亮灯（绿完成、蓝运行、橙待审批、红失败）。

### 2.3 两种工作方式并存（官网「认识 LoopForge」）

| | 与 Main Bot 对话 | 运行 SOP |
| --- | --- | --- |
| 适合 | 探索、方案、快速改动、查进度 | 正式需求，澄清 → 设计 → 实现 → 独立评审 → 测试 → 人工验收 |
| 控制 | 排队消息、中途 Steer、暂停/接管 LOOP | 门禁、退回、重跑 |
| 交付 | PR/MR 或直接合并（`mode=direct`） | 文档/代码/PR + 节点产物与日志 |

两条路径共用「需求」台账：**在对话里让 Main Bot 改代码并提 PR 时，系统会自动补建一条关联需求（标记「对话工作区」）**，保证没有改动脱离台账。

### 2.4 需求详情抽屉（官网「需求列表与看板管理」）

7 个标签：概览 / 执行进展 / 产物（带 SHA-256 留痕）/ 会话 / 澄清 / 代码交付 / 验收·活动·操作日志。顶部 5 个健康指标：工作项、推进中、**需介入**（人工关口、门禁失败、报错、待确认澄清，「每天最该先看的数字」）、待合入 MR、代码仓库。看板四列：待处理 / 执行中 / 待我确认 / 已完成。需求的整体状态不是手填，而是由其下各条 SOP 泳道的运行聚合出来（`loopforge/internal/domain/requirement.go:15-88`）。

### 2.5 角色、资产与流程的组织

- **角色（设置 → 角色定义）**：4 个标签——身份（名称、定位、执行器、模型、思考强度）/ 任务（系统提示词）/ 产物与门禁（必交文件、客观校验）/ 技能与工具（规则、技能、MCP）。每次修改自动存版本，可对比与回滚。**同一角色既可作 SOP 节点负责人，也可作 Main Bot 的子代理**。
- **能力资产三类**：MCP（市场 + 个人，支持 JSON 导入）、规则（纪律红线，绑定到角色或 SOP）、技能（可上传、可从公开技能库安装，**安装时保存所选版本快照**，上游更新需手动升级）。
- **流程模板三个范围**：本项目 / 团队共享 / 内置（只读蓝图，「复制到本项目」后才能改）。内置 4 条：通用产品方案（澄清→设计→评审→人工确认）、通用前端交付、通用后端交付、通用缺陷修复。
- **版本与冻结**：画布只「挑选」角色，不在画布上改角色提示词；保存/发布流程只影响**以后新启动的运行**，在途运行用启动那一刻的冻结快照；运行暂停或失败期间可点「更新为最新 SOP」热切换并从节点重跑。

### 2.6 团队与权限

项目 Owner/管理员、普通成员、只读成员三档；项目会话可多人共享，**所有具备访问权的成员（含只读）对同一会话有完整操作权**，模型调用、Git 推送与 PR 仍使用「当前这一轮发言人」的个人凭据（`loopforge/docs/conversation-workspaces.md`）。IM 渠道（飞书/钉钉/企微）可澄清需求、回答节点提问、点卡片审批（`loopforge/docs/im-channels.md`、CHANGELOG 0.4.3）。

---

## 三、能力清单与实际效果

### 3.1 能力

| 能力 | 说明 |
| --- | --- |
| 云端沙箱与工作区 | 每个任务在隔离容器里跑；闲置时存快照休眠；**可在运行中暂停 → 在线 VS Code 改文件 → 直接继续**（Agent 优先接续原 CLI 会话） |
| 并行 DAG | 多分支并行调度；节点可按路由标签或上游 JSON 产物字段**跳过** |
| 门禁 | 命令退出码、人工、MR 三种校验模式；失败可 `loop / reject / fail / human`（`loopforge/internal/domain/workflow.go:10-20`） |
| 恢复 | 失败后「补充信息重跑当前节点」；脚本节点可「手动通过」；任意节点「从这里重跑」（保留上游结果）；整条「重新触发」 |
| 预览 | 前端「预览构建」节点归档静态站点，页面内可交互、可下载 ZIP |
| 评测与进化 | RunEval 六维打分 + 一键回写；RSI 灰度 |
| 自动化 | AI 定时任务（含共享市场）；GitHub / TAPD 同步；Feishu/DingTalk/WeCom |
| 计量 | Token/成本按节点汇总到泳道与需求，区分「成本为 0」与「成本未知」（`loopforge/internal/domain/run.go:258-272`） |

### 3.2 官方实测（官网场景 S08「对话里理清需求，交给 SOP 跑完」）

任务：做一个检查提交信息格式的 Python 命令行工具，走「通用后端交付」7 节点。

| 项 | 结果 |
| --- | --- |
| 人说的话 | 5 句 |
| 人点的确认 | 建单、派发、更新需求、重新派发、人工验收（5 次） |
| 第一次运行 | 约 17 分钟，**卡在独立评审**：29 个测试都真实通过，但评审发现 2 个真实缺陷（建议总写成 `feat`；非 UTF-8 文件崩溃） |
| 补需求后重跑 | 约 20 分钟，7/7 节点完成，31 个测试通过 |

观察：① 评审**确实抓到了测试没覆盖的问题**；② 但评审失败后**不会自动打回**（内置模板无 `rejectTo`），需要人说一句「补进需求再跑」，由 Main Bot 改需求并重派；③ 全程约 37 分钟、两次整条运行，没有「只重跑实现节点」的路径被用上；④ 澄清发生在**对话里**（Main Bot 分 5 组提问、你简答、点「保存需求」），SOP 的第一个节点「需求定型」是批处理节点，不是交互式澄清。

### 3.3 官方验证记录（`loopforge/docs/validation.md`）

- 截至 2026-10-16：Go 全量测试与 `go vet` 通过；真实 HTTP/API 套件 100 通过 / 13 跳过 / 0 失败；Chromium 回归 20 通过 / 6 跳过 / 0 失败。
- 真实模型覆盖**仅 CodeBuddy 的一个模型**走通完整交付 LOOP（4 个角色、3 个真实测试、人工审批、交付汇总、AI 评测）；**Codex 与 Claude 的付费服务未实测**，只做了命令/协议/凭据边界测试。
- 明确列出未执行项：外部知识库读写、企业通知的真实投递。
- 官方自述「历史结果不构成对后续版本的认证」。

### 3.4 已知局限（来自文档与源码）

| 局限 | 依据 |
| --- | --- |
| 内置评审不通过不自动打回 | 官网 S08 注意事项；内置 SOP 的 `review` 节点无 `rejectTo`（种子 `loopforge/migrations/seed/001_public_catalog.sql`） |
| 并行分支的 `rejectTo`/路由有限制：按仓库范围的脚本路由与产物条件被拒绝，须用「运行级」路由节点 | `loopforge/docs/sop-conditional-routing.md` |
| 重跑不撤销已执行分支写入共享工作区的文件 | 同上 |
| 对话工作区默认从**空目录**开始，不预检出仓库，由 Agent 自行 clone | `loopforge/docs/conversation-workspaces.md` |
| 安全模型面向「可信团队」，Docker socket 挂载等同于宿主权限 | README「More setup details」 |
| 聊天工作台界面目前仅中文 | README |
| Local 版已停止维护 | README |
| 线性模板为主：内置 4 条都是单链（产品方案 5 节点，其余 7–8 节点），并行/条件分支需用户自己画 | 种子数据 |

---

## 四、实现方式（源码级）

### 4.1 工作流模型

- **节点** `WorkflowNode`（`loopforge/internal/domain/workflow.go:39-129`）：类型 `agent | script | approval | sop`（外加预览构建）；字段含 `AgentID`、`ExecutorID`、`ExecutionRunnerID`（节点级绑定执行机器）、`ArtifactOutputs`（必交产物契约）、`JoinRule`、`DefaultTarget`、`RejectTo`、`OnFailure`、`RetryStrategy(targeted_fix|full_redo)`、`CarryOver`、`MaxAttempts`、`MaxReworks`、`NodePrompt`、`Approvers`（谁能审批）、`KnowledgeRefs`、`MetricStage`（澄清/开发/测试，用于耗时统计）、通知。
- **边** `WorkflowEdge`（`workflow.go:131-146`）：`when: success` 加可选 `Condition`，类型只有 `route`（路由标签）和 `artifact`（JSON 指针 + 标量比较）。作者刻意写明「**声明式，不是表达式语言**」。
- **DAG 校验** `ValidateWorkflowDAG`（`loopforge/internal/domain/workflow_graph.go:7`）：用入度法检测环；错误信息明确「必须是 DAG，受控返工请用 `rejectTo`」。**返工路径与执行图分离**。
- **`rejectTo` 约束** `ValidateWorkflowRejectTargets`（`workflow_reject.go:10`）：目标必须存在、不能是自己、**必须是该节点的严格上游祖先**，否则拒绝保存。
- **版本**：`WorkflowDefinition` 带 `Version`、`Revision`、`PublishedRevision`、`Status(draft|published|archived)`、`Shared`、`ProjectID`、`Generic`（内置）、`SourceTemplateVersion`；运行启动时把定义连同沙箱规格、角色执行器默认值、**路由角色指纹**一起冻结进 `Run.WorkflowSnapshot`（`workflow.go:189-230`）。路由节点的角色在重跑前会校验指纹，角色被改过则拒绝从该节点重放（`loopforge/internal/engine/workflow_routing.go:21-92`）——防止「路由依据」在中途漂移。
- **标签**：`MetricCategory`（需求开发/Bug 修复…）与 `SOPLane`（产品/前端/后端/设计/修复）正交，前者回答「是需求还是 Bug」，后者回答「哪条角色链」（`loopforge/internal/domain/sop_lane.go`）。

### 4.2 运行引擎

- **运行实体** `Run`（`loopforge/internal/domain/run.go:10-60`）：`WorkflowSnapshot`、`Nodes map[nodeID]*NodeRun`、事件、遥测、Token 用量、`HumanContext`、`PauseRequested/CancelRequested`、**租约**（`OwnerInstanceID`、`LeaseUntil`、`Generation`）、`Revision`（乐观锁）。节点另存 `run_nodes` 表，工作流快照存 `runs.snapshot`。
- **节点状态** `NodeRun`（`run.go:162-198`）：`Status`（含 `running`、`pending_input`、`waiting_approval`、`succeeded`、`failed`、`skipped`…）、`Attempt`、`ReworkCount`、`GateResult`、`RouteDecision`、`SkipReason`、`ChildRunID`、`SessionID/ResumeSessionID`、`Provider/Model`、用量。
- **就绪判定** `nodeReadiness`（`workflow_routing.go:319`）：等**所有**入边都有决定后再判断——上游 `skipped` 计入跳过；上游成功但边是条件边则看 `RouteDecision` 是否选中；全部选中或无条件 → 就绪；有跳过 → 默认整体跳过（`all_success`），除非 `JoinRule == none_failed_min_one_success` 且至少一条成功。
- **并行与互斥**（`loopforge/internal/engine/parallel_exec.go:1-30`）：并行分支各自是 goroutine；互斥锁键只有三种——`(run,node)` 一个节点同时只有一次执行、`(工作区所有者,agent)` 同一角色的一次 CLI 调用（因为角色的控制目录按 Agent ID 命名，同检出里的两个同角色节点要排队）、`run` 的执行机器绑定。其余（准备、检出、物化产物输入）由 `nodeMu` 保护。
- **结果落库的写栅栏**（`node_outcome.go:43`）：`shouldCommitNodeOutcome` 要求租约代数一致且节点仍在飞行；并行分支里一次返工可能把运行中的兄弟节点重置为 pending，它**迟到的结果不能覆盖重置**。失败结果还要核对 attempt。
- **失败处理**：`gateReworkReject`（`node_outcome.go:159`）——Agent 提交了 `rework` 且引擎能路由到上游时，直接回退，**不再在本节点烧本地重试次数**；`MaxAttempts` 管本地重试，`MaxReworks` 管回退次数，`RetryStrategy` 区分只修补或整节点重做。
- **恢复动作**（官网「SOP 暂停介入、局部重跑与恢复」）：暂停/继续、补充信息重跑当前节点、手动通过脚本节点、从节点重跑（工作区已被清理则先从快照恢复，没有快照则重新检出并注入已归档的上游产物）、更新为最新 SOP、轮次耗尽后「重试本节点 / 不重试」。

### 4.3 Agent → 引擎：`submit_gate_result`

`loopforge/internal/gatemcp/server.go`：一个**每次节点调用都由引擎生成配置**的 stdio MCP 服务，只暴露 `submit_gate_result`。输入 schema（`additionalProperties:false`）：

- `decision`：`pass | rework | fail | human`（必填）；`reason`（必填，≤4000 字符）；
- `actionRequired`（`human` 时必填）、`summary`；
- `findings[]`（≤50 条，每条 `severity` / `title` / `evidence`）；
- `route`：字符串或字符串数组（≤50 个标签），仅在 `pass` 或 `human` 时允许；
- **只接受一次**：重复调用返回 `already submitted`；写入由引擎指定的结果文件路径。

设计要点：Agent 的「做完了没有、要不要人看、往哪条分支走」都经**结构化、有上限、只能提交一次**的通道交回；Codex 对该工具预置 `approval_mode="approve"`，因为无人值守节点无法回答审批提问（`provider_codex.go:333-335`）。`human` 决定会让节点进入 `waiting_approval`，其 `actionRequired` 即是展示给人的问题（`run.go:202-215`）。

### 4.4 角色与资产物化（与 Multica 的关键差异）

`materializeInvocationForDriver`（`loopforge/internal/runtime/materialize.go:41-215`）对每次**调用（invocation）**：

1. 在工作区建专用控制目录 `.agentflow/`：`skills/`、`rules/`、`mcp/`、`hooks/`、`config/<agentID>/`、`bindings/<agentID>/`，并用相对软链把该角色的视图拼好；目录用 `os.Root` 式的安全打开，拒绝符号链接穿越。
2. 把**规则**（按优先级排序）与「**Selected Skills**」清单（名称、描述、`SKILL.md` 路径、根目录）写成 `config/<agentID>/agent-system.md`，其中明确写道：「只有链接到该 Agent 的技能可用，**忽略仓库或用户级 Agent CLI 配置**」。技能文件写入共享的 `skills/<id>/`，**已存在且未变的技能不重建**，因为并行的别的 Agent 可能正在读。
3. 生成 `mcp.json`，合入「门禁 MCP」「浏览器 MCP」；**不发现仓库自带的 MCP 配置**——「Agent 定义是无人值守运行唯一的工具白名单」。
4. 交给 Provider 适配器把它们**用 CLI 原生参数指向**：

| CLI | 指向方式 | 仓库是否被写入 |
| --- | --- | --- |
| Claude Code | `--system-prompt-file .agentflow/<id>/agent-system.md`、`--plugin-dir .agentflow/<id>`（技能被包装成 Claude 插件，写 `.claude-plugin/plugin.json`）、`--mcp-config`、`--strict-mcp-config`、`--setting-sources user`（排除项目/本地 settings）、`--permission-mode bypassPermissions` | 仅 `.agentflow/` |
| Codex | `-c developer_instructions=<系统提示>`、`-c skills.config=[{path=…,enabled=true}]`、`-c mcp_servers.<id>.*`；私有 `CODEX_HOME` | 仅 `.agentflow/` |
| 其它 | 各自 Provider 适配器 | — |

5. **进程隔离**：`PrivateHome: true`（每次调用私有 HOME，凭据按需注入）；Docker / bwrap（Linux）/ seatbelt（macOS）作为隔离边界，因此 Codex 在其内以 `danger-full-access` 运行（容器本身是边界）。
6. **仓库不被污染**：把 `.agentflow/` 写进该检出的 `.git/info/exclude`（据其工作区为一次性沙箱克隆推断这样做是安全的）；若 `.git` 是文件则改写 `.agentflow/.gitignore`（`loopforge/internal/runtime/git_isolation.go:36,79,127-170`）。**这一手段只在「工作区是可丢弃克隆」时才安全**——对 RedWhisk 的主仓目录不能照搬，需要 Multica 式的进程级 `core.excludesFile`。

> **与 Multica 的方案对比**：Multica 把技能写进各 CLI 的**原生发现目录**（`.claude/skills` 等）并靠清单回滚；LoopForge 把一切放进私有控制目录，用**启动参数**让 CLI 只看这一份。后者对 Claude/Codex 更彻底，代价是**每个 CLI 都要写适配器**，且依赖 CLI 提供「指向」能力（Claude 的 `--plugin-dir`、Codex 的 `skills.config`）。RedWhisk 已有 6 个 Provider 的启动层，适合走这条路并**逐个 Provider 判定**可用的指向参数。

### 4.5 Main Bot 与 `@角色`

- Main Bot 是一个**长驻的 CLI 对话**，不是自写的 Agent 框架。
- 用户 `@角色` 时，`assistant_workbench.go:462-492` 往本轮上下文追加：「用户本轮 @ 了角色：`「名称」→ 子 Agent 标识`；用当前 CLI 的原生工具派发给对应子 Agent；多个角色互不依赖时可并行；CLI 无法派发时如实说明并按角色说明处理」，同时附上角色提示词、规则与技能说明（`subagentRolePrompt` / `subagentRules` / `roleSkillInstructions`）。第 432-436 行进一步约定：续作同一角色优先复用其子 Agent 上下文，任务无关、需并行、用户要求新开或复用失败时才新派。
- 各 CLI 的子代理适配在 `loopforge/internal/runtime/claude_code_subagents.go`、`agent_cli_cursor_subagents.go`、`agent_cli_kimi_subagents.go`、`agent_cli_antigravity_subagents.go` 与 `loopforge/internal/httpapi/assistant_codex_subagents.go`（把 CLI 的子代理事件翻译进 UI）。
- 偏好项 `ProactiveRoles`：Main Bot 可在未被 `@` 时**主动**委派角色；直接点名某角色（Pi）时关闭主动委派。
- **平台操作以 MCP 工具暴露**（保留服务 `agentflow-platform`，`loopforge/internal/engine/assets.go:19`），代码中出现的工具名包括 `issues_save` / `issues_dispatch` / `issues_list` / `issues_comments_add`、`workflows_save` / `workflows_publish` / `workflows_clone`、`agents_save`、`runs_start` / `runs_retry` / `runs_resume` / `runs_approve` / `runs_reject` / `runs_wait` / `runs_signals` / `runs_control_get`、`projects_*`、`tasks_*`，以及一组 `workbench_*`（打开工作区、读写文件、命令、浏览器、产物发布、PR）。同一套能力也供本地 IDE 通过 MCP 使用（官网场景 S07）。*（已核实工具名存在；各调用方的授权矩阵未逐一核对。）*

### 4.6 需求、SOP 链与依赖

- **`IssueSOPBinding`**（`issue_sop.go:10`）：需求上一条链中的一环——`WorkflowID`、`Order`、`AssigneeUserID`、`DependsOn`、`Handoff`。
- **`SOPPlaybook`**（`issue_sop.go:29`）：**项目级命名的 SOP 组合（套餐）**，带默认项。这是 LoopForge 里**最接近「Agent Team 模板」**的东西，但它组合的是「流程」而不是「角色」。
- **泳道** `RequirementLane`：每条绑定在需求里展示为一条泳道，含最近 Run、状态、运行次数、失败次数、Token、成本、耗时、依赖与交接、**子 Run 的阶段树**（`requirement.go:15-38`）。
- **父子与依赖**（`issue_dependency.go:1-70`）：`ParentID`、`DependsOn`（上限 50）；**未完成的依赖与未完成的子需求都算前置**；已取消的子需求不阻塞父需求，已取消的**依赖**仍阻塞（下游丢了输入，需要人替换）；已删除的前置不再阻塞。
- **同一需求多次对话派发**：派发 LOOP 时可沿用对话工作区里的代码、提交与未提交改动（Runner ≥ 0.12.3），`RequirementSpace.LaneInputs` 记录每次派发所基于的产物版本，**后续编辑产物不会改写历史**（`space.go:23-25`）。

### 4.7 运行评测与自进化

- **RunEval**（`loopforge/internal/runeval/`、`loopforge/internal/domain/run_eval.go`）：运行结束后用大模型读全链路 Trace，按六维打分并给出「建议」；`ApplyRecommendation` 把建议落到 SOP（改节点打回目标、重试上限）或角色（追加防踩坑指令、增删验证门禁），**生成新版本且不动历史运行的冻结快照**（`runeval/apply.go:10,70-176`）。
- **RSI 工作台**（`loopforge/internal/evolution/`、`loopforge/docs/rsi-workbench.md`）：每个 SOP 独立开关（默认关，避免意外烧 Token）；累计 N 次终态运行触发；P1>P2>… 优化目标（省 Token / 省工具 / 提速度 / 一次成功）；先**隔离历史回放**验证，再**50% 灰度**对比真实指标，再发布或回滚；连续 3 次无收益自动休眠；后台任务默认不使用平台共享 Key。资产版本不可变，回滚是「追加一条 `source=rollback` 的新版本」。

### 4.8 自由协作的退役（重要的反面证据）

`loopforge/internal/domain/group_plan.go` 保留 `GroupPlanItem` 仅为「历史运行快照能无损往返」；`Run.HistoricalGroup()` 标明「已退役角色群的记录，没有可恢复/重试的 LOOP 图」（`run.go:98-101`）。迁移 020 把真正有角色或派发节点的旧群**全部取消**，仅把没有成员的普通聊天工作区转成 `workspace` 类 Run。保留的两条路径的取舍是：**确定性可复现的流程** 与 **以 CLI 原生子代理为载体的轻量委派**，而不是由平台调度的开放式多 Agent 群聊。

---

## 五、与我们已有调研与方案的逐项对照

| # | 我们此前的结论/方案 | LoopForge 的证据 | 判断 |
| --- | --- | --- | --- |
| 1 | 自研薄引擎，不引入框架 | LoopForge 自己也是自研引擎（Go），且很「薄」：节点 4 类 + 声明式条件 + 无表达式语言 | ✅ 强化 |
| 2 | Leader 只在少数点参与，主干确定性 | 退役了自由协作；主干完全确定；Main Bot 只在对话态 | ✅ 强化，且提示**对 Leader/`@` 指令要限权** |
| 3 | 槽位 + Team 绑定 + 节点裁剪 | LoopForge 是**节点直接绑角色**，无 Team 层；裁剪靠「复制模板后改」与「运行期条件路由 `skipped`」；组合层是 `SOPPlaybook`（SOP 链） | ⚠️ **我们多了一层间接，需论证必要性**。建议 MVP 先做「模板节点绑角色 + 项目复制改」，Team 作为「角色集合 + 默认模板组合」后置 |
| 4 | 同节点多 Agent：组合节点为默认 | LoopForge 用 **Sub-SOP 节点**（子 Run，`ChildRunID`）；对话态用 CLI 原生子代理；无「组合节点」 | ✅ 可简化：把组合节点实现为 **Sub-workflow 节点**，复用同一引擎，不另造类型 |
| 5 | 人工 `@` 角色建子 Issue / 改计划，经受控工具 | `@角色` = 上下文注入 + CLI 原生子代理；建子需求/改流程 = Main Bot 调平台 MCP；`ParentID`/`DependsOn` 已是需求一等字段 | ✅ 方向一致；**实现可更省**：`@角色` 不必自建子代理，可复用各 Provider 的原生子代理能力 |
| 6 | 人工门禁三动作（通过 / 补充重跑 / 退回） | 完全一致，且「补充上下文」写入 `HumanContext` 注入下游；关掉页面不会超时，任务原地等待 | ✅ 采纳；补充：**节点可配置谁有权审批**（`Approvers`） |
| 7 | 计划修订只改未执行节点、版本化 | LoopForge **没有运行中改图**：改的是定义，运行用冻结快照，改完用「更新为最新 SOP」手动热切换并从节点重跑；路由角色有指纹防漂移 | ⚠️ 我们的「运行中计划修订」比 LoopForge **更激进**；建议先做「**不可变快照 + 显式热更新**」，再考虑插入/跳过 |
| 8 | Skill 物化：worktree 内写各 Provider 原生目录 + excludes + 回滚 | LoopForge 用**专用控制目录 + CLI 原生指向参数**，并把 `.agentflow/` 加入 exclude | ⚠️ **修正**：优先选「指向参数」（Claude `--plugin-dir`/`--system-prompt-file`，Codex `-c skills.config`），写原生目录仅作无指向能力的 Provider 的退路 |
| 9 | Role 的 `instructions` 作常驻前缀，Skill 按需 | LoopForge：Role 提示词 + 规则 + 「Selected Skills」清单合成 `agent-system.md`；并明确「忽略仓库与用户级 CLI 配置」 | ✅ 一致；补充：**隔离用户/项目级配置**（`--setting-sources user`、`--strict-mcp-config`）是无人值守节点的必要条件 |
| 10 | Agent→平台通信用本机 hook socket 与薄 CLI | LoopForge 用**每次调用生成的 stdio MCP + 结果文件**，且平台 MCP 另有 HTTP 服务 | ⚠️ 可更新决策：**节点终态（pass/rework/human/route）走「调用级 stdio MCP + 结果文件」更稳**（有 schema、只能提交一次、与 CLI 无关）；建子需求等平台写操作再选 hook socket 或 MCP |
| 11 | 多 Session Retro：Telemetry + 用户触发聚合复盘 | LoopForge 的 RunEval 是**自动化、有评分、可一键回写**的复盘，但对象是 **SOP/角色**；`retro` 的对象是**仓库环境**（AGENTS.md、lint 等） | ⚠️ 两者**互补而非替代**：采纳 RunEval 式「六维打分 + 回写」做**流程级**复盘，保留 `retro` 做**环境级**复盘 |
| 12 | Issue 状态保持 4 态，由 Run 推导 | LoopForge 需求状态由泳道聚合；看板四列正是 待处理/执行中/待我确认/已完成 | ✅ 一致；补充「**需介入**」这个聚合指标值得直接借用 |
| 13 | 澄清必须人工确认才流转 | LoopForge 的澄清在**对话**里完成，确认后「保存需求」再「派发 SOP」；SOP 内的「需求定型」是批处理节点 | ✅ 一致，且证明**交互式澄清不应放进 DAG 节点**，而应是 Session，再以「保存需求/派发」为人工边界 |
| 14 | Space = 项目分组/云端预留 | LoopForge 的 `Space` 是对话房间；**无项目上层概念** | ⚠️ 我们的 Space 没有 LoopForge 参照物；避免沿用其术语。可参考 Mira/Multica |
| 15 | 工作量估算（Phase 0–4） | LoopForge 引擎+门禁+物化已有 20 万行量级；但**我们不需要沙箱、MySQL、多租户、IM** | 估算无需上调，但「Sub-workflow、`skipped`/汇合、冻结快照、Gate 协议」要明确纳入 Phase 2 |

---

## 六、对 RedWhisk 改版的建议

### 6.1 采纳（高优先级）

1. **`submit_gate_result` 式结构化终态通道**：为每个节点调用生成一次性 stdio MCP，`decision ∈ pass/rework/fail/human`、`reason`、`actionRequired`、`findings[]`、`route`；写结果文件交回；只能提交一次；对 Codex 预置免审批。
2. **工作流定义/运行分离 + 冻结快照 + 显式热更新**：定义带 `version/revision/status`；Run 启动时冻结（含各节点解析后的角色与执行器、路由角色指纹）；暂停/失败时可「更新为最新流程」再从节点重跑。
3. **声明式条件 + `skipped` + 汇合规则**：条件只支持「路由标签」与「JSON 产物字段等值」，不引入表达式；`skipped` 为一等状态；汇合规则二选一。
4. **`rejectTo` 必须是严格祖先**，返工路径与执行 DAG 分离；节点有 `MaxAttempts` 与 `MaxReworks` 两个独立预算。
5. **人工关口三动作 + `HumanContext` 注入 + 谁能审批**；并聚合成统一的「待我确认」收件箱与「需介入」计数。
6. **Provider 级「指向式」物化**：先做 Claude（`--system-prompt-file` + `--plugin-dir` + `--setting-sources user` + `--strict-mcp-config`）与 Codex（`-c developer_instructions` / `skills.config` / `mcp_servers`），其余 Provider 逐个判定；控制目录放在受管位置并以进程级 excludes 保护主仓。
7. **需求为中心的聚合**：Run 的耗时/Token/成本汇总到「需求 → 泳道 → 节点」；支持一条需求挂多条流程（产品 → 前端 → 后端）与父子/依赖需求。
8. **Run 评测**：六维打分 + 一键回写为新版本，历史快照不受影响。

### 6.2 调整（中优先级）

- **Team 层后置**：MVP 用「模板节点绑角色，项目内复制模板后裁剪」，Team = 「角色集合 + 默认模板组合」，等真实需求出现再抽象槽位。
- **组合节点 = Sub-workflow 节点**：不另设类型。
- **`@角色`**：先复用各 Provider 的**原生子代理**能力（Claude 子代理、Codex 子代理等），平台只负责注入角色上下文与登记；无原生支持的 Provider 退化为「当前会话按角色说明执行」。
- **运行中计划修订**：第一阶段只做「不可变快照 + 热更新 + 从节点重跑」，**暂不做运行中插入/重排**。
- **评审失败打回默认开启**：我们的内置评审节点应带 `rejectTo`（LoopForge 的缺口）。

### 6.3 不采纳

- Docker 沙箱与 Runner 体系、MySQL/多租户账号体系、IM 渠道、AI 定时任务市场、知识库连接器、RSI 灰度（体量大且与本地桌面定位不符；可在后期按需评估）。
- 自由协作的「群」与共享计划表（已被其自身淘汰）。
- 其 `Space` 术语与模型。

### 6.4 RedWhisk 侧的产品形态差异（需在原型阶段重点设计）

| 维度 | LoopForge | RedWhisk（建议） |
| --- | --- | --- |
| 交互澄清 | 在 Web 对话里；SOP 外 | 保持**真实 Session** 多轮交互，结论以「保存/确认」为人工边界 |
| 过程可见 | 运行详情页：节点拓扑 + 工具轨迹 + 在线 VS Code | Team 聊天室 + 下钻真实 Session（TUI 或结构化）；沿用现有代码/终端工作区 |
| 暂停介入 | 暂停 → 在线改文件 → 继续（接续原 CLI 会话） | 已有本地 worktree 与 TUI，可原生做到；需把「暂停节点」与「Session 续接」对齐 |
| 隔离 | 容器/沙箱 | 本地 worktree + 进程级 excludes；不做容器 |
| 凭据 | 平台托管的个人凭据按发言人注入 | 沿用用户本机登录态 |

---

## 七、风险与未核实项

- **官网文档与源码的版本差**：官网部分页面（如角色「4 个标签」）描述的是 UI；本文关于引擎行为的结论均已落到源码，但 UI 细节以官网为准，未逐屏核对。
- **未运行 LoopForge**：本次没有部署实例，所有「实际效果」来自官方文档中的实测记录与验证文档；官方记录只覆盖 CodeBuddy 一个模型，**Codex / Claude 的端到端效果未被官方验证**，不能外推。
- **MCP 授权矩阵**：平台 MCP 的工具名已核实存在，各调用方（节点 Agent、Main Bot、外部 IDE）可用哪些工具、如何鉴权，没有逐一核对。
- **RSI 灰度效果**：只读了设计文档与评分口径，没有看到真实收益数据。
- **子代理适配**：`claude_code_subagents.go` 等只确认存在，未深读各 CLI 的差异。
- **许可证**：`LICENSE` 为 MIT；第三方组件见 `THIRD_PARTY_NOTICES.md`。若将来要拷贝任何代码，仍需逐文件核对来源声明。

## 八、建议的下一步

1. 按本文 §五 的 ⚠️ 项**修订方案文档**：Team 层后置、组合节点并入 Sub-workflow、运行中改图降级、物化矩阵改为「指向式」、终态通道改为调用级 stdio MCP、复盘拆为「流程级（RunEval 式）+ 环境级（retro）」。
2. 在原型阶段重点出三张图：**需求 → 泳道 → 节点** 的聚合视图；**Team 聊天室 ↔ 真实 Session 下钻**；**待我确认收件箱 + 三动作**。
3. 做一个**两天的技术验证**：只用 Claude 与 Codex 两个 Provider，验证「指向式物化 + `submit_gate_result` 通道」在 RedWhisk 现有 `agent/` 层的可行性（不改 UI）。
