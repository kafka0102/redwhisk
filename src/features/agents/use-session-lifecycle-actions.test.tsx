import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import {
  CompletionFlowBlockedError,
  WorktreeMergeConflictError,
} from "../../shared/issues/completion-flow-shared";
import { deleteIssue } from "../../shared/issues/issue-delete-command";
import {
  deleteIssueWorktree,
  getIssueWorktreeStatus,
  returnIssueToBacklog,
} from "../../shared/issues/issue-backlog-commands";
import { tryDispatchWorkflowMergeConflictDirective } from "../../shared/issues/workflow-merge-conflict-handoff";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  listAgentSessions,
  setAgentSessionAttention,
  type AgentSessionListItem,
} from "./agent-session-commands";
import { injectSessionPromptWithResume } from "./inject-session-prompt-with-resume";
import { SessionActionDialogs } from "./session-pane/session-action-dialogs";
import type { LinkedSessionIssue } from "./session-pane/agents-session-pane";
import { runStandaloneCompletionFlow } from "./standalone-completion-client";
import { useSessionLifecycleActions } from "./use-session-lifecycle-actions";

const issueCommandMocks = vi.hoisted(() => ({
  completeIssueFlow: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
  markIssueReview: vi.fn(),
}));

const completionFlowMocks = vi.hoisted(() => ({
  runCompletionFlow: vi.fn(),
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

vi.mock("../issues/issue-completion/completion-flow-client", async () => {
  const shared = await vi.importActual<
    typeof import("../../shared/issues/completion-flow-shared")
  >("../../shared/issues/completion-flow-shared");
  return {
    ...shared,
    runCompletionFlow: completionFlowMocks.runCompletionFlow,
  };
});

vi.mock("./standalone-completion-client", () => ({
  runStandaloneCompletionFlow: vi.fn(),
}));

vi.mock("./inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: vi.fn(),
}));

vi.mock("../../shared/issues/issue-delete-command", () => ({
  deleteIssue: vi.fn(),
}));

vi.mock(
  "../../shared/issues/issue-backlog-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/issues/issue-backlog-commands")
      >();
    return {
      ...actual,
      getIssueWorktreeStatus: vi.fn(),
      returnIssueToBacklog: vi.fn(),
      deleteIssueWorktree: vi.fn(),
    };
  },
);

vi.mock("../../shared/issues/workflow-merge-conflict-handoff", () => ({
  tryDispatchWorkflowMergeConflictDirective: vi.fn(),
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

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const setAgentSessionAttentionMock = vi.mocked(setAgentSessionAttention);
const markIssueReviewMock = issueCommandMocks.markIssueReview;
const runCompletionFlowMock = completionFlowMocks.runCompletionFlow;
const runStandaloneFlowMock = vi.mocked(runStandaloneCompletionFlow);
const injectPromptMock = vi.mocked(injectSessionPromptWithResume);
const deleteIssueMock = vi.mocked(deleteIssue);
const getWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const returnIssueToBacklogMock = vi.mocked(returnIssueToBacklog);
const deleteIssueWorktreeMock = vi.mocked(deleteIssueWorktree);
const dispatchWorkflowHandoffMock = vi.mocked(
  tryDispatchWorkflowMergeConflictDirective,
);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

interface LifecycleHookProps {
  projectId?: number;
  initialSessions: AgentSessionListItem[];
  selectedSession: AgentSessionListItem | null;
  linkedIssue: LinkedSessionIssue | null;
  currentSessionId: number | null;
  isDeletingStandaloneSession?: boolean;
  useRefreshSessionsOnAttention?: boolean;
  onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
  onLinkedIssueReturnedToBacklog?: (
    projectId: number,
    issueId: number,
    errorMessage?: string | null,
  ) => void;
  onWorkflowMergeConflictDispatched?: (displaySessionId: number) => void;
}

function renderLifecycleHook(initialProps: LifecycleHookProps) {
  const refreshSessions = vi
    .fn()
    .mockResolvedValue(initialProps.initialSessions);
  const confirm = vi.fn().mockResolvedValue(true);
  const showAlert = vi.fn();
  const showCommandErrorAlert = vi.fn();
  const setIsTransitionMenuOpen = vi.fn();
  const clearShellTerminalsForSession = vi.fn();
  const clearToolTabsForSession = vi.fn();
  const clearSubagentsForSession = vi.fn();
  const removeCachedSession = vi.fn();
  const reviewedIssueIdsRef = { current: new Set<number>() };
  const completedIssueIdsRef = { current: new Set<number>() };
  const closedSessionIdsRef = { current: new Set<number>() };

  const rendered = renderHook(
    (props: LifecycleHookProps) => {
      const { locale, messages, t } = useI18n();
      const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>(
        props.initialSessions,
      );
      return useSessionLifecycleActions({
        projectId: props.projectId ?? 1,
        locale,
        messages,
        t,
        allSessions,
        setAllSessions,
        refreshSessions,
        selectedSession: props.selectedSession,
        linkedIssue: props.linkedIssue,
        currentSessionId: props.currentSessionId,
        confirm,
        showAlert,
        showCommandErrorAlert,
        setIsTransitionMenuOpen,
        isDeletingStandaloneSession: props.isDeletingStandaloneSession ?? false,
        reviewedIssueIdsRef,
        completedIssueIdsRef,
        closedSessionIdsRef,
        clearShellTerminalsForSession,
        clearToolTabsForSession,
        clearSubagentsForSession,
        removeCachedSession,
        ...(props.useRefreshSessionsOnAttention !== undefined
          ? {
              useRefreshSessionsOnAttention:
                props.useRefreshSessionsOnAttention,
            }
          : {}),
        ...(props.onLinkedIssueDeleted !== undefined
          ? { onLinkedIssueDeleted: props.onLinkedIssueDeleted }
          : {}),
        ...(props.onLinkedIssueReturnedToBacklog !== undefined
          ? {
              onLinkedIssueReturnedToBacklog:
                props.onLinkedIssueReturnedToBacklog,
            }
          : {}),
        ...(props.onWorkflowMergeConflictDispatched !== undefined
          ? {
              onWorkflowMergeConflictDispatched:
                props.onWorkflowMergeConflictDispatched,
            }
          : {}),
      });
    },
    { wrapper, initialProps },
  );

  return {
    ...rendered,
    refreshSessions,
    confirm,
    showAlert,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
  };
}

describe("useSessionLifecycleActions", () => {
  beforeEach(() => {
    listAgentSessionsMock.mockReset();
    setAgentSessionAttentionMock.mockReset();
    markIssueReviewMock.mockReset();
    runCompletionFlowMock.mockReset();
    runStandaloneFlowMock.mockReset();
    injectPromptMock.mockReset();
    deleteIssueMock.mockReset();
    getWorktreeStatusMock.mockReset();
    returnIssueToBacklogMock.mockReset();
    deleteIssueWorktreeMock.mockReset();
    dispatchWorkflowHandoffMock.mockReset();

    getWorktreeStatusMock.mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    returnIssueToBacklogMock.mockResolvedValue({
      id: 8,
      status: "backlog",
      updatedAt: 2_000,
    });
    deleteIssueWorktreeMock.mockResolvedValue({
      issueId: 8,
      deleted: true,
      workspacePath: "/tmp/wt",
    });

    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    setAgentSessionAttentionMock.mockResolvedValue({
      sessionId: 101,
      attention: "none",
    });
    injectPromptMock.mockResolvedValue({
      sessionId: 101,
      providerSessionId: null,
    });
  });

  it("省略 useRefreshSessionsOnAttention 默认 false 走 listAgentSessions，传入 true 走 refreshSessions", async () => {
    const runningSession = makeAgentSession({
      sessionId: 101,
      projectId: 1,
      status: "running",
      attention: "requested",
    });

    const defaultMode = renderLifecycleHook({
      initialSessions: [runningSession],
      selectedSession: runningSession,
      linkedIssue: {
        issueId: 8,
        issueNumber: 8,
        issueTitle: "Demo",
        issueStatus: "running",
      },
      currentSessionId: 101,
    });

    await act(async () => {
      await defaultMode.result.current.acknowledgeSessionAttention(101);
    });
    expect(listAgentSessionsMock).toHaveBeenCalledWith(1);
    expect(defaultMode.refreshSessions).not.toHaveBeenCalled();
    defaultMode.unmount();

    listAgentSessionsMock.mockClear();
    const refreshMode = renderLifecycleHook({
      initialSessions: [runningSession],
      selectedSession: runningSession,
      linkedIssue: null,
      currentSessionId: 101,
      useRefreshSessionsOnAttention: true,
    });

    await act(async () => {
      await refreshMode.result.current.acknowledgeSessionAttention(101);
    });
    expect(refreshMode.refreshSessions).toHaveBeenCalledTimes(1);
    expect(listAgentSessionsMock).not.toHaveBeenCalled();
  });

  it("独立与关联完成冲突弹窗关闭取消（handleCloseMergePrompt）、确认注入及 dirty 决策双路径分流", async () => {
    const standalone = makeAgentSession({
      sessionId: 201,
      projectId: 1,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      workspaceMode: "current_branch",
      status: "running",
    });
    const linked = makeAgentSession({
      sessionId: 202,
      projectId: 1,
      issueId: 18,
      issueNumber: 18,
      issueTitle: "Issue 18",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 18,
      issueNumber: 18,
      issueTitle: "Issue 18",
      issueStatus: "review",
    };

    const { result, rerender } = renderLifecycleHook({
      initialSessions: [standalone, linked],
      selectedSession: standalone,
      linkedIssue: null,
      currentSessionId: 201,
    });

    // 1. 独立会话冲突弹窗取消（handleCloseMergePrompt）与确认
    runStandaloneFlowMock.mockRejectedValueOnce(
      new WorktreeMergeConflictError({
        sessionId: 201,
        message: "standalone conflict",
        targetBranch: "main",
        workspaceBranch: "s-201",
        workspacePath: "/tmp/wt",
      }),
    );
    await act(async () => {
      result.current.handleCompleteStandaloneSession();
    });
    expect(result.current.dialogProps.isMergePromptOpen).toBe(true);

    act(() => {
      result.current.dialogProps.onCloseMergePrompt();
    });
    expect(result.current.dialogProps.isMergePromptOpen).toBe(false);
    expect(injectPromptMock).not.toHaveBeenCalled();

    runStandaloneFlowMock.mockRejectedValueOnce(
      new WorktreeMergeConflictError({
        sessionId: 201,
        message: "standalone conflict 2",
        targetBranch: "main",
        workspaceBranch: "s-201",
        workspacePath: "/tmp/wt",
      }),
    );
    await act(async () => {
      result.current.handleCompleteStandaloneSession();
    });
    expect(result.current.dialogProps.isMergePromptOpen).toBe(true);
    await act(async () => {
      result.current.dialogProps.onConfirmMergePrompt();
    });
    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 201 }),
    );
    expect(result.current.dialogProps.isMergePromptOpen).toBe(false);

    // 2. 独立 dirty 三选分流
    runStandaloneFlowMock.mockImplementationOnce(async (_input, callbacks) => {
      const choice = await callbacks.requestDirtyDecision({
        action: "prompt_dirty_decision",
        sessionId: 201,
        message: "dirty",
        mergeBlockReason: null,
        targetBranch: "main",
        workspaceBranch: "s-201",
        workspacePath: "/tmp/wt",
        actualPath: "/tmp/wt",
        drifted: false,
        headBefore: "abc",
        archiveLogPath: null,
        worktreeCleaned: false,
        ignoreDirty: false,
      });
      expect(choice).toEqual({ decision: "cancel", branchName: "s-201" });
      return {
        action: "cancelled",
        sessionId: 201,
        message: "cancelled",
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
      };
    });
    await act(async () => {
      result.current.handleCompleteStandaloneSession();
    });
    expect(result.current.dirtyWorkspaceDialog).not.toBeNull();
    await act(async () => {
      result.current.resolveDirtyWorkspaceDecision("cancel", "s-201");
    });
    expect(result.current.dirtyWorkspaceDialog).toBeNull();

    // 3. 关联 Issue 冲突弹窗关闭取消（handleCloseMergePrompt）与 dirty 分流
    rerender({
      initialSessions: [standalone, linked],
      selectedSession: linked,
      linkedIssue,
      currentSessionId: 202,
    });
    runCompletionFlowMock.mockRejectedValueOnce(
      new CompletionFlowBlockedError({
        action: "blocked",
        sessionId: 202,
        message: "linked conflict",
        mergeBlockReason: "merge_conflict",
        targetBranch: "main",
        workspaceBranch: "issue-18",
        workspacePath: "/tmp/wt-18",
      }),
    );
    await act(async () => {
      await result.current.handleTransitionAction("done");
    });
    expect(result.current.dialogProps.isMergePromptOpen).toBe(true);
    act(() => {
      result.current.dialogProps.onCloseMergePrompt();
    });
    expect(result.current.dialogProps.isMergePromptOpen).toBe(false);

    runCompletionFlowMock.mockImplementationOnce(async (_input, callbacks) => {
      const choice = await callbacks.requestDirtyDecision({
        action: "prompt_dirty_decision",
        issue: {
          id: 18,
          number: 18,
          projectId: 1,
          title: "Issue 18",
          description: "",
          attachments: [],
          labels: [],
          status: "review",
          linkedSessionId: 202,
          linkedSessionStatus: "running",
          linkedSessionAttention: "none",
          linkedSessionLogPath: null,
          linkedSessionLatestOutput: null,
          linkedSessionAgentProfileId: null,
          linkedSessionDisplayMode: null,
          linkedSessionProviderSessionId: null,
          linkedSessionAgentType: null,
          createdAt: 1,
          updatedAt: 1,
          statusChangedAt: 1,
        },
        flow: null,
        message: "dirty",
        mergeBlockReason: null,
        targetBranch: "main",
        workspaceBranch: "issue-18",
        workspacePath: null,
        actualPath: null,
        drifted: false,
        sessionId: 202,
      });
      expect(choice).toEqual({ decision: "cancel", branchName: "issue-18" });
      return null;
    });
    act(() => {
      void result.current.handleTransitionAction("done");
    });
    expect(result.current.dirtyWorkspaceDialog).not.toBeNull();
    await act(async () => {
      result.current.resolveDirtyWorkspaceDecision("cancel", "issue-18");
    });
    expect(result.current.dirtyWorkspaceDialog).toBeNull();
  });

  it("独立与关联 isCompletionLoadingDialogOpen 复合 || 两侧与 isTransitionPending 各子条件隔离", async () => {
    const standalone = makeAgentSession({
      sessionId: 301,
      projectId: 1,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      workspaceMode: "current_branch",
      status: "stopped",
    });
    const linked = makeAgentSession({
      sessionId: 302,
      projectId: 1,
      issueId: 28,
      issueNumber: 28,
      issueTitle: "Issue 28",
      issueStatus: "running",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 28,
      issueNumber: 28,
      issueTitle: "Issue 28",
      issueStatus: "running",
    };

    const { result, rerender } = renderLifecycleHook({
      initialSessions: [standalone, linked],
      selectedSession: linked,
      linkedIssue,
      currentSessionId: 302,
      isDeletingStandaloneSession: false,
    });
    expect(result.current.dialogProps.isCompletionLoadingDialogOpen).toBe(
      false,
    );
    expect(result.current.isTransitionPending).toBe(false);
    expect(result.current.isDeletingAnySession).toBe(false);

    // 1. 仅 isDeletingStandaloneSession = true -> isDeletingAnySession & isTransitionPending 为 true
    rerender({
      initialSessions: [standalone, linked],
      selectedSession: linked,
      linkedIssue,
      currentSessionId: 302,
      isDeletingStandaloneSession: true,
    });
    expect(result.current.isDeletingAnySession).toBe(true);
    expect(result.current.isTransitionPending).toBe(true);
    rerender({
      initialSessions: [standalone, linked],
      selectedSession: linked,
      linkedIssue,
      currentSessionId: 302,
      isDeletingStandaloneSession: false,
    });

    // 2. 仅 issueCompletion 进行中（由 onLoadingChange 驱动且非 waiting_auto_commit 不可关闭）
    let resolveLinkedFlow: (() => void) | null = null;
    let setLinkedLoading: ((loading: boolean) => void) | undefined;
    runCompletionFlowMock.mockImplementationOnce((_input, callbacks) => {
      setLinkedLoading = callbacks.onLoadingChange;
      callbacks.onLoadingChange?.(true);
      return new Promise((resolve) => {
        resolveLinkedFlow = () => resolve(null);
      });
    });
    act(() => {
      void result.current.handleTransitionAction("done");
    });
    expect(result.current.dialogProps.isCompletionLoadingDialogOpen).toBe(true);
    expect(result.current.isTransitionPending).toBe(true);

    act(() => {
      result.current.dialogProps.onDismissCompletionLoadingDialog();
    });
    expect(result.current.dialogProps.isCompletionLoadingDialogOpen).toBe(true);

    act(() => {
      setLinkedLoading?.(false);
    });
    expect(result.current.dialogProps.isCompletionLoadingDialogOpen).toBe(
      false,
    );
    expect(result.current.isTransitionPending).toBe(true);

    await act(async () => {
      resolveLinkedFlow?.();
    });
    expect(result.current.isTransitionPending).toBe(false);

    // 3. 仅 standaloneCompletion 进行中（且触发 onLoadingChange(true)）-> 右侧为 true，左侧 false
    let resolveStandaloneFlow: (() => void) | null = null;
    runStandaloneFlowMock.mockImplementationOnce((_input, callbacks) => {
      callbacks.onLoadingChange?.(true);
      return new Promise((resolve) => {
        resolveStandaloneFlow = () =>
          resolve({
            action: "completed",
            sessionId: 301,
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
    });
    rerender({
      initialSessions: [standalone, linked],
      selectedSession: standalone,
      linkedIssue: null,
      currentSessionId: 301,
      isDeletingStandaloneSession: false,
    });
    act(() => {
      result.current.handleCompleteStandaloneSession();
    });
    expect(result.current.dialogProps.isCompletionLoadingDialogOpen).toBe(true);
    expect(result.current.isTransitionPending).toBe(true);

    act(() => {
      result.current.dialogProps.onDismissCompletionLoadingDialog();
    });
    expect(result.current.dialogProps.isCompletionLoadingDialogOpen).toBe(
      false,
    );

    await act(async () => {
      resolveStandaloneFlow?.();
    });
    expect(result.current.isTransitionPending).toBe(false);

    // 4. 仅 linkedIssueDelete.isDeletingLinkedIssue = true -> isTransitionPending & isDeletingAnySession 为 true
    let resolveDeleteIssue: (() => void) | null = null;
    deleteIssueMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeleteIssue = () =>
            resolve({ issueId: 28, linkedSessionId: 302 });
        }),
    );
    rerender({
      initialSessions: [standalone, linked],
      selectedSession: linked,
      linkedIssue,
      currentSessionId: 302,
      isDeletingStandaloneSession: false,
    });
    act(() => {
      result.current.handleRequestDeleteLinkedIssue();
    });
    act(() => {
      result.current.dialogProps.onConfirmDeleteLinked(false);
    });
    expect(result.current.isDeletingAnySession).toBe(true);
    expect(result.current.isTransitionPending).toBe(true);

    await act(async () => {
      resolveDeleteIssue?.();
    });
    expect(result.current.isDeletingAnySession).toBe(false);
    expect(result.current.isTransitionPending).toBe(false);
  });

  it("容器内 LinkedIssueDeleteDialog 取消不触发 deleteIssue，确认后正确传参，且切换或完成同步复位菜单", async () => {
    const user = userEvent.setup();
    const linked = makeAgentSession({
      sessionId: 401,
      projectId: 1,
      issueId: 41,
      issueNumber: 41,
      issueTitle: "Issue 41",
      issueStatus: "review",
      issueSource: "remote",
      issueExternalProvider: "github",
      status: "stopped",
    });
    const completedLinked: AgentSessionListItem = {
      ...linked,
      issueStatus: "completed",
      status: "closed",
    };
    const otherLinked = makeAgentSession({
      sessionId: 402,
      projectId: 1,
      issueId: 42,
      issueNumber: 42,
      issueTitle: "Issue 42",
      issueStatus: "review",
      issueSource: "remote",
      issueExternalProvider: "github",
      status: "stopped",
    });

    interface DialogHostHarnessControls {
      setIsMenuOpen: (nextOpen: boolean) => void;
      setSelectedSession: (nextSession: AgentSessionListItem | null) => void;
    }

    function DialogHostHarness({
      onHarnessReady,
    }: {
      onHarnessReady?: (controls: DialogHostHarnessControls) => void;
    }) {
      const { locale, messages, t } = useI18n();
      const [allSessions, setAllSessions] = useState([linked, otherLinked]);
      const [selected, setSelected] = useState<AgentSessionListItem | null>(
        linked,
      );
      const [isMenuOpen, setIsMenuOpen] = useState(true);
      const reviewedIssueIdsRef = { current: new Set<number>() };
      const completedIssueIdsRef = { current: new Set<number>() };
      const closedSessionIdsRef = { current: new Set<number>() };

      useEffect(() => {
        onHarnessReady?.({
          setIsMenuOpen,
          setSelectedSession: setSelected,
        });
      }, [onHarnessReady]);

      const lifecycle = useSessionLifecycleActions({
        projectId: 1,
        locale,
        messages,
        t,
        allSessions,
        setAllSessions,
        refreshSessions: vi.fn().mockResolvedValue(allSessions),
        selectedSession: selected,
        linkedIssue: selected?.issueId
          ? {
              issueId: selected.issueId,
              issueNumber: selected.issueNumber ?? 0,
              issueTitle: selected.issueTitle ?? "",
              issueStatus: selected.issueStatus ?? null,
            }
          : null,
        currentSessionId: selected?.sessionId ?? null,
        confirm: vi.fn().mockResolvedValue(true),
        showAlert: vi.fn(),
        showCommandErrorAlert: vi.fn(),
        setIsTransitionMenuOpen: setIsMenuOpen,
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
          <span data-testid="menu-open">{String(isMenuOpen)}</span>
          <button
            type="button"
            onClick={() => {
              lifecycle.dialogProps.onDeleteLinkedOpenChange(true);
              lifecycle.dialogProps.onConfirmDeleteLinked(false);
            }}
          >
            noop-delete-actions
          </button>
          <button
            type="button"
            onClick={lifecycle.handleRequestDeleteLinkedIssue}
          >
            open-linked-delete
          </button>
          <button type="button" onClick={() => setSelected(completedLinked)}>
            complete-same-session
          </button>
          <button type="button" onClick={() => setSelected(null)}>
            clear-selected
          </button>
          <SessionActionDialogs
            messages={messages}
            lifecycleDialogs={lifecycle.dialogProps}
            deleteTargetStandaloneSession={null}
            onDeleteStandaloneOpenChange={vi.fn()}
            onConfirmDeleteStandalone={vi.fn()}
          />
        </div>
      );
    }

    const harnessControlsRef: {
      current: DialogHostHarnessControls | null;
    } = { current: null };

    function reopenMenu() {
      if (!harnessControlsRef.current) {
        throw new Error("DialogHostHarness controls not initialized");
      }
      harnessControlsRef.current.setIsMenuOpen(true);
    }

    function selectSessionInHarness(nextSession: AgentSessionListItem | null) {
      if (!harnessControlsRef.current) {
        throw new Error("DialogHostHarness controls not initialized");
      }
      harnessControlsRef.current.setSelectedSession(nextSession);
    }

    render(
      <I18nProvider fixedLocale="zh">
        <DialogHostHarness
          onHarnessReady={(controls) => {
            harnessControlsRef.current = controls;
          }}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId("menu-open")).toHaveTextContent("true");

    // 无目标时调用 noop-delete-actions 安全返回
    await user.click(
      screen.getByRole("button", { name: "noop-delete-actions" }),
    );
    expect(deleteIssueMock).not.toHaveBeenCalled();

    // 打开 LinkedIssueDeleteDialog 后点取消 -> 关闭且不调用 deleteIssue
    await user.click(
      screen.getByRole("button", { name: "open-linked-delete" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "删除关联 Issue" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deleteIssueMock).not.toHaveBeenCalled();

    // 重新打开后点删除 -> 调用 deleteIssue({ syncDeleteHost: true })
    deleteIssueMock.mockResolvedValueOnce({
      issueId: 41,
      linkedSessionId: 401,
    });
    await user.click(
      screen.getByRole("button", { name: "open-linked-delete" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    await waitFor(() => {
      expect(deleteIssueMock).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 41,
        syncDeleteHost: true,
      });
    });

    // 删除动作已将受控菜单置为 false，后续复位测试须先重开菜单并断言前置为 true
    expect(screen.getByTestId("menu-open")).toHaveTextContent("false");

    // 1) 仅 isSessionCompleted(selectedSession) 变化（同 sessionId: 401 -> 完成态）
    act(() => {
      reopenMenu();
    });
    expect(screen.getByTestId("menu-open")).toHaveTextContent("true");
    await user.click(
      screen.getByRole("button", { name: "complete-same-session" }),
    );
    expect(screen.getByTestId("menu-open")).toHaveTextContent("false");

    // 2) 仅 currentSessionId 变化（isSessionCompleted 固定为 false）
    // 2a) 切到新 sessionId（401 -> 402）
    act(() => {
      selectSessionInHarness(linked);
    });
    act(() => {
      reopenMenu();
    });
    expect(screen.getByTestId("menu-open")).toHaveTextContent("true");
    act(() => {
      selectSessionInHarness(otherLinked);
    });
    expect(screen.getByTestId("menu-open")).toHaveTextContent("false");

    // 2b) clear-selected 变为 null（402 -> null）
    act(() => {
      reopenMenu();
    });
    expect(screen.getByTestId("menu-open")).toHaveTextContent("true");
    await user.click(screen.getByRole("button", { name: "clear-selected" }));
    expect(screen.getByTestId("menu-open")).toHaveTextContent("false");
  });

  it("handleTransitionAction(backlog) 协调退回待办流转态与 onLinkedIssueReturnedToBacklog 回调", async () => {
    const linked = makeAgentSession({
      sessionId: 501,
      projectId: 3,
      issueId: 8,
      issueNumber: 8,
      issueTitle: "Backlog flow",
      issueStatus: "running",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 8,
      issueNumber: 8,
      issueTitle: "Backlog flow",
      issueStatus: "running",
    };

    getWorktreeStatusMock.mockResolvedValueOnce({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt-8",
      workspaceBranch: "issue-8",
    });

    let resolveBacklog!: (res: {
      id: number;
      status: "backlog";
      updatedAt: number;
    }) => void;
    returnIssueToBacklogMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBacklog = resolve;
        }),
    );

    const onLinkedIssueReturnedToBacklog = vi.fn();
    const { result } = renderLifecycleHook({
      projectId: 3,
      initialSessions: [linked],
      selectedSession: linked,
      linkedIssue,
      currentSessionId: 501,
      onLinkedIssueReturnedToBacklog,
    });

    let pendingPromise!: Promise<void>;
    act(() => {
      pendingPromise = result.current.handleTransitionAction("backlog");
    });

    await waitFor(() => {
      expect(returnIssueToBacklogMock).toHaveBeenCalledWith({
        projectId: 3,
        issueId: 8,
      });
    });
    expect(result.current.isTransitionPending).toBe(true);

    await act(async () => {
      resolveBacklog({ id: 8, status: "backlog", updatedAt: 5_000 });
      await pendingPromise;
    });

    expect(result.current.isTransitionPending).toBe(false);
    expect(deleteIssueWorktreeMock).toHaveBeenCalledWith({
      projectId: 3,
      issueId: 8,
    });
    expect(onLinkedIssueReturnedToBacklog).toHaveBeenCalledWith(3, 8, null);
  });

  it("issueCompletion 仅 workflowRunId 非空（mergePromptSessionId 为 null）时仍打开冲突弹窗并正常派发 Directive", async () => {
    const nullIdSession = makeAgentSession({
      sessionId: null as unknown as number,
      projectId: 1,
      issueId: 58,
      issueNumber: 58,
      issueTitle: "Workflow Only Conflict",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 58,
      issueNumber: 58,
      issueTitle: "Workflow Only Conflict",
      issueStatus: "review",
    };
    const onWorkflowMergeConflictDispatched = vi.fn();

    runCompletionFlowMock.mockRejectedValueOnce(
      new WorktreeMergeConflictError({
        sessionId: null,
        workflowRunId: 88,
        message: "workflow conflict without session",
      }),
    );
    dispatchWorkflowHandoffMock.mockResolvedValueOnce({
      handled: true,
      runId: 88,
      displaySessionId: -88,
      directiveSessionId: 908,
    });

    const { result } = renderLifecycleHook({
      initialSessions: [nullIdSession],
      selectedSession: nullIdSession,
      linkedIssue,
      currentSessionId: null,
      onWorkflowMergeConflictDispatched,
    });

    await act(async () => {
      await result.current.handleTransitionAction("done");
    });

    expect(result.current.dialogProps.isMergePromptOpen).toBe(true);

    await act(async () => {
      result.current.dialogProps.onConfirmMergePrompt();
    });

    await waitFor(() => {
      expect(dispatchWorkflowHandoffMock).toHaveBeenCalledWith({
        runId: 88,
        prompt: expect.any(String),
      });
    });
    expect(injectPromptMock).not.toHaveBeenCalled();
    expect(onWorkflowMergeConflictDispatched).toHaveBeenCalledWith(-88);
    expect(result.current.dialogProps.isMergePromptOpen).toBe(false);
  });
});
