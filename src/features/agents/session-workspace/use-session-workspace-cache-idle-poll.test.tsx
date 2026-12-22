import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  clearSessionWorkspaceCache,
  clearSessionWorkspaceCacheForTest,
  defaultWorkspaceCache,
  getChangesRequestSequence,
  getCommitHistoryRequestSequence,
  getSessionWorkspaceCache,
  MAX_SESSION_WORKSPACE_CACHE_ENTRIES,
  nextChangesRequestSequence,
  nextCommitHistoryRequestSequence,
  peekSessionWorkspaceCache,
  writeSessionWorkspaceCache,
} from "./session-workspace-cache-store";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeCommitHistory,
  type WorkspaceChangedFile,
  type WorkspaceCommitRecord,
} from "./session-workspace-commands";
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

const changesMock = vi.mocked(getProjectWorktreeChanges);
const historyMock = vi.mocked(getProjectWorktreeCommitHistory);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLocale="en">{children}</I18nProvider>;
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

function makeChangedFile(filePath: string): WorkspaceChangedFile {
  return {
    filePath,
    oldPath: null,
    fileName: filePath.split("/").pop() ?? filePath,
    kind: "modified",
    status: " M",
    additions: 1,
    deletions: 0,
    isBinary: false,
    contentHash: `${filePath}:hash`,
    metadataSignature: `${filePath}:meta`,
  };
}

function makeCommit(hash: string): WorkspaceCommitRecord {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    message: `feat: ${hash}`,
    authorName: "Alice",
    committedAt: 1,
    files: [],
    isPushed: false,
    isCreatedInWorktree: false,
  };
}

interface TrackedHookProps {
  projectId?: number;
  sessionId?: number | null;
  isSidePanelOpen?: boolean;
  isWorkspaceVisible?: boolean;
}

function renderTrackedCacheHook(
  initialProps: TrackedHookProps = {
    projectId: 1,
    sessionId: 1,
    isSidePanelOpen: false,
    isWorkspaceVisible: false,
  },
) {
  let renderCount = 0;
  const rendered = renderHook(
    (props: TrackedHookProps) => {
      renderCount += 1;
      return useSessionWorkspaceCache({
        projectId: props.projectId ?? 1,
        sessionId: props.sessionId === undefined ? 1 : props.sessionId,
        isSidePanelOpen: props.isSidePanelOpen ?? false,
        isWorkspaceVisible: props.isWorkspaceVisible ?? false,
      });
    },
    { initialProps, wrapper },
  );
  return {
    ...rendered,
    getRenderCount: () => renderCount,
    resetRenderCount: () => {
      renderCount = 0;
    },
  };
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useSessionWorkspaceCache idle poll no-rerender", () => {
  beforeEach(() => {
    changesMock.mockReset();
    historyMock.mockReset();
    changesMock.mockResolvedValue({ signature: "changes-empty", files: [] });
    historyMock.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    clearSessionWorkspaceCacheForTest();
  });

  it("removes request sequence fields from SessionWorkspaceCache data object", () => {
    const cache = defaultWorkspaceCache(1);
    expect("changesRequestSequence" in cache).toBe(false);
    expect("commitHistoryRequestSequence" in cache).toBe(false);
  });

  it("changes: renders on first load, skips rerender on identical signature, and updates on signature change", async () => {
    const firstFile = makeChangedFile("src/a.ts");
    const secondFile = makeChangedFile("src/b.ts");
    const deferred = createDeferred<{
      signature: string;
      files: WorkspaceChangedFile[];
    }>();
    changesMock.mockReturnValueOnce(deferred.promise);

    const hook = renderTrackedCacheHook();
    hook.resetRenderCount();

    let firstRefresh!: Promise<void>;
    await act(async () => {
      firstRefresh = hook.result.current.refreshChanges();
      await Promise.resolve();
    });
    expect(hook.result.current.isChangesLoading).toBe(true);
    expect(hook.getRenderCount()).toBe(1);

    await act(async () => {
      deferred.resolve({ signature: "sig-1", files: [firstFile] });
      await firstRefresh;
    });
    expect(hook.result.current.isChangesLoading).toBe(false);
    expect(hook.result.current.changes).toEqual([firstFile]);
    expect(peekSessionWorkspaceCache(1)?.hasChangesDisplay).toBe(true);
    expect(hook.getRenderCount()).toBe(2);

    const afterFirstCacheRef = peekSessionWorkspaceCache(1);
    const idleDeferred = createDeferred<{
      signature: string;
      files: WorkspaceChangedFile[];
    }>();
    changesMock.mockReturnValueOnce(idleDeferred.promise);
    hook.resetRenderCount();

    let idleRefresh!: Promise<void>;
    await act(async () => {
      idleRefresh = hook.result.current.refreshChanges();
      await Promise.resolve();
    });
    expect(hook.getRenderCount()).toBe(0);
    expect(peekSessionWorkspaceCache(1)).toBe(afterFirstCacheRef);

    await act(async () => {
      idleDeferred.resolve({
        signature: "sig-1",
        files: [makeChangedFile("src/a.ts")],
      });
      await idleRefresh;
    });
    expect(hook.getRenderCount()).toBe(0);
    expect(peekSessionWorkspaceCache(1)).toBe(afterFirstCacheRef);

    changesMock.mockResolvedValueOnce({
      signature: "sig-2",
      files: [secondFile],
    });
    hook.resetRenderCount();

    await act(async () => {
      await hook.result.current.refreshChanges();
    });
    expect(hook.getRenderCount()).toBe(1);
    expect(hook.result.current.changes).toEqual([secondFile]);
  });

  it("changes: updates on display/error/unavailable guard mismatch and settles loading in finally when signature matches", async () => {
    const baseFile = makeChangedFile("src/guard.ts");
    const cases: Array<{
      name: string;
      patch: Record<string, unknown>;
      verify: () => void;
    }> = [
      {
        name: "hasChangesDisplay false",
        patch: { hasChangesDisplay: false },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.hasChangesDisplay).toBe(true);
        },
      },
      {
        // 回归用例：锁定 finally 同步 reconcileResourceLoading 收口 isChangesLoading: false（非短路条件）
        name: "isChangesLoading true settled by finally reconcile",
        patch: { isChangesLoading: true },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.isChangesLoading).toBe(false);
        },
      },
      {
        name: "changesErrorMessage non-null during response",
        patch: { changesErrorMessage: "mid-flight error" },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.changesErrorMessage).toBeNull();
        },
      },
      {
        name: "isChangesUnavailable true",
        patch: { isChangesUnavailable: true },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.isChangesUnavailable).toBe(
            false,
          );
        },
      },
    ];

    const hook = renderTrackedCacheHook();
    for (const item of cases) {
      const deferred = createDeferred<{
        signature: string;
        files: WorkspaceChangedFile[];
      }>();
      writeSessionWorkspaceCache(
        1,
        {
          ...defaultWorkspaceCache(1),
          changes: [baseFile],
          lastChangesSignature: "sig-same",
          hasChangesDisplay: true,
          isChangesLoading: false,
          changesErrorMessage: null,
          isChangesUnavailable: false,
        },
        1,
      );
      changesMock.mockReturnValueOnce(deferred.promise);
      let pending!: Promise<void>;
      await act(async () => {
        pending = hook.result.current.refreshChanges();
        await Promise.resolve();
      });
      writeSessionWorkspaceCache(
        1,
        {
          ...(peekSessionWorkspaceCache(1) ?? defaultWorkspaceCache(1)),
          ...item.patch,
        },
        1,
      );
      hook.rerender({
        projectId: 1,
        sessionId: 1,
        isSidePanelOpen: false,
        isWorkspaceVisible: false,
      });
      hook.resetRenderCount();
      await act(async () => {
        deferred.resolve({ signature: "sig-same", files: [baseFile] });
        await pending;
      });
      expect(hook.getRenderCount(), item.name).toBe(1);
      item.verify();
    }
  });

  it("changes: error recovery updates once and subsequent steady poll does not rerender", async () => {
    const file = makeChangedFile("src/recover.ts");
    changesMock.mockResolvedValueOnce({ signature: "sig-1", files: [file] });

    const hook = renderTrackedCacheHook();
    await act(async () => {
      await hook.result.current.refreshChanges();
    });

    changesMock.mockRejectedValueOnce(new Error("network down"));
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshChanges();
    });
    expect(hook.result.current.changesErrorMessage).not.toBeNull();
    expect(hook.getRenderCount()).toBe(1);

    changesMock.mockResolvedValueOnce({ signature: "sig-1", files: [file] });
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshChanges();
    });
    expect(hook.result.current.changesErrorMessage).toBeNull();
    expect(hook.getRenderCount()).toBe(1);

    changesMock.mockResolvedValueOnce({ signature: "sig-1", files: [file] });
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshChanges();
    });
    expect(hook.getRenderCount()).toBe(0);
  });

  it("changes: skips rerender in catch when errorMessage and unavailable match, and settles loading in finally", async () => {
    const hook = renderTrackedCacheHook();
    const sameErr = "same boom";

    const runCatchCase = async (
      midFlightPatch: Partial<ReturnType<typeof defaultWorkspaceCache>>,
      error: unknown,
    ) => {
      const deferred = createDeferred<{
        signature: string;
        files: WorkspaceChangedFile[];
      }>();
      writeSessionWorkspaceCache(
        1,
        {
          ...defaultWorkspaceCache(1),
          hasChangesDisplay: true,
          isChangesLoading: false,
          changesErrorMessage: null,
          isChangesUnavailable: false,
        },
        1,
      );
      changesMock.mockReturnValueOnce(deferred.promise);
      let pending!: Promise<void>;
      await act(async () => {
        pending = hook.result.current.refreshChanges();
        await Promise.resolve();
      });
      writeSessionWorkspaceCache(
        1,
        {
          ...(peekSessionWorkspaceCache(1) ?? defaultWorkspaceCache(1)),
          ...midFlightPatch,
        },
        1,
      );
      hook.rerender({
        projectId: 1,
        sessionId: 1,
        isSidePanelOpen: false,
        isWorkspaceVisible: false,
      });
      hook.resetRenderCount();
      await act(async () => {
        deferred.reject(error);
        await pending;
      });
      return hook.getRenderCount();
    };

    expect(
      await runCatchCase(
        {
          isChangesLoading: false,
          changesErrorMessage: sameErr,
          isChangesUnavailable: false,
        },
        new Error(sameErr),
      ),
    ).toBe(0);
    // 回归用例：锁定 catch 短路后由 finally 同步 reconcileResourceLoading 收口 isChangesLoading: false
    expect(
      await runCatchCase(
        {
          isChangesLoading: true,
          changesErrorMessage: sameErr,
          isChangesUnavailable: false,
        },
        new Error(sameErr),
      ),
    ).toBe(1);
    expect(peekSessionWorkspaceCache(1)?.isChangesLoading).toBe(false);
    expect(
      await runCatchCase(
        {
          isChangesLoading: false,
          changesErrorMessage: "other boom",
          isChangesUnavailable: false,
        },
        new Error(sameErr),
      ),
    ).toBe(1);
    expect(
      await runCatchCase(
        {
          isChangesLoading: false,
          changesErrorMessage: sameErr,
          isChangesUnavailable: true,
        },
        new Error(sameErr),
      ),
    ).toBe(1);
  });

  it("changes: clears stale changes, display flag, and signature on WorkspaceRoot error without rerendering repeats or clearing transient errors", async () => {
    const file = makeChangedFile("src/stale.ts");
    const sameRootErr = "Workspace directory does not exist";
    const workspaceRootError = {
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: sameRootErr,
      details: [{ "@type": "WorkspaceRoot", path: "/missing-worktree" }],
    };
    const hook = renderTrackedCacheHook();

    const runWorkspaceErrorCase = async (
      midFlightPatch: Partial<ReturnType<typeof defaultWorkspaceCache>>,
      error: unknown,
    ) => {
      const deferred = createDeferred<{
        signature: string;
        files: WorkspaceChangedFile[];
      }>();
      writeSessionWorkspaceCache(
        1,
        {
          ...defaultWorkspaceCache(1),
          hasChangesDisplay: true,
          isChangesLoading: false,
          changesErrorMessage: null,
          isChangesUnavailable: false,
        },
        1,
      );
      changesMock.mockReturnValueOnce(deferred.promise);
      let pending!: Promise<void>;
      await act(async () => {
        pending = hook.result.current.refreshChanges();
        await Promise.resolve();
      });
      writeSessionWorkspaceCache(
        1,
        {
          ...(peekSessionWorkspaceCache(1) ?? defaultWorkspaceCache(1)),
          ...midFlightPatch,
        },
        1,
      );
      hook.rerender({
        projectId: 1,
        sessionId: 1,
        isSidePanelOpen: false,
        isWorkspaceVisible: false,
      });
      hook.resetRenderCount();
      await act(async () => {
        deferred.reject(error);
        await pending;
      });
      return {
        renderCount: hook.getRenderCount(),
        cache: peekSessionWorkspaceCache(1),
      };
    };

    // 同一 WorkspaceRoot 错误下，changes 非空仍触发 1 次更新并清空
    const withChanges = await runWorkspaceErrorCase(
      {
        changes: [file],
        hasChangesDisplay: false,
        lastChangesSignature: null,
        changesErrorMessage: sameRootErr,
        isChangesUnavailable: true,
      },
      workspaceRootError,
    );
    expect(withChanges.renderCount).toBe(1);
    expect(withChanges.cache?.changes).toEqual([]);
    expect(withChanges.cache?.hasChangesDisplay).toBe(false);
    expect(withChanges.cache?.lastChangesSignature).toBeNull();

    // 同一 WorkspaceRoot 错误下，hasChangesDisplay 为 true 仍触发 1 次更新并复位
    const withDisplay = await runWorkspaceErrorCase(
      {
        changes: [],
        hasChangesDisplay: true,
        lastChangesSignature: null,
        changesErrorMessage: sameRootErr,
        isChangesUnavailable: true,
      },
      workspaceRootError,
    );
    expect(withDisplay.renderCount).toBe(1);
    expect(withDisplay.cache?.hasChangesDisplay).toBe(false);

    // 同一 WorkspaceRoot 错误下，lastChangesSignature 非空仍触发 1 次更新并清空
    const withSignature = await runWorkspaceErrorCase(
      {
        changes: [],
        hasChangesDisplay: false,
        lastChangesSignature: "sig-stale",
        changesErrorMessage: sameRootErr,
        isChangesUnavailable: true,
      },
      workspaceRootError,
    );
    expect(withSignature.renderCount).toBe(1);
    expect(withSignature.cache?.lastChangesSignature).toBeNull();

    // 已处于清空且相同的 WorkspaceRoot 错误态时，重复触发保持 0 次重渲染
    const repeated = await runWorkspaceErrorCase(
      {
        changes: [],
        hasChangesDisplay: false,
        lastChangesSignature: null,
        changesErrorMessage: sameRootErr,
        isChangesUnavailable: true,
      },
      workspaceRootError,
    );
    expect(repeated.renderCount).toBe(0);

    // 非 WorkspaceRoot 临时错误保留已有 changes、hasChangesDisplay 与 lastChangesSignature
    const transient = await runWorkspaceErrorCase(
      {
        changes: [file],
        hasChangesDisplay: true,
        lastChangesSignature: "sig-keep",
        changesErrorMessage: null,
        isChangesUnavailable: false,
      },
      new Error("transient network error"),
    );
    expect(transient.renderCount).toBe(1);
    expect(transient.cache?.changes).toEqual([file]);
    expect(transient.cache?.hasChangesDisplay).toBe(true);
    expect(transient.cache?.lastChangesSignature).toBe("sig-keep");
    expect(transient.cache?.isChangesUnavailable).toBe(false);
  });

  it("changes: discards out-of-order stale resolve and reject arriving after newer response", async () => {
    const staleResolveDeferred = createDeferred<{
      signature: string;
      files: WorkspaceChangedFile[];
    }>();
    const freshDeferred = createDeferred<{
      signature: string;
      files: WorkspaceChangedFile[];
    }>();
    changesMock
      .mockReturnValueOnce(staleResolveDeferred.promise)
      .mockReturnValueOnce(freshDeferred.promise);

    const hook = renderTrackedCacheHook({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    let stalePromise!: Promise<void>;
    await act(async () => {
      stalePromise = hook.result.current.refreshChanges();
    });

    hook.rerender({
      projectId: 2,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    let freshPromise!: Promise<void>;
    await act(async () => {
      freshPromise = hook.result.current.refreshChanges();
    });

    const freshFile = makeChangedFile("src/fresh.ts");
    await act(async () => {
      freshDeferred.resolve({ signature: "sig-fresh", files: [freshFile] });
      await freshPromise;
    });
    expect(hook.result.current.changes).toEqual([freshFile]);

    hook.resetRenderCount();
    await act(async () => {
      staleResolveDeferred.resolve({
        signature: "sig-stale",
        files: [makeChangedFile("src/stale.ts")],
      });
      await stalePromise;
    });
    expect(hook.result.current.changes).toEqual([freshFile]);
    expect(hook.getRenderCount()).toBe(0);

    const staleRejectDeferred = createDeferred<{
      signature: string;
      files: WorkspaceChangedFile[];
    }>();
    changesMock.mockReturnValueOnce(staleRejectDeferred.promise);
    hook.rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    let staleRejectPromise!: Promise<void>;
    await act(async () => {
      staleRejectPromise = hook.result.current.refreshChanges();
    });
    nextChangesRequestSequence(1);
    hook.resetRenderCount();
    await act(async () => {
      staleRejectDeferred.reject(new Error("stale failure"));
      await staleRejectPromise;
    });
    expect(hook.result.current.changesErrorMessage).toBeNull();
    expect(hook.getRenderCount()).toBe(0);
  });

  it("commitHistory: renders on first load, skips rerender on identical signature, and updates on change", async () => {
    const firstCommit = makeCommit("1111111aaaaaaa");
    const secondCommit = makeCommit("2222222bbbbbbb");
    const firstDeferred = createDeferred<{
      signature: string;
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch?: string | null;
      hasMore: boolean;
    }>();
    historyMock.mockReturnValueOnce(firstDeferred.promise);

    const hook = renderTrackedCacheHook();
    hook.resetRenderCount();

    let firstRefresh!: Promise<void>;
    await act(async () => {
      firstRefresh = hook.result.current.refreshCommitHistory();
      await Promise.resolve();
    });
    expect(hook.result.current.isCommitHistoryLoading).toBe(true);
    expect(hook.getRenderCount()).toBe(1);

    await act(async () => {
      firstDeferred.resolve({
        signature: "hist-1",
        commits: [firstCommit],
        isWorktree: true,
        baseBranch: "main",
        hasMore: false,
      });
      await firstRefresh;
    });
    expect(hook.result.current.isCommitHistoryLoading).toBe(false);
    expect(hook.result.current.commitHistory).toEqual([firstCommit]);
    expect(hook.result.current.isCommitFromWorktree).toBe(true);
    expect(hook.result.current.baseBranch).toBe("main");
    expect(hook.getRenderCount()).toBe(2);

    const afterFirstCacheRef = peekSessionWorkspaceCache(1);
    const idleDeferred = createDeferred<{
      signature: string;
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch?: string | null;
      hasMore: boolean;
    }>();
    historyMock.mockReturnValueOnce(idleDeferred.promise);
    hook.resetRenderCount();

    let idleRefresh!: Promise<void>;
    await act(async () => {
      idleRefresh = hook.result.current.refreshCommitHistory();
      await Promise.resolve();
    });
    expect(hook.getRenderCount()).toBe(0);
    expect(peekSessionWorkspaceCache(1)).toBe(afterFirstCacheRef);

    await act(async () => {
      idleDeferred.resolve({
        signature: "hist-1",
        commits: [makeCommit("1111111aaaaaaa")],
        isWorktree: true,
        baseBranch: "main",
        hasMore: false,
      });
      await idleRefresh;
    });
    expect(hook.getRenderCount()).toBe(0);
    expect(peekSessionWorkspaceCache(1)).toBe(afterFirstCacheRef);

    historyMock.mockResolvedValueOnce({
      signature: "hist-2",
      commits: [secondCommit],
      isWorktree: true,
      hasMore: true,
    });
    hook.resetRenderCount();

    await act(async () => {
      await hook.result.current.refreshCommitHistory();
    });
    expect(hook.getRenderCount()).toBe(1);
    expect(hook.result.current.commitHistory).toEqual([secondCommit]);
    expect(hook.result.current.baseBranch).toBeNull();
    expect(hook.result.current.hasMoreCommitHistory).toBe(true);
  });

  it("commitHistory: updates on metadata/display/error guard mismatch and settles loading in finally when signature matches", async () => {
    const commit = makeCommit("5555555ddddddd");
    const cases: Array<{
      name: string;
      patch: Record<string, unknown>;
      response?: Partial<{
        isWorktree: boolean;
        baseBranch: string | null;
      }>;
      verify: () => void;
    }> = [
      {
        name: "isCommitFromWorktree changed",
        patch: {},
        response: { isWorktree: true },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.isCommitFromWorktree).toBe(true);
        },
      },
      {
        name: "baseBranch changed",
        patch: {},
        response: { baseBranch: "develop" },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.baseBranch).toBe("develop");
        },
      },
      {
        name: "hasCommitHistoryDisplay false",
        patch: { hasCommitHistoryDisplay: false },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.hasCommitHistoryDisplay).toBe(
            true,
          );
        },
      },
      {
        // 回归用例：锁定 finally 同步 reconcileResourceLoading 收口 isCommitHistoryLoading: false（非短路条件）
        name: "isCommitHistoryLoading true settled by finally reconcile",
        patch: { isCommitHistoryLoading: true },
        verify: () => {
          expect(peekSessionWorkspaceCache(1)?.isCommitHistoryLoading).toBe(
            false,
          );
        },
      },
      {
        name: "commitHistoryErrorMessage non-null during response",
        patch: { commitHistoryErrorMessage: "mid-flight error" },
        verify: () => {
          expect(
            peekSessionWorkspaceCache(1)?.commitHistoryErrorMessage,
          ).toBeNull();
        },
      },
      {
        name: "loadMoreCommitHistoryErrorMessage non-null",
        patch: { loadMoreCommitHistoryErrorMessage: "page error" },
        verify: () => {
          expect(
            peekSessionWorkspaceCache(1)?.loadMoreCommitHistoryErrorMessage,
          ).toBeNull();
        },
      },
    ];

    const hook = renderTrackedCacheHook();
    for (const item of cases) {
      const deferred = createDeferred<{
        signature: string;
        commits: WorkspaceCommitRecord[];
        isWorktree: boolean;
        baseBranch?: string | null;
        hasMore: boolean;
      }>();
      writeSessionWorkspaceCache(
        1,
        {
          ...defaultWorkspaceCache(1),
          commitHistory: [commit],
          lastCommitHistorySignature: "hist-same",
          isCommitFromWorktree: false,
          baseBranch: "main",
          hasMoreCommitHistory: false,
          hasCommitHistoryDisplay: true,
          isCommitHistoryLoading: false,
          commitHistoryErrorMessage: null,
          loadMoreCommitHistoryErrorMessage: null,
        },
        1,
      );
      historyMock.mockReturnValueOnce(deferred.promise);
      let pending!: Promise<void>;
      await act(async () => {
        pending = hook.result.current.refreshCommitHistory();
        await Promise.resolve();
      });
      writeSessionWorkspaceCache(
        1,
        {
          ...(peekSessionWorkspaceCache(1) ?? defaultWorkspaceCache(1)),
          ...item.patch,
        },
        1,
      );
      hook.rerender({
        projectId: 1,
        sessionId: 1,
        isSidePanelOpen: false,
        isWorkspaceVisible: false,
      });
      hook.resetRenderCount();
      await act(async () => {
        deferred.resolve({
          signature: "hist-same",
          commits: [commit],
          isWorktree: item.response?.isWorktree ?? false,
          baseBranch: item.response?.baseBranch ?? "main",
          hasMore: false,
        });
        await pending;
      });
      expect(hook.getRenderCount(), item.name).toBe(1);
      item.verify();
    }
  });

  it("commitHistory: error recovery updates once, skips catch rerender when error matches, and settles loading in finally", async () => {
    const commit = makeCommit("3333333ccccccc");
    historyMock.mockResolvedValueOnce({
      signature: "hist-1",
      commits: [commit],
      isWorktree: false,
      hasMore: false,
    });

    const hook = renderTrackedCacheHook();
    await act(async () => {
      await hook.result.current.refreshCommitHistory();
    });

    historyMock.mockRejectedValueOnce(new Error("git failed"));
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshCommitHistory();
    });
    expect(hook.result.current.commitHistoryErrorMessage).not.toBeNull();
    expect(hook.getRenderCount()).toBe(1);

    historyMock.mockResolvedValueOnce({
      signature: "hist-1",
      commits: [commit],
      isWorktree: false,
      hasMore: false,
    });
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshCommitHistory();
    });
    expect(hook.result.current.commitHistoryErrorMessage).toBeNull();
    expect(hook.getRenderCount()).toBe(1);

    historyMock.mockResolvedValueOnce({
      signature: "hist-1",
      commits: [commit],
      isWorktree: false,
      hasMore: false,
    });
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshCommitHistory();
    });
    expect(hook.getRenderCount()).toBe(0);

    const runCatchCase = async (
      midFlightPatch: Partial<ReturnType<typeof defaultWorkspaceCache>>,
    ) => {
      const deferred = createDeferred<{
        signature: string;
        commits: WorkspaceCommitRecord[];
        isWorktree: boolean;
        hasMore: boolean;
      }>();
      writeSessionWorkspaceCache(
        1,
        {
          ...defaultWorkspaceCache(1),
          hasCommitHistoryDisplay: true,
          isCommitHistoryLoading: false,
          commitHistoryErrorMessage: null,
        },
        1,
      );
      historyMock.mockReturnValueOnce(deferred.promise);
      let pending!: Promise<void>;
      await act(async () => {
        pending = hook.result.current.refreshCommitHistory();
        await Promise.resolve();
      });
      writeSessionWorkspaceCache(
        1,
        {
          ...(peekSessionWorkspaceCache(1) ?? defaultWorkspaceCache(1)),
          ...midFlightPatch,
        },
        1,
      );
      hook.rerender({
        projectId: 1,
        sessionId: 1,
        isSidePanelOpen: false,
        isWorkspaceVisible: false,
      });
      hook.resetRenderCount();
      await act(async () => {
        deferred.reject(new Error("same git boom"));
        await pending;
      });
      return hook.getRenderCount();
    };

    expect(
      await runCatchCase({
        isCommitHistoryLoading: false,
        commitHistoryErrorMessage: "same git boom",
      }),
    ).toBe(0);
    // 回归用例：锁定 catch 短路后由 finally 同步 reconcileResourceLoading 收口 isCommitHistoryLoading: false
    expect(
      await runCatchCase({
        isCommitHistoryLoading: true,
        commitHistoryErrorMessage: "same git boom",
      }),
    ).toBe(1);
    expect(peekSessionWorkspaceCache(1)?.isCommitHistoryLoading).toBe(false);
    expect(
      await runCatchCase({
        isCommitHistoryLoading: false,
        commitHistoryErrorMessage: "different git boom",
      }),
    ).toBe(1);
  });

  it("commitHistory and loadMoreCommitHistory: discard out-of-order stale resolve and reject", async () => {
    const staleDeferred = createDeferred<{
      signature: string;
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch?: string | null;
      hasMore: boolean;
    }>();
    const freshDeferred = createDeferred<{
      signature: string;
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch?: string | null;
      hasMore: boolean;
    }>();
    historyMock
      .mockReturnValueOnce(staleDeferred.promise)
      .mockReturnValueOnce(freshDeferred.promise);

    const hook = renderTrackedCacheHook({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    let stalePromise!: Promise<void>;
    await act(async () => {
      stalePromise = hook.result.current.refreshCommitHistory();
    });

    hook.rerender({
      projectId: 2,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    let freshPromise!: Promise<void>;
    await act(async () => {
      freshPromise = hook.result.current.refreshCommitHistory();
    });

    const freshCommit = makeCommit("9999999fffffff");
    await act(async () => {
      freshDeferred.resolve({
        signature: "hist-fresh",
        commits: [freshCommit],
        isWorktree: true,
        baseBranch: "main",
        hasMore: true,
      });
      await freshPromise;
    });
    expect(hook.result.current.commitHistory).toEqual([freshCommit]);

    hook.resetRenderCount();
    await act(async () => {
      staleDeferred.resolve({
        signature: "hist-stale",
        commits: [makeCommit("0000000eeeeeee")],
        isWorktree: false,
        baseBranch: null,
        hasMore: false,
      });
      await stalePromise;
    });
    expect(hook.result.current.commitHistory).toEqual([freshCommit]);
    expect(hook.getRenderCount()).toBe(0);

    const staleRejectDeferred = createDeferred<{
      signature: string;
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      hasMore: boolean;
    }>();
    historyMock.mockReturnValueOnce(staleRejectDeferred.promise);
    hook.rerender({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    let staleRejectPromise!: Promise<void>;
    await act(async () => {
      staleRejectPromise = hook.result.current.refreshCommitHistory();
    });
    nextCommitHistoryRequestSequence(1);
    hook.resetRenderCount();
    await act(async () => {
      staleRejectDeferred.reject(new Error("stale history fail"));
      await staleRejectPromise;
    });
    expect(hook.result.current.commitHistoryErrorMessage).toBeNull();
    expect(hook.getRenderCount()).toBe(0);

    const loadMoreStaleResolve = createDeferred<{
      signature: string;
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      hasMore: boolean;
    }>();
    historyMock.mockReturnValueOnce(loadMoreStaleResolve.promise);
    let loadMorePromise!: Promise<void>;
    await act(async () => {
      loadMorePromise = hook.result.current.loadMoreCommitHistory();
    });
    nextCommitHistoryRequestSequence(1);
    hook.resetRenderCount();
    await act(async () => {
      loadMoreStaleResolve.resolve({
        signature: "hist-more-stale",
        commits: [makeCommit("aaaaaaa1111111")],
        isWorktree: false,
        hasMore: false,
      });
      await loadMorePromise;
    });
    expect(hook.result.current.commitHistory).toEqual([freshCommit]);
    expect(hook.getRenderCount()).toBe(0);

    const loadMoreStaleReject = createDeferred<{
      signature: string;
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      hasMore: boolean;
    }>();
    historyMock.mockReturnValueOnce(loadMoreStaleReject.promise);
    let loadMoreRejectPromise!: Promise<void>;
    await act(async () => {
      loadMoreRejectPromise = hook.result.current.loadMoreCommitHistory();
    });
    nextCommitHistoryRequestSequence(1);
    hook.resetRenderCount();
    await act(async () => {
      loadMoreStaleReject.reject(new Error("stale load more fail"));
      await loadMoreRejectPromise;
    });
    expect(hook.result.current.loadMoreCommitHistoryErrorMessage).toBeNull();
    expect(hook.getRenderCount()).toBe(0);
  });

  it("steady timer polling for changes and commitHistory causes zero rerenders", async () => {
    vi.useFakeTimers();
    const hook = renderTrackedCacheHook({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: true,
      isWorkspaceVisible: true,
    });
    await settle();
    expect(changesMock).toHaveBeenCalledTimes(1);
    expect(historyMock).toHaveBeenCalledTimes(1);

    hook.resetRenderCount();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    expect(changesMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(historyMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(hook.getRenderCount()).toBe(0);
  });

  it("clears module-level request sequences on clearSessionWorkspaceCache, clearSessionWorkspaceCacheForTest, and LRU eviction", () => {
    expect(nextChangesRequestSequence(10)).toBe(1);
    expect(nextChangesRequestSequence(10)).toBe(2);
    expect(nextCommitHistoryRequestSequence(10)).toBe(1);
    expect(nextChangesRequestSequence(20)).toBe(1);
    expect(nextCommitHistoryRequestSequence(20)).toBe(1);

    clearSessionWorkspaceCache(10);
    expect(getChangesRequestSequence(10)).toBe(0);
    expect(getCommitHistoryRequestSequence(10)).toBe(0);
    expect(getChangesRequestSequence(20)).toBe(1);
    expect(getCommitHistoryRequestSequence(20)).toBe(1);

    clearSessionWorkspaceCacheForTest();
    expect(getChangesRequestSequence(20)).toBe(0);
    expect(getCommitHistoryRequestSequence(20)).toBe(0);

    // 预置超出 LRU 上限的条目，最先访问的 sessionId=100 应被淘汰并同步删除序号 Map 项
    getSessionWorkspaceCache(100, 1);
    expect(nextChangesRequestSequence(100)).toBe(1);
    expect(nextCommitHistoryRequestSequence(100)).toBe(1);
    for (let id = 101; id <= 100 + MAX_SESSION_WORKSPACE_CACHE_ENTRIES; id++) {
      getSessionWorkspaceCache(id, 1);
      nextChangesRequestSequence(id);
      nextCommitHistoryRequestSequence(id);
    }

    expect(peekSessionWorkspaceCache(100)).toBeUndefined();
    expect(getChangesRequestSequence(100)).toBe(0);
    expect(getCommitHistoryRequestSequence(100)).toBe(0);
    expect(getChangesRequestSequence(101)).toBe(1);
    expect(getCommitHistoryRequestSequence(101)).toBe(1);
  });

  it("syncs cacheVersion on no-op poll only when current session cache was replaced externally", async () => {
    const file = makeChangedFile("src/external.ts");
    const hook = renderTrackedCacheHook({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    const initialCache = {
      ...defaultWorkspaceCache(1),
      changes: [file],
      lastChangesSignature: "sig-ext",
      hasChangesDisplay: true,
    };
    writeSessionWorkspaceCache(1, initialCache, 1);

    // 同 session 被外部写入新快照（如卸载前在途请求），下一次稳态轮询应补触发 1 次渲染以同步快照
    changesMock.mockResolvedValueOnce({ signature: "sig-ext", files: [file] });
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshChanges();
    });
    expect(hook.getRenderCount()).toBe(1);
    expect(hook.result.current.changes).toEqual([file]);

    // 同步后再次稳态轮询不再重渲染
    changesMock.mockResolvedValueOnce({ signature: "sig-ext", files: [file] });
    hook.resetRenderCount();
    await act(async () => {
      await hook.result.current.refreshChanges();
    });
    expect(hook.getRenderCount()).toBe(0);

    // 会话已清理（existing == null）时稳态空更新不重渲染也不复活缓存
    clearSessionWorkspaceCache(1);
    hook.resetRenderCount();
    await act(async () => {
      hook.result.current.setFileTreeOpenFolders({});
    });
    expect(peekSessionWorkspaceCache(1)).toBeUndefined();
    expect(hook.getRenderCount()).toBe(0);

    // session 切换后旧 session 的稳态响应即便外部更新过缓存，也不触发当前 session 重渲染
    const deferred = createDeferred<{
      signature: string;
      files: WorkspaceChangedFile[];
    }>();
    writeSessionWorkspaceCache(1, initialCache, 1);
    changesMock.mockReturnValueOnce(deferred.promise);
    let oldSessionRefresh!: Promise<void>;
    await act(async () => {
      oldSessionRefresh = hook.result.current.refreshChanges();
      await Promise.resolve();
    });
    hook.rerender({
      projectId: 1,
      sessionId: 2,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    writeSessionWorkspaceCache(
      1,
      { ...initialCache, lastChangesSignature: "sig-ext" },
      1,
    );
    hook.resetRenderCount();
    await act(async () => {
      deferred.resolve({ signature: "sig-ext", files: [file] });
      await oldSessionRefresh;
    });
    expect(hook.getRenderCount()).toBe(0);
  });

  it("commitHistory: falls back to limit 50 when cache entry is absent before refresh", async () => {
    const hook = renderTrackedCacheHook({
      projectId: 1,
      sessionId: 1,
      isSidePanelOpen: false,
      isWorkspaceVisible: false,
    });
    clearSessionWorkspaceCache(1);
    historyMock.mockResolvedValueOnce({
      signature: "hist-after-clear",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });

    await act(async () => {
      await hook.result.current.refreshCommitHistory();
    });

    expect(historyMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      limit: 50,
      offset: 0,
    });
  });
});
