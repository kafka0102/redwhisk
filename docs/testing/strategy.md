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
  - **单门控真源（零叠层门控）**：同一布尔门控只在唯一真源处拦截，禁止在上下游或同组件内多层重复叠写同一条件（即使 V8 分支覆盖报 `0` 条未覆盖，叠层也会让单删其中一层测试仍全绿）；
  - **复合 `&&` / `||` 门控与分支覆盖**：禁止只用同时满足两边的夹具（如同时聚焦目标元素测 `isInside(target) || isInside(activeElement)`），必须固定一边为假、另一边为真分别构造反例；无修饰键的快捷键也须有纯按键反例锁定修饰键条件。前端 `bash scripts/check-frontend-gates.sh` 会在全量 `pnpm test` 之前前置校验改动前端生产文件的分支覆盖率与未覆盖行，且前后端统一由 `node scripts/check-diff-gate-checklist.mjs --fail-on-stacking`（`check-frontend-gates.sh`、`check-rust-gates.sh` 与 `pre-commit` 自动调用，支持 `--scope <all|frontend|rust>`，也可随时单独跑 `pnpm test:coverage-changed`）输出 diff 中新增可选属性/默认值（`optional-prop` / `optional-default`）、复合 `&&`/`||` 门控、空集合微优化守卫预警（`redundant-size-guard`）、TS 多级 `??` 与 Rust 回退链及同作用域叠层重复门控逐行核对清单，交审前须逐项补全删掉即红的反例测试，并对清单中新增的可选透传、碰撞反例与副作用门控做一次轻量变异自证（临时注释或反转目标条件 → 跑对应聚焦单测确认变红 → 还原，且核对测试入参未将目标回调误传为 `undefined` 掩盖去重/回调逻辑）；此外，V8 分支覆盖率对 `false || rhs` 不会强制验证左操作数为真（例如已向 `useSyncExternalStore` 传入 `getServerSnapshot` 时，客户端 `getSnapshot` 中多余的 `typeof document === "undefined" || ...` 仍会报 0 未覆盖分支），交审前须清理不可达或不可测红的防御子条件；
  - **宿主外部存储与空父路径隔离**：涉及 `src-tauri/src/local_data_path.rs` 的 `user_home_from_data_dir`、`$HOME` 或 `$XDG_DATA_HOME` 的测试，须先设置伪环境变量证明存储可命中，再分别覆盖 `None` 与空父目录 `Some("")` 均不泄漏宿主目录；且测试不得在工作区遗留 `.redwhisk` 或 `src-tauri/.redwhisk`（`run-cargo-filter.sh` 与 `check-rust-gates.sh` 会自动拦截失败）；
  - **静态资源与同值 i18n 键锁定**：锁定静态资源绑定（如 `<img>` `src`）时断言具体文件名（`expect(img).toHaveAttribute("src", expect.stringContaining("<filename>"))`），不用 `toBeTruthy()`；锁定单值或中英同值 i18n 键（如 `globalSettings.productName`）时，在 `try/finally` 内用 `i18n.addResource(...)` 临时覆写该键并断言渲染随覆写变化，确保源码退回硬编码即红；
  - **多级排序比较器**：每一级排序键的测试夹具必须让下一级键刻意反向（如次级比较 `created_at` 更大者故意取更大的 `project_id`），确保删掉当前级键后排序必然翻转。
  - **多级优先级匹配 / 回退链**（前后端通用）：每一级匹配夹具须让低优先级候选指向**不同结果**（构造同名/同键碰撞），且上级未命中或出错后的回落测试须携带本应走上级的入参（验证不会提前 `return`），确保删掉任一级或对调相邻两级即红。
  - **多入口共享状态写入**：多个入口共用同一状态更新 helper 时，每个入口的隔离测试须从**与目标值不同的前置状态**触发（避免上一步已写入同值掩盖该调用点），确保删掉任一入口调用即红。
  - **前置守卫遮蔽**：测试后置早退守卫（如 `Path::is_dir()`）时，前置守卫的入参必须显式置为通过态（如 `Some("main")`），防止因前置早退提前返回掩盖目标守卫造成假绿。
- **同帧 `ref` 闭包与自动记忆态分离**：使用 `ref` 防止同帧旧闭包覆盖状态的回调，须补充 `renderHook` 在单个 `act` 帧内连续调用的隔离测试（多步 UI 点击之间 React 会提前提交 state，无法锁定同帧旧闭包）；自动记忆/回填产生的初始值须与用户手选 `touched` 状态分离，并配对覆盖列表刷新后「仍存在保持 / 已移除回退」双分支。
- **上下文 key 切换复位与异步测量队列**：按 `contextKey` / `listKey` 复位本地状态（如 dismiss / highlight）或主从详情切换时，隔离测试须覆盖 **`A -> B -> A` 回切路径**与 **`A -> B(pending) -> A` 异步代际竞态**（按递增 `epoch` 判定命中而非仅比对 `id`，并在卸载清理中失效挂起请求），同时覆盖**同 ID 原地覆盖/更新后重拉最新正文并递增版本**，验证状态真正清除而非回显旧态或回魂；涉及 `requestAnimationFrame` 延迟测量与前置同步隐藏的测试，须用手动回调队列收集 `rAF`——在挂载或切换后先断言隐藏态，再写入元素尺寸并 flush 队列，避免同步立即执行 `rAF` mock 掩盖尺寸未就绪或前置隐藏失效。
- 新共享 seam 至少有一个测试使用下游调用方的真实输入形状（例如代码 Activity 的 `workspacePath`、Session 的 `sessionId`），不能只测先接入的一边。
- 定时轮询或异步 hook 要覆盖“请求在途时隐藏、失焦、切 Tab 或卸载”：失活后恢复必须重新检测并交付正文，不能只推进签名或缓存；含状态迁移或错误恢复的刷新还须覆盖“未加载默认态向已加载态迁移”与“错误恢复后的下一稳态周期不重复拉取”（删掉对应分支即红）。
  - **引用计数外部 store 与事件双向同步**：`useSyncExternalStore` + `subscribeTauriEvent` 共享 store 在订阅计数 `1 -> 0` 时必须复位 `loaded` 并失效在途请求 token，防止卸载后旧响应污染缓存或重挂停在过期快照；双向同步表单的 `useTauriEvent` 回调必须带 payload 运行时类型守卫，并测试锁定「自回声事件不回滚正在防抖编辑中的输入」。
  - **异步断言避免空转**：`waitFor` 回调内不得使用 `expect(...).not.toHaveBeenCalled*()`，也不得仅断言 `toHaveBeenCalled*()` 后紧跟 `queryBy*` / `not.toBeInTheDocument()` / `toBeNull()` 等负向 DOM 断言（由 `local/no-waitfor-mock-call-only` ESLint 规则拦截），应等待可观察 DOM/store 终态或经 `act` 冲刷微任务后再断言。
- 每个新状态或分支至少覆盖合法迁移、非法迁移和持久化回读。
- event 测试覆盖乱序/重复、`epoch` 变化或 provider 不支持语义的安全降级。
- migration 测试不能只验证空库；涉及变更/回填时必须验证历史数据。
- **超长测试文件拆分落位**：前端测试文件由 `scripts/check-frontend-file-size.sh` 按 **1,500 行**上限执行（存量超限见 `scripts/frontend-test-file-size-allowlist.txt` 棘轮，只缩不涨）；目标测试文件行数已超上限 92%（如 `> 1380/1500`）或属于超限存量文件时，新增特性或独立场景测试应直接新建同目录按场景命名的 `*.test.ts(x)` 文件，禁止继续向既有超长测试文件追加。
- 编写测试时的跨 feature mock、共享夹具字典、Rust `git merge --no-edit` 守卫、真实浏览器测量夹具规则、文件树右键菜单测试入口与基线复现脚本见 [测试夹具与基线排查](./test-helpers.md)。

## 正式构建与测试构建

`src-tauri/Cargo.toml` 把 `warnings` 设为 `deny`。桌面应用编译库和二进制时没有 `cfg(test)`，只被测试引用的 `use` / `pub use` 会变成编译错误。`cargo test` 与 `cargo check --tests` 打开 `cfg(test)`，发现不了这类错误。

改动 Rust 后用 [scripts/check-rust-gates.sh](../../scripts/check-rust-gates.sh)。其中的 [scripts/check-rust-compile.sh](../../scripts/check-rust-compile.sh) 依次做增量 `cargo check --offline --lib --bins` 与 `cargo check --offline --all-targets`（不再冗余运行 `cargo test --offline --lib --no-run`）。不要用全量测试或 `tauri build` / `pnpm build:macos` 代替正式编译检查。

Rust 行为测试按影响范围分级执行（过滤一律通过 `bash scripts/run-cargo-filter.sh`，禁止用裸过滤零命中当作通过；`run-cargo-filter.sh` 与 `check-rust-gates.sh` 均会在收尾拦截工作区 `.redwhisk` / `src-tauri/.redwhisk` 残留）：

- **单票 / 局部改动**：跑 `bash scripts/check-rust-gates.sh` + `bash scripts/run-cargo-filter.sh --changed`（自动推导并串行执行全部受影响模块与集成测试，防止跨模块修改漏跑；改动共享层 `git`/`agent_skill`/`db`/`agent`/`types` 非测试源码时自动反查并追加下游 `features::<name>::` 切片，`src-tauri/src/*/mod.rs` 纯 `#[cfg(test)]` 模块注册变更按测试处理；指定单个过滤时用 `--lib <filter>`）。
- **系列收尾或改动跨模块公共层**（如 `db`、共享运行时、通用事件分发或状态机）：直接跑一次 `bash scripts/check-rust-gates.sh && bash scripts/run-cargo-filter.sh --lib-all`（不再同树态下先串联跑单模块 `--lib` 子集重复耗时；涉及集成测试目标时按目标补跑 `--test <target>` 或 `cargo test`）。

## 完成前

按 [AGENTS.md](../../AGENTS.md) 的门禁执行。依赖变更或切换含依赖 diff 的提交后先 `pnpm install`。所有编辑收敛后再统一批量执行一次格式化（`pnpm exec prettier --write` / `bash scripts/check-rustfmt.sh --write`），启动长耗时后台门禁并设 `NotificationTimeoutSeconds` 后直接等待系统完成通知；运行 `pnpm format`、lint、typecheck、test、（按需）build 后都要复查 `git status --short`；改动 `scripts/**/*.sh` 或 `scripts/hooks/*` 后须跑 `bash scripts/check-shell-scripts.sh`（`pre-commit` 已接入）与 `pnpm test:scripts --changed`（调用 `scripts/run-script-tests.sh` 并行执行受影响脚本契约测试，pnpm 无需加 `--`）；文档改动至少核对内部相对链接、索引和引用，且修订既有术语或契约时须同步更新同文件及关联文档中直接矛盾的邻近条目。测试命令可能改写快照或生成文件时，同样复查工作区。注意：`vi.mock` 通过不代表真实依赖已安装，`typecheck`/`build` 仍会检查模块解析。Rust 改动还要通过 `scripts/check-rust-gates.sh`，不能只跑 `cargo test`。实现与调试期同仓 `cargo` 命令仍受 Cargo 自身目标锁（`target/.cargo-lock`）串行保护；`scripts/check-rust-gates.sh`（第 1–14 项静态门禁并行，不可写 `TMPDIR` 自动回退无落盘串行）与 `scripts/check-rust-compile.sh` 已移出跨 worktree 重型队列（不再排队等待其他 worktree），而 `scripts/check-frontend-gates.sh`（第 5–6 项；第 5a 项覆盖率快检在取锁前执行）与 `scripts/run-cargo-filter.sh`（`--changed` / `--lib-all`）已通过 [scripts/gate-runtime.sh](../../scripts/gate-runtime.sh) 按域（`frontend` / `rust`）使用跨 worktree 多槽并发信号量（`<git-common-dir>/redwhisk-heavy-gate-{frontend,rust}.lock` 及 `.slot-<k>`，前后端分域并发互不阻塞，每域默认按核数自适应 `1..3` 槽（`min(3, max(1, ncpu / 8))`，15 核及以下每域默认 `1` 槽，即前后端最多 2 个重型门禁并发）；设 `REDWHISK_GATE_LOCK_SCOPE=shared` 可合并回退至共享池，可用 `bash scripts/gate-runtime.sh --status` 查看占用态）并以 `nice -n 10` 降优先级执行，且本地 `cargo` 默认通过 `CARGO_BUILD_JOBS` 限制并发编译任务数（自适应 `2..4`，可通过 `REDWHISK_GATE_MAX_CONCURRENCY`、`REDWHISK_CARGO_BUILD_JOBS`、`REDWHISK_GATE_NO_LOCK=1`、`REDWHISK_GATE_LOCK_TIMEOUT_SECS`（默认 `180`，`0` 无限等待）、`REDWHISK_GATE_LOCK_ON_TIMEOUT=fail|proceed`、`REDWHISK_GATE_NICE`、`REDWHISK_GATE_QOS=background` 调整），且 [vitest.config.ts](../../vitest.config.ts) 在本地默认限制测试并发 worker 上限为 `2`（`min(2, max(1, floor(ncpu / 2)))`，高负载/双域并发时进一步降至 `1..2`，可通过 `VITEST_MAX_WORKERS` 覆盖），避免多 worktree 并发争抢 CPU 引发卡顿或 PTY 稳定性窗口假红；前端改动先跑 `pnpm typecheck`、`bash scripts/check-frontend-gates.sh --static-only` 与聚焦单测（含新增单个 `*.browser.test.tsx`），改动生产分支先用 `pnpm test:coverage-changed` 确认归零，全部通过后再运行完整 `bash scripts/check-frontend-gates.sh` 一次收口。向既有大测试文件返工或做纯测试审查返工时，仅按需读取文件顶部 helper/fixture、目标区间与被测分支行号，不通读未改动生产文件与无关规范；生产代码与共享测试夹具（`src/test/`、`*-test-fixtures.*`）自上次全量 `pnpm test` 通过后未再改动时，纯测试返工可用 `bash scripts/check-frontend-gates.sh --changed-tests-only` 复验（脚本校验非单元测试指纹，不匹配自动回落全量）。

注意：过滤运行可能受单文件懒加载或并行调度时序影响；门禁口径是**默认全量单测** `pnpm test`（真实浏览器测量另跑 `pnpm test:browser`），过滤运行只用于定位，不作为通过依据。遇到异步界面状态导致的偶发竞态时，应直接补齐 `await findBy*` / `waitFor` 根治而非绕过；需排查是否基线已有失败时见 [测试夹具与基线排查](./test-helpers.md)。

Rust 定向、改动联动与受控并发测试必须使用包装器：

```bash
bash scripts/run-cargo-filter.sh --changed [--from <ref>] [cargo-args...] [-- <test-args...>]
bash scripts/run-cargo-filter.sh --lib <filter1> [filter2 ...] [cargo-args...] [-- <test-args...>]
bash scripts/run-cargo-filter.sh --lib-all [cargo-args...]
bash scripts/run-cargo-filter.sh --test <test-target> [filter] [cargo-args...] [-- <test-args...>]
```

包装器会剥离宿主 `REDWHISK_*` 环境变量并在测试后校验工作区无 `.redwhisk` 残留；聚焦模式（`--lib` / `--test`）与 `--changed` 切片路径先执行单次 `cargo test ... --no-run --message-format=json-render-diagnostics` 编译产物，再直调测试二进制做 `--list` 校验（过滤零命中直接失败，`--changed` 下合并编译与执行多个 `--lib` filter 及受影响 `--test` 二进制）后执行真实测试；`--lib-all` 以及聚焦命中用例数超过 `${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}` 且未显式传 `--test-threads` 时，默认经 `gate_resolve_cargo_test_threads` 按宿主负载与跨 `frontend`/`rust` 活跃槽位自适应附加 `--test-threads`（低负载单域 `2..4`，高负载/多域 `1..2`，极端负载 `1`，可通过 `REDWHISK_CARGO_TEST_THREADS` 显式覆盖，复核高并发抖动时可设 `REDWHISK_CARGO_TEST_THREADS=1`）；`--lib` 支持空格分隔多个子串 filter（不支持 `|` 正则）；有效红测必须进入目标行为并因预期缺陷失败，过滤零命中、编译错误或路径写错均不算红测。
