import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { WorktreeMergeConflictError } from "../../shared/issues/completion-flow-shared";
import {
  COMPLETION_PROGRESS_EVENT,
  type CompletionProgressEvent,
} from "../../shared/issues/completion-progress-types";
import { RemoteCloseRetryDialog } from "../../shared/issues/remote-close-retry-dialog";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import type { LinkedSessionIssue } from "./session-pane/agents-session-pane";
import { SessionActionDialogs } from "./session-pane/session-action-dialogs";
import { buildCompletionPromptsRenderProps } from "./single-window/single-window-sessions-pane-props";
import { useSessionLifecycleActions } from "./use-session-lifecycle-actions";

type EventHandler = (payload: unknown) => void;
const eventHandlers = vi.hoisted(() => new Set<EventHandler>());
const issueCommandMocks = vi.hoisted(() => ({
  completeIssueFlow: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
  markIssueReview: vi.fn(),
}));
const standaloneClientMock = vi.hoisted(() => vi.fn());
const injectPromptMock = vi.hoisted(() => vi.fn());
const dispatchWorkflowMock = vi.hoisted(() => vi.fn());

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

vi.mock("./agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./agent-session-commands")>();
  return {
    ...actual,
    listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    setAgentSessionAttention: vi.fn(),
  };
});

vi.mock("../issues/issue-commands", () => issueCommandMocks);

vi.mock("./standalone-completion-client", () => ({
  runStandaloneCompletionFlow: standaloneClientMock,
}));

vi.mock("./inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: injectPromptMock,
}));

vi.mock("../../shared/issues/workflow-merge-conflict-handoff", () => ({
  tryDispatchWorkflowMergeConflictDirective: dispatchWorkflowMock,
}));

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

const completeMock = issueCommandMocks.completeIssueFlow;
const detectMock = issueCommandMocks.detectAgentCommitCompletion;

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

function makeIssue(status: "review" | "completed" = "review") {
  return {
    id: 88,
    number: 88,
    projectId: 12,
    title: "Issue 88",
    description: "",
    status,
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
}

interface CompleteIssueFlowResult {
  action: string;
  issue: ReturnType<typeof makeIssue>;
  flow: null;
  message: string;
  mergeBlockReason: string | null;
  targetBranch: string | null;
  workspaceBranch: string | null;
  workspacePath: string | null;
  actualPath: string | null;
  drifted: boolean;
  sessionId: number | null;
  remoteCloseError: {
    reason: string;
    detail: string;
    failedTargets: string[];
  } | null;
}

interface DetectAgentCommitCompletionResult {
  outcome: string;
  issue: ReturnType<typeof makeIssue>;
  message: string;
}

function makeFlowResult(
  action: CompleteIssueFlowResult["action"],
  extra: Partial<CompleteIssueFlowResult> = {},
): CompleteIssueFlowResult {
  return {
    action,
    issue: makeIssue(action === "completed" ? "completed" : "review"),
    flow: null,
    message: "",
    mergeBlockReason: null,
    targetBranch: "main",
    workspaceBranch: "issue-88",
    workspacePath: "/wt/issue-88",
    actualPath: "/wt/issue-88",
    drifted: false,
    sessionId: 601,
    remoteCloseError: null,
    ...extra,
  };
}

const linkedSession = makeAgentSession({
  sessionId: 601,
  projectId: 12,
  issueId: 88,
  issueNumber: 88,
  issueTitle: "Issue 88",
  issueStatus: "review",
  status: "running",
});

const standaloneSession = makeAgentSession({
  sessionId: 701,
  projectId: 12,
  issueId: null,
  issueNumber: null,
  issueTitle: null,
  issueStatus: null,
  workspaceMode: "current_branch",
  status: "stopped",
});

const linkedIssue: LinkedSessionIssue = {
  issueId: 88,
  issueNumber: 88,
  issueTitle: "Issue 88",
  issueStatus: "review",
};

function Harness({
  session = linkedSession,
  issue = linkedIssue,
}: {
  session?: AgentSessionListItem;
  issue?: LinkedSessionIssue | null;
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
    selectedSession: allSessions[0] ?? session,
    linkedIssue: issue,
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
      <button
        type="button"
        onClick={() => lifecycle.handleCompleteStandaloneSession()}
      >
        完成独立会话
      </button>
      <span data-testid="pending">{String(lifecycle.isTransitionPending)}</span>
      <SessionActionDialogs
        messages={messages}
        completionPrompts={
          <>
            {promptProps.dirty ? (
              <Dialog open>
                <DialogContent showCloseButton={false}>
                  <DialogTitle>
                    {messages.issues.completionDirtyTitle}
                  </DialogTitle>
                  <button
                    type="button"
                    onClick={() =>
                      promptProps.onDirtyDecision(
                        "skip",
                        promptProps.dirty?.branchName ?? null,
                      )
                    }
                  >
                    {messages.issues.completionSkipDirty}
                  </button>
                </DialogContent>
              </Dialog>
            ) : null}
            {promptProps.closeout ? (
              <Dialog open>
                <DialogContent showCloseButton={false}>
                  <DialogTitle>
                    {t("completionCloseout.chooseTitle")}
                  </DialogTitle>
                  <button
                    type="button"
                    onClick={() =>
                      promptProps.onCloseoutDecision({
                        action: "open_pull_request",
                        base: promptProps.closeout?.issueBase ?? "main",
                        draft: true,
                      })
                    }
                  >
                    {t("completionCloseout.createPrAndComplete")}
                  </button>
                </DialogContent>
              </Dialog>
            ) : null}
            <RemoteCloseRetryDialog
              state={promptProps.remoteCloseRetry}
              onConfirm={promptProps.onRemoteCloseRetryDecision}
            />
          </>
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

function renderHarness(
  session = linkedSession,
  issue: LinkedSessionIssue | null = linkedIssue,
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <Harness session={session} issue={issue} />
    </I18nProvider>,
  );
}

describe("Agents 视图关联 Issue 完成多步进度与防叠加（AC-17/AC-18）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    completeMock.mockReset();
    detectMock.mockReset();
    standaloneClientMock.mockReset();
    injectPromptMock.mockReset();
    dispatchWorkflowMock.mockReset();
    eventHandlers.clear();
  });

  it("执行期严格不可关闭并展示合并步骤与计数，dirty/closeout 决策期间即使外层 pending 为真也必先关闭进度弹窗", async () => {
    const user = userEvent.setup();
    const first = deferred<CompleteIssueFlowResult>();
    const second = deferred<CompleteIssueFlowResult>();
    const third = deferred<CompleteIssueFlowResult>();
    completeMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);

    renderHarness();
    await user.click(screen.getByRole("button", { name: "完成任务" }));

    // 无事件回退单行不可关闭 LoadingDialog
    expect(screen.getByText("正在提交....")).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByText("正在提交....")).toBeInTheDocument();

    // 收到 merge_to_base 事件切换到多步进度且不可关闭
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 12,
        issueId: 88,
        sessionId: 601,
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
    expect(
      screen.getByRole("dialog", { name: "正在完成并合入目标分支" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2 / 4")).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("dialog", { name: "正在完成并合入目标分支" }),
      ).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "正在完成并合入目标分支" }),
    ).toBeInTheDocument();

    // dirty 决策框：isTransitionPending 仍为 true，但仅保留单个决策弹窗
    await act(async () => {
      first.resolve(makeFlowResult("prompt_dirty_decision"));
    });
    expect(screen.getByTestId("pending")).toHaveTextContent("true");
    await waitFor(() => {
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });
    expect(
      screen.queryByText("正在完成并合入目标分支"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("正在提交....")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "不提交并丢弃后完成" }),
    );

    // closeout 决策框：同样零双层遮罩
    await act(async () => {
      second.resolve(makeFlowResult("prompt_closeout_action"));
    });
    await waitFor(() => {
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });
    expect(
      screen.getByRole("dialog", { name: "选择完成方式" }),
    ).toBeInTheDocument();

    // 选择创建 PR 后进入 3 步 open_pull_request 进度
    await user.click(
      await screen.findByRole("button", { name: "创建 PR 并完成" }),
    );
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 12,
        issueId: 88,
        sessionId: 601,
        route: "open_pull_request",
        phase: "pushing_branch",
        steps: [
          "pushing_branch",
          "publishing_change_request",
          "archiving_and_completing",
        ],
        detail: "git push -u origin HEAD",
      });
    });
    expect(
      screen.getByRole("dialog", { name: "正在发布 PR / MR" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();

    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 12,
        issueId: 88,
        sessionId: 601,
        route: "open_pull_request",
        phase: "publishing_change_request",
        steps: [
          "pushing_branch",
          "publishing_change_request",
          "archiving_and_completing",
        ],
        detail: "gh pr create --base main --draft",
      });
    });
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(
      screen.getByText("gh pr create --base main --draft"),
    ).toBeInTheDocument();

    await act(async () => {
      third.resolve(makeFlowResult("completed"));
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("Begin 免确认自动 PR 4 步、无需合并与远端关闭重试 2 步正确展示", async () => {
    const user = userEvent.setup();
    const prRun = deferred<CompleteIssueFlowResult>();
    const retryRun = deferred<CompleteIssueFlowResult>();
    const finalRun = deferred<CompleteIssueFlowResult>();
    completeMock
      .mockReturnValueOnce(prRun.promise)
      .mockReturnValueOnce(retryRun.promise)
      .mockReturnValueOnce(finalRun.promise);

    renderHarness();
    await user.click(screen.getByRole("button", { name: "完成任务" }));

    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 12,
        issueId: 88,
        sessionId: 601,
        route: "open_pull_request",
        phase: "detecting_workspace",
        steps: [
          "detecting_workspace",
          "pushing_branch",
          "publishing_change_request",
          "archiving_and_completing",
        ],
      });
    });
    expect(screen.getByText("1 / 4")).toBeInTheDocument();

    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 12,
        issueId: 88,
        sessionId: 601,
        route: "no_merge",
        phase: "detecting_workspace",
        steps: ["detecting_workspace", "archiving_and_completing"],
        noMergeReason: "no_new_commits",
      });
    });
    expect(screen.getByText("无需合并 · 0 个新增提交")).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    await act(async () => {
      prRun.resolve(
        makeFlowResult("prompt_remote_close_retry", {
          remoteCloseError: {
            reason: "offline",
            detail: "GH #88: offline",
            failedTargets: ["GH #88"],
          },
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });
    expect(
      screen.getByRole("dialog", { name: "远端 Issue 关闭失败" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "确认" }));
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 12,
        issueId: 88,
        sessionId: 601,
        route: "remote_close_only",
        phase: "closing_remote_issue",
        steps: ["closing_remote_issue", "archiving_and_completing"],
        detail: "GH #88",
      });
    });
    expect(
      screen.getByRole("dialog", { name: "正在关闭远端 Issue" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    await act(async () => {
      retryRun.resolve(makeFlowResult("confirm_worktree_cleanup"));
    });
    await waitFor(() => {
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });
    expect(
      screen.getByRole("dialog", { name: "删除 worktree" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "保留" }));
    await act(async () => {
      finalRun.resolve(makeFlowResult("completed"));
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("waiting_auto_commit 唯一可关闭，退出后跨轮复位 dismissed 并让位给继续确认弹窗", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const first = deferred<CompleteIssueFlowResult>();
      const second = deferred<CompleteIssueFlowResult>();
      const detectDeferred = deferred<DetectAgentCommitCompletionResult>();
      completeMock
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      detectMock.mockReturnValueOnce(detectDeferred.promise);

      renderHarness();
      await user.click(screen.getByRole("button", { name: "完成任务" }));

      await act(async () => {
        first.resolve(makeFlowResult("waiting_auto_commit"));
      });
      expect(
        await screen.findByRole("dialog", { name: "正在等待自动提交" }),
      ).toBeInTheDocument();
      const closeBtn = screen.getByRole("button", { name: "关闭提交进度" });
      await user.click(closeBtn);
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });

      await act(async () => {
        vi.advanceTimersByTime(2000);
        detectDeferred.resolve({
          outcome: "commit_detected",
          issue: makeIssue(),
          message: "detected",
        });
      });

      // 确认继续弹窗出现时零双层遮罩
      await waitFor(() => {
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
      });
      expect(
        screen.getByRole("dialog", {
          name: "已检测到提交",
        }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "继续" }));

      // 跨轮复位 dismissed = false，恢复不可关闭多步进度
      await waitFor(() => {
        expect(screen.getByText("正在提交....")).toBeInTheDocument();
      });
      expect(
        within(screen.getByRole("dialog")).queryByRole("button"),
      ).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();

      act(() => {
        emit({
          scope: "issue_flow",
          projectId: 12,
          issueId: 88,
          sessionId: 601,
          route: "merge_to_base",
          phase: "cleaning_worktree",
          steps: [
            "detecting_workspace",
            "merging_worktree",
            "cleaning_worktree",
            "archiving_and_completing",
          ],
          detail: "issue-88",
        });
      });
      expect(screen.getByText("3 / 4")).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.getByText("3 / 4")).toBeInTheDocument();

      await act(async () => {
        second.resolve(makeFlowResult("completed"));
      });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("merge_conflict 与 target_worktree_dirty 弹出合并交接框前关闭进度，提交合并提示词维持不可关闭单行 LoadingDialog", async () => {
    const user = userEvent.setup();
    for (const reason of ["merge_conflict", "target_worktree_dirty"] as const) {
      completeMock.mockResolvedValueOnce(
        makeFlowResult("blocked", {
          mergeBlockReason: reason,
          message: reason,
        }),
      );
      const injectDeferred = deferred<{
        sessionId: number;
        providerSessionId: null;
      }>();
      dispatchWorkflowMock.mockResolvedValueOnce({ handled: false });
      injectPromptMock.mockReturnValueOnce(injectDeferred.promise);

      const { unmount } = renderHarness();
      await user.click(screen.getByRole("button", { name: "完成任务" }));

      await waitFor(() => {
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
      });
      expect(
        screen.getByRole("dialog", { name: /合并|冲突/ }),
      ).toBeInTheDocument();
      expect(screen.queryByText("正在提交....")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "自动合并" }));
      expect(
        document.querySelectorAll('[data-slot="dialog-overlay"]'),
      ).toHaveLength(1);
      expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
      const loadingDialog = screen.getByRole("dialog");
      expect(loadingDialog).toHaveTextContent("正在提交....");
      expect(
        within(loadingDialog).queryByRole("button"),
      ).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
      await user.keyboard("{Escape}");
      expect(screen.getByText("正在提交....")).toBeInTheDocument();

      await act(async () => {
        injectDeferred.resolve({ sessionId: 601, providerSessionId: null });
      });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      unmount();
    }
  });

  it("completeIssueFlow 异常报错时进度弹窗立即关闭让位给错误 AlertDialog，零双层遮罩", async () => {
    const user = userEvent.setup();
    const run = deferred<CompleteIssueFlowResult>();
    completeMock.mockReturnValueOnce(run.promise);

    renderHarness();
    await user.click(screen.getByRole("button", { name: "完成任务" }));
    expect(screen.getByText("正在提交....")).toBeInTheDocument();

    await act(async () => {
      run.reject(new Error("boom failure"));
    });
    await waitFor(() => {
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });
    expect(screen.getByText("boom failure")).toBeInTheDocument();
    expect(screen.queryByText("正在提交....")).not.toBeInTheDocument();
  });

  it("独立 Session 无事件时展示不可关闭单行 LoadingDialog，与关联进度互不冲突", async () => {
    const user = userEvent.setup();
    const pending = deferred<unknown>();
    standaloneClientMock.mockImplementationOnce((_input, callbacks) => {
      callbacks.onLoadingChange?.(true);
      return pending.promise;
    });

    renderHarness(standaloneSession, null);
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));
    expect(screen.getByText("正在提交....")).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByText("正在提交....")).toBeInTheDocument();

    await act(async () => {
      pending.resolve({
        action: "completed",
        sessionId: 701,
        message: "ok",
        mergeBlockReason: null,
        targetBranch: null,
        workspaceBranch: null,
        workspacePath: null,
        actualPath: null,
        drifted: false,
        headBefore: null,
        archiveLogPath: null,
        worktreeCleaned: false,
        ignoreDirty: false,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("独立 Session 合并冲突提交提示词期间仅渲染单个不可关闭单行 LoadingDialog（零双层遮罩）", async () => {
    const user = userEvent.setup();
    standaloneClientMock.mockRejectedValueOnce(
      new WorktreeMergeConflictError({
        sessionId: 701,
        message: "merge conflict",
        targetBranch: "main",
        workspaceBranch: "feat/standalone",
        workspacePath: "/wt/standalone",
      }),
    );
    const injectDeferred = deferred<{
      sessionId: number;
      providerSessionId: null;
    }>();
    injectPromptMock.mockReturnValueOnce(injectDeferred.promise);

    renderHarness(standaloneSession, null);
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));
    await waitFor(() => {
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });

    await user.click(screen.getByRole("button", { name: "自动合并" }));
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(1);
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    const loadingDialog = screen.getByRole("dialog");
    expect(loadingDialog).toHaveTextContent("正在提交....");
    expect(within(loadingDialog).queryByRole("button")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByText("正在提交....")).toBeInTheDocument();

    await act(async () => {
      injectDeferred.resolve({ sessionId: 701, providerSessionId: null });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
