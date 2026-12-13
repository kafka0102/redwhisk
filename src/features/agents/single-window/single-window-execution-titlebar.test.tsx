import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

const paneSpy = vi.hoisted(() => ({
  lastProps: null as Record<string, unknown> | null,
}));

vi.mock("../session-pane/agents-session-pane", () => ({
  AgentsSessionPane: (props: Record<string, unknown>) => {
    paneSpy.lastProps = props;
    const linkedIssue = props.linkedIssue as {
      issueId: number;
      issueNumber: number;
    } | null;
    const onOpenIssue = props.onOpenIssue as
      | ((issueId: number) => void)
      | undefined;
    const onPromoteToWorkflow = props.onPromoteToWorkflow as
      | (() => void)
      | undefined;
    const onApproveTeamGate = props.onApproveTeamGate as
      | (() => void)
      | undefined;
    const onRerunTeamUpstream = props.onRerunTeamUpstream as
      | (() => void)
      | undefined;
    return (
      <div
        data-execution-kind={String(props.executionKind ?? "")}
        data-has-team-collab={String(Boolean(props.teamCollabContent))}
        data-has-waiting-gate={String(Boolean(props.hasWaitingApprovalGate))}
        data-member-count={String(
          ((props.memberTabs as unknown[]) ?? []).length,
        )}
        data-team-name={String(props.teamName ?? "")}
      >
        {linkedIssue && onOpenIssue ? (
          <button
            type="button"
            onClick={() => onOpenIssue(linkedIssue.issueId)}
          >
            open-issue-bridge
          </button>
        ) : null}
        {onPromoteToWorkflow ? (
          <button type="button" onClick={onPromoteToWorkflow}>
            promote-bridge
          </button>
        ) : null}
        {onApproveTeamGate ? (
          <button type="button" onClick={onApproveTeamGate}>
            approve-bridge
          </button>
        ) : null}
        {onRerunTeamUpstream ? (
          <button type="button" onClick={onRerunTeamUpstream}>
            rerun-bridge
          </button>
        ) : null}
      </div>
    );
  },
}));

vi.mock("../session-workspace/use-session-workspace-cache", () => ({
  useSessionWorkspaceCache: () => ({
    activeWorkspaceTab: "session",
    sidePanelTab: "issue",
    setSidePanelTab: vi.fn(),
    cacheVersion: 0,
    getWorkspaceTabState: () => ({
      activeWorkspaceTab: "session",
      fileTab: null,
      changeTab: null,
      openSubagentIds: [],
    }),
    selectWorkspaceTabForSession: vi.fn(),
    openFilePathForSession: vi.fn(),
    openSubagentTabForSession: vi.fn(),
    changes: [],
    changedFileKinds: new Map(),
    directoryKinds: new Map(),
    changesErrorMessage: null,
    commitHistory: [],
    isCommitFromWorktree: false,
    baseBranch: null,
    commitHistoryErrorMessage: null,
    fileTree: [],
    fileTreeErrorMessage: null,
    isCommitHistoryLoading: false,
    isChangesLoading: false,
    isFileTreeLoading: false,
    openChange: vi.fn(),
    openCommittedChange: vi.fn(),
    openCommitChanges: vi.fn(),
    openFile: vi.fn(),
    loadDirectory: vi.fn(),
    toggleCommittedChangesExpanded: vi.fn(),
    toggleUncommittedChangesExpanded: vi.fn(),
    committedChangesExpanded: false,
    uncommittedChangesExpanded: false,
    expandedCommitHashes: new Set(),
    toggleCommitExpanded: vi.fn(),
    fileTreeOpenFolders: new Set(),
    setFileTreeOpenFolders: vi.fn(),
    hasMoreCommitHistory: false,
    isLoadingMoreCommitHistory: false,
    loadMoreCommitHistoryErrorMessage: null,
    loadMoreCommitHistory: vi.fn(),
  }),
}));

describe("SingleWindowSessionsPane execution titlebar & team bridge", () => {
  it("透传 executionMetaBySessionId、memberTabsBySessionId、teamCollabContent 与 onOpenIssue / 工作流门禁回调，省略时不注入", async () => {
    const user = userEvent.setup();
    const session = makeAgentSession({
      sessionId: 81,
      projectId: 9,
      issueId: 404,
      issueNumber: 404,
      issueTitle: "小队协作联调",
      issueStatus: "running",
      title: "小队协作联调",
      status: "running",
    });

    const onOpenIssue = vi.fn();
    const onPromoteToWorkflow = vi.fn();
    const onApproveTeamGate = vi.fn();
    const onRerunTeamUpstream = vi.fn();

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    const bridge = container.querySelector("[data-execution-kind]");
    expect(bridge).toHaveAttribute("data-execution-kind", "");
    expect(bridge).toHaveAttribute("data-team-name", "");
    expect(bridge).toHaveAttribute("data-has-waiting-gate", "false");
    expect(bridge).toHaveAttribute("data-has-team-collab", "false");
    expect(bridge).toHaveAttribute("data-member-count", "0");
    expect(
      screen.queryByRole("button", { name: "open-issue-bridge" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "promote-bridge" })).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          executionMetaBySessionId={{
            81: {
              kind: "team",
              teamName: "交付小队",
              activeNodeStatus: "waiting_approval",
            },
          }}
          memberTabsBySessionId={{
            81: [
              {
                id: "member:501",
                sessionId: 501,
                label: "实现者",
                status: "running",
                content: <div>Impl</div>,
              },
            ],
          }}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
          teamCollabContent={<div>Team Collab</div>}
          onApproveTeamGate={onApproveTeamGate}
          onOpenIssue={onOpenIssue}
          onPromoteToWorkflow={onPromoteToWorkflow}
          onRerunTeamUpstream={onRerunTeamUpstream}
        />
      </I18nProvider>,
    );

    const updatedBridge = container.querySelector("[data-execution-kind]");
    expect(updatedBridge).toHaveAttribute("data-execution-kind", "team");
    expect(updatedBridge).toHaveAttribute("data-team-name", "交付小队");
    expect(updatedBridge).toHaveAttribute("data-has-waiting-gate", "true");
    expect(updatedBridge).toHaveAttribute("data-has-team-collab", "true");
    expect(updatedBridge).toHaveAttribute("data-member-count", "1");

    await user.click(screen.getByRole("button", { name: "open-issue-bridge" }));
    expect(onOpenIssue).toHaveBeenCalledWith({
      issueId: 404,
      projectId: 9,
      sessionId: 81,
      restoreSidePanel: false,
      sidePanelTab: "issue",
    });

    await user.click(screen.getByRole("button", { name: "promote-bridge" }));
    expect(onPromoteToWorkflow).toHaveBeenCalledWith(81);

    await user.click(screen.getByRole("button", { name: "approve-bridge" }));
    expect(onApproveTeamGate).toHaveBeenCalledWith(81);

    await user.click(screen.getByRole("button", { name: "rerun-bridge" }));
    expect(onRerunTeamUpstream).toHaveBeenCalledWith(81);
  });
});
