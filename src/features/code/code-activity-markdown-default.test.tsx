import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import { resetCodeWorkspaceCacheForTests } from "./code-workspace-cache";
import { CodeActivity } from "./code-activity";

const { editorThemeProp, monacoEditorApi } = vi.hoisted(() => {
  const viewState = { scrollTop: 0 };
  return {
    editorThemeProp: { current: undefined as string | undefined },
    monacoEditorApi: {
      layoutHeight: 600,
      saveViewState: vi.fn(() => viewState),
      restoreViewState: vi.fn(),
      revealLineInCenter: vi.fn((_line: number) => undefined),
      setPosition: vi.fn(
        (_pos: { lineNumber: number; column: number }) => undefined,
      ),
      focus: vi.fn(() => undefined),
      getLayoutInfo: vi.fn(() => ({ height: monacoEditorApi.layoutHeight })),
      onDidLayoutChange: vi.fn(() => ({ dispose: vi.fn() })),
      onDidScrollChange: vi.fn(() => ({ dispose: vi.fn() })),
      onDidDispose: vi.fn(),
      addAction: vi.fn(() => ({ dispose: vi.fn() })),
      getAction: vi.fn(() => ({ run: vi.fn() })),
      reset() {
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
  };
});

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
  DiffEditor: () => null,
  Editor: ({
    theme,
    language,
    value,
    options,
    onMount,
  }: {
    theme?: string;
    language?: string;
    value?: string;
    options?: { readOnly?: boolean };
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
  }) => {
    editorThemeProp.current = theme;
    onMount?.({
      revealLineInCenter: (...args) =>
        monacoEditorApi.revealLineInCenter(...args),
      setPosition: (...args) => monacoEditorApi.setPosition(...args),
      focus: (...args) => monacoEditorApi.focus(...args),
      saveViewState: () => monacoEditorApi.saveViewState(),
      restoreViewState: (state) => monacoEditorApi.restoreViewState(state),
      getLayoutInfo: () => monacoEditorApi.getLayoutInfo(),
      onDidLayoutChange: () => monacoEditorApi.onDidLayoutChange(),
      onDidScrollChange: () => monacoEditorApi.onDidScrollChange(),
      onDidDispose: () => monacoEditorApi.onDidDispose(),
      addAction: () => monacoEditorApi.addAction(),
      getAction: () => monacoEditorApi.getAction(),
    });
    return (
      <div
        data-testid="monaco-editor"
        data-language={language ?? ""}
        data-readonly={String(options?.readOnly ?? false)}
        data-value={value ?? ""}
      />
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
      onCreateEntry,
    }: {
      onOpenFile: (file: {
        id: string;
        kind: "file";
        name: string;
        path: string;
      }) => void;
      onCreateEntry?: (input: {
        directoryPath: string;
        kind: "file" | "directory";
        name: string;
      }) => Promise<void>;
    }) => (
      <>
        <button
          type="button"
          onClick={() =>
            onOpenFile({
              id: "src/file.ts",
              kind: "file",
              name: "file.ts",
              path: "src/file.ts",
            })
          }
        >
          Open file
        </button>
        <button
          type="button"
          onClick={() =>
            onOpenFile({
              id: "docs/readme.md",
              kind: "file",
              name: "readme.md",
              path: "docs/readme.md",
            })
          }
        >
          Open markdown
        </button>
        <button
          type="button"
          onClick={() =>
            void onCreateEntry?.({
              directoryPath: "docs",
              kind: "file",
              name: "new-note.md",
            })
          }
        >
          Create markdown
        </button>
      </>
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

const fileContent = {
  content: "export const value = 1;\n",
  filePath: "src/file.ts",
  isBinary: false,
  isTooLarge: false,
  previewKind: null,
  previewBytesBase64: "",
  language: "typescript",
  modifiedAt: 1,
  sizeBytes: 24,
};

const markdownContent = {
  content: "# Hello Markdown\n\nA [link](https://example.com).\n",
  filePath: "docs/readme.md",
  isBinary: false,
  isTooLarge: false,
  previewKind: null,
  previewBytesBase64: "",
  language: "markdown",
  modifiedAt: 1,
  sizeBytes: 48,
};

const newMarkdownContent = {
  content: "",
  filePath: "docs/new-note.md",
  isBinary: false,
  isTooLarge: false,
  previewKind: null,
  previewBytesBase64: "",
  language: "markdown",
  modifiedAt: 1,
  sizeBytes: 0,
};

function renderCodeActivity() {
  return render(
    <I18nProvider initialLocale="en">
      <CodeActivity projectId={1} roots={roots} />
    </I18nProvider>,
  );
}

function setupMarkdownSearchMatch() {
  vi.mocked(searchProjectWorktreeContent).mockResolvedValue({
    fileCount: 1,
    matchCount: 1,
    truncated: false,
    files: [
      {
        filePath: "docs/readme.md",
        fileName: "readme.md",
        matchCount: 1,
        matches: [
          {
            lineNumber: 3,
            lineText: "A [link](https://example.com).",
            matchStart: 3,
            matchEnd: 7,
          },
        ],
      },
    ],
  });
}

async function runSearchAndOpenMarkdownMatch(
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.click(screen.getByRole("button", { name: "Search in files" }));
  await user.type(screen.getByLabelText("Search"), "link");
  await user.keyboard("{Enter}");
  const matchButton = await screen.findByRole("button", {
    name: "Open readme.md at line 3",
  });
  await user.click(matchButton);
}

describe("CodeActivity markdown default preview", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    resetCodeWorkspaceCacheForTests();
    resetEditorReadingPositionsForTests();
    resetActiveFileRefreshStateForTests();
    resetMarkdownPreviewStateForTests();
    editorThemeProp.current = undefined;
    monacoEditorApi.reset();
    window.localStorage.clear();
    vi.mocked(listCodeWorkspaceRoots).mockReset();
    vi.mocked(listCodeWorkspaceRoots).mockResolvedValue({ roots });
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
    vi.mocked(readProjectWorktreeFile).mockImplementation(
      async ({ filePath }) => {
        if (filePath === "docs/readme.md") return markdownContent;
        if (filePath === "docs/new-note.md") return newMarkdownContent;
        return fileContent;
      },
    );
    vi.mocked(searchProjectWorktreeContent).mockReset();
    vi.mocked(statProjectWorktreeFile).mockReset();
    vi.mocked(statProjectWorktreeFile).mockResolvedValue({
      filePath: fileContent.filePath,
      sizeBytes: fileContent.sizeBytes,
      modifiedAt: fileContent.modifiedAt,
    });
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
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens markdown files in rendered preview by default and restores manual source mode across remount", async () => {
    const user = userEvent.setup();
    const view = renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    const toggle = await screen.findByRole("button", {
      name: "Markdown preview",
    });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(
      await screen.findByRole("heading", { name: "Hello Markdown" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("monaco-editor")).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-readonly",
      "true",
    );

    view.unmount();
    renderCodeActivity();

    const restoredToggle = await screen.findByRole("button", {
      name: "Markdown preview",
    });
    expect(restoredToggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("monaco-editor")).toBeInTheDocument();
  });

  it("restores default markdown preview scroll position across remount", async () => {
    const user = userEvent.setup();
    const view = renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    const preview = await waitFor(() => {
      const node = document.querySelector<HTMLElement>(
        ".code-workspace__markdown-preview",
      );
      expect(node).not.toBeNull();
      return node!;
    });
    preview.scrollTop = 240;
    fireEvent.scroll(preview);

    view.unmount();
    renderCodeActivity();

    const restoredToggle = await screen.findByRole("button", {
      name: "Markdown preview",
    });
    expect(restoredToggle).toHaveAttribute("aria-pressed", "true");
    const restoredPreview = document.querySelector<HTMLElement>(
      ".code-workspace__markdown-preview",
    );
    expect(restoredPreview).not.toBeNull();
    expect(restoredPreview!.scrollTop).toBe(240);
  });

  it("keeps an editable markdown tab in source mode when switching away and returning", async () => {
    const user = userEvent.setup();
    renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    await screen.findByRole("heading", { name: "Hello Markdown" });

    const editButton = screen.getByRole("button", { name: "Edit file" });
    await user.click(editButton);
    expect(editButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-readonly",
      "false",
    );

    await user.click(screen.getByRole("button", { name: "Open file" }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-language",
        "typescript",
      );
    });

    await user.click(screen.getByRole("tab", { name: /readme\.md/ }));
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-language",
      "markdown",
    );
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-readonly",
      "false",
    );
    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("resets a non-editable markdown tab back to preview when switching away and returning", async () => {
    const user = userEvent.setup();
    renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    const toggle = await screen.findByRole("button", {
      name: "Markdown preview",
    });
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    await user.click(toggle);
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-readonly",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Open file" }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-language",
        "typescript",
      );
    });

    await user.click(screen.getByRole("tab", { name: /readme\.md/ }));
    expect(
      await screen.findByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("heading", { name: "Hello Markdown" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("monaco-editor")).not.toBeInTheDocument();
  });

  it("preserves source mode when clicking an already-active non-editable markdown tab", async () => {
    const user = userEvent.setup();
    renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    const toggle = await screen.findByRole("button", {
      name: "Markdown preview",
    });
    await user.click(toggle);
    expect(screen.getByTestId("monaco-editor")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /readme\.md/ }));
    expect(screen.getByTestId("monaco-editor")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("switches an already-active previewed markdown tab to read-only source and reveals the line from search", async () => {
    const user = userEvent.setup();
    setupMarkdownSearchMatch();
    renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    expect(
      await screen.findByRole("heading", { name: "Hello Markdown" }),
    ).toBeInTheDocument();
    monacoEditorApi.revealLineInCenter.mockClear();

    await runSearchAndOpenMarkdownMatch(user);

    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-language",
        "markdown",
      );
    });
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-readonly",
      "true",
    );
    expect(screen.getByRole("button", { name: "Edit file" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(monacoEditorApi.revealLineInCenter).toHaveBeenCalledWith(3);
  });

  it("opens an unopened markdown file from search in read-only source mode and reveals the line", async () => {
    const user = userEvent.setup();
    setupMarkdownSearchMatch();
    renderCodeActivity();

    await runSearchAndOpenMarkdownMatch(user);

    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-language",
        "markdown",
      );
    });
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-readonly",
      "true",
    );
    expect(screen.getByRole("button", { name: "Edit file" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(monacoEditorApi.revealLineInCenter).toHaveBeenCalledWith(3);
  });

  it("switches a background previewed markdown tab to read-only source and reveals the line from search", async () => {
    const user = userEvent.setup();
    setupMarkdownSearchMatch();
    renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    await screen.findByRole("heading", { name: "Hello Markdown" });

    await user.click(screen.getByRole("button", { name: "Open file" }));
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-language",
        "typescript",
      );
    });
    monacoEditorApi.revealLineInCenter.mockClear();

    await runSearchAndOpenMarkdownMatch(user);

    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-language",
        "markdown",
      );
    });
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-readonly",
      "true",
    );
    expect(screen.getByRole("button", { name: "Edit file" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(monacoEditorApi.revealLineInCenter).toHaveBeenCalledWith(3);
  });

  it("opens a newly created markdown file in editable source mode", async () => {
    const user = userEvent.setup();
    renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Create markdown" }));

    await waitFor(() => {
      expect(createProjectWorktreeFile).toHaveBeenCalledWith({
        filePath: "docs/new-note.md",
        projectId: 1,
        workspacePath: "/tmp/redwhisk",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-language",
        "markdown",
      );
      expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
        "data-readonly",
        "false",
      );
    });
    expect(screen.getByRole("button", { name: "Edit file" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("clears active markdown preview cleanly when closing the last open tab", async () => {
    const user = userEvent.setup();
    renderCodeActivity();

    await user.click(screen.getByRole("button", { name: "Open markdown" }));
    await screen.findByRole("heading", { name: "Hello Markdown" });

    await user.click(screen.getByLabelText("Close readme.md"));
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: /readme\.md/ }),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();
  });
});
