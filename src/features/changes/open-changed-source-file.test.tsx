import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { readProjectWorktreeDiff } from "../../shared/workspace/workspace-commands";
import type {
  WorkspaceChangedFile,
  WorkspaceCommitChangedFile,
  WorkspaceCommitRecord,
} from "../../shared/workspace/workspace-commands";
import {
  changesWorkspaceCache,
  resetChangesWorkspaceCacheForTests,
} from "./changes-workspace-cache";
import { ChangesActivity } from "./changes-activity";
import { useCodeWorkspaceChanges } from "./use-code-workspace-changes";

vi.mock("@monaco-editor/react", () => ({
  DiffEditor: () => <div data-testid="monaco-diff" />,
  Editor: () => <div data-testid="monaco-editor" />,
}));

vi.mock("../../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

vi.mock("./changes-branch-more-menu", () => ({
  ChangesBranchMoreMenu: () => <button type="button">more</button>,
}));

vi.mock("./use-code-workspace-changes", () => ({
  useCodeWorkspaceChanges: vi.fn(),
}));

vi.mock("./use-changes-auto-refresh", () => ({
  useWorktreeRunningSession: () => false,
  useChangesAutoRefresh: () => {},
}));

vi.mock("../../shared/workspace/use-code-workspace-roots", () => ({
  useCodeWorkspaceRoots: (_projectId: number, initialRoots: unknown) => ({
    roots: initialRoots,
  }),
}));

vi.mock("../../shared/workspace/workspace-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/workspace/workspace-commands")
    >();
  return {
    ...actual,
    readProjectWorktreeDiff: vi.fn(),
    resolveWorkspaceGithubRemote: vi.fn(async () => ({ remote: null })),
  };
});

const projectRoot = {
  branch: "main",
  path: "/tmp/redwhisk",
  isProjectRoot: true,
};
const issueRoot = {
  branch: "issue-1",
  path: "/tmp/repo.wt/issue-1",
  isProjectRoot: false,
};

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

const committedFile: WorkspaceCommitChangedFile = {
  fileName: "committed.ts",
  filePath: "src/committed.ts",
  kind: "modified",
  oldPath: "src/committed-old.ts",
  status: "M",
};

const commit: WorkspaceCommitRecord = {
  authorName: "Ada",
  committedAt: 1,
  files: [committedFile],
  hash: "abcdef1234567890",
  isCreatedInWorktree: true,
  isPushed: false,
  message: "fix: timeline menu",
  shortHash: "abcdef1",
};

function renderChangesActivity(
  onOpenChangedSourceFile: (open: {
    filePath: string;
    workspacePath: string;
  }) => void,
) {
  return render(
    <I18nProvider initialLocale="en">
      <ChangesActivity
        onOpenChangedSourceFile={onOpenChangedSourceFile}
        projectId={1}
        roots={[projectRoot, issueRoot]}
      />
    </I18nProvider>,
  );
}

describe("ChangesActivity open source file", () => {
  beforeEach(() => {
    resetChangesWorkspaceCacheForTests();
    changesWorkspaceCache.set(1, {
      committedChangesExpanded: true,
      selectedRootPath: issueRoot.path,
      sidebarWidth: 400,
      uncommittedChangesExpanded: true,
    });
    vi.mocked(readProjectWorktreeDiff).mockReset();
    vi.mocked(readProjectWorktreeDiff).mockResolvedValue({
      filePath: "src/app.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "prev\n",
      modifiedContent: "next\n",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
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

  it("reports the current root and file path for uncommitted and committed files", async () => {
    const onOpenChangedSourceFile = vi.fn();
    renderChangesActivity(onOpenChangedSourceFile);

    fireEvent.contextMenu(screen.getByRole("button", { name: /app\.ts/ }), {
      clientX: 40,
      clientY: 80,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open File" }));

    expect(onOpenChangedSourceFile).toHaveBeenCalledTimes(1);
    expect(onOpenChangedSourceFile).toHaveBeenCalledWith({
      filePath: "src/app.ts",
      workspacePath: "/tmp/repo.wt/issue-1",
    });
    expect(onOpenChangedSourceFile).not.toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "src/old.ts" }),
    );
    expect(readProjectWorktreeDiff).not.toHaveBeenCalled();
    expect(screen.queryByTestId("monaco-diff")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /fix: timeline menu/ }));
    fireEvent.contextMenu(
      screen.getByRole("button", { name: /committed\.ts/ }),
      { clientX: 48, clientY: 90 },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open File" }));

    expect(onOpenChangedSourceFile).toHaveBeenCalledTimes(2);
    expect(onOpenChangedSourceFile).toHaveBeenLastCalledWith({
      filePath: "src/committed.ts",
      workspacePath: "/tmp/repo.wt/issue-1",
    });
    expect(readProjectWorktreeDiff).not.toHaveBeenCalled();
  });

  it("keeps left click on diff and does not report a source file open", async () => {
    const onOpenChangedSourceFile = vi.fn();
    renderChangesActivity(onOpenChangedSourceFile);

    fireEvent.click(screen.getByRole("button", { name: /app\.ts/ }));

    expect(onOpenChangedSourceFile).not.toHaveBeenCalled();
    expect(readProjectWorktreeDiff).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeDiff).toHaveBeenCalledWith({
      filePath: "src/app.ts",
      projectId: 1,
      workspacePath: "/tmp/repo.wt/issue-1",
    });
    expect(await screen.findByTestId("monaco-diff")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /fix: timeline menu/ }));
    fireEvent.click(screen.getByRole("button", { name: /committed\.ts/ }));

    expect(onOpenChangedSourceFile).not.toHaveBeenCalled();
    expect(readProjectWorktreeDiff).toHaveBeenCalledTimes(2);
    expect(readProjectWorktreeDiff).toHaveBeenLastCalledWith({
      commitHash: "abcdef1234567890",
      filePath: "src/committed.ts",
      projectId: 1,
      workspacePath: "/tmp/repo.wt/issue-1",
    });
  });
});
