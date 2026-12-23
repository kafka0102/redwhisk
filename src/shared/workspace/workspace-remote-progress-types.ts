export const WORKSPACE_REMOTE_PROGRESS_EVENT = "workspace-remote-progress";

export type WorkspaceRemoteOperation = "pull" | "push";

export type WorkspaceRemoteProgressPhase =
  | "fetching_remote"
  | "fast_forwarding"
  | "integrating_remote"
  | "pushing_remote";

export interface WorkspaceRemoteProgressEvent {
  projectId: number;
  workspacePath: string;
  operation: WorkspaceRemoteOperation;
  phase: WorkspaceRemoteProgressPhase;
  steps: WorkspaceRemoteProgressPhase[];
  detail?: string;
}

function isWorkspaceRemoteOperation(
  value: unknown,
): value is WorkspaceRemoteOperation {
  return value === "pull" || value === "push";
}

function isWorkspaceRemoteProgressPhase(
  value: unknown,
): value is WorkspaceRemoteProgressPhase {
  return (
    value === "fetching_remote" ||
    value === "fast_forwarding" ||
    value === "integrating_remote" ||
    value === "pushing_remote"
  );
}

export function isWorkspaceRemoteProgressEvent(
  value: unknown,
): value is WorkspaceRemoteProgressEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.projectId === "number" &&
    typeof record.workspacePath === "string" &&
    isWorkspaceRemoteOperation(record.operation) &&
    isWorkspaceRemoteProgressPhase(record.phase) &&
    Array.isArray(record.steps) &&
    record.steps.length > 0 &&
    record.steps.every(isWorkspaceRemoteProgressPhase) &&
    (record.detail === undefined || typeof record.detail === "string")
  );
}
