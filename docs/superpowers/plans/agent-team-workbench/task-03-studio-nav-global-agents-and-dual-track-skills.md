# 任务 03：「工作室」一级入口、纯全局智能体与双轨技能托管物化

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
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

- [ ] 左侧主导航存在「工作室」入口与沉底「设置」；工作室侧栏无顶部小标题；设置页浅色侧栏白底、带组间分割线且选中行对比清晰。
- [ ] 智能体页完整覆盖类型左置、`ⓘ` 参数 Popover、本机发现添加、删除二次确认与无绑定模型设计。
- [ ] 技能页筛选框位于「添加技能」按钮左侧；支持 Git/ZIP 托管安全校验落盘与本地目录引用；弹窗下拉不被底栏遮挡；Worktree 指针式物化单元测试通过且零 `git status` 污染。
- [ ] `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh` 与全量 i18n 门禁通过。

---

## 计划校准

（待开工校准）

## 完成记录

（尚未开始）
