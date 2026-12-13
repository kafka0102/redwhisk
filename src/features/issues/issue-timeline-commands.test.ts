import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../shared/commands/command-client";
import { addIssueComment } from "./issue-timeline-commands";

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

describe("issue-timeline-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue(undefined);
  });

  it("invokes add_issue_comment with projectId, issueId and body", async () => {
    await addIssueComment({
      projectId: 3,
      issueId: 42,
      body: "Ready for review",
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("add_issue_comment", {
      input: {
        projectId: 3,
        issueId: 42,
        body: "Ready for review",
      },
    });
  });
});
