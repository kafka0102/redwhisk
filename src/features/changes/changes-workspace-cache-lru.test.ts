import { act, render, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { createInFlightRequests } from "../../shared/workspace/in-flight-requests";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeCommitHistory,
  type WorkspaceChangedFile,
  type WorkspaceCommitRecord,
} from "../../shared/workspace/workspace-commands";
import { ChangesActivity } from "./changes-activity";
import {
  acquireActiveChangesWorkspaceScope,
  beginCachedWorkspaceDiffOperation,
  changesWorkspaceCache,
  clearChangesCachesForProject,
  clearChangesCachesForWorktree,
  getCachedWorkspaceChanges,
  getCachedWorkspaceCommitHistory,
  getCachedWorkspaceDiffSnapshot,
  getCachedWorkspaceExpandedCommits,
  MAX_CHANGES_WORKSPACE_CACHE_ENTRIES,
  resetChangesWorkspaceCacheForTests,
  setCachedWorkspaceChanges,
  setCachedWorkspaceCommitHistory,
  setCachedWorkspaceExpandedCommits,
  writeChangesWorkspaceState,
} from "./changes-workspace-cache";
import { useCodeWorkspaceChanges } from "./use-code-workspace-changes";
import { useCodeWorkspaceCommitHistory } from "./use-code-workspace-commit-history";

vi.mock("../../shared/workspace/workspace-commands", () => ({
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeCommitHistory: vi.fn(),
  pullProjectWorktree: vi.fn(),
  pushProjectWorktree: vi.fn(),
  deleteCodeWorkspaceWorktree: vi.fn(),
  readProjectWorktreeDiff: vi.fn(),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
}));

vi.mock("../../shared/workspace/use-code-workspace-roots", () => ({
  useCodeWorkspaceRoots: (_projectId: number, initialRoots: unknown) => ({
    roots: initialRoots,
  }),
}));

vi.mock("./code-workspace-changes-view", () => ({
  CodeWorkspaceChangesView: () => null,
}));
vi.mock("./changes-branch-more-menu", () => ({
  ChangesBranchMoreMenu: () => null,
}));
vi.mock("../../shared/workspace/diff-viewer", () => ({
  DiffViewer: () => null,
}));
vi.mock("../../shared/workspace/multi-diff-viewer", () => ({
  MultiDiffViewer: () => null,
}));

const changesMock = vi.mocked(getProjectWorktreeChanges);
const historyMock = vi.mocked(getProjectWorktreeCommitHistory);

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

describe("changes-workspace-cache LRU, scope protection and anti-resurrection", () => {
  beforeEach(() => {
    resetChangesWorkspaceCacheForTests();
    changesMock.mockReset();
    historyMock.mockReset();
  });

  it("changesWorkspaceCache 超过 16 淘汰最旧项目且免疫活跃挂载项目（含引用计数）", () => {
    expect(MAX_CHANGES_WORKSPACE_CACHE_ENTRIES).toBe(16);

    const releaseFirst = acquireActiveChangesWorkspaceScope(1, "/wt/1");
    const releaseSecond = acquireActiveChangesWorkspaceScope(1, "/wt/1");

    for (let pid = 1; pid <= 18; pid += 1) {
      writeChangesWorkspaceState(pid, {
        selectedRootPath: `/wt/${pid}`,
        sidebarWidth: 320,
        uncommittedChangesExpanded: true,
        committedChangesExpanded: true,
      });
    }

    // 1 受保护不被淘汰，2 和 3 被淘汰
    expect(changesWorkspaceCache.has(1)).toBe(true);
    expect(changesWorkspaceCache.has(2)).toBe(false);
    expect(changesWorkspaceCache.has(3)).toBe(false);

    // 释放 1 次仍受保护（计数 2 -> 1）
    releaseFirst();
    writeChangesWorkspaceState(19, {
      selectedRootPath: "/wt/19",
      sidebarWidth: 320,
      uncommittedChangesExpanded: true,
      committedChangesExpanded: true,
    });
    expect(changesWorkspaceCache.has(1)).toBe(true);

    // 释放第 2 次后，再插入新项目将淘汰 1
    releaseSecond();
    for (let pid = 20; pid <= 36; pid += 1) {
      writeChangesWorkspaceState(pid, {
        selectedRootPath: `/wt/${pid}`,
        sidebarWidth: 320,
        uncommittedChangesExpanded: true,
        committedChangesExpanded: true,
      });
    }
    expect(changesWorkspaceCache.has(1)).toBe(false);
  });

  it("4 个 workspace*DataCache 超过 16 淘汰最旧未保护项，读取命中提升优先级并免疫可见作用域", () => {
    const view = render(
      createElement(I18nProvider, {
        fixedLocale: "zh",
        children: createElement(ChangesActivity, {
          projectId: 1,
          roots: [{ branch: "main", path: "/wt/1", isProjectRoot: true }],
        }),
      }),
    );

    for (let i = 1; i <= 16; i += 1) {
      setCachedWorkspaceChanges(1, `/wt/${i}`, {
        files: [],
        branchSync: null,
        signature: `c${i}`,
      });
      setCachedWorkspaceCommitHistory(1, `/wt/${i}`, {
        commits: [],
        isWorktree: false,
        baseBranch: null,
        hasMore: false,
        signature: `h${i}`,
      });
      beginCachedWorkspaceDiffOperation(1, `/wt/${i}`, {
        diffTab: null,
        multiDiff: null,
      });
      setCachedWorkspaceExpandedCommits(
        1,
        `/wt/${i}`,
        new Set([`commit-${i}`]),
      );
    }

    // 读取命中 /wt/2，提升优先级，使 /wt/3 成为最旧未保护项（/wt/1 受 ChangesActivity 免疫）
    expect(getCachedWorkspaceChanges(1, "/wt/2")?.signature).toBe("c2");
    expect(getCachedWorkspaceCommitHistory(1, "/wt/2")?.signature).toBe("h2");
    expect(getCachedWorkspaceDiffSnapshot(1, "/wt/2")).not.toBeNull();
    expect(getCachedWorkspaceExpandedCommits(1, "/wt/2").has("commit-2")).toBe(
      true,
    );

    // 写入第 17 条，应保留 /wt/1（免疫）和 /wt/2（刚命中），淘汰 /wt/3
    setCachedWorkspaceChanges(1, "/wt/17", {
      files: [],
      branchSync: null,
      signature: "c17",
    });
    setCachedWorkspaceCommitHistory(1, "/wt/17", {
      commits: [],
      isWorktree: false,
      baseBranch: null,
      hasMore: false,
      signature: "h17",
    });
    beginCachedWorkspaceDiffOperation(1, "/wt/17", {
      diffTab: null,
      multiDiff: null,
    });
    setCachedWorkspaceExpandedCommits(1, "/wt/17", new Set(["commit-17"]));

    expect(getCachedWorkspaceChanges(1, "/wt/1")).not.toBeNull();
    expect(getCachedWorkspaceChanges(1, "/wt/2")).not.toBeNull();
    expect(getCachedWorkspaceChanges(1, "/wt/3")).toBeNull();

    expect(getCachedWorkspaceCommitHistory(1, "/wt/1")).not.toBeNull();
    expect(getCachedWorkspaceCommitHistory(1, "/wt/2")).not.toBeNull();
    expect(getCachedWorkspaceCommitHistory(1, "/wt/3")).toBeNull();

    expect(getCachedWorkspaceDiffSnapshot(1, "/wt/1")).not.toBeNull();
    expect(getCachedWorkspaceDiffSnapshot(1, "/wt/2")).not.toBeNull();
    expect(getCachedWorkspaceDiffSnapshot(1, "/wt/3")).toBeNull();

    expect(getCachedWorkspaceExpandedCommits(1, "/wt/1").has("commit-1")).toBe(
      true,
    );
    expect(getCachedWorkspaceExpandedCommits(1, "/wt/2").has("commit-2")).toBe(
      true,
    );
    expect(getCachedWorkspaceExpandedCommits(1, "/wt/3").size).toBe(0);

    view.unmount();
  });

  it("clearChangesCachesForWorktree 与 diff generation 单调递增防归零碰撞", () => {
    writeChangesWorkspaceState(1, {
      selectedRootPath: "/wt/a",
      sidebarWidth: 300,
      uncommittedChangesExpanded: true,
      committedChangesExpanded: true,
    });
    writeChangesWorkspaceState(2, {
      selectedRootPath: "/wt/other",
      sidebarWidth: 300,
      uncommittedChangesExpanded: true,
      committedChangesExpanded: true,
    });

    const beforeClear = beginCachedWorkspaceDiffOperation(1, "/wt/a", {
      diffTab: null,
      multiDiff: null,
    });
    clearChangesCachesForWorktree(1, "/wt/a");

    expect(changesWorkspaceCache.get(1)?.selectedRootPath).toBeNull();
    expect(changesWorkspaceCache.get(2)?.selectedRootPath).toBe("/wt/other");

    // 清理后重新开始同一 worktree 的 diff，generation 不归零（高于清理前旧值）
    const afterClear = beginCachedWorkspaceDiffOperation(1, "/wt/a", {
      diffTab: null,
      multiDiff: null,
    });
    expect(afterClear.generation).toBeGreaterThan(beforeClear.generation);

    // 未记录过该项目状态时调用 clearChangesCachesForWorktree 不报错
    clearChangesCachesForWorktree(999, "/wt/missing");
    expect(changesWorkspaceCache.has(999)).toBe(false);
  });

  it("首次请求在途期间被清理或被 LRU 淘汰后，旧 changes / commitHistory 成功或失败响应均不回写复活", async () => {
    const changesOk = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    const historyOk = createDeferred<{
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch: string | null;
      hasMore: boolean;
      signature: string;
    }>();
    changesMock.mockReturnValueOnce(changesOk.promise);
    historyMock.mockReturnValueOnce(historyOk.promise);

    // 1. 首次请求尚未写入缓存 Map 时即清理项目
    const hook1 = renderHook(
      () => useCodeWorkspaceChanges(1, "/wt/stale", true),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(changesMock).toHaveBeenCalledTimes(1);
    expect(historyMock).toHaveBeenCalledTimes(1);

    hook1.unmount();
    clearChangesCachesForProject(1);

    await act(async () => {
      changesOk.resolve({
        files: [
          {
            filePath: "src/stale.ts",
            oldPath: null,
            fileName: "stale.ts",
            kind: "modified",
            status: "M",
            additions: 1,
            deletions: 0,
            isBinary: false,
            contentHash: "h",
            metadataSignature: "s",
          },
        ],
        signature: "stale-c",
      });
      historyOk.resolve({
        commits: [],
        isWorktree: false,
        baseBranch: null,
        hasMore: false,
        signature: "stale-h",
      });
      await Promise.resolve();
    });

    expect(getCachedWorkspaceChanges(1, "/wt/stale")).toBeNull();
    expect(getCachedWorkspaceCommitHistory(1, "/wt/stale")).toBeNull();

    // 2. 在途期间被清理 worktree 后失败响应也不写回错误态
    const changesErr = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    const historyErr = createDeferred<{
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch: string | null;
      hasMore: boolean;
      signature: string;
    }>();
    changesMock.mockReturnValueOnce(changesErr.promise);
    historyMock.mockReturnValueOnce(historyErr.promise);

    const hook2 = renderHook(
      () => useCodeWorkspaceChanges(2, "/wt/err", true),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });

    clearChangesCachesForWorktree(2, "/wt/err");
    await act(async () => {
      changesErr.reject(new Error("deleted worktree"));
      historyErr.reject(new Error("deleted worktree"));
      await Promise.resolve();
    });

    expect(hook2.result.current.changesErrorMessage).toBeNull();
    expect(hook2.result.current.commitHistoryErrorMessage).toBeNull();
    hook2.unmount();

    // 3. 单独测试 commitHistory hook 在途期间被 LRU 淘汰不复活
    const historyLruDeferred = createDeferred<{
      commits: WorkspaceCommitRecord[];
      isWorktree: boolean;
      baseBranch: string | null;
      hasMore: boolean;
      signature: string;
    }>();
    historyMock.mockReturnValueOnce(historyLruDeferred.promise);
    setCachedWorkspaceCommitHistory(3, "/wt/evict", {
      commits: [],
      isWorktree: false,
      baseBranch: null,
      hasMore: false,
      signature: "old",
    });

    const hook3 = renderHook(
      () =>
        useCodeWorkspaceCommitHistory(
          3,
          "/wt/evict",
          true,
          createInFlightRequests(),
        ),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });

    // 通过插入 18 个新 worktree 淘汰 (3, "/wt/evict")
    for (let i = 1; i <= 18; i += 1) {
      setCachedWorkspaceCommitHistory(3, `/wt/other-${i}`, {
        commits: [],
        isWorktree: false,
        baseBranch: null,
        hasMore: false,
        signature: `o-${i}`,
      });
    }
    expect(getCachedWorkspaceCommitHistory(3, "/wt/evict")).toBeNull();

    await act(async () => {
      historyLruDeferred.resolve({
        commits: [],
        isWorktree: true,
        baseBranch: "main",
        hasMore: false,
        signature: "late",
      });
      await Promise.resolve();
    });
    expect(getCachedWorkspaceCommitHistory(3, "/wt/evict")).toBeNull();
    hook3.unmount();
  });

  it("acquireActiveChangesWorkspaceScope 支持嵌套引用计数与幂等释放", () => {
    const releaseA = acquireActiveChangesWorkspaceScope(1, "/wt/shared");
    const releaseB = acquireActiveChangesWorkspaceScope(1, "/wt/shared");

    setCachedWorkspaceChanges(1, "/wt/shared", {
      files: [],
      branchSync: null,
      signature: "shared",
    });

    // 仅释放一次仍保持受保护，超限写入不淘汰 (1, "/wt/shared")
    releaseA();
    for (let i = 1; i <= 18; i += 1) {
      setCachedWorkspaceChanges(1, `/wt/pad-a-${i}`, {
        files: [],
        branchSync: null,
        signature: `a-${i}`,
      });
    }
    expect(getCachedWorkspaceChanges(1, "/wt/shared")).not.toBeNull();

    // 释放第二次后解除保护（并验证重复释放安全），再超限即淘汰
    releaseB();
    releaseB();
    for (let i = 1; i <= 18; i += 1) {
      setCachedWorkspaceChanges(1, `/wt/pad-b-${i}`, {
        files: [],
        branchSync: null,
        signature: `b-${i}`,
      });
    }
    expect(getCachedWorkspaceChanges(1, "/wt/shared")).toBeNull();
  });
});
