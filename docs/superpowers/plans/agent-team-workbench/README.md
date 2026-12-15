# Agent Team 工作台 10 任务实施计划

> 这是 Agent Team（个人·本地·全局 AI 研发工作台）与统一 Issue 来源升级的唯一分步执行入口。请严格按序号依次认领执行，并在每步完工后按实际落地情况做事实校准。

## 基本信息

| 项目              | 内容                                                                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 总纲 GitHub Issue | `#13`（`https://github.com/kafka0102/redwhisk/issues/13`）                                                                                                                                                                                                       |
| 主设计文档 1      | [Agent Team 可行性评估与初步方案](../../specs/2026-12-10-agent-team-feasibility-and-preliminary-proposal.md)                                                                                                                                                     |
| 主设计文档 2      | [统一 Issue 来源与进度同步设计](../../specs/2026-12-11-unified-issue-source-and-progress-sync-design.md)                                                                                                                                                         |
| 最终交互原型      | [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html)（仅入口壳；源码分布于同目录 `app.js` 壳与路由 / `views-board.js` 看板与执行 / `views-studio.js` 工作室 / `views-settings.js` 设置 / `data.js` / `actions.js` / `styles.css`） |
| 基线分支          | 以合入后的仓库 `base` 分支为准（每个任务均基于最新 `base` 分支开启并校准）                                                                                                                                                                                       |
| 状态              | 已完成全部 10 项任务（T01–T10 均已落地，待用户最终验收关闭总纲 `#13` / `#23`）                                                                                                                                                                                                           |

---

## 任务总览与状态表

| 编号 | 任务文档                                                                                                                   | GitHub Issue                                           | 状态   | 前置依赖                                               | 直接后续                                               | 核心交付                                                                                                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------ | ------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| T01  | [任务 01：All 看板远端可见性修复与 Issue 7 阶段模型](./task-01-global-all-issue-bugfix-and-7-stage-model.md)               | [#14](https://github.com/kafka0102/redwhisk/issues/14) | 已完成 | 无（总纲 `#13`）                                       | T02（`#15`）、T05（`#18`）、T09（`#22`）               | 修复 `All` 项目看不到新建远端 Issue 缺陷；扩展 Issue 7 阶段（4 必选 + 3 全局裁剪）及全局设置开关                                                    |
| T02  | [任务 02：松绑 Issue 1:1 Session 与 Worktree 引用计数](./task-02-loosen-issue-session-1to1-and-worktree-refcount.md)       | [#15](https://github.com/kafka0102/redwhisk/issues/15) | 已完成 | T01（`#14`）                                           | T03（`#16`）、T06（`#19`）、T07（`#20`）               | 解除单 Issue 单活 Session 限制，落盘 Worktree 引用计数与跨会话安全清理                                                                              |
| T03  | [任务 03：「工作室」导航、纯全局智能体与双轨技能](./task-03-studio-nav-global-agents-and-dual-track-skills.md)             | [#16](https://github.com/kafka0102/redwhisk/issues/16) | 已完成 | T02（`#15`）                                           | T04（`#17`）、T05（`#18`）、T06（`#19`）、T07（`#20`） | 左侧新增「工作室」与沉底「设置」浅色分层；纯全局智能体探测重构；Git/ZIP 托管与本机引用双轨技能及指针式物化                                          |
| T04  | [任务 04：纯全局「小队」「工作流」与「多关联标签」](./task-04-global-teams-workflows-and-multi-link-labels.md)             | [#17](https://github.com/kafka0102/redwhisk/issues/17) | 已完成 | T03（`#16`）                                           | T05（`#18`）、T07（`#20`）                             | 小队列表+双 Tab 详情+成员配置；工作流列表→编排画布（仅编排进行中，返工默认 1 轮）；标签多关联工作流与技能                                           |
| T05  | [任务 05：Issues 双模式看板、全宽 PR 详情流与智能启动](./task-05-issues-board-pr-flow-detail-and-smart-launch.md)          | [#18](https://github.com/kafka0102/redwhisk/issues/18) | 已完成 | T01（`#14`）、T04（`#17`）                             | T06（`#19`）、T07（`#20`）、T09（`#22`）               | 单项目/`All` 双模式看板列表与全宽 PR 列表→详情；纯「返回」`BackButton`；精简详情与 3 类头像+`add_issue_comment`；双模式启动弹窗与项目默认工作流设置 |
| T06  | [任务 06：「执行」工作区、对齐卡片、多 Tab 与统一输入框](./task-06-execution-workbench-tabs-rail-and-unified-composer.md)  | [#19](https://github.com/kafka0102/redwhisk/issues/19) | 已完成 | T02（`#15`）、T03（`#16`）、T05（`#18`）               | T07（`#20`）、T08（`#21`）                             | 「执行」角标与银白扫光提醒；3 行左对齐卡片；多 Tab 与右固定 38px 工具栏；全场景统一 Composer（+附件、切模型、信号柱等级）                           |
| T07  | [任务 07：Rust 确定性工作流引擎 MVP 与双向桥](./task-07-deterministic-workflow-engine-mvp-and-bridges.md)                  | [#20](https://github.com/kafka0102/redwhisk/issues/20) | 已完成 | T02（`#15`）、T03（`#16`）、T04（`#17`）、T06（`#19`） | T08（`#21`）、T09（`#22`）                             | 冻结快照 Run 状态机、4 类节点原语、持久暂停、`submit_gate_result` MCP、单次返工 `rejectTo`、单会话↔工作流双向桥                                     |
| T08  | [任务 08：小队协作流式交互、插话回执与完成重排](./task-08-team-collab-streaming-steer-and-auto-fold.md)                    | [#21](https://github.com/kafka0102/redwhisk/issues/21) | 已完成 | T06（`#19`）、T07（`#20`）                             | T10（`#23`）                                           | 多 Agent 评论式统一流、运行中 `↳ 插话 / ✓ 已读取` 嵌回步骤流、阶段完成原地折成 1 行分隔条+结论+`📄`开 Tab                                           |
| T09  | [任务 09：统一 `issue_links`、`TrackerPort` 与 Outbox 回写](./task-09-unified-issue-links-tracker-port-and-outbox-sync.md) | [#22](https://github.com/kafka0102/redwhisk/issues/22) | 已完成 | T01（`#14`）、T05（`#18`）、T07（`#20`）               | T10（`#23`）                                           | 泛化 `issue_links` 多关联与扩缩迁移；Outbox 异步原地进度卡；GitHub/GitLab 改评论与拉取远程评论时间轴；本地推送关联                                  |
| T10  | [任务 10：Multica 适配器、`@` 协作指令与 Retro 闭环](./task-10-multica-adapter-directives-and-retro-loop.md)               | [#23](https://github.com/kafka0102/redwhisk/issues/23) | 已完成 | T08（`#21`）、T09（`#22`）                             | 无（收官 `#13`）                                       | Multica PAT 钥匙串存储与四条防误触红线；子工作流/子 Issue/`@` 修订指令；RunEval 与 `retro` 聚合复盘；收官 `#13`                                     |

---

## 依赖拓扑图

```mermaid
flowchart LR
    T01["T01 All缺陷与7阶段模型"] --> T02["T02 松绑1:1与引用计数"]
    T01 --> T05["T05 看板/PR/详情与启动"]
    T01 --> T09["T09 统一Link与Outbox"]
    T02 --> T03["T03 工作室与全局智能体/技能"]
    T02 --> T06["T06 执行工作区与统一Composer"]
    T02 --> T07["T07 确定性工作流引擎MVP"]
    T03 --> T04["T04 小队/工作流/多关联标签"]
    T03 --> T06
    T03 --> T07
    T04 --> T05
    T04 --> T07
    T05 --> T06
    T05 --> T09
    T06 --> T07
    T06 --> T08["T08 小队流式/插话/重排"]
    T07 --> T08
    T07 --> T09
    T08 --> T10["T10 Multica/@指令/Retro"]
    T09 --> T10
```

推荐主干执行顺序：**`T01 → T02 → T03 → T04 → T05 → T06 → T07 → T08 → T09 → T10`**（逐条完成并做事实校准）。

---

## 全局硬约束

- SQLite（`src-tauri/migrations/`）为业务状态唯一事实源，前端仅经 Tauri command / event 读写，严禁引入 HTTP REST / GraphQL。
- 子进程与 CLI 执行严格遵守交互式 `PATH` 三条不变量，禁止把凭据或 PAT 写入命令参数、SQLite 明文或日志。
- 跨 Tauri 边界 DTO（Rust camelCase ↔ TypeScript）及 `docs/architecture-design/tauri-contract.md` 随实现同步更新。
- 全部用户可见文本写入 `src/shared/i18n/locales/{zh,en}.json`，严禁预埋未消费键或遗留孤立旧键。
- 全站返回按钮文案统一为「返回」，弹出表单下拉采用防遮挡定位，破坏性删除带二次确认。
- 每个任务交付前须通过 `bash scripts/check-frontend-gates.sh`（涉及前端）及 `bash scripts/check-rust-gates.sh`（涉及 Rust）。

---

## Agent 执行与动态校准协议

### 1. 开工检查（先校准再编码）

1. 基于仓库最新 **`base` 分支**检出任务工作区，阅读本 `README.md`、目标 `task-XX-*.md`、直接上游任务的「完成记录」与「计划校准」。
2. 核查 `base` 分支当前实际源码、表结构与契约是否与上游记录一致；**以 `base` 分支已合入的代码事实为准**。
3. 将目标任务文档及本表状态更新为 `进行中`。

### 2. 实现与原型对照

1. 只实现当前任务文档边界内的后端、前端、测试与 i18n，不提前透支下游任务。
2. UI 任务逐项打开 [Agent Team 工作台交互原型](../../specs/agent-team-workbench-prototype/index.html) 对照布局、密级、图标、空/错态与交互位置；未说明的新增细节不得偏离 `docs/architecture-design/design-guide.md`。

### 3. 完工回写与下游事实同步（关键要求）

1. 在当前任务文档末尾「完成记录」追加本次实际改动、提交号、门禁实测输出与原型对照结果（只追加、不覆盖历史）。
2. 若执行本任务过程中因实际代码限制或用户现场决策导致 Schema、Command、状态机或 UI 发生调整：
   - 在当前任务「计划校准」节写明「原计划 / 实际调整 / 原因 / 对下游影响」；
   - **立即同步更新所有受影响下游任务文档**的「上游承接」与「范围与设计要求」；
   - **同步更新对应下游 GitHub Issue**（`gh issue comment` 或 `gh issue edit`）说明契约变化，确保用户按 Issue 一个一个往下跑时永远拿到最新准确上下文。
3. 更新本 `README.md` 对应任务状态为 `已完成`，并将下一可执行任务标为 `可开始`。
