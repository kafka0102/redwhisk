import type { StandaloneSessionStartProgressEvent } from "../agent-session-commands";

export const STANDALONE_SESSION_START_PROGRESS_EVENT =
  "standalone-session-start-progress";

let fallbackRequestSeq = 0;

/** 生成单次独立会话启动请求 ID，用于关联后端进度事件流。 */
export function createStandaloneStartRequestId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  fallbackRequestSeq += 1;
  return `standalone-start-${Date.now()}-${fallbackRequestSeq}`;
}

export function isStandaloneSessionStartProgressEvent(
  value: unknown,
): value is StandaloneSessionStartProgressEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.requestId === "string" &&
    record.requestId.trim().length > 0 &&
    typeof record.projectId === "number" &&
    (record.phase === "creating_worktree" ||
      record.phase === "copying_worktree_includes" ||
      record.phase === "running_setup_command" ||
      record.phase === "starting_session") &&
    (record.command === undefined || typeof record.command === "string")
  );
}
