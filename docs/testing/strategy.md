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
- **缺省值与门控隔离**（适用于前端 TypeScript 与后端 Rust；审查判据见 [审查必读 · 缺省值与门控隔离](../agents/review-standards.md#缺省值与门控隔离)）：
  - **单门控真源**：同一布尔门控只在唯一真源处拦截，禁止在上下游或同组件内叠写重复条件（同作用域叠层由 `node scripts/check-diff-gate-checklist.mjs --fail-on-stacking` 拦截）。
  - **复合 `&&` / `||` 与分支覆盖**：
    - 每个独立子条件须固定一边为假、另一边为真构造反例；无修饰键快捷键须有纯按键反例。
    - `bash scripts/check-frontend-gates.sh` 在全量 `pnpm test` 前置跑改动分支覆盖率（也可单跑 `pnpm test:coverage-changed`），并自动运行 `node scripts/check-diff-gate-checklist.mjs --fail-on-stacking` 输出新增 `optional-prop` / `optional-default`、复合门控、空集合守卫预警（`redundant-size-guard`）、TS 多级 `??` 与 Rust 回退链核对清单。
    - **交审前轻量变异自证（3 步完成判据）**：
      1. 跑 `node scripts/check-diff-gate-checklist.mjs --fail-on-stacking` 拿到本次 diff 待锁清单；
      2. 逐项补齐不被前置守卫或紧随同步 `finally` 遮蔽的正反例测试，清理 V8 不会强迫覆盖左支的不可达防御子条件（如已传 `getServerSnapshot` 时多余的 `typeof document === "undefined" || ...`）；
      3. 逐项击杀 `check-diff-gate-checklist.mjs` 清单输出的每一条 `[k/N]` 子条件（对 `[compound-gate]` 按 `[1/k]`、`[2/k]` 固定其余子句为真、反转当前子句为假验证变红）、可选透传与副作用门控：前端 TS/TSX 可直接运行 `node scripts/run-diff-mutations.mjs --tests <test>` 自动化单点变异并输出 `N/N KILLED`（Rust 复合门控与 `.unwrap_or(bool)` 可直接运行 `node scripts/run-diff-mutations.mjs --scope rust --cargo-filter <filter>`；其余 Rust 项与自定义副作用门控临时注释或反转 → 跑聚焦单测确认变红 → 还原，不可抽样跳过，并确认测试入参未把目标回调误传 `undefined`），交审回报附 1 行 `N/N KILLED` 自证结果。负向 DOM 断言中的中文文案须核对目标组件实际引用的 `zh.json` 键（`local/no-unknown-negative-i18n-text` 拦截未登记文案，跨命名空间近似文案仍须人工核对）。
  - **挂载期已触发 spy 的刷新断言**：断言「动作触发刷新/重载」的 spy 若在挂载期已被调用，须先 `mockClear()` 或断言精确刷新参数/增量次数，禁用裸 `toHaveBeenCalled()`。
  - **宿主外部存储与空父路径隔离**：涉及 `src-tauri/src/local_data_path.rs` 的 `user_home_from_data_dir`、`$HOME` 或 `$XDG_DATA_HOME` 的测试，须先设伪环境变量证明命中，再分别覆盖 `None` 与空父目录 `Some("")` 均不泄漏宿主目录；测试不得遗留 `.redwhisk` 或 `src-tauri/.redwhisk`（`run-cargo-filter.sh` 与 `check-rust-gates.sh` 自动拦截）。
  - **静态资源与同值 i18n 键锁定**：锁定 `<img>` `src` 时断言具体文件名（`expect.stringContaining("<filename>")`），不用 `toBeTruthy()`；锁定单值或中英同值 i18n 键时在 `try/finally` 内用 `i18n.addResource(...)` 临时覆写并断言渲染随覆写变化。
  - **多级排序比较器**：每一级排序键的夹具须让下一级键刻意反向，确保删掉当前级键后排序必然翻转。
  - **多级优先级匹配 / 回退链**：每一级夹具须让低优先级候选指向不同结果（同名/同键碰撞），上级未命中或出错后的回落测试须携带本应走上级的入参。
  - **多入口共享状态写入**：每个入口的隔离测试须从与目标值不同的前置状态触发，确保删掉任一入口调用即红。
  - **前置守卫遮蔽**：测试后置早退守卫（如 `Path::is_dir()`）时，前置守卫入参须显式置为通过态（如 `Some("main")`），防止掩盖目标守卫。
- **同帧 `ref` 闭包与自动记忆态分离**：使用 `ref` 防止同帧旧闭包覆盖状态的回调，须补充 `renderHook` 在单个 `act` 帧内连续调用的隔离测试（多步 UI 点击之间 React 会提前提交 state，无法锁定同帧旧闭包）；自动记忆/回填产生的初始值须与用户手选 `touched` 状态分离，并配对覆盖列表刷新后「仍存在保持 / 已移除回退」双分支。
- **上下文 key 切换复位与异步测量队列**：按 `contextKey` / `listKey` 复位本地状态（如 dismiss / highlight）或主从详情切换时，隔离测试须覆盖 **`A -> B -> A` 回切路径**与 **`A -> B(pending) -> A` 异步代际竞态**（按递增 `epoch` 判定命中而非仅比对 `id`，并在卸载清理中失效挂起请求），同时覆盖**同 ID 原地覆盖/更新后重拉最新正文并递增版本**，验证状态真正清除而非回显旧态或回魂；涉及 `requestAnimationFrame` 延迟测量与前置同步隐藏的测试，须用手动回调队列收集 `rAF`——在挂载或切换后先断言隐藏态，再写入元素尺寸并 flush 队列，避免同步立即执行 `rAF` mock 掩盖尺寸未就绪或前置隐藏失效。
- 新共享 seam 至少有一个测试使用下游调用方的真实输入形状（例如代码 Activity 的 `workspacePath`、Session 的 `sessionId`），不能只测先接入的一边。
- 定时轮询或异步 hook 要覆盖“请求在途时隐藏、失焦、切 Tab 或卸载”：失活后恢复必须重新检测并交付正文，不能只推进签名或缓存；含状态迁移或错误恢复的刷新还须覆盖“未加载默认态向已加载态迁移”与“错误恢复后的下一稳态周期不重复拉取”（删掉对应分支即红）。
  - **引用计数外部 store 与事件双向同步**：`useSyncExternalStore` + `subscribeTauriEvent` 共享 store 在订阅计数 `1 -> 0` 时必须复位 `loaded` 并失效在途请求 token，防止卸载后旧响应污染缓存或重挂停在过期快照；双向同步表单的 `useTauriEvent` 回调必须带 payload 运行时类型守卫，并测试锁定「自回声事件不回滚正在防抖编辑中的输入」。
  - **异步断言避免空转**：`waitFor` 回调内不得使用 `expect(...).not.toHaveBeenCalled*()`，也不得仅断言 `toHaveBeenCalled*()` 后紧跟 `queryBy*` / `not.toBeInTheDocument()` / `toBeNull()` 等负向 DOM 断言（由 `local/no-waitfor-mock-call-only` ESLint 规则拦截），应等待可观察 DOM/store 终态或经 `act` 冲刷微任务后再断言。
- 每个新状态或分支至少覆盖合法迁移、非法迁移和持久化回读。
- event 测试覆盖乱序/重复、`epoch` 变化或 provider 不支持语义的安全降级。
- migration 测试不能只验证空库；涉及变更/回填时必须验证历史数据。
- **超长测试文件拆分落位**：存量前端测试文件由 `scripts/check-frontend-file-size.sh` 按 **1,500 行**上限执行（存量超限见 `scripts/frontend-test-file-size-allowlist.txt` 棘轮，只缩不涨）；新建前端测试文件默认受 **1,000 行上限 / 900 行预警**约束（`--from` 区间 1,001–1,500 行仅提示 `[new-test-large]`），单票同时覆盖纯状态/Hook 与组件/集成测试时应拆为 2 个聚焦文件。Rust `*_tests.rs` 与生产 `.rs` 共用 **500 行**硬上限（非前端的 1,000 行），覆盖超 5 组场景的新增 Rust 测试须提前拆为 2 个聚焦文件（各 `<= 450` 行）。目标测试文件行数已超上限 92%（如 `> 1380/1500`）或属于超限存量文件时，新增特性或独立场景测试应直接新建同目录按场景命名的 `*.test.ts(x)` 文件，禁止继续向既有超长测试文件追加。拆票或改大文件前跑 `check-*-file-size.sh --files` 时，将同目录辅助文件与目标测试文件一并纳入。直接单测 feature 内部 helper/handler 时须落在同 feature 目录（遵循 `check-frontend-feature-boundaries.mjs` 棘轮），跨 feature 测试仅经公开组件边界集成验证。
- 编写测试时的跨 feature mock、共享夹具字典、Rust `git merge --no-edit` 守卫、真实浏览器测量夹具规则、工作区路径与 Tab 右键菜单测试入口与基线复现脚本见 [测试夹具与基线排查](./test-helpers.md)。

## 正式构建与测试构建

`src-tauri/Cargo.toml` 把 `warnings` 设为 `deny`。桌面应用编译库和二进制时没有 `cfg(test)`，只被测试引用的 `use` / `pub use` 会变成编译错误。`cargo test` 与 `cargo check --tests` 打开 `cfg(test)`，发现不了这类错误。

改动 Rust 后用 [scripts/check-rust-gates.sh](../../scripts/check-rust-gates.sh)。其中的 [scripts/check-rust-compile.sh](../../scripts/check-rust-compile.sh) 依次做增量 `cargo check --offline --lib --bins` 与 `cargo check --offline --all-targets`（不再冗余运行 `cargo test --offline --lib --no-run`）。不要用全量测试或 `tauri build` / `pnpm build:macos` 代替正式编译检查。

Rust 行为测试按影响范围分级执行（过滤一律通过 `bash scripts/run-cargo-filter.sh`，禁止用裸过滤零命中当作通过；`run-cargo-filter.sh` 与 `check-rust-gates.sh` 均会在收尾拦截工作区 `.redwhisk` / `src-tauri/.redwhisk` 残留）：

- **单票 / 局部改动（含 `src-tauri/src/agent/<子模块>` 等叶模块修复）**：优先跑 `bash scripts/check-rust-gates.sh` + `bash scripts/run-cargo-filter.sh --changed`（多票连续系列中间票可用 `--changed --direct-only` 跳过共享层下游扇出，收尾票与独立单票须跑默认 `--changed` / `--lib-all`；可先跑 `--changed --dry-run` 秒级核对推导出的 `--lib` / `--test` 与下游 `features::*::` 切片；`src-tauri/src/*/mod.rs` 纯 `#[cfg(test)]` 模块注册变更按测试处理；PR CI [release.yml](../../.github/workflows/release.yml) 兜底全量 `--lib-all`；指定单个过滤时用 `--lib <filter>`）。
- **新增 Rust 静态守卫入口**：词法剥离与项级 `#[cfg(test)]` 识别复用 `scripts/lib/rust_source_scan.py`，门禁清单单一事实源为 `scripts/rust-static-gates.sh`；需要完整 AST 校验时优先使用 `src-tauri/Cargo.toml` 已引入的 `syn`（范式见 `src-tauri/tests/dto_parity_export.rs`），不再手写独立 Python 词法器。
- **底座级变更或跨多模块系列收尾**（`src-tauri/src/db/`、`src-tauri/migrations/`、`src-tauri/src/lib.rs`、`src-tauri/src/app_state.rs`、通用事件广播/状态机主循环，或跨 3+ 模块的多票系列收尾）：直接跑一次 `bash scripts/check-rust-gates.sh && bash scripts/run-cargo-filter.sh --lib-all`（不再同树态下先串联跑单模块 `--lib` 子集重复耗时；涉及集成测试目标时按目标补跑 `--test <target>` 或 `cargo test`）。

Rust 全量门禁凭证与最终树态核验：

- **Rust 门禁凭证**：无 `--static-only` 且无 `--from`/`--base` 完整通过 `bash scripts/check-rust-gates.sh` 后，自动写入 `<git-dir>/redwhisk-rust-gate-stamp.json`（含 `mode: "full"`、`head`、`contentTreeFingerprint`、`domainContentFingerprint`、`createdAt`，兼容 linked worktree；`--static-only` 与 `--from`/`--base` 不覆盖全量凭证）。可用 `bash scripts/check-rust-gates.sh --print-stamp [--json]` 只读查询最近凭证（不写锁、不跑检查）。
- **前端门禁凭证与分域匹配**：完整通过 `bash scripts/check-frontend-gates.sh` 后写入 `<git-dir>/redwhisk-frontend-gate-stamp.json`（含 `contentTreeFingerprint`、`domainContentFingerprint`、`nonTestContentFingerprint` 等字段），可用 `bash scripts/check-frontend-gates.sh --print-stamp [--json]` 与后端对称只读查询（返回 `treeMatch` 与 `domainMatch`；老凭证缺 `domainContentFingerprint` 时安全回退为 `treeMatch`）。
- **最终树态凭证核验**：`bash scripts/check-final-tree-gate-evidence.sh [--base <ref>] [--json]`（`--base` 默认取 `REDWHISK_RUN_BASE_SHA`，缺失回退 `HEAD`）先核验 `git status --porcelain` 为空，再按 `<base>..HEAD` 变更范围只读校验受影响前端全量 stamp（`found=true`、`unit=full` 且 `domainMatch=true`，缺失 `domainMatch` 时回退 `treeMatch=true`）与后端全量 stamp（`found=true`、`mode=full` 且 `domainMatch=true`，缺失回退 `treeMatch=true`）；纯文档收尾提交不会令已通过代码门禁的 `domainMatch` 失效。工作流开发节点 `submit_gate_result(decision="pass")` precheck 默认会探测调用该脚本（存在 `.redwhisk/check-gate-evidence.sh` 或节点自定义命令时优先）。

## 完成前

按 [AGENTS.md](../../AGENTS.md) 的门禁执行。依赖变更或切换含依赖 diff 的提交后先 `pnpm install`。所有编辑收敛后再统一批量执行一次格式化（`pnpm exec prettier --write` / `bash scripts/check-rustfmt.sh --write`），启动长耗时后台门禁并设 `NotificationTimeoutSeconds` 后直接等待系统完成通知；运行 `pnpm format`、lint、typecheck、test、（按需）build 后都要复查 `git status --short`；改动 `scripts/**/*.sh` 或 `scripts/hooks/*` 后须跑 `bash scripts/check-shell-scripts.sh`（`pre-commit` 已接入）与 `pnpm test:scripts --changed`；文档改动至少核对内部相对链接、索引和引用，且修订既有术语或契约时须同步更新同文件及关联文档中直接矛盾的邻近条目。测试命令可能改写快照或生成文件时，同样复查工作区。注意：`vi.mock` 通过不代表真实依赖已安装，`typecheck`/`build` 仍会检查模块解析。Rust 改动还要通过 `scripts/check-rust-gates.sh`，不能只跑 `cargo test`。并发信号量、降权与线程数选项以各脚本 `--help` 为准（默认按核数自适应分域槽位与负载降档），当前占用态与负载用 `bash scripts/gate-runtime.sh --status` 查看。前端改动按顺序跑：聚焦单测（含新增单个 `*.browser.test.tsx`）→ `pnpm exec vitest related --run <prod>`（修改生产代码的返工/修复进重门禁前亦须先跑，提前暴露跨文件既有单测回归，避免持重型门禁锁后才失败）→ `bash scripts/check-frontend-gates.sh --static-only`（内置增量 `prettier` 与 ESLint，须在变异自证前执行，避免后置格式化令变异凭证 `prodMatch=false` 或带 ESLint 违规进入重门禁）→ `node scripts/run-diff-mutations.mjs --tests <test>`（修复幸存项时可用 `--rerun-survived`，可与 `--only <file>` 联用按文件重跑幸存项，审查期用 `--print-stamp` 只读复用凭证）→ `pnpm test:coverage-changed` 确认未覆盖分支归零，全部通过后再直接运行完整 `bash scripts/check-frontend-gates.sh` 一次收口（不重复前置已被其包含的 `--static-only`；多票连续系列中间票对齐 Rust 分级策略可用 `bash scripts/check-frontend-gates.sh --related-only`，收尾票与独立单票须跑默认全量）。向既有大测试文件返工或做纯测试审查返工时，仅按需读取文件顶部 helper/fixture、目标区间与被测分支行号，不通读未改动生产文件与无关规范；生产代码与共享测试夹具（`src/test/`、`*-test-fixtures.*`）自上次全量 `pnpm test` 或 `--related-only` 通过后未再改动时，纯测试返工均可用 `bash scripts/check-frontend-gates.sh --changed-tests-only` 复验（脚本校验非单元测试指纹，命中 `--related-only` 凭证时保留 `unit=related` 不冒充全量，不匹配自动回落全量）。多票系列中间票改动 Rust 共享层时优先用 `bash scripts/run-cargo-filter.sh --changed --direct-only`（高负载下可先看 `bash scripts/gate-runtime.sh --status` 或设 `REDWHISK_GATE_ABORT_ON_OVERLOAD=1`），系列收尾再跑宽泛 `--changed` / `--lib-all`。

注意：过滤运行可能受单文件懒加载或并行调度时序影响；门禁口径是**默认全量单测** `pnpm test`（真实浏览器测量另跑 `pnpm test:browser`），过滤运行只用于定位，不作为通过依据。遇到异步界面状态导致的偶发竞态时，应直接补齐 `await findBy*` / `waitFor` 根治而非绕过；需排查是否基线已有失败时见 [测试夹具与基线排查](./test-helpers.md)。

Rust 定向、改动联动与受控并发测试必须使用包装器：

```bash
bash scripts/run-cargo-filter.sh --changed [--from <ref>] [--dry-run] [cargo-args...] [-- <test-args...>]
bash scripts/run-cargo-filter.sh --lib <filter1> [filter2 ...] [cargo-args...] [-- <test-args...>]
bash scripts/run-cargo-filter.sh --lib-all [cargo-args...]
bash scripts/run-cargo-filter.sh --test <test-target> [filter] [cargo-args...] [-- <test-args...>]
```

包装器会剥离宿主 `REDWHISK_*` 环境变量并在测试后校验工作区无 `.redwhisk` 残留；聚焦模式（`--lib` / `--test`）与 `--changed` 切片路径先执行单次 `cargo test ... --no-run --message-format=json-render-diagnostics` 编译产物，再直调测试二进制做 `--list` 校验（过滤零命中直接失败，`--changed` 下合并编译与执行多个 `--lib` filter 及受影响 `--test` 二进制）后执行真实测试；`--lib-all` 以及聚焦命中用例数超过 `${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}` 且未显式传 `--test-threads` 时，默认经 `gate_resolve_cargo_test_threads` 按宿主负载与跨 `frontend`/`rust` 活跃槽位自适应附加 `--test-threads`（低负载单域 `2..4`，高负载/多域 `1..2`，极端负载 `1`，可通过 `REDWHISK_CARGO_TEST_THREADS` 显式覆盖，复核高并发抖动时可设 `REDWHISK_CARGO_TEST_THREADS=1`）；`--lib` 支持空格分隔多个子串 filter（不支持 `|` 正则）；有效红测必须进入目标行为并因预期缺陷失败，过滤零命中、编译错误或路径写错均不算红测。
