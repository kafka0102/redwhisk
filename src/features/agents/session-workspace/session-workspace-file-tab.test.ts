import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionWorkspaceCache } from "./session-workspace-cache-types";
import {
  readProjectWorktreeFile,
  type WorkspaceFileContent,
} from "./session-workspace-commands";
import { openWorkspaceFileTab } from "./session-workspace-file-tab";

vi.mock("./session-workspace-commands", () => ({
  readProjectWorktreeFile: vi.fn(),
}));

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

function makeFileContent(filePath: string): WorkspaceFileContent {
  return {
    filePath,
    language: "typescript",
    content: "export const ok = true;",
    modifiedAt: 1000,
    sizeBytes: 24,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
  };
}

describe("openWorkspaceFileTab", () => {
  beforeEach(() => {
    readFileMock.mockReset();
  });

  it("写宿主 sessionId 缓存桶但按 readSessionId 读盘，省略 readSessionId 时回退 sessionId", async () => {
    const content = makeFileContent("src/member.ts");
    readFileMock.mockResolvedValueOnce(content);
    const { store, updateSessionCache } = createCacheStore();

    await openWorkspaceFileTab({
      projectId: 7,
      sessionId: -30,
      readSessionId: 501,
      filePath: "src/member.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });

    expect(readFileMock).toHaveBeenCalledWith({
      projectId: 7,
      sessionId: 501,
      filePath: "src/member.ts",
    });
    expect(store.get(501)).toBeUndefined();
    expect(store.get(-30)?.activeWorkspaceTab).toBe("file");
    expect(store.get(-30)?.fileTab).toMatchObject({
      fileName: "member.ts",
      filePath: "src/member.ts",
      content,
      isLoading: false,
      errorMessage: null,
    });

    const hostContent = makeFileContent("src/host.ts");
    readFileMock.mockResolvedValueOnce(hostContent);
    await openWorkspaceFileTab({
      projectId: 7,
      sessionId: 101,
      filePath: "src/host.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(readFileMock).toHaveBeenLastCalledWith({
      projectId: 7,
      sessionId: 101,
      filePath: "src/host.ts",
    });
    expect(store.get(101)?.fileTab?.content).toEqual(hostContent);
  });

  it("effectiveReadSessionId <= 0（合成负 ID 无 readSessionId 或显式传 <= 0）时零 IPC 且不落 loading", async () => {
    const { store, updateSessionCache } = createCacheStore();

    await openWorkspaceFileTab({
      projectId: 7,
      sessionId: -30,
      filePath: "src/a.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    await openWorkspaceFileTab({
      projectId: 7,
      sessionId: 101,
      readSessionId: 0,
      filePath: "src/b.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    await openWorkspaceFileTab({
      projectId: 7,
      sessionId: 101,
      readSessionId: -8,
      filePath: "src/c.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });

    expect(readFileMock).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it("已有同路径文件 Tab 时不重复读盘，仅在非 file tab 时切过去；失败时落 errorMessage", async () => {
    const content = makeFileContent("src/cached.ts");
    const { store, updateSessionCache } = createCacheStore({
      10: {
        activeWorkspaceTab: "session",
        fileTab: {
          fileName: "cached.ts",
          filePath: "src/cached.ts",
          content,
          isLoading: false,
          errorMessage: null,
        },
      },
    });

    await openWorkspaceFileTab({
      projectId: 1,
      sessionId: 10,
      filePath: "src/cached.ts",
      updateSessionCache,
      translateError: (e) => String(e),
    });
    expect(readFileMock).not.toHaveBeenCalled();
    expect(store.get(10)?.activeWorkspaceTab).toBe("file");

    readFileMock.mockRejectedValueOnce(new Error("read failed"));
    await openWorkspaceFileTab({
      projectId: 1,
      sessionId: 11,
      filePath: "src/err.ts",
      updateSessionCache,
      translateError: (err) => `ERR:${(err as Error).message}`,
    });
    expect(store.get(11)?.fileTab).toMatchObject({
      filePath: "src/err.ts",
      content: null,
      errorMessage: "ERR:read failed",
      isLoading: false,
    });
  });
});
