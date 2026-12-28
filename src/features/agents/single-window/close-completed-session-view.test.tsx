import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  readAgentTimeline,
  type AgentSessionListItem,
} from "../agent-session-commands";
import { cleanupAndCloseCompletedSessionView } from "../close-completed-session-view";
import {
  clearAgentMessageStreamCacheForTest,
  getCachedSessionState,
  updateCachedSessionState,
} from "../message-stream/message-stream-cache";
import { createInitialState } from "../message-stream/message-stream-reducer";
import {
  createMessageStreamReturnStateWriter,
  readMessageStreamReturnState,
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
} from "../message-stream/message-stream-return-state";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import {
  clearArchiveReviewScrollState,
  createArchiveReviewScrollWriter,
  readArchiveReviewScrollOffset,
  writeArchiveReviewScrollOffset,
} from "../session-pane/archive-review-scroll-state";
import type { LinkedSessionIssue } from "../session-pane/agents-session-pane";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { runStandaloneCompletionFlow } from "../standalone-completion-client";
import { useSessionLifecycleActions } from "../use-session-lifecycle-actions";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

const completionFlowMocks = vi.hoisted(() => ({
  runCompletionFlow: vi.fn(),
}));

const workspaceCacheMocks = vi.hoisted(() => ({
  clearSessionWorkspaceCache: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    readAgentTimeline: vi.fn(),
    setAgentSessionAttention: vi.fn(),
    switchAgentSessionDisplayMode: vi.fn(),
    updateAgentSessionTitle: vi.fn(),
  };
});

vi.mock("../../issues/issue-commands", () => ({
  completeIssueFlow: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
  markIssueReview: vi.fn(),
}));

vi.mock("../../issues/issue-completion/completion-flow-client", async () => {
  const shared = await vi.importActual<
    typeof import("../../../shared/issues/completion-flow-shared")
  >("../../../shared/issues/completion-flow-shared");
  return {
    ...shared,
    runCompletionFlow: completionFlowMocks.runCompletionFlow,
  };
});

vi.mock("../standalone-completion-client", () => ({
  runStandaloneCompletionFlow: vi.fn(),
}));

vi.mock(
  "../session-workspace/use-session-workspace-cache",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../session-workspace/use-session-workspace-cache")
      >();
    return {
      ...actual,
      clearSessionWorkspaceCache: (sessionId: number) => {
        workspaceCacheMocks.clearSessionWorkspaceCache(sessionId);
        actual.clearSessionWorkspaceCache(sessionId);
      },
    };
  },
);

vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: vi.fn().mockResolvedValue({ receipts: [] }),
}));

vi.mock("../../../shared/issues/issue-query-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  ISSUE_DETAIL_CHANGED_EVENT: "issue-detail-changed",
  fetchIssueByIdCached: vi.fn().mockResolvedValue(null),
  invalidateIssueQueryCacheForProject: vi.fn(),
  invalidateIssueQueryCacheEntry: vi.fn(),
}));

vi.mock("../session-workspace/session-workspace-commands", () => ({
  getProjectWorktreeChanges: vi
    .fn()
    .mockResolvedValue({ signature: "empty", files: [] }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "empty",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi
    .fn()
    .mockResolvedValue({ signature: "empty", entries: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock("../../terminals/project-terminal-commands", () => ({
  createTemporaryProjectTerminal: vi.fn(),
  closeProjectTerminal: vi.fn(),
}));

vi.mock("../../../shared/toast", () => ({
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

const runCompletionFlowMock = completionFlowMocks.runCompletionFlow;
const runStandaloneFlowMock = vi.mocked(runStandaloneCompletionFlow);
const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function makeStreamState(tag: string): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    entries: [
      {
        id: `entry-${tag}`,
        kind: "assistant_message",
        logOffset: 100,
        item: { type: "assistant_message", text: tag },
      },
    ],
  };
}

function seedSessionCaches(projectId: number, sessionId: number, tag: string) {
  updateCachedSessionState(
    projectId,
    sessionId,
    makeStreamState(`${tag}-main`),
    false,
    "main",
  );
  updateCachedSessionState(
    projectId,
    sessionId,
    makeStreamState(`${tag}-sub`),
    false,
    "subagent",
    "sub-1",
  );
  writeMessageStreamReturnState(
    createMessageStreamReturnStateWriter(sessionId),
    {
      scrollOffset: 240,
      wasTurnRunning: true,
    },
  );
  writeArchiveReviewScrollOffset(
    createArchiveReviewScrollWriter(sessionId),
    180,
  );
}

function makeLinkedIssue(session: AgentSessionListItem): LinkedSessionIssue {
  return {
    issueId: session.issueId ?? 1,
    issueNumber: session.issueNumber ?? 1,
    issueTitle: session.issueTitle ?? "Issue",
    issueStatus: session.issueStatus ?? "review",
  };
}

describe("cleanupAndCloseCompletedSessionView", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    resetMessageStreamReturnStateCacheForTests();
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    workspaceCacheMocks.clearSessionWorkspaceCache.mockReset();
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
    resetMessageStreamReturnStateCacheForTests();
    clearArchiveReviewScrollState(101);
    clearArchiveReviewScrollState(202);
  });

  it("清理壳终端、工具 Tab、子代理、DOM 保活、全部消息流与滚动工作区缓存，且仅在仍选中时关闭视图", () => {
    seedSessionCaches(7, 101, "s101");
    seedSessionCaches(7, 202, "s202");

    const clearShellTerminalsForSession = vi.fn();
    const clearToolTabsForSession = vi.fn();
    const clearSubagentsForSession = vi.fn();
    const removeCachedSession = vi.fn();
    const onSelectSession = vi.fn();
    const currentSessionIdRef = { current: 101 as number | null };

    cleanupAndCloseCompletedSessionView({
      projectId: 7,
      completedSessionId: 101,
      currentSessionIdRef,
      clearShellTerminalsForSession,
      clearToolTabsForSession,
      clearSubagentsForSession,
      removeCachedSession,
      onSelectSession,
    });

    expect(clearShellTerminalsForSession).toHaveBeenCalledWith(101);
    expect(clearToolTabsForSession).toHaveBeenCalledWith(101);
    expect(clearSubagentsForSession).toHaveBeenCalledWith(101);
    expect(removeCachedSession).toHaveBeenCalledWith(101);
    expect(getCachedSessionState(7, 101, "main")).toBeUndefined();
    expect(getCachedSessionState(7, 101, "subagent", "sub-1")).toBeUndefined();
    expect(readMessageStreamReturnState(101)).toBeNull();
    expect(readArchiveReviewScrollOffset(101)).toBeNull();
    expect(workspaceCacheMocks.clearSessionWorkspaceCache).toHaveBeenCalledWith(
      101,
    );
    expect(onSelectSession).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith(null);

    // 不影响其他会话缓存
    expect(getCachedSessionState(7, 202, "main")).toBeDefined();
    expect(getCachedSessionState(7, 202, "subagent", "sub-1")).toBeDefined();
    expect(readMessageStreamReturnState(202)).not.toBeNull();
    expect(readArchiveReviewScrollOffset(202)).toBe(180);
  });

  it("currentSessionIdRef 已切换至其他会话时仍执行清理，但绝不调用 onSelectSession(null)", () => {
    seedSessionCaches(7, 101, "s101");
    seedSessionCaches(7, 202, "s202");

    const onSelectSession = vi.fn();
    const clearShellTerminalsForSession = vi.fn();

    cleanupAndCloseCompletedSessionView({
      projectId: 7,
      completedSessionId: 101,
      currentSessionIdRef: { current: 202 },
      clearShellTerminalsForSession,
      clearToolTabsForSession: vi.fn(),
      clearSubagentsForSession: vi.fn(),
      removeCachedSession: vi.fn(),
      onSelectSession,
    });

    expect(clearShellTerminalsForSession).toHaveBeenCalledWith(101);
    expect(getCachedSessionState(7, 101, "main")).toBeUndefined();
    expect(getCachedSessionState(7, 101, "subagent", "sub-1")).toBeUndefined();
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(getCachedSessionState(7, 202, "main")).toBeDefined();
  });

  it("省略 onSelectSession 时不报错", () => {
    expect(() =>
      cleanupAndCloseCompletedSessionView({
        projectId: 7,
        completedSessionId: 101,
        currentSessionIdRef: { current: 101 },
        clearShellTerminalsForSession: vi.fn(),
        clearToolTabsForSession: vi.fn(),
        clearSubagentsForSession: vi.fn(),
        removeCachedSession: vi.fn(),
      }),
    ).not.toThrow();
  });
});

describe("useSessionLifecycleActions 完成后关闭视图接线", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    resetMessageStreamReturnStateCacheForTests();
    clearSessionWorkspaceCacheForTest();
    runCompletionFlowMock.mockReset();
    runStandaloneFlowMock.mockReset();
    workspaceCacheMocks.clearSessionWorkspaceCache.mockReset();
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
    resetMessageStreamReturnStateCacheForTests();
    clearArchiveReviewScrollState(101);
    clearArchiveReviewScrollState(202);
  });

  it("关联 Issue 完成后按 resolveProjectIdForSession 跨项目清缓存并在 setAllSessions 前关闭当前视图", async () => {
    const callOrder: string[] = [];
    const session = makeAgentSession({
      sessionId: 101,
      projectId: 42,
      issueId: 9,
      issueNumber: 9,
      issueTitle: "跨项目 Issue",
      issueStatus: "review",
      status: "stopped",
      displayMode: "json",
    });
    seedSessionCaches(42, 101, "cross");
    seedSessionCaches(1, 101, "other-proj");

    const clearShellTerminalsForSession = vi.fn();
    const clearToolTabsForSession = vi.fn();
    const clearSubagentsForSession = vi.fn();
    const removeCachedSession = vi.fn();
    const onSelectSessionAfterCompletion = vi.fn(() => {
      callOrder.push("close-view");
    });
    const setAllSessions = vi.fn(() => {
      callOrder.push("setAllSessions");
    });

    runCompletionFlowMock.mockResolvedValueOnce({
      action: "completed",
      message: "done",
      issue: { id: 9, status: "completed", updatedAt: 5_000 },
    });

    const { result } = renderHook(
      () => {
        const { locale, messages, t } = useI18n();
        return useSessionLifecycleActions({
          projectId: 1,
          locale,
          messages,
          t,
          allSessions: [session],
          setAllSessions,
          refreshSessions: vi.fn().mockResolvedValue([]),
          selectedSession: session,
          linkedIssue: makeLinkedIssue(session),
          currentSessionId: 101,
          confirm: vi.fn().mockResolvedValue(true),
          showAlert: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          setIsTransitionMenuOpen: vi.fn(),
          isDeletingStandaloneSession: false,
          reviewedIssueIdsRef: { current: new Set<number>() },
          completedIssueIdsRef: { current: new Set<number>() },
          closedSessionIdsRef: { current: new Set<number>() },
          clearShellTerminalsForSession,
          clearToolTabsForSession,
          clearSubagentsForSession,
          removeCachedSession,
          resolveProjectIdForSession: (id) => (id === 101 ? 42 : undefined),
          onSelectSessionAfterCompletion,
        });
      },
      { wrapper },
    );

    await act(async () => {
      await result.current.handleTransitionAction("done");
    });

    expect(clearShellTerminalsForSession).toHaveBeenCalledWith(101);
    expect(clearToolTabsForSession).toHaveBeenCalledWith(101);
    expect(clearSubagentsForSession).toHaveBeenCalledWith(101);
    expect(removeCachedSession).toHaveBeenCalledWith(101);
    expect(getCachedSessionState(42, 101, "main")).toBeUndefined();
    expect(getCachedSessionState(42, 101, "subagent", "sub-1")).toBeUndefined();
    expect(getCachedSessionState(1, 101, "main")).toBeDefined();
    expect(readMessageStreamReturnState(101)).toBeNull();
    expect(readArchiveReviewScrollOffset(101)).toBeNull();
    expect(workspaceCacheMocks.clearSessionWorkspaceCache).toHaveBeenCalledWith(
      101,
    );
    expect(onSelectSessionAfterCompletion).toHaveBeenCalledWith(null);
    expect(callOrder.indexOf("close-view")).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf("close-view")).toBeLessThan(
      callOrder.indexOf("setAllSessions"),
    );
  });

  it("独立 Session 完成后清跨项目缓存并在 setAllSessions 前关闭当前视图", async () => {
    const callOrder: string[] = [];
    const standalone = makeAgentSession({
      sessionId: 202,
      projectId: 9,
      issueId: null,
      status: "running",
      isTurnRunning: false,
      displayMode: "json",
    });
    seedSessionCaches(9, 202, "standalone");

    const clearShellTerminalsForSession = vi.fn();
    const clearToolTabsForSession = vi.fn();
    const clearSubagentsForSession = vi.fn();
    const removeCachedSession = vi.fn();
    const onSelectSessionAfterCompletion = vi.fn(() => {
      callOrder.push("close-view");
    });
    const setAllSessions = vi.fn(() => {
      callOrder.push("setAllSessions");
    });

    runStandaloneFlowMock.mockResolvedValueOnce({
      action: "completed",
      sessionId: 202,
      message: "ok",
      mergeBlockReason: null,
      targetBranch: null,
      workspaceBranch: null,
      workspacePath: null,
      actualPath: null,
      drifted: false,
      headBefore: null,
      archiveLogPath: "/tmp/archive-202.jsonl",
      worktreeCleaned: false,
      ignoreDirty: false,
    });

    const { result } = renderHook(
      () => {
        const { locale, messages, t } = useI18n();
        return useSessionLifecycleActions({
          projectId: 0,
          locale,
          messages,
          t,
          allSessions: [standalone],
          setAllSessions,
          refreshSessions: vi.fn().mockResolvedValue([]),
          selectedSession: standalone,
          linkedIssue: null,
          currentSessionId: 202,
          confirm: vi.fn().mockResolvedValue(true),
          showAlert: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          setIsTransitionMenuOpen: vi.fn(),
          isDeletingStandaloneSession: false,
          reviewedIssueIdsRef: { current: new Set<number>() },
          completedIssueIdsRef: { current: new Set<number>() },
          closedSessionIdsRef: { current: new Set<number>() },
          clearShellTerminalsForSession,
          clearToolTabsForSession,
          clearSubagentsForSession,
          removeCachedSession,
          resolveProjectIdForSession: (id) => (id === 202 ? 9 : undefined),
          onSelectSessionAfterCompletion,
        });
      },
      { wrapper },
    );

    await act(async () => {
      result.current.handleCompleteStandaloneSession();
    });

    expect(onSelectSessionAfterCompletion).toHaveBeenCalledWith(null);
    expect(clearShellTerminalsForSession).toHaveBeenCalledWith(202);
    expect(clearToolTabsForSession).toHaveBeenCalledWith(202);
    expect(clearSubagentsForSession).toHaveBeenCalledWith(202);
    expect(removeCachedSession).toHaveBeenCalledWith(202);
    expect(getCachedSessionState(9, 202, "main")).toBeUndefined();
    expect(getCachedSessionState(9, 202, "subagent", "sub-1")).toBeUndefined();
    expect(callOrder.indexOf("close-view")).toBeLessThan(
      callOrder.indexOf("setAllSessions"),
    );
  });

  it("等待完成期间用户切换到其他会话时不误关新会话", async () => {
    const first = makeAgentSession({
      sessionId: 101,
      projectId: 7,
      issueId: 9,
      issueNumber: 9,
      issueTitle: "Issue 9",
      issueStatus: "review",
      status: "stopped",
      displayMode: "json",
    });
    const second = makeAgentSession({
      sessionId: 202,
      projectId: 7,
      issueId: null,
      status: "running",
      displayMode: "json",
    });
    seedSessionCaches(7, 101, "first");
    seedSessionCaches(7, 202, "second");

    let resolveCompletion!: (value: {
      action: "completed";
      message: string;
      issue: { id: number; status: "completed"; updatedAt: number };
    }) => void;
    runCompletionFlowMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCompletion = resolve;
      }),
    );

    const onSelectSessionAfterCompletion = vi.fn();
    const { result, rerender } = renderHook(
      ({ currentSessionId }: { currentSessionId: number }) => {
        const { locale, messages, t } = useI18n();
        const active = currentSessionId === 101 ? first : second;
        return useSessionLifecycleActions({
          projectId: 7,
          locale,
          messages,
          t,
          allSessions: [first, second],
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn().mockResolvedValue([first, second]),
          selectedSession: active,
          linkedIssue: active.issueId ? makeLinkedIssue(active) : null,
          currentSessionId,
          confirm: vi.fn().mockResolvedValue(true),
          showAlert: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          setIsTransitionMenuOpen: vi.fn(),
          isDeletingStandaloneSession: false,
          reviewedIssueIdsRef: { current: new Set<number>() },
          completedIssueIdsRef: { current: new Set<number>() },
          closedSessionIdsRef: { current: new Set<number>() },
          clearShellTerminalsForSession: vi.fn(),
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
          removeCachedSession: vi.fn(),
          onSelectSessionAfterCompletion,
        });
      },
      { wrapper, initialProps: { currentSessionId: 101 } },
    );

    let pendingDone!: Promise<void>;
    act(() => {
      pendingDone = result.current.handleTransitionAction("done");
    });

    // 等待完成期间用户切走至 202
    rerender({ currentSessionId: 202 });

    await act(async () => {
      resolveCompletion({
        action: "completed",
        message: "done",
        issue: { id: 9, status: "completed", updatedAt: 6_000 },
      });
      await pendingDone;
    });

    expect(getCachedSessionState(7, 101, "main")).toBeUndefined();
    expect(getCachedSessionState(7, 202, "main")).toBeDefined();
    expect(onSelectSessionAfterCompletion).not.toHaveBeenCalled();
  });
});

describe("SingleWindowSessionsPane 完成关闭视图与重新点击归档加载", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    resetMessageStreamReturnStateCacheForTests();
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    runCompletionFlowMock.mockReset();
    runStandaloneFlowMock.mockReset();
    readAgentTimelineMock.mockReset();
    readAgentTimelineMock.mockResolvedValue({
      items: [
        {
          item: { type: "assistant_message", text: "done-history" },
          logOffset: 10,
          turnId: "t1",
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 10,
      hasEarlier: false,
      hasLater: false,
      logSizeBytes: 100,
      reasoningOmitted: false,
    });
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
    resetMessageStreamReturnStateCacheForTests();
    clearArchiveReviewScrollState(101);
  });

  it("关联 Issue 完成后立即关闭主区回空态且不触发多余只读 readAgentTimeline，再次点击卡片正常按归档加载", async () => {
    const user = userEvent.setup();
    const initialSession = makeAgentSession({
      sessionId: 101,
      projectId: 7,
      issueId: 9,
      issueNumber: 9,
      issueTitle: "待完成 Issue",
      issueStatus: "review",
      status: "stopped",
      displayMode: "json",
      logPath: "/tmp/runtime-101.jsonl",
    });

    runCompletionFlowMock.mockResolvedValueOnce({
      action: "completed",
      message: "done",
      issue: { id: 9, status: "completed", updatedAt: 9_000 },
    });

    function Harness() {
      const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>([
        initialSession,
      ]);
      const [selectedId, setSelectedId] = useState<number | null>(101);
      const selectedSession =
        selectedId === null
          ? null
          : (allSessions.find((item) => item.sessionId === selectedId) ?? null);
      return (
        <div>
          <button type="button" onClick={() => setSelectedId(101)}>
            reopen-session-101
          </button>
          <SingleWindowSessionsPane
            allSessions={allSessions}
            setAllSessions={setAllSessions}
            selectedSession={selectedSession}
            refreshSessions={vi
              .fn()
              .mockImplementation(async () => allSessions)}
            onSelectSession={setSelectedId}
          />
        </div>
      );
    }

    render(
      <I18nProvider fixedLocale="zh">
        <Harness />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
    });
    const callsBeforeComplete = readAgentTimelineMock.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "标记完成" }));

    await waitFor(() => {
      expect(
        screen.getByText("选择左侧会话，或新建一条会话开始工作。"),
      ).toBeInTheDocument();
    });

    // 完成瞬间零多余只读 readAgentTimeline 请求
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(callsBeforeComplete);

    // 主动再次点击已完成 session card，正常按归档过滤规则重新加载
    await user.click(
      screen.getByRole("button", { name: "reopen-session-101" }),
    );

    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledTimes(
        callsBeforeComplete + 1,
      );
    });
    expect(readAgentTimelineMock.mock.lastCall?.[0]).toMatchObject({
      projectId: 7,
      sessionId: 101,
      viewScope: "main",
    });
  });
});
