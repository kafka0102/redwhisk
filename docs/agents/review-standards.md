# 审查必读

审查 diff 时，Spec 轴除了票面验收，还要按下条判断。能用脚本拦住的事不写在这里。

获取评审 diff（含未跟踪文件、自动排除 `.scratch/` 与纯生成快照）首选先跑 `bash scripts/export-review-diff.sh [--base <ref>] --index-only` 拿到完整索引（避免直接 `--with-callers` 输出过长被截断），再按路径用 `git diff <base> -- <prod-files>` 读生产改动，并按索引标注的 `src L*` 行号区间定向 `read_file` 测试与调用方文件；确认 diff 极小时可直接 `--with-callers`。未传 `--base` 时默认对比 `HEAD`。具备只读命令执行能力时直接运行上述命令读取索引与定向 diff，无需在 `.scratch/` 额外落盘整票 `review-*.diff` 临时文件（仅无命令权限或需人工留档时导出到文件）。

## 阅读边界

- 评审阅读范围限于：本票 diff、`diff` 改动文件的直接上下游调用方，以及本次 diff 实际命中的规范/契约条款；改动较大的测试文件仅按 `export-review-diff.sh --index-only` 标注的 `src L*` 新增/改动区间定向 `read_file`，不从 L1 通读整份既有测试文件，**不因 `AGENTS.md` §4 列表通读全套无关前后端文档**。生产文件已通过 `git diff` 读取改动上下文时，仅按需读取 diff 外被调用的函数签名或锁作用域所在窄区间（≤ 100 行），避免将 400+ 行存量文件分段通读全文。
- `scripts/check-*.{sh,mjs}`、`eslint.config.js`、`tsconfig.json`、`package.json` 仅在本次 diff 改动它们时才纳入阅读；未改动时不读工程基础设施源码。
- 修复 diff 仅含测试或仅含文档、未改动生产代码时，增量复审只读上一轮必须修清单、`git diff <base> -- <fixed-files>`（或改动区间）及所锁分支/事实源（对应源码行号或迁移 SQL），不重读未改动生产文件全文、整票历史 diff 或无关规范文档。
- 无明确问题指向时，不得横向通读无关子系统目录（如修改单一 Agent provider 时通读其他未改动 provider、无关前端模块或历史无关文档）。
- 审查大 diff 或增量复审时，按 `git diff <base> -- <file>` 与索引标注的 `src L*` 分批读取目标区段（每批不超过 4 处），避免单步并发吞入多个大文件全文；遇到长段落单行 Markdown 文档（如 `CONTEXT.md`、`tauri-contract.md`、`performance.md`）时，按单文件执行 `git diff -U0 <base> -- <file>`（每批不超过 2 份文档），避免输出截断与重复查询。

## 先核对已有门禁

- Standards 写成通过之前，先核对实现回报里同一 tree state 的项目门禁证据（命令、结果、`HEAD` 与 `git status --short`）。证据完整且覆盖本票 diff、且 `HEAD` 与工作区状态一致时，**直接信任并复用**该门禁结果，把审查集中在 diff 语义、直接调用方与下方判断类条款上，并跳过静态门禁已覆核的 `engineering-spec.md`、`coding-style.md` 与 `frontend-large-component-splitting-rules.md` 全文通读。
- 禁止通读 `scripts/check-*.{sh,mjs}` 源码（除非本票改动了门禁脚本本身）；只需确认选项时跑 `--help`。
- **仅当门禁证据缺失或 tree state（`HEAD` / `git status --short`）发生变化时**，才按项目门禁补跑对应检查：对 diff 里的前端文件跑 `pnpm lint`，对 diff 里的 Rust 文件跑 `bash scripts/check-rustfmt.sh --files <那些文件>`。这条和 pre-commit 的 `bash scripts/check-rustfmt.sh --cached` 是同一个脚本。CI 用 `bash scripts/check-rust-gates.sh --from <base>` 跑完整 Rust 门禁，其中包含 `check-rustfmt.sh --from`。`scripts/check-rust-file-size.sh` 只在临时副本上跑 rustfmt 来数行，不能代替格式检查。任一失败，Standards 不通过。格式化 `mod.rs` 时带上 `skip_children=true`，避免改写子模块。

若审查运行在只读或离线沙盒（`node_modules/`、`src-tauri/target/` 不可写锁且无外网/`gh` 凭据）中，缺失门禁证据时仅运行 `bash scripts/check-frontend-gates.sh --static-only`、`bash scripts/check-rust-gates.sh --static-only` 与 `node scripts/check-doc-links.mjs`，不直接运行 `vitest`、`cargo` 编译测试或 `gh`；远端状态依据编排者提交的校验事实核对。

行数看 `scripts/check-rust-file-size.sh` 的结果。它数的是 `rustfmt --edition 2021` 之后的行。

diff 在 `src/` 下只多了 `src/shared/commands/__parity__/rust-dto-signatures.json` 时，复用 `pnpm test:parity` 的证据。不要为此再跑 `bash scripts/check-frontend-gates.sh`。字段名与契约是否一致仍看 `bash scripts/check-rust-command-dto.sh`，它不核对这份快照。纯生成快照文件（如 `src/shared/commands/__parity__/rust-dto-signatures.json`）在同 tree state 的 `pnpm test:parity` 通过证据完备时，无需使用 `read_file` 通读全文。

## 票面之外的文件

diff 里每个改动文件都要能对上本票验收。对不上的，Standards 不通过。

全量测试在票面之外的文件变红时，那处修复另提交，不并进本票。

## 每条都能打开

验收写明集合里的每条记录都能打开目标时，目标不在当前内存集合里就直接返回，Spec 不通过。

对应测试要覆盖目标不在该集合里的情况：打开动作仍然到达目标，或界面明确显示找不到。只断言集合里已经有的 id，不算这条验收通过。

## 缺省值与门控隔离

新增可选 prop 的默认值与每个独立布尔门控，按 [测试策略](../testing/strategy.md#验收重点) 必须具备单独的省略或隔离反例测试；缺失「删掉就红」测试时 Spec 不通过。检出一处同源叠层冗余门控时，须在当轮通扫本票 diff 全部文件同类叠层并一次性列出，避免同一类问题分多轮打回。异步/受控菜单或浮层自动关闭类测试，须前置断言目标处于打开态，且触发状态切换的动作不得顺带触发外部 `mousedown`/`blur` 等伴随关闭监听器，确保删掉目标复位代码后测试必红。外层调用与内层实现同用正向或否定布尔变量做门控时，逐层核对取反语义是否一致，防止内外反转导致静默跳过。多分支 `IssueStatus` 投影优先使用 `Record<IssueStageKey, ...>` 或带 `assertNever`（`src/shared/issues/issue-stages.ts`）的穷举 `switch`；孤立的 `completed` 终态比较已由 `eslint-rules/no-raw-terminal-issue-status.js`（`local/no-raw-terminal-issue-status`）拦截。

## 主从切换与异步代际隔离

- 主从详情组件须传 `key={selectedId}` 隔离草稿与错态，并在卸载清理中失效挂起写/测请求，防止 `A -> B -> A` 回魂与跨项串台；
- 异步详情加载 hook 须按递增选中代际（`epoch`）判定命中而非仅比对 `id`，防止 `A -> B(pending) -> A` 回显旧态；
- 同 `id` 原地覆盖/更新后须同步重拉最新正文并递增版本。

## 多语相邻文案拼接

同一句用户可见文案由多个相邻 i18n 键拼出时（如加粗前缀 + 正文），核对英文半角标点（如 `:`）后的空格与中文全角标点不产生多余空格；优先合并为单键插值，或在测试中断言英文实际渲染文本。同时核查插值文案与同容器相邻标签/徽章，避免同一动态字段（如模型名、计数或状态值）在插值文本与旁侧节点重复渲染。shadcn `<Label>` 默认含 `flex items-center gap-2`，不得把主标题与括号/中点后缀拆成两个子节点放入同一 `<Label>`，应合并为单键或单 `<span>`。

## 文档路径与符号核对

现行文档（`AGENTS.md`、`CONTEXT.md`、`docs/{README.md,architecture-design,domain,standards,testing,agents}`）中的反引号代码路径存在性、新增裸文件名、显式路径+符号定义存在性、新增行未导出符号（缺「内部」/「未导出」定语）、`app_preferences` 键值以及触及 `docs/superpowers/plans/` 目录下的 `README.md` 与任务状态一致性已由 `node scripts/check-doc-links.mjs` 确定性拦截（复用同树态门禁）；人工审查集中于：组件职责、调用边界与语义表述是否与定义文件一致，不沿用原计划草案命名或错配归属文件。文档凡声称清理或移除 `scripts/*allowlist.txt` 条目，须先运行 `rg -n "<file>" scripts/*allowlist.txt` 核实真实剩余条目，不得将部分移除写成彻底清零。纯文档增量复审仅重读上一轮被打回并发生修改的文档及其所涉定义文件，不再重读已通过的其他文档与无关源码。

## CSS 布局与作用域

- 含 Markdown 正文的容器使用直系子选择器（如 `.panel > h3`、`__header > h3`）限定面板自有元素，避免后代选择器覆盖正文内标题或段落字号。
- Markdown 正文容器（如 `.agents-message__markdown`）内的子组件渲染弹窗/浮层时，应优先通过 Portal 挂出容器或用高于正文后代标签规则的选择器特异度隔离，避免正文 `h3`/`p`/`ul` 规则覆盖弹窗排版。
- `display: grid` / `flex` 内嵌 Markdown、`<pre>` 或长文本区域须确认收缩链具有 `min-width: 0`，并在对应 `*.browser.test.tsx` 中放入超长 `<pre>` 验证局部横向滚动且不撑破卡片。
- Base UI Portal 浮层（如 `SelectContent` / `Popover` / `Dialog`）挂载在 `document.body`，不得依赖触发器祖先上的局部 CSS 变量；涉及弹层宽度或长文本省略的 `*.browser.test.tsx` 须实际打开弹层测量真实尺寸与截断。
- 位于 `.activity-keep-alive-host`（失活态带 `hidden` / `display: none`）下的弹窗与浮层须经 Portal 挂载至 `document.body`（自定义 `role="dialog"` / `aria-modal="true"` 由 `local/require-dialog-portal` 拦截），并在含真实 `.activity-keep-alive-host[hidden] { display: none; }` 样式的测试中验证跨隐藏宿主触发时的可见性。
