import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  readProjectWorktreeDiff,
  type WorkspaceChangedFile,
  type WorkspaceDiffContent,
} from "../../shared/workspace/workspace-commands";
import {
  changesWorkspaceCache,
  resetChangesWorkspaceCacheForTests,
} from "./changes-workspace-cache";
import { ChangesActivity } from "./changes-activity";

vi.mock("./changes-branch-more-menu", () => ({
  ChangesBranchMoreMenu: ({
    selectedRoot,
  }: {
    selectedRoot: { branch: string; isProjectRoot: boolean } | null;
  }) => (
    <button type="button" aria-label="更多">
      more-for-{selectedRoot?.branch ?? "none"}-
      {selectedRoot?.isProjectRoot ? "root" : "wt"}
    </button>
  ),
}));

const testChangedFile: WorkspaceChangedFile = {
  filePath: "src/app.ts",
  oldPath: null,
  fileName: "app.ts",
  kind: "modified",
  status: "M",
  additions: 1,
  deletions: 0,
  isBinary: false,
  contentHash: "h1",
  metadataSignature: "s1",
};

const baseDiffContent: WorkspaceDiffContent = {
  filePath: "src/app.ts",
  oldPath: null,
  kind: "modified",
  language: "typescript",
  originalContent: "old",
  modifiedContent: "new",
  isBinary: false,
  isTooLarge: false,
  previewKind: null,
  originalPreviewBytesBase64: "",
  modifiedPreviewBytesBase64: "",
};

vi.mock("../../shared/workspace/workspace-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/workspace/workspace-commands")
    >();
  return {
    ...actual,
    readProjectWorktreeDiff: vi.fn(),
  };
});

vi.mock("../../shared/workspace/workspace-changes-panels", () => ({
  WorkspaceChangesPanels: ({
    expandedCommitHashes,
    onToggleCommit,
    onOpenChangedFile,
  }: {
    expandedCommitHashes?: ReadonlySet<string>;
    onToggleCommit?: (hash: string) => void;
    onOpenChangedFile: (file: WorkspaceChangedFile) => void;
  }) => (
    <div>
      <div>Changes View</div>
      <div data-testid="expanded-commits">
        {Array.from(expandedCommitHashes ?? []).join(",")}
      </div>
      <button type="button" onClick={() => onToggleCommit?.("commit-1")}>
        toggle-commit-1
      </button>
      <button type="button" onClick={() => onOpenChangedFile(testChangedFile)}>
        open-app-diff
      </button>
    </div>
  ),
}));
vi.mock("../../shared/workspace/diff-viewer", () => ({
  DiffViewer: ({
    tab,
  }: {
    tab: { filePath: string; diff: WorkspaceDiffContent | null } | null;
  }) => (
    <div>
      {tab
        ? `diff:${tab.filePath}:${tab.diff?.modifiedContent ?? "none"}`
        : "Select a changed file."}
    </div>
  ),
}));
vi.mock("./use-code-workspace-changes", () => ({
  useCodeWorkspaceChanges: () => ({
    changes: [],
    branchSync: null,
    isChangesLoading: false,
    changesErrorMessage: null,
    isChangesUnavailable: false,
    commitHistory: [],
    isCommitHistoryLoading: false,
    commitHistoryErrorMessage: null,
    isWorktree: false,
    hasMoreCommitHistory: false,
    isLoadingMoreCommitHistory: false,
    loadMoreCommitHistoryErrorMessage: null,
    refreshChanges: () => {},
    refreshCommitHistory: () => {},
    loadMoreCommitHistory: () => {},
  }),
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

const projectRoot = { branch: "main", path: "/tmp/repo", isProjectRoot: true };
const featureRoot = {
  branch: "issue-1",
  path: "/tmp/repo.wt/issue-1",
  isProjectRoot: false,
};

describe("ChangesActivity", () => {
  beforeEach(() => {
    resetChangesWorkspaceCacheForTests();
    vi.mocked(readProjectWorktreeDiff).mockReset();
    vi.mocked(readProjectWorktreeDiff).mockResolvedValue(baseDiffContent);
  });

  it("renders the branch dropdown, changes panels and diff empty state without a file tree", () => {
    render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    expect(screen.getByText("main")).toBeInTheDocument();
    expect(screen.getByText("Changes View")).toBeInTheDocument();
    expect(screen.getByText("Select a changed file.")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open file" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Search in files" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "更多" })).toHaveTextContent(
      "more-for-main-root",
    );
  });

  it("persists its own selected root independent of code cache", () => {
    changesWorkspaceCache.set(1, {
      selectedRootPath: featureRoot.path,
      sidebarWidth: 320,
      uncommittedChangesExpanded: false,
      committedChangesExpanded: true,
    });

    render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot, featureRoot]} />
      </I18nProvider>,
    );

    expect(changesWorkspaceCache.get(1)?.selectedRootPath).toBe(
      featureRoot.path,
    );
  });

  it("defaults sidebar width to 230 when cache is empty and keeps explicit cached width", () => {
    const { unmount } = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    expect(screen.getByRole("separator")).toHaveAttribute(
      "aria-valuenow",
      "230",
    );
    expect(changesWorkspaceCache.get(1)?.sidebarWidth).toBe(230);
    unmount();

    resetChangesWorkspaceCacheForTests();
    changesWorkspaceCache.set(1, {
      selectedRootPath: projectRoot.path,
      sidebarWidth: 480,
      uncommittedChangesExpanded: true,
      committedChangesExpanded: true,
    });

    render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    expect(screen.getByRole("separator")).toHaveAttribute(
      "aria-valuenow",
      "480",
    );
  });

  it("restores opened diffTab and expandedCommitHashes after remount and silently revalidates uncommitted diff", async () => {
    const first = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot, featureRoot]} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "toggle-commit-1" }));
    fireEvent.click(screen.getByRole("button", { name: "open-app-diff" }));

    expect(screen.getByTestId("expanded-commits")).toHaveTextContent(
      "commit-1",
    );
    await waitFor(() =>
      expect(screen.getByText("diff:src/app.ts:new")).toBeInTheDocument(),
    );
    first.unmount();

    vi.mocked(readProjectWorktreeDiff).mockReset();
    vi.mocked(readProjectWorktreeDiff).mockResolvedValueOnce({
      ...baseDiffContent,
      modifiedContent: "newer",
    });

    render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot, featureRoot]} />
      </I18nProvider>,
    );

    expect(screen.getByTestId("expanded-commits")).toHaveTextContent(
      "commit-1",
    );
    expect(screen.getByText("diff:src/app.ts:new")).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByText("diff:src/app.ts:newer")).toBeInTheDocument(),
    );
  });

  it("clears restored uncommitted diff back to empty state when revalidation returns fileNoUncommittedChanges", async () => {
    const first = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "open-app-diff" }));
    await waitFor(() =>
      expect(screen.getByText("diff:src/app.ts:new")).toBeInTheDocument(),
    );
    first.unmount();

    vi.mocked(readProjectWorktreeDiff).mockReset();
    vi.mocked(readProjectWorktreeDiff).mockRejectedValueOnce({
      code: "WORKSPACE_DIFF_FAILED",
      message: "File has no uncommitted changes.",
      reason: "fileNoUncommittedChanges",
    });

    render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText("Select a changed file.")).toBeInTheDocument(),
    );
  });

  it("clears both diffTab and expandedCommitHashes on root change", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot, featureRoot]} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "toggle-commit-1" }));
    fireEvent.click(screen.getByRole("button", { name: "open-app-diff" }));

    expect(screen.getByTestId("expanded-commits")).toHaveTextContent(
      "commit-1",
    );
    await waitFor(() =>
      expect(screen.getByText("diff:src/app.ts:new")).toBeInTheDocument(),
    );

    await user.click(screen.getByText("main"));
    await user.click(await screen.findByRole("menuitem", { name: "issue-1" }));

    expect(screen.getByText("Select a changed file.")).toBeInTheDocument();
    expect(screen.getByTestId("expanded-commits")).toHaveTextContent("");

    // 切回原分支后之前清空的状态也不应恢复。
    await user.click(screen.getByText("issue-1"));
    await user.click(await screen.findByRole("menuitem", { name: "main" }));

    expect(screen.getByText("Select a changed file.")).toBeInTheDocument();
    expect(screen.getByTestId("expanded-commits")).toHaveTextContent("");
  });
});
