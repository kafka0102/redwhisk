import type { AgentType } from "../../../../shared/agents/agent-type";
import type { WorkflowNodeType } from "../../../../shared/commands/workflow-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
  WorkflowSteerDeliveryMode,
} from "../../../../shared/commands/workflow-run-commands";
import type { AgentSessionListItem } from "../../agent-session-commands";
import type { MessageStreamEntry } from "../../message-stream/message-stream-types";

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

export interface TeamCollabParsedGateResult {
  artifacts: TeamCollabArtifact[];
  findings: TeamCollabFinding[];
  actionRequired: string | null;
}

export type TeamCollabStepKind = "thinking" | "tool" | "output" | "steer";

export interface TeamCollabStepItem {
  id: string;
  kind: TeamCollabStepKind;
  label: string;
  detail?: string;
  status?: string;
  timestamp?: number | null;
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
}

export type TeamCollabSlotPhase = "streaming" | "gate" | "settled";

export interface TeamCollabMemberSlotItem {
  kind: "member_slot";
  id: string;
  nodeId: string;
  attempt: number;
  reworkCount: number;
  isLatestAttempt: boolean;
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
  embeddedSteers: TeamCollabEmbeddedSteer[];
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
}

export type TeamCollabFeedItem =
  | TeamCollabMemberSlotItem
  | TeamCollabEngineHandoffItem
  | TeamCollabUserSteerItem;

export interface AssembleTeamCollabFeedInput {
  detail: WorkflowRunDetail;
  events: readonly WorkflowRunEventRecord[];
  sessions: readonly AgentSessionListItem[];
  pendingSteers?: readonly TeamCollabPendingSteer[];
}

export interface MapTimelineEntriesToCollabStepsInput {
  entries: readonly MessageStreamEntry[];
  nodeType: WorkflowNodeType;
  embeddedSteers?: readonly TeamCollabEmbeddedSteer[];
}

export interface MapTimelineEntriesToCollabStepsResult {
  steps: TeamCollabStepItem[];
  liveStatus: string | null;
  streamDraft: string | null;
}

export type TeamCollabComposerMode =
  | "steer"
  | "disabled_unsupported"
  | "interactive_idle"
  | "disabled_status";

export type TeamCollabComposerReason =
  | "steer_ready"
  | "interactive_ready"
  | "no_detail"
  | "run_not_running"
  | "no_running_node"
  | "non_steerable_node"
  | "synthetic_or_missing_session"
  | "tui_mode"
  | "provider_unsupported";

export interface TeamCollabComposerState {
  mode: TeamCollabComposerMode;
  disabled: boolean;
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
}
