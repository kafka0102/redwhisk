# RedWhisk 运行时性能与 Session Card 切换响应深度调研

> 调研日期：2026-12-21
> 源码基线：`HEAD = aa360f5a`（linked worktree `issue-599-redwhisk`，相对本地 `main` 落后 `0` 提交）
> 运行态基线：`/Applications/RedWhisk.app/Contents/MacOS/redwhisk`（PID `47049`，v0.0.23，二进制构建时间 `2026-12-20 21:49:51`，晚于 `aa360f5a` / `775e0510` 提交时间 `2026-12-20 21:13:21`，`aa360f5a` 作者时间 `2026-12-20 19:56:05`，确认运行实例已包含该两笔优化）
> 关联规范：[性能与并发规范](../standards/performance.md)、[项目代码地图](../architecture-design/project-map.md)

## 结论摘要

1. **Rust 后端约 76%–78% 累计 CPU 消耗来自 Antigravity 高频冷开外部 SQLite**：实测 6 条同类工作线程合计耗费约 14.2 分钟 / 18m37s CPU。`SubagentWatcher`（200ms 间隔）与 `AntigravityTuiTurnSync`（5s 间隔）反复冷开 42 MB 的 `~/.gemini/antigravity-cli/conversation_summaries.db` 执行无索引 `parent_conversation_id` 递归 CTE，叠加 `unixShmMap -> __guarded_open_dprotected_np` 与 `readDbPage -> pread` 磁盘/页缓存扫描（稳态单次唤醒耗时 220–280ms）。
2. **Session Card 切换慢由「缓存命中重渲染/回流」与「冷开/淘汰重建多遍扫盘 + 并发风暴」共同导致**：`aa360f5a` 之后，上游回调（`useSingleWindowIssueNavigation`、`handleSelectPrimaryView`、`handleSelectProjectScope`、`touchProjectMru`）仍在每次切卡时击穿侧栏全部可见行、顶栏、导航与隐藏终端宿主的 `React.memo`；未虚拟化的长消息流从 `display: none` 切回后在 `useLayoutEffect` 内同步读写布局触发强制回流；后端 `read_agent_timeline` 对 12–17 MB `.jsonl` 存在最坏 3 遍全量扫描且 `since_log_offset` 未直接 `seek`，工作区命令串行 fork 11–14 个 `git` 子进程。
3. **内存与子进程膨胀严重**：`WebKit.WebContent` 物理内存 `1.15 GB`（峰值 `1.7 GB`），主要来自 5–8 个保活但未虚拟化的长会话 DOM/高亮树、20 份工作区大文本缓存及 Monaco / xterm（10,000 行 scrollback）/ 后台沙箱 `<iframe>` 滞留；后端无空闲回收地常驻 `9` 个 `agy acp` 子进程（共约 `3.1 GB` RSS），且因 `CodexTransport` 与 `LanguageHost` 未在 EOF 时 `wait()` 回收，存在 `2` 个长期滞留的 `<defunct>` 僵尸进程。
4. **44 项目 / 512 会话规模放大与 1.26 GB 磁盘堆积**：跨项目 `list_agent_sessions(None)` 与 `list_monitored_agent_sessions` 按项目循环触发 176+ 条 SQL、每 30s 88 次 `UPDATE` 及 500–1000 次同步 `is_dir()`，`list_issues(None)` 触发约 570 条 SQL；前端 `setAllSessions` 缺乏结构共享导致后台事件击穿全部保活 `SessionWorkspacePane`。磁盘上 `issue-attachment-drafts`（`535 MB`）只写不删，`session-logs`（`731 MB`）无全局容量上限与归档压缩。

---

## 一、本机运行态实测基线（2026-12-21 10:58 采集）

采集环境为本机实际运行中的 RedWhisk（运行时长 `1h31m`，宿主机采样瞬间 Load Avg `77.85`）。

### 1.1 进程、线程与内存

| 进程 / 对象 | 实测指标 | 备注 |
| --- | --- | --- |
| `redwhisk` (PID `47049`) | 累计 CPU `18m37.98s`，瞬时峰值 `43.5%`；RSS `219 MB`；Physical footprint `103.5 MB`（峰值 `136.5 MB`） | `106` 线程，`239` FD（含 12+ 个同时打开的 `redwhisk.sqlite3` / `-wal` FD） |
| `WebKit.WebContent` (PID `47053`) | 物理内存 `1,148 MB`（`1.15 GB`），峰值 `1.7 GB` | 主工作台渲染进程 |
| `WebKit.GPU` (PID `47051`) | 物理内存 `108 MB` | GPU 合成进程 |
| `agy acp --dangerously-skip-permissions` | `9` 个常驻子进程，单个 RSS `216–417 MB`，合计约 `3.06M KiB`（`~3.1 GB` / `2.91 GiB`） | 父进程均为 `47049` |
| `<defunct>` 僵尸子进程 | `2` 个：PID `53681`（持续 `57:59`）、PID `79054`（持续 `01:11:55`） | 父进程 `47049` 未调用 `wait()` 回收 |
| 终端 `/bin/zsh` 子进程 | `19` 个 | 项目常驻终端 |

### 1.2 `sample 47049 2` CPU 热点与线程归因

- **前 6 条同类 SQLite 轮询线程**累计 CPU 分别达 `4:00`、`3:46`、`3:49`、`1:12`、`0:50`、`0:34`，合计约 `14.2 分钟`（占进程总 CPU 约 `76%`；加上其余同类线程接近 `78%`）。
- 典型单次唤醒调用栈耗时（2 秒 / 1470 样本窗口）：
  - `sqlite3ReadSchema -> sqlite3InitOne -> walTryBeginRead -> unixShmMap -> robust_open2 -> __guarded_open_dprotected_np`：约 `110` 样本（冷开连接并映射 `-shm`）；
  - `sqlite3_step -> sqlite3VdbeExec -> sqlite3BtreeNext -> moveToChild -> getPageNormal -> readDbPage -> unixRead -> pread`：每线程 `217–278` 样本（高并发下页缓存未命中与内存清零锁竞争）。
- 顶层栈频次（非阻塞等待类）：`pread` `288`、`sqlite3VdbeExec` `105`、`_platform_memset` `101`、`_platform_memmove` `46`、`sqlite3BtreeIndexMoveto` `43`、`btreeParseCellPtr` `39`、`sqlite3VdbeRecordCompareWithSkip` `23`、`stat` `18`、`balance` `16`（B-tree 写重平衡）、`__guarded_open_dprotected_np` `13`。
- `tokio-rt-worker` 同步文件系统热点：`opendir` / `readdir_r` `287` 样本、`realpath` / `__getattrlist` `177` 样本、`fork` / `poll` `1,329` 样本。

### 1.3 外部库 `conversation_summaries.db` 实测

- 路径：`~/.gemini/antigravity-cli/conversation_summaries.db`，文件体积 `42 MB`（另 `-wal` `523 KB`）。
- 数据量：`conversation_summaries` 表 `3,906` 行（其中 `3,104` 行 `parent_conversation_id != ''`，`raw_summary` 合计 `3.56 MB`，另含 FTS5 虚表 `conversations_fts`），近 24 小时变更仅 `135` 行。
- 索引缺失：仅存在 `idx_conversation_summaries_last_user_input_time` 与 `idx_conversation_summaries_last_modified_time`，**`parent_conversation_id` 无索引**。
- `EXPLAIN QUERY PLAN` 实测：递归 CTE 退化为 `SEARCH cs USING AUTOMATIC COVERING INDEX (parent_conversation_id=?)`（每次连接查询都临时扫描整表并构建覆盖索引）。
- 单次基准：空载 Python 只读直连 `open = 6.2ms`、`query = 15.2ms`、`total = 21.3ms`；在高负载并发下（`sample` 实测）退化至单次 `220–280ms`。

### 1.4 业务 SQLite 与磁盘体积

- `~/.redwhisk/redwhisk.sqlite3`：主库 `14.45 MB`（`3,528` 页 × `4,096 B`，WAL 模式），`-wal` `4.14 MB`（采样期间随写波动）。
- 核心表行数：`projects` `44` 行；`agent_sessions` `1,854` 行（其中 `1,342` 行 `del = 1` 占 `72.4%`，活跃 `512` 行：`closed|json` `384`、`closed|tui` `81`、`stopped|json` `33`、`running|json` `11`、`stopped|tui` `3`）；`issues` `1,794` 行（`1,659` 未删）；`issue_actions` `7,204` 行；`completion_attempts` `1,561` 行；`session_events` `4,392` 行（`991 KB`，`session_started` `2,087` / `session_closed` `1,667` / `session_exited` `383` / `session_prompt_injected` `166` / `session_attention_cleared` `89`）。
- `~/.redwhisk/` 磁盘分布：`session-logs` `731 MB`（runtime `71` 文件 `247 MB`，历史最大 `64 MB` / `39 MB` / `34 MB` / `26 MB`，今日活跃 `1.8–4.9 MB`；archive `1,400` 文件 `484 MB`，大量单文件 `12–17 MB`）；`issue-attachment-drafts` `535 MB`；`issues` `486 MB`；`agent-attachments` `84 MB`；`project-terminal-logs` `5.7 MB`；`logs` `1.1 MB`。

---

## 二、Session Card 切换响应慢：端到端热路径与瓶颈（S1–S6）

### 端到端热路径

```text
SingleWindowSidebarSessionRow.onClick (src/app/single-window/single-window-sidebar-session-row.tsx:167)
  -> workflowBridge.handleSelectSession (src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx:222)
    -> workbench.handleSelectSession (src/app/single-window/use-single-window-workbench.ts:278)
      ├── setSelectedSessionId(session.sessionId)
      ├── markSessionAttentionRead(session.sessionId)     [有未读时更新 attention 状态]
      └── touchProjectMru(session.projectId)              [必新建 mruProjectIds 数组]
  -> SingleWindowWorkbenchApp 全量重渲染 (src/app/single-window/single-window-workbench-app.tsx:66)
    ├── SingleWindowHeader              [memo 被 handleSelectProjectScope 击穿]
    ├── SingleWindowActivityBar         [memo 被 handleSelectPrimaryView 击穿]
    ├── SingleWindowSidebar             [未 memo + onSelectSession 变引用击穿所有行 memo]
    ├── SingleWindowSessionsPane        [未 memo]
    │   ├── useSessionWorkspaceCache    [切 sessionId 立即触发 get_project_worktree_changes]
    │   ├── useSingleWindowSessionActions -> useSessionPaneCache (软上限 5 / 硬上限 8)
    │   └── AgentsSessionPane -> SessionWorkspacePane (cachedSessionIds.map)
    │       ├── [JSON 缓存命中] JsonSessionWorkspaceHost -> display:none 切换 -> useLayoutEffect 同步强制回流
    │       ├── [JSON 首次/淘汰重建] read_agent_timeline 多遍扫盘 + 50-150+ stat + Composer 三连 IPC + O(N^2) HYDRATE
    │       └── [TUI] AgentTuiSessionView -> TerminalSurface (fit + WebglAddon + IPC 恢复)
    ├── SingleWindowTerminalsHost       [memo 被 mruProjectIds 击穿，重算 44 项目 groups]
    └── SingleWindowQuickJumpDialog     [open=false 仍遍历 44 项目 x 3 按钮]
```

### S1（P0）：上游回调引用失稳击穿 `React.memo`，叠加每行常驻 ContextMenu

- **源码证据**：
  - `src/app/single-window/use-single-window-issue-navigation.ts:229-248`：每次 render 返回未 `useMemo` 的新字面量对象。
  - `src/app/single-window/use-single-window-workbench.ts:242-368`：第 242–252 行项目作用域切换回调依赖整个 `issueNavigation` 对象；第 304–345 行主视图切换回调依赖 `issueNavigation`、`selectedSessionId` 与 `activeView`；第 347–368 行快速跳转回调同样依赖 `issueNavigation`。
  - `src/app/single-window/single-window-workbench-app.tsx:113-115,203,209,226`：切会话视图激活回调依赖主视图切换回调，再经 `src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx:222-243` 传播至 `onSelectSession`。
  - `src/app/single-window/single-window-sidebar-session-row.tsx:88-108,281-300`：行 memo 比较器严格比对 `prevProps.onSelectSession === nextProps.onSelectSession`；每条独立会话行（`session.issueId === null`）常驻挂载完整 `@base-ui/react` ContextMenu 树（对应 `src/components/ui/context-menu.tsx:32-99`，含 Portal / Positioner / Popup）。
  - `src/app/single-window/use-single-window-project-mru.ts:47-54`：更新 MRU 时未判断 `projectId` 是否已在队首，每次切卡必分配新数组并触发 `SingleWindowTerminalsHost` 重算 44 项目分组。
  - `src/app/single-window/single-window-quick-jump-dialog.tsx:27-118`：`open={false}` 时未早退，随壳层重渲染遍历 44 个项目生成 132 个按钮元素；`src/app/single-window/single-window-workbench-app.tsx:258-265,390` 还存在内联回调与未缓存弹窗子树。
- **机制**：单次点击任意 session card 均导致 `SingleWindowHeader`、`SingleWindowActivityBar`、`SingleWindowTerminalsHost` 及侧栏全部可见行（数十至 400+ 行）的 `React.memo` 失效，并连带触发数百个 Base UI ContextMenu reconciliation。
- **优化方向**：从 `useSingleWindowIssueNavigation` 解构稳定 `useCallback` 或 memo 返回值，用 ref 读取 `selectedSessionId` / `activeView` 以稳定主视图切换回调；MRU 队首相同早退并在非 `terminals` 视图隔离传播；将侧栏 `ContextMenu` 提升为单一按需挂载实例并给侧栏加 `React.memo`；`SingleWindowQuickJumpDialog` 在 `!open` 时直接返回 `null`。

### S2（P0）：消息流无虚拟滚动 + `display: none` 切换后 `useLayoutEffect` 同步强制回流

- **源码证据**：
  - `src/features/agents/message-stream/agent-message-cards.tsx:107-159`：通过 `blocks.map` 全量渲染全部消息卡片，仓库无虚拟列表依赖。
  - `src/shared/styles/message-stream.css:169-174`：已移除 `content-visibility: auto`；注释记录单会话可达 808 条、28 万字符、32,818 px 高度（参考 `src/features/agents/message-stream/selection-drag-clamp.ts:8`）。
  - `src/shared/styles/session-shell.css:74-83`：非当前保活会话宿主通过 `[hidden]` 设置 `display: none`。
  - `src/features/agents/message-stream/message-stream-return-scroll.ts:105-174`：在 `useLayoutEffect` 内同步读取 `clientHeight` / `scrollHeight` 并写回再读 `scrollTop`。同类同步回流见 `src/features/agents/session-pane/agent-tui-archive-markdown-view.tsx:180-238`。
  - `src/features/agents/single-window/use-single-window-session-actions.tsx:27-28`（保活池软上限 `5`、硬上限 `8`）与 `src/features/agents/message-stream/message-stream-cache.ts:18`（状态缓存上限 `5`）容量错配；`src/features/agents/message-stream/message-stream-fold.ts:13` 仅折叠近 50 轮之外的工具调用正文。
- **机制**：WebKit 对 `display: none` 子树丢弃 RenderTree / LayoutObject / LineBox 缓存。切回缓存命中的长会话时，`display: none` 切为 `display: grid` 后立即被 `useLayoutEffect` 的几何属性读取强行触发全量同步 Style Recalc + Layout，阻塞主线程数十至数百毫秒；同时 5–8 个保活会话常驻完整 DOM/高亮节点树，导致 LRU 互踢并推高内存。
- **优化方向**：为 `AgentMessageCards` 引入可测高虚拟滚动（或反向分页窗口 + 上滚按需加载）；短期内收口 `useLayoutEffect` 几何读写到单帧 rAF，避免 commit 阶段同步强排，并将保活池软/硬上限下调且与 `message-stream-cache.ts` 对齐。

### S3（P0）：`read_agent_timeline` 对 12–17 MB `.jsonl` 最坏 3 遍扫盘与双重 JSON 解析

- **源码证据**：
  - `src-tauri/src/features/agent_session/lifecycle/observe.rs:39-115`：第 46–54 行每次打开非 running 非 archive 会话都先调用孤儿收口全量扫盘；第 88–89、102–103 行 fallback 路径连续两次各自完整重读日志以提取 effort 与 model。
  - `src-tauri/src/features/agent_session/timeline_orphan_subagents.rs:21-81`：无字节子串预筛，逐行执行完整 JSON 解析。
  - `src-tauri/src/features/agent_session/timeline_replay.rs:27-135,286-326`：归档会话无 `since_log_offset` 时走全量反序列化；运行中会话即使传入 `since_log_offset = Some(cursor)` 也未直接 `seek(cursor)`，而是先倒序扫 50 次主工具调用、逐条 `File::open + seek` 回填助手快照、再从字节 0 正序扫到 `window_start` 查找花名册，最后才丢弃旧偏移数据。
  - `src-tauri/src/features/agent_session/timeline.rs:106-119,260-335`：每行先反序列化为动态 `serde_json::Value`，再 `Value::clone()` 二次反序列化为信封结构体。
- **优化方向**：增量 `since_log_offset` 直接 `seek(cursor)` 仅读 `[cursor..EOF]`；优先直接反序列化为强类型结构体消除中间 `Value` 与 `clone()`；孤儿收口加 `b"\"subagent_roster\""` 字节预筛并与主读取合并；归档日志支持尾部开窗 + 向上翻页；合并 `latest_effort` / `latest_model` 为单次读取。

### S4（P1）：`useSessionWorkspaceCache` 空转重渲染 + 工作区命令串行 fork 11–14 个 `git` 子进程

- **源码证据**：
  - `src/features/agents/session-workspace/use-session-workspace-cache.ts:195-204,267-315,444-518,1026-1042`：请求序号字段存放在缓存对象本身，发起前递增与返回后更新都返回全新对象，导致 `nextCache === baseCache` 永远无法命中；即使文件零变更，每次轮询也触发 2 次 `setCacheVersion`。`refreshCommitHistory` 存在相同缺陷。
  - `src/features/agents/session-workspace/use-session-changes-refresh-policy.ts:81-98`：为维护右栏窄条变更数字徽标，即使抽屉关闭也维持 5s 轮询（抽屉打开 changes/files 时 2s）；且切卡改变 `sessionId` 会立即触发 `get_project_worktree_changes`。
  - `src-tauri/src/features/agent_session/workspace.rs:206-214,344-397,493-498` & `src-tauri/src/git/branch_sync.rs:19-74`：`get_project_worktree_changes` 串行 fork 4–5 个 `git` 子进程（无改动时仍无条件执行 `git diff --numstat -z --no-renames HEAD`；无 upstream 时额外 fork `rev-parse` 与 `rev-list`）。
  - `src-tauri/src/features/agent_session/workspace_commit_history.rs:64-175,204-370`：`get_project_worktree_commit_history` 串行 fork 7–9 个 `git` 子进程。
- **机制**：macOS 上单次 `git` fork 约 80–160ms，切卡并发调用上述两条命令瞬间产生 11–14 个 `git` 子进程，拖慢响应 0.7–1.5s；前端每 2–5s 空转带动 `SingleWindowSessionsPane`、`AgentsSessionPane` 与 `ExecutionRightDock` 持续重渲染。
- **优化方向**：将请求序号移出缓存对象到独立 ref/Map，未变化时直接返回原对象引用；切卡命中缓存且冷却窗口内跳过立即 `git status`；后端改用 `git status --porcelain=v2 --branch -z --untracked-files=all` 合并分支/ahead-behind 查询并在无 tracked 改动时跳过 `numstat`；合并提交历史前置 `rev-parse` 探测。

### S5（P1）：首次切入/淘汰重建并发 IPC 风暴与前端 $O(N^2)$ `HYDRATE`

- **源码证据**：
  - `src/features/agents/message-stream/use-workspace-file-existence.ts:195-210` & `src-tauri/src/features/agent_session/workspace_commands.rs:132-140`：每条助手消息渲染时无并发上限地并发调用 `stat_project_worktree_file`（长会话瞬间 50–150+ 次独立 `spawn_blocking` + SQLite + worktree 校验 IPC）。
  - `src/features/agents/composer/use-agent-models.ts:104-112`（无跨会话缓存）、`src/features/agents/composer/use-agent-slash-commands.ts:74-79`（未输入 `/` 也立即拉且无缓存）、`src/shared/agent-skills/use-agent-skills.ts:154-205,272`（仅去重 inFlight，命中缓存仍重发 IPC）。
  - `src/features/agents/message-stream/message-stream-reducer.ts:154-194,453-685`：`HYDRATE` 与 `EVENT_BATCH` 在 `reduce` 内逐条复制整个 `entries` 数组并线性检索，800 条消息产生约 32 万次数组元素复制（$O(N^2)$）。
  - `src/features/agents/message-stream/agent-markdown.tsx:396-447` & `src/features/agents/message-stream/message-code-block.tsx:136-139`：首帧对所有历史消息同步运行 `ReactMarkdown`（remark/rehype）与 `hljs.highlight`。
- **优化方向**：`stat_project_worktree_file` 改为批量 IPC 并仅探测视口可见消息；Composer 元数据按作用域缓存，`slash_commands` 懒加载，`useAgentSkills` 命中未过期缓存短路跳过；`HYDRATE` 内部改为可变数组 + `Map<entryId, index>` 一次构建（$O(N)$）。

### S6（P2）：侧栏抽屉 / Team / TUI 切卡重复拉取与卸载重建

- **源码证据**：
  - `src/features/agents/session-side-panel/session-issue-panel.tsx:76-84`：每次切卡调 `listIssues({ projectId })` 拉全量后前端 `.find()` 单条，无缓存。
  - `src/features/agents/session-side-panel/session-skill-receipts-section.tsx:41`：每次切卡无缓存重发 `listSessionSkillReceipts`。
  - `src/features/agents/session-pane/agents-session-pane.tsx:390-405`、`src/features/agents/session-workspace/session-workspace-tabs.tsx:125-133`、`src/features/agents/workflow-run/team-collab/use-team-collab-events.ts:226`：非当前保活 Team 会话被置空 `executionKind` / `memberTabs` / `teamCollabContent`，切回时销毁重建整棵 `TeamCollabOverviewPanel` 并重拉全套事件。
  - `src/features/agents/session-pane/use-agent-tui-session-resume.ts:121-163`：运行中或不支持续接的 TUI 切回时未记录已探测 key，每次都重跑 `listAgentModels` 与 `readAgentSessionTerminal(maxBytes: 1)`。
  - `src/features/terminals/terminal-surface-return-scroll.ts:229-277,363-377`：切回 TUI 时在 `useLayoutEffect` 内同步 `fitAddon.fit()` + `new WebglAddon()` + `clearTextureAtlas()` + `refresh()`。
- **优化方向**：抽屉单条查询或加短 TTL 缓存；保活池内的 Team 会话保留稳定槽位并由 `isActive` 控制刷新；TUI 续接探测仅在非运行态且未探测时执行，WebGL 重建延后一帧。

---

## 三、稳态运行时 CPU、SQLite、IPC 与轮询瓶颈（R1–R4）

### R1（P0 — 实测后端 ~76%–78% CPU）：Antigravity 高频冷开外部 SQLite 扫描无索引表

- **源码证据**：
  - `src-tauri/src/agent/antigravity_streaming/subagent_watcher.rs:34,274-354`：每个 `agy acp` 会话起 1 个独立线程，活跃期每 `200ms` 执行一次扫描。
  - `src-tauri/src/agent/antigravity_streaming/subagent_discovery.rs:128-193,265-295`：每次扫描冷开 `~/.gemini/antigravity-cli/conversation_summaries.db`（执行递归 CTE 后关闭）；新候选父会话从头逐行 `serde_json::from_str` 全量解析 `transcript.jsonl`。
  - `src-tauri/src/agent/antigravity_streaming/detached_continuation.rs:248`：detached 静默期内在同一 `200ms` tick 内再冷开一次该库检查整棵树运行态。
  - `src-tauri/src/features/agent_session/active_time_heartbeat.rs:27,82-125`、`src-tauri/src/features/agent_session/tui_antigravity_turn_sync.rs:79-119,179-269`、`src-tauri/src/features/agent_session/tui_antigravity_question.rs:27-88`：每 `5s` 对每个运行中 Antigravity TUI 会话冷开该库跑递归 CTE，并读取 `transcript.jsonl` 尾 64KB（超 64KB 行回退全文件读取）。
- **优化方向**：在 watcher / sync 线程内复用单条只读连接（配合 `(dev, ino)` 检测重开）；轮询前先 `stat` 检查数据库主文件与 `-wal` 的 `(mtime, size)` 未变直接跳过；拉大 `SubagentWatcher` 轮询间隔（如 500–1000ms）并按连续无变化退避；在同一 tick 内复用已查询的 `descendants` 结果避免二次开库。

### R2（P0）：44 项目跨项目 N+1 SQL + 同步 `is_dir()` + 前端 `setAllSessions` 无结构共享

- **源码证据（后端）**：
  - `src-tauri/src/features/agent_session/cross_project_list.rs:58-123,167-207,282-339`：`list_agent_sessions(None)` 遍历 44 个项目串行执行 reconcile、重复查项目信息、清理检查与 4 表 JOIN（单次 `176+` 条 SQL）；`list_monitored_agent_sessions`（浮窗 `session-monitor`）传 `status = None`，同样拉取全部 512 条历史会话执行全套循环。
  - `src-tauri/src/features/agent_session/storage_cleanup.rs:18-50,213-239`：在只读列表路径内执行清理，每次 `fs::canonicalize(data_dir)`，每 `30s` 节流窗到期时对 44 个项目执行 `88` 次 `UPDATE ... RETURNING`。
  - `src-tauri/src/features/agent_session/issue_sessions.rs:30-60` & `src-tauri/src/features/agent_session/original_session.rs:32-76`：为返回列表的每条会话计算原始会话可用性，执行 `500–1000` 次同步 `is_dir()`（`stat` 系统调用）。
  - `src-tauri/src/features/issue/cross_project_board.rs:76-127`、`src-tauri/src/features/issue/github_issue_mirror/board.rs:50-71,156-199`、`src-tauri/src/db/issue_repository.rs:84-103`、`src-tauri/src/db/issue_session_query.rs:144-184`：跨项目看板遍历 44 个项目 × 约 13 条 SQL = `~570` 条 SQL，主会话关联子查询在非索引列 `CASE` 排序。
- **源码证据（前端）**：
  - `src/app/single-window/use-single-window-session-lifecycle.ts:121-136,174-184`：11 个 running session 每次触发 `agent-session-list-changed`，120ms 防抖后全量拉回 512 个全新对象并 `setAllSessions`。
  - `src/features/agents/workflow-run/use-workflow-runs-workbench.ts:224-232` -> `src/features/agents/workflow-run/use-single-window-workflow-bridge.tsx:214-220` -> `src/features/agents/single-window/single-window-sessions-pane.tsx:287-296` -> `src/features/agents/session-pane/agents-session-pane.tsx:407`：`sessions` 引用变 -> 重算 `runsByDisplaySessionId` 新对象 -> 击穿全部 5–8 个保活 `SessionWorkspacePane` 的 `React.memo`；侧栏最多 512 行同样全部失效。
- **优化方向**：后端跨项目会话列表与看板改为全局单 SQL 聚合（分别从 176+ 降至 ~2 条、~570 降至 ~10 条）；浮窗仅查活跃/监控态会话；将清理逻辑从只读列表剥离；`original_session_unavailable_reason` 改为按需探测或单次请求内路径去重；前端 `setAllSessions` 做 per-item 结构共享，并使用 ref 稳定成员 Tab 关闭回调。

### R3（P1）：流式事件写放大、`outbox_worker` 绕池全表扫写与连接池开销

- **源码证据**：
  - `src-tauri/src/agent/broadcaster_persistence.rs:207-291` & `src-tauri/src/db/agent_session_repository.rs:682-695,766-856`：流式事件持久化未包裹显式事务，单次事件产生 4–8 个独立 autocommit 写事务；每 750ms 的 `latest_output` 更新会递增 `last_active_at`，触发 2 棵 1,854 行二级索引 B-tree（`idx_agent_sessions_status_last_active_at` 与 `idx_agent_sessions_project_id_status_last_active_at`）删除旧键再插新键与 `balance` 重平衡；`update_provider_session_id` 写后多余 `SELECT find_by_id` 且结果被丢弃。
  - `src-tauri/src/features/issue/outbox_worker.rs:24,117-153,231-260` & `src-tauri/src/db/issue_outbox_repository.rs:103-110` & `src-tauri/migrations/0079_unified_issue_links_sources_and_outbox.sql:298-304`：每 `10s` 绕过连接池冷开冷关主库并重跑 6 条 PRAGMA，空队列下无条件执行 `UPDATE issue_sync_outbox ... WHERE status = 'sending' AND updated_at <= ?1`，缺乏 `(status, updated_at)` 部分索引导致每 10s 全表扫写抢占写锁。
  - 全仓仍有约 `40` 处直接调用 `DatabaseConfig::new(...).open()` 绕过 `connection_pool.rs`。
  - `src-tauri/src/db/connection_pool.rs:80,141-151,208-246`：单次命令借还触发 2 次 `fs::canonicalize` + 3 次 `fs::metadata` + 3 次全局锁；`MAX_IDLE_PER_BUCKET = 6` 在切卡并发 >6 条命令时被击穿冷开连接。
  - `src-tauri/src/features/agent_session/commands.rs:274-294`、`src-tauri/src/features/agent_session/workspace_commands.rs:365-386`、`src-tauri/src/local_data_service.rs:33-58`：进入 `spawn_blocking` 前在 async 线程同步争抢 `std::sync::Mutex<LocalDataService>` 并调用 `Path::exists()`。
- **优化方向**：流式落库合并单事务/单条 `UPDATE`；解耦 `latest_output` 预览写与 `last_active_at` 索引列更新；移除废弃的回查；`outbox_worker` 接入连接池、加只读短路查询与部分索引 `WHERE status IN ('pending', 'sending')`；合并 `connection_pool.rs` 的初始化检查与借出流程并适当上调池上限（12–16）；`local_data` 加无锁快路径。

### R4（P2）：IPC 扇出、前端运行时零碎开销、索引缺口与全量轮询表

- **事件流全量快照与跨窗口扇出**：
  - `src-tauri/src/agent/agent_event_broadcaster.rs:346-356`、`src-tauri/src/commands/app_setup.rs:63` 使用 `app_handle.emit` 全局广播，连同 4ms/64KB 终端输出与全部后台流式事件一并发送给不消费它们的 `session-monitor` 浮窗。
  - `AcpTextAccumulator` 每次 80ms 发射完整累积正文快照，100KB 长回复累计 clone/IPC 传输量达 $O(L^2)$（约 `6 MB+`）。
  - `src-tauri/src/agent/agent_event_broadcaster.rs:504-518`：每次 `TurnCompleted` 裸起 OS 线程 `sleep(4s)` 执行宽限收口，应改挂共享定时轮或 tokio timer。
- **前端零碎开销**：
  - `src/shared/tauri-event/shared-tauri-event-bus.ts:36-42,127-143`：每条事件执行 3 次 `Array.from`。
  - `src/shared/i18n/i18n-provider.tsx:249-278`：`useI18n()` 在每个组件内无条件调用 `useTranslation()` 并创建兜底 Proxy 对象。
  - `src/features/agents/message-stream/highlighted-diff-block.tsx:287-335`：展开 Diff 时逐行重编正则并逐字符切片匹配 12 个正则。
  - `src/app/single-window/use-execution-attention.ts:187` 与 `src/features/agents/session-notifications/use-agent-session-notifications.ts:70`：接收全部 11 个 running session 流式事件（后端可分离控制事件通道与流式正文通道）。
- **同步 PTY 命令持锁风险**：`src-tauri/src/features/agent_session/tui_terminal_commands.rs:21-59` 与 `src-tauri/src/features/project_terminal/commands.rs:77,156-209` 在订阅/恢复时若撞上后台 32 MB 日志裁剪（持 `session.log` 锁重写文件），会阻塞 Tauri 同步调用线程。
- **缺失索引清单**：`issue_sync_outbox` 缺 `WHERE status IN ('pending', 'sending')` 部分索引；`agent_sessions` 缺 `WHERE del = 0 AND status = 'running'` 极小部分索引及 `provider_session_id` 索引；`src-tauri/src/db/event_repository.rs:87-109` 使用 `json_extract` 表达式 `LEFT JOIN`（`issue_actions` 表 `7,204` 行）。
- **前端定时器与事件驱动刷新清单**：

| 位置 | 间隔 / 触发 | 门控 | 触发动作 | 随 44 项目 / 512 会话放大 |
| --- | --- | --- | --- | --- |
| `src/features/agents/session-workspace/use-session-workspace-cache.ts:1026` | 2s（抽屉）/ 5s（关闭仍跑） | 可见 + 聚焦 + 有效会话 | `get_project_worktree_changes` + 空转 2 次重渲染 | 否（当前 1 个） |
| `src/features/agents/session-workspace/use-session-workspace-cache.ts:1032` | 5s | 上述 + 展开已提交历史 | `get_project_worktree_commit_history` + 空转 2 次重渲染 | 否 |
| `src/features/agents/session-workspace/use-session-workspace-cache.ts:1038` | 5s | 上述 + files Tab 打开 | 按展开目录并发拉取文件树 | 随展开目录数 |
| `src/shared/workspace/use-active-file-refresh.ts:241` & `src/features/agents/session-workspace/session-workspace-change-tab.ts:238` | 3s | 当前 file / 未提交 change Tab + 聚焦 | `stat_project_worktree_file` | 否 |
| `src/features/terminals/terminal-surface.tsx:388` & `src/features/terminals/project-terminal-status-bar.tsx:183` | 2s | 仅当前可见终端 | `read_agent_session_terminal` / `read_project_terminal_cwd` | 否 |
| `src/features/agents/message-stream/subagent-activity-card.tsx:94` | 1s | 运行中子代理 + 可见 + 聚焦 | 本地计时文本刷新 | 仅可见卡片 |
| `src/features/agents/session-notifications/use-agent-session-monitor.ts:226` | 10s + list-changed（500ms） | 浮窗打开 | `list_monitored_agent_sessions()`（全 44 项目） | **是** |
| `src/app/single-window/use-single-window-session-lifecycle.ts:174` | list-changed（120ms 防抖） | 全局常驻 | `list_agent_sessions(null)`（全 44 项目 / 512 行） | **是** |
| `src/features/agents/workflow-run/use-workflow-runs-workbench.ts:132` | 事件驱动（100ms 防抖） | 全局常驻 | `list_workflow_runs({})` | 随工作流 run 数 |

---

## 四、内存、子进程、线程与磁盘膨胀根因（M1–M5）

### M1（P0 — `<defunct>` 僵尸进程）：子进程自然退出时未调用 `wait()`

- **源码证据**：
  - `src-tauri/src/agent/codex_app_server/transport.rs:148-151,324-382`：stdout 读取线程未持有子进程句柄，退出监视占位函数直接忽略状态；子进程崩溃或 EOF 后只要句柄仍在注册表中就不会触发 `Drop`，导致持续 `<defunct>`。
  - `src-tauri/src/features/code_language/host.rs:60-130` & `src-tauri/src/features/code_language/reader.rs:94-137`：语言服务读线程同样未持有 `Child` 句柄，异常退出后若注册表未触达也会残留僵尸进程。
- **优化方向**：对齐 `src-tauri/src/agent/claude_streaming/transport.rs:287-297` 与 `src-tauri/src/agent/antigravity_streaming/transport.rs:395-400`，向读线程传入 `Arc<Mutex<Option<Child>>>`，在 EOF 时立即 `take()` + `wait()` 并通知注册表清理。

### M2（P1 — `535 MB` 草稿泄漏）：`issue-attachment-drafts` 只写不删

- **源码证据**：
  - `src-tauri/src/features/issue/attachment.rs:94,151-190` 与 `src-tauri/src/features/agent_session/attachment_storage.rs:41-75`：起草时写入 `issue-attachment-drafts/`，提交创建 Issue 或会话时使用 `fs::copy` 复制到正式目录，从未删除源文件。
  - `src-tauri/src/lib.rs:64-78`：启动期后台任务无任何草稿目录 TTL 清理逻辑。
- **优化方向**：提交成功后删除源草稿文件；应用启动后台清理超 TTL（如 24h）孤儿草稿文件，即可直接释放约 `535 MB`。

### M3（P1 — `3.1 GB` `agy acp` 驻留与 `106` 线程 / `239` FD 构成）

- **源码证据**：`src-tauri/src/agent/session_registry.rs:16-190`、`src-tauri/src/app_state.rs:116-162`。注册表为无界 `HashMap`，仅在删除、归档、切换展示模式、移除项目或关闭主窗口时销毁子进程；单窗口跨项目模式下完成 Turn 的 `agy acp` 进程无限期驻留。
- **线程与 FD 实算构成**：
  - `19` 个活跃 PTY（zsh / TUI）× 2 线程（读循环 + 阻塞 `wait()`）= `38+` 线程，`38+` FD；
  - `9` 个常驻 `agy acp` × 3 线程（stdout + stderr + 200ms `SubagentWatcher`）= `27` 线程，`36` FD；
  - 固定常驻后台线程 `9` 个（日志写、5s 心跳、tui-hook socket、10s outbox、PTY latest_output、PTY title、4ms 终端输出合并、80ms 流定时轮、workflow-gate socket）；
  - SQLite 连接池（最多 6 条）+ 5 条绕池后台长连接（`BroadcasterDbPool` 等）≈ `11` 条连接 × 3 FD（db/wal/shm）≈ `33` FD；
  - Tokio worker / `spawn_blocking` / macOS GCD & WebKit 线程 ≈ `25–40` 线程。
- **优化方向**：为 `AgentSessionRegistry` 增加基于空闲 TTL 与活跃槽位上限的休眠回收机制（保存 `provider_session_id` 的 idle 会话优雅 `shutdown`，下次发消息透明 `resume`）。

### M4（P1/P2 — `WebKit.WebContent` `1.15 GB` 内存拆解）

- **核心占比**：5–8 个保活但未虚拟化的长 JSON 会话完整 DOM / 高亮树与双份 React Fiber / `MessageStreamState`（估计 `300–700+ MB`）。
- **次级滞留源**：
  - `src/features/agents/session-workspace/session-workspace-cache-store.ts:24`：保留最多 `20` 个会话的完整 `fileTab.content`、`changeTab.diff`（含 base64 预览）与 `multiDiff.files`。
  - `src/shared/use-monaco-editor-ready.ts:7-32`：首次加载 Monaco 后编辑器与 language workers 永久驻留（`80–200 MB`）。
  - `src/features/terminals/terminal-xterm-options.ts:34`：每个 xterm 实例 `scrollback: 10_000` 行，项目终端卡数量无上限且每个保活会话最多 10 个内嵌终端。
  - `src/features/agents/message-stream/html-prototype-card.tsx:365-374`：未接入 `MessageStreamActiveContext`，后台会话中的沙箱 `<iframe srcDoc>` 持续驻留。
  - 无界模块缓存：`src/shared/agent-skills/use-agent-skills.ts:65`、`src/shared/workspace/use-active-file-refresh.ts:48`、`src/features/agents/session-workspace/session-workspace-change-tab.ts:47`、`src/features/agents/composer/use-agent-composer.ts:111-112`、`src/features/agents/session-notifications/use-agent-session-notifications.ts:45` 及最多 64 张解码位图的 `src/features/agents/message-stream/use-session-image-preview.ts:27`（`50–150 MB`）。

### M5（P2 — `731 MB` 会话日志与 `72.4%` 软删死数据）

- **源码证据**：
  - `src-tauri/src/agent/session_log_coalesce.rs:15-17,118-174`：长消息每增长 `16 KB` 追加一整份完整累积快照（$O(L^2 / 16\text{KB})$ 写放大），单条 `tool_call` 上限 `64 KB`；
  - `src-tauri/src/agent/session_log_handle.rs:58-77` & `src-tauri/src/features/agent_session/session_log_archive.rs:21-85`：无单文件上限、无全局磁盘预算、无归档压缩（gzip 通常可压缩 5–10 倍）；
  - `src-tauri/src/features/agent_session/cross_project_list.rs:26`：每项目保留 50 条已完成会话（44 项目上限 `2,200` 个），崩溃孤儿文件与非 completed 历史无启动清理。
  - 数据库 `agent_sessions` 中 `1,342 / 1,854`（`72.4%`）为 `del = 1` 软删死行，但 3 个二级索引均非部分索引，仍参与 B-tree 维护。

---

## 五、近期已落地优化对照（不重复投入）

| 提交范围 | 已确认生效项 | 仍存在缺口 / 上游击穿 |
| --- | --- | --- |
| `v0.0.23..HEAD` 6 笔后端优化 | `33c7aaac`（初始化缓存与迁移只读快路径）、`6ec1d563`（连接池）、`d8a82cdc`（部分热路径索引）、`dd6e62f0`（单项目看板下推）、`4f9cdaa9`（状态过滤与 30s 清理节流）、`955699a6`（空闲心跳短路） | 全仓仍有 ~40 处绕池开库；跨项目列表仍 44 项目循环 N+1；外部 `conversation_summaries.db` 未池化且每 200ms 冷开 |
| `775e0510` | `isOpenSession` 收紧 + 硬上限 8；隐藏 Tab 卸载 Monaco 与浏览器 iframe；项目终端宿主与单会话终端挂载 LRU 上限 4；4 个辅助缓存加 200 条 LRU；隐藏 JSON 会话流改为 200 条有界 ref 缓冲 | 消息流本身未虚拟化；保活池上限（8）与 `message-stream-cache.ts`（5）错配；`HtmlPrototypeCard` iframe 未随后台卸载 |
| `aa360f5a` | `MessageStreamActiveContext` 隔离 `AgentMessageCards`；纯切卡（无列表变更事件）下后台未变 `SessionWorkspacePane` 的回调引用已稳定 | `SingleWindowHeader`、`SingleWindowActivityBar`、`SingleWindowTerminalsHost`、侧栏全量行仍被 S1 击穿；列表事件到来时保活 `SessionWorkspacePane` 仍被 R2 击穿 |

---

## 六、按优先级分批实施路线图

| 批次 | 优先级与风险 | 核心内容 | 预期收益 |
| --- | --- | --- | --- |
| **Batch 1** | **P0・高投入产出比 / 低风险** | 1) Antigravity `SubagentWatcher`（200ms）与 `AntigravityTuiTurnSync`（5s）复用只读连接 + `(mtime, size)` 跳过 + 退避；<br>2) 修复 `CodexTransport` 与 `LanguageHost` EOF `wait()` 回收；<br>3) `outbox_worker` 接入连接池 + 只读短路 + 部分索引；<br>4) `persist_stream_event_to_db` 单事务合并 + `latest_output` 解耦 `last_active_at` 索引写放大；<br>5) `issue-attachment-drafts` 提交后删源 + 启动 TTL 清理；<br>6) 前端修复 S1（稳定导航/切卡/MRU 回调、共享侧栏 ContextMenu、`QuickJumpDialog` 早退）、修复 S4 前端空转（序号移出缓存对象）、修复 R2 前端（`setAllSessions` 结构共享 + ref 稳定成员 Tab 回调） | 后端 CPU 预计直降 60%–75%；清零 `<defunct>` 僵尸；立即回收 ~535 MB 磁盘；显著消除切卡时的全量行/壳层/后台空转重渲染 |
| **Batch 2** | **P1・切卡核心提速 / 中低风险** | 1) `read_agent_timeline` 增量 `seek` + 消除 `Value::clone()` + 孤儿收口字节预筛 + 归档尾部开窗 + 合并 effort/model 单次读取；<br>2) `list_agent_sessions(None)` / `list_monitored_agent_sessions` / `list_issues(None)` 去 44 项目循环 N+1 与同步 `is_dir()`，清理移出只读列表；<br>3) `read_workspace_changes` 改 `git status --porcelain=v2 --branch -z` 并跳过无改动 `numstat`，合并 `commit_history` 前置探测；<br>4) 前端批量 `stat_project_worktree_file` + 可见区探测、Composer 元数据缓存与懒加载、`HYDRATE` $O(N)$ 化、抽屉/Team/TUI 切卡去重 | 冷开与切回大 `.jsonl` 会话耗时大幅下降；跨项目刷新 SQL 从 176+/~570 条降至数条；切卡 `git` 子进程从 11–14 个降至 1–3 个；消除首次切入 IPC 风暴 |
| **Batch 3** | **P1・根治内存与回流 / 中高复杂度** | 1) `AgentMessageCards` 虚拟滚动或反向分页窗口 + 上滚加载；<br>2) 消除 `useLayoutEffect` 切卡同步强制回流（收口 rAF）；<br>3) 保活池软/硬上限与 `message-stream-cache.ts` 对齐收敛；<br>4) `HtmlPrototypeCard` 接入可见性后台卸载 iframe；<br>5) 收缩 `SessionWorkspaceCache` 大正文与清理无界模块缓存 | `WebKit.WebContent` 从 `1.15 GB` 显著回落；长会话切卡实现稳定瞬开且零布局抖动 |
| **Batch 4** | **P2・长效治理** | 1) `AgentSessionRegistry` 空闲常驻 `agy acp` 自动休眠回收与透明 `resume`；<br>2) 高频事件改为 `emit_to("main")` 定向投递 + 增量 delta 协议 + 控制事件通道拆分；<br>3) `session-logs` 全局容量上限、孤儿清理与归档压缩；<br>4) 残余 ~40 处绕池开库收敛、`connection_pool.rs` 借还优化、`del = 1` 死行物理清理、部分索引补齐、`TurnCompleted` 定时轮化、`useI18n()` 去冗余 Proxy 与 `HighlightedDiffBlock` 预编译正则 | 回收 GB 级后端子进程 RSS 与数百 MB 归档日志；降低长期运行的线程、FD 与 WAL 抖动 |
