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

export function isIssueEditorOpen(input: {
  dialogMode: DialogMode | null;
  readOnlyEditRequested: boolean;
}): boolean {
  return (
    input.dialogMode === "create" ||
    (input.dialogMode === "edit" && input.readOnlyEditRequested)
  );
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
