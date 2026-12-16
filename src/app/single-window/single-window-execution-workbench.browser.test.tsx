import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  runChromeReactMeasurement,
  type ChromeReactAssets,
} from "../../test/chrome-react-harness";

const ROOT = process.cwd();

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { Component } from "react";
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { SingleWindowWorkbenchApp } from ${src("app/single-window/single-window-workbench-app")};

const runtimeErrors = [];
window.addEventListener("error", (e) => runtimeErrors.push("error: " + (e.message || e.error)));
window.addEventListener("unhandledrejection", (e) => runtimeErrors.push("rejection: " + (e.reason && e.reason.message || e.reason)));

class HarnessErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    return this.state.error
      ? <pre data-testid="react-crash">{String(this.state.error?.stack || this.state.error)}</pre>
      : this.props.children;
  }
}

const out = document.getElementById("out");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label) {
  for (let i = 0; i < 60; i += 1) {
    const crash = document.querySelector('[data-testid="react-crash"]');
    if (crash) {
      throw new Error("React crashed before " + label + ": " + crash.textContent);
    }
    const val = read();
    if (val) return val;
    await sleep(25);
  }
  throw new Error("timeout waiting for " + label + " (errors=" + runtimeErrors.join("; ") + ")");
}

function press(el) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }));
  }
}

function checkNoOverflow(el, label, failures) {
  if (!el) {
    failures.push(label + " missing");
    return;
  }
  if (el.scrollWidth > el.clientWidth + 1) {
    failures.push(label + " overflow: scrollWidth=" + el.scrollWidth + " > clientWidth=" + el.clientWidth);
  }
}

const NOW = Date.now();

function makeSession(overrides) {
  return {
    sessionId: 101, projectId: 1, projectName: "RedWhisk Alpha", issueId: 11, issueNumber: 11,
    issueTitle: "实现执行工作台统一布局与交互体验", issueStatus: "running", issueSource: "local",
    issueExternalProvider: null, agentProfileId: 1, agentProfileName: "Codex Runner",
    workflowSkillName: null, canCompleteClean: true, canCompleteAgentCommit: false, title: null,
    agentType: "codex", displayMode: "json", status: "running", attention: "none",
    isTurnRunning: false, workspaceMode: "worktree", workingDir: "/repo/alpha",
    workspacePath: "/repo/alpha-wt", originBranch: "main", targetBranch: "main",
    workspaceBranch: "feat/exec-workbench-long-branch-name", worktreeOwner: "redwhisk",
    logPath: "/tmp/s101.log", runtimeLogPath: null, latestOutput: "已完成基础组件拆解",
    lastActiveAt: NOW - 60_000, startedAt: NOW - 125_000, closedAt: null, processingMs: 1200,
    lastOutputAt: NOW - 60_000, startupModel: "gpt-5.4", tokenInput: 1200, tokenOutput: 450,
    tokenCache: 200, providerSessionId: "prov-101", originalSessionUnavailableReason: null,
    sessionKind: "single_execution", parentSessionId: null, workflowRunNodeId: null,
    ...overrides,
  };
}

const makeProject = (id, name, repoPath, offset) => ({
  id, name, repoPath, worktreeLocation: "repo_sibling", worktreeSetupCommand: "",
  completionAction: "merge_to_base", prTarget: "issue_base", prDraft: false,
  confirmCompletionAction: false, createdAt: NOW - 900_000, lastOpenedAt: NOW - offset,
  hiddenInAll: false, pinnedAt: null, lastIssueActivityAt: NOW - offset - 10_000,
  defaultWorkflowId: null, codeWorkspaces: [],
});
const MOCK_PROJECTS = [
  makeProject(1, "RedWhisk Alpha", "/repo/alpha", 10_000),
  makeProject(2, "RedWhisk Beta", "/repo/beta", 30_000),
];

const MOCK_SESSIONS = [
  makeSession({ sessionId: 101, attention: "requested", isTurnRunning: false }),
  makeSession({
    sessionId: 102, projectId: 2, projectName: "RedWhisk Beta",
    issueId: 12, issueNumber: 12, issueTitle: "小队协同编排与网关校验",
    agentType: "claude", agentProfileId: 2, agentProfileName: "Claude Architect",
    sessionKind: "workflow_node", workspaceBranch: "feat/team-stage-wt",
  }),
  makeSession({
    sessionId: 103, issueId: null, issueNumber: null, issueTitle: null, issueStatus: null,
    title: "自由对话：快速排查样式回流", sessionKind: "standalone",
    workspaceMode: "current_branch", workspaceBranch: "main",
  }),
  makeSession({
    sessionId: 104, issueId: 14, issueNumber: 14, issueTitle: "已完成归档执行任务",
    issueStatus: "completed", status: "closed", closedAt: NOW - 5000,
  }),
];

const MOCK_EXECUTION_META = {
  102: { kind: "team", stageLabel: "架构评审", teamName: "核心研发小队", activeMemberAgentType: "claude", activeNodeStatus: "running" },
};

const STATIC_INVOKE = {
  initialize_local_data: { projects: MOCK_PROJECTS, orphanedProjects: [] },
  list_projects: { projects: MOCK_PROJECTS },
  list_agent_sessions: { sessions: MOCK_SESSIONS },
  list_project_change_requests: { rows: [], tabCount: 0, counts: { open: 0, closed: 0 }, pullRequestRefs: [], lastSyncedAt: NOW, syncError: null },
  get_issue_board_stage_settings: { enablePlanningStage: false, enableBlockedStage: false, enableCancelledStage: false, planningCount: 0, blockedCount: 0, cancelledCount: 0 },
  list_agent_profiles: {
    profiles: [
      { id: 1, name: "Codex Runner", agentType: "codex", command: "codex", scope: "global", projectId: null, mode: "structured", dangerous: false, defaultSkill: "", promptTemplate: "", del: 0, displayMode: "json", enabled: true, displayOrder: 1 },
      { id: 2, name: "Claude Architect", agentType: "claude", command: "claude", scope: "global", projectId: null, mode: "structured", dangerous: false, defaultSkill: "", promptTemplate: "", del: 0, displayMode: "json", enabled: true, displayOrder: 2 },
    ],
  },
  list_agent_models: {
    models: [{ modelId: "gpt-5.4", displayName: "GPT-5.4", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] }],
    isReadOnly: false,
    capabilities: { modelTypeLabel: "Codex", canShowModel: true, supportsModelSwitching: true, supportsReasoningEffort: true, supportsModes: false, supportsTuiResume: true },
  },
  list_agent_modes: { currentModeId: null, availableModes: [] },
  list_agent_slash_commands: { commands: [], availability: "ready" },
  list_agent_skills: { skills: [], globalStatus: "ready", projectStatus: "ready", lastError: null },
  get_last_used_agent_launch: { agentProfileId: 1, modelId: "gpt-5.4" },
  get_project_git_branches: { currentBranch: "main", localBranches: ["main", "feat/exec-workbench-long-branch-name"] },
  read_agent_timeline: { items: [], nextOffset: 0, truncated: false, totalBytes: 0, totalLines: 0 },
  get_project_worktree_changes: {
    files: [{ filePath: "src/app/single-window/single-window-sidebar.tsx", oldPath: null, fileName: "single-window-sidebar.tsx", kind: "modified", status: "M", additions: 12, deletions: 4, isBinary: false, contentHash: "h1", metadataSignature: "m1" }],
    signature: "sig-1", branchSync: null,
  },
  get_project_worktree_commit_history: { commits: [], signature: "c-1", isWorktree: true, baseBranch: "main", hasMore: false },
  get_project_worktree_file_tree: { nodes: [{ id: "src", name: "src", path: "src", kind: "directory", isIgnored: false }], signature: "f-1" },
  list_saved_agent_skills: { skills: [] },
  read_agent_session_terminal: { chunks: [], nextSeq: 0, isAlive: false },
};

window.__invoke = async (command, args) => {
  if (command === "list_agent_profile_models") return STATIC_INVOKE.list_agent_models;
  if (command in STATIC_INVOKE) return STATIC_INVOKE[command];
  switch (command) {
    case "get_project_icon":
      return { projectId: args?.input?.projectId ?? 1, dataUri: null };
    case "list_issues":
      return {
        issues: [{
          id: 11, number: 11, projectId: 1, title: "实现执行工作台统一布局与交互体验",
          description: "描述正文", attachments: [], labels: [], status: "running",
          linkedSessionId: 101, linkedSessionStatus: "running", linkedSessionAttention: "none",
          linkedSessionLogPath: "/tmp/s101.log", linkedSessionLatestOutput: null,
          linkedSessionAgentProfileId: 1, linkedSessionDisplayMode: "json",
          linkedSessionProviderSessionId: "prov-101", linkedSessionAgentType: "codex",
          createdAt: NOW - 125_000, updatedAt: NOW - 60_000, statusChangedAt: NOW - 60_000,
          source: "local", provider: null, externalNumber: null, remoteState: null,
          remoteLabels: [], syncStatus: "synced", remoteClosedWhileRunning: false,
          remoteReopened: false, pullRequestUrl: null,
        }],
        statusTotals: { planning: 0, backlog: 0, running: 1, review: 0, blocked: 0, completed: 1, cancelled: 0 },
      };
    case "get_project_issue_source_settings":
      return {
        projectId: args?.input?.projectId ?? 1, issueSourceMode: "local", issueDisplayMode: "board",
        issueSyncScope: "all_open", issueSyncLabel: null, issueSyncEnabled: false,
        issueSyncIntervalSeconds: 300, issueWritebackCloseOnComplete: true,
        issueWritebackCloseOnPrMerge: true, issueWritebackComment: true, issueCreateSource: "local",
        localIssueCount: 1, remoteIssueCount: 0, connection: null,
      };
    case "get_issue_summary":
      return { issueId: args?.input?.issueId ?? 11, title: "实现执行工作台统一布局与交互体验", description: "描述正文", labels: [], status: "running", updatedAt: NOW - 1000 };
    case "list_session_skill_receipts":
      return {
        receipts: [{
          id: 1, sessionId: args?.input?.sessionId ?? 101, skillId: 1,
          sourceKind: "managed", skillName: "tdd", deliveryMode: "pointer_cli",
          materializedPath: "/repo/alpha-wt/.agents/skills/tdd", byteSize: 512,
          contentSha256: "abc", verified: true, createdAt: NOW - 1000,
        }],
      };
    case "set_agent_session_attention":
      return { sessionId: args?.input?.sessionId ?? 101, attention: "none" };
    default:
      return {};
  }
};

async function runScenario(root) {
  const failures = [];
  root.render(
    <HarnessErrorBoundary>
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp executionMetaBySessionId={MOCK_EXECUTION_META} />
      </I18nProvider>
    </HarnessErrorBoundary>,
  );

  // 1. 左导航「执行」角标展示
  const execNavBtn = await waitFor(
    () => document.querySelector('.activity-bar__button[aria-label="执行"]'),
    "sessions activity button",
  );
  const badgeBefore = await waitFor(
    () => execNavBtn.querySelector(".activity-bar__badge"),
    "initial attention badge",
  );
  if (badgeBefore.textContent.trim() !== "1") {
    failures.push("expected attention badge '1', got '" + badgeBefore.textContent + "'");
  }

  // 进入「执行」视图
  press(execNavBtn);
  const sidebar = await waitFor(() => document.querySelector(".sw-sidebar"), "execution sidebar");
  await sleep(60);

  // 验证待确认卡片带 .exec-item--attention 且 3 行左对齐无溢出
  const attentionCard = await waitFor(() => sidebar.querySelector(".exec-item--attention"), "attention card");
  const cards = [...sidebar.querySelectorAll(".exec-item")];
  if (cards.length < 3) {
    failures.push("expected >= 3 active execution cards, got " + cards.length);
  }
  for (const card of cards) {
    checkNoOverflow(card, "exec-item", failures);
    checkNoOverflow(card.querySelector(".exec-item__row1"), "exec-item__row1", failures);
    checkNoOverflow(card.querySelector(".exec-item__row2"), "exec-item__row2", failures);
    checkNoOverflow(card.querySelector(".exec-item__row3"), "exec-item__row3", failures);
    const kindBox = card.querySelector(".exec-kind-ico").getBoundingClientRect();
    const dotBox = card.querySelector(".exec-dot-slot").getBoundingClientRect();
    const agentBox = (card.querySelector(".agent-brand-ico") || card.querySelector(".agent-mini-ico")).getBoundingClientRect();
    if (Math.abs(kindBox.left - dotBox.left) > 2 || Math.abs(kindBox.left - agentBox.left) > 2) {
      failures.push("3-row left alignment mismatch: " + [kindBox.left, dotBox.left, agentBox.left].join(","));
    }
  }
  checkNoOverflow(sidebar, "sw-sidebar", failures);

  // 验证第 3 行 worktree 显示区域占满左侧可用空间并在拖宽侧栏后自适应扩展
  const wtEl = attentionCard.querySelector(".exec-item__wt");
  const wtName = attentionCard.querySelector(".sw-session-meta-branch-name");
  const issueEl = attentionCard.querySelector(".exec-item__issue-id");
  if (!wtEl || !wtName || !issueEl) {
    failures.push("session 101 missing worktree or issue element");
  } else {
    if (wtName.textContent !== "feat/exec-workbench-long-branch-name") {
      failures.push("expected un-truncated worktree text, got " + wtName.textContent);
    }
    const defaultWtBox = wtEl.getBoundingClientRect();
    const issueBox = issueEl.getBoundingClientRect();
    if (defaultWtBox.width <= 140) {
      failures.push("expected worktree width > 140px at 230px sidebar, got " + defaultWtBox.width);
    }
    const gapToIssue = issueBox.left - defaultWtBox.right;
    if (gapToIssue < 5.5 || gapToIssue > 8) {
      failures.push("expected gap between worktree and #issue in [5.5, 8], got " + gapToIssue);
    }
    const wtNameStyle = getComputedStyle(wtName);
    if (wtName.scrollWidth <= wtName.clientWidth || wtNameStyle.textOverflow !== "ellipsis") {
      failures.push(
        "expected CSS ellipsis truncation at 230px sidebar: scrollWidth=" +
          wtName.scrollWidth +
          ", clientWidth=" +
          wtName.clientWidth +
          ", textOverflow=" +
          wtNameStyle.textOverflow,
      );
    }

    const sidebarContainer = document.querySelector(".sw-sidebar-container");
    if (!sidebarContainer) {
      failures.push("missing .sw-sidebar-container");
    } else {
      const prevSidebarWidth = sidebarContainer.style.getPropertyValue("--sw-sidebar-width");
      try {
        sidebarContainer.style.setProperty("--sw-sidebar-width", "340px");
        const widenedWtBox = wtEl.getBoundingClientRect();
        if (widenedWtBox.width <= defaultWtBox.width + 50) {
          failures.push(
            "expected widened worktree width > default+50: widened=" +
              widenedWtBox.width +
              ", default=" +
              defaultWtBox.width,
          );
        }
        if (wtName.scrollWidth > wtName.clientWidth + 1) {
          failures.push(
            "expected full branch visible at 340px sidebar: scrollWidth=" +
              wtName.scrollWidth +
              " > clientWidth=" +
              wtName.clientWidth,
          );
        }
      } finally {
        if (prevSidebarWidth) {
          sidebarContainer.style.setProperty("--sw-sidebar-width", prevSidebarWidth);
        } else {
          sidebarContainer.style.removeProperty("--sw-sidebar-width");
        }
      }
    }
  }

  const teamCard102 = cards.find((c) => c.textContent.includes("小队协同编排与网关校验"));
  if (!teamCard102) {
    failures.push("missing team session 102 card");
  } else {
    const wt102 = teamCard102.querySelector(".exec-item__wt");
    const issue102 = teamCard102.querySelector(".exec-item__issue-id");
    if (!wt102 || !issue102) {
      failures.push("team session 102 missing worktree or issue element");
    } else {
      const wt102Box = wt102.getBoundingClientRect();
      const issue102Box = issue102.getBoundingClientRect();
      if (wt102Box.right > issue102Box.left - 5.5) {
        failures.push(
          "team session 102 worktree collides with #issue: wtRight=" +
            wt102Box.right +
            ", issueLeft=" +
            issue102Box.left,
        );
      }
    }
  }

  // 点击待确认卡片后角标与 .exec-item--attention 扫光消除
  press(attentionCard);
  await waitFor(() => !sidebar.querySelector(".exec-item--attention") || document.querySelector('[data-testid="react-crash"]'), "attention shimmer cleared");
  const crash = document.querySelector('[data-testid="react-crash"]');
  if (crash) {
    throw new Error("React crashed: " + crash.textContent);
  }
  if (!sidebar.isConnected) {
    throw new Error("sidebar detached! errors=" + runtimeErrors.join("; "));
  }
  if (execNavBtn.querySelector(".activity-bar__badge")) {
    failures.push("expected attention badge cleared after selecting attention card");
  }

  // 2. 左侧双折叠面板互斥切换
  const liveSidebar = document.querySelector(".sw-sidebar");
  const completedHead = await waitFor(() => liveSidebar.querySelector(".exec-panel__head--bottom"), "completed panel head");
  const topPanel = liveSidebar.querySelector(".exec-panel:not(.exec-panel--bottom)");
  const bottomPanel = liveSidebar.querySelector(".exec-panel--bottom");
  if (!topPanel.classList.contains("exec-panel--expanded") || !bottomPanel.classList.contains("exec-panel--collapsed")) {
    failures.push("initial dual-collapse panel focus unexpected");
  }
  press(completedHead);
  await waitFor(
    () => document.querySelector(".exec-panel--bottom")?.classList.contains("exec-panel--expanded"),
    "completed panel expanded (bottom=" + bottomPanel.className + ", connected=" + bottomPanel.isConnected + ", errs=" + runtimeErrors.join("|") + ")",
  );
  if (!topPanel.classList.contains("exec-panel--collapsed")) {
    failures.push("expected top panel collapsed when completed expanded");
  }
  const filterTrigger = topPanel.querySelector(".sw-status-select-trigger");
  filterTrigger.click();
  await waitFor(() => topPanel.classList.contains("exec-panel--expanded"), "top panel restored");
  if (!bottomPanel.classList.contains("exec-panel--collapsed")) {
    failures.push("expected bottom panel collapsed when top restored");
  }
  const selectPopup = await waitFor(
    () => document.querySelector(".sw-status-select-content"),
    "filter select popup",
  );
  const firstFilterOption = selectPopup.querySelector(".sw-status-select-item");
  firstFilterOption.click();
  await waitFor(
    () => filterTrigger.getAttribute("aria-expanded") === "false",
    "filter select popup closed",
  );

  // 3. All 项目点 + 弹出项目选择下拉 -> 选项目进入 SingleWindowDraftView 渲染 + 附件按钮
  const newBtn = await waitFor(() => liveSidebar.querySelector('button[aria-label="新建 Session"]'), "new session button");
  press(newBtn);
  const popover = await waitFor(() => document.querySelector(".sw-popover"), "all project picker popover");
  const firstProjectBtn = await waitFor(() => popover.querySelector(".sw-popover-list .sw-menu-item"), "project option");
  press(firstProjectBtn);
  const draftView = await waitFor(() => document.querySelector(".single-window-draft"), "draft view");
  await sleep(50);
  checkNoOverflow(draftView, "single-window-draft", failures);
  const draftAttachBtn = await waitFor(
    () => draftView.querySelector('button.agents-composer__attach[aria-label="添加附件"]'),
    "draft attach + button",
  );
  if (!draftAttachBtn.querySelector("svg")) {
    failures.push("draft attach button missing + icon");
  }

  // 切回已选中的会话 101 验证中区、右栏、Composer
  const session101Card = await waitFor(() => liveSidebar.querySelectorAll(".exec-item")[0], "session 101 card");
  press(session101Card);

  // 4. 中区 .exec-titlebar 纯标题行 + 多 Tab 栏切换 + 右侧固定 38px ExecutionRightRail 开合抽屉
  const titlebar = await waitFor(
    () => document.querySelector(".activity-keep-alive-host:not([hidden]) .exec-titlebar"),
    "exec titlebar",
  );
  await sleep(30);
  checkNoOverflow(titlebar, "exec-titlebar", failures);
  if (!titlebar.querySelector(".exec-titlebar__title") || !titlebar.querySelector(".exec-titlebar__issue-link")) {
    failures.push("exec-titlebar missing title or #issue link");
  }
  if (titlebar.textContent.includes("gpt-5.4")) {
    failures.push("exec-titlebar unexpectedly rendered model name");
  }

  const tabsTopbar = await waitFor(() => document.querySelector(".session-workspace-tabs__topbar"), "workspace tabs topbar");
  checkNoOverflow(tabsTopbar, "session-workspace-tabs__topbar", failures);
  const addToolBtn = await waitFor(() => document.querySelector(".session-workspace-tabs__add"), "add tool tab button");
  addToolBtn.click();
  const browserMenuItem = await waitFor(
    () => [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.includes("浏览器")),
    "new browser menuitem",
  );
  browserMenuItem.click();
  const browserTabBtn = await waitFor(
    () => document.querySelector('.session-workspace-tabs__closable-tab [role="tab"]'),
    "created browser tab",
  );
  await waitFor(() => browserTabBtn.getAttribute("aria-selected") === "true", "browser tab selected");
  const mainTabBtn = await waitFor(
    () => [...document.querySelectorAll(".session-workspace-tabs__tab")].find((el) => el.textContent.includes("主会话")),
    "primary main session tab",
  );
  press(mainTabBtn);
  await waitFor(() => mainTabBtn.getAttribute("aria-selected") === "true", "switched back to main tab");
  if (!browserTabBtn.isConnected) {
    failures.push("browser tab unexpectedly disappeared when switching back");
  }

  const rail = await waitFor(() => document.querySelector(".exec-right-rail"), "exec right rail");
  const railWidth = rail.getBoundingClientRect().width;
  if (Math.abs(railWidth - 38) > 0.5) {
    failures.push("expected exec-right-rail width 38px, got " + railWidth);
  }
  if (document.querySelector(".session-side-panel")) {
    failures.push("expected right drawer initially closed");
  }
  press(rail.querySelector('[data-rail-tab="issue"]'));
  const drawer = await waitFor(() => document.querySelector(".session-side-panel"), "opened right drawer");
  await waitFor(() => drawer.querySelector(".session-skill-receipts__item"), "skill receipts rendered");
  checkNoOverflow(drawer, "session-side-panel", failures);
  checkNoOverflow(document.querySelector(".agents-workspace"), "agents-workspace with drawer", failures);

  press(rail.querySelector('[data-rail-tab="changes"]'));
  await waitFor(
    () =>
      rail.querySelector('[data-rail-tab="changes"]')?.getAttribute("aria-pressed") === "true" &&
      !drawer.querySelector(".session-issue-panel") &&
      drawer.querySelector(".session-change-row"),
    "switched to changes drawer",
  );
  checkNoOverflow(drawer, "session-side-panel changes", failures);
  if (window.innerWidth >= 1000) {
    checkNoOverflow(document.querySelector(".agents-composer.rw-composer"), "rw-composer with drawer", failures);
  }
  press(rail.querySelector('[data-rail-tab="changes"]'));
  await waitFor(() => !document.querySelector(".session-side-panel"), "closed right drawer");

  // 5. AgentComposer 渲染 + 附件按钮与 4 格渐进信号柱推理等级触发器/下拉菜单
  const composer = await waitFor(() => document.querySelector(".agents-composer.rw-composer"), "unified composer");
  checkNoOverflow(composer, "rw-composer", failures);
  const attachBtn = composer.querySelector("button.agents-composer__attach");
  if (!attachBtn || !attachBtn.querySelector("svg")) {
    failures.push("composer missing + attachment button");
  }
  const effortTrigger = await waitFor(() => composer.querySelector("#agent-composer-effort"), "effort trigger");
  const triggerBars = effortTrigger.querySelectorAll(".effort-ico__bar");
  if (triggerBars.length !== 4) {
    failures.push("expected 4 signal bars in effort trigger, got " + triggerBars.length);
  }
  effortTrigger.click();
  const effortMenu = await waitFor(() => document.querySelector(".agents-composer__effort-menu"), "effort dropdown menu");
  checkNoOverflow(effortMenu, "effort dropdown menu", failures);
  const menuIcons = [...effortMenu.querySelectorAll(".effort-ico")];
  if (menuIcons.length !== 4 || !effortMenu.textContent.includes("极高")) {
    failures.push("expected 4 effort options including 极高, got icons=" + menuIcons.length);
  }
  const activeBarCounts = menuIcons.map((ico) => ico.querySelectorAll(".effort-ico__bar.is-active").length);
  if (activeBarCounts.join(",") !== "1,2,3,4") {
    failures.push("expected progressive active bars 1,2,3,4, got " + activeBarCounts.join(","));
  }

  return { failures, railWidth };
}

async function main() {
  for (const s of document.querySelectorAll("script")) s.remove();
  const root = createRoot(document.getElementById("root"));
  try {
    out.textContent = JSON.stringify(await runScenario(root));
  } catch (error) {
    out.textContent = JSON.stringify({
      failures: ["harness error: " + String(error && error.message).replace(/[<>&]/g, "_")],
    });
  } finally {
    document.head.replaceChildren();
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface ExecutionWorkbenchMeasurement {
  failures: string[];
  railWidth?: number;
}

describe("SingleWindow 执行工作区真实浏览器布局与核心交互验证", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__single-window-execution-workbench-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-exec-workbench-build-",
      moduleStubs: {
        "/command-client":
          "export async function invokeCommand(command, args) { return window.__invoke(command, args); }",
        "@tauri-apps/api/core":
          "export async function invoke(command, args) { return window.__invoke(command, args); } export function convertFileSrc(p) { return p; }",
        "@tauri-apps/api/event":
          "export async function listen() { return () => undefined; }",
        "@tauri-apps/plugin-dialog":
          "export async function open() { return null; } export async function save() { return null; }",
        "@tauri-apps/plugin-notification":
          "export async function isPermissionGranted() { return false; } export async function requestPermission() { return 'denied'; } export async function sendNotification() {} export async function removeActive() {}",
        "@tauri-apps/plugin-opener":
          "export async function openUrl() { return undefined; } export async function openPath() { return undefined; } export async function revealItemInDir() { return undefined; }",
        "@tauri-apps/plugin-clipboard-manager":
          "export async function writeText() { return undefined; }",
        "@tauri-apps/api/path":
          'export async function homeDir() { return "/Users/tester"; }',
        "@tauri-apps/api/window":
          "export function getCurrentWindow() { return { isFocused: async () => true, onFocusChanged: async () => () => undefined, isFullscreen: async () => false, onResized: async () => () => undefined, requestUserAttention: async () => undefined }; } export const UserAttentionType = { Critical: 'critical', Informational: 'informational' };",
      },
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  it("打包 CSS 包含银白扫光、减动效兼容、右窄栏与四格信号柱关键样式", () => {
    const sharedCss = loadAppStylesheets([
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/session-shell.css",
      "src/shared/styles/session-side-panel.css",
      "src/shared/styles/composer.css",
    ]);
    expect(sharedCss).toContain(".exec-titlebar");
    expect(sharedCss).toContain(".exec-right-rail");
    expect(assets.css).toContain("@keyframes execShimmerSweep");
    expect(assets.css).toContain(".exec-item--attention");
    expect(assets.css).toContain("prefers-reduced-motion");
    expect(assets.css).toContain(".exec-right-rail");
    expect(assets.css).toContain(".effort-ico");
    expect(assets.css).toContain(".composer-steer-bar");
  });

  const runViewport = (windowSize: string, tempPrefix: string, label: string) =>
    runChromeReactMeasurement<ExecutionWorkbenchMeasurement>({
      assets,
      tempPrefix,
      windowSize,
      label,
    });

  it(
    "常规视口（1280x800）完整跑通角标/扫光消退、双折叠、All新建、标题行/多Tab、38px右栏抽屉与统一Composer且零横向溢出",
    async () => {
      const result = await runViewport(
        "1280,800",
        "redwhisk-exec-wb-regular-",
        "execution workbench 1280x800",
      );
      expect(result.failures).toEqual([]);
      expect(result.railWidth).toBe(38);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "窄视口（780x720）下侧栏卡片、标题行、多Tab、38px右栏抽屉与统一Composer均零横向溢出",
    async () => {
      const result = await runViewport(
        "780,720",
        "redwhisk-exec-wb-narrow-",
        "execution workbench 780x720",
      );
      expect(result.failures).toEqual([]);
      expect(result.railWidth).toBe(38);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
