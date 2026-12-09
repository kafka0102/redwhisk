# 测试与验证策略

测试按最接近行为的层级编写，避免只在 UI 测试中覆盖 Rust 业务规则，或只在 Rust 测试中假设前端 DTO 正确。

## 现有测试布局

| 层级                  | 位置                                         | 覆盖重点                                                  |
| --------------------- | -------------------------------------------- | --------------------------------------------------------- |
| 前端 unit / component | `src/**/*.test.ts(x)`                        | UI、hooks、reducer、formatter、command wrapper、i18n      |
| 前端真实浏览器测量    | `src/**/*.browser.test.tsx`                  | Chrome 真实布局测量；走 `pnpm test:browser`，默认 `pnpm test` 不包含 |
| 前端命令边界          | `src/shared/commands/command-client.test.ts` | command 名、参数形状、错误归一化                          |
| Rust unit             | 各 `src-tauri/src/**/*.rs` 的 `#[cfg(test)]` | service、repository、migration、provider 映射、Git helper |
| Rust integration      | `src-tauri/tests/`                           | local data、project、issue、session、settings 与 Git 检测 |

## 改动—验证映射

| 改动                         | 至少新增/调整                                                | 建议运行                                                  |
| ---------------------------- | ------------------------------------------------------------ | --------------------------------------------------------- |
| TS/TSX 行为                  | 同 feature 或 command client 测试                            | `pnpm format`、`pnpm lint`、`pnpm typecheck`、`pnpm test`；涉及真实浏览器测量时另跑 `pnpm test:browser` |
| Rust 后端 / repository / Git | 同模块 unit 或 `src-tauri/tests/`                            | `bash scripts/check-rust-gates.sh`；行为变更再跑对应 `cargo test` 过滤 |
| Tauri DTO / command          | Rust command/service 测试 + 前端 command client/feature 测试 | `bash scripts/check-rust-gates.sh`，再跑两端相应测试    |
| migration                    | migration runner 或 repository 升级测试                      | `bash scripts/check-rust-gates.sh`，再跑对应 `cargo test` 并检查旧数据回填 |
| provider stream / reducer    | Rust event mapper + 前端 reducer/卡片测试                    | `bash scripts/check-rust-gates.sh`，再跑相应 Rust 与 Vitest 测试 |
| 纯文档                       | 相对链接、索引、引用与路径                                   | `node scripts/check-doc-links.mjs` / `rg`；无需 lint/typecheck/test |
| 依赖变更（`package.json` / lockfile） | 引用该依赖的模块与测试可解析；必要时补 mock                 | 先 `pnpm install`，再 `pnpm format`、`lint`、`typecheck`、相关 `test`，并必跑 `pnpm build` |

## 验收重点

- 每个新 command 至少覆盖一个成功和一个失败路径。失败路径用 `scripts/check-rust-command-failure-tests.sh` 检查：新增命令要有一个 `#[test]`，函数体里同时出现命令名和 `expect_err`。
- 新增可选 prop 的默认值与每个独立布尔门控（不得仅在与另一同时为真的门控重叠的路径下顺带覆盖），均须有单独的省略或隔离反例测试（改默认值或删单个子条件即红）。本规则及下列复合门控/回退边界隔离要求**同时适用于前端 TypeScript 与后端 Rust**；交卷前须逐项核对本次 `git diff` 新增的每个默认值、每个 `&&` / `||` 子条件、回退/安全边界分支与新增导出符号，确认各自都有一条省略或反例测试：
  - **复合 `&&` / `||` 门控与分支覆盖**：禁止只用同时满足两边的夹具（如同时聚焦目标元素测 `isInside(target) || isInside(activeElement)`），必须固定一边为假、另一边为真分别构造反例；无修饰键的快捷键也须有纯按键反例锁定修饰键条件。前端 `bash scripts/check-frontend-gates.sh` 会在全量 `pnpm test` 之前前置校验改动前端生产文件的分支覆盖率与未覆盖行（也可随时单独跑 `pnpm test:coverage-changed`），后端同样须逐分支核查并补全删掉即红的反例测试后再交审；
  - **静态资源与同值 i18n 键锁定**：锁定静态资源绑定（如 `<img>` `src`）时断言具体文件名（`expect(img).toHaveAttribute("src", expect.stringContaining("<filename>"))`），不用 `toBeTruthy()`；锁定单值或中英同值 i18n 键（如 `globalSettings.productName`）时，在 `try/finally` 内用 `i18n.addResource(...)` 临时覆写该键并断言渲染随覆写变化，确保源码退回硬编码即红；
  - **多级排序比较器**：每一级排序键的测试夹具必须让下一级键刻意反向（如次级比较 `created_at` 更大者故意取更大的 `project_id`），确保删掉当前级键后排序必然翻转。
  - **多级优先级匹配 / 回退链**（前后端通用）：每一级匹配夹具须让低优先级候选指向**不同结果**（构造同名/同键碰撞），且上级未命中或出错后的回落测试须携带本应走上级的入参（验证不会提前 `return`），确保删掉任一级或对调相邻两级即红。
  - **多入口共享状态写入**：多个入口共用同一状态更新 helper 时，每个入口的隔离测试须从**与目标值不同的前置状态**触发（避免上一步已写入同值掩盖该调用点），确保删掉任一入口调用即红。
- **同帧 `ref` 闭包与自动记忆态分离**：使用 `ref` 防止同帧旧闭包覆盖状态的回调，须补充 `renderHook` 在单个 `act` 帧内连续调用的隔离测试（多步 UI 点击之间 React 会提前提交 state，无法锁定同帧旧闭包）；自动记忆/回填产生的初始值须与用户手选 `touched` 状态分离，并配对覆盖列表刷新后「仍存在保持 / 已移除回退」双分支。
- **上下文 key 切换复位与异步测量队列**：按 `contextKey` / `listKey` 复位本地状态（如 dismiss / highlight）时，隔离测试须覆盖 **`A -> B -> A` 回切路径**，验证状态真正清除而非切回原上下文后复活；涉及 `requestAnimationFrame` 延迟测量与前置同步隐藏的测试，须用手动回调队列收集 `rAF`——在挂载或切换后先断言隐藏态，再写入元素尺寸并 flush 队列，避免同步立即执行 `rAF` mock 掩盖尺寸未就绪或前置隐藏失效。
- 新共享 seam 至少有一个测试使用下游调用方的真实输入形状（例如代码 Activity 的 `workspacePath`、Session 的 `sessionId`），不能只测先接入的一边。
- 定时轮询或异步 hook 要覆盖“请求在途时隐藏、失焦、切 Tab 或卸载”：失活后恢复必须重新检测并交付正文，不能只推进签名或缓存；含状态迁移或错误恢复的刷新还须覆盖“未加载默认态向已加载态迁移”与“错误恢复后的下一稳态周期不重复拉取”（删掉对应分支即红）。
  - **引用计数外部 store 与事件双向同步**：`useSyncExternalStore` + `subscribeTauriEvent` 共享 store 在订阅计数 `1 -> 0` 时必须复位 `loaded` 并失效在途请求 token，防止卸载后旧响应污染缓存或重挂停在过期快照；双向同步表单的 `useTauriEvent` 回调必须带 payload 运行时类型守卫，并测试锁定「自回声事件不回滚正在防抖编辑中的输入」。
  - **异步断言避免空转**：`waitFor` 回调内不得使用 `expect(...).not.toHaveBeenCalled*()`，也不得仅断言 `toHaveBeenCalled*()` 后紧跟 `queryBy*` / `not.toBeInTheDocument()` / `toBeNull()` 等负向 DOM 断言（由 `local/no-waitfor-mock-call-only` ESLint 规则拦截），应等待可观察 DOM/store 终态或经 `act` 冲刷微任务后再断言。
- 每个新状态或分支至少覆盖合法迁移、非法迁移和持久化回读。
- event 测试覆盖乱序/重复、`epoch` 变化或 provider 不支持语义的安全降级。
- migration 测试不能只验证空库；涉及变更/回填时必须验证历史数据。
- 暂存 `src-tauri/migrations/*.sql` 或 migration 注册文件时，pre-commit 自动运行 `bash scripts/check-migration-schema.sh --cached`，执行 project、issue、agent session、settings 与 local-data 的 schema integration tests。该检查防止新增列后旧 schema 列清单继续漂移。
- 前端跨 feature 测试文件同样受 [check-frontend-feature-boundaries.mjs](../../scripts/check-frontend-feature-boundaries.mjs) 静态 `import` / `export` / `import()` 棘轮约束，mock 存量跨 feature 模块须使用 `vi.hoisted()` + `vi.mock("<path>")`（禁止新增静态导入）；构造 `AgentSessionListItem` 测试数据时统一复用 [agent-session-fixture.ts](../../src/test/agent-session-fixture.ts) 的 `makeAgentSession(overrides)`，构造 `IssueBoardRecord` 测试数据时优先复用 [issue-fixture.ts](../../src/test/issue-fixture.ts) 的 `makeIssueBoardRecord(overrides)`（默认含 `source: "local"`，避免 `toBoardRecord` 将缺失 `source` 置空导致待办卡静默进只读详情），jsdom 驱动 `RichTextEditor` / `IssueDescriptionEditor`（Quill）输入统一复用 [rich-text-editor-helpers.ts](../../src/test/rich-text-editor-helpers.ts) 的 `setRichTextEditorValue`，断言 `AlertDialog`（底层为 `role="dialog"` + `[data-slot="alert-dialog-icon"]`，非 `role="alertdialog"`）统一复用 [alert-dialog-helpers.ts](../../src/test/alert-dialog-helpers.ts) 的 `expectAlertDialog` / `expectNoAlertDialog`。
- **Rust `git merge --no-edit` 锁定**：`Command::output()` 子进程为非 TTY，Git 默认不启动编辑器；锁定 `--no-edit` 时在 `#[cfg(test)]` 中配合 `core.editor = false` 使用 `src-tauri/src/git/command.rs` 的 `with_git_merge_autoedit("yes", ...)` 守卫，避免删掉 `--no-edit` 仍绿。
- **真实浏览器 CSS 测量（`*.browser.test.tsx`）**：手写静态 HTML 夹具中，凡对应 JSX 紧邻渲染的内联元素须无缝拼接（去掉标签间换行与缩进空白），避免空白文本节点掩盖 CSS `gap` 规则；锁定扩展占满类样式（如 `flex: 1 1 auto`）须配短内容夹具，锁定单行省略/防溢出须配超长内容夹具；断言 flex item 的 `display: inline-flex` 时按 CSS Flexbox 规范块化后的计算值 `"flex"` 断言（删掉声明回落 `"block"`）。
- **超长测试文件拆分落位**：既有测试文件超过 1,000 行（如 `issue-mirror-board.test.tsx`、`issues-activity.test.tsx`）时，新特性或独立场景的集成测试优先新建同目录聚焦 `*.test.tsx` 文件，避免继续追加导致维护与评审成本膨胀。

## 正式构建与测试构建

`src-tauri/Cargo.toml` 把 `warnings` 设为 `deny`。桌面应用编译库和二进制时没有 `cfg(test)`，只被测试引用的 `use` / `pub use` 会变成编译错误。`cargo test` 与 `cargo check --tests` 打开 `cfg(test)`，发现不了这类错误。

改动 Rust 后用 [scripts/check-rust-gates.sh](../../scripts/check-rust-gates.sh)。其中的编译检查依次做增量 `cargo check --offline --lib --bins`、`cargo test --offline --lib --no-run` 与 `cargo check --offline --all-targets`。不要用全量测试或 `tauri build` / `pnpm build:macos` 代替正式编译检查。

Rust 行为测试按影响范围分级执行（过滤一律通过 `bash scripts/run-cargo-filter.sh`，禁止用裸过滤零命中当作通过）：

- **单票 / 局部改动**：跑 `bash scripts/check-rust-gates.sh` + `bash scripts/run-cargo-filter.sh --lib <模块或用例过滤>`（如仅改特定 provider 或单模块命令）。
- **系列收尾或改动跨模块公共层**（如 `db`、共享运行时、通用事件分发或状态机）：在门禁与定向测试之外，补跑全量 `bash scripts/run-cargo-filter.sh --lib-all`（涉及集成测试目标时按目标补跑 `--test <target>` 或 `cargo test`）。

## 完成前

按 [AGENTS.md](../../AGENTS.md) 的门禁执行。依赖变更或切换含依赖 diff 的提交后先 `pnpm install`。运行 `pnpm format`、lint、typecheck、test、（按需）build 后都要复查 `git status --short`；文档改动至少核对内部相对链接、索引和引用。测试命令可能改写快照或生成文件时，同样复查工作区。注意：`vi.mock` 通过不代表真实依赖已安装，`typecheck`/`build` 仍会检查模块解析。Rust 改动还要通过 `scripts/check-rust-gates.sh`，不能只跑 `cargo test`。实现与调试期同仓 `cargo` 命令必须串行执行（避免 target 目录锁争用），且不将 Rust PTY/模块测试与 `bash scripts/check-frontend-gates.sh`（全量 Vitest）并发跑在同一台机器上争抢 CPU，防止 PTY 稳定性窗口假红；前端改动先跑 `pnpm typecheck`、`bash scripts/check-frontend-gates.sh --static-only` 与聚焦单测（含新增单个 `*.browser.test.tsx`），改动生产分支先用 `pnpm test:coverage-changed` 确认归零，全部通过后再运行完整 `bash scripts/check-frontend-gates.sh` 一次收口。向超长既有测试文件追加用例或做纯测试审查返工时，仅按需读取文件顶部 helper/fixture、目标区间与被测分支行号，不通读未改动生产文件与无关规范；生产代码与共享测试夹具（`src/test/`、`*-test-fixtures.*`）自上次全量 `pnpm test` 通过后未再改动时，纯测试返工可用 `bash scripts/check-frontend-gates.sh --changed-tests-only` 复验（脚本校验非单元测试指纹，不匹配自动回落全量）。

## 基线复现：区分「既有失败」与「本次引入」

筛选运行（`vitest run <file> -t <name>`、只跑单个文件）出现失败时，先确认它在本次改动之前的基线上是否同样失败，再决定要不要修。做法是临时检出基线提交，不动当前工作区：

```bash
base=<基线提交 sha，如本次改动开始前的 HEAD>
tmp="$(mktemp -d)"
git worktree add --detach "$tmp/base" "$base"
ln -s "$PWD/node_modules" "$tmp/base/node_modules"   # 前端 vitest 与 Rust cargo test（tauri-build 编译期校验 ../node_modules）均必需
cd "$tmp/base" && CI=true pnpm vitest run --reporter=dot --bail=1 <失败的文件> -t "<用例名>"

cd - && git worktree remove --force "$tmp/base" && rmdir "$tmp"   # 清理用 worktree remove，不要 rm -rf
```

判据：基线同样失败 → 既有问题，写进回报但不纳入本次改动；基线通过 → 本次引入，必须在本次修掉。

注意：过滤运行可能受单文件懒加载或并行调度时序影响；门禁口径是**默认全量单测** `pnpm test`（真实浏览器测量另跑 `pnpm test:browser`），过滤运行只用于定位，不作为通过依据。遇到异步界面状态导致的偶发竞态时，应直接补齐 `await findBy*` / `waitFor` 根治而非绕过。

Rust 定向与受控并发测试必须使用包装器：

```bash
bash scripts/run-cargo-filter.sh --lib <filter> [cargo-args...] [-- <test-args...>]
bash scripts/run-cargo-filter.sh --lib-all [cargo-args...]
bash scripts/run-cargo-filter.sh --test <test-target> [filter] [cargo-args...] [-- <test-args...>]
```

包装器会剥离宿主 `REDWHISK_*` 环境变量，并在聚焦模式下先用 `--list` 确认至少命中一个测试后再执行真实测试（过滤零命中直接失败）。直接使用 `cargo test <filter>` 只适合全量或你已独立确认命中时。

多 worktree 并行或高负载下，`--lib-all` 以及聚焦命中用例数超过 `${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}` 且未显式传 `--test-threads` 时，包装器会自动附加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-2}` 限制并发，以规避 `agent::*` PTY / 子进程偶发超时；复核仍失败时再按「基线复现」定责。

有效红测必须进入目标行为并因预期缺陷失败。测试过滤零命中、无关 import/编译错误、模块路径写错或 fixture 路径错误都不是红；这些状态不能作为 TDD 的红测证据。

## 文件树右键菜单

改文件树右键菜单或行内新建草稿时，行为测试在这三处：

- [file-tree-panel.test.tsx](../../src/shared/workspace/file-tree-panel.test.tsx)
- [workspace-path-context-menu.test.tsx](../../src/shared/workspace/workspace-path-context-menu.test.tsx)
- [file-tree-draft-typing.test.tsx](../../src/shared/workspace/file-tree-draft-typing.test.tsx)

通过口径仍是全量 `pnpm test`。
