import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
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

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

interface ResolutionHookProps {
  projectId: number;
  selectedSession: AgentSessionListItem | null;
  linkedIssue: LinkedSessionIssue | null;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
}

function renderResolutionHook(initialProps: ResolutionHookProps) {
  const reviewedIssueIdsRef = { current: new Set<number>() };
  const completedIssueIdsRef = { current: new Set<number>() };
  const closedSessionIdsRef = { current: new Set<number>() };
  const refreshSessions = vi.fn().mockResolvedValue([]);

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
        showAlert: vi.fn(),
        showCommandErrorAlert: vi.fn(),
        setIsTransitionMenuOpen: vi.fn(),
        reviewedIssueIdsRef,
        completedIssueIdsRef,
        closedSessionIdsRef,
        resolveProjectIdForSession: props.resolveProjectIdForSession,
      });
    },
    { wrapper, initialProps },
  );

  return { ...rendered, refreshSessions };
}

describe("useAgentSessionCompletionResolution 跨项目路由与 mergePromptProjectId 捕获", () => {
  beforeEach(() => {
    completionFlowMocks.runCompletionFlow.mockReset();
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
});
