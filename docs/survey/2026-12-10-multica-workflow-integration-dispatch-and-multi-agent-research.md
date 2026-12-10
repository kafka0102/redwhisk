# Multica 流程集成、任务调度逻辑与多 Agent 协作落地方案深度调研

> 调研日期：2026-12-10
> 一手源码与运行实证来源：
> - **Multica 源码仓**：`/Users/yujianjia/workspace/open/coding/multica`（文中简记为 `multica/...`）
> - **本机 Multica 实例实证**：服务端 `https://multica-cn01.inner.chj.cloud`、`系统风险` 工作区（`27e37435-8a33-4025-a43e-425b12794e59`）、样例 Issue `ITSCM-6`（`01a25969-e3c4-7763-b52e-bdabecd4a43e` 全部 10 次 Run 与 18 条评论）、CLI `/usr/local/bin/multica`（`0.2.17`）及守护进程日志 `~/.multica/profiles/desktop-multica-cn01.inner.chj.cloud/daemon.log`
> - **本地工作流 Skills**：`/Users/yujianjia/.agents/skills/{matt-dev-workflow,grill-with-docs,grilling,domain-modeling,prototype}/SKILL.md`
> - **RedWhisk 本仓**：当前工作区源码（以相对 Markdown 链接指向真实文件）
>
> 与既有调研的分工衔接：不重复展开 [2026-12-08 Multica/Orca 调研](./2026-12-08-multica-orca-agent-team-and-handoff-research.md) 已详述的架构全景与 5 处 `Issue 1:1 Session` 硬阻断细节，也不重复展开 [2026-12-04 执行期更新调研](./2026-12-04-agent-issue-update-and-comment-workflow-research.md) 的薄 CLI + Socket 底座与 [Multica MCP 能力专项调研](./2026-12-10-multica-mcp-capabilities-research.md) 的 6 层 MCP 技术细则；本文聚焦回答 **本地澄清接入 Multica（平台集成 vs Skill）**、**多 Agent 调度原理与 RedWhisk 改造成本**、**全跑本地仅向 Multica 输出过程/结论的可行性**、以及 **Multica 任务调度慢/跨 Session/Token 消耗/Prompt 封装机制** 四大核心命题。

---

## 结论摘要

1. **本地澄清（`grill-with-docs` + `prototype`）接入 Multica 自动化：短期推荐独立 Skill（1–2 天验证），中期首选平台内「结论预览 + Rust 直调 REST API」集成（1–2 周）。**
   - **重要前置事实**：Multica **没有对外提供 MCP Server**（见 [Multica MCP 能力专项调研](./2026-12-10-multica-mcp-capabilities-research.md)），外部集成必须走 **HTTP REST API（`/api/*` + `mul_` PAT）** 或 `multica` CLI；且在 Multica 中用 `[/skill](slash://skill/<uuid>)` 指定某个 Skill 执行**仅对人类成员（`member`）发表的评论或 Chat 消息有效**，写在 Issue 描述里不会触发原生技能注入（`multica/server/internal/daemon/chat_skills.go:56-98`）。
   - **项目匹配事实**：同仓库在 Multica 中可能映射多个项目（实证：`系统风险` 工作区下已并存 `itscm-local` 与 `itscm` 两个项目），且 `GET /api/projects` 不内嵌 `resource_ref`，必须 N+1 拉取 `/api/projects/{id}/resources`。因此 **Git URL / 本地路径仅适合做首次发现候选，必须落本地全局映射缓存**（独立 Skill 落 `~/.config/multica-handoff/bindings.json`，平台集成落 [0070_app_preferences.sql](../../src-tauri/migrations/0070_app_preferences.sql) 与扩展后的 `project_forge_connections`）。
2. **「任务全跑在 RedWhisk，只把执行过程和结论输出给 Multica」：✅ 完全可行且性价比极高（无需改 Multica 服务端）。**
   - Multica 原生提供 **`PUT /api/comments/{commentId}`**（`multica/server/cmd/server/router.go:2681`）与 `type: "progress_update"`（`multica/server/internal/handler/comment.go:2064-2067`），可在 Multica 上维持 **1 条置顶/常驻进度卡评论原地刷新过程**（或挂 `parent_id` 楼中楼）、结束时发**结论性评论 + PR 链接 + 附件**、可选创建只读展示用的子 Issue 树。唯一限制是原生的逐行工具流 Execution Log（`POST /api/daemon/tasks/{taskId}/messages`）强绑定 `agent_task_queue` 调度（`multica/server/internal/handler/daemon.go:6175-6197`），不接入方案 B Daemon Bridge 就无法凭空写入。同步写入时严格遵守 4 条**防误触发红线**（Assignee 不指派 Agent、带 Workflow 写状态时显式传 `assignee_type: "member"`、建评和改评带 `suppress_agent_ids` 或 `/note` 前缀）。
3. **Multica 任务调度真相（源码 + `ITSCM-6` 实测）：「逻辑尽力复用同一 `session_id`，但物理上每轮拆队冷启、重建/快照 worktree」。**
   - **回答「是不是不在一个 Session 里」**：同一个单 Agent 在多轮澄清问答中，后台数据库按 `(agent_id, issue_id)` 查询 `GetLastTaskSession` **尽力复用 `session_id`**（`multica/server/internal/handler/daemon.go:3877-3901`，实测 `ITSCM-6` 10 次 Run 中有 9 次共用了同一个 `1dae70de-40da-4af1-9fc3-26eece6ecf97`）；**但物理上它并非像 RedWhisk 那样长驻一个内存会话**——用户每发一条评论，Multica 都会新建一条 `agent_task_queue` 任务、经历入队等待 → Daemon 抢单 → `PrepareLocalWorktree` 建 worktree 并重放工作区快照 → 冷启拉起 CLI 子进程加 `--resume`/`--conversation` → 跑完立刻 `Finalize` 销毁 worktree 目录。
   - **回答「为什么感觉它在找 Agent 且调度慢」**：UI 上 `queued` 状态在中文界面字面就显示为 **`"等待可用的智能体。"`**、`dispatched` 显示为 **`"正在准备智能体会话。"`**（`multica/packages/views/locales/zh-Hans/issues.json:13-14`）。更重要的是，实测本机连接 `https://multica-cn01.inner.chj.cloud` 的 `~/.multica/profiles/desktop-multica-cn01.inner.chj.cloud/daemon.log` 持续报错 `task wakeup websocket unavailable; polling fallback remains active error="websocket: bad handshake" retry_in=30s`，导致本应毫秒级送达的 WS 唤醒彻底失效、**退化为 `DefaultPollInterval = 30s` 定时轮询**（`multica/server/internal/daemon/config.go:25`）——`ITSCM-6` 上仅回复一个 `"1"` 就白等了 **24 秒** 才被领走，叠加 worktree 快照与 `agy` 冷启共耗时 **87 秒**（`go` 一轮仅等待+准备就耗 **60 秒**）。
   - **Token 消耗评估**：虽然 Multica 刻意将动态上下文后置以保护 Prompt Cache 前缀（`multica/server/internal/daemon/prompt.go:344-347`）并用 `--since` 增量拉评，但在**高频多轮需求澄清场景下显著更费 Token**（每次回复都会重付 2–3.5 KB 包装指令 + `multica` CLI 工具检索回合，且异步排队与人思考极易跨过 5 分钟 Cache TTL；实测 `ITSCM-6` 仅回复 `"1"` 单轮就计入 `377,669 input_tokens + 541,908 cache_read_tokens`，全流程 10 轮合计 `5,321,526 input_tokens + 15,144,436 cache_read_tokens`）。反之，在**中长篇多阶段实施阶段**，Multica 靠跨阶段拆解隔离上下文，能防止单会话膨胀进 Dumb Zone，综合性价比与质量更优。
4. **RedWhisk 自建 Multica 式多 Agent 调度改造评估：MVP 需 3–4 人周（15–20 人天），完整对标需 6–8 人周（30–40 人天）。**
   - `matt-dev-workflow` 当前在阶段 3 已经能派发独立子代理做实现与双轴审查，但阶段 0（`grill-with-docs`）、阶段 1（`to-spec`）、阶段 2（`to-tickets`）以及阶段 3 的全程编排返工汇报全部留在同一个主会话里。RedWhisk 最具 ROI 的演进路线是：**保留本地常驻低延迟交互澄清 → 解锁「Issue 1:N Session + 同 Worktree 引用计数复用」→ 增加「Agent 角色小队 + Stage 流水线」编排，在阶段边界自动开启干净的新 Session 承接短上下文交接包**，既拿回本地流畅体验，又获得 Multica 的短上下文优势。

---

## 一、本地需求澄清（`grill-with-docs` + `prototype`）→ Multica 自动化执行：平台内集成 vs 独立 Skill 深度对比

### 1.1 动动手之前必须对齐的 4 个一手技术事实

1. **本地澄清与原型产物的真实载体**：
   - `grill-with-docs`（`/Users/yujianjia/.agents/skills/grill-with-docs/SKILL.md:1-8`）实际顺序调用 `grilling`（`/Users/yujianjia/.agents/skills/grilling/SKILL.md:1-30`）与 `domain-modeling`（`/Users/yujianjia/.agents/skills/domain-modeling/SKILL.md:1-74`）：逐层澄清设计树决策，一边更新目标仓的 `CONTEXT.md`/`GLOSSARY.md` 与难逆决策 ADR（`docs/adr/`）；若在交互会话中不配合 `github-matt-workflow` 这类锚点同步 Skill，**最终达成的「要做什么 / 不做什么 / 边界 / 验收标准」结论主要存在于当前会话对话中**（或写入本地 Issue 描述/本地文件），尚未落成统一的交接结构。
   - `prototype`（`/Users/yujianjia/.agents/skills/prototype/SKILL.md:1-36`）分两条支线：逻辑原型生成单个 `.scratch/<feature>/*.prototype.html`，UI 原型生成多变体预览；拍板后结论与原型指针（分支名或 `.prototype.html` 路径 + verdict）作为实现输入（参见规则 7 `prototype/SKILL.md:36`）。
2. **Multica 无对外 MCP Server，统一走 REST API（`mul_` PAT）**：
   - 核实结果详见 [Multica MCP 能力专项调研](./2026-12-10-multica-mcp-capabilities-research.md)。无论是平台内集成还是外部独立 Skill，**都不存在调用 Multica MCP Server 的路径**，直接向 `server_url` 发 HTTP REST 请求是最稳、零版本依赖的方案（本机旧版 CLI `0.2.17` 缺少 `project resources`、`squad`、`workflow` 等子命令，而 REST API 全量可用）。
3. **仅靠 Git 地址自动匹配 Multica 项目不够可靠，必须有全局缓存映射**：
   - **数据结构真相**：Multica 中项目的代码源存在 `project_resource` 表（`multica/server/internal/handler/project_resource.go:24-34`），`resource_type` 仅有两类：`github_repo`（JSONB 含 `url`、`default_branch_hint`、`ref`，第 88–92 行）和 `local_directory`（JSONB 含 `local_path`、`daemon_id`、`execution_mode`，**不含 Git URL**，第 144–149 行）。
   - **查询复杂度真相**：`GET /api/projects` 只返回 `resource_count` 而**不返回 `resource_ref` 明细**（`multica/server/internal/handler/project.go:322-332`）。要按 Git 地址或本地路径反查，必须先调 `GET /api/workspaces` → 再逐个 Workspace 调 `GET /api/projects` → 再逐个 Project 调 `GET /api/projects/{id}/resources`（N+1 查询）。
   - **本机 `系统风险` 工作区实证**（2026-12-09 查询 `27e37435-8a33-4025-a43e-425b12794e59` 实况）：同一套 `itscm` 业务仓库下同时建了两个项目：`itscm-local`（`01f6b887-9c05-4e80-ae79-904130d03072`，挂本地目录）与 `itscm`（`cb668ab8-45de-469e-a78f-7dfe21b6c42d`，挂 Git 仓库）。此外在 linked worktree 下，`cwd` 是 worktree 路径而非主仓 `local_path`（需用 `git rev-parse --git-common-dir` 推导主仓根路径再与 `local_directory.local_path` 匹配）。
   - **结论**：Git URL + 归一化主仓根路径可用于**首次发现/自动推荐**，但遇到一仓多项目、无远端或跨 Workspace 模糊命中时，必须由用户确认并**写入本地全局配置缓存**，后续 O(1) 直投。
4. **“在任务里指定 Multica 跑哪个 Skill”的源码级陷阱**：
   - 在 Multica UI 中输入的 `/skill-name` 会在后端存为 Markdown 链接 `[/skill-name](slash://skill/<skill_uuid>)`（`multica/server/internal/daemon/slash_skill.go:8-19`）。
   - **核心限制**：`ExtractSlashSkills` 与原生 `SkillInvocation` **只扫描 `memberSkillTexts(task)`**——即仅限**人类成员（`author_type = "member"`）发表的触发评论或 Chat 消息**（`multica/server/internal/daemon/chat_skills.go:83-110`），写在 Issue `description`（正文）里的 `slash://skill/` 链接**不会触发原生 Skill 调用**！且必须保证在 `CreateComment` 时不触发纯文本 Steer（带 `slash://skill/` 的人类评论会自动走独立新 Turn，`multica/server/internal/handler/comment.go:1811-1813`）。
   - **正确投递姿势**：
     - **方式 A（指定初始/串联 Skill）**：先 `POST /api/issues` 创建 Issue（可先放澄清后的正式需求正文，**不设 `assignee` 或设状态 `backlog`**），紧接着由同一把人类 `mul_` PAT 调 `POST /api/issues/{id}/comments` 发一条含 `[/to-spec](slash://skill/<uuid>)` 等链路指令与明确 `@Agent` / `@Squad` 的启动评论（并将状态置为 `todo`），即可原生激活目标 Agent/Squad 按指定 Skill 接手。
     - **方式 B（配合 Multica `IssueWorkflow` 全自动流转，更推荐）**：在 Multica 项目里配好各状态列（如 `Spec` → `Implementation` → `Review`）对应的 Handler（不同 Agent/Squad）与每步 `instructions`（8000 runes 上限），外部只需把澄清结论建单并落入起始状态即可。

### 1.2 方案 1：平台内集成（RedWhisk 原生支持）

如果将“本地澄清定案后推送至 Multica”做进 RedWhisk 产品界面，配置层与交互层分别按以下最小清晰边界设计：

1. **配置与全局缓存体系**：
   - **全局实例与多 Profile 探测**：在 RedWhisk 全局键值表 `app_preferences`（[0070_app_preferences.sql](../../src-tauri/migrations/0070_app_preferences.sql)）保存 Multica 实例列表（`server_url`、`default_workspace_id`、`pat` 安全存储引用），并支持启动时自动读取 `~/.multica/profiles/*/config.json` 与 `~/.multica/daemon.id` 作为免填默认预设。
   - **项目 ↔ Multica 映射缓存**：按 [2026-12-08 调研](./2026-12-08-multica-orca-agent-team-and-handoff-research.md#L425-L443) 方案解耦 `GitForgeHost` 与 `IssueTrackerProvider`，扩展 `project_forge_connections`（[0060_project_issue_source_settings.sql](../../src-tauri/migrations/0060_project_issue_source_settings.sql)），为 RedWhisk 项目缓存 `multica_server_url`、`multica_workspace_id`、`multica_project_id`、`default_assignee_type/id`、`default_workflow_skill_ids`；首次配置时用本地项目的 `git remote` + `repo_path` 调 Multica API 自动扫描推荐匹配项。
2. **两种前端触发子模式对比（1A vs 1B）**：

| 维度 | 子模式 1A：Session 顶栏按钮 → `send_agent_message` 驱动当前 Agent 发送 | 子模式 1B：先总结进本地预览框 → Rust 确定性直调 Multica REST API（推荐） |
| --- | --- | --- |
| **交互路径** | 在 [session-topbar-actions.tsx](../../src/features/agents/session-pane/session-topbar-actions.tsx#L18-L90) 增按钮；点击后向 [commands.rs](../../src-tauri/src/features/agent_session/commands.rs#L552) 的 `send_agent_message` 注入一条含目标 `workspace_id`/`project_id`/Skill 要求的提示词，让正在对话的 Agent 调脚本/CLI 建单。 | 在顶栏/Composer 增「整理并发送至 Multica」按钮：① 可选让当前 Agent 输出一段结构化澄清结论卡（或读取 `.scratch/`/ADR/末条结论）填进弹窗预览；② 用户确认/微调标题、目标项目、Assignee、首轮 Skill；③ **Rust 后端直接带 `mul_` PAT 调 `POST /api/issues` + 附件 + 启动评论，并写入 `issue_external_refs`**（扩展 [remote_create.rs](../../src-tauri/src/features/issue/remote_create.rs)）。 |
| **安全性与凭据隔离** | ⚠️ 必须把 `mul_` PAT 或带权限的 profile 暴露给 Agent 所在子进程上下文，存在提示词注入泄露风险。 | ✅ **`mul_` PAT 永远不出 Rust 后端**，Agent 零接触团队级高权限令牌。 |
| **幂等与稳定性** | ⚠️ 依赖模型遵守格式、有幻觉改写标题/漏传 `project_id`/重复创建风险，且多消耗 1 轮 LLM 上下文。 | ✅ 确定性校验必填项、自动上传 `.scratch/<feature>/*.prototype.html` 附件、自动写入 `issue_external_refs` 建立永久双向绑定，支持 `Idempotency-Key` 防重复建单。 |
| **对当前用户的核心诉求契合度** | 与“用按钮往 session 发消息”直观对应，实现极薄。 | 同样可以“一键触发总结”，同时解决关联落库与防重复问题，**强烈建议若做平台集成直接选 1B**。 |

### 1.3 方案 2：不集成进平台，独立 Skill 仓库可行性与架构设计

- **可行性结论：✅ 完全可行，且非常适合在 1–2 天内先行验证工作流闭环**。不管是 RedWhisk 里的 Session，还是外部 Claude Code / Codex 会话，只要装了该 Skill 都能直接用。
- **推荐独立仓库形态（例如 `multica-handoff-skill`）**：
  - `SKILL.md`：定义触发时机（`grill-with-docs` / `prototype` 收口后由用户触发）、摘要提炼模板（背景 / 目标与范围 / 不做什么 / 技术决策与 ADR/原型指针 / 验收标准）、人工确认门禁（展示目标 Workspace、Project、Assignee、下游 Skill、标题与正文，用户确认后执行写操作）。
  - `scripts/multica_handoff.py`（纯标准库 Python3 或 Node ESM，无第三方依赖，**直调 Multica HTTP REST API** 而非依赖旧版 `0.2.17` CLI）：
    1. **全局配置与缓存（`~/.config/multica-handoff/bindings.json`）**：
       ```json
       {
         "profiles": {
           "default": {
             "server_url": "https://multica-cn01.inner.chj.cloud",
             "pat_env": "MULTICA_PAT",
             "default_workspace_id": "27e37435-8a33-4025-a43e-425b12794e59"
           }
         },
         "repo_bindings": {
           "/Users/yujianjia/workspace/lixiang/itscm": {
             "profile": "default",
             "workspace_id": "27e37435-8a33-4025-a43e-425b12794e59",
             "project_id": "01f6b887-9c05-4e80-ae79-904130d03072",
             "project_title": "itscm-local",
             "git_remote_normalized": "gitlab.chehejia.com/eos-code-repo/.../itscm",
             "default_assignee_type": "squad",
             "default_assignee_id": "<squad-uuid>",
             "default_skills": ["to-spec", "to-tickets", "implement", "code-review"]
           }
         }
       }
       ```
    2. **自动匹配 + 缓存回填逻辑**：
       - 用 `git rev-parse --git-common-dir` 归一化当前 worktree 到主仓绝对路径，先查 `repo_bindings`；命中则 **0 次网络探测直接复用**；
       - 未命中时才调 `GET /api/workspaces` → `GET /api/projects` → `GET /api/projects/{id}/resources`，同时比对归一化 Git URL（兼容 `ssh://`/`git@`/`https://` 与 `.git` 后缀）与 `local_directory.local_path`；
       - 命中 1 个则确认并写入缓存；命中多个（如 `itscm-local` vs `itscm`）或 0 个则输出编号列表供用户选择一次后永久缓存。
    3. **原子建单 + 启动评论**：
       - 若存在 `.scratch/<feature>/*.prototype.html` 或截图，先调 `POST /api/upload-file` 上传拿 `attachment_ids`；
       - 调 `POST /api/issues` 创建 Issue（写入结构化澄清结论正文、`project_id`、`status`、`priority`、`attachment_ids`）；
       - 若需明确指定在 Multica 上执行的下游 Skill 链，调用 `GET /api/skills` 查出对应 Skill UUID 后，发一条带 `Idempotency-Key` 的启动评论（含 `[/to-spec](slash://skill/<uuid>)` + `@Agent/@Squad` + 串联步骤说明）。

### 1.4 平台内集成 vs 独立 Skill 综合对比与演进建议

| 对比维度 | 方案 1B：RedWhisk 平台内集成 | 方案 2：独立 Skill 仓库（`SKILL.md` + API 脚本） |
| --- | --- | --- |
| **研发周期** | 中（约 1–2 周：含迁移、设置 UI、预览弹层、REST 客户端） | **极快（1–2 天即可投用）** |
| **全局缓存与安全** | 最佳：`app_preferences` + 安全凭据存储 + `project_forge_connections`，PAT 零暴露给 Agent | 良好：本地 `~/.config/multica-handoff/bindings.json` + 环境变量读 PAT（注意引导用户设 `0600` 权限） |
| **关联回溯与防误删** | 自动落入本地 `issue_external_refs` 与看板投影，后续状态同步与完成写回天然打通 | 需另在本地记录外部 URL，不与 RedWhisk 本地 Issue 看板自动双向同步 |
| **跨宿主复用性** | 仅限 RedWhisk 桌面端 | 可同时在 RedWhisk、纯终端 Claude Code、Codex CLI 中复用 |
| **推荐策略** | **中期定型**：一旦工作流验证高频好用，迁入 RedWhisk 平台原生实现 1B + 方案 A 同步 | **短期首发**：先用独立 Skill 跑通「本地 `grill-with-docs` + `prototype` → 推送 Multica Squad 自动开发 Review」全链路，摸清模板与 Skill 组合后再沉淀进平台 |

---

## 二、Multica 多 Agent 小队实现原理、`matt-dev-workflow` 上下文现状与 RedWhisk 改造成本评估

### 2.1 Multica 多 Agent 小队与“短上下文”流水线实现原理

Multica 之所以能做到每个执行阶段上下文都比较短，本质原因在于它**不共享对话内存**，而是用**“Issue + Comment + Git Branch/Worktree + 状态机”**做进程外持久化交接总线，底层由 4 套原语组装：

1. **Agent Profile + Runtime + Skills 绑定**：每个角色（如规划官、Coder、QA、Reviewer）是一个独立 `agent` 记录，绑定各自 `runtime_id`（可跨机器、跨供应商，如 Claude/Codex/Antigravity）、专属 `instructions`（提示词）、独立 `skills`（如只绑 `to-spec` 或只绑 `code-review`）、独立 `mcp_config` 与并发上限 `max_concurrent_tasks`。
2. **Squad（团队拓扑 + 防死循环熔断）**（`multica/server/internal/service/squad_handoff.go:32-92`、`multica/server/internal/handler/squad_briefing.go:36-341`）：
   - **Leader 星形模式（默认）**：Squad 有 1 个 `leader_id` 和多个带 `role` 的成员；分配给 Squad 时任务自动先派给 Leader，Leader 注入专属 `Squad Operating Protocol`（只做协调、看花名册 Skill `@成员` 派活、派完即结束 Turn 等回调）；成员做完汇报时不再 `@` 别人即自动回调唤醒 Leader 验收决策。
   - **Direct 网状直交模式**：成员完成本阶段后直接 `@下游成员`（如 Spec 写完 `@Coder` → `@Reviewer`），后端强制两道硬熔断——**同对成员连续互传上限 `SquadHandoffRoundLimit = 3` 轮**，**24 小时单 Issue 互传上限 `SquadHandoffDailyLimit = 20` 次**，超限或成员任务失败立刻打回 Leader 仲裁。
3. **`IssueWorkflow`（按状态列自动换人与阶段指令）**（`multica/server/internal/issueworkflow/issueworkflow.go:1-178`、`multica/server/internal/handler/issue_workflow_entry.go:19-118`）：
   - 每个状态列（如 `Spec` → `In Progress` → `In Review`）可配置独立的 `Handler`（某个 Agent、Squad、人类成员、项目负责人或创建者）以及最多 **8000 runes 的阶段 `instructions`**；
   - 当前阶段 Agent 干完只需把 Issue 状态推进到下一列，平台自动重派给下一环节的 Agent 并把新阶段指令注进它的干净首轮上下文！
4. **父子 Issue + `stage` 阶段屏障 + `child_done` 唤醒**（`multica/server/internal/service/issue_wakeup_system.go:23-145`）：
   - 用 `parent_issue_id` + 整型 `stage` 挂载子票，同 `stage` 自动并行（各自独立 Worktree），跨 `stage` 自动派生阻塞，全部子票闭合通过不可删除的 `child_done` 规则自动唤醒父 Issue 负责人验收。
5. **跨 Agent 交接介质**：
   - 上下游两个不同 Agent 的 `session_id` **完全隔离**，前一步产出的 Spec/Tickets 写进 Issue 正文/评论/仓库文件，代码变更通过 `local_worktree` 提交到持久化分支或远端 PR，下一阶段 Agent 开启全新短上下文直接读最新正文/分支/触发评论即可。

### 2.2 对比诊断：`matt-dev-workflow` 为何会让主会话上下文变长？

逐行核查 `/Users/yujianjia/.agents/skills/matt-dev-workflow/SKILL.md:1-130` 源码后，可以精准定位上下文膨胀的结构性原因：

- **已拆分的部分**：阶段 3（`SKILL.md:80-110`）**已经**为每张 ticket 强制派发了**全新的实现子代理、全新的只读双轴审查子代理（`/code-review`）和全新的提交子代理**，单个编码子代理本身上下文是短的。
- **真正撑大主会话的 4 个堆积源**：
  1. **阶段 0（`grill-with-docs`）+ 阶段 1（`to-spec`）+ 阶段 2（`to-tickets`）全在同一个主会话串联**（`SKILL.md:18-70`）：多轮源码只读检索、多轮问答、ADR 讨论、完整 Spec 撰写与拆票全留在主窗口中；
  2. **多张 ticket 的调度与返工汇报持续回流主会话**：阶段 3 虽然用子代理干活，但每张票派发的 Prompt、实现返回的交付摘要、门禁输出、`## Standards` + `## Spec` 审查全文、失败打回分析、修复二次审查、以及最终 diff 汇总（`SKILL.md:98-129`）都会作为 tool result 与回复不断累加在主会话历史里；
  3. **多轮交接摩擦**：因此 `SKILL.md:119` 自己也设置了警戒线——逼近 ~120k Smart Zone 上限就只能停下来让用户手工 `/handoff`；
  4. **单会话锁死同模型**：无法在一个本地 Issue 生命周期内天然配置“澄清用强推理模型 Claude → 编码实现用 Codex → 独立审阅用另一模型”。

### 2.3 RedWhisk 自建多 Agent 小队与短上下文调度改造方案及成本评估

结合 RedWhisk 已有基础（[agent_profile.rs](../../src-tauri/src/types/agent_profile.rs#L56-L72) 已有 `name`/`agent_type`/`command`/`mode`/`default_skill`/`prompt_template`；[0029_saved_agent_skills.sql](../../src-tauri/migrations/0029_saved_agent_skills.sql) 已有技能组；已支持 6 种 Provider 与结构化消息流；`agent_event_broadcaster` 已有 [TurnCompleted](../../src-tauri/src/agent/agent_event_broadcaster.rs#L63-L100) 钩子）与 [2026-12-08 调研](./2026-12-08-multica-orca-agent-team-and-handoff-research.md#L301-L317) 已探明的 **5 处 `Issue 1:1 Session` 硬阻断**（[0026 唯一索引](../../src-tauri/migrations/0026_agent_sessions_active_issue_unique_index.sql)、`issue_repository.rs` 9 个标量子查询、[service.rs](../../src-tauri/src/features/agent_session/service.rs#L494-L513) 的 `AgentSessionAlreadyExists` + `onlyBacklogCanStart`、[launch.rs](../../src-tauri/src/features/agent_session/launch.rs#L208-L247) 的 `IssueWorktreeOccupied`、无持久化 Handoff/SystemPrompt 注入槽位），推荐在 RedWhisk 中落地**「本地常驻澄清 + 阶段边界自动换新 Session（共享 Worktree）+ 角色小队模板」**架构：

```mermaid
flowchart LR
    S0["阶段 0: 主规划 Session (强推理模型 / grill-with-docs + prototype)"] -->|"点击「下一步: 生成 Spec」或自动流转<br/>生成精简 Handoff 包 (结论+指针)"| S1["阶段 1: Spec Session (新干净短上下文 / 共享同 Worktree)"]
    S1 -->|"产出 .scratch/spec & tickets"| S2["阶段 2: 执行与审查 (可按子票并行/串行)"]
    subgraph S2["同 Worktree 或子 Issue 独立 Worktree"]
        W1["编码 Agent (Codex / 独立新 Session)"] -->|"TurnCompleted 触发唤醒"| R1["独立 Gate 审查 Agent (Claude / 只读新 Session)"]
        R1 -->|"打回返工: 复用编码 Session/Worktree"| W1
    end
    S2 -->|"全数 Green → 汇总交付"| END["Issue 进入 Review / 完成"]
```

**两档工程改造成本拆解表（基于 RedWhisk 当前 Rust + React/TS 代码规模实估）**：

| 改造层次 | 方案档位 A：MVP 阶段小队与短上下文接力（**3–4 人周 / 15–20 人天**） | 方案档位 B：完整 Multica 对标版（**6–8 人周 / 30–40 人天**，含档位 A） | 主要涉及 RedWhisk 模块与改造工作 |
| --- | --- | --- | --- |
| **1. 数据模型与 Worktree 松绑** | **4–5 人天**：去除 `0026` 唯一索引、改为 `Issue 1:N Session` 指针兼容看板列表、解除 `AgentSessionAlreadyExists`/`onlyBacklogCanStart`/`IssueWorktreeOccupied`、加 Worktree 引用计数防误删。 | 再加 **3–4 人天**：`issues` 增加 `parent_issue_id`、`stage`、`issue_blockers` 依赖图环检测、`issue_child_events`、`mutation_receipts`。 | `src-tauri/migrations/`、[`issue_repository.rs`](../../src-tauri/src/db/issue_repository.rs)、[`service.rs`](../../src-tauri/src/features/agent_session/service.rs)、[`launch.rs`](../../src-tauri/src/features/agent_session/launch.rs)、[`standalone_complete.rs`](../../src-tauri/src/features/agent_session/standalone_complete.rs) |
| **2. 小队配置与流水线模板** | **3–4 人天**：新增 `agent_teams` + `workflow_stages`（绑定角色对应的 `agent_profile_id` + 阶段 `prompt_template` + `default_skill` + 门控方式 `auto`/`manual`）；在 Settings 增加小队/阶段配置卡片。 | 再加 **3–4 人天**：支持 `leader` / `direct` 拓扑切换、连续流转轮数/日上限硬熔断、失败回退 Leader、单角色并发槽调度队列。 | `src-tauri/src/types/`、`src-tauri/src/features/settings/`、[`agent_profile.rs`](../../src-tauri/src/types/agent_profile.rs)、`src/features/settings/` |
| **3. 跨阶段短上下文引擎与事件唤醒** | **4–6 人天**：构建确定性 Handoff 交接包生成器（目标 + Spec/ADR/原型指针 + Git 分支 diff 摘要）；在 `provider_factory.rs` 补齐原生 `system_prompt` + Skill 跨 Provider 归一化注入；`agent_event_broadcaster` 监听 `TurnCompleted` 自动创建/启动下一阶段干净 Session。 | 再加 **5–7 人天**：`child_done` 自动聚合唤醒父 Issue 主协调者；子 Agent `permission_requested`/提问先冒泡给主协调 Agent 代答；失败自动暂停排队。 | [`provider_factory.rs`](../../src-tauri/src/agent/provider_factory.rs)、[`agent_event_broadcaster.rs`](../../src-tauri/src/agent/agent_event_broadcaster.rs)、[`run-prompt-builder.ts`](../../src/features/issues/issue-run/run-prompt-builder.ts) |
| **4. 薄 CLI IPC 与 UI 体验补全** | **3–4 人天**：Issue 详情/Session 页支持同一 Issue 下多 Session 时间线切换（澄清 / Spec / 实现 / Review）、一键「移交下一阶段 / Return Handoff」。 | 再加 **4–5 人天**：扩展 `~/.redwhisk/tui-hook.sock` + `redwhisk issue/ticket` 薄 CLI 写透通道、**Context Receipt** 上下文交付回执、父子进度树与子树耗时/Token 聚合。 | [`main.rs`](../../src-tauri/src/main.rs)、[`tui_hook_dispatch.rs`](../../src-tauri/src/features/agent_session/tui_hook_dispatch.rs)、[`session-topbar-actions.tsx`](../../src/features/agents/session-pane/session-topbar-actions.tsx) |
| **5. 集成测试与门禁收口** | **1–2 人天**：状态机/引用锁/多 Session 隔离单测 + 端到端链路回归。 | 再加 **2–3 人天**：熔断器、并发抢占、断电恢复及浏览器 UI 回归测试。 | `src-tauri/` 单元测试与 Vitest/Playwright 门禁 |

> **关键省力判断**：RedWhisk 不需要像 Multica 那样自己写跨机器 Daemon 分发、PostgreSQL 全量协同编辑器或 WebSocket 任务抢占锁，因为所有 Agent 都在本机 SQLite + `portable-pty`/流式引擎下运行——**因此 MVP 3–4 人周即可在保留本地丝滑交互的同时，彻底解决 `matt-dev-workflow` 主会话过长与单模型锁死问题**。

---

## 三、Multica MCP 能力速览

关于用户单独关注的“Multica 提供了哪些 MCP 能力”，已拆出独立专项文档 [Multica MCP 能力全景深度调研](./2026-12-10-multica-mcp-capabilities-research.md)，核心结论速览如下：

| 视角 | 结论 | 核心能力 / 接口清单 | 一手出处 |
| --- | --- | --- | --- |
| **对外作为 MCP Server**（给外部 Agent/工作台操作 Multica） | **❌ 未提供** | 无 `multica mcp` CLI，无面向 `mul_` PAT 的 HTTP/stdio/SSE MCP 端点；外部系统需改用 **REST API (`/api/*`)** 或 `multica` CLI。 | `multica/server/cmd/server/router.go`、`multica/server/cmd/multica/` |
| **对内作为 MCP 管理平面 & 代理**（给 Multica 内部跑的 Agent 挂载工具） | **✅ 提供 6 层完备能力** | ① Workspace MCP 共享库 + Agent 显式绑定；<br>② Agent `mcp_config` + Per-Task `runtime_mcp_overlay` 浅合并（终态自动清空令牌）；<br>③ 跨 31 种 Runtime 注入（含 Claude/Codex 严格隔离与 ACP 家族 `session/new`/`resume` 原生下发）；<br>④ `/api/apps/mcp`（5 个 Composio 元工具）与 `/api/apps/mcp/{app}`（Remote OAuth MCP）；<br>⑤ Daemon 本地 Remote MCP Broker（按连接取凭证，限 256 次）；<br>⑥ Daemon 本地 Plugin Hook MCP Server + 本机非敏感 MCP 清单上报。 | `multica/server/internal/handler/workspace_mcp_api.go`、`multica/server/internal/handler/mcp_overlay.go`、`multica/server/internal/connectedapps/gateway.go`、`multica/server/internal/daemon/remote_mcp_broker.go`、`multica/server/internal/daemon/plugin_hook_mcp.go` |

---

## 四、方案评估：任务全跑在 RedWhisk，仅把执行过程与结论输出给 Multica

> 针对用户设想：**“完全不用 Multica 跑 Agent，但因团队协作需要 Issue 建在 Multica 上，所有开发、拆票、实现、Review 全在本地 RedWhisk 执行，仅把执行过程和结论输出给 Multica”。**

### 4.1 可行性结论

**✅ 100% 可行，且不需要修改 Multica 任何一行服务端代码。** 这种模式实际上是“**RedWhisk 本地执行引擎 + Multica 团队看板/通知展示层**”的最轻耦合架构（与 [2026-12-08 调研](./2026-12-08-multica-orca-agent-team-and-handoff-research.md#L415-L423) 的方案 A 一脉相承，进一步把“过程表达”精细化）。

### 4.2 Multica 可用于承载「执行过程」与「结论」的 API 能力与边界核查

| 信息类型 | Multica API 载体 | 关键能力与约束（一手源码核实） | 推荐用法 | 出处 |
| --- | --- | --- | --- | --- |
| **1. Issue 主体与状态流转** | `POST /api/issues`<br>`PUT /api/issues/{id}`<br>`POST /api/issues/{id}/description/edits` | 支持 `expected_revision` 与 `description_base_revision` 乐观锁；正文最大 `65,536` 字符（`IssueDescriptionMaxChars`）。 | 创建或更新正式需求锚点正文，随本地阶段流转更新状态（`in_progress` → `in_review` → `done`）。 | `multica/server/cmd/server/router.go:2377-2385`<br>`multica/server/internal/fieldlimit/fieldlimit.go:13-73` |
| **2. 单条常驻“执行进度卡”（Workpad）** | `POST /api/issues/{id}/comments` + **`PUT /api/comments/{commentId}`** + `POST /api/comments/{id}/pin` | **关键发现**：Multica **原生支持编辑评论**（`PUT /api/comments/{commentId}`，作者本人或管理员可改，支持 `expected_revision` 和 `content_base`），且创建评论仅开放两种类型：`"comment"` 与 **`"progress_update"`**；支持 `Idempotency-Key`（7 天去重）和置顶（`pin`）；单条上限 `65,536` 字符。 | 模仿 OpenAI Symphony `## Codex Workpad`：**每个任务只发 1 条 `progress_update` 评论并置顶**，RedWhisk 每完成一个阶段（Spec → Ticket 1/3 → Review → Gate）**原地 `PUT` 刷新该卡片**，彻底避免刷屏，同时让团队在 Multica 实时看到清晰进度条与每步摘要！ | `multica/server/cmd/server/router.go:2390,2681,2691`<br>`multica/server/internal/handler/comment.go:2064-2067,3639-3984` |
| **3. 过程细节楼中楼（不污染主时间轴）** | `POST /api/issues/{id}/comments`（带 `parent_id`） | 支持把某阶段的详细记录（例如 Spec 评审意见、单测命令输出、Review 发现项）作为回复挂在上面那条置顶「进度卡」之下，主时间轴保持整洁，点击展开即可审计过程。 | 在关键里程碑（如 Review 打回/通过、长门禁日志）往进度卡 `parent_id` 下追加精简摘要。 | `multica/server/internal/handler/comment.go:1771-1786` |
| **4. 最终结论性交付与 PR / 附件** | `POST /api/issues/{id}/comments`<br>`POST /api/issues/{id}/pull-requests`<br>`POST /api/upload-file` | 可挂载 GitHub/GitLab PR/MR 链接、上传原型 HTML / 测试报告截图 / Diff 补丁文件。 | 任务完成时，**单独发 1 条正式结论评论**（变更文件、Commit/分支/PR、测试验证命令与结果）并挂接 PR 与状态切为 `in_review` / `done`。 | `multica/server/cmd/server/router.go:2444` |
| **5. 可选子 Issue 进度树** | `POST /api/issues`（`parent_issue_id`, `stage`） | 如果本地把任务拆成了多张 `.scratch/` tickets，也可同步在 Multica 建同名子 Issue（只作进度展示、**不指派 Agent**），在 Multica 看板自动汇总 `child-progress` 百分比。 | 按需启用（轻量任务不必建子单，大任务可用）。 | `multica/server/internal/handler/issue.go:3329-3331` |
| **6. 结构化耗时/Token/分支元数据** | `PUT /api/issues/{id}/metadata/{key}`<br>`PUT /api/issues/{id}/properties/{propertyId}` | 可存入键值对（如 `redwhisk_session_id`、`branch`、`total_tokens`、`duration_ms`）或写入自定义 Issue 属性字段。 | 写入统计指标与 RedWhisk 本地追溯 ID，方便度量与检索。 | `multica/server/cmd/server/router.go:2433-2435` |
| **⚠️ 7. 受限项：原生 Execution Log（工具调用折叠面板）** | `POST /api/daemon/tasks/{taskId}/messages` | **强绑定服务端调度队列**：`requireDaemonTaskAccessWithScope` 校验 `taskId` 必须真实存在于 `agent_task_queue` 且持有匹配 Daemon Runtime 身份（`multica/server/internal/handler/daemon.go:6194`）。 | **结论**：不启用方案 B（将 RedWhisk 注册为 Daemon Runtime），就**无法直接往 UI 的「查看执行过程」折叠日志里插数据**；过程展示应采用上面 **2 + 3（置顶刷新进度卡 + 楼中楼）** 替代。 | `multica/server/internal/handler/daemon.go:6175-6212` |

### 4.3 三档输出深度方案对比

| 同步档位 | 向 Multica 输出什么 | 需要多少工程量 | 适用场景 |
| --- | --- | --- | --- |
| **L1 极简结单输出** | 仅：建单（澄清后正文）+ 完工 1 条结论评论 + 关联 PR + 改状态 | 极低（现有独立 Skill 或 3 天改通） | 只需要在 Multica 留“任务台账和结果”，不关心过程。 |
| **L2 进度卡 + 阶段楼中楼（推荐）** | L1 基础上增加：**1 条置顶进度卡**（`PUT /api/comments/{id}` 原地刷新当前阶段/子票勾选清单/耗时 Token）+ 关键节点（Spec/Review 意见）追加到该卡 `parent_id` 楼中楼 | 低–中（1–2 周纳入 RedWhisk 适配器；可先靠脚本原型验证） | **最契合当前需求**：Multica 看板与团队成员能清楚看到执行过程与结论，全流程跑在 RedWhisk 本地零延迟。 |
| **L3 全双模实时流（叠加方案 B）** | 在 L2 之上注册为 Multica Daemon Runtime，直接向 `POST /api/daemon/tasks/{taskId}/messages` 推送 150ms 工具流 | 中–高（3–4 周） | 需要使用 Multica 原生 iOS App 实时盯盘或远程从手机/飞书 Steer 本地任务。 |

### 4.4 写回 Multica 必须遵守的 4 条“防误触发与归因”红线

在「任务跑在本地、仅写回 Multica」模式下，最危险的故障是**你调 API 更新状态或发过程评论时，意外唤醒了 Multica 服务端上的 Agent / Squad 再跑一遍**！逐行核对服务端触发代码后，必须遵守以下 4 条硬规则：

1. **Issue Assignee 绝对不要指派给 Agent 或 Squad**：保持未指派或指派给发起人自己（`assignee_type: "member"`），否则发任何未抑制的评论都可能命中 `commentTriggerSourceIssueAssignee`。
2. **如果目标项目绑定了 `IssueWorkflow`，调用 `PUT /api/issues/{id}` 更新状态时必须显式传入 `assignee_type` 与 `assignee_id`**：
   - **源码依据**：`multica/server/internal/handler/issue_workflow_entry.go:90` 明确写了 `if assigneeTouched || prev.TriageState.Valid { return nil, nil }`——只要写入请求显式碰了 `assignee`（如保持指派给当前人类 `member`），**工作流列自动交接（Workflow Handoff）就会被安全旁路**，不会因为你把状态改成 `in_review` 就自动把问题转派给审查 Agent！
3. **创建评论和更新进度卡时，一律显式加注防触发防护**：
   - **机制一（精准屏蔽）**：`POST /api/issues/{id}/comments` 与 `PUT /api/comments/{commentId}` 均支持传入 `suppress_agent_ids` 数组（注意：**`UpdateComment` 在修改正文后也会再次执行 `triggerTasksForComment`**，见 `multica/server/internal/handler/comment.go:3697,3949-3981`，所以如果进度卡里写了 `@某Agent` 名字，编辑刷新进度卡同样可能触发唤醒，必须带上 `suppress_agent_ids` 或避免使用 mention 语法！）。
   - **机制二（`/note` 笔记前缀）**：只要评论正文第一个空白分隔 token 是 `/note`（大小写不敏感），`isNoteComment` 返回 `true`，**服务端直接跳过全部 Agent 触发**（`multica/server/internal/handler/comment.go:2077-2103`）。
4. **身份归因说明**：使用人类成员 `mul_` PAT 发出的建单、评论与状态变更，在 Multica UI 上作者头像将显示为该**人类成员（`member`）**而非单独的 `agent` 实体。建议约定统一卡片头（如 `> 🤖 **[RedWhisk · 本地执行追踪]**`）明确区分“人工讨论”与“RedWhisk 同步汇报”。

---

## 五、Multica 任务调度逻辑深度分析（源码 + 本地 `ITSCM-6` 实证）

### 5.1 完整调度链路：从评论回复到模型响应到底经历了什么？

结合 `multica/server/internal/handler/comment.go`、`multica/server/internal/handler/daemon.go`、`multica/server/internal/daemon/daemon.go` 与 `multica/server/internal/daemon/execenv/local_worktree.go` 追踪单条回复的完整生命周期：

```mermaid
sequenceDiagram
    participant U as "用户 (Multica Web/Desktop)"
    participant API as "Multica API Server (Go)"
    participant DB as "PostgreSQL (agent_task_queue)"
    participant WS as "Daemon WS / 30s 轮询"
    participant D as "本机 multica daemon"
    participant GIT as "本地 Git + execenv"
    participant CLI as "底层 CLI 子进程 (agy/claude/codex)"

    U->>API: "1. 发表评论 (如回复 '1')"
    API->>DB: "写入 comment; triggerTasksForComment 写入新任务 (status=queued)"
    API-->>U: "UI 立刻显示: '等待可用的智能体。' (queued)"
    API--xD: "2. 尝试推送 WS task_available (当前内网实例 WS 握手失败!)"
    Note over D: "退化为每 30s 一次 HTTP 轮询 Claim"
    D->>API: "3. POST /api/daemon/tasks/claim"
    API->>DB: "查 GetLastTaskSession 取 PriorSessionID, 签发 mat_ Token"
    API-->>D: "返回 Task + PriorSessionID + Issue/Comment 快照 + Overlay"
    Note over U: "UI 变为: '正在准备智能体会话。' (dispatched)"
    D->>GIT: "4. PrepareLocalWorktree: 加 repo 锁 -> captureUserSnapshot -> git worktree add -> 写技能/Brief"
    D->>CLI: "5. 冷启拉起新 CLI 进程 (如 agy -p ... --conversation <PriorSessionID>)"
    CLI-->>D: "6. 模型首轮经常先跑 multica issue comment list --since 取上下文"
    CLI-->>D: "7. 流式输出工具与回复 → Daemon 每 150-500ms 批刷 POST /messages"
    D->>GIT: "8. Finalize: 自动提交分支/保存 leftover ref -> git worktree remove 销毁工作树"
    D->>API: "9. POST /tasks/{id}/complete (回写 session_id/branch/usage)"
```

**明确核实用户核心疑问：「即便只有一个 Agent，多轮问答是不是不在同一个 Session 里？」**

答案是**双层的（逻辑尽力复用，物理彻底重建）**：
1. **逻辑 `session_id` 层**：默认**是尽量复用同一个对话 ID**。每次任务入队和认领时，`ClaimTask` 会根据 `(agent_id, issue_id)` 查询 `GetLastTaskSession`（`multica/server/internal/handler/daemon.go:3877-3901`、`multica/server/pkg/db/queries/agent.sql:1289-1396`）拿回上一轮成功的 `session_id` 作为 `PriorSessionID` 下发给 Daemon，拉起子进程时传入各引擎恢复参数：
   - **Claude**：`--resume <PriorSessionID>`；
   - **Codex**：`thread/resume`；
   - **Antigravity (`agy`)**：`--conversation <PriorSessionID>`（`multica/server/pkg/agent/antigravity.go:33-38`）；
   - **ACP 家族**：`session/resume` 或 `session/load`。
   - **例外（会强制重建新 Session 的情况）**：人工点击 Rerun 且开 Fresh、跨 Runtime 切换（`prior.RuntimeID != task.RuntimeID`）、上轮发生 `ResumeUnsafeFailure` / `SessionRolloutMissing` / 会话被标记 `RetiredSessionID`、或 MiniMax Code 0.1.2 等不支持 `loadSession` 的引擎。
2. **物理进程与执行环境层**：**绝对不是在同一个活进程里！** 用户每一条回复都会在 `agent_task_queue` 生成一条**全新的 Task 记录**，**重新冷启一个完整的短命 CLI 子进程**，并且对 `local_directory` `worktree` 模式（如 `itscm-local`）而言，每次都在临时目录 `~/.multica/workspaces/.../<task>/worktree` 重新做一次 `captureUserSnapshot` + `git worktree add` + 写 Skills + 注入 `CLAUDE.md`/`AGENTS.md`，回复一结束立刻 `git worktree remove` 拆掉（`multica/server/internal/daemon/execenv/local_worktree.go:322-777`）。
3. **为什么界面看起来像“每次都在找要调度的 Agent”？**
   - 直接对应源码 `multica/packages/views/locales/zh-Hans/issues.json:13-15` 与 `multica/packages/views/issues/components/inline-comment-run.tsx:210-211`：
     - `status === "queued"` → 前端固定渲染 **`"等待可用的智能体。"`**（英文 `"Waiting for an available agent."`）；
     - `status === "dispatched"` → 前端固定渲染 **`"正在准备智能体会话。"`**（英文 `"Preparing the agent session."`）。
   - 这不是后端临时在匹配哪个 Agent，而是每次回复都重走入队抢单流程，UI 固定按状态机展示这两句文案，叠加内网 WS 故障导致 `queued` 停留数十秒，于是给用户强烈的“每次回复都在重新找 Agent”的体感。

### 5.2 本机 `系统风险` `ITSCM-6`（2026-12-09）10 次 Run 与 `daemon.log` 实测剖析

调取本机关联的 `ITSCM-6`（Agent：`战斗龟`，Provider：`antigravity`，仓库：`~/workspace/lixiang/itscm`）全部 10 次运行记录与本地 `~/.multica/profiles/desktop-multica-cn01.inner.chj.cloud/daemon.log` 实证如下：

| # | Run ID 前缀 | Kind | 触发内容 | 排队等待 (`Created→Disp`) | 准备耗时 (`Disp→Start`) | 执行总时长 (`Start→Done`) | Session ID 前缀 | `input_tokens` | `cache_read` | `output` |
| :-: | --- | --- | --- | --: | --: | --: | --- | --: | --: | --: |
| 1 | `01a25969` | `quick_create` | 快速建单 | +11s | +2s | +30s | `1dae70de` | 72,441 | 92,268 | 3,477 |
| 2 | `01a25969` | `direct` | 指派首轮执行 | +4s | +2s | +328s | `1dae70de` | 483,302 | 2,678,058 | 28,789 |
| 3 | `01a2596f` | `comment` | **`1`**（回答澄清题） | **+24s** | **+3s** | +38s | `1dae70de` | 377,669 | 541,908 | 4,721 |
| 4 | `01a25971` | `comment` | **`go`**（放行开发） | **+27s** | **+33s** | +517s | `1dae70de` | 601,886 | 2,503,150 | 29,709 |
| 5 | `01a2597b` | `comment` | ``使用`retro 复盘` ``（失败） | +25s | +2s | +97s | `-` | 268,385 | 1,749,216 | 8,094 |
| 6 | `01a2597e` | `comment` | `使用 skill retro 复盘` | **+30s** | +1s | +62s | `1dae70de` | 531,330 | 1,036,125 | 9,086 |
| 7 | `01a25982` | `comment` | `2 3` | +22s | +2s | +306s | `1dae70de` | 809,402 | 2,210,370 | 14,408 |
| 8 | `01a25987` | `comment` | `当前任务仓库对应的本地 path...` | +22s | +4s | +29s | `1dae70de` | 597,056 | 863,978 | 4,116 |
| 9 | `01a259aa` | `comment` | `创建 MR` | +19s | +2s | +146s | `1dae70de` | 911,995 | 2,198,308 | 10,201 |
| 10 | `01a259b7` | `comment` | `合并到本地的 dev 分支` | **+24s** | +1s | +57s | `1dae70de` | 668,060 | 1,271,055 | 6,051 |
| **合计** | **10 Runs** | — | — | **均值 20.8s** | — | — | **9/10 复用** | **5,321,526** | **15,144,436** | **118,652** |

从 `daemon.log` 毫秒级打点中精准剥离出“调度慢”的 **4 个真实原因**：

1. **【部署级故障 — 占总延迟大头】内网 `/api/daemon/ws` WebSocket 握手失败，退化成 30s 轮询（固定浪费 19–30 秒）**：
   - `~/.multica/profiles/desktop-multica-cn01.inner.chj.cloud/daemon.log` 从启动起每隔 30 秒持续刷出：
     `task wakeup websocket unavailable; polling fallback remains active error="websocket: bad handshake" retry_in=30s`（对应源码 `multica/server/internal/daemon/wakeup.go:65,539`）。
   - 正常情况下 WS 唤醒是毫秒级的（且开启长连接后轮询降频为 `DefaultWSClaimPollInterval = 3m`，`multica/server/internal/daemon/config.go:25-29`）；由于内网网关/反代（`multica-cn01.inner.chj.cloud`）未放通 `/api/daemon/ws` 的 WebSocket Upgrade，Daemon 只能依赖 `DefaultPollInterval = 30s` 兜底轮询，导致 Run #3–#10（除紧邻连续的 Run #2 外）**每轮评论触发平均白等 24.1 秒（最高 30 秒）**才被 Claim！
   - *顺带解释为何 Run #2 仅等 4s*：因为 Run #1 刚结束时 `Daemon` 触发了“任务结束后立即再拉一轮 claim”的本地唤醒，Run #3 之后都是用户隔段时间新发的评论，正好撞满 30 秒轮询周期。
2. **【架构固有开销 1】`PrepareLocalWorktree` 每轮重建 worktree 并重放本地快照（耗时 1.4s–33.7s）**：
   - 以 Run #3（回复 `"1"`）为例：`environment_ready` 耗 `2,378ms`（`daemon.log` `14:14:03.916`）；Run #4（回复 `"go"`）耗 **`33,734ms`（33.7 秒！）**（`daemon.log` `14:16:13.794`）。
   - 原因：每次 Claim 后都要取仓库锁、执行 `captureUserSnapshot`（`multica/server/internal/daemon/execenv/local_worktree.go:1197-1245` 用临时 `GIT_INDEX_FILE` 扫描全仓未提交变更写树提交）、再 `git worktree add` 建全新目录并写入技能文件，结束后又立刻清理（`Finalize` 第 740–777 行）。当项目体积或未提交文件较多、或刚有状态变化导致索引统计缓存失效时，这一步会飙到几十秒。
3. **【架构固有开销 2】CLI 进程冷启与加载历史（耗时 ~14.6s–15.5s）**：
   - 实测 Run #2 从 `runtime_started` 到 `first_output_received` 耗 **`15,547ms`**；Run #3 耗 **`14,584ms`**（`daemon.log` `14:14:18.597`）。每次都重新起一遍 `agy -p ... --conversation 1dae70de-...`（见 `14:16:16.723` 命令日志），冷启 Node/Electron/二进制加恢复会话上下文带来固定 ~15 秒起步延迟。
4. **【架构固有开销 3】模型启动后必须先调工具查增量评论（额外 1 个 Tool Round-Trip）**：
   - 核查 Run #3 `run-messages` 第一步（seq 1）：哪怕 Prompt 里已经内联了触发评论，模型收到 Brief 规范后首步仍必须执行一次 `multica issue comment list <id> --since ... --compact --output json` + `git rev-parse HEAD` + `git status -sb` 核对状态（约 1–3 秒 + 一次完整 API 来回）。

### 5.3 Token 消耗源码级与实测评估

客观评价 Multica 的 Prompt 架构，它在 Token 优化上**其实下了很大功夫**，但异步重启模型在特定场景下依然避免不了“额外加税”：

- **Multica 已经做对的省 Token 设计**：
  1. **Prompt Cache 前缀保护（`MUL-5377`）**：`BuildPrompt` 明确注释将每次变的 `On Behalf Of`、时间、触发评论等放在后缀 `perTurnContextBlocks`（`multica/server/internal/daemon/prompt.go:344-352`、`multica/server/internal/daemon/execenv/runtime_config_sections.go:130-133`），把静态的 Runtime Brief（`AGENTS.md`/`CLAUDE.md`）固定在前缀，避免破坏前缀缓存；
  2. **增量读取与折叠提示**：`BuildIssueStateHint` 在真 Resume 时提示“不要全量重拉 Issue”，用 `--since` + `--roots-only --summary --compact` 替代拉全量评论（`multica/server/internal/daemon/prompt.go:635-695`）。
- **Multica 实际更费 Token 的 4 大原因（含 `ITSCM-6` 数据佐证）**：
  1. **每轮重复注入固定框架 Prompt + 巨大的内置说明体系**：
     - 实测 Run #3（用户仅回复 1 个字符 `"1"`），Daemon 喂给 `agy` 的新消息字节数高达 **`prompt_bytes = 3572` 字节**（Run #4 回复 `"go"` 为 **`3304` 字节**）；
     - 同时工作目录写入的 Runtime Brief 源码核心模板（`multica/server/internal/daemon/execenv/runtime_config_sections.go` 90,037 bytes）与同步放进 worktree 的 `builtin_skills/multica-platform`（17 个文件共 **`186,933` bytes**，`SKILL.md` + 15 篇 references）会让 Agent 在每轮需要操作评论/Issue/MR 时不断检索并读取平台命令指南。
  2. **“重启冷启 + 人机异步等待”极易击穿 Prompt Cache TTL**：
     - 主流模型的 Prompt Cache 有效期通常只有 5 分钟。在异步看板问答中，人看通知→思考→回复，加上 30 秒轮询 + 30 秒环境重建，很容易超过 5 分钟导致整段几十万上下文重新按非缓存或 Cache Write 计费。实测 `ITSCM-6` 10 轮跑下来，哪怕只是一个简单的“列表新增来源筛选项”小需求，累计就消耗了 **`5,321,526` `input_tokens` + `15,144,436` `cache_read_tokens` + `118,652` `output_tokens`**——其中仅回复 `"1"`（Run #3）一轮就耗 **`377,669` `input_tokens` + `541,908` `cache_read_tokens`**，提问“本地 path 是什么”（Run #8）耗 **`597,056` `input_tokens` + `863,978` `cache_read_tokens`**！
  3. **额外工具调用回合（Tool Round-Trip Tax）**：常驻本地 Session 直接把用户的追问作为 user message 送入模型内存；而 Multica 每次冷启都要按 Brief 规矩跑一遍 `git status` + `multica issue comment list --since` 并最终再跑一次 `multica issue comment add`（或交由服务端兜底），每次至少多出 1–2 次完整上下文前缀重传。
  4. **Squad 模式下的协调轮次翻倍**：当采用 Squad Leader 星形模式时，Leader 读需求+派人（1 个独立 Session 全周期）+ 成员做完（1 个独立 Session）+ Leader 再唤醒验收（又重新注入 Brief、拉评论读成员交付、再拍板）——每个交接跳都要多付一次协调 Agent 的冷启与读上下文开销。

- **分场景总结对比**：

| 场景 | 谁更省 Token / 速度更快 | 核心原因 |
| --- | --- | --- |
| **场景 A：需求澄清（`grill-with-docs` / 多轮问答）** | **RedWhisk 本地常驻单会话完胜**（快 10–30 倍，Token 少一半以上） | 本地无需每轮 `24s+` 轮询、`2–33s` worktree 快照与 `15s` 冷启，也不会因为异步等半天击穿 Cache 或反复注入 `3.5 KB` 平台包装词与工具拉评论回合。 |
| **场景 B：大需求分阶段开发（Spec → Tickets → 编码 → 独立 Review）** | **跨阶段拆短 Session（Multica 思想）更优** | 虽然跨阶段会新开 Session、失去上阶段缓存，但它**截断了上下文随轮次 `O(N²)` 滚雪球**，避免模型进入 120k+ Dumb Zone 反复犯错返工；总 Token 反倒可控且产出质量更高。 |

### 5.4 Multica 的 Prompt/Skill 封装协作机制 & RedWhisk 如何抄核心精髓

Multica 在任务执行期间通过 **5 层结构化封装** 让 31 种 CLI 在完全一致的纪律下协同工作：

1. **静态指令层（注入 `CLAUDE.md` / `AGENTS.md` / `QWEN.md` / `CODEBUDDY.md`）**：`execenv.InjectRuntimeConfig`（`multica/server/internal/daemon/execenv/runtime_config.go:185-263`）在保留仓库原有 `CLAUDE.md`/`AGENTS.md` 的前提下，以标记块增量插入 Multica 协议（`MULTICA_CLI_PATH` 调用约定、Background Task Safety 禁止 `--watch`/后台 yield、Issue/Comment 排版规则、子 Issue 拆单规范）。
2. **动态 Per-Turn Prompt 层（`prompt.go`）**：区分新评论 / 被编辑评论（`MUL-8218`）、被合并折叠的多条评论（`CoalescedComments`）、`Wakeup`、父 Issue 指引（`buildParentIssueBlock`）、以及后置的 `On Behalf Of` / `Connected Apps` / Worktree 冲突块。
3. **Skills 物化层（`builtin_skills` + 工作区 Skills）**：Daemon 从服务端拉取压缩 Skill 包并物化进本轮 worktree 对应目录（如 `.agents/skills/`、`.claude/skills/` 或 `HERMES_HOME`），`ITSCM-6` Run #3 `git status` 输出直接可见 `?? .agents/skills/matt-dev-workflow/` 与 `?? .agents/skills/multica-platform/`。
4. **编排协议层（Squad Briefing + `IssueWorkflow` Step）**：按成员角色动态注入 Leader 调度禁令（“严禁自己写代码”）或 Step 交接说明书，并在评论/描述中使用确定性协议链接 `[@Name](mention://...)` 与 `[/skill](slash://skill/...)`。
5. **可观测与安全边界层**：每次启动注入短时 Task Token `mat_`（完成即吊销，并在中间件重打 `X-Agent-ID` / `X-Task-ID` 防提权，见 `multica/server/internal/handler/comment.go:1825-1827`），同时上报 **Context Receipt**（`POST /api/daemon/tasks/{taskId}/context-receipt`）向 UI 透明交代“本次究竟送达了哪些指令/Skill 与字节数”。

**RedWhisk 自研多 Agent 调度时应吸收的 5 条核心封装设计**：
1. **“热澄清 + 冷接力”混合生命周期**：阶段 0 在本地保持单个活 Session 低延迟交互，进入阶段 1/2/3 时主动换干净短上下文新 Session，不学 Multica“连问个问题都拆工作树重启”。
2. **三层版本号自对齐内置指南（Orca + Multica 折中）**：把 `redwhisk` 工作流协议内置进 Rust 二进制，不一次塞进 186 KB 文档，仅在首轮指令给极简索引，让 Agent 按需查子命令。
3. **动态上下文后置 + 交接单制度**：保持系统指令与角色定义前缀高度稳定，把 Handoff 摘要、Git 分支状态、最新增量提示严格追加在每轮 Prompt 尾部以保护 Cache。
4. **Thin CLI + Unix Socket IPC 窄写通道**：延续 [2026-12-04 调研](./2026-12-04-agent-issue-update-and-comment-workflow-research.md#L22-L23)，由 Rust 后端单口代持凭证与写库/写透，不把 PAT 暴露给 Agent 进程。
5. **Context Receipt 可观测回执**：每开一个阶段 Session 时，把实际注入的 Skill、Handoff 文件路径和字节数记入消息流顶部胶囊，方便排查为何某阶段 Agent 没读到约定规则。

---

## 六、三条总体路线决策矩阵与推荐演进路径

综合以上所有源码核实与本地实证，向团队给出清晰的三阶段决策路线图：

| 路线选项 | 核心形态 | 研发投入 | 澄清体感 | 短上下文与自动化程度 | 团队协同与手机看流 | 适用时机 |
| --- | --- | --- | --- | --- | --- | --- |
| **路线 A：独立 Skill 推 Multica** | 在 RedWhisk/本地用 `grill-with-docs` + `prototype` 澄清定案 → 独立 Skill 缓存映射 → 调 REST API 往 Multica 建单并评论指定 Skill 交由 Multica Squad 跑后续 | **1–2 天** | ✅ 极佳（全在本地） | 依赖 Multica Squad / Workflow | ✅ 完整保留 Multica 看板、飞书与手机端 | **立即可用**：先验证「本地澄清 → Multica 自动化流水线」业务闭环（**同时务必先排查内网 `multica-cn01.inner.chj.cloud` 的 `/api/daemon/ws` 反代配置，把 30s 轮询修回 0ms 推送！**）。 |
| **路线 B：全跑 RedWhisk + 仅同步过程与结论到 Multica（平台集成 1B + L2 输出）** | 从澄清到开发、Review **全部跑在 RedWhisk 本地**；Rust 后端通过 REST API 把团队 Issue、置顶原地刷新进度卡、楼中楼摘要、PR 与结论写回 Multica | **1–2 周** | ✅ 极佳 | 短上下文随 `matt-dev-workflow` 阶段子代理保障；可顺滑切换本地模型与 Diff 审阅 | ✅ 团队在 Multica 看到完整进度卡与结论；不触发 Multica 侧 Agent（可选后期叠加方案 B 上送实时流） | **近期最务实**：既彻底避开 Multica 调度冷启开销与 Token 加税，又 100% 满足团队在 Multica 管理 Issue 的要求。 |
| **路线 C：RedWhisk 自建多 Agent 小队 + 双向协同** | 在路线 B 之上解除 `Issue 1:1 Session` 硬阻断，在 RedWhisk 内原生做出「Agent 角色小队 + 阶段自动换短 Session + 父子 Issue Stage 调度 + Handoff 交接包」 | **MVP +3–4 周**<br>（完整版 +6–8 周） | ✅ 极佳 | ✅ **同时拥有「本地低延迟」与「Multica 式阶段短上下文隔离」** | ✅ 结合方案 A/B 全面兼容 Multica 团队协同 | **中长期主线**：当团队决定把主力研发生产力全面收拢在 RedWhisk、同时仍以 Multica 作团队协同控制面时落地。 |

### 本机环境即刻行动建议

1. **修复内网 Multica 30s 调度延迟（零代码改动）**：通知内网 `https://multica-cn01.inner.chj.cloud` 运维检查 Nginx/Ingress/网关，放通 `/api/daemon/ws`（以及 `/ws`）的 `Upgrade: websocket` / `Connection: upgrade` 请求头与长连接超时设置，即可立竿见影消掉当前每轮回复固定空等的 **20–30 秒**。
2. **明确短期发力点**：若当前仍计划在 Multica 上跑 `to-spec` → `to-tickets` → `implement` → `code-review` 流水线，推荐先用 **1–2 天写出独立的 `multica-handoff-skill`（路线 A）** 落地配置缓存与启动评论；若希望彻底消除远程调度耗时与额外 Token 损耗、且自主掌控流水线，直接启动 **路线 B（1–2 周在 RedWhisk 实现 Multica 适配器 + L2 进度卡回写）**，随后按需演进至 **路线 C（MVP 档多 Agent 阶段接力）**。
