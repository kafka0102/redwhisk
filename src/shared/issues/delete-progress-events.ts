export const DELETE_PROGRESS_EVENT = "delete-progress";

export type DeleteProgressScope = "standalone_session" | "issue";

export type DeleteProgressPhase =
  | "deleting_remote_host"
  | "stopping_runtime"
  | "cleaning_worktree"
  | "deleting_record"
  | "cleaning_storage";

export interface DeleteProgressEvent {
  scope: DeleteProgressScope;
  projectId: number;
  issueId?: number;
  sessionId?: number;
  phase: DeleteProgressPhase;
  steps: DeleteProgressPhase[];
  detail?: string;
}

const DELETE_PROGRESS_SCOPES: ReadonlySet<unknown> = new Set([
  "standalone_session",
  "issue",
]);

const DELETE_PROGRESS_PHASES: ReadonlySet<unknown> = new Set([
  "deleting_remote_host",
  "stopping_runtime",
  "cleaning_worktree",
  "deleting_record",
  "cleaning_storage",
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isOptionalFiniteNumber(value: unknown): value is number | undefined {
  return value === undefined || isFiniteNumber(value);
}

function isDeleteProgressPhase(value: unknown): value is DeleteProgressPhase {
  return DELETE_PROGRESS_PHASES.has(value);
}

export function isDeleteProgressEvent(
  value: unknown,
): value is DeleteProgressEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    DELETE_PROGRESS_SCOPES.has(record.scope) &&
    isFiniteNumber(record.projectId) &&
    isOptionalFiniteNumber(record.issueId) &&
    isOptionalFiniteNumber(record.sessionId) &&
    isDeleteProgressPhase(record.phase) &&
    Array.isArray(record.steps) &&
    record.steps.length > 0 &&
    record.steps.every(isDeleteProgressPhase) &&
    (record.detail === undefined || typeof record.detail === "string")
  );
}
