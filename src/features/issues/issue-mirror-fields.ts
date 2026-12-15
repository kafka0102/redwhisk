import {
  formatRelativeTime,
  type RelativeTimeFormatter,
} from "../../shared/time/relative-time";
import type { IssueRecord } from "./issue-commands";
import type { IssueBoardRecord } from "./issue-mirror-commands";

const ISSUE_MIRROR_FIELDS = [
  "source",
  "provider",
  "externalNumber",
  "remoteState",
  "remoteLabels",
  "syncStatus",
  "remoteClosedWhileRunning",
  "remoteReopened",
  "pullRequestUrl",
  "remoteAssignee",
] as const;

type IssueMirrorField = (typeof ISSUE_MIRROR_FIELDS)[number];
type IssueMirrorCarrier = IssueRecord &
  Partial<Pick<IssueBoardRecord, IssueMirrorField>>;

function hasOwnMirrorField(value: object, field: IssueMirrorField): boolean {
  return Object.prototype.hasOwnProperty.call(value, field);
}

function copyMirrorField<Field extends IssueMirrorField>(
  target: IssueMirrorCarrier,
  source: IssueMirrorCarrier,
  field: Field,
): void {
  target[field] = source[field];
}

export function retainIssueMirrorFields(
  previous: IssueBoardRecord,
  next: IssueRecord,
): IssueBoardRecord {
  const incoming = next as IssueMirrorCarrier;
  const retained: IssueMirrorCarrier = { ...incoming };
  for (const field of ISSUE_MIRROR_FIELDS) {
    if (!hasOwnMirrorField(incoming, field)) {
      copyMirrorField(retained, previous, field);
    }
  }
  return retained as IssueBoardRecord;
}

export function toBoardIssues(
  issues: readonly IssueRecord[],
): IssueBoardRecord[] {
  return issues.map((issue) => toBoardRecord(issue));
}

export function toCreatedBoardRecord(issue: IssueRecord): IssueBoardRecord {
  if (Object.prototype.hasOwnProperty.call(issue, "source")) {
    return toBoardRecord(issue);
  }
  return toBoardRecord({ ...issue, source: "local" });
}

type BoardRecordInput = IssueRecord &
  Partial<
    Pick<
      IssueBoardRecord,
      | "source"
      | "provider"
      | "externalNumber"
      | "remoteState"
      | "remoteLabels"
      | "syncStatus"
      | "remoteClosedWhileRunning"
      | "remoteReopened"
      | "pullRequestUrl"
      | "remoteAssignee"
    >
  >;

export interface IssueMirrorView {
  source: "local" | "remote";
  externalNumber: number | null;
  provider: "github" | "gitlab" | "multica" | null;
  pullRequestUrl: string | null;
  remoteLabels: string[];
  syncStatus: string | null;
  remoteClosedWhileRunning: boolean;
  remoteReopened: boolean;
}

export function toBoardRecord(issue: BoardRecordInput): IssueBoardRecord {
  const source =
    issue.source === "local" || issue.source === "remote" ? issue.source : "";
  return {
    ...issue,
    source,
    provider: issue.provider ?? null,
    externalNumber: issue.externalNumber ?? null,
    remoteState: issue.remoteState ?? null,
    remoteLabels: issue.remoteLabels ?? [],
    syncStatus: issue.syncStatus ?? null,
    remoteClosedWhileRunning: issue.remoteClosedWhileRunning ?? false,
    remoteReopened: issue.remoteReopened ?? false,
    pullRequestUrl: issue.pullRequestUrl ?? null,
    remoteAssignee: issue.remoteAssignee ?? null,
  };
}

export function readIssueMirror(issue: IssueBoardRecord): IssueMirrorView {
  return {
    source: issue.source === "remote" ? "remote" : "local",
    externalNumber: issue.externalNumber,
    provider:
      issue.provider === "gitlab"
        ? "gitlab"
        : issue.provider === "multica"
          ? "multica"
          : issue.provider === "github"
            ? "github"
            : null,
    pullRequestUrl:
      issue.pullRequestUrl != null && issue.pullRequestUrl.length > 0
        ? issue.pullRequestUrl
        : null,
    remoteLabels: issue.remoteLabels,
    syncStatus: issue.syncStatus,
    remoteClosedWhileRunning: issue.remoteClosedWhileRunning,
    remoteReopened: issue.remoteReopened,
  };
}

export function issueNumberLabel(
  issueNumber: number,
  mirror: IssueMirrorView,
): string {
  if (mirror.source === "remote" && mirror.externalNumber != null) {
    return mirror.provider === "multica"
      ? `MUL-${mirror.externalNumber}`
      : `#${mirror.externalNumber}`;
  }
  return `#${issueNumber}`;
}

export function issueForgeBadgeKey(
  mirror: IssueMirrorView,
):
  | "issues.githubBadge"
  | "issues.gitlabBadge"
  | "issues.multicaBadge"
  | "issues.localBadge" {
  if (mirror.source !== "remote") {
    return "issues.localBadge";
  }
  if (mirror.provider === "gitlab") {
    return "issues.gitlabBadge";
  }
  if (mirror.provider === "multica") {
    return "issues.multicaBadge";
  }
  return "issues.githubBadge";
}

export function linkedRequestLabel(mirror: IssueMirrorView): string | null {
  if (mirror.source !== "remote" || mirror.pullRequestUrl == null) {
    return null;
  }
  const path = mirror.pullRequestUrl.split(/[?#]/, 1)[0] ?? "";
  const segment = path.split("/").pop() ?? "";
  if (!/^\d+$/.test(segment)) {
    return null;
  }
  const prefix = mirror.provider === "gitlab" ? "MR" : "PR";
  return `${prefix} #${segment}`;
}

export function formatIssueAge(
  epochMilliseconds: number,
  now: number,
  labels: RelativeTimeFormatter,
): string {
  return formatRelativeTime(epochMilliseconds, labels, now);
}
