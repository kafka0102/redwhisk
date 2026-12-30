# RedWhisk

RedWhisk 是以本地 SQLite 作为业务状态事实源的桌面工作台，用于管理项目 Issue 与 Agent 执行会话。

> 本文件记录领域概念与行为不变量；完整 Tauri command 签名与后端错误 reason 映射以 [docs/architecture-design/tauri-contract.md](./docs/architecture-design/tauri-contract.md) 为单一事实源，不在本文重复枚举。

## 术语索引（按模块速查）

> 用 `rg -n "^\*\*<术语名称>" CONTEXT.md` 局部读取定义与 `_Avoid_` 边界，避免整篇通读。

- **Issue 实体、编号与来源/远端镜像**：`Issue 项目内编号`、`Issue 时间轴`、`Issue 评论`、`用户档案`、`Issue 动作`、`状态进入时间`、`Issue 七阶段生命周期`、`全局看板阶段裁剪`、`动作渲染注册表`、`Issue 来源模式`、`远程 Issue`、`同步删除宿主 Issue`、`宿主附件`、`Issue 外部身份`、`Issue 关联`、`Tracker 端口`、`同步发件箱（Outbox）`、`进展卡`、`远端状态`、`Issue 新建来源`、`项目标签`、`多关联标签`、`宿主标签`、`Issue 完成写回`、`远端不可用`、`项目 Forge 连接`
- **Issue 完成流程与 Worktree**：`完成流程`、`完成后是否确认合并方式`、`同类项目`、`完成流程 dirty 三选 · 不提交（Skip）`、`Worktree 所有权`、`Worktree 引用计数`、`Issue Worktree 名`、`Session Worktree 名`、`Worktree 初始化命令`、`Worktree 包含清单（.worktreeinclude）`、`Issue 启动准备进度`、`完成流程进度`、`删除流程进度`、`实际执行路径`、`Worktree 漂移`、`Worktree 对账`
- **变更请求（PR/MR）**：`变更请求`、`宿主合并方式`、`变更请求合并成立`、`源分支删除`、`变更请求合并写回`
- **代码工作区与变更 Activity**：`代码工作区`、`可视文件预览`、`代码文件可编辑态`、`TS/JS 语言智能`、`文件 Tab 未保存圆点`、`变更 Activity`、`变更刷新`、`安全推送`、`同步更改`、`工作区远端操作进度`、`创建分支`、`合并分支`、`分支签出`、`提交上下文菜单`、`工作区路径上下文菜单`、`打开变更源文件`、`工作区路径重命名`、`工作区路径剪贴板`、`在浏览器中打开`、`Session Markdown 渲染预览`、`工作区路径就地新建`、`工作区路径删除`、`提交全部更改视图`、`提交变更摘要视图`、`工作区内容搜索`、`代码搜索侧栏`、`文件后缀统计`
- **Agent 会话、消息流与运行时**：`Agent 分配`、`Issue 交付摘要`、`Session 输入草稿`、`Agent 输入指令与 Skill 补全`、`Turn`、`会话日志行`、`时间轴项`、`可折叠时间轴项`、`常驻正文`、`快照替换`、`打开回放`、`折叠项热区`、`展开中的折叠项`、`折叠项占位`、`折叠项回读位置`、`子智能体`、`主智能体`、`输出来源`、`执行时长`、`活跃时长`、`Turn 插入`、`排队追问`、`DeepSeek Harness`、`Agent Profile 页面可见性`、`Antigravity`、`内置智能体自动播种`、`Agent 展示形式`、`Agent Session`、`独立 Agent Session`、`历史独立 Session`、`Session 标题来源`、`Session 展示形式快照`、`展示形式切换`、`Issue Session 归档`、`会话日志容量预算与归档压缩`、`Agent TUI 会话视图`、`完成回看`、`打开原始会话`、`消息流选择端点`、`消息流返回位置`、`TUI 终端返回位置`、`Provider 会话标识`、`Agent Session 续接`、`空闲子进程透明休眠`、`Agent 启用状态`、`智能体显示顺序`、`模型目录`、`内置模型回退列表`、`启动期模型选择`、`运行参数模型`、`Session Token 消耗`
- **项目终端、项目管理与桌面窗口/更新**：`项目终端`、`Shell 类项目终端`、`命令型项目终端`、`终端 live 输出`、`终端可见订阅`、`终端会话日志`、`可用更新`、`版本提醒`、`版本提醒冷却`、`忽略版本`、`项目列表移除`、`删除项目`、`项目全局展示`、`项目置顶`、`项目 Issue 活动排序`、`单窗口工作台`、`注意力中心（AttentionHub）`、`待介入快照（AttentionSnapshot）`、`工作室`、`小队`、`工作流`、`工作流执行快照`、`应用主题偏好`、`已解析应用主题`、`已添加技能`、`双轨技能`、`任务级指针式物化`、`技能交付回执`、`技能路径条目`、`支持的智能体`、`技能刷新同步`
- **工作流运行实例与门禁**：`工作流运行实例`、`工作流节点门禁`、`MCP 门禁上报`、`单卡归并投影`、`工作流双向桥`、`子 Issue 阶段屏障`、`协作指令与双层熔断`、`Multica 适配器与凭据存储`、`RunEval 流程评估`、`环境级 Retro 复盘`

## Language

**Issue 项目内编号**：
某一项目内从 1 起递增、在该项目范围内唯一的 Issue 序号；界面上写作 `#12` 这类短编号，供人在项目语境里辨认 Issue。
_Avoid_: 全局 issue id、会话 ID、数据库主键

**Issue 时间轴**：
按发生时间呈现某一 Issue 的本地动作、本地评论、远程评论与远程系统事件。读取时合并成一条时间轴，不再只有 `issue_actions` 一条流。本地评论正文仍不直接存入动作负载。
_Avoid_: 动态表、操作日志

**Issue 评论**：
由用户或 Agent 发表并归属到某一 Issue 的正文内容；评论是可被时间轴中的“评论已添加”事件引用的独立实体。
_Avoid_: 时间轴消息、动态正文

**用户档案**：
本地用户的身份与展示资料，使用稳定的全局用户 ID 关联 Issue 时间轴；当前首次用户的 ID 为 1，但不构成单用户约束。
_Avoid_: 固定用户、设置记录

**Agent 分配**：
用户为 Issue 启动 Agent 会话的事实；事件同时保留 Agent 配置 ID 和分配时的名称快照，确保配置被逻辑删除或改名后历史仍可读。
_Avoid_: 当前 Agent 名称、运行记录

**Issue 交付摘要**：
Eligible turn 结束后自动落到 Issue 时间轴的 Agent 交付说明；优先采用 Agent 标明的精简摘要标签（有标签时 follow*up 也发表），缺失时仅 initial/completion 采用本轮最终答复的整理版。单会话 `TurnCompleted` 通过 `delivery_sync` 写入 `issue_comments`（`kind='delivery'`、`linked_session_id` 非空）并按活跃 `issue_links.progress_mode` 同事务入队 `issue_sync_outbox` 异步投递（归属 `workflow_run_nodes` 的会话严格去重不重复生成）；完成写回回读 `kind IN ('delivery', 'progress')` 最新评论，完整会话正文仍属于 Agent Session。
_Avoid_: 仅靠标签才可评论、会话转录全文、follow_up 无标签也刷屏、最新一条评论、占位句 Delivery summary、完成摘要诊断页、对工作流节点会话重复入队 `delivery`

**完成流程**：
Issue 从待验收标记为已完成的多步状态机流程；以实际执行路径、未提交改动与 Worktree 所有权为决策依据，经检测、dirty 三选（自动提交 / 不提交 / 取消）、自动提交后确认、Worktree 对账等阶段推进。phase 迁移由纯状态机模块决定，副作用以 effect 枚举由 service 解释执行；`detecting_workspace` 与 `reconciling_worktree` 是单次 command 内穿越的瞬态逻辑态（不持久化）。
_Avoid_: completion policy、手动 / 自动提交二分

**完成后是否确认合并方式**：
项目上的一个选择：完成时要不要再确认已保存的完成后动作。否表示本可询问时直接沿用该动作；是表示仍询问并允许本次改动作。已在目标分支、工作分支相对目标分支无新增提交、命令行未就绪或未识别宿主时，不因该选择而出现询问（无新增提交时亦不自动发起空 PR/MR）。未识别宿主的项目不提供该选择，收尾按合并到目标分支且不确认。
_Avoid_: 合并策略、快进或 merge commit 确认、git 合并方式

**同类项目**：
按代码宿主分成同一类的未移除项目，只分 GitHub、GitLab 与其他。最近同类是其中最近打开的一个。
_Avoid_: 同一仓库、同一组织、已移除项目

**完成流程 dirty 三选 · 不提交（Skip）**：
用户选择不把未提交改动做成新 commit 即继续完成；当后续需要 Worktree 对账时，系统在对账前丢弃 **Agent worktree** 上的未提交改动（含未跟踪临时文件）：存在相对目标分支的新增提交时仅合入已提交内容且目标分支工作区 dirty 仍阻断，无新增提交时跳过合入（不要求目标分支工作区干净）直接清理 worktree 与工作分支；无需对账的当前分支路径则直接标记完成且不改写工作区文件。
_Avoid_: 有新增提交时跳过合入、stash 保留、忽略 ensure_clean、清扫目标主工作区

**Worktree 所有权**：
某一 Agent worktree 由谁负责自动清理：RedWhisk 托管，或外部 / 用户提供。仅 RedWhisk 托管的 worktree 在完成流程中可被自动对账清理（且须通过「Worktree 引用计数」归零门禁）；外部 worktree 需用户确认。
_Avoid_: workspace mode、session 工作目录归属

**Worktree 引用计数**：
自 `0074_multi_session_and_worktree_refcount` 起持久化在 `managed_worktrees`（`status IN ('active', 'released', 'cleaned')`）与 `worktree_session_refs`（复合主键 `(worktree_id, session_id)`）中的共享 Worktree 租约机制。仅 `del = 0 AND status IN ('running', 'stopped', 'crashed')` 的 `worktree` 模式会话持有租约；Issue 切入 `blocked` 将会话标为 `stopped` 时保留租约；会话进入 `closed`（含 `cancelled`、完成收尾或工作流节点结束）或 `del = 1` 软删时在事务内释放租约并同步重算 `ref_count`。`ref_count` 归零仅将记录标记为 `'released'` 并解除清理门禁，**不自动删除磁盘目录**（保护节点交接、待验收与返工复用）；所有显式删盘或完成对账入口（`delete_agent_session(deleteWorktree = true)`、`delete_issue_worktree`、`delete_code_workspace_worktree`、`delete_issue`、`complete_issue_flow` 与 `OwnedWorktreeCleanupGuard`）均须确认剩余租约归零且无 running turn 才可执行物理删除并标记为 `'cleaned'`，否则单删跳过删盘或显式清理返回 `worktreeInUse`。
_Avoid_: ref_count 归零即自动物理删盘、仅靠内存计数器管理共享租约、未检查引用计数强删兄弟会话共享的 Worktree

**Issue Worktree 名**：
为 Issue 创建 RedWhisk 托管 worktree 时使用的工作分支名与目录主名；形态为 `issue-{项目内编号}-{仓库名 slug}`，仓库名取自仓库路径最后一级目录，经小写、中文按字转拼音（无声调）、非 `[a-z0-9]` 剔除后按 `-` 连接，且不超过 20 字符（截断优先保留完整词）；仓库名 slug 为空时退回 `issue-{项目内编号}`。历史 session 已记录的路径与分支不改写。
_Avoid_: Issue 标题 slug、全局 issue id 命名、在线翻译名

**Session Worktree 名**：
为独立 Agent Session 创建 RedWhisk 托管 worktree 时使用的工作分支名与目录主名；形态为 `session-{Session 项目内编号}-{仓库名 slug}`（空 slug 退回 `session-{Session 项目内编号}`），复用与 Issue Worktree 相同的仓库 slug 规则（`session_worktree_base_name`）；`list_local_branches` 与分支签出弹窗会过滤或隐藏 `session-<数字>...` 托管分支。删除该独立 Session 时，若工作区为 `Redwhisk` 托管 worktree，确认框默认勾选同步清理 worktree 目录与工作分支（`deleteWorktree: true`）；同 `workspace_path` 存在 running turn 时拒绝删除（`standaloneWorktreeTurnRunning`），不勾选（`deleteWorktree: false`）则仅软删记录与日志、保留磁盘工作区与分支。
_Avoid_: 复用 `issue-*` 前缀、忽略 running turn 直接强删 worktree、把独立 Session 分支暴露到常规基分支下拉

**Worktree 初始化命令**：
创建托管 Worktree 后、启动 Agent 前在该 Worktree 内执行的项目准备命令；空命令表示无需此步。若项目存在「Worktree 包含清单（.worktreeinclude）」，会在创建、恢复或重建托管 Worktree 的 `git worktree add` 之后、本命令执行之前自动完成匹配忽略文件的复制；复用磁盘已有 Worktree 时二者均不触发。
_Avoid_: 初始化脚本、setup 脚本、启动命令、目录树初始化

**Worktree 包含清单（.worktreeinclude）**：
仓库内按 `.gitignore` 语法声明的本地文件/空目录自动复制清单；仅在创建、恢复或按基线重建托管 Worktree 的 `git worktree add` 之后、`Worktree 初始化命令` 执行之前生效。采用双重命中原则，仅复制同时已被主仓库 Git 忽略且匹配清单的条目（不覆盖目标已有文件、不污染 `git status`）；优先读取主仓库根 `.worktreeinclude`，仅当主仓库缺失时才回退读取新 Worktree 内的 `.worktreeinclude`（主仓库规则文件逃逸或不可读时直接阻断而不静默回退），复用磁盘已有 Worktree 时不触发。不新增配置开关或 SQLite 列，仅经 `get_project_git_branches` 返回只读探测字段 `hasWorktreeInclude` 并在启动阶段上报 `copying_worktree_includes`（UI 除在项目配置与新建项目弹窗的初始化命令标签旁保留可点击帮助提示外，还在 `StepProgressDialog`（`src/components/ui/step-progress-dialog.tsx`）中展示 `.worktreeinclude` 复制步骤）。
_Avoid_: 复制已跟踪或未忽略文件、覆盖目标 Worktree 已有文件、复用已有 Worktree 时重复拷贝、用全局或项目配置开关替代 `.worktreeinclude` 清单

**Issue 启动准备进度**：
Issue 执行（单 Agent、根工作流首次启动与重建已清理 worktree 重开）与独立会话创建场景的真实步骤进度展示；由提交参数与 `hasWorktreeInclude` 只读探测预置真实步骤骨架（按顺序覆盖：创建 Worktree、复制 `.worktreeinclude` 包含清单、执行 Worktree 初始化命令、创建/启动会话，以及独立 JSON 会话发送首条消息），并结合实时进度事件携带的真实命令按步骤单调推进；超长或多行命令单行省略展示且将完整原文放入 `title`。
_Avoid_: 假进度、目录树创建

**完成流程进度**：
Issue 与独立 Agent Session 完成流程的多步真实进度展示（复用 `StepProgressDialog`（`src/components/ui/step-progress-dialog.tsx`）的标题、`当前 / 总数` 计数与纵向圆点列表）；由后端在单次阻塞命令完成路由探测后经实时进度事件下发本轮真实步骤清单并单调推进，不列「已跳过」占位行。无需合并代码时在「检测工作区状态」旁以副信息标明「无需合并」（Worktree 无新增提交仅保留清理 Worktree 与按需丢弃改动/关闭远端/归档；当前分支或保留外部 Worktree 直接进入按需关闭远端与归档）；纯本地单步完成（无 Session 且无需关闭远端）与无 Worktree 的独立 Session 单步归档回退为单行 `LoadingDialog`（`src/components/ui/loading-dialog.tsx`）。后端命令执行期严格阻塞不可关闭，唯独进入等待 Agent 自动提交（`waiting_auto_commit`）阶段开放右上角关闭按钮以收起遮罩查看会话进展；遇任何人工决策框或阻塞/失败态立即收起进度弹窗让位，严禁双层遮罩叠加。
_Avoid_: 假进度、固定全量骨架标「已跳过」、非自动提交阶段允许手动关闭、与人工决策或报错弹窗双层叠加、无意义单步操作强行包装成多步

**删除流程进度**：
独立 Agent Session 与 Issue（含 Session 页关联 Issue/小队 Session 与 Issues 页删除 Issue）删除期间的多步真实进度展示（复用共享 `DeleteProgressDialog`（`src/shared/issues/delete-progress-dialog.tsx`）与 `StepProgressDialog`（`src/components/ui/step-progress-dialog.tsx`））。确认删除后、首条 `delete-progress` 事件到达前先以不可关闭的单行 `LoadingDialog`（`src/components/ui/loading-dialog.tsx`）兜底，收到事件后按 `(scope, projectId, issueId?, sessionId?)` 严格过滤并切换到不可关闭的 `StepProgressDialog` 单调推进真实步骤（`deleting_remote_host` 附远端 `"#<number>"`、`cleaning_worktree` 附分支名 `detail`），不列「已跳过」占位行；前置校验失败零事件直接报错。失败收尾须在弹出错误提示框（`showCommandErrorAlert`）前立即清除进度目标并收起弹窗，严禁双层遮罩叠加；Issues 页切项目（`loadIssues`）立即清空残留删除进度状态且不串项目事件。后台静默孤儿回滚不在该弹窗范围内。
_Avoid_: 假进度、确认删除后无任何进度遮罩仅按钮变灰、与错误弹窗或完成进度双层叠加、切项目后残留旧删除状态、未激活删除目标时响应孤儿事件

**实际执行路径**：
Issue 完成时认定的 session 真实工作目录；用于未提交改动检测、Worktree 漂移判定与完成弹框预填。路径来源优先级由完成编排决定，不由 git 层决定。
_Avoid_: working_dir 快照、codex cwd 裸字段

**Worktree 漂移**：
实际执行路径相对 session 启动快照发生变化，且该路径位于附加 git worktree 上；漂移后按外部 worktree 处理所有权。
_Avoid_: 路径不同、branch mismatch

**Worktree 对账**：
将 worktree 工作分支合入目标分支并清理该 worktree 及其工作分支的收尾动作；不包含是否应对账的策略决策。当工作分支与 worktree 当前 `HEAD` 均已是目标分支的祖先（相对目标分支无新增提交）时，直接跳过 rebase、目标分支检出与合并（不要求目标分支工作区干净），仅在确认该 worktree 自身干净（或已完成 Skip 丢弃）后直接清理 worktree 目录与工作分支。
_Avoid_: 仅 rebase、仅 delete worktree、merge policy、无新提交时仍检出主仓库合并或因主仓库脏阻断

**Issue 动作**：
构成 Issue 时间轴的一条不可变事实，具有明确操作者、可选评论关联、稳定动作类型及版本化展示参数。
_Avoid_: 无结构动态、纯日志

**状态进入时间**：
某一 Issue 进入其当前 `status`（`planning` / `backlog` / `running` / `review` / `blocked` / `completed` / `cancelled`）的时刻，持久化为 `issues.status_changed_at`；仅在状态迁移时刷新，与任意字段更新都会刷新的 `updated_at` 职责分离。看板各启用甬道（4～7 列）统一以它为降序排序键，表达进入当前阶段的时刻。
_Avoid_: updated_at、最近活动时间

**Issue 七阶段生命周期**：
Issue 自 `0073_issues_seven_stage_status` 起支持的固定顺序 7 阶段状态模型：`planning`（待规划，可选）→ `backlog`（待办，必选，传统单执行 `start_agent_session` 的唯一入口阶段，经 `onlyBacklogCanStart` 校验后启动并迁入 `running`；多会话扩展另放行 `running` 与 `review` 并在启动后迁回/维持 `running`）→ `running`（进行中，必选，唯一 AI 执行阶段）→ `review`（待验收，必选）→ `blocked`（已阻塞，可选）→ `completed`（已完成，必选）/ `cancelled`（已取消，可选）。其中：`planning` / `backlog` 退回（及全局阶段裁剪批量迁移）会遍历关闭该 Issue 下全部运行中 Session、软删全部未删 Session、释放全部 Worktree 租约并清理日志与附件，无 Session 时支持直接编辑、删除与切换状态；`blocked` 允许从非终态切入并**保留全部关联 Session 与 Worktree 租约**（运行中先标 `stopped` 写 `SessionExited` 并停活运行时、保留记录与运行日志不软删），解阻后可直接 `resume_agent_session` 续接或切回 `running` / `review`；`cancelled` 为终态（仅可重开退回 `backlog` 或全局开启时的 `planning`），将全部非 `closed` 关联 Session 置为 `closed` 并停活运行时（保留记录不软删、不走合并流、释放全部 Worktree 租约但不自动删盘）、释放托管 worktree 分支占用、跳过远端同步状态覆写且拒绝直接执行完成流。前端共享元数据与判定集中在 `src/shared/issues/issue-stages.ts`（`ISSUE_STAGES`、`getEnabledStages`、`isTerminalIssueStatus`）。
_Avoid_: 仅 4 态阶段模型、把 blocked 等同软删 Session、对 cancelled 走完成合并流或允许远端同步覆写、仅处理单条关联会话而遗漏兄弟会话或 Worktree 租约、在各 feature 重复硬编码阶段顺序与终态判断

**全局看板阶段裁剪**：
通过 SQLite `app_preferences` 键 `enable_planning_stage`、`enable_blocked_stage` 与 `enable_cancelled_stage`（默认全 `true`）控制全应用全局生效的可选看板列显隐与可达性配置，入口位于「设置 → 全局 → Issue 看板」（`SettingsIssueBoardPanel`，`src/features/settings/settings-issue-board-panel.tsx`）。经 `get_issue_board_stage_settings` 与 `update_issue_board_stage_settings` 读写并广播 `issue-board-stage-settings-changed`：关闭带存量活跃 Issue 的 `planning` 或 `blocked` 时先返回 `stageMigrationConfirmationRequired` 并弹出 `SettingsIssueBoardDisableDialog`（`src/features/settings/settings-issue-board-disable-dialog.tsx`）确认，确认后单事务批量迁入 `backlog`（写入 `issue_actions` `reason="stage_disabled_migration"` 并按退回待办清理关联 Session 与日志）；关闭 `cancelled` 仅隐藏看板列与列表项并保留历史记录；新建页仅在 `enablePlanningStage` 开启时提供 `planning` / `backlog` 初始阶段选择（`IssueInitialStageField`，`src/features/issues/issue-detail/issue-initial-stage-field.tsx`）。
_Avoid_: 项目级阶段裁剪配置、静默忽略存量 planning/blocked 直接隐藏列、关闭 cancelled 时删除历史数据

**动作渲染注册表**：
将稳定的 Issue 动作类型映射为国际化文案模板与展示组件的集中定义；模板不作为业务数据存储。
_Avoid_: 数据库存储模板、页面内分散分支

**代码工作区**：
Session 工作区中的固定代码浏览 Tab；以项目目录或一个已存在且附着本地分支的 Git worktree 为根目录，展示其文件树与文件内容。默认只读；用户可按文件 Tab 显式进入轻量可编辑态，经快捷键落盘保存。分支选择按项目在当前应用运行期间保留；已失效的 worktree 选择自动回退到项目目录分支，detached HEAD worktree 不列为候选项。文件树中的忽略项由 Git 忽略规则判定并灰显，但仍可浏览。文件树与变更徽标按「项目 + 工作区根」在应用运行期内存中做 SWR 缓存：切回代码页或切到曾访问过的根时先展示缓存数据且不闪加载态，同时后台静默检测；内容 signature 未变则不更新界面，变化则静默替换树与徽标；无缓存的首次访问才显示加载态。文件 Tab 以根目录隔离，切换根目录时关闭当前 Tab；每个根目录最多保留十个文件 Tab，超出时淘汰最久未激活的 Tab。当前激活的文件 Tab 在代码页与应用窗口均可见时，每 3 秒做一次轻量元数据签名检测（体积与修改时间）；签名未变不重载正文，签名变化且该 Tab 无未保存改动时静默重新读取并替换内容（不闪加载态，尽量保留阅读位置），有未保存改动时提示冲突（用磁盘版 / 保留本地版）；页面或窗口隐藏时暂停检测，切换到该 Tab 或由隐藏恢复可见时按距上次检测是否满 3 秒决定立即检测或等待剩余时间。Agent Session 工作区的文件查看器共用同一套 3 秒可见刷新策略：工作区可见且当前停留在文件 Tab 时检测当前文件（右侧栏收起仍检测），签名变化静默替换正文（不闪加载态，沿用既有阅读位置恢复），切到其它 workspace Tab 或工作区不可见即停止，切回或恢复可见时同样按 3 秒去抖；不同 Session 的检测状态互不串用。检测失败（如文件已删除）写入既有错误态并清空旧正文；文件恢复可读后再自动读回。Agent Session 的未提交单文件变更查看器（`SessionChangeDiff`，不含已提交单文件变更与多文件提交变更）同样在工作区可见、当前停留在变更 Tab 且窗口可见聚焦时按 3 秒静默检测（不依赖右侧栏展开），以磁盘签名配合侧栏已加载变更列表存在性判定是否重读 diff，签名未变不重读也不替换引用，变化时静默刷新 diff（不闪加载态，Markdown 视图模式与图片/PDF 预览随之更新）；已跟踪文件在磁盘被删时静默刷新为 `deleted` diff（初始即删除则仅立基线，重新创建后自动刷新）；不再有未提交变更或非临时读取失败时清空 diff 并写入错误态，待再次修改或重新出现在变更列表后自动静默读回；临时句柄耗尽类错误保留旧 diff 并在下一轮重试；切走 Tab、不可见、失焦或卸载时暂停，请求在途失活不落地旧响应，恢复可见按 3 秒去抖重新检测，不同 Session 的检测状态互不串用。代码区路径面包屑中的文件夹层级可点击，弹出以该目录为根的树形菜单，子目录可在菜单内多级展开/收起；左侧文件树的文件夹则在常驻侧栏内展开或收起。面包屑行最右侧提供文件编辑开关；默认只读，点击进入可编辑。当当前文件的语言为 markdown 时，同区提供源码/渲染预览切换（默认模式、编辑/搜索切回、内存保持与 mermaid 围栏规则以「Session Markdown 渲染预览」为准，预览态始终只读且以当前缓冲渲染）。 代码工作区与变更 Activity 共享的 `WorkspaceShell`（`src/shared/workspace/workspace-shell.tsx`）和 `useWorkspaceShell`（`DEFAULT_SIDEBAR_WIDTH = 320`）默认侧栏宽度为 `320px`（拖拽范围 `[230, 640]`，CSS `.code-workspace` 回退值 `320px`）；支持由 `CodeActivity` / `ChangesActivity` 透传可选 `branchPrefix`、`branchPrefixDotColor` 与 `onBackToProjectList`。顶栏处于「所有项目」范围时代码与变更共用内存态局部记忆项目 `workspaceProjectId`：未记忆项目时渲染最大宽度 `600px` 的居中引导卡片 `SingleWindowProjectGuide`（有项目时不渲染副标题 `.sw-anchor-guide__hint`，列表项单行展示）；选定项目后在分支栏左侧显示 `←` 返回按钮及项目色点前缀，点击 `←` 仅清空 `workspaceProjectId` 回到居中列表而不改变顶栏 `"all"` 范围；顶栏切至具体项目时锁定该项目且不传上述三项 prop（不渲染 `←`）。
_Avoid_: Agent 会话工作目录、完整 IDE、多文件重构套件、持久化项目设置、markdown 预览分屏、仓库内相对资源解析、无签名的定时整文件刷新、后台未激活 Tab 的内容轮询、跨卸载强制清空已缓存文件树、Agent 消息 / Issue 只读页的 Mermaid、缩放拖拽交互图、mermaid 围栏别名、250px 默认侧栏宽度、多项目引导卡渲染副标题、点 `←` 修改顶栏全局范围

**可视文件预览**：
代码工作区与 Session 工作区里，对图片与 PDF 的只读呈现：位图与 SVG 按图片显示，PDF 内嵌阅读；单文件上限 20MB，超出仍视为过大。文件预览与变更对比共用同一规则：变更对比按变更前 / 变更后并排呈现，新增只显示新文件，删除只显示旧文件。SVG 默认图片，可在当前打开期间切换为文本，切换不跨文件记忆；切换入口在代码工作区面包屑行右侧，以及 Session 文件查看器顶部。代码工作区处于图片预览时进入可编辑，先自动切回文本再进入编辑。其余二进制仍不可预览。
_Avoid_: 通用二进制查看器、音视频预览、把 SVG 当 HTML 执行、仅代码页可对比

**代码文件可编辑态**：
某一文件 Tab 上由用户显式开启的轻量编辑会话；按 Tab 独立记忆，默认关闭（只读）。开启后可改缓冲内容，经 Cmd/Ctrl+S 写回磁盘；同一按钮可切回只读。位图与 PDF 不提供该按钮；其余二进制、过大、加载失败或加载中的文件按钮禁用。关闭 Tab、退出可编辑、换根或 LRU 淘汰时，若有未保存改动则三键确认（保存 / 不保存 / 取消；多 dirty 场景为保存全部 / 全部不保存 / 取消）。
_Avoid_: 自动保存 IDE 会话、全局单文件锁、跨根编辑缓冲

**TS/JS 语言智能**：
代码 Activity 当前代码根内，对 TypeScript / JavaScript（含 TSX/JSX）提供诊断、定义跳转与查找引用；只读与可编辑均提供。分析跟随该根 tsconfig/jsconfig 与项目 TypeScript，无配置文件时用推断项目；无项目 TypeScript 时用应用内置，本机无 Node 则不可用。不出现在会话文件查看器或变更 diff。
_Avoid_: 完整 IDE、插件市场、插件宿主、自动保存、重构套件、补全、类型悬停、仅按打开文件推断、仅可编辑态诊断、会话查看器诊断、变更 diff 语言智能

**文件 Tab 未保存圆点**：
文件 Tab 关闭按钮左侧的视觉标记，表示该 Tab 相对上次成功落盘（或初始加载）的磁盘内容存在未保存改动。Light 为灰色，Dark 为浅灰偏白。
_Avoid_: 星号文件名、改动计数角标

**项目终端**：
归属某一项目的交互式 shell 会话；在 Workbench 中以终端视图呈现，与 Agent 结构化会话流分离。终端卡片由 `ProjectTerminalCard`（`src/features/terminals/project-terminal-card.tsx`）渲染两行内容（第一行名称、第二行经 `formatHomePathForDisplay` 缩写的路径，无左侧图标，hover/focus-visible 显示右上角编辑与关闭按钮，Session 终端传 `allowActions={false}` 隐藏操作按钮）。工作台（单项目范围与「所有项目」范围）的列表区采用带边框折叠面板 `.project-terminals-collapse-section`（展开态头部带底边线，最后一张卡片去底边线）：单项目「项目终端」区（`ProjectTerminalActionsMenu`：添加终端 / 重置终端 / 清空终端 + 确认弹窗）与「所有项目」各项目分组头部（额外提供「移除终端」，顺序为添加终端 / 重置终端 / 移除终端 / 清空终端 + 确认弹窗）均使用 `...` 更多操作菜单。0 个已保存终端的主区空态仅展示居中放大版「新建终端」按钮（`.project-terminals-workspace__empty-create-button`，无提示文案）；选中已保存但当前未运行的终端（`sessionId === 0`）时，主区占位页（`ProjectTerminalsEmptyPane`）展示终端名、未运行提示与「启动终端」按钮（启动中显示「启动中...」且禁用，`creatingTerminal` 在途时亦禁用），点击经 `start_project_terminal` 仅原地启动该配置而不新建多余终端。单项目范围经 `src/app/single-window/single-window-terminal-host-pane.tsx` 传入 `sessionTerminals`，左侧由 `ProjectTerminalsWorkspaceSidebar`（`src/features/terminals/project-terminals-workspace-sidebar.tsx`）呈现「项目终端」与「Session 终端」双折叠面板（`src/features/terminals/project-terminals-activity.tsx` 默认渲染该双折叠侧栏，`sessionTerminals` 省略时为空数组）；「所有项目」范围由 `SingleWindowTerminalsHost`（`src/app/single-window/single-window-terminals-host.tsx`）与 `AllProjectsTerminalsSidebar`（`src/features/terminals/all-projects-terminals-sidebar.tsx`）隐藏 worktree / Session 临时终端，仅展示纯内存态 `openedTerminalProjectIds` 中未设置 `hiddenInAll` 且存在活跃项目终端（`sessionId !== 0`）的 MRU 折叠树（由 `useSingleWindowProjectMru` 维护，`sortActiveTerminalProjectsByMru` 按 MRU 顺序排列，未命中按 `id` 升序；关闭、删除、移除或清空项目终端后同步将该项移出活跃树并从左侧列表完全隐藏，其中「移除终端」经 `close_project_terminals` 关闭运行中终端与日志并卸载面板、保留 SQLite 终端配置，通过顶部「+」或空态「新建终端」重选未活跃且已有保存配置的项目时按原配置恢复启动而不额外新建、0 配置才新建默认终端、已活跃项目则新增 1 个终端，冷启动或全部清空/移除后主区展示居中大按钮空态）。
_Avoid_: Agent Session 终端、Codex 原生视图、日志查看器、在「所有项目」终端树展示 Session/worktree 终端、持久化跨重启终端打开树、在未运行终端占位页显示「新建终端」

**Shell 类项目终端**：
启动命令为空，或等于用户默认 shell（如 `$SHELL` / `/bin/zsh`）的项目终端；语义上是交互 shell 会话本身，而非先跑再 keepalive 的业务命令。应用重启 / 打开项目后应自动以默认 shell 拉起，UI 不得长期停留在「该终端当前未运行」。若其处于未运行态（`sessionId === 0`），点击左侧对应卡片（含再次点击当前已选卡片）会自动经 `start_project_terminal` 原地拉起默认 shell；命令型终端点击卡片仅切换选中，由用户点击占位页「启动终端」手动启动。
_Avoid_: 以 terminal-N 显示名判定、命令型项目终端、中途 exit 后强制再起

**命令型项目终端**：
启动命令为非默认 shell 的业务命令（如 `pnpm dev`）的项目终端；打开项目时仍可按现有 restore 路径尝试启动，但不在本能力中作为「必须自动可用」的保证对象。
_Avoid_: Shell 类项目终端、Agent Session 启动命令

**终端 live 输出**：
项目终端在具备可见订阅时的实时输出流；对该订阅保证字节不丢失，允许延迟，不允许静默丢弃。
_Avoid_: 尽力而为日志流、可丢采样输出

**终端可见订阅**：
某一终端会话在布局可见且应用窗口可见时的 live 输出订阅；同一会话可有多个订阅，至少一个存在时才需要向 UI 推送 live 输出。
_Avoid_: 仅挂载即推送、焦点窗口独占、后台静默杀进程

**终端会话日志**：
该终端 PTY 输出在磁盘上的有界记录；用于会话不可见后再次可见时的尾部回放，不是无限完整历史档案。
_Avoid_: 完整审计归档、SQLite 中的终端正文

**可用更新**：
已对外发布的、版本号按 SemVer 严格大于当前应用版本的最新正式发行；draft 与未达最新的历史发行不构成可用更新。
_Avoid_: 最新 tag、自动更新包、预发布通道

**版本提醒**：
Workbench 顶栏提示存在可用更新的非模态入口；用户可通过其打开发行说明页，或选择短期冷却与忽略某一版本。
_Avoid_: 强制更新对话框、应用内安装器、全屏横幅

**版本提醒冷却**：
用户选择在固定时长内不再展示版本提醒的偏好；冷却结束后若仍存在可用更新则恢复提醒。
_Avoid_: 忽略版本、关闭应用即失效的一次性状态

**忽略版本**：
用户明确不再为某一远端版本展示版本提醒的偏好；仅当出现更高的可用更新时提醒才恢复。
_Avoid_: 版本提醒冷却、卸载更新、降级

**变更 Activity**（原「代码工作区变更视图」）：
与「代码」Activity 同级的顶层工作台页面，位于左侧菜单 code 与终端之间。两栏布局：左栏为分支下拉（不设刷新按钮）与其右侧「更多」菜单 + 变更视图，右栏为 diff 主体（点单文件打开单文件 diff，或经提交上下文菜单「打开变更详情」进入提交全部更改视图、「打开变更摘要」进入提交变更摘要视图）。「更多」仅属于变更 Activity：选中项目主 checkout 时提供签出、拉取、推送、创建分支与合并分支（签出居首，合并分支居末）；选中 linked worktree 时提供删除（确认文案为「确定要删除吗？」）。签出打开居中 500px 可滚动分支选择弹窗，分本地分支与远程分支两段（隐藏已被其他 worktree 占用的本地分支，以及未关闭完成的 Issue / Session 关联的 RedWhisk 托管 worktree 工作分支；远程名显示完整 remote-tracking 名），点击分支切换当前主 checkout；有未提交改动时先确认再执行普通 checkout。弹窗打开只读本地 refs，标题栏右侧刷新执行 `git fetch --all --prune` 后重列。拉取执行当前分支拉取（有 upstream 时只 fetch 主上游 tracking ref 并按配置 `rebase` 或 `merge --no-edit` 集成；无 upstream 时执行 `git pull`），若本次拉取新进入 merge/rebase 冲突态则自动执行对应 `--abort` 恢复工作区干净并返回 `pullAbortedDueToConflict`（不误判脏工作区/网络失败，不误 abort 拉取前已存在进行中态）；推送采用安全推送策略（有 upstream 时先 fetch，可快进落后则 pull --ff-only 再 push，无法快进则中止提示且不留下 merge/rebase 态；无 upstream 时 push -u origin HEAD）；创建分支打开 400px 对话框输入分支名（默认空、无前端校验），确定后基于当前 HEAD 创建并签出，未提交改动随迁，Git 拒绝则报错不丢弃改动；删除可针对任意 linked worktree（不限 RedWhisk 托管、不绑 Issue），强制移除目录并删除对应本地分支，但若该路径上存在 running turn 的 Agent session 则禁止删除。签出/创建分支/合并分支/拉取/推送成功后立即刷新未提交与已提交数据（签出与创建分支并刷新分支根展示）。主目录拉取冲突（`pullAbortedDueToConflict`）、推送远端分叉（`pushRequiresManualSync`）或合并分支冲突（`mergeAbortedDueToConflict`）时刷新当前变更计数并弹出双键确认框（取消 / 确认），确认后自动按全局最近使用的 Agent 与模型（无记录或不可用时回退首个可见已启用 Agent 及其默认模型）在项目主目录创建独立 Session、按原操作意图发送提示词（双向同步或推送分叉带自动 Push；纯拉取或合并分支不自动 Push）并立即跳转至该 Session 页面。变更视图以当前选中根工作区为范围，分「未提交变更」「已提交变更」两个默认展开的折叠面板；未提交面板列出工作区改动文件（不设高度上限），与已提交时间轴共用同一纵向滚动；未提交标题在列表成功拿到时显示文件数（含 0，如「未提交变更 (23)」），出错不显示数字，已提交面板以时间轴呈现该分支最近提交。已提交时间轴每行移除行内作者名文本，最右侧固定展示 16×16 圆形提交作者头像，优先从 GitHub / GitLab 异步解析并按 `projectId` 进程内缓存，无头像或加载失败回退为稳定 6 档低饱和配色的首字符圆形头像；鼠标悬停或聚焦头像经 Portal Tooltip 提示完整作者名，且与右侧 `origin/main` / `baseBranch` 分支标签同行并排对齐而不重叠。有 upstream 时，已包含在该 upstream 的记录圆点为紫色、其余为蓝色，第一条紫点右侧显示该 upstream 名 Tag；没有 upstream 的主 checkout，已包含在任一远端跟踪分支的记录为紫点、其余为蓝色，不显示远端分支名 Tag。linked worktree（含游离 HEAD）的圆点不改用这套紫/蓝，仍按是否由该 worktree 创建区分蓝与橘黄。其渲染件与 Agent 会话页变更面板共用同一套共享实现。当未提交文件为空、当前为项目主 checkout（非 linked worktree），且有 upstream 时本地相对 upstream 有 ahead 或 behind，或无 upstream 时存在不在任何远端跟踪分支上的提交，未提交空态以「同步更改」按钮替换「暂无未提交变更」文案。数据获取以选中根的 workspacePath 为键、按各自生命周期独立拉取；变更 Activity 采用条件轮询——页面可见且当前 worktree 上存在 running turn 的 Agent session 时每 4s 刷新一次，可见但无 running 时每 8s，页面隐藏时暂停，切换分支或由隐藏恢复可见时各补拉一次，遇 worktree 不可恢复错误停止轮询。另：选中项目主 checkout 且页面可见时，激活即后台执行一次 `git fetch --all --prune`（经 `fetch_project_remotes`），之后每 60s 再拉，以更新本地 remote-tracking；成功后再 soft revalidate 未提交与已提交数据，使远端 push 能反映到 ahead/behind 与「同步更改」；fire-and-forget 不阻塞首屏、失败静默、不嵌套进 4s/8s 本地轮询；linked worktree 不做后台 fetch（与 remote ops 仅主 checkout 一致）。「代码」Activity 不再保留「文件 / 变更」切换，仅提供文件树 + 编辑器，也不提供该「更多」菜单。左栏沿用共享 `WorkspaceShell` 默认 `320px` 侧栏宽度（`[230, 640]`），在「所有项目」范围下与「代码」Activity 共用局部记忆项目 `workspaceProjectId` 与 `←` 返回项目列表行为。
未提交变更与已提交历史按「项目 + 工作区路径」在应用运行期内存中做 SWR 缓存：切回变更页或切到曾访问过的根时先展示上次数据且不闪加载态，同时后台异步复检（内容 signature 未变则不更新界面，变了静默替换），无缓存的首次访问才显示加载态。当前打开的单文件 diff（未提交 / 已提交）、提交级多文件视图（变更详情 / 变更摘要）与已提交时间轴展开项亦按「项目 + 工作区路径」缓存在应用运行期内存中（带单调操作代数防竞态，卸载后结算的在途请求仍写回缓存）：切离或切项目再切回时首帧恢复而不闪加载态或空态；重挂载对未提交单文件 diff 后台静默复检一次（内容未变保留原引用，变化静默替换；遇到 `fileNoUncommittedChanges` 时清空回「请选择变更文件。」空态；遇到临时容量错误保留旧 diff；其余错误清空 diff 并展示错误态）；已提交单文件 diff 与全部完成的多文件视图零 IPC 复用，未完成项自动续拉；显式切换分支或失效 worktree 回退（`onRootChange`）时清空当前根的 diff 与提交展开态。
_Avoid_: 暂存 / 提交 / 编辑入口、跨根聚合、无差别持续轮询、在「代码」Activity 内保留变更入口或同样的拉取/推送/删除菜单、无 running turn 检查的 worktree 删除、把 4s/8s 本地刷新改成每次都 fetch、切回变更页强制清空已缓存列表、切离变更页或重挂载强制重置 diff 与提交展开态、未提交文件已提交/还原后仍长期滞留旧 diff、跨分支串用 diff 或展开项

**变更刷新**：
未提交变更与已提交变更列表的更新时机与加载态语义；变更 Activity 与会话工作区右侧栏共用同一套规则。两个资源各自按「资源名 + 项目 + 工作区根（会话侧为会话）」登记在途请求：定时轮询 tick、切回 / 重新展开时的补拉、手动刷新、失效事件刷新都走同一登记，同一资源同一时刻至多一个在途请求，登记失败即跳过本次且不作废在途请求。加载态只表示「还没有任何数据可展示」（含空列表的成功响应也算已有展示数据）——已有展示数据的后台刷新一律静默，不用加载态盖掉旧内容；任何一次请求结算（成功 / 失败 / 过期）都收口它自己那次加载态，因此不会出现「新请求作废旧请求」导致的永久加载。失效信号优先、轮询兜底：变更 Activity 与会话工作区都订阅 `agent-session-list-changed` 会话列表变更事件（回合开始 / 结束，Agent 可能在回合内真的提交），在各资源激活门控下去抖后立即失效对应列表；事件刷新同样走同一在途登记——在途时不叠加请求，等它结算后再补一次，这次失效不被吞掉。定时轮询与展开 / 切回补拉只做兜底，不为对齐而提高轮询频率，事件刷新与同资源轮询共用同一单门控真源（后台隐藏或失焦窗口不恢复刷新）：变更 Activity 按 4s / 8s 轮询（界面不可见 / 窗口失焦 / 仓库不可访问时不刷新）；会话工作区在界面可见、窗口聚焦且页面可见（`document.visibilityState === "visible"`）、有效正整数会话且仓库可访问时，即使右侧抽屉关闭或停在非变更/文件 Tab（`issue` / `subagent`），也会按 5s 兜底轮询与 `agent-session-list-changed` 事件即时失效刷新未提交变更，确保右侧窄栏变更徽标实时收敛，抽屉打开 `changes` / `files` Tab 时维持 2s 轮询；会话已提交历史（5s）与文件树（5s）仍仅在窗口可见聚焦且抽屉打开、对应面板激活（`changes` Tab 展开已提交历史 / `files` Tab）时轮询，已提交历史亦仅在此激活门控下订阅失效刷新。单文件差异按文件路径定向取数，不重算整个工作区。
_Avoid_: 定时刷新、全量重拉、加载覆盖、以请求序号匹配作为收口加载态的唯一依据

**安全推送**：
变更 Activity 主 checkout 推送路径的远端同步策略：先 fetch；相对 upstream 可快进落后则静默 `pull --ff-only` 再 push；ahead-only 直接 push；分叉或无法快进则失败提示手动处理，不启动 merge/rebase，工作区保持干净。无 upstream 时仍 `push -u origin HEAD`。「更多 → 推送」与「同步更改」中的 push 共用此策略。
_Avoid_: force push、自动 rebase、自动 merge commit、污染性冲突落地

**同步更改**：
变更 Activity 在「未提交变更」空态下，针对项目主 checkout 的一键同步入口。有 upstream 时，计数是相对该 upstream 的 ahead/behind，文案按三种形态展示（仅 behind / 仅 ahead / 双向）。没有 upstream 时，不与默认远端分支比较落后，只数当前提交里不在任何远端跟踪分支上的个数；大于 0 时按仅 ahead 展示（如「同步更改 4↑」），为 0 则仍是「暂无未提交变更」。点击后按需先确认：仅 behind 执行 pull，仅 ahead 执行 push（安全推送；无 upstream 时为 `push -u origin HEAD`），双向先 pull 后 push；拉取冲突（`pullAbortedDueToConflict`）或推送分叉（`pushRequiresManualSync`）时刷新计数并弹出双键确认框（取消 / 确认），确认后自动按全局最近使用的 Agent 与模型（无记录或不可用时回退首个可见已启用 Agent 及其默认模型）在项目主目录创建独立 Session、按原操作意图发送提示词（双向同步/推送分叉带自动 Push；纯拉取不自动 Push）并立即跳转至该 Session 页面；其余非冲突失败即停。确认可「不再显示」并记入本机 localStorage 全局偏好。计数基于本地 remote-tracking，计数时不隐式 fetch；4s/8s 本地刷新路径仍不隐式 `git fetch`，remote-tracking 由主 checkout 可见时的激活首拍 + 60s 后台 fetch（及签出弹窗刷新 / pull / 安全 push）更新。linked worktree 不提供此入口。已有 upstream 的分支不改用「不在任何远端上」这套计数。有未提交文件时不显示此入口。
_Avoid_: 无 upstream 时相对 origin/HEAD 算 behind、把未 push 提交数写进未提交变更标题、强制每次本地刷新都 fetch、worktree 同步按钮、与未提交文件列表并存的同步入口

**工作区远端操作进度**：
变更 Activity 项目主 checkout 在存在 upstream 时执行「安全推送」「双向同步」或「单向拉取」的多步真实进度展示（复用不可关闭的 `StepProgressDialog`（`src/components/ui/step-progress-dialog.tsx`））。安全推送按真实分支关系推进「拉取远端状态 →（仅 behind 可快进时含：快进合并上游）→ 推送提交到远端」；单向拉取推进「拉取远端更新 → 整合本地提交」；双向同步合并为连续三步「拉取远端更新 → 整合本地提交 → 推送提交到远端」。无 upstream 的推送与拉取仅涉及单条 git 命令，维持单行 `LoadingDialog`（`src/components/ui/loading-dialog.tsx`）。遇冲突、分叉或其它失败时立即收起进度弹窗，交给既有冲突确认或报错弹窗处理。
_Avoid_: 无 upstream 强拆多步、双向同步将内部重复 fetch 拆成四步、远端执行期开放手动关闭、失败后滞留进度遮罩


**创建分支**：
变更 Activity 在项目主 checkout「更多」菜单中、合并分支之前提供的、基于当前 HEAD 新建并签出本地分支的入口；对话框宽 400px，仅分支名输入（默认空、无前端校验）。未提交改动随签出带走；不自动设置 upstream、不自动推送。
_Avoid_: 远程创建、worktree 内建分支、force 切换

**合并分支**：
变更 Activity 在项目主 checkout「更多」菜单「创建分支」之后提供的入口；将选中的本地或远程分支合入当前分支。弹窗形态对齐签出（本地/远程两段列表），列出全部本地与远程分支且不含当前分支（可合并其他 worktree / Issue 工作分支）。点远程分支时直接合并该远程跟踪引用，不创建本地分支。可快进则快进，否则创建 merge commit。工作区有未提交改动时拒绝合并；冲突或 Git 拒绝时中止合并、工作区保持干净（不把冲突文件留在未提交变更）：合并冲突（`mergeAbortedDueToConflict`）时刷新计数并弹出双键确认框（取消 / 确认），确认后自动按全局最近使用的 Agent 与模型（无记录或不可用时回退首个可见已启用 Agent 及其默认模型）在项目主目录创建独立 Session、发送将所选分支合入当前分支且不自动 Push 的提示词并立即跳转至该 Session 页面；其余 Git 拒绝原样报错。
_Avoid_: 留下合并中状态、把当前分支合入所选分支、自动 rebase、强制 --no-ff、仅快进、先签出再合并、为远程合并创建本地跟踪分支、冲突文件进入未提交列表、脏工作区强行合并、按签出规则隐藏占用中分支

**分支签出**：
变更 Activity 在项目主 checkout 的「更多」菜单中提供的分支切换入口。居中 500px 可滚动弹窗列出本地分支与远程分支（按最后提交时间倒序）；列表超出弹窗高度时在弹窗内纵向滚动。本地列表隐藏未关闭完成的 Issue / Session 关联的 RedWhisk 托管 worktree 工作分支。本地用分支图标、远程用云朵图标；每段首条右上标注「本地分支」/「远程分支」。点击本地分支直接 checkout；点击远程分支时若已有同名本地分支则签出本地，否则创建跟踪分支。当前分支可展示，再次点击为 no-op 并关闭。有未提交改动时确认「当前有未提交代码，确定要切换分支吗？」后仍走普通 checkout，Git 拒绝则报错不丢弃改动。不检查 running turn。
_Avoid_: 新建分支/分离 HEAD 入口、打开时隐式 fetch、强制丢弃改动、linked worktree 上的签出菜单、展示其他 worktree 已占用分支、展示未关闭完成的 Issue / Session 关联的 RedWhisk 托管 worktree 工作分支

**提交上下文菜单**：
在已提交变更时间轴中，对某一提交消息行右键打开的菜单；选项包括打开变更详情、打开变更摘要、在 GitHub 上打开（仅 github.com 远程可解析时显示）、复制提交 ID、复制提交消息。菜单入口与渲染挂在共享时间轴上，变更 Activity 与 Agent 会话变更面板行为一致。
_Avoid_: 左键菜单、仅单侧入口、提交文件行菜单

**工作区路径上下文菜单**：
全应用层面由 `src/app/app.tsx` 在冒泡阶段安装全局 `contextmenu` 守卫（`src/app/block-default-context-menu.ts`），默认屏蔽 macOS WKWebView 原生右键菜单（消除在文件树空白区、终端画布等处误触原生 Reload），保留可编辑文本输入控件与非空 DOM 文本选区的原生菜单，显式排除 `.xterm` 终端容器。对工作区内某一路径身份（文件或目录）右键打开的菜单：未注入文件操作时，基础项仍是复制文件名、复制相对路径、复制绝对路径（无工作区根时不出现绝对路径项）；macOS 且有工作区根时，复制三项之后还有「在 Finder 中打开」。注入完整文件操作的只有「代码」Activity 文件树，顺序为四组：新建与「在 Finder 中打开」；复制文件名、相对路径、绝对路径；剪切、复制、粘贴；重命名、删除。文件行不出现「新建文件夹」。剪贴板没有路径时「粘贴」不可用。在「代码」Activity 的可写 `FileTreePanel` 中，右键文件树空白区（含空仓库与空态文案文本节点，排除行与行内草稿行）打开面向仓库根目录（`""`）的上下文菜单（`src/shared/workspace/file-tree-blank-context-menu.tsx`）：提供「新建文件」「新建文件夹」，注入 `onTransferEntry` 时追加分隔线与「粘贴」（按 `canPaste` 启用/禁用并绑定当前工作区根）；与行右键菜单通过单一判别联合状态互斥且打开期间无行带 `--menu-target` 样式，会话侧栏只读 `FileTreePanel` 不弹出空白区菜单也不拦截默认事件。变更文件行可另注入「打开文件」，见「打开变更源文件」。顶部文件 Tab 同样复用此菜单（右键不切换激活态且禁止右键选词）：「代码」Activity 顶部文件 Tab 在 macOS 且有工作区根与删除能力时为三组 9 项——关闭、关闭其他（仅 1 个 Tab 时禁用）、关闭右侧（最右侧 Tab 时禁用）、关闭全部；复制文件名、复制相对路径、复制绝对路径（有工作区根时显示）、「在 Finder 中打开」（仅 macOS 且有工作区根时显示）；删除（有工作区根 / 删除能力时显示），其中关闭仅对待关闭集合内的未保存 Tab 触发单文件或批量确认。会话工作区顶栏仅对可关闭文件 Tab 弹出二组 5 项（macOS 且有工作区根）——关闭（仅关闭该文件 Tab）；复制文件名、复制相对路径、复制绝对路径、「在 Finder 中打开」（无删除、无批量关 Tab）；主会话、小队协作、成员 Agent、子智能体、工具与变更 Tab 不弹出文件菜单且禁止右键选词。
_Avoid_: 浏览器默认菜单、提交上下文菜单、搜索匹配行菜单、会话非文件或不可关闭 Tab 弹出文件菜单、会话侧栏空白区菜单、在行内草稿输入框拦截原生编辑菜单、面包屑 / diff 头菜单、非 macOS 的文件管理器入口、在上层目录里选中目录本身、文件行上的新建文件夹、把复制路径文本当作文件粘贴

**打开变更源文件**：
变更 Activity 与 Agent 会话变更面板里，对一条变更文件右键时的菜单项，文案为「打开文件」，放在复制路径各项之上。只对非删除状态出现，未提交与某次提交中的文件行都有；左键仍打开左右 diff。它打开该工作区磁盘上的当前文件（重命名打开新路径），不是这次 diff，也不是该提交当时的内容。Session 留在当前 Session，变更侧栏保持打开，主区切到该文件的文件查看器；变更 Activity 切到代码 Activity，并使用与变更列表相同的工作区根。磁盘上已经没有这个路径时，仍进入对应查看器并显示其既有错误态。
_Avoid_: 左键改开源文件、删除状态仍显示、打开提交当时的版本、变更 Activity 右栏内嵌源码、两处都切到代码 Activity、只覆盖未提交文件、关掉 Session 变更侧栏、在浏览器中打开

**工作区路径重命名**：
在「代码」Activity 文件树中把当前文件或目录改成新名字；输入出现在当前行，不另插草稿行，不弹窗。空白或与原名相同则取消。
_Avoid_: 重命名对话框、react-arborist 内置编辑态、覆盖已存在条目

**工作区路径剪贴板**：
「代码」Activity 文件树里记住的一条待粘贴路径，只在应用运行期内存中，绑定工作区根。剪切或复制路径会写入它；复制文件名或路径文本不会。
_Avoid_: 系统文件剪贴板、会话侧栏剪贴板、跨工作区根粘贴、多选剪贴板

**在浏览器中打开**：
对已打开的 `.html` / `.htm` 用系统默认应用打开工作区磁盘上的当前文件。代码工作区放在路径面包屑行右侧。Session 里放在两处路径行的最右侧：文件查看器在文件成功打开后；单文件变更 diff（未提交或某次提交点开的那一个文件）在种类与路径那一行。已提交历史也打开磁盘现状，而不是该提交里的版本。工作区里这个路径已经不存在时不显示按钮。Markdown、图片、PDF、SVG 不使用此入口。提交全部更改、变更摘要和变更 Activity 不提供。
_Avoid_: 应用内浏览器 Tab、对非 HTML 调用系统浏览器、打开提交当时的版本、磁盘上已删除仍显示按钮

**Session Markdown 渲染预览**：
「代码」Activity 与 Session 里对语言为 markdown 的文件，在路径行最右侧用眼睛切换源码与渲染预览。代码页与 Session 右侧打开的文件默认展示渲染预览（预览该文件当前正文）：在代码页点击进入编辑态、行内新建文件或从内容搜索命中跳转行号时自动切回源码，处于编辑态的 Tab 切走再切回仍保持源码；其余切换文件或关闭 Tab 重开则复位为默认渲染预览。Session 单文件变更 diff 默认展示左右双栏 diff（含两处变更共用的 `src/shared/workspace/diff-viewer.tsx`（`DiffViewer`）对所有文本改动（其中新增与未跟踪文件左空右新）均默认左右双栏展示并禁止窄屏退化为单栏），路径条右侧保留手动切换渲染预览按钮；切至预览时展示变更后全文并替换 diff，再点回到 diff。预览模式与预览滚动位置按所属作用域（代码页按「项目 + 文件」、Session 按「项目 + session + 文件」，单文件变更另含提交标识）在应用运行期内存中保留，切 Activity 或窗口切走再回来导致查看器重挂载后恢复，不跨文件切换、关闭（含变更切换文件 / 提交或切换多文件变更）或应用重启记忆，也不落盘；同一文件路径在 Session 文件 Tab 与变更 Tab 的模式彼此独立。变更种类为删除、或没有变更后正文时不显示；文件仍在但正文被删空时仍显示，预览为空白页。预览态始终只读（代码页以当前缓冲含未保存渲染），对 language 为 mermaid 的 fenced code block 客户端渲染为静态只读 SVG，主题跟随应用 light/dark，非法图源仅在该块显示错误态且不拖垮整页预览。提交全部更改、变更摘要和变更 Activity 不提供。
_Avoid_: 浏览器打开 Markdown、变更前与变更后并排渲染、预览 diff 本身、空文件藏起按钮、代码页或 Session 文件查看器默认源码打开、Session 单文件变更默认直接预览而隐藏 diff、窄屏将双栏 diff 退化为单栏

**工作区路径就地新建**：
在「代码」Activity 的文件树中，目录行可新建文件或新建文件夹；文件行只可新建文件，落在该文件所在目录；文件树空白区右键菜单（含空仓库态）也可新建文件或新建文件夹，落在仓库根目录（`""`）。新建行仍以目标目录首行的「图标 + 输入框」出现；空仓库态启动草稿行时隐藏空态提示并挂载树视口，按 `Escape` 取消后恢复空态提示。
_Avoid_: 新建对话框、按字母序插入、工作区根之外的相对路径、会话侧栏新建、文件行上的新建文件夹

**工作区路径删除**：
在「代码」Activity 的文件树中删除某一个文件或目录；以「确实要删除文件 / 文件夹 X？」确认，确认后永久删除且目录按递归处理，不提供回收站与撤销。
_Avoid_: 移入回收站、可撤销删除、仅允许删除空目录、删除代码根

**提交全部更改视图**：
针对某一提交、在主体区从上到下叠放该提交全部文件 diff 的只读视图（提交上下文菜单「打开变更详情」进入）；每个变更文件是可折叠面板且默认展开，滚动时当前文件面板头吸顶替换；面板头为状态图标 + 较大字号文件名 + 浅灰完整相对路径（含文件名）。变更 Activity 中替换主体；会话中作为可关闭工作区 tab（标签为短 hash + 提交主题行）。与单文件 diff 互斥。
_Avoid_: 页头摘要条、多文件同时多层 sticky、与单文件 diff 并存的多个变更 tab

**提交变更摘要视图**：
针对某一提交、在主体区从上到下叠放该提交全部文件变更摘要的只读视图（提交上下文菜单「打开变更摘要」进入）；文件面板与提交全部更改视图同构，但面板体不做整文件对比，而是按 hunk 折叠面板逐个呈现：hunk 头部显示行号范围（主标签取新文件范围，该 hunk 含删除行时附原文件范围，纯删除 hunk 以原文件范围为主标签），下方为统一视图的变更行（旧 / 新行号、`-` / `+` 标记、等宽纯文本着色），每个 hunk 前后保留 3 行上下文，相邻改动合并为同一 hunk。hunk 由前端从该文件既有原 / 新全文计算，不新增后端取数。新增 / 删除文件整体作为单一 hunk；二进制与过大文件沿用不可预览态。变更 Activity 中替换主体；会话中与提交全部更改视图共用同一可关闭工作区 tab 槽位（标签含「变更摘要」）。与单文件 diff 互斥。
_Avoid_: 整文件并排对比、语法高亮 diff、后端 hunk 接口、跨文件跳转锚点、hunk 折叠态持久化

**Session 输入草稿**：
用户在 Agent Session 输入框中输入但尚未发送的文本；按所属 Session 隔离保留，跨工作台页面切换不丢失，发送成功或所属 Session 被删除后清除，关闭应用后不保留。
_Avoid_: 输入缓存、消息草稿、composer 缓存

**Agent 输入指令与 Skill 补全**：
在 `AgentComposer`（已有 JSON 会话）与 `SingleWindowDraftView`（单窗口新建草稿，含 Draft TUI）原生 `<Textarea>` 上方悬浮展示的两套**严格分离**的补全菜单与发送期显式投递协议（已运行的 TUI xterm 会话不接入）：
- **触发严格分离**：`$` 仅限文本起点或空白前导的 ASCII `$`（排除 `¥`/`€`、`foo$bar`、金额 `$50`/`$10k` 与含 `/`/`\` 的路径 `$HOME/bin`），仅展示当前 `agentType` 项目 + 全局去重后 `userInvocable == true` 的 Skill，带「项目 / 项目覆盖 / 全局」角标、单行截断溢出 Tooltip，以及顶部标题栏最右侧保持 `<Textarea>` 焦点的 `RefreshCw` 手动刷新按钮；`/` 仅限消息首字符（允许前导水平空白、不可跨行且不含第二个 `/` 或 `\`），仅展示当前 Agent 原生命令（来自 `list_agent_slash_commands` 与 `available_commands_updated` 流式事件，精准区分 `unsupported` / `pending_connection` / `ready` 无命令 / 无匹配四类空态），绝不混入 RedWhisk 客户端命令或 Skill。
- **IME 与键盘仲裁**：IME 合成期（`isComposingRef` 及 `isImeKeyboardEvent` 覆核 `isComposing`、`keyCode === 229`、`Process`、`Unidentified`）绝不抢占按键；非合成打开态下 `ArrowUp`/`ArrowDown` 循环高亮、`Enter`/`Tab` 插入 `$name ` 或 `/name `（吞并右侧紧邻单空格并恢复焦点光标）、`Escape` 仅按当前 `rangeStart` 驳回菜单直至光标离开该触发词。
- **发送期显式识别与气泡原文不变量**：`send_agent_message` / `steer_agent_turn` 通过 `resolve_message_dispatch_context` 与 `skill_prompt.rs` 解析合法可调用 `$skill`（未命中原样保留为普通文本），并按 Provider 协议投递（Codex 附加 `{"type":"skill","name","path"}` 与 `/compact` / `/review` RPC；Claude 末位 `$skill` 拆为末尾 `/<skill>` 块并在多块/附件/禁用模型自动调用时切 `--input-format stream-json`；ACP 与 OpenCode 在 wire 文本末尾追加隐藏英文 `SKILL.md` 指引且 OpenCode 禁 `--command`；Draft TUI 首条 `initialPrompt` 原样透传）。发往前端的 `AgentTimelineItem::UserMessage.text` 与独立 Session 首条自动标题（`maybe_update_standalone_title_from_first_prompt`）始终保持用户原文。
_Avoid_: 在 `/` 菜单混入 Skill 或 RedWhisk 客户端命令、在 `$` 菜单跨 Agent 展示或曝光 `user_invocable = false` 技能、把金额/路径/非 ASCII 货币符判成触发词、IME 合成期抢占回车或方向键、把发送期附加的 `SKILL.md` 指引或改写内容写入用户气泡/自动标题、在 OpenCode 启用 `--command`、在已运行 TUI xterm 会话接入浮层或改写 Draft TUI 的 `initialPrompt`

**Turn**：
Agent Session 中一次用户消息触发的回复轮次；停止与运行态只认当前用户轮次，不认子智能体在同一条流上插入的子轮次。会话日志里以 `turn_started` 作为一次 Turn 的起点，含尚未结束的当前 Turn。
_Avoid_: 把子智能体的子轮次当成可停止的当前 Turn、把 jsonl 的一行或一次工具快照当成一个 Turn

**会话日志行**：
结构化 session log 里的一行事件信封。同一条助手正文或工具输出的完整快照会逐帧各占一行。
_Avoid_: Turn、时间轴项

**时间轴项**：
结构化消息流上的一条展示单元：用户消息、助手消息、推理、错误，或一次工具调用。同一次工具调用的多次快照合并为一条。其中 `user_message` 支持可选结构化 `attachments`（无附件时省略键、旧 JSONL 缺字段兼容为空列表），允许「空文本 + 非空附件」保留渲染并按文本与附件签名认领去重；图片附件展示缩略图（可点开 `MessageImageLightbox` 灯箱查看），非图片附件以类型图标芯片展示并经 `openPath` 调用系统默认应用打开。
_Avoid_: 会话日志行、Turn、丢弃空文本但带附件的 `user_message`、强行反推旧 JSONL 磁盘附件映射

**可折叠时间轴项**：
默认收起的时间轴项，即工具调用与文件修改。展开前不需要把全文留在内存里；超出热区或位于历史分页窗口内时收成占位，展开时按字节偏移经 `read_timeline_item_at_offset` 回读。
_Avoid_: 常驻正文、助手消息、推理

**常驻正文**：
用户消息、助手消息与错误。同一次打开期间在当前滑动窗口内留在消息流上供阅读，不再无上限常驻全量历史；推理正文受分级裁剪策略约束（归档全部省略，运行态 `< 10 MiB` 全留、`>= 10 MiB` 仅保留活跃推理与最新最多 5 条且累计 `<= 1 MiB` 的已完成推理）。
_Avoid_: 可折叠时间轴项、工具输出快照、无上限常驻全量推理或历史正文

**快照替换**：
同一条助手消息、同一段推理的下一次完整正文，或同一次工具调用的下一次完整输出，用新内容替换旧内容。主智能体与子智能体都一样。发出新的一份时，上一份就不再被持有；后端和前端对这一条都只留最新一份。
_Avoid_: 新旧快照同时留在内存里、直到条目结束才丢掉旧正文、后端继续留着上一份、推理的每一帧都留下

**打开回放**：
应用进程内第一次进入某一 json Agent Session 时，经 `read_agent_timeline` 按 `viewScope`（`all` / `main` / `subagent`）从会话日志末尾倒序取出一页滑动窗口（默认受内部 `TIMELINE_PAGE_MAX_ITEMS = 300` 条条目与内部 `TIMELINE_PAGE_MAX_BYTES = 8 MiB` 估算字节约束，已取消工具调用独立条数上限；主会话工作区传 `main`，子代理调用不计入主配额并汇聚为轻量 `subagentSummaries`，子代理 Tab 独立传 `subagent` + `subagentId` 按需拉取）。扫描期在去重合并完成后再判条目上限，并折叠连续 `Todo` 帧（全策略）及 `KeepAll`（`< 10 MiB`）下连续同 `subagent_id` 的 `Reasoning` 帧计为 1 条；`Open` / 前向 `After` / 旧单流 gzip 非 `Before` 路径均维持最新 40 次已完成工具调用热区（内部 `TIMELINE_HOT_TOOL_CALL_LIMIT = 40`），超出热区的已完成冷工具提前剥离正文并防止更早偏移的旧 `Running` 帧回灌正文，`Running` 工具不占已完成热区配额且保留正文。归档日志与运行态会话均走同一套双向窗口，归档不再从头全量读入；归档日志跳过全部 `reasoning`（仅命中当前 `viewScope` 的 `reasoning` 行被丢弃时才置 `reasoningOmitted = true`，跨作用域不误置），运行态 `< 10 MiB` 全留、`>= 10 MiB` 仅保留尾部最多 5 条且累计 `<= 1 MiB`。窗口前后仍有当前 `viewScope` 可渲染条目时分别返回 `hasEarlier` / `windowStartOffset` 与 `hasLater` / `windowEndOffset`（旧单流 `.gz` 扫描未触发裁剪且 `window_start > 0` 时先校验前缀 `[0, window_start)` 可渲染行），供消息流顶部/底部按 `beforeLogOffset` / `afterLogOffset` 双向分页加载（及 `jumpToLatest` 回跳末尾）。前端双向翻页严格方向隔离：`PREPEND_HISTORY` 仅维护头部边界、不覆写 `hasLaterHistory`，`APPEND_HISTORY` 仅维护尾部边界、不覆写 `hasEarlierHistory` 或 `earliestLogOffset`，`HYDRATE` 与窗口裁剪仅在对应边界偏移非空时才置位边界标志。归档或非 `running` 会话仅在缺少 `model`/`effort` 时探测头部 64 KiB 与尾部最多 4 MiB，消除全前缀扫描；分块多成员 `.jsonl.gz` 经尾部 `RWIDX001` 索引按块随机寻址，旧单流 `.gz` 单遍读（队列溢出 `64 MiB` 时回落第二遍）。同一次运行里离开再回来，优先沿用受预算约束的内存缓存（按 `projectId:sessionId:viewScope:subagentId` 复合键隔离）。交付评论要的助手正文仍从最近 50 个 Turn 里取对应 Turn 的正文。
_Avoid_: 按 session Turn 或 `turn_started` 给打开回放开窗、恢复工具调用独立计数上限截断单页、在去重合并前按条目数早退、让冷已完成工具的旧 `Running` 帧回灌正文、把单页 `hasLater`/`hasEarlier` 跨方向覆盖整窗边界、让 `viewScope` 外的 `reasoning` 触发 `reasoningOmitted`、把子智能体工具调用计入主消息流配额、对归档日志取消窗口上限从头全量读入、为缺省元数据冷扫整份归档前缀、在主消息流预拉取全部子智能体详情

**折叠项热区**：
同一次打开期间保留工具正文的双向范围约束：最近 50 个 Turn（`FOLD_HOT_TURN_LIMIT = 50`）**且**单个 Turn 内最近 40 次已完成工具调用（`FOLD_HOT_TOOL_CALL_LIMIT = 40`，与后端回放热区内部 `TIMELINE_HOT_TOOL_CALL_LIMIT = 40` 对齐）。超出任一范围的可折叠时间轴项收成折叠项占位（用户正在展开的那一条除外）。同时整个前端消息流窗口受硬内存预算约束：`MAX_SESSION_WINDOW_ENTRIES = 300` 条、`MAX_SESSION_WINDOW_BYTES = 16 MiB`（`trim_tail` / `trim_head` 均保底至少 1 条，且仅在 `boundaryOffset != null` 时才将对应方向 `hasLaterHistory` / `hasEarlierHistory` 置为 `true`），跨视图 LRU 缓存最多保留 `MAX_CACHED_SESSIONS = 8` 个条目且总计 `MAX_TOTAL_CACHE_BYTES = 32 MiB`。
_Avoid_: 无上限把整份会话日志留在内存、仅按 Turn 数忽略单 Turn 数百次工具调用导致的内存膨胀、把热区外工具输出全文留在内存、在 `boundaryOffset == null` 时仍将边界标志置为 `true` 产生僵尸翻页按钮

**展开中的折叠项**：
用户正在展开的可折叠时间轴项。即使已经超出折叠项热区，正文仍留在内存里，直到用户收起，再收成折叠项占位。
_Avoid_: 超出热区立刻收起、替用户重新展开并再读一次

**折叠项占位**：
超出折叠项热区后仍留在消息流原处的可折叠时间轴项：只保留名称和状态，正文不在内存里。展开时再按这一条从会话日志读回。
_Avoid_: 整张卡片从消息流消失、热区外仍留着工具输出全文

**折叠项回读位置**：
某一可折叠时间轴项最新一次快照在会话日志里的字节位置，随这条时间轴项带到前端。读入或写入该快照时记下，同一条后续快照用新位置替换旧位置。展开折叠项占位时把这个位置交给后端，直接跳过去，只读这一行。
_Avoid_: 从文件末尾逐行查找、另建索引文件、位置只留在后端按 callId 查、记下中间某一帧的位置

**子智能体**：
同一条 json Agent Session 里，由主智能体拉起、在这条消息流里单独产出输出的协作方。Codex json、Grok json 与 Antigravity json（`agy acp`）都算。不是另一条 Agent Session，也不是用户发起的 Turn。
_Avoid_: 协作子代理、子 Session、子 Turn、只适用于 Codex

**主智能体**：
同一条 Agent Session 里拉起子智能体的那一方。
_Avoid_: 父 Turn、主线程

**输出来源**：
一条结构化输出所属的说话方，要么是主智能体，要么是某一个子智能体。
_Avoid_: 筛选档、当前视图

**执行时长**：
Agent Session 详情展示的会话实际处理耗时；json 会话按「App 醒着且当前 Turn 在运行」的时间累加，不含系统睡眠、关机与 Turn 之间的用户等待；Codex 的 tui 会话取本机 provider session log 已完成 turn 的处理耗时之和，并加上进行中 turn 自开始到当前的墙钟；turn 之间的等待不计入。累计值缺失或为 0（如其它 Agent 的 tui）时回退开始到结束/当前的墙钟差。
_Avoid_: 开始到现在的墙钟跨度、把睡眠与关机算进 json 会话、把用户等待算成处理时间

**活跃时长**：
会话在 App 进程实际运行、且系统未处于睡眠/关机期间流逝的时间；即便是名义上仍在运行的 Turn，系统挂起的那一段也不算活跃。
_Avoid_: 墙钟时长、事件间隔、用户在线时长

**Turn 插入**：
Codex（`turn/steer`）、Antigravity（并发 `session/prompt`）与 Grok（`_x.ai/interject`）的 json 会话里，用户在当前 Turn 仍运行时从 Session 输入框提交的消息。不中断当前 Turn，也不新开一轮，作为同一 Turn 上的又一条用户消息进入当前轮次。上一条尚未返回时仍可继续发送，每条各自插入，按发送顺序进入当前 Turn。完成提示与注入 prompt 不走这条路径。当前没有可插入的 Turn 时，改为新开一轮。
_Avoid_: 排队追问、follow_up、另开一轮、中断当前 Turn、把完成提示或注入 prompt 插进当前 Turn、上一条未返回时禁用发送

**排队追问**：
json composer 在当前 Turn 仍运行、且该 Agent 不能把消息插入当前 Turn 时（当前为 Claude、OpenCode 与 DeepSeek），用户提交的下一条消息；不中断当前 Turn，同一 Session 只保留一条（含已保存附件，支持纯附件排队与发送，排队追问条带附件时展示附件计数图标摘要与完整文件名 `title`）。只要当前 Turn 不在运行就作为 follow_up 发出——Turn 正常结束、失败或用户停止（取消）后都发出，停止当前 Turn 不丢排队；只有显式取消排队（chip 关闭按钮）才丢弃。支持插入的 Agent（Codex / Antigravity / Grok）协议不支持或插入被拒绝时，也退回这里。
_Avoid_: 运行中直接新开 Turn、为发送而中断当前 Turn、多条待发队列、停止当前 Turn 时丢弃排队、对 Codex / Antigravity / Grok 运行中默认跳过 Turn 插入、在排队追问条丢弃附件摘要或拦截纯附件排队

**工作区内容搜索**：
在「代码」Activity 当前选中代码根内，按查询文本与匹配选项查找文件内容匹配的能力；结果按文件分组展示匹配行预览，作用于当前根而非全项目所有根。
_Avoid_: 全局搜索 Modal、Agent 工具搜索、项目名过滤、文件名模糊查找

**代码搜索侧栏**：
「代码」Activity 左侧栏在文件树与内容搜索面板之间的互斥展示模式；由分支栏右侧搜索按钮切换，搜索面板承载查询条件与结果列表。
_Avoid_: 搜索 Modal、独立搜索 Activity、覆盖主编辑区的搜索页

**文件后缀统计**：
某一代码根下按扩展名聚合的文件数量快照，用于搜索包含/排除下拉的常见后缀推荐；与代码根绑定、存于应用运行期内存，随文件树 signature 变化重算。
_Avoid_: 持久化后缀索引、全盘 watcher、gitignore 派生后缀表

**DeepSeek Harness**：
DeepSeek 提供的本机智能体运行时，在 RedWhisk 中作为一种 Agent 类型。它的结构化会话只呈现已经提交的助手正文、思考、工具结果和权限请求，不包含生成过程中的逐字增量，也没有 mode 或 plan。
_Avoid_: DeepSeek SDK、DeepSeek 模型接口、Codex App Server

**Agent Profile 页面可见性**：
Agent Profile 的工作室列表、新建类型与任务运行选择是否向用户开放。DeepSeek Harness 的底层 provider、AgentType、存量 Profile/Session 与续接能力保留，但当前暂时隐藏其 Profile 管理入口并停止 `dsh` 自动播种（`discover_local_agent_clis` 与 `get_agent_profile_delete_impact` 亦排除 `DeepSeek`）；恢复时只调整集中式页面可见性判定（`src/shared/agents/agent-profile-visibility.ts`）。
_Avoid_: 删除 DeepSeek 类型、关闭 DeepSeek provider、迁移存量数据

**Antigravity**：
Google Antigravity 提供的本机智能体 CLI（命令 `agy`），在 RedWhisk 中作为 `antigravity` Agent 类型接入。支持 `json`（`agy acp`，ACP JSON-RPC 2.0 长驻进程，对标 Codex 完整档交互能力）与 `tui`（交互式 `agy` CLI，`-i` 投递首条 prompt、`-r` 续接）两种展示形式，默认 `json` 并支持双向切换与共享会话续接。
_Avoid_: Python SDK、google-antigravity SDK、仅 stream-json 接入

**内置智能体自动播种**：
应用启动时异步检测本机是否安装 codex/claude/opencode/grok/agy（Antigravity）命令，对已安装且库中该 agentType 无任何记录（含软删）的，自动插入一条默认开启的全局 Agent profile；软删后因记录留存不再重复播种。DeepSeek 的配置入口当前暂隐，因此不探测 `dsh`、不自动播种，已有 Profile 不删除也不改写。检测仅启动时执行，不提供手动刷新。
_Avoid_: 强制每次出现的播种、盲插未安装项、手动检测按钮

**Agent 展示形式**（displayMode）：
某 Agent profile 声明的输出呈现方式，取值 json 或 tui。判定以 RedWhisk 是否已接入该 agentType 的 JSON 解析器为准——codex/claude/opencode/grok/antigravity 均支持结构化（json）与交互式（tui）双展示形式，默认 json 且可在 json/tui 间切换。DeepSeek Harness 也已接入结构化解析，但只有 json，不能切到 tui。启动会话时按该值分流：json 走结构化 provider（消息流 + composer），tui 走交互式 PTY（xterm 主区）。OpenCode 的 json 使用 `opencode run --format json`（每轮子进程 + `-s`/`--continue` 续会话）；TUI 使用交互式 `opencode` CLI。Grok 的 json 走 `grok agent stdio`（ACP，长驻），与 Grok Build TUI 共用 `~/.grok/sessions` 会话存储；TUI 使用交互式 `grok` CLI（`dangerous` 或 `full-access` 时追加 `--always-approve`）。DeepSeek Harness 的 json 走本机 `dsh --profile acp`（ACP，长驻），只呈现已提交的助手正文、思考与工具结果。Antigravity 的 json 走本机 `agy acp`（ACP，长驻），TUI 使用交互式 `agy` CLI（`dangerous` 或 `full-access` 追加 `--dangerously-skip-permissions`，`accept-edits`/`auto`/`plan` 追加 `--mode <mode>`）。
_Avoid_: 纯 UI 别名、按 CLI 能力判定、不终止进程的热切换、DeepSeek SDK 会话

**Agent Session**：
在项目中运行 Agent 的执行会话；新建分两类入口：从某一 Issue 启动并绑定该 Issue（自 `0074_multi_session_and_worktree_refcount` 起支持按 `session_kind`：`single_execution` / `workflow_node` / `subagent` 与可选 `parent_session_id` / `workflow_run_node_id` 将多条并发或历史 Session 关联到同一 Issue，同时保持默认单执行调用 1:1 排重与基于非 `subagent` 优先、状态 `running > stopped > crashed > closed`、`started_at DESC`、`id DESC` 的主会话确定性排序向后兼容；经 `list_issue_agent_sessions` 可查询单 Issue 多会话列表与 `sharedWorktree` 引用元数据），或从 Sessions 栏 `+` 创建无关联 Issue 的独立 Agent Session（`session_kind = 'standalone'`）。
_Avoid_: 用单会话唯一索引阻断多节点/子代理扩展、单删兄弟会话时误删共享 Worktree 或波及同 Issue 其他会话、仅限单一入口创建

**独立 Agent Session**：
不关联任何 Issue（`issue_id IS NULL`）的一等 Agent Session，从 Sessions 列表右上角 `+` 或单窗口草稿页创建。支持选择启用 Agent Profile、启动期模型、工作目录（`current_branch` 或 RedWhisk 托管 `session-{number}-{repo_slug}` Worktree）与基分支；按 `displayMode` 分流启动：`tui` 默认空启动或由草稿页携带首条 `initialPrompt` 与/或 `initialAttachments`（后端落盘至 `agent-attachments/{session_id}/` 并按 `[Attachment] {displayName}: {path}` 拼入首条指令，纯附件无正文时无前导换行拼入且标题保持 `'placeholder'`，有正文时自动标题摘要仍仅基于用户原始正文）；`json` 注册空对话结构化句柄（`status = 'running'`、`is_turn_running = 0`），草稿页创建后按需落盘附件并发送首条消息（任一失败回滚会话与托管 Worktree）。支持列表点击标题内联改名并锁定、右侧 `Session | 变更 | 文件` 抽屉（无 Issue 信息卡）、展示形式切换、续接与删除时默认清理托管 Worktree。在 Session 顶栏操作形态上，关联 Issue 会话按状态呈现 `[移至待验收 / 待验收 | ▾]`、`[标记完成 / 完成 | ▾]` 或已完成态 `⋯`（下拉末尾提供红色「删除」以同步删除 Issue、关联 Session 与托管 Worktree）；进行中独立 Session 则在 `SessionTopbarActions` 呈现 `[完成 | ▾]` 分体按钮（菜单含「完成」「修改会话名称」、按能力显示的「切换到 TUI / 切换到消息」及红色「删除」独立会话）。点击「完成」走 `complete_standalone_agent_session` 完成流：无 Worktree（`current_branch`）时不弹窗直接关停运行时并归档关闭；有 Worktree（`worktree`）时先弹窗（`StandaloneWorktreeCompleteDialog`）提示工作分支与 base 分支，确认后仅走合并到 base 分支链路（不提供创建 PR/MR），经 dirty 三选（自动提交由 `detect_standalone_agent_commit_completion` 轮询并确认继续）→ 按 `target_branch ?? origin_branch` 合并清理 Worktree（外部或漂移 worktree 需 `confirm_worktree_cleanup` 二次确认）→ 归档关闭，合并冲突或目标分支 dirty 时复用 `AgentMergePromptDialog` 注入自动合并提示。完成后 `status = 'closed'` 且 `log_path` 写入 `session-logs/archive/`（`is_completed_standalone_session` / `isCompletedStandaloneSession`），主区变为只读归档回看（按 `displayMode` 分流：`json` 复用只读 `AgentSessionView` 呈现完整结构化消息流并隐藏输入框与权限审批卡，`tui` 展示 `AgentTuiArchiveMarkdownView`，同时禁止 TUI 自动续接与展示形式切换），右侧栏「会话信息」支持「打开原始会话」，右上角收敛为 `⋯`（含「修改会话名称」与红色「删除」）；与之相对，重启、异常或 `/exit` 退出且保留 `session-logs/runtime/` 运行日志的 `stopped` / `crashed` / 未归档 `closed` 态仍可续接、切模式并触发完成流。
_Avoid_: 必须绑假 Issue、启动即发空白占位 prompt、沿用 Issue 基本信息卡片、删除时无条件强删外部目录、把独立 Worktree 完成做成创建 PR/MR、把未归档的 stopped/crashed/closed 误判为已完成归档、完成归档后继续自动续接

**历史独立 Session**：
迁移 `0069_standalone_session_title_source` 落地前已存在的 `issue_id IS NULL` 存量 Agent Session；迁移将其 `title_source` 默认置为 `'user'` 以锁定既有标题不被自动覆写，其余列表、续接、展示形式切换、消息收发、改标题与删除路径与新建独立 Agent Session 一致。
_Avoid_: 单独的只读兼容开关、自动覆盖历史标题

**Session 标题来源**（`title_source`）：
`agent_sessions.title_source` 记录会话标题的当前来源与自动更新优先级，取值为 `'placeholder'`（新建未命名独立 Session 的初始占位「新会话」）、`'prompt'`（JSON 空对话发送首条非空消息由 `summarize_first_prompt_title` 摘取首行 ≤ 40 字符加 `…` 落库）、`'auto'`（PTY 读线程经 `OscTitleScanner` + `PtyTitleWriter` 800ms 防抖或 JSON 协议事件 `AgentStreamEvent::SessionTitleUpdated` 经 `sanitize_auto_session_title` 清洗后写入）或 `'user'`（新建指定标题或用户通过 `update_agent_session_title` 改名后锁定，后续 `'prompt'` / `'auto'` 不再覆盖）。关联 Issue 的 Session 由 Issue 标题承载，不参与独立标题自动写回。
_Avoid_: 用前端缓存覆盖 DB 标题、用户手动改名后仍被 OSC/协议标题冲掉

**Session 展示形式快照**：
Agent Session 上持久化的 displayMode。启动时从所属 Agent profile 拷贝；之后只在用户显式做展示形式切换时被替换。UI 路由、恢复与重启认这份快照，不回读 profile 当前值。
_Avoid_: 实时跟随 profile、内存-only 运行时标记

**展示形式切换**：
用户在同一 Agent Session 上把 json 与 tui 对调；切换入口合并在 Session 顶栏状态/完成分体按钮右侧下拉菜单中（「切换到 TUI / 切换到消息」）。仅在关联 Issue 未完成，或该会话为未完成归档的独立 Agent Session（`issue_id IS NULL` 且非 `is_completed_standalone_session`），且该 Agent 类型支持双向切换（`getDisplayModeDefaults(agentType).canSwitch`，排除 DeepSeek Harness）时可用，进程已停（`stopped`、`crashed` 与未归档 `closed`）也行；已完成态（含已完成 Issue 与已完成归档独立 Session）及不支持双向切换的 Agent 均隐藏该菜单项并在后端拒绝切换（完整拒绝 reason 映射见 `docs/architecture-design/tauri-contract.md`）。进程仍在跑时先确认，再终止进程，并用同一 Provider 会话标识按新展示形式拉起。切换后用户需自行输入「继续」一类指令恢复执行。切到 json 时，从该 Agent 本机会话记录回填切换前已完成的轮次到消息流（独立 Session 写入 `build_standalone_runtime_structured_log_path` 对应结构化日志）。
_Avoid_: 双进程并行、不终止进程的热切换、改 profile 默认值来代替本次切换、切到 json 后消息流从空白开始、进程已停就隐藏切换、拒绝所有独立 Session 切换、在标签栏单独保留 ⇄ 切换按钮、对已完成归档独立 Session 开放切换

**Issue Session 归档**：
Issue 完成（含独立 Session 完成）时将关联 Agent Session 的 runtime 会话日志固化到 archive 路径后的只读产物（不再向 `session-logs/replay/` 复制原始运行日志）；路径与形态由 Session 展示形式快照决定（`build_issue_archive_path` / `build_standalone_archive_path` 按 `display_mode` 分流）——`json`（`display_mode != "tui"`）采用「完成路径同步暂存 + 后台异步去推理分块压缩」双阶段管线：完成事务内先由 `stage_json_session_archive_sync` 从 runtime 日志尾部 64 KiB 提取 `latest_output`，再原子 `fs::rename` 至 `session-logs/archive/*.jsonl`（跨设备 `EXDEV` 安全回落拷贝，源缺失时写空文件，记录 `IssueSessionArchive::staged_from_runtime_path`），并由 `ArchiveRollbackGuard` RAII 守卫覆盖提交前全部 `?` 早退路径的自动回滚；事务提交后经 `enqueue_async_json_archive_compression` 投递后台线程读取暂存明文、通过 `should_retain_archive_event` 永久剔除 `UsageUpdated`、`Timeline(Reasoning)`、`PermissionRequested`、`PermissionResolved`、`TimelineDelta`、`ModeChanged`、`SessionTitleUpdated` 与 `AvailableCommandsUpdated`、合并连续同键 `AssistantMessage` / `Todo` 快照、对 `ToolCall` 做 64 KiB 头尾截尾、跳过超过 `32 MiB`（`SESSION_LOG_LINE_MAX_BYTES`）的异常长行、在归档末尾收口孤儿 `Running` 子代理，以分块多成员 `.jsonl.gz`（含 `RWIDX001` 尾标块索引）原子落盘后 CAS 更新 DB 路径（`update_archive_log_path_if_matches`：`Ok(true)` 删源明文，`Ok(false)` 或 `Err` 删 `.gz` 保源）。后台压缩与 GC 经 `ActiveAsyncArchiveRegistry` 严格互斥。归档读取与重放走与运行态相同的双向滑动窗口（不再取消配额从头全量读入），保留每条 `log_offset` 供 `read_timeline_item_at_offset` 懒展开、跳过坏 JSON 与非 UTF-8 坏行、仅在内存态收口孤儿 `Running` 子代理而不改写只读归档，同时兼容历史 3 类纯文本 JSON 归档（`user_message` / `assistant_message` / `error`）、未压缩明文 `.jsonl` 与旧单流 `.jsonl.gz`。`tui`（`display_mode == "tui"`）维持同步产出 `.log` 纯文本，只保留各用户输入及其对应结论性正文（过程性工具输出、中间思考、输入框里未写完的残句与 TUI chrome 不入档）；新写入的 `tui` 归档在用户块每一行（含原文空行）前加 `›`，`AgentTuiArchiveMarkdownView` 据此切成交替卡片（用户卡超过五行可展开，结论块保留来源中的标题与段落空行且不折叠；没有逐行 `›` 的既有 `tui` 归档仍整篇按 Markdown 展示）。Codex、Claude Code、OpenCode、Grok、Antigravity 的 TUI 都以该 Agent 自己的本机会话记录为事实源逐轮提取（完成归档前统一经 `prepare_tui_archive_source_with_backfill` 对缺失 `provider_session_id` 的 Grok / OpenCode / Antigravity 会话单次补查落库：Claude Code 在原生 TUI 启动前由 `src-tauri/src/features/agent_session/claude_tui_session_id.rs` 生成 RFC 4122 UUID v4 写库并仅注入瞬态 `spawn_command` 的 `--session-id`——已有 `--session-id` / `--resume` / `-r` / `--continue` / `-c` 时跳过以保持 `command_snapshot` 洁净，归档逐行跳过坏 JSON 并增加 `fs::canonicalize` 目录回退；OpenCode 通过 `src-tauri/src/features/agent_session/opencode_session_id_capture.rs` 只读轮询及单次补查 `opencode.db`（兼容 `XDG_DATA_HOME`）并写回 `provider_session_id`，归档以共享 `session_directories_match` 做去尾斜杠与双边 `fs::canonicalize` 目录匹配；Antigravity 优先读取 `~/.gemini/antigravity-cli/brain/<provider_session_id>/.system_generated/logs/transcript_full.jsonl`，不存在时回退同目录 `transcript.jsonl` 并逐行跳过坏 JSON，缺失 `provider_session_id` 时经 `~/.gemini/antigravity-cli/conversation_summaries.db` 单次补查；Grok 逐行跳过坏 JSON、无 `<user_query>` 时回退普通非 `synthetic` 用户行、且在 `internal_user` 前尚无完成态助手回复时跨过 `internal_user` 提取后续最终结论）；定位或解析不到时回退终端提取，历史错误形态的 TUI 归档不自动迁移。归档回看视图按 `sessionId` 在运行期内存中记录滚动偏移，切离 Activity、切 Session、切工作区 Tab、窗口失焦聚焦与卸载重挂载后恢复；零高度折叠态或加载恢复期间不覆写有效偏移，删除 Session 时同步清理并递增写者代际防复活。
_Avoid_: 在完成事务内同步 gzip 压缩大日志阻塞 UI、把 `Reasoning` / `UsageUpdated` / 临时审批事件写入 JSON 归档、运行中旁路监听终端并重写成 JSONL、运行中 live log、完整审计仓、未截尾的无限工具原始正文、SQLite 中的会话正文、对只读归档原地追加写回、切回归档或切 Tab 后丢失滚动位置、零高度或删除后卸载把有效偏移覆写为顶部

**会话日志容量预算与归档压缩**：
围绕 `~/.redwhisk/session-logs/` 与 SQLite 备份建立的三层磁盘与写盘治理机制：运行态结构化 `.jsonl` 超过 32 MiB 时经 `src-tauri/src/agent/session_log_trim.rs` 原子保留最新约 16 MiB 完整行与头部紧凑状态摘要（`model` / `effort` / 活跃子代理 / 未决审批），并依赖文件 `(dev, ino)` 校验触发前端重水合；新生成的 JSON 归档与 GC 存量压缩统一经 `src-tauri/src/features/agent_session/session_log_chunked_gzip.rs` 的 `ChunkedGzipWriter` 按 `\n` 边界切块（目标 `CHUNK_TARGET_UNCOMPRESSED_BYTES = 256 KiB`、上限 `MAX_INDEX_CHUNKS = 8_000` 块）写入标准 RFC 1952 多成员 `.jsonl.gz`，并在末尾附加零字节负载 `FEXTRA` `RWIDX001` 索引 member（兼容 `flate2::read::MultiGzDecoder` 与 `gunzip -c`；TUI `.log` 保持原格式），读侧与重开归档会话透明兼容明文 `.jsonl`、分块 `.jsonl.gz` 与旧单流 `.jsonl.gz`；后台 GC（`src-tauri/src/features/agent_session/session_log_gc.rs::run_session_log_gc_with`，默认总配额 `DEFAULT_SESSION_LOG_MAX_TOTAL_BYTES` 512 MiB、孤儿宽限期 `DEFAULT_ORPHAN_GRACE_PERIOD` 10 分钟、存量压缩批大小 `DEFAULT_LEGACY_COMPRESS_BATCH` 100、归档后节流 `DEFAULT_GC_THROTTLE_INTERVAL` 10 分钟）在启动期与归档后按序执行存量明文归档大文件优先渐进去推理分块压缩（先落盘 `.jsonl.gz`，再 CAS 更新 DB 成功后删旧 `.jsonl`）、无引用孤儿文件清理（跳过 symlink 与活跃句柄）及配额淘汰（`archive/` 优先于非 `running` 的 `runtime/`，豁免 `running` 会话且保留 DB 记录，读侧缺失安全降级为空历史）；GC 压缩与淘汰均经 `ActiveAsyncArchiveRegistry` 与异步归档线程严格互斥；启动期同时由 `src-tauri/src/db/backup_cleanup.rs::cleanup_stale_sqlite_backups` 按组保留最近 `DEFAULT_MAX_SQLITE_BACKUPS`（5）组 `redwhisk.sqlite3.bak-*` 及其伴生 `-wal`/`-shm` 文件（不触碰主库与 symlink）。
_Avoid_: 删除 `running` 会话运行日志、把 `.gz` 归档当成明文追加写入、触碰主库 `redwhisk.sqlite3` 或 symlink、因归档配额淘汰删除 SQLite 会话行、在异步压缩进行期间让 GC 重复压缩或淘汰同一暂存文件

**Agent TUI 会话视图**：
Agents 工作台右侧在 Session 展示形式快照为 tui 时使用的主区：交互式 xterm 终端 surface，输入直达 PTY，不使用结构化消息流与底部 composer。
_Avoid_: Project Terminal 配置实体、旁路只读 TUI 面板、双轨同显

**完成回看**：
Issue 或独立 Agent Session 完成归档时，前端在列表刷新前先经 `cleanupAndCloseCompletedSessionView` 清理本地终端、工具 Tab、子代理、DOM 保活与该会话全视图（主视图与全部 Subagent Tab）消息流缓存，并仅在当前仍选中该已完成会话时关闭当前视图回到空态，避免在完成瞬间自动触发多余的只读 `read_agent_timeline` 全量回放。用户随后主动打开已完成会话（`isCompletedStandaloneSession` 或关联已完成 Issue）时，主区展示只读归档回看并按 `displayMode` 分流：JSON 模式复用只读 `AgentSessionView` / `AgentMessageStreamView` 经双向滑动窗口按需读取归档（主区 `viewScope = "main"`，归档不保留并跳过全部推理（实际跳过时提示 `reasoningOmittedNotice`），`hasLater` 为真时渲染 `LoadLaterHistoryBar` 并强制禁止「正在思考…」，子代理 Tab 独立挂载 `viewScope = "subagent"` 并支持双向分页；`useAgentMessageStream` 在只读态停订实时事件并在从运行态切换时清除旧 `logOffset` 重水合，兼容历史 3 类纯文本 JSON 归档），隐藏 `AgentComposer` 与审批卡（零冗余横幅），保留 `WorklogGroupCard` 懒展开、`UserMessageBubble` 复制（纯附件无正文时隐藏正文与复制按钮）、用户消息附件展示（图片缩略图灯箱与非图片芯片经 `openPath` 系统打开，关联 Issue 会话同时放行对应 Issue 附件目录）、内联图片与附件 Lightbox 与 `SessionFileLinks.verifyFileLinks` 按需降级；TUI 模式继续展示 `AgentTuiArchiveMarkdownView` 并记忆滚动位置，归档用户消息同样复用该附件展示（图片缩略图灯箱与非图片芯片系统打开）并透传 `SessionFileLinks`。保留 Issue 详情页「查看回看」（`viewReplay`）跳转入口，不再在主区标签栏提供原地切入只读终端的切换按钮；用户如需查看原生 CLI 会话记录或继续交互，通过右侧「会话信息」卡片的「打开原始会话」入口在中间工作区新开可关闭临时终端 Tab。Agent 一轮结束但 Issue 仍在进行中时不生成临时归档，主区继续展示运行态 Session。
_Avoid_: 完成瞬间保留选中态自动触发多余只读 `read_agent_timeline`、强制用 `AgentTuiArchiveMarkdownView` 渲染 JSON 完成态、在完成态只读流订阅实时事件或保留输入框/审批卡、在主区标签栏原地切出只读终端、把查看进程记成运行中的 Session、在 Session 主区把已完成任务重新推入运行中、一轮结束就写临时归档

**打开原始会话**：
针对已完成 Issue 关联的 Agent Session 或已完成归档的独立 Agent Session（`is_completed_standalone_session` / `isCompletedStandaloneSession`），从右侧「会话信息」标题栏按钮触发的交互式原生 CLI 恢复入口（仅完成态展示按钮，未归档独立会话仍拒绝并返回 `originalSessionRequiresCompletedIssue`；可打开时不显示目录回落提示，不可用时禁用并说明原因）。后端经 `open_original_agent_session` 复用可关闭临时项目终端（`PtyCommandMode::InteractiveRun`）拉起对应 CLI resume（原目录存在时直接使用；原 worktree 已删除时仅允许 Codex 追加 `-C '<repo_path>'`、Claude、Antigravity 回落至项目主目录，OpenCode 与 Grok 禁用，DeepSeek 始终禁用），不注入 `REDWHISK_SESSION_ID` 等 TUI hook 环境变量，不改变 Issue/Session 状态与归档/原运行日志。前端在中间 `SessionWorkspaceTabs` 新开 `<Agent名称> · 原始会话` 临时终端 Tab 而不覆盖原「会话」归档 Tab，同 Session 已存在未关闭的原始会话 Tab 时直接聚焦不重开。
_Avoid_: 用只读终端覆盖主区归档、注入 TUI hook 环境变量、对 OpenCode / Grok 在原 worktree 缺失时静默回落主目录、可打开时展示“目录已回落”提示、同一 Session 重复点击打开多个原始会话 Tab、把打开操作记成正式续接或修改 Issue 状态、对未归档独立 Session 开放原始会话按钮

**消息流选择端点**：
结构化消息流（json Session）拖拽选择时，指针落到命中不到文本的位置——滚动容器自己的 padding、或容器之外的相邻区域——浏览器内核对选区端点的命中测试会退化成「滚动容器内容起点」，长会话表现为整段被选中、复制到远超高亮范围的内容。前端在指针离开内容盒或命中不到文本时接管端点：把指针夹回内容盒边缘、按其可见文本位置重建选区，mouseup 后再连拍修正若干帧防止内核写回被夹端点；指针始终落在文本内容上时不介入，保持原生选择行为。
_Avoid_: 复制前裁剪文本、全选兜底降级、以 content-visibility 估算条目高度（估算值会让滚动高度与选区端点漂移）

**消息流返回位置**：
结构化消息流按 Session 记住离开时的阅读位置（缓存结构保留 `wasTurnRunning` 仅作离开快照兼容，不再决定返回滚动）；小队协作总览流（`src/features/agents/workflow-run/team-collab/use-team-collab-return-scroll.ts` 的 `useTeamCollabReturnScroll` 与 `src/features/agents/workflow-run/team-collab/team-collab-return-state.ts`）按 `runId` 持久化同类返回偏移（LRU 200 + 写者代际防复活，零高度与等待恢复期间不覆写有效偏移）。返回滚动采用绿/橘红/蓝三态双层策略（常驻运行态 + 一次性外部橘红切入滚底意图 `src/features/agents/single-window/confirm-return-scroll-intent.ts`）：绿点活跃运行态（JSON 经 `shouldAutoScrollJsonSessionOnReturn` 判定 `effectiveTurnStatus === "running"` 且无待处理权限审批、无 `attention === "requested"`；小队协作总览流为 `status === "running"` 且 `!isWaitingConfirmation`）维持切回自动滚底；无论是否已停留在目标 Session 且窗口聚焦，软待确认跃迁（`turnEndedToIdle`、`newlyRequestedAttention`、`enteredReviewIdle` 及工作流活跃→`completed`，含负数合成卡 `-run.id`）一律先亮橘红（含银白扫光与角标 `+1`），`attention === "requested"` 延迟至切入、重聚焦或页内交互消退时异步清零持久化。橘红待确认态（与侧栏 `src/features/agents/single-window/execution-card-model.ts` 的 `isExecutionCardConfirmStatus` / 内部 `resolveStatusTone` 同源，含软待确认与硬阻塞）从外部切入或重回可见态（侧栏点击含已选中卡片、`OPEN_AGENT_SESSION_EVENT` 与 Issue/Code/Changes 跳转打开、从其他导航页切回 Sessions、统一窗口焦点源 `useAppWindowFocus` 重聚焦——定义于 `src/shared/window/use-app-window-focus.ts`，结合 `src/shared/window/use-window-focus.ts` 的 `useWindowFocusState` 在原生 `onFocusChanged` 可用时以原生焦点为唯一真源，否则回退 `src/shared/window/use-document-focus.ts` 的 `useDocumentFocus`）时，由 `src/app/single-window/use-confirm-return-scroll.ts` 的 `useConfirmReturnScroll`（保持 `useLayoutEffect` 早于被动 `useEffect` 下发 `confirm_bottom`）与 `src/app/single-window/use-execution-attention.ts` 在清零软待确认前下发单调递增 token（会话键 `sessionConfirmReturnScrollKey`、小队键 `teamCollabConfirmReturnScrollKey`）；窗口从失焦切回聚焦时软待确认立即变蓝停扫光（硬阻塞仍仅停扫光并保留橘红与角标）。页内用户主动交互消退经 `SingleWindowSessionsPane` → `AgentsSessionPane` → `SessionWorkspacePane`（覆盖 JSON、TUI 与 `sessionId <= 0` 合成工作流宿主三分支）→ `JsonSessionWorkspaceHost` 透传可选 `onSessionPaneInteraction`，由 `src/features/agents/session-pane/session-attention-interaction.ts` 的 `useSessionAttentionInteractionHandlers`（`SessionAttentionInteractionSource`：`"pointer" | "scroll" | "wheel" | "keyboard"`）判定，排除非 `HTMLElement`、`clientHeight === 0`、`.xterm-viewport`、程序化滚动抑制窗口（`src/features/agents/session-pane/programmatic-scroll-guard.ts` 的 `markProgrammaticScroll` 与 `isProgrammaticScrollSuppressed`，默认 120ms、`WeakMap<Element, number>` 隔离，覆盖消息流、返顶/滚底与小队总览等全部程序化 `scrollTop =` 写入）、首次基线、`scrollHeight`/`clientHeight` 变更（防隐藏思考行/自动折叠等布局收缩误触）及 7 个纯修饰键（`Meta`/`Control`/`Alt`/`Shift`/`CapsLock`/`Process`/`Unidentified`）。未聚焦窗口下点击会话内容区（`source === "pointer"` 且窗口未聚焦）时，`src/app/single-window/single-window-workbench-app.tsx` 先调用 `emitConfirmScrollForSessionById`（`src/app/single-window/use-confirm-return-scroll.ts`）再消退软待确认/确认已完成（不吞滚底）；窗口已聚焦下的点击或 `wheel`/`scroll`/`keyboard` 仅消退变蓝停扫光（硬阻塞仅停扫光保橘红与角标），不发滚底意图也不拽底。事件冲刷器 `src/features/agents/message-stream/stream-event-flusher.ts` 的 `createStreamEventFlusher` 在失焦或无 `requestAnimationFrame` 时改用 `setTimeout(16)` 防后台 rAF 节流积压；`src/features/agents/message-stream/use-agent-message-stream.ts`、`src/features/agents/message-stream/agent-message-stream.tsx`（向 `useMessageStreamReturnScroll` 传入 `windowFocused`）与 `src/features/agents/workflow-run/team-collab/use-team-collab-return-scroll.ts`（`src/features/agents/workflow-run/team-collab-overview-panel.tsx` 透传 `isSyncing: isLoading`）统一接入 `useAppWindowFocus`；窗口重聚焦立即冲刷积压事件仅由 `src/features/agents/message-stream/use-agent-message-stream.ts` 经 `createStreamEventFlusher` 执行。`confirm_bottom` token 仅在 `isActive && isInitialized && node.clientHeight > 0` 且不在异步追平/加载期（`isSyncing` / 小队 `isLoading`）或隐藏缓冲待排空期（`hasPendingHiddenSync`，保持隐藏态零重渲染不变量）时真正滚底后精确消费并同步记录底部偏移，待新消息落地后再滚至真实底部并消费（异步回放生命周期内避免跨代际误清追平态与切换抢跑）；`useAgentMessageStream`（`src/features/agents/message-stream/use-agent-message-stream.ts`）在 `!isActive` 失活期维持零 React 重渲染不变量（失活期隐藏缓冲写入不得触发 `setState`，契约锁定于 `src/features/agents/message-stream/use-agent-message-stream-visibility.test.tsx`）；切离旧 Session 时清理其与所属小队 Run/成员的未消费意图；消费后软待确认已变蓝，硬阻塞在同 Session 内聚焦态切子 Tab 返回也不再误滚底。蓝点（已完成或已读待审核）及其他非运行态一律保持或恢复离开前位置，首次打开不自动滚底。loading 未初始化期间不提前消耗待恢复偏移或 confirm token，且在初始化收敛为蓝点/非运行态后不执行陈旧滚底目标。
_Avoid_: 只记录像素位置不区分绿/橘红/蓝三态、绕过 `useAppWindowFocus` 自行合并 `useDocumentFocus` 与 `useWindowFocus`、因已停留目标 Session 且窗口聚焦就跳过软待确认先亮橘红、把离开时运行但返回时已变蓝的视图拉到底部、把蓝点或已读待审核态首次打开拉到底部、把同 Session 切子 Tab 误当作外部橘红切入重滚到底、把程序化滚动/布局收缩/`.xterm-viewport`/纯修饰键误判为用户主动交互消退、在已聚焦态的滚轮/滚动/按键或点击消退中触发拽底、在未聚焦窗口点击内容区时先清零软待确认而吞掉滚底、在 loading/隐藏/未初始化、`isSyncing` 或 `hasPendingHiddenSync` 期间提前消费 `confirm_bottom` token、在后台失焦时仅依赖易被节流的 rAF 冲刷流事件、切离旧 Session 时残留未消费意图导致下次蓝点误滚底、把橘红切入判定写在软待确认清零之后

**TUI 终端返回位置**：
`TerminalSurface` 结合 `SingleWindowSessionsPane`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）与 `SingleWindowTerminalsHost` 内嵌 `ProjectTerminalsActivity`（`src/features/terminals/project-terminals-activity.tsx`）首次访问后的 `keep-alive + hidden` 常驻挂载，在切 Activity、切 Session、切工作区 Tab 与窗口失焦→聚焦（`TerminalSurface` 与归档视图经 `useWindowFocus`）时保持阅读视口位置。项目终端（含 SSH / 本地 CLI 与 Session 工具终端 Tab）与全部 Agent TUI 会话（无论智能体类型、`isTurnRunning`、`attention`、`issueStatus`、`readOnly` 或是否存在挂起的 `sessionConfirmReturnScrollKey` token）统一采用「离底必保、贴底才跟」策略：`src/shared/terminal/terminal-view-state.ts` 的 `resolveReturnScrollDecision` 仅依据离开/采样时 `isAtBottom` 判定——`isAtBottom === false`（及缺省 `isAtBottom` 的存量记录）一律恢复离开前 `viewportY`（忽略 `sequence` 前进与外部滚底意图）；`isAtBottom === true` 或首次挂载无历史记录时定位到底部并跟随新输出。`src/features/terminals/terminal-surface-return-scroll.ts` 在终端可见、已加载、非 `catchingUp` 且非对齐中时记录未聚焦状态下的滚动采样（适配 macOS 多屏未聚焦滚动），并经 `resolveViewportSnapshotToPersist` 在折叠态（`hostWidth === 0 || hostHeight === 0`）上报 `0` 时同时保留已记录的 `viewportY` 与 `isAtBottom`；窗口重聚焦对齐受 `canReconcileReturnViewport` 五重守卫保护（非恢复待测、可见、聚焦、已加载、非 `catchingUp`）。TUI 宿主仍经 `SessionWorkspacePane` 的 TUI 分支接入 `useSessionAttentionInteractionHandlers`（`onSessionPaneInteraction`），显式排除 `.xterm-viewport`、布局收缩、纯修饰键及归档视图程序化滚动（`src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx` 在程序化 `scrollTop =` 前调用 `markProgrammaticScroll`）。停留在当前页期间的新输出不把已离底视口拽到底。视口状态按稳定键（Agent TUI 为 `agent-tui:<projectId>:<sessionId>`，不含续接重启 `surfaceEpoch`）缓存在运行期内存中，删除 Session 时同步清理视口状态、confirm 意图并递增写者代际防卸载复活。JSON 结构化消息流与小队协作总览流仍维持「消息流返回位置」的绿/橘红/蓝三态双层策略。
_Avoid_: 切离 Agents Activity 即卸载 xterm 实例、把 surfaceEpoch 拼进视口缓存键、把 `.xterm-viewport` 内部滚动或归档程序化滚动误判为页内交互消退、在离底阅读时因 `sequence` 前进 / `isTurnRunning` / 待确认状态或 `confirmReturnScroll` token 把终端强行拉底、因 `!isWindowFocused()` 丢弃可见终端的滚动采样、同尺寸切回触发多余 resize 重绘、零高度折叠态把真实位置或离底态覆写为顶部贴底

**Provider 会话标识**（providerSessionId / Agent 会话 ID）：
各 Agent provider 用于跨进程续接同一对话上下文的外部会话 id（Codex thread、Claude session、OpenCode session 等），持久化在 Agent Session 上；json 与 tui 路径共用。在 Agents 工作台右侧「会话信息」卡片全状态展示并支持复制（缺失显示 `-`）。字段名中立，不绑定某一厂商。
_Avoid_: 仅 Codex 语义的 id、前端伪造 id、与 RedWhisk session 主键混用

**Agent Session 续接**（resume）：
在既有 Agent Session 记录上重新拉起运行时，以继续同一外部对话上下文：json 走结构化 provider resume；tui 走交互式 PTY + 各 CLI 的续接命令。未完成归档的独立 Agent Session（`issue_id IS NULL`，含 `stopped`、`crashed` 与 runtime 路径下的未归档 `closed`）以及关联 Issue 为 running 或 review 时可续接；已完成归档的独立 Session（`is_completed_standalone_session`）不可再续接（`completedStandaloneSessionCannotRun`）。已完成 Issue 只有用户显式把它切回运行中并确认时才可续接，且当前 Agent 必须支持该展示形式的续接并持有 Provider 会话标识；backlog Issue 不续接。若仅需用原生 CLI 打开已完成归档会话（不改状态），改走「打开原始会话」在临时终端 Tab 打开。Session 是否 closed 不再作为门禁（ADR-0044 supersede ADR-0033 第 2 条；ADR-0050 放宽已完成 Issue 的显式重开；ADR-0064 放宽独立 Agent Session 续接）。应用重启后无活跃 PTY 时，Agents 工作台打开未完成归档的 tui 会话可自动尝试续接。
_Avoid_: 冷启动全新对话冒充续接、只读归档面板续接、无 providerSessionId 时静默新开会话、一刀切拒绝未归档独立 Session 续接

**空闲子进程透明休眠**：
针对常驻型结构化 Provider（Codex / Antigravity / Grok / DeepSeek，不含 Claude / OpenCode 单轮派生型）的纯内存生命周期回收机制：在 `src-tauri/src/agent/session_hibernation.rs` 定义默认空闲 TTL `DEFAULT_IDLE_HIBERNATION_TTL`（15 分钟）、最大常驻软上限槽位 `DEFAULT_MAX_RESIDENT_SESSIONS`（6 个）、溢出淘汰最小空闲冷却窗 `DEFAULT_MIN_IDLE_BEFORE_OVERFLOW`（60 秒）与扫描周期 `DEFAULT_HIBERNATION_SWEEP_INTERVAL`（30 秒）；跳过无 `provider_session_id`、持有在途借用租约 `SessionLease` / `SessionPinGuard`、未满足冷却窗的溢出候选、有活跃 Turn、未决审批、Antigravity 待答问题/在途 ACP RPC 请求/运行中主会话工具、活跃子代理或重试休眠中的会话，锁外校验后优雅关闭空闲或超槽位常驻进程并在注册表保留 `HibernatedSessionEntry` 与 `HibernatedRuntimeSnapshot` 占位（SQLite `agent_sessions.status` 保持 `running`，不新增持久化状态值、不触发退出审计）。后续发消息、注入提示词或修改模型/思考强度/模式时，经 `src-tauri/src/features/agent_session/transparent_wake.rs` 按 per-session 单飞锁与 `SessionPinGuard` 保护透明唤醒续接并还原运行时覆盖态（同时通过 `AgentSessionHandle::is_alive()` 检测已断开的死句柄并摘除自愈；`steer_agent_turn` 与 `cancel_agent_turn` 不唤醒）。
_Avoid_: 将休眠写入 SQLite 为新状态值、休眠期间误把会话对账标为 `stopped`、对单轮派生型 Provider 或有未决审批/待答问题的会话执行休眠、为 `steer_agent_turn` / `cancel_agent_turn` 空起子进程

**Agent 启用状态**（enabled）：
某 Agent profile 是否处于可用状态的布尔标记，默认启用；禁用的 profile 在「工作室 → 智能体」左窄列表通过行内 `Switch` 区分（即时调用 `save_agent_profile` 落库），且在「启动 Agent 会话」的选择列表中隐藏。启用状态不决定列表顺序。本期启用状态仅前端过滤、后端不做启动校验。
_Avoid_: 软删标记 del、dangerous 模式标记、用启用状态把行固定排到表尾

**智能体显示顺序**：
全应用一份、由用户决定且全局共享的智能体配置先后；自 `0075_dual_track_skills_and_delivery_receipts` 将存量活跃项目级配置提升为全局后，在「工作室 → 智能体」左窄列表通过上移/下移按钮调整顺序并调用 `save_agent_display_order` 即时落库，禁用行可出现在任意位置。工作室列表与「启动 Agent 会话」的选择列表共用这份顺序，选择列表仍只显示启用项。
_Avoid_: 按项目各存一份顺序、启用在前且同组按 id、维护项目级与全局级混排顺序、仅界面本地排序

**项目列表移除**（从列表中移除）：
将项目从工作台项目列表与顶栏项目选择器中隐藏，但不删除业务数据；以 `removed_at` 逻辑标记实现。执行前在对失活会话对账（`reconcile_unrecoverable_running_sessions_in_data_dir`）后校验是否存在有效 running turn（存在则返回 `ProjectValidationFailed`，`reason = "projectRunningTurnActive"`），放行后先调用 `terminate_project_runtime` 终止该项目空闲运行态。同一仓库路径再次创建项目时恢复原记录（保留 id、历史 `last_issue_activity_at` 与 Issue/Session 记录，同时重置 `hidden_in_all = false` 与 `pinned_at = NULL`），创建表单可覆盖名称与 worktree 设置。来源模式、同步与完成后动作先显示已保存的值，提交时按表单覆盖。统一移除确认弹窗通过「同时彻底删除该项目的所有历史数据」勾选框在「项目列表移除」（默认不勾选）与「删除项目」（勾选后二次警示并走硬删）间切换。
_Avoid_: 硬删除、归档页、独立回收站、忽略 running turn 强行移除

**删除项目**：
永久删除项目及其在 SQLite 中的全部关联业务数据与存储目录；不删除磁盘上的 Git 仓库与 worktree 目录。沿用与「项目列表移除」一致的 running turn 防护，无 running turn 时先清理项目运行态再硬删除。
_Avoid_: 仅隐藏列表、删除本地仓库文件、忽略 running turn 强行删除

**项目全局展示**（全局视角展示 / 全局隐藏）：
控制项目在「所有项目」聚合视角下是否参与展示的开关（`projects.hidden_in_all`，默认展示 `false`）。设为「全局隐藏」后，在「所有项目」视角下同时从四处全局视图排除：Session 侧栏列表与状态 Tab /「所有项目」运行中计数、全局 Issues 看板（`list_issues(None)`）、全局 PRs 列表与批量同步目标（`list_project_change_requests(None)` 及 `useChangeRequestData({ projectIds })`），以及「所有项目」终端活跃树（`buildAllProjectsTerminalsGroups` 与 `AllProjectsTerminalsSidebar`）。但该项目仍保留在设置页「项目管理」表格、顶栏项目筛选下拉（`ProjectScopePopover`，统一归入底部全局隐藏分组并带「全局隐藏」角标；若同时置顶仍保留置顶优先顺序与 Pin 图标）、终端全局新建选择器与 ⌘K 快速跳转中；用户切入该项目单项目视角或经「代码/变更」引导列表选中后，其 Session、Issues、PRs 与工作区全部完整可见。允许与「项目置顶」同时启用，互不覆盖。
_Avoid_: 软移除 `removed_at`、跨视图隐藏口径不一致、切入单项目后仍隐藏、顶栏下拉将全局隐藏的置顶项目留在顶部分组或丢失双图标、仅隐藏其一不联动四处

**项目置顶**：
将项目固定在项目列表顶部的显式标记（`projects.pinned_at`）；置顶时写入单调递增毫秒时间戳 `MAX(now_ms, current_max_pinned_at + 1)`，保证后置顶者严格排在先置顶者之前；取消置顶置为 `NULL`。置顶状态允许与「项目全局展示（全局隐藏）」并存。顶栏项目下拉（`ProjectScopePopover`）仅将非全局隐藏的置顶项目放入顶部置顶分组并展示 Pin 图标，同时全局隐藏的置顶项目统一沉底归入底部隐藏分组并保持置顶优先顺序与 EyeOff + Pin 双图标，按置顶、普通与全局隐藏分组并在相邻非空组之间插入分隔线；设置页「项目管理」与后端 `list_projects` 统一按置顶优先排序。
_Avoid_: 布尔置顶无法表达后置顶顺序、置顶操作改写 `last_issue_activity_at`、与全局隐藏互斥

**项目 Issue 活动排序**：
非置顶项目的全局统一排序键（`projects.last_issue_activity_at`），总优先级为 `pinned_at DESC` → `COALESCE(last_issue_activity_at, created_at) DESC` → `created_at DESC` → `name ASC`。仅用户主动 Issue 操作（`create_issue`、`update_issue`、`mark_issue_review`、`advance_issue_status`、`complete_issue_manual`、`complete_issue_clean`、`complete_issue_flow`（`Completed`）、用户评论 `add_issue_comment`，以及 `start_agent_session` 与关联 Issue 会话上的 `send_agent_message` / `steer_agent_turn` / `inject_agent_session_prompt` / `resume_agent_session`）通过 `touch_issue_activity_monotonic` 单调推进并广播 `project-list-changed`（`reason = "issue_activity"`）。`open_project`、保存项目常规/来源设置、切换全局隐藏或置顶、后台 Issue/PR 同步、Agent 自动评论以及独立 Agent Session（`issue_id IS NULL`）操作**不修改** `last_issue_activity_at` 也不改变列表顺序。设置页「项目管理」在挂载时记录 `hiddenAtEntryIds` 使已隐藏项目沉底并在当前页内切换开关时保持原位不跳行；常规/来源设置更新后前端通过 `mergeProjectPreservingOrder` 保序合并。
_Avoid_: 打开项目或修改设置就把项目顶到列表首位、独立 Session 冲刷 Issue 排序、当前页内切换全局展示开关立即跳行

**单窗口工作台**：
`SingleWindowWorkbenchApp`（`src/app/single-window/single-window-workbench-app.tsx`）承载的主工作台壳层（经 `src/app/app-surface.ts` 的 `resolveAppSurface` 与独立浮窗 `SessionMonitorSurface` 分流），由 `src/app/single-window/use-single-window-workbench.ts` 的 `useSingleWindowWorkbench` 编排状态（初始 `projectScope = "all"`、`activeView = "issues"`），并在顶层挂载跨项目通知 `useAgentSessionNotifications`（`src/features/agents/session-notifications/use-agent-session-notifications.ts`）监听全项目 Turn 完成/失败/权限请求与会话状态迁移并受设置页「通知提醒」控制提示音：
- **40px 通栏顶栏与 48px 左侧 7 图标栏**：`SingleWindowHeader`（`.workbench__header.sw-header`）左侧避让 macOS 红绿灯（非全屏 `92px`、全屏 `12px`），依次渲染应用 Logo（`20×20`）、无框自适应项目选择触发器 `ProjectScopePopover`（最大宽 `240px`，下拉宽 `284px`）与右侧 `UpdatePromptBadge`；`SingleWindowActivityBar`（`.activity-bar`）自上而下放置 6 大业务入口：`issues`（`Kanban`）、`sessions`（`Bot`）、`code`（`Code2`）、`changes`（`GitBranch`）、`terminals`（`Terminal`）、`studio`（`LayoutGrid`），弹性空白与分隔线后紧跟沉底唯一设置入口 `settings`（`Bolt`），左下角不设独立设置按钮。
- **统一 Issue & PR 常驻 Tab**：`IssueBoardHeader`（`src/features/issues/issue-board-header.tsx`）提供 `Issues | Pull Requests`（GitLab 下为 `Merge Requests`）双 Tab，并在共享 `IssuesActivity`（含只读/编辑/新建及 `ChangeRequestPanel` 详情态，配合 `useIssuePaneNavigation` 与正常流 `.issue-page--fullscreen`）中保持挂载可见；未保存脏表单切 Tab 或重点击当前 Tab 弹出确认对话框，保存中忽略切换。`SingleWindowIssuesView`（`src/app/single-window/single-window-issues-view.tsx`，已合入原 PR 视图）在 `"all"` 态顶部渲染常驻 `IssueBoardHeader`：未下钻显示 `SingleWindowGlobalIssuesBoard(hideHeader)`，下钻渲染无顶栏 `IssuesActivity(hideBoardHeader, onCloseToParent)`，取消旧「← 全部 Issues」双层返回栏；PR Tab 直接渲染跨项目 `ChangeRequestPanel` 并支持 Issue ↔ PR 同容器跨 Tab 跳转；单项目态直接挂载启用内部双 Tab 的 `IssuesActivity`。
- **Session 保留风格与独立工作区视图**：可拖拽（`200–380px`，默认 `230px`）且支持 `Cmd/Ctrl+B` 折叠的 `SingleWindowSidebar`（`src/app/single-window/single-window-sidebar.tsx`）仅在 `activeView === "sessions"` 时显示，保留三态 Tab、`+` 草稿入口与三行 Session 卡片，右侧由 `SingleWindowDraftView`（`src/features/agents/single-window/single-window-draft-view.tsx`）或保活 `SingleWindowSessionsPane`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）承接；「代码」「变更」「终端」拆为独立一级视图（`SingleWindowWorkspaceProjectView` 定义于 `src/app/single-window/single-window-workspace-project-view.tsx`，`SingleWindowTerminalsHost` 定义于 `src/app/single-window/single-window-terminals-host.tsx`），由 `useSingleWindowWorkbench`（`src/app/single-window/use-single-window-workbench.ts`）维护代码/变更共用局部记忆 `workspaceProjectId`（顶栏选项目 `X` 同步更新 `workspaceProjectId` 与 MRU，切回 `"all"` 保留当前 `workspaceProjectId`），并由 `useSingleWindowProjectMru`（`src/app/single-window/use-single-window-project-mru.ts`）独立维护纯内存态 `mruProjectIds` 与 `openedTerminalProjectIds`。
_Avoid_: 底部重复设置按钮、左侧栏内重复项目选择器、双层「← 全部 Issues」返回条、独立的一级 PR 导航视图、三合一工作区混合视图

**注意力中心（AttentionHub）**：
挂载于 `AppState`（`src-tauri/src/app_state.rs`）的后端内存状态枢纽（`src-tauri/src/features/agent_session/attention_hub.rs`），持有当前最新 `AttentionSnapshot` 作为跨表面待介入提醒的单一事实源；阶段 1 由前端 `useAttentionHubSync`（`src/app/single-window/use-attention-hub-sync.ts`）经 `serializeAttentionSnapshotSignature` 签名去重后调用 `sync_attention_snapshot` 推送，后端仅在除 `revision` 外字段发生变化时递增 `revision` 并广播 `attention-snapshot-updated`（重复内容幂等不发事件），支持经 `get_attention_snapshot` 读取，并在真实关闭 `"main"` 窗口时调用 `reset()` 复位（主窗口重载/重建期间保留存活态）。同时由后端 `AgentSessionHandle::pending_permission_count`（`src-tauri/src/agent/session_handle.rs`）聚合活跃会话挂起权限数随 `AgentSessionListItem.pendingPermissionCount` 下沉，供前端 `useExecutionAttention`（`src/app/single-window/use-execution-attention.ts`）水合，防止主窗口重载后丢失待审批权限红点。
_Avoid_: 把 `AttentionHub` 写入 SQLite 持久化或由多个窗口并发争抢写权限、在快照内容未变时重复递增 `revision` 或广播事件、仅靠前端内存控制事件维护待审批权限状态

**待介入快照（AttentionSnapshot）**：
`AttentionHub` 维护的双口径待介入提醒快照 DTO（`src-tauri/src/types/attention.rs`），由前端 `buildAttentionSnapshotInput`（`src/features/agents/single-window/attention-snapshot.ts`）统一构建，包含 `revision`、`scopeKind` / `scopeProjectId` 与两组并列口径：**主口径**（`badgeCount`、`items`）跟随当前 `projectScope`，与左侧 `SingleWindowActivityBar`（`src/app/single-window/single-window-activity-bar.tsx`）会话红点严格同源；**全局口径**（`globalBadgeCount`、`globalItems`）固定按 `"all"` 聚合且排除已标记 `hiddenInAll` 的项目，供后续跨表面无视主窗口项目筛选读取全局待介入总数。条目按紧急度优先（`permission_requested` / `workflow_waiting_approval` / `workflow_failed` 为 `urgent`，`attention_requested` / `turn_completed` / `review_idle` / `workflow_completed` 为 `normal`）、`updatedAt` 降序及 `sessionId` 升序排列；`badgeCount` / `globalBadgeCount` 必须分别与 `items.length` / `globalItems.length` 严格一致。
_Avoid_: 让主口径与左侧 `SingleWindowActivityBar` 红点脱节另算一套计数、在全局口径中混入 `hiddenInAll` 隐藏项目、在 `scopeKind === "all"` 时携带 `scopeProjectId` 或在 `scopeKind === "project"` 时缺失 `scopeProjectId`

**应用主题偏好**：
通用设置中的 Light / Dark / System 选择，本机持久化，通过 `app-theme-preference-changed` 事件作用于主窗口（`"main"`）与会话监控浮窗（`"session-monitor"`）的 UI 与终端默认配色解析；不是项目级设置。
_Avoid_: 项目主题、终端独立配色表、强调色 / accent

**已解析应用主题**：
将应用主题偏好解析为 light 或 dark 后的结果（System 跟随操作系统）；驱动 `data-theme`、xterm 主题，以及 PTY 的 `COLORFGBG` 与 OSC 10/11/12 颜色应答。
_Avoid_: 未解析的 System 字面量、项目级覆盖

**工作室**（`StudioActivity`）：
`src/features/studio/studio-activity.tsx` 承载的纯全局配置工作区，由左侧主导航第 6 位 `studio` 进入。左侧 `StudioMenu`（`src/features/studio/studio-menu.tsx`）无分组小标题、无分割线，直排 5 项：`agents`（智能体）、`skills`（技能）、`teams`（小队）、`workflows`（工作流）与 `labels`（标签），五项均已正式落地且无任何项目作用域筛选。其中「智能体」左窄列表支持上下排序、行内开关与折叠式本机发现 CLI 一键添加，右宽详情（`StudioAgentDetail`）采用类型左置、名称右置、显式保存、`ⓘ` 参数 Popover 复制、只读运行时模型能力探测（`projectId: null`）与条件 TUI Hook 卡片；「技能」页详情中的小队成员引用徽标支持跨区深链跳转到「小队 → 成员配置」并自动锁定目标小队与成员；「设置」页仅保留系统偏好与项目级配置（7 项菜单 + 浅色纯白侧栏），不再承载智能体、技能与标签。
_Avoid_: 在设置页保留智能体/技能/标签入口、在工作室引入项目作用域筛选、给工作室左侧菜单加分组小标题、在智能体配置页固定绑定默认模型

**小队**（Agent Team）：
连接纯全局「智能体」与「工作流」的纯全局角色编制层，持久化于 `agent_teams`、`team_members` 与 `team_member_skills`（首次 `0076` 迁移空库自动播种「默认研发小队」含 4 名成员）。小队包含名称、Markdown 规范简介（`StudioMarkdownEditor`）、默认标记（`is_default`，全局唯一）、可选 Leader 开关与成员（`enable_leader` / `leader_member_id`）及成员调度轮数熔断上限（`max_dispatch_rounds >= 1`，默认 `6`）；成员包含名称、单字徽标 `abbr`、头像色值 `#RRGGBB`、一句话摘要、绑定全局智能体（可空）、默认模型、工具权限（`read_only` / `read_write`）、Markdown 常驻职责指令（`team_members.instructions`，当前仅持久化落库与工作室编辑，未接入工作流运行时节点提示词注入）及有序必选/可用技能（`requiredSkillIds` / `availableSkillIds`）。「工作室 → 小队」默认进入紧凑表格列表（仅编辑/删除，不放复制），详情页顶部提供「返回」「复制」「设为默认」「删除」「保存」，下方第一 Tab 为「小队规范与调度」、第二 Tab 为「成员配置」（左花名册排序与增删复制 + 右成员直接编辑）。系统禁止删除最后 1 支活跃小队；删除默认小队时自动晋升剩余最小 `id` 为默认并将绑定工作流切回剩余默认小队；保存移除成员时同步置空引用该成员的工作流节点 `team_member_id`。
_Avoid_: 在列表行平铺卡片或放置复制按钮、把「成员配置」放在第一 Tab、允许删除最后 1 支活跃小队、把小队绑定到特定项目

**工作流**（Workflow Definition）：
与 Issue 状态彻底解耦、**仅编排 Issue「进行中（`running`）」阶段内部步骤**的纯全局流水线定义，持久化于 `workflow_definitions`（保留 `fullstack` / `bugfix` / `single` / `blank` 4 套通用模板，首次 `0076` 迁移自动播种「标准研发交付」[默认]、「Bug 快速修复」、「单步直出」；新建向导另经 `src-tauri/src/features/workflow/template_suites.json` 内置 `matt`（Matt Skills）与 `gstack` 两套技能模板套件，各含 `standard` / `bugfix` / `normal` 三类工作流与三段式中文提示词）。固定只读入口锚点「Issue 进入进行中」与出口锚点「流转至待验收」，节点支持 6 类原语（`interactive` 交互会话 / `agent` AI 自动 / `script` 脚本门禁 / `approval` 人工关口 / `sub_workflow` 子工作流 / `child_issues` 子 Issue 阶段屏障）与公共编排字段（`enabled`、`optional`、`rejectToNodeId`、`maxReworks` 默认 `1`、`reportMode`: `card` / `comment` / `none`、`subWorkflowId`）。启用 `sub_workflow` 节点保存时执行自引用与 DFS 传递环校验（禁止任何环路），运行期子 Run 限制最大嵌套深度为 `3`（`MAX_SUBWORKFLOW_DEPTH = 3`）、豁免同 Issue 单活跃 Run 检查并共享父 `workspacePath`。「工作室 → 工作流」默认先进入列表表格（含名称、默认小队、节点链概览、绑定项目）；点击「新建工作流」已由旧弹窗改为全页 4 步模板向导（`WorkflowViewMode = "list" | "detail" | "create"`，向导数据仅在进入 `viewMode === "create"` 后懒加载，不向列表页初始加载追加额外 IPC），同时保留「通用 / 空白模板（无 Skill）」快捷一步创建。4 步向导固定顺序为：Step 1 选择模板套件/类型与裁剪可选节点（裁剪后沿上游链跳过失效节点重算 `rejectToNodeId`）→ Step 2 配置与检查 Agent（探测本机 CLI、一键添加或手动新建，先确定节点 Agent）→ Step 3 检查与导入 Skill（双轨强门禁校验：`managed` 跨 Agent 通用，`local` 按归一化 `agentType`（含 `claude_code -> claude`）校验覆盖所选 Agent；存在缺失或未覆盖项时阻断下一步，行内支持 Git 托管导入/转托管、ZIP/`.skill` 上传、刷新本机扫描引用、改选兼容 Agent 或回 Step 1 裁剪）→ Step 4 方案 A 左右分栏预览/修改提示词与保存（经 `create_workflow_from_wizard` 在单条 SQLite `SAVEPOINT` 内原子创建配套小队并回填 `team_member_id` 创建绑定工作流，零孤儿小队，成功后进入新工作流详情页）。详情页左上仅保留纯「返回」，中左为紧凑串联拖拽轨道（无节点间间隙加号与竖线，底部「添加节点」追加至末尾，重排后自动清空不再严格上游的 `rejectToNodeId`），右侧为随原语动态切换的节点检查器。系统禁止删除最后 1 条活跃工作流；删除工作流时清理 `projects.default_workflow_id` 与 `label_workflows`（删默认时晋升剩余最小 `id` 为默认）。
_Avoid_: 在工作流节点中映射 `planning` / `backlog` / `review` / `completed` / `cancelled` 等 Issue 状态、在轨道节点间插入加号或竖线、跳过默认列表直接进编排画布、默认 `maxReworks` 非 `1`、仅限于 4 类原语而忽略 `sub_workflow` 与 `child_issues` 或放行子工作流循环引用、恢复弹窗式新建工作流、在列表初始加载时预拉向导数据、绕过 Step 2 先检 Agent 或 Step 3 双轨 Skill 强门禁、在非事务中分步创建配套小队与工作流导致孤儿小队

**工作流执行快照**（Workflow Execution Snapshot）：
工作流启动或校验前由 `get_workflow_execution_snapshot` 只读聚合生成的完整执行快照 DTO（`WorkflowExecutionSnapshot`），包含目标工作流定义（未传 `workflowId` 时取全局默认工作流）、其绑定的 `defaultTeamId` 完整小队配置，以及每名成员关联的全局智能体配置与必选/可用技能元信息。供任务 07 工作流引擎在创建 `workflow_runs` 时一次性冻结快照，确保后续编辑全局工作流或小队不影响在途 Run。
_Avoid_: 运行期动态回查可变全局模板、忽略未启用成员绑定技能元信息

**已添加技能**（Saved Agent Skill）：
用户在「工作室 → 技能」中按名称显式添加的纯全局双轨技能配置；自 `0075_dual_track_skills_and_delivery_receipts` 起存量活跃 `project` 技能平滑提升为 `global`（重名按 `lower(name)` 软删重复项目行），数据库保留 `scope` / `project_id` 兼容列，工作室界面彻底去除项目作用域筛选并按 `source_kind` 区分「托管（`managed`）」与「本机（`local`）」。配置持久化在 SQLite，供会话启动物化与 Issue 工作流选用，不等于磁盘上所有可扫描到的本地 skill 目录条目。
_Avoid_: 在工作室技能页暴露项目作用域筛选、把本地扫描索引条目标记成已添加技能、临时扫描结果

**双轨技能**（Dual-Track Skills）：
在 `saved_agent_skills` 上通过 `source_kind`（`'managed'` | `'local'`）、`source_origin`（`'git'` | `'zip'` | `'local_scan'` | `'local_manual'`）、`source_url`、`managed_path`、`content_sha256` 与 `summary` 区分的两类纯全局技能资产：
- **托管（`managed`）技能**：通过 Git 浅克隆（`install_skill_from_git`）或纯 Rust 安全 ZIP 解压（`install_skill_from_zip`，校验防路径穿越、禁 UNIX symlink、≤ 20 MiB / 500 文件、根含 `SKILL.md` 并剥离单层外壳）按 `overwrite` / `rename` / `skip` 冲突策略落盘至 `<data_dir>/skills/`；支持在线编辑 `SKILL.md` 并重算 SHA-256 与 `summary`（`update_managed_skill_content`）、Git 检查更新（`update_managed_skill`）以及严格限定在 `<data_dir>/skills/` 内的安全删盘；
- **本机（`local`）技能**：引用 `AgentSkillIndex` 扫描到的本机目录（添加弹窗「本地目录」内置「刷新扫描」与 Base UI `Popover` Portal 防遮挡下拉），支持只读预览 `SKILL.md`（`read_saved_agent_skill_content` 返回 `editable: false`）、受 `reconcile` 对账维护且删除记录时绝不删除磁盘原文件。
_Avoid_: 把托管副本放到用户工作区、允许 ZIP 含软链或路径穿越、删本机技能时误删磁盘原文件、用 `reconcile` 覆盖托管技能路径

**任务级指针式物化**（Session Skill Materialization）：
在启动 `WorkspaceMode::Worktree` 会话（`start_agent_session` 与 `start_standalone_agent_session`）前，由 `src-tauri/src/agent_skill/materialization/` 将本次勾选技能（`skillIds`）与工作流技能按 Provider 原生能力优先注入并防仓库污染：`Claude` 物化到 `<data_dir>/runtime/sessions/session-<id>/claude-plugin/` 并传入 `--plugin-dir`（`pointer_cli`）；`Codex` 物化到 `<data_dir>/runtime/sessions/session-<id>/codex-home/` 并注入隔离 `CODEX_HOME`（`codex_home`）；其余走 `worktree_native_fallback` 的 Provider（`OpenCode` / `Grok` / `Antigravity` / `DeepSeek`）通过三层防污染机制落地：（1）**原生可发现跳过（A）**：若 `Local` 技能（`SkillSourceKind::Local`）已直接位于目标 Agent 原生全局发现根目录或当前 worktree 原生发现目录且含有效 `SKILL.md`，跳过复制且零 `control_dir`、零 `skill_delivery_receipts` 回执（`Claude` 与 `Codex` 保持隔离注入不跳过）；（2）**全局 ignore 合并、Git 兜底与对账暂移（B）**：其余需写入 Worktree 发现目录（撞名重命名 `<name>-rw-<id>`、不覆盖非托管文件）的技能，在生成 `<control_dir>/git-excludes` 与 `runtime/worktree-materializations/<hash>.excludes` 时先合并用户原有全局 ignore（`core.excludesFile` / `XDG_CONFIG_HOME/git/ignore`，伪 `$HOME` 隔离时不回落宿主配置）后注入进程级 `GIT_CONFIG_COUNT=1` / `core.excludesFile`，同时 `src-tauri/src/git/command.rs` 结合 `src-tauri/src/lib.rs` 启动预热 `hydrate_active_worktree_materializations` 经 `lookup_active_worktree_excludes` 注入 `-c core.excludesFile=<excludes_path>` 感知活跃 Worktree（并清理失效僵尸 manifest），确保 RedWhisk 状态检查、合并与 Changes 面板不误报脏；Issue 与独立会话完成合入对账前由 `WorktreeFallbackReconcileGuard`（`prepare_worktree_fallback_reconcile`）将仅由待关闭会话独占引用的 fallback 目录暂移至 `<data_dir>/runtime/reconcile-staging/`（保护兄弟活跃会话共享路径），对账成功 `commit` 立即释放 manifest 与排除规则，冲突或失败经 `Drop` 自动还原；（3）**公共 Exclude 托管块（C）**：以 `WorktreeMaterializationManifest`（`runtime/worktree-materializations/<hash>.json`，记录 `git_common_dir`）在主仓 `$GIT_COMMON_DIR/info/exclude` 维护 `# >>> redwhisk-skill-materialization >>>` ... `# <<< redwhisk-skill-materialization <<<` 托管标记块（跨 worktree 全仓并集聚合、引用归零或回滚清除且完整保留用户原有内容），全程零改动仓库 tracked `.gitignore`。`WorkspaceMode::CurrentBranch` 跳过物化且零回执；会话启动失败、关闭或删除时由 `rollback_session_materialization` 幂等清理。
_Avoid_: 修改仓库 tracked `.gitignore`、覆盖用户原有全局 `core.excludesFile`、误删兄弟会话或跨 worktree 共享的 exclude 条目、`CurrentBranch` 模式向仓库写入技能文件

**技能交付回执**（Skill Delivery Receipt）：
持久化在 `skill_delivery_receipts`（外键 `session_id REFERENCES agent_sessions(id) ON DELETE CASCADE`）的会话级技能物化审计记录，含 `skill_id`、`source_kind`、`skill_name`、`delivery_mode`（`pointer_cli` | `codex_home` | `worktree_native_fallback`）、`materialized_path`、`byte_size`、`content_sha256`、`verified` 与 `created_at`，通过 `list_session_skill_receipts` 查询（`src-tauri/src/features/agent_session/skill_materialization_commands.rs`）。
_Avoid_: 仅靠启动参数推断已交付技能、未校验 `SKILL.md` 可读性与目录 SHA-256 即标记 `verified = 1`

**技能路径条目**（skill path）：
已添加本机技能上、某一 `agentType` 对应的一条本地 `SKILL.md` 路径记录；同一技能可含多条（多 Agent、或同 Agent 多根目录）。由添加时的本地扫描或技能刷新对账写入，不由用户手工编辑路径文本。
_Avoid_: 用户手填路径、仅展示用假路径

**支持的智能体**：
「工作室 → 技能」中托管技能固定展示「托管」+「全部类型」；本机技能展示其 `skill_paths` 覆盖的 Agent 类型集合（Codex / Claude / OpenCode / Grok / Antigravity），详情区对每个 Agent **只展示一条 preferred 路径**（优先级：专属根 → `.agents/skills` → 其他共享根 → 其余；同级字典序）。存储仍可含同 Agent 多路径；同一物理目录可归属多个 Agent（见 [ADR-0025 多 Agent 技能根归属](docs/adr/0025-multi-agent-skill-root-ownership.md)）。
_Avoid_: 当前技能路径列、罗列该 Agent 全部重复路径、单一 Agent 独占路径列

**技能刷新同步**：
对本地 skill 目录重扫并更新 `AgentSkillIndex` 内存索引后，按 `name + scope` 重算已添加**本机（`local`）**技能的 `skill_paths` 写回数据库的过程（`reconcile` 跳过 `source_kind = 'managed'` 行，避免改写托管路径）。扫描器解析 `SKILL.md` YAML frontmatter 元数据（`name`、单行与 `|`/`>` 折叠 `description`、`user-invocable` 默认 `true`、`disable-model-invocation` 默认 `false`），Antigravity 全局根补齐 `~/.gemini/antigravity-cli/skills`、项目根补齐 `.gemini/skills` 与 `.agent/skills`（保留 `.agents/skills` 多 Agent 归属）；`merge_global_with_project` 按 `(name.to_ascii_lowercase(), agent_type)` 去重并在项目覆盖全局时置 `overrides_global = true`。`AgentSkillIndex` 按全局 + `project_id` + `(project_id, workspace_path)`（规范化 worktree 路径）分桶缓存，默认 `DEFAULT_SKILL_CACHE_TTL = 60s` 并配 `SkillRefreshKey` singleflight 防并发重入：`list_agent_skills` 0ms 同步返回缓存（冷 worktree 同步回落全局 + 主项目缓存）并在过期或冷 worktree 时后台静默 SWR 刷新，仅内容签名变化（`skills_signature_changed`）才广播 `agent-skills-updated`（含可选 `workspacePath`）；前端经共享 `src/shared/agent-skills/use-agent-skills.ts` 按作用域静默同步。项目 scope 对账源为项目扫描 ∪ 全局扫描（同 `name + agentType` 项目优先）；全局 scope 仅用全局扫描。手动 `refresh_agent_skills` 重扫全局（传 `projectId` 时同步重扫项目）并对账 `saved_agent_skills`（传入 `workspacePath` 时同步刷新该 worktree 桶但不覆盖数据库）；启动静默只处理全局；进入「工作室 → 技能」或添加弹窗「本地目录」点击「刷新扫描」触发全局扫描与对账。对账源中找不到同名 skill 时保留配置并将 `skill_paths` 置空，不软删。
_Avoid_: 仅刷新内存索引不对账 DB、让 `reconcile` 覆盖托管技能的 `skill_paths`、刷新即删除配置、把扫描 loading 当成列表行内骨架、跳过 worktree 隔离把 worktree 技能写进主项目或覆盖 `saved_agent_skills`、内容签名未变仍重复广播 `agent-skills-updated`、阻塞 `list_agent_skills` 等待同步扫盘

**模型目录**（Model Catalog）：
某一 Agent 在本机配置与受控 CLI 探测中声明的可选模型集合，是 RedWhisk 展示模型选项的来源（见 [ADR-0036](docs/adr/0036-agent-model-list-from-local-config.md) 与 [ADR-0065](docs/adr/0065-opencode-grok-cli-model-discovery-and-switching.md)）：
- **Codex**：取自 `$CODEX_HOME/config.toml` 的 `model_catalog_json` → CLI 模型缓存 → 内置模型回退列表；
- **Claude**：官方别名（`opus` / `sonnet` / `haiku`，未配置 `model` 时默认 `sonnet`）或第三方网关下的单条只读真实模型；
- **OpenCode**：读取 `~/.config/opencode/opencode.json` 当前 `model` 结合本机 `opencode models`（带进程内 120s TTL 缓存，支持 `forceRefresh` 穿透刷新）与 `~/.cache/opencode/models.json` 费用元数据（标注 `costTier`: `free` / `paid`，`-free` 后缀亦标 `free`）；CLI 不可用或超时时静默降级至已配置默认项或空列表；
- **Grok**：优先读取 `~/.grok/config.toml` 的 `[model.<别名>]` 表与 `[models].default`；无别名表时调用本机 `grok models`（进程内 120s TTL 缓存 + `forceRefresh`），默认项按 `[models].default` → CLI `(default)` → 首项确定；活跃结构化会话优先返回 `session/new` 协商得到的实时模型目录；
- **Antigravity**：读取 `~/.gemini/antigravity-cli/settings.json` 与本机 `agy models` CLI 探测（进程内 300s 正缓存 / 30s 负缓存，支持 `forceRefresh` 穿透刷新）及内置目录回退；缓存过期、负缓存命中或探测失败/空输出时优先保留历史真实探测结果并重套最新 `settings.json` 默认标定，仅冷启动无历史探测时回退内置目录并标记 `isFallback`；活跃结构化会话优先返回 ACP 实时模型目录。`AgentModel` 携带可选 `supports_reasoning_effort`（TS `supportsReasoningEffort?: boolean`，非 Antigravity 为 `None` 省略）：单变体无思考等级模型（如 `gemini-pro-orchestrator-neon` / `gemini-pro-orchestrator`）与 `agy models` / ACP `configOptions` 确认无档位模型标记为 `Some(false)` 并置 `default_reasoning_effort: None`、空支持列表；前端经 `src/features/agents/composer/effort-level-meta.ts`（`resolveModelEffortSupport`、`reconcileEffortOverrideForModel`）在 `supportsReasoningEffort === false` 时隐藏思考级别下拉框、不传 `effort` 并在切换模型时自动清理不兼容旧覆盖（保留 `supportsReasoningEffort === undefined` 空列表回退 `fallbackOptions` 语义，如 Codex）。
下拉与运行参数优先展示 `displayName`（`trim()` 非空），缺省依次回退 `wireModel` 与模型 id 原文（目录条目 `slug` / 配置别名 / 真实模型名，含内置模型回退条目 id）；仅当实际 ID 非空且与展示名不同时，悬停 `title` 提示实际 ID。执行、切换模型、记忆偏好与会话续接仍严格传递实际 `modelId` / `startup_model`（见 [ADR-0076 模型展示标签优先 displayName](docs/adr/0076-model-label-prefers-display-name.md)，取代 [ADR-0042](docs/adr/0042-model-option-label-shows-raw-model-id.md)）。共享模型选择器（`AgentModelCombobox`）支持关键词搜索（匹配 `displayName` / `wireModel` / `modelId`）、按 `costTier` 筛选（全部 / 仅免费 / 收费）、手动刷新（`forceRefresh: true`）与手动输入任意模型 ID。
前端跨弹窗、跨页面与重启共用持久化模型目录 SWR 缓存（见 [ADR-0079](docs/adr/0079-persistent-swr-agent-model-catalog-cache.md)）：命中缓存时 0ms 直接展示可交互候选列表并在后台发常规异步刷新（沿用后端 TTL），冷启动无缓存保留加载占位；自动加载与后台刷新失败一律静默不报错（有缓存保旧，无缓存隐藏下拉或呈现空态且不阻断启动），仅手动刷新失败时保留旧列表并展示错误；后端冷启动静态回退不覆写已有非空缓存，无缓存时仅临时展示而不持久化。
_Avoid_: 在线远端拉模型时阻塞启动、忽略本机配置覆盖、把显示名当作执行参数传递、用加载占位或报错覆盖已有缓存、用冷启动静态回退覆写历史真实探测缓存、把自动刷新失败弹成阻塞错误、向 `supports_reasoning_effort == Some(false)` 模型强塞默认 `effort`

**内置模型回退列表**：
仅当某 Agent 本机不存在模型目录文件时，RedWhisk 自带的候选模型集合；当前只有 Codex 与 Antigravity 有内置模型回退目录，其余 Agent（Claude 缺 `settings.json`、OpenCode/Grok 本机配置与 CLI 探测均空时）不虚构通用默认模型列表。
_Avoid_: 为所有 Agent 硬编码通用默认模型列表、在探测失败时假造可用模型

**启动期模型选择**：
在 Issue Run Dialog 或独立 Agent Session 新建弹窗选定 Agent Profile 后为本次启动挑选的模型（含从目录选取或手动输入自定义模型 ID）；只对该次启动生效，不写回 Agent 全局配置，也不持久化为 Profile 字段。OpenCode TUI 指定启动模型时，仅对本次进程追加 `--standalone` 与 `OPENCODE_CONFIG_CONTENT={"model":"<model>"}` 环境变量而不改写用户全局 `opencode.json`。
_Avoid_: 会话内切换模型、Profile 默认模型、把启动期选择写回全局配置

**运行参数模型**：
展示在运行参数「智能体」下方的启动模型快照，在 Issue Session 或独立 Agent Session 启动时一次性落库 `startup_model` 与 `startup_model_display_name`：实际参数优先取启动期模型选择对应的 `wireModel` / 模型 id（手动输入直接取输入值），否则取该 Agent 启动时刻的当前模型参数；展示层优先呈现 `startupModelDisplayName`（缺省回退 `startupModel`，均空显示横线），历史 `NULL` 行仅经 `src-tauri/src/agent/session_handle.rs::AgentSessionHandle` 的 `cached_models()` 纯内存读取活跃句柄缓存（未实现内存缓存的句柄默认返回 `None`）与纯内存静态表（Antigravity / Claude / Codex）零子进程回退，两者均非空且不同时悬停 `title` 显示 `startupModel`（见 [ADR-0076](docs/adr/0076-model-label-prefers-display-name.md)）。认定后不随会话内切换模型或本机配置变化而改写。
_Avoid_: 会话内当前模型、每次打开再解析、Profile 默认模型、在列表查询热路径派生子进程反查显示名

**Session Token 消耗**：
某一 Agent Session 累计处理过的 token，在会话信息中分项展示为总计、输入、输出、缓存与缓存命中率。输入是未命中缓存的 input（缓存写入计入输入）；输出含 reasoning；缓存是 cache 读取；总计是三者之和；命中率是缓存/(输入+缓存)。json 会话由结构化用量事件写入，Codex 的 tui 会话由本机 provider session log 的线程累计快照写入。尚未收到用量时五项均为横线；已有用量后即使缓存为零也展示零，命中率为零。这是累计消耗，不是当前上下文窗口占用。
_Avoid_: 上下文窗口占用、仅最后一轮用量、把 cache 写入当成命中

**Issue 来源模式**：
项目决定看板显示哪些 Issue、以及之后新建时期望来源的设置，只取仅本地、仅远程或混合。它改变可见性和新建默认来源，不删除、不改写已有 Issue、评论、附件、Session 或完成记录。从一种模式换成另一种之前必须先确认；取消则模式不变。确认后才改变可见性。创建项目弹窗除外：那里改来源模式不单独确认，提交时直接写入。
_Avoid_: 数据分区、远程主键、同步游标

**远程 Issue**：
一条进入本地 Issue 集合的宿主 Issue 镜像。它与本地 Issue 共用工作流状态；远端编号、开关状态和作者信息不替代项目内编号。
_Avoid_: 第二套看板、远程主键、双向同步正文

**同步删除宿主 Issue**：
删除远程 Issue 时，确认框里对 GitHub 或 GitLab 远程 Issue 提供的选择：是否同时删除宿主上的这条 Issue。默认勾选。勾选后先删除宿主，成功才删除本地副本；宿主任何失败，包括找不到，都不删除本地，并显示错误。取消勾选只删除本地副本。待办编辑页、只读详情以及 Session 顶栏关联 Issue 的红色「删除」（`LinkedIssueDeleteDialog` 依据 `AgentSessionListItem` 的 `issueSource` 与 `issueExternalProvider` 展示复选框，确认后调用同一 `delete_issue` 并清理全部前端会话缓存及 `issuePageStateCache`）共用这一规则。
_Avoid_: 关闭远端、Issue 完成写回、把 404 当成已删除、只在其中一个删除确认框出现

**宿主附件**：
新建远程 Issue 时已经传到当前 GitHub 或 GitLab 仓库、并由宿主正文用链接引用的那份文件。它不替代这条 Issue 仍保存在本地的附件。
_Avoid_: 远程附件、用户附件、把本地附件标记当作宿主正文

**Issue 外部身份**：
一条远程 Issue 在宿主上的稳定身份。重复同步命中同一身份时更新原来的 Issue，不另建一条。
_Avoid_: 项目内编号、Pull Request 编号

**Issue 关联**（Issue Link）：
持久化在 `issue_links`（`0079_unified_issue_links_sources_and_outbox`）中的本地 Issue 与多外部 Tracker（`github` / `gitlab` / `multica`）条目的多对多关系，通过 `role`（`origin` / `published` / `mirror`）、`text_sync`（`pull` / `manual_push` / `none`）、`progress_mode`（`card` / `card_plus_milestones` / `append` / `off`）、`sync_status`（含 `creating` / `read_only` / `kept_local` / `unlinked`）与 `client_token` 描述双向来源、正文冲突策略与同步水位；过渡期与 `issue_external_refs` 同事务双写兼容。
_Avoid_: 单一外部引用表、多对一刚性绑定、借同步状态覆盖本地 7 阶段生命周期

**Tracker 端口**（TrackerPort）：
`TrackerPort` Trait（`src-tauri/src/features/issue/github_issue_mirror/port.rs`）对 GitHub、GitLab 及后续 Multica 抽象出的统一适配器能力边界，包含 `capabilities()`（返回 `TrackerCapabilities`，明确区分无写权限与离线/未登录）、`find_issue_by_token`、`create_issue_with_token`、`set_state`、`update_fields`、`post_comment`、`edit_comment` 与 `list_comments`/`list_events` 分页增量拉取，并通过隐藏标记（`<!-- redwhisk:progress ... -->` / `<!-- redwhisk:delivery ... -->`）识别过滤我方发出的进展卡以防反回灌重复入库。
_Avoid_: 业务层直接拼装 `gh`/`glab` 命令、把离线或未登录误标为 `read_only`

**同步发件箱（Outbox）**：
持久化在 `issue_sync_outbox` 与 `issue_comment_remote_posts` 中的「先本地落库、后后台异步退避投递」队列（`OutboxWorkerHandle`）。执行同 `link_id` 严格串行、跨 `link_id` 最多 2 并发、`coalesce_key` 合并最新更新、`404/410` 编辑缺失自动降级重建评论、`403/can_write=false` 降级 `read_only` 并暂停同链路队列、`create_issue` 崩溃重试先按 `client_token` 查重认领再建单、临时失败指数退避。
_Avoid_: 在 UI 或完成流程阻塞等待远端 CLI、断网/只读阻断本地工作流推进、失败后静默丢弃或刷屏重帖（完成前同步关单除外，见「Issue 完成写回」）

**进展卡**：
工作流 Run 在本地 `issue_comments(kind='progress', run_id=...)` 维护的结构化进度评论，经 `sanitize_text` 脱敏绝对路径与密钥，带版本化隐藏标记（`<!-- redwhisk:progress run=<run_id> v=<n> -->`）与 `8000` 字符折叠预算，按项目与 Link 的 `progress_mode` 经 Outbox 原地 `edit_comment` 刷新远端同一张卡并在关键里程碑追加评论；前端 `IssueTimeline` 对 `progress` 与 `delivery` 渲染 Markdown 正文与进行中色条。
_Avoid_: 每次节点状态变更都发新帖刷屏（`append` 与降级场景除外）、未脱敏外发路径或凭证、与单会话 `delivery` 对同一工作流节点重复发评

**远端状态**：
宿主 Issue 的状态投影（GitHub / GitLab 为 `open` 或 `closed`；Multica `remote_lifecycle` 另将 `done` 等价识别为已关闭）。它不是本地工作流状态；除约定的关闭与重开之外，同步只更新远端状态本身。非 `All` 同步范围区分「**已跟踪对账**」与「**新导入范围**」：新条目仍按项目范围筛选导入，但本地已跟踪且未 `kept_local` / `unlinked` 的远端关联仍会补查并对账关闭/重开事实（单条刷新、重试探活与手动关联同样按规则推进本地状态并广播刷新事件）。
_Avoid_: 待规划、待办、进行中、待审核、已阻塞、已完成、已取消

**Issue 新建来源**：
项目记住的下一次新建期望，只取本地或远程；仅本地记成本地，仅远程记成远程，混合沿用上次选择。新建页右侧「Issue 信息」卡片中仅在混合模式提供 28px 紧凑来源下拉：本地，以及当前 Forge 连接对应的那一个宿主；连接未就绪时仍显示该宿主但不可选，混合模式新建页不提供前往项目设置的入口。其余模式及编辑态只读展示实际来源，仅远程且连接未就绪时给出项目设置入口并禁用创建。
_Avoid_: 本地、GitHub、GitLab 三张卡并列、来源分段卡片、标题行左侧或标题上方单独的来源区、混合模式新建页里的项目设置入口、与 Git remote 不符的手选宿主、仅远程时改走本地新建

**项目标签**：
自 `0076_agent_teams_workflows_and_multi_link_labels` 起收口为**纯全局配置**的标签实体（`project_labels` 统一 `scope = 'global'`、`project_id = NULL`，按 `lower(name)` 全局唯一；数据库保留 `scope`/`project_id` 兼容列），可指定到某条 Issue（`issues.label_ids` 存标签 ID JSON）。创建远程 Issue 时，只把宿主上已经存在的同名标签挂到远端；同名忽略大小写，挂上时用宿主上的既有写法。宿主没有的不新建、也不因此取消创建。看板始终展示已指定的项目标签，并用项目标签自己的名称和颜色；与宿主标签同名时只显示一次。之后改标签不写回宿主。
_Avoid_: 保留项目级/全局级标签覆盖语义、同步范围标签、在宿主上新建标签、远程 Issue 不展示已指定的项目标签

**多关联标签**（Multi-Link Label）：
标签与工作流（`label_workflows`）、双轨技能（`label_skills`）之间的有序多对多关联模型。每个全局标签可按优先级顺序关联 `0..N` 个工作流（`workflowIds`）与 `0..N` 个技能（`skillIds`），其中 `workflowSkill` 保留为首个关联活跃技能名的兼容派生字段（由 `label_skills` 变更时自动重算）；「工作室 → 标签」列表以双列有序徽标展示关联工作流与技能（多于 1 项带 `1. ` 编号且首项高亮），新建/编辑弹窗采用 `OrderedMultiSelectChips`（左侧有序芯片支持点 `×` 移除 + 末尾 `+` 号打开 Base UI `Popover` Portal 防遮挡搜索下拉），删除标签、工作流或技能时执行删前影响统计与级联关联清理。
_Avoid_: 在标签表单中使用单选技能下拉、暴露作用域筛选条、删除标签时残留 `label_workflows` / `label_skills` 孤立记录

**宿主标签**：
GitHub 或 GitLab 仓库上已经存在的标签。创建远程 Issue 时只能挂上同名的宿主标签。
_Avoid_: 项目标签、同步范围里填写的筛选标签

**Issue 完成写回**：
按项目开关对远程 Issue 做的显式收尾：合并到 base 或无会话推进至完成时关闭远端，并最多回写一次交付摘要。自 `0087_remote_close_retry_and_closed_sync_backfill` 起（对 [ADR-0073](./docs/adr/0073-unified-issue-links-tracker-port-and-outbox.md) 中完成关单异步语义的定向演进，见 [ADR-0077](./docs/adr/0077-sync-remote-close-retry-on-completion-and-closed-reconciliation.md)），主动完成路径（无 Session `advance_issue_status` 至 `completed` 与带 Session `complete_issue_flow` 的 `MergeToBase`）在本地完成事务提交**之前**同步关闭符合条件且未关闭的远端关联（支持 GitHub / GitLab / Multica；`OpenPullRequest` 跳过同步关单）；任一失败时不提交本地完成（带 Session 路径持久化 `prompting_remote_close_retry`），由前端持续弹窗供用户勾选重试或取消勾选跳过。成功、无目标或显式跳过后提交本地完成，并调用 `after_local_completion_with_options(..., false)`，**不再入队关闭 Outbox**。交付摘要评论（`completion_summary:<issue_id>`）与变更请求合并写回（修正读取 `issue_writeback_close_on_pr_merge`，含 `completion_close:<issue_id>` 与摘要）继续写入 `issue_sync_outbox`，由后台 `OutboxWorkerHandle` 异步退避投递（旧 `issue_completion_writebacks` 仅做只读历史兼容）。提交 PR/MR 不关闭远端；跳过关单或交付摘要、合并写回离线/只读不撤销本地完成。
_Avoid_: 双向同步正文、创建 PR 时关闭远端、完成关单失败后静默跳过或再次入队关闭 Outbox、把交付摘要或 PR/MR 合并写回改为同步阻塞

**远端不可用**：
远程 Issue 的外部身份暂时访问不到。删除和无权在界面上是同一种状态。本地副本还在，用户可以保留为本地、移除关联或重试。
_Avoid_: 一次 404 就删除、自动判定已删除

**项目 Forge 连接**：
某项目当前 Git 远程对应的 GitHub 或 GitLab 仓库、账号和 CLI 登录状态快照。宿主、仓库和账号来自探测，不能在设置里手选一个与 remote 不符的值。快照存在 SQLite，不保存 token。
_Avoid_: token、个人访问令牌、交互式登录会话

**变更请求**：
项目里的一条 GitHub Pull Request 或 GitLab Merge Request。GitHub 项目里，页签和列表空态对用户写作 Pull requests / Pull request；GitLab 项目里写作 Merge requests / Merge request。它有自己的列表和详情，并可以关联一个或多个 Issue。在共享 `IssuesActivity` 与 `SingleWindowIssuesView`（`src/app/single-window/single-window-issues-view.tsx`）中，与 Issues 共用顶部常驻双 Tab 栏（`IssueBoardHeader`），并支持在关联 Issue 与变更请求详情间同容器跨 Tab 切换。
_Avoid_: Issue、本地合并分支、完成流程里的合并到 base

**宿主合并方式**：
用户在应用里合并变更请求时，宿主把源分支合进目标分支的方式，只取 squash、merge commit 或 rebase。界面标签写作「合并方式」。
_Avoid_: 完成后是否确认合并方式、合并到 base、安全推送、变更 Activity 的合并分支

**变更请求合并成立**：
宿主上这条变更请求已经是已合并，这次合并就成立。命令退出失败，或源分支还在，都不把已合并改回失败。
_Avoid_: 以命令退出码判断是否合并、把已合并报成变更请求不存在

**源分支删除**：
合并变更请求时可选的收尾，让宿主删掉这条变更请求的远端源分支。本地工作区或 worktree 上的同名分支不算源分支。没删掉时合并仍然成立，并单独说明。
_Avoid_: 删除本地分支、删除 worktree、源分支还在则合并失败

**变更请求合并写回**：
关联的变更请求在宿主上变成已合并之后，按项目开关关闭仍打开的远程 Issue，并最多回写一次交付摘要。提交或关闭未合并的变更请求不做这件事。某一条失败可以单独重试，不撤销其它已成功的写回，也不撤销本地完成。
_Avoid_: 完成写回、创建 PR 时关闭远端、同步时自动把本地 Issue 改回进行中

**工作流运行实例**（Workflow Run）：
在 SQLite（`workflow_runs`、`workflow_run_nodes`、`workflow_run_events`，迁移 `0077_workflow_runs_and_nodes`）中持久化执行的确定性工作流实例，仅编排 Issue「进行中（`running`）」内部阶段；高并发写事务（含 `workflow` / `agent_session` / `agent` / `issue`）经 `src-tauri/src/db/transaction.rs`（`begin_immediate_transaction`、`with_immediate_or_savepoint`）统一采用 `BEGIN IMMEDIATE`，遇 `SQLITE_BUSY` / `SQLITE_LOCKED` 执行 `[10, 25, 50, 100, 200]` ms 有界退避重试。启动时冻结「工作流 + 小队 + 临时覆盖（`overrides` / `skippedNodeIds`）」快照至 `snapshot_json`，修改全局工作流或小队不影响在途实例。实例状态取 `running` / `waiting_approval` / `failed` / `completed` / `cancelled`（其中 `failed` 为可恢复停泊态，不触发终态 RunEval，仅 `completed` / `cancelled` 为评估终态，但仍保留父子工作流通知与 `tool_counter` 清理）；全部启用节点成功后引擎先经 `src-tauri/src/features/workflow/engine/runtime_effects.rs`（`apply_issue_status_effects`）将所属 Issue 迁入 `review` 并广播 `agent-session-list-changed`（`reason = "issue_status_changed"`），再执行会话关停与过渡事件推送（从 `review` 或兼容期 `running` 经人工打回重开时递增 `revision`、重置下游 `rework_count` 并同步优先推进 Issue 回 `running`）；Antigravity 主动关停期间屏蔽误报 `TurnFailed`。`WorkflowRunDetail` 通过 `format_initial_issue_prompt` 暴露可选 `initialPrompt`（含 Issue 编号/标题/描述及可选 `sourceContextSummary`），前端 `assembleTeamCollabFeed` 将其顶置常驻为 `feed[0]`（`TeamCollabInitialPromptItem`，`kind: "initial_prompt"`）并抑制首节点 `isFirstConversationSlot` 重复渲染。当 Run 从活跃态跃迁至 `completed` 且所属 Issue 非终态时，无论是否已停留目标 Session 且窗口聚焦均先进入软待确认（橘红点、银白扫光与角标 `+1`；仅软待确认按 Issue 非终态过滤）；同时由 `useAgentSessionNotifications` 订阅 `WORKFLOW_RUN_UPDATED_EVENT` 与 `WORKFLOW_PROGRESS_EVENT`（`WorkflowRunNotificationSnapshot` 由 `src/app/single-window/single-window-workbench-app.tsx` 透传可选 `activeNodeId` 与 `nodes`），联合 `src/features/agents/session-notifications/workflow-run-notification-rules.ts` 构造通知意图，在跃迁至 `completed` / `waiting_approval` / `failed`、`interactive` 节点 `turn_completed`（小队级 `normal` 通知，多轮键含 `turnId ?? seq`）、`plan_revision_proposed`（`urgent`）与 `directive_completed`（`normal`）时按 `notificationReminder` 偏好播放提示音（与窗口聚焦无关），聚焦当前 `activeWorkflowRunId` 抑应用内 toast（失焦投递系统通知 + `requestAttention`）；收到 `plan_revision_applied` / `plan_revision_rejected` / `user_steer` / `directive_dispatched`（`isWorkflowProgressDismissalEvent`）时递增 `deliverySeq` 并撤回同 `runId` toast，而 `node_started` / `node_succeeded` / `rework` / `child_stage_advanced` 等后台自动流转事件零通知、零提示音、不撤回 toast（重开 `running` 清除去重键支持二次提醒；`AGENT_SESSION_CONTROL_EVENT` 监听抑制非 `interactive` 的 `workflow_node` 与归属 Run 的 `subagent` 普通 `turn_completed`；`sessions` 状态差异 effect 抑制全部 `workflow_node`（含 `interactive`）与归属 Run 的 `subagent` 的 `running -> closed`；归属 Run 的 `subagent` `turn_failed` 保留紧急提醒并经 `parseDirectiveRoundFromWorkflowNodeId` 预登记 `workflow-directive-completed:${runId}:${round}` 阻断同轮回退误报；保留 `permission_requested` 与 `crashed` 提醒）。应用启动时由 `recover_runs_on_startup` 保留 `waiting_approval`、`failed` 与 `running` 的 `interactive` 节点，并将重启前中断的 `running` `agent` / `script` 节点标记为 `failed`（`waiting_reason = "app_restarted"`）。节点进入 `node_failed` 时，若显式错误 `message` 非空则保留原 `summary`；仅当显式错误 `message` 为空时，由 `src-tauri/src/features/agent_session/session_log_lookup.rs`（`read_last_assistant_text`）过滤 `subagent_id.is_some()` 记录并优先按当前 `turn_id` 摘录开放回放窗口内最后一条非空主 Agent 回复（无则回退窗口末条主 Agent 回复），经 `src-tauri/src/features/workflow/engine/runtime_callbacks.rs` 写入 `AgentSessionEndedInput.fallback_summary`，由 `src-tauri/src/features/workflow/engine/state_machine.rs` 脱敏且截断至 4000 字符后落库至 `node.summary` 与 `node_failed` 事件 `payload.summary`（无可用回复保持 `None`）。小队协作时间轴经 `src/features/agents/workflow-run/team-collab/team-collab-slot-helpers.ts`（`isTeamCollabAttemptFailed`）统一判定当前与历史失败态：历史失败 attempt 保留 `attemptOutcome: "failed"` 并从事件 `payload` 回填 `waitingReason`、`gateReason`、`summary`、`finishedAt`，渲染失败态分隔线（`src/features/agents/workflow-run/team-collab/team-collab-stage-divider.tsx` `TeamCollabStageDivider`）、折叠条（`src/features/agents/workflow-run/team-collab/team-collab-member-card.tsx` `TeamCollabMemberCard`）、破坏态结论卡与失败原因横幅（`src/features/agents/workflow-run/team-collab/team-collab-conclusion-card.tsx` `TeamCollabConclusionCard`；历史无 `summary` 不批量扫盘）。`src/features/agents/workflow-run/team-collab/team-collab-conversation.ts`（`buildTeamCollabConversationTurns`）过滤全部非空 `subagentId` 时间轴噪音，在保留 `text` 兼容的同时按消息边界产出 `segments: string[]`；`src/features/agents/workflow-run/team-collab/team-collab-conversation-list.tsx`（`TeamCollabConversationList`）对多段输出按方案 2 渲染全展开纵向时间线轨道（历史段次级淡化，末段高亮并在流式态带脉冲与最新进展徽标；单段保持纯净 Markdown）；`src/features/agents/workflow-run/team-collab/team-collab-live-slot-body.tsx`（`TeamCollabLiveSlotBody`）在 `turns.length > 0` 且末条非 `agent` 时补全进行中卡片。
_Avoid_: 用内存态维护运行快照、编辑全局模板改写在途 Run、重启后静默丢弃运行中 AI 或脚本节点、在状态机内绕过 `review` 直接将 Issue 置为 `completed`、在 Issue 状态落库前先推送完成事件或关停会话、对非 `interactive` 的 `workflow_node` 或归属 Run 的 `subagent` 重复推送普通 `turn_completed`，或对 `workflow_node`（含 `interactive`）与归属 Run 的 `subagent` 重复推送 `running -> closed` 通知、让后台自动流转事件弹出打扰通知、用主回复覆盖非空的显式失败错误 `summary`、让 `subagent` 日志污染失败摘要或小队对话流、对缺失 `summary` 的历史失败 attempt 批量扫盘

**工作流节点门禁**（Workflow Node Gate）：
驱动 `workflow_run_nodes` 四类原语（`interactive` / `agent` / `script` / `approval`）流转与人工仲裁的确定性状态机规则。`interactive` 仅经 `complete_workflow_interactive_node` 推进；`agent` 依赖 `submit_gate_result` 的四分支（`pass` / `rework` / `fail` / `human`）推进，其中 `pass` 受 `require_confirm_after` 控制是否停泊 `waiting_approval`，`rework` 归属发起打回的源节点递增 `rework_count`、将 `(target.node_order ..= source.node_order]` 中非 `skipped` 节点置为 `stale` 并立即重派 `reject_to_node_id`，超出 `max_reworks` 或目标无效时升级至 `waiting_approval`；`script` 继承交互式 `PATH` 在独立进程组执行，非 `0` 退出且配置合法严格上游 `reject_to_node_id` 时按同规则自动返工，否则落 `failed`；`waiting_approval` 与 `failed` 停泊节点统一经 `decide_workflow_gate` 执行 `approve` / `rerun` / `reject_to`：停泊态人工 `reject_to`（`src-tauri/src/features/workflow/engine/human_gate.rs` `resolve_reject_source`）允许选定 `target.node_order <= src.node_order`（含自身或任意上游非跳过节点，下游 `>` 与 `skipped` 仍报 `workflowRejectTargetInvalid`），而自动返工（`src-tauri/src/features/workflow/engine/rework.rs` `find_rework_target`）仍严格要求 `<`。前端对 `failed` 节点将一键「重试此节点」（`decideWorkflowGate` `action: "rerun"`, `reason: null`）置为首位主操作，并将「跳过失败并继续」（`approve`）与「取消工作流」（`cancelWorkflowRun`）收敛至 `src/features/agents/workflow-run/workflow-recovery-confirm-dialogs.tsx`（`WorkflowRecoveryConfirmDialogs`）二次确认弹窗防误触。
_Avoid_: 把 `rework_count` 计入打回目标节点、自动返工超限直接丢弃任务、让 `interactive` 节点随单个 Turn 结束自动推进

**MCP 门禁上报**（`redwhisk gate-mcp`）：
由单二进制子命令 `redwhisk gate-mcp` 与本机 Unix Domain Socket（`<data_dir>/workflow-gate.sock`，带 `REDWHISK_GATE_TOKEN` 校验；客户端 I/O 超时 `15s`、服务端请求超时 `20s`）组成的受控结构化门禁上报通道。桌面端派发 `agent` 节点会话时强制开启结构化模式并注入 `submit_gate_result` MCP 工具（覆盖 Claude `--mcp-config`、Codex 隔离 `CODEX_HOME/config.toml`、OpenCode `OPENCODE_CONFIG_CONTENT` JSON 对象合并，以及 Antigravity / DeepSeek / Grok 的 ACP `mcpServers` 注入），并通过 `(run_id, node_id, attempt)` 单次幂等锁拦截重复提交（`alreadySubmitted`）。`submit_gate_result` 支持顶层可选结构化 `blocking` 数组（最多 50 项，`additionalProperties: false`，含 `category: correctness | spec | test_quality | docs | evidence | other`、`location`≤500、`blocking: bool`、`message`≤2000、`fixRequirement?`≤2000，兼容保留旧 `findings`）；`decision == "rework"` 在协议层（`src-tauri/src/features/workflow/gate_mcp/protocol.rs`）与引擎层（`src-tauri/src/features/workflow/engine/gate_submit.rs`）双层强校验至少 1 条 `blocking == true`（否则返回 `gateBlockingRequired`，不关会话、不耗 `attempt`），自动返工与超限/无效目标停泊事件（`rework`、`gate_waiting`）持久化完整 `blocking` 与仅计 `blocking == true` 的 `blockingCategoryCounts`，在途 `human_reject` 在 `mark_nodes_stale` 前捕获源节点 `blocking` 清单并透传（不重复写事件计数防双算），由 `src-tauri/src/features/workflow/engine/node_prompt.rs` 以 `Blocking checklist to resolve:` 段头注入开发节点并去重相同摘要。Run 启动时冻结 `base_commit_sha` 至 `WorkflowSnapshotPayload`（由 `src-tauri/src/features/workflow/engine/baseline_rules.rs` 的 `resolve_git_head_sha` / `is_valid_git_sha` 解析与校验，免迁移兼容历史快照），供 `src-tauri/src/features/workflow/engine/gate_precheck.rs` 向最终树态门禁凭证脚本透传 `REDWHISK_RUN_BASE_SHA`（已移除下游 Auto Retro 基线规范隔离提示注入与 `gateBlockingCitesNewRunRule` 打回拦截）。`decision == "pass"` 经 `src-tauri/src/features/workflow/engine/gate_precheck.rs` 按节点 `gate_evidence_mode`（`auto` 默认 / `required` / `disabled`）检查工作区干净（脏则 `gateEvidenceDirtyWorkspace`），并按自定义 `pre_submit_check_command` → `.redwhisk/check-gate-evidence.sh` → `scripts/check-final-tree-gate-evidence.sh` 顺序校验（传入 `REDWHISK_RUN_BASE_SHA`、8s 超时杀进程组，失败报 `gateEvidenceCheckFailed`，无脚本降级仅检干净，不关会话、不耗 `attempt`）。
_Avoid_: 改写宿主全局 `~/.codex/config.toml` 或 `~/.config/opencode/opencode.json`、允许同一 `(node_id, attempt)` 二次覆盖门禁结果、在 `interactive` 节点强制注入 `gate-mcp`、放行无 `blocking == true` 项的 `rework` 提交、绕过开发节点 `pass` 最终树态门禁凭证检查或在 precheck 拒收时提前关停会话/消耗 `attempt`

**单卡归并投影**（Workflow Run Projection）：
前端 `projectWorkflowRuns`（`src/features/agents/workflow-run/workflow-run-projection.ts`）将同一 `WorkflowRunDetail` 下全部 `workflow_node` 会话以及 `sessionKind === "subagent"` 且 `workflowRunNodeId` 匹配 `run:<id>:` 前缀的 Directive 会话一并归并为左侧执行列表中的单张 `kind: "team"` 小队卡（不误伤普通 `subagent`），并以 `displaySessionId = run.anchorSessionId ?? -run.id` 锚定主宿主：存在 `anchorSessionId` 时复用首个启动的节点会话，首节点为 `approval` / `script` 且尚未启动真实会话时注入 `-run.id` 合成代表卡（`isSyntheticWorkflowSessionId` 判定 `sessionId <= 0`；合成卡的 `syntheticIssueStatus("completed")` 返回 `"review"`，`cancelled` 返回 `"cancelled"`，其余返回 `"running"`），待首个 AI 节点启动并产生 `anchorSessionId` 后由 `useWorkflowRunsWorkbench` 自动无缝迁回正数会话 ID；`projectWorkflowRuns` 同时输出 `hiddenSessionIds` 供 `SingleWindowWorkbenchApp`（`src/app/single-window/single-window-workbench-app.tsx`）同步至工作台注意力状态机，避免被归并隐藏的从属会话触发未读扫光或重复计入角标；`openSessionById` 命中从属节点会话时重映射至所属 Run 的 `displaySessionId` 并打开 `member:${number}` 保活 Tab；任何 `sessionId <= 0` 的合成卡严禁调用真实 `agent_sessions` Tauri 命令。`SingleWindowWorkbenchApp` 还将 `pendingPermissionSessionIds` 经 `useSingleWindowWorkflowBridge`（`src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx`）透传给 `projectWorkflowRuns`，在 `!isIssueTerminal && run.status !== "cancelled"`（含验收期 `completed` 且 Issue 非终态）前提下，当 Run 处于 `waiting_approval` / `failed`、`pendingPlanRevisionCount > 0` 或成员存在待处理权限请求时，将 `displaySessionId` 纳入 `externalWaitingConfirmSessionIds` 点亮小队主卡（含 `-run.id` 合成卡）的 `.exec-dot--confirm` 橘红点、`.exec-item--attention` 银白扫光与左导航角标；此类硬阻塞卡片点击或聚焦后仅停止扫光并保留橘红点与角标计数，直到退出 `waiting_approval` / `failed`、无待审批计划修订且全部成员权限处理完毕后归零。运行态方面，`projectWorkflowRuns` 汇总运行期与验收期归属 Run 的运行中 `subagent` Directive 会话（`hasRunningDirective`）并计算 `teamActivelyRunning`（透传至 `ExecutionActiveNodeMeta` 与合成会话 `isTurnRunning`）；`interactive` 活跃节点（含首节点与非首节点）改读底层真实会话的 `isAgentTurnActivelyRunning`（`sessionId == null` 或列表缺失时保底 `true`），其余活跃节点保持原运行判定，避免 `interactive` 空闲时死锁绿点；小队卡无障碍 `aria-label` 在 `src/app/single-window/single-window-sidebar-session-row.tsx` 中改由 `formatExecutionCardStatusLabel`（`src/features/agents/single-window/execution-card-model.ts`）与真实 `statusTone` 同步（非小队卡回退 `formatSessionStatusLabel`）。与此同时，`useWorkflowCompletionAttention`（`src/features/agents/workflow-run/use-workflow-completion-attention.ts`，接收可选 `allSessions`）结合统一窗口焦点源 `useAppWindowFocus`（`src/shared/window/use-app-window-focus.ts`，原生 `onFocusChanged` 不可用时回退 `useDocumentFocus`）与 `reconcileWorkflowSoftAttentionSnapshot`（`src/features/agents/workflow-run/workflow-soft-attention.ts`）接入 `reconcileAttentionSnapshot`（`src/features/agents/single-window/execution-attention.ts`，新增 `externalSoftCleared` 立即消退外部软待确认）：追踪 4 条软待确认触发边沿（非终态 Issue 下活跃态跃迁 `completed`、`interactive` Turn 结束、TUI `attention === "requested"`、运行中 Directive 结束；非首节点亦追踪，冷启动空闲默认蓝色）与 5 条自动清除边沿（焦点切入或失焦窗口重新聚焦、`interactive` 恢复新 Turn、活跃节点推进、新 Directive 启动、重开 `running` 或进入硬阻塞/终态）；仍保留当前页内用户主动交互（滚动/滚轮/点击/非纯修饰键输入，经 `acknowledgeCompleted` / `markSessionAttentionRead`）清除路径。
_Avoid_: 把同一小队 Run 的多个节点会话或带 `run:<id>:` 前缀的 Directive `subagent` 会话平铺成多张左栏执行卡、对 `-run.id` 合成 ID 发起后端会话 IPC 请求、直接隐藏从属节点 ID 导致无法直达 `member:${number}` Tab、让被归并隐藏的从属会话污染未读角标或点击硬阻塞卡后提前清零角标、把已停留目标卡且窗口聚焦时完成的 `completed` 软待确认直接吞掉不亮橘红、在窗口失焦切入时提前清除软待确认、因 `activeNodeStatus === "running"` 死锁 `interactive` 节点绿点、放行归属 Run 的 `subagent` 普通单会话通知，或让后台自动流转弹出打扰通知

**工作流双向桥**（Workflow Bidirectional Bridge）：
「自由对话 / 单 Agent ↔ 小队工作流」的双向流转能力：正向经 `promote_session_to_workflow`（前端 `PromoteToWorkflowDialog`，位于 `src/features/agents/workflow-run/promote-to-workflow-dialog.tsx`）将已绑 Issue 的单 Agent 会话按原 Issue 与既有 Worktree 升级，或将无 Issue 自由对话通过纯本地新建 Issue（`IssueService::create_local_issue`）或关联已有本地 Issue 升级为 `WorkflowRunDetail`，并保留 `source_session_id` 与 `source_context_summary`；反向经执行工作区「小队协作」Tab（`WorkflowRunStepper`、`TeamCollabOverviewPanel`）与右侧小队成员面板点击打开 `WorkflowMemberTabHost` 保活 `member:${number}` 真实会话 Tab（支持结构化与 TUI 切换）；当 Run 完成（`completed`）且所属 Issue 处于 `review` 态时，执行页顶部拆分菜单与 Issue 详情右侧 `IssueReadonlySessionPanel` 同步提供「退回节点重跑…」入口（`WorkflowGateDialogs` / `IssueWorkflowRerunDialog`；后端 `decide_workflow_gate` 同步兼容所属 Issue 处于 `review` 或 `running` 态重开）。
_Avoid_: 自由对话升级时误按项目远程模式触发远端 Forge 建单、单 Agent 升级重复创建第二条 Issue、切出 `member:${number}` Tab 时销毁运行中终端或流式挂载状态

**子 Issue 阶段屏障**（Child Issues Stage Barrier）：
基于 `issues.parent_issue_id` 与 `issues.stage`（`0081_subworkflow_and_child_issues_stage`）实现的父子拆分与分阶段并行屏障。由工作流 `child_issues` 节点在执行期按 `stage` 升序分组：仅并发以独立 worktree 启动当前最小未终态 `stage` 内的全部子 Issue Run，在该 `stage` 全部子 Issue 进入终态（`completed` / `cancelled`）前节点保持 `waiting_children` 并严格阻塞后续 `stage`；全部子 Issue 达终态后唤醒父节点（受 `require_confirm_after` 控制推进或停靠 `waiting_approval`）。创建子 Issue 时若父 Issue 具有支持父子链接的远端关联（如 Multica），同事务入队 Outbox `create_issue`（携带 `parentIssueRef` 与 `stage`）与 `set_parent`。
_Avoid_: 同时启动不同 `stage` 的子 Issue、子 Run 与父 Run 共享同一 worktree 产生写冲突、因 `child_issues` 等待子任务在应用重启恢复时误标为 `failed`

**协作指令与双层熔断**（Workflow Directive & Circuit Breaker）：
独立于 `user_steer` 的跨成员 `@成员` 协作调度通道（`dispatch_workflow_directive` / `decide_workflow_plan_revision` / `list_workflow_plan_revisions`，`0082_directives_and_plan_revisions`）。除 `running`、`waiting_approval`、`failed` 外，允许 `completed` Run 在所属 Issue 处于 `review` 或 `running` 态时继续派发协作指令并保留 Issue 原状态（前端 Composer 仅在 `cancelled` Run 或 `completed` Run 且 Issue 为终态 `completed` / `cancelled` 时置为只读；后端 `dispatch_workflow_directive` 对 `cancelled` Run 返回 `workflowRunCancelled`，对 `completed` Run 仅在 Issue 处于 `review` / `running` 时放行，其余 Issue 状态含 `planning` / `backlog` / `blocked` / `completed` / `cancelled` 均返回 `workflowRunAlreadyTerminal`）。前端协作输入在启用 Leader 且存在 `leaderMemberId` 时将普通消息与 `@成员` 消息统一路由至 Leader（保留 `@成员` 原文），`failed` / `waiting_approval` / 验收期 `completed` 统一进入 `directive_leader` 直发模式（无禁用横幅）；无 Leader 时停泊与验收态分别返回 `run_failed_parked` / `run_waiting_approval` / `run_completed_review` 精准引导（仅 `cancelled` 或 Issue 已终态 `completed` / `cancelled` 返回 `run_terminal` 只读）；底部复用 `AgentModelPicker` 与 Effort 选择器（`useTeamCollabModelPicker`）默认展示 Leader 配置并支持经 `DispatchWorkflowDirectiveInput` 的 `model` / `effort` 覆盖本次派发。未完成的 `directive_dispatched`（基于 `collectCompletedDirectiveSeqByRound` 按同 `round` 最大 `directive_completed.seq > evt.seq` 判定）由 `TeamCollabDirectiveLiveBody` 挂载流式订阅，完成后卸载。通道复用 `gate-mcp` 双模式（`GateMcpMode::Directive`）暴露 `get_run_status`、`create_child_issue`、`propose_plan_revision`、`dispatch_member_directive`、`rerun_workflow_node`、`complete_directive` 六项受控工具：其中 `rerun_workflow_node(targetNodeId, reason?)` 在启用 Leader 时拒绝非 Leader 调用（`workflowRerunRequiresLeader`），允许免二次确认直接重开 `completed` Run（切回 `running`、`revision += 1`、重置 `directive_rounds_used` / `last_directive_pair` / `consecutive_pair_rounds`）或路由重跑 `waiting_approval` / `failed` 节点；`propose_plan_revision` 仅限修改 `pending` 状态节点（严禁改写已完成、运行中或停泊节点），合法提议（`insert_node` / `skip_node` / `rebind_member` / `reorder_pending`）落库 `workflow_plan_revisions` 待人工确认后校验 `base_revision == run.revision` 并递增 `revision`。每次派发经 `src-tauri/src/features/workflow/engine/circuit_breaker.rs` 执行双层限制：总派发轮次上限取冻结快照 `max_dispatch_rounds`（默认 `6`），同对成员无向配对连续乒乓上限 `3` 轮（第 4 轮触发）；任一超限立即拒绝派发、写入 `circuit_breaker_tripped` 事件并返回 `directiveCircuitBreakerTripped`（活跃 Run 停靠 `waiting_approval` 且 `waiting_reason = "directive_circuit_breaker"`；`completed` 态触发时安全降级保持 `completed`）。此外，工作流关联 Issue 的合并冲突自动合并入口（Sessions 侧 `AgentMergePromptDialog` 与 Issues 侧 `handOffWorktreeMergeConflict`）携带 `CompleteIssueFlowResult.workflowRunId` 时，优先经 `tryDispatchWorkflowMergeConflictDirective`（`src/shared/issues/workflow-merge-conflict-handoff.ts`）调 `dispatchWorkflowDirective`（目标顺序：启用且具 `agentProfileId` 的 Leader → `nodeOrder DESC` 末位非跳过节点有效成员 → 快照首个有效成员；`cancelled` 或全员无 `agentProfileId` 时返回 `{ handled: false }` 回退原注入或告警；Sessions 切回 `"session"` 主 Tab，Issues 跳转 `displaySessionId`）。汇报约束方面，`src-tauri/src/features/workflow/engine/directive_tools_handler.rs`（`build_directive_context_prompt`）与 `src-tauri/src/features/workflow/gate_mcp/directive_tools.rs`（`directive_tool_definitions`）要求 Leader 在 `complete_directive` / `rerun_workflow_node` 中按用户指令语言以自然语言汇报结论与下一步阶段，禁止输出 `runId=`、`revision=`、`activeNodeId=`、`attempt=`、`nd-*` 或原始英文枚举 `running` / `stale` / `succeeded` / `skipped`。前端 `src/features/agents/workflow-run/team-collab/team-collab-feed-reconcile.ts`（`reconcileDirectivePairingAndActions`、`shouldMergeRejectAndRework`、`isTechnicalDirectiveSummary`）将 `directive_completed` 配对置前至同 `round` 且 `dispatched.seq < completed.seq` 中最近一条尚未配对的 `directive_dispatched` 紧邻下方，并聚合跨度内的确定性动作 `actions`（`rerun_node`、`dispatch_member`、`plan_revision`、`child_issue`）；`src/features/agents/workflow-run/team-collab/team-collab-directive-card.tsx`（`TeamCollabDirectiveCard`）统一渲染 `.tf-avatar` 彩色圆角方形成员头像与右上角书卷图标 `.tf-log-btn` 打开成员会话，展示 `actions` 芯片并在 `actions.length > 0 && isTechnicalDirectiveSummary(summary)` 时默认折叠历史原始技术汇报。相邻 `gate_decided(action === "reject_to")` 与 `rework(trigger === "human_reject")` 且 `nodeId`、`targetNodeId`、`reason.trim()` 全一致时合并为单条 `rework` `engine_handoff`（保留 `blocking` 与 `blockingCategoryCounts`）；已配对或活跃 Leader 指令跨度内由重跑/退回触发的新 `member_slot` 标记 `suppressReworkPrompt: true` 并透传至 `buildTeamCollabConversationTurns`，抑制人类头像「人工退回重跑」气泡。
_Avoid_: 复用 `user_steer` 语义、在 `completed` + `review` 验收期阻断协作指令或改写 Issue 原状态、在 `completed` 态触发熔断时回退为 `waiting_approval`、在启用 Leader 的团队中允许非 Leader 调用 `rerun_workflow_node`、允许计划修订直接改写非 `pending` 节点、绕过 `max_dispatch_rounds` 或同对连续乒乓限制无限互调、在工作流合并冲突时忽略 `workflowRunId` 直接注入单会话提示、让 Leader 在面向用户的汇报中暴露内部标识或英文枚举、把已配对 `directive_completed` 留在后续重跑节点之后、重复渲染同源同目标同原因的退回双行提示条，或在 Leader 触发重跑的新阶段中误渲染人类头像「人工退回重跑」气泡

**Multica 适配器与凭据存储**（Multica Adapter & `SecretStore`）：
泛化 `TrackerPort`（`issue_ref: &str`、`RemoteTargetState::Custom`、`pin_comment`、`set_parent`）后基于 `ureq` 实现的 Multica 多来源适配器（`src-tauri/src/features/issue/multica/`），配合 `0080_multica_multi_source_and_cursors` 支持同项目多来源、两级映射（`Workspace -> Project`）、增量 `sync_cursor` 拉取（不双写旧 `issue_external_refs`）及 `IssueSourceMulti` 设置与详情展示。`mul_` PAT 由跨平台 `SecretStore`（生产 `KeyringSecretStore` 使用 `keyring` crate，单测走内存实现 `InMemorySecretStore`）隔离保管，绝不落盘 SQLite、`app_preferences`、日志或前端 DTO；`src-tauri/src/agent/provider_spawn.rs` 剥离宿主 `MULTICA_*` 环境变量。写操作强制执行四条防误触红线：建单剥离 `agent:`/`squad:` 指派、改状态显式传 `"assignee_type": "member"`、发/改评论携带 `suppress_agent_ids: ["*"]` 并在含 `@` 时前置 `/note `、同步进展卡首强制前置 `> 🤖 **[RedWhisk 同步汇报]**`。
_Avoid_: 将 `mul_` PAT 写入 SQLite 或透传给 Agent 子进程、写状态时省略 `assignee_type` 误唤醒远端 Agent、恢复看板顶部来源筛选芯片条

**RunEval 流程评估**（Workflow RunEval）：
基于 `workflow_run_node_telemetry`（attempt 级耗时、Token、工具调用/失败计数与返工原因；`src-tauri/src/features/workflow/telemetry/collector.rs` 与 `src-tauri/src/features/workflow/engine/circuit_breaker.rs` 补齐 `review`/在途 `human_reject` 源节点捕获、`Approval` 节点 `Rework` 耗时 `0`、重入/启动单跃迁停靠与熔断旁路补采、`session_id=Some` 且 `processing_ms==0` 非等待态墙钟兜底及人工 `approve` 反查 `session_id` 并禁用等待墙钟兜底）在 Run 终态（`completed` / `cancelled`；`failed` 为可恢复停泊态，不自动生成或刷新 `workflow_run_evals`，手动重算与复盘对 `failed` 返回 `runEvalNotTerminal`；前端 `src/features/agents/workflow-run/team-collab/use-workflow-run-eval.ts` 的 `isTerminalWorkflowRunStatus` 同步收紧为 `completed` / `cancelled`）由确定性规则引擎（`src-tauri/src/features/workflow/telemetry/run_eval.rs`、`src-tauri/src/features/workflow/telemetry/run_eval_scoring.rs`、`src-tauri/src/features/workflow/telemetry/run_eval_recommendations.rs`）自动计算并落库 `workflow_run_evals` 的 5 维流程评分（权重：交付结果 `delivery_outcome` 30%（门禁正常通过 60 / 人工兜底 25 + Issue `completed` 40 / `review` 25 / 其他或缺失 15 / `cancelled` 0；`failed` 或未解 `Failed` 10；`cancelled` 0）、控制流健康 `control_flow` 35%（分离 CR 自动返工与 `human_reject` 人工打回；单次自动返工不扣分，超 1 次每次 `-20`、`human_reject` 每次 `-20`、仅计 `circuit_breaker_tripped`、`node_failed`（无事件时兜底未解 `Failed` 节点）与 `gate_waiting(waitingReason IN ("agent_human", "invalid_reject_target"))` 的真异常每次 `-25`（剔除 `rework_limit_exceeded`、`approval_gate` 与 `require_confirm_after`））、错误恢复 `error_recovery` 15%（不再因返工扣分）、工具经济性 `tool_economy` 15%（去掉总调用数惩罚，仅按失败率）、交付完整度 `delivery_completeness` 5%（收窄至关键执行节点且排除人工兜底）；总分 `0..100`，准入线 `>= 80`）及结构化模板建议（保留 `DurationEfficiency` / `TokenEconomy` 枚举变体兼容历史 6 维 `dimensions_json` 读取）。建议生成经降噪与去重（抑制 `reject_to_node_id.is_some() && max_failed_calls < 3 && !has_failure && !is_rework_limit` 的正常 CR `rework`、收紧 `EnableRequireConfirmAfter` 高摩擦阈值至 `>= 5 || has_failure || is_rework_limit`、防止健康 CR 节点误推 `max_reworks == 0`、对照全局模板状态去重，并输出结构化元数据供前端双语渲染，Rust 侧零非注释中文）。`WorkflowRunEvalRecord` 含 `#[serde(default)]` 的 `auto_rework_count`、`human_reject_count`、`blocking_by_category` 与 `retroAdvice`（读取时聚合回填，零 SQLite migration；`retroAdvice` 由 `src-tauri/src/features/workflow/telemetry/run_eval_retro_advice.rs` 复用高摩擦遥测与异常判定计算 `shouldRecommend` 并严格跳过干净 Session 日志）。支持 `recalculate_workflow_run_eval` 按需重算（覆写保留同 `id` 推荐项的 `applied` / `applied_at`），且 Issue 迁入 `Completed` / `Cancelled` 事务提交后经 `refresh_terminal_run_evals_for_issue` 自动刷新关联终态 RunEval。采纳流程拆为只读 `preview_run_eval_recommendation` 与原子应用 `apply_run_eval_recommendation`：依托 `src-tauri/src/features/workflow/telemetry/run_eval_anchor.rs` 与 `src-tauri/src/features/workflow/telemetry/run_eval_anchor_config.json` 解析一级/二级/Markdown/`doc_tail` 锚点并统一等效短语去重与 `current_rounds.max(next_rounds)` 防降值，支持可选 `anchorId` / `instructionText`（校验 `runEvalInstructionSnippetEmpty` 与 `runEvalInvalidAnchor`）；前端经 `src/features/agents/workflow-run/team-collab/team-collab-run-eval-diff-dialog.tsx` 提供 Unified/Split Diff 预览、锚点切换与微调实时重算、防陈旧态与失败回滚，确认应用后仅原子更新全局 `workflow_definitions` 或 `agent_teams.max_dispatch_rounds`，绝不改写任何历史 `workflow_runs.snapshot_json`。展示位置上，`src/features/agents/workflow-run/team-collab-overview-panel.tsx`（`TeamCollabOverviewPanel`）经 `src/features/agents/workflow-run/team-collab/team-collab-feed-reconcile.ts`（`splitFeedAtRunCompletion`）将终态 `TeamCollabRunEvalCard` 固定锚定在 `run_finished` 完成点（无该事件时回退 `detail.run.finishedAt`）与验收期/合并冲突指令之间；`src/features/agents/workflow-run/team-collab/team-collab-run-eval-rec-item.tsx`（`TeamCollabRunEvalRecItem`）采用两段式布局，将 `.tf-eval-rec__applied-badge` 置于顶行左侧 `.tf-eval-rec__meta`。
_Avoid_: 在 Run 结束时调用外部 LLM 跑流程评分、沿用旧准入线或硬编码阈值、将单次正常 CR 自动返工或耗时/Token 计入扣分、把人工等待墙钟时长计入 `processing_ms`、在建议元数据硬编码非注释中文、绕过等效短语去重/防降值或 Diff 确认直接改写模板、覆写重算时丢失推荐项采纳态、通过采纳建议篡改历史 `snapshot_json`、把验收期或合并冲突协作指令渲染在终态 RunEval 评分卡上方

**环境级 Retro 复盘**（Environment-Level Retro）：
跨会话环境与规范取证工具（`generate_retro_report`，`0083_run_telemetry_eval_and_retro`）与终态单 Run 定向手动 Retro 能力。跨 Run 聚合入口保留在「工作室 → 工作流详情」（`StudioWorkflowDetail`），严格按高摩擦规则过滤目标 Session（`rework_triggered > 0`、`outcome IN ('failed','waiting_approval')`、`tool_calls_failed >= 3` 或 `processing_ms >= 300_000`），**跳过全部干净 Session 绝不打开其日志文件**；对命中的高摩擦日志每文件最多截取 80 行尾部/异常片段经 `redact_secret_text` 脱敏，按 `(pattern_key, target_hint)` 去重聚合至 7 个固定维度（`navigation`、`automation_checks`、`conventions`、`agents_md`、`tool_economy`、`gate_config`、`error_recovery`），并支持经 `launch_retro_deep_dive_session` 按需拉起独立单 Agent 深度复盘会话。执行页顶栏 `src/features/agents/workflow-run/team-collab/team-collab-header.tsx` 已移除常驻 `Retro 复盘` 按钮；单 Run 手动 Retro 整合至终态 `TeamCollabRunEvalCard`（`src/features/agents/workflow-run/team-collab/team-collab-run-eval-card.tsx` 内的 `TeamCollabRunEvalRetroSection`，`src/features/agents/workflow-run/team-collab/team-collab-run-eval-retro-section.tsx`），由 `launch_run_manual_retro`（`src-tauri/src/features/workflow/telemetry/run_eval_retro.rs`）按 3 级优先级识别目标开发节点（下游非跳过节点 `reject_to_node_id` 目标 > `ToolPermission::ReadWrite` > 末位非跳过 `agent` 节点）、拦截跨 Run 目标（`retroTargetNotInRun`），优先续接目标开发会话并发送脱敏只读英文分析提示词，不满足续接条件或续接失败时按 `force_new_session` / `missing_provider_session_id` / `non_json_display_mode` / `workspace_missing` / `issue_not_resumable` / `resume_failed` 回退至 `standalone_fallback` 在当前分支新开独立会话，成功后广播 `agent-session-list-changed`（`reason = "session_started"`）。
_Avoid_: 自动在后台读取干净 Session 日志、在未脱敏情况下展示或传递日志文件密钥原文、在执行页顶栏保留常驻单 Run Retro 按钮、跨 Run 续接非目标会话、混用 Run 级自动评分与环境级手动取证入口
