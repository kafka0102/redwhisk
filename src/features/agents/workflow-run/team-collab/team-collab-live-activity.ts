import type { TeamCollabLiveActivity } from "./team-collab-types";

export type LiveActivityAction =
  | { type: "prune"; runId: number }
  | {
      type: "set";
      runId: number;
      nodeId: string;
      activity: TeamCollabLiveActivity;
    };

export function liveActivityReducer(
  prev: Record<string, TeamCollabLiveActivity>,
  action: LiveActivityAction,
): Record<string, TeamCollabLiveActivity> {
  if (action.type === "prune") {
    const prefix = `${action.runId}:`;
    const next: Record<string, TeamCollabLiveActivity> = {};
    let changed = false;
    for (const [key, val] of Object.entries(prev)) {
      if (key.startsWith(prefix)) {
        next[key] = val;
      } else {
        changed = true;
      }
    }
    return changed ? next : prev;
  }
  const key = `${action.runId}:${action.nodeId}`;
  const existing = prev[key];
  if (
    existing &&
    existing.isTurnRunning === action.activity.isTurnRunning &&
    existing.summary === action.activity.summary &&
    existing.effort === action.activity.effort
  ) {
    return prev;
  }
  return { ...prev, [key]: action.activity };
}
