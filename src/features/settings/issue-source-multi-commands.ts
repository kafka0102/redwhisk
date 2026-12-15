import { invokeCommand } from "../../shared/commands/command-client";
import type {
  IssueProgressMode,
  IssueSyncScope,
} from "./issue-source-commands";

export interface ProjectIssueSourceRecord {
  id: number;
  projectId: number;
  trackerKind: string;
  trackerInstance: string;
  scope: string;
  enabled: boolean;
  syncScope: IssueSyncScope;
  syncFilterJson: string;
  syncIntervalSeconds: number;
  createDefault: boolean;
  writebackCloseOnComplete: boolean;
  writebackCloseOnPrMerge: boolean;
  writebackComment: boolean;
  defaultProgressMode: IssueProgressMode;
  baseUrl: string;
  workspaceId: string;
  workspaceName: string;
  remoteProjectId: string;
  remoteProjectName: string;
  hasPat: boolean;
  authStatus: string;
  accountLogin: string | null;
  syncCursor: string | null;
  lastSyncedAt: number | null;
  lastSyncError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateMulticaIssueSourceInput {
  projectId: number;
  baseUrl: string;
  pat?: string;
  workspaceId: string;
  workspaceName?: string;
  remoteProjectId: string;
  remoteProjectName?: string;
  enabled?: boolean;
  syncScope?: IssueSyncScope;
  syncFilterJson?: string;
  syncIntervalSeconds?: number;
  createDefault?: boolean;
  writebackCloseOnComplete?: boolean;
  writebackCloseOnPrMerge?: boolean;
  writebackComment?: boolean;
  defaultProgressMode?: IssueProgressMode;
  accountLogin?: string;
}

export interface UpdateMulticaIssueSourceInput {
  projectId: number;
  sourceId: number;
  baseUrl?: string;
  pat?: string;
  workspaceId?: string;
  workspaceName?: string;
  remoteProjectId?: string;
  remoteProjectName?: string;
  enabled?: boolean;
  syncScope?: IssueSyncScope;
  syncFilterJson?: string;
  syncIntervalSeconds?: number;
  createDefault?: boolean;
  writebackCloseOnComplete?: boolean;
  writebackCloseOnPrMerge?: boolean;
  writebackComment?: boolean;
  defaultProgressMode?: IssueProgressMode;
  accountLogin?: string;
}

export interface MulticaProjectOption {
  id: string;
  name: string;
  key: string | null;
}

export interface MulticaWorkspaceOption {
  id: string;
  name: string;
  slug: string | null;
  projects: MulticaProjectOption[];
}

export interface TestMulticaConnectionInput {
  projectId?: number;
  sourceId?: number;
  baseUrl: string;
  pat?: string;
}

export interface TestMulticaConnectionResponse {
  authStatus: string;
  accountLogin: string | null;
  viewerName: string | null;
  workspaces: MulticaWorkspaceOption[];
}

export interface ProjectIssueSourceSyncOutcome {
  sourceId: number;
  trackerKind: string;
  outcome: string;
  importedCount: number;
  updatedCount: number;
  timelinesSynced: number;
  syncCursor: string | null;
  lastSyncedAt: number | null;
  lastSyncError: string | null;
}

export function listProjectIssueSources(
  projectId: number,
): Promise<ProjectIssueSourceRecord[]> {
  return invokeCommand<ProjectIssueSourceRecord[]>(
    "list_project_issue_sources",
    { projectId },
  );
}

export function createMulticaIssueSource(
  input: CreateMulticaIssueSourceInput,
): Promise<ProjectIssueSourceRecord> {
  return invokeCommand<ProjectIssueSourceRecord>(
    "create_multica_issue_source",
    { input },
  );
}

export function updateMulticaIssueSource(
  input: UpdateMulticaIssueSourceInput,
): Promise<ProjectIssueSourceRecord> {
  return invokeCommand<ProjectIssueSourceRecord>(
    "update_multica_issue_source",
    { input },
  );
}

export function deleteProjectIssueSource(
  projectId: number,
  sourceId: number,
): Promise<void> {
  return invokeCommand<void>("delete_project_issue_source", {
    projectId,
    sourceId,
  });
}

export function testMulticaConnection(
  input: TestMulticaConnectionInput,
): Promise<TestMulticaConnectionResponse> {
  return invokeCommand<TestMulticaConnectionResponse>(
    "test_multica_connection",
    { input },
  );
}

export function clearMulticaPat(
  projectId: number,
  sourceId: number,
): Promise<ProjectIssueSourceRecord> {
  return invokeCommand<ProjectIssueSourceRecord>("clear_multica_pat", {
    projectId,
    sourceId,
  });
}

export function syncProjectIssueSource(
  projectId: number,
  sourceId: number,
): Promise<ProjectIssueSourceSyncOutcome> {
  return invokeCommand<ProjectIssueSourceSyncOutcome>(
    "sync_project_issue_source",
    { projectId, sourceId },
  );
}
