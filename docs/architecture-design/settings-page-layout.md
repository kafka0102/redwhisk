# Settings 页面布局规范

## 适用范围

本文约束统一设置页 `UnifiedSettingsActivity`（`src/features/settings/unified-settings-activity.tsx`）与菜单 `UnifiedSettingsMenu`（`src/features/settings/unified-settings-menu.tsx`）的外层布局。主工作台左侧 `SingleWindowActivityBar` 分割线下的唯一设置入口（`settings`）直接打开该页面，后续新增设置模块必须复用同一套两栏模板，不再拆分「Project Settings / Global Settings」双入口或为单个模块重新设计页面骨架。

## 布局结构

Settings 页面使用左右两栏：

- 左侧为分组菜单栏（`.settings-menu`），承载全局设置、项目选择与项目设置、其他入口。
- 中间为可拖动分割线（`.settings-splitter`）。
- 右侧为当前设置模块内容区（`.settings-content-pane` → `.settings-content`）。

左侧菜单栏默认宽度为 `DEFAULT_ACTIVITY_SIDEBAR_WIDTH = 230px`（`src/shared/layout/sidebar-width.ts`），拖拽范围为 `180px`–`420px`（键盘步进 `SIDEBAR_RESIZE_STEP = 16px`）。分割线必须从页面顶部连续延伸到底部，支持 `col-resize` 光标、拖动期间禁止文本选择、focus 样式与键盘/ARIA 可访问属性。

## 菜单分组与项目选择器

Settings 菜单项由图标和文字组成，按三个固定分组组织（组间由 `.settings-menu__divider` 分割）：

- **全局**：
  - `general`（通用设置）：`UnifiedSettingsGeneralPanel`（`src/features/settings/unified-settings-general-panel.tsx`），包含主题、语言、正文内容字号与通知提醒（不含「窗口模式」选择器及待重启横幅）。
  - `profile`（个人资料）：`UserProfilePanel`（`src/features/settings/user-profile-panel.tsx`）。
  - `board`（Issue 看板）：`SettingsIssueBoardPanel`（`src/features/settings/settings-issue-board-panel.tsx`），展示全局阶段顺序预览条及「待规划 / 已阻塞 / 已取消」裁剪开关与存量迁移确认。
  - `projects`（项目管理）：`SettingsProjectsPanel`（`src/features/settings/settings-projects-panel.tsx`）。
- **项目**：
  - 存在至少一个项目时，在分组标题下方渲染项目选择器（基于 `src/components/ui/select.tsx` 的 shadcn `Select`，`.settings-menu__project-picker`），切换所选项目后联动 `project-general`、`project-issues`。
  - `project-general`（项目常规）：`GeneralSettingsPanel`（`src/features/settings/settings-general-panel.tsx`）。
  - `project-issues`（Issue 与完成）：`IssuesSettingsPanel`（`src/features/settings/settings-issues-panel.tsx`）。
- **其他**：
  - `about`（关于：产品标识、版本与检查更新；`AboutPanel`，`src/features/settings/about-panel.tsx`，`.about-panel` 内容区居中展示，不强制套用常规表单 card 模板）。

> **与「工作室」的功能边界**：原分散在设置页的智能体（`agents`）、技能（`skills`）与标签（`labels`）已全部迁入左侧主导航第 6 位的一级视图「工作室」（`StudioActivity`，`src/features/studio/studio-activity.tsx`）。设置页仅保留应用级系统偏好与项目级配置，不再包含智能体、技能、标签入口或对应 `ScopeFilterBar`。

图标优先使用项目已依赖的 `lucide-react`。如后续改用外部图标资源，必须保存为本地资产，并确认 license 允许随应用分发。

浅色模式下 `.settings-menu`（以及同构的 `.studio-menu`）使用纯白底 `var(--color-surface)`，并在「全局 / 项目 / 其他」三组之间渲染 `.settings-menu__divider` 分割线。选中项（`.settings-menu__item[aria-pressed="true"]`）使用高对比选中样式：`var(--color-accent-muted)` 背景、`1px solid var(--color-border-strong)` 与 `var(--radius-card)` 圆角边框、加粗字重及左侧高亮指示条 `box-shadow: inset 2.5px 0 0 var(--color-accent)`，同时保留语义状态（`aria-pressed`）。选中态背景需要横向铺满菜单可点击区域，不能因为额外外边距出现左右留白；也不能只依赖颜色表达。

## 右侧内容模板

点击任一菜单项时，右侧区域（`SettingsContentFrame` 与通用设置容器）必须使用统一模板：

1. 顶部（`.settings-section__header`）显示当前选中的菜单名称（`<h3>`），列表类面板可在右侧附带 `headerAction`（如辅助操作按钮）。
2. 右侧标题仅显示文字，不重复展示图标；图标只保留在左侧菜单。
3. 标题下方直接渲染该菜单对应的 `.settings-section__body` 内容，不额外插入标题分割线。

右侧具体内容容器基线使用 `min(80%, 1100px)` 并在右侧区域内水平居中，保留 `min-width: 0`、响应式约束和溢出保护，避免窄屏时内容越界（`src/shared/styles/settings.css` 对偏好表单、项目常规表单与表格类模块按密度做了居中宽度适配）。新增模块不得自行定义破坏外层两栏与居中的宽度；表单 card 不得设置固定高度，应由内容自然撑开。

标题、表单、列表、状态信息和空态不得与左侧菜单、分割线或页面边界重叠。模块内部可以组织自己的表单和列表，但不得改变 Settings 页面的外层两栏和内容宽度约束。

## 非目标

本规范不新增业务字段，不调整 Agent Profile / Project / Issue 的数据模型和状态流，仍保持应用级偏好与项目级配置的产品边界。
