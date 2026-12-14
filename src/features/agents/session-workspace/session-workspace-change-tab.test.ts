import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionWorkspaceCache } from "./session-workspace-cache-types";
import {
  createWorkspacePathOpeners,
  openWorkspaceChangePathTab,
} from "./session-workspace-change-tab";
import {
  readProjectWorktreeDiff,
  readProjectWorktreeFile,
  type WorkspaceChangedFile,
  type WorkspaceDiffContent,
} from "./session-workspace-commands";

vi.mock("./session-workspace-commands", () => ({
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

const readDiffMock = vi.mocked(readProjectWorktreeDiff);
const readFileMock = vi.mocked(readProjectWorktreeFile);

function makeCache(
  patch: Partial<SessionWorkspaceCache> = {},
): SessionWorkspaceCache {
  return {
    activeWorkspaceTab: "session",
    changeTab: null,
    changes: [],
    changesErrorMessage: null,
    changesRequestSequence: 0,
    committedChangesExpanded: true,
    uncommittedChangesExpanded: true,
    expandedCommitHashes: new Set(),
    fileTreeOpenFolders: {},
    commitHistory: [],
    isCommitFromWorktree: false,
    baseBranch: null,
    hasMoreCommitHistory: false,
    isLoadingMoreCommitHistory: false,
    loadMoreCommitHistoryErrorMessage: null,
    commitHistoryErrorMessage: null,
    commitHistoryRequestSequence: 0,
    fileTab: null,
    fileTree: [],
    fileTreeListings: {},
    fileTreeErrorMessage: null,
    hasChangesDisplay: false,
    hasCommitHistoryDisplay: false,
    isChangesLoading: false,
    isChangesUnavailable: false,
    isCommitHistoryLoading: false,
    isFileTreeLoading: false,
    lastCommitHistorySignature: null,
    lastChangesSignature: null,
    lastFileTreeSignature: null,
    openSubagentIds: [],
    sidePanelTab: "issue",
    ...patch,
  };
}

function createCacheStore(
  initial: Record<number, Partial<SessionWorkspaceCache>> = {},
) {
  const store = new Map<number, SessionWorkspaceCache>();
  for (const [id, patch] of Object.entries(initial)) {
    store.set(Number(id), makeCache(patch));
  }
  const updateSessionCache = (
    targetSessionId: number,
    updater: (cache: SessionWorkspaceCache) => SessionWorkspaceCache,
  ) => {
    const prev = store.get(targetSessionId) ?? makeCache();
    store.set(targetSessionId, updater(prev));
  };
  return { store, updateSessionCache };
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
    originalContent: "const a = 1;",
    modifiedContent: "const a = 2;",
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    originalPreviewBytesBase64: "",
    modifiedPreviewBytesBase64: "",
    ...overrides,
  };
}

describe("openWorkspaceChangePathTab", () => {
  beforeEach(() => {
    readDiffMock.mockReset();
  });

  it("写宿主 sessionId 缓存桶但按 readSessionId 读 Diff，省略 readSessionId 时回退 sessionId", async () => {
    const diff = makeDiff("src/app.ts");
    readDiffMock.mockResolvedValueOnce(diff);
    const { store, updateSessionCache } = createCacheStore();

    await openWorkspaceChangePathTab({
      projectId: 7,
      sessionId: -30,
      readSessionId: 501,
      filePath: "src/app.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });

    expect(readDiffMock).toHaveBeenCalledWith({
      projectId: 7,
      sessionId: 501,
      filePath: "src/app.ts",
    });
    expect(store.get(501)).toBeUndefined();
    const hostCache = store.get(-30);
    expect(hostCache?.activeWorkspaceTab).toBe("changes");
    expect(hostCache?.changeTab).toMatchObject({
      mode: "file",
      fileName: "app.ts",
      filePath: "src/app.ts",
      commitHash: null,
      diff,
      isLoading: false,
      errorMessage: null,
    });

    // 省略 readSessionId 时使用正数 sessionId 读盘
    const diff2 = makeDiff("src/plain.ts");
    readDiffMock.mockResolvedValueOnce(diff2);
    await openWorkspaceChangePathTab({
      projectId: 7,
      sessionId: 101,
      filePath: "src/plain.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(readDiffMock).toHaveBeenLastCalledWith({
      projectId: 7,
      sessionId: 101,
      filePath: "src/plain.ts",
    });
    expect(store.get(101)?.changeTab).toMatchObject({
      mode: "file",
      filePath: "src/plain.ts",
      diff: diff2,
      isLoading: false,
    });
  });

  it("合成负 ID 且无正数 readSessionId，或显式传 <= 0 的 readSessionId 时零 IPC 且不落盘", async () => {
    const { store, updateSessionCache } = createCacheStore();

    await openWorkspaceChangePathTab({
      projectId: 7,
      sessionId: -30,
      filePath: "src/a.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    await openWorkspaceChangePathTab({
      projectId: 7,
      sessionId: 101,
      readSessionId: 0,
      filePath: "src/b.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    await openWorkspaceChangePathTab({
      projectId: 7,
      sessionId: 101,
      readSessionId: -5,
      filePath: "src/c.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });

    expect(readDiffMock).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it("cache.changes 命中时复用已有元数据，未命中时构建兜底并在加载后补齐字段", async () => {
    const existingChange: WorkspaceChangedFile = {
      filePath: "src/hit.ts",
      oldPath: null,
      fileName: "hit.ts",
      kind: "modified",
      status: "M",
      additions: 12,
      deletions: 3,
      isBinary: false,
      contentHash: "hash-hit",
      metadataSignature: "sig-hit",
    };
    const { store, updateSessionCache } = createCacheStore({
      200: { changes: [existingChange] },
    });

    readDiffMock.mockResolvedValueOnce(makeDiff("src/hit.ts"));
    await openWorkspaceChangePathTab({
      projectId: 3,
      sessionId: 200,
      filePath: "src/hit.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });

    const hitTab = store.get(200)?.changeTab;
    expect(hitTab?.mode).toBe("file");
    if (hitTab?.mode === "file") {
      expect(hitTab.change).toMatchObject({
        filePath: "src/hit.ts",
        additions: 12,
        deletions: 3,
        contentHash: "hash-hit",
      });
    }

    // 未命中 cache.changes 时兜底构建并在 diff 返回后补齐 kind / oldPath / isBinary
    const renamedDiff = makeDiff("src/new-name.ts", {
      oldPath: "src/old-name.ts",
      kind: "renamed",
      isBinary: true,
    });
    readDiffMock.mockResolvedValueOnce(renamedDiff);
    await openWorkspaceChangePathTab({
      projectId: 3,
      sessionId: 200,
      filePath: "src/new-name.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });

    const missTab = store.get(200)?.changeTab;
    expect(missTab?.mode).toBe("file");
    if (missTab?.mode === "file") {
      expect(missTab.change).toMatchObject({
        filePath: "src/new-name.ts",
        fileName: "new-name.ts",
        oldPath: "src/old-name.ts",
        kind: "renamed",
      });
      expect("isBinary" in missTab.change && missTab.change.isBinary).toBe(
        true,
      );
      expect(missTab.diff).toEqual(renamedDiff);
      expect(missTab.isLoading).toBe(false);
    }
  });

  it("已有同路径未提交单文件变更 Tab 时仅切 tab 不重复读盘，但历史 commitHash Tab 不复用", async () => {
    const existingDiff = makeDiff("src/a.ts");
    const { store, updateSessionCache } = createCacheStore({
      300: {
        activeWorkspaceTab: "session",
        changeTab: {
          mode: "file",
          fileName: "a.ts",
          filePath: "src/a.ts",
          change: {
            filePath: "src/a.ts",
            oldPath: null,
            fileName: "a.ts",
            kind: "modified",
            status: "M",
            additions: 1,
            deletions: 0,
            isBinary: false,
            contentHash: "",
            metadataSignature: "",
          },
          commitHash: null,
          diff: existingDiff,
          errorMessage: null,
          isLoading: false,
        },
      },
      301: {
        activeWorkspaceTab: "session",
        changeTab: {
          mode: "file",
          fileName: "a.ts",
          filePath: "src/a.ts",
          change: {
            filePath: "src/a.ts",
            oldPath: null,
            fileName: "a.ts",
            kind: "modified",
            status: "M",
          },
          commitHash: "deadbeef",
          diff: existingDiff,
          errorMessage: null,
          isLoading: false,
        },
      },
    });

    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 300,
      filePath: "src/a.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(readDiffMock).not.toHaveBeenCalled();
    expect(store.get(300)?.activeWorkspaceTab).toBe("changes");

    const worktreeDiff = makeDiff("src/a.ts", { modifiedContent: "new" });
    readDiffMock.mockResolvedValueOnce(worktreeDiff);
    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 301,
      filePath: "src/a.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(readDiffMock).toHaveBeenCalledTimes(1);
    expect(store.get(301)?.changeTab).toMatchObject({
      mode: "file",
      commitHash: null,
      diff: worktreeDiff,
    });

    // multi 模式或不同 filePath 的单文件 tab 不复用，均重新拉取
    const { store: s2, updateSessionCache: u2 } = createCacheStore({
      302: {
        changeTab: {
          mode: "multi",
          label: "abc feat",
          commitHash: "abc",
          multiDiff: { commitHash: "abc", mode: "details", files: [] },
        },
      },
      303: {
        changeTab: {
          mode: "file",
          fileName: "other.ts",
          filePath: "src/other.ts",
          change: {
            filePath: "src/other.ts",
            oldPath: null,
            fileName: "other.ts",
            kind: "modified",
            status: "M",
            additions: 1,
            deletions: 0,
            isBinary: false,
            contentHash: "",
            metadataSignature: "",
          },
          commitHash: null,
          diff: existingDiff,
          errorMessage: null,
          isLoading: false,
        },
      },
    });
    const d302 = makeDiff("src/a.ts");
    const d303 = makeDiff("src/a.ts");
    readDiffMock.mockResolvedValueOnce(d302).mockResolvedValueOnce(d303);
    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 302,
      filePath: "src/a.ts",
      updateSessionCache: u2,
      translateError: (e) => String(e),
    });
    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 303,
      filePath: "src/a.ts",
      updateSessionCache: u2,
      translateError: (e) => String(e),
    });
    expect(s2.get(302)?.changeTab).toMatchObject({ mode: "file", diff: d302 });
    expect(s2.get(303)?.changeTab).toMatchObject({
      mode: "file",
      filePath: "src/a.ts",
      diff: d303,
    });
  });

  it("readProjectWorktreeDiff 失败时记录 errorMessage 并结束 loading", async () => {
    readDiffMock.mockRejectedValueOnce(new Error("diff failed"));
    const { store, updateSessionCache } = createCacheStore();

    await openWorkspaceChangePathTab({
      projectId: 9,
      sessionId: 400,
      filePath: "src/err.ts",
      updateSessionCache,
      translateError: (err) => `ERR:${(err as Error).message}`,
    });

    expect(store.get(400)?.changeTab).toMatchObject({
      mode: "file",
      filePath: "src/err.ts",
      diff: null,
      errorMessage: "ERR:diff failed",
      isLoading: false,
    });
  });

  it("隔离校验 isLoading / errorMessage 缓存复用、已激活返回原引用、空数据重拉、异步切走保护与 '/' 路径名", async () => {
    const emptyPathDiff = makeDiff("/");
    readDiffMock.mockResolvedValueOnce(emptyPathDiff);
    const { store, updateSessionCache } = createCacheStore({
      501: {
        activeWorkspaceTab: "changes",
        changeTab: {
          mode: "file",
          fileName: "a.ts",
          filePath: "src/a.ts",
          change: {
            filePath: "src/a.ts",
            oldPath: null,
            fileName: "a.ts",
            kind: "modified",
            status: "M",
            additions: 1,
            deletions: 0,
            isBinary: false,
            contentHash: "",
            metadataSignature: "",
          },
          commitHash: null,
          diff: null,
          errorMessage: null,
          isLoading: true,
        },
      },
      502: {
        activeWorkspaceTab: "session",
        changeTab: {
          mode: "file",
          fileName: "b.ts",
          filePath: "src/b.ts",
          change: {
            filePath: "src/b.ts",
            oldPath: null,
            fileName: "b.ts",
            kind: "modified",
            status: "M",
            additions: 1,
            deletions: 0,
            isBinary: false,
            contentHash: "",
            metadataSignature: "",
          },
          commitHash: null,
          diff: null,
          errorMessage: "previous err",
          isLoading: false,
        },
      },
      503: {
        activeWorkspaceTab: "session",
        changeTab: {
          mode: "file",
          fileName: "c.ts",
          filePath: "src/c.ts",
          change: {
            filePath: "src/c.ts",
            oldPath: null,
            fileName: "c.ts",
            kind: "modified",
            status: "M",
            additions: 5,
            deletions: 2,
            isBinary: false,
            contentHash: "keep-c",
            metadataSignature: "sig-c",
          },
          commitHash: null,
          diff: null,
          errorMessage: null,
          isLoading: false,
        },
      },
    });

    // 501: isLoading 为真且已在 changes tab 时不重复读盘且保持原 cache 引用
    const before501 = store.get(501);
    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 501,
      filePath: "src/a.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(store.get(501)).toBe(before501);

    // 502: 仅 errorMessage != null 时跳过读盘并切到 changes
    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 502,
      filePath: "src/b.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(store.get(502)?.activeWorkspaceTab).toBe("changes");

    // 空分段路径 "/" 回退 fileName = "/"
    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 504,
      filePath: "/",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(store.get(504)?.changeTab).toMatchObject({
      fileName: "/",
      filePath: "/",
    });

    // 503: existing 存在但 diff/isLoading/errorMessage 全为空时重新拉取并复用 existing.change
    const diffC = makeDiff("src/c.ts");
    readDiffMock.mockResolvedValueOnce(diffC);
    await openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 503,
      filePath: "src/c.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(store.get(503)?.changeTab).toMatchObject({
      diff: diffC,
      change: expect.objectContaining({ contentHash: "keep-c" }),
    });

    // 异步在途期间 changeTab 被切走，响应与错误均不覆盖当前 changeTab
    let resolveSlow!: (v: WorkspaceDiffContent) => void;
    readDiffMock.mockImplementationOnce(
      () => new Promise((r) => (resolveSlow = r)),
    );
    const pSuccess = openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 505,
      filePath: "src/old.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    updateSessionCache(505, (c) => ({ ...c, changeTab: null }));
    resolveSlow(makeDiff("src/old.ts"));
    await pSuccess;
    expect(store.get(505)?.changeTab).toBeNull();

    let rejectSlow!: (e: Error) => void;
    readDiffMock.mockImplementationOnce(
      () => new Promise((_, r) => (rejectSlow = r)),
    );
    const pError = openWorkspaceChangePathTab({
      projectId: 1,
      sessionId: 506,
      filePath: "src/old2.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    updateSessionCache(506, (c) => ({ ...c, changeTab: null }));
    rejectSlow(new Error("late err"));
    await pError;
    expect(store.get(506)?.changeTab).toBeNull();
  });

  it("createWorkspacePathOpeners 按 readSessionId ?? sessionId 解析 projectId 并支持文件与 Diff 打开", async () => {
    readFileMock.mockReset();
    readFileMock.mockResolvedValueOnce({
      filePath: "src/f.ts",
      language: "typescript",
      content: "ok",
      modifiedAt: 1,
      sizeBytes: 2,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    });
    readDiffMock.mockResolvedValueOnce(makeDiff("src/d.ts"));

    const { store, updateSessionCache } = createCacheStore();
    const resolveProjectId = vi.fn((sid: number) => (sid === 501 ? 88 : 11));
    const openers = createWorkspacePathOpeners({
      resolveProjectId,
      updateSessionCache,
      translateError: (e) => String(e),
    });

    openers.openFilePathForSession(-30, "src/f.ts", 501);
    openers.openChangePathForSession(-30, "src/d.ts", 501);
    await vi.waitFor(() => {
      expect(store.get(-30)?.fileTab?.isLoading).toBe(false);
      expect(store.get(-30)?.changeTab?.mode).toBe("file");
      if (store.get(-30)?.changeTab?.mode === "file") {
        expect(
          (store.get(-30)?.changeTab as { isLoading: boolean }).isLoading,
        ).toBe(false);
      }
    });

    expect(resolveProjectId).toHaveBeenCalledWith(501);
    expect(readFileMock).toHaveBeenCalledWith({
      projectId: 88,
      sessionId: 501,
      filePath: "src/f.ts",
    });
    expect(readDiffMock).toHaveBeenCalledWith({
      projectId: 88,
      sessionId: 501,
      filePath: "src/d.ts",
    });
  });
});
