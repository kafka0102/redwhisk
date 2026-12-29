import type { AgentType } from "../../../../shared/agents/agent-type";
import type { AgentMessageAttachment } from "../../../../shared/commands/standalone-agent-session-commands";
import type {
  ChildIssueRecord,
  WorkflowPlanRevisionRecord,
} from "../../../../shared/commands/workflow-directive-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
  WorkflowSteerDeliveryMode,
} from "../../../../shared/commands/workflow-run-commands";
import type {
  AgentSessionListItem,
  IssueStatus,
} from "../../agent-session-commands";

export type TeamCollabArtifactKind = "file" | "diff" | "pr";

export interface TeamCollabArtifact {
  kind: TeamCollabArtifactKind;
  target: string;
  label: string;
  raw: string;
}

export interface TeamCollabFinding {
  severity: "info" | "warn" | "error";
  title: string;
  evidence: string | null;
}

export type TeamCollabBlockingCategory =
  | "correctness"
  | "spec"
  | "test_quality"
  | "docs"
  | "evidence"
  | "other";

export interface TeamCollabBlockingItem {
  category: TeamCollabBlockingCategory;
  location: string;
  blocking: boolean;
  message: string;
  fixRequirement: string | null;
}

export interface TeamCollabParsedGateResult {
  artifacts: TeamCollabArtifact[];
  findings: TeamCollabFinding[];
  actionRequired: string | null;
  blocking?: TeamCollabBlockingItem[];
  blockingCategoryCounts?: Record<string, number>;
}

export interface TeamCollabLiveActivity {
  isTurnRunning: boolean;
  summary: string | null;
  effort?: string | null;
}

export interface TeamCollabEmbeddedSteer {
  id: string;
  message: string;
  deliveredAt: number;
  deliveryMode?: WorkflowSteerDeliveryMode;
  targetMemberName?: string;
}

export interface TeamCollabPendingSteer {
  clientId: string;
  runId: number;
  nodeId: string;
  attempt: number;
  message: string;
  targetMemberName: string;
  createdAt: number;
  status: "delivering" | "failed";
  errorMessage?: string;
  attachments?: AgentMessageAttachment[];
}

export type TeamCollabConversationReceiptStatus =
  | "none"
  | "delivering"
  | "failed";

export interface TeamCollabConversationUserTurn {
  role: "user";
  id: string;
  text: string;
  timestamp: number | null;
  isInitialIssuePrompt: boolean;
  isRework: boolean;
  receiptStatus: TeamCollabConversationReceiptStatus;
  errorMessage?: string;
  attachments?: AgentMessageAttachment[];
}

export interface TeamCollabConversationAgentTurn {
  role: "agent";
  id: string;
  text: string;
  segments?: string[];
  timestamp: number | null;
  isError: boolean;
}

export type TeamCollabConversationTurn =
  | TeamCollabConversationUserTurn
  | TeamCollabConversationAgentTurn;

export type TeamCollabSlotPhase = "streaming" | "gate" | "settled";

export interface TeamCollabMemberSlotItem {
  kind: "member_slot";
  id: string;
  nodeId: string;
  attempt: number;
  reworkCount: number;
  isLatestAttempt: boolean;
  isFirstConversationSlot?: boolean;
  node: WorkflowRunNodeRecord;
  phase: TeamCollabSlotPhase;
  sessionId: number | null;
  memberName: string;
  abbr: string;
  avatarColor: string;
  agentType: AgentType | null;
  displayMode: "json" | "tui" | null;
  startedAt: number | null;
  finishedAt: number | null;
  summary: string | null;
  parsedGateResult: TeamCollabParsedGateResult;
  waitingReason: string | null;
  gateReason: string | null;
  attemptOutcome?: "succeeded" | "failed" | null;
  suppressReworkPrompt?: boolean;
  embeddedSteers: TeamCollabEmbeddedSteer[];
  pendingSteers?: TeamCollabPendingSteer[];
}

export interface TeamCollabEngineHandoffItem {
  kind: "engine_handoff";
  id: string;
  eventType: "node_skipped" | "rework" | "gate_decided";
  nodeId: string | null;
  attempt: number;
  timestamp: number;
  nodeName: string | null;
  targetNodeId: string | null;
  targetNodeName: string | null;
  action: string | null;
  reason: string | null;
  trigger: string | null;
  blocking?: TeamCollabBlockingItem[];
  blockingCategoryCounts?: Record<string, number>;
}

export interface TeamCollabUserSteerItem {
  kind: "user_steer";
  id: string;
  nodeId: string;
  attempt: number;
  message: string;
  targetMemberName: string;
  timestamp: number;
  receiptStatus: "delivering" | "delivered" | "failed";
  deliveryMode?: WorkflowSteerDeliveryMode;
  clientId?: string;
  errorMessage?: string;
  attachments?: AgentMessageAttachment[];
}

export type TeamCollabDirectiveOrigin = "engine" | "leader" | "member";

export interface TeamCollabDirectiveAction {
  kind: "rerun_node" | "dispatch_member" | "plan_revision" | "child_issue";
  targetLabel: string;
}

export interface TeamCollabDirectiveItem {
  kind: "directive";
  id: string;
  eventType:
    | "directive_dispatched"
    | "directive_completed"
    | "circuit_breaker_tripped";
  seq: number;
  timestamp: number;
  origin: TeamCollabDirectiveOrigin;
  fromMemberId: number | null;
  fromMemberName: string | null;
  targetMemberId: number | null;
  targetMemberName: string | null;
  memberAbbr?: string;
  memberAvatarColor?: string;
  sessionId: number | null;
  round: number;
  isCompleted?: boolean;
  prompt: string | null;
  summary: string | null;
  artifacts: string[];
  actions?: TeamCollabDirectiveAction[];
  tripReason: string | null;
  roundsUsed: number | null;
  maxDispatchRounds: number | null;
  consecutivePairRounds: number | null;
}

export interface TeamCollabInitialPromptItem {
  kind: "initial_prompt";
  id: string;
  text: string;
  timestamp: number;
  sourceSessionId: number | null;
}

export interface TeamCollabPlanRevisionItem {
  kind: "plan_revision";
  id: string;
  revision: WorkflowPlanRevisionRecord;
  timestamp: number;
}

export interface TeamCollabChildBarrierItem {
  kind: "child_barrier";
  id: string;
  barrierKind: "sub_workflow" | "child_issues";
  node: WorkflowRunNodeRecord | null;
  timestamp: number;
  childRunId: number | null;
  subWorkflowId: number | null;
  nestingDepth: number | null;
  childRunStatus: string | null;
  summary: string | null;
  activeStage: number | null;
  totalChildren: number | null;
  barrierReleased: boolean;
  childIssues: ChildIssueRecord[];
}

export type TeamCollabFeedItem =
  | TeamCollabInitialPromptItem
  | TeamCollabMemberSlotItem
  | TeamCollabEngineHandoffItem
  | TeamCollabUserSteerItem
  | TeamCollabDirectiveItem
  | TeamCollabPlanRevisionItem
  | TeamCollabChildBarrierItem;

export interface AssembleTeamCollabFeedInput {
  detail: WorkflowRunDetail;
  events: readonly WorkflowRunEventRecord[];
  sessions: readonly AgentSessionListItem[];
  pendingSteers?: readonly TeamCollabPendingSteer[];
  planRevisions?: readonly WorkflowPlanRevisionRecord[];
  childIssues?: readonly ChildIssueRecord[];
}

export type TeamCollabComposerMode =
  | "steer"
  | "directive_leader"
  | "disabled_unsupported"
  | "interactive_idle"
  | "disabled_status";

export type TeamCollabComposerReason =
  | "steer_ready"
  | "interactive_ready"
  | "directive_leader_ready"
  | "no_detail"
  | "run_failed_parked"
  | "run_waiting_approval"
  | "run_completed_review"
  | "run_terminal"
  | "no_running_node"
  | "non_steerable_node"
  | "synthetic_or_missing_session"
  | "tui_mode"
  | "provider_unsupported";

export interface TeamCollabDirectiveMember {
  id: number;
  name: string;
  abbr: string;
  avatarColor: string;
  isLeader: boolean;
  agentProfileId?: number | null;
  agentProfileName?: string | null;
  agentType?: AgentType | null;
  defaultModel?: string | null;
}

export interface TeamCollabComposerState {
  mode: TeamCollabComposerMode;
  disabled: boolean;
  canSendDirective?: boolean;
  directiveMembers?: readonly TeamCollabDirectiveMember[];
  leaderMember?: TeamCollabDirectiveMember | null;
  routeAllToLeader?: boolean;
  pickerMember?: TeamCollabDirectiveMember | null;
  targetNodeId: string | null;
  targetSessionId: number | null;
  targetMemberName: string | null;
  targetAgentType: AgentType | null;
  targetDisplayMode: "json" | "tui" | null;
  reason: TeamCollabComposerReason;
}

export interface ResolveTeamCollabComposerStateInput {
  detail: WorkflowRunDetail | null;
  feed: readonly TeamCollabFeedItem[];
  sessions: readonly AgentSessionListItem[];
  activeTurnBusy?: boolean;
  issueStatus?: IssueStatus | null;
}
