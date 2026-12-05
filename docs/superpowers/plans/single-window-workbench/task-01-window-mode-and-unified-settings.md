# 任务 1：窗口模式双轨底座与统一设置页（单/多窗口共用）

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 已完成 |
| 依赖 | 无 |
| 直接后续 | [任务 2](./task-02-single-window-shell-and-session-list.md) |
| 最近更新 | 2026-12-05 |
| 总计划 | [README](./README.md) |

---

## 目标

1. 建立**窗口模式（`single` / `multi`）前后端双轨底座**：持久化到 SQLite 全局偏好、前端镜像防首帧闪烁、切换仅保存并提示「需要重启才能生效」；后端在单窗口运行态下解耦「切换项目即杀旧项目进程」的强假设。
2. 将现有的**全局设置**与**项目设置**合并为唯一的**统一设置页**（单窗口与多窗口模式共用），并在当前多窗口壳中将重复的两个设置图标收敛为底部单一入口，确保本任务提交后应用 100% 稳定可用。

---

## 当前基线

开工前先核对以下真实源码与规范：

- 后端窗口归属与运行态销毁：
  - [`src-tauri/src/app_state.rs`](../../../../src-tauri/src/app_state.rs)（`project_windows`、`record_project_window`、`take_projects_for_window`）
  - [`src-tauri/src/features/project/commands.rs`](../../../../src-tauri/src/features/project/commands.rs)（`open_project` 中 `terminate_project_runtime(displaced_project_id)`、`open_project_window`）
  - [`src-tauri/src/lib.rs`](../../../../src-tauri/src/lib.rs)（`WindowEvent::Destroyed` 销毁清理与 `generate_handler!`）
  - [`src-tauri/src/features/agent_session/session_monitor_commands.rs`](../../../../src-tauri/src/features/agent_session/session_monitor_commands.rs)（`open_monitored_agent_session`）
- 现有双设置页与布局规范：
  - [`docs/architecture-design/settings-page-layout.md`](../../../architecture-design/settings-page-layout.md)
  - 原 `src/features/settings/global-settings-activity.tsx`（`profile` / `preferences` / `about`，已于本任务合并移除）
  - 原 `src/features/settings/project-settings-activity.tsx`（`general` / `issues` / `agents` / `skills` / `labels`，已于本任务合并移除）
  - 现统一入口：[`src/features/settings/unified-settings-activity.tsx`](../../../../src/features/settings/unified-settings-activity.tsx)
  - [`src/app/app-shell.tsx`](../../../../src/app/app-shell.tsx)（`ACTIVITIES` 里的项目 `settings` 与底部 `UserRoundCog` 全局设置）
  - [`src/app/activity-router.tsx`](../../../../src/app/activity-router.tsx)
  - [`src/shared/i18n/i18n-constants.ts`](../../../../src/shared/i18n/i18n-constants.ts) 与 [`src/shared/i18n/i18n-provider.tsx`](../../../../src/shared/i18n/i18n-provider.tsx)
- 契约文档：[`docs/architecture-design/tauri-contract.md`](../../../architecture-design/tauri-contract.md)

---

## 本任务范围

### 1. 窗口模式持久化与重启生效机制（后端 + 前端）

- **SQLite 迁移**：新增全局偏好表（如 `app_preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`），存储 `window_mode`（合法值 `'single' | 'multi'`）。
  - **过渡默认值说明（关键防半成品）**：由于单窗口主壳在任务 2 才接入，本任务阶段未配置记录时后端启动期生效模式先安全回退至 `'multi'`（或支持读到 `'single'` 时在任务 2 接入新壳前安全降级并记录清晰注记），**任务 2 完成后由任务 2 正式将默认值切为 `'single'`**；但本任务必须把 `window_mode` 读写、重启提示与后端单窗口保护分支全部打通并有单元测试覆盖。
- **Tauri 命令与契约**：
  - 新增 `get_window_mode` / `set_window_mode`（返回当前进程运行中的 `runningWindowMode` 与已持久化待重启生效的 `savedWindowMode`，便于前端判断是否显示重启提示条）；
  - 新增或复用 `restart_app`（调用 Tauri `app.restart()`，便于用户在重启提示条一键重启）；
  - 同步更新前端 wrapper、TS DTO、DTO parity 测试与 [`tauri-contract.md`](../../../architecture-design/tauri-contract.md)。
- **前端镜像**：写入 `localStorage`（如 `redwhisk.window-mode`）作为首帧读取镜像，启动后与后端 `get_window_mode` 对齐。

### 2. 后端单窗口运行态保护分支

在 `AppState` 记录本次进程启动时锁定的 `running_window_mode`（不可在运行中途变更，仅随进程重启生效）：

- `open_project`（[`project/commands.rs`](../../../../src-tauri/src/features/project/commands.rs)）：当 `running_window_mode == Single` 时，切换项目/登记窗口映射**不得调用 `terminate_project_runtime(displaced_project_id)` 杀掉其他项目的运行中 Agent 或终端**。
- `WindowEvent::Destroyed`（[`lib.rs`](../../../../src-tauri/src/lib.rs)）：当 `running_window_mode == Single` 时，主窗口销毁才统一终止全部运行中项目进程；不因局部切换项目杀进程。
- `open_monitored_agent_session`（[`session_monitor_commands.rs`](../../../../src-tauri/src/features/agent_session/session_monitor_commands.rs)）：当 `running_window_mode == Single` 时，直接聚焦 `main` 主窗口并 `emit_to("main", "open-agent-session", ...)`，不再查找或新建 `project-{id}` 独立窗。

### 3. 统一设置页合并（单/多窗口共用）

创建/重构单一入口组件（如 `UnifiedSettingsActivity`），严格遵守 [`settings-page-layout.md`](../../../architecture-design/settings-page-layout.md)（左栏可拖分割线默认 180~204px + 右侧 80% 居中卡片容器）：

- **左侧菜单分组（零冗余文案）**：
  - **全局**：
    - `通用设置`（默认选中）：整合原 `Preferences`（主题、语言、内容字号、通知提醒）+ 新增 **`窗口模式`** 下拉框（使用 shadcn `Select`，禁用原生 `<select>`：`单窗口工作台（默认）` / `多窗口独立项目`）。
      - 当选中值 `!== runningWindowMode` 时，立即调用 `set_window_mode` 保存，并在该行下方展示克制提示条：「需要重启才能生效：已保存为『…』，请重启 RedWhisk」+ `[ 撤销 ]` + `[ 立即重启 ]`。
      - 切回 `runningWindowMode` 或点击 `撤销` 时自动收起提示条。
    - `个人资料`（原 `UserProfilePanel`）
    - `智能体`（原 `AgentsSettingsPanel`，支持「全部 / 全局 / 当前项目」Scope 筛选）
    - `技能`（原 `SkillsSettingsPanel`，支持 Scope 筛选）
    - `标签`（原 `LabelsSettingsPanel`，支持 Scope 筛选）
  - **项目**：
    - 分组顶部放置紧凑项目选择器：**单窗口模式**为下拉（默认选中当前活跃项目，可在所有未移除项目间切换；无项目时展示引导空态）；**多窗口模式**不渲染项目选择器（既不显示项目名也不加提示文案），「项目」分组下直接是项目菜单项，**只能设置当前窗口项目，禁止切换**；保存类调用必须以窗口所属项目为准，不信任前端传入的其他项目 id；
    - `项目常规`（原 `GeneralSettingsPanel`）
    - `Issue 与完成`（原 `IssuesSettingsPanel`）
  - **其他**：
    - `关于`（原 `AboutPanel`）
- **多窗口模式入口收口**：
  - [`app-shell.tsx`](../../../../src/app/app-shell.tsx) 左侧 Activity Bar 移除原项目级 `settings` 图标，仅保留底部唯一的 `设置` 图标，点击进入 `UnifiedSettingsActivity`（默认项目上下文绑定为当前窗口项目），多窗口模式下彻底消除两个设置页的割裂感。
  - 在 `ProjectHome`（未进入具体项目时）点击全局设置入口同样打开 `UnifiedSettingsActivity`（无项目时「项目」分组显示无项目空态，全局分组全部可用）。

---

## 原型外既有功能保真清单（必须 100% 保留，禁止简化丢失）

原型因示意篇幅只展示了简化表单，实际代码实现**必须完整保留以下全部既有功能**：

1. **通用设置**：主题（Light / Dark / System 跨窗事件同步 `app-theme-preference-changed`）、语言（中/英切换）、内容字号选项、通知声音提醒开关。
2. **个人资料**：原有 `UserProfilePanel` 的全部编辑与校验逻辑。
3. **智能体（`AgentsSettingsPanel`）**：新建/编辑/启用禁用/逻辑删除、全应用拖拽显示顺序（`persistAgentDisplayOrder`）、DeepSeek 隐藏可见性规则、每 scope 上限校验（`AGENT_PROFILE_LIMIT_PER_SCOPE`）、`displayMode` 选项。
4. **技能（`SkillsSettingsPanel`）**：添加/编辑/删除、支持智能体图标与 preferred 路径 Tooltip、「刷新技能」全局+项目对账与 toast 提示。
5. **标签（`LabelsSettingsPanel`）**：新建/编辑/删除、颜色选择、按 scope 与最近使用排序。
6. **项目常规（`GeneralSettingsPanel`）**：项目名修改、仓库路径选择与校验（`validateProjectRepoPath`）、Worktree 位置下拉、Worktree 初始化命令自动检测与保存。
7. **Issue 与完成（`IssuesSettingsPanel`）**：来源模式（local/remote/mixed）及非破坏性切换确认框（`IssueSourceModeConfirmDialog`）、Forge 连接自动探测与重新检测、同步范围/标签/间隔、完成后动作与远端写回配置。
8. **关于（`AboutPanel`）**：版本展示与检查更新。
9. **国际化**：所有新增文案同时写入 `src/shared/i18n/locales/zh.json` 与 `en.json`，不得硬编码中文或英文。

---

## 非目标

- 不在本任务构建单窗口新主壳、左上角 `All` 项目下拉或左栏 Session 列表（留给任务 2）。
- 不在本任务把默认运行模式切为单窗口（待任务 2 单窗口壳就绪后切换）。
- 不改动 `session-logs` 存储或 Session 渲染逻辑（留给任务 3、5）。

---

## 原型对照

主原型：[2026-12-05-single-window-workbench.prototype.html](../../specs/2026-12-05-single-window-workbench.prototype.html)

| 原型位置 | 核对要点 |
| --- | --- |
| 左下点击「设置」→ 统一设置页 | 两栏布局、左侧「全局 / 项目 / 其他」三组菜单、项目组顶部项目选择器（单窗口为下拉切换；多窗口不显示选择器）、右侧 80% 居中容器 |
| `通用设置` → `窗口模式` | shadcn `Select` 下拉样式、切到另一模式后下方出现「需要重启才能生效」提示条含「撤销」与「立即重启」、撤回后自动消失 |
| 模拟重启进入多窗口模式 | 左侧图标栏仅底部留 1 个设置图标，点击进入同一合并设置页 |

---

## 验收标准

1. Rust 单元/集成测试覆盖：`app_preferences` 迁移与读写、`window_mode` 非法值校验、单窗口模式下 `open_project` 切项目不触发 `terminate_project_runtime`。
2. 前端测试覆盖：`UnifiedSettingsActivity` 全部 8 个分组切换、单窗口项目下拉切换刷新「项目常规 / Issue 与完成」、多窗口模式不渲染项目选择器且只作用于本窗口项目、窗口模式下拉保存与重启提示条显示/撤销、多窗口 `AppShell` 仅保留单一设置入口且不再存在旧双入口。
3. 跑通 `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh`（涉及新依赖/构建配置加 `--with-build`）与 `node scripts/check-doc-links.mjs`。
4. 全程无新增 `@ts-ignore` / `@ts-nocheck` / `eslint-disable` / 跳过测试。

---

## 完成前必做的核对与校准清单

提交本任务前，执行 Agent 必须逐项完成：

1. 将当前代码实现与本任务文档逐条比对，填写下方 `## 完成记录`（如实列出与原计划的差异及未完成项）。
2. 若有设计或接口调整，填写 `## 计划校准`。
3. 打开 [任务 2 文档](./task-02-single-window-shell-and-session-list.md)，更新其 `## 当前基线`（写入实际的 `window_mode` 命令名、Hook/状态位置、`UnifiedSettingsActivity` 组件路径与 Props 签名，以及任何顺延项）。
4. 更新 [README.md](./README.md) 状态表：将任务 1 标为 `已完成`，任务 2 标为 `可开始`。
5. 运行 `node scripts/check-doc-links.mjs` 与 `git status --short`。

---

## 计划校准

> 若实现过程无偏差填「无」；有偏差必须按 README §5 记录原计划 / 实际情况 / 原因 / 决策。

1. **`ProjectHome` 全局设置入口**
   - **原计划**：在 `ProjectHome`（未进入具体项目时）点击全局设置入口同样打开 `UnifiedSettingsActivity`。
   - **实际情况**：当前代码基线 `ProjectHome` 本身无设置入口；经与用户确认，保持多窗口 `ProjectHome` 现有流程不变（不额外增加设置按钮），进入项目后在工作台底部唯一 `Bolt` 图标进入 `UnifiedSettingsActivity`；同时 `UnifiedSettingsActivity` 已完整实现 `activeProject === null` / `projects = []` 无项目空态与纯全局资源操作，供任务 2 单窗口默认无项目启动时直接复用。
   - **原因**：后续默认启用单窗口模式（跳过 `ProjectHome` 直接进入主工作台，左下角常驻设置入口），多窗口 `ProjectHome` 不再需要额外加入口。
   - **决策**：保留 `ProjectHome` 原貌，确保 `UnifiedSettingsActivity` 原生支持无项目态，无功能遗漏。
2. **过渡期 `window_mode` 启动生效策略**
   - **原计划**：未配置记录时后端启动期回退 `'multi'`（或读到 `'single'` 时在任务 2 接入新壳前安全降级）。
   - **实际情况**：未配置记录时默认回退 `'multi'`；若用户在任务 1 期间显式切为 `'single'` 并重启，后端在 `setup` 阶段真实锁定 `running_window_mode = Single`（使后端单窗口保护分支真实生效且重启后提示条自动收起），前端在任务 2 接入 `SingleWindowWorkbenchApp` 前继续渲染既有外壳。
   - **原因**：确保窗口模式持久化、重启生效闭环与后端单窗口保护逻辑在任务 1 即可端到端验证，而非伪装降级。
   - **决策**：任务 2 正式接入单窗口主壳时，按 `task-02`「当前基线」列出的 4 处默认值切换点将未配置默认值切为 `'single'`。
3. **多窗口项目保存作用域校验策略**
   - **原计划**：保存类调用必须以窗口所属项目为准，不信任前端传入的其他项目 id。
   - **实际情况**：在 `AppState` 新增 `find_window_project` 与 `verify_window_project_scope`，多窗口模式（`running_window_mode == Multi`）下严格校验 `caller_window` 绑定项目，不匹配或未绑定直接拒绝并返回 `CommandErrorCode::ProjectValidationFailed`（`reason = "projectWindowScopeMismatch"`），覆盖 `update_project_settings`、`update_project_issue_source_settings` 及 `scope == Project` 时的 `save_agent_profile`、`save_saved_agent_skill`、`save_project_label`（`scope == Global` 不受限）。
   - **原因**：显式拒绝比静默覆写更安全，杜绝跨窗口误改其他项目配置。
   - **决策**：采用严格拒绝校验并同步补齐中英文错误文案与单测。
4. **共享模块边界与棘轮收紧**
   - **原计划**：未指定项目色点与窗口模式 Context 的具体共享路径。
   - **实际情况**：为满足跨 feature import 棘轮门禁，`project-icon-color.ts` 下沉至 `src/shared/project/project-icon-color.ts`（原路径保留 re-export）；窗口模式命令与 `localStorage` 镜像放在已入 DTO parity 的 `src/shared/commands/app-commands.ts`，共享状态放在 `src/shared/window-mode/`；删除旧 `global-settings-activity.{tsx,test.tsx}` 与 `project-settings-activity.{tsx,test.tsx}` 后，将全部核心回归用例迁移至 `unified-settings-panels-regression.test.tsx`，并同步收紧 `scripts/frontend-file-size-allowlist.txt` 与 `scripts/frontend-feature-boundary-allowlist.txt`。
   - **原因**：满足 `AGENTS.md` §5 跨 feature 边界、单文件行数与 DTO parity 门禁。
   - **决策**：沉淀稳定中性共享层供任务 2 直接复用。

## 完成记录

```text
日期：2026-12-05
状态：已完成
提交：
  - 91c1cc178f2f51d3305d8de047a0abf91c367319（feat: 新增窗口模式双轨持久化与单多窗口运行态保护）
  - 53d905602102f41e4404144c09a4db4c8c4955b6（feat: 新增窗口模式前端状态与统一设置页组件）
  - a171c3b8eae35279d8c8451cd4cbd8bf58a0a9c3（feat: 收敛多窗口工作台单一设置入口并清理旧双设置页）
  - 后续紧跟本轮双向文档校准 docs 提交
实际改动：
  - 后端：新增 0070_app_preferences.sql 迁移与 AppPreferencesRepository；新增 types/window_mode.rs 与 window_mode_commands.rs（get_window_mode / set_window_mode / restart_app）；AppState 锁定 running_window_mode 并实现 open_project 单窗口不杀运行态、WindowEvent::Destroyed 单窗口仅 main 销毁清全量运行态、open_monitored_agent_session 单窗口直指 main、以及多窗口 5 个项目级保存命令的 verify_window_project_scope 越权校验；更新 DTO parity 快照与 tauri-contract.md。
  - 前端：app-commands.ts 补齐窗口模式命令与 redwhisk.window-mode 镜像；新增 src/shared/window-mode/{window-mode-context.tsx,use-window-mode.ts} 与 src/shared/project/project-icon-color.ts；实现 UnifiedSettingsActivity（8 分组、可拖分割线、80% 居中容器、窗口模式 shadcn Select + 重启提示条含撤销/立即重启、单窗口项目选择器/多窗口无选择器、全局组三档 Scope 筛选、无项目空态、原有 8 项设置功能 100% 保真）与双语 i18n；App 顶层接入 WindowModeProvider，AppShell 收敛为底部单一 Bolt 图标含待重启圆点，清理旧双设置页源码并迁移全部回归测试、收紧白名单。
验证命令与结果：
  - bash scripts/check-rust-gates.sh（及 --from 2b825664）：通过（全部 12 项，含 rustfmt、file-size、compile、command-failure-tests、reason-locales、migration-schema 72 db 单测 + 5 组集成测试、dto-parity）
  - cd src-tauri && cargo test --offline --lib -- --test-threads=4：1918/1920 通过；2 项 original_session_tests 受宿主环境变量 REDWHISK_SESSION_ID/REDWHISK_AGENT_KIND 污染，使用 env -u REDWHISK_SESSION_ID -u REDWHISK_AGENT_KIND -u REDWHISK_HOOK_SOCKET -u REDWHISK_HOOK_TOKEN bash scripts/run-cargo-filter.sh --lib original_session_tests 复核 5/5 全部通过
  - bash scripts/check-frontend-gates.sh --with-build：通过（format、lint 含跨 feature 边界 107 存量 0 新增、typecheck、file-size、test-case-deletions、全量 pnpm test 239 files / 2823 tests、Vite pnpm build 全部通过）
  - node scripts/check-doc-links.mjs：通过（0 断链）
原型场景对照：
  - 左下「设置」→ 统一设置页：两栏可拖分割线 + 左侧「全局 / 项目 / 其他」三组 8 项菜单 + 项目组顶部单窗口下拉/多窗口无选择器 + 右侧 80% 居中容器，完全对齐原型。
  - 通用设置 → 窗口模式：shadcn Select（零原生 <select>），切模式后紧贴下方展示重启提示条（撤销 / 立即重启），撤回或切回运行模式自动收起，完全对齐原型。
  - 多窗口模式左侧图标栏：移除顶部项目设置按钮与底部 UserRoundCog，仅底部保留唯一 Bolt 设置按钮并在待重启时右上角显示圆点提示，完全对齐原型。
与原计划的差异：
  - 详见上方「计划校准」4 条（ProjectHome 保持原流程不另加入口；过渡期显式设 single 重启后真实锁定 Single 运行态；多窗口项目保存越权采用严格校验拒绝；共享模块下沉与白名单收紧）。
对后续任务的影响：
  - 任务 2 可直接读取 useWindowMode().runningWindowMode 分流单/多窗口外壳、复用 UnifiedSettingsActivity（含无项目空态）与 shared/project/project-icon-color.ts，并在 task-02 基线记录的 4 处切换点将未配置默认值切为 'single'。
已同步更新的后续文档：
  - docs/superpowers/plans/single-window-workbench/README.md（任务 1 → 已完成，任务 2 → 可开始）
  - docs/superpowers/plans/single-window-workbench/task-02-single-window-shell-and-session-list.md（状态 → 可开始，补全当前基线新文件、命令、Context、Props 签名与默认值切换点）
  - docs/superpowers/specs/2026-12-05-single-window-workbench-redesign-proposals.md（更新已删除旧设置页的相对链接指向 unified-settings-activity.tsx）
  - docs/architecture-design/tauri-contract.md（已随 Ticket 01 更新注册表与契约说明）
未完成项及承接任务：
  - 无任务 1 遗留项；单窗口新主壳与默认模式切换为 'single' 按原计划由任务 2 承接。
```
