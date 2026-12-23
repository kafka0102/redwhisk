export const COMPLETION_PROGRESS_EVENT = "completion-progress";

export type CompletionProgressScope =
  | "issue_flow"
  | "issue_no_session"
  | "standalone_session";

export type CompletionProgressRoute =
  | "merge_to_base"
  | "no_merge"
  | "open_pull_request"
  | "remote_close_only"
  | "standalone_worktree";

export type CompletionNoMergeReason =
  | "current_branch"
  | "no_new_commits"
  | "keep_external_worktree"
  | "already_merged";

export type CompletionProgressPhase =
  | "detecting_workspace"
  | "discarding_changes"
  | "merging_worktree"
  | "cleaning_worktree"
  | "pushing_branch"
  | "publishing_change_request"
  | "closing_remote_issue"
  | "archiving_and_completing"
  | "committing_completion";

export interface CompletionProgressEvent {
  scope: CompletionProgressScope;
  projectId: number;
  issueId?: number;
  sessionId?: number;
  route: CompletionProgressRoute;
  phase: CompletionProgressPhase;
  steps: CompletionProgressPhase[];
  noMergeReason?: CompletionNoMergeReason;
  detail?: string;
}

const COMPLETION_PROGRESS_SCOPES: ReadonlySet<unknown> = new Set([
  "issue_flow",
  "issue_no_session",
  "standalone_session",
]);

const COMPLETION_PROGRESS_ROUTES: ReadonlySet<unknown> = new Set([
  "merge_to_base",
  "no_merge",
  "open_pull_request",
  "remote_close_only",
  "standalone_worktree",
]);

const COMPLETION_NO_MERGE_REASONS: ReadonlySet<unknown> = new Set([
  "current_branch",
  "no_new_commits",
  "keep_external_worktree",
  "already_merged",
]);

const COMPLETION_PROGRESS_PHASES: ReadonlySet<unknown> = new Set([
  "detecting_workspace",
  "discarding_changes",
  "merging_worktree",
  "cleaning_worktree",
  "pushing_branch",
  "publishing_change_request",
  "closing_remote_issue",
  "archiving_and_completing",
  "committing_completion",
]);

function isOptionalNumber(value: unknown): value is number | undefined {
  return value === undefined || typeof value === "number";
}

function isCompletionProgressPhase(
  value: unknown,
): value is CompletionProgressPhase {
  return COMPLETION_PROGRESS_PHASES.has(value);
}

function isCompletionNoMergeReason(
  value: unknown,
): value is CompletionNoMergeReason {
  return COMPLETION_NO_MERGE_REASONS.has(value);
}

export function isCompletionProgressEvent(
  value: unknown,
): value is CompletionProgressEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    COMPLETION_PROGRESS_SCOPES.has(record.scope) &&
    typeof record.projectId === "number" &&
    isOptionalNumber(record.issueId) &&
    isOptionalNumber(record.sessionId) &&
    COMPLETION_PROGRESS_ROUTES.has(record.route) &&
    isCompletionProgressPhase(record.phase) &&
    Array.isArray(record.steps) &&
    record.steps.length > 0 &&
    record.steps.every(isCompletionProgressPhase) &&
    (record.noMergeReason === undefined ||
      isCompletionNoMergeReason(record.noMergeReason)) &&
    (record.detail === undefined || typeof record.detail === "string")
  );
}
