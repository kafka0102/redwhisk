# Agent 开发通用规则

## 目标

本文档收敛为后续 Agent 开发可直接引用的通用规则。

当规划文档与当前代码不一致时，以当前代码事实为准。特别是：实体 `id` 当前使用 SQLite `INTEGER` / TypeScript `number`，时间字段当前使用 Unix epoch milliseconds / TypeScript `number`，不是字符串 ID 或 ISO 字符串。

## 代码事实基线

当前项目是单仓库 Tauri 桌面应用：

- 前端：React 19、TypeScript、Vite、Vitest、ESLint、Prettier、Tailwind CSS 4。
- 桌面核心：Tauri 2、Rust 2021、`rusqlite`、`portable-pty`。
- 包管理：`pnpm`，当前不使用 Turbo 或多 package workspace。
- 数据库：SQLite migrations 位于 `src-tauri/migrations/`，结构化业务状态由 Rust 后端 读写。
- 前后端边界：Tauri command + Tauri event；不引入 HTTP REST/GraphQL。
- Agent 会话：按 **Session 展示形式快照**（`displayMode`）分流——`json` 时 Codex 走 `codex app-server` JSON-RPC、Claude 走 `claude -p --output-format stream-json`，由 Rust 后端归一化为结构化事件流，前端用消息流与底部 composer；`tui` 时经 descriptor 构造交互式 CLI，走 `PtySessionManager` + xterm Agent TUI 会话视图（见 ADR-0022）。PTY + xterm.js 还用于 project terminal 等真正交互式终端；**json 快照不得**使用 PTY/xterm 作为 Agent 主渲染。

## 目录边界

前端按 feature / workbench surface 组织：

- `src/app/`：应用入口（`src/app/app.tsx`）、窗口 surface 分流（`src/app/app-surface.ts`）与单窗口主工作台壳层（`src/app/single-window/`）。
- `src/features/project/`：Create Project Dialog、项目详情表单与 Project command wrapper。
- `src/features/issues/`：Issues Activity、Issue Dialog、Run Prompt、Completion、Summary。
- `src/features/agents/`：单窗口 Sessions 视图、跨项目通知、结构化消息流、composer 输入框、Session Side Panel。
- `src/features/settings/`：统一设置页（`UnifiedSettingsActivity`）、通用偏好、项目管理、Agent Profile/Skill/Label 面板及 Settings command wrapper。
- `src/features/terminals/`：Project Terminal、终端配置和快捷命令。
- `src/features/app-update/`：应用版本检测与更新提示 badge、Release 外链引导。
- `src/features/changes/`：Changes Activity，工作区变更条件轮询与渲染。
- `src/features/code/`：Code Workspace Activity，代码工作区外壳与文件树。
- `src/shared/commands/`：Tauri command client、统一 command error 处理。
- `src/components/ui/`：基础 UI primitive。
- `src/shared/{i18n,layout,paths,styles,audio,tauri-event,workspace}/`：i18next 实例与 locale、布局工具、路径解析、全局 token、通知音效、Tauri event hook 封装、跨 feature 工作区渲染件；另有 `monaco-editor-setup.ts`、`toast.ts` 两个散文件。

Rust 按 command adapter、feature service、repository、类型和外部能力分层：

- `src-tauri/src/commands/`：仅保留 `core_commands.rs`（全局命令如 `initialize_local_data`）；业务命令 adapter 落在 `features/<feature>/commands.rs`（见下「feature 内部目录约定」），只做参数承接、状态注入和错误映射，不承载业务状态机。
- `src-tauri/src/features/`：业务 service、状态流转、事务编排。
- `src-tauri/src/db/`：连接、migration、repository 和 SQL 映射。
- `src-tauri/src/types/`：跨边界 DTO、状态枚举和 command error。
- `src-tauri/src/agent/`：Codex/Claude provider、command 检测、PTY session 管理和结构化事件广播。
- `src-tauri/src/agent_skill/`：全局与项目级 skill 扫描、索引和刷新。
- `src-tauri/src/git/`：Git status、HEAD、operation state 检测。
- `src-tauri/src/logging/`：后端关键操作日志。

不得把领域逻辑塞进泛化 `utils`。当前已有 `src/lib/utils.ts` 仅作为轻量 class 合并工具使用，新增共享逻辑必须放入有明确领域语义的模块。

### feature 内部目录约定（后端）

每个 `src-tauri/src/features/<feature>/` 目录遵循统一布局：

- `mod.rs`：声明子模块，对外仅 `pub use service::<Service>`。
- `service.rs`：业务编排主文件（struct + 主 `impl`），声明事务边界、调 repository，不直接写 SQL。
- `commands.rs`：Tauri command adapter，注册到 `lib.rs` 的 `generate_handler!`；只做参数承接、状态注入、错误映射。
- 按职责聚簇的子模块文件（如 `launch.rs`、`timeline.rs`、`validation.rs`、`archive.rs`、`attachment.rs`、`log_path.rs`、`registry.rs`、`workspace.rs` 等），通过 `mod.rs` 聚合。
- 强相关的多文件可聚簇为子目录（如 `features/issue/completion/`、`features/agent_session/lifecycle/`、`features/app_update/{service,github,version}.rs`）。

不得跨 feature 引用对方私有子模块；跨 feature 复用走 `pub use` 或横切模块（`db/`、`agent/`、`git/` 等）。

### 后端分层与 SQL 边界

后端按 command adapter、feature service、repository 分层，SQL 归 repository，事务编排归 service（详见 [ADR-0014](../adr/0014-service-repository-sql-boundary.md)）：

| 层 | 允许 | 禁止 |
| --- | --- | --- |
| `commands/`、`features/*/commands.rs` | 参数校验、调 service、错误映射 | 碰 `rusqlite`、碰文件系统 |
| `features/<feature>/service` | 业务编排、事务边界声明、调 repository | 直接 `prepare` / `execute` / 裸 SQL |
| `db/` repository | 所有 SQL、行 ↔ record 映射、单表与跨表事务 | 业务判断、文件 IO |

service 通过统一入口开 `Transaction`，把 `&Transaction` 传给 repository 的 `*_in_transaction` 方法；`repository.connection()` 仅用于开事务或读 data_dir，不得用于 `prepare`。ADR-0014 的 P2（SQL 全面收敛）尚未完成，存量 service 仍有直连 SQL；新代码必须遵守上述边界，不得新增 service 直连 SQL。

### `shared/` 与 `lib/` 边界

- `src/shared/`：放跨 feature 真实复用的非业务件，包括跨边界 command client、i18n、全局 token、布局工具、Tauri event hook、工作区渲染件、通知音效。仅当有第二个 feature 真实复用时才入 `shared/`，不得为预期复用提前下沉。
- `src/lib/`：仅放与领域无关的纯工具（当前仅 `utils.ts` 的 `cn()`），不得扩充承载领域逻辑。
- feature 私有件（UI、hook、工具）留在对应 `src/features/<feature>/` 内。

## 前端文件复杂度与组件化

前端实现必须控制单文件复杂度，避免单个文件承载过多职责。本节是 [前端大型组件拆分规则](./frontend-large-component-splitting-rules.md) 的原则入口，行数阈值（常规 `500` / 编排容器 `800` / 硬上限 `1000`）与棘轮门禁细节以专项文档为准。

必须遵守：

- 新增或修改前端功能时，若目标文件接近或超过专项规则阈值，须优先按职责抽离为子组件、hook、领域模块或轻量类型定义，而非继续追加功能。
- 页面级容器（`*-activity.tsx`、`app.tsx`）只负责编排、数据流衔接与少量状态协调；可复用 UI、业务片段、表单区块、列表项、Dialog、Inspector、Toolbar 等提取为独立组件。
- 拆分组件时保持既有目录边界：feature 私有组件留在对应 `src/features/**` 内，跨 feature 真实复用才放入 `src/components/ui/` 或 `src/shared/`。
- 每次改动前端源码后通过 `bash scripts/check-frontend-gates.sh` 执行门禁（底层调用 `scripts/check-frontend-file-size.sh` 与 `scripts/frontend-file-size-allowlist.txt`）；已登记白名单只允许缩小，**不得把新建文件放入白名单**。

例外要求：

- 不得为满足行数限制做无语义的机械拆分；拆分后的模块必须有清晰职责，并降低状态或渲染逻辑的理解成本。
- 如确有特殊原因需突破阈值，必须在最终回复或提交说明中明确说明原因、风险，以及后续拆分建议。

## 后端 Rust 文件复杂度

后端 Rust 实现必须控制单文件复杂度，避免单个 `.rs` 文件承载过多职责。本节是 [后端 Rust 大文件拆分规则](./backend-large-file-splitting-rules.md) 的原则入口，行数阈值与拆分边界以专项文档为准。

必须遵守：

- 常规 `.rs` 文件原则上不得超过 500 行；编排主文件（`features/*/service.rs`、`features/*/commands.rs`）不得超过 800 行；任何文件硬上限 1000 行。
- 新增或修改 Rust 功能时，如果目标文件接近或超过上述阈值，必须优先按职责聚簇拆分为同 feature 下的子模块，而不是继续追加代码。
- 每次改动 Rust 后运行 `bash scripts/check-rust-gates.sh`（见 `AGENTS.md` §5）。包含的检查和顺序以该脚本 `--help` 为准。其中格式检查只看本次改动的源文件是否已 `rustfmt --edition 2021`。文件大小门禁只在临时副本上按 `rustfmt --edition 2021` 数行，不能代替格式检查，也不要绑在 `cargo check` 后面。越界且未在 `scripts/rust-file-size-allowlist.txt` 登记的文件会让脚本非零退出，任务不算完成。编译检查只覆盖正式构建会编译的库和二进制，不打包；口径见下文「测试与验证规则」。

例外要求：

- 现有存量超阈值文件已登记进白名单，作为待拆分 backlog；登记行数是上限，长过登记值即违规。改动这些文件时应顺手按专项文档边界拆分，并在拆分后从白名单移除对应条目。
- 不得为满足行数限制做无语义机械拆分；不得把新建文件塞进白名单以规避门禁（脚本会报错）。
- 如确有特殊原因需要让单文件超过阈值，必须在最终回复或提交说明中明确说明原因、风险与后续拆分建议。

## 数据与状态规则

SQLite 是核心业务状态的事实来源，React 不直接读写 SQLite。

必须遵守：

- SQLite 表名使用 `snake_case` 复数名词，例如 `projects`、`issues`、`agent_sessions`。
- 主键统一为 `id INTEGER PRIMARY KEY`；外键统一为 `{entity}_id INTEGER`。
- 时间列统一以 `_at` 结尾，类型为 `INTEGER NOT NULL`，保存 Unix epoch milliseconds。
- 跨 Tauri 边界时字段名使用 `camelCase`，TypeScript 中 ID 和时间字段为 `number`。
- SQLite 内部 payload 字段使用 JSON 字符串列，例如 `payload_json`、`changed_files_json`。
- 新增状态变更时，必须同步写入对应审计记录：`IssueAction`、`SessionEvent` 或 `CompletionAttempt`。
- 给 `agent_sessions` 增加列时，补一条往返测试：写入只可能出现在该列的值，再经 `list_by_project_id` 与 `find_by_id` 读回同一值。`SELECT` 把新列放在语句末尾，与 `row.get` 下标对齐。
- SQLite 多状态部分索引（partial index）谓词使用 `col = 'a' OR col = 'b'` 而非 `col IN ('a', 'b')`，并用 `EXPLAIN QUERY PLAN` 逐状态验证索引命中（SQLite 3.51.0 下 `IN` 列表可能退化为全表扫描）。

禁止：

- 前端直接把 Issue 或 Agent Session 设置为 `running`、`review`、`completed`、`closed`。
- 绕过 Rust 后端 修改 SQLite。
- 用空字符串表达缺失值；缺失值使用 `null`，空集合使用 `[]`。
- 添加与当前状态机冲突的新状态值。

## 状态枚举

当前核心状态值以代码枚举和 migrations 为准：

- Issue：`backlog`、`running`、`review`、`completed`。
- Agent Session：`running`、`closed`、`crashed`、`stopped`。
- Attention：`none`、`requested`。
- Agent Profile scope：`project`、`global`。
- Agent type：以 `src-tauri/src/types/agent_profile.rs` 的 `AgentType` 枚举为准（含 `codex`、`claude`、`opencode`、`grok`、`deepseek`、`antigravity`）。
- Issue Completion Phase：`detecting_workspace`、`prompting_dirty_decision`、`auto_committing`、`confirming_continue_after_commit`、`reconciling_worktree`、`confirming_worktree_cleanup`、`completed`、`cancelled`、`blocked`。

`review` 是 Issue 状态，不是 Agent Session 状态，也不是 Agents list 分组。`stopped` 表示应用重启后无法恢复原运行中会话；`crashed` 表示 provider/PTY 进程异常退出。完成流程不再使用 `Completion Policy`，详见 [Worktree 与 Git 生命周期](./worktree-git-lifecycle.md)。

## Command 与错误约定

Tauri command 是业务动作入口，命名使用 `snake_case` 动词短语，例如 `create_project`、`start_agent_session`、`mark_issue_review`。前端 wrapper 使用 `camelCase`，并统一通过 `invokeCommand` 调用。

Command 成功返回显式 DTO。复杂列表返回对象包装数组，例如：

```ts
interface IssueListResponse {
  issues: IssueRecord[];
}
```

Command 失败必须返回统一错误结构：

```json
{
  "code": "ISSUE_VALIDATION_FAILED",
  "message": "只有运行中的 Issue 可以标记待验收。",
  "details": [
    {
      "@type": "IssueStatus",
      "issueId": 1,
      "status": "backlog"
    }
  ]
}
```

错误码来自 Rust `CommandErrorCode`，序列化为 `SCREAMING_SNAKE_CASE`。`details` 可选；存在时每项必须包含 `@type`。

新增 command 时必须同时完成：

- Rust input/output DTO，使用 `#[serde(rename_all = "camelCase")]`。
- Rust command adapter 注册到 `tauri::generate_handler!`。
- 前端 command wrapper 和 TypeScript 类型。
- 至少一个成功路径测试和一个失败路径测试。

当前项目尚未落地 Rust DTO 自动生成 TypeScript 的流水线。新增或修改跨边界 DTO 时，必须手动同步 Rust 类型与前端类型，并用 command client 测试或 feature 测试覆盖关键字段。

## Event 与终端通道

Tauri event 只表示事实发生或终端输出，不发起业务写入。事件名使用 kebab-case，例如 `agent-session-terminal-output`、`agent-session-stream-event`。

事件 payload 必须包含定位实体的 ID，例如 `projectId`、`sessionId`、`issueId`。

当前存在两条并列通道，按 session 类型分流：

- `agent-session-terminal-output`：承载 PTY 原始字节流，仅用于 project terminal 等真正交互式终端。
- `agent-session-stream-event`：承载 Codex 或 Claude session 的结构化 Agent 事件流（`AgentStreamEvent`），由 Rust 后端 归一化 provider 输出后广播。

终端输出规则：

- PTY 原始输出继续写入 session log 文件。
- project terminal 的 xterm 主渲染使用实时输出事件与 restore 结果，不再以轮询日志尾部作为主路径。
- `read_agent_session_terminal` 只适合作为非活跃 PTY Session、Open Log 或诊断降级路径；结构化 Agent session 改用 `read_agent_timeline` 拉结构化历史。
- 前端不得重放截断 ANSI 日志作为 Codex TUI 恢复方案。
- **json** 快照的 Agent session 不得使用 PTY/xterm 链路；其输入走 `send_agent_message`，输出走 `agent-session-stream-event`。**tui** 快照必须使用 Agent TUI 会话视图（xterm + 终端 transport），不得混用 structured composer / 权限卡。
- Inspector、Dialog、Header 操作不得卸载当前 xterm 或结构化消息流。

## Issue 与 Agent Session 流程规则

新建与生命周期规则（[ADR-0064](../adr/0064-standalone-session-creation-and-auto-title.md) 取代 [ADR-0024](../adr/0024-agent-session-must-link-issue.md) 中禁止无 Issue 新建的限制；术语见 `CONTEXT.md`「独立 Agent Session」）：

- **双路径新建**：支持从 `backlog` Issue 启动关联会话（`start_agent_session`），也支持通过 `start_standalone_agent_session` 创建不关联 Issue 的独立 Agent Session。
- **独立 Session 能力**：独立 Session（含历史 `issue_id IS NULL` 记录）共用列表查看、消息/TUI 交互、resume、`switch_agent_session_display_mode`、标题自动捕获与用户手动锁定、独立完成归档（`complete_standalone_agent_session`）与删除路径。

启动 Issue 关联 Agent Session：

- 只能从 `backlog` Issue 启动。
- 一个 Issue 最多关联一个 Agent Session。
- 只有 provider 进程/PTY 成功启动后，Rust 后端 才创建 Agent Session，并把 Issue 改为 `running`。
- 启动失败时 Issue 保持 `backlog`，不得创建有效 Agent Session。

Review 阶段：

- 只有 `running` Issue 且存在运行中关联 Session 时，才能标记 `review`。
- 标记 `review` 后 Agent Session 仍保持 `running`。
- 用户在 review 中继续输入修正要求时，不得把 Issue 退回 `running`，也不得创建第二个 Session。

异常状态：

- provider/PTY 异常退出时 Agent Session 进入 `crashed`。
- 应用重启后无法恢复原运行中会话时进入 `stopped`。
- `crashed` / `stopped` 不会让关联 Issue 自动完成，UI 必须提供事实性提示和日志/诊断入口。

Completed：

- `completed` Issue 不提供 `Run`、`Reopen`、重新完成或重新运行主路径。
- 复盘入口是 Summary 和 Open Log。
- 日志路径缺失或文件不存在时必须显示明确错误。

## Completion 与 Git 安全边界

完成流程统一以实际执行路径、未提交改动与 worktree 所有权决策，不再使用旧的 `manual` / `agent_auto_commit` policy。必须遵守：

- 应用不得执行 `git add .`，不得静默提交全部改动。
- 自动提交只能向关联 Agent 注入明确 completion prompt，再由 Rust 后端 检测 Git 结果；prompt 必须要求验证及验证后的 `git status --short` 检查。
- 若验证命令改写了当前 Issue 相关文件，必须在同一次提交中处理；无关文件必须先回退。
- 检测到 Git operation、dirty workspace、外部 worktree 或 rebase/合并失败时，必须进入对应的确认或阻断流程，不得静默完成。
- 仅 RedWhisk 所有的 worktree 可被应用自动清理。

阶段和用户动作详见 [Worktree 与 Git 生命周期](./worktree-git-lifecycle.md) 与 [领域状态机](../domain/state-machine.md)。

## UI 与 UX 规则

RedWhisk 是本地桌面开发工具，不是 SaaS 管理后台或营销页面。

必须遵守：

- 主工作台壳层、顶栏项目选择器（`ProjectScopePopover`）与左侧 `SingleWindowActivityBar` 视图切换以 `src/app/single-window/` 与 [项目代码地图](./project-map.md) 为准；无项目时仍在主工作台壳层内展示引导空态与添加项目入口。
- 顶栏项目选择下拉（`ProjectScopePopover`）与更新提示徽标属于窗口顶部通栏 `SingleWindowHeader`（`src/app/single-window/single-window-header.tsx`），不属于内容区 Header。
- 左侧 `SingleWindowActivityBar`（`src/app/single-window/single-window-activity-bar.tsx`）分割线下方紧跟唯一设置入口 `settings`（`Bolt` 图标），打开统一设置页 `UnifiedSettingsActivity`（`src/features/settings/unified-settings-activity.tsx`），不再拆分为底部全局设置按钮与项目级设置两套入口。
- `sessions` 视图使用左中（可选右栏）布局：左侧跨项目 `SingleWindowSidebar`（支持 `+` 新建独立 Session 草稿 `SingleWindowDraftView`），中间 `SingleWindowSessionsPane`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）按 **Session 展示形式快照** 选择主区——`json` 为结构化 Agent Session View（消息流 + 底部固定 composer）；`tui` 为 Agent TUI 会话视图（交互式 xterm，输入直达 PTY）。
- composer 的模型 / Think / modes 等 UI 能力位以 `list_agent_models.capabilities`（`descriptor.ui_capabilities()` 投影）为唯一来源；前端不得维护按 agentType 的静态能力双表。
- Settings 页面外层布局遵守 [Settings 页面布局规范](./settings-page-layout.md)。
- 基础视觉使用 `src/shared/styles/tokens.css` 的 token；不要局部重新发明字体、圆角、焦点和色板体系。
- 前端交互控件默认使用 `src/components/ui/` 下的 shadcn 组件；除非存在明确的语义、可访问性或第三方集成需要，不新增手写基础按钮、输入框、选择器、菜单、对话框等控件。
- 选项下拉必须使用 `src/components/ui/select.tsx` 的 shadcn `Select`（与项目设置「工作树路径」同一组件）。触发器和弹出层都走该组件，不要用原生 `<select>` / `<option>`，避免系统原生菜单样式。
- 页面和 feature 代码应组合 shadcn 组件完成界面，不在单个页面里为基础控件重复编写大量局部样式。若 shadcn 默认样式与 RedWhisk 设计差异较小，优先接受默认样式；若差异较大，应在主题 token、全局样式或 `src/components/ui/` 组件层统一覆盖。
- 图标优先使用已有 `lucide-react`。
- 核心状态不能只靠颜色表达，必须有文本或可访问 label。
- Dialog 打开后焦点进入 Dialog，关闭后回到触发控件；`Esc` 关闭最上层 Dialog/Inspector。
- `Enter` 在 Dialog 中提交主动作；在 composer 中提交消息，`Shift+Enter` 换行；在 project terminal 的 xterm 中原样传给终端。
- `prefers-reduced-motion: reduce` 下必须禁用或显著收敛非必要动画。
- 执行类前端操作调用后端 command 失败时，应统一使用 `src/components/ui/alert-dialog.tsx` 的 `AlertDialog` 或 `src/components/ui/use-alert-dialog.tsx` 的 `useAlertDialog` 展示错误信息。典型场景包括状态切换、标记完成、删除、启动/停止、确认/审批等由按钮或菜单触发的业务动作；错误类型使用 `error`，头部显示红色错误图标、错误文本，底部使用主色调“知道了”确认按钮。
- 表单类操作保留表单内原有错误展示方式，包括创建/编辑表单提交、字段校验、附件选择、表单内加载失败等需要与具体输入区域关联的错误，不应强制改为全局 AlertDialog。
- 原先渲染在页面或窗口下方的红色执行类错误信息（例如 `issues-status`、`agents-session-status-stack` 这类操作失败提示）新增或修改时应迁移为 AlertDialog；页面上方的非表单执行类错误可按上下文酌情迁移，加载态或诊断态错误不属于强制迁移范围。

禁止：

- 新增营销式 hero、渐变装饰、大圆角卡片墙、彩色阶段柱或管理后台式重型组件库。
- 在 feature 页面中绕过 shadcn 组件，直接用原生标签和散落 class 重做通用控件。
- 用原生 `<select>` 做选项下拉。已知例外只有 Quill 工具栏：`src/components/ui/rich-text-editor.tsx` 的 `select.ql-header`，Quill 只认这个原生 select。新增例外必须在规则和调用处同时说明原因。
- 在 **json** 快照会话上另起 xterm 或独立输入框绕过 composer；json session 的输入必须经底部 composer 与 `send_agent_message`。也禁止在 **tui** 快照会话上叠 structured 权限卡 / composer 双轨。
- Header 无关联 Issue 时显示 `No linked issue`。
- Inspector/Dialog 打开关闭导致 xterm 或结构化消息流重建。

## 结构化消息流渲染链（JSON 模式）

改消息流里的卡片、工具卡或链接交互时，先按这条链定位；它横跨 `agents/` 根目录、`session-pane/` 与 `message-stream/`，逐层读源码比按组件名搜索快。

| 层 | 文件 | 职责 |
| --- | --- | --- |
| Activity | `src/features/agents/single-window/single-window-sessions-pane.tsx` | `useSessionWorkspaceCache` 持有右侧栏与「打开文件」能力（`openFilePathForSession`），并配合 `src/features/agents/single-window/use-single-window-session-actions.tsx` 构造每个缓存 session 的 `SessionWorkspaceEntry` |
| 实例池 | `session-pane/agents-session-pane.tsx` | 常驻渲染所有已缓存 session 的 `SessionWorkspacePane`，非当前 session 用 `hidden` 切换（不得卸载） |
| 每 session 外壳 | `src/features/agents/session-pane/session-workspace-pane.tsx` | 按 `displayMode` 分流：`displayMode !== "tui"` 一律走本文件内部未导出宿主组件 `JsonSessionWorkspaceHost`——由其调用 `useAgentMessageStream`（传 `readOnly: completed`），把 `stream` 与 `readOnly`、`isCompletedSession` 等 props 传给 `AgentSessionView`（`AgentSessionViewProps` 不含 `verifyFileLinks`），并按 `verifyFileLinks: completed` 自行组装 `SessionFileLinks` 连同 `stream.state` 传给 `SessionSubagentTabView`、同步 `subagents`；仅 `displayMode === "tui"` 完成态渲染 `AgentTuiArchiveMarkdownView` 并清空 `subagents` |
| Session 视图 | `src/features/agents/session-pane/agent-session-view.tsx` | 主工作台链路直接复用外层下传的 `props.stream`（跳过内部 hook）；仅在未传入 `props.stream` 的独立调用场景才内部调用 `useAgentMessageStream`（与直接自包含调用的 `AgentMessageStream` 并存；`src/features/agents/message-stream/use-agent-message-stream.ts` 在 `readOnly` 为 `true` 时停订实时流，运行态切为只读完成态时清除旧缓存及 `logOffset` 并无游标全量重调 `readAgentTimeline`）。内部按 `isReadOnly` 为主消息流组装 `SessionFileLinks`（置 `verifyFileLinks: isReadOnly`）传给 `AgentMessageStreamView`，只读态隐藏权限卡与 `AgentComposer`（零冗余横幅） |
| 消息流渲染 | `src/features/agents/message-stream/agent-message-stream.tsx` → `src/features/agents/message-stream/agent-message-cards.tsx` | `AgentMessageStreamView` 纯渲染 `state`（滚动 / 空态 / 运行指示），`AgentMessageStream` 为独立/测试用的自包含包装（内部调用 `useAgentMessageStream`）；卡片层按 entry kind 分发，工具卡正文在 `src/features/agents/message-stream/tool-call-detail.tsx`，文件路径渲染由 `src/features/agents/message-stream/tool-path.tsx` 的 `ToolPath` 承接并在 `verifyFileLinks` 开启时按存在性降级 |
| 文本渲染 | `src/features/agents/message-stream/agent-markdown.tsx` | react-markdown：链接三态（外链 / 工作区文件 / 原文；启用 `verifyFileLinks` 时本地链接同样经存在性探测降级文本）、行内代码路径、围栏代码交 `src/features/agents/message-stream/message-code-block.tsx` |

必须遵守：

- **跨层能力用单一稳定对象透传**：`SessionFileLinks` 分别由 `src/features/agents/session-pane/session-workspace-pane.tsx` 内部宿主组件 `JsonSessionWorkspaceHost`（以 `verifyFileLinks: completed` 供 `SessionSubagentTabView`）与 `AgentSessionView`（以 `verifyFileLinks: isReadOnly` 供主消息流 `AgentMessageStreamView`）用 `useMemo` / `useCallback` 一次组装后下传；`AgentSessionViewProps` 本身不接收 `verifyFileLinks`。这条链上的 `SessionWorkspacePane` / `AgentSessionView` / `AgentMessageStreamView` / `AgentMessageCards` 都是 `memo` 且常驻实例池，每次渲染新建对象会让流式消息整体重渲染。
- **每 session 绑定只做一次**：`workspaceCache.openFilePathForSession` 与会话无关、身份稳定；绑定 `sessionId` 的位置固定在上述两处组装点（`src/features/agents/session-pane/session-workspace-pane.tsx` 内部宿主与 `AgentSessionView`），不在更下游包新回调。
- **文本里的路径分类是纯函数**：`src/features/agents/message-stream/session-file-links.ts`（链接三态与相对化，`verifyFileLinks` 默认缺省/`false`，仅完成态置 `true` 触发本地 Markdown 链接与 `ToolPath` 探测并在 worktree 已删时静默降级为纯文本）、`src/features/agents/message-stream/inline-code-kind.ts`（行内代码语法判定）、`src/features/agents/message-stream/use-workspace-file-existence.ts`（存在性探测，只在 effect 发 IPC）。文件可点一律走工作区 Tab `SessionFileViewer`，不走浏览器新标签或编辑器 URI；`agent-attachments/{sessionId}` 附件图片读取不依赖 `workspacePath`。
- **同 `sessionId` 多 keep-alive 宿主单写者上报**：当同一 `sessionId` 在多个 keep-alive 宿主（如 `src/features/agents/workflow-run/team-collab/team-collab-live-slot-body.tsx` 中活跃 JSON 节点的内部未导出组件 `LiveJsonStreamSlot` 与成员 Tab 下的 `AgentSessionView`）并行挂载 `useAgentMessageStream` 时，外层汇总回调（如 `onSessionSubagentsChange`）须收口到唯一写者（活跃 JSON 节点处于实时流托管期间，`src/features/agents/workflow-run/use-workflow-bridge-actions.tsx` 向同 `sessionId` 成员 Tab 下传 `undefined`）；且上报 effect 须同时守卫 `state.isInitialized` 并对已上报引用做去重，防止隐藏未水合空态或 `isActive: false -> true` 重激活同帧尚未完成追赶的旧快照覆写活跃流状态。
- 消息文本是不可信 Markdown：无法解析的链接渲染原文、不透出原始指令；不在前端解析符号链接。

## 完成回看

完成态（已完成 Issue 关联 Session 与 `isCompletedStandaloneSession` 独立 Session）按 `displayMode` 分流主区渲染：

- **JSON 完成态**（`displayMode !== "tui"`）：主区由 `src/features/agents/session-pane/session-workspace-pane.tsx` 的内部未导出宿主组件 `JsonSessionWorkspaceHost` 调用只读模式 `useAgentMessageStream`（传 `readOnly: completed`，完成态为 `true` 时停订 `subscribeAgentSessionStream`，运行态切为只读完成态时清除旧缓存及 `logOffset` 并无游标全量重调 `readAgentTimeline`，同时兼容历史 3 类纯文本 JSON 归档），向 `AgentSessionView` 下传 `stream` 与 `readOnly` / `isCompletedSession` 等 props（`AgentSessionViewProps` 不含 `verifyFileLinks`），并自行按 `verifyFileLinks: completed` 构造 `SessionFileLinks` 连同 `stream.state` 下传给中区只读 `SessionSubagentTabView`；主消息流由 `AgentSessionView` 直接复用 `props.stream` 并按 `isReadOnly` 构造 `SessionFileLinks`（置 `verifyFileLinks: isReadOnly`）交 `AgentMessageStreamView` 渲染结构化 `.jsonl` 归档，同时自动隐藏 `AgentComposer` 与 `.agents-session-view__permissions` 权限审批卡（不设冗余只读提示横幅），保留 `WorklogGroupCard` 折叠与按 `logOffset` 懒展开、已结算思考块、`UserMessageBubble` 复制、内联图片与 `agent-attachments/{sessionId}` Lightbox、右侧「子代理」及中区只读 `SessionSubagentTabView`，并在 `verifyFileLinks` 开启时于 worktree 已删场景将本地文件链接、行内代码路径与 `ToolPath` 静默降级为纯文本。
- **TUI 完成态**（`displayMode === "tui"`）：主区直接展示归档视图 `src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx`（由 `.completed-session-review__surface` 撑满高度并保持滚动位置），将带逐行 `›` 的 TUI 归档画成用户卡与助手卡（规则见 [ADR-0055](../adr/0055-tui-archive-user-prompt-marker-for-review-cards.md)），并清空 `subagents`。

主区标签栏不再提供切入只读终端的切换按钮；用户可在右侧「会话信息」卡片查看/复制 `Agent 会话 ID`，并通过标题栏「打开原始会话」按钮（`open_original_agent_session`）在中间工作区新开可关闭的临时交互终端 Tab（见 [ADR-0070](../adr/0070-open-original-agent-session-tab.md)），同时保留 Issue 详情页「查看回看」（`viewReplay`）跳转入口。未完成 Session 继续使用运行态 `AgentSessionView` / `AgentTuiSessionView`。

## Agent provider 接入边界

### 新增 AgentType 门禁

扩展 `AgentType`（Rust 枚举 / 前端 TS 联合类型 / SQLite CHECK）时，**禁止只改枚举本身**。漏同步 repository 解析会导致 Sessions 视图 `list_agent_sessions` 对已落库会话抛 `rusqlite::Error::InvalidQuery`（界面文案常为「Agent Session 启动失败。 Query is not read-only」），表现为「用新 agent 跑过一次后 session 列表全挂；删 session / 回 backlog 后恢复」。

**唯一持久化字符串表**：`AgentType::as_db_str` / `AgentType::from_db_str`（`src-tauri/src/types/agent_profile.rs`）。

| 必改面 | 说明 |
| --- | --- |
| `AgentType` 枚举 + `as_db_str` / `from_db_str` | match 必须穷尽；**不得**在 `db/*_repository.rs` 再写第二份 `"codex"/"claude"/…` 映射 |
| SQLite migration CHECK | `agent_profiles.agent_type`（及任何引用该枚举的 CHECK）与 `as_db_str` 字面量一致 |
| 前端 `AgentType` / DTO | `src/` 与 Rust serde 命名一致（`opencode` 等特例与 `#[serde(rename)]` 对齐） |
| `AgentProviderDescriptor` + `descriptor_for` | 新 provider 能力与命令 snapshot；见 [Agent Provider 协议](./agent-provider-protocol.md) |
| `provider_factory` / lifecycle 分流 | 未支持的 displayMode 组合必须明确失败，不可静默 |
| 播种 / 预览 / skill 根 | settings 内置 seed 顺序、`builtin` 默认值、skill scanner 归属（若适用） |
| 回归测试 | **至少**覆盖：`from_db_str`  round-trip；`list_by_project_id`（或等价 list）在含新 `agent_type` 的 session 行上成功（禁止再只测 profile 读写） |

完成判定：存在新 `agent_type` 的 session 时，`list_agent_sessions` 不得因未知类型失败；未知 DB 字面量仅在该行映射失败，错误须可追溯到类型解析而非笼统「启动失败」（调用方可继续用 `InvalidQuery` 等，但根因必须是「漏同步 from_db_str」类变更）。


Codex 与 Claude 的 **json** session 走结构化 provider，不走 PTY；**tui** session 走交互式 PTY（见 [ADR-0022](../adr/0022-display-mode-runtime-transport.md) 与 [Agent Provider 协议](./agent-provider-protocol.md)）。职责边界如下：

- Rust 后端负责按 session 快照分流：json 时 spawn structured provider、协议分发，并把 provider 私有输出归一化为 `AgentStreamEvent` 后广播；tui 时经 `AgentProviderDescriptor::build_tui_command_snapshot` 构造交互式命令并由 `PtySessionManager` 管理进程生命周期。
- Codex 通过 `codex app-server` 的 NDJSON JSON-RPC 接入，维护 `threadId`、`currentTurnId`、待审批权限请求和 `seq`/`epoch` 游标；模型与 effort 经 `turn/start` 透传，token 用量来自 `thread/tokenUsage/updated`。
- Grok 走 `grok agent stdio`（ACP JSON-RPC 2.0 长驻）。它把审批作为**阻塞式反向请求** `session/request_permission` 发出，客户端必须写回结果，否则整轮永久挂住（现场：`permission_requested` 之后再无输出，会话永远停在 running）。归一与写回规则见 [Agent Provider 协议](./agent-provider-protocol.md)「ACP 反向请求（Grok / DeepSeek）」。
- json 会话里子智能体状态或拉起记录对不上时，先读本机 rollout，再看 RedWhisk runtime jsonl。runtime jsonl 只保留映射后的事件；`map_thread_item` 不认识的 `item.type` 不会出现。rollout 在 `~/.codex/sessions/**/rollout-*<threadId>.jsonl`（也认 `profiles/*/sessions/**`）。父会话的 `threadId` 取 runtime 日志的 `thread_started`，这份 rollout 只对拉起和 `completed`。花名册里停在 `running` 且等于该 `threadId` 的项，到子 rollout 里找 `SubAgentActivity` 且 `kind` 为 `interacted`、`agent_thread_id` 等于该 id 的记录。对照 `src-tauri/src/agent/codex_app_server/thread_item.rs` 与 `subagent_activity.rs`。
- Claude 通过 `claude -p --output-format stream-json` 的单向 NDJSON 接入，每轮进程结束后以 session ID 恢复；它没有等价的 JSON-RPC 审批请求。
- 附件（图片/文件）先落盘到 app data dir，再以本地路径随 provider 输入传递；不内联文件字节。
- 前端只发统一 command，不能把 Codex 私有字段或权限模型当成所有 provider 的契约。详情见 [Agent Provider 协议](./agent-provider-protocol.md)。

## Agent Profile 与 Settings 规则

当前代码事实中，Agent Profile 使用同表 scope 模型：

- `agent_profiles.scope` 为 `project | global`。
- Project 级 profile 用 `project_id` 关联 Project。
- 全局与每个 Project 的未删除 Agent Profile 分别最多 30 个；同一 Project 理论最多使用 30 个全局配置加 30 个项目配置。
- 当前 migrations 已移除早期 `project_agent_overrides` 表。
- 字段包括 `name`、`agent_type`、`command`、`scope`、`project_id`、`mode`、`dangerous`、`default_skill`、`prompt_template`。
- DeepSeek Harness 的底层 provider、`AgentType`、存量 Profile/Session 与续接能力保留，但当前暂时隐藏设置列表、新建类型和任务运行选择中的 Profile 入口，并停止 `dsh` 自动播种。入口可见性由 `src/shared/agents/agent-profile-visibility.ts` 集中判定。

后续 Agent 不应继续按早期规划文档中的 `ProjectAgentOverride` 表实现新功能；涉及 Settings 数据模型时，以 `src-tauri/migrations/0007_restructure_agent_profiles.sql`、`src-tauri/src/types/agent_profile.rs` 和当前 repository/service 为准。

Agent command 检测和测试由 Rust 后端 完成，React 不直接执行 shell。command 不可用时，不得保存或启用会在启动时失败的 Agent Profile。

Agent command 检测必须考虑桌面应用启动环境与用户终端环境的差异。macOS 上从 Finder、Dock 或 Tauri 启动的进程通常不会继承交互终端中的 `PATH`、`nvm`、`rbenv` 等初始化结果；Rust 后端 做 `command -v` 时不得只依赖当前进程环境。检测裸命令名（例如 `codex`）时，应优先保持非交互登录 shell 查询，并在失败时补充交互登录 shell 查询，以覆盖用户在 `.zshrc` 等交互 shell 启动脚本中配置的命令路径。

Git 命令 adapter（`src-tauri/src/git/command.rs`）必须把同一套 login+interactive `PATH` 注入 git 子进程，使 `pre-push` / `pre-commit` 等 hook 能找到用户终端里的 `pnpm` / `node`。解析失败则继承当前进程 PATH，不阻断 git 本身。

### 交互式 PATH 三条不变量

`src-tauri/src/agent/command_detector.rs` 是全应用唯一的「用户终端环境」来源：Agent spawn、项目终端 / TUI 会话、git 子进程都注入它解析出的 `PATH`。它必须始终满足以下三条不变量，否则会复现同一类事故（前端分别表现为 Agent 报 `codex: No such file or directory`、终端启动命令报 `env: node: No such file or directory` 或 `command not found: pnpm`，而根因相同）：

1. **只有交互式探测结果才可缓存**。`-lic` 走 PTY 拿到的 `PATH` 才写入进程级缓存；探测失败时回退的 login `-lc` PATH 缺 `.zshrc` 写入的 nvm / node / pnpm / codex 目录，是降级值，只能用于本次 spawn。任何一层（包括 `pty_session_manager` 的本地缓存）都不得把它固定下来，否则一次负载抖动会让整个进程后续所有 spawn 都缺 node。
2. **探测必须单飞、预算必须给足、失败要重试**。应用启动 / 打开项目会同时恢复多个项目终端，若每个 spawn 各自拉起一个交互式 shell，实测单次 `.zshrc`（nvm / compinit / pyenv / rbenv）加载会从数秒涨到 40s 以上并集体超时；探测要串行（`INTERACTIVE_PROBE_LOCK`），整体预算按重载机器实测给足（`INTERACTIVE_PATH_TIMEOUT`，多次尝试共享），并在快速失败时重试（`INTERACTIVE_PROBE_ATTEMPTS`）。收紧这个预算等于把「重载」直接变成「找不到 node」。
3. **禁止在 spawn 时静默降级**。缺 nvm 目录的 `PATH` 一旦注入子进程，用户看到的报错（`env: node: No such file or directory`、`codex app-server 二进制未找到`）与真实根因无关，排查成本极高。降级只能作为「本次 spawn 仍要跑」的显式回退，并且必须保持可被后续重试纠正。

回归：`src-tauri/src/agent/command_detector_interactive_path_tests.rs`（`command_detector::interactive_path_tests`）的 `resolve_interactive_shell_path_retries_transient_probe_failure`、`interactive_path_fallback_is_not_cacheable`、`interactive_path_resolution_marks_pty_result_cacheable`。`#[cfg(test)]` 下 `resolve_interactive_shell_path()` 未经 `pin_test_interactive_shell_path` 固定时默认返回当前进程 `PATH`（不探测宿主 `~/.zshrc`）；需要验证真实 `.zshrc` PTY 探测的测试显式调用 `resolve_interactive_shell_path_with_shells_and_env` 或 `pin_test_interactive_shell_path(resolve_interactive_shell_path_without_cache())`。测试若修改 `HOME` / `ZDOTDIR` / `PATH` 等进程 env，必须用 `pin_test_interactive_shell_path` 固定当前线程的解析结果，并获取 `src-tauri/src/agent/test_support.rs` 的 `crate::agent::test_support::pty_test_lock()` 串行执行，避免测试互相污染。

## 文案与国际化

前端 i18n 运行时基于 `i18next` + `react-i18next`，资源为 `src/shared/i18n/locales/{en,zh}.json`。前端页面文本必须按 locale 统一管理，不再允许继续扩大硬编码文案范围。

运行时结构：

- `src/shared/i18n/i18n-instance.ts`：i18next 实例初始化、`getDefaultLocale()`（首启/持久化 locale，默认 `zh`）、`changeLocale()`。
- `src/shared/i18n/i18n-provider.tsx`：`I18nProvider`（每实例 locale state + `useTranslation({ lng })` 同步绑定，避免全局泄漏；`fixedLocale` 锁定、`initialLocale` 初值、无 prop 默认 `en` 兼容测试；无 provider 返回英文回退）、`useI18n()`（返回 `t`、`messages`、`locale`、`setLocale`、theme/字号偏好）。
- `src/shared/i18n/messages-bridge.ts`：`messages` 代理，由 `t()` 派生，让既有 `useI18n().messages.x.y` / `messages.x.fn(arg)` 调用零改写接入 i18next。
- `src/shared/i18n/i18n.tsx`：迁移桥接入口，re-export 新 provider，保持既有 `from ".../i18n/i18n"` 导入不变。
- `src/shared/i18n/messages.ts` 与 `src/shared/i18n/messages-agents.ts`：仅保留 `I18nMessages` 等存量冻结接口与共享常量（受 `src/shared/i18n/messages-interface.test.ts` 保护，只允许删减不允许扩展；历史字典已迁入 JSON）。

必须遵守：

- 所有用户可见文本都必须国际化：页面标题、按钮、表单标签、占位符、空态、加载态、错误态、菜单项、提示语、`title`、`aria-label`、Dialog / Drawer / Popover 文案和状态文本。
- 新增/修改文案：**新增 key 到 `locales/en.json` 与 `zh.json`（键树必须一致），组件用 `t("namespace.key")`**；参数化文案用 `{{name}}` 模板与 `t("namespace.key", { name })`。不要新增散落硬编码字符串，也不要为新增 key 改 `I18nMessages` 接口（用字符串 key）。
- 既有 `useI18n().messages.x.y` 写法仍可工作（经桥接）；新代码优先用 `t()`。
- 中文术语统一（仅 zh 值，不改标识符/文件名/路由）：`agent → 智能体`、`session → 会话`、`Issues → 任务`，及派生（`Agent Profile → 智能体配置`）。
- 后端 Rust 不含面向用户展示文本、不感知 locale；错误以英文/code 经 `CommandError` 回传。前端对关键错误按 code/类型映射到本地化模板，未命中时直接展示后端英文 `message`，**不得在英文 locale 下混入中文**。
- 不把 Codex 写死为通用 UI 命令语义；按钮和流程文案使用 Agent 泛称，配置项中体现 Codex。
- 迁移旧页面时，优先处理运行时真实可见路径，顺手清理同区域未国际化的 `placeholder`、`aria-label`、状态文案与空态文案。

默认 locale：生产首启 `zh`（由 `src/app/app.tsx` 经 `initialLocale={getDefaultLocale()}` 注入）；locale 持久化键 `redwhisk.locale`。语言切换经通用设置「语言偏好」或 `setLocale()`，即时生效。

测试：

- 断言可见文案时显式确定 locale：用 `<I18nProvider initialLocale="en">` / `"zh"`，或裸渲染（走英文回退）。不要依赖跨用例的全局 locale 残留。

## 测试与验证规则

跑任何前端门禁前，工作区 `node_modules` 必须与 `pnpm-lock.yaml` 一致。改动 `package.json` / `pnpm-lock.yaml`、或拉取/切换到含依赖变更的提交后，先执行：

```bash
pnpm install
```

优先用 `pnpm add` / `pnpm remove` 改依赖；禁止只改 `package.json` 却不安装。`vi.mock` 只覆盖测试运行时，不能替代真实依赖安装；缺包时 `pnpm typecheck` / `pnpm build` 仍会失败。

改动 TypeScript / TSX / JavaScript 后，默认至少运行：

```bash
pnpm lint
pnpm typecheck
```

改动运行时行为、分支逻辑、数据流、渲染逻辑或测试依赖实现后，还必须运行：

```bash
pnpm test
```

涉及 `*.browser.test.tsx` 的真实浏览器测量时，另跑：

```bash
pnpm test:browser
```

默认 `pnpm test` 不含真实浏览器测量；CI 的 PR 检查会单独运行 `pnpm test:browser`。

改动依赖（`package.json` / `pnpm-lock.yaml`）、样式、Vite/Tauri 构建配置、静态资源路径或打包相关代码时，必须补充运行：

```bash
pnpm build
```

（`pnpm build` = `typecheck + vite build`，用于捕获仅类型检查抓不到的模块解析与打包失败；与 `AGENTS.md` §5 第 5 项一致。）

改动 Rust / Tauri / SQLite migrations 后，必须运行：

```bash
bash scripts/check-rust-gates.sh
```

这一入口里的 `scripts/check-rust-compile.sh` 仅做正式目标与全测试目标的增量 `cargo check`（不生成机器码、不链接、不打包，具体调用口径见 [测试与验证策略](../testing/strategy.md#正式构建与测试构建) 与脚本源码），与 PR CI 先跑的在线 Cargo check 同口径，且其中的 `--lib --bins` 仍负责发现正式构建中因 `warnings = "deny"` 失败的未使用导入。

同一入口还会检查本次 diff：`scripts/check-rust-user-strings.sh` 会拦截 `src-tauri/src` 下**所有**新增非注释中文字符串（含错误消息、拼给 Agent/TUI 的提示词标记及测试字面量），发现即失败；存量 provider 中的 `[附件]` 等字面量属门禁落地前遗留，新增代码禁止照抄，统一使用英文（如 `[Attachment]`），错误用英文 code 且面向用户展示文案放前端 locales。新增 `#[tauri::command]` 必须有带 `expect_err` 的失败测试。新增 `app.emit` / `app_handle.emit` 必须位于 `emit_*` 函数中，存量直接 `emit` 不追溯。新增 command reason 的 `with_reason("...")`、`("reason", "...")`、`=> "reason"`，以及把参数转发给 `with_reason` 的本地 helper 调用字面量，必须出现在 `docs/architecture-design/tauri-contract.md`，存量 reason 不追溯。直接 `with_reason("...")`、`coded_error("...")` 和本地 reason helper 调用必须在 `errors.<CommandErrorCode>.<reason>` 的 zh/en 都有键；`features/issue/completion` 里作为失败原因返回的裸 reason 必须在 `errors.ISSUE_VALIDATION_FAILED`。命令返回字段必须和 Tauri 契约同一段落一致。

检查实际代码，不能只看测试能否编过：

- 新增或移动的 `use` / `pub use` / `pub(crate) use` 必须有同一 `cfg` 下的非测试调用方。只有 `#[cfg(test)]` 模块或测试函数引用时，重导出本身必须标 `#[cfg(test)]`。若只想向父模块或测试暴露内部子模块符号、而当前 crate 内尚无非测试重导出调用方，在父模块声明 `pub mod <child>;` 并直接导出必要的 `pub` 符号（或将仅测试使用的重导出/辅助项标 `#[cfg(test)]`），不要追加无非测试调用方的 `pub use`。
- 禁止用 `#[allow(unused_imports)]` 或 `#[allow(dead_code)]`（含 `cfg_attr`）压掉 `src-tauri/Cargo.toml` 中 `warnings = "deny"` 造成的正式构建失败；`scripts/check-rust-warning-allows.sh`（已接入 [check-rust-gates.sh](../../scripts/check-rust-gates.sh) 与 `pre-commit`）会拦截 `src-tauri/src` 新增的这类属性。
- `cargo test`、`cargo test --lib`、`cargo check --tests`、`cargo check --all-targets` 不能代替上面的脚本。这些命令以 `cfg(test)` 编译库，测试里的引用会藏住正式构建中的未使用导入。
- 行为变更仍要跑相关定向测试。使用 `bash scripts/run-cargo-filter.sh --lib <filter>` 或 `--test <target> [filter]`，由包装器拒绝零命中；这是测行为，不是测能否按正式口径编译。不要为了编译检查跑全量 `cargo test`，也不要跑 `pnpm build:macos`、`tauri build` 或 `cargo build --release`。
- `--offline` 因依赖缓存缺失失败时，先在 `src-tauri` 执行 `cargo check --lib --bins` 拉齐依赖，再重跑脚本。不要改跑整包构建。

改动文档时，至少检查：

```bash
find docs -maxdepth 3 -type f | sort
rg -n "相对链接|目标路径关键字" docs
git diff -- docs
```

如果因环境、耗时或外部依赖无法运行某项验证，最终说明必须写明未运行什么、为什么没运行、风险是什么。

## 参考来源

本规则整理自以下文档和代码事实：

- `package.json`
- `src/`
- `src-tauri/src/`
- `src-tauri/migrations/`
