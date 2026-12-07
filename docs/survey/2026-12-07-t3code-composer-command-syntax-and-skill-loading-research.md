# T3 Code Agent 输入框命令语法与 Skill 加载机制调研及 RedWhisk 落地方案评估

- **调研日期**：2026-12-07
- **一手源码来源**：
  - T3 Code 源码仓：`/Users/yujianjia/workspace/open/coding/t3code`（`packages/shared`、`packages/contracts`、`packages/client-runtime`、`apps/web`、`apps/server`、`packages/provider-opencode`、`packages/provider-acp`）
  - RedWhisk 本仓：[`agent-composer.tsx`](../../src/features/agents/composer/agent-composer.tsx)、[`single-window-draft-view.tsx`](../../src/features/agents/single-window/single-window-draft-view.tsx)、[`index.rs`](../../src-tauri/src/agent_skill/index.rs)、[`scanner/mod.rs`](../../src-tauri/src/agent_skill/scanner/mod.rs) 与 [`agent-provider-protocol.md`](../architecture-design/agent-provider-protocol.md)
- **交互式原型路径**：`.scratch/agent-composer-command-skill-syntax/prototype.html`（本地离线原型文件，不入库）

---

## 结论摘要

1. **T3 Code 采用“四类内联触发 + 按 `cwd` 惰性探测”模型**：输入解析集中在 `detectComposerTrigger`，支持 `/`（命令）、`$`/`\p{Sc}`（Skill）、`@`（文件/线程/环境/模型）与 `#`（PR）；但因前端通过 `resolveProviderSkillsForCwd` 仅读取当前 `cwd` 对应的 `workspaceSnapshots`，而 Claude 启动置空、Codex 按 `cwds: [cwd]` 请求、Antigravity 忽略 `~/.agents/skills`，导致用户切换到具体项目前往往“看起来仅限项目或为空”。
2. **RedWhisk 已具备双层内存 Skill 预热基础设施**：[`AgentSkillIndex`](../../src-tauri/src/agent_skill/index.rs#L9-L145) 在应用启动时通过 [`trigger_global_skill_refresh`](../../src-tauri/src/lib.rs#L141) 预热全局 Skill，并在打开/创建项目时通过 [`trigger_project_skill_refresh`](../../src-tauri/src/features/project/commands.rs#L139-L144) 预热项目 Skill，且 [`merge_global_with_project`](../../src-tauri/src/agent_skill/index.rs#L167-L182) 已内建“同名同 Agent 项目覆盖全局”的去重语义；但尚未解析 `description`、Antigravity 根目录覆盖不全、未覆盖 linked worktree 增量、且前端受跨 feature import 禁令约束尚未接入 Composer。
3. **RedWhisk 确定“严格分离”产品口径**：`$` 仅触发当前 Agent 的全量 Skill（项目 + 全局，同名时项目优先），不支持通用货币前缀误触；`/` 仅触发当前 Agent（Provider）原生命令且仅在消息首字符位置（前导空白外无其它内容）触发，不混入 RedWhisk 客户端命令，也不在 `/` 菜单混入 Skill。
4. **编辑器选型推荐方案 A（沿用原生 `<Textarea>` + 纯文本光标解析）**：复用 RedWhisk 现有 [`AgentComposer`](../../src/features/agents/composer/agent-composer.tsx#L242-L264) 与 [`SingleWindowDraftView`](../../src/features/agents/single-window/single-window-draft-view.tsx#L230-L240) 的受控 `<Textarea>`、纯内存草稿缓存与 WebKit IME 守卫，零富文本依赖即可 2–3 周分三阶段上线，避免引入 Tiptap/Lexical 的光标折叠、序列化与跨平台输入法维护成本。
5. **跨 Provider 投递必须在 Rust `agent/` 层统一归一化**：复用 T3 Code 经实战验证的投递语义——Codex 保持 `$skill` 文本由 app-server 原生解析；Claude 将最后一次 `$skill` 转为末尾独立的 `/skill ...` `text` content block（仅走 `--input-format stream-json`）；OpenCode / Grok / Antigravity / DeepSeek 按各协议文本或 ACP 原生命令透传，前端不感知 Provider 私有格式。

---

## 一、T3 Code Agent 输入框命令与触发语法深度调研

### 1.1 触发语法全景表

T3 Code 在共享模块 `packages/shared/src/composerTrigger.ts`（L3–L154）与前端镜像 `apps/web/src/composer-logic.ts`（L28–L297）中定义了四类触发器 `ComposerTriggerKind`：

| 触发前缀 | `ComposerTriggerKind` | 适用内容 | 触发位置约束 | 选中后插入文本 | 源码依据 |
| --- | --- | --- | --- | --- | --- |
| `/` | `"slash-command"` | 内置命令（`/model`、`/side`、`/btw`、`/clear`）、Provider 原生命令（`/compact` 等）及可选 `/skill:<name>` | 任意空白分词开头；其中 `/side`、`/btw`、`/clear` 与 Provider 命令受 `slashCommandItemsForPromptPosition` 限制仅 `rangeStart === 0` 可见 | `/model` 与 `/clear` 直接执行并清空；`/side`、`/btw` 与 Provider 命令插入 `/<name> ` | `composerTrigger.ts` L123–L131；`useComposerMenuItems.ts` L268–L343；`ChatComposer.tsx` L2177–L2237 |
| `$`（含所有 Unicode 货币符号 `\p{Sc}`） | `"skill"` | 当前选中 Provider 在当前 `cwd` 下的可用 Skill（`enabled && userInvocable !== false`） | 任意空白分词开头（`tokenStart` 到 `cursor`） | 插入 `$<skill.name> `（始终规范化为 `$`，与输入 `€` 等货币符号无关） | `composerTrigger.ts` L134–L143；`composer-logic.ts` L277–L286；`ChatComposer.tsx` L2238–L2252 |
| `@` | `"path"` | 工作区文件/目录、历史 Thread、Linked Machine（环境）、Model（`@instance:model`） | 任意空白分词开头 | 文件插入 `[basename](path) `；其余插入对应内联上下文引用 token | `composerTrigger.ts` L48–L52, L144–L153；`useComposerMenuItems.ts` L215–L265；`ChatComposer.tsx` L2161–L2176, L2280–L2337 |
| `#` | `"pull-request"` | 当前项目仓库关联或远端搜索到的 Pull Request | 词首或左括号 `\p{Ps}` 后（如 `(#123`），且不以 `@` 或 `\p{Sc}` 开头 | 插入 PR 引用上下文 token 并挂载 review comment 元数据 | `composerTrigger.ts` L96–L107；`useComposerMenuItems.ts` L358–L426；`ChatComposer.tsx` L2253–L2278 |

> **关键细节**：虽然前端允许输入任何 `\p{Sc}` 货币符号（如 `€`、`£`、`¥`、`$`）触发 `"skill"`，且 `inlineSkills.ts`（L11–L12）与 `composerInlineTokens.ts`（L32–L36）的 `SKILL_TOKEN_REGEX` / `SKILL_MENTION_PATTERN` 也匹配 `(^|\s)\p{Sc}...`，但选中菜单项后 `ChatComposer.tsx` L2239 统一写回 `$${item.skill.name} `，且在发送至 Codex 时 `CodexAdapterV2.ts` L573–L575 的 `codexSkillMentionText` 会把任意 `\p{Sc}` 替换为 `$`（`"$1$$$2"`）。

### 1.2 防误触、位置约束、IME 守卫与占位符机制

T3 Code 在触发识别与提交热键之间构建了四道防误触屏障：

1. **路径词排除 `isPathWord`（`packages/shared/src/composerTrigger.ts` L73–L85, L124）**：
   - 当 token 以 `/` 开头时，从 `wordStart + 1` 向右扫描至下一个空白字符，只要词内出现第二个 `/` 或 `\`（正则 `/[/\\]/`），即判定为文件系统路径（如 `/src/app.ts`、`/Users/foo`），返回 `null` 不弹出命令菜单。即使光标停在 `/src` 末尾而右侧紧邻 `/app.ts` 也会被拦截。
   - 提交侧还有 `isSlashCommand`（`composerTrigger.ts` L169–L174）：要求无附件且 `message.text.trim()` 匹配 `/^\/[\w:-]+(?:\s|$)/u`，避免把路径消息误判为斜杠命令。
2. **货币金额排除 `isCurrencyAmountQuery`（`packages/shared/src/composerTrigger.ts` L88–L94, L136）**：
   - 正则 `/^\.?[0-9][0-9,._]*(?:[kKmMbBtT]|[eE][0-9]+)?[.,;:!?)]*$/` 拦截 `$5`、`$50`、`€9.99`、`$10k.`、`($5)` 等金额写法；与 `inlineSkills.ts` L12 负向前瞻 `(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])` 保持一致。
3. **消息首位置约束 `slashCommandItemsForPromptPosition`（`apps/web/src/components/chat/composerSlashCommandSearch.ts` L16–L31）**：
   - 传入 `isAtPromptStart = composerTrigger.rangeStart === 0`（`useComposerMenuItems.ts` L341）。
   - 当光标不在消息开头（`rangeStart > 0`）时，过滤掉所有 `type === "provider-slash-command"` 以及客户端会话控制命令 `side`、`btw`、`clear`，仅保留可在句中触发的 `/model`（弹窗类）与 `/skill:...`。
   - `/compact` 还有额外整句洁净门控（`ChatComposer.tsx` L1274–L1283）：要求前后文本均为空且无任何附件、终端上下文或标注引用。
4. **IME 合成守卫与占位符**：
   - 快捷键与发送仲裁 `composerSubmissionIntentForKey`（`apps/web/src/composer-logic.ts` L80）显式拦截 `event.isComposing || event.keyCode === 229 || event.repeat`；全局其它输入组件与终端均同步检查 `isComposing || keyCode === 229`（例如 `ChatComposer.tsx` L2697, L3928）。
   - 占位符常量 `DEFAULT_COMPOSER_PLACEHOLDER` 定义于 `apps/web/src/composerPlaceholder.ts` L3：`"Ask anything. @ files, $ skills, / commands"`，在 `ChatComposer.tsx` L4264 作为无待审批/无提问/无建议时的默认占位提示。

### 1.3 菜单检索排序、来源角标与 UI 交互

1. **Skill 检索与加权排序（`apps/web/src/providerSkillSearch.ts` L13–L108）**：
   - 先执行 `dedupeProviderSkillsByName(skills.filter(isProviderSkillUserInvocable))`（`packages/client-runtime/src/providerSkills.ts` L22–L44），按 `name.trim().toLowerCase()` 去重并保留先出现项，过滤 `enabled === false` 或 `userInvocable === false` 的仅模型自动调用技能。
   - 空查询直接返回全部启用 Skill；有查询时 `scoreProviderSkill`（L13–L70）按 5 个字段打分取最小值（数值越小越靠前）：
     - `name`（0=精确 / 2=前缀 / 4=边界词 `-` `_` `/` / 6=包含 / 100=模糊）
     - `displayName`（1 / 3 / 5 / 7 / 110）
     - `shortDescription`（20 / 22 / 24 / 26）
     - `description`（30 / 32 / 34 / 36）
     - `scope`（40 / 42 / 44）
2. **Slash 命令检索排序（`apps/web/src/components/chat/composerSlashCommandSearch.ts` L33–L119）**：
   - 按 `item.type` 决定同分 `tieBreaker` 前缀优先级：`0`（内置 slash）< `1`（Provider 原生命令）< `2`（Skill）。
3. **悬浮菜单 UI（`apps/web/src/components/chat/ComposerCommandMenu.tsx` L118–L465）**：
   - **单行结构**：左侧图标 / 主标题（`max-w-[45%] truncate`）+ 中间单行截断描述（`flex-1 truncate`）+ 右侧 `SkillSourceBadge`（L455–L465）。
   - **来源角标**：`resolveProviderSkillSourceKind`（`providerSkills.ts` L63–L91）将路径/scope 映射为 6 类 Badge：`app`（App Skill）、`repo`（Repo Skill）、`project`（Project Skill）、`personal`（Personal Skill）、`system`（System Skill）、`other`（Provider Skill）。
   - **动态截断 Tooltip**：L304–L309 在 `useLayoutEffect` 中测量 `description.scrollWidth > description.clientWidth`，仅当高亮项描述确实溢出截断且未被失焦/滚动/弹窗关闭时展示完整 `TooltipPopup`（L379–L392）。
   - **键盘高亮锁定**：当菜单打开或查询变更时自动高亮首项；滚动/模态打开会关闭 Tooltip，防止浮层漂移。

### 1.4 深度剖析：为何 T3 Code 的 `$` 给人“仅限项目”的观感？

尽管 T3 Code 的后端 Skill 扫描器实际也支持用户级目录（如 `~/.claude/skills`、`~/.gemini/config/skills`），但在交互链路中容易让使用者产生“`$skill` 仅限项目/未选项目或冷启动时出不来”的印象，源码根因集中在以下五处设计：

| 层级 / Provider | 真实代码行为 | 精确源码依据 |
| --- | --- | --- |
| **前端消费入口** | `ChatComposer` 通过 `resolveProviderSkillsForCwd(selectedProviderStatus, gitCwd)` 取列表：若存在匹配 `cwd` 的 `workspaceSnapshot`，直接用快照中的 `skills`（覆盖而非合并）；若无 `gitCwd` 则回退到 `provider.skills`。同时 `useProviderWorkspaceSnapshotRefresh`（`apps/web/src/components/chat/useProviderWorkspaceSnapshotRefresh.ts` L26–L40，内部调用 `providerSkills.ts` L299–L392 的 `createProviderWorkspaceSnapshotRefreshAtomFamily`）在挂载及输入时围绕 `(environmentId, instanceId, cwd)` 发起按需刷新，TTL 为 `5 * 60_000` ms。 | `ChatComposer.tsx` L1104–L1115；`useProviderWorkspaceSnapshotRefresh.ts` L26–L40；`providerSkills.ts` L93–L141, L299–L392；`contracts/src/server.ts` L152 |
| **Claude** | 启动期 `checkClaudeProviderStatus` **刻意把 `skills` 置为空数组 `[]`**，并明确注释“按项目在 composer 请求时才扫描”；只有当用户进入某个具体 `cwd` 并触发 `probeClaudeWorkspaceSnapshot` 时，才调用 `discoverClaudeSkills(claudeSettings, cwd, environment)` 合并托管目录、`~/.claude/skills`（`scope: "user"`）与 `<cwd>/.claude/skills`（`scope: "project"`）及插件/同步技能。 | `ClaudeProvider.ts` L801–L802, L632–L663；`ClaudeSkills.ts` L893–L954 |
| **Codex** | 启动期 `checkCodexProviderStatus` 以 `cwd: process.cwd()` 调 `skills/list { cwds: [input.cwd] }`；而随后在选定项目 `cwd` 时，无论 `CodexDriver`（`makeCodexSkillsProbe`）还是 `CodexManagedProvider`（`probeCodexSkillsForCwd`），都再次向 `codex app-server` 发 `skills/list { cwds: [cwd], forceReload: true }`，返回结果直接替换 `snapshotForCwd` 的 `skills`。若当前 `cwd` 未探测或 `app-server` 超时（或未登录），列表即为空或卡在 `"Searching workspace skills..."`。 | `CodexProvider.ts` L774, L881–L894, L950–L967；`CodexDriver.ts` L348–L364；`CodexManagedProvider.ts` L306–L325 |
| **Antigravity** | `AntigravityDriver.snapshotForCwd` 按 `cwd` 调用 `discoverAntigravitySkills`；且源码注释明确写明**显式忽略 `~/.agents/skills`，只把 `.agents/skills` 与 `.agent/skills` 当作项目级目录**（`~/.gemini/config/skills` 与 `~/.gemini/antigravity-cli/skills` 为 user 级），因此跨工具共享放在 `~/.agents/skills` 的全局 Skill 在 Antigravity 下完全不可见。 | `AntigravityDriver.ts` L927–L943；`AntigravitySkills.ts` L26–L35, L272–L278 |
| **OpenCode** | 仅在 OpenCode v1 启动期调用 `loadOpenCodeInventory`；在 v2 中 `checkOpenCode2` 启动状态不返回 `skills`，而是由 `OpenCodeDriver.snapshotForCwd` 并发调用 `listOpenCode2Workspace(cwd)`（最终依赖 OpenCode Server 对该 `directory` 完成扫描）才填充 `workspaceSnapshot.skills`。 | `packages/provider-opencode/src/server/status.ts` L943–L995, L1167；`packages/provider-opencode/src/server/driver.ts` L886–L913 |

**小结**：T3 Code 把全局与项目 Skill 全部耦合进“按 `cwd` 按需探测的 `workspaceSnapshot`”生命周期里——**未关联 `cwd`、切换新 worktree、或刚打开输入栏等待 `snapshotForCwd` 探测期间**，Claude 初始 `[]`、OpenCode v2 初始缺失、Codex 需等 `app-server` 握手 `skills/list`，再加上 Antigravity 忽略 `~/.agents/skills`，共同造成了“没有全局 Skill 预热、必须进项目现扫”的体验落差。

### 1.5 跨 Provider 投递适配

T3 Code 在服务端 Adapter 层按 Provider 协议差异做消息改写，前端始终只插入与展示 `$skill` / `/cmd`：

1. **Codex（`apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts` L573–L575, L4309–L4324）**：
   - `codexSkillMentionText(text)` 将文本中所有 `SKILL_MENTION_PATTERN` 匹配的 `\p{Sc}<name>` 归一化为 `$<name>`，以普通 `{ type: "text", text }` 块发给 `turn/start`，由 Codex CLI 原生解析 `$skill` 引用。
2. **Claude（`apps/server/src/provider/Drivers/ClaudeSkillDispatch.ts` L22–L60；`ClaudeAdapterV2.ts` L3411–L3445, L3681–L3708）**：
   - 因 Claude Code CLI **仅当 `/name` 位于最后一个 `text` block 的起始位置时才原生展开该 Skill**（且一轮只展开一个）。
   - `planClaudeSkillDispatch` 提取全部已知 `$skill`：最后一个匹配前的内容（若非空）保留为 `leadingText`（其中的 `$skill` 转写为 `/skill`；若 `userInvocationOnly === true` 则追加文件路径提示 `[The user invoked this skill. Follow the instructions at: <path>]`）；最后一个匹配及其后缀参数拆成独立的 `commandText`（`/<last.name>...`），在 `makeClaudeUserMessage` / 附件消息构建时放在 `content` 数组末尾（图片 block 之后），使 Claude 原生触发 Skill 展开。
3. **OpenCode v2（`packages/provider-opencode/src/server/v2/adapter.ts` L835–L837, L4964–L4976, L5102–L5116, L5446–L5499）**：
   - `skillMentions(text)` 从正文中提取 `$skill`，向 `client.skill.list({ location })` 校验存在性后，在 `client.session.prompt` 载荷中附加结构化字段 `skills: skills.map((id) => ({ id: Skill.ID.make(id) }))`；而首行 `/command` 则匹配 `client.command.list({ location })` 后走 `client.session.command`。
4. **ACP 通用协议（`packages/provider-acp/src/server/runtimeModel.ts` L1531, L1641–L1648；`adapter.ts` L8855–L8867）**：
   - ACP Agent 在会话建立或 `session/load` 后通过 `session/update` 推送 `sessionUpdate: "available_commands_update"`，携带 `availableCommands`。`adapter.ts` 更新 `advertisedCommandNames` 并通知各 Flavor（如 `AntigravityDriver.ts` L843–L845 调用 `AntigravityProvider.onAvailableCommands`），从而动态刷新 `/` 原生命令列表；发送 `/cmd` 时直接作为 `session/prompt` 文本透传给 ACP 进程执行。

---

## 二、RedWhisk 现状资产与差距分析

### 2.1 两处输入框现状与交互能力对比

RedWhisk 在单窗口与会话视图中存在两处 Agent 文本输入入口，目前均采用原生受控 `<Textarea>`，尚未集成任何触发菜单：

| 维度 | 已有会话输入框 `AgentComposer` | 新建草稿输入框 `SingleWindowDraftView` |
| --- | --- | --- |
| **组件与 Hook** | [`agent-composer.tsx`](../../src/features/agents/composer/agent-composer.tsx#L47-L333) + [`use-agent-composer.ts`](../../src/features/agents/composer/use-agent-composer.ts#L162-L300) | [`single-window-draft-view.tsx`](../../src/features/agents/single-window/single-window-draft-view.tsx#L56-L288) + [`use-single-window-draft.ts`](../../src/features/agents/single-window/use-single-window-draft.ts#L92-L310) |
| **编辑器形态** | 原生 `<Textarea rows={3}>`（最大高度 `160px`） | 原生 `<Textarea rows={3}>`（最大高度 `160px`） |
| **当前占位符键** | `agentsFeature.messagePlaceholder` | `agentsFeature.draftMessagePlaceholder` |
| **当前中文文案** | `"输入消息，点击发送按钮发送"`（[`zh.json`](../../src/shared/i18n/locales/zh.json#L854)） | `"输入指令…"`（[`zh.json`](../../src/shared/i18n/locales/zh.json#L1185)） |
| **当前英文文案** | `"Type a message. Click send button to send"`（[`en.json`](../../src/shared/i18n/locales/en.json#L854)） | `"Enter an instruction…"`（[`en.json`](../../src/shared/i18n/locales/en.json#L1185)） |
| **IME 守卫** | [`isImeKeyboardEvent`](../../src/features/agents/composer/agent-composer.tsx#L34-L45) 检查 `isComposing === true \|\| keyCode === 229 \|\| key === "Process" \|\| key === "Unidentified"` | [`isImeKeyboardEvent`](../../src/features/agents/single-window/single-window-draft-view.tsx#L38-L49)（同款实现） |
| **草稿持久化** | `composerDraftCache`（[`use-agent-composer.ts`](../../src/features/agents/composer/use-agent-composer.ts#L140-L151)，按 `sessionId` 隔离的纯内存 `Map`） | `draftText`（纯前端内存态，未发送首条消息前不落库、不入列） |
| **提交与排队/插入** | 支持 Turn 运行中 `steerOrStartRunningTurn` 或 `queuedFollowUpCache` 排队追问 | 首次发送时调用 `startStandaloneAgentSession` + `sendAgentMessage`（JSON）或注入首条 prompt（TUI） |
| **`$` / `/` 菜单** | 无 | 无 |

### 2.2 既有双层 Skill 索引优势与 4 项缺口

RedWhisk 的 [`AgentSkillIndex`](../../src-tauri/src/agent_skill/index.rs#L9-L145) 与 [`scanner/mod.rs`](../../src-tauri/src/agent_skill/scanner/mod.rs#L1-L387) 原本主要服务于 Settings 页面的 Skill 管理与对账，但其架构天然契合「Session 启动即可使用全量 Skill」的诉求：

- **既有核心优势**：
  1. **启动即预热全局**：[`lib.rs`](../../src-tauri/src/lib.rs#L141) 在 Tauri `setup` 阶段立即异步触发 [`trigger_global_skill_refresh`](../../src-tauri/src/features/settings/agent_skill_commands.rs#L194-L224)，扫描 `~/.agents/skills`、`~/.codex/skills`、`~/.codex/superpowers/skills`、`/etc/codex/skills`、`~/.claude/skills`、`~/.config/opencode/skills`、`~/.grok/skills`、`~/.gemini/antigravity/skills`、`~/.gemini/config/skills`。
  2. **打开/创建项目即预热项目**：[`create_project`](../../src-tauri/src/features/project/commands.rs#L23-L28) 与 [`open_project`](../../src-tauri/src/features/project/commands.rs#L139-L144) 均异步触发 [`trigger_project_skill_refresh`](../../src-tauri/src/features/settings/agent_skill_commands.rs#L226-L250)，随后推送 `agent-skills-updated` 事件（`AGENT_SKILLS_UPDATED_EVENT`）。
  3. **现成双层合并与去重**：[`AgentSkillIndex::list`](../../src-tauri/src/agent_skill/index.rs#L33-L58) 通过 [`merge_global_with_project`](../../src-tauri/src/agent_skill/index.rs#L167-L182) 按 `(name, agent_type)` 合并全局与项目快照——同名同 `agent_type` 时自动丢弃全局项、优先保留项目路径版本，不同 `agent_type` 互不干扰；且支持按 `agent_type` 与 `project_id` 即时内存过滤（无需等待子进程握手）。

- **必须补齐的 4 项缺口**：
  1. **缺少 `description` 解析与字段**：[`AgentSkillRecord`](../../src-tauri/src/types/agent_skill.rs#L27-L36) 仅有 `name`、`path`、`agent_type`、`scope`、`project_id`、`source_root`，没有 `description`；[`scanner/mod.rs`](../../src-tauri/src/agent_skill/scanner/mod.rs#L342-L363) 只实现了 `frontmatter_name`，未解析 YAML frontmatter 中的 `description`（及 Claude 常用 `disable-model-invocation` / `user-invocable` 标记），导致悬浮菜单无法展示描述预览或进行描述模糊检索。
  2. **Antigravity 根目录覆盖不全**：
     - 项目级扫描函数 [`project_skill_root_agent_types`](../../src-tauri/src/agent_skill/scanner/mod.rs#L319-L333) 仅识别 `.agents/skills`、`.claude/skills`、`.codex/skills`、`.opencode/skills`、`.grok/skills`，**遗漏了 `.gemini/skills` 与 `.agent/skills`**（对比 T3 Code `AntigravitySkills.ts` L274, L277）。
     - 全局级 [`global_skill_roots`](../../src-tauri/src/agent_skill/scanner/mod.rs#L294-L317) 收录了 `~/.gemini/antigravity/skills` 与 `~/.gemini/config/skills`，但**遗漏了 `~/.gemini/antigravity-cli/skills`**（而 RedWhisk 的 [`antigravity_config.rs`](../../src-tauri/src/agent/antigravity_config.rs#L13-L14) 正是以 `~/.gemini/antigravity-cli` 作为 CLI 配置目录）；此外 `AGENTS_SHARED_OWNERS`（[`scanner/mod.rs`](../../src-tauri/src/agent_skill/scanner/mod.rs#L281-L286)）把 `~/.agents/skills` 归属给了 Antigravity，若需与 `agy` 原生语义严格一致，需决定是否在 Antigravity 下排除全局 `~/.agents/skills` 或显式标注兼容范围。
  3. **Linked worktree 增量扫描缺失**：
     - [`IGNORED_DIRS`](../../src-tauri/src/agent_skill/scanner/mod.rs#L8-L15) 显式跳过 `.worktrees`，且 `open_project` 仅以主仓 `repo_path` 刷新 [`AgentSkillIndex::project_skills`](../../src-tauri/src/agent_skill/index.rs#L17)（仅以 `project_id: i64` 为键）。
     - 当独立会话或 Issue 会话运行在 `session-{number}-{repo_slug}` / `issue-{number}...` 等托管 worktree 时，若该分支新增或修改了项目 Skill，现有索引无法感知 worktree 差异；同时“切回主目录 / 不同 worktree”的会话也无法按实际 `workspacePath` 隔离。
  4. **前端未接入 Composer 且受跨 feature import 禁令约束**：
     - [`list_agent_skills`](../../src-tauri/src/features/settings/agent_skill_commands.rs#L22-L27) 目前仅在 [`settings-commands.ts`](../../src/features/settings/settings-commands.ts#L281-L287) 中封装。
     - 根据 [`AGENTS.md`](../../AGENTS.md#L76) §5 与 [`frontend-feature-boundary-allowlist.txt`](../../scripts/frontend-feature-boundary-allowlist.txt#L1-L4) 的跨 feature 棘轮门禁，`src/features/agents/**` **禁止新增**向 `src/features/settings/**` 的 import（否则 `pnpm lint` 直接失败）。必须将 `list_agent_skills` / `refresh_agent_skills` 的 wrapper、DTO 类型与 `agent-skills-updated` 事件订阅下沉至 `src/shared/`。

### 2.3 RedWhisk 六大 Provider `/` 原生命令现状矩阵

核查 RedWhisk `src-tauri/src/agent/` 下全部六个 Provider 的结构化（JSON）实现与协议文档 [`agent-provider-protocol.md`](../architecture-design/agent-provider-protocol.md#L75-L135)，当前对 `/` 原生命令的支持情况如下：

| Provider | 结构化进程协议 | 原生命令发现通道 | RedWhisk 当前代码处理状态 | 首轮发送前可得性 |
| --- | --- | --- | --- | --- |
| **Codex** | `codex app-server`（NDJSON JSON-RPC） | 协议无独立 `slashCommands` 推送通知；CLI 内置斜杠命令静态已知（如 `/compact`）或由 TUI 维护 | [`codex_app_server/notification.rs`](../../src-tauri/src/agent/codex_app_server/notification.rs#L96-L148) 未定义命令通知；[`session.rs`](../../src-tauri/src/agent/codex_app_server/session.rs#L278-L311) 直接把 `text` 封装为 `TurnInput` 发往 `turn/start` | **启动前可得**（静态目录；或由后端 `list_agent_slash_commands` 结合 CLI 版本裁剪提供，仅暴露 app-server 安全命令） |
| **Claude** | `claude -p --output-format stream-json`（单轮子进程 + `--resume`） | `system/init` 事件（SDK initialization result 的 `commands` 字段） | [`claude_streaming/message.rs`](../../src-tauri/src/agent/claude_streaming/message.rs#L188-L206) 解析 `system/init` 时仅提取 `session_id`、`model`、`cwd`、`tools`，**丢弃了 `slash_commands` 字段**；且进程在首次 `send_message` 时才 spawn（[`session.rs`](../../src-tauri/src/agent/claude_streaming/session.rs#L197-L227)） | **首轮前不可直接从现有会话获取**（需在打开项目/切换 Claude 时按静默探测或内置基准命令表预热，并在首轮 `system/init` 到来后合并动态插件/自定义命令） |
| **Antigravity** | `agy acp`（ACP JSON-RPC 2.0 长驻进程） | ACP `session/update` → `available_commands_update` | [`antigravity_streaming/event_mapper.rs`](../../src-tauri/src/agent/antigravity_streaming/event_mapper.rs#L130-L146) **未匹配 `available_commands_update`**，直接落入 `_ => Vec::new()` 忽略；文本在 [`session.rs`](../../src-tauri/src/agent/antigravity_streaming/session.rs#L183-L203) 原样写入 `session/prompt` | **会话启动即刻可得**（`agy acp` 在 `start()` 握手 `session/new` / `session/load` 后立即长驻推送 `available_commands_update`；Draft 阶段未起进程前为空或需缓存/按需探测） |
| **Grok** | `grok agent stdio`（ACP JSON-RPC 2.0 长驻进程） | ACP `session/update` → `available_commands_update` | [`grok_streaming/event_mapper.rs`](../../src-tauri/src/agent/grok_streaming/event_mapper.rs#L346-L347) 显式注释 `// available_commands_update / 其它：无对应位，幂等忽略`；文本在 [`session.rs`](../../src-tauri/src/agent/grok_streaming/session.rs#L158-L183) 原样透传 `session/prompt` | **会话启动即刻可得**（`grok agent stdio` 同样为长驻 ACP，握手后推送 `available_commands_update`） |
| **OpenCode** | `opencode run --format json`（单轮子进程 + `-s` 续接） | 无常驻 RPC；命令来自本地配置（`.opencode/commands` / `~/.config/opencode/commands`）及内置命令 | [`opencode_streaming/argv.rs`](../../src-tauri/src/agent/opencode_streaming/argv.rs#L6-L33) **显式禁止 `--command` 参数**；[`event_mapper.rs`](../../src-tauri/src/agent/opencode_streaming/event_mapper.rs#L22-L96) 仅消费 `step_start`/`step_finish`/`text`/`reasoning`/`tool_use`/`error` | **启动前可得静态/本地扫描命令，或首期标记受限**（若继续走 `run --format json` 且禁用 `--command`，原生 CLI 交互命令如 `/compact` 无法直接以 `--command` 触发，需评估是否仅暴露本地扫描到的自定义命令或留空） |
| **DeepSeek Harness** | `dsh --profile acp`（ACP JSON-RPC 2.0 长驻进程） | 若支持 ACP 扩展可推送 `available_commands_update` | [`deepseek_streaming/event_mapper.rs`](../../src-tauri/src/agent/deepseek_streaming/event_mapper.rs#L79-L90) 仅处理 `agent_message_chunk`/`agent_thought_chunk`/`tool_call`/`tool_call_update`，忽略其余 `sessionUpdate` | **按长驻 ACP 实时流接收**（若无服务端推送则自然为空列表 `[]`，菜单呈现“当前 Agent 无可用命令”空态） |

---

## 三、RedWhisk 实现方案设计与评估

### 3.1 触发语法与严格分离规则

遵循核心产品口径，RedWhisk 采用比 T3 Code 更清晰、零歧义的**严格分离规则**：

1. **`$` 触发器（仅 Skill）**：
   - **触发条件**：光标所在当前空白分隔词（`tokenStart` 到 `cursor`）以 ASCII `$` 开头（首期**不建议**把 `¥`、`€` 等全部 `\p{Sc}` 当作 Skill 触发符：中文环境下用户高频输入 `¥199` / `￥500` 等价格文本，`¥` 不触发可从源头杜绝中文价目误触；同时与 RedWhisk 纯 ASCII `$skill-name` 命名惯例一致）。
   - **前导边界**：`$` 前方必须处于文本起点或空白字符之后（不允许 `foo$bar` 或文件路径 `posts.$id.tsx` 误触）。
   - **防误触**：沿用 `isCurrencyAmountQuery` 正则排除 `$5`、`$50`、`$9.99`、`$10k.`、`($5)` 等数字金额；若 token 中包含 `/` 或 `\`（如 `$HOME/bin`）亦判定为环境变量路径，不弹出菜单。
   - **菜单范围**：仅显示**当前 Agent（`agentType`）** 在当前项目下可用的 **去重后「项目 + 全局」Skill**；不混入任何 `/` 命令。
   - **选中写回**：将 `rangeStart..rangeEnd`（及可选吞并尾随单空格）替换为 `$<skill.name> `。
2. **`/` 触发器（仅当前 Agent 原生命令）**：
   - **触发条件**：**仅在消息首字符位置触发**，即 `tokenStart` 之前只允许存在零个或若干空白字符（`text.slice(0, tokenStart).trim() === ""` 且仅首行首词），彻底规避正文句中路径或 URL（如 `"请检查 /src/app.ts"`）误触。
   - **防误触**：同时保留 `isPathWord` 检查——即使用户在消息开头输入 `/Users/name/project` 或 `/src/index.ts`，只要词内出现第二个 `/` 或 `\` 即立即关闭菜单；若输入中已经包含空格后进入参数阶段，菜单收起并允许继续输入命令参数。
   - **菜单范围**：仅显示**当前 Agent 原生命令列表**；**绝不混入** RedWhisk 客户端命令（如 `/model`、`/clear`、`/side`），也**绝不混入** Skill（不存在 `/skill:xxx` 重复入口）。
   - **空态区分**：当当前 Agent 暂无原生命令时（例如 Grok/DeepSeek 尚未握手或 DeepSeek 未下发命令、OpenCode 暂不支持命令），输入 `/` 应给出明确区分的空态文案（“当前 Agent 无可用原生命令”），而非误导用户的“无匹配项”。
3. **IME 与快捷键仲裁**：
   - 在 `onCompositionStart` / `onCompositionEnd` 跟踪 `isComposingRef`，并在 `onKeyDown` 中复用既有 `isImeKeyboardEvent`（`isComposing === true || keyCode === 229 || key === "Process" || key === "Unidentified"`）。
   - 合成态期间**暂停更新触发器/不抢占上下键与 `Enter`/`Tab` 选词**；非合成态下且菜单打开时，`↑`/`↓` 切换高亮、`Enter`/`Tab` 确认插入选中项（阻止表单提交）、`Esc` 关闭菜单并把当次光标标记为已驳回，直至文本或光标离开该触发词。

### 3.2 占位符优化建议表

保持现有 i18n 键名不变（仅更新对应文案），遵循 [`AGENTS.md`](../../AGENTS.md#L107-L111) §9 与 [`messages-interface.test.ts`](../../src/shared/i18n/messages-interface.test.ts#L8-L15) 规则：**`I18nMessages` / `AgentsFeatureMessages` 为存量冻结接口**，不可扩展 TS 接口成员；新增的菜单空态、来源角标等新键必须仅写入 [`src/shared/i18n/locales/zh.json`](../../src/shared/i18n/locales/zh.json) 与 [`src/shared/i18n/locales/en.json`](../../src/shared/i18n/locales/en.json) 并通过 `t("agentsFeature.<newKey>")` 读取。

| 场景组件 | I18n 键 | 现行文案 | 优化建议文案（中文） | 优化建议文案（English） |
| --- | --- | --- | --- | --- |
| 已有会话输入框 [`AgentComposer`](../../src/features/agents/composer/agent-composer.tsx#L245) | `agentsFeature.messagePlaceholder` | 中：`"输入消息，点击发送按钮发送"`<br>英：`"Type a message. Click send button to send"` | `"输入消息，$ 选择 Skill，/ 执行命令，Enter 发送"` | `"Type a message… $ for skills, / for commands"` |
| 单窗口草稿框 [`SingleWindowDraftView`](../../src/features/agents/single-window/single-window-draft-view.tsx#L233) | `agentsFeature.draftMessagePlaceholder` | 中：`"输入指令…"`<br>英：`"Enter an instruction…"` | `"输入指令开始新会话，$ 选择 Skill，/ 执行命令"` | `"Enter an instruction… $ for skills, / for commands"` |

> **兼容提示**：若在只读态（`isReadOnly === true`）或 TUI 模式下复用 `AgentComposer`（注：TUI 模式主区渲染 `AgentTuiSessionView` 而非 `AgentComposer`），只需在 `isReadOnly` 时维持现有 `readOnlyReason` 提示且禁止触发菜单即可。同时如 `SingleWindowDraftView` 处于首次发信前、还没有运行中的 ACP 长驻进程，`/` 提示当前 Agent 的启动前静态已知命令或提示“会话启动后将同步实时命令”。

### 3.3 全量 Skill 预热与 Session 启动即就绪架构

充分利用并扩展 RedWhisk 既有 [`AgentSkillIndex`](../../src-tauri/src/agent_skill/index.rs#L9-L145)，做到 **“App 启动预热全局 + 项目打开预热项目 + Worktree 按需增量校准”**，使任何 Session（无论刚建草稿还是已有会话）打开输入栏即可 0ms 读取全量 Skill：

```mermaid
sequenceDiagram
    participant App as Tauri App 启动
    participant ProjectCmd as open_project / create_project
    participant SkillSvc as AgentSkillService & Index
    participant SharedStore as shared/agent-skills (前端缓存)
    participant Draft as SingleWindowDraftView
    participant Session as AgentSessionView / AgentComposer

    App->>SkillSvc: setup() 异步调用 trigger_global_skill_refresh
    SkillSvc-->>SkillSvc: 扫描全局 Skill 根目录 + 解析 name & description
    SkillSvc->>SharedStore: emit("agent-skills-updated", scope=global)

    ProjectCmd->>SkillSvc: 异步调用 trigger_project_skill_refresh(projectId, repoPath)
    SkillSvc-->>SkillSvc: 扫描项目目录（含 .gemini/skills、.agent/skills）
    SkillSvc->>SharedStore: emit("agent-skills-updated", scope=project, projectId)

    Draft->>SharedStore: 读取当前 projectId + selectedAgentType
    SharedStore->>SkillSvc: 命中内存索引 list_agent_skills(projectId, agentType)
    SkillSvc-->>Draft: 立即返回 去重后(项目 ∪ 全局) Skill 列表

    Session->>SharedStore: 打开会话（含可选 worktreePath）
    alt 会话位于托管 Worktree 且尚无快照
        SharedStore->>SkillSvc: list_agent_skills(projectId, agentType, workspacePath)
        SkillSvc-->>Session: 增量扫描 worktree skill roots 并与全局合并返回
    else 主目录会话
        SharedStore-->>Session: 0ms 复用缓存 + 监听 agent-skills-updated 热更新
    end
```

**核心扩展设计要点**：

1. **后端扫描器与 DTO 扩展**：
   - [`AgentSkillRecord`](../../src-tauri/src/types/agent_skill.rs#L27-L36) 新增 `pub description: Option<String>`（`#[serde(rename_all = "camelCase")]`，同步 `pnpm parity:update`）。
   - [`scanner/mod.rs`](../../src-tauri/src/agent_skill/scanner/mod.rs#L342-L363) 在 `frontmatter_name` 旁新增 `frontmatter_description`（支持单行、引号去除与 YAML 折叠多行 `>`/`|` 截断摘要），一次文件读取同时提取 `name` 与 `description`。
   - 补齐 Antigravity 根目录：[`project_skill_root_agent_types`](../../src-tauri/src/agent_skill/scanner/mod.rs#L319-L333) 增加 `.gemini/skills` 与 `.agent/skills`；[`global_skill_roots`](../../src-tauri/src/agent_skill/scanner/mod.rs#L294-L317) 增加 `~/.gemini/antigravity-cli/skills`。
   - 为 [`ListAgentSkillsInput`](../../src-tauri/src/types/agent_skill.rs#L38-L43) 增加可选 `workspace_path: Option<String>`：若传入且不同于项目主 `repo_path`，对 `workspace_path` 做一次只针对已知 skill root 命名后缀的轻量扫描并缓存（按 `(project_id, workspace_path)` 隔离），不阻塞 `open_project`。
2. **去重、排序与来源角标**：
   - 保留 [`merge_global_with_project`](../../src-tauri/src/agent_skill/index.rs#L167-L182) 的核心语义，但建议将比较键升级为 `skill.name.to_ascii_lowercase()` + `agent_type`，并在合并后返回来源元数据标记：
     - `scope: "project"`（项目独有，角标：`项目` / `Project`）
     - `scope: "project"` 且覆盖了全局同名 Skill（可通过 `overridesGlobal: boolean` 表达，角标：`项目覆盖` / `Override`）
     - `scope: "global"`（全局独有，角标：`全局` / `Global`）
   - 排序：空查询时按「项目（含项目覆盖）→ 全局」分组、组内按字母序排列；键入查询词时复用类似 `scoreProviderSkill` 的 4 维打分（`name` > `description` > `sourceRoot`/`scope`，同名分高者前、项目优先）。
3. **跨 feature 解耦（严守 `AGENTS.md` §5）**：
   - 新建 `src/shared/agent-skills/` 模块（如 `agent-skill-commands.ts`、`use-agent-skills.ts`），把 `listAgentSkills`、`refreshAgentSkills`、TS 类型及 `agent-skills-updated` Tauri 事件订阅从 `features/settings/` 下沉到 `shared/`，供 `features/agents` 与 `features/settings` 共同消费，**绝对不增加 `features/agents -> features/settings` 依赖**。

### 3.4 Agent `/` 原生命令发现与统一契约

为避免在前端散落 `switch (agentType)` 维护协议细节，建议在 Rust 边界建立统一的「命令目录 + 流事件推送」双通道契约：

1. **统一 DTO（`src-tauri/src/types/agent_session_stream.rs`）**：
   ```rust
   #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
   #[serde(rename_all = "camelCase")]
   pub struct AgentSlashCommand {
       pub name: String,
       #[serde(skip_serializing_if = "Option::is_none")]
       pub description: Option<String>,
       #[serde(skip_serializing_if = "Option::is_none")]
       pub input_hint: Option<String>,
   }
   ```
   并在 [`AgentStreamEvent`](../../src-tauri/src/types/agent_session_stream.rs#L114-L171) 新增变体（遵守 `snake_case` tag + `camelCase` 字段）：
   ```rust
   AvailableCommandsUpdated {
       commands: Vec<AgentSlashCommand>,
   },
   ```
2. **统一 Command（`list_agent_slash_commands`）**：
   - 入参 `ListAgentSlashCommandsInput { project_id: i64, session_id: Option<i64>, agent_profile_id: Option<i64> }`（`#[serde(rename_all = "camelCase")]`）。
   - 若传入 `session_id` 且结构化句柄活跃，优先读取该会话运行时缓存的最新命令表（例如 ACP 收到的 `available_commands_update` 或 Claude 首轮 `system/init` 捕获的 `commands`）。
   - 若处于 Draft 阶段（`session_id` 为空）或会话尚未触发首轮初始化：
     - **Codex**：返回经过 app-server 安全筛选的静态已知命令集（如 `compact`，排除仅 TUI 交互命令）；
     - **Claude**：读取 `~/.claude/commands` 与 `<repo>/.claude/commands` 本地自定义命令 + 内置安全命令集（不额外 spawn 阻塞 UI）；首轮 `system/init` 到来后由 `AvailableCommandsUpdated` 补全插件命令；
     - **Antigravity / Grok / DeepSeek**：会话启动握手后由 `AvailableCommandsUpdated` 实时推送；启动前返回 `[]`（并带 `commandsPending` 或由前端区分“尚未连接/无原生命令”）；
     - **OpenCode**：因 JSON 路径禁止 `--command`，仅当未来切换或探测到可执行命令时返回，首期返回 `[]`。
3. **契约同步要求**：
   - 新增/修改 Rust DTO 与 command 后必须同步执行 `pnpm parity:update`（校验 `src-tauri/tests/dto_parity_export.rs`），注册至 `src-tauri/src/lib.rs` 的 `generate_handler!`，同步更新 [`docs/architecture-design/tauri-contract.md`](../architecture-design/tauri-contract.md) 注册表与 [`src/features/agents/agent-stream-types.ts`](../../src/features/agents/agent-stream-types.ts) TS 类型。

### 3.5 编辑器技术选型对比（方案 A vs 方案 B）

| 评估维度 | 方案 A：原生 `<Textarea>` + 纯文本光标解析（推荐） | 方案 B：引入 Tiptap / Lexical 富文本 Chip 编辑器 |
| --- | --- | --- |
| **依赖体积与契约影响** | **零新增依赖**，完全复用 `src/components/ui/textarea.tsx` 与现有 CSS | 需引入 `@tiptap/core` / `@tiptap/pm` / `@tiptap/react` 等十余个包，增大打包体积并需维护 NodeView |
| **IME 与 WKWebView 稳定性** | 直接沿用两处输入框已验证的 [`isImeKeyboardEvent`](../../src/features/agents/composer/agent-composer.tsx#L34-L45)（`isComposing` + `keyCode === 229`），零 `contenteditable` 选区错位与删字吞字风险 | Tauri macOS WKWebView 下 `contenteditable` 对中文/日文组合输入、行内原子节点删除及复制粘贴极易出现幽灵光标 |
| **草稿缓存与回填兼容** | 100% 兼容现有 `Map<number, string>` 纯文本草稿缓存与 `Draft` 首条文本传递，无需编写 AST ↔ Markdown 双向序列化/折叠光标映射 | 必须复制 T3 Code `expandCollapsedComposerCursor` / `collapseExpandedComposerCursor` 等复杂光标映射层，极易引入回归 |
| **菜单定位与交互体验** | 基于输入框上方固定 Popover 锚点（类似 T3 Code 的 `ComposerCommandMenu` 底部抽屉/顶部悬浮条），无需复杂光标坐标镜像，键盘与鼠标交互丝滑可控 | 可做行内彩色 Chip 徽章与光标跟随浮层，但对长文本多行换行后的体验提升有限 |
| **测试与迁移成本** | 核心触发解析器 `detectComposerTrigger` 为纯函数，Vitest 单测可 100% 覆盖边界；UI 改动局部集中在两处 `<Textarea>` 包装层 | 需引入浏览器 DOM 选区测试环境（`vitest` jsdom 对 `contenteditable` 覆盖度不足），迁移与维护成本高 4–5 倍 |

**选型结论**：**明确推荐方案 A（原生 `<Textarea>` + 纯文本触发解析 + 上方锚定悬浮命令菜单）**。在 RedWhisk 「安静、紧凑、可靠」的工作台定位下，方案 A 兼顾零依赖、WKWebView 中文输入法绝对稳定与极低回归风险；未来若确有富文本高亮需求，可在保持纯文本序列化格式不变的前提下再叠加高亮层。

### 3.6 发送期跨 Provider 投递适配方案

前端始终在文本中保留用户可见的 `$skill-name` 或 `/command ...` 原文（`UserMessage` 时间轴展示亦保持原文，所见即所得），各 Provider 的投递适配统一封装在 Rust `src-tauri/src/agent/` 发送链中：

| Agent Provider | `$skill` 投递适配策略 | `/` 原生命令投递适配策略 | 源码挂载位置 |
| --- | --- | --- | --- |
| **Codex** | **原样透传 `$skill`**。`codex app-server` 原生解析文本中的 `$skill` 标记；无需改写内容，只需确保未误转义。 | **直接作为 `TurnInput` 文本发送**（由 `codex app-server` 处理支持的线程命令）。 | [`codex_app_server/session.rs`](../../src-tauri/src/agent/codex_app_server/session.rs#L635-L655) `build_turn_input` |
| **Claude** | **转换为末尾 `/skill` block（参考 T3 Code `ClaudeSkillDispatch`）**。若用户正文中包含已索引且匹配的 `$skill`，在构造 `claude -p` 参数或 `--input-format stream-json` stdin user event 时，将最后一个 `$skill` 及其参数拆出为末尾独立的 `{"type":"text","text":"/<skill> ..."}` 块；若含前置正文或多个 Skill，前置内容中的 `$skill` 转为 `/skill`（若标注 `disable-model-invocation` 则补文件路径说明）。**注**：含多文本块时即使无图片也应走 `--input-format stream-json` 写入 stdin，避免单 `-p` 字符串无法切分块边界。 | **消息首位的 `/command` 原样透传**（CLI `-p` / `stream-json` 自动将其识别为 Claude 内置或自定义斜杠命令）。 | [`claude_streaming/session.rs`](../../src-tauri/src/agent/claude_streaming/session.rs#L197-L231) & [`user_input.rs`](../../src-tauri/src/agent/claude_streaming/user_input.rs#L14-L57) |
| **Antigravity** | **原样保留 `$skill` 或展开说明（视 `agy acp` 能力而定）**；若 `agy acp` 原生按路径加载 `.gemini/skills` / `.agent/skills` 中的同名技能，直接保留 `$skill` 并在必要时附带 `SKILL.md` 路径提示以提高命中率。 | **直接透传 ACP `session/prompt`**（匹配 `available_commands_update` 公布的原生命令，原样以 `/command args` 文本发送）。 | [`antigravity_streaming/session.rs`](../../src-tauri/src/agent/antigravity_streaming/session.rs#L177-L207) |
| **Grok** | 原样透传文本；若需显式引导可按配置附加 `SKILL.md` 路径说明。 | **直接透传 ACP `session/prompt`**（与 `available_commands_update` 对齐）。 | [`grok_streaming/session.rs`](../../src-tauri/src/agent/grok_streaming/session.rs#L144-L184) |
| **OpenCode** | 原样透传 `$skill`（或未来接入 server API 时附加结构化 `skills` 字段）。 | 保持透传文本；因 [`opencode_streaming/argv.rs`](../../src-tauri/src/agent/opencode_streaming/argv.rs#L6-L33) 禁用 `--command`，不在命令菜单暴露不支持的原生命令。 | [`opencode_streaming/session.rs`](../../src-tauri/src/agent/opencode_streaming/session.rs#L80-L119) |
| **DeepSeek Harness** | 原样透传文本。 | **透传 ACP `session/prompt`**（仅当 `dsh --profile acp` 下发 `available_commands_update` 时才在菜单展示）。 | [`deepseek_streaming/session.rs`](../../src-tauri/src/agent/deepseek_streaming/session.rs#L143-L185) |

### 3.7 分阶段实施路线、涉及文件清单与风险控制

#### 分阶段路线

- **Phase 1：全量 Skill 索引升级 + `$` Skill 菜单与占位符优化（可独立交付）**
  - Rust：扩展 `AgentSkillRecord.description`、解析 frontmatter `description`、补全 Antigravity `.gemini/skills` / `.agent/skills` / `~/.gemini/antigravity-cli/skills`、增加按 `workspace_path` 增量扫描与“项目覆盖全局”标记。
  - 前端：将 `list_agent_skills` / `agent-skills-updated` 下沉至 `src/shared/agent-skills/`；实现纯文本触发解析器 `detectComposerTrigger`（含 `$` 防误触与 IME 守卫）；实现共享 `ComposerTriggerMenu`（悬浮列表、来源角标、键盘导航、单行截断+Tooltip 完整预览）；接入 `AgentComposer` 与 `SingleWindowDraftView` 并更新中英文占位符。
- **Phase 2：Agent `/` 原生命令发现与统一流事件**
  - Rust：新增 `AgentSlashCommand`、`AgentStreamEvent::AvailableCommandsUpdated`、`list_agent_slash_commands`；在 Antigravity/Grok/DeepSeek `event_mapper.rs` 消费 `available_commands_update`；在 Claude `message.rs` 保留 `system/init` 的 `slash_commands` 并补全静态/本地 `.claude/commands` 探测；在 Codex 提供安全静态列表。
  - 前端：同步 `agent-stream-types.ts` 与 `tauri-contract.md`；将 `/` 首字符触发接入 `ComposerTriggerMenu`（含“无原生命令”空态区分）。
- **Phase 3：发送期跨 Provider 投递适配（重点 Claude 与多技能展开）**
  - Rust：在 `claude_streaming` 实现类 `ClaudeSkillDispatch` 的末位 `/skill` 分块编码并在有 Skill 块时自动切换 `--input-format stream-json`；为 Antigravity / Grok 评估并补充基于 `AgentSkillIndex` 路径的 Skill 提示增强。

#### 涉及文件清单（后续开发阶段）

- **Rust 后端**：
  - `src-tauri/src/types/agent_skill.rs`、`src-tauri/src/types/agent_session_stream.rs`
  - `src-tauri/src/agent_skill/{index.rs,service.rs,scanner/mod.rs}`
  - `src-tauri/src/features/settings/agent_skill_commands.rs`、`src-tauri/src/features/agent_session/commands.rs`、`src-tauri/src/lib.rs`
  - `src-tauri/src/agent/{claude_streaming,antigravity_streaming,grok_streaming,deepseek_streaming,codex_app_server}/`
- **前端与共享层**：
  - `src/shared/agent-skills/`（新增共享命令与订阅，并清理 `src/features/settings/settings-commands.ts` 重复定义）
  - `src/features/agents/composer/{composer-trigger.ts,composer-trigger-menu.tsx,agent-composer.tsx}`
  - `src/features/agents/single-window/single-window-draft-view.tsx`
  - `src/features/agents/agent-stream-types.ts`
  - `src/shared/i18n/locales/{zh,en}.json`
- **文档与契约**：
  - `docs/architecture-design/tauri-contract.md`、`src-tauri/tests/dto_parity_export.rs`

#### 风险控制与门禁

1. **跨 feature 依赖棘轮**：严禁 `features/agents` 导入 `features/settings`，所有 Skill 查询与订阅必须放在 `src/shared/`，每次改动运行 `pnpm lint` 校验。
2. **DTO 跨边界对齐**：修改任何 Rust struct/enum 后必跑 `pnpm parity:update` 与 `bash scripts/check-rust-gates.sh`，确保 `camelCase`/`snake_case` 与 `agent-stream-types.ts` 零偏差。
3. **Claude `--input-format stream-json` 兼容性**：需补充真实单测验证无图片附件但带 `$skill` 多文本块时，`claude -p --input-format stream-json --output-format stream-json` 在写入 stdin 后正常关闭 stdin（`transport.close_stdin()`）并触发 Skill 展开，防止进程挂起。
4. **中文输入法与路径误触**：用 Vitest 单元测试矩阵覆盖 `isImeKeyboardEvent`（`keyCode: 229`、`Process`、`isComposing`）、`$50`/`$10k`/`¥199` 金额排除、`/src/app.ts` 与句中 `/` 排除、以及 Draft 到 Session 切换时的草稿保留。
