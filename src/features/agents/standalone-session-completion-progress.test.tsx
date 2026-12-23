import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import {
  CompletionFlowBlockedError,
  WorktreeMergeConflictError,
} from "../../shared/issues/completion-flow-shared";
import {
  COMPLETION_PROGRESS_EVENT,
  type CompletionProgressEvent,
} from "../../shared/issues/completion-progress-types";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import { SessionActionDialogs } from "./session-pane/session-action-dialogs";
import type {
  CompleteStandaloneAgentSessionResult,
  StandaloneDirtyWorkspaceOption,
} from "./standalone-session-complete-commands";
import { useSessionLifecycleActions } from "./use-session-lifecycle-actions";

type EventHandler = (payload: unknown) => void;
const eventHandlers = vi.hoisted(() => new Set<EventHandler>());
const standaloneClientMock = vi.hoisted(() => vi.fn());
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

vi.mock("./agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./agent-session-commands")>();
  return {
    ...actual,
    listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    setAgentSessionAttention: vi.fn(),
  };
});

vi.mock("./standalone-completion-client", () => ({
  runStandaloneCompletionFlow: standaloneClientMock,
}));

vi.mock("./inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: injectPromptMock,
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

type FlowPorts = {
  onLoadingChange?: (loading: boolean) => void;
  onWaitingAutoCommitChange?: (waiting: boolean) => void;
  requestDirtyDecision: (
    result: CompleteStandaloneAgentSessionResult,
  ) => Promise<{
    decision: StandaloneDirtyWorkspaceOption;
    branchName: string | null;
  }>;
  confirmContinueAfterCommit: () => Promise<boolean>;
  confirmWorktreeCleanup: (targetBranch: string | null) => Promise<boolean>;
};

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

function makeCompleted(
  sessionId: number,
): CompleteStandaloneAgentSessionResult {
  return {
    action: "completed",
    sessionId,
    message: "ok",
    mergeBlockReason: null,
    targetBranch: "main",
    workspaceBranch: "standalone-wt",
    workspacePath: "/wt/standalone",
    actualPath: "/wt/standalone",
    drifted: false,
    headBefore: null,
    archiveLogPath: null,
    worktreeCleaned: true,
    ignoreDirty: false,
  };
}

const worktreeSession = makeAgentSession({
  sessionId: 701,
  projectId: 12,
  issueId: null,
  issueNumber: null,
  issueTitle: null,
  issueStatus: null,
  workspaceMode: "worktree",
  workspaceBranch: "standalone-wt",
  targetBranch: "main",
  originBranch: "main",
  workspacePath: "/wt/standalone",
  status: "stopped",
});

const plainSession = makeAgentSession({
  sessionId: 702,
  projectId: 12,
  issueId: null,
  issueNumber: null,
  issueTitle: null,
  issueStatus: null,
  workspaceMode: "current_branch",
  workspaceBranch: null,
  targetBranch: null,
  originBranch: null,
  workspacePath: null,
  status: "stopped",
});

function expectSingleDialogOverlay(): HTMLElement {
  expect(
    document.querySelectorAll('[data-slot="dialog-overlay"]'),
  ).toHaveLength(1);
  const dialogs = screen.getAllByRole("dialog", { hidden: true });
  expect(dialogs).toHaveLength(1);
  return dialogs[0];
}

function Harness({
  session,
  refreshSessions,
}: {
  session: AgentSessionListItem;
  refreshSessions?: () => Promise<AgentSessionListItem[]>;
}) {
  const { locale, messages, t } = useI18n();
  const { confirm, confirmationDialog } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();
  const [allSessions, setAllSessions] = useState([session]);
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
    refreshSessions: refreshSessions ?? (async () => allSessions),
    selectedSession: allSessions[0] ?? session,
    linkedIssue: null,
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

  return (
    <div>
      <button
        type="button"
        onClick={() => lifecycle.handleCompleteStandaloneSession()}
      >
        完成独立会话
      </button>
      <SessionActionDialogs
        messages={messages}
        completionPrompts={
          lifecycle.dirtyWorkspaceDialog ? (
            <Dialog open>
              <DialogContent showCloseButton={false}>
                <DialogTitle>
                  {messages.issues.completionDirtyTitle}
                </DialogTitle>
                <button
                  type="button"
                  onClick={() =>
                    lifecycle.resolveDirtyWorkspaceDecision("skip", null)
                  }
                >
                  {messages.issues.completionSkipDirty}
                </button>
              </DialogContent>
            </Dialog>
          ) : null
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
  session: AgentSessionListItem = worktreeSession,
  refreshSessions?: () => Promise<AgentSessionListItem[]>,
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <Harness session={session} refreshSessions={refreshSessions} />
    </I18nProvider>,
  );
}

describe("独立 Session 完成多步进度与防叠加（AC-20/AC-21）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    standaloneClientMock.mockReset();
    injectPromptMock.mockReset();
    eventHandlers.clear();
  });

  it("有 Worktree 确认后展示不可关闭 4–5 步合并、3–4 步无新提交与 2 步无需合并进度，并过滤无关事件", async () => {
    const user = userEvent.setup();
    const pending = deferred<CompleteStandaloneAgentSessionResult>();
    standaloneClientMock.mockImplementationOnce((_input, ports: FlowPorts) => {
      ports.onLoadingChange?.(true);
      return pending.promise;
    });

    renderHarness(worktreeSession);
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));
    expectSingleDialogOverlay();
    expect(
      screen.getByRole("dialog", { name: "完成独立会话" }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "合并到 base 并完成" }),
    );
    expect(screen.getByText("正在提交....")).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();

    // 过滤非 standalone_session、跨项目、跨 sessionId 事件
    act(() => {
      emit({
        scope: "issue_flow",
        projectId: 12,
        issueId: 1,
        sessionId: 701,
        route: "merge_to_base",
        phase: "merging_worktree",
        steps: ["detecting_workspace", "merging_worktree"],
      });
      emit({
        scope: "standalone_session",
        projectId: 99,
        sessionId: 701,
        route: "standalone_worktree",
        phase: "merging_worktree",
        steps: ["detecting_workspace", "merging_worktree"],
      });
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 999,
        route: "standalone_worktree",
        phase: "merging_worktree",
        steps: ["detecting_workspace", "merging_worktree"],
      });
    });
    expect(screen.getByText("正在提交....")).toBeInTheDocument();

    // 4 步含新增提交（不含 discarding_changes）
    const fourMergeSteps = [
      "detecting_workspace",
      "merging_worktree",
      "cleaning_worktree",
      "archiving_and_completing",
    ] as const;
    act(() => {
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        route: "standalone_worktree",
        phase: "detecting_workspace",
        steps: [...fourMergeSteps],
        detail: "standalone-wt -> main",
      });
    });
    expect(
      screen.getByRole("dialog", { name: "正在完成独立会话" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 / 4")).toBeInTheDocument();
    expect(screen.getByText("变基并合并到目标分支")).toBeInTheDocument();
    expect(screen.queryByText("丢弃未提交改动")).not.toBeInTheDocument();

    // 5 步含 Skip dirty，不可关闭且乱序不倒退
    const fiveSteps = [
      "detecting_workspace",
      "discarding_changes",
      "merging_worktree",
      "cleaning_worktree",
      "archiving_and_completing",
    ] as const;
    act(() => {
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        route: "standalone_worktree",
        phase: "merging_worktree",
        steps: [...fiveSteps],
        detail: "rebase main && merge --ff-only",
      });
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        route: "standalone_worktree",
        phase: "detecting_workspace",
        steps: [...fiveSteps],
      });
    });
    const mergeDialog = screen.getByRole("dialog", {
      name: "正在完成独立会话",
    });
    expect(mergeDialog).toBeInTheDocument();
    expect(screen.getByText("3 / 5")).toBeInTheDocument();
    expect(within(mergeDialog).queryByRole("button")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(mergeDialog).toBeInTheDocument();

    // ADR-0075 无新提交 3 步直清（绝不含变基合并与丢弃改动）
    act(() => {
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        route: "no_merge",
        phase: "detecting_workspace",
        steps: [
          "detecting_workspace",
          "cleaning_worktree",
          "archiving_and_completing",
        ],
        noMergeReason: "no_new_commits",
      });
    });
    expect(
      screen.getByRole("dialog", { name: "正在完成独立会话" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.getByText("无需合并 · 0 个新增提交")).toBeInTheDocument();
    expect(screen.queryByText("丢弃未提交改动")).not.toBeInTheDocument();
    expect(screen.queryByText("变基并合并到目标分支")).not.toBeInTheDocument();

    // ADR-0075 无新提交 4 步直清（含 discarding_changes，绝不含变基合并）
    act(() => {
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        route: "no_merge",
        phase: "discarding_changes",
        steps: [
          "detecting_workspace",
          "discarding_changes",
          "cleaning_worktree",
          "archiving_and_completing",
        ],
        noMergeReason: "no_new_commits",
        detail: "git reset --hard && git clean -fd",
      });
    });
    expect(
      screen.getByRole("dialog", { name: "正在完成独立会话" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2 / 4")).toBeInTheDocument();
    expect(screen.getByText("丢弃未提交改动")).toBeInTheDocument();
    expect(screen.queryByText("变基并合并到目标分支")).not.toBeInTheDocument();

    // 2 步无需合并：current_branch 带分支名
    act(() => {
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        route: "no_merge",
        phase: "detecting_workspace",
        steps: ["detecting_workspace", "archiving_and_completing"],
        noMergeReason: "current_branch",
        detail: "main",
      });
    });
    expect(
      screen.getByRole("dialog", { name: "正在完成独立会话" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getByText("无需合并 · 当前分支 (main)")).toBeInTheDocument();

    await act(async () => {
      portsDone(pending);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it.each([
    {
      noMergeReason: "keep_external_worktree" as const,
      expectedSubtitle: "无需合并 · 保留外部 Worktree",
    },
    {
      noMergeReason: "already_merged" as const,
      expectedSubtitle: "无需合并 · 已合入",
    },
  ])(
    "2 步无需合并 $noMergeReason 独立流程显示「正在完成独立会话」与精确副信息",
    async ({ noMergeReason, expectedSubtitle }) => {
      const user = userEvent.setup();
      const pending = deferred<CompleteStandaloneAgentSessionResult>();
      standaloneClientMock.mockImplementationOnce(
        (_input, ports: FlowPorts) => {
          ports.onLoadingChange?.(true);
          return pending.promise;
        },
      );

      renderHarness(worktreeSession);
      await user.click(screen.getByRole("button", { name: "完成独立会话" }));
      await user.click(
        screen.getByRole("button", { name: "合并到 base 并完成" }),
      );

      act(() => {
        emit({
          scope: "standalone_session",
          projectId: 12,
          sessionId: 701,
          route: "no_merge",
          phase: "detecting_workspace",
          steps: ["detecting_workspace", "archiving_and_completing"],
          noMergeReason,
        });
      });
      expect(
        screen.getByRole("dialog", { name: "正在完成独立会话" }),
      ).toBeInTheDocument();
      expect(screen.getByText("1 / 2")).toBeInTheDocument();
      expect(screen.getByText(expectedSubtitle)).toBeInTheDocument();

      await act(async () => {
        portsDone(pending);
      });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
    },
  );

  it("无 Worktree 独立 Session 无事件维持单行不可关闭 LoadingDialog", async () => {
    const user = userEvent.setup();
    const pending = deferred<CompleteStandaloneAgentSessionResult>();
    standaloneClientMock.mockImplementationOnce((_input, ports: FlowPorts) => {
      ports.onLoadingChange?.(true);
      return pending.promise;
    });

    renderHarness(plainSession);
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));
    expect(screen.getByText("正在提交....")).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByText("正在提交....")).toBeInTheDocument();

    await act(async () => {
      pending.resolve(makeCompleted(702));
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("仅 waiting_auto_commit 开放关闭按钮且可 Escape/遮罩关闭，退出后跨轮复位并恢复不可关闭", async () => {
    const user = userEvent.setup();
    let capturedPorts!: FlowPorts;
    const first = deferred<CompleteStandaloneAgentSessionResult>();
    const second = deferred<CompleteStandaloneAgentSessionResult>();
    const third = deferred<CompleteStandaloneAgentSessionResult>();
    standaloneClientMock
      .mockImplementationOnce((_input, ports: FlowPorts) => {
        capturedPorts = ports;
        ports.onLoadingChange?.(true);
        return first.promise;
      })
      .mockImplementationOnce((_input, ports: FlowPorts) => {
        capturedPorts = ports;
        ports.onLoadingChange?.(true);
        return second.promise;
      })
      .mockImplementationOnce((_input, ports: FlowPorts) => {
        capturedPorts = ports;
        ports.onLoadingChange?.(true);
        return third.promise;
      });

    renderHarness(plainSession);
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));

    act(() => {
      capturedPorts.onWaitingAutoCommitChange?.(true);
    });
    expect(
      screen.getByRole("dialog", { name: "正在等待自动提交" }),
    ).toBeInTheDocument();
    // waiting_auto_commit 期间 Escape 可关闭
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 退出 waiting_auto_commit 并让位给 continue 确认弹窗
    act(() => {
      capturedPorts.onWaitingAutoCommitChange?.(false);
      capturedPorts.onLoadingChange?.(false);
    });
    let continuePromise!: Promise<boolean>;
    act(() => {
      continuePromise = capturedPorts.confirmContinueAfterCommit();
    });
    await waitFor(() => {
      expectSingleDialogOverlay();
    });
    await user.click(screen.getByRole("button", { name: "继续" }));
    await act(async () => {
      await continuePromise;
      first.resolve(makeCompleted(702));
    });

    // 下一轮复位 dismissed=false 且恢复不可关闭
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));
    expect(screen.getByText("正在提交....")).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByText("正在提交....")).toBeInTheDocument();

    // 第二轮进入 waiting_auto_commit 时关闭按钮可用并支持点击关闭，且退出后复位
    act(() => {
      capturedPorts.onWaitingAutoCommitChange?.(true);
    });
    await user.click(screen.getByRole("button", { name: "关闭提交进度" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await act(async () => {
      capturedPorts.onWaitingAutoCommitChange?.(false);
      capturedPorts.onLoadingChange?.(false);
      second.resolve(makeCompleted(702));
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 第三轮进入 waiting_auto_commit 时真实点击遮罩收起弹窗，退出后复位
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));
    expect(screen.getByText("正在提交....")).toBeInTheDocument();
    act(() => {
      capturedPorts.onWaitingAutoCommitChange?.(true);
    });
    expect(
      screen.getByRole("dialog", { name: "正在等待自动提交" }),
    ).toBeInTheDocument();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay) {
      await user.click(overlay);
    }
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await act(async () => {
      capturedPorts.onWaitingAutoCommitChange?.(false);
      capturedPorts.onLoadingChange?.(false);
      third.resolve(makeCompleted(702));
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("dirty、外部清理确认、合并交接（merge_conflict / target_worktree_dirty）与报错 AlertDialog 均零双层遮罩", async () => {
    const user = userEvent.setup();
    standaloneClientMock.mockImplementationOnce(
      async (_input, ports: FlowPorts) => {
        ports.onLoadingChange?.(true);
        ports.onLoadingChange?.(false);
        await ports.requestDirtyDecision(makeCompleted(702));
        ports.onLoadingChange?.(true);
        ports.onLoadingChange?.(false);
        await ports.confirmWorktreeCleanup("main");
        ports.onLoadingChange?.(true);
        throw new Error("boom standalone");
      },
    );

    renderHarness(plainSession);
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));

    await waitFor(() => {
      expectSingleDialogOverlay();
    });
    expect(
      screen.getByRole("dialog", { name: "存在未提交改动" }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "不提交并丢弃后完成" }),
    );

    await waitFor(() => {
      expectSingleDialogOverlay();
    });
    expect(
      screen.getByRole("dialog", { name: "删除 worktree" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保留" }));

    await waitFor(() => {
      expectSingleDialogOverlay();
    });
    expect(screen.getByText("boom standalone")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    // merge_conflict 与 target_worktree_dirty 弹出合并交接框，提交期间维持不可关闭单行 LoadingDialog
    for (const err of [
      new WorktreeMergeConflictError({
        sessionId: 702,
        message: "conflict",
        targetBranch: "main",
        workspaceBranch: "standalone-wt",
        workspacePath: "/wt/standalone",
      }),
      new CompletionFlowBlockedError({
        action: "blocked",
        sessionId: 702,
        message: "dirty target",
        mergeBlockReason: "target_worktree_dirty",
        targetBranch: "main",
        workspaceBranch: "standalone-wt",
        workspacePath: "/wt/standalone",
      }),
    ]) {
      const injectDeferred = deferred<{
        sessionId: number;
        providerSessionId: null;
      }>();
      standaloneClientMock.mockRejectedValueOnce(err);
      injectPromptMock.mockReturnValueOnce(injectDeferred.promise);

      await user.click(screen.getByRole("button", { name: "完成独立会话" }));
      await waitFor(() => {
        expectSingleDialogOverlay();
      });
      await user.click(screen.getByRole("button", { name: "自动合并" }));
      const loadingDialog = expectSingleDialogOverlay();
      expect(loadingDialog).toHaveTextContent("正在提交....");
      expect(
        within(loadingDialog).queryByRole("button"),
      ).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
      await user.keyboard("{Escape}");
      expect(screen.getByText("正在提交....")).toBeInTheDocument();

      await act(async () => {
        injectDeferred.resolve({ sessionId: 702, providerSessionId: null });
      });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
    }
  });

  it("异常抛错且未调用 onLoadingChange(false) 时，异步 refreshSessions 挂起期间仅显示错误 AlertDialog（零双层遮罩）", async () => {
    const user = userEvent.setup();
    const pendingRefresh = deferred<AgentSessionListItem[]>();
    standaloneClientMock.mockImplementationOnce(
      async (_input, ports: FlowPorts) => {
        ports.onLoadingChange?.(true);
        act(() => {
          emit({
            scope: "standalone_session",
            projectId: 12,
            sessionId: 701,
            route: "standalone_worktree",
            phase: "merging_worktree",
            steps: [
              "detecting_workspace",
              "merging_worktree",
              "cleaning_worktree",
              "archiving_and_completing",
            ],
          });
        });
        throw new Error("network drop");
      },
    );

    renderHarness(worktreeSession, () => pendingRefresh.promise);
    await user.click(screen.getByRole("button", { name: "完成独立会话" }));
    await user.click(
      screen.getByRole("button", { name: "合并到 base 并完成" }),
    );

    await waitFor(() => {
      const dialog = expectSingleDialogOverlay();
      expect(dialog).toHaveTextContent("network drop");
    });
    expect(screen.queryByText("正在完成独立会话")).not.toBeInTheDocument();
    expect(screen.queryByText("正在提交....")).not.toBeInTheDocument();

    act(() => {
      emit({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        route: "standalone_worktree",
        phase: "cleaning_worktree",
        steps: [
          "detecting_workspace",
          "merging_worktree",
          "cleaning_worktree",
          "archiving_and_completing",
        ],
      });
    });
    const stillOnlyError = expectSingleDialogOverlay();
    expect(stillOnlyError).toHaveTextContent("network drop");
    expect(screen.queryByText("正在完成独立会话")).not.toBeInTheDocument();

    await act(async () => {
      pendingRefresh.resolve([worktreeSession]);
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        document.querySelectorAll('[data-slot="dialog-overlay"]'),
      ).toHaveLength(0);
      expect(
        screen.queryByRole("dialog", { hidden: true }),
      ).not.toBeInTheDocument();
    });
  });
});

function portsDone(
  d: ReturnType<typeof deferred<CompleteStandaloneAgentSessionResult>>,
) {
  d.resolve(makeCompleted(701));
}
