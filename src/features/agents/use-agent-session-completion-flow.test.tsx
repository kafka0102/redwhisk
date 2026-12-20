import { act, renderHook } from "@testing-library/react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  listAgentSessions,
  setAgentSessionAttention,
  type AgentSessionListItem,
} from "./agent-session-commands";
import type { LinkedSessionIssue } from "./session-pane/agents-session-pane";
import { useAgentSessionCompletionFlow } from "./use-agent-session-completion-flow";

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

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const setAgentSessionAttentionMock = vi.mocked(setAgentSessionAttention);
const markIssueReviewMock = issueCommandMocks.markIssueReview;

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

interface FlowHookProps {
  projectId: number;
  allSessions: AgentSessionListItem[];
  selectedSession: AgentSessionListItem | null;
  linkedIssue: LinkedSessionIssue | null;
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  useRefreshSessionsOnAttention?: boolean;
  onSessionCompleted?: (sessionId: number) => void;
  onReturnToBacklog?: () => Promise<void>;
  isReturningToBacklog?: boolean;
}

function renderCompletionFlow(initialProps: FlowHookProps) {
  const reviewedIssueIdsRef = { current: new Set<number>() };
  const completedIssueIdsRef = { current: new Set<number>() };
  const closedSessionIdsRef = { current: new Set<number>() };

  return renderHook(
    (props: FlowHookProps) => {
      const { locale, messages, t } = useI18n();
      return useAgentSessionCompletionFlow({
        projectId: props.projectId,
        locale,
        messages,
        t,
        allSessions: props.allSessions,
        setAllSessions: props.setAllSessions,
        refreshSessions: props.refreshSessions,
        selectedSession: props.selectedSession,
        linkedIssue: props.linkedIssue,
        confirm: vi.fn().mockResolvedValue(true),
        showAlert: vi.fn(),
        showCommandErrorAlert: vi.fn(),
        setIsTransitionMenuOpen: vi.fn(),
        isDeletingSession: false,
        reviewedIssueIdsRef,
        completedIssueIdsRef,
        closedSessionIdsRef,
        resolveProjectIdForSession: props.resolveProjectIdForSession,
        ...(props.useRefreshSessionsOnAttention !== undefined
          ? {
              useRefreshSessionsOnAttention:
                props.useRefreshSessionsOnAttention,
            }
          : {}),
        ...(props.onSessionCompleted !== undefined
          ? { onSessionCompleted: props.onSessionCompleted }
          : {}),
        ...(props.onReturnToBacklog !== undefined
          ? { onReturnToBacklog: props.onReturnToBacklog }
          : {}),
        ...(props.isReturningToBacklog !== undefined
          ? { isReturningToBacklog: props.isReturningToBacklog }
          : {}),
      });
    },
    { wrapper, initialProps },
  );
}

describe("useAgentSessionCompletionFlow 跨项目路由与 attention 刷新默认行为", () => {
  beforeEach(() => {
    listAgentSessionsMock.mockReset();
    setAgentSessionAttentionMock.mockReset();
    markIssueReviewMock.mockReset();
    issueCommandMocks.completeIssueFlow.mockReset();
    issueCommandMocks.detectAgentCommitCompletion.mockReset();

    setAgentSessionAttentionMock.mockResolvedValue({
      sessionId: 202,
      attention: "none",
    });
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    markIssueReviewMock.mockResolvedValue({
      id: 55,
      status: "review",
      updatedAt: 2_000,
    });
  });

  it("省略 useRefreshSessionsOnAttention（默认 false）时，acknowledgeSessionAttention 按解析 projectId 提交 attention，走 listAgentSessions 且不调用 refreshSessions", async () => {
    const targetSession = makeAgentSession({
      sessionId: 202,
      projectId: 88,
      status: "running",
      attention: "requested",
    });
    const refreshedFromList = makeAgentSession({
      sessionId: 202,
      projectId: 88,
      status: "running",
      attention: "none",
    });
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [refreshedFromList],
    });
    const setAllSessions = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue([refreshedFromList]);

    const { result } = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: null,
      setAllSessions,
      refreshSessions,
      resolveProjectIdForSession: (sessionId) =>
        sessionId === 202 ? 88 : undefined,
    });

    await act(async () => {
      await result.current.acknowledgeSessionAttention(202);
    });

    expect(setAgentSessionAttentionMock).toHaveBeenCalledWith({
      projectId: 88,
      sessionId: 202,
      attention: "none",
    });
    expect(listAgentSessionsMock).toHaveBeenCalledWith(1);
    expect(refreshSessions).not.toHaveBeenCalled();
    expect(setAllSessions).toHaveBeenCalledWith([refreshedFromList]);
  });

  it("acknowledgeSessionAttention 在更新在途期间保持回调稳定并忽略重复调用", async () => {
    const targetSession = makeAgentSession({
      sessionId: 202,
      projectId: 88,
      status: "running",
      attention: "requested",
    });
    let resolveAttention!: () => void;
    setAgentSessionAttentionMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAttention = () =>
            resolve({ sessionId: 202, attention: "none" });
        }),
    );

    const { result } = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: null,
      setAllSessions: vi.fn(),
      refreshSessions: vi.fn().mockResolvedValue([]),
      useRefreshSessionsOnAttention: true,
    });
    const firstCallbackRef = result.current.acknowledgeSessionAttention;

    await act(async () => {
      await result.current.acknowledgeSessionAttention(999);
    });
    expect(setAgentSessionAttentionMock).not.toHaveBeenCalled();

    let firstPromise!: Promise<void>;
    await act(async () => {
      firstPromise = result.current.acknowledgeSessionAttention(202);
    });
    expect(result.current.acknowledgeSessionAttention).toBe(firstCallbackRef);

    await act(async () => {
      await result.current.acknowledgeSessionAttention(202);
    });
    expect(setAgentSessionAttentionMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveAttention();
      await firstPromise;
    });
  });

  it("传入 useRefreshSessionsOnAttention=true 时，acknowledgeSessionAttention 调用 refreshSessions 且不直接调用 listAgentSessions", async () => {
    const targetSession = makeAgentSession({
      sessionId: 202,
      projectId: 88,
      status: "running",
      attention: "requested",
    });
    const setAllSessions = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue([]);

    const { result } = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: null,
      setAllSessions,
      refreshSessions,
      resolveProjectIdForSession: (sessionId) =>
        sessionId === 202 ? 88 : undefined,
      useRefreshSessionsOnAttention: true,
    });

    await act(async () => {
      await result.current.acknowledgeSessionAttention(202);
    });

    expect(setAgentSessionAttentionMock).toHaveBeenCalledWith({
      projectId: 88,
      sessionId: 202,
      attention: "none",
    });
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(listAgentSessionsMock).not.toHaveBeenCalled();
  });

  it("省略 resolveProjectIdForSession 时，acknowledgeSessionAttention 与 markLinkedIssueReview 回退顶层 projectId", async () => {
    const targetSession = makeAgentSession({
      sessionId: 202,
      projectId: 1,
      issueId: 55,
      issueNumber: 55,
      issueTitle: "Fallback Issue",
      issueStatus: "running",
      status: "running",
      attention: "requested",
    });
    const refreshSessions = vi.fn().mockResolvedValue([targetSession]);

    const { result } = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: {
        issueId: 55,
        issueNumber: 55,
        issueTitle: "Fallback Issue",
        issueStatus: "running",
      },
      setAllSessions: vi.fn(),
      refreshSessions,
    });

    await act(async () => {
      await result.current.acknowledgeSessionAttention(202);
    });
    expect(setAgentSessionAttentionMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 202,
      attention: "none",
    });

    await act(async () => {
      await result.current.handleMarkReview();
    });
    expect(markIssueReviewMock).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 55,
    });
  });

  it("markLinkedIssueReview 在 resolveProjectIdForSession 返回跨项目 ID 时使用解析出的 projectId", async () => {
    const targetSession = makeAgentSession({
      sessionId: 202,
      projectId: 88,
      issueId: 55,
      issueNumber: 55,
      issueTitle: "Cross-project Issue",
      issueStatus: "running",
      status: "running",
    });
    const refreshSessions = vi.fn().mockResolvedValue([targetSession]);

    const { result } = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: {
        issueId: 55,
        issueNumber: 55,
        issueTitle: "Cross-project Issue",
        issueStatus: "running",
      },
      setAllSessions: vi.fn(),
      refreshSessions,
      resolveProjectIdForSession: (sessionId) =>
        sessionId === 202 ? 88 : undefined,
    });

    await act(async () => {
      await result.current.handleMarkReview();
    });

    expect(markIssueReviewMock).toHaveBeenCalledWith({
      projectId: 88,
      issueId: 55,
    });
    expect(refreshSessions).toHaveBeenCalledTimes(1);
  });

  it("handleMarkDone 将 resolveProjectIdForSession 透传给完成流并使用解析出的跨项目 projectId", async () => {
    const targetSession = makeAgentSession({
      sessionId: 202,
      projectId: 88,
      issueId: 55,
      issueNumber: 55,
      issueTitle: "Cross-project Done",
      issueStatus: "review",
      status: "running",
    });
    issueCommandMocks.completeIssueFlow.mockResolvedValueOnce({
      action: "completed",
      message: "done",
      issue: {
        id: 55,
        status: "completed",
        updatedAt: 3_000,
      },
    });
    const refreshSessions = vi.fn().mockResolvedValue([]);

    const { result } = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: {
        issueId: 55,
        issueNumber: 55,
        issueTitle: "Cross-project Done",
        issueStatus: "review",
      },
      setAllSessions: vi.fn(),
      refreshSessions,
      resolveProjectIdForSession: (sessionId) =>
        sessionId === 202 ? 88 : undefined,
    });

    await act(async () => {
      await result.current.handleMarkDone();
    });

    expect(issueCommandMocks.completeIssueFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 88,
        issueId: 55,
      }),
    );
  });

  it("handleMarkDone 完成后触发 onSessionCompleted(sessionId)，省略时不报错", async () => {
    const targetSession = makeAgentSession({
      sessionId: 303,
      projectId: 1,
      issueId: 66,
      issueNumber: 66,
      issueTitle: "Done callback",
      issueStatus: "review",
      status: "running",
    });
    issueCommandMocks.completeIssueFlow.mockResolvedValue({
      action: "completed",
      message: "done",
      issue: {
        id: 66,
        status: "completed",
        updatedAt: 4_000,
      },
    });
    const refreshSessions = vi.fn().mockResolvedValue([]);
    const onSessionCompleted = vi.fn();

    const withCallback = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: {
        issueId: 66,
        issueNumber: 66,
        issueTitle: "Done callback",
        issueStatus: "review",
      },
      setAllSessions: vi.fn(),
      refreshSessions,
      onSessionCompleted,
    });

    await act(async () => {
      await withCallback.result.current.handleMarkDone();
    });
    expect(onSessionCompleted).toHaveBeenCalledTimes(1);
    expect(onSessionCompleted).toHaveBeenCalledWith(303);

    const withoutCallback = renderCompletionFlow({
      projectId: 1,
      allSessions: [targetSession],
      selectedSession: targetSession,
      linkedIssue: {
        issueId: 66,
        issueNumber: 66,
        issueTitle: "Done callback",
        issueStatus: "review",
      },
      setAllSessions: vi.fn(),
      refreshSessions,
    });

    await act(async () => {
      await withoutCallback.result.current.handleMarkDone();
    });
  });

  it("canRenderTransitionMenu 仅在 running 与 review 阶段为 true，completed 与 null 时为 false", () => {
    const baseSession = makeAgentSession({
      sessionId: 401,
      issueId: 77,
      issueNumber: 77,
      issueTitle: "Phase test",
      status: "running",
    });

    const cases = [
      { issueStatus: "running" as const, expected: true },
      { issueStatus: "review" as const, expected: true },
      { issueStatus: "completed" as const, expected: false },
      { issueStatus: null, expected: false },
    ];

    for (const item of cases) {
      const target = {
        ...baseSession,
        issueId: item.issueStatus ? 77 : null,
        issueStatus: item.issueStatus,
      };
      const { result } = renderCompletionFlow({
        projectId: 1,
        allSessions: [target],
        selectedSession: target,
        linkedIssue: item.issueStatus
          ? {
              issueId: 77,
              issueNumber: 77,
              issueTitle: "Phase test",
              issueStatus: item.issueStatus,
            }
          : null,
        setAllSessions: vi.fn(),
        refreshSessions: vi.fn().mockResolvedValue([target]),
      });
      expect(result.current.canRenderTransitionMenu).toBe(item.expected);
    }
  });

  it("transitionMenuOptions 在 running/review 含待办，主按钮标签不变，且支持 backlog 动作与 isReturningToBacklog 默认值/true 分支", async () => {
    const makeProps = (
      issueStatus: "running" | "review" | "completed" | null,
      overrides: Partial<FlowHookProps> = {},
    ): FlowHookProps => {
      const target = makeAgentSession({
        sessionId: 402,
        issueId: issueStatus ? 78 : null,
        issueNumber: issueStatus ? 78 : null,
        issueTitle: issueStatus ? "Backlog menu test" : null,
        issueStatus,
        status: "running",
      });
      return {
        projectId: 1,
        allSessions: [target],
        selectedSession: target,
        linkedIssue: issueStatus
          ? {
              issueId: 78,
              issueNumber: 78,
              issueTitle: "Backlog menu test",
              issueStatus,
            }
          : null,
        setAllSessions: vi.fn(),
        refreshSessions: vi.fn().mockResolvedValue([target]),
        ...overrides,
      };
    };

    const runningView = renderCompletionFlow(makeProps("running"));
    expect(runningView.result.current.transitionButtonLabel).toBe("待验收");
    expect(runningView.result.current.transitionMenuOptions).toEqual([
      { action: "backlog", label: "待办" },
      { action: "review", label: "待验收" },
      { action: "done", label: "已完成" },
    ]);
    expect(runningView.result.current.isTransitionPending).toBe(false);
    // 省略 onReturnToBacklog 时调用 backlog 不报错
    await act(async () => {
      await runningView.result.current.handleTransitionAction("backlog");
    });

    const onReturnToBacklog = vi.fn().mockResolvedValue(undefined);
    const reviewView = renderCompletionFlow(
      makeProps("review", {
        onReturnToBacklog,
        isReturningToBacklog: true,
      }),
    );
    expect(reviewView.result.current.transitionButtonLabel).toBe("完成");
    expect(reviewView.result.current.transitionMenuOptions).toEqual([
      { action: "backlog", label: "待办" },
    ]);
    expect(reviewView.result.current.isTransitionPending).toBe(true);
    await act(async () => {
      await reviewView.result.current.handleTransitionAction("backlog");
    });
    expect(onReturnToBacklog).toHaveBeenCalledTimes(1);

    const completedView = renderCompletionFlow(makeProps("completed"));
    expect(completedView.result.current.transitionButtonLabel).toBeNull();
    expect(completedView.result.current.transitionMenuOptions).toEqual([]);

    const standaloneView = renderCompletionFlow(makeProps(null));
    expect(standaloneView.result.current.transitionButtonLabel).toBeNull();
    expect(standaloneView.result.current.transitionMenuOptions).toEqual([]);
  });
});
