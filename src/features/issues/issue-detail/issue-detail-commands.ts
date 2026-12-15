import { invokeCommand } from "../../../shared/commands/command-client";

export interface GetIssueDetailInput {
  projectId: number;
  issueId: number;
}

export interface IssueDetailProjection {
  provider: string;
  repo: string;
  externalUrl: string;
  remoteState: string;
  authorLogin: string | null;
  assignees: string[];
  labels: string[];
}

export interface LinkedChangeRequestSummary {
  provider: string;
  url: string;
  number: number | null;
  state: string | null;
  checksOk: number | null;
  checksFailed: number | null;
  checksPending: number | null;
  title: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
}

export interface IssueLinkRecord {
  id: number;
  trackerKind: string;
  trackerInstance: string;
  scope: string;
  externalId: string;
  externalNumber: number | null;
  externalKey: string;
  externalUrl: string;
  role: string;
  remoteLifecycle: string;
  remoteStatusRaw: string;
  remoteRevision: string | null;
  authorLogin: string | null;
  assignees: string[];
  labels: string[];
  textSync: string;
  progressMode: string;
  syncStatus: string;
  canWrite: boolean;
  canEditComment: boolean;
  pendingOutboxCount: number;
  failedOutboxCount: number;
  lastOutboxError: string | null;
  syncedAt: number;
}

export interface ProjectIssueSourceSummary {
  id: number;
  trackerKind: string;
  trackerInstance: string;
  scope: string;
  enabled: boolean;
  defaultProgressMode: string;
}

export interface PreviewPublishIssueInput {
  projectId: number;
  issueId: number;
  sourceId: number;
}

export interface PreviewPublishIssueResponse {
  title: string;
  body: string;
  labels: string[];
  assignees: string[];
  attachmentsNote: string | null;
  targetSource: ProjectIssueSourceSummary;
}

export interface PublishIssueToRemoteInput {
  projectId: number;
  issueId: number;
  sourceId: number;
  title: string;
  body: string;
  assignees?: string[];
  labels?: string[];
  backfillProgressCard?: boolean;
}

export interface LinkExistingRemoteIssueInput {
  projectId: number;
  issueId: number;
  sourceId: number;
  remoteRefOrUrl: string;
  conflictStrategy: string;
}

export interface RefreshIssueLinkCapabilitiesInput {
  projectId: number;
  issueId: number;
  linkId: number;
}

export interface UnlinkIssueLinkInput {
  projectId: number;
  issueId: number;
  linkId: number;
}

export interface PushIssueTextToRemoteInput {
  projectId: number;
  issueId: number;
  linkId: number;
  expectedRev?: string | null;
  forceOverwrite?: boolean;
}

export interface RetryIssueLinkOutboxInput {
  projectId: number;
  issueId: number;
  linkId?: number | null;
}

export interface IssueDetailRecord {
  projection: IssueDetailProjection | null;
  linkedChangeRequests: LinkedChangeRequestSummary[];
  writebackPending: boolean;
  writebackError: string | null;
  unavailableBanner: UnavailableBanner | null;
  links: IssueLinkRecord[];
  availableSources: ProjectIssueSourceSummary[];
}

export type RecoveryAction = "keep_local" | "unlink" | "retry";

export interface UnavailableBanner {
  actions: RecoveryAction[];
  showsDeleteConfirmation: boolean;
}

export interface ApplyIssueRecoveryInput {
  projectId: number;
  issueId: number;
  action: RecoveryAction;
}

export interface RetryIssueCompletionWritebackInput {
  projectId: number;
  issueId: number;
}

export function getIssueDetail(
  input: GetIssueDetailInput,
): Promise<IssueDetailRecord> {
  return invokeCommand<IssueDetailRecord>("get_issue_detail", { input });
}

export function refreshIssueRemoteAvailability(
  input: GetIssueDetailInput,
): Promise<IssueDetailRecord> {
  return invokeCommand<IssueDetailRecord>("refresh_issue_remote_availability", {
    input,
  });
}

export function retryIssueCompletionWriteback(
  input: RetryIssueCompletionWritebackInput,
): Promise<void> {
  return invokeCommand<void>("retry_issue_completion_writeback", { input });
}

export function applyIssueRecovery(
  input: ApplyIssueRecoveryInput,
): Promise<IssueDetailRecord> {
  return invokeCommand<IssueDetailRecord>("apply_issue_recovery", { input });
}
