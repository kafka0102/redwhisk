# 任务 03：「工作室」一级入口、纯全局智能体与双轨技能托管物化

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| GitHub Issue | [#16](https://github.com/kafka0102/redwhisk/issues/16) |
| 前置依赖 | [任务 02（`#15`）](./task-02-loosen-issue-session-1to1-and-worktree-refcount.md) |
| 直接后续 | [任务 04（`#17`）](./task-04-global-teams-workflows-and-multi-link-labels.md)、[任务 05（`#18`）](./task-05-issues-board-pr-flow-detail-and-smart-launch.md)、[任务 06（`#19`）](./task-06-execution-workbench-tabs-rail-and-unified-composer.md)、[任务 07（`#20`）](./task-07-deterministic-workflow-engine-mvp-and-bridges.md) |
| 总计划 | [README](./README.md) |

---

## 目标

1. 调整主工作台导航骨架：左侧 48px 主导航与业务入口同级抽离出独立一级入口 **「工作室」**，原「设置」齿轮图标沉底并精简为系统/项目配置（浅色模式下纯白底侧栏 + `全局 / 项目 / 其他` 分割线 + 高对比选中行）。
2. 将 **「智能体」** 重构为纯全局配置页（左窄列表 + 右宽详情，类型在左名称在右、删除二次确认、命令栏 `ⓘ` 启动参数 Popover、本机发现 CLI 一键添加、模型能力仅运行时自动探测且不在智能体里固定绑定模型）。
3. 将 **「技能」** 升级为纯全局双轨资产库（Git 仓库地址 / ZIP 上传托管至 RedWhisk 私有目录支持全部类型 + 本机全局目录扫描引用；添加表单内置「刷新扫描」与可搜索下拉；任务级**指针式优先物化**与防污染回滚 + 交付回执）。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入代码与任务 02（`#15`）完成记录为唯一基准。
- **承接任务 02（`#15`）**：
  - 持久化 Worktree 与租约模型已通过 `0074_multi_session_and_worktree_refcount`（`src-tauri/migrations/0074_multi_session_and_worktree_refcount.sql`）落盘 `managed_worktrees`（`status` 为 `active` / `released` / `cleaned`，`worktree_owner` 为 `redwhisk` / `external`）与 `worktree_session_refs`（`PRIMARY KEY (worktree_id, session_id)`），由 `src-tauri/src/db/worktree_refcount_repository.rs`（`WorktreeRefcountRepository`）维护。
  - 清理门禁由 `src-tauri/src/features/agent_session/worktree_cleanup_gate.rs` 统一守护：`ref_count` 归零仅标 `'released'` 而**不自动删盘**；所有显式清理（`delete_agent_session(deleteWorktree = true)`、`delete_issue_worktree`、`delete_code_workspace_worktree`、`delete_issue`、`complete_issue_flow`）均校验剩余租约归零且无 running turn（否则单删跳过删盘或返回 `worktreeInUse`）。
  - 多会话启动（`StartAgentSessionInput.reuseExistingWorktree` 等）可安全复用同一 `workspace_path`（仅创建期由 `OwnedWorktreeCleanupGuard` 守护，复用或仍有活跃租约时绝不误删），因此 T03 的任务级指针式 Skill 物化、兜底物化与 `GIT_CONFIG` excludes 防污染必须绑定独立会话/控制目录或保持同 Worktree 幂等，严禁污染主仓库工作区，且不得在单会话退出时误删其他共享会话仍在使用的物化上下文。
- 参考既有 [0029 技能表迁移](../../../../src-tauri/migrations/0029_saved_agent_skills.sql) 与 [Agent Profile 定义](../../../../src-tauri/src/types/agent_profile.rs)，遵循 [Agent Team 方案 §3.1/§3.2](../../specs/2026-12-10-agent-team-feasibility-and-preliminary-proposal.md)。

---

## 范围与设计要求

### 1. 主导航「工作室」与沉底「设置」浅色分层
- 左侧主导航新增「工作室」入口，进入后左侧侧栏**去掉分组小标题**，直排 5 个纯全局模块入口：`智能体`、`技能`、`小队`、`工作流`、`标签`（其中「小队」「工作流」「标签」完整页面在任务 04 落地，本任务可先提供路由占位或骨架）。
- 沉底「设置」页左侧菜单采用纯白底（浅色模式）、在「全局 / 项目 / 其他」之间增加分割线，并用独立圆角边框与左高亮指示条明确选中行；只保留「通用设置 / 个人资料 / Issue 看板 / 项目管理 / 项目常规 / Issue 与完成 / 关于」，移除原分散在设置里的智能体/技能入口。

### 2. 纯全局「智能体」页面重构
- 采用左窄列表（上下排序、行内启用开关、折叠式「本机发现未添加 CLI」一键添加）+ 右宽详情。
- 详情表单中「类型」置于「名称」左侧；命令输入栏去掉冗余文字与突兀区块，在其旁放轻量 **`ⓘ` 启动参数 Popover**（展示有效参数与一键复制）与「测试命令」；下设只读「模型能力（运行时自动探测 + 重新探测）」与 TUI Hook 状态；删除前弹窗提示关联引用与在途会话影响。

### 3. 双轨纯全局「技能」与指针式物化
- 彻底去掉项目作用域字段与筛选器。
- **UI 布局**：筛选搜索框置于顶部标题栏右区、**「添加技能」按钮左侧**；左侧栏保留 `全部 | 托管 | 本机` 来源筛选与技能列表；右侧展示元数据、`SKILL.md` 在线预览与编辑、删除二次确认弹窗。
- **添加弹窗（固定底栏防下拉遮挡）**：三 Tab——`仓库地址`（Git 拉取）、`上传 ZIP`（路径穿越与软链逃逸安全校验 + `SKILL.md` 根目录校验）、`本地目录`（内置「刷新扫描」与带搜索过滤的可选下拉）；托管副本落盘 RedWhisk 托管目录并记录 SHA-256 哈希与同名冲突策略（覆盖/重命名/跳过）。
- **运行时物化与交付回执**：启动 Agent Session 前优先生成任务私有控制目录并采用 CLI 指针参数注入（Claude/Codex 等按各自原生指针参数）；对不支持指针的 Provider 兜底写入 Worktree 发现目录并注入进程级 `GIT_CONFIG` excludes 防污染；记录字节数、哈希、交付方式的交付回执。

### 不做项（边界）
- 本任务暂不实现小队规范/成员配置、工作流流水线编排与多关联标签（均留给任务 04，避免在智能体/技能之外耦合过多编排状态）。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 以下页面为准：
- **工作室 → 智能体**、**工作室 → 技能**（「添加技能」弹窗及 3 Tab）；
- **设置**（左侧纯白底 + 三组分割线 + 高对比选中态，浅色/暗色双主题对照）。

---

## 下游衔接

- **交付给任务 04**：稳定的「工作室」双栏壳层、纯全局智能体列表与技能注册表 ID/元信息，供小队成员绑定与标签多关联引用。
- **交付给任务 05/06**：已启用的智能体列表、运行时模型探测接口与技能列表，供单 Agent 启动弹窗选技能与底部统一 Composer 切换 Agent/模型消费。
- **交付给任务 07**：任务级指针式 Skill + 常驻指令注入引擎与交付回执校验通道。

---

## 验收标准

- [x] 左侧主导航存在「工作室」入口与沉底「设置」；工作室侧栏无顶部小标题；设置页浅色侧栏白底、带组间分割线且选中行对比清晰。
- [x] 智能体页完整覆盖类型左置、`ⓘ` 参数 Popover、本机发现添加、删除二次确认与无绑定模型设计。
- [x] 技能页筛选框位于「添加技能」按钮左侧；支持 Git/ZIP 托管安全校验落盘与本地目录引用；弹窗下拉不被底栏遮挡；Worktree 指针式物化单元测试通过且零 `git status` 污染。
- [x] `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh` 与全量 i18n 门禁通过。

---

## 计划校准

1. **存量项目级智能体与技能平滑迁移至全局**：
   - 原计划：工作室彻底移除项目级智能体与技能管理，仅保留纯全局资产。
   - 实际调整：通过 `src-tauri/migrations/0075_dual_track_skills_and_delivery_receipts.sql` 将存量未删除（`del = 0`）的 `project` 级 `agent_profiles` 与 `saved_agent_skills`（按 `lower(name)` 优先保留活跃 `global` 或最小 `id` 行、其余重名行标 `del = 1`）平滑提升为 `scope = 'global', project_id = NULL`，同时保留底层 `scope` / `project_id` 兼容列与 DTO 字段。
   - 原因与下游影响：既保证老库升级零数据丢失与现有测试/契约向后兼容，又为 T04 小队/工作流与 T05/T06 消费纯全局智能体和技能建立干净事实源。
2. **纯 Rust ZIP 安全解压与存量测试拆瘦**：
   - 原计划：实现 Git 浅克隆与 ZIP 解压托管安装，校验路径穿越、符号链接与体积上限。
   - 实际调整：直接复用 `Cargo.toml` 中 `sha2` / `flate2` / `hex` 实现纯 Rust ZIP Central Directory 解析与流式解压（未新增第三方 `zip` crate），严格限制 20 MiB / 500 文件并拦截路径穿越、`0o120000` UNIX symlink 与缺 `SKILL.md`；并将 `src-tauri/src/lib.rs` 与 `src-tauri/src/agent/codex_app_server/transport.rs` 内联测试拆至 `lib_tests.rs` 与 `transport_tests.rs`（`transport.rs` 已从 `scripts/rust-file-size-allowlist.txt` 移除）。
   - 原因与下游影响：无额外依赖体积膨胀并守住 Rust 文件体积阈值。
3. **跨 feature 边界收敛与共享层下沉**：
   - 原计划：将智能体、技能与标签迁移至 `src/features/studio/`。
   - 实际调整：严格遵循 `scripts/check-frontend-feature-boundaries.mjs`，将可复用命令、排序/可见性/视觉模型、双轨技能展示与 `ScopeFilterBar` 下沉至 `src/shared/{agents,agent-skills,commands,layout}/`（`src/features/settings/settings-commands.ts` 保留必要兼容重导出），并清理旧 Settings 智能体/技能/标签文件同时收紧 `scripts/frontend-feature-boundary-allowlist.txt`。
   - 原因与下游影响：确保 `studio` 零跨 feature 导入，供 T04–T06 直接消费 `src/shared/agents/`、`src/shared/agent-skills/` 与 `src/shared/commands/`。
4. **已记录的非阻塞后续关注点（供 T05 / T07 跟进）**：
   - （来自 Ticket 04 审查）① `resume_tui_agent_session` 与 `relaunch_tui` 暂未对称重建技能注入（结构化续接/重拉 `start_provider_session` 失败时亦未清理新建控制目录）；② 结构化兜底会话 `running` 期间触发完成流程时 `read_git_snapshot` 暂未携带 `core.excludesFile`。
   - （来自 Ticket 07 复审）③ 覆盖安装后重拉 `SKILL.md` 失败时静默保留旧正文（若初始读取在途又发生覆盖安装且重拉失败可能停在加载态）；④ `StudioSkillDetail` 缺一条显式「回切不冲草稿」的独立用例。

## 完成记录

### 分票交付与 Commit 清单（分支 `issue-512-redwhisk`，基线 `5c7d20d0`）

1. **Ticket 01（Commit `8067d4b2a7eccf9652bde820786e60d0d7a58cce`）**：迁移 `0075`、双轨技能与交付回执数据层及测试拆瘦
   - 新增 `src-tauri/migrations/0075_dual_track_skills_and_delivery_receipts.sql`（登记于 `src-tauri/src/db/migration_list_tail.rs`）与 `migration_0075_tests.rs`，扩展 `saved_agent_skills` 6 列并平滑提升存量活跃 `project` 智能体/技能，新建 `skill_delivery_receipts` 表与 `src-tauri/src/db/skill_delivery_receipt_repository.rs`（`SkillDeliveryReceiptRepository`）；`reconcile.rs` 仅对账 `SkillSourceKind::Local`；`lib.rs` 与 `codex_app_server/transport.rs` 测试拆离至 `lib_tests.rs` 与 `transport_tests.rs`（更新 `scripts/rust-file-size-allowlist.txt`）；同步 `Cargo.toml`、`saved_agent_skill_repository.rs`、`types/saved_agent_skill.rs` 与 `rust-dto-signatures.json`。
2. **Ticket 02（Commit `58a74befe48d47365f0dac150e5d4787595160c0`）**：纯全局智能体本机 CLI 发现、0 项目模型探测与删除影响后端接口
   - 改造 `list_agent_profile_models` 入参 `ListAgentProfileModelsInput.project_id` 为 `Option<i64>`（`None + Global` 放行，`None + Project` 拒绝为 `profileScopeMismatch`）；新增 `src-tauri/src/features/settings/studio_agent_{commands,service}.rs`、`studio_agent_service_tests.rs` 与 `src-tauri/src/types/studio_agent.rs`，注册 `discover_local_agent_clis`（`profileStatuses` 排除隐藏 `DeepSeek`，`unconfiguredClis` 探测未配置 `BUILTIN_AGENT_SEED_ORDER`）与 `get_agent_profile_delete_impact`（含 `isLastProfile`、`activeSessionCount`、`teamMemberRefs`）；前端新增 `src/shared/commands/studio-agent-commands.ts` 与测试，同步 `tauri-contract.md`、`rust-dto-signatures.json` 与 i18n。
3. **Ticket 03（Commit `f34150f734f78135883c865c80a15e1c60e73b20`）**：双轨托管技能 Git/ZIP 安装、SHA-256 校验与在线编辑删除引擎
   - 新增 `src-tauri/src/agent_skill/managed/`（`git_fetcher.rs`、`zip_extractor.rs`、`zip_io.rs`、`hash.rs`、`installer.rs`、`lifecycle.rs`、`staging.rs` 及安全/生命周期单测）、`src-tauri/src/types/managed_skill.rs` 与 `src-tauri/src/features/settings/managed_skill_commands.rs`，注册 6 个命令：`install_skill_from_git`、`install_skill_from_zip`、`update_managed_skill`、`read_saved_agent_skill_content`、`update_managed_skill_content`、`get_saved_agent_skill_delete_impact`；删除路径对托管技能校验 `<data_dir>/skills/` 安全边界并清理 `project_labels.workflow_skill` 引用，对本机技能绝不删盘；前端新增 `src/shared/agent-skills/managed-skill-commands.ts` 与测试，同步契约、DTO 快照与 i18n。
4. **Ticket 04（Commit `345dfc4905bb2212a810077b2250e51d1736cffb`）**：任务级指针式技能物化、`GIT_CONFIG` 防污染回滚与交付回执
   - 新增 `src-tauri/src/agent_skill/materialization/`（`mod.rs`、`planner.rs`、`fallback_manifest.rs` 及测试）与 `src-tauri/src/features/agent_session/{skill_materialization,skill_materialization_launch,skill_materialization_commands}.rs`，仅对 `WorkspaceMode::Worktree` 物化并按 Claude `--plugin-dir`（`pointer_cli`）、Codex 私有 `CODEX_HOME`（`codex_home`）与其余 Provider 兜底发现目录 + 进程级 `GIT_CONFIG_COUNT=1`/`core.excludesFile` 防污染 + Worktree 级共享路径引用计数回滚；贯通 6 家结构化 Provider 与 TUI 透传 `extra_args` / `extra_env`，`StartAgentSessionInput` 与 `StartStandaloneAgentSessionInput` 扩展 `skillIds`，注册 `list_session_skill_receipts` 并接入启动失败/关闭/删除/7 阶段清理回滚。独立双轴审查 PASS（非阻塞提示见「计划校准」第 4 条）。
5. **Ticket 05（Commit `4e5a2d859b20f57ac1463f72ff79c07aedaf3a09`）**：工作室一级入口、双栏壳层与设置页浅色分层改造
   - `SingleWindowActivityBar` 业务区第 6 位新增 `studio`（`LayoutGrid`），`settings`（`Bolt`）沉底；新建 `src/features/studio/`（`StudioActivity`、`StudioMenu`、`StudioLabelsSection`、`StudioPlaceholderPanel`），无分组小标题直排 `agents` / `skills` / `teams` / `workflows` / `labels`；`UnifiedSettingsMenu` 精简为 3 组共 7 项，浅色模式下采用纯白底 `var(--color-surface)`、组间 `.settings-menu__divider` 与高对比选中态；下沉 `src/shared/commands/label-commands.ts` 与 `src/shared/layout/scope-filter-bar.tsx`，清理旧 Settings 标签面板与对应 allowlist。
6. **Ticket 06（Commit `d2e21ec773c49e355b01327ef8c50925211f004e`）**：纯全局「工作室 → 智能体」页重构并清理旧设置面板
   - 在 `src/features/studio/agents/` 落地左窄列表（上下排序、行内开关、折叠式 `本机发现未添加` 一键添加）与右宽详情（`StudioAgentDetail`：`key={state.selectedProfile.id}` 隔离表单态、类型左置/名称右置、显式保存、`ⓘ` 参数 Popover 复制、测试命令、展示形式即时切换、只读模型能力探测 `projectId: null`、条件 `StudioAgentTuiHookCard` 与删除二次确认）；下沉 `src/shared/agents/{agent-profile-order,agent-profile-visibility,agent-visuals}.ts` 与 `src/shared/commands/{agent-profile-commands,tui-hook-commands}.ts`，清理旧 Settings 智能体面板并收紧 allowlist。Re-Review #2 PASS。
7. **Ticket 07（Commit `7133832583226cacb5c3f97c0e8b06a5bd95e782`）**：纯全局双轨「工作室 → 技能」页、添加弹窗与浏览器布局实测
   - 在 `src/features/studio/skills/` 落地筛选搜索框左置、左栏 `全部 | 托管 | 本机`、右栏元信息/SHA-256/引用卡/`SKILL.md` 托管编辑显式保存与本机只读预览（含 `<pre>` 局部横向滚动）、Git 检查更新、删除二次确认区分托管删盘与本机保盘；落地固定底栏 3 Tab「添加技能」弹窗（`仓库地址` / `上传 ZIP` / `本地目录` 内置刷新扫描与 Base UI `Popover` Portal 防遮挡下拉）及 `studio-skills-layout.browser.test.tsx` 真实浏览器布局测试；下沉 `src/shared/agent-skills/saved-agent-skill-display.ts` 并清理旧 Settings 技能面板。
8. **Ticket 08（纯文档校准与下游交接）**：
   - 核实上述 7 笔提交文件与符号归属，同步更新 `CONTEXT.md`、`docs/domain/data-model.md`、`docs/architecture-design/project-map.md`、`docs/architecture-design/settings-page-layout.md`、`docs/architecture-design/tauri-contract.md`、本任务文档、`README.md` 及下游 `task-04`–`task-07` 计划文档。
   - 文档门禁校验：`node scripts/check-doc-links.mjs` 与 `node scripts/check-doc-links.mjs --from 5c7d20d0` 均 0 断链 0 违规通过。

### 原型对照结论

- 已对照 `docs/superpowers/specs/agent-team-workbench-prototype/`（`views-studio.js`、`views-settings.js`、`styles.css`、`app.js`）逐项核对：左侧主导航第 6 位「工作室」与沉底「设置」、设置页纯白侧栏/三组分割线/高对比选中行、工作室左侧无小标题直排 5 项、智能体页类型左置/`ⓘ` 参数 Popover/无默认模型绑定/折叠本机发现、技能页搜索框置于「添加技能」左侧/`全部|托管|本机`/固定底栏 3 Tab 弹窗及防遮挡 `Popover` Portal 下拉均已对齐。
