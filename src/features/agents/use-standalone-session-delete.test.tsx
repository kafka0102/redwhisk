import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import * as terminalViewState from "../../shared/terminal/terminal-view-state";
import { toast } from "../../shared/toast";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  deleteAgentSession,
  type AgentSessionListItem,
} from "./agent-session-commands";
import * as agentComposer from "./composer/use-agent-composer";
import * as streamReturnState from "./message-stream/message-stream-return-state";
import * as archiveReviewScrollState from "./session-pane/archive-review-scroll-state";
import * as workspaceCache from "./session-workspace/use-session-workspace-cache";
import { useStandaloneSessionDelete } from "./use-standalone-session-delete";

vi.mock("./agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
  };
});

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
const toastSuccessMock = vi.mocked(toast.success);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function renderStandaloneDeleteHook(options: {
  initialSessions: AgentSessionListItem[];
  selectedSession: AgentSessionListItem | null;
  currentSessionId: number | null;
  refreshedSessions?: AgentSessionListItem[];
  onSelectSession?: (sessionId: number | null) => void;
  resolveNextSelectedSessionId?: (
    refreshedSessions: AgentSessionListItem[],
    deletedSessionId: number,
  ) => number | null;
}) {
  const refreshSessions = vi
    .fn()
    .mockResolvedValue(options.refreshedSessions ?? []);
  const setIsTransitionMenuOpen = vi.fn();
  const showCommandErrorAlert = vi.fn();
  const clearToolTabsForSession = vi.fn();
  const clearSubagentsForSession = vi.fn();
  const removeCachedSession = vi.fn();

  const rendered = renderHook(
    (props: {
      selectedSession: AgentSessionListItem | null;
      currentSessionId: number | null;
    }) => {
      const { messages } = useI18n();
      const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>(
        options.initialSessions,
      );
      const hook = useStandaloneSessionDelete({
        selectedSession: props.selectedSession,
        currentSessionId: props.currentSessionId,
        setAllSessions,
        refreshSessions,
        setIsTransitionMenuOpen,
        showCommandErrorAlert,
        messages,
        clearToolTabsForSession,
        clearSubagentsForSession,
        removeCachedSession,
        onSelectSession: options.onSelectSession,
        resolveNextSelectedSessionId: options.resolveNextSelectedSessionId,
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
    refreshSessions,
    setIsTransitionMenuOpen,
    showCommandErrorAlert,
    clearToolTabsForSession,
    clearSubagentsForSession,
    removeCachedSession,
  };
}

describe("useStandaloneSessionDelete", () => {
  beforeEach(() => {
    deleteAgentSessionMock.mockReset();
    toastSuccessMock.mockReset();
  });

  it("拦截 selectedSession: null 与非独立会话，支持取消弹窗；确认删除清理全部 8 项缓存与 removeCachedSession", async () => {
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

    const standalone = makeAgentSession({
      sessionId: 701,
      projectId: 3,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "Standalone 701",
    });
    const remaining = makeAgentSession({
      sessionId: 702,
      projectId: 3,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "Standalone 702",
    });
    const linked = makeAgentSession({
      sessionId: 703,
      projectId: 3,
      issueId: 88,
      issueTitle: "Linked Issue",
    });

    deleteAgentSessionMock.mockResolvedValueOnce({ sessionId: 701 });
    const onSelectSession = vi.fn();

    const {
      result,
      rerender,
      setIsTransitionMenuOpen,
      clearToolTabsForSession,
      clearSubagentsForSession,
      removeCachedSession,
      refreshSessions,
    } = renderStandaloneDeleteHook({
      initialSessions: [standalone, remaining],
      selectedSession: null,
      currentSessionId: null,
      refreshedSessions: [remaining],
      onSelectSession,
    });

    // 1. selectedSession: null 时拦截
    act(() => {
      result.current.handleDeleteSession();
    });
    expect(result.current.deleteTargetSession).toBeNull();

    // 2. 非独立会话（issueId !== null）时拦截
    rerender({ selectedSession: linked, currentSessionId: 703 });
    act(() => {
      result.current.handleDeleteSession();
    });
    expect(result.current.deleteTargetSession).toBeNull();

    // 3. 合法独立会话打开弹窗并取消（不触发删除命令）
    rerender({ selectedSession: standalone, currentSessionId: 701 });
    act(() => {
      result.current.handleDeleteSession();
    });
    expect(result.current.deleteTargetSession).toEqual(standalone);

    act(() => {
      result.current.setDeleteTargetSession(null);
    });
    expect(result.current.deleteTargetSession).toBeNull();
    expect(deleteAgentSessionMock).not.toHaveBeenCalled();

    // 4. 确认删除后清理全部 8 项缓存、列表刷新、清空当前选中与成功 toast
    await act(async () => {
      await result.current.executeDeleteSession(standalone, true);
    });

    expect(setIsTransitionMenuOpen).toHaveBeenCalledWith(false);
    expect(deleteAgentSessionMock).toHaveBeenCalledWith({
      projectId: 3,
      sessionId: 701,
      deleteWorktree: true,
    });
    expect(clearComposerSpy).toHaveBeenCalledWith(701);
    expect(clearToolTabsForSession).toHaveBeenCalledWith(701);
    expect(clearSubagentsForSession).toHaveBeenCalledWith(701);
    expect(clearWorkspaceSpy).toHaveBeenCalledWith(701);
    expect(clearReturnSpy).toHaveBeenCalledWith(701);
    expect(clearArchiveSpy).toHaveBeenCalledWith(701);
    expect(clearTerminalSpy).toHaveBeenCalledWith("agent-tui:3:701");
    expect(removeCachedSession).toHaveBeenCalledWith(701);
    expect(result.current.allSessions).toEqual([remaining]);
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith(null);
    expect(toastSuccessMock).toHaveBeenCalledWith("删除成功");
    expect(result.current.isDeletingSession).toBe(false);

    clearComposerSpy.mockRestore();
    clearWorkspaceSpy.mockRestore();
    clearReturnSpy.mockRestore();
    clearArchiveSpy.mockRestore();
    clearTerminalSpy.mockRestore();
  });

  it("删除非当前选中会话时不调用 onSelectSession，且支持 resolveNextSelectedSessionId 与省略回调", async () => {
    const target = makeAgentSession({
      sessionId: 801,
      projectId: 1,
      issueId: null,
      issueTitle: null,
      issueStatus: null,
    });
    const current = makeAgentSession({
      sessionId: 802,
      projectId: 1,
      issueId: null,
      issueTitle: null,
      issueStatus: null,
    });

    // 删除非当前选中会话 -> 不调 onSelectSession
    const onSelectNonCurrent = vi.fn();
    deleteAgentSessionMock.mockResolvedValueOnce({ sessionId: 801 });
    const nonCurrentHook = renderStandaloneDeleteHook({
      initialSessions: [target, current],
      selectedSession: current,
      currentSessionId: 802,
      refreshedSessions: [current],
      onSelectSession: onSelectNonCurrent,
    });
    await act(async () => {
      await nonCurrentHook.result.current.executeDeleteSession(target, false);
    });
    expect(onSelectNonCurrent).not.toHaveBeenCalled();
    nonCurrentHook.unmount();

    // 传入 resolveNextSelectedSessionId -> 按返回值切换选中
    const onSelectResolved = vi.fn();
    deleteAgentSessionMock.mockResolvedValueOnce({ sessionId: 801 });
    const resolvedHook = renderStandaloneDeleteHook({
      initialSessions: [target, current],
      selectedSession: target,
      currentSessionId: 801,
      refreshedSessions: [current],
      onSelectSession: onSelectResolved,
      resolveNextSelectedSessionId: (sessions) =>
        sessions[0]?.sessionId ?? null,
    });
    await act(async () => {
      await resolvedHook.result.current.executeDeleteSession(target, false);
    });
    expect(onSelectResolved).toHaveBeenCalledWith(802);
    resolvedHook.unmount();

    // 省略 onSelectSession 时删除当前选中也不报错
    deleteAgentSessionMock.mockResolvedValueOnce({ sessionId: 801 });
    const minimalHook = renderStandaloneDeleteHook({
      initialSessions: [target],
      selectedSession: target,
      currentSessionId: 801,
      refreshedSessions: [],
    });
    await act(async () => {
      await minimalHook.result.current.executeDeleteSession(target, false);
    });
    expect(toastSuccessMock).toHaveBeenCalledTimes(3);
  });

  it("主删除失败与 refreshSessions 失败分支均展示错误并安全复位状态", async () => {
    const clearComposerSpy = vi.spyOn(agentComposer, "clearComposerDraft");
    const target = makeAgentSession({
      sessionId: 901,
      projectId: 4,
      issueId: null,
      issueTitle: null,
      issueStatus: null,
    });
    const onSelectSession = vi.fn();

    // 1. deleteAgentSession 失败且兜底 refreshSessions 也失败：吞掉二次异常并保留主错误提示，不清理缓存
    const mainError = new Error("运行中禁止删除");
    deleteAgentSessionMock.mockRejectedValueOnce(mainError);
    const failedHook = renderStandaloneDeleteHook({
      initialSessions: [target],
      selectedSession: target,
      currentSessionId: 901,
      onSelectSession,
    });
    failedHook.refreshSessions.mockRejectedValueOnce(new Error("刷新也失败"));

    await act(async () => {
      await failedHook.result.current.executeDeleteSession(target, true);
    });

    expect(failedHook.showCommandErrorAlert).toHaveBeenCalledWith(mainError);
    expect(failedHook.refreshSessions).toHaveBeenCalledTimes(1);
    expect(clearComposerSpy).not.toHaveBeenCalled();
    expect(failedHook.removeCachedSession).not.toHaveBeenCalled();
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(failedHook.result.current.isDeletingSession).toBe(false);
    failedHook.unmount();

    // 2. 主删除成功但 refreshSessions 失败：缓存已清理，仍上报 refresh 错误并复位 isDeletingSession
    const refreshError = new Error("刷新列表失败");
    deleteAgentSessionMock.mockResolvedValueOnce({ sessionId: 901 });
    const refreshFailHook = renderStandaloneDeleteHook({
      initialSessions: [target],
      selectedSession: target,
      currentSessionId: 901,
      onSelectSession,
    });
    refreshFailHook.refreshSessions.mockRejectedValueOnce(refreshError);

    await act(async () => {
      await refreshFailHook.result.current.executeDeleteSession(target, false);
    });

    expect(clearComposerSpy).toHaveBeenCalledWith(901);
    expect(refreshFailHook.removeCachedSession).toHaveBeenCalledWith(901);
    expect(refreshFailHook.showCommandErrorAlert).toHaveBeenCalledWith(
      refreshError,
    );
    expect(refreshFailHook.result.current.isDeletingSession).toBe(false);

    clearComposerSpy.mockRestore();
  });
});
