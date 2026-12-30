import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
import {
  DELETE_PROGRESS_EVENT,
  type DeleteProgressEvent,
  type DeleteProgressPhase,
} from "../../shared/issues/delete-progress-events";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { EMPTY_FORM, type IssueFormState } from "./issue-activity-types";
import {
  deleteIssue,
  listIssues,
  type DeleteIssueResult,
  type IssueRecord,
} from "./issue-commands";
import {
  INITIAL_LANE_LOAD_STATE,
  INITIAL_LANE_TOTALS,
} from "./issue-lane-helpers";
import { IssuesActivityRunSlot } from "./issues-activity-run-slot";
import { useIssueBoardData } from "./use-issue-board-data";
import {
  type DirtyWorkspaceDialogState,
  useIssueCompletionFlow,
} from "./use-issue-completion-flow";
import { type DirtyWorkspaceDecisionResolver } from "./use-issue-completion-resolution";
import { useIssueDeleteProgressState } from "./use-issue-delete-progress-state";
import { useIssuesCompletionDialogState } from "./use-issues-completion-dialog-state";

type EventHandler = (payload: unknown) => void;
const eventHandlers = vi.hoisted(() => new Map<string, Set<EventHandler>>());
const toastSuccessMock = vi.hoisted(() => vi.fn());
const callOrder = vi.hoisted(() => [] as string[]);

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
        let bucket = eventHandlers.get(name);
        if (!bucket) {
          bucket = new Set();
          eventHandlers.set(name, bucket);
        }
        const wrapped: EventHandler = (payload) => ref.current(payload);
        bucket.add(wrapped);
        return () => {
          bucket?.delete(wrapped);
        };
      }, [name]);
    },
  };
});

vi.mock("../../shared/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/toast")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      success: toastSuccessMock,
    },
  };
});

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    deleteIssue: vi.fn(),
    listIssues: vi.fn(),
  };
});

const deleteIssueMock = vi.mocked(deleteIssue);
const listIssuesMock = vi.mocked(listIssues);

function emitEvent(name: string, payload: unknown) {
  const bucket = eventHandlers.get(name);
  if (!bucket) return;
  for (const handler of bucket) handler(payload);
}

function emitDeleteProgress(payload: DeleteProgressEvent) {
  emitEvent(DELETE_PROGRESS_EVENT, payload);
}

function emitCompletionProgress(payload: CompletionProgressEvent) {
  emitEvent(COMPLETION_PROGRESS_EVENT, payload);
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

function makeIssue(overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id: 42,
    number: 12,
    projectId: 1,
    title: "删除测试 Issue",
    description: "",
    attachments: [],
    labels: [],
    status: "running",
    linkedSessionId: 9,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    statusChangedAt: 1_700_000_000_000,
    parentIssueId: null,
    stage: 0,
    ...overrides,
  };
}

function expectNonDismissibleDialog(dialog: HTMLElement): void {
  expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();
  expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
}

function makeWrapper() {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
  };
}

interface HostProps {
  projectId?: number;
  issue: IssueRecord;
  isEditablePageOpen?: boolean;
  isStartingSession?: boolean;
  syncDeleteHost?: boolean;
  onAlertShown?: (snapshot: {
    deleteDialogOpen: boolean;
    error: unknown;
  }) => void;
  startCompletionOnMount?: boolean;
}

function Host({
  projectId = 1,
  issue,
  isEditablePageOpen = false,
  isStartingSession = false,
  syncDeleteHost = false,
  onAlertShown,
  startCompletionOnMount = false,
}: HostProps) {
  const { locale, messages, t } = useI18n();
  const [issues, setIssues] = useState(() => [makeIssueBoardRecord(issue)]);
  const [isSaving, setIsSaving] = useState(false);
  const [isAdvancingStatus, setIsAdvancingStatus] = useState(false);
  const [dialogErrorMessage, setDialogErrorMessage] = useState<string | null>(
    null,
  );
  const [, setForm] = useState<IssueFormState>(EMPTY_FORM);
  const [, setDirtyWorkspaceDialog] =
    useState<DirtyWorkspaceDialogState | null>(null);
  const activeProjectIdRef = useRef(projectId);
  const loadingMoreRef = useRef(new Set<IssueRecord["status"]>());
  const previousSelectedIssueIdRef = useRef<number | null>(issue.id);
  const dirtyRef = useRef<DirtyWorkspaceDecisionResolver | null>(null);
  const { confirmationDialog, confirm } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();
  const completionDialogState = useIssuesCompletionDialogState();
  const deleteProgressState = useIssueDeleteProgressState(
    messages.issues.deletingIssue,
  );
  const deleteDialogOpenRef = useRef(false);

  useEffect(() => {
    activeProjectIdRef.current = projectId;
  }, [projectId]);

  useEffect(() => {
    deleteDialogOpenRef.current =
      deleteProgressState.deleteProgressDialogProps.open;
  }, [deleteProgressState.deleteProgressDialogProps.open]);

  const wrappedSetDeletingIssueTarget = (
    target: { projectId: number; issueId: number } | null,
  ) => {
    if (target === null) {
      callOrder.push("clear-delete-target");
      deleteDialogOpenRef.current = false;
    } else {
      callOrder.push(`set-delete-target:${target.projectId}:${target.issueId}`);
      deleteDialogOpenRef.current = true;
    }
    deleteProgressState.setDeletingIssueTarget(target);
  };

  const wrappedShowAlert: typeof showAlert = (options) => {
    callOrder.push("show-alert");
    onAlertShown?.({
      deleteDialogOpen: deleteDialogOpenRef.current,
      error: options.message,
    });
    return showAlert(options);
  };

  const [boardNoop] = useState(() => ({
    setIsLoading: vi.fn(),
    setErrorMessage: vi.fn(),
    setRunDialogIssue: vi.fn(),
    setTitleError: vi.fn(),
    setLaneLoadState: vi.fn(),
    setLaneTotals: vi.fn(),
    setSelectedIssueId: vi.fn(),
    setDialogMode: vi.fn(),
    setIsReadOnlyEditRequested: vi.fn(),
    onOpenRunIntent: vi.fn(),
  }));

  useIssueBoardData({
    projectId,
    sourceFilter: "all",
    openRequestToken: 0,
    hasRequestedIssue: false,
    requestedIssueId: null,
    openIntent: null,
    hasRequestedChangeRequest: false,
    issues,
    laneTotals: INITIAL_LANE_TOTALS,
    laneLoadState: INITIAL_LANE_LOAD_STATE,
    activeProjectIdRef,
    loadingMoreRef,
    previousSelectedIssueIdRef,
    setIsLoading: boardNoop.setIsLoading,
    setErrorMessage: boardNoop.setErrorMessage,
    setRunDialogIssue: boardNoop.setRunDialogIssue,
    setIsSaving,
    setDialogErrorMessage,
    setTitleError: boardNoop.setTitleError,
    hideCompletionLoadingDialog:
      completionDialogState.hideCompletionLoadingDialog,
    clearDeletingIssue: deleteProgressState.clearDeletingIssue,
    setIsAdvancingStatus,
    setIssues,
    setLaneLoadState: boardNoop.setLaneLoadState,
    setLaneTotals: boardNoop.setLaneTotals,
    setSelectedIssueId: boardNoop.setSelectedIssueId,
    setDialogMode: boardNoop.setDialogMode,
    setIsReadOnlyEditRequested: boardNoop.setIsReadOnlyEditRequested,
    setForm,
    onOpenRunIntent: boardNoop.onOpenRunIntent,
    messages,
    t,
  });

  const flow = useIssueCompletionFlow({
    projectId,
    locale,
    selectedIssue: issue,
    isSaving,
    issues,
    isEditablePageOpen,
    activeProjectIdRef,
    dirtyWorkspaceDecisionRef: dirtyRef,
    setDialogErrorMessage,
    setTitleError: vi.fn(),
    setIsSaving,
    setIsAdvancingStatus,
    setDeletingIssueTarget: wrappedSetDeletingIssueTarget,
    setIssues,
    setLaneTotals: vi.fn(),
    setSelectedIssueId: vi.fn(),
    setForm,
    setDialogMode: vi.fn(),
    setIsReadOnlyEditRequested: vi.fn(),
    setAttachmentPreview: vi.fn(),
    setRunDialogIssue: vi.fn(),
    setDirtyWorkspaceDialog,
    confirm,
    showAlert: wrappedShowAlert,
    showCompletionLoadingDialog:
      completionDialogState.showCompletionLoadingDialog,
    hideCompletionLoadingDialog:
      completionDialogState.hideCompletionLoadingDialog,
    onCompletionStart: completionDialogState.startCompletion,
    onWaitingAutoCommitChange: completionDialogState.setWaitingAutoCommit,
    restoreDialogTriggerFocus: vi.fn(),
    t,
    messages,
  });

  return (
    <div>
      <span data-testid="issue-count">{issues.length}</span>
      <span data-testid="saving-flag">{String(isSaving)}</span>
      <span data-testid="dialog-error">{dialogErrorMessage ?? ""}</span>
      <span data-testid="delete-target">
        {deleteProgressState.deletingIssueTarget
          ? `${deleteProgressState.deletingIssueTarget.projectId}:${deleteProgressState.deletingIssueTarget.issueId}`
          : "none"}
      </span>
      <button
        type="button"
        disabled={isSaving}
        onClick={() => void flow.handleDeleteIssue(syncDeleteHost)}
      >
        确认删除
      </button>
      {startCompletionOnMount ? (
        <CompletionStarter
          startCompletion={completionDialogState.startCompletion}
          projectId={projectId}
          issueId={issue.id}
        />
      ) : null}
      <IssuesActivityRunSlot
        attachmentPreview={null}
        deleteProgressDialogProps={
          deleteProgressState.deleteProgressDialogProps
        }
        isAdvancingStatus={isAdvancingStatus}
        isStartingSession={isStartingSession}
        projectDefaultWorkflowId={null}
        projectId={projectId}
        runDialogIssue={null}
        sessionStartProgress={{
          title: "准备启动会话",
          steps: [
            {
              key: "prepare_worktree",
              label: "创建工作区",
              status: "active",
            },
          ],
          activeIndex: 0,
        }}
        updatingStatusMessage={messages.issues.updatingStatus}
        worktreeSetupCommand=""
        onCloseAttachmentPreview={vi.fn()}
        onCloseRunDialog={vi.fn()}
        onStartAttempt={vi.fn()}
        onStartError={vi.fn()}
        onStarted={vi.fn()}
      />
      <CompletionProgressDialog
        {...completionDialogState.completionDialogProps}
      />
      {alertDialog}
      {confirmationDialog}
    </div>
  );
}

function CompletionStarter({
  startCompletion,
  projectId,
  issueId,
}: {
  startCompletion: (projectId: number, issueId: number, mode: "flow") => void;
  projectId: number;
  issueId: number;
}) {
  useEffect(() => {
    startCompletion(projectId, issueId, "flow");
  }, [issueId, projectId, startCompletion]);
  return null;
}

describe("Issues 页删除分步进度弹窗", () => {
  beforeEach(() => {
    eventHandlers.clear();
    deleteIssueMock.mockReset();
    listIssuesMock.mockReset();
    toastSuccessMock.mockReset();
    callOrder.length = 0;
    listIssuesMock.mockImplementation(async ({ projectId }) => ({
      issues: projectId === 1 ? [makeIssueBoardRecord(makeIssue())] : [],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: projectId === 1 ? 1 : 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    }));
  });

  it("删除确认后先以 deletingIssue 兜底，收到 delete-progress 后推进远端与 worktree 步骤，成功关窗移除卡片并 toast", async () => {
    const user = userEvent.setup();
    const pendingDelete = deferred<DeleteIssueResult>();
    deleteIssueMock.mockReturnValueOnce(pendingDelete.promise);

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={makeIssue()} syncDeleteHost />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "确认删除" }));

    const fallbackDialog = await screen.findByRole("dialog", { hidden: true });
    expect(within(fallbackDialog).getByText("正在删除...")).toBeInTheDocument();
    expectNonDismissibleDialog(fallbackDialog);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { hidden: true })).toBeInTheDocument();

    const steps: DeleteProgressPhase[] = [
      "deleting_remote_host",
      "deleting_record",
      "stopping_runtime",
      "cleaning_worktree",
      "cleaning_storage",
    ];

    act(() => {
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 42,
        phase: "deleting_remote_host",
        steps,
        detail: "#123",
      });
    });

    const stepDialog = screen.getByRole("dialog", { hidden: true });
    expect(within(stepDialog).getByText("正在删除 Issue")).toBeInTheDocument();
    expect(within(stepDialog).getByText("1 / 5")).toBeInTheDocument();
    expect(
      within(stepDialog).getByText("同步删除远端 Issue"),
    ).toBeInTheDocument();
    expect(within(stepDialog).getByText("#123")).toBeInTheDocument();
    expectNonDismissibleDialog(stepDialog);

    // 过滤非匹配 scope / projectId / issueId 事件
    act(() => {
      emitDeleteProgress({
        scope: "standalone_session",
        projectId: 1,
        sessionId: 9,
        phase: "cleaning_storage",
        steps,
      });
      emitDeleteProgress({
        scope: "issue",
        projectId: 2,
        issueId: 42,
        phase: "cleaning_storage",
        steps,
      });
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 999,
        phase: "cleaning_storage",
        steps,
      });
    });
    expect(within(stepDialog).getByText("1 / 5")).toBeInTheDocument();

    act(() => {
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 42,
        phase: "cleaning_worktree",
        steps,
        detail: "issue-42-fix",
      });
    });
    expect(within(stepDialog).getByText("4 / 5")).toBeInTheDocument();
    expect(within(stepDialog).getByText("issue-42-fix")).toBeInTheDocument();
    expect(within(stepDialog).getByText("#123")).toBeInTheDocument();

    await act(async () => {
      pendingDelete.resolve({
        issueId: 42,
        linkedSessionId: 9,
      });
      await pendingDelete.promise;
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { hidden: true }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("issue-count")).toHaveTextContent("0");
    expect(screen.getByTestId("delete-target")).toHaveTextContent("none");
    expect(screen.getByTestId("saving-flag")).toHaveTextContent("false");
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    expect(deleteIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 42,
      syncDeleteHost: true,
    });
  });

  it("删除失败时在 showAlert 弹出前先关闭删除进度弹窗，无双层遮罩并恢复按钮可用", async () => {
    const user = userEvent.setup();
    const pendingDelete = deferred<DeleteIssueResult>();
    deleteIssueMock.mockReturnValueOnce(pendingDelete.promise);
    let deleteDialogOpenWhenAlertShown: boolean | null = null;

    render(
      <I18nProvider fixedLocale="zh">
        <Host
          issue={makeIssue()}
          onAlertShown={({ deleteDialogOpen }) => {
            deleteDialogOpenWhenAlertShown = deleteDialogOpen;
          }}
        />
      </I18nProvider>,
    );

    const deleteButton = screen.getByRole("button", { name: "确认删除" });
    await user.click(deleteButton);

    expect(await screen.findByText("正在删除...")).toBeInTheDocument();

    act(() => {
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 42,
        phase: "deleting_remote_host",
        steps: ["deleting_remote_host", "deleting_record", "cleaning_storage"],
        detail: "#123",
      });
    });
    expect(screen.getByText("正在删除 Issue")).toBeInTheDocument();

    const error: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "syncDeleteHostFailed",
      message: "远端删除失败",
    };

    await act(async () => {
      pendingDelete.reject(error);
      await pendingDelete.promise.catch(() => undefined);
    });

    await waitFor(() => {
      expect(screen.getByTestId("saving-flag")).toHaveTextContent("false");
    });

    expect(deleteDialogOpenWhenAlertShown).toBe(false);
    expect(callOrder.indexOf("clear-delete-target")).toBeGreaterThan(-1);
    expect(callOrder.indexOf("clear-delete-target")).toBeLessThan(
      callOrder.indexOf("show-alert"),
    );
    expect(
      document.querySelectorAll('[data-slot="dialog-overlay"]'),
    ).toHaveLength(1);
    expect(screen.queryByText("正在删除 Issue")).not.toBeInTheDocument();
    expect(screen.getByText("远端删除失败")).toBeInTheDocument();
    expect(screen.getByTestId("issue-count")).toHaveTextContent("1");
    expect(screen.getByTestId("delete-target")).toHaveTextContent("none");
    expect(deleteButton).toBeEnabled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("编辑页模式删除失败同样关闭删除进度弹窗并写入 dialogErrorMessage", async () => {
    const user = userEvent.setup();
    deleteIssueMock.mockRejectedValueOnce({
      code: "INTERNAL",
      message: "本地删除失败",
    } satisfies CommandError);

    render(
      <I18nProvider fixedLocale="zh">
        <Host issue={makeIssue()} isEditablePageOpen />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.getByTestId("dialog-error")).toHaveTextContent(
        "本地删除失败",
      );
    });
    expect(
      screen.queryByRole("dialog", { hidden: true }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("delete-target")).toHaveTextContent("none");
    expect(screen.getByTestId("saving-flag")).toHaveTextContent("false");
    expect(screen.getByTestId("issue-count")).toHaveTextContent("1");
  });

  it("切项目 loadIssues 时立即清空残留删除进度状态，不串项目事件", async () => {
    const user = userEvent.setup();
    const pendingDelete = deferred<DeleteIssueResult>();
    deleteIssueMock.mockReturnValueOnce(pendingDelete.promise);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <Host projectId={1} issue={makeIssue()} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "确认删除" }));
    act(() => {
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 42,
        phase: "stopping_runtime",
        steps: ["deleting_record", "stopping_runtime", "cleaning_storage"],
      });
    });
    expect(screen.getByText("正在删除 Issue")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <Host projectId={2} issue={makeIssue()} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { hidden: true }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("delete-target")).toHaveTextContent("none");

    // 迟到的旧项目与新项目无关事件均不得重新弹出删除进度
    act(() => {
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 42,
        phase: "cleaning_storage",
        steps: ["deleting_record", "stopping_runtime", "cleaning_storage"],
      });
      emitDeleteProgress({
        scope: "issue",
        projectId: 2,
        issueId: 42,
        phase: "cleaning_storage",
        steps: ["deleting_record", "cleaning_storage"],
      });
    });
    expect(
      screen.queryByRole("dialog", { hidden: true }),
    ).not.toBeInTheDocument();

    await act(async () => {
      pendingDelete.resolve({ issueId: 42, linkedSessionId: 9 });
      await pendingDelete.promise;
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("与 CompletionProgressDialog 及启动准备 StepProgressDialog 互不干扰", async () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <Host issue={makeIssue()} isStartingSession />
      </I18nProvider>,
    );

    // 启动准备进度弹窗可见
    expect(screen.getByText("准备启动会话")).toBeInTheDocument();

    // 在首屏 loadIssues 完成后开启完成进度，并派发 completion-progress 与 delete-progress
    rerender(
      <I18nProvider fixedLocale="zh">
        <Host issue={makeIssue()} isStartingSession startCompletionOnMount />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(2);
    });
    act(() => {
      emitCompletionProgress({
        scope: "issue_flow",
        projectId: 1,
        issueId: 42,
        route: "no_merge",
        phase: "detecting_workspace",
        steps: ["detecting_workspace", "archiving_and_completing"],
      });
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 42,
        phase: "deleting_record",
        steps: ["deleting_record", "cleaning_storage"],
      });
    });

    expect(screen.getByText("准备启动会话")).toBeInTheDocument();
    expect(screen.getByText("检测工作区状态")).toBeInTheDocument();
    expect(screen.getByTestId("delete-target")).toHaveTextContent("none");
    expect(screen.queryByText("正在删除 Issue")).not.toBeInTheDocument();
  });

  it("useIssueDeleteProgressState 支持 startDeletingIssue / clearDeletingIssue 并正确输出弹窗属性", () => {
    const { result } = renderHook(
      () => useIssueDeleteProgressState("正在删除..."),
      { wrapper: makeWrapper() },
    );

    expect(result.current.isDeletingIssue).toBe(false);
    expect(result.current.deletingIssueTarget).toBeNull();
    expect(result.current.deleteProgressDialogProps.open).toBe(false);
    expect(result.current.deleteProgressDialogProps.title).toBeUndefined();
    expect(result.current.deleteProgressDialogProps.fallbackMessage).toBe(
      "正在删除...",
    );

    act(() => {
      result.current.startDeletingIssue(1, 42);
    });
    expect(result.current.isDeletingIssue).toBe(true);
    expect(result.current.deletingIssueTarget).toEqual({
      projectId: 1,
      issueId: 42,
    });
    expect(result.current.deleteProgressDialogProps.open).toBe(true);

    act(() => {
      emitDeleteProgress({
        scope: "issue",
        projectId: 1,
        issueId: 42,
        phase: "deleting_record",
        steps: ["deleting_record", "cleaning_storage"],
      });
    });
    expect(result.current.deleteProgressDialogProps.title).toBe(
      "正在删除 Issue",
    );
    expect(result.current.deleteProgressDialogProps.steps).toHaveLength(2);

    act(() => {
      result.current.clearDeletingIssue();
    });
    expect(result.current.isDeletingIssue).toBe(false);
    expect(result.current.deletingIssueTarget).toBeNull();
    expect(result.current.deleteProgressDialogProps.open).toBe(false);
    expect(result.current.deleteProgressDialogProps.steps).toEqual([]);
  });
});
