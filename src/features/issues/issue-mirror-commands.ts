import { invokeCommand } from "../../shared/commands/command-client";

import type { IssueRecord, IssueStatusTotals } from "./issue-commands";

export const ISSUE_SYNC_CHANGED_EVENT = "issue-sync-changed";

export interface IssueBoardRecord extends IssueRecord {
  source: string;
  provider: string | null;
  externalNumber: number | null;
  remoteState: string | null;
  remoteLabels: string[];
  syncStatus: string | null;
  remoteClosedWhileRunning: boolean;
  remoteReopened: boolean;
  pullRequestUrl: string | null;
  remoteAssignee?: IssueBoardAssignee | null;
}

export interface IssueBoardAssignee {
  login: string;
  name: string;
  avatarUrl: string | null;
}

export interface IssueBoardListResponse {
  issues: IssueBoardRecord[];
  statusTotals?: IssueStatusTotals;
}

export type IssueSyncOutcome =
  | "synced"
  | "skipped"
  | "credential_expired"
  | "cache_failed"
  | "coalesced";

export interface IssueSyncResult {
  outcome: IssueSyncOutcome;
}

export interface IssueSyncStatus {
  lastSyncedAt: number | null;
  syncError: string | null;
}

export interface IssueSyncChangedEvent {
  projectId: number;
  outcome: IssueSyncOutcome;
}

export interface SyncProjectIssuesOptions {
  fullSync?: boolean;
}

export function syncProjectIssues(
  projectId: number,
  options?: SyncProjectIssuesOptions,
): Promise<IssueSyncResult> {
  return invokeCommand<IssueSyncResult>(
    "sync_project_issues",
    options?.fullSync ? { projectId, fullSync: true } : { projectId },
  );
}

export function getIssueSyncStatus(
  projectId: number,
): Promise<IssueSyncStatus> {
  return invokeCommand<IssueSyncStatus>("get_issue_sync_status", { projectId });
}
