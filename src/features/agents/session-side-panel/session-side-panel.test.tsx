import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { SessionSidePanel } from "./session-side-panel";

vi.mock("../../issues/issue-commands", () => ({
  listIssues: vi.fn(async () => ({
    issues: [
      {
        id: 12,
        number: 12,
        projectId: 1,
        title: "Test Issue",
        description: "desc",
        attachments: [],
        labels: [],
        status: "running",
        linkedSessionId: 7,
        linkedSessionStatus: "running",
        linkedSessionAttention: "none",
        linkedSessionLogPath: "/tmp/session.log",
        linkedSessionLatestOutput: null,
        linkedSessionAgentProfileId: null,
        linkedSessionDisplayMode: null,
        linkedSessionProviderSessionId: null,
        linkedSessionAgentType: null,
        createdAt: 1,
        updatedAt: 1,
        statusChangedAt: 1,
      },
    ],
  })),
}));

vi.mock("../../../shared/commands/clipboard-commands", () => ({
  writeClipboardText: vi.fn(),
}));

function makeSubagentItem(
  overrides: Partial<SubagentDisplayItem> & { subagentId: string },
): SubagentDisplayItem {
  return {
    title: overrides.subagentId,
    status: "running",
    isRunning: overrides.status ? overrides.status === "running" : true,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 1_000,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function renderSidePanel(
  overrides: Partial<Parameters<typeof SessionSidePanel>[0]> = {},
) {
  const session = makeAgentSession({
    sessionId: 7,
    issueId: 12,
    issueNumber: 12,
    issueTitle: "Test Issue",
    issueStatus: "running",
    status: "running",
  });

  return render(
    <I18nProvider initialLocale="zh">
      <SessionSidePanel
        activeTab="issue"
        baseBranch={null}
        changes={[]}
        changesErrorMessage={null}
        commitHistory={[]}
        commitHistoryErrorMessage={null}
        fileTree={[]}
        fileTreeErrorMessage={null}
        isChangesLoading={false}
        isCommitFromWorktree={false}
        isCommitHistoryLoading={false}
        isCommittedChangesExpanded={false}
        isFileTreeLoading={false}
        isUncommittedChangesExpanded={true}
        linkedIssue={{
          issueId: 12,
          issueNumber: 12,
          issueStatus: "running",
          issueTitle: "Test Issue",
        }}
        projectId={1}
        session={session}
        onActiveTabChange={vi.fn()}
        onOpenChangedFile={vi.fn()}
        onOpenCommittedChangedFile={vi.fn()}
        onOpenFile={vi.fn()}
        onOpenIssue={vi.fn()}
        onToggleCommittedChangesExpanded={vi.fn()}
        onToggleUncommittedChangesExpanded={vi.fn()}
        {...overrides}
      />
    </I18nProvider>,
  );
}

describe("SessionSidePanel Subagent Tab", () => {
  it("omits Subagent tab completely when subagents is omitted or empty and falls back activeTab='subagent' to issue panel", async () => {
    const { rerender } = renderSidePanel();

    expect(screen.queryByRole("tab", { name: /Subagent/ })).toBeNull();
    expect(screen.getByRole("tab", { name: "Issue" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          baseBranch={null}
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={true}
          linkedIssue={{
            issueId: 12,
            issueNumber: 12,
            issueStatus: "running",
            issueTitle: "Test Issue",
          }}
          projectId={1}
          session={makeAgentSession({ sessionId: 7, issueId: 12 })}
          subagents={[]}
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("tab", { name: /Subagent/ })).toBeNull();
    expect(screen.getByRole("tab", { name: "Issue" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("Test Issue")).toBeInTheDocument();
  });

  it("renders 'Subagent' tab with running count badge when running items exist and hides badge when all ended", () => {
    const onActiveTabChange = vi.fn();
    const { rerender } = renderSidePanel({
      subagents: [
        makeSubagentItem({
          subagentId: "s-1",
          title: "Explorer",
          status: "running",
          isRunning: true,
        }),
        makeSubagentItem({
          subagentId: "s-2",
          title: "Reviewer",
          status: "running",
          isRunning: true,
        }),
        makeSubagentItem({
          subagentId: "s-3",
          title: "Runner",
          status: "ended",
          isRunning: false,
        }),
      ],
      onActiveTabChange,
    });

    const subagentTab = screen.getByRole("tab", { name: /^Subagent/ });
    expect(subagentTab).toHaveTextContent("Subagent2");
    expect(within(subagentTab).getByText("Subagent")).toBeInTheDocument();
    expect(within(subagentTab).getByText("2")).toBeInTheDocument();

    fireEvent.click(subagentTab);
    expect(onActiveTabChange).toHaveBeenCalledWith("subagent");

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          baseBranch={null}
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={true}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagents={[
            makeSubagentItem({
              subagentId: "s-3",
              title: "Runner",
              status: "completed",
              isRunning: false,
            }),
          ]}
          onActiveTabChange={onActiveTabChange}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );

    const updatedTab = screen.getByRole("tab", { name: "Subagent" });
    expect(updatedTab).toHaveAttribute("aria-selected", "true");
    expect(updatedTab.textContent).toBe("Subagent");
  });

  it("renders SessionSubagentPanel when activeTab='subagent' and forwards onOpenSubagentTab and activeSubagentId", () => {
    const onOpenSubagentTab = vi.fn();
    renderSidePanel({
      activeTab: "subagent",
      activeSubagentId: "s-2",
      onOpenSubagentTab,
      subagents: [
        makeSubagentItem({
          subagentId: "s-1",
          title: "First",
          status: "running",
          isRunning: true,
        }),
        makeSubagentItem({
          subagentId: "s-2",
          title: "Second",
          status: "ended",
          isRunning: false,
        }),
      ],
    });

    const secondBtn = screen.getByRole("button", { name: /Second/ });
    expect(secondBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /First/ }));
    expect(onOpenSubagentTab).toHaveBeenCalledWith("s-1");
  });

  it("preserves issue/changes/files tabs and completed open-original-session button", async () => {
    const onActiveTabChange = vi.fn();
    const onOpenOriginalSession = vi.fn();
    const completedSession = makeAgentSession({
      sessionId: 99,
      issueId: 12,
      issueNumber: 12,
      issueTitle: "Done Issue",
      issueStatus: "completed",
      status: "closed",
    });

    renderSidePanel({
      activeTab: "issue",
      session: completedSession,
      linkedIssue: {
        issueId: 12,
        issueNumber: 12,
        issueStatus: "completed",
        issueTitle: "Done Issue",
      },
      subagents: [],
      onActiveTabChange,
      onOpenOriginalSession,
    });

    fireEvent.click(screen.getByRole("tab", { name: "变更" }));
    expect(onActiveTabChange).toHaveBeenCalledWith("changes");
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(onActiveTabChange).toHaveBeenCalledWith("files");

    const openOriginalBtn = await screen.findByRole("button", {
      name: "打开原始会话",
    });
    fireEvent.click(openOriginalBtn);
    expect(onOpenOriginalSession).toHaveBeenCalledWith(completedSession);
  });
});
