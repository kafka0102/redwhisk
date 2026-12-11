# Agent Team 调研：Skill 物化、角色结构、团队工作流、Space 分层与 LoopForge / Mira / Agent 协作框架对照

> 调研日期：2026-12-10（补充调研 2026-12-11）
> 配套方案文档：[Agent Team 可行性评估与初步方案](../superpowers/specs/2026-12-10-agent-team-feasibility-and-preliminary-proposal.md)
>
> 一手来源（文中以「路径:行号」或 URL 标注）：
> - **Multica**：`/Users/yujianjia/workspace/open/coding/multica`（简记 `multica/...`）
> - **Orca**：`/Users/yujianjia/workspace/open/coding/orca`（简记 `orca/...`）
> - **T3 Code**：`/Users/yujianjia/workspace/open/coding/t3code`（简记 `t3code/...`）
> - **Paseo**：`/Users/yujianjia/workspace/open/coding/paseo`（简记 `paseo/...`）
> - **Mira 官方中文文档**：[mira.pro/docs/zh/quickstart](https://mira.pro/docs/zh/quickstart) 及 `workbench` / `bots` / `concepts` / `messaging` / `orchestrate` / `team` / `organizations` / `skills-tools` 各章，另有纯文本 [llms-full.zh.txt](https://mira.pro/llms-full.zh.txt)
> - **LoopForge**：[github.com/Tencent/LoopForge](https://github.com/Tencent/LoopForge) 的 README、`docs/sop-conditional-routing.md`、`docs/conversation-workspaces.md`、`docs/architecture.md`（2026-12-11 直接下载阅读，简记 `loopforge/...`）
> - **本机 Skills**：`/Users/yujianjia/.agents/skills/{retro,matt-dev-workflow}`
> - **框架元数据**：GitHub REST API 与 crates.io API（2026-12-11 实测）
> - **RedWhisk 本仓**：以相对链接指向真实文件
>
> **来源可信度说明**：Multica / Orca / T3 Code / Paseo / LoopForge / Mira 均为源码或官方文档原文核查。LangGraph、OpenAI Agents SDK、Google ADK、Microsoft Agent Framework、CrewAI、Claude Agent SDK 的**机制描述**来自对各官方文档的检索摘要，**未逐页核对原文**，仅用于借鉴设计，落地前须复核；仓库星数、许可证、版本号为 API 实测值。
>
> 与既有调研分工：[2026-12-07 T3 Code Skill 加载](./2026-12-07-t3code-composer-command-syntax-and-skill-loading-research.md)、[2026-12-08 Multica/Orca 多 Agent 与 Handoff](./2026-12-08-multica-orca-agent-team-and-handoff-research.md)、[2026-12-10 Multica MCP 能力](./2026-12-10-multica-mcp-capabilities-research.md)、[2026-12-10 Multica 流程集成与调度](./2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md) 已详述的内容不再重复，本文只补新命题。

---

## 结论摘要

1. **Skill 不会污染仓库——前提是平台自己做隔离。** Multica 的做法是：Skill 存数据库 → Daemon 按 `hash` 缓存 bundle → 每次任务**物化到一次性目录**，再用四层手段保证不碰用户仓库（隔离 worktree、进程级 `core.excludesFile`、`skip-worktree` + 标记块回滚、`in_place` 模式的清单式精确回滚）。Codex 更彻底：任务级 `CODEX_HOME`，Skill 完全不进仓库。RedWhisk 现状只有「扫描本地目录 + 存路径」，没有安装、没有包体存储、没有运行时按角色物化（§二）。
2. **Agent 的「描述」应当是常驻提示词，不应做成按需加载的 Skill。** Multica 把 `Description`（给花名册和路由看）与 `Instructions`（常驻前缀，写入 `CLAUDE.md`/`AGENTS.md`）分开，Skill 另行按需物化；Mira 建议职责「写短」；Claude Agent SDK 的 subagent 也把 `description` 当路由信号、`prompt` 当系统提示（§三）。
3. **LoopForge 是与本需求最接近的开源实现**（Go + MySQL + Docker，6.6k star）：角色（Role）+ LOOP 工作流（Agent / Script / Human gate / Sub-LOOP 节点）+ 条件路由与汇合规则 + 人工门禁「批准 / 补充上下文重跑 / 退回指定步骤」+ Main Bot 在对话里把项目角色当子代理调用。**但它是服务端平台，不是可嵌入的库**，且依赖 Docker 沙箱与 MySQL，与 RedWhisk「本地 Tauri + SQLite + 直接驱动 CLI Agent」形态不同，不宜直接引入，应借鉴其模型（§四）。
4. **没有现成框架适合直接当 RedWhisk 的引擎。** LangGraph / OpenAI Agents SDK / Google ADK / CrewAI / MS Agent Framework 均为 Python（或 TS）进程内 LLM 编排，面向「自己调模型 + 自己的工具」；RedWhisk 编排的是**外部 CLI Agent 会话**（Codex/Claude/OpenCode/…，每个自带 session、worktree、权限卡）。可直接复用的是**协议与小型库**：ACP、MCP、Agent Skills 约定、`petgraph` 之类的图校验，而不是编排框架（§五）。
5. **「节点—Agent」映射的业界共识是三层**：流程模板定义节点与槽位（role slot），团队/项目把槽位绑定到具体 Agent，运行时把解析结果**快照**进 Run。Multica 的 `IssueWorkflow` 把 handler 绑在状态列上，LoopForge 把 role 绑在节点上并允许项目复制模板后改，两者都支持裁剪（§六）。
6. **同一节点多 Agent 有三种成熟模式**：组合节点 / Sub-LOOP（LoopForge）、父子 Issue + `stage` 屏障（Multica）、Leader 把成员当子代理或 `@mention` 委派（Multica Squad、LoopForge Main Bot、Claude SDK subagent、OpenAI agents-as-tools）（§六）。
7. **「人工 `@` 某 Agent 做特殊处理（拆子 issue、改流程）」本质是：让 Agent 持有一组受控的平台工具**。Multica 用 `multica issue create --parent --stage` CLI；LoopForge 用 `@` 选择器 + MCP/HTTP API；动态改流程的风险高，业界做法是**只允许改尚未执行的节点 + 版本化 + 过人工门禁**（§六）。
8. **多 Session 的 `retro` 盲区是真实的**：`retro` 声明 `disable-model-invocation: true` 且默认只读单个 session，主会话看不到子代理内部的导航与工具摩擦（`recovery-and-retro.md` 第 51 行）。解法是平台沉淀每个 Run 的 Telemetry，由用户显式触发聚合复盘（§七）。

---

## 一、Mira 架构要点（官方文档）

Mira 的页面结构在本任务中给出两点最有价值的参考：

| 主题 | 事实（出处章节） | 对 RedWhisk 的启发 |
| --- | --- | --- |
| 三层形态 | 工作台（本机免费）→ 团队（协作空间）→ 云端；服务端即「空间」，在左栏顶部空间菜单切换；本机默认直接进「这台电脑」，不强迫选空间（`concepts`、`cloud-hosts`） | Space 概念做成**渐进显露**：只有一个本地空间时界面不变 |
| 助手 | 起了名字、有「一句话职责」的智能体，背后是 Claude Code/Codex 等 + 模型；文档明确建议「写短：越长越复杂，助手反而越容易跑偏」；技能不选则按职责自动挑（`bots`） | 角色描述要短而硬；技能与描述分离 |
| 聊天不等于派活 | 聊天是回答；真要做事为这件事**开一个真实会话**并记成事项；助手每件活都是真会话，可随时打开细看、直接对智能体说话（`bots`） | **团队聊天室 + 真实 Session 下钻**的直接依据 |
| 目标空间 | `/goal` → 对齐中 → **待确认（人确认某个版本后才开工）** → 执行中（任务图/看板/关键路径）→ 需要你（仅范围/安全/权限/不可逆决定暂停）→ 待验收 → 已完成（`orchestrate`） | 需求澄清必须人工确认才流转，后续自动流转 |
| 会话互联 | `@对话[名]` 就地开启互联；5 个工具 `list_sessions` / `read_session` / `send_session_message` / `read_session_message` / `start_session`；限流 30 条、链条深度 24 跳、5 分钟 12 条无真人乒乓熔断；账本落本地 JSONL（`messaging`） | Agent 间通信要有**硬熔断**与可审计账本 |
| Skills | 全局 `~/.mirasim/skills`，工作区 `<workspace>/.mirasim/skills`；支持从 GitHub 装、新建、从其他智能体搬入；CLI `skill install --source <url> --scope global`；**无压缩包上传**（`skills-tools`） | 安装来源至少支持 URL；工作区级可随仓库提交 |
| 组织 | 组织拥有空间、共用席位池与额度池（`organizations`） | Space 之上不必现在做组织 |

---

## 二、Skill 安装、存储、运行时物化：AI 到底去哪找 Skill？会不会污染仓库？

### 2.1 五方对照

| 维度 | Multica | Orca | T3 Code | Mira | RedWhisk 现状 |
| --- | --- | --- | --- | --- | --- |
| 安装/导入 | URL（GitHub / Skills.sh / ClawHub）、`.skill`/`.zip` 压缩包上传、本机 Runtime 本地技能导入、手动创建、内置 | Bot 自有 `skills/` 目录；项目关联技能用清单同步；Bot 可分享 | **无安装**，仅扫描各 Provider 目录（全文检索 `zip`/`install` 只命中与 Skill 无关的 PR 工具） | GitHub 安装 / 新建 / 从智能体搬入 | **仅本地扫描 + 存路径引用** |
| 存储 | PostgreSQL `skill` + `skill_file` + `skill_version` + `agent_skill` | Bot home 目录 | 不存储 | 文件系统 | `saved_agent_skills.skill_paths_json`（只存路径） |
| 运行时物化 | 每任务一次性目录（见 §2.2） | 链接/受控拷贝进 Bot home 的 `.claude/skills`、`.agents/skills` | Provider 自行发现 | Provider 自行发现 | 不物化，依赖用户本机已有目录 |
| 防污染 | 四重机制 | Bot home 独立于代码仓；改代码派给独立 worktree Worker | — | 工作区级放 `.mirasim/skills`（可提交，非隐藏污染） | 不涉及（从不写） |

### 2.2 Multica 的完整链路（回答「Skill 下载到哪、会不会污染仓库」）

1. **存储**：Skill 是数据库实体（`multica/server/pkg/db/generated/models.go:140-145,1980-2023`），带多文件与版本。
2. **导入入口**：`ImportSkill` 同时处理 URL（GitHub / Skills.sh / ClawHub，`multica/server/internal/handler/skill.go:2443-2511`）与 multipart 压缩包（`multica/server/internal/handler/skill_import_archive.go:22-250`）：压缩包上限 16 MiB，取最浅的 `SKILL.md` 为根，校验 zip-slip / NUL / 盘符路径，冲突策略 `fail | overwrite | rename | skip`。
3. **本机缓存**：Daemon 把 bundle 按 `<cache_root>/<workspaceID>/<source>/<skillID>/<sha256>/bundle.json` 缓存，读取时重算 manifest 哈希校验，写入走临时目录 + 原子重命名（`multica/server/internal/daemon/skill_cache.go:17-155`）。
4. **物化到哪里**：由 Provider 决定（`multica/server/internal/daemon/execenv/context.go:327-458`）。
   - **隔离 Home 型（完全不碰仓库）**：Codex 在 `<envRoot>/codex-home/` 合成任务级 `CODEX_HOME`，`auth.json` 软链、`config.toml` 复制，Skill 直接写 `codex-home/skills/`，被禁用的本机 Skill 以 `[[skills.config]] enabled = false` 屏蔽（`multica/server/internal/daemon/execenv/codex_home.go:198-250`、`multica/server/internal/daemon/execenv/runtime_skill_policy.go:96-149`）；Hermes 写私有 `HERMES_HOME/skills`。
   - **工作区原生发现型**：Claude 写 `<workDir>/.claude/skills/`，OpenCode 写 `.opencode/skills/`，Antigravity 写 `.agents/skills/`，Grok 写 `.grok/skills/` 等（同上 `context.go`）；Claude 另用任务私有 `--settings` JSON 写 `skillOverrides` 与 `permissions.deny`，**不改用户 `~/.claude`**（`multica/server/internal/daemon/execenv/runtime_skill_policy.go:32-94`）。
5. **四重防污染**：
   1. **隔离 worktree**：默认在 `envRoot/worktree` 一次性目录里跑，注入文件落在可丢弃的 worktree，用户主目录零写入（`multica/server/internal/daemon/execenv/local_worktree.go:21-43`）；
   2. **进程级 `core.excludesFile`**：生成 `envRoot/multica-git-excludes`（继承用户全局 ignore 再追加注入路径），仅通过 `GIT_CONFIG_COUNT` 环境变量注入子进程，**不写 `.gitignore` 也不写 `.git/info/exclude`**（`multica/server/internal/daemon/execenv/runtime_config_rules.go:319-353`）；
   3. **指令文件标记块 + `skip-worktree`**：`CLAUDE.md`/`AGENTS.md` 里用 HTML 注释标记块注入，linked worktree 用 `git update-index --skip-worktree` 防止被 agent 提交，结束前 `--no-skip-worktree` 并精确剥离标记块还原原始字节（`multica/server/internal/daemon/execenv/runtime_config.go:32-55,483-547`、`multica/server/internal/daemon/execenv/local_worktree_runtime.go:14-68`）；
   4. **`in_place` 模式清单式回滚**：直接在用户目录跑时，写入前检查「路径已存在则拒绝覆盖」（`recordWriteFile`），Skill 目录撞名时改名为 `<slug>-multica`（`allocateCollisionFreeSkillDir`），所有新建文件与目录记入 `envRoot/.multica_sidecar_manifest.json`（清单不放仓库），任务结束逆序删除；用户已有文件与非空目录不动（`multica/server/internal/daemon/execenv/sidecar_manifest.go:12-250`，写入点 `multica/server/internal/daemon/execenv/context.go:960-1052`）。
6. **准备失败也要回滚**：`Prepare` 在写入第一个文件前就武装回滚，覆盖 marker、skills、project resources 任意一步失败（`multica/server/internal/daemon/execenv/execenv.go:617-645`）。

### 2.3 Orca 补充

Bot 自有技能放独立 `<bot_home>/skills/`，再向 `.claude/skills` 与 `.agents/skills` 建链接；Windows 上 `agy` 不跟随 junction，改用**带清单的受控拷贝**并不触碰用户自有目录（`orca/src/main/bots/bot-own-skills.ts:1-160`、`orca/src/main/bots/bot-own-skill-copies.ts:1-160`）。Bot 默认**不自己改代码**，派给独立 worktree 的 Worker（`orca/src/main/bots/bot-preamble.ts:109`）。关联项目的技能清单用指纹做增量更新（`orca/src/main/bots/bot-turn-linked-skills.ts:1-81`）。

### 2.4 RedWhisk 现状与缺口

- 扫描：全局根目录与项目根目录按 Agent 类型归属（[scanner/mod.rs](../../src-tauri/src/agent_skill/scanner/mod.rs)），内存索引带 SWR（[index.rs](../../src-tauri/src/agent_skill/index.rs)、[service.rs](../../src-tauri/src/agent_skill/service.rs)）。
- 持久化：`saved_agent_skills` 只存名称、scope、`skill_paths_json`（[0029_saved_agent_skills.sql](../../src-tauri/migrations/0029_saved_agent_skills.sql)），[reconcile.rs](../../src-tauri/src/agent_skill/reconcile.rs) 负责对账。
- 缺口：无 URL/压缩包安装；无包体存储与哈希；无「按角色挂载 Skill」；无运行时物化与回滚。

---

## 三、Agent 结构：「描述」与「Skill」的关系

| 来源 | 描述（给路由/花名册看） | 常驻指令 | 按需能力 |
| --- | --- | --- | --- |
| Multica | `Agent.Description` | `Agent.Instructions`，经 `writeAgentIdentity` 写成 `## Agent Identity`（`multica/server/internal/daemon/execenv/runtime_config_sections.go:82-103`）；Squad Leader 的协议还会拼接在 Instructions 之后（`multica/server/internal/handler/daemon.go:3606-3611`） | `AgentSkills`（`agent_skill` 表，含 `enabled`） |
| Mira | 「它帮你做什么」一句话，建好后叫「职责」 | 同一段文字每次开工都带上 | 技能不选则按职责自动挑 |
| Orca | Bot 描述 | `SOUL.md` + `MEMORY.md` 先于工具规则注入（`orca/src/main/bots/bot-preamble.ts:136-187`） | `skills/` |
| Claude Agent SDK subagent | `description`（路由信号） | `prompt`（系统提示，不继承父历史） | `tools` 白名单、`model` 覆盖（检索摘要） |
| LoopForge | Role | Role 的 prompt / rules / executor / model | Role 的 Skills 与 MCP tools |
| RedWhisk 现状 | 无 | `agent_profiles.prompt_template`、`default_skill`（[agent_profile.rs](../../src-tauri/src/types/agent_profile.rs)） | 全局/项目 Skill 扫描，与 Agent 无绑定 |

Multica 还有 **Context Receipt**：每次运行记录各来源（`runtime_brief` / `agent_instructions` / `skill` / …）的字节数、哈希、交付方式（`file`/`inline`/`prompt`/`none`）与加载证据等级（`delivered` / `verified` / `unverified` / `not_delivered`），并只对**探测验证过**的运行时标记 `verified`（`multica/server/internal/daemon/context_receipt.go:28-120`）。这解决了「注入了但 CLI 没读」的盲区。

**结论**：把角色描述作为**常驻系统前缀**是正确做法，且利于提示缓存；不应把它做成按需加载的 Skill——Skill 的触发依赖模型自行判断，角色身份不能不稳定。方法论（如 `grill-with-docs`、`to-tickets`）才适合做 Skill 挂到角色上。

---

## 四、LoopForge 深度调研（与本需求最接近）

> 一手来源：[README](https://github.com/Tencent/LoopForge)、`loopforge/docs/sop-conditional-routing.md`、`loopforge/docs/conversation-workspaces.md`、`loopforge/docs/architecture.md`。仓库 6.6k star，Go，2026-07 创建，2026-12-10 仍在提交；README 徽章与 `LICENSE` 首段均声明 MIT（GitHub API 的 `license` 字段因文件含腾讯声明头返回 `NOASSERTION`，并非许可证不明；详见 [LoopForge 深度调研](./2026-12-11-loopforge-deep-dive-research.md)）。

### 4.1 核心模型

| 概念 | 内容 |
| --- | --- |
| **Role** | 可复用定义：prompt、executor（CLI）、model、rules、Skills、MCP tools、产物与门禁；**同一份 Role 既用于 LOOP 节点，也作为聊天里 Main Bot 的原生子代理** |
| **LOOP（工作流）** | 节点类型：**Agent**（用某个 Role）、**Script**（确定性 shell：构建/测试/lint）、**Human gate**（暂停等待批准/补充/退回）、**Sub-LOOP**（嵌套另一 LOOP）、**Preview build**；每个节点声明产物与依赖，依赖满足即启动；内置后端/前端/Bug 修复/产品四套模板，**只读蓝图，复制到项目后可改** |
| **Main Bot** | 聊天入口：按需开 Docker 沙箱工作区、检出仓库、把项目 Role 当子代理调用、开 PR；能启动/暂停/接管运行中的 LOOP |
| **两条路径** | 对话（探索、快速修复）与 LOOP（固定阶段 + 签收）共用同一套「需求」追踪，成本与交付报表合并 |
| **需求** | 一等实体，聊天或 LOOP 的每次变更都回链到需求 |

### 4.2 与本需求的对应点

- **节点走不同 Agent**：每个 Agent 节点选 Role，Role 选 executor；设计器里「每步选角色，失败检查可退回前序步骤」。
- **裁剪节点**：模板复制到项目后可编辑；更细的是**条件路由**——Agent 在 `submit_gate_result` 里提交 `route`（字符串或数组）与 `pass`/`human`，脚本写 `LOOPFORGE_ROUTE_FILE`，或按上游 JSON 产物的 JSON Pointer 比较；**未选中的分支标记 `skipped`**，默认汇合规则 `all_success`（任一上游被跳过则本节点也被跳过），需要时改为 `none_failed_min_one_success`；可指定一条**默认边**（无匹配时选中）；无匹配且无默认边则源节点失败并报告可用标签。重试或退回上游会**重新评估路由**，旧分支结果保留为 stale 并从下游产物输入中排除；路由决策记 `route.decided` 事件。
- **人工门禁**：批准并继续 / 补充上下文并重跑该步 / 退回上游指定步骤；统一「Needs review」收件箱。
- **同节点多 Agent**：Sub-LOOP；对话态则是 Main Bot 调多个 Role 子代理。
- **人工指定 Agent 做特殊处理**：聊天输入框 `@` 选择器可选 role、skill、requirement、LOOP、仓库；Main Bot 可启动/暂停/接管 LOOP。
- **执行隔离**：Docker 沙箱；仓库缓存、浅克隆、凭据按「当前发言人」注入。

### 4.3 不适合直接引入的原因

| 因素 | LoopForge | RedWhisk |
| --- | --- | --- |
| 形态 | 自托管服务端（Go + MySQL + Docker，默认监听所有网卡，面向可信团队） | 本地桌面 Tauri 单仓，SQLite 唯一事实源，不引入 HTTP 服务（见 [AGENTS.md](../../AGENTS.md) 项目概览） |
| 执行 | 每个 Agent 步骤启动 CLI 进程，多在 Docker 沙箱 | 直接在用户本机 worktree 驱动 CLI，并保留交互式 TUI / 结构化双模 |
| 交互 | Agent 节点以批处理为主，门禁处人工介入 | 需求澄清阶段要**多轮自然交互**（RedWhisk 核心体验） |
| 许可证 | MIT（已核对 `LICENSE`） | — |
| 语言 | Go | Rust + TS |

**结论：借鉴数据模型与语义，不引入代码。** 尤其值得抄的是：节点 `skipped` 状态与汇合规则、route 标签与默认边、退回时 stale 标记、`route.decided` 事件、Role 同时服务节点与子代理、需求一等实体。

---

## 五、Agent 协作框架与可复用组件

### 5.1 框架一览

| 框架 | 语言 / 许可证 / 规模（API 实测 2026-12-11） | 核心机制（官方文档检索摘要，待复核） | 对 RedWhisk 的价值 |
| --- | --- | --- | --- |
| **LangGraph** | Python / MIT / 46k star | 图 + `interrupt()` 暂停 + 持久化 checkpointer，`thread_id` 恢复；节点恢复时**从头重跑**，副作用应放在 interrupt 之后 | **借鉴语义**：暂停必须落库；副作用幂等 |
| **OpenAI Agents SDK** | Python / MIT / 31k | `handoff`（控制权转移，接收方继承历史）vs `agents as tools`（编排者保留控制，专家只见入参）；guardrails | **借鉴区分**：阶段交接=handoff，Leader 调子代理=as tool |
| **Google ADK** | Python / Apache-2.0 / 23k | Sequential / Parallel / Loop 工作流 Agent（检索摘要称新版以统一 `Workflow` 图替代，**未核实**） | 借鉴确定性控制流与 LLM 路由并存 |
| **Microsoft Agent Framework** | Python+.NET / MIT（API 返回星数 282，疑为镜像仓库，不采信） | 图工作流、条件边、`RequestPort`/`request_info` 暂停等外部响应、检查点 | 借鉴「请求—响应」式人工门禁 |
| **CrewAI** | Python / MIT / 62k | Flow（`@start`/`@listen`/`@router`）在外，Crew（层级进程 + manager）在内；`@human_feedback` | 借鉴「**外层确定性流程 + 内层协作团队**」分层 |
| **MetaGPT** | Python / MIT / 72k（最近提交 2026-01） | 以 SOP 驱动角色（产品/架构/工程/QA） | 借鉴 SOP 角色划分，项目已趋静默 |
| **OpenHands** | TypeScript / MIT / 95k | 全功能 Agent 平台，自带运行时 | 不做依赖，作为 Executor 候选而非引擎 |
| **Mastra** | TypeScript / NOASSERTION / 30k | TS Agent + workflow 框架 | 前端侧可参考，许可证不明 |
| **Claude Agent SDK subagents** | Python/TS | `description` 路由、`prompt` 系统提示、`tools` 白名单、`model` 覆盖；子代理隔离上下文，只回传摘要 | 与 RedWhisk 的 Claude provider 同源，角色字段对齐 |
| **Temporal** | Rust SDK `temporalio-sdk` 1.4.0（crates.io，534 万下载，2026-12-07） | 持久化执行，Signal 驱动人工审批 | 需要独立服务端，**对本地桌面过重** |
| **A2A 协议** | Apache-2.0 / 27k | Agent 间跨服务通信 | 本地场景不需要；云端/Multica 阶段再评估 |

### 5.2 Rust 生态可直接复用的组件

| 组件 | crates.io（实测） | 用途评估 |
| --- | --- | --- |
| `agent-client-protocol` | 5.8.0，744 万下载，官方仓库 `agentclientprotocol/rust-sdk`，2026-12-10 更新 | RedWhisk 已有 Grok/DeepSeek/Antigravity 三条 ACP 链路且为自研（见 [agent-provider-protocol.md](../architecture-design/agent-provider-protocol.md)）；**可作为后续统一 ACP 层的候选，不在 Agent Team 关键路径上** |
| `rig-core` | 0.47.2，535 万下载 | 直接调 LLM 的库；RedWhisk 的 Leader/Agent 都是外部 CLI，无需引入 |
| `graph-flow` | 0.8.1，3.7 万下载，2026-10 | LangGraph 风格，但社区小；本项目状态机要落 SQLite 且含 CLI 会话，**不建议依赖**，只借鉴 |
| `temporalio-sdk` | 1.4.0 | 需外部 Temporal 服务，不适配本地桌面 |
| MCP（`rmcp`） | 未实测 | 向 Agent 暴露「建子 issue / 调整计划」工具的首选通道，建议在方案阶段评估 |

### 5.3 结论：自研薄引擎 + 复用协议

RedWhisk 的引擎需求（节点、边、门禁、重试、skipped、Run 快照）规模小、强依赖 SQLite 与 CLI 会话、需在 Tauri 命令边界内运作，**自研一个很薄的状态机比嵌入任一框架更可控**。可复用部分集中在：Agent Skills 文件约定、ACP/MCP 协议、`petgraph` 等通用图校验库（环检测、拓扑排序），以及上面各框架已验证的语义。

---

## 六、新增三个需求的对照分析

### 6.1 流程节点走不同 Agent；不同 Team 可裁剪节点

| 做法 | 来源 | 要点 |
| --- | --- | --- |
| 节点绑 handler，状态列即节点 | Multica `IssueWorkflow`：`Step{StatusKey, Handler{agent/squad/member/project_lead/creator/none}, Instructions≤8000 runes, Next/Back}`（`multica/server/internal/issueworkflow/issueworkflow.go:36-188`）；每个项目指定 workflow，写状态时自动改派并带上阶段指令（`multica/server/internal/handler/issue_workflow_entry.go:50-118`） | `todo`/`done`/`cancelled` 必有，`backlog`/`blocked` 可选，其余可裁剪；步骤数上限 50 |
| 节点绑 Role，模板复制后改 | LoopForge | 裁剪 = 编辑项目副本；条件路由实现**运行期动态跳过** |
| 外层确定性流程 + 内层团队 | CrewAI Flow/Crew | 与「Workflow 模板 + Agent Team」同构 |

**回答「通过指定 agent team 能否确定各节点由谁执行」**：能，条件是把「节点」与「执行者」拆开——模板里只写**槽位**（如 `clarifier`、`implementer`、`reviewer`），Team 负责把槽位绑到 Agent，并声明哪些节点启用/跳过；Run 启动时解析并**快照**。这与 Multica（handler 在 workflow 上）相比多一层间接，换来「同一流程多个团队复用」。

### 6.2 同一节点内多 Agent 协作

| 模式 | 来源 | 适用 |
| --- | --- | --- |
| **组合节点 / Sub-LOOP** | LoopForge Sub-LOOP；ADK Sequential | 开发节点内「澄清→规划→实现→测试」顺序固定，每步可单独换 Agent |
| **父子 Issue + stage 屏障** | Multica：同 `stage` 并行，跨 `stage` 阻塞，`child_done` 唤醒父 Issue（`multica/server/internal/service/issue_wakeup_system.go:23-145`） | 子任务相互独立或需分别验收 |
| **Leader + 成员（星形）** | Multica Squad：Leader 只协调，按花名册 `@mention` 委派，派完即结束本轮（`multica/server/internal/handler/squad_briefing.go:36-98`）；`direct` 模式成员互接力，硬熔断 3 轮/日 20 次 | 节点内需要动态分工 |
| **Agent as tool vs handoff** | OpenAI Agents SDK（待复核） | 专家只见入参（隔离）vs 接管全程对话 |

### 6.3 人工 `@` 某 Agent 做特殊处理（建子 issue、动态调整流程）

- **能力载体是「工具」**：Multica 给 Agent 注入 `multica issue create --parent --stage --assignee` 等 CLI（brief 里列出的命令见 `multica/server/internal/daemon/execenv/runtime_config_sections.go:282-312`）；LoopForge 的 `@` 选择器可选 role/skill/requirement/LOOP，并暴露 HTTP+MCP API；Mira 提供 `start_session` 等会话互联工具。
- **子任务 = 独立 Run**：子 issue 自己走一遍工作流，父级按 stage 屏障与 `child_done` 汇总验收（Multica 模型）。
- **动态改流程的护栏**：Multica 在写状态时校验「状态必须属于该项目的 workflow」，且若 Agent 自己的 Run 所在步骤已被别人移动，则拒绝其状态写入（`multica/server/internal/handler/issue_workflow_entry.go:82-89`）；LoopForge 重试/退回时重评估路由并把旧分支标 stale。可抽象为三条：**只能改未执行节点、变更版本化、触发人工确认（或有额度上限）**。

---

## 七、Matt 工作流与多 Session `retro`

一手原文：`/Users/yujianjia/.agents/skills/retro/SKILL.md:1-44`、`/Users/yujianjia/.agents/skills/matt-dev-workflow/SKILL.md`、`/Users/yujianjia/.agents/skills/matt-dev-workflow/recovery-and-retro.md`。

- `retro` 复盘的是**环境**而非代码，7 个维度：Navigation、Automated checks、Coding standards、Global AGENTS.md、Tool economy、No-ops、Information access。
- `retro` 声明 `disable-model-invocation: true`，且第 4 步需与用户对齐候选项——**只能由用户显式触发**，不能放入无人自动阶段（`recovery-and-retro.md` 第 29-34 行）。
- **盲区**：主会话只能看到子代理的最终回报，看不到子会话内的工具经济性与导航摩擦；需要时读子代理 `transcript.jsonl`，证据不足就写明缺口（同文件第 51 行）。
- `matt-dev-workflow` 的阶段 3 已为每张票派全新的实现、审查、提交子代理；阶段 0–2 都留在同一主会话，约 120k 上下文是停止条件之一。

**多 Agent 场景下的三种复盘方式**

| 方式 | 做法 | 评价 |
| --- | --- | --- |
| A 仅主会话 | 只复盘 Leader / 聊天室 | 看不到各 Agent 内部摩擦，沿用现有盲区 |
| B 逐 Agent 单独复盘 | 每个 Session 各跑一次 `retro` | 成本高，建议重复，缺跨 Agent 视角（例如交接损耗） |
| C 平台沉淀 Telemetry + 聚合复盘 | 每个 Run 自动记录各 Session 的耗时、Token、打回次数、失败形态、工具调用统计；用户验收后显式触发一次聚合复盘，只对**高摩擦/返工**的 Session 取证日志 | **推荐**：保持 `retro` 由用户触发，同时补上盲区 |

---

## 八、本地 Agent Team 与云端 Multica 的锚点映射

衔接 [2026-12-10 Multica 流程集成调研](./2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md) 的结论：Multica 无对外 MCP，外部集成走 REST（`mul_` PAT）；可用 `PUT /api/comments/{id}` 原地刷新置顶「进度卡」；写回须遵守 4 条防误触发红线（不指派 Agent、带 workflow 时显式传 `assignee_type`、评论带 `suppress_agent_ids` 或 `/note`、身份归因说明）。

本轮补充 RedWhisk 侧的**锚点缺口**：

- [0061_issue_external_refs.sql](../../src-tauri/migrations/0061_issue_external_refs.sql) 的 `provider` 受 CHECK 限制为 `github` / `gitlab`，且表里没有「进度卡评论 ID」「最后同步 revision」等字段，**无法表达 Multica 绑定**；
- [0060_project_issue_source_settings.sql](../../src-tauri/migrations/0060_project_issue_source_settings.sql) 的 `project_forge_connections` 同样只允许 `github` / `gitlab`，也没有「Multica 工作区/项目」映射；
- 建单时机：需求澄清**之前** Multica 上并没有对应 Issue，需在人工确认后**由平台（Rust 后端）**建单并写入锚点，再由后续每个阶段回写同一个 Issue。PAT 不暴露给 Agent。

---

## 九、与既有代码资产的对应关系（供方案引用）

| 需要的能力 | 可复用资产 |
| --- | --- |
| 事实源与迁移 | SQLite 与 `db/migration_list_tail.rs` 迁移序列（最新 `0072`）；规范见 [data-model.md](../domain/data-model.md) |
| Turn 完成触发下一阶段 | [agent_event_broadcaster.rs](../../src-tauri/src/agent/agent_event_broadcaster.rs) 已有 `TurnCompleted` 订阅点（第 64-111 行） |
| Provider 启动与续接 | [provider_factory.rs](../../src-tauri/src/agent/provider_factory.rs) 的 `AgentSessionStartRequest`（第 39-62 行）；已覆盖 6 种 Provider |
| Issue 1:1 Session 硬阻断 | [0026 唯一索引](../../src-tauri/migrations/0026_agent_sessions_active_issue_unique_index.sql)、[service.rs 第 488-519 行](../../src-tauri/src/features/agent_session/service.rs)、[launch.rs 第 200-255 行](../../src-tauri/src/features/agent_session/launch.rs)、[issue_repository.rs 内 9 处标量子查询](../../src-tauri/src/db/issue_repository.rs) |
| 固定 Issue 状态 | `IssueStatus` 仅 `Backlog/Running/Review/Completed`（[issue.rs 第 428-444 行](../../src-tauri/src/types/issue.rs)），完成后只可退回 backlog（[service.rs 第 588-606 行](../../src-tauri/src/features/issue/service.rs)） |
| 单窗口侧栏 | 项目范围仅 `All` / 单项目（[single-window-sidebar.tsx](../../src/app/single-window/single-window-sidebar.tsx)） |
| 前端 Skill 缓存订阅 | [use-agent-skills.ts](../../src/shared/agent-skills/use-agent-skills.ts) |
