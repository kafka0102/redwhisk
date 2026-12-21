import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../shared/styles/code-workspace.css";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { resetActiveFileRefreshStateForTests } from "../../shared/workspace/use-active-file-refresh";
import { resetEditorReadingPositionsForTests } from "../../shared/workspace/editor-reading-position";
import { resetMarkdownPreviewStateForTests } from "../../shared/workspace/markdown-preview-state";
import {
  deleteProjectWorktreePath,
  getProjectWorktreeChanges,
  getProjectWorktreeFileTree,
  listCodeWorkspaceRoots,
  readProjectWorktreeFile,
  statProjectWorktreeFile,
  writeProjectWorktreeFile,
  type WorkspaceFileContent,
} from "../../shared/workspace/workspace-commands";
import { CodeActivity } from "./code-activity";
import { CodeTabBar } from "./code-tab-bar";
import { DEFAULT_CODE_CONTENT_SEARCH_STATE } from "./code-search-state";
import {
  codeWorkspaceCache,
  resetCodeWorkspaceCacheForTests,
  type CodeFileTab,
} from "./code-workspace-cache";

const revealItemInDir = vi.hoisted(() => vi.fn());
const openPath = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath,
  revealItemInDir,
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "platform", {
    configurable: true,
    value: "MacIntel",
  });
  Object.defineProperty(globalThis.navigator, "maxTouchPoints", {
    configurable: true,
    value: 0,
  });
});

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

vi.mock("../../shared/commands/clipboard-commands", () => ({
  writeClipboardText: vi.fn(async () => {
    throw new Error("no native clipboard in unit test");
  }),
}));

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
    isEditable: true,
    isLoading: false,
    lastActiveAt: 1,
    savedContent: overrides.isDirty ? `${contentText}-saved` : contentText,
    ...overrides,
  };
}

function seedCodeWorkspace(tabs: CodeFileTab[], activePath: string): void {
  const byPath = new Map(tabs.map((tab) => [tab.filePath, tab]));
  vi.mocked(statProjectWorktreeFile).mockImplementation(
    async ({ filePath }) => {
      const tab = byPath.get(filePath);
      return {
        filePath,
        sizeBytes: tab?.content?.sizeBytes ?? 1,
        modifiedAt: tab?.content?.modifiedAt ?? 1,
      };
    },
  );
  vi.mocked(readProjectWorktreeFile).mockImplementation(
    async ({ filePath }) =>
      byPath.get(filePath)?.content ??
      makeFileContent(filePath, `content:${filePath}`),
  );
  codeWorkspaceCache.set(1, {
    activePath,
    contentSearch: DEFAULT_CODE_CONTENT_SEARCH_STATE,
    openFolders: {},
    selectedRootPath: "/tmp/redwhisk",
    sidebarMode: "fileTree",
    sidebarWidth: 260,
    tabs,
  });
}

function renderCodeActivity(): void {
  render(
    <I18nProvider fixedLocale="en">
      <CodeActivity projectId={1} roots={roots} />
    </I18nProvider>,
  );
}

function getTabElement(label: string): HTMLElement {
  const match = screen
    .getAllByRole("tab")
    .find((tab) => tab.textContent?.trim() === label);
  if (!match) {
    throw new Error(`Unable to find tab with label "${label}"`);
  }
  return match;
}

function openTabContextMenu(tab: HTMLElement): boolean {
  fireEvent.pointerDown(tab, {
    button: 2,
    clientX: 40,
    clientY: 80,
    pointerType: "mouse",
  });
  return fireEvent.contextMenu(tab, {
    button: 2,
    clientX: 40,
    clientY: 80,
  });
}

function getTabLabels(): string[] {
  return screen.getAllByRole("tab").map((tab) => tab.textContent?.trim() ?? "");
}

describe("CodeActivity 顶部 Tab 右键菜单与防选中", () => {
  const writeTextMock = vi.fn(async () => undefined);

  beforeEach(() => {
    Object.defineProperty(globalThis.navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    writeTextMock.mockReset().mockResolvedValue(undefined);
    revealItemInDir.mockReset().mockResolvedValue(undefined);
    openPath.mockReset().mockResolvedValue(undefined);
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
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
        sizeBytes: 1,
        modifiedAt: 1,
      }));
    vi.mocked(readProjectWorktreeFile)
      .mockReset()
      .mockImplementation(async ({ filePath }) =>
        makeFileContent(filePath, `content:${filePath}`),
      );
    vi.mocked(writeProjectWorktreeFile)
      .mockReset()
      .mockImplementation(async ({ filePath, content }) =>
        makeFileContent(filePath, content, { modifiedAt: 2 }),
      );
    vi.mocked(deleteProjectWorktreePath)
      .mockReset()
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("sets user-select: none on code tabs and prevents default context menu", async () => {
    seedCodeWorkspace(
      [makeCachedTab("src/a.ts", "a"), makeCachedTab("src/b.ts", "b")],
      "src/a.ts",
    );
    renderCodeActivity();

    const tabA = getTabElement("a.ts");
    expect(getComputedStyle(tabA).userSelect).toBe("none");

    const notPrevented = openTabContextMenu(tabA);
    expect(notPrevented).toBe(false);
    expect(
      await screen.findByRole("menuitem", { name: "Close" }),
    ).toBeVisible();
  });

  it("shows 9 ordered items and 2 separators on macOS without switching active tab", async () => {
    seedCodeWorkspace(
      [
        makeCachedTab("src/a.ts", "a"),
        makeCachedTab("src/b.ts", "b"),
        makeCachedTab("src/c.ts", "c"),
      ],
      "src/a.ts",
    );
    renderCodeActivity();

    const tabA = getTabElement("a.ts");
    const tabB = getTabElement("b.ts");
    openTabContextMenu(tabB);

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Close",
      "Close Others",
      "Close to the Right",
      "Close All",
      "Copy file name",
      "Copy relative path",
      "Copy absolute path",
      "Open in Finder",
      "Delete",
    ]);
    expect(
      document.querySelectorAll('[data-slot="context-menu-separator"]'),
    ).toHaveLength(2);
    expect(tabA).toHaveAttribute("aria-selected", "true");
    expect(tabB).toHaveAttribute("aria-selected", "false");
    expect(tabB).toHaveClass("code-workspace__tab--menu-target");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(tabB).not.toHaveClass("code-workspace__tab--menu-target");
    });
  });

  it("disables Close Others and Close to the Right when only 1 tab is open", async () => {
    seedCodeWorkspace([makeCachedTab("src/only.ts", "only")], "src/only.ts");
    renderCodeActivity();

    openTabContextMenu(getTabElement("only.ts"));
    expect(
      await screen.findByRole("menuitem", { name: "Close Others" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("menuitem", { name: "Close to the Right" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("disables only Close to the Right on the rightmost tab and executes Close / Close to the Right / Close All", async () => {
    seedCodeWorkspace(
      [
        makeCachedTab("src/a.ts", "a"),
        makeCachedTab("src/b.ts", "b"),
        makeCachedTab("src/c.ts", "c"),
      ],
      "src/b.ts",
    );
    renderCodeActivity();

    openTabContextMenu(getTabElement("c.ts"));
    expect(
      await screen.findByRole("menuitem", { name: "Close Others" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("menuitem", { name: "Close to the Right" }),
    ).toHaveAttribute("aria-disabled", "true");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    // 关闭非激活 Tab c.ts，激活 Tab 保持 b.ts
    openTabContextMenu(getTabElement("c.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close" }));
    expect(getTabLabels()).toEqual(["a.ts", "b.ts"]);
    expect(getTabElement("b.ts")).toHaveAttribute("aria-selected", "true");

    // 重新测试 Close to the Right（从 a.ts 关闭 b.ts），activePath 原为 b.ts 切到剩余最后一个 a.ts
    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Close to the Right" }),
    );
    expect(getTabLabels()).toEqual(["a.ts"]);
    expect(getTabElement("a.ts")).toHaveAttribute("aria-selected", "true");

    // 关闭全部归空
    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close All" }));
    await waitFor(() => {
      expect(screen.queryAllByRole("tab")).toHaveLength(0);
    });
  });

  it("executes Close Others keeping the target tab active", async () => {
    seedCodeWorkspace(
      [
        makeCachedTab("src/a.ts", "a"),
        makeCachedTab("src/b.ts", "b"),
        makeCachedTab("src/c.ts", "c"),
      ],
      "src/a.ts",
    );
    renderCodeActivity();

    openTabContextMenu(getTabElement("b.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Close Others" }),
    );
    expect(getTabLabels()).toEqual(["b.ts"]);
    expect(getTabElement("b.ts")).toHaveAttribute("aria-selected", "true");
  });

  it("closes clean tabs without prompting even when a retained tab is dirty", async () => {
    seedCodeWorkspace(
      [
        makeCachedTab("src/dirty-keep.ts", "dirty-keep", { isDirty: true }),
        makeCachedTab("src/clean-close.ts", "clean-close"),
      ],
      "src/dirty-keep.ts",
    );
    renderCodeActivity();

    openTabContextMenu(getTabElement("clean-close.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writeProjectWorktreeFile).not.toHaveBeenCalled();
    expect(getTabLabels()).toEqual(["dirty-keep.ts"]);
    expect(getTabElement("dirty-keep.ts")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      within(getTabElement("dirty-keep.ts")).getByLabelText("Unsaved changes"),
    ).toBeVisible();
  });

  it("prompts single unsaved dialog with save, save failure abort, discard, and cancel", async () => {
    seedCodeWorkspace(
      [
        makeCachedTab("src/a.ts", "a-dirty", { isDirty: true }),
        makeCachedTab("src/b.ts", "b"),
      ],
      "src/a.ts",
    );
    renderCodeActivity();

    // Cancel
    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(getTabLabels()).toEqual(["a.ts", "b.ts"]);

    // Save failure aborts close and shows error alert
    vi.mocked(writeProjectWorktreeFile).mockRejectedValueOnce(
      new Error("disk full"),
    );
    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    const errorDialog = await screen.findByRole("dialog", {
      name: "disk full",
    });
    expect(writeProjectWorktreeFile).toHaveBeenCalledTimes(1);
    fireEvent.click(within(errorDialog).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(getTabLabels()).toEqual(["a.ts", "b.ts"]);

    // Save success closes tab
    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(getTabLabels()).toEqual(["b.ts"]));
    expect(writeProjectWorktreeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: "src/a.ts",
        content: "a-dirty",
      }),
    );

    // Discard closes without saving
    cleanup();
    resetCodeWorkspaceCacheForTests();
    vi.mocked(writeProjectWorktreeFile).mockClear();
    seedCodeWorkspace(
      [
        makeCachedTab("src/c.ts", "c-dirty", { isDirty: true }),
        makeCachedTab("src/d.ts", "d"),
      ],
      "src/c.ts",
    );
    renderCodeActivity();
    openTabContextMenu(getTabElement("c.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Don't Save" }));
    await waitFor(() => expect(getTabLabels()).toEqual(["d.ts"]));
    expect(writeProjectWorktreeFile).not.toHaveBeenCalled();
  });

  it("prompts bulk unsaved dialog and Save All only saves target dirty tabs, skipping retained dirty tab", async () => {
    seedCodeWorkspace(
      [
        makeCachedTab("src/keep-dirty.ts", "keep-dirty", { isDirty: true }),
        makeCachedTab("src/right-1.ts", "r1-dirty", { isDirty: true }),
        makeCachedTab("src/right-2.ts", "r2-dirty", { isDirty: true }),
      ],
      "src/keep-dirty.ts",
    );
    renderCodeActivity();

    // Cancel
    openTabContextMenu(getTabElement("keep-dirty.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Close to the Right" }),
    );
    let dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(getTabLabels()).toEqual([
      "keep-dirty.ts",
      "right-1.ts",
      "right-2.ts",
    ]);

    // Save All failure aborts close and shows error alert
    vi.mocked(writeProjectWorktreeFile).mockRejectedValueOnce(
      new Error("write failed"),
    );
    openTabContextMenu(getTabElement("keep-dirty.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Close to the Right" }),
    );
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save All" }));
    const errorDialog = await screen.findByRole("dialog", {
      name: "write failed",
    });
    expect(writeProjectWorktreeFile).toHaveBeenCalled();
    fireEvent.click(within(errorDialog).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(getTabLabels()).toEqual([
      "keep-dirty.ts",
      "right-1.ts",
      "right-2.ts",
    ]);

    // Save All success only writes right-1.ts and right-2.ts
    vi.mocked(writeProjectWorktreeFile).mockClear();
    openTabContextMenu(getTabElement("keep-dirty.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Close to the Right" }),
    );
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save All" }));
    await waitFor(() => expect(getTabLabels()).toEqual(["keep-dirty.ts"]));
    expect(
      vi
        .mocked(writeProjectWorktreeFile)
        .mock.calls.map(([input]) => input.filePath)
        .sort(),
    ).toEqual(["src/right-1.ts", "src/right-2.ts"]);

    // Discard All closes without saving
    cleanup();
    resetCodeWorkspaceCacheForTests();
    vi.mocked(writeProjectWorktreeFile).mockClear();
    seedCodeWorkspace(
      [
        makeCachedTab("src/x.ts", "x-dirty", { isDirty: true }),
        makeCachedTab("src/y.ts", "y-dirty", { isDirty: true }),
      ],
      "src/x.ts",
    );
    renderCodeActivity();
    openTabContextMenu(getTabElement("x.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close All" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don't Save All" }),
    );
    await waitFor(() => expect(screen.queryAllByRole("tab")).toHaveLength(0));
    expect(writeProjectWorktreeFile).not.toHaveBeenCalled();
  });

  it("copies file name, relative path, absolute path, reveals in Finder, and deletes tab after confirmation", async () => {
    seedCodeWorkspace(
      [makeCachedTab("src/a.ts", "a"), makeCachedTab("src/b.ts", "b")],
      "src/a.ts",
    );
    renderCodeActivity();

    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy file name" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenLastCalledWith("a.ts");
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenLastCalledWith("Copied to clipboard");
    });

    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenLastCalledWith("src/a.ts");
      expect(toast.success).toHaveBeenCalledTimes(2);
      expect(toast.success).toHaveBeenLastCalledWith("Copied to clipboard");
    });

    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy absolute path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenLastCalledWith("/tmp/redwhisk/src/a.ts");
      expect(toast.success).toHaveBeenCalledTimes(3);
      expect(toast.success).toHaveBeenLastCalledWith("Copied to clipboard");
    });

    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open in Finder" }),
    );
    await waitFor(() => {
      expect(revealItemInDir).toHaveBeenCalledWith("/tmp/redwhisk/src/a.ts");
    });

    vi.mocked(getProjectWorktreeFileTree).mockClear();
    openTabContextMenu(getTabElement("a.ts"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(deleteProjectWorktreePath).toHaveBeenCalledWith({
        filePath: "src/a.ts",
        projectId: 1,
        workspacePath: "/tmp/redwhisk",
      });
    });
    await waitFor(() => expect(getTabLabels()).toEqual(["b.ts"]));
    await waitFor(() => {
      expect(getProjectWorktreeFileTree).toHaveBeenCalledWith({
        projectId: 1,
        workspacePath: "/tmp/redwhisk",
        directoryPath: "src",
      });
    });
  });

  it("closes active tab via × button reusing closeTabPaths and updates active tab", async () => {
    seedCodeWorkspace(
      [makeCachedTab("src/a.ts", "a"), makeCachedTab("src/b.ts", "b")],
      "src/b.ts",
    );
    renderCodeActivity();

    fireEvent.click(screen.getByLabelText("Close b.ts"));
    await waitFor(() => expect(getTabLabels()).toEqual(["a.ts"]));
    expect(getTabElement("a.ts")).toHaveAttribute("aria-selected", "true");
  });

  it("hides Delete and keeps 1 separator when onDeleteTab is omitted, and handles external tab removal", async () => {
    const tabA = makeCachedTab("src/a.ts", "a");
    const tabB = makeCachedTab("src/b.ts", "b");

    const onActivateTab = vi.fn();
    const onCloseTabs = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="en">
        <CodeTabBar
          activePath="src/a.ts"
          tabs={[tabA, tabB]}
          workspacePath="/tmp/redwhisk"
          onActivateTab={onActivateTab}
          onCloseTabs={onCloseTabs}
        />
      </I18nProvider>,
    );

    const tabBEl = getTabElement("b.ts");
    openTabContextMenu(tabBEl);
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Close",
      "Close Others",
      "Close to the Right",
      "Close All",
      "Copy file name",
      "Copy relative path",
      "Copy absolute path",
      "Open in Finder",
    ]);
    expect(
      document.querySelectorAll('[data-slot="context-menu-separator"]'),
    ).toHaveLength(1);
    expect(tabBEl).toHaveClass("code-workspace__tab--menu-target");

    // 目标 Tab 被外部移除时自动关闭菜单并清除高亮，且重新加回同名 Tab 不幽灵重开
    rerender(
      <I18nProvider fixedLocale="en">
        <CodeTabBar
          activePath="src/a.ts"
          tabs={[tabA]}
          workspacePath="/tmp/redwhisk"
          onActivateTab={onActivateTab}
          onCloseTabs={onCloseTabs}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    rerender(
      <I18nProvider fixedLocale="en">
        <CodeTabBar
          activePath="src/a.ts"
          tabs={[tabA, tabB]}
          workspacePath="/tmp/redwhisk"
          onActivateTab={onActivateTab}
          onCloseTabs={onCloseTabs}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("menu")).toBeNull();
    expect(getTabElement("b.ts")).not.toHaveClass(
      "code-workspace__tab--menu-target",
    );

    // 激活 tab 回调
    fireEvent.click(getTabElement("a.ts"));
    expect(onActivateTab).toHaveBeenCalledWith("src/a.ts");
  });

  it("activates clicked tab in CodeActivity and hides Delete/absolute path/Finder when roots are empty", async () => {
    seedCodeWorkspace(
      [makeCachedTab("src/a.ts", "a"), makeCachedTab("src/b.ts", "b")],
      "src/a.ts",
    );
    renderCodeActivity();

    fireEvent.click(getTabElement("b.ts"));
    expect(getTabElement("b.ts")).toHaveAttribute("aria-selected", "true");
    expect(getTabElement("a.ts")).toHaveAttribute("aria-selected", "false");

    cleanup();
    resetCodeWorkspaceCacheForTests();
    vi.mocked(listCodeWorkspaceRoots).mockResolvedValue({ roots: [] });
    seedCodeWorkspace([makeCachedTab("src/a.ts", "a")], "src/a.ts");
    render(
      <I18nProvider fixedLocale="en">
        <CodeActivity projectId={1} roots={[]} />
      </I18nProvider>,
    );

    openTabContextMenu(getTabElement("a.ts"));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Close",
      "Close Others",
      "Close to the Right",
      "Close All",
      "Copy file name",
      "Copy relative path",
    ]);
    expect(
      document.querySelectorAll('[data-slot="context-menu-separator"]'),
    ).toHaveLength(1);
  });
});
