# 性能与并发规范

本规范约束 RedWhisk 中几类容易引入「页面卡顿 / 命令串行化」的写法，源自一次「变更 / 代码」Activity 进入与打开文件严重卡顿的排查（`getProjectWorktreeCommitHistory` 每次约 3.3s、进入「变更」页多条命令同时卡约 7.5s）。冲突时以更具体的架构文档（[Tauri 契约](../architecture-design/tauri-contract.md)、[Worktree 与 Git 生命周期](../architecture-design/worktree-git-lifecycle.md)）为准。

## 1. 阻塞型 Tauri command 必须经 `spawn_blocking`

**判据**：command 体内只要有同步阻塞操作——SQLite 开库 / 查询、`git` 子进程、文件系统遍历、`std::process::Command`——就必须把阻塞部分放进 `tauri::async_runtime::spawn_blocking`；轻量的目录解析，以及已经快路径化的幂等初始化，可留在 async 体内（若该初始化会开库、拿写事务或跑迁移，则必须先让它变成只读快路径，或一并移入 `spawn_blocking`）。

**为什么**：同步 `#[tauri::command] pub fn`，或在 async command 里直接阻塞，会占用 Tauri 的 async 运行时线程，导致并发命令被串行化。曾表现为进入「变更」页时 `getProjectWorktreeChanges` / `getProjectWorktreeCommitHistory` / `listAgentSessions` 三条命令同时卡约 7.5s 才一起返回。

**做法**（参考 `src-tauri/src/features/agent_session/commands.rs` 的 `prepare_*` + `spawn_blocking` 模式）：

- async 体内只做轻量准备：解析 `data_dir`、幂等 `local_data` 初始化、克隆 `Arc` 句柄；
- 开库、迁移、git、service 调用全部放进 `spawn_blocking(move || { ... })`；
- `State<'_, AppState>` 不可跨 `await`，所需字段在进入闭包前 `.clone()` 或提取为 owned（如 `PathBuf`）。

**反例**：`src-tauri/src/features/agent_session/workspace_commands.rs` 历史上的 6 个同步 `pub fn`（开库 + 迁移 + git 全跑在运行时线程）。已改异步 + `spawn_blocking`。

**反例**：`get_update_status` 曾为同步 command，且在缓存过期时直接 `ureq` 访问 GitHub（超时 15s）；Workbench 每次挂载都会静默调用。网络慢/失败时把首屏加载拖到十多秒。已改为 `async` + `spawn_blocking`，失败时写入 `last_checked_at` 负缓存，TTL 内不再打远端。

**反例**：git 子进程会注入「login+interactive shell 解析出的 PATH」（让 git hook 找到 pnpm 等），该解析曾同步执行：`.zshrc` 带 nvm 时实测 4–5 秒（上限 15 秒）。首个 git 调用恰在 `open_project` 热路径上（`list_code_workspaces` → `git worktree list`），于是「启动后点击项目 → 工作台出现」被拖到十秒级，之后切换项目因缓存命中只要百毫秒。现改为：git 子进程只读取已解析的 PATH，未解析就继承进程 PATH；解析改由应用 setup 后台预热（`agent/command_detector::warm_interactive_shell_path`）与终端 / agent 等后台路径完成，热路径绝不等待探测。回归：`src-tauri/tests/git_command_hot_path.rs`。

**反例**：内置 agent 播种（ADR-0020）曾先探测命令、后查库，导致每次启动都为已播种的 codex/claude/opencode/grok 白跑 4 次 shell 探测（实测 9 秒后台负载，且与用户首次打开项目争抢 CPU）。现改为先查 `exists_profile_by_agent_type`，已播种直接跳过。回归：`service_seed_preview_tests.rs::seed_builtin_agents_skips_command_detection_for_already_seeded_agents`。

**反例**：`prepare_*_data_dir` 里的「幂等 `local_data` 初始化」曾对每条命令都开新连接并完整跑一遍 `MigrationRunner`，即每条命令都执行 `BEGIN IMMEDIATE` 写事务。并发命令与多路轮询同时到达时该写锁被反复抢占：实测并发写探测 p99.9 达 0.5–1s、最大 4s，并让并存的读命令以 `SQLITE_BUSY` 失败（表现为文件树展开后子节点一直为空）。现改为 `MigrationRunner::run` 先做只读探测，全部内置迁移已记录时直接返回、不开写事务。回归：`src-tauri/src/db/migrations.rs::tests::run_skips_write_transaction_when_all_migrations_applied`。

## 2. 批量取数，禁止 N+1 子进程 / 命令调用

**判据**：对一组条目（提交、文件、行）逐条发起 `git` 子进程、SQL 查询或 Tauri command，就是 N+1。

**为什么**：每次 `git` 子进程在 macOS 上 fork/exec + 仓库初始化约 10–30ms。逐条循环会把这个成本放大 N 倍。曾表现为 `read_workspace_commit_history` 对最近 50 条提交逐条各起 `git merge-base --is-ancestor` 与 `git diff-tree`，约 116 次子进程，每次调用约 3.3s，且变更视图每 4–8s 轮询一次。

**做法**：用单次调用取回全部所需数据。

- 提交表头 + 每提交变更文件：单次 `git log --name-status`，提交头用 NUL 分隔、其后跟该提交的 name-status 行；
- 批量祖先判定：单次 `git rev-list <ref>` 取可达集合，成员判定代替逐条 `git merge-base --is-ancestor`。
- 改动文件增删行数：单次 `git diff --numstat -z --no-renames HEAD` 取全部文件，用 NUL 分隔路径避免引号转义；`--no-renames` 保持「重命名按新路径整体计为新增」的既有语义。

**反例**：`src-tauri/src/features/agent_session/workspace.rs::read_workspace_commit_history` 历史上的逐提交 `diff-tree` / `merge-base`。已批量化。

**反例**：`workspace.rs::read_workspace_changes` 曾对每个改动文件各起一次 `git diff --numstat HEAD -- <path>`（macOS 实测每次约 100–160ms）。30 个改动文件时该命令单次调用约 4.7s，而它在「代码 / 变更」页按秒轮询。改为单次批量调用后约 0.098s（约 48 倍）。

## 3. 按需过滤，禁止拉全量再前端过滤

**判据**：后端命令能按参数过滤时，不要在前端拉全量再 `.filter`。

**为什么**：轮询场景下每数秒把全量（含大量已结束 / 无关）数据序列化、跨 IPC、再前端过滤，是纯浪费。

**做法**：给命令加可选过滤参数；调用方按需传。

- `list_agent_sessions(project_id, status?)`：变更页 running 检测传 `status=running` 只取运行中会话，其余 8 处调用方不传、仍取全量。

**反例**：`src/features/changes/use-changes-auto-refresh.ts` 的 `useWorktreeRunningSession` 历史上每 5s 拉全量 session 再前端过滤 running turn。

## 4. 新增命令 / 轮询前的自检

- 命令体内有 `Command::new("git")` / `Connection::open` / `fs::read_dir` 吗？→ `spawn_blocking`。
- 命令体内会开库并跑迁移吗？→ 迁移检查必须走只读快路径（见 §1 反例），禁止每条命令 `BEGIN IMMEDIATE`。
- 有「对每条结果再调一次命令 / git」的循环吗？→ 改单次批量。
- 前端在轮询吗？轮询的数据能否后端过滤、或改为事件驱动（`agent-session-list-changed` 等）？是否已按 §7 做「可见 + 聚焦」门控、按 §8 做在途去重与加载态收敛？
- 会不会在已有的高频本地轮询（如变更页 4s/8s）里再嵌网络型 `git fetch`？→ 禁止；远端跟踪更新应低频独立（见 ADR-0032 的 60s 后台 fetch），失败不得阻塞本地 refresh。
- 启动期任务 / 热路径会不会同步拉起 shell 探测（login+interactive）？→ 改成启动后台预热 + 命中缓存才用，禁止让用户动作等它。

## 5. 默认 Issues 首屏禁止同步拉起重依赖

**判据**：`src/app/app.tsx`（`App`）经 `resolveAppSurface`（`src/app/app-surface.ts`）按需 `React.lazy` 隔离主工作台与独立会话监控浮窗（`?surface=session-monitor`）；单窗口工作台冷启动默认进入 Issues 视图，主入口（`src/main.tsx`）、浮窗入口（`SessionMonitorSurface`）与 Issues 首屏渲染路径不得同步 `import` `@xterm`、Monaco、Quill、`react-markdown`/`remark-gfm`/`highlight.js`、`react-arborist`、`mermaid` 或非默认视图与详情编辑器重模块。

**为什么**：生产构建中曾出现主 chunk ≈5.8MB（含 `monaco-editor`），主窗口需在首屏可交互前解析整包，表现为启动白屏或卡顿十多秒；同时主工作台与监控浮窗共享入口 CSS/JS 时，浮窗也会拉起整套工作台样式与业务代码并出现开窗闪白底。

**做法**：

- **双 Surface JS/CSS 隔离与防闪白底**：`index.html` 内联首帧脚本在识别 `?surface=session-monitor&ownerWindowLabel=...` 时同步为 `documentElement` 挂上 `session-monitor-window` 类；`src/app/app.tsx` 用 `React.lazy` + `<Suspense fallback={null}>` 分流 `SingleWindowWorkbenchApp` 与 `SessionMonitorSurface`（`src/features/agents/session-notifications/session-monitor-surface.tsx`），并在 `useLayoutEffect` 同步挂/清 `html` 与 `body` 的 `session-monitor-window` 类；`src/app/app.css` 仅保留 Tailwind / `src/shared/styles/tokens.css` / 全局 reset 及 `:root.session-monitor-window`、`:root[data-theme="dark"].session-monitor-window`、`:root.session-monitor-window body`、`body.session-monitor-window` 的 `background: transparent` 规则；18 份主工作台共享样式下沉至 `src/app/single-window/single-window-workbench-styles.css` 随工作台懒加载，监控浮窗专属样式独立至 `src/features/agents/session-notifications/session-monitor-surface.css`。
- **Monaco 与工作台非默认视图懒加载**：`src/main.tsx` 不静态 import Monaco 配置（由 `src/shared/use-monaco-editor-ready.ts` 在首次渲染编辑器前动态加载 `src/shared/monaco-editor-setup.ts`）；`src/app/single-window/single-window-workbench-app.tsx`（`SingleWindowWorkbenchApp`）仅同步 import 默认首屏 `SingleWindowIssuesView`（`src/app/single-window/single-window-issues-view.tsx`），并对 `UnifiedSettingsActivity`（`src/features/settings/unified-settings-activity.tsx`）、`StudioActivity`（`src/features/studio/studio-activity.tsx`）与 `SingleWindowSessionsPane`（`src/features/agents/single-window/single-window-sessions-pane.tsx`）使用 `React.lazy` + `Suspense`（hook 模块的 `React.lazy` 包装集中放同目录 `*-lazy-views.ts` 以满足 `react-refresh/only-export-components`）；`src/app/single-window/single-window-workspace-project-view.tsx` 懒加载 `CodeActivity`（`src/features/code/code-activity.tsx`）与 `ChangesActivity`（`src/features/changes/changes-activity.tsx`）；`src/app/single-window/single-window-terminal-host-pane.tsx` 懒加载 `ProjectTerminalsActivity`（`src/features/terminals/project-terminals-activity.tsx`）。
- **工作流、CR、Studio 面板与 Issues 详情懒加载**：`src/features/agents/workflow-run/use-workflow-bridge-actions.tsx`（`useWorkflowBridgeActions`）经 `src/features/agents/workflow-run/workflow-bridge-lazy-views.ts` 懒加载 `TeamCollabOverviewPanel`（`src/features/agents/workflow-run/team-collab-overview-panel.tsx`）与 `WorkflowMemberTabHost`（`src/features/agents/workflow-run/workflow-member-tab-host.tsx`）；`src/features/studio/studio-activity.tsx`（`StudioActivity`）经 `src/features/studio/studio-activity-lazy-views.ts`（`LazyStudioAgentsPanel`、`LazyStudioSkillsPanel`、`LazyStudioTeamsPanel`、`LazyStudioLabelsSection`、`LazyStudioWorkflowsPanel`）配合 `<Suspense>` 按 Tab 懒加载全部 5 个面板（`src/features/studio/agents/studio-agents-panel.tsx`、`src/features/studio/skills/studio-skills-panel.tsx`、`src/features/studio/teams/studio-teams-panel.tsx`、`src/features/studio/studio-labels-panel.tsx`、`src/features/studio/workflows/studio-workflows-panel.tsx`），解除对 `react-markdown` / `remark-gfm` 的静态聚合；`src/features/issues/change-request-panel.tsx`（`ChangeRequestPanel`）懒加载 `ChangeRequestDetailPage`（`src/features/issues/change-request-detail.tsx`）；`src/features/issues/issues-activity.tsx` 与 `src/features/issues/issues-activity-readonly-slot.tsx` 懒加载 `IssueEditablePage`（`src/features/issues/issue-detail/issue-editable-page.tsx`）与 `IssueReadOnlyPage`（`src/features/issues/issue-detail/issue-read-only-page.tsx`），看板首屏保持同步。
- **Sessions 内部重组件按需懒加载**：`src/features/agents/session-pane/session-workspace-pane.tsx`（`SessionWorkspacePane`）与 `src/features/agents/workflow-run/workflow-member-tab-host.tsx`（`WorkflowMemberTabHost`）懒加载 `AgentTuiSessionView`（`src/features/agents/session-pane/agent-tui-session-view.tsx`）；`src/features/agents/single-window/use-single-window-session-actions.tsx`（`useSingleWindowSessionActions`）与 `src/features/agents/session-workspace/session-workspace-tabs.tsx`（`SessionWorkspaceTabs`）经 `src/features/agents/session-workspace/session-workspace-lazy-views.ts`（`LazySessionTerminalTab`、`LazySessionFileViewer`、`LazyMultiDiffViewer`、`LazySessionChangeDiff`）懒加载 `SessionTerminalTab`（`src/features/agents/session-workspace/session-terminal-tab.tsx`）、`SessionFileViewer`（`src/features/agents/session-workspace/session-file-viewer.tsx`）、`MultiDiffViewer`（`src/shared/workspace/multi-diff-viewer.tsx`）与 `SessionChangeDiff`（`src/features/agents/session-workspace/session-change-diff.tsx`）；`src/features/agents/session-side-panel/session-side-panel.tsx`（`SessionSidePanel`）懒加载 `SessionFileTreePanel`（`src/features/agents/session-workspace/session-file-tree-panel.tsx`）。
- **启动并发与无循环 `manualChunks`**：`src/app/single-window/use-single-window-session-lifecycle.ts` 在 `initializeLocalData` 完成后通过 `Promise.allSettled` 并行执行 `listProjects` 与 `listAgentSessions(null)`；`vite.config.ts` 的 `build.rollupOptions.output.manualChunks` 将框架核心拆入 `framework`、将纯 `node_modules` 重依赖拆入 6 个独立 `vendor-*` chunk（`vendor-xterm`、`vendor-monaco`、`vendor-quill`、`vendor-arborist`、`vendor-mermaid`、`vendor-markdown`），确保零 `Circular chunk` 警告。
- **回归**：`src/app/main-entry-budget.test.ts`（结合源码规则、TypeScript AST 递归静态 ES 值导入图与独立 Node 子进程 Vite `write: false` 内存构建产物检查，覆盖入口/`SingleWindowWorkbenchApp`/`SessionMonitorSurface`/`SingleWindowSessionsPane`/`StudioActivity` 静态闭包隔离、零 `Circular chunk`、独立 `vendor-*` 产出、入口 CSS 透明隔离及入口/`session-monitor-surface` JS 字节预算）；本地可用 `pnpm build` 核对 `dist/assets/` 实测产物尺寸。

## 6. SQLite 连接与并发

**判据**：高频 command（秒级轮询、会话状态）不得每条都开新连接并隐式拿写锁；数据库连接必须启用 WAL 与 `busy_timeout`。

**为什么**：单窗口工作台内多路异步命令、后台心跳、SWR 缓存刷新与条件轮询（外加独立会话监控浮窗 `session-monitor`）会并发访问同一个 SQLite 库，产生多连接读写并发。SQLite 默认 rollback journal 下写事务与读者互斥：一个连接写时，其他连接的读会直接 `SQLITE_BUSY`（默认 `busy_timeout` 为 0），表现为文件树 / 变更页偶发读失败；写-写竞争实测还会出现秒级停顿。

**做法**：

- `DatabaseConfig::open` 统一设置 `PRAGMA journal_mode = WAL`、`busy_timeout = 5000`、`synchronous = NORMAL`，读写不再互相阻塞。
- 迁移检查先只读探测（`sqlite_master` + `schema_migrations`），全部迁移已记录时直接返回，不带写事务（见 §1 反例）。
- 新增高频 command 前先问：它是否每次都要开库？能否复用只读连接 / 把过滤下推到 SQL（配合 §3）。

## 7. 后台失焦不轮询（聚焦门控）

**判据**：新增定时轮询（文件树 / 变更徽标 / 工作区 roots / 终端快照 / 侧栏数据）时，必须把「窗口可见且聚焦」作为门控条件之一。

**为什么**：`document.visibilityState` 对未最小化但已被切到后台（失焦）的窗口仍是 `visible`，只看可见性会让用户在处理其他应用时 RedWhisk 仍全速执行 git 子进程、SQLite 查询与 IPC 轮询，造成后台 CPU 与电池空耗。

**做法**：

- `src/shared/window/use-window-focus.ts` 取 Tauri 窗口焦点（`getCurrentWindow().isFocused()` + `onFocusChanged()`）；非 Tauri 环境 / API 不可用时返回 `true`，即退回按可见性轮询，不会因为拿不到焦点信息而误停轮询。
- 组合成 `isActive = isVisible && isWindowFocused` 后再决定是否起定时器；重新聚焦时立即补拉一次（`src/shared/workspace/use-conditional-polling.ts` 的 `useConditionalPolling` `refreshOnActivate`，或各 hook 自己的 recovery effect）。
- 例外：**通知链路**不能因窗口失焦而停——后台失焦正是系统通知的触发场景。跨项目通知 hook `src/features/agents/session-notifications/use-agent-session-notifications.ts`（`useAgentSessionNotifications`）直接挂载于 `SingleWindowWorkbenchApp` 顶层，基于 `AGENT_SESSION_STREAM_EVENT` 与由 `agent-session-list-changed` 驱动刷新的 `sessions` 状态迁移触发，不受 `useWindowFocus()` 门控暂停。
- 不要用 `document.hasFocus()`：它反映 webview 内容是否持有 DOM 焦点，点窗口标题栏 / 原生菜单就会变 `false`，会把「正在看的窗口」误判成后台而停掉轮询。

## 8. 刷新收敛与加载态

**判据**：轮询 / 事件 / 手动刷新共同驱动的数据（未提交变更、已提交变更历史、会话列表等）必须同时满足两条：同一资源同一时刻至多一个在途请求；加载态只表示「还没有任何数据可展示」，且任何一次请求结算（成功 / 失败 / 过期）都收口它自己那次加载态。

**为什么**：慢机器 / 大仓库下，单次 git 或会话查询往返可能超过轮询间隔，且定时轮询、事件回调与手动刷新可能并发触发同一资源的请求。旧写法让新请求一发起就作废旧请求，而加载标记只在「请求序号匹配」的分支里清除：每个响应都在落地前被下一个 tick 作废，面板永久停在「正在加载」；离开焦点停轮询后最后一个响应才落地，表现为「十多分钟后突然显示」。同一资源没有在途去重时，请求还会按 tick 线性堆叠，把后端压得更慢。

**做法**：

- 在途登记簿 `src/shared/workspace/in-flight-requests.ts`（`createInFlightRequests()` + `workspaceRequestKey(资源名, 项目, 工作区根 / 会话)`）是唯一簿记：轮询 tick、事件触发刷新、手动刷新都先 `tryBegin(key)`，登记失败即跳过本次（**不作废**在途请求），请求结算（含过期 / 作废）时 `settle(key)`。
- 加载态语义为 `isLoading = 无展示数据 && 该资源有在途请求`。React state 形态的资源用 `src/shared/workspace/use-workspace-resource-loading.ts`；状态存放在 module-level 缓存里的资源（如 Agent 会话侧栏的 `use-session-workspace-cache`，见 [ADR-0041](../adr/0041-changes-activity-snapshot-on-remount.md) 的跨卸载复用）按同一语义在缓存里置 / 清，并让缓存记住「已有展示数据」（含空列表的成功响应也算已有展示）。
- 已有展示数据时，后台刷新 / 补拉 / 手动刷新一律静默：不置加载态、不用加载态盖掉旧内容；signature 未变则零 `setState`。
- 请求序号 + signature 去重保留，但只服务于工作区根切换、分页等显式作废场景与零 `setState` 优化，不能作为加载态能否收口的唯一依赖。
- 失效信号优先、轮询兜底：`agent-session-list-changed`（回合开始 / 结束，提交可能发生）是两个消费方共用的失效事件——变更 Activity 与会话工作区右侧栏都在激活门控下去抖后立即刷新（`isAgentSessionListChangedFor` 判定命中：按项目，会话侧再按会话，payload `sessionId` 为 null 视为命中本项目），事件刷新的门控与同资源定时轮询共用单门控真源（后台隐藏或失焦窗口不恢复刷新，也不为此提高轮询频率）。具体到会话工作区（`src/features/agents/session-workspace/use-session-changes-refresh-policy.ts` 的 `useSessionChangesRefreshPolicy`）：未提交变更（同时驱动右栏变更徽标）在「工作区可见 + 文档可见（`document.visibilityState === "visible"`）+ 窗口聚焦 + 有效正整数会话 + 仓库可访问」下激活——抽屉打开 `changes` / `files` Tab 时维持 `CHANGES_PANEL_POLL_INTERVAL_MS`（2s）轮询，抽屉关闭或停在 `issue` / `subagent` Tab 时降为 `CHANGES_BADGE_POLL_INTERVAL_MS`（5s）兜底轮询并继续启用 `agent-session-list-changed` 事件即时失效，确保右侧窄栏变更数字徽标实时收敛；会话已提交历史与文件树仍仅在环境可见聚焦且抽屉打开、对应面板激活（`changes` Tab 展开已提交历史 / `files` Tab）时轮询，抽屉关闭或停在其他 Tab 时不拉取已提交历史与文件树（也不订阅已提交历史失效刷新）。在途与失效的关系是「不叠加、不丢失」：失效到达时若该资源已有在途请求，用 `waitForIdle(key)` 等它结算后再补一次，而不是直接跳过（跳过会把这次失效丢给下一个 tick）。
- 后端按需定向取数：只为当前需要的对象取数（如单文件差异按文件路径定向读取变更条目），不在高频路径上重算整个工作区集合（配合 §2、§3）。

**反例**：`useSessionWorkspaceCache` 的未提交变更（2s）与已提交历史（5s）、变更 Activity 的 4s/8s 轮询曾都无在途去重，且加载标记只在请求序号匹配时清除，慢时序下面板永久停在「正在加载」；`useWorktreeRunningSession` 的 5s 兜底轮询曾按 tick 堆叠会话列表请求。均已按本节收敛。
