import type { SessionSidePanelTab } from "../agents/session-workspace/session-workspace-types";

export type IssueOpenIntent = "run";

export interface IssueOpenRequest {
  issueId: number;
  source?: "issues" | "session";
  sessionId?: number;
  restoreSidePanel?: boolean;
  sidePanelTab?: SessionSidePanelTab;
  intent?: IssueOpenIntent;
}

export function getIssueOpenRequestId(
  request: IssueOpenRequest | number | null | undefined,
): number | null {
  if (typeof request === "number") {
    return request;
  }

  return request?.issueId ?? null;
}

export function getIssueOpenRequestIntent(
  request: IssueOpenRequest | number | null | undefined,
): IssueOpenIntent | null {
  if (typeof request === "object" && request !== null) {
    return request.intent === "run" ? "run" : null;
  }

  return null;
}
