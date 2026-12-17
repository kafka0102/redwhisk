import type { DialogMode } from "../issue-activity-types";
import type { IssueRecord, IssueStatus } from "../issue-commands";
import {
  issueNumberLabel,
  readIssueMirror,
  toBoardRecord,
} from "../issue-mirror-fields";

export function isPreExecutionIssueStage(
  status: IssueStatus | string | null | undefined,
): boolean {
  return status === "backlog" || status === "planning";
}

export function isDirectEditableBacklog(issue: IssueRecord | null): boolean {
  if (
    issue == null ||
    issue.linkedSessionId != null ||
    (issue.status !== "backlog" && issue.status !== "planning")
  ) {
    return false;
  }
  const source = (issue as { source?: string | null }).source;
  return source === "local" || source === "remote";
}

export function isIssueEditorOpen(input: {
  dialogMode: DialogMode | null;
  issue: IssueRecord | null;
  readOnlyEditRequested: boolean;
}): boolean {
  if (input.dialogMode == null) {
    return false;
  }
  if (input.dialogMode === "create") {
    return true;
  }
  if (input.readOnlyEditRequested) {
    return true;
  }
  return isDirectEditableBacklog(input.issue);
}

export function issueDetailTitleParts(issue: IssueRecord): {
  numberLabel: string;
  title: string;
} {
  const mirror = readIssueMirror(toBoardRecord(issue));
  return {
    numberLabel: issueNumberLabel(issue.number, mirror),
    title: issue.title,
  };
}

export function issueDetailHeading(issue: IssueRecord): string {
  const parts = issueDetailTitleParts(issue);
  return `${parts.numberLabel} · ${parts.title}`;
}

export function formatIssueDetailTimestamp(
  value: number | null | undefined,
  locale: string,
): string {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return "—";
  }

  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(value);
}
