import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { tryDispatchWorkflowMergeConflictDirective } from "../../shared/issues/workflow-merge-conflict-handoff";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import { injectSessionPromptWithResume } from "./inject-session-prompt-with-resume";
import type { LinkedSessionIssue } from "./session-pane/agents-session-pane";
import { useAgentSessionCompletionResolution } from "./use-agent-session-completion-resolution";

const completionFlowMocks = vi.hoisted(() => {
  class CompletionCancelledError extends Error {
    constructor() {
      super("completion cancelled");
      this.name = "CompletionCancelledError";
    }
  }

  class WorktreeMergeConflictError extends Error {
    constructor(
      readonly detail: {
        sessionId?: number | null;
        workflowRunId?: number | null;
        message?: string;
        targetBranch?: string;
        workspaceBranch?: string;
        workspacePath?: string;
      },
    ) {
      super("worktree merge conflict");
      this.name = "WorktreeMergeConflictError";
    }
  }

  class CompletionFlowBlockedError extends Error {
    constructor(
      readonly result: {
        action: string;
        message: string;
        sessionId?: number | null;
        workflowRunId?: number | null;
        mergeBlockReason?: string | null;
        targetBranch?: string | null;
        workspaceBranch?: string | null;
        workspacePath?: string | null;
      },
    ) {
      super(result.message);
      this.name = "CompletionFlowBlockedError";
    }
  }

  return {
    CompletionCancelledError,
    WorktreeMergeConflictError,
    CompletionFlowBlockedError,
    runCompletionFlow: vi.fn(),
  };
});

vi.mock(
  "../issues/issue-completion/completion-flow-client",
  () => completionFlowMocks,
);

vi.mock("./inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: vi.fn(),
}));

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

const injectPromptMock = vi.mocked(injectSessionPromptWithResume);
const dispatchWorkflowHandoffMock = vi.mocked(
  tryDispatchWorkflowMergeConflictDirective,
);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

interface ResolutionHookProps {
  projectId: number;
  selectedSession: AgentSessionListItem | null;
  linkedIssue: LinkedSessionIssue | null;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  onWorkflowMergeConflictDispatched?: (displaySessionId: number) => void;
}

function renderResolutionHook(initialProps: ResolutionHookProps) {
  const reviewedIssueIdsRef = { current: new Set<number>() };
  const completedIssueIdsRef = { current: new Set<number>() };
  const closedSessionIdsRef = { current: new Set<number>() };
  const refreshSessions = vi.fn().mockResolvedValue([]);
  const showAlert = vi.fn();
  const showCommandErrorAlert = vi.fn();

  const rendered = renderHook(
    (props: ResolutionHookProps) => {
      const { locale, messages, t } = useI18n();
      return useAgentSessionCompletionResolution({
        projectId: props.projectId,
        locale,
        messages,
        t,
        confirm: vi.fn().mockResolvedValue(true),
        setAllSessions: vi.fn(),
        refreshSessions,
        selectedSession: props.selectedSession,
        linkedIssue: props.linkedIssue,
        showAlert,
        showCommandErrorAlert,
        setIsTransitionMenuOpen: vi.fn(),
        reviewedIssueIdsRef,
        completedIssueIdsRef,
        closedSessionIdsRef,
        resolveProjectIdForSession: props.resolveProjectIdForSession,
        onWorkflowMergeConflictDispatched:
          props.onWorkflowMergeConflictDispatched,
      });
    },
    { wrapper, initialProps },
  );

  return { ...rendered, refreshSessions, showAlert, showCommandErrorAlert };
}

describe("useAgentSessionCompletionResolution 跨项目路由与 mergePromptProjectId 捕获", () => {
  beforeEach(() => {
    completionFlowMocks.runCompletionFlow.mockReset();
    dispatchWorkflowHandoffMock.mockReset();
    injectPromptMock.mockReset();
    injectPromptMock.mockResolvedValue({
      sessionId: 202,
      providerSessionId: null,
    });
  });

  it("completeLinkedIssueViaFlow 使用 resolveProjectIdForSession 解析跨项目 ID，并在合并冲突后捕获 mergePromptProjectId 抵御上下文切换", async () => {
    const sessionA = makeAgentSession({
      sessionId: 202,
      projectId: 88,
      issueId: 55,
      issueNumber: 55,
      issueTitle: "Cross-project Merge Conflict",
      issueStatus: "review",
      status: "running",
    });
    const sessionB = makeAgentSession({
      sessionId: 303,
      projectId: 2,
      issueId: 66,
      issueNumber: 66,
      issueTitle: "Other Project Issue",
      issueStatus: "running",
      status: "running",
    });
    const linkedIssueA: LinkedSessionIssue = {
      issueId: 55,
      issueNumber: 55,
      issueTitle: "Cross-project Merge Conflict",
      issueStatus: "review",
    };

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: 202,
        message: "CONFLICT (content): Merge conflict in src/app.ts",
        targetBranch: "main",
        workspaceBranch: "feat/issue-55",
        workspacePath: "/tmp/wt-55",
      }),
    );

    const { result, rerender } = renderResolutionHook({
      projectId: 1,
      selectedSession: sessionA,
      linkedIssue: linkedIssueA,
      resolveProjectIdForSession: (sessionId) =>
        sessionId === 202 ? 88 : undefined,
    });

    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssueA, sessionA);
    });

    expect(completionFlowMocks.runCompletionFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 88,
        issueId: 55,
      }),
      expect.any(Object),
    );
    expect(result.current.mergePromptSessionId).toBe(202);
    expect(result.current.mergePromptContent).not.toBeNull();

    // 切换顶层 projectId、选中会话，且清空旧会话的 resolver 映射：
    // 确认弹窗仍应向捕获的 mergePromptProjectId=88 注入 prompt。
    rerender({
      projectId: 2,
      selectedSession: sessionB,
      linkedIssue: {
        issueId: 66,
        issueNumber: 66,
        issueTitle: "Other Project Issue",
        issueStatus: "running",
      },
      resolveProjectIdForSession: () => undefined,
    });

    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });

    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 88,
        sessionId: 202,
        kind: "follow_up",
      }),
    );
    expect(result.current.mergePromptSessionId).toBeNull();
  });

  it("CompletionFlowBlockedError(target_worktree_dirty) 同样捕获解析出的 mergePromptProjectId 并在切换上下文后注入原项目", async () => {
    const sessionA = makeAgentSession({
      sessionId: 205,
      projectId: 91,
      issueId: 56,
      issueNumber: 56,
      issueTitle: "Target Dirty Handoff",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssueA: LinkedSessionIssue = {
      issueId: 56,
      issueNumber: 56,
      issueTitle: "Target Dirty Handoff",
      issueStatus: "review",
    };

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.CompletionFlowBlockedError({
        action: "blocked",
        message: "Target worktree has uncommitted changes",
        sessionId: 205,
        mergeBlockReason: "target_worktree_dirty",
        targetBranch: "main",
        workspaceBranch: "feat/issue-56",
        workspacePath: "/tmp/wt-56",
      }),
    );

    const { result, rerender } = renderResolutionHook({
      projectId: 1,
      selectedSession: sessionA,
      linkedIssue: linkedIssueA,
      resolveProjectIdForSession: (sessionId) =>
        sessionId === 205 ? 91 : undefined,
    });

    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssueA, sessionA);
    });
    expect(result.current.mergePromptSessionId).toBe(205);

    rerender({
      projectId: 3,
      selectedSession: null,
      linkedIssue: null,
      resolveProjectIdForSession: () => undefined,
    });

    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });

    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 91,
        sessionId: 205,
        kind: "follow_up",
      }),
    );
  });

  it("省略 resolveProjectIdForSession 时回退顶层 projectId，且合并冲突弹窗捕获触发时的顶层 projectId", async () => {
    const session = makeAgentSession({
      sessionId: 210,
      projectId: 7,
      issueId: 70,
      issueNumber: 70,
      issueTitle: "Default Project Issue",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 70,
      issueNumber: 70,
      issueTitle: "Default Project Issue",
      issueStatus: "review",
    };

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: 210,
        message: "merge conflict",
        targetBranch: "main",
        workspaceBranch: "feat/issue-70",
        workspacePath: "/tmp/wt-70",
      }),
    );

    const { result, rerender } = renderResolutionHook({
      projectId: 7,
      selectedSession: session,
      linkedIssue,
    });

    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, session);
    });

    expect(completionFlowMocks.runCompletionFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        issueId: 70,
      }),
      expect.any(Object),
    );

    rerender({
      projectId: 9,
      selectedSession: null,
      linkedIssue: null,
    });

    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });

    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        sessionId: 210,
        kind: "follow_up",
      }),
    );
  });

  it("WorktreeMergeConflictError 与 CompletionFlowBlockedError(target_worktree_dirty) 带 workflowRunId 确认走 Directive 并触发回调", async () => {
    const onDispatched = vi.fn();
    const session = makeAgentSession({
      sessionId: 301,
      projectId: 7,
      issueId: 80,
      issueNumber: 80,
      issueTitle: "Team Conflict",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 80,
      issueNumber: 80,
      issueTitle: "Team Conflict",
      issueStatus: "review",
    };

    dispatchWorkflowHandoffMock.mockResolvedValue({
      handled: true,
      runId: 77,
      displaySessionId: 301,
      directiveSessionId: 901,
    });
    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: 301,
        workflowRunId: 77,
        message: "conflict",
      }),
    );

    const { result } = renderResolutionHook({
      projectId: 7,
      selectedSession: session,
      linkedIssue,
      onWorkflowMergeConflictDispatched: onDispatched,
    });
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, session);
    });
    expect(result.current.isMergePromptOpen).toBe(true);

    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(dispatchWorkflowHandoffMock).toHaveBeenCalledWith({
      runId: 77,
      prompt: expect.any(String),
    });
    expect(injectPromptMock).not.toHaveBeenCalled();
    expect(onDispatched).toHaveBeenCalledWith(301);
    expect(result.current.isMergePromptOpen).toBe(false);

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.CompletionFlowBlockedError({
        action: "blocked",
        message: "dirty target",
        sessionId: 301,
        workflowRunId: 78,
        mergeBlockReason: "target_worktree_dirty",
      }),
    );
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, session);
    });
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(dispatchWorkflowHandoffMock).toHaveBeenLastCalledWith({
      runId: 78,
      prompt: expect.any(String),
    });
    expect(injectPromptMock).not.toHaveBeenCalled();
  });

  it("sessionId 为 null 但 workflowRunId 存在时仍打开弹窗并派发；皆空时弹 alert", async () => {
    const nullIdSession = makeAgentSession({
      sessionId: null as unknown as number,
      projectId: 7,
      issueId: 81,
      issueNumber: 81,
      issueTitle: "No Session Id",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 81,
      issueNumber: 81,
      issueTitle: "No Session Id",
      issueStatus: "review",
    };

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: null,
        workflowRunId: 88,
        message: "conflict",
      }),
    );
    dispatchWorkflowHandoffMock.mockResolvedValueOnce({
      handled: true,
      runId: 88,
      displaySessionId: -88,
      directiveSessionId: 902,
    });
    const onDispatched = vi.fn();
    const { result, showAlert } = renderResolutionHook({
      projectId: 7,
      selectedSession: nullIdSession,
      linkedIssue,
      onWorkflowMergeConflictDispatched: onDispatched,
    });
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, nullIdSession);
    });
    expect(result.current.mergePromptSessionId).toBeNull();
    expect(result.current.isMergePromptOpen).toBe(true);

    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(onDispatched).toHaveBeenCalledWith(-88);
    expect(showAlert).not.toHaveBeenCalled();

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.CompletionFlowBlockedError({
        action: "blocked",
        message: "no session and no run",
        sessionId: null,
        workflowRunId: null,
        mergeBlockReason: "merge_conflict",
      }),
    );
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, nullIdSession);
    });
    expect(showAlert).toHaveBeenCalledWith({
      message: "no session and no run",
      type: "error",
    });
    expect(result.current.isMergePromptOpen).toBe(false);
  });

  it("Directive 返回 handled: false 时按 sessionId > 0 回退注入，无有效 sessionId 时弹告警并清弹窗", async () => {
    const validSession = makeAgentSession({
      sessionId: 305,
      projectId: 7,
      issueId: 82,
      issueNumber: 82,
      issueTitle: "Fallback",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 82,
      issueNumber: 82,
      issueTitle: "Fallback",
      issueStatus: "review",
    };

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: 305,
        workflowRunId: 91,
        message: "conflict",
      }),
    );
    dispatchWorkflowHandoffMock.mockResolvedValueOnce({ handled: false });
    const { result, showAlert } = renderResolutionHook({
      projectId: 7,
      selectedSession: validSession,
      linkedIssue,
    });
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, validSession);
    });
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 305, projectId: 7 }),
    );
    expect(showAlert).not.toHaveBeenCalled();

    injectPromptMock.mockReset();
    const syntheticSession = makeAgentSession({
      sessionId: -92,
      projectId: 7,
      issueId: 82,
      issueNumber: 82,
      issueTitle: "Synthetic",
      issueStatus: "review",
      status: "running",
    });
    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: -92,
        workflowRunId: 92,
        message: "conflict",
      }),
    );
    dispatchWorkflowHandoffMock.mockResolvedValueOnce({ handled: false });
    await act(async () => {
      await result.current.completeLinkedIssueClean(
        linkedIssue,
        syntheticSession,
      );
    });
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(injectPromptMock).not.toHaveBeenCalled();
    expect(showAlert).toHaveBeenCalledWith({
      message: "代码合并存在冲突，但未找到可接管的智能体会话。",
      type: "error",
    });
    expect(result.current.isMergePromptOpen).toBe(false);
  });

  it("Directive 派发抛错走 showCommandErrorAlert 且保留弹窗；关闭弹窗同步清空 workflowRunId", async () => {
    const session = makeAgentSession({
      sessionId: -93,
      projectId: 7,
      issueId: 83,
      issueNumber: 83,
      issueTitle: "Error",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 83,
      issueNumber: 83,
      issueTitle: "Error",
      issueStatus: "review",
    };

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: -93,
        workflowRunId: 93,
        message: "conflict",
      }),
    );
    const err = new Error("directive failed");
    dispatchWorkflowHandoffMock.mockRejectedValueOnce(err);
    const { result, showCommandErrorAlert } = renderResolutionHook({
      projectId: 7,
      selectedSession: session,
      linkedIssue,
    });
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, session);
    });
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(showCommandErrorAlert).toHaveBeenCalledWith(err);
    expect(result.current.isMergePromptOpen).toBe(true);

    act(() => {
      result.current.handleCloseMergePrompt();
    });
    expect(result.current.isMergePromptOpen).toBe(false);
    expect(result.current.mergePromptSessionId).toBeNull();
    expect(result.current.mergePromptContent).toBeNull();
    // 关闭后再次确认不会误派发旧 workflowRunId。
    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });
    expect(dispatchWorkflowHandoffMock).toHaveBeenCalledTimes(1);
  });

  it("CompletionFlowBlockedError 非合并原因（git_operation）不打开弹窗并走 showCommandErrorAlert", async () => {
    const session = makeAgentSession({
      sessionId: 310,
      projectId: 7,
      issueId: 84,
      issueNumber: 84,
      issueTitle: "Git Operation Blocked",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 84,
      issueNumber: 84,
      issueTitle: "Git Operation Blocked",
      issueStatus: "review",
    };
    const blockedError = new completionFlowMocks.CompletionFlowBlockedError({
      action: "blocked",
      message: "rebase in progress",
      sessionId: 310,
      workflowRunId: 94,
      mergeBlockReason: "git_operation",
    });
    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(blockedError);

    const { result, showCommandErrorAlert } = renderResolutionHook({
      projectId: 7,
      selectedSession: session,
      linkedIssue,
    });
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, session);
    });

    expect(result.current.isMergePromptOpen).toBe(false);
    expect(showCommandErrorAlert).toHaveBeenCalledWith(blockedError);
  });

  it("Directive 返回 handled: false 且 sessionId 为 null 时弹无会话告警、不注入且关闭弹窗", async () => {
    const nullIdSession = makeAgentSession({
      sessionId: null as unknown as number,
      projectId: 7,
      issueId: 85,
      issueNumber: 85,
      issueTitle: "No Session Fallback",
      issueStatus: "review",
      status: "running",
    });
    const linkedIssue: LinkedSessionIssue = {
      issueId: 85,
      issueNumber: 85,
      issueTitle: "No Session Fallback",
      issueStatus: "review",
    };

    completionFlowMocks.runCompletionFlow.mockRejectedValueOnce(
      new completionFlowMocks.WorktreeMergeConflictError({
        sessionId: null,
        workflowRunId: 89,
        message: "conflict",
      }),
    );
    dispatchWorkflowHandoffMock.mockResolvedValueOnce({ handled: false });

    const { result, showAlert } = renderResolutionHook({
      projectId: 7,
      selectedSession: nullIdSession,
      linkedIssue,
    });
    await act(async () => {
      await result.current.completeLinkedIssueClean(linkedIssue, nullIdSession);
    });
    expect(result.current.isMergePromptOpen).toBe(true);

    await act(async () => {
      await result.current.handleConfirmMergePrompt();
    });

    expect(injectPromptMock).not.toHaveBeenCalled();
    expect(showAlert).toHaveBeenCalledWith({
      message: "代码合并存在冲突，但未找到可接管的智能体会话。",
      type: "error",
    });
    expect(result.current.isMergePromptOpen).toBe(false);
  });
});
