import { act, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as managedSkillCommands from "../../../shared/agent-skills/managed-skill-commands";
import type { CommandError } from "../../../shared/commands/command-error";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { resetActiveFileRefreshStateForTests } from "../../../shared/workspace/use-active-file-refresh";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { AgentSessionListChangedEvent } from "../agent-session-events";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { SingleWindowSessionsPane } from "../single-window/single-window-sessions-pane";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { resetSessionChangeRefreshStateForTests } from "./session-workspace-change-tab";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeCommitHistory,
  getProjectWorktreeFileTree,
  type WorkspaceChangedFile,
} from "./session-workspace-commands";
import {
  clearSessionWorkspaceCacheForTest,
  useSessionWorkspaceCache,
} from "./use-session-workspace-cache";
import {
  CHANGES_BADGE_POLL_INTERVAL_MS,
  CHANGES_PANEL_POLL_INTERVAL_MS,
} from "./use-session-changes-refresh-policy";

const eventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentSessionListChangedEvent }) => void;
  }>,
  unlisten: vi.fn(),
}));

const windowMocks = vi.hoisted(() => ({
  focusListeners: new Set<(event: { payload: boolean }) => void>(),
  isFocused: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: windowMocks.isFocused,
    onFocusChanged: (handler: (event: { payload: boolean }) => void) => {
      windowMocks.focusListeners.add(handler);
      return Promise.resolve(() => {
        windowMocks.focusListeners.delete(handler);
      });
    },
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentSessionListChangedEvent }) => void,
    ) => {
      const entry = { eventName, callback };
      eventMocks.listeners.push(entry);
      return Promise.resolve(() => {
        eventMocks.unlisten();
        const index = eventMocks.listeners.indexOf(entry);
        if (index >= 0) {
          eventMocks.listeners.splice(index, 1);
        }
      });
    },
  ),
}));

vi.mock("./session-workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeCommitHistory: vi.fn(),
  getProjectWorktreeFileTree: vi.fn(),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock("../../issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../issues/issue-commands")>();
  return {
    ...actual,
    listIssues: vi.fn().mockResolvedValue({ issues: [] }),
  };
});

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    topbarRightActions,
    workspace,
  }: {
    topbarRightActions?: ReactNode;
    workspace: {
      sessionId: number;
      activeWorkspaceTab?: string;
    };
    onSessionSubagentsChange?: (
      sessionId: number,
      subagents: SubagentDisplayItem[],
    ) => void;
  }) => (
    <div
      data-active-workspace-tab={workspace.activeWorkspaceTab ?? "session"}
      data-testid={`mock-workspace-${workspace.sessionId}`}
    >
      <div className="session-workspace-tabs__right-actions">
        {topbarRightActions}
      </div>
    </div>
  ),
}));

const getProjectWorktreeChangesMock = vi.mocked(getProjectWorktreeChanges);
const getProjectWorktreeCommitHistoryMock = vi.mocked(
  getProjectWorktreeCommitHistory,
);
const getProjectWorktreeFileTreeMock = vi.mocked(getProjectWorktreeFileTree);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

let mockVisibilityState: DocumentVisibilityState = "visible";

function setDocumentVisibility(next: DocumentVisibilityState): void {
  mockVisibilityState = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

function emitWindowFocus(focused: boolean): void {
  for (const listener of windowMocks.focusListeners) {
    listener({ payload: focused });
  }
}

function emitSessionListChanged(payload: AgentSessionListChangedEvent): void {
  for (const entry of [...eventMocks.listeners]) {
    if (entry.eventName === "agent-session-list-changed") {
      entry.callback({ payload });
    }
  }
}

function makeChangedFile(filePath: string): WorkspaceChangedFile {
  const fileName = filePath.split("/").pop() ?? filePath;
  return {
    filePath,
    oldPath: null,
    fileName,
    kind: "modified",
    status: "M",
    additions: 1,
    deletions: 0,
    isBinary: false,
    contentHash: `hash-${filePath}`,
    metadataSignature: `sig-${filePath}`,
  };
}

function makeWorkspaceRootError(): CommandError {
  return {
    code: "AGENT_SESSION_VALIDATION_FAILED",
    message: "Workspace directory does not exist",
    details: [{ "@type": "WorkspaceRoot", path: "/missing-worktree" }],
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function getChangesRailBadgeText(): string | null {
  return (
    document.querySelector('[data-rail-tab="changes"] .right-rail__badge')
      ?.textContent ?? null
  );
}

describe("session workspace changes badge refresh policy & dock integration", () => {
  const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "visibilityState",
  );

  beforeEach(() => {
    vi.useFakeTimers();
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    resetActiveFileRefreshStateForTests();
    resetSessionChangeRefreshStateForTests();
    eventMocks.listeners.length = 0;
    eventMocks.unlisten.mockReset();
    windowMocks.focusListeners.clear();
    windowMocks.isFocused.mockReset().mockResolvedValue(true);

    mockVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => mockVisibilityState,
    });

    getProjectWorktreeChangesMock.mockReset().mockResolvedValue({
      files: [],
      signature: "changes-empty",
    });
    getProjectWorktreeCommitHistoryMock.mockReset().mockResolvedValue({
      commits: [],
      isWorktree: false,
      baseBranch: null,
      hasMore: false,
      signature: "commits-empty",
    });
    getProjectWorktreeFileTreeMock.mockReset().mockResolvedValue({
      nodes: [],
      signature: "tree-empty",
    });

    vi.spyOn(
      managedSkillCommands,
      "listSessionSkillReceipts",
    ).mockResolvedValue({ receipts: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    if (originalVisibilityDescriptor) {
      Object.defineProperty(
        document,
        "visibilityState",
        originalVisibilityDescriptor,
      );
    }
    vi.restoreAllMocks();
  });

  it("polls uncommitted changes every 5000ms without commit history or file tree when drawer is closed", async () => {
    getProjectWorktreeChangesMock.mockResolvedValue({
      files: [makeChangedFile("src/a.ts")],
      signature: "sig-1",
    });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 11,
          isSidePanelOpen: false,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );

    await settle();
    expect(CHANGES_BADGE_POLL_INTERVAL_MS).toBe(5_000);
    expect(CHANGES_PANEL_POLL_INTERVAL_MS).toBe(2_000);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(result.current.changes).toHaveLength(1);
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHANGES_BADGE_POLL_INTERVAL_MS - 1);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();
  });

  it("uses 5000ms polling on issue/subagent tabs and switches to 2000ms on changes/files tabs", async () => {
    const { result, rerender } = renderHook(
      ({ isSidePanelOpen }: { isSidePanelOpen: boolean }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 12,
          isSidePanelOpen,
          isWorkspaceVisible: true,
        }),
      {
        wrapper,
        initialProps: { isSidePanelOpen: false },
      },
    );

    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.setSidePanelTab("issue");
    });
    rerender({ isSidePanelOpen: true });
    await settle();
    const afterIssueSwitch = getProjectWorktreeChangesMock.mock.calls.length;
    expect(afterIssueSwitch).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterIssueSwitch,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterIssueSwitch + 1,
    );
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();

    act(() => {
      result.current.setSidePanelTab("subagent");
    });
    await settle();
    const afterSubagentSwitch = getProjectWorktreeChangesMock.mock.calls.length;
    expect(afterSubagentSwitch).toBe(afterIssueSwitch + 1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterSubagentSwitch,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterSubagentSwitch + 1,
    );

    act(() => {
      result.current.setSidePanelTab("changes");
    });
    await settle();
    const afterChangesSwitch = getProjectWorktreeChangesMock.mock.calls.length;
    expect(afterChangesSwitch).toBe(afterSubagentSwitch + 2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_999);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterChangesSwitch,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterChangesSwitch + 1,
    );

    act(() => {
      result.current.setSidePanelTab("files");
    });
    await settle();
    const afterFilesSwitch = getProjectWorktreeChangesMock.mock.calls.length;
    expect(afterFilesSwitch).toBe(afterChangesSwitch + 1);
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_999);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterFilesSwitch,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterFilesSwitch + 1,
    );

    rerender({ isSidePanelOpen: false });
    await settle();
    const afterCloseDrawer = getProjectWorktreeChangesMock.mock.calls.length;
    expect(afterCloseDrawer).toBe(afterFilesSwitch + 2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterCloseDrawer,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      afterCloseDrawer + 1,
    );
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(1);
  });

  it("does not poll file tree on files tab when drawer is closed and resumes when reopened", async () => {
    const { result, rerender } = renderHook(
      ({ isSidePanelOpen }: { isSidePanelOpen: boolean }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 13,
          isSidePanelOpen,
          isWorkspaceVisible: true,
        }),
      {
        wrapper,
        initialProps: { isSidePanelOpen: false },
      },
    );

    await settle();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();

    // 固定 validSessionId !== null、isEnvironmentActive 为真、sidePanelTab === "files"，仅 isSidePanelOpen: false
    act(() => {
      result.current.setSidePanelTab("files");
    });
    await settle();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();

    // 打开抽屉立即补拉并开启 5s 轮询
    rerender({ isSidePanelOpen: true });
    await settle();
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(2);

    // 保持 files Tab 再次关闭抽屉后停止轮询，再打开立即补拉
    rerender({ isSidePanelOpen: false });
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(2);

    rerender({ isSidePanelOpen: true });
    await settle();
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(3);
  });

  it("refreshes on debounced agent-session-list-changed when drawer is closed and coalesces with in-flight request without dropping invalidation", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 7,
          sessionId: 21,
          isSidePanelOpen: false,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );

    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    // 不匹配的会话或项目不触发
    act(() => {
      emitSessionListChanged({
        projectId: 7,
        sessionId: 999,
        reason: "turn_completed",
      });
      emitSessionListChanged({
        projectId: 8,
        sessionId: null,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    // 本会话突发事件去抖合并为一次
    act(() => {
      emitSessionListChanged({
        projectId: 7,
        sessionId: 21,
        reason: "turn_started",
      });
      emitSessionListChanged({
        projectId: 7,
        sessionId: 21,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    const inFlightDeferred = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    getProjectWorktreeChangesMock.mockReturnValueOnce(inFlightDeferred.promise);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);

    // 在途期间再次收到 project-wide (sessionId: null) 失效：不叠加第 3 次请求
    act(() => {
      emitSessionListChanged({
        projectId: 7,
        sessionId: null,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);

    // 在途请求结算后，立即补拉 1 次
    getProjectWorktreeChangesMock.mockResolvedValueOnce({
      files: [makeChangedFile("src/committed.ts")],
      signature: "sig-after",
    });
    await act(async () => {
      inFlightDeferred.resolve({ files: [], signature: "sig-in-flight" });
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(3);
  });

  it("pauses polling/invalidation and drops pending follow-up when isWorkspaceVisible is false, defaulting omitted prop to true", async () => {
    const omitted = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 30,
          isSidePanelOpen: false,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    omitted.unmount();

    getProjectWorktreeChangesMock.mockClear();
    const inFlightDeferred = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    getProjectWorktreeChangesMock.mockReturnValueOnce(inFlightDeferred.promise);

    const { rerender } = renderHook(
      ({ isWorkspaceVisible }: { isWorkspaceVisible: boolean }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 31,
          isSidePanelOpen: false,
          isWorkspaceVisible,
        }),
      { wrapper, initialProps: { isWorkspaceVisible: true } },
    );

    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    // 挂起一个待结算的失效补刷新
    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 31,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    // 隐藏工作区后，结算在途请求不应该补拉，定时器与事件也应停止
    rerender({ isWorkspaceVisible: false });
    await act(async () => {
      inFlightDeferred.resolve({ files: [], signature: "sig-done" });
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 31,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    // 恢复可见立即补拉 1 次并恢复 5s 轮询
    rerender({ isWorkspaceVisible: true });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
  });

  it("pauses changes, commit history, and file tree polling when document.visibilityState is hidden and recovers on visible", async () => {
    const inFlightDeferred = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    getProjectWorktreeChangesMock.mockReturnValueOnce(inFlightDeferred.promise);

    const { result, unmount } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 41,
          isSidePanelOpen: false,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );

    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 41,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    act(() => {
      setDocumentVisibility("hidden");
    });
    await act(async () => {
      inFlightDeferred.resolve({ files: [], signature: "sig-hidden" });
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 41,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      setDocumentVisibility("visible");
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    unmount();

    // 验证抽屉打开时的 commitHistory 与 fileTree 也受 document.visibilityState 门控
    getProjectWorktreeChangesMock.mockClear();
    getProjectWorktreeCommitHistoryMock.mockClear();
    getProjectWorktreeFileTreeMock.mockClear();

    const openPanel = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 42,
          isSidePanelOpen: true,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    act(() => {
      setDocumentVisibility("hidden");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    act(() => {
      setDocumentVisibility("visible");
    });
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);

    act(() => {
      openPanel.result.current.setSidePanelTab("files");
    });
    await settle();
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(1);

    act(() => {
      setDocumentVisibility("hidden");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(1);

    act(() => {
      setDocumentVisibility("visible");
    });
    await settle();
    expect(getProjectWorktreeFileTreeMock).toHaveBeenCalledTimes(2);
    expect(result.current).toBeDefined();
  });

  it("pauses badge polling and invalidation when window loses focus and recovers on focus", async () => {
    const inFlightDeferred = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    getProjectWorktreeChangesMock.mockReturnValueOnce(inFlightDeferred.promise);

    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 51,
          isSidePanelOpen: false,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );

    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 51,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    act(() => {
      emitWindowFocus(false);
    });
    await act(async () => {
      inFlightDeferred.resolve({ files: [], signature: "sig-blur" });
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 51,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      emitWindowFocus(true);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
  });

  it("does not poll or subscribe for null, zero, or negative synthetic sessionIds, and resumes on positive sessionId", async () => {
    const { rerender } = renderHook(
      ({
        sessionId,
        isSidePanelOpen,
      }: {
        sessionId: number | null;
        isSidePanelOpen: boolean;
      }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId,
          isSidePanelOpen,
          isWorkspaceVisible: true,
        }),
      {
        wrapper,
        initialProps: {
          sessionId: null as number | null,
          isSidePanelOpen: false,
        },
      },
    );

    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    rerender({ sessionId: 0, isSidePanelOpen: true });
    await settle();
    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 0,
        reason: "turn_completed",
      });
      emitSessionListChanged({
        projectId: 1,
        sessionId: null,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    rerender({ sessionId: -30, isSidePanelOpen: true });
    await settle();
    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: -30,
        reason: "turn_completed",
      });
      emitSessionListChanged({
        projectId: 1,
        sessionId: null,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // 合成会话下即使切到 files tab 也不应拉取 fileTree
    const syntheticOpen = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: -30,
          isSidePanelOpen: true,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );
    act(() => {
      syntheticOpen.result.current.setSidePanelTab("files");
    });
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    syntheticOpen.unmount();

    expect(getProjectWorktreeChangesMock).not.toHaveBeenCalled();
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();

    rerender({ sessionId: 61, isSidePanelOpen: false });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();
    expect(getProjectWorktreeFileTreeMock).not.toHaveBeenCalled();
  });

  it("stops badge polling and invalidation on WorkspaceRoot error and resumes after manual refresh succeeds", async () => {
    getProjectWorktreeChangesMock.mockRejectedValueOnce(
      makeWorkspaceRootError(),
    );

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 71,
          isSidePanelOpen: false,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );

    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 71,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    getProjectWorktreeChangesMock.mockResolvedValue({
      files: [makeChangedFile("src/recovered.ts")],
      signature: "sig-recovered",
    });

    await act(async () => {
      await result.current.refreshChanges();
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(4);
  });

  it("shows and clears changes badge in SingleWindowSessionsPane right rail while drawer stays closed and gates on isActivityVisible", async () => {
    const session: AgentSessionListItem = makeAgentSession({
      sessionId: 88,
      projectId: 5,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "徽标集成验证",
      status: "running",
    });

    getProjectWorktreeChangesMock.mockResolvedValueOnce({
      files: [makeChangedFile("src/one.ts"), makeChangedFile("src/two.ts")],
      signature: "sig-2-files",
    });

    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          isActivityVisible={true}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await settle();
    expect(document.querySelector('[role="complementary"]')).toBeNull();
    expect(getChangesRailBadgeText()).toBe("2");

    // 通过 agent-session-list-changed 返回空数组后，徽标自动归零消失
    getProjectWorktreeChangesMock.mockResolvedValueOnce({
      files: [],
      signature: "sig-0-files",
    });
    act(() => {
      emitSessionListChanged({
        projectId: 5,
        sessionId: 88,
        reason: "turn_completed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await settle();
    expect(getChangesRailBadgeText()).toBeNull();

    // 通过 5s 轮询再次出现变更并再归零
    getProjectWorktreeChangesMock.mockResolvedValueOnce({
      files: [makeChangedFile("src/three.ts")],
      signature: "sig-1-file",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(getChangesRailBadgeText()).toBe("1");

    getProjectWorktreeChangesMock.mockResolvedValueOnce({
      files: [],
      signature: "sig-0-again",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await settle();
    expect(getChangesRailBadgeText()).toBeNull();
    unmount();

    // isActivityVisible: false 不拉取，切回 true 后立即拉取并显示徽标
    clearSessionWorkspaceCacheForTest();
    getProjectWorktreeChangesMock.mockReset().mockResolvedValue({
      files: [makeChangedFile("src/a.ts"), makeChangedFile("src/b.ts")],
      signature: "sig-visible-again",
    });
    const inactiveSession: AgentSessionListItem = makeAgentSession({
      sessionId: 89,
      projectId: 5,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "后台不可见",
      status: "running",
    });

    const inactive = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[inactiveSession]}
          isActivityVisible={false}
          refreshSessions={vi.fn().mockResolvedValue([inactiveSession])}
          selectedSession={inactiveSession}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeChangesMock).not.toHaveBeenCalled();
    expect(getChangesRailBadgeText()).toBeNull();

    inactive.rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[inactiveSession]}
          isActivityVisible={true}
          refreshSessions={vi.fn().mockResolvedValue([inactiveSession])}
          selectedSession={inactiveSession}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getChangesRailBadgeText()).toBe("2");
    void rerender;
  });

  it("clears changes badge, hides stale items, and halts polling when worktree is removed (WorkspaceRoot error)", async () => {
    const session: AgentSessionListItem = makeAgentSession({
      sessionId: 91,
      projectId: 2,
      issueId: 1859,
      issueNumber: 148,
      issueTitle: "itremoteservice",
      issueStatus: "completed",
      title: "已删除 worktree",
      status: "running",
    });

    const sixFiles = Array.from({ length: 6 }, (_, index) =>
      makeChangedFile(`packages/file-${index + 1}.ts`),
    );
    getProjectWorktreeChangesMock.mockResolvedValueOnce({
      files: sixFiles,
      signature: "sig-6-ghost-files",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          isActivityVisible={true}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await settle();
    expect(getChangesRailBadgeText()).toBe("6");

    getProjectWorktreeChangesMock.mockRejectedValueOnce(
      makeWorkspaceRootError(),
    );
    act(() => {
      emitSessionListChanged({
        projectId: 2,
        sessionId: 91,
        reason: "session_closed",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await settle();

    expect(getChangesRailBadgeText()).toBeNull();

    const changesRailButton = document.querySelector<HTMLButtonElement>(
      '[data-rail-tab="changes"]',
    );
    expect(changesRailButton).not.toBeNull();
    act(() => {
      changesRailButton?.click();
    });
    await settle();

    expect(
      document.querySelector(".code-workspace__changes-view"),
    ).not.toBeNull();
    expect(document.querySelector(".code-workspace__changes-list")).toBeNull();
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();

    const changesCallCount = getProjectWorktreeChangesMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(
      changesCallCount,
    );
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();
  });

  it("clears changes, file decorations, and signature on WorkspaceRoot error so same signature recovers cleanly", async () => {
    const files = [makeChangedFile("src/a.ts"), makeChangedFile("src/b.ts")];
    getProjectWorktreeChangesMock.mockResolvedValueOnce({
      files,
      signature: "sig-same",
    });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 92,
          isSidePanelOpen: false,
          isWorkspaceVisible: true,
        }),
      { wrapper },
    );

    await settle();
    expect(result.current.changes).toHaveLength(2);
    expect(result.current.changedFileKinds.size).toBe(2);
    expect(result.current.directoryKinds.size).toBe(1);

    getProjectWorktreeChangesMock.mockRejectedValueOnce(
      makeWorkspaceRootError(),
    );
    await act(async () => {
      await result.current.refreshChanges();
    });
    await settle();

    expect(result.current.changes).toEqual([]);
    expect(result.current.changedFileKinds.size).toBe(0);
    expect(result.current.directoryKinds.size).toBe(0);

    // 恢复时 isChangesUnavailable 从 true 切回 false 会触发轮询补拉，使用持久 mock 模拟工作区稳定恢复
    getProjectWorktreeChangesMock.mockResolvedValue({
      files,
      signature: "sig-same",
    });
    await act(async () => {
      await result.current.refreshChanges();
    });
    await settle();

    expect(result.current.changes).toEqual(files);
    expect(result.current.changedFileKinds.size).toBe(2);
    expect(result.current.directoryKinds.size).toBe(1);
  });
});
