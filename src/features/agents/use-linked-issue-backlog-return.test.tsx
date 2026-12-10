import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import {
  deleteIssueWorktree,
  getIssueWorktreeStatus,
  returnIssueToBacklog,
} from "../../shared/issues/issue-backlog-commands";
import * as terminalViewState from "../../shared/terminal/terminal-view-state";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import * as agentComposer from "./composer/use-agent-composer";
import * as streamReturnState from "./message-stream/message-stream-return-state";
import * as archiveReviewScrollState from "./session-pane/archive-review-scroll-state";
import * as workspaceCache from "./session-workspace/use-session-workspace-cache";
import { useLinkedIssueBacklogReturn } from "./use-linked-issue-backlog-return";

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

const getWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const returnIssueToBacklogMock = vi.mocked(returnIssueToBacklog);
const deleteIssueWorktreeMock = vi.mocked(deleteIssueWorktree);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

interface BacklogReturnHarnessOptions {
  projectId?: number;
  initialSessions: AgentSessionListItem[];
  selectedSession: AgentSessionListItem | null;
  currentSessionId: number | null;
  confirm?: ReturnType<typeof vi.fn>;
  refreshSessions?: ReturnType<typeof vi.fn>;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  onSelectSession?: (sessionId: number | null) => void;
  onLinkedIssueReturnedToBacklog?: (
    projectId: number,
    issueId: number,
    errorMessage?: string | null,
  ) => void;
  omitOnSelectSession?: boolean;
  omitOnReturnedCallback?: boolean;
}

function renderBacklogReturnHook(options: BacklogReturnHarnessOptions) {
  const confirm = options.confirm ?? vi.fn().mockResolvedValue(true);
  const refreshSessions =
    options.refreshSessions ?? vi.fn().mockResolvedValue([]);
  const showCommandErrorAlert = vi.fn();
  const setIsTransitionMenuOpen = vi.fn();
  const clearShellTerminalsForSession = vi.fn();
  const clearToolTabsForSession = vi.fn();
  const clearSubagentsForSession = vi.fn();
  const removeCachedSession = vi.fn();
  const onSelectSession = options.omitOnSelectSession
    ? undefined
    : (options.onSelectSession ?? vi.fn());
  const onLinkedIssueReturnedToBacklog = options.omitOnReturnedCallback
    ? undefined
    : options.onLinkedIssueReturnedToBacklog;
  const reviewedIssueIdsRef = { current: new Set<number>([55]) };
  const completedIssueIdsRef = { current: new Set<number>([55]) };
  const closedSessionIdsRef = { current: new Set<number>([701]) };

  const rendered = renderHook(
    (props: {
      selectedSession: AgentSessionListItem | null;
      currentSessionId: number | null;
    }) => {
      const { messages, t } = useI18n();
      const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>(
        options.initialSessions,
      );
      const hook = useLinkedIssueBacklogReturn({
        projectId: options.projectId ?? 1,
        messages,
        t,
        allSessions,
        setAllSessions,
        refreshSessions: refreshSessions as unknown as () => Promise<
          AgentSessionListItem[]
        >,
        selectedSession: props.selectedSession,
        currentSessionId: props.currentSessionId,
        confirm: confirm as unknown as (opts: {
          message: string;
        }) => Promise<boolean>,
        showCommandErrorAlert,
        setIsTransitionMenuOpen,
        reviewedIssueIdsRef,
        completedIssueIdsRef,
        closedSessionIdsRef,
        clearShellTerminalsForSession,
        clearToolTabsForSession,
        clearSubagentsForSession,
        removeCachedSession,
        ...(options.resolveProjectIdForSession
          ? { resolveProjectIdForSession: options.resolveProjectIdForSession }
          : {}),
        ...(onSelectSession ? { onSelectSession } : {}),
        ...(onLinkedIssueReturnedToBacklog
          ? { onLinkedIssueReturnedToBacklog }
          : {}),
      });
      return { ...hook, allSessions };
    },
    {
      wrapper,
      initialProps: {
        selectedSession: options.selectedSession,
        currentSessionId: options.currentSessionId,
      },
    },
  );

  return {
    ...rendered,
    confirm,
    refreshSessions,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
    clearShellTerminalsForSession,
    clearToolTabsForSession,
    clearSubagentsForSession,
    removeCachedSession,
    onSelectSession,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
  };
}

describe("useLinkedIssueBacklogReturn", () => {
  beforeEach(() => {
    getWorktreeStatusMock.mockReset();
    returnIssueToBacklogMock.mockReset();
    deleteIssueWorktreeMock.mockReset();

    getWorktreeStatusMock.mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    returnIssueToBacklogMock.mockResolvedValue({
      id: 55,
      status: "backlog",
      updatedAt: 2_000,
    });
    deleteIssueWorktreeMock.mockResolvedValue({
      issueId: 55,
      deleted: true,
      workspacePath: "/tmp/wt",
    });
  });

  it("无选中会话或独立会话早退不弹确认；并发二次调用被 isReturningRef 防重入拦截", async () => {
    const standalone = makeAgentSession({
      sessionId: 703,
      issueId: null,
      issueTitle: null,
      issueStatus: null,
    });
    const linked = makeAgentSession({
      sessionId: 701,
      projectId: 3,
      issueId: 55,
      issueStatus: "running",
      status: "running",
    });

    let resolveFirstConfirm: ((ok: boolean) => void) | null = null;
    const confirm = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFirstConfirm = resolve;
        }),
    );

    const { result, rerender, setIsTransitionMenuOpen } =
      renderBacklogReturnHook({
        initialSessions: [linked, standalone],
        selectedSession: null,
        currentSessionId: null,
        confirm,
      });

    // 1. selectedSession === null 早退
    await act(async () => {
      await result.current.handleReturnToBacklog();
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(setIsTransitionMenuOpen).not.toHaveBeenCalled();

    // 2. selectedSession.issueId == null 早退
    rerender({ selectedSession: standalone, currentSessionId: 703 });
    await act(async () => {
      await result.current.handleReturnToBacklog();
    });
    expect(confirm).not.toHaveBeenCalled();

    // 3. 并发二次调用早退
    rerender({ selectedSession: linked, currentSessionId: 701 });
    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.handleReturnToBacklog();
    });
    expect(confirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.handleReturnToBacklog();
    });
    expect(confirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstConfirm?.(false);
      await firstPromise;
    });
    expect(returnIssueToBacklogMock).not.toHaveBeenCalled();
  });

  it("running 与 stopped 提示对应确认文案，残留可删 worktree 支持删除与跨项目路由并清理全量状态", async () => {
    const clearComposerSpy = vi.spyOn(agentComposer, "clearComposerDraft");
    const clearWorkspaceSpy = vi.spyOn(
      workspaceCache,
      "clearSessionWorkspaceCache",
    );
    const clearReturnSpy = vi.spyOn(
      streamReturnState,
      "clearMessageStreamReturnState",
    );
    const clearArchiveSpy = vi.spyOn(
      archiveReviewScrollState,
      "clearArchiveReviewScrollState",
    );
    const clearTerminalSpy = vi.spyOn(
      terminalViewState,
      "clearTerminalViewState",
    );

    const staleSelected = makeAgentSession({
      sessionId: 701,
      projectId: 3,
      issueId: 55,
      issueStatus: "running",
      status: "stopped",
    });
    // allSessions 中存在最新 running 状态，覆盖 allSessions.find 命中与 running 确认文案
    const liveInList = makeAgentSession({
      sessionId: 701,
      projectId: 3,
      issueId: 55,
      issueStatus: "running",
      status: "running",
    });
    const sameIssueOther = makeAgentSession({
      sessionId: 704,
      projectId: 3,
      issueId: 55,
      issueStatus: "running",
      status: "closed",
    });
    const remaining = makeAgentSession({
      sessionId: 702,
      projectId: 3,
      issueId: 56,
    });

    getWorktreeStatusMock.mockResolvedValueOnce({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt",
      workspaceBranch: "issue-55",
    });

    const confirm = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    const onLinkedIssueReturnedToBacklog = vi.fn();

    const {
      result,
      refreshSessions,
      clearShellTerminalsForSession,
      clearToolTabsForSession,
      clearSubagentsForSession,
      removeCachedSession,
      onSelectSession,
      reviewedIssueIdsRef,
      completedIssueIdsRef,
      closedSessionIdsRef,
    } = renderBacklogReturnHook({
      projectId: 1,
      initialSessions: [liveInList, sameIssueOther, remaining],
      selectedSession: staleSelected,
      currentSessionId: 701,
      confirm,
      refreshSessions: vi.fn().mockResolvedValue([remaining]),
      resolveProjectIdForSession: (sessionId) =>
        sessionId === 701 ? 3 : undefined,
      onLinkedIssueReturnedToBacklog,
    });

    await act(async () => {
      await result.current.handleReturnToBacklog();
    });

    expect(confirm).toHaveBeenNthCalledWith(1, {
      message: "当前 issue 正在执行，是否终止并退回至待办？",
    });
    expect(confirm).toHaveBeenNthCalledWith(2, {
      title: "存在同名 worktree",
      message: "存在上次运行残留的同名 worktree，是否在退回待办前删除？",
      confirmLabel: "删除 worktree",
      cancelLabel: "保留",
      confirmVariant: "destructive",
    });
    expect(getWorktreeStatusMock).toHaveBeenCalledWith({
      projectId: 3,
      issueId: 55,
    });
    expect(returnIssueToBacklogMock).toHaveBeenCalledWith({
      projectId: 3,
      issueId: 55,
    });
    expect(deleteIssueWorktreeMock).toHaveBeenCalledWith({
      projectId: 3,
      issueId: 55,
    });

    expect(clearComposerSpy).toHaveBeenCalledWith(701);
    expect(clearToolTabsForSession).toHaveBeenCalledWith(701);
    expect(clearSubagentsForSession).toHaveBeenCalledWith(701);
    expect(clearWorkspaceSpy).toHaveBeenCalledWith(701);
    expect(clearReturnSpy).toHaveBeenCalledWith(701);
    expect(clearArchiveSpy).toHaveBeenCalledWith(701);
    expect(clearTerminalSpy).toHaveBeenCalledWith("agent-tui:3:701");
    expect(removeCachedSession).toHaveBeenCalledWith(701);
    expect(clearShellTerminalsForSession).toHaveBeenCalledWith(701);
    expect(reviewedIssueIdsRef.current.has(55)).toBe(false);
    expect(completedIssueIdsRef.current.has(55)).toBe(false);
    expect(closedSessionIdsRef.current.has(701)).toBe(false);

    expect(result.current.allSessions).toEqual([remaining]);
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith(null);
    expect(onLinkedIssueReturnedToBacklog).toHaveBeenCalledWith(3, 55, null);

    clearComposerSpy.mockRestore();
    clearWorkspaceSpy.mockRestore();
    clearReturnSpy.mockRestore();
    clearArchiveSpy.mockRestore();
    clearTerminalSpy.mockRestore();
  });

  it("selectedSession 不在 allSessions 中、resolveProjectIdForSession 返回 undefined、stopped 提示文案且选保留不删 worktree，并覆盖不命中 currentSessionId 与省略回调", async () => {
    const stoppedSession = makeAgentSession({
      sessionId: 801,
      projectId: 9,
      issueId: 66,
      issueStatus: "review",
      status: "stopped",
    });
    getWorktreeStatusMock.mockResolvedValueOnce({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt-66",
      workspaceBranch: "issue-66",
    });
    const confirm = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const onSelectSession = vi.fn();

    const { result } = renderBacklogReturnHook({
      projectId: 9,
      initialSessions: [],
      selectedSession: stoppedSession,
      currentSessionId: 999,
      confirm,
      resolveProjectIdForSession: () => undefined,
      onSelectSession,
      omitOnReturnedCallback: true,
    });

    await act(async () => {
      await result.current.handleReturnToBacklog();
    });

    expect(confirm).toHaveBeenNthCalledWith(1, {
      message: "确定要退回至待办阶段吗？",
    });
    expect(returnIssueToBacklogMock).toHaveBeenCalledWith({
      projectId: 9,
      issueId: 66,
    });
    expect(deleteIssueWorktreeMock).not.toHaveBeenCalled();
    expect(onSelectSession).not.toHaveBeenCalled();
  });

  it("getIssueWorktreeStatus 失败或 returnIssueToBacklog 失败时展示错误弹窗且不清理缓存不跳转", async () => {
    const linked = makeAgentSession({
      sessionId: 701,
      projectId: 1,
      issueId: 55,
      issueStatus: "review",
      status: "stopped",
    });
    const onLinkedIssueReturnedToBacklog = vi.fn();

    // 1. getIssueWorktreeStatus 失败
    getWorktreeStatusMock.mockRejectedValueOnce(new Error("probe failed"));
    const first = renderBacklogReturnHook({
      initialSessions: [linked],
      selectedSession: linked,
      currentSessionId: 701,
      onLinkedIssueReturnedToBacklog,
    });
    await act(async () => {
      await first.result.current.handleReturnToBacklog();
    });
    expect(first.showCommandErrorAlert).toHaveBeenCalledTimes(1);
    expect(returnIssueToBacklogMock).not.toHaveBeenCalled();
    expect(onLinkedIssueReturnedToBacklog).not.toHaveBeenCalled();
    first.unmount();

    // 2. returnIssueToBacklog 失败且 refreshSessions 也失败
    returnIssueToBacklogMock.mockRejectedValueOnce(new Error("advance failed"));
    const second = renderBacklogReturnHook({
      initialSessions: [linked],
      selectedSession: linked,
      currentSessionId: 701,
      refreshSessions: vi.fn().mockRejectedValueOnce(new Error("refresh fail")),
      onLinkedIssueReturnedToBacklog,
    });
    await act(async () => {
      await second.result.current.handleReturnToBacklog();
    });
    expect(second.showCommandErrorAlert).toHaveBeenCalledTimes(1);
    expect(second.refreshSessions).toHaveBeenCalledTimes(1);
    expect(second.clearShellTerminalsForSession).not.toHaveBeenCalled();
    expect(onLinkedIssueReturnedToBacklog).not.toHaveBeenCalled();
  });

  it("退回成功后 deleteIssueWorktree 或 refreshSessions 失败：有回调时透传首错，无回调时弹出告警", async () => {
    const linked = makeAgentSession({
      sessionId: 701,
      projectId: 2,
      issueId: 55,
      issueStatus: "review",
      status: "stopped",
    });

    // 1. deleteIssueWorktree 与 refreshSessions 同时失败 + 有回调 -> 保留 deleteIssueWorktree 错误文本传给回调
    getWorktreeStatusMock.mockResolvedValue({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt",
      workspaceBranch: "issue-55",
    });
    deleteIssueWorktreeMock.mockRejectedValueOnce({
      code: "ISSUE_PERSISTENCE_FAILED",
      message: "删除 worktree 失败",
    });
    const onReturned = vi.fn();
    const withCallback = renderBacklogReturnHook({
      projectId: 2,
      initialSessions: [linked],
      selectedSession: linked,
      currentSessionId: 701,
      refreshSessions: vi.fn().mockRejectedValueOnce(new Error("refresh err")),
      onLinkedIssueReturnedToBacklog: onReturned,
      omitOnSelectSession: true,
    });

    await act(async () => {
      await withCallback.result.current.handleReturnToBacklog();
    });
    expect(onReturned).toHaveBeenCalledWith(2, 55, "删除 worktree 失败");
    expect(withCallback.showCommandErrorAlert).not.toHaveBeenCalled();
    withCallback.unmount();

    // 2. 无残留 worktree，refreshSessions 失败 + 省略回调 -> 调用 showCommandErrorAlert
    getWorktreeStatusMock.mockResolvedValueOnce({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    const refreshErr = new Error("refresh post error");
    const withoutCallback = renderBacklogReturnHook({
      projectId: 2,
      initialSessions: [linked],
      selectedSession: linked,
      currentSessionId: 701,
      refreshSessions: vi.fn().mockRejectedValueOnce(refreshErr),
      omitOnReturnedCallback: true,
    });

    await act(async () => {
      await withoutCallback.result.current.handleReturnToBacklog();
    });
    expect(withoutCallback.showCommandErrorAlert).toHaveBeenCalledWith(
      refreshErr,
    );
  });
});
