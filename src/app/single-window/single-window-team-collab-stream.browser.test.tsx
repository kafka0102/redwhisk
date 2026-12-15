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
const src = (path: string) => JSON.stringify(resolve(ROOT, "src", path));

const HARNESS_SOURCE = `
import { Component } from "react";
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { SingleWindowWorkbenchApp } from ${src("app/single-window/single-window-workbench-app")};

const runtimeErrors = [];
const consoleErrors = [];
const origConsoleError = console.error.bind(console);
console.error = (...args) => { consoleErrors.push(args.map(String).join(" ")); origConsoleError(...args); };
window.addEventListener("error", (e) => runtimeErrors.push("error: " + (e.message || e.error)));
window.addEventListener("unhandledrejection", (e) => runtimeErrors.push("rejection: " + (e.reason?.message || e.reason)));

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
  for (let i = 0; i < 120; i += 1) {
    const crash = document.querySelector('[data-testid="react-crash"]');
    if (crash) throw new Error("React crashed before " + label + ": " + crash.textContent);
    const val = read();
    if (val) return val;
    await sleep(5);
  }
  throw new Error("timeout waiting for " + label + " (errors=" + runtimeErrors.join("; ") + ")");
}

function press(el) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }));
  }
}

function setTextareaValue(textarea, value) {
  const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  desc.set.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function emitEvent(name, payload) {
  const set = window.__TAURI_LISTENERS__?.get(name);
  if (set) for (const cb of [...set]) cb({ event: name, payload });
}

function checkNoOverflow(el, label, failures) {
  if (!el) { failures.push(label + " missing"); return; }
  if (el.scrollWidth > el.clientWidth + 1) {
    failures.push(label + " overflow: scrollWidth=" + el.scrollWidth + " > clientWidth=" + el.clientWidth);
  }
}

const NOW = Date.now();
const PROJECT = {
  id: 1, name: "RedWhisk Alpha", repoPath: "/repo/alpha", worktreeLocation: "repo_sibling",
  worktreeSetupCommand: "", completionAction: "merge_to_base", prTarget: "issue_base",
  prDraft: false, confirmCompletionAction: false, createdAt: NOW - 900_000,
  lastOpenedAt: NOW - 10_000, hiddenInAll: false, pinnedAt: null,
  lastIssueActivityAt: NOW - 10_000, defaultWorkflowId: 1, codeWorkspaces: [],
};

const mkSession = (overrides) => ({
  sessionId: 201, projectId: 1, projectName: "RedWhisk Alpha", issueId: 12, issueNumber: 12,
  issueTitle: "小队流式协同与门禁联调", issueStatus: "running", issueSource: "local",
  issueExternalProvider: null, agentProfileId: 2, agentProfileName: "Claude Architect",
  workflowSkillName: null, canCompleteClean: false, canCompleteAgentCommit: false, title: null,
  agentType: "claude", displayMode: "json", status: "closed", attention: "none",
  isTurnRunning: false, workspaceMode: "worktree", workingDir: "/repo/alpha",
  workspacePath: "/repo/alpha-wt", originBranch: "main", targetBranch: "main",
  workspaceBranch: "feat/team-collab-stream", worktreeOwner: "redwhisk",
  logPath: "/tmp/s201.log", runtimeLogPath: null, latestOutput: null,
  lastActiveAt: NOW - 25_000, startedAt: NOW - 122_000, closedAt: NOW - 70_000, processingMs: 800,
  lastOutputAt: NOW - 70_000, startupModel: "claude-sonnet-4-6", tokenInput: 900, tokenOutput: 300,
  tokenCache: 0, providerSessionId: "prov-201", originalSessionUnavailableReason: null,
  sessionKind: "workflow_node", parentSessionId: null, workflowRunNodeId: "run:50:node:arch:attempt:1",
  ...overrides,
});

const MOCK_SESSIONS = [
  mkSession({ sessionId: 201 }),
  mkSession({
    sessionId: 202, agentProfileId: 1, agentProfileName: "Codex Runner", agentType: "codex",
    status: "running", isTurnRunning: true, closedAt: null, startupModel: "gpt-5.4",
    workflowRunNodeId: "run:50:node:impl:attempt:1",
  }),
  mkSession({
    sessionId: 203, agentProfileId: 2, agentProfileName: "Claude Reviewer", agentType: "claude",
    status: "closed", isTurnRunning: false, workflowRunNodeId: "run:50:node:review:attempt:1",
  }),
];

const mkNode = (nodeId, nodeOrder, name, status, overrides = {}) => ({
  id: nodeOrder, runId: 50, nodeId, nodeOrder, name, nodeType: "agent", status,
  attempt: 1, reworkCount: 0, maxReworks: 2, rejectToNodeId: "arch", requireConfirmAfter: false,
  reportMode: "structured", teamMemberId: 70 + nodeOrder, memberNameSnapshot: name,
  agentTypeSnapshot: nodeId === "impl" ? "codex" : "claude", sessionId: 200 + nodeOrder,
  gateDecision: null, gateReason: null, summary: null, gateResult: null,
  skipReason: null, waitingReason: null, startedAt: NOW - 122_000, finishedAt: null, updatedAt: NOW,
  ...overrides,
});

const MEMBERS = [
  { member: { id: 71, name: "架构师", abbr: "AR", avatarColor: "#0f766e" }, agentProfile: { id: 2, name: "Claude Architect", mode: "structured", agentType: "claude" } },
  { member: { id: 72, name: "开发者", abbr: "DV", avatarColor: "#2563eb" }, agentProfile: { id: 1, name: "Codex Runner", mode: "structured", agentType: "codex" } },
  { member: { id: 73, name: "审计官", abbr: "RV", avatarColor: "#7c3aed" }, agentProfile: { id: 2, name: "Claude Reviewer", mode: "structured", agentType: "claude" } },
];

let currentRun = {
  run: {
    id: 50, projectId: 1, issueId: 12, workflowDefinitionId: 1, teamId: 1,
    workflowNameSnapshot: "全栈协同交付流", teamNameSnapshot: "核心研发小队",
    snapshot: { execution: { members: MEMBERS }, overrides: [], skippedNodeIds: ["prep"], workspaceMode: "worktree", targetBranch: "main", worktreeSetupCommand: null, sourceContextSummary: null },
    status: "running", revision: 1, activeNodeId: "impl", anchorSessionId: 201, sourceSessionId: null,
    workspaceMode: "worktree", workspacePath: "/repo/alpha-wt", targetBranch: "main",
    startedAt: NOW - 130_000, finishedAt: null, updatedAt: NOW - 10_000,
  },
  nodes: [
    mkNode("arch", 1, "架构设计", "succeeded", {
      teamMemberId: 71, memberNameSnapshot: "架构师", sessionId: 201,
      startedAt: NOW - 122_000, finishedAt: NOW - 70_000,
      summary: "## 架构结论\\n已完成接口契约设计，请开发者跟进。",
      gateResult: { artifacts: ["src/app/single-window/single-window-workbench-app.tsx", "diff:src/features/agents/workflow-run/team-collab-overview-panel.tsx", "https://github.com/redwhisk/app/pull/519"] },
    }),
    mkNode("impl", 2, "代码实现", "running", {
      teamMemberId: 72, memberNameSnapshot: "开发者", sessionId: 202, startedAt: NOW - 60_000,
    }),
    mkNode("review", 3, "最终审查", "pending", {
      teamMemberId: 73, memberNameSnapshot: "审计官", sessionId: 203, attempt: 0, startedAt: null,
    }),
  ],
};

let currentEvents = [
  { seq: 1, runId: 50, issueId: 12, projectId: 1, nodeId: "prep", eventType: "node_skipped", attempt: 1, reworkCount: 0, payload: { skipReason: "disabled_in_template" }, createdAt: NOW - 125_000 },
  { seq: 2, runId: 50, issueId: 12, projectId: 1, nodeId: "arch", eventType: "node_started", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW - 122_000 },
  { seq: 3, runId: 50, issueId: 12, projectId: 1, nodeId: "arch", eventType: "user_steer", attempt: 1, reworkCount: 0, payload: { message: "请补充产物链接格式", targetMemberName: "架构师", deliveryMode: "steered", deliveredAt: NOW - 100_000 }, createdAt: NOW - 100_000 },
  { seq: 4, runId: 50, issueId: 12, projectId: 1, nodeId: "arch", eventType: "node_succeeded", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW - 70_000 },
  { seq: 5, runId: 50, issueId: 12, projectId: 1, nodeId: "impl", eventType: "node_started", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW - 60_000 },
];

const invokeCalls = [];
let resolvePendingSteer = null;

const STATIC_INVOKE = {
  initialize_local_data: { projects: [PROJECT], orphanedProjects: [] },
  list_projects: { projects: [PROJECT] },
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
    models: [{ modelId: "gpt-5.4", displayName: "GPT-5.4", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high"] }],
    isReadOnly: false,
    capabilities: { modelTypeLabel: "Codex", canShowModel: true, supportsModelSwitching: true, supportsReasoningEffort: true, supportsModes: false, supportsTuiResume: true },
  },
  list_agent_modes: { currentModeId: null, availableModes: [] },
  list_agent_slash_commands: { commands: [], availability: "ready" },
  list_agent_skills: { skills: [], globalStatus: "ready", projectStatus: "ready", lastError: null },
  get_last_used_agent_launch: { agentProfileId: 1, modelId: "gpt-5.4" },
  get_project_git_branches: { currentBranch: "main", localBranches: ["main", "feat/team-collab-stream"] },
  get_project_worktree_changes: { files: [{ filePath: "src/features/agents/workflow-run/team-collab-overview-panel.tsx", oldPath: null, fileName: "team-collab-overview-panel.tsx", kind: "modified", status: "M", additions: 10, deletions: 2, isBinary: false, contentHash: "h1", metadataSignature: "m1" }], signature: "sig-1", branchSync: null },
  get_project_worktree_commit_history: { commits: [], signature: "c-1", isWorktree: true, baseBranch: "main", hasMore: false },
  get_project_worktree_file_tree: { nodes: [{ id: "src", name: "src", path: "src", kind: "directory", isIgnored: false }], signature: "f-1" },
  list_saved_agent_skills: { skills: [] },
  list_session_skill_receipts: { receipts: [] },
  read_agent_session_terminal: { chunks: [], nextSeq: 0, isAlive: false },
  stat_project_worktree_file: { filePath: "src/app/single-window/single-window-workbench-app.tsx", sizeBytes: 128, modifiedAt: NOW },
  list_issues: {
    issues: [{
      id: 12, number: 12, projectId: 1, title: "小队流式协同与门禁联调", description: "描述",
      attachments: [], labels: [], status: "running", linkedSessionId: 201,
      linkedSessionStatus: "running", linkedSessionAttention: "none",
      linkedSessionLogPath: "/tmp/s201.log", linkedSessionLatestOutput: null,
      linkedSessionAgentProfileId: 2, linkedSessionDisplayMode: "json",
      linkedSessionProviderSessionId: "prov-201", linkedSessionAgentType: "claude",
      createdAt: NOW - 130_000, updatedAt: NOW - 10_000, statusChangedAt: NOW - 10_000,
      source: "local", provider: null, externalNumber: null, remoteState: null,
      remoteLabels: [], syncStatus: "synced", remoteClosedWhileRunning: false,
      remoteReopened: false, pullRequestUrl: null,
    }],
    statusTotals: { planning: 0, backlog: 0, running: 1, review: 0, blocked: 0, completed: 0, cancelled: 0 },
  },
  get_project_issue_source_settings: {
    projectId: 1, issueSourceMode: "local", issueDisplayMode: "board", issueSyncScope: "all_open",
    issueSyncLabel: null, issueSyncEnabled: false, issueSyncIntervalSeconds: 300,
    issueWritebackCloseOnComplete: true, issueWritebackCloseOnPrMerge: true,
    issueWritebackComment: true, issueCreateSource: "local", localIssueCount: 1, remoteIssueCount: 0, connection: null,
  },
  get_issue_summary: { issueId: 12, title: "小队流式协同与门禁联调", description: "描述", labels: [], status: "running", updatedAt: NOW - 1000 },
  get_project_icon: { projectId: 1, dataUri: null },
};

window.__invoke = async (command, args) => {
  invokeCalls.push({ command, args });
  if (command === "list_agent_profile_models") return STATIC_INVOKE.list_agent_models;
  if (command in STATIC_INVOKE) return STATIC_INVOKE[command];
  switch (command) {
    case "list_workflow_runs":
      return { runs: [structuredClone(currentRun)] };
    case "list_workflow_run_events":
      return { events: structuredClone(currentEvents) };
    case "read_agent_timeline": {
      const sid = args?.input?.sessionId;
      if (sid === 201) {
        return {
          items: [
            { item: { type: "user_message", text: "请设计多 Agent 协作流架构" }, turnId: "t-arch" },
            { item: { type: "reasoning", text: "梳理事件流合并策略", durationMs: 240 }, turnId: "t-arch" },
            { item: { type: "tool_call", callId: "c-arch", name: "Read", detail: { type: "read", path: "src/shared/commands/workflow-run-commands.ts" }, status: "completed" }, turnId: "t-arch" },
            { item: { type: "user_message", text: "请补充产物链接格式" }, turnId: "t-arch" },
            { item: { type: "assistant_message", text: "已完成架构方案并补充产物协议。" }, turnId: "t-arch" },
          ],
          effort: null, model: "claude-sonnet-4-6", pendingPermissions: [],
        };
      }
      if (sid === 202) {
        return {
          items: [{ item: { type: "user_message", text: "实现流式面板与插话回执" }, turnId: "t-impl" }],
          effort: null, model: "gpt-5.4", pendingPermissions: [],
        };
      }
      return { items: [], effort: null, model: null, pendingPermissions: [] };
    }
    case "steer_workflow_run_node": {
      const msg = args?.input?.message ?? "";
      return new Promise((resolve) => {
        resolvePendingSteer = () => {
          const evt = {
            seq: 10, runId: 50, issueId: 12, projectId: 1, nodeId: "impl",
            eventType: "user_steer", attempt: 1, reworkCount: 0,
            payload: { message: msg, targetMemberName: "开发者", deliveryMode: "steered", deliveredAt: Date.now() },
            createdAt: Date.now(),
          };
          currentEvents = [...currentEvents, evt];
          resolve({ event: evt, deliveryMode: "steered" });
          emitEvent("workflow-progress-event", evt);
        };
      });
    }
    case "read_project_worktree_file":
      return {
        filePath: args?.input?.filePath ?? "unknown", language: "typescript",
        content: "// single-window-workbench-app mock file content\\nexport const WORKBENCH_READY = true;",
        modifiedAt: NOW, sizeBytes: 84, isBinary: false, isTooLarge: false, previewKind: null, previewBytesBase64: "",
      };
    case "read_project_worktree_diff":
      return {
        filePath: args?.input?.filePath ?? "unknown", oldPath: null, kind: "modified", language: "typescript",
        originalContent: "const prev = 1;", modifiedContent: "const next = 2;",
        isBinary: false, isTooLarge: false, previewKind: null, originalPreviewBytesBase64: "", modifiedPreviewBytesBase64: "",
      };
    default:
      return {};
  }
};

async function runScenario(root) {
  const failures = [];
  root.render(
    <HarnessErrorBoundary>
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>
    </HarnessErrorBoundary>,
  );

  // 1. 进入「执行」视图，选中 Team Workflow Run 卡片并校验默认进入「小队协作」Tab 与评论流布局
  const execNavBtn = await waitFor(() => document.querySelector('.activity-bar__button[aria-label="执行"]'), "exec nav");
  press(execNavBtn);
  const teamCard = await waitFor(
    () => [...document.querySelectorAll(".sw-sidebar .exec-item")].find((el) => el.textContent.includes("小队流式协同与门禁联调")),
    "team workflow card",
  );
  press(teamCard);

  const collabTabBtn = await waitFor(
    () => [...document.querySelectorAll('.session-workspace-tabs__tab[role="tab"]')].find((el) => el.textContent.includes("小队协作")),
    "team collab tab",
  );
  await waitFor(() => collabTabBtn.getAttribute("aria-selected") === "true", "team collab default selected");

  const archSlot = await waitFor(() => document.querySelector('article[data-node-id="arch"]'), "arch member slot");
  const implSlot = await waitFor(() => document.querySelector('article[data-node-id="impl"]'), "impl member slot");
  const engineRow = await waitFor(() => document.querySelector(".tf-engine-row"), "1-line engine handoff row");
  if (!engineRow.textContent.includes("已跳过")) failures.push("expected engine row skipped summary");

  const archAvatar = archSlot.querySelector(".tf-avatar");
  if (!archAvatar || archAvatar.querySelector("span")?.textContent.trim() !== "AR") failures.push("arch avatar abbr mismatch");
  if (archAvatar?.style.getPropertyValue("--tf-avatar-bg") !== "#0f766e") failures.push("arch avatar bg mismatch");
  if (!archSlot.querySelector(".tf-avatar__dot--done")) failures.push("arch missing done status dot");
  if (!implSlot.querySelector(".tf-avatar__dot--live")) failures.push("impl missing live status dot");

  const archFoldBtn = archSlot.querySelector(".tf-fold-bar");
  if (!archFoldBtn || archFoldBtn.getAttribute("aria-expanded") !== "false") failures.push("arch expected folded by default");
  if (!archSlot.querySelector(".tf-conclusion")?.textContent.includes("已完成接口契约设计")) failures.push("arch markdown conclusion missing");
  if (archSlot.querySelectorAll(".tf-artifact-chip").length !== 3) failures.push("expected 3 artifact chips (file, diff, pr)");
  if (!archSlot.querySelector(".tf-log-btn")) failures.push("arch missing open member tab button");

  // 2. 点击已完成节点折叠条，触发 read_agent_timeline 并原地展开（含绿色 .tf-step--steer），再收起
  press(archFoldBtn);
  const steerStep = await waitFor(() => archSlot.querySelector(".tf-folded-body .tf-step--steer"), "expanded steer step");
  if (!steerStep.textContent.includes("请补充产物链接格式")) failures.push("steer step text mismatch");
  if (!invokeCalls.some((c) => c.command === "read_agent_timeline" && c.args?.input?.sessionId === 201)) {
    failures.push("expected read_agent_timeline invoked for session 201");
  }
  press(archFoldBtn);
  await waitFor(() => archFoldBtn.getAttribute("aria-expanded") === "false" && !archSlot.querySelector(".tf-folded-body"), "arch re-collapsed");

  // 3. 运行中节点实时流 + 底部 Composer 插话「正在送达 -> ✓ 开发者 已读取」
  await waitFor(
    () => implSlot.querySelector(".tf-live-trace") && (window.__TAURI_LISTENERS__?.get("agent-session-stream-event")?.size ?? 0) > 0,
    "impl live trace and stream subscription",
  );
  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 1, epoch: "e1", event: { type: "turn_started", turnId: "t-impl" } });
  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 2, epoch: "e1", event: { type: "timeline", seq: 2, timestamp: NOW, turnId: "t-impl", item: { type: "reasoning", text: "分析协作流状态机边界", durationMs: 180 } } });
  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 3, epoch: "e1", event: { type: "timeline", seq: 3, timestamp: NOW + 50, turnId: "t-impl", item: { type: "tool_call", callId: "tc-1", name: "Bash", detail: { type: "shell", command: "pnpm test" }, status: "running" } } });
  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 4, epoch: "e1", event: { type: "timeline", seq: 4, timestamp: NOW + 100, turnId: "t-impl", item: { type: "assistant_message", text: "正在生成实时草稿输出内容。" } } });

  await waitFor(
    () => implSlot.querySelector(".tf-step--thinking") && implSlot.querySelector(".tf-step--tool") && implSlot.querySelector(".tf-stream-draft"),
    "live reasoning, tool and stream draft",
  );

  const steerBar = await waitFor(() => document.querySelector(".tf-composer .composer-steer-bar"), "composer steer bar");
  if (!steerBar.textContent.includes("插话给 开发者")) failures.push("composer steer bar target mismatch: " + steerBar.textContent);

  const textarea = document.querySelector(".tf-composer textarea");
  setTextareaValue(textarea, "请顺便补充横向溢出校验");
  const sendBtn = await waitFor(() => {
    const btn = document.querySelector('.tf-composer button[aria-label="发送消息"]');
    return btn && !btn.disabled ? btn : null;
  }, "enabled steer send button");
  press(sendBtn);

  const deliveringReceipt = await waitFor(() => document.querySelector(".tf-receipt--delivering"), "delivering steer receipt");
  if (!deliveringReceipt.textContent.includes("正在送达 开发者")) failures.push("delivering text mismatch");
  if (typeof resolvePendingSteer !== "function") throw new Error("steer_workflow_run_node was not invoked");
  resolvePendingSteer();

  const deliveredReceipt = await waitFor(
    () => [...document.querySelectorAll(".tf-receipt--delivered")].find((el) => el.textContent.includes("✓ 开发者 已读取")),
    "delivered steer receipt",
  );

  // 4. 运行中节点自动折叠并迁移到 waiting_approval，以及 failed 节点对称三动作门禁
  currentRun = {
    ...currentRun,
    run: { ...currentRun.run, status: "waiting_approval", activeNodeId: "impl", updatedAt: NOW + 200 },
    nodes: currentRun.nodes.map((node) =>
      node.nodeId === "impl"
        ? { ...node, status: "waiting_approval", waitingReason: "require_confirm_after", gateReason: "请确认代码实现", finishedAt: NOW + 200, summary: "代码实现待审批" }
        : node,
    ),
  };
  emitEvent("workflow-node-updated", { projectId: 1, issueId: 12, runId: 50, nodeId: "impl", status: "waiting_approval", attempt: 1, sessionId: 202 });
  emitEvent("workflow-run-updated", { projectId: 1, issueId: 12, runId: 50, status: "waiting_approval", activeNodeId: "impl", anchorSessionId: 201 });

  await waitFor(() => {
    const slot = document.querySelector('article[data-node-id="impl"]');
    return slot?.getAttribute("data-slot-phase") === "gate" && !slot.querySelector(".tf-live-trace") && slot.querySelector(".tf-fold-bar");
  }, "impl auto-folded on waiting_approval");

  const implGateBtns = [...document.querySelectorAll('article[data-node-id="impl"] .wf-node-card__actions button')].map((b) => b.textContent.trim());
  for (const label of ["批准继续", "退回上游…", "补充重跑…", "在 Tab 打开会话 →"]) {
    if (!implGateBtns.some((t) => t.includes(label))) failures.push("waiting_approval missing gate action: " + label);
  }

  currentRun = {
    ...currentRun,
    run: { ...currentRun.run, status: "failed", activeNodeId: "review", updatedAt: NOW + 400 },
    nodes: currentRun.nodes.map((node) => {
      if (node.nodeId === "impl") return { ...node, status: "succeeded", gateDecision: "approve" };
      if (node.nodeId === "review") return { ...node, status: "failed", attempt: 1, startedAt: NOW + 250, finishedAt: NOW + 400, waitingReason: "agent_fail", gateReason: "单测断言未通过", summary: "审查发现阻断项" };
      return node;
    }),
  };
  currentEvents = [...currentEvents, { seq: 11, runId: 50, issueId: 12, projectId: 1, nodeId: "review", eventType: "node_failed", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW + 400 }];
  emitEvent("workflow-node-updated", { projectId: 1, issueId: 12, runId: 50, nodeId: "review", status: "failed", attempt: 1, sessionId: 203 });
  emitEvent("workflow-run-updated", { projectId: 1, issueId: 12, runId: 50, status: "failed", activeNodeId: "review", anchorSessionId: 201 });

  const reviewGateSlot = await waitFor(() => {
    const slot = document.querySelector('article[data-node-id="review"][data-slot-phase="gate"]');
    return slot?.querySelector(".wf-node-card__actions") ? slot : null;
  }, "failed review gate slot");
  if (!reviewGateSlot.classList.contains("tf-row--gate")) failures.push("failed slot missing tf-row--gate");
  if (!reviewGateSlot.querySelector(".wf-node-card__alert")?.textContent.includes("单测断言未通过")) failures.push("failed gate reason missing");
  const reviewGateBtns = [...reviewGateSlot.querySelectorAll(".wf-node-card__actions button")].map((b) => b.textContent.trim());
  for (const label of ["批准继续", "退回上游…", "补充重跑…", "在 Tab 打开会话 →"]) {
    if (!reviewGateBtns.some((t) => t.includes(label))) failures.push("failed gate missing action: " + label);
  }

  // 5. 点击 📄 打开 member:202 Tab、产物卡跳 file / changes Tab、PR 跳 openUrl 且零溢出/零异常
  press(document.querySelector('article[data-node-id="impl"] .tf-log-btn'));
  const memberTabBtn = await waitFor(
    () => [...document.querySelectorAll('.session-workspace-tabs__tab[role="tab"]')].find((el) => el.textContent.includes("开发者")),
    "member:202 tab",
  );
  await waitFor(() => memberTabBtn.getAttribute("aria-selected") === "true", "member tab selected");
  press(collabTabBtn);
  await waitFor(() => collabTabBtn.getAttribute("aria-selected") === "true", "returned to team collab tab");

  const chips = [...document.querySelectorAll('article[data-node-id="arch"] .tf-artifact-chip')];
  press(chips.find((c) => c.textContent.includes("single-window-workbench-app.tsx")));
  const fileTabBtn = await waitFor(
    () => [...document.querySelectorAll('.session-workspace-tabs__tab[role="tab"]')].find((el) => el.textContent.includes("single-window-workbench-app.tsx")),
    "file artifact tab",
  );
  await waitFor(() => fileTabBtn.getAttribute("aria-selected") === "true", "file tab selected");
  await waitFor(() => document.querySelector('[data-testid="mock-monaco-editor"]')?.textContent.includes("WORKBENCH_READY"), "file content loaded");
  if (!invokeCalls.some((c) => c.command === "read_project_worktree_file")) failures.push("expected read_project_worktree_file call");

  press(collabTabBtn);
  await waitFor(() => collabTabBtn.getAttribute("aria-selected") === "true", "returned to team collab tab before diff");
  press(chips.find((c) => c.textContent.includes("team-collab-overview-panel.tsx")));
  const diffTabBtn = await waitFor(
    () => [...document.querySelectorAll('.session-workspace-tabs__tab[role="tab"]')].find((el) => el.textContent.includes("变更") || el.textContent.includes("team-collab-overview-panel.tsx")),
    "diff artifact tab",
  );
  await waitFor(() => diffTabBtn.getAttribute("aria-selected") === "true", "diff tab selected");
  await waitFor(() => document.querySelector('[data-testid="mock-monaco-diff"]')?.textContent.includes("const next = 2;"), "diff content loaded");
  if (!invokeCalls.some((c) => c.command === "read_project_worktree_diff")) failures.push("expected read_project_worktree_diff call");

  press(collabTabBtn);
  await waitFor(() => collabTabBtn.getAttribute("aria-selected") === "true", "returned to team collab tab before pr");
  press(chips.find((c) => c.textContent.includes("PR #519")));
  await waitFor(() => window.__OPENED_URLS__?.includes("https://github.com/redwhisk/app/pull/519"), "PR openUrl called");

  checkNoOverflow(document.documentElement, "documentElement", failures);
  checkNoOverflow(document.querySelector(".team-feed"), "team-feed", failures);
  checkNoOverflow(document.querySelector(".tf-composer"), "tf-composer", failures);
  if (runtimeErrors.length > 0) failures.push("runtimeErrors: " + runtimeErrors.join(" | "));
  if (consoleErrors.length > 0) failures.push("consoleErrors: " + consoleErrors.join(" | "));
  return { failures, openedUrls: window.__OPENED_URLS__ ?? [] };
}

async function main() {
  for (const s of document.querySelectorAll("script")) s.remove();
  const root = createRoot(document.getElementById("root"));
  try {
    out.textContent = JSON.stringify(await runScenario(root));
  } catch (error) {
    out.textContent = JSON.stringify({ failures: ["harness error: " + String(error?.message || error).replace(/[<>&]/g, "_")] });
  } finally {
    document.head.replaceChildren();
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface TeamCollabBrowserResult {
  failures: string[];
  openedUrls?: string[];
}

describe("SingleWindow 小队协作流真实 Chromium 交互验证", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__single-window-team-collab-stream-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-team-collab-build-",
      moduleStubs: {
        "/command-client":
          "export async function invokeCommand(command, args) { return window.__invoke(command, args); }",
        "@tauri-apps/api/core":
          "export async function invoke(command, args) { return window.__invoke(command, args); } export function convertFileSrc(p) { return p; }",
        "@tauri-apps/api/event":
          "export async function listen(name, cb) { const map = (window.__TAURI_LISTENERS__ = window.__TAURI_LISTENERS__ || new Map()); if (!map.has(name)) map.set(name, new Set()); const set = map.get(name); set.add(cb); return () => { set.delete(cb); }; }",
        "@tauri-apps/plugin-dialog":
          "export async function open() { return null; } export async function save() { return null; }",
        "@tauri-apps/plugin-notification":
          "export async function isPermissionGranted() { return false; } export async function requestPermission() { return 'denied'; } export async function sendNotification() {} export async function removeActive() {}",
        "@tauri-apps/plugin-opener":
          "export async function openUrl(url) { window.__OPENED_URLS__ = window.__OPENED_URLS__ || []; window.__OPENED_URLS__.push(url); } export async function openPath() { return undefined; } export async function revealItemInDir() { return undefined; }",
        "@tauri-apps/plugin-clipboard-manager":
          "export async function writeText() { return undefined; }",
        "@tauri-apps/api/path":
          'export async function homeDir() { return "/Users/tester"; }',
        "@tauri-apps/api/window":
          "export function getCurrentWindow() { return { isFocused: async () => true, onFocusChanged: async () => () => undefined, isFullscreen: async () => false, onResized: async () => () => undefined, requestUserAttention: async () => undefined }; } export const UserAttentionType = { Critical: 'critical', Informational: 'informational' };",
        "/use-monaco-editor-ready":
          "export function useMonacoEditorReady() { return true; }",
        "@monaco-editor/react":
          'import { createElement } from "react"; export function Editor({ value }) { return createElement("pre", { "data-testid": "mock-monaco-editor" }, value ?? ""); } export function DiffEditor({ original, modified }) { return createElement("pre", { "data-testid": "mock-monaco-diff" }, String(original ?? "") + "\\n---\\n" + String(modified ?? "")); } export const loader = { config() {} };',
      },
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  it("打包 CSS 包含小队协作流与插话条关键样式", () => {
    const sharedCss = loadAppStylesheets(["src/shared/styles/composer.css"]);
    expect(sharedCss).toContain(".composer-steer-bar");
    expect(assets.css).toContain(".tf-fold-bar");
    expect(assets.css).toContain(".tf-live-trace");
    expect(assets.css).toContain(".tf-engine-row");
    expect(assets.css).toContain(".tf-receipt--delivered");
    expect(assets.css).toContain(".composer-steer-bar");
  });

  it(
    "完整跑通评论流布局、折叠展开、实时流与插话回执、自动折叠与门禁、跨Tab与外链跳转且零异常",
    async () => {
      const result = await runChromeReactMeasurement<TeamCollabBrowserResult>({
        assets,
        tempPrefix: "redwhisk-team-collab-run-",
        windowSize: "1280,860",
        label: "team collab stream 1280x860",
        beforeScript:
          "window.requestAnimationFrame = (cb) => window.setTimeout(() => cb(performance.now()), 16); window.cancelAnimationFrame = (id) => window.clearTimeout(id);",
      });
      expect(result.failures).toEqual([]);
      expect(result.openedUrls).toEqual([
        "https://github.com/redwhisk/app/pull/519",
      ]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
