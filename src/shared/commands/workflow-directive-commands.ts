import { invokeCommand } from "./command-client";
import type { IssueStageKey } from "../issues/issue-stages";
import type { WorkflowNodeConfig } from "./workflow-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
} from "./workflow-run-commands";

export type ChildIssueStatus = IssueStageKey;

export interface ChildIssueAttachmentInput {
  attachmentId: number | null;
  tempToken: string | null;
  sourcePath: string | null;
  displayName: string;
  mimeType: string | null;
}

export interface ChildIssueRecord {
  id: number;
  number: number;
  projectId: number;
  title: string;
  description: string;
  status: ChildIssueStatus;
  createdAt: number;
  updatedAt: number;
  statusChangedAt: number;
  parentIssueId: number | null;
  stage: number;
}

export type PlanRevisionStatus = "pending_approval" | "applied" | "rejected";

export type PlanRevisionOperation =
  | {
      kind: "insert_node";
      afterNodeId?: string | null;
      node: WorkflowNodeConfig;
    }
  | {
      kind: "skip_node";
      nodeId: string;
      skipReason?: string | null;
    }
  | {
      kind: "rebind_member";
      nodeId: string;
      teamMemberId: number;
    }
  | {
      kind: "reorder_pending";
      nodeIds: string[];
    };

export interface WorkflowPlanRevisionRecord {
  id: number;
  runId: number;
  baseRevision: number;
  appliedRevision: number | null;
  proposedByMemberId: number | null;
  proposedByName: string;
  reason: string;
  operations: PlanRevisionOperation[];
  status: PlanRevisionStatus;
  decisionReason: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface DispatchWorkflowDirectiveInput {
  runId: number;
  targetMemberId?: number | null;
  prompt: string;
  fromMemberId?: number | null;
  model?: string | null;
  effort?: string | null;
}

export interface DispatchWorkflowDirectiveResponse {
  event: WorkflowRunEventRecord;
  sessionId: number;
  targetMemberId: number;
  targetMemberName: string;
  origin: string;
  directiveRoundsUsed: number;
}

export interface DecideWorkflowPlanRevisionInput {
  revisionId: number;
  approve: boolean;
  reason?: string | null;
}

export interface DecideWorkflowPlanRevisionResponse {
  revision: WorkflowPlanRevisionRecord;
  run: WorkflowRunDetail;
}

export interface ListWorkflowPlanRevisionsInput {
  runId: number;
}

export interface WorkflowPlanRevisionListResponse {
  revisions: WorkflowPlanRevisionRecord[];
}

export interface CreateChildIssueInput {
  projectId: number;
  parentIssueId: number;
  title: string;
  description: string;
  stage: number;
  attachments: ChildIssueAttachmentInput[];
  labelIds: number[];
  status?: ChildIssueStatus | null;
}

export interface ListChildIssuesInput {
  projectId: number;
  parentIssueId: number;
}

export interface ChildIssueListResponse {
  issues: ChildIssueRecord[];
}

export function dispatchWorkflowDirective(
  input: DispatchWorkflowDirectiveInput,
): Promise<DispatchWorkflowDirectiveResponse> {
  return invokeCommand<DispatchWorkflowDirectiveResponse>(
    "dispatch_workflow_directive",
    { input },
  );
}

export function decideWorkflowPlanRevision(
  input: DecideWorkflowPlanRevisionInput,
): Promise<DecideWorkflowPlanRevisionResponse> {
  return invokeCommand<DecideWorkflowPlanRevisionResponse>(
    "decide_workflow_plan_revision",
    { input },
  );
}

export function listWorkflowPlanRevisions(
  input: ListWorkflowPlanRevisionsInput,
): Promise<WorkflowPlanRevisionListResponse> {
  return invokeCommand<WorkflowPlanRevisionListResponse>(
    "list_workflow_plan_revisions",
    { input },
  );
}

export function listChildIssues(
  input: ListChildIssuesInput,
): Promise<ChildIssueListResponse> {
  return invokeCommand<ChildIssueListResponse>("list_child_issues", { input });
}

export function createChildIssue(
  input: CreateChildIssueInput,
): Promise<ChildIssueRecord> {
  return invokeCommand<ChildIssueRecord>("create_child_issue", { input });
}
