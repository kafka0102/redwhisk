import { Profiler } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { launchStandaloneSessionWithLastUsedAgent } from "../../shared/agents/auto-launch-standalone-session";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  pullProjectWorktree,
  readProjectWorktreeDiff,
  type BranchSyncStatus,
  type WorkspaceChangedFile,
  type WorkspaceDiffContent,
} from "../../shared/workspace/workspace-commands";
import type { ChangesConflictContext } from "./changes-conflict-resolution";
import {
  changesWorkspaceCache,
  resetChangesWorkspaceCacheForTests,
} from "./changes-workspace-cache";
import { ChangesActivity } from "./changes-activity";

const { branchSyncState, refreshChangesMock, refreshCommitHistoryMock } =
  vi.hoisted(() => ({
    branchSyncState: { value: null as BranchSyncStatus | null },
    refreshChangesMock: vi.fn(),
    refreshCommitHistoryMock: vi.fn(),
  }));

vi.mock("../../shared/agents/auto-launch-standalone-session", () => ({
  launchStandaloneSessionWithLastUsedAgent: vi.fn(),
}));

vi.mock("./changes-branch-more-menu", () => ({
  ChangesBranchMoreMenu: ({
    selectedRoot,
    onConflict,
  }: {
    selectedRoot: { branch: string; isProjectRoot: boolean } | null;
    onConflict?: (context: ChangesConflictContext) => void;
  }) => (
    <>
      <button type="button" aria-label="更多">
        more-for-{selectedRoot?.branch ?? "none"}-
        {selectedRoot?.isProjectRoot ? "root" : "wt"}
      </button>
      {onConflict ? (
        <button
          type="button"
          onClick={() =>
            onConflict({
              kind: "pull_conflict",
              currentBranch: selectedRoot?.branch ?? null,
              upstream: null,
              shouldPush: false,
            })
          }
        >
          trigger-more-conflict
        </button>
      ) : null}
    </>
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
    pullProjectWorktree: vi.fn(),
    readProjectWorktreeDiff: vi.fn(),
  };
});

vi.mock("../../shared/workspace/workspace-changes-panels", () => ({
  WorkspaceChangesPanels: ({
    expandedCommitHashes,
    onToggleCommit,
    onOpenChangedFile,
    onSyncChanges,
  }: {
    expandedCommitHashes?: ReadonlySet<string>;
    onToggleCommit?: (hash: string) => void;
    onOpenChangedFile: (file: WorkspaceChangedFile) => void;
    onSyncChanges?: () => void;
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
      {onSyncChanges ? (
        <button type="button" onClick={onSyncChanges}>
          trigger-sync-changes
        </button>
      ) : null}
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
    branchSync: branchSyncState.value,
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
    refreshChanges: refreshChangesMock,
    refreshCommitHistory: refreshCommitHistoryMock,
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
    window.localStorage.clear();
    resetChangesWorkspaceCacheForTests();
    branchSyncState.value = null;
    refreshChangesMock.mockReset();
    refreshCommitHistoryMock.mockReset();
    vi.mocked(pullProjectWorktree).mockReset();
    vi.mocked(pullProjectWorktree).mockResolvedValue(undefined);
    vi.mocked(launchStandaloneSessionWithLastUsedAgent).mockReset();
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

  it("defaults sidebar width to 320 when cache is empty and keeps explicit cached width", () => {
    const { unmount } = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    expect(screen.getByRole("separator")).toHaveAttribute(
      "aria-valuenow",
      "320",
    );
    expect(changesWorkspaceCache.get(1)?.sidebarWidth).toBe(320);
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

  it("omits back button, prefix dot, and prefix separator when optional branch props are omitted", () => {
    const { container } = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".code-workspace__back-project"),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector(".code-workspace__branch-dot"),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector(".code-workspace__branch"),
    ).toHaveTextContent("main");
    expect(
      container.querySelector(".code-workspace__branch"),
    ).not.toHaveTextContent("/");
  });

  it("forwards branchPrefix, branchPrefixDotColor, and onBackToProjectList to WorkspaceShell", async () => {
    const user = userEvent.setup();
    const onBackToProjectList = vi.fn();

    const { container, unmount } = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity
          projectId={1}
          roots={[projectRoot]}
          branchPrefix="beta-app"
          branchPrefixDotColor="rgb(22, 163, 74)"
          onBackToProjectList={onBackToProjectList}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".code-workspace__branch"),
    ).toHaveTextContent("beta-app / main");
    const dot = container.querySelector(".code-workspace__branch-dot");
    expect(dot).toBeInTheDocument();
    expect(dot).toHaveStyle({ backgroundColor: "rgb(22, 163, 74)" });

    const backButton = screen.getByRole("button", {
      name: "Back",
    });
    expect(backButton).toHaveTextContent("Back");
    expect(backButton).not.toHaveTextContent("Back to project list");
    await user.click(backButton);
    expect(onBackToProjectList).toHaveBeenCalledTimes(1);
    unmount();

    const emptyRootsRender = render(
      <I18nProvider initialLocale="en">
        <ChangesActivity projectId={2} roots={[]} branchPrefix="beta-app" />
      </I18nProvider>,
    );

    expect(
      emptyRootsRender.container.querySelector(".code-workspace__branch"),
    ).toHaveTextContent("beta-app");
    expect(
      emptyRootsRender.container.querySelector(".code-workspace__branch"),
    ).not.toHaveTextContent("/");
    expect(
      emptyRootsRender.container.querySelector(".code-workspace__branch-dot"),
    ).not.toBeInTheDocument();
    expect(
      emptyRootsRender.container.querySelector(".code-workspace__back-project"),
    ).not.toBeInTheDocument();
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

  it("refreshes changes, prompts conflict dialog, launches session, and calls onOpenAgentSession when triggered from branch menu", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();
    vi.mocked(launchStandaloneSessionWithLastUsedAgent).mockResolvedValue({
      status: "launched",
      sessionId: 301,
    });

    render(
      <I18nProvider initialLocale="zh">
        <ChangesActivity
          projectId={1}
          roots={[projectRoot]}
          onOpenAgentSession={onOpenAgentSession}
        />
      </I18nProvider>,
    );

    const refreshChangesBefore = refreshChangesMock.mock.calls.length;
    const refreshCommitBefore = refreshCommitHistoryMock.mock.calls.length;

    await user.click(
      screen.getByRole("button", { name: "trigger-more-conflict" }),
    );

    await waitFor(() => {
      expect(refreshChangesMock.mock.calls.length).toBeGreaterThan(
        refreshChangesBefore,
      );
      expect(refreshCommitHistoryMock.mock.calls.length).toBeGreaterThan(
        refreshCommitBefore,
      );
    });

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("代码存在冲突");
    await user.click(within(dialog).getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(launchStandaloneSessionWithLastUsedAgent).toHaveBeenCalledWith({
        projectId: 1,
        initialPrompt: expect.stringContaining("main"),
      });
    });
    expect(onOpenAgentSession).toHaveBeenCalledWith(301, 1);
  });

  it("passes selectedRoot branch to sync changes view and resolves conflict end-to-end (including omitted onOpenAgentSession and empty roots)", async () => {
    const user = userEvent.setup();
    branchSyncState.value = { upstream: "origin/main", ahead: 1, behind: 1 };
    vi.mocked(pullProjectWorktree).mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "pull conflict",
      reason: "pullAbortedDueToConflict",
    });
    vi.mocked(launchStandaloneSessionWithLastUsedAgent).mockResolvedValue({
      status: "launched",
      sessionId: 402,
    });

    const first = render(
      <I18nProvider initialLocale="zh">
        <ChangesActivity projectId={1} roots={[projectRoot]} />
      </I18nProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "trigger-sync-changes" }),
    );
    const syncConfirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(syncConfirmDialog).getByRole("button", { name: "确定" }),
    );

    const conflictDialog = await screen.findByRole("dialog");
    expect(conflictDialog).toHaveTextContent("代码存在冲突");
    expect(conflictDialog).toHaveTextContent("解决冲突并推送");
    await user.click(
      within(conflictDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(launchStandaloneSessionWithLastUsedAgent).toHaveBeenCalledWith({
        projectId: 1,
        initialPrompt: expect.stringContaining("origin/main"),
      });
    });
    expect(
      vi.mocked(launchStandaloneSessionWithLastUsedAgent).mock.calls[0][0]
        .initialPrompt,
    ).toContain("main");
    first.unmount();

    // 覆盖 roots 为空时 selectedRoot 为 null 的边界
    render(
      <I18nProvider initialLocale="zh">
        <ChangesActivity projectId={1} roots={[]} />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "更多" })).toHaveTextContent(
      "more-for-none-wt",
    );
  });
});

describe("ChangesActivity splitter drag", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetChangesWorkspaceCacheForTests();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("拖拽期间零重渲染且不触发 changesWorkspaceCache.set，松手与 window.blur 各提交一次", () => {
    let nextId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafQueue.delete(id);
    });
    const flushRaf = () => {
      for (const [id, cb] of [...rafQueue.entries()]) {
        rafQueue.delete(id);
        cb(performance.now());
      }
    };

    const cacheSetSpy = vi.spyOn(changesWorkspaceCache, "set");
    const onRender = vi.fn();

    const { container } = render(
      <I18nProvider initialLocale="en">
        <Profiler id="changes-activity" onRender={onRender}>
          <ChangesActivity projectId={1} roots={[projectRoot]} />
        </Profiler>
      </I18nProvider>,
    );

    const workspaceEl = container.querySelector(
      "section.code-workspace",
    ) as HTMLElement;
    const splitter = screen.getByRole("separator");

    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "320px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "320");
    expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    cacheSetSpy.mockClear();

    const initialRenderCount = onRender.mock.calls.length;

    // 第一段拖拽：多次 mousemove 更新 CSS 变量，零重渲染且不写缓存；mouseup 提交一次
    fireEvent.mouseDown(splitter, { button: 0, clientX: 320 });
    fireEvent.mouseMove(window, { clientX: 380 });
    act(() => {
      flushRaf();
    });
    fireEvent.mouseMove(window, { clientX: 430 });
    act(() => {
      flushRaf();
    });

    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "430px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "320");
    expect(onRender.mock.calls.length).toBe(initialRenderCount);
    expect(cacheSetSpy).not.toHaveBeenCalled();

    fireEvent.mouseUp(window);
    expect(splitter).toHaveAttribute("aria-valuenow", "430");
    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "430px",
    );
    expect(onRender.mock.calls.length).toBe(initialRenderCount + 1);
    expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    expect(cacheSetSpy).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ sidebarWidth: 430 }),
    );

    // 第二段拖拽：多次 mousemove 后由 window.blur 提交一次
    cacheSetSpy.mockClear();
    const rendersBeforeBlurDrag = onRender.mock.calls.length;

    fireEvent.mouseDown(splitter, { button: 0, clientX: 430 });
    fireEvent.mouseMove(window, { clientX: 450 });
    act(() => {
      flushRaf();
    });
    fireEvent.mouseMove(window, { clientX: 470 });
    act(() => {
      flushRaf();
    });

    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "470px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "430");
    expect(onRender.mock.calls.length).toBe(rendersBeforeBlurDrag);
    expect(cacheSetSpy).not.toHaveBeenCalled();

    fireEvent(window, new Event("blur"));
    expect(splitter).toHaveAttribute("aria-valuenow", "470");
    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "470px",
    );
    expect(onRender.mock.calls.length).toBe(rendersBeforeBlurDrag + 1);
    expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    expect(cacheSetSpy).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ sidebarWidth: 470 }),
    );
  });
});
