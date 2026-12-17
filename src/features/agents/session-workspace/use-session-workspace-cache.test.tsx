import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  clearSessionWorkspaceCache,
  clearSessionWorkspaceCacheForTest,
  useSessionWorkspaceCache,
} from "./use-session-workspace-cache";
import type { AgentSessionListChangedEvent } from "../agent-session-events";
import { resetActiveFileRefreshStateForTests } from "../../../shared/workspace/use-active-file-refresh";
import { resetSessionChangeRefreshStateForTests } from "./session-workspace-change-tab";
import {
  readProjectWorktreeFile as readSharedProjectWorktreeFile,
  statProjectWorktreeFile,
} from "../../../shared/workspace/workspace-commands";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeCommitHistory,
  readProjectWorktreeDiff,
  readProjectWorktreeFile,
  type WorkspaceChangedFile,
  type WorkspaceCommitChangedFile,
  type WorkspaceCommitRecord,
  type WorkspaceDiffContent,
  type WorkspaceFileContent,
} from "./session-workspace-commands";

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
      eventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(eventMocks.unlisten);
    },
  ),
}));

vi.mock("../session-workspace/session-workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeCommitHistory: vi.fn(),
  getProjectWorktreeFileTree: vi.fn(),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock(
  "../../../shared/workspace/workspace-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/workspace/workspace-commands")
      >();
    return {
      ...actual,
      readProjectWorktreeFile: vi.fn(),
      statProjectWorktreeFile: vi.fn(),
    };
  },
);

const getProjectWorktreeChangesMock = vi.mocked(getProjectWorktreeChanges);
const getProjectWorktreeCommitHistoryMock = vi.mocked(
  getProjectWorktreeCommitHistory,
);
const readProjectWorktreeDiffMock = vi.mocked(readProjectWorktreeDiff);
const readProjectWorktreeFileMock = vi.mocked(readProjectWorktreeFile);
const readSharedProjectWorktreeFileMock = vi.mocked(
  readSharedProjectWorktreeFile,
);
const statProjectWorktreeFileMock = vi.mocked(statProjectWorktreeFile);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLocale="en">{children}</I18nProvider>;
}

afterEach(() => {
  clearSessionWorkspaceCacheForTest();
});

// flush async refresh* 微任务链（fake timers 下需显式 await），并在 act 内提交 React
// 状态更新，使 result.current 与 effect 调用次数反映最新值。
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useSessionWorkspaceCache committed history polling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("polls committed history immediately and every 5s by default when the side panel opens on the changes tab", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    // 默认 committedChangesExpanded=true：侧栏开 + changes tab 时进入即补拉一次。
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      limit: 50,
      offset: 0,
    });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(3);
  });

  it("resumes committed history polling when the panel is expanded again after being collapsed", async () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.toggleCommittedChangesExpanded();
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.toggleCommittedChangesExpanded();
    });
    // 重新展开后进入即补拉一次。
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(3);
  });

  it("stops polling committed history after the committed panel is collapsed", async () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    // 收起已提交面板，interval 应被清理。
    act(() => {
      result.current.toggleCommittedChangesExpanded();
    });
    await vi.advanceTimersByTimeAsync(15_000);

    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
  });

  it("stops polling committed history after switching away from the changes tab", async () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    // 切到 files tab：committed 轮询门控失活。
    act(() => {
      result.current.setSidePanelTab("files");
    });
    await vi.advanceTimersByTimeAsync(15_000);

    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
  });

  it("stops polling committed history after the side panel is closed", async () => {
    const { rerender } = renderHook(
      ({ isSidePanelOpen }: { isSidePanelOpen: boolean }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen,
        }),
      { initialProps: { isSidePanelOpen: true }, wrapper },
    );
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    // 关闭侧栏：committed 轮询门控失活。
    rerender({ isSidePanelOpen: false });
    await vi.advanceTimersByTimeAsync(15_000);

    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
  });

  it("stops committed history polling once the workspace root is found inaccessible", async () => {
    // changes 轮询命中不可恢复错误会把 isChangesUnavailable 置 true，committed 轮询门控
    // 同样失活（与 changes 轮询语义一致）。
    getProjectWorktreeChangesMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "workspace root inaccessible",
      details: [{ "@type": "WorkspaceRoot" }],
    });
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    // 等待 changes 轮询的拒绝被处理、isChangesUnavailable 标记为 true。
    await settle();
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalled();
    // 默认展开：挂载时已补拉一次；此时仓库尚被判定为可访问。
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15_000);

    // 仓库判定不可访问后 committed 轮询不再继续。
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
  });
});

function makeCommit(hash: string, message = `msg ${hash}`) {
  return {
    hash,
    shortHash: hash.slice(0, 6),
    message,
    authorName: "Alice",
    committedAt: 1_780_638_000,
    files: [],
    isPushed: true,
    pushedTo: "origin/main",
    isCreatedInWorktree: false,
  };
}

describe("useSessionWorkspaceCache commit history pagination", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads more from the loaded offset and refreshes the whole window", async () => {
    const page1 = Array.from({ length: 50 }, (_, index) =>
      makeCommit(`s1-${index}`),
    );
    const page2 = Array.from({ length: 50 }, (_, index) =>
      makeCommit(`s2-${index}`),
    );
    const refreshed = Array.from({ length: 100 }, (_, index) =>
      makeCommit(`sr-${index}`),
    );

    getProjectWorktreeCommitHistoryMock
      .mockResolvedValueOnce({
        commits: page1,
        signature: "sig-1",
        isWorktree: false,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        commits: page2,
        signature: "sig-2",
        isWorktree: false,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        commits: refreshed,
        signature: "sig-r",
        isWorktree: false,
        hasMore: true,
      });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(result.current.commitHistory).toHaveLength(50);
    expect(result.current.hasMoreCommitHistory).toBe(true);

    await act(async () => {
      await result.current.loadMoreCommitHistory();
    });
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 1,
      limit: 50,
      offset: 50,
    });
    expect(result.current.commitHistory).toHaveLength(100);

    await act(async () => {
      await result.current.refreshCommitHistory();
    });
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 1,
      limit: 100,
      offset: 0,
    });
    expect(result.current.commitHistory).toEqual(refreshed);
  });

  it("keeps loaded pages when load-more fails", async () => {
    const page1 = Array.from({ length: 50 }, (_, index) =>
      makeCommit(`se-${index}`),
    );
    getProjectWorktreeCommitHistoryMock
      .mockResolvedValueOnce({
        commits: page1,
        signature: "sig-1",
        isWorktree: false,
        hasMore: true,
      })
      .mockRejectedValueOnce(new Error("page failed"));

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    await act(async () => {
      await result.current.loadMoreCommitHistory();
    });

    expect(result.current.commitHistory).toHaveLength(50);
    expect(result.current.loadMoreCommitHistoryErrorMessage).not.toBeNull();
    expect(result.current.isLoadingMoreCommitHistory).toBe(false);
  });

  it("clears the previous load-more error once a full-window refresh succeeds", async () => {
    const page1 = Array.from({ length: 50 }, (_, index) =>
      makeCommit(`ce-${index}`),
    );
    getProjectWorktreeCommitHistoryMock
      .mockResolvedValueOnce({
        commits: page1,
        signature: "sig-1",
        isWorktree: false,
        hasMore: true,
      })
      .mockRejectedValueOnce(new Error("page failed"))
      .mockResolvedValue({
        commits: page1,
        signature: "sig-refresh",
        isWorktree: false,
        hasMore: true,
      });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    await act(async () => {
      await result.current.loadMoreCommitHistory();
    });
    expect(result.current.loadMoreCommitHistoryErrorMessage).not.toBeNull();

    // 整窗刷新成功后不再保留上一轮 load-more 的错误提示（避免挡住自动连拉与重试）。
    await act(async () => {
      await result.current.refreshCommitHistory();
    });
    expect(result.current.loadMoreCommitHistoryErrorMessage).toBeNull();
    expect(result.current.commitHistory).toHaveLength(50);
  });
});

function makeChangedFile(
  filePath: string,
  kind:
    | "added"
    | "modified"
    | "deleted"
    | "renamed"
    | "copied"
    | "untracked"
    | "binary",
) {
  return {
    filePath,
    oldPath: null,
    fileName: filePath.split("/").pop() ?? filePath,
    kind,
    status: kind === "untracked" ? "??" : " M",
    additions: 1,
    deletions: 0,
    isBinary: false,
    contentHash: `${filePath}:${kind}`,
    metadataSignature: `${filePath}:${kind}:meta`,
  };
}

describe("useSessionWorkspaceCache uncommitted changes for files decorations", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads and polls worktree changes while the files tab is active", async () => {
    const { result, rerender } = renderHook(
      ({ isSidePanelOpen }: { isSidePanelOpen: boolean }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen,
        }),
      { wrapper, initialProps: { isSidePanelOpen: false } },
    );

    act(() => {
      result.current.setSidePanelTab("files");
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    rerender({ isSidePanelOpen: true });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
    });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(4);
  });

  it("still loads worktree changes while the changes tab is active", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    // 默认 sidePanelTab 为 changes。
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
  });

  it("builds file and directory decoration maps from session changes", async () => {
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "decorations",
      files: [
        makeChangedFile("src/features/a.ts", "modified"),
        makeChangedFile("src/features/b.ts", "deleted"),
      ],
    });

    const { result, rerender } = renderHook(
      ({ isSidePanelOpen }: { isSidePanelOpen: boolean }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen,
        }),
      { wrapper, initialProps: { isSidePanelOpen: false } },
    );

    act(() => {
      result.current.setSidePanelTab("files");
    });
    rerender({ isSidePanelOpen: true });
    await settle();

    expect(result.current.changedFileKinds.get("src/features/a.ts")).toBe(
      "modified",
    );
    expect(result.current.changedFileKinds.get("src/features/b.ts")).toBe(
      "deleted",
    );
    expect(result.current.directoryKinds.get("src")).toBe("deleted");
    expect(result.current.directoryKinds.get("src/features")).toBe("deleted");
  });

  it("switches changes polling from 2s to 5s after leaving files and changes tabs", async () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.setSidePanelTab("files");
    });
    // files 仍属 2s 轮询档，切换不应重启；切到 issue 后降速为 5s 徽标轮询。
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);

    act(() => {
      result.current.setSidePanelTab("issue");
    });
    const base = getProjectWorktreeChangesMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(base);
    await vi.advanceTimersByTimeAsync(1);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(base + 1);
  });
});

describe("useSessionWorkspaceCache multi-diff change tab", () => {
  beforeEach(() => {
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
    readProjectWorktreeDiffMock.mockReset();
  });

  it("openCommitChanges opens multi tab labeled short hash plus subject", async () => {
    const fileA: WorkspaceCommitChangedFile = {
      filePath: "src/a.ts",
      oldPath: null,
      fileName: "a.ts",
      kind: "modified",
      status: "M",
    };
    const fileB: WorkspaceCommitChangedFile = {
      filePath: "src/b.ts",
      oldPath: null,
      fileName: "b.ts",
      kind: "added",
      status: "A",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "fullhash123456",
      shortHash: "fullhash",
      message: "feat: multi tab",
      authorName: "dev",
      committedAt: 1,
      files: [fileA, fileB],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    const diffContent: WorkspaceDiffContent = {
      filePath: "src/a.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "old",
      modifiedContent: "new",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    };
    readProjectWorktreeDiffMock.mockImplementation(async ({ filePath }) => ({
      ...diffContent,
      filePath,
    }));

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });

    expect(result.current.changeTab).toMatchObject({
      mode: "multi",
      label: "fullhash feat: multi tab",
      commitHash: "fullhash123456",
    });
    expect(result.current.activeWorkspaceTab).toBe("changes");
    expect(result.current.changeTab?.mode).toBe("multi");
    if (result.current.changeTab?.mode === "multi") {
      expect(result.current.changeTab.multiDiff.files).toHaveLength(2);
    }

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    if (result.current.changeTab?.mode === "multi") {
      expect(
        result.current.changeTab.multiDiff.files.every((f) => !f.isLoading),
      ).toBe(true);
      expect(result.current.changeTab.multiDiff.files[0]?.diff).not.toBeNull();
    }
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
  });

  it("openCommitChanges and single-file change tab are mutually exclusive", async () => {
    const changed: WorkspaceChangedFile = {
      filePath: "src/a.ts",
      oldPath: null,
      fileName: "a.ts",
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "h",
      metadataSignature: "s",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "abc123",
      shortHash: "abc123",
      message: "chore: exclusivity",
      authorName: "dev",
      committedAt: 1,
      files: [
        {
          filePath: "src/b.ts",
          oldPath: null,
          fileName: "b.ts",
          kind: "modified",
          status: "M",
        },
      ],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readProjectWorktreeDiffMock.mockResolvedValue({
      filePath: "src/a.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "o",
      modifiedContent: "n",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.openChange(changed);
    });
    expect(result.current.changeTab?.mode).toBe("file");

    await act(async () => {
      result.current.openCommitChanges(commit, "summary");
    });
    expect(result.current.changeTab?.mode).toBe("multi");
    expect(result.current.changeTab).toMatchObject({
      label: "abc123 Change Summary chore: exclusivity",
    });

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });
    expect(result.current.changeTab).toMatchObject({
      mode: "multi",
      label: "abc123 chore: exclusivity",
      multiDiff: { mode: "details" },
    });

    await act(async () => {
      result.current.openCommittedChange("abc123", {
        filePath: "src/b.ts",
        oldPath: null,
        fileName: "b.ts",
        kind: "modified",
        status: "M",
      });
    });
    expect(result.current.changeTab?.mode).toBe("file");
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.fileName).toBe("b.ts");
    }
  });

  it("openCommitChanges with summary mode shares the commit-level fetch and labels the summary tab", async () => {
    const fileA: WorkspaceCommitChangedFile = {
      filePath: "src/a.ts",
      oldPath: null,
      fileName: "a.ts",
      kind: "modified",
      status: "M",
    };
    const fileB: WorkspaceCommitChangedFile = {
      filePath: "src/b.ts",
      oldPath: null,
      fileName: "b.ts",
      kind: "added",
      status: "A",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "fullhash123456",
      shortHash: "fullhash",
      message: "feat: summary tab",
      authorName: "dev",
      committedAt: 1,
      files: [fileA, fileB],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readProjectWorktreeDiffMock.mockImplementation(async ({ filePath }) => ({
      filePath,
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "old",
      modifiedContent: "new",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    }));

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.openCommitChanges(commit, "summary");
    });

    expect(result.current.changeTab).toMatchObject({
      mode: "multi",
      label: "fullhash Change Summary feat: summary tab",
      commitHash: "fullhash123456",
    });
    expect(result.current.activeWorkspaceTab).toBe("changes");
    if (result.current.changeTab?.mode === "multi") {
      expect(result.current.changeTab.multiDiff.mode).toBe("summary");
      expect(result.current.changeTab.multiDiff.files).toHaveLength(2);
    }

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    if (result.current.changeTab?.mode === "multi") {
      expect(
        result.current.changeTab.multiDiff.files.every((f) => !f.isLoading),
      ).toBe(true);
      expect(result.current.changeTab.multiDiff.files[0]?.diff).not.toBeNull();
    }
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
  });

  it("openCommitChanges without a subject labels the summary tab with short hash and summary tag", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "abc123",
      shortHash: "abc123",
      message: "   ",
      authorName: "dev",
      committedAt: 1,
      files: [],
      isPushed: false,
      isCreatedInWorktree: false,
    };

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.openCommitChanges(commit, "summary");
    });

    expect(result.current.changeTab).toMatchObject({
      mode: "multi",
      label: "abc123 Change Summary",
    });
  });

  it("openCommitChanges keeps details tabs unchanged", async () => {
    const changed: WorkspaceChangedFile = {
      filePath: "src/a.ts",
      oldPath: null,
      fileName: "a.ts",
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "h",
      metadataSignature: "s",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "abc123",
      shortHash: "abc123",
      message: "chore: exclusivity",
      authorName: "dev",
      committedAt: 1,
      files: [
        {
          filePath: "src/b.ts",
          oldPath: null,
          fileName: "b.ts",
          kind: "modified",
          status: "M",
        },
      ],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readProjectWorktreeDiffMock.mockResolvedValue({
      filePath: "src/a.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "o",
      modifiedContent: "n",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.openChange(changed);
    });
    expect(result.current.changeTab?.mode).toBe("file");

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });
    expect(result.current.changeTab?.mode).toBe("multi");
    expect(result.current.changeTab).toMatchObject({
      label: "abc123 chore: exclusivity",
    });

    await act(async () => {
      await result.current.openCommittedChange("abc123", {
        filePath: "src/b.ts",
        oldPath: null,
        fileName: "b.ts",
        kind: "modified",
        status: "M",
      });
    });
    expect(result.current.changeTab?.mode).toBe("file");
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.fileName).toBe("b.ts");
    }
  });

  it("closing changes tab clears multi-diff residual", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "zzz",
      shortHash: "zzz",
      message: "clear me",
      authorName: "dev",
      committedAt: 1,
      files: [],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });
    expect(result.current.changeTab?.mode).toBe("multi");

    await act(async () => {
      result.current.closeWorkspaceTab("changes");
    });
    expect(result.current.changeTab).toBeNull();
    expect(result.current.activeWorkspaceTab).toBe("session");
  });
});

describe("useSessionWorkspaceCache remount persistence", () => {
  beforeEach(() => {
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
    readProjectWorktreeDiffMock.mockReset();
    readProjectWorktreeDiffMock.mockResolvedValue({
      filePath: "src/a.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "old",
      modifiedContent: "new",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    });
  });

  it("restores the opened change tab after the hook remounts", async () => {
    const changed: WorkspaceChangedFile = {
      filePath: "src/a.ts",
      oldPath: null,
      fileName: "a.ts",
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "h",
      metadataSignature: "s",
    };

    const { result, unmount } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.openChange(changed);
    });
    expect(result.current.activeWorkspaceTab).toBe("changes");
    expect(result.current.changeTab).toMatchObject({
      mode: "file",
      fileName: "a.ts",
    });

    unmount();

    const remounted = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    expect(remounted.result.current.activeWorkspaceTab).toBe("changes");
    expect(remounted.result.current.changeTab).toMatchObject({
      mode: "file",
      fileName: "a.ts",
    });
  });

  it("restores the summary-mode change tab after the hook remounts", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "abc123",
      shortHash: "abc123",
      message: "feat: summary remount",
      authorName: "dev",
      committedAt: 1,
      files: [],
      isPushed: false,
      isCreatedInWorktree: false,
    };

    const { result, unmount } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.openCommitChanges(commit, "summary");
    });

    unmount();

    const remounted = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    expect(remounted.result.current.activeWorkspaceTab).toBe("changes");
    expect(remounted.result.current.changeTab).toMatchObject({
      mode: "multi",
      label: "abc123 Change Summary feat: summary remount",
      multiDiff: { mode: "summary" },
    });
  });

  it("does not restore a change tab after the session cache is cleared", async () => {
    const changed: WorkspaceChangedFile = {
      filePath: "src/a.ts",
      oldPath: null,
      fileName: "a.ts",
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "h",
      metadataSignature: "s",
    };

    const { result, unmount } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.openChange(changed);
    });
    expect(result.current.changeTab).toMatchObject({ fileName: "a.ts" });

    unmount();
    clearSessionWorkspaceCache(1);

    const remounted = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    expect(remounted.result.current.activeWorkspaceTab).toBe("session");
    expect(remounted.result.current.changeTab).toBeNull();
  });
});

/** 单次取数往返 10s，远大于未提交变更 2s 与已提交历史 5s 的轮询间隔。 */
const SLOW_ROUND_TRIP_MS = 10_000;

type CommitHistoryPage = {
  commits: ReturnType<typeof makeCommit>[];
  signature: string;
  isWorktree: boolean;
  hasMore: boolean;
};

describe("useSessionWorkspaceCache refresh resilience", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("converges without stacking requests when the round trip outlasts the poll intervals", async () => {
    const changedFile = makeChangedFile("src/a.ts", "modified");
    const commits = [makeCommit("slow-1")];
    // 每次请求都在 10s 后才返回：轮询间隔内响应永远不可能落地。
    getProjectWorktreeChangesMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          window.setTimeout(
            () => resolve({ files: [changedFile], signature: "sig-changes" }),
            SLOW_ROUND_TRIP_MS,
          );
        }),
    );
    getProjectWorktreeCommitHistoryMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          window.setTimeout(
            () =>
              resolve({
                commits,
                signature: "sig-commits",
                isWorktree: false,
                hasMore: false,
              }),
            SLOW_ROUND_TRIP_MS,
          );
        }),
    );

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    // 无展示数据的首拉进加载态。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.isChangesLoading).toBe(true);
    expect(result.current.isCommitHistoryLoading).toBe(true);

    // 首个响应落地前经过两个 2s tick 与一个 5s tick：在途请求直接跳过，不发起也不作废。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
    expect(result.current.isChangesLoading).toBe(true);
    expect(result.current.isCommitHistoryLoading).toBe(true);

    // 10s 后首个响应落地：加载态收口，数据展示。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_ROUND_TRIP_MS);
    });
    expect(result.current.isChangesLoading).toBe(false);
    expect(result.current.isCommitHistoryLoading).toBe(false);
    expect(result.current.changes).toEqual([changedFile]);
    expect(result.current.commitHistory).toEqual(commits);

    // 已有展示数据后的后台轮询刷新不进加载态（哪怕响应仍然比轮询慢）。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_ROUND_TRIP_MS);
    });
    expect(result.current.isChangesLoading).toBe(false);
    expect(result.current.isCommitHistoryLoading).toBe(false);
    expect(result.current.commitHistory).toEqual(commits);

    // 继续跑到 46s：随 tick 线性堆叠会到 20 次以上；收敛后只随响应落地次数增长。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(getProjectWorktreeChangesMock.mock.calls.length).toBeLessThanOrEqual(
      6,
    );
    expect(
      getProjectWorktreeCommitHistoryMock.mock.calls.length,
    ).toBeLessThanOrEqual(6);
    expect(result.current.isChangesLoading).toBe(false);
    expect(result.current.isCommitHistoryLoading).toBe(false);
    expect(result.current.commitHistory).toEqual(commits);
  });

  it("does not flash loading while refreshing a commit history that already has commits", async () => {
    const commits = [makeCommit("existing-1")];
    let resolveRefresh: ((page: CommitHistoryPage) => void) | undefined;
    getProjectWorktreeCommitHistoryMock
      .mockResolvedValueOnce({
        commits,
        signature: "sig-existing",
        isWorktree: false,
        hasMore: false,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve;
          }),
      );

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(result.current.commitHistory).toEqual(commits);
    expect(result.current.isCommitHistoryLoading).toBe(false);

    // 5s tick 进入慢刷新：已有展示数据，不进加载态、不覆盖列表。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);
    expect(result.current.isCommitHistoryLoading).toBe(false);
    expect(result.current.commitHistory).toEqual(commits);

    await act(async () => {
      resolveRefresh?.({
        commits: [...commits, makeCommit("existing-2")],
        signature: "sig-existing-2",
        isWorktree: false,
        hasMore: false,
      });
      await Promise.resolve();
    });
    expect(result.current.commitHistory).toHaveLength(2);
    expect(result.current.isCommitHistoryLoading).toBe(false);
  });

  it("deduplicates repeated refreshes while the first request is still in flight", async () => {
    const changedFile = makeChangedFile("src/dedup.ts", "modified");
    const commits = [makeCommit("dedup-1")];
    let resolveChanges:
      | ((page: { files: WorkspaceChangedFile[]; signature: string }) => void)
      | undefined;
    let resolveHistory: ((page: CommitHistoryPage) => void) | undefined;
    getProjectWorktreeChangesMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveChanges = resolve;
        }),
    );
    getProjectWorktreeCommitHistoryMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    // 挂载首拉仍在途：重复点击刷新不再发起并发请求。
    act(() => {
      void result.current.refreshChanges();
      void result.current.refreshChanges();
      void result.current.refreshCommitHistory();
      void result.current.refreshCommitHistory();
    });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveChanges?.({ files: [changedFile], signature: "sig-changes" });
      resolveHistory?.({
        commits,
        signature: "sig-commits",
        isWorktree: false,
        hasMore: false,
      });
      await Promise.resolve();
    });
    await settle();
    expect(result.current.changes).toEqual([changedFile]);
    expect(result.current.commitHistory).toEqual(commits);
    expect(result.current.isChangesLoading).toBe(false);
    expect(result.current.isCommitHistoryLoading).toBe(false);
  });

  it("does not start a concurrent request when the hook remounts while a request is in flight", async () => {
    const commits = [makeCommit("remount-1")];
    let resolveFirst: ((page: CommitHistoryPage) => void) | undefined;
    getProjectWorktreeCommitHistoryMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue({
        commits,
        signature: "sig-remount",
        isWorktree: false,
        hasMore: false,
      });

    const first = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    // 卸载重挂载复用同一份会话缓存与在途登记：在途请求未结算前不并发发起。
    first.unmount();
    const second = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
    expect(second.result.current.isCommitHistoryLoading).toBe(true);
    expect(second.result.current.commitHistory).toEqual([]);

    // 旧实例的响应写入 module-level 会话缓存；重挂载后的下一次轮询渲染出来。
    await act(async () => {
      resolveFirst?.({
        commits,
        signature: "sig-remount",
        isWorktree: false,
        hasMore: false,
      });
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);
    expect(second.result.current.commitHistory).toEqual(commits);
    expect(second.result.current.isCommitHistoryLoading).toBe(false);
  });

  it("keeps the previous session's late response out of the newly selected session", async () => {
    const firstSessionFile = makeChangedFile("src/one.ts", "modified");
    const secondSessionFile = makeChangedFile("src/two.ts", "modified");
    let resolveFirstSession:
      | ((page: { files: WorkspaceChangedFile[]; signature: string }) => void)
      | undefined;
    getProjectWorktreeChangesMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstSession = resolve;
          }),
      )
      .mockResolvedValueOnce({
        signature: "session-2",
        files: [secondSessionFile],
      });

    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId,
          isSidePanelOpen: true,
        }),
      { wrapper, initialProps: { sessionId: 1 } },
    );
    await settle();
    expect(result.current.changes).toEqual([]);

    // 切到另一个会话：新会话按自己的会话缓存取数，进入加载态后展示自己的数据。
    rerender({ sessionId: 2 });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    expect(result.current.isChangesLoading).toBe(false);
    expect(result.current.changes).toEqual([secondSessionFile]);

    // 旧会话的迟到响应不得写入新会话（各会话的在途登记与缓存互相隔离）。
    await act(async () => {
      resolveFirstSession?.({
        signature: "session-1",
        files: [firstSessionFile],
      });
      await Promise.resolve();
    });
    await settle();
    expect(result.current.changes).toEqual([secondSessionFile]);
  });

  it("does not preempt an in-flight load-more with a background refresh", async () => {
    const page1 = Array.from({ length: 50 }, (_, index) =>
      makeCommit(`lm-${index}`),
    );
    let resolveLoadMore: ((page: CommitHistoryPage) => void) | undefined;
    getProjectWorktreeCommitHistoryMock
      .mockResolvedValueOnce({
        commits: page1,
        signature: "sig-1",
        isWorktree: false,
        hasMore: true,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLoadMore = resolve;
          }),
      )
      .mockResolvedValue({
        commits: page1,
        signature: "sig-2",
        isWorktree: false,
        hasMore: true,
      });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(result.current.commitHistory).toHaveLength(50);

    act(() => {
      void result.current.loadMoreCommitHistory();
    });
    await settle();
    expect(result.current.isLoadingMoreCommitHistory).toBe(true);

    // load-more 在途时 5s tick 与手动刷新都被跳过：不抢占在途请求。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    act(() => {
      void result.current.refreshCommitHistory();
    });
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);
    expect(result.current.isLoadingMoreCommitHistory).toBe(true);
    expect(result.current.isCommitHistoryLoading).toBe(false);

    // load-more 正常落地：追加页、收口 load-more 加载态。
    await act(async () => {
      resolveLoadMore?.({
        commits: [makeCommit("lm-page-2")],
        signature: "sig-page-2",
        isWorktree: false,
        hasMore: false,
      });
      await Promise.resolve();
    });
    await settle();
    expect(result.current.isLoadingMoreCommitHistory).toBe(false);
    expect(result.current.commitHistory).toHaveLength(51);
    expect(
      result.current.commitHistory.some(
        (commit) => commit.hash === "lm-page-2",
      ),
    ).toBe(true);

    // 结算之后同资源可再次发起：整窗刷新按当前整窗条数取数。
    act(() => {
      void result.current.refreshCommitHistory();
    });
    await settle();
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 1,
      limit: 51,
      offset: 0,
    });
  });
});

/** 会话列表变更事件的失效去抖窗口（与源码常量同值）。 */
const SESSION_LIST_EVENT_DEBOUNCE_MS = 500;

function dispatchSessionListChanged(payload: AgentSessionListChangedEvent) {
  eventMocks.listeners
    .filter((listener) => listener.eventName === "agent-session-list-changed")
    .forEach((listener) => {
      listener.callback({ payload });
    });
}

describe("useSessionWorkspaceCache session list event invalidation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    eventMocks.listeners = [];
    eventMocks.unlisten.mockReset();
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("invalidates uncommitted changes and committed history after a debounced event for this session", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    dispatchSessionListChanged({
      projectId: 1,
      sessionId: 1,
      reason: "turn-ended",
    });

    // 去抖窗口内不刷新：一次回合开始 / 结束会连发多条会话列表变更事件。
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS - 1);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);
  });

  it("treats a project-level event without sessionId as hitting this session", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    dispatchSessionListChanged({
      projectId: 1,
      sessionId: null,
      reason: "updated",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS);
    await settle();

    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);
  });

  it("ignores events for other sessions and other projects", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    // 两次推进合计仍短于 2s 轮询间隔，计数只反映事件路径。
    dispatchSessionListChanged({
      projectId: 1,
      sessionId: 999,
      reason: "turn-ended",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS + 100);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);

    dispatchSessionListChanged({
      projectId: 999,
      sessionId: 1,
      reason: "turn-ended",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS + 100);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(1);
  });

  it("merges a burst of events into a single invalidation", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();

    for (let index = 0; index < 3; index += 1) {
      dispatchSessionListChanged({
        projectId: 1,
        sessionId: 1,
        reason: "turn-running",
      });
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS);
    await settle();

    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    expect(getProjectWorktreeCommitHistoryMock).toHaveBeenCalledTimes(2);
  });

  it("defers the invalidation instead of stacking when a changes request is already in flight", async () => {
    let resolveFirstChanges:
      | ((value: { files: WorkspaceChangedFile[]; signature: string }) => void)
      | undefined;
    getProjectWorktreeChangesMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstChanges = resolve;
        }),
    );

    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    dispatchSessionListChanged({
      projectId: 1,
      sessionId: 1,
      reason: "turn-ended",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS);
    // 在途：不叠加上第二次请求。
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    // 在途请求结算后补一次刷新，失效不丢失。
    await act(async () => {
      resolveFirstChanges?.({ files: [], signature: "sig-late" });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
  });

  it("drops the deferred invalidation when workspace becomes invisible before the in-flight request settles", async () => {
    let resolveFirst!: (v: {
      files: WorkspaceChangedFile[];
      signature: string;
    }) => void;
    getProjectWorktreeChangesMock.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveFirst = r;
        }),
    );

    const { rerender } = renderHook(
      ({ isWorkspaceVisible }: { isWorkspaceVisible: boolean }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
          isWorkspaceVisible,
        }),
      { initialProps: { isWorkspaceVisible: true }, wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    dispatchSessionListChanged({
      projectId: 1,
      sessionId: 1,
      reason: "turn-ended",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    rerender({ isWorkspaceVisible: false });
    await settle();
    act(() => resolveFirst({ files: [], signature: "sig-workspace-hidden" }));
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the uncommitted-changes invalidation when the committed panel is collapsed mid-flight", async () => {
    let resolveFirstChanges:
      | ((value: { files: WorkspaceChangedFile[]; signature: string }) => void)
      | undefined;
    getProjectWorktreeChangesMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstChanges = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    dispatchSessionListChanged({
      projectId: 1,
      sessionId: 1,
      reason: "turn-ended",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS);
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    // 收起「已提交」面板：只作废已提交历史的补刷新，未提交变更仍要看在途请求的结算。
    act(() => {
      result.current.toggleCommittedChangesExpanded();
    });
    await settle();

    await act(async () => {
      resolveFirstChanges?.({ files: [], signature: "sig-late" });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
  });

  it("drops the deferred invalidation when the session switches before the in-flight request settles", async () => {
    let resolveFirstChanges:
      | ((value: { files: WorkspaceChangedFile[]; signature: string }) => void)
      | undefined;
    getProjectWorktreeChangesMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstChanges = resolve;
        }),
    );

    const { rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId,
          isSidePanelOpen: true,
        }),
      { initialProps: { sessionId: 1 }, wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    dispatchSessionListChanged({
      projectId: 1,
      sessionId: 1,
      reason: "turn-ended",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS);

    // 切到另一个会话：新会话自己走首拉，旧会话的补刷新作废。
    rerender({ sessionId: 2 });
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 2,
    });
    const callsAfterSwitch = getProjectWorktreeChangesMock.mock.calls.length;

    await act(async () => {
      resolveFirstChanges?.({ files: [], signature: "sig-old-session" });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProjectWorktreeChangesMock.mock.calls.length).toBe(
      callsAfterSwitch,
    );
  });

  it("invalidates uncommitted changes but not commit history while the side panel is closed", async () => {
    renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: false,
        }),
      { wrapper },
    );
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);

    dispatchSessionListChanged({
      projectId: 1,
      sessionId: 1,
      reason: "turn-ended",
    });
    await vi.advanceTimersByTimeAsync(SESSION_LIST_EVENT_DEBOUNCE_MS * 2);

    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(2);
    expect(getProjectWorktreeCommitHistoryMock).not.toHaveBeenCalled();
  });
});

describe("useSessionWorkspaceCache openFilePathForSession", () => {
  beforeEach(() => {
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
    readProjectWorktreeFileMock.mockReset();
    statProjectWorktreeFileMock.mockReset();
    statProjectWorktreeFileMock.mockImplementation(async (input) => ({
      filePath: input.filePath,
      sizeBytes: 19,
      modifiedAt: null,
    }));
    readSharedProjectWorktreeFileMock.mockReset();
  });

  it("按目标 sessionId 打开工作区相对路径并写入 fileTab 内容", async () => {
    readProjectWorktreeFileMock.mockResolvedValue({
      filePath: "src/app/a.ts",
      language: "typescript",
      content: "export const a = 1;",
      modifiedAt: null,
      sizeBytes: 19,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    // 目标 session 与 hook 当前 session 不同：证明用的是入参而不是闭包里的 sessionId。
    act(() => {
      result.current.openFilePathForSession(2, "src/app/a.ts");
    });
    await settle();

    expect(readProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 2,
      filePath: "src/app/a.ts",
    });
    expect(result.current.getWorkspaceTabState(2)).toMatchObject({
      activeWorkspaceTab: "file",
      fileTab: {
        fileName: "a.ts",
        filePath: "src/app/a.ts",
        content: { content: "export const a = 1;" },
        isLoading: false,
        errorMessage: null,
      },
    });
  });

  it("读取失败时在 fileTab 写入侧栏既有错误态", async () => {
    readProjectWorktreeFileMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "file outside workspace",
    });

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 1,
          isSidePanelOpen: true,
        }),
      { wrapper },
    );

    act(() => {
      result.current.openFilePathForSession(1, "src/app/missing.ts");
    });
    await settle();

    const fileTab = result.current.getWorkspaceTabState(1).fileTab;
    expect(fileTab).toMatchObject({
      filePath: "src/app/missing.ts",
      content: null,
      isLoading: false,
    });
    expect(fileTab?.errorMessage).toBe("file outside workspace");
  });
});

describe("useSessionWorkspaceCache active file refresh", () => {
  const FILE_PATH = "src/app/a.ts";
  const OTHER_FILE_PATH = "src/app/b.ts";

  let diskFiles: Map<string, WorkspaceFileContent>;

  function missingFileError(filePath: string) {
    return {
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: `cannot read ${filePath}`,
    };
  }

  function contentFor(
    filePath: string,
    overrides: Partial<WorkspaceFileContent> = {},
  ): WorkspaceFileContent {
    return {
      filePath,
      language: "typescript",
      content: `// ${filePath}\n`,
      modifiedAt: 1,
      sizeBytes: 20,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
      ...overrides,
    };
  }

  function writeDiskFile(
    filePath: string,
    overrides: Partial<WorkspaceFileContent> = {},
  ): WorkspaceFileContent {
    const content = contentFor(filePath, overrides);
    diskFiles.set(filePath, content);
    return content;
  }

  function renderSessionCache(
    initialProps: {
      projectId: number;
      sessionId: number | null;
      isSidePanelOpen: boolean;
      isWorkspaceVisible?: boolean;
    } = { projectId: 1, sessionId: 1, isSidePanelOpen: true },
  ) {
    return renderHook(
      (props: {
        projectId: number;
        sessionId: number | null;
        isSidePanelOpen: boolean;
        isWorkspaceVisible?: boolean;
      }) => useSessionWorkspaceCache(props),
      { initialProps, wrapper },
    );
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    await settle();
  }

  async function openFile(
    result: ReturnType<typeof renderSessionCache>["result"],
    filePath: string,
    sessionId = 1,
  ): Promise<void> {
    act(() => {
      result.current.openFilePathForSession(sessionId, filePath);
    });
    await settle();
    // 首轮 stat 只建立基线。
    await advance(0);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    resetActiveFileRefreshStateForTests();
    diskFiles = new Map();

    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });

    readProjectWorktreeFileMock.mockReset();
    readProjectWorktreeFileMock.mockImplementation(async ({ filePath }) => {
      const content = diskFiles.get(filePath);
      if (!content) {
        throw missingFileError(filePath);
      }
      return content;
    });
    readSharedProjectWorktreeFileMock.mockReset();
    readSharedProjectWorktreeFileMock.mockImplementation(
      async ({ filePath }) => {
        const content = diskFiles.get(filePath);
        if (!content) {
          throw missingFileError(filePath);
        }
        return content;
      },
    );
    statProjectWorktreeFileMock.mockReset();
    statProjectWorktreeFileMock.mockImplementation(async ({ filePath }) => {
      const content = diskFiles.get(filePath);
      if (!content) {
        throw missingFileError(filePath);
      }
      return {
        filePath,
        sizeBytes: content.sizeBytes,
        modifiedAt: content.modifiedAt,
      };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("E1 文件 Tab 可见时按 3000ms 检测当前 fileTab，请求形状为 sessionId + filePath", async () => {
    writeDiskFile(FILE_PATH);
    const { result } = renderSessionCache();
    await openFile(result, FILE_PATH);

    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      filePath: FILE_PATH,
    });
    expect(statProjectWorktreeFileMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "workspacePath",
    );

    statProjectWorktreeFileMock.mockClear();
    await advance(2999);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
  });

  it("E2 签名变化时静默更新 fileTab.content，不进入加载态", async () => {
    writeDiskFile(FILE_PATH);
    const { result } = renderSessionCache();
    await openFile(result, FILE_PATH);
    expect(result.current.fileTab?.content?.content).toBe(`// ${FILE_PATH}\n`);

    const updated = writeDiskFile(FILE_PATH, {
      content: "export const value = 2;\n",
      sizeBytes: 25,
      modifiedAt: 2,
    });
    readSharedProjectWorktreeFileMock.mockClear();
    await advance(3000);

    expect(readSharedProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readSharedProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      filePath: FILE_PATH,
    });
    expect(result.current.fileTab?.content).toEqual(updated);
    expect(result.current.fileTab?.isLoading).toBe(false);
    // 打开流程只读一次；变化刷新走共享 hook 的静默读取，不经过打开流程。
    expect(readProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
  });

  it("E3 切到其它 workspace Tab 后停止检测，切回文件 Tab 按去抖补检", async () => {
    writeDiskFile(FILE_PATH);
    const { result } = renderSessionCache();
    await openFile(result, FILE_PATH);

    for (const tab of [
      "session",
      "changes",
      "terminal:1",
      "browser:1",
    ] as const) {
      act(() => {
        result.current.selectWorkspaceTab(tab);
      });
      statProjectWorktreeFileMock.mockClear();
      await advance(30_000);
      expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

      act(() => {
        result.current.selectWorkspaceTab("file");
      });
      await advance(0);
      expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    }
  });

  it("E3b 侧栏关闭且工作区可见时（含默认省略 isWorkspaceVisible）仍按 3000ms 检测并在签名变化时更新 fileTab.content", async () => {
    writeDiskFile(FILE_PATH);
    const { result, rerender } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
    });
    await openFile(result, FILE_PATH);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);

    const updated = writeDiskFile(FILE_PATH, {
      content: "export const refreshedWhileSidePanelClosed = true;\n",
      sizeBytes: 50,
      modifiedAt: 2,
    });
    statProjectWorktreeFileMock.mockClear();
    readSharedProjectWorktreeFileMock.mockClear();

    await advance(2999);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readSharedProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(result.current.fileTab?.content).toEqual(updated);
    expect(result.current.fileTab?.isLoading).toBe(false);

    // 显式传入 isWorkspaceVisible: true 时行为一致。
    const updatedAgain = writeDiskFile(FILE_PATH, {
      content: "export const refreshedExplicitVisible = true;\n",
      sizeBytes: 46,
      modifiedAt: 3,
    });
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    statProjectWorktreeFileMock.mockClear();
    readSharedProjectWorktreeFileMock.mockClear();

    await advance(3000);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readSharedProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(result.current.fileTab?.content).toEqual(updatedAgain);
  });

  it("E3c 工作区不可见时暂停检测，恢复可见按 3000ms 去抖补检（不足 3 秒等剩余，满 3 秒立即检）", async () => {
    writeDiskFile(FILE_PATH);
    const { result, rerender } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await openFile(result, FILE_PATH);

    // 不可见 1500ms：期间不触发 stat；恢复可见时未满 3000ms，等待剩余 1500ms 才触发。
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    statProjectWorktreeFileMock.mockClear();
    await advance(1500);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await advance(0);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1499);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);

    // 不可见超过 3000ms：期间不触发 stat；恢复可见时立即补检。
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    statProjectWorktreeFileMock.mockClear();
    await advance(30_000);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await advance(0);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
  });

  it("E4 文件删除时清空正文并写既有错误态，恢复可读后自动读回", async () => {
    writeDiskFile(FILE_PATH);
    const { result } = renderSessionCache();
    await openFile(result, FILE_PATH);

    diskFiles.delete(FILE_PATH);
    await advance(3000);
    expect(result.current.fileTab).toMatchObject({
      filePath: FILE_PATH,
      content: null,
      isLoading: false,
      errorMessage: `cannot read ${FILE_PATH}`,
    });

    const restored = writeDiskFile(FILE_PATH, {
      content: "restored\n",
      sizeBytes: 9,
      modifiedAt: 3,
    });
    readSharedProjectWorktreeFileMock.mockClear();
    await advance(3000);

    expect(readSharedProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(result.current.fileTab?.content).toEqual(restored);
    expect(result.current.fileTab?.errorMessage).toBeNull();
    expect(result.current.fileTab?.isLoading).toBe(false);
  });

  it("E5 签名未变时不读取正文、不替换 content 引用", async () => {
    writeDiskFile(FILE_PATH);
    const { result } = renderSessionCache();
    await openFile(result, FILE_PATH);
    const contentBefore = result.current.fileTab?.content;

    readSharedProjectWorktreeFileMock.mockClear();
    await advance(3000);

    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(2);
    expect(readSharedProjectWorktreeFileMock).not.toHaveBeenCalled();
    expect(result.current.fileTab?.content).toBe(contentBefore);
  });

  it("B1 切回 3 秒内检测过的文件时等待剩余去抖", async () => {
    writeDiskFile(FILE_PATH);
    writeDiskFile(OTHER_FILE_PATH);
    const { result } = renderSessionCache();
    await openFile(result, FILE_PATH);

    await advance(2000);
    await openFile(result, OTHER_FILE_PATH);
    statProjectWorktreeFileMock.mockClear();

    await openFile(result, FILE_PATH);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1000);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
  });

  it("B2 切回距上次检测已满 3 秒的文件时立即检测", async () => {
    writeDiskFile(FILE_PATH);
    writeDiskFile(OTHER_FILE_PATH);
    const { result } = renderSessionCache();
    await openFile(result, FILE_PATH);

    await advance(1000);
    await openFile(result, OTHER_FILE_PATH);
    await advance(2001);
    statProjectWorktreeFileMock.mockClear();

    await openFile(result, FILE_PATH);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
  });

  it("B3 不同 Session 的相同文件路径检测状态互不串用", async () => {
    writeDiskFile(FILE_PATH);
    const { result, rerender } = renderSessionCache();
    await openFile(result, FILE_PATH, 1);

    await advance(1000);
    rerender({ projectId: 1, sessionId: 2, isSidePanelOpen: true });
    await openFile(result, FILE_PATH, 2);
    expect(statProjectWorktreeFileMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 2,
      filePath: FILE_PATH,
    });

    statProjectWorktreeFileMock.mockClear();
    rerender({ projectId: 1, sessionId: 1, isSidePanelOpen: true });
    await advance(0);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(2000);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(statProjectWorktreeFileMock.mock.calls[0]?.[0]).toMatchObject({
      projectId: 1,
      sessionId: 1,
      filePath: FILE_PATH,
    });
  });
});

describe("useSessionWorkspaceCache active change refresh", () => {
  const FILE_PATH = "src/app.ts";
  const OTHER_FILE_PATH = "src/other.ts";

  let diskStats: Map<string, { sizeBytes: number; modifiedAt: number }>;
  let diskDiffs: Map<string, WorkspaceDiffContent>;
  let originalVisibilityDescriptor: PropertyDescriptor | undefined;

  function makeChangedFile(
    filePath: string,
    overrides: Partial<WorkspaceChangedFile> = {},
  ): WorkspaceChangedFile {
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
      contentHash: "h1",
      metadataSignature: "s1",
      ...overrides,
    };
  }

  function makeDiff(
    filePath: string,
    overrides: Partial<WorkspaceDiffContent> = {},
  ): WorkspaceDiffContent {
    return {
      filePath,
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "export const value = 0;\n",
      modifiedContent: "export const value = 1;\n",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
      ...overrides,
    };
  }

  function setWindowFocused(focused: boolean): void {
    act(() => {
      for (const listener of [...windowMocks.focusListeners]) {
        listener({ payload: focused });
      }
    });
  }

  function setDocumentVisibility(state: DocumentVisibilityState): void {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }

  function renderSessionCache(
    initialProps: {
      projectId: number;
      sessionId: number | null;
      isSidePanelOpen: boolean;
      isWorkspaceVisible?: boolean;
    } = { projectId: 1, sessionId: 1, isSidePanelOpen: false },
  ) {
    return renderHook(
      (props: {
        projectId: number;
        sessionId: number | null;
        isSidePanelOpen: boolean;
        isWorkspaceVisible?: boolean;
      }) => useSessionWorkspaceCache(props),
      { initialProps, wrapper },
    );
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    await settle();
  }

  async function openUncommittedChange(
    result: ReturnType<typeof renderSessionCache>["result"],
    filePath: string = FILE_PATH,
    overrides: Partial<WorkspaceChangedFile> = {},
  ): Promise<void> {
    await act(async () => {
      await result.current.openChange(makeChangedFile(filePath, overrides));
    });
    // 首轮 stat 建立基线。
    await advance(0);
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    resetSessionChangeRefreshStateForTests();
    originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    windowMocks.focusListeners.clear();
    windowMocks.isFocused.mockReset();
    windowMocks.isFocused.mockResolvedValue(true);

    diskStats = new Map();
    diskDiffs = new Map();

    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-initial",
      files: [makeChangedFile(FILE_PATH)],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
    readProjectWorktreeDiffMock.mockReset();
    readProjectWorktreeDiffMock.mockImplementation(async ({ filePath }) => {
      const diff = diskDiffs.get(filePath);
      if (!diff) {
        throw {
          code: "AGENT_SESSION_VALIDATION_FAILED",
          reason: "fileNoUncommittedChanges",
          message: `no uncommitted diff for ${filePath}`,
        };
      }
      return diff;
    });
    statProjectWorktreeFileMock.mockReset();
    statProjectWorktreeFileMock.mockImplementation(async ({ filePath }) => {
      const stat = diskStats.get(filePath);
      if (!stat) {
        throw {
          code: "AGENT_SESSION_VALIDATION_FAILED",
          reason: "workspaceFileReadFailed",
          message: `cannot stat ${filePath}`,
        };
      }
      return {
        filePath,
        sizeBytes: stat.sizeBytes,
        modifiedAt: stat.modifiedAt,
      };
    });
  });

  afterEach(() => {
    if (originalVisibilityDescriptor) {
      Object.defineProperty(
        document,
        "visibilityState",
        originalVisibilityDescriptor,
      );
    } else {
      delete (document as { visibilityState?: DocumentVisibilityState })
        .visibilityState;
    }
    vi.useRealTimers();
  });

  it("AC-5 未提交单文件变更在侧栏关闭与打开时均按 3000ms 检测磁盘签名并静默更新 changeTab.diff", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result, rerender } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });

    await openUncommittedChange(result, FILE_PATH);

    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      filePath: FILE_PATH,
    });
    expect(statProjectWorktreeFileMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "workspacePath",
    );
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    const updatedDiffV2 = makeDiff(FILE_PATH, {
      modifiedContent: "export const value = 2;\n",
    });
    const pendingDiffV2 = deferred<WorkspaceDiffContent>();
    diskStats.set(FILE_PATH, { sizeBytes: 25, modifiedAt: 2 });
    readProjectWorktreeDiffMock.mockReturnValueOnce(pendingDiffV2.promise);
    statProjectWorktreeFileMock.mockClear();
    readProjectWorktreeDiffMock.mockClear();

    await advance(2999);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      filePath: FILE_PATH,
    });
    // 后台刷新在途时保持静默，不闪加载态。
    expect(result.current.changeTab?.mode).toBe("file");
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.isLoading).toBe(false);
    }

    await act(async () => {
      pendingDiffV2.resolve(updatedDiffV2);
      await pendingDiffV2.promise;
    });
    await settle();

    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(updatedDiffV2);
      expect(result.current.changeTab.isLoading).toBe(false);
    }

    // 侧栏打开时同样按 3000ms 静默刷新。
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: true,
      isWorkspaceVisible: true,
    });
    const updatedDiffV3 = makeDiff(FILE_PATH, {
      modifiedContent: "export const value = 3;\n",
    });
    diskStats.set(FILE_PATH, { sizeBytes: 26, modifiedAt: 3 });
    diskDiffs.set(FILE_PATH, updatedDiffV3);
    statProjectWorktreeFileMock.mockClear();
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(updatedDiffV3);
      expect(result.current.changeTab.isLoading).toBe(false);
    }
  });

  it("AC-5 签名未变时不调用 readProjectWorktreeDiff 且不替换 changeTab.diff 引用", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result } = renderSessionCache();
    await openUncommittedChange(result, FILE_PATH);

    const diffBefore =
      result.current.changeTab?.mode === "file"
        ? result.current.changeTab.diff
        : null;
    expect(diffBefore).not.toBeNull();

    readProjectWorktreeDiffMock.mockClear();
    await advance(3000);

    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(2);
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toBe(diffBefore);
    }
  });

  it("AC-5 反例：已提交单文件变更与多文件提交变更推进 30000ms 均不调用 stat 与 readDiff", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: true,
      isWorkspaceVisible: true,
    });

    await act(async () => {
      await result.current.openCommittedChange("abc1234", {
        filePath: FILE_PATH,
        oldPath: null,
        fileName: "app.ts",
        kind: "modified",
        status: "M",
      });
    });
    await settle();

    statProjectWorktreeFileMock.mockClear();
    readProjectWorktreeDiffMock.mockClear();
    await advance(30_000);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();

    const commit: WorkspaceCommitRecord = {
      hash: "abc123456789",
      shortHash: "abc1234",
      message: "feat: multi diff",
      authorName: "dev",
      committedAt: 1,
      files: [
        {
          filePath: FILE_PATH,
          oldPath: null,
          fileName: "app.ts",
          kind: "modified",
          status: "M",
        },
      ],
      isPushed: false,
      isCreatedInWorktree: false,
    };

    for (const mode of ["details", "summary"] as const) {
      await act(async () => {
        result.current.openCommitChanges(commit, mode);
      });
      await settle();

      statProjectWorktreeFileMock.mockClear();
      readProjectWorktreeDiffMock.mockClear();
      await advance(30_000);
      expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();
      expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();
    }
  });

  it("AC-6 切到其它 workspace Tab 时暂停检测，切回按 3000ms 去抖补检", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result } = renderSessionCache();
    await openUncommittedChange(result, FILE_PATH);

    for (const tab of ["session", "file", "terminal:1", "browser:1"] as const) {
      act(() => {
        result.current.selectWorkspaceTab(tab);
      });
      statProjectWorktreeFileMock.mockClear();
      await advance(30_000);
      expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

      act(() => {
        result.current.selectWorkspaceTab("changes");
      });
      await advance(0);
      expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    }

    // 切走不足 3000ms 后切回：等待剩余时间才检测。
    act(() => {
      result.current.selectWorkspaceTab("session");
    });
    statProjectWorktreeFileMock.mockClear();
    await advance(1500);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    act(() => {
      result.current.selectWorkspaceTab("changes");
    });
    await advance(0);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1499);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
  });

  it("AC-6 isWorkspaceVisible 为 false、窗口失焦或文档隐藏时暂停检测，恢复可见按去抖补检", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result, rerender } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await openUncommittedChange(result, FILE_PATH);

    // 工作区不可见 1500ms -> 恢复后等剩余 1500ms。
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    statProjectWorktreeFileMock.mockClear();
    await advance(1500);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await advance(0);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();
    await advance(1499);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();
    await advance(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);

    // 窗口失焦 30000ms -> 暂停，重新聚焦立即检测。
    setWindowFocused(false);
    statProjectWorktreeFileMock.mockClear();
    await advance(30_000);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    setWindowFocused(true);
    await advance(0);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);

    // 文档隐藏 30000ms -> 暂停，恢复可见立即检测。
    setDocumentVisibility("hidden");
    statProjectWorktreeFileMock.mockClear();
    await advance(30_000);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    setDocumentVisibility("visible");
    await advance(0);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
  });

  it("AC-6 不同 sessionId 的同路径检测状态互不串用", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result, rerender } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await openUncommittedChange(result, FILE_PATH);
    expect(statProjectWorktreeFileMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 1,
      filePath: FILE_PATH,
    });

    await advance(1000);
    rerender({
      projectId: 1,
      sessionId: 2,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await openUncommittedChange(result, FILE_PATH);
    expect(statProjectWorktreeFileMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 2,
      filePath: FILE_PATH,
    });

    // 切回 session 1：距上次检测已过去 1000ms，等待剩余 2000ms。
    statProjectWorktreeFileMock.mockClear();
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await advance(0);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1999);
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    await advance(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      filePath: FILE_PATH,
    });
  });

  it("AC-6 同一路径检测在途时不叠加并发 stat 或 readDiff 请求", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result, rerender } = renderSessionCache();
    await openUncommittedChange(result, FILE_PATH);

    const pendingStat = deferred<{
      filePath: string;
      sizeBytes: number;
      modifiedAt: number;
    }>();
    statProjectWorktreeFileMock.mockClear();
    statProjectWorktreeFileMock.mockReturnValueOnce(pendingStat.promise);

    await advance(3000);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);

    // 在途期间推进超过 3000ms 并反复切回：不叠加第二个并发 stat。
    await advance(9000);
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await advance(0);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingStat.resolve({
        filePath: FILE_PATH,
        sizeBytes: 24,
        modifiedAt: 1,
      });
      await pendingStat.promise;
    });
    await settle();
  });

  it("AC-7 readProjectWorktreeDiff 在途时切走 Tab / 隐藏 / 失焦 / 卸载，不提交新签名也不落地旧响应，恢复后重新检测并交付最新 diff", async () => {
    const initialDiff = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 1;\n",
    });
    diskStats.set(FILE_PATH, { sizeBytes: 20, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, initialDiff);

    const { result, rerender, unmount } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await openUncommittedChange(result, FILE_PATH);

    // 场景 1：readDiff 在途时切走 Tab
    const staleDiff1 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'stale-tab';\n",
    });
    const latestDiff1 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'latest-tab';\n",
    });
    const pending1 = deferred<WorkspaceDiffContent>();
    diskStats.set(FILE_PATH, { sizeBytes: 21, modifiedAt: 2 });
    diskDiffs.set(FILE_PATH, latestDiff1);
    readProjectWorktreeDiffMock.mockClear();
    readProjectWorktreeDiffMock.mockReturnValueOnce(pending1.promise);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.selectWorkspaceTab("session");
    });
    await act(async () => {
      pending1.resolve(staleDiff1);
      await pending1.promise;
    });
    await settle();
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(initialDiff);
    }

    act(() => {
      result.current.selectWorkspaceTab("changes");
    });
    await advance(0);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(latestDiff1);
    }

    // 场景 2：readDiff 在途时文档隐藏
    const staleDiff2 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'stale-hidden';\n",
    });
    const latestDiff2 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'latest-hidden';\n",
    });
    const pending2 = deferred<WorkspaceDiffContent>();
    diskStats.set(FILE_PATH, { sizeBytes: 22, modifiedAt: 3 });
    diskDiffs.set(FILE_PATH, latestDiff2);
    readProjectWorktreeDiffMock.mockClear();
    readProjectWorktreeDiffMock.mockReturnValueOnce(pending2.promise);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    setDocumentVisibility("hidden");
    await act(async () => {
      pending2.resolve(staleDiff2);
      await pending2.promise;
    });
    await settle();
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(latestDiff1);
    }

    setDocumentVisibility("visible");
    await advance(0);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(latestDiff2);
    }

    // 场景 3：readDiff 在途时窗口失焦
    const staleDiff3 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'stale-blur';\n",
    });
    const latestDiff3 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'latest-blur';\n",
    });
    const pending3 = deferred<WorkspaceDiffContent>();
    diskStats.set(FILE_PATH, { sizeBytes: 23, modifiedAt: 4 });
    diskDiffs.set(FILE_PATH, latestDiff3);
    readProjectWorktreeDiffMock.mockClear();
    readProjectWorktreeDiffMock.mockReturnValueOnce(pending3.promise);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    setWindowFocused(false);
    await act(async () => {
      pending3.resolve(staleDiff3);
      await pending3.promise;
    });
    await settle();
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(latestDiff2);
    }

    setWindowFocused(true);
    await advance(0);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(latestDiff3);
    }

    // 场景 4：readDiff 在途时工作区变为不可见，恢复可见后重新检测并交付最新 diff
    const staleDiff4 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'stale-invisible';\n",
    });
    const latestDiff4 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'latest-invisible';\n",
    });
    const pending4 = deferred<WorkspaceDiffContent>();
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 5 });
    diskDiffs.set(FILE_PATH, latestDiff4);
    readProjectWorktreeDiffMock.mockClear();
    readProjectWorktreeDiffMock.mockReturnValueOnce(pending4.promise);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    await act(async () => {
      pending4.resolve(staleDiff4);
      await pending4.promise;
    });
    await settle();
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(latestDiff3);
    }

    rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await advance(0);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(latestDiff4);
    }

    // 场景 5：readDiff 在途时卸载，重新挂载后重新检测并交付最新 diff
    const staleDiff5 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'stale-unmount';\n",
    });
    const latestDiff5 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'latest-unmount';\n",
    });
    const pending5 = deferred<WorkspaceDiffContent>();
    diskStats.set(FILE_PATH, { sizeBytes: 25, modifiedAt: 6 });
    diskDiffs.set(FILE_PATH, latestDiff5);
    readProjectWorktreeDiffMock.mockClear();
    readProjectWorktreeDiffMock.mockReturnValueOnce(pending5.promise);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      pending5.resolve(staleDiff5);
      await pending5.promise;
    });
    await settle();

    const remounted = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    await advance(0);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
    if (remounted.result.current.changeTab?.mode === "file") {
      expect(remounted.result.current.changeTab.diff).toEqual(latestDiff5);
    }

    // 场景 6：readDiff 在途失活后抛出非临时错误，也不得写入 errorMessage 或污染状态
    const latestDiff6 = makeDiff(FILE_PATH, {
      modifiedContent: "export const v = 'latest-after-rejected-stale';\n",
    });
    const pending6 = deferred<WorkspaceDiffContent>();
    diskStats.set(FILE_PATH, { sizeBytes: 26, modifiedAt: 7 });
    diskDiffs.set(FILE_PATH, latestDiff6);
    readProjectWorktreeDiffMock.mockClear();
    readProjectWorktreeDiffMock.mockReturnValueOnce(pending6.promise);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    act(() => {
      remounted.result.current.selectWorkspaceTab("session");
    });
    await act(async () => {
      pending6.reject({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        reason: "fileNoUncommittedChanges",
        message: "stale failure",
      });
      await pending6.promise.catch(() => undefined);
    });
    await settle();
    if (remounted.result.current.changeTab?.mode === "file") {
      expect(remounted.result.current.changeTab.diff).toEqual(latestDiff5);
      expect(remounted.result.current.changeTab.errorMessage).toBeNull();
    }

    act(() => {
      remounted.result.current.selectWorkspaceTab("changes");
    });
    await advance(0);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
    if (remounted.result.current.changeTab?.mode === "file") {
      expect(remounted.result.current.changeTab.diff).toEqual(latestDiff6);
      expect(remounted.result.current.changeTab.errorMessage).toBeNull();
    }
  });

  it("AC-8 已跟踪文件在磁盘被删时静默刷新为 deleted diff，不进入错误态", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result } = renderSessionCache();
    await openUncommittedChange(result, FILE_PATH);

    const deletedDiff = makeDiff(FILE_PATH, {
      kind: "deleted",
      modifiedContent: "",
    });
    diskStats.delete(FILE_PATH);
    diskDiffs.set(FILE_PATH, deletedDiff);
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    expect(result.current.changeTab?.mode).toBe("file");
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(deletedDiff);
      expect(result.current.changeTab.errorMessage).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
    }

    // 后续仍为删除状态（基线已是 "missing"）：不重复读 diff。
    readProjectWorktreeDiffMock.mockClear();
    await advance(3000);
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();
  });

  it("AC-8 初始打开 deleted 文件时首轮 stat 失败仅立 missing 基线不重复读 diff，重新创建后自动刷新", async () => {
    const initialDeletedDiff = makeDiff(FILE_PATH, {
      kind: "deleted",
      modifiedContent: "",
    });
    // 文件在磁盘上不存在
    diskDiffs.set(FILE_PATH, initialDeletedDiff);

    const { result } = renderSessionCache();
    await openUncommittedChange(result, FILE_PATH, {
      kind: "deleted",
      status: "D",
    });

    // openChange 读一次，首轮 stat 失败仅立 "missing" 基线，不重复读 diff。
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);

    readProjectWorktreeDiffMock.mockClear();
    await advance(3000);
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();

    // 文件在磁盘重新创建后自动刷新。
    const recreatedDiff = makeDiff(FILE_PATH, {
      kind: "modified",
      modifiedContent: "export const recreated = true;\n",
    });
    diskStats.set(FILE_PATH, { sizeBytes: 31, modifiedAt: 9 });
    diskDiffs.set(FILE_PATH, recreatedDiff);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(recreatedDiff);
      expect(result.current.changeTab.errorMessage).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
    }
  });

  it("AC-8 磁盘还原或未跟踪删除导致 fileNoUncommittedChanges 时清空 diff 并写错误态，再次修改后自动静默恢复", async () => {
    diskStats.set(OTHER_FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(OTHER_FILE_PATH, makeDiff(OTHER_FILE_PATH));

    const { result } = renderSessionCache();
    await openUncommittedChange(result, OTHER_FILE_PATH);

    // 模拟磁盘还原导致签名变化，readProjectWorktreeDiff 抛出 fileNoUncommittedChanges。
    diskStats.set(OTHER_FILE_PATH, { sizeBytes: 20, modifiedAt: 2 });
    diskDiffs.delete(OTHER_FILE_PATH);
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
      expect(result.current.changeTab.errorMessage).toBe(
        "File has no uncommitted changes.",
      );
    }

    // 未再变化时不重复读 diff。
    readProjectWorktreeDiffMock.mockClear();
    await advance(3000);
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();

    // 之后磁盘再次修改并重新产生未提交变更 -> 自动静默读回新 diff 并清空 errorMessage。
    const recoveredDiff = makeDiff(OTHER_FILE_PATH, {
      modifiedContent: "export const recovered = true;\n",
    });
    diskStats.set(OTHER_FILE_PATH, { sizeBytes: 31, modifiedAt: 3 });
    diskDiffs.set(OTHER_FILE_PATH, recoveredDiff);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(recoveredDiff);
      expect(result.current.changeTab.errorMessage).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
    }
  });

  it("AC-8 git commit 使 cache.changes 不再含该路径（磁盘签名未变）时识别变更消失，重新出现在 cache.changes 时自动恢复", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    const { result } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: true,
      isWorkspaceVisible: true,
    });
    // 确保侧栏未提交变更列表已加载（hasChangesDisplay = true, changesPresence = "present"）。
    await act(async () => {
      await result.current.refreshChanges();
    });
    await openUncommittedChange(result, FILE_PATH);

    // 模拟 git commit：磁盘 sizeBytes/modifiedAt 完全未变，但 cache.changes 不再含该路径。
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-after-commit",
      files: [],
    });
    diskDiffs.delete(FILE_PATH);
    await act(async () => {
      await result.current.refreshChanges();
    });
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
      expect(result.current.changeTab.errorMessage).toBe(
        "File has no uncommitted changes.",
      );
    }

    // 仍不在变更列表时，下一轮不重复刷 readProjectWorktreeDiff。
    readProjectWorktreeDiffMock.mockClear();
    await advance(3000);
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();

    // 模拟文件重新出现在 cache.changes（磁盘签名仍未变，如 git reset HEAD~1）-> 自动恢复。
    const restoredDiff = makeDiff(FILE_PATH, {
      modifiedContent: "export const afterReset = 1;\n",
    });
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-after-reset",
      files: [makeChangedFile(FILE_PATH)],
    });
    diskDiffs.set(FILE_PATH, restoredDiff);
    await act(async () => {
      await result.current.refreshChanges();
    });
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    expect(result.current.changeTab?.mode).toBe("file");
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(restoredDiff);
      expect(result.current.changeTab.errorMessage).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
    }

    // 恢复成功后 state.hasError 已重置：磁盘签名未变且仍在变更列表时，下一轮仅 stat，不重复读 diff 也不替换引用。
    const diffAfterRestore =
      result.current.changeTab?.mode === "file"
        ? result.current.changeTab.diff
        : null;
    expect(diffAfterRestore).not.toBeNull();
    statProjectWorktreeFileMock.mockClear();
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(statProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();
    expect(result.current.changeTab?.mode).toBe("file");
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toBe(diffAfterRestore);
    }
  });

  it("AC-8 侧栏变更列表尚未加载时建立 unknown 基线，首次加载返回空列表（unknown -> absent）即触发读 diff 并进入错误态", async () => {
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, makeDiff(FILE_PATH));

    getProjectWorktreeChangesMock.mockRejectedValueOnce(new Error("pending"));
    const { result } = renderSessionCache({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: true,
    });
    // 首拉失败保持 hasChangesDisplay === false，首轮 stat 建立 changesPresence = "unknown" 基线。
    await settle();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalledTimes(1);
    await openUncommittedChange(result, FILE_PATH);

    // 磁盘 stat 保持不变，清空 diskDiffs，随后加载侧栏变更列表返回 files: []（unknown -> absent）。
    diskDiffs.delete(FILE_PATH);
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty-after-unknown",
      files: [],
    });
    await act(async () => {
      await result.current.refreshChanges();
    });
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    expect(result.current.changeTab?.mode).toBe("file");
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
      expect(result.current.changeTab.errorMessage).toBe(
        "File has no uncommitted changes.",
      );
    }
  });

  it("AC-8 临时句柄耗尽错误在 stat 与 readProjectWorktreeDiff 两条路径上均保留旧 diff 并于下一轮重试恢复", async () => {
    const initialDiff = makeDiff(FILE_PATH, {
      modifiedContent: "export const value = 1;\n",
    });
    diskStats.set(FILE_PATH, { sizeBytes: 24, modifiedAt: 1 });
    diskDiffs.set(FILE_PATH, initialDiff);

    const { result } = renderSessionCache();
    await openUncommittedChange(result, FILE_PATH);

    // 路径 1：stat 遇到 codeWorkspaceReadFailed（临时句柄耗尽）
    statProjectWorktreeFileMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      reason: "codeWorkspaceReadFailed",
      message: "代码工作区读取失败。",
    });
    readProjectWorktreeDiffMock.mockClear();

    await advance(3000);
    expect(readProjectWorktreeDiffMock).not.toHaveBeenCalled();
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toBe(initialDiff);
      expect(result.current.changeTab.errorMessage).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
    }

    // 下一轮 stat 恢复且签名已变化 -> 正常读回新 diff
    const updatedDiffV2 = makeDiff(FILE_PATH, {
      modifiedContent: "export const value = 2;\n",
    });
    diskStats.set(FILE_PATH, { sizeBytes: 25, modifiedAt: 2 });
    diskDiffs.set(FILE_PATH, updatedDiffV2);

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(updatedDiffV2);
      expect(result.current.changeTab.errorMessage).toBeNull();
    }

    // 路径 2：readProjectWorktreeDiff 遇到 Cause 含 "Too many open files"
    const updatedDiffV3 = makeDiff(FILE_PATH, {
      modifiedContent: "export const value = 3;\n",
    });
    diskStats.set(FILE_PATH, { sizeBytes: 26, modifiedAt: 3 });
    diskDiffs.set(FILE_PATH, updatedDiffV3);
    readProjectWorktreeDiffMock.mockClear();
    readProjectWorktreeDiffMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "diff failed",
      details: [
        {
          "@type": "Cause",
          message:
            "git command failed for git diff: Too many open files (os error 24)",
        },
      ],
    });

    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(1);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(updatedDiffV2);
      expect(result.current.changeTab.errorMessage).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
    }

    // 下一轮即使磁盘签名不再变化，因上轮未推进签名仍会重试并恢复到 updatedDiffV3。
    await advance(3000);
    expect(readProjectWorktreeDiffMock).toHaveBeenCalledTimes(2);
    if (result.current.changeTab?.mode === "file") {
      expect(result.current.changeTab.diff).toEqual(updatedDiffV3);
      expect(result.current.changeTab.errorMessage).toBeNull();
      expect(result.current.changeTab.isLoading).toBe(false);
    }
  });
});

describe("useSessionWorkspaceCache resolveProjectIdForSession", () => {
  const sampleFileContent: WorkspaceFileContent = {
    filePath: "src/index.ts",
    language: "typescript",
    content: "export const ok = true;\n",
    isBinary: false,
    isTooLarge: false,
    sizeBytes: 24,
    modifiedAt: 100,
    previewKind: null,
    previewBytesBase64: "",
  };

  beforeEach(() => {
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
    readProjectWorktreeFileMock.mockReset();
    readProjectWorktreeFileMock.mockImplementation(async ({ filePath }) => ({
      ...sampleFileContent,
      filePath,
    }));
  });

  it("openFilePathForSession 优先使用 resolveProjectIdForSession 解析出的跨项目 projectId，未命中与省略时回退顶层 projectId", async () => {
    const { result, rerender } = renderHook(
      ({
        resolveProjectIdForSession,
      }: {
        resolveProjectIdForSession?: (sessionId: number) => number | undefined;
      }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 101,
          isSidePanelOpen: false,
          resolveProjectIdForSession,
        }),
      {
        wrapper,
        initialProps: {
          resolveProjectIdForSession: ((targetSessionId: number) =>
            targetSessionId === 202 ? 88 : undefined) as (
            sessionId: number,
          ) => number | undefined,
        },
      },
    );

    await act(async () => {
      result.current.openFilePathForSession(202, "src/index.ts");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readProjectWorktreeFileMock).toHaveBeenLastCalledWith({
      projectId: 88,
      sessionId: 202,
      filePath: "src/index.ts",
    });

    // resolveProjectIdForSession 返回 undefined 时回退顶层 projectId=1
    await act(async () => {
      result.current.openFilePathForSession(303, "README.md");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readProjectWorktreeFileMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 303,
      filePath: "README.md",
    });

    // 更新 resolver 后应读取最新映射（覆盖 ref 同步 effect）
    rerender({
      resolveProjectIdForSession: (targetSessionId: number) =>
        targetSessionId === 202 ? 99 : undefined,
    });
    await act(async () => {
      result.current.openFilePathForSession(202, "src/next.ts");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readProjectWorktreeFileMock).toHaveBeenLastCalledWith({
      projectId: 99,
      sessionId: 202,
      filePath: "src/next.ts",
    });
  });

  it("省略 resolveProjectIdForSession 时 openFilePathForSession 回退到顶层 projectId", async () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 101,
          isSidePanelOpen: false,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.openFilePathForSession(202, "src/fallback.ts");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(readProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 202,
      filePath: "src/fallback.ts",
    });
  });

  it("openSubagentTabForSession 与 closeWorkspaceTabForSession 正确管理 openSubagentIds 与 activeWorkspaceTab 回退", () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 101,
          isSidePanelOpen: false,
        }),
      { wrapper },
    );

    expect(result.current.getWorkspaceTabState(101).openSubagentIds).toEqual(
      [],
    );

    act(() => {
      result.current.openSubagentTabForSession(101, "sub-1");
      result.current.openSubagentTabForSession(101, "sub-2");
      result.current.openSubagentTabForSession(101, "sub-1");
    });

    expect(result.current.openSubagentIds).toEqual(["sub-1", "sub-2"]);
    expect(result.current.activeWorkspaceTab).toBe("subagent:sub-1");

    // 关闭后台 Tab 不切走当前激活的 subagent:sub-1
    act(() => {
      result.current.closeWorkspaceTabForSession(101, "subagent:sub-2");
    });
    expect(result.current.openSubagentIds).toEqual(["sub-1"]);
    expect(result.current.activeWorkspaceTab).toBe("subagent:sub-1");

    // 关闭当前激活 Tab 回退到 session
    act(() => {
      result.current.closeWorkspaceTabForSession(101, "subagent:sub-1");
    });
    expect(result.current.openSubagentIds).toEqual([]);
    expect(result.current.activeWorkspaceTab).toBe("session");
  });
});

describe("useSessionWorkspaceCache side panel expansion state and cacheVersion", () => {
  beforeEach(() => {
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    getProjectWorktreeCommitHistoryMock.mockReset();
    getProjectWorktreeCommitHistoryMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
  });

  it("persists expandedCommitHashes and fileTreeOpenFolders per session across remounts and clears via clearSessionWorkspaceCache", () => {
    const firstMount = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId,
          isSidePanelOpen: false,
        }),
      { initialProps: { sessionId: 101 }, wrapper },
    );

    expect([...firstMount.result.current.expandedCommitHashes]).toEqual([]);
    expect(firstMount.result.current.fileTreeOpenFolders).toEqual({});
    const initialVersion = firstMount.result.current.cacheVersion;

    act(() => {
      firstMount.result.current.toggleCommitExpanded("commit-a");
      firstMount.result.current.toggleCommitExpanded("commit-b");
    });
    expect([...firstMount.result.current.expandedCommitHashes]).toEqual([
      "commit-a",
      "commit-b",
    ]);
    const versionAfterExpand = firstMount.result.current.cacheVersion;
    expect(versionAfterExpand).toBeGreaterThan(initialVersion);

    act(() => {
      firstMount.result.current.toggleCommitExpanded("commit-a");
      firstMount.result.current.setFileTreeOpenFolders({
        src: true,
        "src/features": true,
      });
    });
    expect([...firstMount.result.current.expandedCommitHashes]).toEqual([
      "commit-b",
    ]);
    expect(firstMount.result.current.fileTreeOpenFolders).toEqual({
      src: true,
      "src/features": true,
    });
    const versionAfterFolders = firstMount.result.current.cacheVersion;
    expect(versionAfterFolders).toBeGreaterThan(versionAfterExpand);

    // 传入与当前等价的 openFolders 对象（新引用但同键同值）不无谓递增 cacheVersion
    act(() => {
      firstMount.result.current.setFileTreeOpenFolders({
        src: true,
        "src/features": true,
      });
    });
    expect(firstMount.result.current.cacheVersion).toBe(versionAfterFolders);

    // 同键数量但值不同或键名不同时，必须更新并递增 cacheVersion
    act(() => {
      firstMount.result.current.setFileTreeOpenFolders({
        src: true,
        "src/features": false,
      });
    });
    const versionAfterCollapseFolder = firstMount.result.current.cacheVersion;
    expect(versionAfterCollapseFolder).toBeGreaterThan(versionAfterFolders);
    expect(firstMount.result.current.fileTreeOpenFolders).toEqual({
      src: true,
      "src/features": false,
    });

    act(() => {
      firstMount.result.current.setFileTreeOpenFolders({
        src: true,
        docs: true,
      });
    });
    expect(firstMount.result.current.cacheVersion).toBeGreaterThan(
      versionAfterCollapseFolder,
    );
    expect(firstMount.result.current.fileTreeOpenFolders).toEqual({
      src: true,
      docs: true,
    });

    // 恢复回预期展开映射供后续重挂载验证
    act(() => {
      firstMount.result.current.setFileTreeOpenFolders({
        src: true,
        "src/features": true,
      });
    });

    // 切换到 session 202 拥有独立展开态
    firstMount.rerender({ sessionId: 202 });
    expect([...firstMount.result.current.expandedCommitHashes]).toEqual([]);
    expect(firstMount.result.current.fileTreeOpenFolders).toEqual({});
    act(() => {
      firstMount.result.current.toggleCommitExpanded("commit-other");
      firstMount.result.current.setFileTreeOpenFolders({ docs: true });
    });

    // 卸载后重挂载回到 session 101，展开态完整保留
    firstMount.unmount();
    const secondMount = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId,
          isSidePanelOpen: false,
        }),
      { initialProps: { sessionId: 101 }, wrapper },
    );
    expect([...secondMount.result.current.expandedCommitHashes]).toEqual([
      "commit-b",
    ]);
    expect(secondMount.result.current.fileTreeOpenFolders).toEqual({
      src: true,
      "src/features": true,
    });

    // 删除 session 101 调用 clearSessionWorkspaceCache 后清理干净，不影响 session 202
    act(() => {
      clearSessionWorkspaceCache(101);
    });
    secondMount.unmount();

    const thirdMount = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId,
          isSidePanelOpen: false,
        }),
      { initialProps: { sessionId: 101 }, wrapper },
    );
    expect([...thirdMount.result.current.expandedCommitHashes]).toEqual([]);
    expect(thirdMount.result.current.fileTreeOpenFolders).toEqual({});

    thirdMount.rerender({ sessionId: 202 });
    expect([...thirdMount.result.current.expandedCommitHashes]).toEqual([
      "commit-other",
    ]);
    expect(thirdMount.result.current.fileTreeOpenFolders).toEqual({
      docs: true,
    });
  });

  it("increments cacheVersion on workspace cache mutations", () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 101,
          isSidePanelOpen: false,
        }),
      { wrapper },
    );

    const v0 = result.current.cacheVersion;
    act(() => {
      result.current.setSidePanelTab("files");
    });
    const v1 = result.current.cacheVersion;
    expect(v1).toBeGreaterThan(v0);

    act(() => {
      result.current.selectWorkspaceTab("changes");
    });
    const v2 = result.current.cacheVersion;
    expect(v2).toBeGreaterThan(v1);

    act(() => {
      result.current.toggleCommittedChangesExpanded();
    });
    expect(result.current.cacheVersion).toBeGreaterThan(v2);
  });

  it("updates fileTreeOpenFolders and increments cacheVersion when open folder keys shrink to a matching subset", () => {
    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 101,
          isSidePanelOpen: false,
        }),
      { wrapper },
    );

    act(() => {
      result.current.setFileTreeOpenFolders({
        src: true,
        "src/features": true,
      });
    });
    expect(result.current.fileTreeOpenFolders).toEqual({
      src: true,
      "src/features": true,
    });
    const versionBeforeShrink = result.current.cacheVersion;

    act(() => {
      result.current.setFileTreeOpenFolders({ src: true });
    });

    expect(result.current.fileTreeOpenFolders).toEqual({ src: true });
    expect(result.current.cacheVersion).toBeGreaterThan(versionBeforeShrink);
  });
});
