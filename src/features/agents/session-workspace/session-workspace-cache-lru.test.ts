import { act, render, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  readEditorReadingPosition,
  resetEditorReadingPositionsForTests,
  writeEditorReadingPosition,
} from "../../../shared/workspace/editor-reading-position";
import type { WorkspaceFileTreeNode } from "../../../shared/workspace/workspace-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  clearWorkspaceFileExistenceCacheForTest,
  useWorkspaceFileExistence,
} from "../message-stream/use-workspace-file-existence";
import { sessionFileReadingPositionKey } from "./session-file-reading-position";
import {
  bumpFileTreeListingSequence,
  clearSessionWorkspaceCache,
  clearSessionWorkspaceCachesForProject,
  clearSessionWorkspaceCacheForTest,
  defaultWorkspaceCache,
  getSessionWorkspaceCache,
  inFlightRequestsForSession,
  isCurrentFileTreeListingSequence,
  MAX_SESSION_WORKSPACE_CACHE_ENTRIES,
  peekSessionWorkspaceCache,
  syncProtectedSessionWorkspaceIds,
  writeSessionWorkspaceCache,
} from "./session-workspace-cache-store";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeCommitHistory,
  getProjectWorktreeFileTree,
  readProjectWorktreeDiff,
  readProjectWorktreeFile,
  type WorkspaceChangedFile,
  type WorkspaceCommitRecord,
  type WorkspaceDiffContent,
  type WorkspaceFileContent,
} from "./session-workspace-commands";
import { SingleWindowSessionsPane } from "../single-window/single-window-sessions-pane";
import { useSessionWorkspaceCache } from "./use-session-workspace-cache";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: vi.fn().mockResolvedValue({ receipts: [] }),
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn().mockResolvedValue({
    filePath: "src/a.ts",
    sizeBytes: 10,
    modifiedAt: null,
  }),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }),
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

vi.mock("../session-pane/agents-session-pane", () => ({
  AgentsSessionPane: () => null,
}));
vi.mock("../session-side-panel/execution-right-dock", () => ({
  ExecutionRightDock: () => null,
}));
vi.mock("../session-pane/session-action-dialogs", () => ({
  SessionActionDialogs: () => null,
}));

const changesMock = vi.mocked(getProjectWorktreeChanges);
const historyMock = vi.mocked(getProjectWorktreeCommitHistory);
const fileTreeMock = vi.mocked(getProjectWorktreeFileTree);
const diffMock = vi.mocked(readProjectWorktreeDiff);
const fileMock = vi.mocked(readProjectWorktreeFile);

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(I18nProvider, { fixedLocale: "zh", children });

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDiff(filePath: string): WorkspaceDiffContent {
  return {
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
  };
}

function makeFile(filePath: string): WorkspaceFileContent {
  return {
    filePath,
    language: "typescript",
    content: "export const a = 1;",
    modifiedAt: 100,
    sizeBytes: 19,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
  };
}

function makeChangedFile(filePath: string): WorkspaceChangedFile {
  return {
    filePath,
    oldPath: null,
    fileName: filePath,
    kind: "modified",
    status: "M",
    additions: 1,
    deletions: 0,
    isBinary: false,
    contentHash: "h1",
    metadataSignature: "s1",
  };
}

describe("session-workspace-cache LRU, protection, cleanup and anti-resurrection", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();
    resetEditorReadingPositionsForTests();
    changesMock.mockReset();
    historyMock.mockReset();
    fileTreeMock.mockReset();
    diffMock.mockReset();
    fileMock.mockReset();
  });

  it("超过 20 条按 LRU 淘汰最久未用，且免疫 active / keptAlive / inFlight / transient 与全受保护场景", () => {
    expect(MAX_SESSION_WORKSPACE_CACHE_ENTRIES).toBe(20);

    // 预置 20 个 session（1..20），并设置 1 为 active、2 为保活池、3 为在途请求
    for (let sid = 1; sid <= 20; sid += 1) {
      getSessionWorkspaceCache(sid, 1);
    }
    syncProtectedSessionWorkspaceIds(1, [2]);
    inFlightRequestsForSession(3).tryBegin("session-workspace-changes:1:3");

    // 读命中 session 4（使用默认参数 projectId/transient），提升到最新位，使 5 成为最旧未保护项
    expect(getSessionWorkspaceCache(4).projectId).toBe(1);

    // 插入第 21 条（session 21）：应淘汰 5，保留 1/2/3/4
    writeSessionWorkspaceCache(21, defaultWorkspaceCache(2));
    expect(peekSessionWorkspaceCache(5)).toBeUndefined();
    expect(peekSessionWorkspaceCache(1)).toBeDefined();
    expect(peekSessionWorkspaceCache(2)).toBeDefined();
    expect(peekSessionWorkspaceCache(3)).toBeDefined();
    expect(peekSessionWorkspaceCache(4)).toBeDefined();
    expect(peekSessionWorkspaceCache(21)).toBeDefined();

    // session 3 在途 settle 后失去保护，下一轮超限应淘汰 3（此时 1/2 仍受保护）
    inFlightRequestsForSession(3).settle("session-workspace-changes:1:3");
    writeSessionWorkspaceCache(22, defaultWorkspaceCache());
    expect(peekSessionWorkspaceCache(3)).toBeUndefined();

    // transientProtectedSessionId 独立保护（777 不在 active/keptAlive/inFlight 中，作为最旧项写入第 21 条仍免疫淘汰）
    clearSessionWorkspaceCacheForTest();
    getSessionWorkspaceCache(777, 1);
    for (let sid = 778; sid <= 796; sid += 1) {
      getSessionWorkspaceCache(sid, 1);
    }
    writeSessionWorkspaceCache(798, defaultWorkspaceCache(1), 1, 777);
    expect(peekSessionWorkspaceCache(777)).toBeDefined();

    // 当前全部 20+ 个均受保护时插入 999，不越界删除已有受保护项
    const prevProtected = Array.from({ length: 20 }, (_, i) => 100 + i);
    syncProtectedSessionWorkspaceIds(null, prevProtected);
    for (const sid of prevProtected) {
      getSessionWorkspaceCache(sid, 1, sid);
    }
    getSessionWorkspaceCache(999, 1, 999);
    for (const sid of prevProtected) {
      expect(peekSessionWorkspaceCache(sid)).toBeDefined();
    }
    expect(peekSessionWorkspaceCache(999)).toBeDefined();
  });

  it("getSessionWorkspaceCache / writeSessionWorkspaceCache 仅在已有 projectId 为 null 时补填 projectId", () => {
    expect(defaultWorkspaceCache().projectId).toBeNull();

    const empty = getSessionWorkspaceCache(50);
    expect(empty.projectId).toBeNull();
    // 已有 projectId 为 null 且未传入有效 projectId 时，复用原缓存对象不重建
    expect(getSessionWorkspaceCache(50)).toBe(empty);
    expect(getSessionWorkspaceCache(50, null)).toBe(empty);

    // 补填 projectId: 7
    expect(getSessionWorkspaceCache(50, 7).projectId).toBe(7);
    // 已有 projectId: 7 时，再传 99 不覆盖
    expect(getSessionWorkspaceCache(50, 99).projectId).toBe(7);

    // writeSessionWorkspaceCache 当 cache.projectId 为 null 时补填 8；已有 projectId 时不被 99 覆盖
    writeSessionWorkspaceCache(51, defaultWorkspaceCache(null), 8);
    expect(peekSessionWorkspaceCache(51)?.projectId).toBe(8);
    writeSessionWorkspaceCache(51, defaultWorkspaceCache(8), 99);
    expect(peekSessionWorkspaceCache(51)?.projectId).toBe(8);

    // writeSessionWorkspaceCache 当 cache.projectId 为 undefined / null 且传入 projectId 省略或为 null 时，原样保留对象与 projectId
    const cacheWithUndefined = {
      ...defaultWorkspaceCache(),
      projectId: undefined,
    };
    writeSessionWorkspaceCache(52, cacheWithUndefined);
    expect(peekSessionWorkspaceCache(52)).toBe(cacheWithUndefined);
    expect(peekSessionWorkspaceCache(52)?.projectId).toBeUndefined();

    const cacheWithNull = defaultWorkspaceCache(null);
    writeSessionWorkspaceCache(53, cacheWithNull, null);
    expect(peekSessionWorkspaceCache(53)).toBe(cacheWithNull);
  });

  it("clearSessionWorkspaceCache 同步清理 listingSeq、readingPosition、fileExistenceCache，clearForProject 仅删匹配项目", async () => {
    // 1. 预置 fileTreeListingSequenceByKey（验证 sessionId=1 不误伤 sessionId=11）
    const seq1 = bumpFileTreeListingSequence(1, "src");
    const seq11 = bumpFileTreeListingSequence(11, "src");
    expect(isCurrentFileTreeListingSequence(1, "src", seq1)).toBe(true);
    expect(isCurrentFileTreeListingSequence(11, "src", seq11)).toBe(true);

    // 2. 预置阅读位置
    const readingKey1 = sessionFileReadingPositionKey(1, 1, "src/a.ts");
    const readingKey11 = sessionFileReadingPositionKey(1, 11, "src/a.ts");
    writeEditorReadingPosition(readingKey1, {
      cursorState: [],
      viewState: {
        firstPosition: { lineNumber: 1, column: 1 },
        firstPositionDeltaTop: 0,
        scrollLeft: 0,
      },
      contributionsState: {},
    });
    writeEditorReadingPosition(readingKey11, {
      cursorState: [],
      viewState: {
        firstPosition: { lineNumber: 1, column: 1 },
        firstPositionDeltaTop: 0,
        scrollLeft: 0,
      },
      contributionsState: {},
    });

    // 3. 预置 fileExistenceCache
    const exist1 = renderHook(() =>
      useWorkspaceFileExistence(
        {
          projectId: 1,
          sessionId: 1,
          workspacePath: "/tmp/wt",
          homePath: "/tmp",
          openFilePath: () => {},
        },
        ["src/a.ts"],
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(exist1.result.current("src/a.ts")).toBe(true);
    exist1.unmount();

    getSessionWorkspaceCache(1, 1);
    getSessionWorkspaceCache(11, 2);

    clearSessionWorkspaceCache(1);
    expect(peekSessionWorkspaceCache(1)).toBeUndefined();
    expect(peekSessionWorkspaceCache(11)).toBeDefined();
    expect(isCurrentFileTreeListingSequence(1, "src", seq1)).toBe(false);
    expect(isCurrentFileTreeListingSequence(11, "src", seq11)).toBe(true);
    expect(readEditorReadingPosition(readingKey1)).toBeNull();
    expect(readEditorReadingPosition(readingKey11)).not.toBeNull();

    // 清理后 fileExistenceCache 的 session 1 也已清空，重挂载先为 false
    const recheck1 = renderHook(() =>
      useWorkspaceFileExistence(
        {
          projectId: 1,
          sessionId: 1,
          workspacePath: "/tmp/wt",
          homePath: "/tmp",
          openFilePath: () => {},
        },
        ["src/a.ts"],
      ),
    );
    expect(recheck1.result.current("src/a.ts")).toBe(false);
    recheck1.unmount();

    // clearSessionWorkspaceCachesForProject 仅清理指定 projectId，保留 null 和其他项目
    getSessionWorkspaceCache(601, 10);
    getSessionWorkspaceCache(602, 20);
    getSessionWorkspaceCache(603, null);
    clearSessionWorkspaceCachesForProject(10);
    expect(peekSessionWorkspaceCache(601)).toBeUndefined();
    expect(peekSessionWorkspaceCache(602)).toBeDefined();
    expect(peekSessionWorkspaceCache(603)).toBeDefined();
  });

  it("在途 refreshChanges / refreshCommitHistory / loadMoreCommitHistory 清理后回来不复活旧条目", async () => {
    const changesDeferred = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    const historyDeferred = createDeferred<{
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch: string | null;
      hasMore: boolean;
      signature: string;
    }>();
    changesMock.mockReturnValue(changesDeferred.promise);
    historyMock.mockReturnValue(historyDeferred.promise);

    const { result, unmount } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 101,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );

    await act(async () => {
      void result.current.refreshChanges();
      void result.current.refreshCommitHistory();
      await Promise.resolve();
    });
    expect(peekSessionWorkspaceCache(101)).toBeDefined();

    // 在途期间清理 session 101
    unmount();
    clearSessionWorkspaceCache(101);
    expect(peekSessionWorkspaceCache(101)).toBeUndefined();

    // 旧成功响应回来，绝不复活
    await act(async () => {
      changesDeferred.resolve({
        files: [makeChangedFile("src/a.ts")],
        signature: "s1",
      });
      historyDeferred.resolve({
        commits: [],
        isWorktree: false,
        baseBranch: null,
        hasMore: false,
        signature: "h1",
      });
      await Promise.resolve();
    });
    expect(peekSessionWorkspaceCache(101)).toBeUndefined();

    // 失败路径（含 finally reconcileResourceLoading）也不复活
    const errChanges = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    const errHistory = createDeferred<{
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch: string | null;
      hasMore: boolean;
      signature: string;
    }>();
    errChanges.promise.catch(() => {});
    errHistory.promise.catch(() => {});
    changesMock.mockReturnValueOnce(errChanges.promise);
    historyMock.mockReturnValueOnce(errHistory.promise);

    const secondHook = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 102,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );
    await act(async () => {
      void secondHook.result.current.refreshChanges();
      void secondHook.result.current.refreshCommitHistory();
      await Promise.resolve();
    });
    secondHook.unmount();
    clearSessionWorkspaceCache(102);

    await act(async () => {
      errChanges.reject(new Error("boom"));
      errHistory.reject(new Error("boom"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(peekSessionWorkspaceCache(102)).toBeUndefined();

    // loadMoreCommitHistory 在途清理后回来也不复活
    const loadMoreDeferred = createDeferred<{
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch: string | null;
      hasMore: boolean;
      signature: string;
    }>();
    writeSessionWorkspaceCache(103, {
      ...defaultWorkspaceCache(1),
      hasMoreCommitHistory: true,
    });
    historyMock.mockReturnValueOnce(loadMoreDeferred.promise);
    const thirdHook = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 103,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );
    await act(async () => {
      void thirdHook.result.current.loadMoreCommitHistory();
      await Promise.resolve();
    });
    thirdHook.unmount();
    clearSessionWorkspaceCache(103);

    await act(async () => {
      loadMoreDeferred.resolve({
        commits: [],
        isWorktree: false,
        baseBranch: null,
        hasMore: false,
        signature: "h2",
      });
      await Promise.resolve();
    });
    expect(peekSessionWorkspaceCache(103)).toBeUndefined();

    // loadMoreCommitHistory 失败路径同样不复活
    const loadMoreErrDeferred = createDeferred<{
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch: string | null;
      hasMore: boolean;
      signature: string;
    }>();
    loadMoreErrDeferred.promise.catch(() => {});
    writeSessionWorkspaceCache(104, {
      ...defaultWorkspaceCache(1),
      hasMoreCommitHistory: true,
    });
    historyMock.mockReturnValueOnce(loadMoreErrDeferred.promise);
    const fourthHook = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 104,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );
    await act(async () => {
      void fourthHook.result.current.loadMoreCommitHistory();
      await Promise.resolve();
    });
    fourthHook.unmount();
    clearSessionWorkspaceCache(104);

    await act(async () => {
      loadMoreErrDeferred.reject(new Error("load-more fail"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(peekSessionWorkspaceCache(104)).toBeUndefined();
  });

  it("挂起的 fileTree / openChange / openCommittedChange / openFile / opener 在被 LRU 淘汰或复用 seq 碰撞时不复活旧条目", async () => {
    const staleTree = createDeferred<{
      nodes: WorkspaceFileTreeNode[];
      signature: string;
    }>();
    const freshTree = createDeferred<{
      nodes: WorkspaceFileTreeNode[];
      signature: string;
    }>();
    fileTreeMock
      .mockReturnValueOnce(staleTree.promise)
      .mockReturnValueOnce(freshTree.promise);

    const { result, unmount } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 201,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );

    // 1. 发起 session 201 根目录树加载（seq = 1）
    act(() => {
      result.current.loadDirectory("");
    });
    unmount();

    // 清理 session 201，然后同一 sessionId=201 重新挂载并发起新加载（使新请求的 seq 也为 1！）
    clearSessionWorkspaceCache(201);
    const reused = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 201,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );
    act(() => {
      reused.result.current.loadDirectory("");
    });

    // 先回返旧请求（与新请求 seq 同为 1，但 sessionGeneration 已变更），绝不能覆盖新请求！
    await act(async () => {
      staleTree.resolve({
        nodes: [
          {
            id: "stale.ts",
            name: "stale.ts",
            path: "stale.ts",
            kind: "file",
            isIgnored: false,
          },
        ],
        signature: "stale-sig",
      });
      await Promise.resolve();
    });
    expect(reused.result.current.fileTree).toEqual([]);

    // 新请求回来正常落盘
    await act(async () => {
      freshTree.resolve({
        nodes: [
          {
            id: "fresh.ts",
            name: "fresh.ts",
            path: "fresh.ts",
            kind: "file",
            isIgnored: false,
          },
        ],
        signature: "fresh-sig",
      });
      await Promise.resolve();
    });
    expect(reused.result.current.fileTree.map((n) => n.path)).toEqual([
      "fresh.ts",
    ]);
    reused.unmount();

    // 2. openChange / openCommittedChange / openFile / openFilePathForSession / openChangePathForSession 被 LRU 淘汰后不复活
    const staleDiff = createDeferred<WorkspaceDiffContent>();
    const staleCommittedDiff = createDeferred<WorkspaceDiffContent>();
    const staleFile = createDeferred<WorkspaceFileContent>();
    const stalePathFile = createDeferred<WorkspaceFileContent>();
    const stalePathDiff = createDeferred<WorkspaceDiffContent>();
    diffMock
      .mockReturnValueOnce(staleDiff.promise)
      .mockReturnValueOnce(staleCommittedDiff.promise)
      .mockReturnValueOnce(stalePathDiff.promise);
    fileMock
      .mockReturnValueOnce(staleFile.promise)
      .mockReturnValueOnce(stalePathFile.promise);

    const hookA = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 301,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );
    const hookB = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 302,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );
    const hookC = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 303,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );

    act(() => {
      void hookA.result.current.openChange(makeChangedFile("a.ts"));
      void hookB.result.current.openCommittedChange("abc123", {
        filePath: "b.ts",
        oldPath: null,
        fileName: "b.ts",
        kind: "modified",
        status: "M",
      });
      void hookC.result.current.openFile({
        id: "c.ts",
        name: "c.ts",
        path: "c.ts",
        kind: "file",
        isIgnored: false,
      });
      hookA.result.current.openFilePathForSession(304, "d.ts");
      hookA.result.current.openChangePathForSession(305, "e.ts");
    });
    hookA.unmount();
    hookB.unmount();
    hookC.unmount();

    // 插入 25 个新 session 将 301..305 全部从 LRU 淘汰
    for (let sid = 400; sid < 425; sid += 1) {
      getSessionWorkspaceCache(sid, 1);
    }
    for (const sid of [301, 302, 303, 304, 305]) {
      expect(peekSessionWorkspaceCache(sid)).toBeUndefined();
    }

    await act(async () => {
      staleDiff.resolve(makeDiff("a.ts"));
      staleCommittedDiff.reject(new Error("evicted error"));
      staleFile.resolve(makeFile("c.ts"));
      stalePathFile.resolve(makeFile("d.ts"));
      stalePathDiff.resolve(makeDiff("e.ts"));
      await Promise.resolve();
    });

    for (const sid of [301, 302, 303, 304, 305]) {
      expect(peekSessionWorkspaceCache(sid)).toBeUndefined();
    }
  });

  it("openCommitChanges 在被 LRU 淘汰后取消批加载且不复活旧缓存", async () => {
    const commitDiffDeferred = createDeferred<WorkspaceDiffContent>();
    diffMock.mockReturnValue(commitDiffDeferred.promise);

    const { result, unmount } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 501,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );

    act(() => {
      result.current.openCommitChanges(
        {
          hash: "deadbeef1234",
          shortHash: "deadbee",
          message: "feat: test",
          authorName: "Tester",
          authorEmail: "tester@example.com",
          committedAt: 1,
          isPushed: false,
          isCreatedInWorktree: true,
          files: [
            {
              filePath: "src/f1.ts",
              oldPath: null,
              fileName: "f1.ts",
              kind: "modified",
              status: "M",
            },
          ],
        },
        "details",
      );
    });
    unmount();

    // 插入 25 个新 session 将 501 淘汰
    for (let sid = 600; sid < 625; sid += 1) {
      getSessionWorkspaceCache(sid, 1);
    }
    expect(peekSessionWorkspaceCache(501)).toBeUndefined();

    await act(async () => {
      commitDiffDeferred.resolve(makeDiff("src/f1.ts"));
      await Promise.resolve();
    });
    expect(peekSessionWorkspaceCache(501)).toBeUndefined();
  });

  it("SingleWindowSessionsPane 自动同步当前活跃与保活池 session 到保护集，卸载后释放", async () => {
    changesMock.mockResolvedValue({ files: [], signature: "empty" });
    historyMock.mockResolvedValue({
      commits: [],
      isWorktree: false,
      baseBranch: null,
      hasMore: false,
      signature: "empty",
    });
    fileTreeMock.mockResolvedValue({ nodes: [], signature: "empty" });

    const s1 = makeAgentSession({
      sessionId: 801,
      projectId: 1,
      status: "closed",
    });
    const s2 = makeAgentSession({
      sessionId: 802,
      projectId: 1,
      status: "closed",
    });
    const setAllSessions = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue([s1, s2]);

    const view = render(
      createElement(I18nProvider, {
        fixedLocale: "zh",
        children: createElement(SingleWindowSessionsPane, {
          allSessions: [s1, s2],
          setAllSessions,
          selectedSession: s1,
          refreshSessions,
        }),
      }),
    );

    // 切到 s2（s1 在保活池 cachedSessionIds 中，s2 为当前选中）
    view.rerender(
      createElement(I18nProvider, {
        fixedLocale: "zh",
        children: createElement(SingleWindowSessionsPane, {
          allSessions: [s1, s2],
          setAllSessions,
          selectedSession: s2,
          refreshSessions,
        }),
      }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 外部插入 25 个 session，801 与 802 均免疫淘汰
    for (let sid = 900; sid < 925; sid += 1) {
      getSessionWorkspaceCache(sid, 1);
    }
    expect(peekSessionWorkspaceCache(801)).toBeDefined();
    expect(peekSessionWorkspaceCache(802)).toBeDefined();

    // 卸载 pane 后保护集清空，继续插入 25 个新 session 将淘汰 801 和 802
    view.unmount();
    for (let sid = 930; sid < 955; sid += 1) {
      getSessionWorkspaceCache(sid, 1);
    }
    expect(peekSessionWorkspaceCache(801)).toBeUndefined();
    expect(peekSessionWorkspaceCache(802)).toBeUndefined();
  });

  it("refreshFileTree 兼容未初始化缓存回退，且 opener 按 readSessionId 与 resolveProjectIdForSession 解析项目", async () => {
    changesMock.mockResolvedValue({ files: [], signature: "c" });
    historyMock.mockResolvedValue({
      commits: [],
      isWorktree: false,
      baseBranch: null,
      hasMore: false,
      signature: "h",
    });
    fileTreeMock.mockResolvedValue({ nodes: [], signature: "empty" });
    fileMock.mockResolvedValue({
      filePath: "a.ts",
      language: "typescript",
      content: "ok",
      modifiedAt: 1,
      sizeBytes: 2,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    });
    diffMock.mockResolvedValue({
      filePath: "b.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "a",
      modifiedContent: "b",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    });

    // 1. 激活 files tab 轮询，在轮询触发前清理 session=960 使 peekSessionWorkspaceCache 返回 undefined 命中 ?? defaultWorkspaceCache()
    vi.useFakeTimers();
    try {
      const uncached = renderHook(
        () =>
          useSessionWorkspaceCache({
            projectId: 1,
            sessionId: 960,
            isSidePanelOpen: true,
            isWorkspaceVisible: true,
          }),
        { wrapper },
      );
      act(() => {
        uncached.result.current.setSidePanelTab("files");
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(fileTreeMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_500);
        await Promise.resolve();
        await Promise.resolve();
      });
      clearSessionWorkspaceCache(960);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(fileTreeMock).toHaveBeenCalledTimes(2);
      expect(fileTreeMock).toHaveBeenLastCalledWith({
        projectId: 1,
        sessionId: 960,
        directoryPath: undefined,
      });
      uncached.unmount();
    } finally {
      vi.useRealTimers();
    }

    // 2. openFilePathForSession / openChangePathForSession 传入 vs 省略 readSessionId 与 resolveProjectIdForSession
    const resolver = vi.fn((sid: number) => (sid === 990 ? 77 : 88));
    const withResolver = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: 961,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
          resolveProjectIdForSession: resolver,
        }),
      { wrapper },
    );
    act(() => {
      withResolver.result.current.openFilePathForSession(962, "src/a.ts", 990);
      withResolver.result.current.openChangePathForSession(
        963,
        "src/b.ts",
        990,
      );
      withResolver.result.current.openChangePathForSession(964, "src/c.ts");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fileMock).toHaveBeenCalledWith({
      projectId: 77,
      sessionId: 990,
      filePath: "src/a.ts",
    });
    expect(diffMock).toHaveBeenCalledWith({
      projectId: 77,
      sessionId: 990,
      filePath: "src/b.ts",
    });
    expect(diffMock).toHaveBeenCalledWith({
      projectId: 88,
      sessionId: 964,
      filePath: "src/c.ts",
    });
    withResolver.unmount();

    // 3. 未传 resolveProjectIdForSession 时回退 hook projectId
    const withoutResolver = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 12,
          sessionId: 965,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { wrapper },
    );
    act(() => {
      withoutResolver.result.current.openChangePathForSession(966, "src/d.ts");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(diffMock).toHaveBeenCalledWith({
      projectId: 12,
      sessionId: 966,
      filePath: "src/d.ts",
    });
    withoutResolver.unmount();
  });
});
