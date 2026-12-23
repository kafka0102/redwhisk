import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import {
  CompletionCancelledError,
  CompletionFlowBlockedError,
  WorktreeMergeConflictError,
} from "../../shared/issues/completion-flow-shared";
import { toast } from "../../shared/toast";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import { injectSessionPromptWithResume } from "./inject-session-prompt-with-resume";
import { runStandaloneCompletionFlow } from "./standalone-completion-client";
import { useStandaloneSessionCompletion } from "./use-standalone-session-completion";

vi.mock("./standalone-completion-client", () => ({
  runStandaloneCompletionFlow: vi.fn(),
}));

vi.mock("./inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: vi.fn(),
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

const runFlowMock = vi.mocked(runStandaloneCompletionFlow);
const injectPromptMock = vi.mocked(injectSessionPromptWithResume);
const toastSuccessMock = vi.mocked(toast.success);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function renderStandaloneCompletionHook(options: {
  initialSessions: AgentSessionListItem[];
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  onSessionCompleted?: (sessionId: number) => void;
  closedSessionIdsRef?: { current: Set<number> };
}) {
  const refreshSessions = vi.fn().mockResolvedValue(options.initialSessions);
  const confirm = vi.fn().mockResolvedValue(true);
  const showCommandErrorAlert = vi.fn();
  const setIsTransitionMenuOpen = vi.fn();

  const rendered = renderHook(
    () => {
      const { locale, messages, t } = useI18n();
      const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>(
        options.initialSessions,
      );
      const hook = useStandaloneSessionCompletion({
        locale,
        messages,
        t,
        confirm,
        setAllSessions,
        refreshSessions,
        showCommandErrorAlert,
        setIsTransitionMenuOpen,
        closedSessionIdsRef: options.closedSessionIdsRef,
        resolveProjectIdForSession: options.resolveProjectIdForSession,
        onSessionCompleted: options.onSessionCompleted,
      });
      return { ...hook, allSessions };
    },
    { wrapper },
  );

  return {
    ...rendered,
    refreshSessions,
    confirm,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
  };
}

describe("useStandaloneSessionCompletion", () => {
  beforeEach(() => {
    runFlowMock.mockReset();
    injectPromptMock.mockReset();
    toastSuccessMock.mockReset();
  });

  it("无 worktree 独立会话不弹确认框直接完成，乐观更新归档路径、清终端、刷新列表并弹成功 toast", async () => {
    const standalone = makeAgentSession({
      sessionId: 71,
      projectId: 9,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      issueSource: null,
      workspaceMode: "current_branch",
      status: "running",
      isTurnRunning: true,
      logPath: "/tmp/data/session-logs/runtime/project-9/s71.log",
    });
    const archivePath =
      "/tmp/data/session-logs/archive/project-9/archive-project-9-standalone-session-71.log";
    runFlowMock.mockResolvedValueOnce({
      action: "completed",
      sessionId: 71,
      message: "completed",
      mergeBlockReason: null,
      targetBranch: null,
      workspaceBranch: null,
      workspacePath: null,
      actualPath: null,
      drifted: false,
      headBefore: null,
      archiveLogPath: archivePath,
      worktreeCleaned: false,
      ignoreDirty: false,
    });

    const closedSessionIdsRef = { current: new Set<number>() };
    const onSessionCompleted = vi.fn();

    const { result, refreshSessions, setIsTransitionMenuOpen } =
      renderStandaloneCompletionHook({
        initialSessions: [standalone],
        closedSessionIdsRef,
        onSessionCompleted,
      });

    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });

    expect(setIsTransitionMenuOpen).toHaveBeenCalledWith(false);
    expect(result.current.worktreeConfirmDialog).toBeNull();
    expect(runFlowMock).toHaveBeenCalledWith(
      { projectId: 9, sessionId: 71 },
      expect.any(Object),
    );
    expect(closedSessionIdsRef.current.has(71)).toBe(true);
    expect(onSessionCompleted).toHaveBeenCalledWith(71);
    expect(result.current.allSessions[0]).toMatchObject({
      sessionId: 71,
      status: "closed",
      isTurnRunning: false,
      logPath: archivePath,
    });
    expect(result.current.allSessions[0].closedAt).not.toBeNull();
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).toHaveBeenCalledWith("独立会话已完成");
  });

  it("有 worktree 先弹确认框，取消时不触发后端完成流；确认后执行并支持 dirty / waiting / merge_conflict 注入", async () => {
    const worktreeSession = makeAgentSession({
      sessionId: 82,
      projectId: 5,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      issueSource: null,
      workspaceMode: "worktree",
      workspaceBranch: "standalone-82",
      targetBranch: "develop",
      originBranch: "main",
      workspacePath: "/tmp/wt-82",
    });

    const { result, confirm, showCommandErrorAlert } =
      renderStandaloneCompletionHook({
        initialSessions: [worktreeSession],
        resolveProjectIdForSession: () => 55,
      });

    // 1. 弹出工作树确认框，点取消不请求后端。
    let pendingPromise!: Promise<void>;
    act(() => {
      pendingPromise =
        result.current.requestStandaloneCompletion(worktreeSession);
    });
    expect(result.current.worktreeConfirmDialog).toEqual({
      sessionId: 82,
      workspaceBranch: "standalone-82",
      targetBranch: "develop",
    });

    await act(async () => {
      result.current.cancelWorktreeComplete();
      await pendingPromise;
    });
    expect(result.current.worktreeConfirmDialog).toBeNull();
    expect(runFlowMock).not.toHaveBeenCalled();

    // 2. 再次触发并确认后，走 dirty 对话框 -> waitingAutoCommit -> merge_conflict 弹 AgentMergePromptDialog。
    runFlowMock.mockImplementationOnce(async (_input, ports) => {
      ports.onLoadingChange?.(true);
      ports.onLoadingChange?.(false);
      const dirtyDecision = await ports.requestDirtyDecision({
        action: "prompt_dirty_decision",
        sessionId: 82,
        message: "dirty",
        mergeBlockReason: null,
        targetBranch: "develop",
        workspaceBranch: "standalone-82",
        workspacePath: "/tmp/wt-82",
        actualPath: "/tmp/wt-82",
        drifted: false,
        headBefore: null,
        archiveLogPath: null,
        worktreeCleaned: false,
        ignoreDirty: false,
      });
      expect(dirtyDecision).toEqual({
        decision: "auto_commit",
        branchName: "standalone-82",
      });
      ports.onWaitingAutoCommitChange?.(true);
      ports.onWaitingAutoCommitChange?.(false);
      await ports.confirmContinueAfterCommit();
      await ports.confirmWorktreeCleanup("develop");
      await ports.confirmWorktreeCleanup(null);
      throw new WorktreeMergeConflictError({
        sessionId: 82,
        targetBranch: "develop",
        workspaceBranch: "standalone-82",
        workspacePath: "/tmp/wt-82",
        message: "merge conflict",
      });
    });

    let secondRun!: Promise<void>;
    act(() => {
      secondRun = result.current.requestStandaloneCompletion(worktreeSession);
    });
    expect(result.current.worktreeConfirmDialog).not.toBeNull();

    await act(async () => {
      result.current.confirmWorktreeComplete();
      await Promise.resolve();
    });

    expect(result.current.dirtyWorkspaceDialog).toEqual({
      issueId: null,
      branchName: "standalone-82",
      branchNameEditable: false,
    });

    await act(async () => {
      result.current.resolveDirtyWorkspaceDecision(
        "auto_commit",
        "standalone-82",
      );
      await secondRun;
    });

    expect(runFlowMock).toHaveBeenCalledWith(
      { projectId: 55, sessionId: 82 },
      expect.any(Object),
    );
    expect(confirm).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        message: expect.stringContaining("develop"),
      }),
    );
    expect(confirm).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        message: expect.not.stringContaining("develop"),
      }),
    );
    expect(result.current.mergePromptSessionId).toBe(82);
    expect(result.current.mergePromptContent).toContain("develop");
    expect(showCommandErrorAlert).not.toHaveBeenCalled();

    // 确认注入冲突提示
    injectPromptMock.mockResolvedValueOnce({
      sessionId: 82,
      providerSessionId: null,
    });
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 55,
        sessionId: 82,
        kind: "follow_up",
      }),
    );
    expect(result.current.mergePromptSessionId).toBeNull();
  });

  it("忽略关联 Issue 会话与 CompletionCancelledError；target_worktree_dirty 走 MergePrompt；一般失败弹错并刷新", async () => {
    const linked = makeAgentSession({ sessionId: 10, issueId: 8 });
    const standalone = makeAgentSession({
      sessionId: 90,
      projectId: 3,
      issueId: null,
      issueStatus: null,
      workspaceMode: "current_branch",
      targetBranch: null,
      originBranch: "main",
    });

    const { result, showCommandErrorAlert, refreshSessions } =
      renderStandaloneCompletionHook({
        initialSessions: [standalone],
      });

    await act(async () => {
      await result.current.requestStandaloneCompletion(null);
      await result.current.requestStandaloneCompletion(linked);
    });
    expect(runFlowMock).not.toHaveBeenCalled();

    runFlowMock.mockRejectedValueOnce(new CompletionCancelledError());
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(showCommandErrorAlert).not.toHaveBeenCalled();
    expect(refreshSessions).not.toHaveBeenCalled();

    runFlowMock.mockRejectedValueOnce(
      new CompletionFlowBlockedError({
        action: "blocked",
        sessionId: 90,
        message: "target dirty",
        mergeBlockReason: "target_worktree_dirty",
        targetBranch: "main",
        workspaceBranch: "standalone-90",
        workspacePath: "/tmp/wt-90",
      }),
    );
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(result.current.mergePromptSessionId).toBe(90);

    act(() => {
      result.current.handleCloseMergePrompt();
    });
    expect(result.current.mergePromptSessionId).toBeNull();

    runFlowMock.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(showCommandErrorAlert).toHaveBeenCalledWith(expect.any(Error));
    expect(refreshSessions).toHaveBeenCalledTimes(1);
  });

  it("覆盖 loading dialog 手动关闭与复位、merge prompt 注入失败与提交中防重、git_operation blocked 及省略可选回调", async () => {
    const standalone = makeAgentSession({
      sessionId: 91,
      projectId: 6,
      issueId: null,
      issueStatus: null,
      workspaceMode: "current_branch",
      logPath: "/tmp/runtime.log",
    });
    const otherSession = makeAgentSession({ sessionId: 92, issueId: 12 });

    // 省略可选回调（closedSessionIdsRef / resolveProjectIdForSession / onSessionCompleted）
    const refreshSessions = vi
      .fn()
      .mockResolvedValue([standalone, otherSession]);
    const showCommandErrorAlert = vi.fn();

    const { result } = renderHook(
      () => {
        const { locale, messages, t } = useI18n();
        const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>([
          standalone,
          otherSession,
        ]);
        const hook = useStandaloneSessionCompletion({
          locale,
          messages,
          t,
          confirm: vi.fn().mockResolvedValue(true),
          setAllSessions,
          refreshSessions,
          showCommandErrorAlert,
        });
        return { ...hook, allSessions };
      },
      { wrapper },
    );

    // 1. 触发 git_operation blocked -> 不弹 mergePrompt，直接 showCommandErrorAlert
    runFlowMock.mockRejectedValueOnce(
      new CompletionFlowBlockedError({
        action: "blocked",
        sessionId: 91,
        message: "rebase active",
        mergeBlockReason: "git_operation",
        targetBranch: "main",
        workspaceBranch: "b",
        workspacePath: "/tmp/wt",
      }),
    );
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(result.current.mergePromptSessionId).toBeNull();
    expect(showCommandErrorAlert).toHaveBeenCalledTimes(1);

    // 2. merge_conflict 后注入失败 + 提交中防重
    runFlowMock.mockRejectedValueOnce(
      new CompletionFlowBlockedError({
        action: "blocked",
        sessionId: 91,
        message: "conflict",
        mergeBlockReason: "merge_conflict",
        targetBranch: null,
        workspaceBranch: null,
        workspacePath: null,
      }),
    );
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(result.current.mergePromptSessionId).toBe(91);

    let resolveInject!: () => void;
    injectPromptMock.mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          resolveInject = () => reject(new Error("inject failed"));
        }),
    );

    let confirmPromise!: Promise<void>;
    act(() => {
      confirmPromise = result.current.handleConfirmMergePrompt();
    });
    expect(result.current.isSubmittingMergePrompt).toBe(true);
    expect(result.current.isCompletionLoadingDialogOpen).toBe(false);

    // 合并提示词提交期间调用 dismissStandaloneProgress 不影响 isSubmittingMergePrompt，重复点击不重入
    act(() => {
      result.current.dismissStandaloneProgress();
      result.current.handleCloseMergePrompt();
      void result.current.handleConfirmMergePrompt();
    });
    expect(result.current.isSubmittingMergePrompt).toBe(true);
    expect(result.current.mergePromptSessionId).toBe(91);
    expect(injectPromptMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveInject();
      await confirmPromise;
    });
    expect(showCommandErrorAlert).toHaveBeenCalledTimes(2);
    expect(result.current.mergePromptSessionId).toBe(91);

    // 3. 完成后 archiveLogPath 为 null 且 refreshSessions 报错时保留原 logPath 并弹错
    runFlowMock.mockResolvedValueOnce({
      action: "completed",
      sessionId: 91,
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
    refreshSessions.mockRejectedValueOnce(new Error("refresh failed"));

    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(result.current.allSessions[0].logPath).toBe("/tmp/runtime.log");
    expect(result.current.allSessions[1]).toEqual(otherSession);
    expect(showCommandErrorAlert).toHaveBeenCalledTimes(3);
  });

  it("worktree 模式且 targetBranch 为 null 时，worktreeConfirmDialog.targetBranch 回退到 originBranch", async () => {
    const worktreeSession = makeAgentSession({
      sessionId: 93,
      projectId: 7,
      issueId: null,
      issueStatus: null,
      workspaceMode: "worktree",
      workspaceBranch: "standalone-93",
      targetBranch: null,
      originBranch: "main",
      workspacePath: "/tmp/wt-93",
    });

    const { result } = renderStandaloneCompletionHook({
      initialSessions: [worktreeSession],
    });

    let pendingPromise!: Promise<void>;
    act(() => {
      pendingPromise =
        result.current.requestStandaloneCompletion(worktreeSession);
    });

    expect(result.current.worktreeConfirmDialog).toEqual({
      sessionId: 93,
      workspaceBranch: "standalone-93",
      targetBranch: "main",
    });

    // 确认框打开期间重复触发不重入、不覆盖原 resolver
    await act(async () => {
      await result.current.requestStandaloneCompletion(worktreeSession);
    });

    await act(async () => {
      result.current.cancelWorktreeComplete();
      await pendingPromise;
    });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it("requestDirtyDecision 隔离锁定 branchNameEditable 复合 || 门控及 prefill 回退", async () => {
    const standalone = makeAgentSession({
      sessionId: 94,
      projectId: 7,
      issueId: null,
      issueStatus: null,
      workspaceMode: "current_branch",
    });

    const { result } = renderStandaloneCompletionHook({
      initialSessions: [standalone],
    });

    const dirtyCases = [
      {
        name: "drifted=true 且 workspaceBranch 非空",
        payload: {
          action: "prompt_dirty_decision" as const,
          sessionId: 94,
          message: "dirty",
          mergeBlockReason: null,
          targetBranch: "develop",
          workspaceBranch: "standalone-94",
          workspacePath: "/tmp/wt-94",
          actualPath: "/tmp/wt-94-other",
          drifted: true,
          headBefore: null,
          archiveLogPath: null,
          worktreeCleaned: false,
          ignoreDirty: false,
        },
        expectedDialog: {
          issueId: null,
          branchName: "standalone-94",
          branchNameEditable: true,
        },
      },
      {
        name: "workspaceBranch=null、targetBranch=null 且 drifted=false",
        payload: {
          action: "prompt_dirty_decision" as const,
          sessionId: 94,
          message: "dirty",
          mergeBlockReason: null,
          targetBranch: null,
          workspaceBranch: null,
          workspacePath: "/tmp/wt-94",
          actualPath: "/tmp/wt-94",
          drifted: false,
          headBefore: null,
          archiveLogPath: null,
          worktreeCleaned: false,
          ignoreDirty: false,
        },
        expectedDialog: {
          issueId: null,
          branchName: null,
          branchNameEditable: true,
        },
      },
      {
        name: "workspaceBranch=null、targetBranch 非空且 drifted=false",
        payload: {
          action: "prompt_dirty_decision" as const,
          sessionId: 94,
          message: "dirty",
          mergeBlockReason: null,
          targetBranch: "main",
          workspaceBranch: null,
          workspacePath: "/tmp/wt-94",
          actualPath: "/tmp/wt-94",
          drifted: false,
          headBefore: null,
          archiveLogPath: null,
          worktreeCleaned: false,
          ignoreDirty: false,
        },
        expectedDialog: {
          issueId: null,
          branchName: "main",
          branchNameEditable: false,
        },
      },
    ];

    for (const testCase of dirtyCases) {
      runFlowMock.mockImplementationOnce(async (_input, ports) => {
        await ports.requestDirtyDecision(testCase.payload);
        throw new CompletionCancelledError();
      });

      let pendingRun!: Promise<void>;
      await act(async () => {
        pendingRun = result.current.requestStandaloneCompletion(standalone);
        await Promise.resolve();
      });

      expect(result.current.dirtyWorkspaceDialog, testCase.name).toEqual(
        testCase.expectedDialog,
      );

      await act(async () => {
        result.current.resolveDirtyWorkspaceDecision("cancel", null);
        await pendingRun;
      });
    }
  });

  it("完成请求处于 in-flight 时再次点击不会重入发起第二次完成请求，完成后释放守卫", async () => {
    const standalone = makeAgentSession({
      sessionId: 95,
      projectId: 8,
      issueId: null,
      issueStatus: null,
      workspaceMode: "current_branch",
    });

    const { result } = renderStandaloneCompletionHook({
      initialSessions: [standalone],
    });

    let resolveFlow!: (value: {
      action: "completed";
      sessionId: number;
      message: string;
      mergeBlockReason: null;
      targetBranch: null;
      workspaceBranch: null;
      workspacePath: null;
      actualPath: null;
      drifted: false;
      headBefore: null;
      archiveLogPath: string | null;
      worktreeCleaned: false;
      ignoreDirty: false;
    }) => void;
    runFlowMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFlow = resolve;
        }),
    );

    let firstRun!: Promise<void>;
    let duplicateSyncRun!: Promise<void>;
    act(() => {
      // 同 tick 同步双击也不应重入
      firstRun = result.current.requestStandaloneCompletion(standalone);
      duplicateSyncRun = result.current.requestStandaloneCompletion(standalone);
    });
    expect(result.current.isCompletingStandalone).toBe(true);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    // 渲染后仍在 in-flight 期间再次点击也不应重入
    await act(async () => {
      await duplicateSyncRun;
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFlow({
        action: "completed",
        sessionId: 95,
        message: "done",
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
      await firstRun;
    });

    expect(result.current.isCompletingStandalone).toBe(false);

    // 完成后释放守卫，可再次发起
    runFlowMock.mockResolvedValueOnce({
      action: "completed",
      sessionId: 95,
      message: "done-again",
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
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(runFlowMock).toHaveBeenCalledTimes(2);
  });

  it("异步完成流中 onLoadingChange 单独驱动弹窗、onWaitingAutoCommitChange 驱动提交检测态，以及关闭 loading dialog 后跨轮复位", async () => {
    const standalone = makeAgentSession({
      sessionId: 96,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      workspaceMode: "current_branch",
      closedAt: 1_000,
    });

    const { result } = renderStandaloneCompletionHook({
      initialSessions: [standalone],
      resolveProjectIdForSession: () => undefined,
    });

    type FlowPorts = Parameters<typeof runStandaloneCompletionFlow>[1];
    type FlowResult = Awaited<ReturnType<typeof runStandaloneCompletionFlow>>;
    const makeCompletedResult = (sessionId: number): FlowResult => ({
      action: "completed",
      sessionId,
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

    let firstPorts!: FlowPorts;
    let resolveFirstFlow!: (value: FlowResult) => void;
    runFlowMock.mockImplementationOnce(
      (_input, ports) =>
        new Promise((resolve) => {
          firstPorts = ports;
          resolveFirstFlow = resolve;
        }),
    );

    let firstRun!: Promise<void>;
    act(() => {
      firstRun = result.current.requestStandaloneCompletion(standalone);
    });

    expect(runFlowMock).toHaveBeenCalledWith(
      { projectId: 10, sessionId: 96 },
      expect.any(Object),
    );
    expect(result.current.isSubmittingMergePrompt).toBe(false);
    expect(result.current.isCompletionLoadingDialogOpen).toBe(false);
    expect(result.current.isDetectingStandaloneCommitCompletion).toBe(false);

    // 1. 仅 onLoadingChange(true) 触发且非 waiting_auto_commit 时不可关闭
    act(() => {
      firstPorts.onLoadingChange?.(true);
    });
    expect(result.current.isSubmittingMergePrompt).toBe(false);
    expect(result.current.isCompletionLoadingDialogOpen).toBe(true);
    act(() => {
      result.current.dismissStandaloneProgress();
    });
    expect(result.current.isCompletionLoadingDialogOpen).toBe(true);

    // 2. 仅 onWaitingAutoCommitChange(true) 触发并挂起时进入可关闭检测态
    act(() => {
      firstPorts.onWaitingAutoCommitChange?.(true);
    });
    expect(result.current.isDetectingStandaloneCommitCompletion).toBe(true);

    // 3. waiting_auto_commit 期间允许手动关闭进度弹窗
    act(() => {
      result.current.dismissStandaloneProgress();
    });
    expect(result.current.isCompletionLoadingDialogOpen).toBe(false);

    // 结算 auto-commit 检测与第一轮完成流，验证检测态与 loading dialog 状态恢复
    await act(async () => {
      firstPorts.onWaitingAutoCommitChange?.(false);
      firstPorts.onLoadingChange?.(false);
      resolveFirstFlow(makeCompletedResult(96));
      await firstRun;
    });
    expect(result.current.isDetectingStandaloneCommitCompletion).toBe(false);
    expect(result.current.isCompletionLoadingDialogOpen).toBe(false);

    // 4. 发起下一轮完成并再次触发 onLoadingChange(true)，断言 dismissed 已被复位且恢复不可关闭
    let secondPorts!: FlowPorts;
    let resolveSecondFlow!: (value: FlowResult) => void;
    runFlowMock.mockImplementationOnce(
      (_input, ports) =>
        new Promise((resolve) => {
          secondPorts = ports;
          resolveSecondFlow = resolve;
        }),
    );

    let secondRun!: Promise<void>;
    act(() => {
      secondRun = result.current.requestStandaloneCompletion(standalone);
    });

    act(() => {
      secondPorts.onLoadingChange?.(true);
    });
    expect(result.current.isCompletionLoadingDialogOpen).toBe(true);
    act(() => {
      result.current.dismissStandaloneProgress();
    });
    expect(result.current.isCompletionLoadingDialogOpen).toBe(true);

    await act(async () => {
      secondPorts.onLoadingChange?.(false);
      resolveSecondFlow(makeCompletedResult(96));
      await secondRun;
    });
    expect(result.current.isCompletionLoadingDialogOpen).toBe(false);
  });

  it("WorktreeMergeConflictError 省略 detail.sessionId 时回退当前 sessionId，存在时优先取 detail.sessionId，未打开 merge prompt 确认安全返回", async () => {
    const standalone = makeAgentSession({
      sessionId: 97,
      projectId: 11,
      issueId: null,
      issueStatus: null,
      workspaceMode: "current_branch",
    });

    const { result } = renderStandaloneCompletionHook({
      initialSessions: [standalone],
    });

    // 未打开 merge prompt 时直接确认不提交
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(injectPromptMock).not.toHaveBeenCalled();

    // 1. 省略 detail.sessionId（undefined）时回退采用当前 session.sessionId
    runFlowMock.mockRejectedValueOnce(
      new WorktreeMergeConflictError({
        targetBranch: "main",
        workspaceBranch: "standalone-97",
        workspacePath: "/tmp/wt-97",
        message: "conflict without sessionId",
      }),
    );
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(result.current.mergePromptSessionId).toBe(97);

    injectPromptMock.mockResolvedValueOnce({
      sessionId: 97,
      providerSessionId: null,
    });
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 11,
        sessionId: 97,
        kind: "follow_up",
      }),
    );

    // 2. 显式提供与 fallback 不同的 detail.sessionId 时优先采用 detail.sessionId
    runFlowMock.mockRejectedValueOnce(
      new WorktreeMergeConflictError({
        sessionId: 999,
        targetBranch: "main",
        workspaceBranch: "standalone-97",
        workspacePath: "/tmp/wt-97",
        message: "conflict with explicit sessionId",
      }),
    );
    await act(async () => {
      await result.current.requestStandaloneCompletion(standalone);
    });
    expect(result.current.mergePromptSessionId).toBe(999);
  });
});
