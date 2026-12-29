import { invokeCommand } from "./command-client";
import type { AgentMessageAttachment } from "./standalone-agent-session-commands";
import type { AgentType } from "../agents/agent-type";
import type {
  WorkflowExecutionSnapshot,
  WorkflowNodeType,
  WorkflowReportMode,
} from "./workflow-commands";

export const WORKFLOW_RUN_UPDATED_EVENT = "workflow-run-updated";
export const WORKFLOW_NODE_UPDATED_EVENT = "workflow-node-updated";
export const WORKFLOW_PROGRESS_EVENT = "workflow-progress-event";

export type WorkflowRunStatus =
  | "running"
  | "waiting_approval"
  | "failed"
  | "completed"
  | "cancelled";

export type WorkflowRunNodeStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "waiting_children"
  | "succeeded"
  | "skipped"
  | "stale"
  | "failed";

export type WorkflowGateDecision =
  | "pass"
  | "rework"
  | "fail"
  | "human"
  | "approve"
  | "rerun"
  | "reject"
  | "complete";

export type WorkflowRunEventType =
  | "run_started"
  | "run_finished"
  | "node_started"
  | "node_succeeded"
  | "node_failed"
  | "node_skipped"
  | "gate_waiting"
  | "gate_decided"
  | "rework"
  | "user_steer"
  | "subworkflow_started"
  | "subworkflow_finished"
  | "child_issue_created"
  | "child_stage_advanced"
  | "child_barrier_released"
  | "directive_dispatched"
  | "directive_completed"
  | "plan_revision_proposed"
  | "plan_revision_applied"
  | "plan_revision_rejected"
  | "circuit_breaker_tripped";

export type WorkflowSteerDeliveryMode = "steered" | "sent";

export type WorkflowWorkspaceMode = "current_branch" | "worktree";

export type HumanGateAction = "approve" | "rerun" | "reject_to";

export interface WorkflowNodeOverride {
  nodeId: string;
  agentProfileId: number | null;
  model: string | null;
}

export interface WorkflowSnapshotPayload {
  execution: WorkflowExecutionSnapshot;
  overrides: WorkflowNodeOverride[];
  skippedNodeIds: string[];
  workspaceMode: WorkflowWorkspaceMode;
  targetBranch: string | null;
  worktreeSetupCommand: string | null;
  sourceContextSummary: string | null;
  baseCommitSha?: string | null;
}

export interface WorkflowRunRecord {
  id: number;
  projectId: number;
  issueId: number;
  workflowDefinitionId: number | null;
  teamId: number | null;
  workflowNameSnapshot: string;
  teamNameSnapshot: string;
  snapshot: WorkflowSnapshotPayload;
  status: WorkflowRunStatus;
  revision: number;
  activeNodeId: string | null;
  anchorSessionId: number | null;
  sourceSessionId: number | null;
  workspaceMode: WorkflowWorkspaceMode;
  workspacePath: string | null;
  targetBranch: string | null;
  parentRunId: number | null;
  parentNodeId: string | null;
  nestingDepth: number;
  directiveRoundsUsed: number;
  lastDirectivePair: string | null;
  consecutivePairRounds: number;
  startedAt: number;
  finishedAt: number | null;
  updatedAt: number;
}

export interface WorkflowRunNodeRecord {
  id: number;
  runId: number;
  nodeId: string;
  nodeOrder: number;
  name: string;
  nodeType: WorkflowNodeType;
  status: WorkflowRunNodeStatus;
  attempt: number;
  reworkCount: number;
  maxReworks: number;
  rejectToNodeId: string | null;
  requireConfirmAfter: boolean;
  reportMode: WorkflowReportMode;
  teamMemberId: number | null;
  memberNameSnapshot: string | null;
  agentTypeSnapshot: AgentType | null;
  sessionId: number | null;
  gateDecision: WorkflowGateDecision | null;
  gateReason: string | null;
  summary: string | null;
  gateResult: unknown;
  skipReason: string | null;
  waitingReason: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
}

export interface WorkflowRunDetail {
  run: WorkflowRunRecord;
  nodes: WorkflowRunNodeRecord[];
  initialPrompt?: string | null;
  pendingPlanRevisionCount?: number;
}

export interface WorkflowRunEventRecord {
  seq: number;
  runId: number;
  issueId: number;
  projectId: number;
  nodeId: string | null;
  eventType: WorkflowRunEventType;
  attempt: number;
  reworkCount: number;
  payload: unknown;
  createdAt: number;
}

export interface StartWorkflowRunInput {
  projectId: number;
  issueId: number;
  workflowId?: number | null;
  teamId?: number | null;
  overrides?: WorkflowNodeOverride[];
  skippedNodeIds?: string[];
  workspaceMode: WorkflowWorkspaceMode;
  targetBranch?: string | null;
  worktreeSetupCommand?: string | null;
  sourceSessionId?: number | null;
  sourceContextSummary?: string | null;
}

export interface ListWorkflowRunsInput {
  projectId?: number | null;
  issueId?: number | null;
  statuses?: WorkflowRunStatus[] | null;
}

export interface WorkflowRunListResponse {
  runs: WorkflowRunDetail[];
}

export interface GetWorkflowRunInput {
  runId: number;
}

export interface ListWorkflowRunEventsInput {
  runId: number;
  afterSeq?: number | null;
  limit?: number | null;
}

export interface WorkflowRunEventListResponse {
  events: WorkflowRunEventRecord[];
}

export interface CompleteWorkflowInteractiveNodeInput {
  runId: number;
  nodeId: string;
  summary?: string | null;
}

export interface DecideWorkflowGateInput {
  runId: number;
  action: HumanGateAction;
  nodeId?: string | null;
  targetNodeId?: string | null;
  reason?: string | null;
}

export interface CancelWorkflowRunInput {
  runId: number;
  reason?: string | null;
}

export interface PromoteSessionToWorkflowInput {
  projectId: number;
  sourceSessionId: number;
  workflowId?: number | null;
  teamId?: number | null;
  overrides?: WorkflowNodeOverride[];
  skippedNodeIds?: string[];
  targetIssueId?: number | null;
  newIssueTitle?: string | null;
  newIssueDescription?: string | null;
  sourceContextSummary?: string | null;
  workspaceMode?: WorkflowWorkspaceMode | null;
  targetBranch?: string | null;
  worktreeSetupCommand?: string | null;
}

export interface SteerWorkflowRunNodeInput {
  runId: number;
  nodeId: string;
  message: string;
  attachments?: AgentMessageAttachment[];
}

export interface SteerWorkflowRunNodeResponse {
  event: WorkflowRunEventRecord;
  deliveryMode: WorkflowSteerDeliveryMode;
}

export interface WorkflowRunUpdatedEvent {
  projectId: number;
  issueId: number;
  runId: number;
  status: WorkflowRunStatus;
  activeNodeId: string | null;
  anchorSessionId: number | null;
}

export interface WorkflowNodeUpdatedEvent {
  projectId: number;
  issueId: number;
  runId: number;
  nodeId: string;
  status: WorkflowRunNodeStatus;
  attempt: number;
  sessionId: number | null;
}

export interface WorkflowProgressEvent {
  seq: number;
  runId: number;
  issueId: number;
  projectId: number;
  nodeId: string | null;
  eventType: WorkflowRunEventType;
  attempt: number;
  reworkCount: number;
  payload: unknown;
  createdAt: number;
}

export function startWorkflowRun(
  input: StartWorkflowRunInput,
): Promise<WorkflowRunDetail> {
  return invokeCommand<WorkflowRunDetail>("start_workflow_run", { input });
}

export function listWorkflowRuns(
  input: ListWorkflowRunsInput = {},
): Promise<WorkflowRunListResponse> {
  return invokeCommand<WorkflowRunListResponse>("list_workflow_runs", {
    input,
  });
}

export function getWorkflowRun(
  input: GetWorkflowRunInput,
): Promise<WorkflowRunDetail> {
  return invokeCommand<WorkflowRunDetail>("get_workflow_run", { input });
}

export function listWorkflowRunEvents(
  input: ListWorkflowRunEventsInput,
): Promise<WorkflowRunEventListResponse> {
  return invokeCommand<WorkflowRunEventListResponse>(
    "list_workflow_run_events",
    { input },
  );
}

export function completeWorkflowInteractiveNode(
  input: CompleteWorkflowInteractiveNodeInput,
): Promise<WorkflowRunDetail> {
  return invokeCommand<WorkflowRunDetail>(
    "complete_workflow_interactive_node",
    { input },
  );
}

export function decideWorkflowGate(
  input: DecideWorkflowGateInput,
): Promise<WorkflowRunDetail> {
  return invokeCommand<WorkflowRunDetail>("decide_workflow_gate", { input });
}

export function cancelWorkflowRun(
  input: CancelWorkflowRunInput,
): Promise<WorkflowRunDetail> {
  return invokeCommand<WorkflowRunDetail>("cancel_workflow_run", { input });
}

export function promoteSessionToWorkflow(
  input: PromoteSessionToWorkflowInput,
): Promise<WorkflowRunDetail> {
  return invokeCommand<WorkflowRunDetail>("promote_session_to_workflow", {
    input,
  });
}

export function steerWorkflowRunNode(
  input: SteerWorkflowRunNodeInput,
): Promise<SteerWorkflowRunNodeResponse> {
  return invokeCommand<SteerWorkflowRunNodeResponse>(
    "steer_workflow_run_node",
    {
      input: {
        runId: input.runId,
        nodeId: input.nodeId,
        message: input.message,
        attachments: input.attachments ?? [],
      },
    },
  );
}
