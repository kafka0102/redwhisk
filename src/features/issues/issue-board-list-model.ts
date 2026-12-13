import { isTerminalIssueStatus } from "../../shared/issues/issue-stages";
import type { IssueRecord } from "./issue-commands";
import {
  readIssueMirror,
  toBoardRecord,
  type IssueMirrorView,
} from "./issue-mirror-fields";

export type IssueBoardView = "board" | "list";
export type IssueListBucket = "open" | "closed";

export function issueListBucket(issue: IssueRecord): IssueListBucket {
  const record = toBoardRecord(issue);
  if (record.source !== "remote") {
    return isTerminalIssueStatus(issue.status) ? "closed" : "open";
  }
  return record.remoteState === "open" ? "open" : "closed";
}

export interface IssueSearchTarget {
  title: string;
  number: number;
  externalNumber?: number | null;
}

export function issueTitleMatches(
  target: string | IssueSearchTarget,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  if (typeof target === "string") {
    return target.toLowerCase().includes(needle);
  }
  if (target.title.toLowerCase().includes(needle)) {
    return true;
  }
  if (`#${target.number}`.includes(needle)) {
    return true;
  }
  if (
    target.externalNumber != null &&
    `#${target.externalNumber}`.includes(needle)
  ) {
    return true;
  }
  return false;
}

export function filterIssuesByTitle<T extends IssueSearchTarget>(
  issues: readonly T[],
  query: string,
): T[] {
  return issues.filter((issue) => issueTitleMatches(issue, query));
}

export function issueBoardNumberLabel(
  issueNumber: number,
  mirror: IssueMirrorView,
): string {
  if (mirror.source === "remote" && mirror.externalNumber != null) {
    return `#${mirror.externalNumber}`;
  }
  return `#${issueNumber}`;
}

export function readIssueMirrorView(issue: IssueRecord): IssueMirrorView {
  return readIssueMirror(toBoardRecord(issue));
}

export function issueExecutionBadgeLabel(
  issue: Pick<
    IssueRecord,
    "linkedSessionId" | "linkedSessionStatus" | "linkedSessionAttention"
  >,
  t: (key: string) => string,
): string | null {
  if (issue.linkedSessionId == null) {
    return null;
  }
  if (issue.linkedSessionAttention === "requested") {
    return t("issues.executionWaitingConfirm");
  }
  switch (issue.linkedSessionStatus) {
    case "running":
      return t("issues.executionRunning");
    case "stopped":
      return t("issues.executionStopped");
    case "crashed":
      return t("issues.executionFailed");
    default:
      return t("issues.executionCompleted");
  }
}
