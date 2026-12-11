"use strict";

var ICONS = {
  kanban: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M9 12h6"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4H9M9 14h.01M15 14h.01"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  git: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  studio: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.74 0-1.25.4-1.51 1z"/>',
  sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
  workflow: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="9" y="15" width="6" height="6" rx="1"/><path d="M6 9v3a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V9"/><line x1="12" y1="14" x2="12" y2="15"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  chevronDown: '<polyline points="6 9 12 15 18 9"/>',
  chevronLeft: '<polyline points="15 18 9 12 15 6"/>',
  arrowUp: '<polyline points="18 15 12 9 6 15"/>',
  arrowDown: '<polyline points="6 9 12 15 18 9"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  play: '<polygon points="5 3 19 12 5 21 5 3"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  ban: '<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',
  maximize: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>'
};

function icon(name, cls) {
  return '<span class="ico ' + (cls || "") + '" aria-hidden="true"><svg viewBox="0 0 24 24">' + (ICONS[name] || ICONS.info) + "</svg></span>";
}

function esc(val) {
  return String(val == null ? "" : val)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function renderMd(text) {
  var lines = String(text || "").split(/\r?\n/), out = [], inUl = false;
  function inlineFmt(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  }
  lines.forEach(function (ln) {
    var t = ln.trim();
    if (t.indexOf("- ") === 0 || t.indexOf("* ") === 0) {
      if (!inUl) { out.push("<ul>"); inUl = true; }
      out.push("<li>" + inlineFmt(t.slice(2)) + "</li>");
      return;
    }
    if (inUl) { out.push("</ul>"); inUl = false; }
    if (t.indexOf("### ") === 0) out.push("<h3>" + inlineFmt(t.slice(4)) + "</h3>");
    else if (t.indexOf("## ") === 0) out.push("<h2>" + inlineFmt(t.slice(3)) + "</h2>");
    else if (t.indexOf("# ") === 0) out.push("<h1>" + inlineFmt(t.slice(2)) + "</h1>");
    else if (t.length === 0) out.push("");
    else out.push("<p>" + inlineFmt(ln) + "</p>");
  });
  if (inUl) out.push("</ul>");
  return out.join("") || '<p class="subtle">暂无内容</p>';
}

function renderMdEditor(editorKey, value, inputAction, rows, extraAttr, placeholder) {
  var mode = state.mdModes[editorKey] || "edit";
  var h = '<div class="md-editor"><div class="md-toolbar"><div class="md-toolbar__btns">';
  [["h", "H标题", "## "], ["b", "B", "**粗体**"], ["i", "I", "*斜体*"], ["c", "</>", "`代码`"], ["ul", "• 列表", "- "]].forEach(function (tool) {
    h += '<button type="button" class="md-tool" data-action="md-insert" data-md-key="' + esc(editorKey) + '" data-token="' + esc(tool[2]) + '">' + tool[1] + "</button>";
  });
  h += '</div><div class="seg-ctrl"><button type="button" class="seg-ctrl__btn" data-action="set-md-mode" data-md-key="' + esc(editorKey) + '" data-mode="edit" aria-pressed="' + (mode === "edit" ? "true" : "false") + '">编辑</button>';
  h += '<button type="button" class="seg-ctrl__btn" data-action="set-md-mode" data-md-key="' + esc(editorKey) + '" data-mode="preview" aria-pressed="' + (mode === "preview" ? "true" : "false") + '">预览</button></div></div>';
  if (mode === "preview") {
    h += '<div class="md-preview">' + renderMd(value) + "</div>";
  } else {
    h += '<textarea class="md-textarea" rows="' + (rows || 5) + '" data-md-input="' + esc(editorKey) + '" data-action="' + esc(inputAction) + '" ' + (extraAttr || "") + ' placeholder="' + esc(placeholder || "支持 Markdown 语法…") + '">' + esc(value) + "</textarea>";
  }
  return h + "</div>";
}

var ISSUE_STAGES = [
  { key: "planning", title: "规划中", optional: true, owner: "人工" },
  { key: "backlog", title: "待办", optional: false, owner: "人工" },
  { key: "running", title: "进行中", optional: false, owner: "AI Agent" },
  { key: "review", title: "待验收", optional: false, owner: "人工" },
  { key: "completed", title: "已完成", optional: false, owner: "人工" },
  { key: "cancelled", title: "已取消", optional: true, owner: "人工" }
];

var NODE_TYPE_LABELS = {
  interactive: "交互会话",
  agent: "AI 自动",
  script: "脚本门禁",
  approval: "人工关口"
};

function createInitialData() {
  return {
    profile: { name: "yujianjia", remoteHandle: "yujianjia", email: "yujianjia@local" },
    boardStages: { planning: true, cancelled: true },
    general: { theme: "dark", fontSize: "13px", notifyGate: true },
    agents: [
      {
        id: "ag-claude", type: "claude", name: "Claude Code", abbr: "CC", command: "claude",
        binaryPath: "/opt/homebrew/bin/claude", version: "1.0.28", status: "ready",
        displayMode: "json", enabled: true, modelSwitchable: true,
        models: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"],
        launchArgs: ["--print", "--output-format", "stream-json", "--system-prompt-file", "<ctrl>/system.md", "--strict-mcp-config"],
        hookSupported: true, hookRegistered: true, lastTestMsg: "探测正常 · v1.0.28"
      },
      {
        id: "ag-codex", type: "codex", name: "Codex", abbr: "CX", command: "codex",
        binaryPath: "/opt/homebrew/bin/codex", version: "0.29.0", status: "ready",
        displayMode: "json", enabled: true, modelSwitchable: true,
        models: ["gpt-5.3-codex", "gpt-5.2-codex", "o4-mini"],
        launchArgs: ["exec", "--json", "-c", "developer_instructions=<file>", "-c", "skills.config=<ctrl>"],
        hookSupported: true, hookRegistered: true, lastTestMsg: "探测正常 · v0.29.0"
      },
      {
        id: "ag-opencode", type: "opencode", name: "OpenCode", abbr: "OC", command: "opencode",
        binaryPath: "/usr/local/bin/opencode", version: "0.4.12", status: "ready",
        displayMode: "tui", enabled: true, modelSwitchable: true,
        models: ["claude-opus-4-6", "gpt-5.3-codex"],
        launchArgs: ["run", "--tui"],
        hookSupported: true, hookRegistered: false, lastTestMsg: "探测正常 · TUI Hook 未注册"
      },
      {
        id: "ag-grok", type: "grok", name: "Grok CLI", abbr: "GK", command: "grok",
        binaryPath: "未找到可执行文件", version: "-", status: "missing",
        displayMode: "tui", enabled: false, modelSwitchable: false,
        models: ["CLI 默认（不支持切模型）"],
        launchArgs: [],
        hookSupported: false, hookRegistered: false, lastTestMsg: "PATH 中未找到 grok"
      }
    ],
    discoveredClis: [
      { type: "antigravity", name: "Antigravity CLI", abbr: "AG", command: "agy", binaryPath: "/usr/local/bin/agy", version: "2.1.0", displayMode: "json", modelSwitchable: true, models: ["gemini-3.5-pro", "gemini-3.5-flash"], hookSupported: false },
      { type: "deepseek", name: "DeepSeek Harness", abbr: "DS", command: "deepseek", binaryPath: "/opt/homebrew/bin/deepseek", version: "0.8.3", displayMode: "tui", modelSwitchable: false, models: ["deepseek-reasoner"], hookSupported: false }
    ],
    skills: [
      { id: "sk-grill", name: "grill-me", origin: "local", sourceLabel: "本机扫描", location: "~/.agents/skills/grill-me", hash: "-", agents: ["claude", "codex"], summary: "对模糊需求做苏格拉底式多轮追问，收敛边界与非目标。", content: "# grill-me\n\n在编码前围绕用户目标、边界条件与风险做高密度追问。\n\n## 执行规则\n- 每次只问 1-2 个最关键的阻断决策\n- 对涉及仓库结构的疑问先读源码再提问\n- 收口后输出结构化规格清单" },
      { id: "sk-proto", name: "prototype", origin: "local", sourceLabel: "本机扫描", location: "~/.claude/skills/prototype", hash: "-", agents: ["claude"], summary: "快速产出单文件或多文件可交互 HTML 原型以验证布局与交互流。", content: "# prototype\n\n面向布局与流转拍板的轻量交互原型生成规范。\n\n## 要求\n- 遵循项目设计规范（黑白灰、13px、紧凑）\n- 零构建依赖，可直接浏览器打开" },
      { id: "sk-tdd", name: "tdd", origin: "local", sourceLabel: "本机扫描", location: "~/.agents/skills/tdd", hash: "-", agents: ["claude", "codex", "opencode"], summary: "强制红-绿-重构循环：先写失败测试，再实现最小代码通过。", content: "# tdd\n\n## 红-绿-重构节奏\n1. 先写出直接命中目标缺陷的失败单测（红）\n2. 只写通过测试所需的最小实现（绿）\n3. 消除重复并重跑门禁" },
      { id: "sk-cr", name: "code-review", origin: "local", sourceLabel: "本机扫描", location: "~/.claude/skills/code-review", hash: "-", agents: ["claude"], summary: "按工程规范与需求 Spec 双轴审计代码变更。", content: "# code-review\n\n## 审计维度\n1. **Standards**：是否符合 `docs/agents/review-standards.md`\n2. **Spec**：是否逐条覆盖目标需求与边界处理\n\n发现阻塞项必须指出精确文件路径与行号。" },
      { id: "sk-view", name: "design-review", origin: "managed", sourceLabel: "仓库地址", location: "~/.redwhisk/skills/design-review", hash: "sha256:9f2a4c18", agents: ["全部类型"], summary: "核对暗亮双主题对比度、卡片密度、截断保护与可访问性。", content: "# design-review\n\n## 走查清单\n- 检查 Light / Dark 主题文本与边框对比度\n- 禁止原生 `<select>` 与营销风格装饰阴影\n- 核对长标题截断、空态与表单校验反馈" },
      { id: "sk-sec", name: "security-audit", origin: "managed", sourceLabel: "ZIP 上传", location: "~/.redwhisk/skills/security-audit", hash: "sha256:3b81d07e", agents: ["全部类型"], summary: "审计命令注入、路径穿越、凭据泄露与权限绕过。", content: "# security-audit\n\n## 审计重点\n- 禁止把 PAT / Token 注入到 Agent 环境变量\n- 校验 ZIP 解压路径穿越与软链逃逸\n- 检查 SQL 参数化与 Tauri command 权限边界" },
      { id: "sk-e2e", name: "e2e-check", origin: "local", sourceLabel: "本机扫描", location: "~/.codex/skills/e2e-check", hash: "-", agents: ["codex"], summary: "运行前后端全量门禁与浏览器端到端冒烟验证。", content: "# e2e-check\n\n运行 `bash scripts/check-frontend-gates.sh` 与 Rust 门禁，确保提交前零跳过、零报错。" }
    ],
    localSkillCatalog: [
      { name: "matt-dev-workflow", location: "~/.agents/skills/matt-dev-workflow", agents: ["claude", "codex"], summary: "半无人闭环开发工作流：澄清→Spec→TDD→双轴评审。" },
      { name: "frontend-design", location: "~/.claude/skills/frontend-design", agents: ["claude"], summary: "高信息密度生产级前端页面设计规范。" },
      { name: "release-tag", location: "~/.agents/skills/release-tag", agents: ["claude", "codex"], summary: "自动升级版本号、打 Tag 并推送触发发版流水线。" },
      { name: "diagnosing-bugs", location: "~/.codex/skills/diagnosing-bugs", agents: ["codex"], summary: "复杂缺陷与性能回归根因定位闭环。" },
      { name: "sql-migration-guard", location: "~/.claude/skills/sql-migration-guard", agents: ["claude"], summary: "SQLite 迁移脚本锁定窗口与回填幂等性检查。" }
    ],
    teams: [
      {
        id: "team-fullstack",
        name: "全栈研发标准小队",
        isDefault: true,
        useLeader: true,
        leaderMemberId: "m-clarify",
        maxDispatchRounds: 6,
        description: "## 适用场景\n面向个人本地中大型功能交付，覆盖需求澄清、交互原型、TDD 编码与双轴评审。\n\n## 协作约定\n- 涉及 UI/布局调整时启用 `原型设计` 与 `View 走查`\n- 评审打回上限默认 **3 轮**，超限挂起待人工仲裁\n- 代码提交前必须跑通前端与 Rust 门禁",
        members: [
          { id: "m-clarify", name: "需求澄清", summary: "多轮交互对齐需求边界与待决项", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-grill"], availableSkillIds: [], instructions: "扮演需求架构师，逐条收敛模糊假设：\n- 明确成功标准与非目标\n- 输出结构化规格摘要供下游编码使用" },
          { id: "m-proto", name: "原型设计", summary: "产出可交互单文件 HTML 原型", agentId: "ag-claude", model: "claude-opus-4-6", permission: "读写", requiredSkillIds: ["sk-proto"], availableSkillIds: ["sk-view"], instructions: "严格遵循 `docs/architecture-design/design-guide.md` 产出黑白灰、紧凑、零冗余文案的可交互 HTML 原型。" },
          { id: "m-dev", name: "开发实现", summary: "在独立 worktree 中按 TDD 完成编码", agentId: "ag-codex", model: "gpt-5.3-codex", permission: "读写", requiredSkillIds: ["sk-tdd"], availableSkillIds: ["sk-e2e"], instructions: "## 开发规范\n- 先写失败红测，再做最小实现\n- 不得引入未经确认的外部依赖\n- 完成后调用 `submit_gate_result(decision=\"pass\")`" },
          { id: "m-cr", name: "Code Review", summary: "对照规范与 Spec 双轴只读审计", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-cr"], availableSkillIds: [], instructions: "仅读取变更 diff 与 `docs/agents/review-standards.md`，发现阻塞缺陷时提交 `rework` 并附具体文件路径与行号证据。" },
          { id: "m-view", name: "View 走查", summary: "核对暗亮主题、边界态与交互一致性", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-view"], availableSkillIds: [], instructions: "核对暗色与亮色对比度、长文本截断、零原生 `<select>` 与可访问性。" },
          { id: "m-test", name: "集成测试", summary: "执行全量前后端门禁与浏览器验证", agentId: "ag-codex", model: "gpt-5.3-codex", permission: "读写", requiredSkillIds: ["sk-e2e"], availableSkillIds: [], instructions: "执行全量静态与测试门禁，记录实测输出。" }
        ]
      },
      {
        id: "team-bugfix",
        name: "轻量修复小队",
        isDefault: false,
        useLeader: false,
        leaderMemberId: "",
        maxDispatchRounds: 4,
        description: "## 适用场景\n面向缺陷定位与最小化回归修复，跳过原型与走查环节。",
        members: [
          { id: "mb-fix", name: "定位修复", summary: "先补复现红测再做最小修复", agentId: "ag-codex", model: "gpt-5.3-codex", permission: "读写", requiredSkillIds: ["sk-tdd"], availableSkillIds: [], instructions: "先写最小复现测试并确认失败，再定位根因并修复。" },
          { id: "mb-cr", name: "回归评审", summary: "核查边界条件与副作用", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-cr"], availableSkillIds: [], instructions: "检查是否存在回归风险及未覆盖分支。" }
        ]
      }
    ],
    workflowTemplates: [
      {
        id: "tpl-fullstack",
        name: "标准研发交付流水线",
        steps: [
          { id: "nd-clarify", name: "需求澄清", nodeType: "interactive", enabled: true, optional: false, teamMemberId: "m-clarify", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 0, reportMode: "comment", instruction: "与我多轮对话对齐范围与边界，完成后点击「完成本阶段」自动推进。" },
          { id: "nd-proto", name: "原型设计", nodeType: "agent", enabled: true, optional: true, teamMemberId: "m-proto", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: true, rejectToNodeId: "nd-clarify", maxReworks: 2, reportMode: "card", instruction: "生成交互原型供确认，纯后端任务可在启动时跳过。" },
          { id: "nd-dev", name: "开发实现", nodeType: "agent", enabled: true, optional: false, teamMemberId: "m-dev", modelOverride: "", command: "", timeoutSec: 600, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-clarify", maxReworks: 3, reportMode: "card", instruction: "在独立 worktree 中按 TDD 完成实现并自跑单测，通过 `submit_gate_result` 交卷。" },
          { id: "nd-cr", name: "Code Review", nodeType: "agent", enabled: true, optional: false, teamMemberId: "m-cr", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-dev", maxReworks: 3, reportMode: "comment", instruction: "对照 `docs/agents/review-standards.md` 双轴审计变更；不通过提交 `rework` 自动打回「开发实现」。" },
          { id: "nd-view", name: "View 走查", nodeType: "agent", enabled: true, optional: true, teamMemberId: "m-view", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-dev", maxReworks: 2, reportMode: "card", instruction: "核对暗亮主题渲染、信息密度与交互边界。" },
          { id: "nd-test", name: "集成测试", nodeType: "script", enabled: true, optional: false, teamMemberId: "", modelOverride: "", command: "bash scripts/check-frontend-gates.sh", timeoutSec: 600, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-dev", maxReworks: 3, reportMode: "card", instruction: "退出码非 0 时自动将错误摘要回传「开发实现」修复；全部通过则流转至 Issue「待验收」。" }
        ]
      },
      {
        id: "tpl-bugfix",
        name: "Bug 快速修复流水线",
        steps: [
          { id: "bf-fix", name: "定位修复", nodeType: "agent", enabled: true, optional: false, teamMemberId: "mb-fix", modelOverride: "", command: "", timeoutSec: 450, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 2, reportMode: "card", instruction: "先落复现红测，再修复。" },
          { id: "bf-cr", name: "回归评审", nodeType: "agent", enabled: true, optional: false, teamMemberId: "mb-cr", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "bf-fix", maxReworks: 3, reportMode: "comment", instruction: "核查修复边界，不通过打回「定位修复」。" },
          { id: "bf-test", name: "门禁验证", nodeType: "script", enabled: true, optional: false, teamMemberId: "", modelOverride: "", command: "pnpm test", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "bf-fix", maxReworks: 2, reportMode: "card", instruction: "退出码 0 通过后流转至「待验收」。" }
        ]
      },
      {
        id: "tpl-single",
        name: "单步直出流水线",
        steps: [
          { id: "sg-dev", name: "实现与自测", nodeType: "agent", enabled: true, optional: false, teamMemberId: "m-dev", modelOverride: "", command: "", timeoutSec: 600, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 2, reportMode: "card", instruction: "直接完成改动并验证后流转至「待验收」。" }
        ]
      }
    ],
    workflows: [],
    labels: [
      { id: "lbl-feature", name: "feature", color: "#2563eb", workflowId: "wf-fullstack" },
      { id: "lbl-bug", name: "bug", color: "#b42318", workflowId: "wf-bugfix" },
      { id: "lbl-ui", name: "ui-polish", color: "#16a34a", workflowId: "wf-fullstack" },
      { id: "lbl-docs", name: "docs", color: "#757b86", workflowId: "" }
    ],
    projects: [
      { id: "p-redwhisk", name: "redwhisk", color: "#2563eb", path: "~/workspace/kafka/redwhisk", worktreeLocation: ".worktrees", setupCmd: "pnpm install", workflowId: "wf-fullstack", sources: [{ id: "src-gh", kind: "github", scope: "kafka0102/redwhisk" }, { id: "src-mul", kind: "multica", scope: "ws-core / redwhisk" }] },
      { id: "p-itsm", name: "itsm-risk", color: "#16a34a", path: "~/workspace/eos-itscm-system-risk-fed", worktreeLocation: ".worktrees", setupCmd: "pnpm install", workflowId: "wf-bugfix", sources: [{ id: "src-gl", kind: "gitlab", scope: "eos/itsm-risk" }] },
      { id: "p-docs", name: "docs-portal", color: "#7c3aed", path: "~/workspace/docs-portal", worktreeLocation: ".worktrees", setupCmd: "", workflowId: "", sources: [] }
    ],
    issues: [
      {
        id: "iss-45", projectId: "p-redwhisk", localNumber: 45, displayKey: "#45", source: "local",
        title: "支持本地 MCP 工具配置热重载",
        body: "还在整理需求范围，待拆出清晰验收标准后拖入待办。",
        status: "planning", executionMode: "direct", teamId: null,
        links: [], needsIntervention: false, interventionReason: "", runs: [], roomEvents: [], progressHistory: []
      },
      {
        id: "iss-42", projectId: "p-redwhisk", localNumber: 42, displayKey: "#42", source: "local",
        title: "技能包 URL 安装与 SHA-256 冲突策略",
        body: "支持通过 GitHub URL 或 .skill 压缩包安装技能至 ~/.redwhisk/skills。",
        status: "backlog", executionMode: "direct", teamId: "team-fullstack",
        links: [], needsIntervention: false, interventionReason: "", runs: [], roomEvents: [], progressHistory: []
      },
      {
        id: "iss-128", projectId: "p-redwhisk", localNumber: 128, displayKey: "GH #128", source: "remote",
        title: "统一 IssueLink 与 Outbox 进展回写管道",
        body: "将 issue_external_refs 泛化为多链接 IssueLink，并落地先本地落库后异步 Outbox 推送。",
        status: "running", executionMode: "workflow", teamId: "team-fullstack",
        links: [{ id: "l1", kind: "github", key: "GH #128", role: "origin", syncStatus: "synced" }, { id: "l2", kind: "multica", key: "MUL-24", role: "mirror", syncStatus: "synced" }],
        needsIntervention: true, interventionReason: "Code Review 待确认",
        runs: [
          {
            id: "run-128", workflowId: "wf-fullstack", teamId: "team-fullstack", version: 1,
            nodes: [
              { id: "nd-clarify", name: "需求澄清", nodeType: "interactive", memberId: "m-clarify", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: "s-128-clarify", summary: "已对齐多链接与 Outbox 边界。" },
              { id: "nd-proto", name: "原型设计", nodeType: "agent", memberId: "m-proto", agentId: "ag-claude", model: "claude-opus-4-6", status: "skipped", sessionId: null, summary: "纯后端改造，启动时跳过" },
              { id: "nd-dev", name: "开发实现", nodeType: "agent", memberId: "m-dev", agentId: "ag-codex", model: "gpt-5.3-codex", status: "succeeded", sessionId: "s-128-dev", summary: "第 2 次尝试：TDD 实现与单测全部通过。" },
              { id: "nd-cr", name: "Code Review", nodeType: "agent", memberId: "m-cr", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "waiting_approval", sessionId: "s-128-cr", rejectToNodeId: "nd-dev", summary: "规范检查通过；请确认 0065 回填迁移锁窗口后继续流向 View 走查。" },
              { id: "nd-view", name: "View 走查", nodeType: "agent", memberId: "m-view", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "pending", sessionId: null, summary: "" },
              { id: "nd-test", name: "集成测试", nodeType: "script", memberId: "", agentId: "", model: "", status: "pending", sessionId: null, summary: "" }
            ]
          }
        ],
        roomEvents: [
          { id: "ev1", time: "15:18", kind: "engine", author: "确定性引擎", sessionId: "s-128-dev", title: "开发实现 → Code Review", body: "「开发实现」提交 submit_gate_result(pass)，自动启动「Code Review」（Claude Code · claude-sonnet-4-6）。" },
          { id: "ev2", time: "15:24", kind: "gate", nodeId: "nd-cr", author: "Code Review", sessionId: "s-128-cr", title: "提交 decision=human，等待确认", body: "请确认 0065 迁移锁方案；批准后自动推进「View 走查」。" }
        ],
        progressHistory: ["v3 · 15:24 · 进行中（Code Review · 4/6）"]
      },
      {
        id: "iss-131", projectId: "p-redwhisk", localNumber: 131, displayKey: "#131", source: "local",
        title: "暗色主题下看板标签对比度优化",
        body: "走查与集成验证面板样式。",
        status: "running", executionMode: "workflow", teamId: "team-fullstack",
        links: [], needsIntervention: false, interventionReason: "",
        runs: [
          {
            id: "run-131", workflowId: "wf-fullstack", teamId: "team-fullstack", version: 1,
            nodes: [
              { id: "nd-clarify", name: "需求澄清", nodeType: "interactive", memberId: "m-clarify", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: null, summary: "确认对比度标准。" },
              { id: "nd-dev", name: "开发实现", nodeType: "agent", memberId: "m-dev", agentId: "ag-codex", model: "gpt-5.3-codex", status: "succeeded", sessionId: null, summary: "完成 token 调整。" },
              { id: "nd-cr", name: "Code Review", nodeType: "agent", memberId: "m-cr", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: null, summary: "通过。" },
              { id: "nd-view", name: "View 走查", nodeType: "agent", memberId: "m-view", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "running", sessionId: "s-131-view", summary: "正在核查暗色主题截图。" },
              { id: "nd-test", name: "集成测试", nodeType: "script", memberId: "", agentId: "", model: "", status: "pending", sessionId: null, summary: "" }
            ]
          }
        ],
        roomEvents: [{ id: "ev31", time: "15:30", kind: "engine", author: "确定性引擎", sessionId: "s-131-view", title: "Code Review → View 走查", body: "已交接给「View 走查」（Claude Code · claude-sonnet-4-6）。" }],
        progressHistory: ["v2 · 15:30 · 进行中（View 走查 · 4/5）"]
      },
      {
        id: "iss-204", projectId: "p-redwhisk", localNumber: 204, displayKey: "GH #204", source: "remote",
        title: "外部贡献者 Fork 仓库只读权限兼容",
        body: "无写权限时降级为仅本地保存并提示，工作流已跑完等待人工验收。",
        status: "review", executionMode: "direct", teamId: null,
        links: [{ id: "l204", kind: "github", key: "GH #204", role: "origin", syncStatus: "read_only" }],
        needsIntervention: true, interventionReason: "远端只读权限",
        runs: [], roomEvents: [], progressHistory: ["v1 · 14:40 · 已进待验收（远端只读）"]
      },
      {
        id: "iss-115", projectId: "p-redwhisk", localNumber: 115, displayKey: "GH #115", source: "remote",
        title: "松绑 Issue 1:1 Session 索引与 Worktree 引用计数",
        body: "允许一个 Issue 绑定多个工作流节点会话。",
        status: "completed", executionMode: "workflow", teamId: "team-fullstack",
        links: [{ id: "l115", kind: "github", key: "GH #115", role: "origin", syncStatus: "synced" }],
        needsIntervention: false, interventionReason: "", runs: [], roomEvents: [], progressHistory: ["v4 · 昨天 · 已合并关闭"]
      },
      {
        id: "iss-40", projectId: "p-redwhisk", localNumber: 40, displayKey: "#40", source: "local",
        title: "旧版轮询兼容适配器",
        body: "已确定采用事件推送方案，本任务取消。",
        status: "cancelled", executionMode: "direct", teamId: null,
        links: [], needsIntervention: false, interventionReason: "", runs: [], roomEvents: [], progressHistory: []
      }
    ],
    sessions: [
      { id: "s-standalone-1", projectId: "p-redwhisk", issueId: null, runNodeId: null, title: "重构日志脱敏管线", status: "running", agentId: "ag-claude", model: "claude-opus-4-6", worktree: "wt/log-redact", updated: "2 分钟前", displayMode: "json", messages: [{ who: "user", text: "日志落盘前需要脱敏 PAT 和 token。" }, { who: "agent", text: "已梳理 `src-tauri/src/logging/`，当前有 2 个草稿改动。可直接转为工作流交给小队接力。" }], tuiLines: ["claude (opus-4.6) · wt/log-redact"] },
      { id: "s-128-clarify", projectId: "p-redwhisk", issueId: "iss-128", runNodeId: "nd-clarify", title: "GH #128 · 需求澄清", status: "completed", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-128", updated: "28 分钟前", displayMode: "json", messages: [{ who: "user", text: "确认 IssueLink 保留一对多，UI 先开一条主关联 + 一条 Multica 镜像。" }, { who: "agent", text: "已固化需求摘要，等待点击「完成本阶段」。" }], tuiLines: ["claude · clarify done"] },
      { id: "s-128-dev", projectId: "p-redwhisk", issueId: "iss-128", runNodeId: "nd-dev", title: "GH #128 · 开发实现", status: "completed", agentId: "ag-codex", model: "gpt-5.3-codex", worktree: "wt/issue-128", updated: "15 分钟前", displayMode: "json", messages: [{ who: "agent", text: "已完成 TDD 实现与门禁检查，submit_gate_result(pass) 已交卷。" }], tuiLines: ["codex (gpt-5.3-codex) · all tests passed"] },
      { id: "s-128-cr", projectId: "p-redwhisk", issueId: "iss-128", runNodeId: "nd-cr", title: "GH #128 · Code Review", status: "review", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-128", updated: "6 分钟前", displayMode: "json", messages: [{ who: "agent", text: "双轴评审通过，已提交 decision=human，等待你确认 0065 锁表策略后自动流向 View 走查。" }], tuiLines: ["claude (sonnet-4.6) · waiting human confirm"] },
      { id: "s-131-view", projectId: "p-redwhisk", issueId: "iss-131", runNodeId: "nd-view", title: "#131 · View 走查", status: "running", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-131", updated: "刚刚", displayMode: "json", messages: [{ who: "agent", text: "正在检查暗色主题下看板卡片和按钮的对比度。" }], tuiLines: ["claude (sonnet-4.6) · inspecting UI contrast"] }
    ]
  };
}

function hydrateWorkflows(data) {
  data.workflows = [
    { id: "wf-fullstack", name: "全栈研发交付流程", teamId: "team-fullstack", templateId: "tpl-fullstack", isDefault: true, projectIds: ["p-redwhisk"], steps: JSON.parse(JSON.stringify(data.workflowTemplates[0].steps)) },
    { id: "wf-bugfix", name: "Bug 快速修复流程", teamId: "team-bugfix", templateId: "tpl-bugfix", isDefault: false, projectIds: ["p-itsm"], steps: JSON.parse(JSON.stringify(data.workflowTemplates[1].steps)) },
    { id: "wf-single", name: "单步直出流程", teamId: "team-fullstack", templateId: "tpl-single", isDefault: false, projectIds: [], steps: JSON.parse(JSON.stringify(data.workflowTemplates[2].steps)) }
  ];
}

var state = {
  theme: "dark",
  activeView: "studio",       // 默认停在工作室·工作流，便于直接检视三轮重构
  studioSection: "workflows", // agents | skills | teams | workflows | labels
  settingsSection: "board",   // general | profile | board | projects | proj-general | proj-issues | about
  settingsProjectId: "p-redwhisk",

  issuesTopTab: "issues",
  projectScope: "p-redwhisk",
  workspaceVariant: "A",
  inboxVariant: "A",
  launchVariant: "A",
  activeDockDimension: "workspace",
  dockCollapsed: false,

  sourceFilter: "all",
  onlyIntervention: false,
  selectedIssueId: "iss-128",
  issueDetailTab: "room",
  drillSessionId: null,
  selectedSessionId: "s-standalone-1",
  expandedTreeIssues: { "iss-128": true, "iss-131": true },
  splitRightSessionId: "s-128-cr",
  splitRightMax: false,
  splitMidTab: "room",
  dragIssueId: null,

  selectedInboxKey: "iss-128:nd-cr",
  inboxDrawerOpen: false,

  selectedAgentId: "ag-claude",
  agentArgsPopoverId: null,
  discoveredExpanded: true,
  selectedSkillId: "sk-view",
  skillOriginFilter: "all",
  skillSearch: "",
  teamViewMode: "list",       // list | detail
  teamDetailTab: "overview",  // overview | members
  selectedTeamId: "team-fullstack",
  selectedTeamMemberId: "m-dev",
  workflowViewMode: "detail", // list | detail
  selectedWorkflowId: "wf-fullstack",
  selectedWorkflowStepId: "nd-cr",
  dragWfStepIdx: null,
  mdModes: {},

  openDropdownId: null,
  agentModal: null,
  deleteAgentModal: null,
  newTeamModal: null,
  deleteTeamModal: null,
  deleteMemberModal: null,
  newWorkflowModal: null,
  deleteWorkflowModal: null,
  deleteWfStepModal: null,
  labelModal: null,
  deleteLabelModal: null,
  newSkillModal: null,
  deleteSkillModal: null,
  planningDisableModal: null,
  launchModal: null,
  promoteModal: null,
  publishModal: null,
  rerunModal: null,
  splitLaunchOpenFor: null,
  directiveDraft: "",

  data: null
};
state.data = createInitialData();
hydrateWorkflows(state.data);
