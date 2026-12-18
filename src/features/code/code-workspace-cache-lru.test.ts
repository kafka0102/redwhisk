import { act, render, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  readEditorReadingPosition,
  resetEditorReadingPositionsForTests,
  writeEditorReadingPosition,
} from "../../shared/workspace/editor-reading-position";
import {
  readMarkdownPreviewMode,
  resetMarkdownPreviewStateForTests,
  writeMarkdownPreviewMode,
} from "../../shared/workspace/markdown-preview-state";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeFileTree,
  type WorkspaceChangedFile,
  type WorkspaceFileTreeNode,
} from "../../shared/workspace/workspace-commands";
import { CodeActivity } from "./code-activity";
import {
  acquireActiveCodeFileTreeScope,
  buildCodeFileTreeCacheKey,
  clearCodeFileTreeCacheForWorktree,
  codeFileTreeCache,
  MAX_CODE_FILE_TREE_CACHE_ENTRIES,
  resetCodeWorkspaceFileTreeCacheForTests,
  writeCodeFileTreeListingCache,
} from "./code-file-tree-cache";
import {
  acquireActiveCodeWorkspaceScope,
  clearCodeCachesForProject,
  clearCodeCachesForWorktree,
  codeEditorReadingPositionKey,
  codeWorkspaceCache,
  MAX_CODE_WORKSPACE_CACHE_ENTRIES,
  resetCodeWorkspaceCacheForTests,
  writeCodeWorkspaceState,
  type CachedCodeWorkspaceState,
} from "./code-workspace-cache";
import { DEFAULT_CODE_CONTENT_SEARCH_STATE } from "./code-search-state";
import { useCodeWorkspaceFileTree } from "./use-code-workspace-file-tree";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));

vi.mock("../../shared/workspace/workspace-commands", () => ({
  createProjectWorktreeDirectory: vi.fn(),
  createProjectWorktreeFile: vi.fn(),
  deleteProjectWorktreePath: vi.fn(),
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeFileTree: vi.fn(),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeFile: vi.fn(),
  searchProjectWorktreeContent: vi.fn(),
  statProjectWorktreeFile: vi.fn(),
  writeProjectWorktreeFile: vi.fn(),
}));

vi.mock("../../shared/workspace/use-code-workspace-roots", () => ({
  useCodeWorkspaceRoots: (_projectId: number, initialRoots: unknown) => ({
    roots: initialRoots,
  }),
}));

vi.mock("./code-sidebar", () => ({
  CodeSidebar: () => null,
}));
vi.mock("./code-content", () => ({
  CodeContent: () => null,
}));
vi.mock("./code-breadcrumb", () => ({
  CodeBreadcrumb: () => null,
}));
vi.mock("./use-code-language-intelligence", () => ({
  useCodeLanguageIntelligence: () => ({ unavailableReason: null }),
}));
vi.mock("./use-code-language-definition", () => ({
  useCodeLanguageDefinition: () => {},
}));
vi.mock("./use-code-language-references", () => ({
  useCodeLanguageReferences: () => {},
}));
vi.mock("./use-code-active-file-refresh-binding", () => ({
  useCodeActiveFileRefreshBinding: () => {},
}));

const treeMock = vi.mocked(getProjectWorktreeFileTree);
const changesMock = vi.mocked(getProjectWorktreeChanges);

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

function makeWorkspaceState(
  selectedRootPath: string | null,
): CachedCodeWorkspaceState {
  return {
    activePath: selectedRootPath ? "src/a.ts" : null,
    contentSearch: DEFAULT_CODE_CONTENT_SEARCH_STATE,
    openFolders: selectedRootPath ? { src: true } : {},
    selectedRootPath,
    sidebarMode: "fileTree",
    sidebarWidth: 280,
    tabs: [],
  };
}

describe("code-workspace-cache & code-file-tree-cache LRU, protection and anti-resurrection", () => {
  beforeEach(() => {
    resetCodeWorkspaceCacheForTests();
    resetCodeWorkspaceFileTreeCacheForTests();
    resetEditorReadingPositionsForTests();
    resetMarkdownPreviewStateForTests();
    treeMock.mockReset();
    changesMock.mockReset();
  });

  it("codeWorkspaceCache 超过 16 淘汰最旧项目、清理被淘汰项目阅读位置，且免疫挂载中的 CodeActivity", () => {
    expect(MAX_CODE_WORKSPACE_CACHE_ENTRIES).toBe(16);

    const view = render(
      createElement(I18nProvider, {
        fixedLocale: "zh",
        children: createElement(CodeActivity, {
          projectId: 1,
          roots: [{ branch: "main", path: "/wt/1", isProjectRoot: true }],
        }),
      }),
    );

    const readingKey2 = codeEditorReadingPositionKey(2, "README.md");
    writeEditorReadingPosition(readingKey2, {
      cursorState: [],
      viewState: {
        firstPosition: { lineNumber: 1, column: 1 },
        firstPositionDeltaTop: 0,
        scrollLeft: 0,
      },
      contributionsState: {},
    });
    writeMarkdownPreviewMode(readingKey2, "source");

    const release2Extra = acquireActiveCodeWorkspaceScope(2, null);
    for (let pid = 2; pid <= 17; pid += 1) {
      writeCodeWorkspaceState(pid, makeWorkspaceState(`/wt/${pid}`));
    }
    // 1 受 CodeActivity 保护，2 受额外 scope 保护 -> 第 18 个应先淘汰 3
    writeCodeWorkspaceState(18, makeWorkspaceState("/wt/18"));
    expect(codeWorkspaceCache.has(1)).toBe(true);
    expect(codeWorkspaceCache.has(2)).toBe(true);
    expect(codeWorkspaceCache.has(3)).toBe(false);

    // 释放 2 后再新增多个项目，最终淘汰 2 及其阅读位置
    release2Extra();
    for (let pid = 19; pid <= 35; pid += 1) {
      writeCodeWorkspaceState(pid, makeWorkspaceState(`/wt/${pid}`));
    }
    expect(codeWorkspaceCache.has(1)).toBe(true);
    expect(codeWorkspaceCache.has(2)).toBe(false);
    expect(readEditorReadingPosition(readingKey2)).toBeNull();
    expect(readMarkdownPreviewMode(readingKey2, "preview")).toBe("preview");

    view.unmount();
  });

  it("codeFileTreeCache 超过 16 淘汰最旧项、读取命中提升优先级且免疫挂载中作用域", () => {
    expect(MAX_CODE_FILE_TREE_CACHE_ENTRIES).toBe(16);

    const release1a = acquireActiveCodeFileTreeScope(1, "/wt/1");
    const release1b = acquireActiveCodeFileTreeScope(1, "/wt/1");

    for (let i = 1; i <= 16; i += 1) {
      writeCodeFileTreeListingCache(
        1,
        `/wt/${i}`,
        { "": { nodes: [], signature: `s${i}` } },
        [],
      );
    }

    // 读命中 /wt/2（通过 hook 首帧 hydrate），将其提升到最新位，使 /wt/3 成为最旧未保护项
    treeMock.mockResolvedValue({ nodes: [], signature: "s2" });
    changesMock.mockResolvedValue({ files: [], signature: "c2" });
    const hydrate2 = renderHook(
      () => useCodeWorkspaceFileTree(1, "/wt/2", true),
      { wrapper },
    );
    hydrate2.unmount();

    // 插入第 17 条，保留 /wt/1（免疫）和 /wt/2（命中提升），淘汰 /wt/3
    writeCodeFileTreeListingCache(
      1,
      "/wt/17",
      { "": { nodes: [], signature: "s17" } },
      [],
    );
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(1, "/wt/1"))).toBe(
      true,
    );
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(1, "/wt/2"))).toBe(
      true,
    );
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(1, "/wt/3"))).toBe(
      false,
    );

    // 释放 1 次仍受保护，释放第 2 次后插入新项可淘汰 /wt/1
    release1a();
    writeCodeFileTreeListingCache(
      1,
      "/wt/18",
      { "": { nodes: [], signature: "s18" } },
      [],
    );
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(1, "/wt/1"))).toBe(
      true,
    );

    release1b();
    for (let i = 19; i <= 36; i += 1) {
      writeCodeFileTreeListingCache(
        1,
        `/wt/${i}`,
        { "": { nodes: [], signature: `s${i}` } },
        [],
      );
    }
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(1, "/wt/1"))).toBe(
      false,
    );
  });

  it("clearCodeCachesForWorktree 清理匹配 selectedRootPath 时复位状态与阅读位置，不匹配时保留", () => {
    writeCodeWorkspaceState(1, makeWorkspaceState("/wt/a"));
    writeCodeWorkspaceState(2, makeWorkspaceState("/wt/other"));
    writeCodeFileTreeListingCache(
      1,
      "/wt/a",
      { "": { nodes: [], signature: "sa" } },
      [],
    );
    writeCodeFileTreeListingCache(
      1,
      "/wt/b",
      { "": { nodes: [], signature: "sb" } },
      [],
    );

    const rk1 = codeEditorReadingPositionKey(1, "src/a.ts");
    writeEditorReadingPosition(rk1, {
      cursorState: [],
      viewState: {
        firstPosition: { lineNumber: 1, column: 1 },
        firstPositionDeltaTop: 0,
        scrollLeft: 0,
      },
      contributionsState: {},
    });

    // 清理未选中的 /wt/b：仅删 /wt/b 文件树，保留项目 1 的 selectedRootPath="/wt/a"
    clearCodeCachesForWorktree(1, "/wt/b");
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(1, "/wt/b"))).toBe(
      false,
    );
    expect(codeWorkspaceCache.get(1)?.selectedRootPath).toBe("/wt/a");

    // 清理已选中的 /wt/a：同步重置工作区选中与阅读位置
    clearCodeCachesForWorktree(1, "/wt/a");
    expect(codeWorkspaceCache.get(1)?.selectedRootPath).toBeNull();
    expect(codeWorkspaceCache.get(1)?.activePath).toBeNull();
    expect(readEditorReadingPosition(rk1)).toBeNull();
    expect(codeWorkspaceCache.get(2)?.selectedRootPath).toBe("/wt/other");
  });

  it("首次在途或已被清理/淘汰的 fileTree 与 changes 响应回来不复活旧缓存且不误删新在途登记", async () => {
    const staleTree = createDeferred<{
      nodes: WorkspaceFileTreeNode[];
      signature: string;
    }>();
    const staleChanges = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    const errTree = createDeferred<{
      nodes: WorkspaceFileTreeNode[];
      signature: string;
    }>();
    const freshTree = createDeferred<{
      nodes: WorkspaceFileTreeNode[];
      signature: string;
    }>();
    const freshChanges = createDeferred<{
      files: WorkspaceChangedFile[];
      signature: string;
    }>();
    errTree.promise.catch(() => {});
    treeMock
      .mockReturnValueOnce(staleTree.promise)
      .mockReturnValueOnce(errTree.promise)
      .mockReturnValueOnce(freshTree.promise);
    changesMock
      .mockReturnValueOnce(staleChanges.promise)
      .mockResolvedValueOnce({ files: [], signature: "err-c" })
      .mockReturnValueOnce(freshChanges.promise);

    // 1. 首次请求尚未落盘时被 clearCodeCachesForProject(10) 清理
    const first = renderHook(
      () => useCodeWorkspaceFileTree(10, "/wt/first", true),
      { wrapper },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(treeMock).toHaveBeenCalledTimes(1);
    expect(changesMock).toHaveBeenCalledTimes(1);

    clearCodeCachesForProject(10);
    first.unmount();

    await act(async () => {
      staleTree.resolve({
        nodes: [
          {
            id: "old.ts",
            name: "old.ts",
            path: "old.ts",
            kind: "file",
            isIgnored: false,
          },
        ],
        signature: "old-t",
      });
      staleChanges.resolve({ files: [], signature: "old-c" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      codeFileTreeCache.has(buildCodeFileTreeCacheKey(10, "/wt/first")),
    ).toBe(false);

    // 2. 在途期间被 clearCodeFileTreeCacheForWorktree 清理且错误返回也不写入旧错误
    const second = renderHook(
      () => useCodeWorkspaceFileTree(11, "/wt/err", true),
      { wrapper },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    clearCodeFileTreeCacheForWorktree(11, "/wt/err");
    await act(async () => {
      errTree.reject(new Error("removed"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(second.result.current.treeError).toBeNull();

    // 清理后允许新请求启动并正常落盘
    act(() => {
      second.result.current.refreshDirectory("");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      freshTree.resolve({
        nodes: [
          {
            id: "new.ts",
            name: "new.ts",
            path: "new.ts",
            kind: "file",
            isIgnored: false,
          },
        ],
        signature: "new-t",
      });
      freshChanges.resolve({ files: [], signature: "new-c" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(second.result.current.tree.map((n) => n.path)).toEqual(["new.ts"]);
    expect(
      codeFileTreeCache.has(buildCodeFileTreeCacheKey(11, "/wt/err")),
    ).toBe(true);
    second.unmount();
  });

  it("acquireActiveCodeWorkspaceScope 支持嵌套引用计数与幂等释放", () => {
    const releaseA = acquireActiveCodeWorkspaceScope(1, "/wt/shared");
    const releaseB = acquireActiveCodeWorkspaceScope(1, "/wt/shared");

    writeCodeWorkspaceState(1, makeWorkspaceState("/wt/shared"));

    // 仅释放一次仍保持保护，插入 18 个其他项目不淘汰项目 1
    releaseA();
    for (let pid = 100; pid < 118; pid += 1) {
      writeCodeWorkspaceState(pid, makeWorkspaceState(`/wt/${pid}`));
    }
    expect(codeWorkspaceCache.has(1)).toBe(true);

    // 释放第二次并验证重复释放幂等，随后超出上限即淘汰项目 1
    releaseB();
    releaseB();
    for (let pid = 200; pid < 218; pid += 1) {
      writeCodeWorkspaceState(pid, makeWorkspaceState(`/wt/${pid}`));
    }
    expect(codeWorkspaceCache.has(1)).toBe(false);
  });
});
