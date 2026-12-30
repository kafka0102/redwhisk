import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import {
  COMPLETION_PROGRESS_EVENT,
  type CompletionProgressEvent,
} from "../../shared/issues/completion-progress-types";
import {
  DELETE_PROGRESS_EVENT,
  type DeleteProgressEvent,
} from "../../shared/issues/delete-progress-events";
import { deleteIssue } from "../../shared/issues/issue-delete-command";
import { toast } from "../../shared/toast";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  deleteAgentSession,
  type AgentSessionListItem,
} from "./agent-session-commands";
import { SessionActionDialogs } from "./session-pane/session-action-dialogs";
import { useSessionLifecycleActions } from "./use-session-lifecycle-actions";
import { useStandaloneSessionDelete } from "./use-standalone-session-delete";

type EventHandler = (payload: unknown) => void;
const eventHandlers = vi.hoisted(() => new Map<string, Set<EventHandler>>());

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
        const wrapped: EventHandler = (payload) => ref.current(payload);
        let set = eventHandlers.get(name);
        if (!set) {
          set = new Set();
          eventHandlers.set(name, set);
        }
        set.add(wrapped);
        return () => {
          set?.delete(wrapped);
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
    deleteAgentSession: vi.fn(),
    listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    setAgentSessionAttention: vi.fn(),
  };
});

vi.mock("../../shared/issues/issue-delete-command", () => ({
  deleteIssue: vi.fn(),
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

const deleteAgentSessionMock = vi.mocked(deleteAgentSession);
const deleteIssueMock = vi.mocked(deleteIssue);
const toastSuccessMock = vi.mocked(toast.success);

function emitDelete(payload: DeleteProgressEvent) {
  for (const handler of eventHandlers.get(DELETE_PROGRESS_EVENT) ?? []) {
    handler(payload);
  }
}

function emitCompletion(payload: CompletionProgressEvent) {
  for (const handler of eventHandlers.get(COMPLETION_PROGRESS_EVENT) ?? []) {
    handler(payload);
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const standaloneSession = makeAgentSession({
  sessionId: 701,
  projectId: 12,
  issueId: null,
  issueNumber: null,
  issueTitle: null,
  issueStatus: null,
  workspaceMode: "worktree",
  worktreeOwner: "redwhisk",
  workspacePath: "/wt/s-701",
  workspaceBranch: "feat/s-701",
  status: "stopped",
});

const linkedSession = makeAgentSession({
  sessionId: 601,
  projectId: 12,
  issueId: 42,
  issueNumber: 42,
  issueTitle: "Issue 42",
  issueStatus: "running",
  workspaceMode: "worktree",
  worktreeOwner: "redwhisk",
  workspacePath: "/wt/issue-42",
  workspaceBranch: "feat/issue-42",
  status: "running",
});

interface HarnessProps {
  session: AgentSessionListItem;
  onSelectSession?: (sessionId: number | null) => void;
  onCommandError?: (error: unknown) => void;
  refreshSessions?: () => Promise<AgentSessionListItem[]>;
}

function SessionDeleteHarness({
  session,
  onSelectSession = vi.fn(),
  onCommandError,
  refreshSessions = async () => [],
}: HarnessProps) {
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

  const showCommandErrorAlert = (error: unknown) => {
    onCommandError?.(error);
    showAlert({
      message: error instanceof Error ? error.message : String(error),
      type: "error",
    });
  };

  const standaloneDelete = useStandaloneSessionDelete({
    selectedSession: allSessions[0] ?? session,
    currentSessionId: session.sessionId,
    setAllSessions,
    refreshSessions,
    setIsTransitionMenuOpen,
    showCommandErrorAlert,
    messages,
    clearToolTabsForSession: vi.fn(),
    clearSubagentsForSession: vi.fn(),
    removeCachedSession: vi.fn(),
    onSelectSession,
  });

  const lifecycle = useSessionLifecycleActions({
    projectId: session.projectId,
    locale,
    messages,
    t,
    allSessions,
    setAllSessions,
    refreshSessions,
    selectedSession: allSessions[0] ?? session,
    linkedIssue:
      session.issueId != null
        ? {
            issueId: session.issueId,
            issueNumber: session.issueNumber ?? session.issueId,
            issueTitle: session.issueTitle ?? "",
            issueStatus: session.issueStatus ?? "running",
          }
        : null,
    currentSessionId: session.sessionId,
    confirm,
    showAlert,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
    isDeletingStandaloneSession: standaloneDelete.isDeletingSession,
    standaloneDeleteProgress: standaloneDelete.deleteProgressDialogProps,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    clearShellTerminalsForSession: vi.fn(),
    clearToolTabsForSession: vi.fn(),
    clearSubagentsForSession: vi.fn(),
    removeCachedSession: vi.fn(),
    onSelectSessionAfterLinkedDelete: onSelectSession,
  });

  return (
    <div>
      <button
        type="button"
        onClick={() => standaloneDelete.handleDeleteSession()}
      >
        删除独立会话
      </button>
      <button
        type="button"
        onClick={() => lifecycle.handleRequestDeleteLinkedIssue()}
      >
        删除关联 Issue
      </button>
      <span data-testid="busy">{String(lifecycle.isDeletingAnySession)}</span>
      <span data-testid="pending">{String(lifecycle.isTransitionPending)}</span>
      <span data-testid="delete-open">
        {String(lifecycle.dialogProps.deleteProgress.open)}
      </span>
      <SessionActionDialogs
        messages={messages}
        lifecycleDialogs={lifecycle.dialogProps}
        deleteTargetStandaloneSession={standaloneDelete.deleteTargetSession}
        onDeleteStandaloneOpenChange={(open) => {
          if (!open) standaloneDelete.setDeleteTargetSession(null);
        }}
        onConfirmDeleteStandalone={(deleteWorktree) => {
          if (standaloneDelete.deleteTargetSession) {
            void standaloneDelete.executeDeleteSession(
              standaloneDelete.deleteTargetSession,
              deleteWorktree,
            );
          }
          standaloneDelete.setDeleteTargetSession(null);
        }}
        alertDialog={alertDialog}
        confirmationDialog={confirmationDialog}
      />
    </div>
  );
}

describe("Session 页删除分步进度弹窗与互斥", () => {
  beforeEach(() => {
    eventHandlers.clear();
    deleteAgentSessionMock.mockReset();
    deleteIssueMock.mockReset();
    toastSuccessMock.mockReset();
  });

  it("独立 Session 删除：先显 LoadingDialog 兜底，收到事件切 StepProgressDialog，成功后关弹窗并 toast", async () => {
    const deferred = createDeferred<{ sessionId: number }>();
    deleteAgentSessionMock.mockReturnValue(deferred.promise);
    const onSelectSession = vi.fn();
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionDeleteHarness
          session={standaloneSession}
          onSelectSession={onSelectSession}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "删除独立会话" }));
    const confirmBtn = screen.getByRole("button", { name: "确认" });
    await user.click(confirmBtn);

    // 首条事件前显示不可关闭 LoadingDialog 兜底
    expect(screen.getByTestId("busy")).toHaveTextContent("true");
    const loadingDialog = screen.getByRole("dialog");
    expect(
      within(loadingDialog).getByText("正在删除会话…"),
    ).toBeInTheDocument();
    expect(within(loadingDialog).queryByRole("button")).not.toBeInTheDocument();

    // 收到事件切换为 StepProgressDialog 并推进
    const steps: DeleteProgressEvent["steps"] = [
      "stopping_runtime",
      "cleaning_worktree",
      "deleting_record",
      "cleaning_storage",
    ];
    act(() => {
      emitDelete({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        phase: "cleaning_worktree",
        steps,
        detail: "feat/s-701",
      });
    });

    const stepDialog = screen.getByRole("dialog");
    expect(within(stepDialog).getByText("正在删除会话")).toBeInTheDocument();
    expect(within(stepDialog).getByText("2 / 4")).toBeInTheDocument();
    expect(within(stepDialog).getByText("feat/s-701")).toBeInTheDocument();

    await act(async () => {
      emitDelete({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        phase: "cleaning_storage",
        steps,
      });
      deferred.resolve({ sessionId: 701 });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("busy")).toHaveTextContent("false");
    expect(onSelectSession).toHaveBeenCalledWith(null);
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
  });

  it("独立 Session 删除失败：先关闭进度弹窗再弹错误提示（无双层遮罩）", async () => {
    const deferred = createDeferred<{ sessionId: number }>();
    const refreshDeferred = createDeferred<AgentSessionListItem[]>();
    deleteAgentSessionMock.mockReturnValue(deferred.promise);
    const onCommandError = vi.fn();
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionDeleteHarness
          session={standaloneSession}
          onCommandError={onCommandError}
          refreshSessions={() => refreshDeferred.promise}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "删除独立会话" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    act(() => {
      emitDelete({
        scope: "standalone_session",
        projectId: 12,
        sessionId: 701,
        phase: "cleaning_worktree",
        steps: ["cleaning_worktree", "deleting_record", "cleaning_storage"],
        detail: "feat/s-701",
      });
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("正在删除会话");

    await act(async () => {
      deferred.reject(new Error("worktree cleanup failed"));
    });

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "worktree cleanup failed",
      );
    });
    // 在 refreshSessions resolve（finally 执行）之前断言无双层遮罩
    expect(onCommandError).toHaveBeenCalledTimes(1);
    const dialogs = screen.getAllByRole("dialog", { hidden: true });
    expect(dialogs).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(1);
    expect(dialogs[0]).toHaveTextContent("worktree cleanup failed");
    expect(dialogs[0]).not.toHaveTextContent("正在删除会话");
    expect(screen.getByTestId("delete-open")).toHaveTextContent("false");

    await act(async () => {
      refreshDeferred.resolve([]);
    });

    await waitFor(() => {
      expect(screen.getByTestId("busy")).toHaveTextContent("false");
    });
    expect(screen.getByTestId("delete-open")).toHaveTextContent("false");
  });

  it("关联 Issue Session 删除：先显 LoadingDialog 兜底，收到 issue 事件推进（含远端 #42 与分支），成功后关闭并 toast", async () => {
    const deferred = createDeferred<{
      issueId: number;
      linkedSessionId: number | null;
      worktreeCleanup: null;
    }>();
    deleteIssueMock.mockReturnValue(deferred.promise);
    const onSelectSession = vi.fn();
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionDeleteHarness
          session={linkedSession}
          onSelectSession={onSelectSession}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "删除关联 Issue" }));
    await user.click(screen.getByRole("button", { name: "删除" }));

    expect(screen.getByTestId("busy")).toHaveTextContent("true");
    expect(screen.getByTestId("pending")).toHaveTextContent("true");
    expect(screen.getByRole("dialog")).toHaveTextContent("正在删除 Issue…");

    const steps: DeleteProgressEvent["steps"] = [
      "deleting_remote_host",
      "deleting_record",
      "stopping_runtime",
      "cleaning_worktree",
      "cleaning_storage",
    ];
    act(() => {
      emitDelete({
        scope: "issue",
        projectId: 12,
        issueId: 42,
        phase: "deleting_remote_host",
        steps,
        detail: "#42",
      });
    });

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("正在删除 Issue")).toBeInTheDocument();
    expect(within(dialog).getByText("1 / 5")).toBeInTheDocument();
    expect(within(dialog).getByText("#42")).toBeInTheDocument();

    act(() => {
      emitDelete({
        scope: "issue",
        projectId: 12,
        issueId: 42,
        phase: "cleaning_worktree",
        steps,
        detail: "feat/issue-42",
      });
    });
    expect(
      within(screen.getByRole("dialog")).getByText("4 / 5"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getByText("feat/issue-42"),
    ).toBeInTheDocument();

    await act(async () => {
      deferred.resolve({
        issueId: 42,
        linkedSessionId: 601,
        worktreeCleanup: null,
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("busy")).toHaveTextContent("false");
    expect(screen.getByTestId("pending")).toHaveTextContent("false");
    expect(onSelectSession).toHaveBeenCalledWith(null);
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
  });

  it("关联 Issue 删除失败：先关闭进度弹窗再弹错误提示（无双层遮罩）", async () => {
    const deferred = createDeferred<{
      issueId: number;
      linkedSessionId: number | null;
      worktreeCleanup: null;
    }>();
    const refreshDeferred = createDeferred<AgentSessionListItem[]>();
    deleteIssueMock.mockReturnValue(deferred.promise);
    const onCommandError = vi.fn();
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionDeleteHarness
          session={linkedSession}
          onCommandError={onCommandError}
          refreshSessions={() => refreshDeferred.promise}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "删除关联 Issue" }));
    await user.click(screen.getByRole("button", { name: "删除" }));

    act(() => {
      emitDelete({
        scope: "issue",
        projectId: 12,
        issueId: 42,
        phase: "deleting_remote_host",
        steps: ["deleting_remote_host", "deleting_record", "cleaning_storage"],
        detail: "#42",
      });
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("正在删除 Issue");

    await act(async () => {
      deferred.reject(new Error("remote delete failed"));
    });

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "remote delete failed",
      );
    });
    // 在 refreshSessions resolve（finally 执行）之前断言无双层遮罩
    expect(onCommandError).toHaveBeenCalledTimes(1);
    const dialogs = screen.getAllByRole("dialog", { hidden: true });
    expect(dialogs).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(1);
    expect(dialogs[0]).toHaveTextContent("remote delete failed");
    expect(dialogs[0]).not.toHaveTextContent("正在删除 Issue");
    expect(screen.getByTestId("delete-open")).toHaveTextContent("false");

    await act(async () => {
      refreshDeferred.resolve([]);
    });

    await waitFor(() => {
      expect(screen.getByTestId("busy")).toHaveTextContent("false");
    });
    expect(screen.getByTestId("delete-open")).toHaveTextContent("false");
  });

  it("SessionActionDialogs 互斥优先级：showMergePromptLoading > deleteProgress.open > CompletionProgressDialog", () => {
    const baseLifecycle = {
      isCompletionLoadingDialogOpen: true,
      issueCompletionProgress: {
        open: true,
        steps: [],
        activeStepIndex: 0,
        fallbackMessage: "正在完成任务…",
      },
      standaloneCompletionProgress: {
        open: false,
        steps: [],
        activeStepIndex: 0,
        fallbackMessage: "正在完成独立会话…",
      },
      deleteProgress: {
        open: true,
        title: "正在删除 Issue",
        steps: [
          {
            key: "deleting_record",
            label: "删除 Issue 与会话记录",
            status: "active" as const,
          },
        ],
        activeStepIndex: 0,
        fallbackMessage: "正在删除 Issue…",
      },
      onDismissCompletionLoadingDialog: vi.fn(),
      isMergePromptOpen: false,
      isSubmittingMergePrompt: false,
      onCloseMergePrompt: vi.fn(),
      onConfirmMergePrompt: vi.fn(),
      worktreeConfirmDialog: null,
      onConfirmWorktreeComplete: vi.fn(),
      onCancelWorktreeComplete: vi.fn(),
      deleteTargetLinkedSession: null,
      onDeleteLinkedOpenChange: vi.fn(),
      onConfirmDeleteLinked: vi.fn(),
    };

    const mergeMessages = {
      agentsFeature: {
        completionSubmitting: "正在提交合并提示词…",
        mergeToBaseBranchQuestion: "是否合入目标分支？",
        mergeToBaseBranchDescription: "确认后将合并当前工作分支。",
        cancel: "取消",
        confirm: "确认",
      },
    } as never;

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionActionDialogs
          messages={mergeMessages}
          lifecycleDialogs={baseLifecycle}
          deleteTargetStandaloneSession={null}
          onDeleteStandaloneOpenChange={vi.fn()}
          onConfirmDeleteStandalone={vi.fn()}
        />
      </I18nProvider>,
    );

    // 1. deleteProgress 优先于 CompletionProgressDialog
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveTextContent("正在删除 Issue");

    // 2. showMergePromptLoading 优先于 deleteProgress 与 CompletionProgressDialog
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionActionDialogs
          messages={mergeMessages}
          lifecycleDialogs={{
            ...baseLifecycle,
            isSubmittingMergePrompt: true,
          }}
          deleteTargetStandaloneSession={null}
          onDeleteStandaloneOpenChange={vi.fn()}
          onConfirmDeleteStandalone={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveTextContent("正在提交合并提示词…");

    // 3. 两者均关闭时回退显示 CompletionProgressDialog
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionActionDialogs
          messages={mergeMessages}
          lifecycleDialogs={{
            ...baseLifecycle,
            isSubmittingMergePrompt: false,
            deleteProgress: { ...baseLifecycle.deleteProgress, open: false },
          }}
          deleteTargetStandaloneSession={null}
          onDeleteStandaloneOpenChange={vi.fn()}
          onConfirmDeleteStandalone={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveTextContent("正在完成任务…");

    // 未触发完成事件时不干扰 delete-progress 测试
    act(() => {
      emitCompletion({
        scope: "issue_flow",
        projectId: 12,
        issueId: 42,
        route: "no_merge",
        phase: "committing_completion",
        steps: ["committing_completion"],
      });
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("正在完成任务…");
  });
});
