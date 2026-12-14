import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../test/agent-session-fixture";

export function makeBridgeNode(
  nodeId: string,
  nodeOrder: number,
  name: string,
  nodeType: WorkflowRunNodeRecord["nodeType"],
  status: WorkflowRunNodeRecord["status"],
  sessionId: number | null,
): WorkflowRunNodeRecord {
  return {
    id: nodeOrder + 1,
    runId: 30,
    nodeId,
    nodeOrder,
    name,
    nodeType,
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    memberNameSnapshot: sessionId === 502 ? null : `${name}成员`,
    agentTypeSnapshot: "claude",
    sessionId,
    waitingReason: status === "waiting_approval" ? "approval_gate" : null,
    startedAt: 1000,
    finishedAt: status === "succeeded" ? 2000 : null,
    updatedAt: 2000,
  } as unknown as WorkflowRunNodeRecord;
}

export function makeBridgeRun(
  id: number,
  overrides: Partial<WorkflowRunDetail["run"]>,
  nodes: WorkflowRunNodeRecord[],
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: 40,
      workflowNameSnapshot: "端到端研发流",
      teamNameSnapshot: "核心小队",
      snapshot: {
        execution: { workflow: {}, team: {}, members: [] },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
      },
      status: "waiting_approval",
      revision: 1,
      activeNodeId: "n0",
      anchorSessionId: null,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      startedAt: 1000,
      updatedAt: 2000,
      ...overrides,
    },
    nodes: nodes.map((node) => ({ ...node, runId: id })),
  } as unknown as WorkflowRunDetail;
}

export function makeBridgeWorkflowSession(
  sessionId: number,
  extra?: Partial<ReturnType<typeof makeAgentSession>>,
) {
  return makeAgentSession({
    sessionId,
    projectId: 1,
    issueId: 40,
    issueNumber: 40,
    issueTitle: "待评审单",
    issueStatus: "running",
    status: "running",
    sessionKind: "workflow_node",
    ...extra,
  });
}

export const BRIDGE_DEFAULT_WORKFLOWS = [
  {
    id: 11,
    name: "端到端研发流",
    defaultTeamId: 101,
    isDefault: true,
    nodes: [],
  } as never,
];

export const BRIDGE_DEFAULT_TEAMS = [
  { id: 101, name: "核心小队", isDefault: true, members: [] } as never,
];

export const BRIDGE_WAIT_RUN = makeBridgeRun(
  30,
  { status: "waiting_approval", anchorSessionId: null, activeNodeId: "n0" },
  [
    makeBridgeNode("n0", 0, "启动审批", "approval", "waiting_approval", null),
    makeBridgeNode("n1", 1, "需求澄清", "interactive", "pending", null),
    makeBridgeNode("n2", 2, "编码实现", "agent", "pending", null),
  ],
);

export const BRIDGE_RUNNING_RUN = makeBridgeRun(
  30,
  { status: "running", anchorSessionId: 501, activeNodeId: "n1" },
  [
    makeBridgeNode("n0", 0, "启动审批", "approval", "succeeded", null),
    makeBridgeNode("n1", 1, "需求澄清", "interactive", "running", 501),
    makeBridgeNode("n2", 2, "编码实现", "agent", "failed", 502),
  ],
);

export const BRIDGE_REVIEW_RUN = makeBridgeRun(
  31,
  { status: "completed", anchorSessionId: 90, activeNodeId: "n2" },
  [
    makeBridgeNode("n1", 0, "架构设计", "interactive", "succeeded", 90),
    makeBridgeNode("n2", 1, "代码实现", "agent", "succeeded", 91),
  ],
);
