# 审查必读

审查 diff 时，Spec 轴除了票面验收，还要按下条判断。能用脚本拦住的事不写在这里。

获取评审 diff（含未跟踪文件、自动排除 `.scratch/` 与纯生成快照）首选先跑 `bash scripts/export-review-diff.sh [--base <ref>] --index-only` 拿到完整索引（避免直接 `--with-callers` 输出过长被截断），再按路径用 `git diff <base> -- <prod-files>` 读生产改动，并按索引标注的 `src L*` 行号区间定向 `read_file` 测试与调用方文件；确认 diff 极小时可直接 `--with-callers`。未传 `--base` 时默认对比 `HEAD`。本仓只读审查子代理（如 `research`）默认具备只读 `run_command` 能力，应优先直接运行上述命令读取索引与定向 diff，不预先在 `.scratch/` 落盘整票 `review-*.diff` 临时文件（仅在确认无命令权限或需人工留档时回退导出到文件）。

## 阅读边界与门禁复用

1. **按索引切片审查**：先运行 `bash scripts/export-review-diff.sh [--base <ref>] --index-only`（或直接 `git status --short`）拿到真实改动与调用方行号索引；再以 `git diff <base> -- <prod-files>` 读生产改动（超过 3 个大改动文件或涉及 `> 500` 行 CSS/TS 文件时，按每批 `≤ 2` 个文件拆分执行 `git diff <base> -- <files>`，减少单次输出截断落盘 `output.txt` 引发的二次分页读取），对超长文件（`> 500 行`）按索引标出的 `src L*` 区间带 `StartLine`/`EndLine`（单窗 `≤ 200 行`）定向 `read_file` 查看测试与调用方（大 diff 按批最多读取 4 处目标区段）；对 `≤ 500 行` 且为核心改动文件的源码允许单次完整 `read_file`，减少碎片化往返轮次。
2. **复用同树态门禁证据**：先核对实现回报里同一 tree state（`HEAD` 与 `git status --short` 一致）的门禁命令与结果；证据完整时直接复用，只聚焦本文下方判断类条款，无需加载已由静态门禁覆核的通用编码或拆分规范。
3. **按需加载与复审范围**：仅当本次 diff 直接修改脚本、规则或构建配置时才打开对应配置；纯测试或纯文档复审仅重读上轮必须修清单、本次修复改动行与事实源对应行号（长段落单行文档如 `CONTEXT.md`、`docs/architecture-design/tauri-contract.md`、`docs/standards/performance.md` 每批不超过 2 份 `git diff -U0`，并以旧表述做一次全局 `rg` 核对单一事实源）。
4. **缺失门禁时补跑与只读沙盒边界**：

- **仅当门禁证据缺失或 tree state（`HEAD` / `git status --short`）发生变化时**，才按项目门禁补跑对应检查：对 diff 里的前端文件跑 `pnpm lint`，对 diff 里的 Rust 文件跑 `bash scripts/check-rustfmt.sh --files <那些文件>`（同 `pre-commit` 的 `bash scripts/check-rustfmt.sh --cached`）。CI 用 `bash scripts/check-rust-gates.sh --from <base>` 跑完整 Rust 门禁（含 `check-rustfmt.sh --from`）。`scripts/check-rust-file-size.sh` 只在临时副本上跑 rustfmt 来数行，不能代替格式检查。格式化 `mod.rs` 时带上 `skip_children=true`。任一失败，Standards 不通过。
- 需要查询门禁选项时运行 `--help`，只在修改门禁脚本本身时读取其源码。

若审查运行在只读或离线沙盒（`node_modules/`、`src-tauri/target/` 不可写锁且无外网/`gh` 凭据）中，若编排者已附同树态（`HEAD` + `git status --short`）门禁实测证据则直接复用，并可运行纯只读 `bash scripts/check-frontend-gates.sh --print-stamp` 与 `node scripts/run-diff-mutations.mjs --print-stamp`（若 `treeMatch=true && complete=true && survived=0`，或 `prodMatch=true && complete=true && survived=0` 且后续改动确认为纯测试补充/格式调整，直接复用已击杀门控明细，不重复人工逐行反查）核验当前树态的覆盖率/单测/浏览器与变异通过凭证（自动兼容 linked worktree，无需手拼 `.git` 子路径）；显式跳过会触碰写锁或 `node_modules/.vite-temp` 的 `bash scripts/check-changed-branch-coverage.sh`、`scripts/run-cargo-filter.sh`、`cargo` 测试、`git write-tree` 与 `scripts/tests/*.test.sh`；缺失静态证据时仅运行 `bash scripts/check-frontend-gates.sh --static-only`、`bash scripts/check-rust-gates.sh --static-only`、`bash scripts/check-shell-scripts.sh` 与 `node scripts/check-doc-links.mjs`，不直接运行 `vitest`、`cargo` 编译测试、`scripts/tests/*.test.sh` 或 `gh`；核对 `scripts/*.sh` 接口兼容性优先用 `/bin/bash -n` 与 `rg` 检索调用方，不逐文件通读未改动脚本测试；远端状态依据编排者提交的校验事实核对。

行数看 `scripts/check-rust-file-size.sh` 的结果。它数的是 `rustfmt --edition 2021` 之后的行。

diff 在 `src/` 下只多了 `src/shared/commands/__parity__/rust-dto-signatures.json` 时，复用 `pnpm test:parity` 的证据。不要为此再跑 `bash scripts/check-frontend-gates.sh`。字段名与契约是否一致由 `bash scripts/check-rust-command-dto.sh` 核对（不核对这份快照）；若实现回报已附同树态 `check-rust-gates.sh` 通过证据则直接复用（已含该检查），仅在缺失该证据时单跑。纯生成快照文件（如 `src/shared/commands/__parity__/rust-dto-signatures.json`）在同 tree state 的 `pnpm test:parity` 通过证据完备时，无需使用 `read_file` 通读全文。

## 票面之外的文件

diff 里每个改动文件都要能对上本票验收。对不上的，Standards 不通过。

全量测试在票面之外的文件变红时，那处修复另提交，不并进本票。

## 每条都能打开

验收写明集合里的每条记录都能打开目标时，目标不在当前内存集合里就直接返回，Spec 不通过。

对应测试要覆盖目标不在该集合里的情况：打开动作仍然到达目标，或界面明确显示找不到。只断言集合里已经有的 id，不算这条验收通过。

## 缺省值与门控隔离

- **删掉即红隔离清单**：新增可选 prop 的默认值、每个独立 `&&` / `||` 布尔门控（固定一边为真、翻转另一边为假）、TS 多级 `??` 回退链（`>= 3` 操作数，须用互异值碰撞验证）及 Rust `.unwrap_or*` / `.or_else` 回退链，按 [测试策略](../testing/strategy.md#验收重点) 与 `scripts/check-diff-gate-checklist.mjs`（审查未提交工作区直接运行 `node scripts/check-diff-gate-checklist.mjs --fail-on-stacking` 而不传 `--base HEAD`；仅复查已提交 `<ref>..HEAD` 时才传 `--from <ref>`，勿与 `export-review-diff.sh --base HEAD` 混淆）输出清单核验；每项均须具备单独的「删掉即红」省略、碰撞或反例隔离测试，缺失时 Spec 不通过。
- **挂载期已触发 spy 的刷新断言**：断言「用户动作触发刷新/重载」的 spy 若在组件挂载期已被调用（如 `useEffect` 初次拉数），须在动作前先 `mockClear()` 或断言精确刷新参数/增量次数；裸 `toHaveBeenCalled()` 删掉刷新调用仍绿，判 Spec 不通过。
- **单门控真源与不可达分支**：同一布尔门控只在唯一真源处拦截（同作用域叠层已由 `check-diff-gate-checklist.mjs --fail-on-stacking` 拦截）。`check-changed-branch-coverage.sh` 0 未覆盖分支不证明副作用门控（如 `setInterval` 未启动、`invalidate_*`、结构体布尔开关）有删掉即红断言；多入口写入同一共享/失效状态时须逐入口锁定隔离测试。V8 分支覆盖不会强迫 `false || rhs` 左支为真，交审前须清理不可达防御子条件，且已被紧随同步 `finally` 兜底收口的冗余短路子条件须移除；外层调用与内层实现复用布尔门控时逐层核对取反语义一致。
- **卸载守卫保护全局/持久化写入非等价**：异步回调若包含模块级缓存、`localStorage` 或跨组件 store 写入，卸载守卫必须配断言全局状态未被写入的「删掉即红」测试，不得以「React 19 卸载后 `setState` 静默」作为 `SURVIVED` 变异等价依据。
- **复合 bailout 早退守卫子条件变异非等价**：对 `if (condA && condB) return prev` 类早退守卫，将任一子条件变异为 `true` 会放宽早退条件（在另一侧相等时吞掉状态更新）而非跳过优化，必须用正交用例分别锁定「仅 `condA` 变化」与「仅 `condB` 变化」。
- **双可空相等守卫非等价**：对 `x != null && a === x` 类复合门控，若 `a` 与 `x` 在运行时均可为 `null`（或同为 `undefined`），将 `x != null` 变异为 `true` 会使 `null === null` 求值为 `true` 造成误命中；不得仅凭 `null === undefined` 声称 `SURVIVED` 等价，须配双空值反例隔离测试。
- **迁移条件跳过查真实 Schema**：验证尾部迁移条件跳过时，须查询 `sqlite_master` 中真实表/索引存在性（不以 `status.applied_versions` 替代，因为 `src-tauri/src/db/migrations.rs` 的 `MigrationRunner::run` 会把跳过版本同样写入 `schema_migrations`）。
- **前置守卫遮蔽与状态语义**：测试后置早退守卫（如 `Path::is_dir()`）时，核实前置守卫入参已置为通过态而非掩蔽目标路径；异步/受控浮层关闭测试须先断言打开态，且触发动作不得顺带触发外部 `mousedown`/`blur`；多分支 `IssueStatus` 投影优先使用 `Record<IssueStageKey, ...>` 或带 `assertNever`（`src/shared/issues/issue-stages.ts`）的穷举 `switch`（孤立 `completed` 比较由 `local/no-raw-terminal-issue-status` 拦截）。
- **弹窗零双层遮罩与不可关闭假绿**：Base UI 模态 `<Dialog>` 会给下层弹窗加 `aria-hidden="true"`，断言「零双层遮罩」须查 `document.querySelectorAll('[data-slot="dialog-overlay"]')` 或 `getAllByRole("dialog", { hidden: true })` 长度为 1，不得仅靠默认 `getAllByRole("dialog")`（裸 `*AllByRole("dialog")` 由 `local/no-bare-all-dialog-role` 拦截）；`LoadingDialog` 默认 `dismissible = true` 且省略 `closeLabel` 时渲染无名 `<button>`，断言「不可关闭」须查 `within(dialog).queryByRole("button")` 不存在与 `[data-slot="dialog-close"]` 为 `null`（不带 `name` 过滤）。
- **过滤非空落地与布局实测**：断言去重或跳过输入前，须先 `waitFor` 确认同作用域相邻可观察实体已渲染且流订阅已挂接，防止未水合空态与过滤态同形造成假阳性；「同行」几何断言须校验两元素垂直区间重叠（`a.bottom > b.top && a.top < b.bottom`）与相对左右次序；交替列表须锁定子元素顺序数组，不用独立选择器计数替代。

## 首轮通扫与二轮增量复审边界

- **首轮全量通扫**：首轮审查须一次性通扫本票全 diff，在 Must-Fix 清单中逐条列明全部待锁子条件、多级回退碰撞缺失、同源叠层及布局/边界缺陷。
- **二轮增量复审**：二轮复审聚焦首轮 Must-Fix 清单及本次修复新引入或修改的行；对首轮清单之外未触及的存量细节分支仅作非阻塞提示，不再新增打回（仅当二轮发现真实存在的功能破坏、数据丢失或明显界面布局溢出缺陷时才破例升格为阻塞项）。

## 主从切换与异步代际隔离

- 主从详情组件须传 `key={selectedId}` 隔离草稿与错态，并在卸载清理中失效挂起写/测请求，防止 `A -> B -> A` 回魂与跨项串台；
- 异步详情加载 hook 须按递增选中代际（`epoch`）判定命中而非仅比对 `id`，防止 `A -> B(pending) -> A` 回显旧态；
- 同 `id` 原地覆盖/更新后须同步重拉最新正文并递增版本。
- 异步回放或 IPC 回调消费一次性意图（token / pending scroll / focus action）时，须在落地瞬间核验当前可见性、挂载态与本次是否真正达成目标；失活/卸载须保留未消费意图，按旧快照未达目标时须以最新状态补齐后再消费。
- 多 keep-alive 宿主对同一 `sessionId` 并行挂载 `useAgentMessageStream` 时，核对向上汇总回调（如 `onSessionSubagentsChange`）是否收口为唯一写者（活跃槽位托管期间向同 `sessionId` 另一宿主传 `undefined`）并同时守卫 `state.isInitialized` 与引用去重，防止未水合空态或 `isActive: false -> true` 重激活当帧旧快照覆写活跃流状态。
- 异步 `useEffect` / 回放链的 `finally` 块写入共享 `ref` 或在途状态标志（如回放/补拉中标记）时，须置于 `if (!isDisposed)` 或匹配 `epoch` 守卫内，防止 `A -> B -> A` 快速切换时旧请求晚到清空新代际在途态。
- 主状态（如 reducer `RESET`/`RESTORE`）在 `useEffect` 内复位的 hook，严禁将伴随状态标志（如同步中标志）单独拆到渲染期按上一次 scope 复位（会与 `useEffect` 形成 1 帧状态撕裂窗口并遗漏其他依赖重跑）；应在同一 `useEffect` 内联 `async` 函数首个 `await` 之前与主状态同批重置。
- 常驻受控 `<Dialog open={...}>` 在关闭重开同 ID 时须清空或失效旧草稿与错态（不可仅依赖 `id` 变化复位）；受控选择器乐观切换后发起异步预览/提交失败时须回滚选中值，避免展示旧态却提交失败选项的语义撕裂。

## 多语相邻文案拼接

同一句用户可见文案由多个相邻 i18n 键拼出时（如加粗前缀 + 正文），核对英文半角标点（如 `:`）后的空格与中文全角标点不产生多余空格；优先合并为单键插值，或在测试中断言英文实际渲染文本。同时核查插值文案与同容器相邻标签/徽章，避免同一动态字段（如模型名、计数或状态值）在插值文本与旁侧节点重复渲染。shadcn `<Label>` 默认含 `flex items-center gap-2`，不得把主标题与括号/中点后缀拆成两个子节点放入同一 `<Label>`，应合并为单键或单 `<span>`。

## 异步状态机与载荷闭环

- 新增或修改带 `status` CHECK 约束的状态表或异步队列（如 Outbox / Run / Job）时，逐条核对每处 `WHERE status IN (...)` 与筛选查询：确认运行中/瞬态（如 `sending`、`running`、`creating`）在超时、暂停降级、取消及崩溃重启恢复路径中均被正确纳入，不因遗漏瞬态导致永久卡死。
- 生产者写入 `payload_json` 或跨步事件载荷时，逐键核对下游消费者与执行器（如 CLI 参数构造、远端适配）是否真实读取并透传每个新增键，避免写入后静默丢弃。
- 持不可重入单实体锁（如 `run_lock`）的作用域内严禁同步申请另一实体锁或触发跨实体回调，跨 Run 副作用（如子工作流启动、子屏障唤醒与父级终态通知）须通过延迟队列在释放锁后再执行。
- 新增终态副作用（如 Telemetry 落库、`RunEval`、父级回流）或新停泊态时，全仓检索该实体的全部状态写入入口（含子屏障、延迟失败兜底、启动恢复），确认终态无漏挂且每条停泊态均可被既有人工恢复命令（如 `decide_workflow_gate`）接管。
- 给返回 DTO 新增依赖关联表/实时查询的派生字段时，全仓检索返回该 DTO 的全部写命令（含拒绝/取消/早退分支），核对写后是否同事务重载最新快照而非返回写前 `clone()`。

## 文档路径与符号核对

现行文档（`AGENTS.md`、`CONTEXT.md`、`docs/{README.md,architecture-design,domain,standards,testing,agents}`）中的反引号代码路径存在性、新增裸文件名、显式路径+符号定义存在性、新增行未导出符号（缺「内部」/「未导出」定语）、`app_preferences` 键值以及触及 `docs/superpowers/plans/` 目录下的 `README.md` 与任务状态一致性已由 `node scripts/check-doc-links.mjs` 确定性拦截（复用同树态门禁）；人工审查集中于：组件职责、调用边界与语义表述是否与定义文件一致，不沿用原计划草案命名或错配归属文件。修改既有术语或契约时，须同步检查并更新同文件（含紧随的 `_Avoid_` 行）及关联文档中与新事实直接矛盾的邻近条目，并以被取代旧表述在 `CONTEXT.md` 与 `docs/architecture-design/tauri-contract.md` 做一次全局 `rg` 验证单一事实源一致；修改 `tauri-contract.md` 事件广播说明时，对照对应 `*_commands.rs` 的 `emit_*` 实际 `if` 门控核对无条件与条件触发边界，并逐项核对真实事件枚举名（如 `WorkflowRunEventType`）与 `payload.trigger` 取值的区分及全分支载荷键是否统一（避免把 `trigger` 误写成事件名或写窄适用分支）。文档凡声称清理或移除 `scripts/*allowlist.txt` 条目，须先运行 `rg -n "<file>" scripts/*allowlist.txt` 核实真实剩余条目，不得将部分移除写成彻底清零。纯文档增量复审仅重读上一轮被打回并发生修改的文档及其所涉定义文件，不再重读已通过的其他文档与无关源码。

## CSS 布局与作用域

- 含 Markdown 正文的容器使用直系子选择器（如 `.panel > h3`、`__header > h3`）限定面板自有元素，避免后代选择器覆盖正文内标题或段落字号。
- Markdown 正文容器（如 `.agents-message__markdown`）内的子组件渲染弹窗/浮层时，应优先通过 Portal 挂出容器或用高于正文后代标签规则的选择器特异度隔离，避免正文 `h3`/`p`/`ul` 规则覆盖弹窗排版。
- `display: grid` / `flex` 内嵌 Markdown、`<pre>` 或长文本区域须确认收缩链具有 `min-width: 0`，并在对应 `*.browser.test.tsx` 中放入超长 `<pre>` 验证局部横向滚动且不撑破卡片。
- Base UI Portal 浮层（如 `SelectContent` / `Popover` / `Dialog`）挂载在 `document.body`，不得依赖触发器祖先上的局部 CSS 变量；涉及弹层宽度或长文本省略的 `*.browser.test.tsx` 须实际打开弹层测量真实尺寸与截断。
- 位于 `.activity-keep-alive-host`（失活态带 `hidden` / `display: none`）下的弹窗与浮层须经 Portal 挂载至 `document.body`（自定义 `role="dialog"` / `aria-modal="true"` 由 `local/require-dialog-portal` 拦截），并在含真实 `.activity-keep-alive-host[hidden] { display: none; }` 样式的测试中验证跨隐藏宿主触发时的可见性。
- 透明桌面窗口由 `<head>` 内联脚本仅向 `:root` 挂类时，若 `body` 默认有实色背景，须同时用 `:root.<cls> body` 覆盖 `<script type="module">` 执行前的首帧间隙（配对计算样式隔离测试）。

## 资源生命周期与安全旁路

- **不可逆清理下沉到最外层回滚边界之后**：删源草稿、清临时目录等破坏性清理须沿完整调用链追踪到最后一个可回滚步骤之后执行，避免下游回滚删除副本导致源与副本双丢。
- **快路径/签名缓存共用主路径安全校验**：为既有文件读取新增 `stat` 或签名缓存旁路时，须复用主路径的路径构造与 ID 安全校验辅助函数，不绕过越界校验直接探测磁盘。
- **可并发终止句柄先 `wait()` 再清槽**：子进程句柄须在 `wait()` 返回后再将共享槽位置空（不提前 `take()` 丢失 `SIGKILL` 句柄）；回收测试须断言 OS 级真实退出与耗时上界，不只断言内存槽位为空。
- **子实体归属与传输模式准入**：外部传入子实体 ID（如 `session_id`、`node_id`）时须校验其归属当前父实体（Run / Issue），不可仅依赖下游 `project_id` 校验导致跨实体越界；经 `agent_registry` 派发消息的复用入口须在准入层守卫 `display_mode == "json"`（TUI 会话走 `pty_sessions`），防止静默跳过首轮派发却返回成功。
- **事务内破坏性迁出须用 RAII 守卫**：事务提交前若先执行破坏性文件迁出（如 `fs::rename` / 覆写），须用 RAII `Drop` 守卫覆盖提交前全部 `?` 早退，禁止手写散落回滚分支导致局部漏回滚与日志孤儿化。
- **共享目标并发写入与 CAS 互斥**：多路后台任务（如 GC 与异步 worker）竞争写同一目标路径并经 DB CAS 切换时，须在写前共享进程内互斥守卫，且 CAS 失配方不得删除已被赢方提交的同名目标。
