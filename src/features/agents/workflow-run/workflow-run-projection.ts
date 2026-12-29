import type { AgentType } from "../../../shared/agents/agent-type";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunNodeStatus,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import type {
  AgentSessionListItem,
  IssueStatus,
} from "../agent-session-commands";
import { isAgentTurnActivelyRunning } from "../agent-session-formatters";
import { formatSubagentElapsed } from "../message-stream/subagent-roster";
import type { TeamMemberCardItem } from "../session-side-panel/session-subagent-panel";
import type { ExecutionDisplayMeta } from "../single-window/execution-card-model";
import { isTemplateDisabledNode } from "./workflow-run-node-labels";

export interface ResolvedWorkflowDisplaySession {
  displaySessionId: number;
  runId: number | null;
  memberSessionIdToOpen: number | null;
}

export interface ProjectWorkflowRunsInput {
  sessions: readonly AgentSessionListItem[];
  runs: readonly WorkflowRunDetail[];
  pendingPermissionSessionIds?: ReadonlySet<number>;
  nowMs?: number;
}

export interface WorkflowRunsProjectionResult {
  projectedSessions: AgentSessionListItem[];
  hiddenSessionIds: ReadonlySet<number>;
  executionMetaBySessionId: Record<number, ExecutionDisplayMeta>;
  teamMembersBySessionId: Record<number, TeamMemberCardItem[]>;
  externalWaitingConfirmSessionIds: Set<number>;
  runsByDisplaySessionId: Record<number, WorkflowRunDetail>;
  resolveDisplaySessionId: (
    targetSessionId: number,
  ) => ResolvedWorkflowDisplaySession;
}

const RUN_NODE_PREFIX_RE = /^run:(\d+):/;

export function isSyntheticWorkflowSessionId(
  sessionId: number | null | undefined,
): boolean {
  return sessionId != null && sessionId <= 0;
}

/** 从工作流节点的 `workflowRunNodeId`（`run:<id>:...`）中解析所属 Run ID。 */
export function parseWorkflowRunId(
  workflowRunNodeId: string | null,
): number | null {
  return parseRunId(workflowRunNodeId);
}

function parseRunId(workflowRunNodeId: string | null): number | null {
  const match = workflowRunNodeId
    ? RUN_NODE_PREFIX_RE.exec(workflowRunNodeId)
    : null;
  return match ? Number.parseInt(match[1], 10) : null;
}

function getRunRank(status: WorkflowRunStatus): number {
  const isActive =
    status === "running" ||
    status === "waiting_approval" ||
    status === "failed";
  return isActive ? 2 : status === "completed" ? 1 : 0;
}

function isPreferredRun(a: WorkflowRunDetail, b: WorkflowRunDetail): boolean {
  const rankDiff = getRunRank(a.run.status) - getRunRank(b.run.status);
  if (rankDiff !== 0) return rankDiff > 0;
  if (a.run.updatedAt !== b.run.updatedAt) {
    return a.run.updatedAt > b.run.updatedAt;
  }
  return a.run.id > b.run.id;
}

function selectPrimaryRunIds(runs: readonly WorkflowRunDetail[]): Set<number> {
  const byIssue = new Map<number, WorkflowRunDetail>();
  for (const detail of runs) {
    const cur = byIssue.get(detail.run.issueId);
    if (!cur || isPreferredRun(detail, cur)) {
      byIssue.set(detail.run.issueId, detail);
    }
  }
  return new Set(Array.from(byIssue.values(), (d) => d.run.id));
}

export function resolveActiveNode(
  detail: WorkflowRunDetail,
): WorkflowRunNodeRecord | null {
  if (detail.run.activeNodeId != null) {
    const exact = detail.nodes.find(
      (n) => n.nodeId === detail.run.activeNodeId,
    );
    if (exact) return exact;
  }
  const priorities: WorkflowRunNodeStatus[] = [
    "waiting_approval",
    "failed",
    "running",
  ];
  for (const st of priorities) {
    const found = detail.nodes.find((n) => n.status === st);
    if (found) return found;
  }
  for (let i = detail.nodes.length - 1; i >= 0; i -= 1) {
    if (detail.nodes[i].status === "succeeded") return detail.nodes[i];
  }
  return (
    detail.nodes.find((n) => n.status !== "skipped") ?? detail.nodes[0] ?? null
  );
}

function resolveFallbackAgentType(detail: WorkflowRunDetail): AgentType {
  const member = detail.run.snapshot.execution.members.find(
    (m) => m.agentProfile != null,
  );
  return member?.agentProfile?.agentType ?? "claude";
}

const STARTED_AT_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function formatStartedAt(ms: number | null): string | null {
  if (ms == null || ms <= 0) return null;
  return STARTED_AT_FORMATTER.format(ms);
}

function syntheticIssueStatus(status: WorkflowRunStatus): IssueStatus {
  if (status === "completed") return "review";
  return status === "cancelled" ? "cancelled" : "running";
}

const SYNTHETIC_DEFAULTS = {
  number: 0,
  agentProfileId: 0,
  workflowSkillName: null,
  canCompleteClean: false,
  canCompleteAgentCommit: false,
  displayMode: "json" as const,
  attention: "none" as const,
  originBranch: null,
  worktreeOwner: "redwhisk" as const,
  logPath: "",
  runtimeLogPath: null,
  latestOutput: null,
  processingMs: 0,
  lastOutputAt: null,
  startupModel: null,
  tokenInput: null,
  tokenOutput: null,
  tokenCache: null,
  providerSessionId: null,
  originalSessionUnavailableReason: null,
  sessionKind: "workflow_node" as const,
  parentSessionId: null,
};

function buildSyntheticSession(
  detail: WorkflowRunDetail,
  activeNode: WorkflowRunNodeRecord | null,
  sessions: readonly AgentSessionListItem[],
  teamActivelyRunning: boolean,
): AgentSessionListItem {
  const { run } = detail;
  const issuePeer = sessions.find((s) => s.issueId === run.issueId);
  const projPeer =
    issuePeer ?? sessions.find((s) => s.projectId === run.projectId);
  const done = run.status === "completed" || run.status === "cancelled";
  const nodeKey = activeNode
    ? `run:${run.id}:node:${activeNode.nodeId}:attempt:${activeNode.attempt}`
    : `run:${run.id}`;
  return {
    ...SYNTHETIC_DEFAULTS,
    sessionId: -run.id,
    projectId: run.projectId,
    projectName: projPeer?.projectName ?? "",
    issueId: run.issueId,
    issueNumber: issuePeer?.issueNumber ?? null,
    issueTitle: issuePeer?.issueTitle ?? run.workflowNameSnapshot,
    issueStatus: issuePeer?.issueStatus ?? syntheticIssueStatus(run.status),
    issueSource: issuePeer?.issueSource ?? "local",
    issueExternalProvider: issuePeer?.issueExternalProvider ?? null,
    agentProfileName: activeNode?.memberNameSnapshot ?? run.teamNameSnapshot,
    title: run.workflowNameSnapshot,
    agentType:
      activeNode?.agentTypeSnapshot ?? resolveFallbackAgentType(detail),
    status: done ? "closed" : "running",
    isTurnRunning: teamActivelyRunning,
    workspaceMode: run.workspaceMode,
    workingDir: run.workspacePath ?? "",
    workspacePath: run.workspacePath,
    targetBranch: run.targetBranch,
    workspaceBranch: issuePeer?.workspaceBranch ?? null,
    lastActiveAt: run.updatedAt,
    startedAt: run.startedAt,
    closedAt: run.finishedAt,
    workflowRunNodeId: nodeKey,
  };
}

export interface ComputedWorkflowRunsProjection {
  result: WorkflowRunsProjectionResult;
  toPrimary: Map<number, { runId: number; displayId: number }>;
}

function buildTeamMembers(
  detail: WorkflowRunDetail,
  nowMs: number,
): TeamMemberCardItem[] {
  return detail.nodes
    .filter((node) => !isTemplateDisabledNode(node))
    .sort((a, b) => a.nodeOrder - b.nodeOrder)
    .map((node) => ({
      nodeId: node.nodeId,
      name: node.name,
      memberName: node.memberNameSnapshot,
      status: node.status === "waiting_children" ? "running" : node.status,
      sessionId: node.sessionId,
      startedAtLabel: formatStartedAt(node.startedAt),
      durationLabel: formatSubagentElapsed(
        node.startedAt,
        node.finishedAt,
        nowMs,
      ),
      summary: node.summary ?? node.gateReason ?? null,
    }));
}

export function computeWorkflowRunsProjection(
  {
    sessions,
    runs,
    pendingPermissionSessionIds,
    nowMs = Date.now(),
  }: ProjectWorkflowRunsInput,
  previous?: Pick<
    WorkflowRunsProjectionResult,
    "runsByDisplaySessionId" | "teamMembersBySessionId"
  >,
): ComputedWorkflowRunsProjection {
  const primaryIds = selectPrimaryRunIds(runs);
  const ownedByRun = new Map<number, Set<number>>();
  const ownedEntries = runs.map((detail) => {
    const owned = new Set<number>();
    if (detail.run.anchorSessionId != null)
      owned.add(detail.run.anchorSessionId);
    for (const n of detail.nodes) {
      if (n.sessionId != null) owned.add(n.sessionId);
    }
    ownedByRun.set(detail.run.id, owned);
    return { detail, owned };
  });
  for (const s of sessions) {
    if (s.sessionKind !== "workflow_node" && s.sessionKind !== "subagent")
      continue;
    const rid = parseRunId(s.workflowRunNodeId);
    if (rid != null) ownedByRun.get(rid)?.add(s.sessionId);
  }

  const sessionsById = new Map(sessions.map((s) => [s.sessionId, s]));
  const hiddenIds = new Set<number>();
  const toPrimary = new Map<number, { runId: number; displayId: number }>();
  const executionMetaBySessionId: Record<number, ExecutionDisplayMeta> = {};
  const teamMembersBySessionId: Record<number, TeamMemberCardItem[]> = {};
  const externalWaitingConfirmSessionIds = new Set<number>();
  const runsByDisplaySessionId: Record<number, WorkflowRunDetail> = {};
  const synthetics: AgentSessionListItem[] = [];

  for (const { detail, owned } of ownedEntries) {
    const isPrimary = primaryIds.has(detail.run.id);
    for (const sid of owned) {
      if (!isPrimary || sid !== detail.run.anchorSessionId) hiddenIds.add(sid);
    }
    if (!isPrimary) continue;

    const displayId = detail.run.anchorSessionId ?? -detail.run.id;
    runsByDisplaySessionId[displayId] = detail;
    for (const sid of owned)
      toPrimary.set(sid, { runId: detail.run.id, displayId });

    const activeNode = resolveActiveNode(detail);
    const issueStatus =
      sessionsById.get(displayId)?.issueStatus ??
      sessions.find((s) => s.issueId === detail.run.issueId)?.issueStatus;
    const isIssueTerminal = isTerminalIssueStatus(issueStatus);
    const isRunActive = !isIssueTerminal && detail.run.status !== "cancelled";
    const hasRunningDirective =
      isRunActive &&
      Array.from(owned).some((sid) => {
        const s = sessionsById.get(sid);
        return s?.sessionKind === "subagent" && isAgentTurnActivelyRunning(s);
      });
    const permWait =
      isRunActive &&
      pendingPermissionSessionIds != null &&
      Array.from(owned).some((sid) => pendingPermissionSessionIds.has(sid));
    const planRevisionWait =
      isRunActive && (detail.pendingPlanRevisionCount ?? 0) > 0;
    const isWaiting =
      detail.run.status === "waiting_approval" ||
      detail.run.status === "failed" ||
      permWait ||
      planRevisionWait;
    if (isWaiting) externalWaitingConfirmSessionIds.add(displayId);

    let teamActivelyRunning: boolean;
    if (isWaiting || detail.run.status === "cancelled") {
      teamActivelyRunning = false;
    } else if (hasRunningDirective) {
      teamActivelyRunning = true;
    } else if (detail.run.status !== "running") {
      teamActivelyRunning = false;
    } else if (
      activeNode?.nodeType === "interactive" &&
      activeNode.status === "running"
    ) {
      const nodeSession =
        activeNode.sessionId == null
          ? undefined
          : sessionsById.get(activeNode.sessionId);
      teamActivelyRunning = nodeSession
        ? isAgentTurnActivelyRunning(nodeSession)
        : true;
    } else {
      teamActivelyRunning =
        activeNode?.status === "running" ||
        activeNode?.status === "waiting_children";
    }

    executionMetaBySessionId[displayId] = {
      kind: "team",
      stageLabel: activeNode?.name ?? null,
      teamName: detail.run.teamNameSnapshot,
      activeMemberAgentType:
        activeNode?.agentTypeSnapshot ?? resolveFallbackAgentType(detail),
      activeNodeStatus: isWaiting
        ? "waiting_approval"
        : (activeNode?.status ?? detail.run.status),
      teamActivelyRunning,
    };
    const canReuseMembers =
      previous != null &&
      previous.runsByDisplaySessionId[displayId] === detail &&
      Object.prototype.hasOwnProperty.call(
        previous.teamMembersBySessionId,
        displayId,
      );
    teamMembersBySessionId[displayId] = canReuseMembers
      ? previous.teamMembersBySessionId[displayId]
      : buildTeamMembers(detail, nowMs);
    if (detail.run.anchorSessionId == null) {
      synthetics.push(
        buildSyntheticSession(
          detail,
          activeNode,
          sessions,
          teamActivelyRunning,
        ),
      );
    }
  }

  return {
    toPrimary,
    result: {
      projectedSessions: [
        ...synthetics,
        ...sessions.filter((s) => !hiddenIds.has(s.sessionId)),
      ],
      hiddenSessionIds: hiddenIds,
      executionMetaBySessionId,
      teamMembersBySessionId,
      externalWaitingConfirmSessionIds,
      runsByDisplaySessionId,
      resolveDisplaySessionId: (targetSessionId: number) => {
        const m = toPrimary.get(targetSessionId);
        if (!m) {
          return {
            displaySessionId: targetSessionId,
            runId: null,
            memberSessionIdToOpen: null,
          };
        }
        return {
          displaySessionId: m.displayId,
          runId: m.runId,
          memberSessionIdToOpen:
            m.displayId === targetSessionId ? null : targetSessionId,
        };
      },
    },
  };
}

export function projectWorkflowRuns(
  input: ProjectWorkflowRunsInput,
): WorkflowRunsProjectionResult {
  return computeWorkflowRunsProjection(input).result;
}
