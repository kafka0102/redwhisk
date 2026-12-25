import type { IssueLabelRecord, IssueRecord } from "./issue-commands";
import { readIssueMirror, toBoardRecord } from "./issue-mirror-fields";

const EMPTY_PROJECT_LABELS: IssueLabelRecord[] = [];
const EMPTY_REMOTE_LABELS: string[] = [];
const partitionCache = new WeakMap<
  IssueRecord,
  { projectLabels: IssueLabelRecord[]; remoteLabels: string[] }
>();

export function partitionIssueLabels(issue: IssueRecord): {
  projectLabels: IssueLabelRecord[];
  remoteLabels: string[];
} {
  const cached = partitionCache.get(issue);
  if (cached) {
    return cached;
  }
  const mirror = readIssueMirror(toBoardRecord(issue));
  const projectLabels = issue.labels ?? EMPTY_PROJECT_LABELS;
  const result = {
    projectLabels,
    remoteLabels: visibleHostLabels(
      mirror.source,
      mirror.remoteLabels,
      projectLabels,
    ),
  };
  partitionCache.set(issue, result);
  return result;
}

export function issueHasVisibleLabels(issue: IssueRecord): boolean {
  const labels = partitionIssueLabels(issue);
  return labels.projectLabels.length > 0 || labels.remoteLabels.length > 0;
}

function sameLabelName(left: string, right: string): boolean {
  return left.localeCompare(right, "en", { sensitivity: "accent" }) === 0;
}

function visibleHostLabels(
  source: "local" | "remote",
  remoteLabels: readonly string[],
  projectLabels: readonly { name: string }[],
): string[] {
  if (source !== "remote" || remoteLabels.length === 0) {
    return EMPTY_REMOTE_LABELS;
  }
  const filtered = remoteLabels.filter(
    (hostLabel) =>
      !projectLabels.some((projectLabel) =>
        sameLabelName(projectLabel.name, hostLabel),
      ),
  );
  if (filtered.length === 0) {
    return EMPTY_REMOTE_LABELS;
  }
  return filtered.length === remoteLabels.length
    ? (remoteLabels as string[])
    : filtered;
}
