import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  readProjectWorktreeDiff,
  type WorkspaceChangedFile,
  type WorkspaceCommitChangedFile,
  type WorkspaceCommitRecord,
  type WorkspaceDiffContent,
} from "./session-workspace-commands";
import {
  clearSessionWorkspaceCache,
  clearSessionWorkspaceCacheForTest,
  useSessionWorkspaceCache,
} from "./use-session-workspace-cache";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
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

const readDiffMock = vi.mocked(readProjectWorktreeDiff);

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCommitFiles(count: number): WorkspaceCommitChangedFile[] {
  return Array.from({ length: count }, (_, index) => ({
    filePath: `src/file-${index}.ts`,
    oldPath: null,
    fileName: `file-${index}.ts`,
    kind: "modified",
    status: "M",
  }));
}

function makeDiff(
  filePath: string,
  modifiedContent = "new",
): WorkspaceDiffContent {
  return {
    filePath,
    oldPath: null,
    kind: "modified",
    language: "typescript",
    originalContent: "old",
    modifiedContent,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    originalPreviewBytesBase64: "",
    modifiedPreviewBytesBase64: "",
  };
}

function renderSessionCacheHook(sessionId = 101) {
  return renderHook(
    ({ sid }: { sid: number }) =>
      useSessionWorkspaceCache({
        projectId: 1,
        sessionId: sid,
        isSidePanelOpen: false,
        isWorkspaceVisible: false,
      }),
    { initialProps: { sid: sessionId }, wrapper },
  );
}

describe("useSessionWorkspaceCache multi-diff batching and generation cancellation", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    readDiffMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("batches multi-diff updates in 50ms windows, isolates single-file errors, and flushes trailing items on completion", async () => {
    vi.useFakeTimers();
    const d0 = createDeferred<WorkspaceDiffContent>();
    const d1 = createDeferred<WorkspaceDiffContent>();
    const d2 = createDeferred<WorkspaceDiffContent>();
    const deferredByPath = new Map([
      ["src/file-0.ts", d0],
      ["src/file-1.ts", d1],
      ["src/file-2.ts", d2],
    ]);
    readDiffMock.mockImplementation(
      ({ filePath }) => deferredByPath.get(filePath)!.promise,
    );

    const commit: WorkspaceCommitRecord = {
      hash: "commit-1",
      shortHash: "c1",
      message: "batch test",
      authorName: "dev",
      committedAt: 1,
      files: makeCommitFiles(3),
      isPushed: false,
      isCreatedInWorktree: false,
    };

    const { result } = renderSessionCacheHook();
    act(() => {
      result.current.openCommitChanges(commit, "details");
    });

    const versionBeforeBatch = result.current.cacheVersion;

    await act(async () => {
      d0.resolve(makeDiff("src/file-0.ts"));
      d1.reject({ code: "WORKSPACE_DIFF_FAILED", message: "boom-1" });
      await Promise.resolve();
    });

    // 未满 50ms 时不刷新缓存版本
    await act(async () => {
      await vi.advanceTimersByTimeAsync(49);
    });
    expect(result.current.cacheVersion).toBe(versionBeforeBatch);

    // 到 50ms 时合批写入：cacheVersion 仅递增 1 次，且单文件错误不阻塞兄弟文件
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current.cacheVersion).toBe(versionBeforeBatch + 1);
    expect(result.current.changeTab?.mode).toBe("multi");
    if (result.current.changeTab?.mode === "multi") {
      expect(result.current.changeTab.multiDiff.files[0].diff).not.toBeNull();
      expect(
        result.current.changeTab.multiDiff.files[1].errorMessage,
      ).not.toBeNull();
      expect(result.current.changeTab.multiDiff.files[2].isLoading).toBe(true);
    }

    // 尾批在完成时立即同步 flush
    await act(async () => {
      d2.resolve(makeDiff("src/file-2.ts"));
      await Promise.resolve();
    });
    expect(result.current.cacheVersion).toBe(versionBeforeBatch + 2);
    if (result.current.changeTab?.mode === "multi") {
      expect(result.current.changeTab.multiDiff.files[2].isLoading).toBe(false);
      expect(result.current.changeTab.multiDiff.files[2].diff).not.toBeNull();
    }
  });

  it("handles empty commit files without IPC", () => {
    const commit: WorkspaceCommitRecord = {
      hash: "empty-hash",
      shortHash: "empty",
      message: "empty",
      authorName: "dev",
      committedAt: 1,
      files: [],
      isPushed: false,
      isCreatedInWorktree: false,
    };

    const { result } = renderSessionCacheHook();
    act(() => {
      result.current.openCommitChanges(commit, "summary");
    });

    expect(readDiffMock).not.toHaveBeenCalled();
    expect(result.current.changeTab).toMatchObject({
      mode: "multi",
      commitHash: "empty-hash",
      multiDiff: { commitHash: "empty-hash", mode: "summary", files: [] },
    });
  });

  it("cancels queued workers and stale responses across A -> B -> A commit switches", async () => {
    vi.useFakeTimers();
    const deferredsA = Array.from({ length: 6 }, () =>
      createDeferred<WorkspaceDiffContent>(),
    );
    const filesA = makeCommitFiles(6);
    const commitA: WorkspaceCommitRecord = {
      hash: "commit-a",
      shortHash: "ca",
      message: "a",
      authorName: "dev",
      committedAt: 1,
      files: filesA,
      isPushed: false,
      isCreatedInWorktree: false,
    };
    const commitB: WorkspaceCommitRecord = {
      hash: "commit-b",
      shortHash: "cb",
      message: "b",
      authorName: "dev",
      committedAt: 2,
      files: makeCommitFiles(1),
      isPushed: false,
      isCreatedInWorktree: false,
    };

    let phase: "a1" | "b" | "a2" = "a1";
    const deferredB = createDeferred<WorkspaceDiffContent>();
    const deferredsA2 = Array.from({ length: 6 }, () =>
      createDeferred<WorkspaceDiffContent>(),
    );

    readDiffMock.mockImplementation(({ filePath }) => {
      const idx = Number(filePath.replace("src/file-", "").replace(".ts", ""));
      if (phase === "a1") return deferredsA[idx].promise;
      if (phase === "b") return deferredB.promise;
      return deferredsA2[idx].promise;
    });

    const { result } = renderSessionCacheHook();
    act(() => {
      result.current.openCommitChanges(commitA, "details");
    });
    expect(readDiffMock).toHaveBeenCalledTimes(5);

    // 切换到 commitB 再切回 commitA（同 commitHash，靠 generation 区分）
    phase = "b";
    act(() => {
      result.current.openCommitChanges(commitB, "details");
    });
    phase = "a2";
    act(() => {
      result.current.openCommitChanges(commitA, "details");
    });

    const callsAfterReopenA = readDiffMock.mock.calls.length;
    await act(async () => {
      deferredsA.forEach((d, idx) =>
        d.resolve(makeDiff(`src/file-${idx}.ts`, "stale-a1")),
      );
      deferredB.resolve(makeDiff("src/file-0.ts", "stale-b"));
      await vi.advanceTimersByTimeAsync(100);
    });

    // a1 第 6 个文件与旧响应均被拦截，未写入当前 commitA 第二轮
    expect(readDiffMock).toHaveBeenCalledTimes(callsAfterReopenA);
    if (result.current.changeTab?.mode === "multi") {
      expect(result.current.changeTab.multiDiff.files[0].isLoading).toBe(true);
    }

    await act(async () => {
      deferredsA2.forEach((d, idx) =>
        d.resolve(makeDiff(`src/file-${idx}.ts`, "fresh-a2")),
      );
      await vi.advanceTimersByTimeAsync(100);
    });
    if (result.current.changeTab?.mode === "multi") {
      expect(
        result.current.changeTab.multiDiff.files[0].diff?.modifiedContent,
      ).toBe("fresh-a2");
    }
  });

  it("cancels in-flight multi-diff when opening a single uncommitted or committed change, opening path, or closing tab", async () => {
    vi.useFakeTimers();

    const triggerAndVerifyCancel = async (
      triggerCancel: (
        hook: ReturnType<typeof renderSessionCacheHook>["result"],
      ) => void,
    ) => {
      clearSessionWorkspaceCacheForTest();
      readDiffMock.mockReset();

      const deferreds = Array.from({ length: 6 }, () =>
        createDeferred<WorkspaceDiffContent>(),
      );
      const singleDeferred = createDeferred<WorkspaceDiffContent>();
      readDiffMock.mockImplementation(({ commitHash, filePath }) => {
        if (!commitHash || filePath === "src/single.ts") {
          return singleDeferred.promise;
        }
        const idx = Number(
          filePath.replace("src/file-", "").replace(".ts", ""),
        );
        return deferreds[idx].promise;
      });

      const commit: WorkspaceCommitRecord = {
        hash: "multi-cancel",
        shortHash: "mc",
        message: "cancel",
        authorName: "dev",
        committedAt: 1,
        files: makeCommitFiles(6),
        isPushed: false,
        isCreatedInWorktree: false,
      };

      const { result } = renderSessionCacheHook();
      act(() => {
        result.current.openCommitChanges(commit, "details");
      });
      expect(readDiffMock).toHaveBeenCalledTimes(5);

      act(() => {
        triggerCancel(result);
      });
      const callsRightAfterCancel = readDiffMock.mock.calls.length;

      await act(async () => {
        deferreds
          .slice(0, 5)
          .forEach((d, idx) => d.resolve(makeDiff(`src/file-${idx}.ts`)));
        await vi.advanceTimersByTimeAsync(100);
      });

      // 第 6 个排队的 multi-diff 文件绝不再触发 IPC
      expect(readDiffMock).toHaveBeenCalledTimes(callsRightAfterCancel);
      expect(readDiffMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ filePath: "src/file-5.ts" }),
      );
      expect(result.current.changeTab?.mode).not.toBe("multi");
    };

    const singleFile: WorkspaceChangedFile = {
      filePath: "src/single.ts",
      oldPath: null,
      fileName: "single.ts",
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "h",
      metadataSignature: "s",
    };
    const singleCommitFile: WorkspaceCommitChangedFile = {
      filePath: "src/single.ts",
      oldPath: null,
      fileName: "single.ts",
      kind: "modified",
      status: "M",
    };

    await triggerAndVerifyCancel((r) => r.current.openChange(singleFile));
    await triggerAndVerifyCancel((r) =>
      r.current.openCommittedChange("other-commit", singleCommitFile),
    );
    await triggerAndVerifyCancel((r) =>
      r.current.openChangePathForSession(101, "src/single.ts"),
    );
    await triggerAndVerifyCancel((r) => r.current.closeWorkspaceTab("changes"));
  });

  it("cancels in-flight multi-diff on clearSessionWorkspaceCache and prevents resurrection when sessionId is reused", async () => {
    vi.useFakeTimers();
    const deferredsOld = Array.from({ length: 6 }, () =>
      createDeferred<WorkspaceDiffContent>(),
    );
    const deferredsNew = Array.from({ length: 6 }, () =>
      createDeferred<WorkspaceDiffContent>(),
    );
    let isNewSession = false;
    readDiffMock.mockImplementation(({ filePath }) => {
      const idx = Number(filePath.replace("src/file-", "").replace(".ts", ""));
      return (isNewSession ? deferredsNew : deferredsOld)[idx].promise;
    });

    const commit: WorkspaceCommitRecord = {
      hash: "reuse-hash",
      shortHash: "rh",
      message: "reuse",
      authorName: "dev",
      committedAt: 1,
      files: makeCommitFiles(6),
      isPushed: false,
      isCreatedInWorktree: false,
    };

    const hook1 = renderSessionCacheHook(777);
    act(() => {
      hook1.result.current.openCommitChanges(commit, "details");
    });
    expect(readDiffMock).toHaveBeenCalledTimes(5);
    hook1.unmount();

    // 删除会话清理缓存，随后同一 sessionId 被新会话复用并打开同一提交
    act(() => {
      clearSessionWorkspaceCache(777);
    });
    isNewSession = true;
    const hook2 = renderSessionCacheHook(777);
    act(() => {
      hook2.result.current.openCommitChanges(commit, "details");
    });
    const callsAfterReuse = readDiffMock.mock.calls.length;

    await act(async () => {
      deferredsOld.forEach((d, idx) =>
        d.resolve(makeDiff(`src/file-${idx}.ts`, "zombie-old")),
      );
      await vi.advanceTimersByTimeAsync(100);
    });

    // 旧会话的排队第 6 项未发 IPC，旧数据也未覆写新会话
    expect(readDiffMock).toHaveBeenCalledTimes(callsAfterReuse);
    if (hook2.result.current.changeTab?.mode === "multi") {
      expect(hook2.result.current.changeTab.multiDiff.files[0].isLoading).toBe(
        true,
      );
    }

    await act(async () => {
      deferredsNew.forEach((d, idx) =>
        d.resolve(makeDiff(`src/file-${idx}.ts`, "fresh-new")),
      );
      await vi.advanceTimersByTimeAsync(100);
    });
    if (hook2.result.current.changeTab?.mode === "multi") {
      expect(
        hook2.result.current.changeTab.multiDiff.files[0].diff?.modifiedContent,
      ).toBe("fresh-new");
    }
  });
});
