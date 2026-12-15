import { describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../../shared/commands/command-client";
import {
  linkExistingRemoteIssue,
  previewPublishIssueToRemote,
  publishIssueToRemote,
  pushIssueTextToRemote,
  refreshIssueLinkCapabilities,
  retryIssueLinkOutbox,
  unlinkIssueLink,
} from "./issue-link-commands";

vi.mock("../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

describe("issue-link-commands", () => {
  it("invokes all link commands with expected command names and input payloads", async () => {
    const invokeMock = vi.mocked(invokeCommand);
    invokeMock.mockResolvedValue({});

    await previewPublishIssueToRemote({
      projectId: 1,
      issueId: 2,
      sourceId: 3,
    });
    expect(invokeMock).toHaveBeenCalledWith("preview_publish_issue_to_remote", {
      input: { projectId: 1, issueId: 2, sourceId: 3 },
    });

    await publishIssueToRemote({
      projectId: 1,
      issueId: 2,
      sourceId: 3,
      title: "T",
      body: "B",
      assignees: ["alice"],
      labels: ["bug"],
      backfillProgressCard: true,
    });
    expect(invokeMock).toHaveBeenCalledWith("publish_issue_to_remote", {
      input: {
        projectId: 1,
        issueId: 2,
        sourceId: 3,
        title: "T",
        body: "B",
        assignees: ["alice"],
        labels: ["bug"],
        backfillProgressCard: true,
      },
    });

    await linkExistingRemoteIssue({
      projectId: 1,
      issueId: 2,
      sourceId: 3,
      remoteRefOrUrl: "#45",
      conflictStrategy: "pull",
    });
    expect(invokeMock).toHaveBeenCalledWith("link_existing_remote_issue", {
      input: {
        projectId: 1,
        issueId: 2,
        sourceId: 3,
        remoteRefOrUrl: "#45",
        conflictStrategy: "pull",
      },
    });

    await refreshIssueLinkCapabilities({
      projectId: 1,
      issueId: 2,
      linkId: 9,
    });
    expect(invokeMock).toHaveBeenCalledWith("refresh_issue_link_capabilities", {
      input: { projectId: 1, issueId: 2, linkId: 9 },
    });

    await unlinkIssueLink({ projectId: 1, issueId: 2, linkId: 9 });
    expect(invokeMock).toHaveBeenCalledWith("unlink_issue_link", {
      input: { projectId: 1, issueId: 2, linkId: 9 },
    });

    await pushIssueTextToRemote({
      projectId: 1,
      issueId: 2,
      linkId: 9,
      expectedRev: "rev-1",
      forceOverwrite: false,
    });
    expect(invokeMock).toHaveBeenCalledWith("push_issue_text_to_remote", {
      input: {
        projectId: 1,
        issueId: 2,
        linkId: 9,
        expectedRev: "rev-1",
        forceOverwrite: false,
      },
    });

    await retryIssueLinkOutbox({ projectId: 1, issueId: 2, linkId: 9 });
    expect(invokeMock).toHaveBeenCalledWith("retry_issue_link_outbox", {
      input: { projectId: 1, issueId: 2, linkId: 9 },
    });
  });
});
