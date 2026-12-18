import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { resetActiveFileRefreshStateForTests } from "../../shared/workspace/use-active-file-refresh";
import { resetEditorReadingPositionsForTests } from "../../shared/workspace/editor-reading-position";
import { resetMarkdownPreviewStateForTests } from "../../shared/workspace/markdown-preview-state";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeFileTree,
  listCodeWorkspaceRoots,
  readProjectWorktreeFile,
  statProjectWorktreeFile,
  type WorkspaceFileContent,
} from "../../shared/workspace/workspace-commands";
import { CodeActivity } from "./code-activity";
import { DEFAULT_CODE_CONTENT_SEARCH_STATE } from "./code-search-state";
import {
  codeWorkspaceCache,
  resetCodeWorkspaceCacheForTests,
  type CodeFileTab,
} from "./code-workspace-cache";
import { useCodeTabRevalidation } from "./use-code-tab-revalidation";

vi.mock("monaco-editor", () => ({
  MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
  Range: class Range {},
  Uri: {
    parse: (value: string) => ({
      toString: () => value,
      path: value,
      fsPath: value,
    }),
  },
  KeyMod: { Shift: 1024 },
  KeyCode: { F12: 70 },
  languages: {
    registerDefinitionProvider: () => ({ dispose: vi.fn() }),
    registerReferenceProvider: () => ({ dispose: vi.fn() }),
  },
  editor: {
    getModel: () => null,
    getModels: () => [],
    setModelMarkers: vi.fn(),
    registerEditorOpener: () => ({ dispose: vi.fn() }),
    addKeybindingRule: () => ({ dispose: vi.fn() }),
  },
}));

vi.mock("../../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

vi.mock("@monaco-editor/react", () => ({
  DiffEditor: () => null,
  Editor: ({ value }: { value?: string }) => (
    <div data-testid="monaco-editor" data-value={value ?? ""} />
  ),
}));

vi.mock("./code-language-commands", () => ({
  CODE_LANGUAGE_DIAGNOSTICS_EVENT: "code-language-diagnostics",
  ensureCodeLanguageHost: vi.fn(async () => ({ status: "ready" })),
  stopCodeLanguageHost: vi.fn(async () => undefined),
  notifyCodeLanguageDocument: vi.fn(async () => undefined),
  requestCodeLanguageDefinition: vi.fn(async () => ({ locations: [] })),
  requestCodeLanguageReferences: vi.fn(async () => ({ locations: [] })),
}));

vi.mock("../../shared/workspace/workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  createProjectWorktreeDirectory: vi.fn(),
  createProjectWorktreeFile: vi.fn(),
  deleteProjectWorktreePath: vi.fn(),
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeFileTree: vi.fn(),
  listCodeWorkspaceRoots: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
  searchProjectWorktreeContent: vi.fn(),
  statProjectWorktreeFile: vi.fn(),
  writeProjectWorktreeFile: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("../../shared/workspace/file-tree-panel", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/workspace/file-tree-panel")
    >();
  return {
    ...actual,
    FileTreePanel: ({
      onOpenFile,
    }: {
      onOpenFile: (file: {
        id: string;
        kind: "file";
        name: string;
        path: string;
      }) => void;
    }) => (
      <button
        type="button"
        onClick={() =>
          onOpenFile({
            id: "src/file-4.ts",
            kind: "file",
            name: "file-4.ts",
            path: "src/file-4.ts",
          })
        }
      >
        Open file 4
      </button>
    ),
  };
});

const roots = [
  {
    branch: "main",
    path: "/tmp/redwhisk",
    isProjectRoot: true,
  },
];

function makeFileContent(
  filePath: string,
  content: string,
  overrides: Partial<WorkspaceFileContent> = {},
): WorkspaceFileContent {
  return {
    content,
    filePath,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
    language: "typescript",
    modifiedAt: 1,
    sizeBytes: content.length,
    ...overrides,
  };
}

function makeCachedTab(
  filePath: string,
  contentText: string,
  overrides: Partial<CodeFileTab> = {},
): CodeFileTab {
  const fileName = filePath.split("/").pop() ?? filePath;
  return {
    content: makeFileContent(filePath, contentText),
    errorMessage: null,
    fileName,
    filePath,
    isDirty: false,
    isEditable: false,
    isLoading: false,
    lastActiveAt: 1,
    savedContent: contentText,
    ...overrides,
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

describe("CodeActivity Tab 按需复检与脏状态保护", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    resetCodeWorkspaceCacheForTests();
    resetEditorReadingPositionsForTests();
    resetActiveFileRefreshStateForTests();
    resetMarkdownPreviewStateForTests();
    vi.mocked(listCodeWorkspaceRoots).mockReset().mockResolvedValue({ roots });
    vi.mocked(getProjectWorktreeFileTree).mockReset().mockResolvedValue({
      nodes: [],
      signature: "empty",
    });
    vi.mocked(getProjectWorktreeChanges).mockReset().mockResolvedValue({
      files: [],
      signature: "empty",
    });
    vi.mocked(statProjectWorktreeFile)
      .mockReset()
      .mockImplementation(async ({ filePath }) => ({
        filePath,
        sizeBytes:
          `cached:${filePath.split("-").pop()?.replace(".ts", "") ?? "1"}`
            .length,
        modifiedAt: 1,
      }));
    vi.mocked(readProjectWorktreeFile)
      .mockReset()
      .mockImplementation(async ({ filePath }) =>
        makeFileContent(filePath, `disk:${filePath}`),
      );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("重挂载 5 个打开 Tab 时仅请求 activePath，后台 Tab 切入按需复检一次且再次切回不重复发请求", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const tabs = [1, 2, 3, 4, 5].map((n) =>
      makeCachedTab(`src/file-${n}.ts`, `cached:${n}`),
    );
    codeWorkspaceCache.set(1, {
      activePath: "src/file-1.ts",
      contentSearch: DEFAULT_CODE_CONTENT_SEARCH_STATE,
      openFolders: {},
      selectedRootPath: "/tmp/redwhisk",
      sidebarMode: "fileTree",
      sidebarWidth: 260,
      tabs,
    });

    render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={roots} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "disk:src/file-1.ts",
      );
    });
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeFile).toHaveBeenCalledWith({
      projectId: 1,
      workspacePath: "/tmp/redwhisk",
      filePath: "src/file-1.ts",
    });

    // 切到后台 Tab file-3.ts：触发 1 次按需复检并刷新内容
    await user.click(screen.getByRole("tab", { name: /file-3\.ts/ }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "disk:src/file-3.ts",
      );
    });
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(2);
    expect(readProjectWorktreeFile).toHaveBeenLastCalledWith({
      projectId: 1,
      workspacePath: "/tmp/redwhisk",
      filePath: "src/file-3.ts",
    });

    // 切回已复检的 file-1.ts，再切回 file-3.ts：均不再发 readProjectWorktreeFile
    await user.click(screen.getByRole("tab", { name: /file-1\.ts/ }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "disk:src/file-1.ts",
      );
    });
    await user.click(screen.getByRole("tab", { name: /file-3\.ts/ }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "disk:src/file-3.ts",
      );
    });
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(2);
  });

  it("isDirty 的活跃与后台 Tab 均跳过盲读仅置 isLoading=false，并保留脏文件外部冲突弹窗链路", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    codeWorkspaceCache.set(1, {
      activePath: "src/file-1.ts",
      contentSearch: DEFAULT_CODE_CONTENT_SEARCH_STATE,
      openFolders: {},
      selectedRootPath: "/tmp/redwhisk",
      sidebarMode: "fileTree",
      sidebarWidth: 260,
      tabs: [
        makeCachedTab("src/file-1.ts", "unsaved-1", {
          isDirty: true,
          isEditable: true,
          isLoading: true,
          savedContent: "disk-1",
        }),
        makeCachedTab("src/file-2.ts", "unsaved-2", {
          content: makeFileContent("src/file-2.ts", "unsaved-2", {
            modifiedAt: 1,
            sizeBytes: 9,
          }),
          isDirty: true,
          isEditable: true,
          isLoading: true,
          savedContent: "disk-2",
        }),
      ],
    });

    vi.mocked(statProjectWorktreeFile).mockImplementation(
      async ({ filePath }) => {
        if (filePath === "src/file-2.ts") {
          return { filePath, sizeBytes: 9, modifiedAt: 1 };
        }
        return { filePath, sizeBytes: 9, modifiedAt: 1 };
      },
    );

    render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={roots} />
      </I18nProvider>,
    );

    // 活跃 dirty tab 跳过 readProjectWorktreeFile 并结束 loading 渲染本地脏缓冲
    expect(await screen.findByTestId("monaco-editor")).toHaveAttribute(
      "data-value",
      "unsaved-1",
    );
    expect(readProjectWorktreeFile).not.toHaveBeenCalled();

    // 切到后台 dirty tab：同样跳过盲读并保留 unsaved-2
    await user.click(screen.getByRole("tab", { name: /file-2\.ts/ }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "unsaved-2",
      );
    });
    expect(readProjectWorktreeFile).not.toHaveBeenCalled();

    // 磁盘签名变化后，既有外部冲突确认链仍正常触发并可选择使用磁盘版本
    const updatedDisk = makeFileContent("src/file-2.ts", "disk-2-updated", {
      modifiedAt: 2,
      sizeBytes: 14,
    });
    vi.mocked(statProjectWorktreeFile).mockResolvedValue({
      filePath: "src/file-2.ts",
      sizeBytes: updatedDisk.sizeBytes,
      modifiedAt: updatedDisk.modifiedAt,
    });
    vi.mocked(readProjectWorktreeFile).mockResolvedValue(updatedDisk);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    const dialog = await screen.findByRole("dialog", {
      name: "File Changed on Disk",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Use Disk Version" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "disk-2-updated",
      );
    });
  });

  it("关闭未切入的 pending 后台 Tab 后再重开，不残留 pending 重复触发二次读取", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    codeWorkspaceCache.set(1, {
      activePath: "src/file-1.ts",
      contentSearch: DEFAULT_CODE_CONTENT_SEARCH_STATE,
      openFolders: {},
      selectedRootPath: "/tmp/redwhisk",
      sidebarMode: "fileTree",
      sidebarWidth: 260,
      tabs: [
        makeCachedTab("src/file-1.ts", "cached:1"),
        makeCachedTab("src/file-4.ts", "cached:4"),
      ],
    });

    render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={roots} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "disk:src/file-1.ts",
      );
    });

    // 关闭仍处于 pending 的 file-4.ts
    await user.click(screen.getByLabelText("Close file-4.ts"));
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: /file-4\.ts/ }),
      ).not.toBeInTheDocument();
    });

    vi.mocked(readProjectWorktreeFile).mockClear();
    await user.click(screen.getByRole("button", { name: "Open file 4" }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-value",
        "disk:src/file-4.ts",
      );
    });
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(1);
  });

  it("useCodeTabRevalidation 覆盖切根复位、空态守卫、竞态丢弃、缺失目标与中游变脏保护", async () => {
    const t = ((key: string) => key) as unknown as TFunction;

    // 1. workspacePath=null 与 tabs=[] 时不发请求且 revalidateOnActivate 安全空返
    const emptyHook = renderHook(
      ({
        workspacePath,
        initialTabs,
      }: {
        workspacePath: string | null;
        initialTabs: CodeFileTab[];
      }) => {
        const [tabs, setTabs] = useState<CodeFileTab[]>(initialTabs);
        const tabsRef = useRef(tabs);
        tabsRef.current = tabs;
        const activePathRef = useRef<string | null>(
          initialTabs[0]?.filePath ?? null,
        );
        const reval = useCodeTabRevalidation({
          projectId: 1,
          workspacePath,
          fileNotFoundMessage: "missing",
          activePathRef,
          tabs,
          tabsRef,
          setTabs,
          t,
        });
        return { ...reval, tabs, setTabs, tabsRef };
      },
      {
        initialProps: {
          workspacePath: null as string | null,
          initialTabs: [makeCachedTab("a.ts", "a")],
        },
      },
    );
    act(() => {
      emptyHook.result.current.revalidateOnActivate("a.ts");
    });
    expect(readProjectWorktreeFile).not.toHaveBeenCalled();

    act(() => {
      emptyHook.result.current.setTabs([]);
      emptyHook.result.current.tabsRef.current = [];
    });
    emptyHook.rerender({ workspacePath: "/repo-a", initialTabs: [] });
    expect(readProjectWorktreeFile).not.toHaveBeenCalled();

    // 2. 切根时立即复检活跃 Tab 并丢弃旧根未完成响应；中游变脏不覆盖；目标消失安全跳过
    const deferredRepoA = createDeferred<WorkspaceFileContent>();
    const deferredRepoB = createDeferred<WorkspaceFileContent>();
    const deferredPending = createDeferred<WorkspaceFileContent>();
    vi.mocked(readProjectWorktreeFile).mockImplementation(
      ({ workspacePath, filePath }) => {
        if (workspacePath === "/repo-a") {
          return deferredRepoA.promise;
        }
        if (filePath === "a.ts") {
          return deferredRepoB.promise;
        }
        return deferredPending.promise;
      },
    );

    const raceHook = renderHook(
      ({ workspacePath }: { workspacePath: string | null }) => {
        const [tabs, setTabs] = useState<CodeFileTab[]>(() => [
          makeCachedTab("a.ts", "init-a"),
          makeCachedTab("b.ts", "init-b"),
          makeCachedTab("c.ts", "init-c"),
        ]);
        const tabsRef = useRef(tabs);
        tabsRef.current = tabs;
        const activePathRef = useRef<string | null>("a.ts");
        const reval = useCodeTabRevalidation({
          projectId: 1,
          workspacePath,
          fileNotFoundMessage: "missing",
          activePathRef,
          tabs,
          tabsRef,
          setTabs,
          t,
        });
        return { ...reval, tabs, setTabs, tabsRef };
      },
      { initialProps: { workspacePath: "/repo-a" as string | null } },
    );

    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeFile).toHaveBeenLastCalledWith({
      projectId: 1,
      workspacePath: "/repo-a",
      filePath: "a.ts",
    });

    // 切根到 /repo-b 后，旧根 /repo-a 响应即使到来也须被 epoch 丢弃
    raceHook.rerender({ workspacePath: "/repo-b" });
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(2);
    expect(readProjectWorktreeFile).toHaveBeenLastCalledWith({
      projectId: 1,
      workspacePath: "/repo-b",
      filePath: "a.ts",
    });

    await act(async () => {
      deferredRepoA.resolve(makeFileContent("a.ts", "stale-repo-a"));
      await Promise.resolve();
    });
    expect(raceHook.result.current.tabs[0]?.content?.content).toBe("init-a");

    await act(async () => {
      deferredRepoB.resolve(makeFileContent("a.ts", "fresh-repo-b"));
      await Promise.resolve();
    });
    expect(raceHook.result.current.tabs[0]?.content?.content).toBe(
      "fresh-repo-b",
    );

    // 切到 b.ts（clean），但在途期间用户将其编辑为 dirty -> 响应落地不得覆盖 dirty 缓冲
    act(() => {
      raceHook.result.current.revalidateOnActivate("b.ts");
    });
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(3);

    act(() => {
      raceHook.result.current.setTabs((prev) =>
        prev.map((item) =>
          item.filePath === "b.ts"
            ? {
                ...item,
                isDirty: true,
                content: makeFileContent("b.ts", "user-edited-b"),
              }
            : item,
        ),
      );
    });

    await act(async () => {
      deferredPending.resolve(makeFileContent("b.ts", "disk-overwrite-b"));
      await Promise.resolve();
    });
    expect(raceHook.result.current.tabs[1]?.content?.content).toBe(
      "user-edited-b",
    );

    // 同帧从 tabsRef 移除 c.ts 后再调 revalidateOnActivate("c.ts") 安全空返
    act(() => {
      raceHook.result.current.tabsRef.current =
        raceHook.result.current.tabsRef.current.filter(
          (item) => item.filePath !== "c.ts",
        );
      raceHook.result.current.revalidateOnActivate("c.ts");
    });
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(3);
  });
});
