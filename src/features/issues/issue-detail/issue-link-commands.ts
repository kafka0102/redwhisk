import { invokeCommand } from "../../../shared/commands/command-client";
import type {
  IssueDetailRecord,
  IssueLinkRecord,
  LinkExistingRemoteIssueInput,
  PreviewPublishIssueInput,
  PreviewPublishIssueResponse,
  ProjectIssueSourceSummary,
  PublishIssueToRemoteInput,
  PushIssueTextToRemoteInput,
  RefreshIssueLinkCapabilitiesInput,
  RetryIssueLinkOutboxInput,
  UnlinkIssueLinkInput,
} from "./issue-detail-commands";

export type {
  IssueDetailRecord,
  IssueLinkRecord,
  LinkExistingRemoteIssueInput,
  PreviewPublishIssueInput,
  PreviewPublishIssueResponse,
  ProjectIssueSourceSummary,
  PublishIssueToRemoteInput,
  PushIssueTextToRemoteInput,
  RefreshIssueLinkCapabilitiesInput,
  RetryIssueLinkOutboxInput,
  UnlinkIssueLinkInput,
};

export function previewPublishIssueToRemote(
  input: PreviewPublishIssueInput,
): Promise<PreviewPublishIssueResponse> {
  return invokeCommand<PreviewPublishIssueResponse>(
    "preview_publish_issue_to_remote",
    { input },
  );
}

export function publishIssueToRemote(
  input: PublishIssueToRemoteInput,
): Promise<IssueLinkRecord> {
  return invokeCommand<IssueLinkRecord>("publish_issue_to_remote", { input });
}

export function linkExistingRemoteIssue(
  input: LinkExistingRemoteIssueInput,
): Promise<IssueLinkRecord> {
  return invokeCommand<IssueLinkRecord>("link_existing_remote_issue", {
    input,
  });
}

export function refreshIssueLinkCapabilities(
  input: RefreshIssueLinkCapabilitiesInput,
): Promise<IssueLinkRecord> {
  return invokeCommand<IssueLinkRecord>("refresh_issue_link_capabilities", {
    input,
  });
}

export function unlinkIssueLink(
  input: UnlinkIssueLinkInput,
): Promise<IssueDetailRecord> {
  return invokeCommand<IssueDetailRecord>("unlink_issue_link", { input });
}

export function pushIssueTextToRemote(
  input: PushIssueTextToRemoteInput,
): Promise<IssueLinkRecord> {
  return invokeCommand<IssueLinkRecord>("push_issue_text_to_remote", { input });
}

export function retryIssueLinkOutbox(
  input: RetryIssueLinkOutboxInput,
): Promise<IssueDetailRecord> {
  return invokeCommand<IssueDetailRecord>("retry_issue_link_outbox", { input });
}
