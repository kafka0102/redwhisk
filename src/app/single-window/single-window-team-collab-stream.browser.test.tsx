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
  for (let i = 0; i < 160; i += 1) {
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

const PNG_1X1_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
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

let currentSessions = [
  mkSession({ sessionId: 201 }),
  mkSession({
    sessionId: 204, agentProfileId: 2, agentProfileName: "Claude PM", agentType: "claude",
    status: "running", isTurnRunning: false, closedAt: null,
    workflowRunNodeId: "run:50:node:clarify:attempt:1",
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
  { member: { id: 74, name: "产品经理", abbr: "PM", avatarColor: "#d97706" }, agentProfile: { id: 2, name: "Claude Architect", mode: "structured", agentType: "claude" } },
  { member: { id: 72, name: "开发者", abbr: "DV", avatarColor: "#2563eb" }, agentProfile: { id: 1, name: "Codex Runner", mode: "structured", agentType: "codex" } },
  { member: { id: 73, name: "审计官", abbr: "RV", avatarColor: "#7c3aed" }, agentProfile: { id: 2, name: "Claude Reviewer", mode: "structured", agentType: "claude" } },
];

let currentRun = {
  run: {
    id: 50, projectId: 1, issueId: 12, workflowDefinitionId: 1, teamId: 1,
    workflowNameSnapshot: "全栈协同交付流", teamNameSnapshot: "核心研发小队",
    snapshot: { execution: { members: MEMBERS }, overrides: [], skippedNodeIds: ["prep"], workspaceMode: "worktree", targetBranch: "main", worktreeSetupCommand: null, sourceContextSummary: null },
    status: "running", revision: 1, activeNodeId: "clarify", anchorSessionId: 201, sourceSessionId: null,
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
    mkNode("clarify", 2, "需求澄清", "running", {
      nodeType: "interactive", teamMemberId: 74, memberNameSnapshot: "产品经理", sessionId: 204,
      startedAt: NOW - 65_000,
    }),
    mkNode("impl", 3, "代码实现", "pending", {
      teamMemberId: 72, memberNameSnapshot: "开发者", sessionId: null, attempt: 0, startedAt: null,
    }),
    mkNode("review", 4, "最终审查", "pending", {
      teamMemberId: 73, memberNameSnapshot: "审计官", sessionId: 203, attempt: 0, startedAt: null,
    }),
    mkNode("hidden-test", 5, "集成测试", "skipped", {
      nodeType: "script", skipReason: "disabled_in_template", sessionId: null, attempt: 0, startedAt: null,
    }),
  ],
};

let currentEvents = [
  { seq: 1, runId: 50, issueId: 12, projectId: 1, nodeId: "prep", eventType: "node_skipped", attempt: 1, reworkCount: 0, payload: { skipReason: "skipped_at_launch" }, createdAt: NOW - 125_000 },
  { seq: 2, runId: 50, issueId: 12, projectId: 1, nodeId: "hidden-test", eventType: "node_skipped", attempt: 0, reworkCount: 0, payload: { skipReason: "disabled_in_template" }, createdAt: NOW - 124_000 },
  { seq: 3, runId: 50, issueId: 12, projectId: 1, nodeId: "arch", eventType: "node_started", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW - 122_000 },
  { seq: 4, runId: 50, issueId: 12, projectId: 1, nodeId: "arch", eventType: "user_steer", attempt: 1, reworkCount: 0, payload: { message: "请补充产物链接格式", targetMemberName: "架构师", deliveryMode: "steered", deliveredAt: NOW - 100_000 }, createdAt: NOW - 100_000 },
  { seq: 5, runId: 50, issueId: 12, projectId: 1, nodeId: "arch", eventType: "node_succeeded", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW - 70_000 },
  { seq: 6, runId: 50, issueId: 12, projectId: 1, nodeId: "clarify", eventType: "node_started", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW - 65_000 },
];

const timeline202Items = [
  {
    item: {
      type: "user_message",
      text: "Issue #12: 小队流式协同与门禁联调\\n\\nDescription:\\n首张用户卡正文\\n\\nWorkflow step instruction:\\n实现指令",
    },
    turnId: "t-impl",
  },
  {
    item: {
      type: "assistant_message",
      text: "已接手代码实现，准备输出。",
    },
    turnId: "t-impl",
  },
];

const invokeCalls = [];
let resolvePendingSteer = null;

const STATIC_INVOKE = {
  initialize_local_data: { projects: [PROJECT], orphanedProjects: [] },
  list_projects: { projects: [PROJECT] },
  get_user_profile: { id: 1, name: "余建佳", avatarPath: "/tmp/user-avatar.png" },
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
  get_skill_usage_ranking: { scene: "session_composer", recentUsage: [], teamRoleSkills: [] },
  get_last_used_agent_launch: { agentProfileId: 1, modelId: "gpt-5.4" },
  get_project_git_branches: { currentBranch: "main", localBranches: ["main", "feat/team-collab-stream"] },
  get_project_worktree_changes: { files: [{ filePath: "src/features/agents/workflow-run/team-collab-overview-panel.tsx", oldPath: null, fileName: "team-collab-overview-panel.tsx", kind: "modified", status: "M", additions: 10, deletions: 2, isBinary: false, contentHash: "h1", metadataSignature: "m1" }], signature: "sig-1", branchSync: null },
  get_project_worktree_commit_history: { commits: [], signature: "c-1", isWorktree: true, baseBranch: "main", hasMore: false },
  get_project_worktree_file_tree: { nodes: [{ id: "src", name: "src", path: "src", kind: "directory", isIgnored: false }], signature: "f-1" },
  list_saved_agent_skills: { skills: [] },
  list_session_skill_receipts: { receipts: [] },
  list_workflow_plan_revisions: { revisions: [] },
  list_child_issues: { issues: [] },
  get_workflow_run_telemetry_and_eval: { runId: 50, telemetry: [], eval: null },
  read_agent_session_terminal: { chunks: [], nextSeq: 0, isAlive: false },
  stat_project_worktree_file: { exists: true, isFile: true, filePath: "src/app/single-window/single-window-workbench-app.tsx", sizeBytes: 128, modifiedAt: NOW },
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
    case "list_agent_sessions":
      return { sessions: structuredClone(currentSessions) };
    case "list_workflow_runs":
      return { runs: [structuredClone(currentRun)] };
    case "list_workflow_run_events":
      return { events: structuredClone(currentEvents) };
    case "read_agent_timeline": {
      const sid = args?.input?.sessionId;
      if (sid === 201) {
        return {
          items: [
            {
              item: {
                type: "user_message",
                text: "Issue #12: 小队流式协同与门禁联调\\n\\nDescription:\\n首张用户卡正文\\n\\nWorkflow step instruction:\\n仅供成员内部指令，不应出现在用户卡\\n\\nWhen finished, you MUST submit your result via the gate tool.",
              },
              turnId: "t-arch",
            },
            { item: { type: "assistant_message", text: "已接收需求，正在整理核心接口契约。" }, turnId: "t-arch" },
            { item: { type: "reasoning", text: "梳理事件流合并策略", durationMs: 240 }, turnId: "t-arch" },
            { item: { type: "tool_call", callId: "c-arch", name: "Read", detail: { type: "read", path: "src/shared/commands/workflow-run-commands.ts" }, status: "completed" }, turnId: "t-arch" },
            { item: { type: "user_message", text: "请补充产物链接格式" }, turnId: "t-arch" },
            { item: { type: "assistant_message", text: "已完成架构方案并补充产物协议。" }, turnId: "t-arch" },
          ],
          effort: null, model: "claude-sonnet-4-6", pendingPermissions: [],
        };
      }
      if (sid === 204) {
        return {
          items: [
            {
              item: {
                type: "user_message",
                text: "Issue #12: 小队流式协同与门禁联调\\n\\nDescription:\\n首张用户卡正文\\n\\nWorkflow step instruction:\\n澄清交互指令",
              },
              turnId: "t-clarify",
            },
            { item: { type: "assistant_message", text: "已完成需求澄清，等待用户确认进入实现。" }, turnId: "t-clarify" },
          ],
          effort: null, model: "claude-sonnet-4-6", pendingPermissions: [],
        };
      }
      if (sid === 202) {
        return {
          items: structuredClone(timeline202Items),
          effort: null, model: "gpt-5.4", pendingPermissions: [],
        };
      }
      return { items: [], effort: null, model: null, pendingPermissions: [] };
    }
    case "complete_workflow_interactive_node": {
      const finishedAt = Date.now();
      currentRun = {
        ...currentRun,
        run: { ...currentRun.run, activeNodeId: "impl", updatedAt: finishedAt },
        nodes: currentRun.nodes.map((node) => {
          if (node.nodeId === "clarify") {
            return { ...node, status: "succeeded", finishedAt, summary: "已完成需求澄清，确认流式交互规范。" };
          }
          if (node.nodeId === "impl") {
            return { ...node, status: "running", attempt: 1, sessionId: 202, startedAt: finishedAt + 5 };
          }
          return node;
        }),
      };
      currentSessions = [
        ...currentSessions.map((s) =>
          s.sessionId === 204 ? { ...s, status: "closed", isTurnRunning: false, closedAt: finishedAt } : s,
        ),
        mkSession({
          sessionId: 202, agentProfileId: 1, agentProfileName: "Codex Runner", agentType: "codex",
          status: "running", isTurnRunning: false, closedAt: null, startupModel: "gpt-5.4",
          workflowRunNodeId: "run:50:node:impl:attempt:1",
        }),
      ];
      const evtDone = {
        seq: 7, runId: 50, issueId: 12, projectId: 1, nodeId: "clarify",
        eventType: "node_succeeded", attempt: 1, reworkCount: 0, payload: {}, createdAt: finishedAt,
      };
      const evtStart = {
        seq: 8, runId: 50, issueId: 12, projectId: 1, nodeId: "impl",
        eventType: "node_started", attempt: 1, reworkCount: 0, payload: {}, createdAt: finishedAt + 5,
      };
      currentEvents = [...currentEvents, evtDone, evtStart];
      emitEvent("workflow-progress-event", evtDone);
      emitEvent("workflow-progress-event", evtStart);
      return structuredClone(currentRun);
    }
    case "save_agent_attachment": {
      const sid = args?.input?.sessionId ?? 202;
      const displayName = args?.input?.displayName ?? "spec-shot.png";
      return {
        path: "/tmp/saved/agent-attachments/" + sid + "/" + displayName,
        displayName,
        kind: "image",
      };
    }
    case "read_session_image_preview": {
      const path = args?.input?.path ?? "/tmp/saved/agent-attachments/202/spec-shot.png";
      return {
        resolvedPath: path,
        displayName: path.split("/").pop() ?? "spec-shot.png",
        mimeType: "image/png",
        bytesBase64: PNG_1X1_BASE64,
        sizeBytes: 68,
        width: 1,
        height: 1,
      };
    }
    case "steer_workflow_run_node": {
      const msg = args?.input?.message ?? "";
      const attachments = args?.input?.attachments ?? [];
      return new Promise((resolve) => {
        resolvePendingSteer = () => {
          const ts = Date.now();
          const fullText = attachments.length > 0
            ? msg + "\\n" + attachments.map((a) => "[附件] " + a.displayName + ": " + a.path).join("\\n")
            : msg;
          const userItem = { type: "user_message", text: fullText, messageId: "user-steer-10" };
          timeline202Items.push({ item: userItem, turnId: "t-impl" });
          emitEvent("agent-session-stream-event", {
            projectId: 1, sessionId: 202, seq: 10, epoch: "e1",
            event: { type: "timeline", seq: 10, timestamp: ts, turnId: "t-impl", item: userItem },
          });
          const evt = {
            seq: 11, runId: 50, issueId: 12, projectId: 1, nodeId: "impl",
            eventType: "user_steer", attempt: 1, reworkCount: 0,
            payload: { message: msg, targetMemberName: "开发者", deliveryMode: "steered", deliveredAt: ts },
            createdAt: ts,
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

  // 1. 进入「执行」视图，选中 Team Workflow Run 卡片并校验默认进入「小队协作」Tab 与顶栏布局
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

  const headerEl = await waitFor(
    () => document.querySelector(".wf-overview__header.wf-overview__header--bar"),
    "collab header",
  );
  const titleEl = headerEl.querySelector(".wf-overview__title-group .wf-overview__title");
  const statusBadgeEl = titleEl?.nextElementSibling;
  if (!titleEl || !titleEl.textContent.includes("全栈协同交付流")) failures.push("header title missing");
  if (!statusBadgeEl || !statusBadgeEl.textContent.includes("进行中")) failures.push("header status badge missing next to title");
  if (!headerEl.querySelector(".wf-overview__team")?.textContent.includes("核心研发小队")) failures.push("header team name missing");

  const headerActionBtns = [...headerEl.querySelectorAll(".wf-overview__actions button")];
  const retroBtn = headerActionBtns.find((b) => b.textContent.includes("Retro 复盘"));
  const completeStageBtn = headerActionBtns[headerActionBtns.length - 1];
  if (retroBtn) {
    failures.push("unexpected Retro 复盘 button in header actions");
  }
  if (!completeStageBtn || !completeStageBtn.textContent.includes("完成本阶段")) {
    failures.push("expected rightmost 完成本阶段 button in header actions");
  }
  if (titleEl && statusBadgeEl && completeStageBtn) {
    const titleRect = titleEl.getBoundingClientRect();
    const badgeRect = statusBadgeEl.getBoundingClientRect();
    const btnRect = completeStageBtn.getBoundingClientRect();
    if (Math.abs(badgeRect.top - titleRect.top) >= 20 || badgeRect.left < titleRect.right) {
      failures.push("status badge not aligned immediately right of title");
    }
    if (
      btnRect.right <= titleRect.right ||
      btnRect.bottom <= titleRect.top ||
      btnRect.top >= titleRect.bottom ||
      Math.abs(btnRect.top - titleRect.top) >= 20
    ) {
      failures.push("完成本阶段 button not on same row rightmost of title");
    }
  }
  if ([...document.querySelectorAll(".team-feed button")].some((b) => b.textContent.includes("完成本阶段"))) {
    failures.push("unexpected 完成本阶段 button inside team-feed member cards");
  }

  // 确认空闲 interactive 节点未运行 Turn 时无吸顶状态条、全流零插话条/已读回执/快捷键提示
  if (document.querySelector(".tf-sticky-status") !== null) failures.push("sticky status should be hidden when turn is idle");
  if (document.querySelector(".tf-composer .composer-steer-bar") !== null) failures.push("unexpected .composer-steer-bar in .tf-composer");
  if (document.querySelectorAll(".tf-steer-tag, .tf-receipt--delivered, .tf-live-pill, .tf-step--thinking, .tf-step--tool").length > 0) {
    failures.push("unexpected legacy steer/receipt/live-pill/step elements");
  }
  if (document.querySelector(".tf-composer")?.textContent.includes("Enter")) {
    failures.push("unexpected shortcut hint inside .tf-composer");
  }

  // 2. 已完成阶段自动折叠 & 点击展开回看问答（含用户档案名头像与剥离系统指令段）
  const archSlot = await waitFor(() => document.querySelector('article[data-node-id="arch"]'), "arch member slot");
  const clarifySlot = await waitFor(() => document.querySelector('section.tf-live-slot[data-node-id="clarify"][data-slot-phase="streaming"]'), "clarify live slot");
  const engineRow = await waitFor(() => document.querySelector(".tf-engine-row"), "1-line engine handoff row");
  if (!engineRow.textContent.includes("已跳过")) failures.push("expected engine row skipped summary");
  await waitFor(() => document.querySelector('.stepper-strip [data-node-id="arch"]'), "stepper arch button");
  if (document.querySelector('.stepper-strip [data-node-id="hidden-test"]') !== null) {
    failures.push("hidden-test should be hidden from .stepper-strip");
  }
  if (document.querySelectorAll(".tf-engine-row").length !== 1 || !engineRow.textContent.includes("prep") || !engineRow.textContent.includes("启动时已跳过")) {
    failures.push("expected single .tf-engine-row belonging to prep skipped_at_launch: " + engineRow.textContent);
  }
  if (!clarifySlot.querySelector(".tf-stage-divider.tf-stage-divider--streaming")) {
    failures.push("clarify live slot missing .tf-stage-divider--streaming");
  }
  const clarifyStyle = getComputedStyle(clarifySlot);
  if (
    clarifyStyle.backgroundColor !== "rgba(0, 0, 0, 0)" ||
    clarifyStyle.borderTopWidth !== "0px" ||
    clarifyStyle.borderRightWidth !== "0px" ||
    clarifyStyle.borderBottomWidth !== "0px" ||
    clarifyStyle.borderLeftWidth !== "0px"
  ) {
    failures.push(
      "clarify live slot expected transparent bg and 0px border, got bg=" +
        clarifyStyle.backgroundColor +
        " border=" +
        clarifyStyle.borderTopWidth + "/" + clarifyStyle.borderRightWidth + "/" + clarifyStyle.borderBottomWidth + "/" + clarifyStyle.borderLeftWidth,
    );
  }
  if (!archSlot.querySelector(".tf-stage-divider")) {
    failures.push("arch settled slot missing .tf-stage-divider");
  }
  const archConclusionCard = archSlot.querySelector(".tf-conclusion-card");
  if (!archConclusionCard) {
    failures.push("arch settled slot missing .tf-conclusion-card");
  } else {
    const conclusionStyle = getComputedStyle(archConclusionCard);
    if (
      conclusionStyle.backgroundColor === "rgba(0, 0, 0, 0)" ||
      conclusionStyle.borderTopWidth !== "1px"
    ) {
      failures.push(
        "arch conclusion card expected solid bg and 1px border, got bg=" +
          conclusionStyle.backgroundColor +
          " borderTop=" +
          conclusionStyle.borderTopWidth,
      );
    }
  }

  const archAvatar = archSlot.querySelector(".tf-avatar");
  if (!archAvatar || archAvatar.querySelector("span")?.textContent.trim() !== "AR") failures.push("arch avatar abbr mismatch");
  if (archAvatar?.style.getPropertyValue("--tf-avatar-bg") !== "#0f766e") failures.push("arch avatar bg mismatch");
  if (!archSlot.querySelector(".tf-avatar__dot--done")) failures.push("arch missing done status dot");

  const archFoldBtn = archSlot.querySelector(".tf-fold-bar");
  if (!archFoldBtn || archFoldBtn.getAttribute("aria-expanded") !== "false") failures.push("arch expected folded by default");
  if (/\\d/.test(archFoldBtn?.textContent ?? "")) failures.push("fold bar should not contain timer or step count digits: " + archFoldBtn?.textContent);
  if (!archSlot.querySelector(".tf-conclusion")?.textContent.includes("已完成接口契约设计")) failures.push("arch markdown conclusion missing");
  if (archSlot.querySelectorAll(".tf-artifact-chip").length !== 3) failures.push("expected 3 artifact chips (file, diff, pr)");
  if (!archSlot.querySelector(".tf-log-btn")) failures.push("arch missing open member tab button");

  press(archFoldBtn);
  const archConvList = await waitFor(() => archSlot.querySelector(".tf-folded-body .tf-conversation-list"), "expanded arch conversation list");
  const archFoldedBody = archSlot.querySelector(".tf-folded-body");
  if (archFoldedBody) {
    const foldedStyle = getComputedStyle(archFoldedBody);
    if (
      foldedStyle.backgroundColor !== "rgba(0, 0, 0, 0)" ||
      foldedStyle.borderLeftWidth !== "2px" ||
      foldedStyle.borderTopWidth !== "0px" ||
      foldedStyle.borderRightWidth !== "0px" ||
      foldedStyle.borderBottomWidth !== "0px"
    ) {
      failures.push(
        "arch folded body expected transparent bg and 2px left guide line, got bg=" +
          foldedStyle.backgroundColor +
          " border=" +
          foldedStyle.borderTopWidth + "/" + foldedStyle.borderRightWidth + "/" + foldedStyle.borderBottomWidth + "/" + foldedStyle.borderLeftWidth,
      );
    }
  }
  if (!invokeCalls.some((c) => c.command === "read_agent_timeline" && c.args?.input?.sessionId === 201)) {
    failures.push("expected read_agent_timeline invoked for session 201");
  }
  const roleOrder = [...archConvList.children].map((el) =>
    el.classList.contains("tf-row--user")
      ? "user"
      : el.classList.contains("tf-row--agent")
        ? "agent"
        : "other",
  );
  if (JSON.stringify(roleOrder) !== JSON.stringify(["user", "agent", "user", "agent"])) {
    failures.push("expected arch role order [user, agent, user, agent], got " + JSON.stringify(roleOrder));
  }
  const archUserCards = [...archConvList.querySelectorAll(".tf-row--user")];
  const archAgentCards = [...archConvList.querySelectorAll(".tf-row--agent")];
  if (archUserCards.length !== 2) failures.push("expected 2 user cards in arch, got " + archUserCards.length);
  if (archAgentCards.length !== 2) failures.push("expected 2 agent cards in arch, got " + archAgentCards.length);

  const firstUserCard = archUserCards[0];
  if (archConvList.children[0] !== firstUserCard) {
    failures.push("expected first arch card to be user Issue #12 card");
  }
  if (firstUserCard?.querySelector(".tf-author")?.textContent.trim() !== "余建佳") failures.push("first user card author mismatch");
  const avatarImg = await waitFor(() => {
    const img = firstUserCard?.querySelector('.tf-avatar--user img[alt="余建佳"]');
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }, "user avatar img decoded");
  if (!avatarImg) failures.push("user avatar image failed to load");
  if (!firstUserCard?.textContent.includes("Issue #12: 小队流式协同与门禁联调") || !firstUserCard?.textContent.includes("首张用户卡正文")) {
    failures.push("first user card missing Issue #12 prompt body");
  }
  if (firstUserCard?.textContent.includes("Workflow step instruction:") || firstUserCard?.textContent.includes("When finished, you MUST submit your result")) {
    failures.push("first user card leaked engine system sections");
  }
  if (!archAgentCards[0]?.textContent.includes("已接收需求，正在整理核心接口契约。")) failures.push("arch first agent card mismatch");
  if (!archUserCards[1]?.textContent.includes("请补充产物链接格式")) failures.push("second user card text mismatch");
  if (!archAgentCards[1]?.textContent.includes("已完成架构方案并补充产物协议。")) failures.push("arch agent card conclusion mismatch");
  if (archConvList.querySelectorAll(".tf-steer-tag, .tf-receipt--delivered, .tf-step--thinking, .tf-step--tool").length > 0) {
    failures.push("expanded arch conversation must not render steer tag, delivered receipt, thinking or tool rows");
  }

  press(archFoldBtn);
  await waitFor(() => archFoldBtn.getAttribute("aria-expanded") === "false" && !archSlot.querySelector(".tf-folded-body"), "arch re-collapsed");

  // 3. 点击顶栏「完成本阶段」完成交互节点，clarify 自动折叠且 impl 进入流式态
  if (!clarifySlot) failures.push("clarify live slot missing");
  press(completeStageBtn);
  await waitFor(
    () => invokeCalls.some((c) => c.command === "complete_workflow_interactive_node" && c.args?.input?.nodeId === "clarify"),
    "complete_workflow_interactive_node called",
  );
  await waitFor(() => {
    const btns = [...headerEl.querySelectorAll(".wf-overview__actions button")];
    return !btns.some((b) => b.textContent.includes("完成本阶段"));
  }, "完成本阶段 button removed after interactive stage complete");
  await waitFor(() => document.querySelector('article[data-node-id="clarify"][data-slot-phase="settled"] .tf-fold-bar'), "clarify auto-folded");

  const implSlot = await waitFor(
    () => document.querySelector('section.tf-live-slot[data-node-id="impl"][data-slot-phase="streaming"]'),
    "impl live slot",
  );
  await waitFor(() => {
    const agentRow = implSlot.querySelector(".tf-row--agent");
    return (
      agentRow &&
      agentRow.textContent.includes("已接手代码实现，准备输出。") &&
      (window.__TAURI_LISTENERS__?.get("agent-session-stream-event")?.size ?? 0) > 0
    );
  }, "impl agent row hydrated and stream listener attached");

  if (implSlot.textContent.includes("首张用户卡正文") || implSlot.querySelectorAll(".tf-row--user").length !== 0) {
    failures.push("downstream impl slot must skip duplicated Issue #12 prompt");
  }

  // 4. 发送 turn_started -> reasoning -> tool_call -> 超长代码块 assistant_message -> turn_completed
  const LONG_CODE_LINE = "const VERY_LONG_SINGLE_LINE_IDENTIFIER = \\"redwhisk_team_collab_stream_horizontal_overflow_guard_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789_end\\";";
  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 1, epoch: "e1", event: { type: "turn_started", turnId: "t-impl" } });
  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 2, epoch: "e1", event: { type: "timeline", seq: 2, timestamp: NOW, turnId: "t-impl", item: { type: "reasoning", text: "分析协作流状态机边界", durationMs: 180 } } });

  const stickyReasoningEl = await waitFor(() => {
    const el = document.querySelector(".tf-sticky-status");
    return el && el.textContent.includes("分析协作流状态机边界") ? el : null;
  }, "sticky processing status with live reasoning summary");
  const stickyHeaderRect = headerEl.getBoundingClientRect();
  const stickyRect = stickyReasoningEl.getBoundingClientRect();
  const streamRect = document.querySelector(".room-stream")?.getBoundingClientRect();
  if (!streamRect || stickyRect.top < stickyHeaderRect.bottom - 1 || stickyRect.bottom > streamRect.top + 1) {
    failures.push("sticky status not positioned between header and room-stream");
  }
  checkNoOverflow(stickyReasoningEl, "tf-sticky-status", failures);

  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 3, epoch: "e1", event: { type: "timeline", seq: 3, timestamp: NOW + 50, turnId: "t-impl", item: { type: "tool_call", callId: "tc-1", name: "Bash", detail: { type: "shell", command: "pnpm test" }, status: "running" } } });
  emitEvent("agent-session-stream-event", {
    projectId: 1, sessionId: 202, seq: 4, epoch: "e1",
    event: {
      type: "timeline", seq: 4, timestamp: NOW + 100, turnId: "t-impl",
      item: { type: "assistant_message", text: "正在生成实时输出并验证超长代码行局部滚动：\\n\\n\`\`\`ts\\n" + LONG_CODE_LINE + "\\n\`\`\`" },
    },
  });

  const stickyStatusEl = await waitFor(() => {
    const el = document.querySelector(".tf-sticky-status");
    return el && el.textContent.includes("Bash: pnpm test") ? el : null;
  }, "sticky processing status with live tool summary");
  checkNoOverflow(stickyStatusEl, "tf-sticky-status (tool)", failures);
  if (!stickyStatusEl.textContent.includes("正在处理") || !stickyStatusEl.textContent.includes("开发者")) {
    failures.push("sticky status missing label/member: " + stickyStatusEl.textContent);
  }
  if (!stickyStatusEl.querySelector(".tf-log-btn")) failures.push("sticky status missing open member tab button");
  if (/\\d/.test(stickyStatusEl.textContent)) failures.push("sticky status must not contain timer digits: " + stickyStatusEl.textContent);
  if (document.querySelector(".tf-live-pill") !== null) failures.push("unexpected .tf-live-pill");
  if (implSlot.querySelectorAll(".tf-step--thinking, .tf-step--tool").length > 0) {
    failures.push("live message flow must not render .tf-step--thinking or .tf-step--tool");
  }

  const preEl = await waitFor(() => implSlot.querySelector(".tf-row--agent .tf-conclusion pre"), "long code pre block");
  await waitFor(() => preEl.scrollWidth > preEl.clientWidth, "pre horizontal scrollWidth > clientWidth");
  if (preEl.scrollWidth <= preEl.clientWidth) {
    failures.push("expected pre.scrollWidth > pre.clientWidth, got " + preEl.scrollWidth + " <= " + preEl.clientWidth);
  }
  checkNoOverflow(document.documentElement, "documentElement (streaming)", failures);
  checkNoOverflow(document.querySelector(".team-feed"), "team-feed (streaming)", failures);
  checkNoOverflow(implSlot, "impl tf-live-slot (streaming)", failures);
  checkNoOverflow(implSlot.querySelector(".tf-row--agent"), "impl tf-row--agent (streaming)", failures);

  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 5, epoch: "e1", event: { type: "timeline", seq: 5, timestamp: NOW + 140, turnId: "t-impl", item: { type: "tool_call", callId: "tc-1", name: "Bash", detail: { type: "shell", command: "pnpm test" }, status: "completed" } } });
  emitEvent("agent-session-stream-event", { projectId: 1, sessionId: 202, seq: 6, epoch: "e1", event: { type: "turn_completed", turnId: "t-impl" } });
  await waitFor(() => document.querySelector(".tf-sticky-status") === null, "sticky status auto-hidden after turn_completed");

  // 5. 底部 + 上传附件芯片（无「已保存」提示）、提交透传 attachments、乐观正在发送与灯箱预览
  window.__NEXT_DIALOG_OPEN_PATH__ = "/tmp/spec-shot.png";
  const attachBtn = await waitFor(() => {
    const btn = document.querySelector('.tf-composer button.agents-composer__attach[aria-label="添加附件"]');
    return btn && !btn.disabled ? btn : null;
  }, "enabled attach button");
  press(attachBtn);

  const attachmentChip = await waitFor(
    () => document.querySelector('.tf-composer .agents-composer__chip[data-status="saved"]'),
    "saved attachment chip",
  );
  if (!attachmentChip.textContent.includes("spec-shot.png")) failures.push("attachment chip filename mismatch");
  if (document.querySelector(".tf-composer .agents-composer__attachments-hint") !== null) {
    failures.push("unexpected saved attachment hint in team composer");
  }
  if (!invokeCalls.some((c) => c.command === "save_agent_attachment" && c.args?.input?.sourcePath === "/tmp/spec-shot.png" && c.args?.input?.sessionId === 202)) {
    failures.push("save_agent_attachment call arguments mismatch");
  }

  const textarea = document.querySelector(".tf-composer textarea");
  setTextareaValue(textarea, "请顺便补充横向溢出校验");
  const sendBtn = await waitFor(() => {
    const btn = document.querySelector('.tf-composer button.agents-composer__send[aria-label="发送消息"]');
    return btn && !btn.disabled ? btn : null;
  }, "enabled steer send button");
  press(sendBtn);

  const deliveringCard = await waitFor(
    () => implSlot.querySelector('.tf-row--user[data-steer-status="delivering"]'),
    "delivering user card",
  );
  const deliveringReceipt = deliveringCard.querySelector(".tf-receipt--delivering");
  if (!deliveringReceipt || !deliveringReceipt.textContent.includes("正在发送…")) {
    failures.push("delivering receipt text mismatch: " + deliveringReceipt?.textContent);
  }
  await waitFor(() => {
    const img = deliveringCard.querySelector(".agents-message__user-thumb-img");
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }, "optimistic delivering user card attachment thumbnail decoded");
  const steerCall = invokeCalls.find((c) => c.command === "steer_workflow_run_node");
  if (!steerCall || !Array.isArray(steerCall.args?.input?.attachments) || steerCall.args.input.attachments[0]?.displayName !== "spec-shot.png") {
    failures.push("steer_workflow_run_node missing attachments payload");
  }
  if (typeof resolvePendingSteer !== "function") throw new Error("steer_workflow_run_node was not invoked");
  resolvePendingSteer();

  await waitFor(() => document.querySelector(".tf-receipt--delivering") === null, "delivering receipt cleared after confirm");
  if (document.querySelectorAll(".tf-steer-tag, .tf-receipt--delivered").length > 0) {
    failures.push("unexpected .tf-steer-tag or .tf-receipt--delivered after steer confirm");
  }

  const thumbBtn = await waitFor(() => {
    const btn = implSlot.querySelector(".tf-row--user .agents-message__user-thumb-btn");
    const img = btn?.querySelector(".agents-message__user-thumb-img");
    return img && img.complete && img.naturalWidth > 0 ? btn : null;
  }, "user card image thumb button decoded");

  press(thumbBtn);
  const lightboxDialog = await waitFor(() => document.querySelector('[role="dialog"].agents-image-lightbox__panel'), "image lightbox dialog open");
  const lightboxImg = lightboxDialog.querySelector(".agents-image-lightbox__img");
  if (!lightboxImg || !lightboxImg.complete || lightboxImg.naturalWidth <= 0) failures.push("lightbox image failed to decode");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => document.querySelector('[role="dialog"]') === null, "lightbox closed via Escape");

  press(thumbBtn);
  await waitFor(() => document.querySelector('[role="dialog"].agents-image-lightbox__panel'), "image lightbox reopened");
  press(document.querySelector('[role="dialog"] button[aria-label="关闭图片预览"]'));
  await waitFor(() => document.querySelector('[role="dialog"]') === null, "lightbox closed via close button");

  // 6. 运行中节点自动折叠并迁移到 waiting_approval，以及 failed 节点对称三动作门禁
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
    return slot?.getAttribute("data-slot-phase") === "gate" && slot.querySelector(".tf-fold-bar");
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
  currentEvents = [...currentEvents, { seq: 12, runId: 50, issueId: 12, projectId: 1, nodeId: "review", eventType: "node_failed", attempt: 1, reworkCount: 0, payload: {}, createdAt: NOW + 400 }];
  emitEvent("workflow-node-updated", { projectId: 1, issueId: 12, runId: 50, nodeId: "review", status: "failed", attempt: 1, sessionId: 203 });
  emitEvent("workflow-run-updated", { projectId: 1, issueId: 12, runId: 50, status: "failed", activeNodeId: "review", anchorSessionId: 201 });

  const reviewGateSlot = await waitFor(() => {
    const slot = document.querySelector('article[data-node-id="review"][data-slot-phase="gate"]');
    return slot?.querySelector(".wf-node-card__actions") ? slot : null;
  }, "failed review gate slot");
  if (!reviewGateSlot.classList.contains("tf-row--gate")) failures.push("failed slot missing tf-row--gate");
  if (!reviewGateSlot.querySelector(".wf-node-card__alert")?.textContent.includes("单测断言未通过")) failures.push("failed gate reason missing");
  const reviewGateBtns = [...reviewGateSlot.querySelectorAll(".wf-node-card__actions button")].map((b) => b.textContent.trim());
  for (const label of [
    "重试此节点",
    "退回阶段重跑…",
    "带补充说明重跑…",
    "跳过失败并继续",
    "在 Tab 打开会话 →",
  ]) {
    if (!reviewGateBtns.some((t) => t.includes(label))) failures.push("failed gate missing action: " + label);
  }

  // 7. 点击 📄 打开 member:202 Tab、产物卡跳 file / changes Tab、PR 跳 openUrl 且零溢出/零异常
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
          'const PNG_1X1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; export async function invoke(command, args) { return window.__invoke(command, args); } export function convertFileSrc(p) { return typeof p === "string" && /^\\/tmp\\/.*\\.(png|jpg|jpeg|webp|gif)$/i.test(p) ? PNG_1X1 : p; }',
        "@tauri-apps/api/event":
          "export async function listen(name, cb) { const map = (window.__TAURI_LISTENERS__ = window.__TAURI_LISTENERS__ || new Map()); if (!map.has(name)) map.set(name, new Set()); const set = map.get(name); set.add(cb); return () => { set.delete(cb); }; }",
        "@tauri-apps/plugin-dialog":
          "export async function open() { return window.__NEXT_DIALOG_OPEN_PATH__ ?? null; } export async function save() { return null; }",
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

  it("打包 CSS 保留共享插话条并包含新版小队协作流关键样式", () => {
    const sharedCss = loadAppStylesheets(["src/shared/styles/composer.css"]);
    expect(sharedCss).toContain(".composer-steer-bar");
    expect(assets.css).toContain(".composer-steer-bar");
    expect(assets.css).toContain(".tf-sticky-status");
    expect(assets.css).toContain(".tf-row--user");
    expect(assets.css).toContain(".tf-live-slot");
    expect(assets.css).toContain(".tf-conversation-list");
    expect(assets.css).toContain(".tf-fold-bar");
    expect(assets.css).toContain(".tf-engine-row");
    expect(assets.css).toContain(".tf-stage-divider");
    expect(assets.css).toContain(".tf-row--stage-settled");
    expect(assets.css).toContain(".tf-conclusion-card");
    expect(assets.css).not.toContain(".tf-receipt--delivered");
    expect(assets.css).not.toContain(".tf-steer-tag");
  });

  it(
    "完整跑通顶栏布局、折叠展开、吸顶状态与长代码块滚动、附件上传灯箱、门禁折叠及跨Tab跳转且零异常",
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
