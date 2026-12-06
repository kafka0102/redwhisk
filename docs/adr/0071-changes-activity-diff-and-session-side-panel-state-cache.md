# 0071. 变更 Activity 的 Diff / 多文件视图与时间轴展开态运行期缓存

## 状态

采纳（已执行）。修订 [ADR-0018](./0018-code-changes-independent-activities.md) 第 4 条「切到 code 时 diff 重置」及 [ADR-0041](./0041-changes-activity-snapshot-on-remount.md) 中对应「不跨 code↔changes 保留 diff」的前提。

## 背景

[ADR-0018](./0018-code-changes-independent-activities.md) 将代码与变更拆为两个独立卸载/挂载的顶层 Activity 时，将 `useCodeWorkspaceDiff` 置于 `ChangesActivity` 内部状态；[ADR-0041](./0041-changes-activity-snapshot-on-remount.md) 随后为未提交列表与已提交历史引入了进程内 SWR 快照缓存，但出于当时 ADR-0018 第 4 条的前提未把 `ChangesActivity` 加入 `activity-keep-alive`，也未持久化右侧 diff、多文件视图与时间轴折叠展开态。

用户实际在单窗口工作台高频于「代码 ↔ 分支（变更）↔ 终端」或不同项目/主视图之间来回切页时，每次切回 `ChangesActivity` 右侧都会重置回「请选择变更文件。」空态，左侧已展开的提交记录也被折叠，打断代码审查与修改对照流。另一方面，直接把 `ChangesActivity` 加入全局 `keep-alive` 仍会引入后台 Git 轮询与常驻整棵 DOM 的内存开销。因此应在保持 `ChangesActivity` 条件渲染卸载模型的同时，将 `diffTab`、`multiDiff` 与 `expandedCommitHashes` 纳入既有的进程内缓存体系。

## 决定

1. **共享变更面板支持受控与非受控双模式展开态**：
   - `src/shared/workspace/workspace-changes-view.tsx` 将 `CommittedChangesTimelineProps.expandedCommitHashes` 放宽为 `ReadonlySet<string>`。
   - `src/shared/workspace/workspace-changes-panels.tsx` 新增可选 props `expandedCommitHashes?: ReadonlySet<string>` 与 `onToggleCommit?: (hash: string) => void`：省略时维持内部 `Set<string>` 非受控自管，传入时优先采用受控展开集合并把点击切换委托给父层（为 `ChangesActivity` 与后续 Session 侧栏持久化提供统一受控 seam）。
2. **进程内缓存按「项目 + 工作区路径」扩展（`changes-workspace-cache.ts`）**：
   - 保持 `CachedChangesWorkspaceState` 原有 4 字段签名不变，兼容存量夹具。
   - 新增按 `workspaceDataKey(projectId, workspacePath)` 键控的 `workspaceDiffDataCache`（存储 `{ diffTab, multiDiff, generation }`，其中 `generation` 单调递增）与 `workspaceExpandedCommitsCache`（存储 `ReadonlySet<string>`），并随 `resetChangesWorkspaceCacheForTests()` 一并清空。
3. **`useCodeWorkspaceDiff` 持久化、静默复检与防竞态**：
   - 遵循 `react-hooks/set-state-in-effect` 规范，切换 `projectId`/`workspacePath` 时在 render 期按 `scopeKey` 同步切换快照，不在 `useEffect` 体内同步调用 `setState`。
   - 所有拉取与清理操作（`openChange`、`openCommittedChange`、`openCommitChanges`、`clear`、重挂载复检/补拉）均以缓存内单调 `generation` 保护；即使组件在途请求结算前已卸载，只要对应键的 `generation` 未被新操作覆盖，结算结果仍写入缓存，下次重挂载立即可见。
   - 重挂载或切换 `(projectId, workspacePath)` 时按视图种类执行一次复检/续拉：
     - **未提交单文件（`commitHash == null`）**：首帧立即回填缓存（若此前非加载中则 `isLoading` 保持 `false`），后台静默发起一次 `readProjectWorktreeDiff`；内容经 `areDiffContentsEqual` 判定完全相等时保留原引用不做替换；内容变化时静默更新 `diff`；遇到 `fileNoUncommittedChanges` 时清空当前键缓存与 state（回到空态「请选择变更文件。」）；遇到 `isTransientWorkspaceCapacityError` 时保留既有缓存 `diff` 不清空；其他非临时错误置 `diff: null` 并展示 `errorMessage`。
     - **已提交单文件（`commitHash != null`）**：`!isLoading && diff != null && errorMessage == null` 时零 IPC 直接复用缓存；切走时仍在加载中或无可用 diff 时自动补拉。
     - **提交级 `multiDiff`（`details` / `summary`）**：全部文件均 `!isLoading` 时零 IPC 直接复用；存在 `isLoading: true` 文件时仅对未完成文件按 `MULTI_DIFF_CONCURRENCY` 并发补拉，已完成文件保持原状。
   - `clear()` 递增对应键的 `generation` 并清空缓存中的 `diffTab`/`multiDiff`，拦截失效在途请求落地。
4. **`ChangesActivity` 接线与分支切换语义保持**：
   - `ChangesActivity` 按 `(projectId, selectedRootWorkspacePath)` 从缓存读取、同步并更新 `expandedCommitHashes`，通过 `CodeWorkspaceChangesView` 透传给 `WorkspaceChangesPanels`。
   - 分支切换或失效 worktree 回退（`onRootChange`）时同时清空当前根的 diff 与已展开提交项（含缓存），不跨分支串用。

## 后果

- 修订 [ADR-0018](./0018-code-changes-independent-activities.md) 第 4 条：用户切离变更页（如切到代码、终端、Sessions 或切换项目）再切回时，上次打开的单文件 diff、提交多文件视图与时间轴展开项首帧立即可见，不闪加载态与空态；同时继续保留两者的独立分支选择、独立缓存及条件渲染模型。
- 保留 [ADR-0041](./0041-changes-activity-snapshot-on-remount.md) 的架构前提：依然不把 `ChangesActivity` 放入 `activity-keep-alive`，避免后台常驻 DOM 与无谓轮询，改为通过 `changes-workspace-cache.ts` 统一承载运行期内存快照。
- 未提交单文件重挂载后台静默复检兼顾一致性与流畅度：内容未变零重渲染，文件已提交/还原自动退回空态，临时文件句柄耗尽不误清旧视图。
- 缓存仅存在于应用运行期内存，不持久化到磁盘，重启应用后从空态重新开始。

## 考虑过的替代方案

| 方案 | 未采纳原因 |
| --- | --- |
| 将 `ChangesActivity` 加入 `activity-keep-alive` | 会常驻整棵变更视图 DOM 与状态树，且与共享壳层及既定内存快照体系不一致 |
| 重挂载对已提交 diff 与已完成 `multiDiff` 也无条件重拉 | 已提交历史不可变，重复走 IPC 会造成无谓开销与并发竞争 |
| 重挂载对未提交 diff 直接复用旧缓存而不后台复检 | 用户在代码页、终端或外部工具修改/提交文件后切回变更页会看到过期 diff |
| 仅在 hook 局部 `useState` / `useRef` 保存并在卸载时丢弃在途请求 | 请求在切走期间完成时结果会丢失，重挂载又得从头加载 |

## 代码事实来源

- 共享变更面板受控扩展：`src/shared/workspace/workspace-changes-view.tsx`、`src/shared/workspace/workspace-changes-panels.tsx`、`src/shared/workspace/workspace-changes-panels.test.tsx`
- 变更缓存与 hook：`src/features/changes/changes-workspace-cache.ts`、`src/features/changes/use-code-workspace-diff.ts`、`src/features/changes/use-code-workspace-diff.test.tsx`
- Activity 与视图接线：`src/features/changes/code-workspace-changes-view.tsx`、`src/features/changes/changes-activity.tsx`、`src/features/changes/changes-activity.test.tsx`
- 领域语言与相关 ADR：[CONTEXT.md](../../CONTEXT.md)、[ADR-0018](./0018-code-changes-independent-activities.md)、[ADR-0041](./0041-changes-activity-snapshot-on-remount.md)
