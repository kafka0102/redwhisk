# 测试夹具与基线排查

本文件收纳编写测试与排查基线时按需查阅的夹具字典、特殊环境守卫及基线对照命令；核心验收标准见 [测试与验证策略](./strategy.md#验收重点)。

## 前端跨 Feature Mock 与共享夹具

- 前端跨 feature 测试文件同样受 [check-frontend-feature-boundaries.mjs](../../scripts/check-frontend-feature-boundaries.mjs) 静态 `import` / `export` / `import()` 棘轮约束，mock 存量跨 feature 模块须使用 `vi.hoisted()` + `vi.mock("<path>")`（禁止新增静态导入）。
- 构造 `AgentSessionListItem` 测试数据时统一复用 `src/test/agent-session-fixture.ts` 的 `makeAgentSession`（传 `overrides`）。
- 构造 `IssueBoardRecord` / 工作流节点测试数据时优先复用集中夹具工厂（`src/test/issue-fixture.ts` 的 `makeIssueBoardRecord` 与各域共享 fixture，后端 Rust 复用 `src-tauri/src/features/workflow/engine/state_machine_test_fixtures.rs`），禁止在新增测试中手写完整对象字面量，降低 DTO 扩展时的跨文件改动成本。
- jsdom 驱动富文本编辑器（Quill）输入统一复用 `src/test/rich-text-editor-helpers.ts` 的 `setRichTextEditorValue`。
- 断言确认弹窗（底层为 `role="dialog"` + `[data-slot="alert-dialog-icon"]`，非 `role="alertdialog"`）统一复用 `src/test/alert-dialog-helpers.ts` 的 `expectAlertDialog` / `expectNoAlertDialog`。
- 窗口焦点响应式 mock 统一复用 `src/test/window-focus-mock.ts` 的 `useMockWindowFocus` / `useMockWindowFocusState` / `setMockWindowFocused` / `setMockWindowNativeSupported` / `resetMockWindowFocus` / `createWindowFocusModuleMock`（配合 `vi.mock(".../shared/window/use-window-focus", async () => (await import(".../test/window-focus-mock")).createWindowFocusModuleMock())` 避开 hoisting，兼容 `React.memo` 叶子组件订阅与 `useAppWindowFocus` 双 hook）。
- 异步子内容断言禁止对常驻容器使用 `within(await screen.findByRole(...)).getByText(...)` 竞态写法（父容器先行就绪会导致 `.getByText` 抢跑），应对目标子文本自身 `await within(region).findByText(...)`。
- 临时突变验证（「删掉即红」）后优先用 `git checkout -- <file>` 还原干净基线生产文件（若该文件已有本地未提交改动，先做最小单行替换并核对 `git diff` 还原），避免反复手工改写。
- 共享秒级定时器与自定义 ESLint 规则指针：参见 [性能与并发规范](../standards/performance.md#7-后台失焦不轮询聚焦门控) 与 `eslint-rules/no-raw-set-interval.js`，新增多组件共享时钟优先集中放入 `src/shared/workspace/` 底座，避免在业务目录分散改动 `eslint.config.js` 触发全仓 `format` / `lint`。
- 本地直跑全量 `pnpm test` 若在高负载下出现非本次改动重测（如 `studio-*-coverage.test.tsx`）15s 超时，先用 `VITEST_MAX_WORKERS=2 pnpm test` 降并发复验。

## Rust `git merge --no-edit` 锁定

- `Command::output()` 子进程为非 TTY，Git 默认不启动编辑器；锁定 `--no-edit` 时在 `#[cfg(test)]` 中配合 `core.editor = false` 使用 `src-tauri/src/git/command.rs` 的 `with_git_merge_autoedit` 守卫（传 `"yes"`），避免删掉 `--no-edit` 仍绿。

## Rust 进程环境锁、共享夹具与 macOS TempDir

- 进程级环境变量（`HOME` / `PATH` / `REDWHISK_*` 等）在 Rust 测试中全局共享；任何修改进程环境变量的测试都必须持有 [test_support.rs](../../src-tauri/src/agent/test_support.rs) 的 `pty_test_lock()` 守卫，禁止各模块自建独立 `Mutex`（由 `scripts/check-rust-test-env-lock.sh` 拦截）。
- 验证锁竞争或多线程时序优先使用 `#[cfg(test)]` 内部同步钩子 + `mpsc::sync_channel` 握手（范式见 [service.rs](../../src-tauri/src/features/project_terminal/service.rs) 内部 `RestoreTestHooks` 与 [lifecycle.rs](../../src-tauri/src/features/project_terminal/lifecycle.rs) 内部 `BeforeCloseConfigLockGuard`），新增裸 `thread::sleep` 盲等由 `scripts/check-rust-test-sleep.sh` 拦截。
- `PtySessionManager`（[pty_session_manager.rs](../../src-tauri/src/agent/pty_session_manager.rs)）的 `#[cfg(test)]` 内部测试桩区分写入失败（`insert_failing_session_for_test`）与 `kill()` 失败（`fail_kill_for_session_for_test`）。
- 测试无 `gh`/`glab` 环境命中 [forge.rs](../../src-tauri/src/git/forge.rs) 的 `cli_is_installed` 时，严禁修改进程级 `PATH`（即使持有 `pty_test_lock()` 仍会与未持锁的并发单测如 `create_link_tests` 发生 `PATH` 竞态）；应改用同文件的线程局部夹具 `pin_test_forge_cli_search_path`（传入 `None` 隔离为无 CLI，或 `Some(path)` 指定自定义路径）并以 `assert!(!cli_is_installed("gh") && !cli_is_installed("glab"))` 自证；范式见 [no_commit_test_support.rs](../../src-tauri/src/features/issue/completion/no_commit_test_support.rs)。
- 优先复用现有测试夹具，避免重复编写临时库/仓库初始化：跨模块环境锁用 [test_support.rs](../../src-tauri/src/agent/test_support.rs)，工作流运行时夹具用 [runtime_test_fixtures.rs](../../src-tauri/src/features/workflow/engine/runtime_test_fixtures.rs)（`TestRuntimeEnv`），工作流状态机夹具用 [state_machine_test_fixtures.rs](../../src-tauri/src/features/workflow/engine/state_machine_test_fixtures.rs)，DB 仓储夹具参考 [workflow_run_repository_test_fixtures.rs](../../src-tauri/src/db/workflow_run_repository_test_fixtures.rs)。
- macOS 上 `TempDir` 默认位于 `/var/folders/...`（`/var` 指向 `/private/var`）；与 `git`、工作区解析或 `canonicalize` 输出路径做比较前，需先对 `TempDir` 路径执行 `std::fs::canonicalize`，避免符号链接前缀不一致导致误红。
- 在终端或脚本中临时复现 `zsh` / `bash` 交互行为时，须隔离 `HOME` / `ZDOTDIR`（或使用 `zsh -f` / `bash --norc --noprofile`）并显式设置超时，避免拉起宿主重型 `~/.zshrc`（如 `nvm`/`pyenv`/`rbenv`/`compinit`）导致探测命令挂起。

## 真实浏览器 CSS 测量（`*.browser.test.tsx`）

- 静态布局与样式级联测试优先使用 `renderToStaticMarkup` 配合 `src/test/chrome-measurement.ts` 的 `runChromeMeasurement`（加载样式复用 `src/test/browser-stylesheets.ts`）。
- 交互式 Base UI Portal（`Popover` / `Dialog` / `Select`）或需真实挂载 React 组件的测量统一复用 `src/test/chrome-react-harness.ts`（`runChromeReactMeasurement`）；异步等待可嵌入 `CHROME_REACT_DIAGNOSTIC_HELPERS` 在超时时自动输出 `runtimeErrors` 与可见按钮清单，整页级工作台交互测量范式参考 [single-window-execution-workbench.browser.test.tsx](../../src/app/single-window/single-window-execution-workbench.browser.test.tsx)。
- 手写静态 HTML 夹具中，凡对应 JSX 紧邻渲染的内联元素须无缝拼接（去掉标签间换行与缩进空白），避免空白文本节点掩盖 CSS `gap` 规则。
- 锁定扩展占满类样式（如 `flex: 1 1 auto`）须配短内容夹具；锁定单行省略/防溢出须配超长内容夹具。
- 断言 flex item 的 `display: inline-flex` 时按 CSS Flexbox 规范块化后的计算值 `"flex"` 断言（删掉声明回落 `"block"`）。
- 新增或修改 `*.browser.test.tsx` 时，统一使用 `CHROME_MEASUREMENT_TEST_TIMEOUT_MS` 与 `runChromeMeasurement` / `runChromeReactMeasurement`（禁止硬编码 `20_000`、直调 `spawnSync` 或自定义 `chromeBinary`），由 `scripts/check-browser-test-contract.mjs` 与 [chrome-measurement.test.ts](../../src/test/chrome-measurement.test.ts) 双重拦截。

## 工作区路径与 Tab 右键菜单行为测试

改文件树右键菜单、行内新建草稿或顶部文件 Tab 右键菜单时，对应行为测试见：

- [file-tree-panel.test.tsx](../../src/shared/workspace/file-tree-panel.test.tsx)
- [workspace-path-context-menu.test.tsx](../../src/shared/workspace/workspace-path-context-menu.test.tsx)
- [file-tree-draft-typing.test.tsx](../../src/shared/workspace/file-tree-draft-typing.test.tsx)
- [code-tab-context-menu.test.tsx](../../src/features/code/code-tab-context-menu.test.tsx)
- [session-file-tab-context-menu.test.tsx](../../src/features/agents/session-workspace/session-file-tab-context-menu.test.tsx)

通过口径仍是全量 `pnpm test`。

## Rust `tui_start_tests` 与探针类并发 I/O 抖动复验

- 执行 `bash scripts/run-cargo-filter.sh --lib-all` 时脚本已默认使用 `--test-threads=4`（支持 `REDWHISK_CARGO_TEST_THREADS=1` 降并发复验，防止高并发 SQLite `3850` / PTY 探测超时抖动）；触及 `src-tauri/src/features/agent_session/` 或 `src-tauri/src/agent/` 且显式提高并发或跑大切片时，以下依赖本机 shell/PTY 探测的用例偶发环境超时：`src-tauri/src/features/agent_session/tui_start_tests/`、`original_session_tests`、`opencode_tui_launch_tests`、`standalone_launch::tui_prompt_tests`（`probe file not written` / `opencode --prompt`）以及 `agent::command_verifier::tests`（`run_command_lookup_with_path` 查找命令超时）。
- 在宿主机极端高负载（叠加 `nice -n 10`）或 `--test-threads=4` 下，以下既有测试也可能偶发环境/竞态抖动：
  - `features::agent_session::display_mode_switch::cleanup_tests` 与 `features::agent_session::multi_session_rollback_tests`（PTY 启动窗口超时误判）
  - `features::project_terminal::service::tests`（login shell 初始化硬编码等待窗口）
  - `features::workflow::gate_mcp::gate_mcp_tests`（多线程 `fork..exec` 瞬态 FD 继承导致的 `Address already in use`）
- 若仅上述用例失败，复验顺序统一为：**先执行秒级定向复跑 `bash scripts/run-cargo-filter.sh --lib <用例名> -- --exact`**（避免先跑半小时全量串行）；仅当定向通过且仍需全量串行证据时，再按需用 `REDWHISK_CARGO_TEST_THREADS=1` 重跑全量。若定向复跑通过（或受限沙盒/本机 CLI 缺失仍触发）且与本次改动无语义关联，按下方「基线复现」在基线提交复核确认既有问题后写入回报，不得静默忽略或跳过当前改动模块的真实回归。

## 基线复现：区分「既有失败」与「本次引入」

筛选运行（`vitest run <file> -t <name>`、只跑单个文件）出现失败时，先用临时 worktree 检出基线提交复核（不动当前工作区）：

```bash
base=<基线提交 sha，如本次改动开始前的 HEAD>
tmp="$(mktemp -d)"
git worktree add --detach "$tmp/base" "$base"
ln -s "$PWD/node_modules" "$tmp/base/node_modules"   # 前端 vitest 与 Rust cargo test（tauri-build 编译期校验 ../node_modules）均必需
cd "$tmp/base" && CI=true pnpm vitest run --reporter=dot --bail=1 <失败的文件> -t "<用例名>"

cd - && git worktree remove --force "$tmp/base" && rmdir "$tmp"   # 清理用 worktree remove，不要 rm -rf
```

判据：基线同样失败 → 既有问题，写进回报但不纳入本次改动；基线通过 → 本次引入，必须在本次修掉。
