import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { getOriginalSessionAvailability } from "../original-session-commands";
import { SessionIssuePanel } from "./session-issue-panel";

vi.mock("../original-session-commands", () => ({
  getOriginalSessionAvailability: vi.fn(),
}));

const mockedProbe = vi.mocked(getOriginalSessionAvailability);

function makeCompletedSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return {
    sessionId: 42,
    number: 1,
    projectId: 7,
    projectName: "Demo",
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    issueSource: null,
    issueExternalProvider: null,
    agentProfileId: 1,
    agentProfileName: "Codex",
    canCompleteClean: false,
    canCompleteAgentCommit: false,
    title: "Standalone",
    agentType: "codex",
    displayMode: "json",
    status: "closed",
    attention: "none",
    isTurnRunning: false,
    workspaceMode: "worktree",
    workingDir: "/tmp/missing-ws",
    workspacePath: "/tmp/missing-ws",
    originBranch: "main",
    targetBranch: "main",
    workspaceBranch: "session-1",
    worktreeOwner: "redwhisk",
    logPath:
      "/tmp/data/session-logs/archive/project-7/archive-project-7-standalone-session-42.jsonl",
    runtimeLogPath: null,
    latestOutput: null,
    workflowSkillName: null,
    lastActiveAt: 1,
    startedAt: 1,
    closedAt: 2,
    processingMs: 0,
    lastOutputAt: null,
    startupModel: null,
    tokenInput: null,
    tokenOutput: null,
    tokenCache: null,
    providerSessionId: "provider-42",
    originalSessionUnavailableReason: null,
    sessionKind: "standalone",
    parentSessionId: null,
    workflowRunNodeId: null,
    ...overrides,
  };
}

describe("SessionIssuePanel on-demand original session availability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("disables button and shows hint after on-demand probe reports missing directory", async () => {
    mockedProbe.mockResolvedValueOnce({
      sessionId: 42,
      unavailableReason: "project_dir_missing",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          isOpeningOriginalSession={false}
          issueId={null}
          issueTitle={null}
          projectId={7}
          session={makeCompletedSession()}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "打开原始会话" }),
      ).toBeDisabled();
    });
    expect(mockedProbe).toHaveBeenCalledWith({ projectId: 7, sessionId: 42 });
    expect(
      document.querySelector(".session-issue-panel__resume-hint")?.textContent,
    ).toBe("原工作区目录与项目主目录均已不存在，无法打开原始会话。");
  });

  it("disables button via isOpeningOriginalSession independently of on-demand probe result", async () => {
    let resolveProbe!: (value: {
      sessionId: number;
      unavailableReason: null;
    }) => void;
    mockedProbe.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveProbe = resolve;
      }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          isOpeningOriginalSession
          issueId={null}
          issueTitle={null}
          projectId={7}
          session={makeCompletedSession()}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    expect(mockedProbe).toHaveBeenCalledWith({ projectId: 7, sessionId: 42 });
    await act(async () => {
      resolveProbe({ sessionId: 42, unavailableReason: null });
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "打开原始会话" })).toBeDisabled();
    expect(
      document.querySelector(".session-issue-panel__resume-hint"),
    ).toBeNull();
  });
});
