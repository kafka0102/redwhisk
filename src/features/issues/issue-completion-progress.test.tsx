import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import type { CommandError } from "../../shared/commands/command-error";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { CompletionProgressDialog } from "../../shared/issues/completion-progress-dialog";
import {
  COMPLETION_PROGRESS_EVENT,
  type CompletionProgressEvent,
} from "../../shared/issues/completion-progress-types";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { EMPTY_FORM, type IssueFormState } from "./issue-activity-types";
import {
  advanceIssueStatus,
  completeIssueFlow,
  detectAgentCommitCompletion,
  markIssueReview,
  type CompleteIssueFlowResult,
  type DetectAgentCommitCompletionResult,
  type IssueRecord,
} from "./issue-commands";
import { IssueCompletionPrompts } from "./issue-completion/issue-completion-prompts";
import { INITIAL_LANE_TOTALS } from "./issue-lane-helpers";
import { IssuesActivityRunSlot } from "./issues-activity-run-slot";
import {
  type DirtyWorkspaceDialogState,
  useIssueCompletionFlow,
} from "./use-issue-completion-flow";
import { type DirtyWorkspaceDecisionResolver } from "./use-issue-completion-resolution";
import { useIssuesCompletionDialogState } from "./use-issues-completion-dialog-state";

type EventHandler = (payload: unknown) => void;
const eventHandlers = vi.hoisted(() => new Set<EventHandler>());
const injectPromptMock = vi.hoisted(() => vi.fn());

vi.mock("../../shared/tauri-event/use-tauri-event", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/tauri-event/use-tauri-event")
    >();
  const React = await import("react");
  return {
    ...actual,
    useTauriEvent: (name: string, handler: EventHandler) => {
      const ref = React.useRef(handler);
      React.useEffect(() => {
        ref.current = handler;
      });
      React.useEffect(() => {
        if (name !== COMPLETION_PROGRESS_EVENT) return;
        const wrapped: EventHandler = (payload) => ref.current(payload);
        eventHandlers.add(wrapped);
        return () => {
          eventHandlers.delete(wrapped);
        };
      }, [name]);
    },
  };
});

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    completeIssueFlow: vi.fn(),
    detectAgentCommitCompletion: vi.fn(),
    markIssueReview: vi.fn(),
  };
});

vi.mock("../agents/inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: injectPromptMock,
}));

const advanceMock = vi.mocked(advanceIssueStatus);
const completeMock = vi.mocked(completeIssueFlow);
const detectMock = vi.mocked(detectAgentCommitCompletion);
const markReviewMock = vi.mocked(markIssueReview);

function emit(payload: CompletionProgressEvent) {
  for (const handler of eventHandlers) handler(payload);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function expectSingleDialogOverlay(): HTMLElement {
  expect(
    document.querySelectorAll('[data-slot="dialog-overlay"]'),
  ).toHaveLength(1);
  const dialogs = screen.getAllByRole("dialog", { hidden: true });
  expect(dialogs).toHaveLength(1);
  return dialogs[0];
}

function expectNonDismissibleDialog(dialog: HTMLElement): void {
  expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();
  expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
}

function makeRemoteCloseError(): CommandError {
  return {
    code: "FORGE_UNAVAILABLE",
    reason: "remoteCloseFailed",
    message: "Failed",
    details: [
      {
        "@type": "RemoteClose",
        reason: "offline",
        detail: "GH #101: offline",
        failedTargets: ["GH #101"],
      },
    ],
  };
}

function makeFlowResult(
  issue: IssueRecord,
  action: CompleteIssueFlowResult["action"],
  extra: Partial<CompleteIssueFlowResult> = {},
): CompleteIssueFlowResult {
  return {
    action,
    issue,
    flow: null,
    message: "",
    mergeBlockReason: null,
    targetBranch: "main",
    workspaceBranch: "issue-16",
    workspacePath: "/wt/issue-16",
    actualPath: "/wt/issue-16",
    drifted: false,
    sessionId: issue.linkedSessionId,
    remoteCloseError: null,
    ...extra,
  };
}

function Host({
  issue,
  activeProjectIdRef,
}: {
  issue: IssueRecord;
  activeProjectIdRef: { current: number };
}) {
  const { locale, messages, t } = useI18n();
  const [issues, setIssues] = useState([makeIssueBoardRecord(issue)]);
  const [isSaving, setIsSaving] = useState(false);
  const [isAdvancingStatus, setIsAdvancingStatus] = useState(false);
  const [, setForm] = useState<IssueFormState>(EMPTY_FORM);
  const [dirtyWorkspaceDialog, setDirtyWorkspaceDialog] =
    useState<DirtyWorkspaceDialogState | null>(null);
  const dirtyRef = useRef<DirtyWorkspaceDecisionResolver | null>(null);
  const { confirm, confirmationDialog } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();
  const dialogState = useIssuesCompletionDialogState();

  const flow = useIssueCompletionFlow({
    projectId: issue.projectId,
    locale,
    selectedIssue: issue,
    isSaving,
    issues,
    isEditablePageOpen: false,
    activeProjectIdRef,
    dirtyWorkspaceDecisionRef: dirtyRef,
    setDialogErrorMessage: vi.fn(),
    setTitleError: vi.fn(),
    setIsSaving,
    setIsAdvancingStatus,
    setDeletingIssueTarget: vi.fn(),
    setIssues,
    setLaneTotals: vi.fn(() => INITIAL_LANE_TOTALS),
    setSelectedIssueId: vi.fn(),
    setForm,
    setDialogMode: vi.fn(),
    setIsReadOnlyEditRequested: vi.fn(),
    setAttachmentPreview: vi.fn(),
    setRunDialogIssue: vi.fn(),
    setDirtyWorkspaceDialog,
    confirm,
    showAlert,
    showCompletionLoadingDialog: dialogState.showCompletionLoadingDialog,
    hideCompletionLoadingDialog: dialogState.hideCompletionLoadingDialog,
    onCompletionStart: dialogState.startCompletion,
    onWaitingAutoCommitChange: dialogState.setWaitingAutoCommit,
    restoreDialogTriggerFocus: vi.fn(),
    t,
    messages,
  });

  return (
    <div>
      <span data-testid="advancing-flag">{String(isAdvancingStatus)}</span>
      <button
        type="button"
        onClick={() => void flow.handleAdvanceIssueStatus(issue, "completed")}
      >
        完成
      </button>
      <IssuesActivityRunSlot
        attachmentPreview={null}
        deleteProgressDialogProps={{
          open: false,
          steps: [],
          activeStepIndex: 0,
          fallbackMessage: messages.issues.deletingIssue,
        }}
        isAdvancingStatus={isAdvancingStatus}
        isStartingSession={false}
        projectDefaultWorkflowId={null}
        projectId={issue.projectId}
        runDialogIssue={null}
        sessionStartProgress={{ title: "", steps: [], activeIndex: 0 }}
        updatingStatusMessage={messages.issues.updatingStatus}
        worktreeSetupCommand=""
        onCloseAttachmentPreview={vi.fn()}
        onCloseRunDialog={vi.fn()}
        onStartAttempt={vi.fn()}
        onStartError={vi.fn()}
        onStarted={vi.fn()}
      />
      <CompletionProgressDialog {...dialogState.completionDialogProps} />
      <IssueCompletionPrompts
        dirty={dirtyWorkspaceDialog}
        closeout={flow.closeoutDialog}
        remoteCloseRetry={flow.remoteCloseRetryDialog}
        onDirtyDecision={flow.resolveDirtyWorkspaceDecision}
        onCloseoutDecision={flow.resolveCloseoutDecision}
        onRemoteCloseRetryDecision={flow.resolveRemoteCloseRetryDecision}
      />
      {alertDialog}
      {confirmationDialog}
    </div>
  );
}

describe("IssuesActivity 完成进度集成", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventHandlers.clear();
  });

  it("running -> completed 不置 isAdvancingStatus，单一弹窗无缝承接多步事件", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 16,
      status: "running",
      linkedSessionId: 30,
      linkedSessionStatus: "running",
    });
    const pendingReview = deferred<IssueRecord>();
    const pendingComplete = deferred<CompleteIssueFlowResult>();
    markReviewMock.mockReturnValueOnce(pendingReview.promise);
    completeMock.mockReturnValueOnce(pendingComplete.promise);

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={{ current: 1 }} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    expect(screen.getByTestId("advancing-flag")).toHaveTextContent("false");
    const reviewTransitionDialog = expectSingleDialogOverlay();
    expect(reviewTransitionDialog).toHaveTextContent("正在切换至待验收状态…");
    expectNonDismissibleDialog(reviewTransitionDialog);

    await act(async () => {
      pendingReview.resolve({ ...issue, status: "review" });
    });
    expect(completeMock).toHaveBeenCalledTimes(1);

    // markIssueReview 返回后、首事件到达前仍保持单一 StepProgressDialog，不闪回 LoadingDialog("提交中...")
    const handoffDialog = expectSingleDialogOverlay();
    expect(handoffDialog).toHaveTextContent("正在切换至待验收状态…");
    expect(handoffDialog).not.toHaveTextContent("提交中...");
    expectNonDismissibleDialog(handoffDialog);

    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 16,
        sessionId: 30,
        route: "merge_to_base",
        phase: "merging_worktree",
        steps: [
          "detecting_workspace",
          "merging_worktree",
          "cleaning_worktree",
          "archiving_and_completing",
        ],
        detail: "rebase main && merge --ff-only",
      });
    });

    const dialog = expectSingleDialogOverlay();
    expect(dialog).toHaveTextContent("2 / 4");
    expect(dialog).toHaveTextContent("变基并合并到目标分支");
    expect(dialog).not.toHaveTextContent("正在切换至待验收状态…");
    expectNonDismissibleDialog(dialog);

    await act(async () => {
      pendingComplete.resolve(
        makeFlowResult({ ...issue, status: "completed" }, "completed"),
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("markIssueReview 失败或切项目早退立即关闭进度弹窗", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 17,
      status: "running",
      linkedSessionId: 31,
      linkedSessionStatus: "running",
    });
    const projectRef = { current: 1 };
    const pendingReview = deferred<IssueRecord>();
    markReviewMock.mockReturnValueOnce(pendingReview.promise);

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={projectRef} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("检测工作区状态");

    // 切项目早退
    projectRef.current = 2;
    await act(async () => {
      pendingReview.resolve({ ...issue, status: "review" });
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(completeMock).not.toHaveBeenCalled();
    unmount();

    // 失败关闭并展示错误 AlertDialog
    markReviewMock.mockRejectedValueOnce(new Error("boom"));
    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={{ current: 1 }} />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "完成" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => {
      const dialog = expectSingleDialogOverlay();
      expect(dialog).toHaveTextContent("boom");
    });
  });

  it("dirty 决策零双层遮罩，waiting_auto_commit 唯一可关闭且退出跨轮复位", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 18,
      status: "review",
      linkedSessionId: 32,
      linkedSessionStatus: "stopped",
    });
    const pendingAuto = deferred<CompleteIssueFlowResult>();
    const pendingDetect = deferred<DetectAgentCommitCompletionResult>();
    const pendingRound2 = deferred<CompleteIssueFlowResult>();
    completeMock
      .mockResolvedValueOnce(makeFlowResult(issue, "prompt_dirty_decision"))
      .mockReturnValueOnce(pendingAuto.promise)
      .mockReturnValueOnce(pendingRound2.promise);
    detectMock.mockReturnValueOnce(pendingDetect.promise);

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={{ current: 1 }} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成" }));
    const dirtyDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(dirtyDialog).toHaveTextContent("未提交");

    await user.click(screen.getByRole("button", { name: /自动提交/ }));
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(2));

    vi.useFakeTimers();
    try {
      await act(async () => {
        pendingAuto.resolve(makeFlowResult(issue, "waiting_auto_commit"));
      });

      const waitingDialog = screen.getByRole("dialog");
      expect(waitingDialog).toHaveTextContent("正在等待自动提交");
      fireEvent.click(screen.getByRole("button", { name: "关闭完成进度" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(detectMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        pendingDetect.resolve({
          outcome: "commit_detected",
          issue,
          message: "",
        });
      });
    } finally {
      vi.useRealTimers();
    }

    const continueDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(continueDialog).toHaveTextContent("已检测到提交");
    await user.click(screen.getByRole("button", { name: "继续" }));
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(3));

    const round2Steps = [
      "detecting_workspace",
      "discarding_changes",
      "merging_worktree",
      "cleaning_worktree",
      "archiving_and_completing",
    ] as const;
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 18,
        sessionId: 32,
        route: "merge_to_base",
        phase: "detecting_workspace",
        steps: [...round2Steps],
      });
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 18,
        sessionId: 32,
        route: "merge_to_base",
        phase: "merging_worktree",
        steps: [...round2Steps],
      });
    });

    const round2Dialog = expectSingleDialogOverlay();
    expect(round2Dialog).toHaveTextContent("3 / 5");
    expect(round2Dialog).toHaveTextContent("变基并合并到目标分支");
    expectNonDismissibleDialog(round2Dialog);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toHaveTextContent("3 / 5");

    await act(async () => {
      pendingRound2.resolve(
        makeFlowResult({ ...issue, status: "completed" }, "completed"),
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("closeoutDialog 交接零双层遮罩", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 21,
      status: "review",
      linkedSessionId: 41,
      linkedSessionStatus: "stopped",
    });
    const pendingFirst = deferred<CompleteIssueFlowResult>();
    completeMock
      .mockReturnValueOnce(pendingFirst.promise)
      .mockResolvedValueOnce(makeFlowResult(issue, "cancelled"));

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={{ current: 1 }} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成" }));
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 21,
        sessionId: 41,
        route: "merge_to_base",
        phase: "detecting_workspace",
        steps: [
          "detecting_workspace",
          "merging_worktree",
          "cleaning_worktree",
          "archiving_and_completing",
        ],
      });
    });
    expectSingleDialogOverlay();

    await act(async () => {
      pendingFirst.resolve(
        makeFlowResult(issue, "prompt_closeout_action", {
          workspacePath: null,
        }),
      );
    });
    const closeoutDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(closeoutDialog).toHaveTextContent("选择完成方式");
    expect(closeoutDialog).not.toHaveTextContent("检测工作区状态");
    expect(closeoutDialog).not.toHaveTextContent("提交中...");

    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("confirmWorktreeCleanup 交接零双层遮罩", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 22,
      status: "review",
      linkedSessionId: 42,
      linkedSessionStatus: "stopped",
    });
    const pendingFirst = deferred<CompleteIssueFlowResult>();
    completeMock
      .mockReturnValueOnce(pendingFirst.promise)
      .mockResolvedValueOnce(
        makeFlowResult({ ...issue, status: "completed" }, "completed"),
      );

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={{ current: 1 }} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成" }));
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 22,
        sessionId: 42,
        route: "no_merge",
        phase: "detecting_workspace",
        steps: ["detecting_workspace", "archiving_and_completing"],
      });
    });
    expectSingleDialogOverlay();

    await act(async () => {
      pendingFirst.resolve(makeFlowResult(issue, "confirm_worktree_cleanup"));
    });
    const cleanupDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(cleanupDialog).toHaveTextContent("删除 worktree");
    expect(cleanupDialog).not.toHaveTextContent("检测工作区状态");
    expect(cleanupDialog).not.toHaveTextContent("提交中...");

    await user.click(screen.getByRole("button", { name: "保留" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("merge_conflict 交接后关闭进度弹窗且无残留遮罩", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 23,
      status: "review",
      linkedSessionId: 43,
      linkedSessionStatus: "stopped",
    });
    const pendingFirst = deferred<CompleteIssueFlowResult>();
    completeMock.mockReturnValueOnce(pendingFirst.promise);
    injectPromptMock.mockResolvedValueOnce({} as never);

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={{ current: 1 }} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成" }));
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 23,
        sessionId: 43,
        route: "merge_to_base",
        phase: "merging_worktree",
        steps: [
          "detecting_workspace",
          "merging_worktree",
          "cleaning_worktree",
          "archiving_and_completing",
        ],
      });
    });
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "变基并合并到目标分支",
    );

    await act(async () => {
      pendingFirst.resolve(
        makeFlowResult(issue, "blocked", {
          mergeBlockReason: "merge_conflict",
          message: "conflict",
        }),
      );
    });
    expect(injectPromptMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(0);
  });

  it("无 Session 完成：收到 2 步事件渲染 StepProgressDialog，失败让位重试/跳过，纯本地单行回退", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 19,
      status: "review",
      linkedSessionId: null,
    });
    const firstAttempt = deferred<IssueRecord>();
    const retryAttempt = deferred<IssueRecord>();
    const skipAttempt = deferred<IssueRecord>();
    const localAttempt = deferred<IssueRecord>();
    advanceMock
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(retryAttempt.promise)
      .mockReturnValueOnce(skipAttempt.promise)
      .mockReturnValueOnce(localAttempt.promise);

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={issue} activeProjectIdRef={{ current: 1 }} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "完成" }));
    expect(screen.getByTestId("advancing-flag")).toHaveTextContent("false");
    const initialNoSessionDialog = expectSingleDialogOverlay();
    expect(initialNoSessionDialog).toHaveTextContent("正在更新状态...");
    expectNonDismissibleDialog(initialNoSessionDialog);

    act(() => {
      emit({
        scope: "issue_no_session",
        projectId: 1,
        issueId: 19,
        route: "remote_close_only",
        phase: "closing_remote_issue",
        steps: ["closing_remote_issue", "committing_completion"],
        detail: "GH #101",
      });
    });
    const step1Dialog = expectSingleDialogOverlay();
    expect(step1Dialog).toHaveTextContent("1 / 2");
    expectNonDismissibleDialog(step1Dialog);

    await act(async () => {
      firstAttempt.reject(makeRemoteCloseError());
    });
    const retryDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(retryDialog).toHaveTextContent("GH #101");

    // 选重试（默认勾选）-> 恢复 2 步
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(advanceMock).toHaveBeenCalledTimes(2));
    act(() => {
      emit({
        scope: "issue_no_session",
        projectId: 1,
        issueId: 19,
        route: "remote_close_only",
        phase: "committing_completion",
        steps: ["closing_remote_issue", "committing_completion"],
      });
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("2 / 2");
    await act(async () => {
      retryAttempt.reject(makeRemoteCloseError());
    });

    // 取消勾选 -> 跳过远端关闭，单步完成
    const skipDialog = await screen.findByRole("dialog");
    await user.click(
      skipDialog.querySelector('[role="checkbox"]') as HTMLElement,
    );
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(advanceMock).toHaveBeenCalledTimes(3));
    expect(advanceMock).toHaveBeenLastCalledWith({
      projectId: 1,
      issueId: 19,
      targetStatus: "completed",
      skipRemoteClose: true,
    });
    const skipLoadingDialog = expectSingleDialogOverlay();
    expect(skipLoadingDialog).toHaveTextContent("正在更新状态...");
    expectNonDismissibleDialog(skipLoadingDialog);
    await act(async () => {
      skipAttempt.resolve({ ...issue, status: "completed" });
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    // 再次点击无事件 -> 单行 LoadingDialog
    await user.click(screen.getByRole("button", { name: "完成" }));
    const localLoadingDialog = expectSingleDialogOverlay();
    expect(localLoadingDialog).toHaveTextContent("正在更新状态...");
    expectNonDismissibleDialog(localLoadingDialog);
    await act(async () => {
      localAttempt.resolve({ ...issue, status: "completed" });
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("useIssuesCompletionDialogState 在 target=null 或 no_session 模式下调用 showCompletionLoadingDialog 保持模式稳定", () => {
    const { result } = renderHook(() => useIssuesCompletionDialogState(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nProvider fixedLocale="zh">{children}</I18nProvider>
      ),
    });

    // target=null 时调用 showCompletionLoadingDialog 仍安全打开且不订阅事件
    act(() => result.current.showCompletionLoadingDialog());
    expect(result.current.completionDialogProps.open).toBe(true);
    act(() =>
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 99,
        route: "no_merge",
        phase: "detecting_workspace",
        steps: ["detecting_workspace", "archiving_and_completing"],
      }),
    );
    expect(result.current.completionDialogProps.steps).toHaveLength(0);

    // no_session 模式不被 showCompletionLoadingDialog 覆盖为 flow，hide 也不改变非 review_transition 模式
    act(() => result.current.startCompletion(1, 19, "no_session"));
    act(() => result.current.showCompletionLoadingDialog());
    expect(result.current.completionDialogProps.fallbackMessage).toBe(
      "正在更新状态...",
    );
    act(() => result.current.hideCompletionLoadingDialog());
    expect(result.current.completionDialogProps.open).toBe(false);
    expect(result.current.completionDialogProps.fallbackMessage).toBe(
      "正在更新状态...",
    );

    // review_transition 调用 showCompletionLoadingDialog 保持过渡步骤，不闪回单行 LoadingDialog
    act(() => result.current.startCompletion(1, 20, "review_transition"));
    act(() => result.current.showCompletionLoadingDialog());
    expect(result.current.completionDialogProps.steps[0]?.detail).toBe(
      "正在切换至待验收状态…",
    );

    // hideCompletionLoadingDialog 收起并将 review_transition 重置回 flow
    act(() => result.current.hideCompletionLoadingDialog());
    expect(result.current.completionDialogProps.open).toBe(false);
    act(() => result.current.showCompletionLoadingDialog());
    expect(result.current.completionDialogProps.steps).toHaveLength(0);
    expect(result.current.completionDialogProps.fallbackMessage).toBe(
      "提交中...",
    );

    // review_transition 模式下收到真实事件后立即切换为真实步骤而非停留在占位提示
    act(() => result.current.startCompletion(1, 20, "review_transition"));
    expect(result.current.completionDialogProps.steps[0]?.detail).toBe(
      "正在切换至待验收状态…",
    );
    act(() =>
      emit({
        scope: "issue_flow",
        projectId: 1,
        issueId: 20,
        sessionId: 40,
        route: "merge_to_base",
        phase: "merging_worktree",
        steps: [
          "detecting_workspace",
          "merging_worktree",
          "cleaning_worktree",
          "archiving_and_completing",
        ],
      }),
    );
    expect(result.current.completionDialogProps.steps).toHaveLength(4);
    expect(
      result.current.completionDialogProps.steps[0]?.detail,
    ).toBeUndefined();

    // startCompletion 在任意模式（含 flow）均无条件复位 isWaitingAutoCommit
    act(() => result.current.setWaitingAutoCommit(true));
    expect(result.current.completionDialogProps.isWaitingAutoCommit).toBe(true);
    act(() => result.current.startCompletion(1, 21, "flow"));
    expect(result.current.completionDialogProps.isWaitingAutoCommit).toBe(
      false,
    );
  });
});
