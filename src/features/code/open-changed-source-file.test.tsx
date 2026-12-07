import { render, screen, waitFor } from "@testing-library/react";
import { within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  createProjectWorktreeDirectory,
  createProjectWorktreeFile,
  deleteProjectWorktreePath,
  getProjectWorktreeChanges,
  getProjectWorktreeFileTree,
  listCodeWorkspaceRoots,
  readProjectWorktreeFile,
  searchProjectWorktreeContent,
  statProjectWorktreeFile,
  writeProjectWorktreeFile,
} from "../../shared/workspace/workspace-commands";
import { resetEditorReadingPositionsForTests } from "../../shared/workspace/editor-reading-position";
import { resetActiveFileRefreshStateForTests } from "../../shared/workspace/use-active-file-refresh";
import { resetMarkdownPreviewStateForTests } from "../../shared/workspace/markdown-preview-state";
import {
  codeWorkspaceCache,
  resetCodeWorkspaceCacheForTests,
} from "./code-workspace-cache";
import { CodeActivity } from "./code-activity";
import { resetConsumedSourceFileOpenRequestForTests } from "./use-consume-source-file-open-request";

const { monacoEditorApi } = vi.hoisted(() => ({
  monacoEditorApi: {
    layoutHeight: 600,
    layoutListeners: [] as Array<() => void>,
    saveViewState: vi.fn(() => ({ scrollTop: 0 })),
    restoreViewState: vi.fn(),
    revealLineInCenter: vi.fn(),
    setPosition: vi.fn(),
    focus: vi.fn(),
    getLayoutInfo: vi.fn(() => ({ height: 600 })),
    onDidLayoutChange: vi.fn((listener: () => void) => {
      monacoEditorApi.layoutListeners.push(listener);
      return { dispose: vi.fn() };
    }),
    onDidScrollChange: vi.fn((_listener: () => void) => ({
      dispose: vi.fn(),
    })),
    onDidDispose: vi.fn((_listener: () => void) => undefined),
    addAction: vi.fn((_descriptor: unknown) => ({ dispose: vi.fn() })),
    getAction: vi.fn((_id: string) => ({ run: vi.fn() })),
    reset() {
      this.layoutHeight = 600;
      this.layoutListeners = [];
      this.saveViewState.mockClear();
      this.restoreViewState.mockClear();
      this.revealLineInCenter.mockClear();
      this.setPosition.mockClear();
      this.focus.mockClear();
      this.getLayoutInfo.mockClear();
      this.onDidLayoutChange.mockClear();
      this.onDidScrollChange.mockClear();
      this.onDidDispose.mockClear();
      this.addAction.mockClear();
      this.getAction.mockClear();
    },
  },
}));

vi.mock("monaco-editor", () => ({
  MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
  Range: class Range {
    constructor(
      public startLineNumber: number,
      public startColumn: number,
      public endLineNumber: number,
      public endColumn: number,
    ) {}
  },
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
  DiffEditor: () => <div data-testid="monaco-diff" />,
  Editor: ({
    onMount,
    onChange,
    value,
  }: {
    onMount?: (editor: {
      revealLineInCenter: (line: number) => void;
      setPosition: (pos: { lineNumber: number; column: number }) => void;
      focus: () => void;
      saveViewState: () => unknown;
      restoreViewState: (state: unknown) => void;
      getLayoutInfo: () => { height: number };
      onDidLayoutChange: (listener: () => void) => { dispose: () => void };
      onDidScrollChange: (listener: () => void) => { dispose: () => void };
      onDidDispose: (listener: () => void) => void;
      addAction: (descriptor: unknown) => { dispose: () => void };
      getAction: (id: string) => { run: () => void } | null;
    }) => void;
    onChange?: (value: string | undefined) => void;
    value?: string;
  }) => {
    onMount?.({
      revealLineInCenter: (...args) =>
        monacoEditorApi.revealLineInCenter(...args),
      setPosition: (...args) => monacoEditorApi.setPosition(...args),
      focus: (...args) => monacoEditorApi.focus(...args),
      saveViewState: () => monacoEditorApi.saveViewState(),
      restoreViewState: (state) => monacoEditorApi.restoreViewState(state),
      getLayoutInfo: () => monacoEditorApi.getLayoutInfo(),
      onDidLayoutChange: (listener) =>
        monacoEditorApi.onDidLayoutChange(listener),
      onDidScrollChange: (listener) =>
        monacoEditorApi.onDidScrollChange(listener),
      onDidDispose: (listener) => monacoEditorApi.onDidDispose(listener),
      addAction: (descriptor) => monacoEditorApi.addAction(descriptor),
      getAction: (id) => monacoEditorApi.getAction(id),
    });
    return (
      <div data-testid="monaco-editor" data-value={value ?? ""}>
        <button
          type="button"
          data-testid="monaco-edit"
          onClick={() => onChange?.("export const value = 2;\n")}
        >
          Simulate edit
        </button>
      </div>
    );
  },
}));

const {
  ensureCodeLanguageHost,
  stopCodeLanguageHost,
  notifyCodeLanguageDocument,
  requestCodeLanguageDefinition,
  requestCodeLanguageReferences,
} = vi.hoisted(() => ({
  ensureCodeLanguageHost: vi.fn(),
  stopCodeLanguageHost: vi.fn(),
  notifyCodeLanguageDocument: vi.fn(),
  requestCodeLanguageDefinition: vi.fn(),
  requestCodeLanguageReferences: vi.fn(),
}));

vi.mock("./code-language-commands", () => ({
  CODE_LANGUAGE_DIAGNOSTICS_EVENT: "code-language-diagnostics",
  ensureCodeLanguageHost,
  stopCodeLanguageHost,
  notifyCodeLanguageDocument,
  requestCodeLanguageDefinition,
  requestCodeLanguageReferences,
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
            id: "other.ts",
            kind: "file",
            name: "other.ts",
            path: "other.ts",
          })
        }
      >
        Open other.ts
      </button>
    ),
  };
});

const currentRoot = {
  branch: "issue-1",
  path: "/tmp/repo.wt/issue-1",
  isProjectRoot: false,
};

function fileContent(filePath: string) {
  return {
    content: "export const value = 1;\n",
    filePath,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
    language: "typescript",
    modifiedAt: 1,
    sizeBytes: 24,
  };
}

function emptyCodeWorkspace(selectedRootPath: string) {
  return {
    activePath: null,
    contentSearch: {
      collapsedFiles: {},
      errorMessage: null,
      excludeTags: [],
      includeTags: [],
      isSearching: false,
      matchCase: false,
      matchWholeWord: false,
      query: "",
      results: null,
      useRegex: false,
    },
    openFolders: {},
    selectedRootPath,
    sidebarMode: "fileTree" as const,
    sidebarWidth: 400,
    tabs: [],
  };
}

describe("CodeActivity source file requests", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    resetCodeWorkspaceCacheForTests();
    resetConsumedSourceFileOpenRequestForTests();
    resetEditorReadingPositionsForTests();
    resetActiveFileRefreshStateForTests();
    resetMarkdownPreviewStateForTests();
    monacoEditorApi.reset();
    window.localStorage.clear();
    vi.mocked(listCodeWorkspaceRoots).mockReset();
    vi.mocked(listCodeWorkspaceRoots).mockResolvedValue({
      roots: [currentRoot],
    });
    vi.mocked(getProjectWorktreeFileTree).mockReset();
    vi.mocked(getProjectWorktreeFileTree).mockResolvedValue({
      nodes: [],
      signature: "empty",
    });
    vi.mocked(getProjectWorktreeChanges).mockReset();
    vi.mocked(getProjectWorktreeChanges).mockResolvedValue({
      files: [],
      signature: "empty",
    });
    vi.mocked(readProjectWorktreeFile).mockReset();
    vi.mocked(searchProjectWorktreeContent).mockReset();
    vi.mocked(statProjectWorktreeFile).mockReset();
    vi.mocked(readProjectWorktreeFile).mockImplementation(async (input) =>
      fileContent(input.filePath),
    );
    vi.mocked(statProjectWorktreeFile).mockImplementation(async (input) => ({
      filePath: input.filePath,
      sizeBytes: 24,
      modifiedAt: 1,
    }));
    vi.mocked(writeProjectWorktreeFile).mockReset();
    vi.mocked(createProjectWorktreeFile).mockReset();
    vi.mocked(createProjectWorktreeFile).mockResolvedValue(undefined);
    vi.mocked(createProjectWorktreeDirectory).mockReset();
    vi.mocked(createProjectWorktreeDirectory).mockResolvedValue(undefined);
    vi.mocked(deleteProjectWorktreePath).mockReset();
    vi.mocked(deleteProjectWorktreePath).mockResolvedValue(undefined);
    ensureCodeLanguageHost.mockReset();
    stopCodeLanguageHost.mockReset();
    notifyCodeLanguageDocument.mockReset();
    requestCodeLanguageDefinition.mockReset();
    requestCodeLanguageReferences.mockReset();
    ensureCodeLanguageHost.mockResolvedValue({ status: "ready" });
    stopCodeLanguageHost.mockResolvedValue(undefined);
    notifyCodeLanguageDocument.mockResolvedValue(undefined);
    requestCodeLanguageDefinition.mockResolvedValue({ locations: [] });
    requestCodeLanguageReferences.mockResolvedValue({ locations: [] });
    vi.mocked(writeProjectWorktreeFile).mockImplementation(async (input) => ({
      ...fileContent(input.filePath),
      content: input.content,
      modifiedAt: 99,
      sizeBytes: input.content.length,
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the source file on the current code root", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    codeWorkspaceCache.set(1, emptyCodeWorkspace("/tmp/repo.wt/issue-1"));
    const view = render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={[currentRoot]} />
      </I18nProvider>,
    );

    expect(screen.getByText("issue-1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open other.ts" }));
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /other\.ts/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
    vi.mocked(readProjectWorktreeFile).mockClear();

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={[currentRoot]}
          sourceFileOpenRequest={{
            requestId: 1,
            workspacePath: "/tmp/repo.wt/issue-1",
            filePath: "src/app.ts",
          }}
        />
      </I18nProvider>,
    );

    const openedTab = await screen.findByRole("tab", { name: /app\.ts/ });
    expect(openedTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /other\.ts/ })).toBeInTheDocument();
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeFile).toHaveBeenCalledWith({
      projectId: 1,
      workspacePath: "/tmp/repo.wt/issue-1",
      filePath: "src/app.ts",
    });
    expect(
      vi.mocked(readProjectWorktreeFile).mock.calls[0]?.[0],
    ).not.toHaveProperty("commitHash");
    expect(
      screen.queryByRole("dialog", { name: "Unsaved Changes" }),
    ).not.toBeInTheDocument();
  });

  it("activates an already open source file without reading it again", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    codeWorkspaceCache.set(1, emptyCodeWorkspace("/tmp/repo.wt/issue-1"));
    const view = render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={[currentRoot]} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open other.ts" }));
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /other\.ts/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={[currentRoot]}
          sourceFileOpenRequest={{
            requestId: 1,
            workspacePath: "/tmp/repo.wt/issue-1",
            filePath: "src/app.ts",
          }}
        />
      </I18nProvider>,
    );

    expect(await screen.findByTestId("monaco-editor")).toHaveAttribute(
      "data-value",
      "export const value = 1;\n",
    );
    await user.click(screen.getByRole("tab", { name: /other\.ts/ }));
    expect(screen.getByRole("tab", { name: /app\.ts/ })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    vi.mocked(readProjectWorktreeFile).mockClear();

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={[currentRoot]}
          sourceFileOpenRequest={{
            requestId: 2,
            workspacePath: "/tmp/repo.wt/issue-1",
            filePath: "src/app.ts",
          }}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /app\.ts/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
    expect(screen.getByRole("tab", { name: /other\.ts/ })).toBeInTheDocument();
    expect(readProjectWorktreeFile).not.toHaveBeenCalled();
  });

  it("cancels a root switch and does not open the source file when a tab is dirty", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const projectRoot = {
      branch: "main",
      path: "/tmp/redwhisk",
      isProjectRoot: true,
    };
    const requestedRoot = {
      branch: "issue-1",
      path: "/tmp/repo.wt/issue-1",
      isProjectRoot: false,
    };
    const roots = [projectRoot, requestedRoot];
    vi.mocked(listCodeWorkspaceRoots).mockResolvedValue({ roots });
    const view = render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={roots} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open other.ts" }));
    const editButton = await screen.findByRole("button", { name: "Edit file" });
    await waitFor(() => {
      expect(editButton).toBeEnabled();
    });
    await user.click(editButton);
    await user.click(screen.getByTestId("monaco-edit"));
    expect(
      within(screen.getByRole("tab", { name: /other\.ts/ })).getByLabelText(
        "Unsaved changes",
      ),
    ).toBeInTheDocument();
    vi.mocked(readProjectWorktreeFile).mockClear();
    vi.mocked(writeProjectWorktreeFile).mockClear();

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={roots}
          sourceFileOpenRequest={{
            requestId: 1,
            workspacePath: "/tmp/repo.wt/issue-1",
            filePath: "src/app.ts",
          }}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Unsaved Changes",
    });
    expect(dialog).toHaveTextContent(
      "You have unsaved changes in open files. What do you want to do?",
    );
    expect(
      within(dialog).getByRole("button", { name: "Save All" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Don't Save All" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByText("main")).toBeInTheDocument();
    expect(
      within(screen.getByRole("tab", { name: /other\.ts/ })).getByLabelText(
        "Unsaved changes",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /app\.ts/ }),
    ).not.toBeInTheDocument();
    expect(readProjectWorktreeFile).not.toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "src/app.ts" }),
    );
    expect(writeProjectWorktreeFile).not.toHaveBeenCalled();
  });

  it("discards dirty tabs and opens the source file on the requested root", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const projectRoot = {
      branch: "main",
      path: "/tmp/redwhisk",
      isProjectRoot: true,
    };
    const requestedRoot = {
      branch: "issue-1",
      path: "/tmp/repo.wt/issue-1",
      isProjectRoot: false,
    };
    const roots = [projectRoot, requestedRoot];
    vi.mocked(listCodeWorkspaceRoots).mockResolvedValue({ roots });
    const view = render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={roots} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open other.ts" }));
    const editButton = await screen.findByRole("button", { name: "Edit file" });
    await waitFor(() => {
      expect(editButton).toBeEnabled();
    });
    await user.click(editButton);
    await user.click(screen.getByTestId("monaco-edit"));
    expect(
      within(screen.getByRole("tab", { name: /other\.ts/ })).getByLabelText(
        "Unsaved changes",
      ),
    ).toBeInTheDocument();
    vi.mocked(readProjectWorktreeFile).mockClear();

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={roots}
          sourceFileOpenRequest={{
            requestId: 1,
            workspacePath: "/tmp/repo.wt/issue-1",
            filePath: "src/app.ts",
          }}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Unsaved Changes",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Don't Save All" }),
    );

    await waitFor(() => {
      expect(screen.getByText("issue-1")).toBeInTheDocument();
    });
    const appTab = await screen.findByRole("tab", { name: /app\.ts/ });
    expect(
      screen.queryByRole("tab", { name: /other\.ts/ }),
    ).not.toBeInTheDocument();
    expect(appTab).toHaveAttribute("aria-selected", "true");
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeFile).toHaveBeenCalledWith({
      projectId: 1,
      workspacePath: "/tmp/repo.wt/issue-1",
      filePath: "src/app.ts",
    });
    expect(writeProjectWorktreeFile).not.toHaveBeenCalled();
  });

  it("does not switch roots or read when the requested root is unavailable", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const projectRoot = {
      branch: "main",
      path: "/tmp/redwhisk",
      isProjectRoot: true,
    };
    vi.mocked(listCodeWorkspaceRoots).mockResolvedValue({
      roots: [projectRoot],
    });
    const view = render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open other.ts" }));
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /other\.ts/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
    vi.mocked(readProjectWorktreeFile).mockClear();

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={[projectRoot]}
          sourceFileOpenRequest={{
            requestId: 1,
            workspacePath: "/tmp/repo.wt/missing",
            filePath: "src/app.ts",
          }}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("main")).toBeInTheDocument();
    });
    expect(screen.getByRole("tab", { name: /other\.ts/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByRole("tab", { name: /app\.ts/ }),
    ).not.toBeInTheDocument();
    expect(readProjectWorktreeFile).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Unsaved Changes" }),
    ).not.toBeInTheDocument();
  });

  it("shows the existing missing-file message when the source file cannot be read", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    codeWorkspaceCache.set(1, emptyCodeWorkspace("/tmp/repo.wt/issue-1"));
    const view = render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={[currentRoot]} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open other.ts" }));
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: /other\.ts/ }),
      ).toBeInTheDocument();
    });
    vi.mocked(readProjectWorktreeFile).mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "file outside workspace",
      reason: "filePathInaccessible",
    });

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={[currentRoot]}
          sourceFileOpenRequest={{
            requestId: 1,
            workspacePath: "/tmp/repo.wt/issue-1",
            filePath: "src/app.ts",
          }}
        />
      </I18nProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "File does not exist",
    );
    expect(screen.queryByText("Loading file...")).not.toBeInTheDocument();
    expect(screen.queryByTestId("monaco-diff")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /app\.ts/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("does not replay the open request when code activity remounts", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const projectRoot = {
      branch: "main",
      path: "/tmp/redwhisk",
      isProjectRoot: true,
    };
    const requestedRoot = {
      branch: "issue-1",
      path: "/tmp/repo.wt/issue-1",
      isProjectRoot: false,
    };
    const roots = [projectRoot, requestedRoot];
    const request = {
      requestId: 7,
      workspacePath: "/tmp/repo.wt/issue-1",
      filePath: "src/app.ts",
    };
    vi.mocked(listCodeWorkspaceRoots).mockResolvedValue({ roots });
    const view = render(
      <I18nProvider initialLocale="en">
        <CodeActivity projectId={1} roots={roots} />
      </I18nProvider>,
    );

    expect(screen.getByText("main")).toBeInTheDocument();

    view.rerender(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={roots}
          sourceFileOpenRequest={request}
        />
      </I18nProvider>,
    );

    expect(await screen.findByRole("tab", { name: /app\.ts/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("issue-1")).toBeInTheDocument();
    expect(readProjectWorktreeFile).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeFile).toHaveBeenCalledWith({
      projectId: 1,
      workspacePath: "/tmp/repo.wt/issue-1",
      filePath: "src/app.ts",
    });

    await user.click(screen.getByText("issue-1"));
    await user.click(await screen.findByRole("menuitem", { name: "main" }));
    await waitFor(() => {
      expect(screen.getByText("main")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("tab", { name: /app\.ts/ }),
    ).not.toBeInTheDocument();
    expect(codeWorkspaceCache.get(1)?.selectedRootPath).toBe("/tmp/redwhisk");
    expect(codeWorkspaceCache.get(1)?.activePath).not.toBe("src/app.ts");

    view.unmount();
    vi.mocked(readProjectWorktreeFile).mockClear();

    render(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={roots}
          sourceFileOpenRequest={request}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("main")).toBeInTheDocument();
    });
    expect(readProjectWorktreeFile).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Unsaved Changes" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /app\.ts/ }),
    ).not.toBeInTheDocument();
    expect(codeWorkspaceCache.get(1)?.selectedRootPath).toBe("/tmp/redwhisk");
  });
});
