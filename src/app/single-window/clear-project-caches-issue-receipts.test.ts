import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  clearSessionSkillReceiptsCacheForTest,
  fetchSessionSkillReceiptsCached,
} from "../../features/agents/session-side-panel/session-skill-receipts-cache";
import {
  clearSessionWorkspaceCache,
  clearSessionWorkspaceCacheForTest,
} from "../../features/agents/session-workspace/session-workspace-cache-store";
import {
  clearIssueQueryCacheForTest,
  fetchIssueByIdCached,
} from "../../shared/issues/issue-query-commands";
import type { IssueRecord } from "../../shared/issues/issue-record-types";
import { clearProjectCaches } from "./clear-project-caches";

function makeIssue(projectId: number, id: number): IssueRecord {
  return {
    id,
    number: id,
    projectId,
    title: `Issue ${projectId}-${id}`,
    description: "",
    attachments: [],
    labels: [],
    status: "running",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1,
    updatedAt: 1,
    statusChangedAt: 1,
    parentIssueId: null,
    stage: 0,
  };
}

describe("clearProjectCaches & clearSessionWorkspaceCache with issue/skill-receipts caches", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    clearIssueQueryCacheForTest();
    clearSessionSkillReceiptsCacheForTest();
    clearSessionWorkspaceCacheForTest();
    invokeCommandMock.mockImplementation(
      async (
        command: string,
        args?: {
          input?: { projectId: number; issueId: number };
          sessionId?: number;
        },
      ) => {
        if (command === "get_issue" && args?.input) {
          return makeIssue(args.input.projectId, args.input.issueId);
        }
        if (command === "list_session_skill_receipts") {
          return { receipts: [] };
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    );
  });

  it("clears project 1 issue query and skill receipt caches while preserving project 2 and clearing session 22 via clearSessionWorkspaceCache", async () => {
    await fetchIssueByIdCached({ projectId: 1, issueId: 10 });
    await fetchIssueByIdCached({ projectId: 2, issueId: 20 });
    await fetchSessionSkillReceiptsCached(11, { projectId: 1 });
    await fetchSessionSkillReceiptsCached(22, { projectId: 2 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(4);

    clearProjectCaches(1);

    // Project 2 stays cached.
    await fetchIssueByIdCached({ projectId: 2, issueId: 20 });
    await fetchSessionSkillReceiptsCached(22, { projectId: 2 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(4);

    // Project 1 refetches both.
    await fetchIssueByIdCached({ projectId: 1, issueId: 10 });
    await fetchSessionSkillReceiptsCached(11, { projectId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(6);

    // clearSessionWorkspaceCache(22) clears session 22 skill receipts, leaves project 1 session 11 cached.
    clearSessionWorkspaceCache(22);
    await fetchSessionSkillReceiptsCached(11, { projectId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(6);

    await fetchSessionSkillReceiptsCached(22, { projectId: 2 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(7);
  });
});
