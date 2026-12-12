# 任务 01：All 项目远端 Issue 不可见缺陷修复、Issue 7 阶段模型与全局裁剪

## 元数据

| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
| GitHub Issue | [#14](https://github.com/kafka0102/redwhisk/issues/14) |
| 前置依赖 | 无（承接总纲 `#13` 与 `base` 分支当前代码基线） |
| 直接后续 | [任务 02（`#15`）](./task-02-loosen-issue-session-1to1-and-worktree-refcount.md)、[任务 05（`#18`）](./task-05-issues-board-pr-flow-detail-and-smart-launch.md)、[任务 09（`#22`）](./task-09-unified-issue-links-tracker-port-and-outbox-sync.md) |
| 总计划 | [README](./README.md) |

---

## 目标

1. 根治用户实测反馈缺陷：在软件内创建 GitHub Issue 且提示同步完成后，全局 `All` 项目看板仍看不到该非本地 Issue 的生产 Bug。
2. 将底层 Issue 生命周期正式扩展为 **固定 7 阶段（4 必选 + 3 全局可裁剪）**：`待规划 planning（可选）` → `待办 backlog（必选）` → `进行中 running（必选）` → `待验收 review（必选）` → `已阻塞 blocked（可选）` → `已完成 completed（必选）` / `已取消 cancelled（可选）`。
3. 在全局设置「Issue 看板」落地 3 项可选阶段的开关配置及关闭迁移策略（关闭 `planning` / `blocked` 且存在存量 Issue 时弹窗确认迁入 `backlog`）。

---

## 上游承接

- 开工时基于最新 `base` 分支，以 `base` 分支已合入的代码与文档事实为唯一基准。
- 直接承接当前主仓 `issue` 表（4 态 `backlog / running / review / completed`）与全局跨项目看板实现，核心涉及 [跨项目看板查询](../../../../src-tauri/src/features/issue/cross_project_board.rs)、[全局看板组件](../../../../src/app/single-window/single-window-global-issues-board.tsx) 与 [设置页面布局规范](../../../architecture-design/settings-page-layout.md)。
- 遵循总定位：看板阶段裁剪配置为**纯全局**设置，不拆项目级阶段配置。

---

## 范围与设计要求

### 1. `All` 项目远端 Issue 不可见缺陷定位与修复
- 按报错链路排查 `hidden_in_all`、跨项目合并分页/limit 截断、远端创建后镜像写库以及前端刷新订阅事件（参考 [统一来源设计 §十六](../../specs/2026-12-11-unified-issue-source-and-progress-sync-design.md)）。
- 补齐「先落失败红测 → 修复 → 覆盖远程创建与同步刷新后全局 `All` 视图立即可见」的端到端回归测试。

### 2. SQLite 7 阶段模型与全局偏好持久化
- 新增数据库迁移，放宽或扩展 Issue 状态枚举约束以支持 `planning`、`blocked`、`cancelled` 三个可选状态（保持历史 4 态数据零破坏升级）。
- 在全局偏好设置中新增并持久化 `enablePlanningStage`、`enableBlockedStage`、`enableCancelledStage` 三个布尔开关（默认开启，可独立关闭）。
- 同步更新 Rust/TS 状态枚举映射、状态流转校验、以及 `docs/domain/state-machine.md`、`docs/architecture-design/tauri-contract.md`。

### 3. 设置页「Issue 看板」与现有看板兼容
- 在现有设置入口下新增全局「Issue 看板」配置页：顶部实时预览当前启用的 4～7 列顺序（含各自阶段颜色标记），下方 3 个 Switch 控制可选列显隐。
- 若存在处于 `planning` 或 `blocked` 的存量 Issue，关闭对应开关前弹出确认弹窗，确认后批量将对应 Issue 安全迁回 `backlog`；关闭 `cancelled` 时仅隐藏列表与看板列，保留历史记录。
- 现有看板、列表与状态下拉框同步适配新状态展示名称与样式（大改版看板样式留待任务 05）。

### 不做项（边界）
- 本任务不新增「工作室」二级导航，不改「小队/工作流」配置，不做 PR 全宽改版（分别由任务 03、04、05 承接）。
- 不重做 `issue_external_refs` 结构（留待任务 09）。

---

## 原型对照

以 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 以下页面为准：
- **设置 → Issue 看板**：全局阶段预览条、3 项可裁剪开关与迁移确认弹窗；
- **Issues 看板 / 状态徽标**：7 阶段名称、顺序与状态标记色。

---

## 下游衔接

- **交付给任务 02**：稳定的 7 阶段 `issues` 表基线，避免后续 Session 关联或引用计数迁移踩状态约束。
- **交付给任务 05**：`getEnabledStages()` 同款全局阶段裁剪查询接口及 7 态状态更新命令，供新版看板/列表双模式与 Issue 详情常驻状态下拉直接消费。
- **交付给任务 09**：明确只有 `进行中` 对应 AI 处理、远程 `open/closed` 与本地 7 阶段互相独立正交的投影规则。

---

## 验收标准

- [ ] 复现并修复 `All` 项目看板不可见刚同步/刚创建的 GitHub Issue 缺陷，前后端回归测试在无此修复时先红、修复后全绿。
- [ ] Issue 状态完整支持 `planning / backlog / running / review / blocked / completed / cancelled`，仅 `running` 为 AI 执行阶段。
- [ ] 设置「Issue 看板」支持裁剪 3 个可选阶段；关闭带存量任务的 `planning` 或 `blocked` 触发确认迁入 `backlog`。
- [ ] 前后端 i18n、Tauri DTO 契约及 `bash scripts/check-rust-gates.sh`、`bash scripts/check-frontend-gates.sh` 全部通过。

---

## 计划校准

（开工或完成后如与本计划有差异，按事实补充记录并同步下游。）

## 完成记录

（尚未开始）
