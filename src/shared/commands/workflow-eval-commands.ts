import { invokeCommand } from "./command-client";

export type TelemetryOutcome =
  | "succeeded"
  | "failed"
  | "waiting_approval"
  | "rework"
  | "skipped";

export interface WorkflowRunNodeTelemetryRecord {
  id: number;
  runId: number;
  nodeId: string;
  attempt: number;
  sessionId: number | null;
  teamMemberId: number | null;
  agentType: string | null;
  processingMs: number;
  tokenInput: number;
  tokenOutput: number;
  tokenCache: number;
  toolCallsTotal: number;
  toolCallsFailed: number;
  reworkTriggered: number;
  reworkReason: string | null;
  outcome: TelemetryOutcome;
  startedAt: number;
  finishedAt: number;
}

export type RunEvalDimensionKey =
  | "delivery_outcome"
  | "control_flow"
  | "duration_efficiency"
  | "tool_economy"
  | "token_economy"
  | "error_recovery"
  | "delivery_completeness";

export interface RunEvalDimensionScore {
  key: RunEvalDimensionKey;
  weight: number;
  score: number;
  detail: string;
}

export type RunEvalRecommendationKind =
  | "increase_max_reworks"
  | "enable_require_confirm_after"
  | "append_node_instruction"
  | "adjust_team_max_dispatch_rounds";

export interface RunEvalRecommendation {
  id: string;
  kind: RunEvalRecommendationKind;
  title: string;
  description: string;
  targetNodeId: string | null;
  targetTeamId: number | null;
  payload: unknown;
  applied: boolean;
  appliedAt: number | null;
}

export interface WorkflowRunEvalRecord {
  id: number;
  runId: number;
  workflowDefinitionId: number;
  projectId: number;
  totalScore: number;
  passedThreshold: boolean;
  dimensions: RunEvalDimensionScore[];
  recommendations: RunEvalRecommendation[];
  summary: string;
  createdAt: number;
  autoReworkCount: number;
  humanRejectCount: number;
  blockingByCategory: Record<string, number>;
  retroAdvice: RunEvalRetroAdvice | null;
}

export interface GetWorkflowRunTelemetryAndEvalInput {
  runId: number;
}

export interface RecalculateWorkflowRunEvalInput {
  runId: number;
}

export interface WorkflowRunTelemetryAndEvalResponse {
  runId: number;
  telemetry: WorkflowRunNodeTelemetryRecord[];
  eval: WorkflowRunEvalRecord | null;
}

export interface ApplyRunEvalRecommendationInput {
  evalId: number;
  recommendationId: string;
  anchorId?: string | null;
  instructionText?: string | null;
}

export interface RunEvalAnchorOption {
  id: string;
  label: string;
  desc: string;
  insertLine: number;
  recommended: boolean;
  anchorKind: string;
  sectionHeader: string | null;
}

export interface PreviewRunEvalRecommendationInput {
  evalId: number;
  recommendationId: string;
  anchorId?: string | null;
  instructionText?: string | null;
}

export interface RunEvalRecommendationPreview {
  evalId: number;
  recommendationId: string;
  kind: RunEvalRecommendationKind;
  workflowName: string;
  targetNodeId: string | null;
  targetNodeName: string | null;
  targetTeamId: number | null;
  targetTeamName: string | null;
  fieldKey: string;
  fieldLabel: string;
  triggerReason: string;
  positionKey: string;
  positionReason: string;
  impactKey: string;
  impactNote: string;
  beforeValue: string;
  afterValue: string;
  selectedAnchorId: string | null;
  anchorOptions: RunEvalAnchorOption[];
  defaultSnippet: string | null;
  alreadySatisfied: boolean;
  applied: boolean;
}

export type RetroScope = "single_run" | "workflow_aggregate";

export type RetroDimensionKey =
  | "navigation"
  | "automation_checks"
  | "conventions"
  | "agents_md"
  | "tool_economy"
  | "gate_config"
  | "error_recovery";

export interface RetroEvidenceItem {
  patternKey: string;
  targetHint: string;
  title: string;
  summary: string;
  hitSessionCount: number;
  sampleExcerpts: string[];
  sessionIds: number[];
  runIds: number[];
}

export interface RetroDimensionBucket {
  dimension: RetroDimensionKey;
  evidenceCount: number;
  items: RetroEvidenceItem[];
}

export interface RetroReportRecord {
  id: number;
  projectId: number;
  workflowDefinitionId: number | null;
  runId: number | null;
  scope: RetroScope;
  analyzedSessionCount: number;
  skippedCleanSessionCount: number;
  dimensions: RetroDimensionBucket[];
  summary: string;
  deepDiveSessionId: number | null;
  createdAt: number;
}

export interface GenerateRetroReportInput {
  projectId: number;
  workflowDefinitionId?: number | null;
  runId?: number | null;
}

export interface ListRetroReportsInput {
  projectId: number;
  workflowDefinitionId?: number | null;
  runId?: number | null;
  limit?: number | null;
}

export interface RetroReportListResponse {
  reports: RetroReportRecord[];
}

export interface LaunchRetroDeepDiveInput {
  reportId: number;
  agentProfileId?: number | null;
}

export interface LaunchRetroDeepDiveResponse {
  reportId: number;
  sessionId: number;
}

export interface RunRetroEvidenceSummary {
  dimension: RetroDimensionKey;
  count: number;
}

export type RunManualRetroCandidateMode = "resume" | "new";

export interface RunManualRetroCandidate {
  targetId: string;
  nodeId: string;
  nodeName: string;
  memberId: number | null;
  memberName: string;
  attempt: number | null;
  sessionId: number | null;
  providerSessionId: string | null;
  mode: RunManualRetroCandidateMode;
  canResume: boolean;
  cannotResumeReason: string | null;
  isRecommended: boolean;
}

export interface RunEvalRetroAdvice {
  shouldRecommend: boolean;
  reasonCode: string;
  reason: string;
  highFrictionSessionCount: number;
  evidenceSummaryByDim: RunRetroEvidenceSummary[];
  recommendedTargetId: string | null;
  candidates: RunManualRetroCandidate[];
}

export interface LaunchRunManualRetroInput {
  runId: number;
  targetNodeId?: string | null;
  targetSessionId?: number | null;
  forceNewSession?: boolean | null;
}

export type LaunchRunManualRetroMode =
  | "resumed_dev_session"
  | "standalone_fallback";

export interface LaunchRunManualRetroResponse {
  runId: number;
  sessionId: number;
  targetNodeId: string;
  targetMemberName: string;
  mode: LaunchRunManualRetroMode;
  fallbackReason: string | null;
}

export function getWorkflowRunTelemetryAndEval(
  input: GetWorkflowRunTelemetryAndEvalInput,
): Promise<WorkflowRunTelemetryAndEvalResponse> {
  return invokeCommand<WorkflowRunTelemetryAndEvalResponse>(
    "get_workflow_run_telemetry_and_eval",
    { input },
  );
}

export function previewRunEvalRecommendation(
  input: PreviewRunEvalRecommendationInput,
): Promise<RunEvalRecommendationPreview> {
  return invokeCommand<RunEvalRecommendationPreview>(
    "preview_run_eval_recommendation",
    { input },
  );
}

export function applyRunEvalRecommendation(
  input: ApplyRunEvalRecommendationInput,
): Promise<WorkflowRunEvalRecord> {
  return invokeCommand<WorkflowRunEvalRecord>("apply_run_eval_recommendation", {
    input,
  });
}

export function recalculateWorkflowRunEval(
  input: RecalculateWorkflowRunEvalInput,
): Promise<WorkflowRunEvalRecord> {
  return invokeCommand<WorkflowRunEvalRecord>("recalculate_workflow_run_eval", {
    input,
  });
}

export function generateRetroReport(
  input: GenerateRetroReportInput,
): Promise<RetroReportRecord> {
  return invokeCommand<RetroReportRecord>("generate_retro_report", { input });
}

export function listRetroReports(
  input: ListRetroReportsInput,
): Promise<RetroReportListResponse> {
  return invokeCommand<RetroReportListResponse>("list_retro_reports", {
    input,
  });
}

export function launchRetroDeepDiveSession(
  input: LaunchRetroDeepDiveInput,
): Promise<LaunchRetroDeepDiveResponse> {
  return invokeCommand<LaunchRetroDeepDiveResponse>(
    "launch_retro_deep_dive_session",
    { input },
  );
}

export function launchRunManualRetro(
  input: LaunchRunManualRetroInput,
): Promise<LaunchRunManualRetroResponse> {
  return invokeCommand<LaunchRunManualRetroResponse>(
    "launch_run_manual_retro",
    { input },
  );
}
