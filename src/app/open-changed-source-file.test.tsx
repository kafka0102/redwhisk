import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ChangesActivity } from "../features/changes/changes-activity";
import {
  changesWorkspaceCache,
  resetChangesWorkspaceCacheForTests,
} from "../features/changes/changes-workspace-cache";
import { useCodeWorkspaceChanges } from "../features/changes/use-code-workspace-changes";
import { CodeActivity } from "../features/code/code-activity";
import {
  codeWorkspaceCache,
  resetCodeWorkspaceCacheForTests,
} from "../features/code/code-workspace-cache";
import { I18nProvider } from "../shared/i18n/i18n";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeFileTree,
  readProjectWorktreeDiff,
  readProjectWorktreeFile,
} from "../shared/workspace/workspace-commands";
import type {
  WorkspaceChangedFile,
  WorkspaceCommitRecord,
} from "../shared/workspace/workspace-commands";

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

vi.mock("../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

vi.mock("@monaco-editor/react", () => ({
  DiffEditor: () => <div data-testid="monaco-diff" />,
  Editor: () => <div data-testid="monaco-editor" />,
}));

vi.mock("../features/code/code-language-commands", () => ({
  CODE_LANGUAGE_DIAGNOSTICS_EVENT: "code-language-diagnostics",
  ensureCodeLanguageHost: vi.fn(async () => ({ status: "ready" })),
  stopCodeLanguageHost: vi.fn(async () => undefined),
  notifyCodeLanguageDocument: vi.fn(async () => undefined),
  requestCodeLanguageDefinition: vi.fn(async () => ({ locations: [] })),
  requestCodeLanguageReferences: vi.fn(async () => ({ locations: [] })),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("../features/changes/changes-branch-more-menu", () => ({
  ChangesBranchMoreMenu: () => <button type="button">more</button>,
}));

vi.mock("../features/changes/use-code-workspace-changes", () => ({
  useCodeWorkspaceChanges: vi.fn(),
}));

vi.mock("../features/changes/use-changes-auto-refresh", () => ({
  useWorktreeRunningSession: () => false,
  useChangesAutoRefresh: () => {},
}));

vi.mock("../shared/workspace/use-code-workspace-roots", () => ({
  useCodeWorkspaceRoots: (_projectId: number, initialRoots: unknown) => ({
    roots: initialRoots,
  }),
}));

vi.mock("../shared/workspace/workspace-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../shared/workspace/workspace-commands")
    >();
  return {
    ...actual,
    getProjectWorktreeChanges: vi.fn(),
    getProjectWorktreeFileTree: vi.fn(),
    readProjectWorktreeDiff: vi.fn(),
    readProjectWorktreeFile: vi.fn(),
    resolveWorkspaceGithubRemote: vi.fn(async () => ({ remote: null })),
    statProjectWorktreeFile: vi.fn(async () => ({
      filePath: "src/app.ts",
      modifiedAt: 1,
      sizeBytes: 24,
    })),
    writeProjectWorktreeFile: vi.fn(),
  };
});

const projectRoot = {
  branch: "main",
  isProjectRoot: true,
  path: "/tmp/redwhisk",
};
const issueRoot = {
  branch: "issue-1",
  isProjectRoot: false,
  path: "/tmp/repo.wt/issue-1",
};
const roots = [projectRoot, issueRoot];

const uncommittedFile: WorkspaceChangedFile = {
  additions: 1,
  contentHash: "hash",
  deletions: 0,
  fileName: "app.ts",
  filePath: "src/app.ts",
  isBinary: false,
  kind: "modified",
  metadataSignature: "sig",
  oldPath: "src/old.ts",
  status: "M",
};

const commit: WorkspaceCommitRecord = {
  authorName: "Ada",
  committedAt: 1,
  files: [],
  hash: "abcdef1234567890",
  isCreatedInWorktree: true,
  isPushed: false,
  message: "fix: timeline menu",
  shortHash: "abcdef1",
};

describe("changed source file root isolation", () => {
  beforeEach(() => {
    resetChangesWorkspaceCacheForTests();
    resetCodeWorkspaceCacheForTests();
    codeWorkspaceCache.set(1, {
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
      selectedRootPath: projectRoot.path,
      sidebarMode: "fileTree",
      sidebarWidth: 400,
      tabs: [],
    });
    changesWorkspaceCache.set(1, {
      committedChangesExpanded: true,
      selectedRootPath: issueRoot.path,
      sidebarWidth: 400,
      uncommittedChangesExpanded: true,
    });
    vi.mocked(getProjectWorktreeFileTree).mockResolvedValue({
      nodes: [],
      signature: "empty",
    });
    vi.mocked(getProjectWorktreeChanges).mockResolvedValue({
      files: [],
      signature: "empty",
    });
    vi.mocked(readProjectWorktreeFile).mockResolvedValue({
      content: "export const value = 1;\n",
      filePath: "src/app.ts",
      isBinary: false,
      isTooLarge: false,
      language: "typescript",
      modifiedAt: 1,
      previewBytesBase64: "",
      previewKind: null,
      sizeBytes: 24,
    });
    vi.mocked(readProjectWorktreeDiff).mockResolvedValue({
      filePath: "src/app.ts",
      isBinary: false,
      isTooLarge: false,
      kind: "modified",
      language: "typescript",
      modifiedContent: "next\n",
      modifiedPreviewBytesBase64: "",
      oldPath: null,
      originalContent: "prev\n",
      originalPreviewBytesBase64: "",
      previewKind: null,
    });
    vi.mocked(useCodeWorkspaceChanges).mockReturnValue({
      baseBranch: null,
      branchSync: null,
      changes: [uncommittedFile],
      changesErrorMessage: null,
      commitHistory: [commit],
      commitHistoryErrorMessage: null,
      hasMoreCommitHistory: false,
      invalidateChanges: () => {},
      invalidateCommitHistory: () => {},
      isChangesLoading: false,
      isChangesUnavailable: false,
      isCommitHistoryLoading: false,
      isLoadingMoreCommitHistory: false,
      isWorktree: true,
      loadMoreCommitHistory: () => {},
      loadMoreCommitHistoryErrorMessage: null,
      refreshChanges: () => {},
      refreshCommitHistory: () => {},
    });
  });

  it("keeps the opened code root when only the changes root moves", async () => {
    const user = userEvent.setup();
    const onOpenChangedSourceFile = vi.fn();
    const changesView = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity
          onOpenChangedSourceFile={onOpenChangedSourceFile}
          projectId={1}
          roots={roots}
        />
      </I18nProvider>,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: /app\.ts/ }), {
      clientX: 20,
      clientY: 40,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open File" }));
    expect(onOpenChangedSourceFile).toHaveBeenCalledWith({
      filePath: "src/app.ts",
      workspacePath: "/tmp/repo.wt/issue-1",
    });
    expect(changesWorkspaceCache.get(1)?.selectedRootPath).toBe(
      "/tmp/repo.wt/issue-1",
    );
    expect(codeWorkspaceCache.get(1)?.selectedRootPath).toBe("/tmp/redwhisk");
    changesView.unmount();

    const codeView = render(
      <I18nProvider initialLocale="en">
        <CodeActivity
          projectId={1}
          roots={roots}
          sourceFileOpenRequest={{
            filePath: "src/app.ts",
            requestId: 1,
            workspacePath: "/tmp/repo.wt/issue-1",
          }}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(codeWorkspaceCache.get(1)?.selectedRootPath).toBe(
        "/tmp/repo.wt/issue-1",
      );
    });
    expect(screen.getByRole("tab", { name: /app\.ts/ })).toBeInTheDocument();
    codeView.unmount();

    render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={roots} />
      </I18nProvider>,
    );
    await user.click(screen.getByText("issue-1"));
    await user.click(await screen.findByRole("menuitem", { name: "main" }));

    await waitFor(() => {
      expect(changesWorkspaceCache.get(1)?.selectedRootPath).toBe(
        "/tmp/redwhisk",
      );
    });
    expect(codeWorkspaceCache.get(1)?.selectedRootPath).toBe(
      "/tmp/repo.wt/issue-1",
    );
  });
});
