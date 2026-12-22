import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { RemoteCloseRetryDialog } from "../../shared/issues/remote-close-retry-dialog";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  listAgentSessions,
  type AgentSessionListItem,
} from "./agent-session-commands";
import type { LinkedSessionIssue } from "./session-pane/agents-session-pane";
import { SessionActionDialogs } from "./session-pane/session-action-dialogs";
import { buildCompletionPromptsRenderProps } from "./single-window/single-window-sessions-pane-props";
import { useSessionLifecycleActions } from "./use-session-lifecycle-actions";

const issueCommandMocks = vi.hoisted(() => ({
  completeIssueFlow: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
  markIssueReview: vi.fn(),
}));

vi.mock("./agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./agent-session-commands")>();
  return {
    ...actual,
    listAgentSessions: vi.fn(),
    setAgentSessionAttention: vi.fn(),
  };
});

vi.mock("../issues/issue-commands", () => issueCommandMocks);

vi.mock("../../shared/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const completeIssueFlowMock = issueCommandMocks.completeIssueFlow;

function SessionCompletionRemoteCloseHarness({
  session,
  linkedIssue,
}: {
  session: AgentSessionListItem;
  linkedIssue: LinkedSessionIssue;
}) {
  const { locale, messages, t } = useI18n();
  const { confirm, confirmationDialog } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();
  const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>([
    session,
  ]);
  const [, setIsTransitionMenuOpen] = useState(false);
  const reviewedIssueIdsRef = useRef(new Set<number>());
  const completedIssueIdsRef = useRef(new Set<number>());
  const closedSessionIdsRef = useRef(new Set<number>());

  const lifecycle = useSessionLifecycleActions({
    projectId: session.projectId,
    locale,
    messages,
    t,
    allSessions,
    setAllSessions,
    refreshSessions: async () => allSessions,
    selectedSession: allSessions[0] ?? null,
    linkedIssue,
    currentSessionId: session.sessionId,
    confirm,
    showAlert,
    showCommandErrorAlert: (error) => {
      showAlert({
        message: error instanceof Error ? error.message : String(error),
        type: "error",
      });
    },
    setIsTransitionMenuOpen,
    isDeletingStandaloneSession: false,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    clearShellTerminalsForSession: vi.fn(),
    clearToolTabsForSession: vi.fn(),
    clearSubagentsForSession: vi.fn(),
    removeCachedSession: vi.fn(),
  });

  const promptProps = buildCompletionPromptsRenderProps(lifecycle);

  return (
    <div>
      <button
        type="button"
        onClick={() => void lifecycle.handleTransitionAction("done")}
      >
        完成任务
      </button>
      <div data-testid="loading-open">
        {String(lifecycle.dialogProps.isCompletionLoadingDialogOpen)}
      </div>
      <div data-testid="issue-status">{allSessions[0]?.issueStatus ?? ""}</div>
      <SessionActionDialogs
        messages={messages}
        completionPrompts={
          <RemoteCloseRetryDialog
            state={promptProps.remoteCloseRetry}
            onConfirm={promptProps.onRemoteCloseRetryDecision}
          />
        }
        lifecycleDialogs={lifecycle.dialogProps}
        deleteTargetStandaloneSession={null}
        onDeleteStandaloneOpenChange={vi.fn()}
        onConfirmDeleteStandalone={vi.fn()}
        alertDialog={alertDialog}
        confirmationDialog={confirmationDialog}
      />
    </div>
  );
}

describe("Session 任务页远端关闭失败重试弹窗接线", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
  });

  it("prompt_remote_close_retry 期间压制 isCompletionLoadingDialogOpen，并支持 retry 与 skip 续跑", async () => {
    const user = userEvent.setup();
    const session = makeAgentSession({
      sessionId: 601,
      projectId: 12,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Session Remote Close Retry",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Session Remote Close Retry",
      issueStatus: "review",
    };
    const issueSnapshot = {
      id: 88,
      number: 88,
      projectId: 12,
      title: "Session Remote Close Retry",
      description: "",
      status: "review" as const,
      linkedSessionId: 601,
      linkedSessionStatus: "running" as const,
      linkedSessionAttention: "none" as const,
      createdAt: 1,
      updatedAt: 2,
      statusChangedAt: 2,
      parentIssueId: null,
      stage: 0,
      attachments: [],
      labels: [],
      linkedSessionLogPath: null,
      linkedSessionLatestOutput: null,
      linkedSessionAgentProfileId: null,
      linkedSessionDisplayMode: null,
      linkedSessionProviderSessionId: null,
      linkedSessionAgentType: null,
    };

    completeIssueFlowMock
      .mockResolvedValueOnce({
        action: "prompt_remote_close_retry",
        issue: issueSnapshot,
        flow: null,
        message: "promptRemoteCloseRetry",
        mergeBlockReason: null,
        targetBranch: "main",
        workspaceBranch: "feat/88",
        workspacePath: "/tmp/wt-88",
        actualPath: "/tmp/wt-88",
        drifted: false,
        sessionId: 601,
        remoteCloseError: {
          reason: "offline",
          detail: "owner/repo#88: offline",
          failedTargets: ["owner/repo#88"],
        },
      })
      .mockResolvedValueOnce({
        action: "prompt_remote_close_retry",
        issue: issueSnapshot,
        flow: null,
        message: "promptRemoteCloseRetry",
        mergeBlockReason: null,
        targetBranch: "main",
        workspaceBranch: "feat/88",
        workspacePath: "/tmp/wt-88",
        actualPath: "/tmp/wt-88",
        drifted: false,
        sessionId: 601,
        remoteCloseError: {
          reason: "forbidden",
          detail: "promptRemoteCloseRetry",
          failedTargets: ["owner/repo#89"],
        },
      })
      .mockResolvedValueOnce({
        action: "completed",
        issue: { ...issueSnapshot, status: "completed", updatedAt: 5_000 },
        flow: null,
        message: "done",
        mergeBlockReason: null,
        targetBranch: "main",
        workspaceBranch: "feat/88",
        workspacePath: "/tmp/wt-88",
        actualPath: "/tmp/wt-88",
        drifted: false,
        sessionId: 601,
      });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCompletionRemoteCloseHarness
          session={session}
          linkedIssue={linkedIssue}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成任务" }));

    const firstDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(screen.getByTestId("loading-open")).toHaveTextContent("false");
    expect(screen.queryByText("正在提交....")).not.toBeInTheDocument();
    expect(firstDialog).toHaveTextContent("当前网络不可用，无法连接远端平台。");
    expect(firstDialog).toHaveTextContent("owner/repo#88");

    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(completeIssueFlowMock).toHaveBeenCalledTimes(2);
    });
    expect(completeIssueFlowMock.mock.calls[1][0]).toMatchObject({
      projectId: 12,
      issueId: 88,
      remoteCloseDecision: "retry",
    });

    const secondDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(screen.getByTestId("loading-open")).toHaveTextContent("false");
    expect(secondDialog).toHaveTextContent("没有权限关闭该远端 Issue。");
    expect(secondDialog).not.toHaveTextContent("promptRemoteCloseRetry");
    expect(secondDialog).toHaveTextContent("owner/repo#89");

    const checkbox = within(secondDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    await user.click(
      within(secondDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(completeIssueFlowMock).toHaveBeenCalledTimes(3);
    });
    expect(completeIssueFlowMock.mock.calls[2][0]).toMatchObject({
      projectId: 12,
      issueId: 88,
      remoteCloseDecision: "skip",
    });
    await waitFor(() => {
      expect(screen.getByTestId("issue-status")).toHaveTextContent("completed");
    });
    expect(
      screen.queryByRole("dialog", { name: "远端 Issue 关闭失败" }),
    ).not.toBeInTheDocument();
  });
});
