import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { tryDispatchWorkflowMergeConflictDirective } from "../../../shared/issues/workflow-merge-conflict-handoff";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import { injectSessionPromptWithResume } from "../inject-session-prompt-with-resume";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

vi.mock("../../../shared/issues/workflow-merge-conflict-handoff", () => ({
  tryDispatchWorkflowMergeConflictDirective: vi.fn(),
}));

vi.mock("../inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: vi.fn(),
}));

const issueCommandMocks = vi.hoisted(() => ({
  completeIssueFlow: vi.fn(),
}));

vi.mock("../../issues/issue-commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../issues/issue-commands")>()),
  completeIssueFlow: issueCommandMocks.completeIssueFlow,
}));

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    singleRowTopbar,
    topbarRightActions,
    workspace,
    memberTabs = [],
    onSelectWorkspaceTab,
  }: {
    singleRowTopbar?: boolean;
    topbarRightActions?: ReactNode;
    workspace: { sessionId: number; activeWorkspaceTab?: string };
    memberTabs?: SessionWorkspaceMemberTab[];
    onSelectWorkspaceTab: (sessionId: number, tab: string) => void;
  }) => (
    <div
      data-active-tab={workspace.activeWorkspaceTab}
      data-testid={`mock-workspace-${workspace.sessionId}`}
    >
      {singleRowTopbar ? (
        <div className="session-workspace-tabs__right-actions">
          {topbarRightActions}
        </div>
      ) : null}
      {memberTabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onSelectWorkspaceTab(workspace.sessionId, tab.id)}
        >
          {`open-${tab.id}`}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../session-side-panel/session-side-panel", () => ({
  SessionSidePanel: () => <aside data-testid="mock-session-side-panel" />,
}));

vi.mock("../session-workspace/session-workspace-commands", () => ({
  getProjectWorktreeChanges: vi
    .fn()
    .mockResolvedValue({ signature: "e", files: [] }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "e",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi
    .fn()
    .mockResolvedValue({ signature: "e", entries: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

const completeIssueFlowMock = issueCommandMocks.completeIssueFlow;
const dispatchHandoffMock = vi.mocked(
  tryDispatchWorkflowMergeConflictDirective,
);
const injectPromptMock = vi.mocked(injectSessionPromptWithResume);

function PaneHarness({
  initialSession,
}: {
  initialSession: AgentSessionListItem;
}) {
  const [sessions, setSessions] = useState([initialSession]);
  return (
    <I18nProvider fixedLocale="zh">
      <SingleWindowSessionsPane
        allSessions={sessions}
        executionMetaBySessionId={{
          [initialSession.sessionId]: {
            kind: "team",
            stageLabel: "实现",
            teamName: "研发小队",
            activeMemberAgentType: "codex",
            activeNodeStatus: "succeeded",
          },
        }}
        memberTabsBySessionId={{
          [initialSession.sessionId]: [
            {
              id: "member:201",
              sessionId: 201,
              label: "开发成员",
              status: "running",
              content: <div>member</div>,
            },
          ],
        }}
        refreshSessions={vi.fn().mockResolvedValue(sessions)}
        selectedSession={sessions[0]}
        setAllSessions={setSessions}
      />
    </I18nProvider>
  );
}

describe("SingleWindowSessionsPane 工作流合并冲突自动合并切回协作主 Tab", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    completeIssueFlowMock.mockReset();
    dispatchHandoffMock.mockReset();
    injectPromptMock.mockReset();
  });

  it("团队卡当前在成员 Tab 时点击自动合并后派发 Directive 并切回 session 主 Tab", async () => {
    const user = userEvent.setup();
    const teamCard = makeAgentSession({
      sessionId: 100,
      projectId: 7,
      issueId: 40,
      issueNumber: 40,
      issueTitle: "Team Merge Issue",
      issueStatus: "review",
      status: "running",
    });

    completeIssueFlowMock.mockResolvedValueOnce({
      action: "blocked",
      issue: {
        id: 40,
        number: 40,
        projectId: 7,
        title: "Team Merge Issue",
        description: "",
        attachments: [],
        labels: [],
        status: "review",
        linkedSessionId: 100,
        linkedSessionStatus: "running",
        linkedSessionAttention: "none",
        linkedSessionLogPath: null,
        linkedSessionLatestOutput: null,
        linkedSessionAgentProfileId: null,
        linkedSessionDisplayMode: null,
        linkedSessionProviderSessionId: null,
        linkedSessionAgentType: null,
        createdAt: 1,
        updatedAt: 2,
        statusChangedAt: 2,
        parentIssueId: null,
        stage: 0,
      },
      flow: null,
      message: "CONFLICT (content): merge conflict",
      mergeBlockReason: "merge_conflict",
      targetBranch: "main",
      workspaceBranch: "issue-40",
      workspacePath: "/tmp/wt-40",
      actualPath: "/tmp/wt-40",
      drifted: false,
      sessionId: 100,
      workflowRunId: 42,
    });
    dispatchHandoffMock.mockResolvedValueOnce({
      handled: true,
      runId: 42,
      displaySessionId: 100,
      directiveSessionId: 999,
    });

    render(<PaneHarness initialSession={teamCard} />);

    // 先切换到成员 Tab。
    await user.click(screen.getByRole("button", { name: "open-member:201" }));
    expect(screen.getByTestId("mock-workspace-100")).toHaveAttribute(
      "data-active-tab",
      "member:201",
    );

    // 触发标记完成 -> 合并冲突弹窗 -> 点击「自动合并」。
    await user.click(screen.getByRole("button", { name: "标记完成" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "自动合并" }));

    await waitFor(() => {
      expect(dispatchHandoffMock).toHaveBeenCalledWith({
        runId: 42,
        prompt: expect.any(String),
      });
    });
    expect(injectPromptMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("mock-workspace-100")).toHaveAttribute(
      "data-active-tab",
      "session",
    );
  });
});
