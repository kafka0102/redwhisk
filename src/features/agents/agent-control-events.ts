// Lightweight Agent control-channel event contract (mirrors
// `src-tauri/src/types/agent_session_control.rs`).

import type { AgentPermissionRequest } from "./agent-stream-types";

/** Lightweight control event channel name (must stay in sync with backend). */
export const AGENT_SESSION_CONTROL_EVENT = "agent-session-control-event";

export type AgentSessionControlEvent =
  | { type: "permission_requested"; request: AgentPermissionRequest }
  | { type: "permission_resolved"; requestId: string }
  | { type: "turn_completed"; turnId: string | null }
  | { type: "turn_failed"; turnId: string | null; error: string };

export interface AgentSessionControlEventEnvelope {
  projectId: number;
  sessionId: number;
  seq: number;
  epoch: string;
  event: AgentSessionControlEvent;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isPermissionRequestLike(
  value: unknown,
): value is AgentPermissionRequest {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    typeof value.kind === "string" &&
    Array.isArray(value.actions)
  );
}

function isAgentSessionControlEvent(
  value: unknown,
): value is AgentSessionControlEvent {
  if (!isRecord(value)) {
    return false;
  }
  switch (value.type) {
    case "permission_requested":
      return isPermissionRequestLike(value.request);
    case "permission_resolved":
      return typeof value.requestId === "string";
    case "turn_completed":
      return isNullableString(value.turnId);
    case "turn_failed":
      return isNullableString(value.turnId) && typeof value.error === "string";
    default:
      return false;
  }
}

export function isAgentSessionControlEventEnvelope(
  value: unknown,
): value is AgentSessionControlEventEnvelope {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.projectId === "number" &&
    typeof value.sessionId === "number" &&
    typeof value.seq === "number" &&
    typeof value.epoch === "string" &&
    isAgentSessionControlEvent(value.event)
  );
}
