import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { deleteIssue } from "../../shared/issues/issue-delete-command";
import * as terminalViewState from "../../shared/terminal/terminal-view-state";
import { toast } from "../../shared/toast";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import * as agentComposer from "./composer/use-agent-composer";
import * as streamReturnState from "./message-stream/message-stream-return-state";
import * as archiveReviewScrollState from "./session-pane/archive-review-scroll-state";
import * as workspaceCache from "./session-workspace/use-session-workspace-cache";
import { useLinkedIssueSessionDelete } from "./use-linked-issue-session-delete";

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

const deleteIssueMock = vi.mocked(deleteIssue);
const toastSuccessMock = vi.mocked(toast.success);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function renderDeleteHook(options: {
  initialSessions: AgentSessionListItem[];
  selectedSession: AgentSessionListItem | null;
  currentSessionId: number | null;
  refreshedSessions?: AgentSessionListItem[];
  onSelectSession?: (sessionId: number | null) => void;
  resolveNextSelectedSessionId?: (
    refreshedSessions: AgentSessionListItem[],
    deletedSessionId: number,
  ) => number | null;
  onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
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
      const hook = useLinkedIssueSessionDelete({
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
        onLinkedIssueDeleted: options.onLinkedIssueDeleted,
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

describe("useLinkedIssueSessionDelete", () => {
  beforeEach(() => {
    deleteIssueMock.mockReset();
    toastSuccessMock.mockReset();
  });

  it("仅在关联 Issue 会话打开删除弹窗；确认后调 deleteIssue、清理全部 8 项缓存、触发 onLinkedIssueDeleted、置空选中与成功 toast", async () => {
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

    const linked = makeAgentSession({
      sessionId: 701,
      projectId: 3,
      issueId: 55,
      issueSource: "remote",
      issueExternalProvider: "github",
    });
    const sameIssueOtherSession = makeAgentSession({
      sessionId: 704,
      projectId: 3,
      issueId: 55,
    });
    const remaining = makeAgentSession({
      sessionId: 702,
      projectId: 3,
      issueId: 56,
    });
    const standalone = makeAgentSession({
      sessionId: 703,
      issueId: null,
      issueTitle: null,
      issueStatus: null,
    });

    deleteIssueMock.mockResolvedValueOnce({
      issueId: 55,
      linkedSessionId: 701,
    });

    const onSelectSession = vi.fn();
    const onLinkedIssueDeleted = vi.fn();

    const {
      result,
      rerender,
      setIsTransitionMenuOpen,
      clearToolTabsForSession,
      clearSubagentsForSession,
      removeCachedSession,
      refreshSessions,
    } = renderDeleteHook({
      initialSessions: [linked, sameIssueOtherSession, remaining],
      selectedSession: null,
      currentSessionId: null,
      refreshedSessions: [remaining],
      onSelectSession,
      onLinkedIssueDeleted,
    });

    // 未选中会话时不得进入关联 Issue 删除弹窗
    act(() => {
      result.current.handleRequestDeleteLinkedIssue();
    });
    expect(result.current.deleteTargetLinkedSession).toBeNull();
    expect(setIsTransitionMenuOpen).not.toHaveBeenCalled();

    // 独立会话不得进入关联 Issue 删除弹窗
    rerender({ selectedSession: standalone, currentSessionId: 703 });
    act(() => {
      result.current.handleRequestDeleteLinkedIssue();
    });
    expect(result.current.deleteTargetLinkedSession).toBeNull();
    expect(setIsTransitionMenuOpen).not.toHaveBeenCalled();

    rerender({ selectedSession: linked, currentSessionId: 701 });
    act(() => {
      result.current.handleRequestDeleteLinkedIssue();
    });
    expect(result.current.deleteTargetLinkedSession).toEqual(linked);

    await act(async () => {
      await result.current.executeDeleteLinkedIssue(linked, true);
    });

    expect(deleteIssueMock).toHaveBeenCalledWith({
      projectId: 3,
      issueId: 55,
      syncDeleteHost: true,
    });
    expect(clearComposerSpy).toHaveBeenCalledWith(701);
    expect(clearToolTabsForSession).toHaveBeenCalledWith(701);
    expect(clearSubagentsForSession).toHaveBeenCalledWith(701);
    expect(clearWorkspaceSpy).toHaveBeenCalledWith(701);
    expect(clearReturnSpy).toHaveBeenCalledWith(701);
    expect(clearArchiveSpy).toHaveBeenCalledWith(701);
    expect(clearTerminalSpy).toHaveBeenCalledWith("agent-tui:3:701");
    expect(removeCachedSession).toHaveBeenCalledWith(701);
    expect(onLinkedIssueDeleted).toHaveBeenCalledWith(3, 55);
    expect(result.current.allSessions).toEqual([remaining]);
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith(null);
    expect(toastSuccessMock).toHaveBeenCalledWith("删除成功");

    clearComposerSpy.mockRestore();
    clearWorkspaceSpy.mockRestore();
    clearReturnSpy.mockRestore();
    clearArchiveSpy.mockRestore();
    clearTerminalSpy.mockRestore();
  });

  it("支持 resolveNextSelectedSessionId（双行模式选下一条）及省略可选回调", async () => {
    const linked = makeAgentSession({
      sessionId: 801,
      projectId: 1,
      issueId: 81,
    });
    const nextLinked = makeAgentSession({
      sessionId: 802,
      projectId: 1,
      issueId: 82,
    });
    deleteIssueMock.mockResolvedValueOnce({
      issueId: 81,
      linkedSessionId: 801,
    });

    const onSelectSession = vi.fn();
    const { result } = renderDeleteHook({
      initialSessions: [linked, nextLinked],
      selectedSession: linked,
      currentSessionId: 801,
      refreshedSessions: [nextLinked],
      onSelectSession,
      resolveNextSelectedSessionId: (sessions) =>
        sessions[0]?.sessionId ?? null,
    });

    await act(async () => {
      await result.current.executeDeleteLinkedIssue(linked, false);
    });

    expect(onSelectSession).toHaveBeenCalledWith(802);

    // 省略可选回调、传入 issueId === null 时不报错；删除非当前选中且同 sessionId 不同 issueId 也能被移除且不误清选中
    const standalone = makeAgentSession({ sessionId: 803, issueId: null });
    const staleSameSession = makeAgentSession({
      sessionId: 801,
      projectId: 1,
      issueId: 999,
    });
    const minimalOnSelectSession = vi.fn();
    const minimalHook = renderDeleteHook({
      initialSessions: [staleSameSession, nextLinked],
      selectedSession: linked,
      currentSessionId: 999,
      onSelectSession: minimalOnSelectSession,
    });
    deleteIssueMock.mockResolvedValueOnce({
      issueId: 81,
      linkedSessionId: 801,
    });
    await act(async () => {
      await minimalHook.result.current.executeDeleteLinkedIssue(
        standalone,
        false,
      );
      await minimalHook.result.current.executeDeleteLinkedIssue(linked, false);
    });
    expect(deleteIssueMock).toHaveBeenCalledTimes(2);
    expect(minimalHook.result.current.allSessions).toEqual([nextLinked]);
    expect(minimalOnSelectSession).not.toHaveBeenCalled();
  });

  it("deleteIssue 失败时展示错误弹窗，不清理本地缓存、不调用 onLinkedIssueDeleted、不移除会话", async () => {
    const linked = makeAgentSession({
      sessionId: 901,
      projectId: 4,
      issueId: 91,
    });
    const clearComposerSpy = vi.spyOn(agentComposer, "clearComposerDraft");
    const onSelectSession = vi.fn();
    const onLinkedIssueDeleted = vi.fn();

    deleteIssueMock.mockRejectedValueOnce(new Error("host offline"));

    const {
      result,
      showCommandErrorAlert,
      clearToolTabsForSession,
      clearSubagentsForSession,
      removeCachedSession,
      refreshSessions,
    } = renderDeleteHook({
      initialSessions: [linked],
      selectedSession: linked,
      currentSessionId: 901,
      refreshedSessions: [linked],
      onSelectSession,
      onLinkedIssueDeleted,
    });

    await act(async () => {
      await result.current.executeDeleteLinkedIssue(linked, true);
    });

    expect(showCommandErrorAlert).toHaveBeenCalledWith(expect.any(Error));
    expect(clearComposerSpy).not.toHaveBeenCalled();
    expect(clearToolTabsForSession).not.toHaveBeenCalled();
    expect(clearSubagentsForSession).not.toHaveBeenCalled();
    expect(removeCachedSession).not.toHaveBeenCalled();
    expect(onLinkedIssueDeleted).not.toHaveBeenCalled();
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(result.current.allSessions).toEqual([linked]);
    expect(refreshSessions).toHaveBeenCalledTimes(1);

    clearComposerSpy.mockRestore();
  });
});
