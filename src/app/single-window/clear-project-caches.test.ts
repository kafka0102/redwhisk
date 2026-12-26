import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  deleteAgentSession,
  listAgentModels,
  listAgentSessions,
} from "../../features/agents/agent-session-commands";
import { listAgentSlashCommands } from "../../features/agents/agent-slash-commands";
import {
  clearAgentModelsCacheForTest,
  fetchAgentModelsCached,
} from "../../features/agents/composer/agent-models-cache";
import {
  clearAgentSlashCommandsCacheForTest,
  fetchAgentSlashCommandsCached,
} from "../../features/agents/composer/agent-slash-commands-cache";
import {
  clearWorkspaceFileExistenceCacheForTest,
  useWorkspaceFileExistence,
} from "../../features/agents/message-stream/use-workspace-file-existence";
import { sessionFileReadingPositionKey } from "../../features/agents/session-workspace/session-file-reading-position";
import {
  clearSessionWorkspaceCache,
  clearSessionWorkspaceCacheForTest,
  defaultWorkspaceCache,
  peekSessionWorkspaceCache,
  writeSessionWorkspaceCache,
} from "../../features/agents/session-workspace/session-workspace-cache-store";
import {
  clearSessionChangeRefreshStateForProject,
  clearSessionChangeRefreshStateForSession,
  resetSessionChangeRefreshStateForTests,
  useSessionActiveChangeRefresh,
} from "../../features/agents/session-workspace/session-workspace-change-tab";
import { readProjectWorktreeDiff } from "../../features/agents/session-workspace/session-workspace-commands";
import { useLinkedIssueBacklogReturn } from "../../features/agents/use-linked-issue-backlog-return";
import { useLinkedIssueSessionDelete } from "../../features/agents/use-linked-issue-session-delete";
import { useStandaloneSessionDelete } from "../../features/agents/use-standalone-session-delete";
import { ChangesBranchMoreMenu } from "../../features/changes/changes-branch-more-menu";
import {
  beginCachedWorkspaceDiffOperation,
  changesWorkspaceCache,
  getCachedWorkspaceChanges,
  getCachedWorkspaceCommitHistory,
  getCachedWorkspaceDiffSnapshot,
  getCachedWorkspaceExpandedCommits,
  resetChangesWorkspaceCacheForTests,
  setCachedWorkspaceChanges,
  setCachedWorkspaceCommitHistory,
  setCachedWorkspaceExpandedCommits,
  writeChangesWorkspaceState,
} from "../../features/changes/changes-workspace-cache";
import {
  buildCodeFileTreeCacheKey,
  codeFileTreeCache,
  resetCodeWorkspaceFileTreeCacheForTests,
  writeCodeFileTreeListingCache,
} from "../../features/code/code-file-tree-cache";
import { DEFAULT_CODE_CONTENT_SEARCH_STATE } from "../../features/code/code-search-state";
import {
  codeEditorReadingPositionKey,
  codeWorkspaceCache,
  resetCodeWorkspaceCacheForTests,
  writeCodeWorkspaceState,
} from "../../features/code/code-workspace-cache";
import type {
  CompleteIssueFlowResult,
  IssueRecord,
} from "../../features/issues/issue-commands";
import {
  runCompletionFlow,
  type CompletionFlowDecisionPorts,
} from "../../features/issues/issue-completion/completion-flow-client";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
} from "../../features/issues/issues-activity-cache";
import { EMPTY_FORM } from "../../features/issues/issue-activity-types";
import { inspectProjectForge } from "../../features/project/project-forge-commands";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import {
  deleteIssueWorktree,
  getIssueWorktreeStatus,
  returnIssueToBacklog,
} from "../../shared/issues/issue-backlog-commands";
import { deleteIssue } from "../../shared/issues/issue-delete-command";
import {
  readEditorReadingPosition,
  resetEditorReadingPositionsForTests,
  writeEditorReadingPosition,
} from "../../shared/workspace/editor-reading-position";
import {
  ACTIVE_FILE_REFRESH_INTERVAL_MS,
  clearActiveFileRefreshState,
  resetActiveFileRefreshStateForTests,
  useActiveFileRefresh,
} from "../../shared/workspace/use-active-file-refresh";
import {
  deleteCodeWorkspaceWorktree,
  readProjectWorktreeFile,
  statProjectWorktreeFile,
  statProjectWorktreeFiles,
  type WorkspaceDiffContent,
  type WorkspaceFileContent,
} from "../../shared/workspace/workspace-commands";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { clearProjectCaches } from "./clear-project-caches";
import { useSingleWindowWorkbench } from "./use-single-window-workbench";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../shared/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  initializeLocalData: vi.fn().mockResolvedValue(undefined),
  listProjects: vi.fn().mockResolvedValue({ projects: [] }),
  validateProjectRepoPath: vi.fn(),
}));
vi.mock("../../features/project/project-forge-commands", () => ({
  inspectProjectForge: vi.fn().mockResolvedValue({
    host: "none",
    remoteLabel: null,
    cliInstalled: false,
    cliAuthenticated: false,
    repoDefaultBranch: "main",
    completionAction: "merge_to_base",
    prTarget: "issue_base",
    prDraft: false,
    confirmCompletionAction: false,
  }),
}));
vi.mock(
  "../../features/agents/agent-session-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../features/agents/agent-session-commands")
      >();
    return {
      ...actual,
      deleteAgentSession: vi.fn(),
      listAgentModels: vi.fn(),
      listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    };
  },
);
vi.mock("../../features/agents/agent-slash-commands", () => ({
  listAgentSlashCommands: vi.fn(),
}));
vi.mock("../../shared/issues/issue-delete-command", () => ({
  deleteIssue: vi.fn(),
}));
vi.mock(
  "../../shared/issues/issue-backlog-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/issues/issue-backlog-commands")
      >();
    return {
      ...actual,
      getIssueWorktreeStatus: vi.fn(),
      returnIssueToBacklog: vi.fn(),
      deleteIssueWorktree: vi.fn(),
    };
  },
);
vi.mock("../../shared/workspace/workspace-commands", () => ({
  deleteCodeWorkspaceWorktree: vi.fn(),
  pullProjectWorktree: vi.fn(),
  pushProjectWorktree: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
  statProjectWorktreeFile: vi.fn(),
  statProjectWorktreeFiles: vi.fn(),
}));
vi.mock(
  "../../features/agents/session-workspace/session-workspace-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../features/agents/session-workspace/session-workspace-commands")
      >();
    return {
      ...actual,
      readProjectWorktreeDiff: vi.fn(),
    };
  },
);

const statMock = vi.mocked(statProjectWorktreeFile);
const batchStatMock = vi.mocked(statProjectWorktreeFiles);
const readFileMock = vi.mocked(readProjectWorktreeFile);
const readSessionDiffMock = vi.mocked(readProjectWorktreeDiff);
const deleteCodeWorktreeMock = vi.mocked(deleteCodeWorkspaceWorktree);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const listAgentModelsMock = vi.mocked(listAgentModels);
const listAgentSlashCommandsMock = vi.mocked(listAgentSlashCommands);
const deleteAgentSessionMock = vi.mocked(deleteAgentSession);
const deleteIssueMock = vi.mocked(deleteIssue);
const getWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const returnIssueToBacklogMock = vi.mocked(returnIssueToBacklog);
const deleteIssueWorktreeMock = vi.mocked(deleteIssueWorktree);
const inspectForgeMock = vi.mocked(inspectProjectForge);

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

function seedWorktreeCaches(projectId: number, workspacePath: string) {
  setCachedWorkspaceChanges(projectId, workspacePath, {
    files: [],
    branchSync: null,
    signature: `sig-${projectId}-${workspacePath}`,
  });
  setCachedWorkspaceCommitHistory(projectId, workspacePath, {
    commits: [],
    isWorktree: true,
    baseBranch: "main",
    hasMore: false,
    signature: `hsig-${projectId}-${workspacePath}`,
  });
  beginCachedWorkspaceDiffOperation(projectId, workspacePath, {
    diffTab: null,
    multiDiff: null,
  });
  setCachedWorkspaceExpandedCommits(projectId, workspacePath, new Set(["c1"]));
  writeCodeFileTreeListingCache(
    projectId,
    workspacePath,
    { "": { nodes: [], signature: `tree-${projectId}` } },
    [],
  );
}

function baseIssue(overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id: 10,
    number: 10,
    projectId: 1,
    title: "Issue",
    description: "",
    status: "review",
    linkedSessionId: 100,
    linkedSessionStatus: "running",
    linkedSessionAttention: "none",
    createdAt: 1,
    updatedAt: 2,
    statusChangedAt: 2,
    parentIssueId: null,
    stage: 0,
    attachments: [],
    labels: [],
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    ...overrides,
  };
}

function flowResult(
  action: CompleteIssueFlowResult["action"],
  overrides: Partial<CompleteIssueFlowResult> = {},
): CompleteIssueFlowResult {
  return {
    action,
    issue: baseIssue(
      action === "completed" ? { status: "completed" } : undefined,
    ),
    flow: null,
    message: `action:${action}`,
    mergeBlockReason: null,
    targetBranch: "main",
    workspaceBranch: "issue-10",
    workspacePath: "/wt/done",
    actualPath: "/wt/actual",
    drifted: false,
    sessionId: 100,
    ...overrides,
  };
}

describe("clearProjectCaches, invalidateWorktreeWorkspaceCaches & cleanup integration", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();
    clearAgentModelsCacheForTest();
    clearAgentSlashCommandsCacheForTest();
    resetActiveFileRefreshStateForTests();
    resetSessionChangeRefreshStateForTests();
    resetChangesWorkspaceCacheForTests();
    resetCodeWorkspaceCacheForTests();
    resetCodeWorkspaceFileTreeCacheForTests();
    resetEditorReadingPositionsForTests();
    resetIssuePageStateCacheForTests();
    statMock.mockReset();
    readFileMock.mockReset();
    readSessionDiffMock.mockReset();
    deleteCodeWorktreeMock.mockReset();
    listAgentSessionsMock.mockReset();
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    listAgentModelsMock.mockReset();
    listAgentSlashCommandsMock.mockReset();
    deleteAgentSessionMock.mockReset();
    deleteIssueMock.mockReset();
    getWorktreeStatusMock.mockReset();
    returnIssueToBacklogMock.mockReset();
    deleteIssueWorktreeMock.mockReset();
    inspectForgeMock.mockReset();
    inspectForgeMock.mockResolvedValue({
      host: "none",
      remoteLabel: null,
      cliInstalled: false,
      cliAuthenticated: false,
      repoDefaultBranch: "main",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: false,
      confirmCompletionAction: false,
    });
  });

  it("clearProjectCaches 与 useSingleWindowWorkbench.handleProjectRemoved 清空项目全部跨模块缓存，保留其他项目", async () => {
    writeSessionWorkspaceCache(11, defaultWorkspaceCache(1), 1);
    writeSessionWorkspaceCache(22, defaultWorkspaceCache(2), 2);
    writeChangesWorkspaceState(1, {
      selectedRootPath: "/wt/p1",
      sidebarWidth: 320,
      uncommittedChangesExpanded: true,
      committedChangesExpanded: true,
    });
    writeChangesWorkspaceState(2, {
      selectedRootPath: "/wt/p2",
      sidebarWidth: 320,
      uncommittedChangesExpanded: true,
      committedChangesExpanded: true,
    });
    seedWorktreeCaches(1, "/wt/p1");
    seedWorktreeCaches(2, "/wt/p2");
    writeCodeWorkspaceState(1, {
      activePath: "a.ts",
      contentSearch: DEFAULT_CODE_CONTENT_SEARCH_STATE,
      openFolders: {},
      selectedRootPath: "/wt/p1",
      sidebarMode: "fileTree",
      sidebarWidth: 280,
      tabs: [],
    });
    writeCodeWorkspaceState(2, {
      activePath: "b.ts",
      contentSearch: DEFAULT_CODE_CONTENT_SEARCH_STATE,
      openFolders: {},
      selectedRootPath: "/wt/p2",
      sidebarMode: "fileTree",
      sidebarWidth: 280,
      tabs: [],
    });
    writeEditorReadingPosition(codeEditorReadingPositionKey(1, "a.ts"), {
      cursorState: [],
      viewState: {
        firstPosition: { lineNumber: 1, column: 1 },
        firstPositionDeltaTop: 0,
        scrollLeft: 0,
      },
      contributionsState: {},
    });
    writeEditorReadingPosition(sessionFileReadingPositionKey(1, 11, "a.ts"), {
      cursorState: [],
      viewState: {
        firstPosition: { lineNumber: 1, column: 1 },
        firstPositionDeltaTop: 0,
        scrollLeft: 0,
      },
      contributionsState: {},
    });
    issuePageStateCache.set(1, {
      dialogMode: "create",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: null,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    issuePageStateCache.set(2, {
      dialogMode: "create",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: null,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });

    batchStatMock.mockResolvedValue({
      entries: [{ filePath: "a.ts", exists: true }],
    });
    const existHook = renderHook(() =>
      useWorkspaceFileExistence(
        {
          projectId: 1,
          sessionId: 11,
          workspacePath: "/wt/p1",
          homePath: "/tmp",
          openFilePath: () => {},
        },
        ["a.ts"],
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    existHook.unmount();

    // 通过 useSingleWindowWorkbench 触发 handleProjectRemoved(1)
    const wb = renderHook(() => useSingleWindowWorkbench(), { wrapper });
    act(() => {
      wb.result.current.touchProjectMru(1);
      wb.result.current.markTerminalProjectOpened(1);
      wb.result.current.handleProjectRemoved(1);
    });
    expect(wb.result.current.mruProjectIds).toEqual([]);
    expect(wb.result.current.openedTerminalProjectIds).toEqual([]);
    wb.unmount();

    // 也验证直接调用 clearProjectCaches(1) 的幂等完整性
    clearProjectCaches(1);

    expect(peekSessionWorkspaceCache(11)).toBeUndefined();
    expect(peekSessionWorkspaceCache(22)).toBeDefined();
    expect(changesWorkspaceCache.has(1)).toBe(false);
    expect(changesWorkspaceCache.has(2)).toBe(true);
    expect(getCachedWorkspaceChanges(1, "/wt/p1")).toBeNull();
    expect(getCachedWorkspaceChanges(2, "/wt/p2")).not.toBeNull();
    expect(codeWorkspaceCache.has(1)).toBe(false);
    expect(codeWorkspaceCache.has(2)).toBe(true);
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(1, "/wt/p1"))).toBe(
      false,
    );
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(2, "/wt/p2"))).toBe(
      true,
    );
    expect(
      readEditorReadingPosition(codeEditorReadingPositionKey(1, "a.ts")),
    ).toBeNull();
    expect(
      readEditorReadingPosition(sessionFileReadingPositionKey(1, 11, "a.ts")),
    ).toBeNull();
    expect(issuePageStateCache.has(1)).toBe(false);
    expect(issuePageStateCache.has(2)).toBe(true);
  });

  it("clearActiveFileRefreshState 按项目/worktree 精准清理并阻止在途 stat / read 成功或失败回写", async () => {
    const statDeferred = createDeferred<{
      filePath: string;
      sizeBytes: number;
      modifiedAt: number | null;
    }>();
    const readDeferred = createDeferred<WorkspaceFileContent>();
    const readErrDeferred = createDeferred<WorkspaceFileContent>();
    readErrDeferred.promise.catch(() => {});

    // 1. 在途 stat 期间被 clearActiveFileRefreshState(1, "/wt/1") 清理；同项目另一个 worktree /wt/1-keep 保留
    const statKeepDeferred = createDeferred<{
      filePath: string;
      sizeBytes: number;
      modifiedAt: number | null;
    }>();
    let statWt1Called = false;
    statMock.mockImplementation((input) => {
      if (input.workspacePath === "/wt/1") {
        if (!statWt1Called) {
          statWt1Called = true;
          return statDeferred.promise;
        }
        return new Promise(() => undefined);
      }
      return statKeepDeferred.promise;
    });
    const onContent1 = vi.fn();
    const onError1 = vi.fn();
    const onContentKeep = vi.fn();
    const h1 = renderHook(
      () =>
        useActiveFileRefresh({
          projectId: 1,
          workspacePath: "/wt/1",
          filePath: "a.ts",
          enabled: true,
          onContent: onContent1,
          onError: onError1,
        }),
      { wrapper },
    );
    const h1Keep = renderHook(
      () =>
        useActiveFileRefresh({
          projectId: 1,
          workspacePath: "/wt/1-keep",
          filePath: "keep.ts",
          enabled: true,
          knownSignature: "1:1",
          onContent: onContentKeep,
          onError: vi.fn(),
        }),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });
    clearActiveFileRefreshState(1, "/wt/1");
    readFileMock.mockResolvedValueOnce({
      filePath: "keep.ts",
      language: "typescript",
      content: "kept",
      modifiedAt: 5,
      sizeBytes: 100,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    });
    await act(async () => {
      statDeferred.resolve({
        filePath: "a.ts",
        sizeBytes: 100,
        modifiedAt: 5,
      });
      statKeepDeferred.resolve({
        filePath: "keep.ts",
        sizeBytes: 100,
        modifiedAt: 5,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onContent1).not.toHaveBeenCalled();
    expect(onError1).not.toHaveBeenCalled();
    expect(onContentKeep).toHaveBeenCalledTimes(1);
    h1.unmount();
    h1Keep.unmount();
    statMock.mockReset();
    readFileMock.mockReset();

    // 2. 在途 read 成功期间被 clearActiveFileRefreshState(1)（按项目全清，保留项目 2）清理
    statMock
      .mockResolvedValueOnce({
        filePath: "b.ts",
        sizeBytes: 20,
        modifiedAt: 2,
      })
      .mockResolvedValueOnce({
        filePath: "c.ts",
        sizeBytes: 30,
        modifiedAt: 3,
      })
      .mockImplementation(() => new Promise(() => undefined));
    readFileMock.mockReturnValueOnce(readDeferred.promise);
    const onContent2 = vi.fn();
    const onError2 = vi.fn();
    const h2 = renderHook(
      () =>
        useActiveFileRefresh({
          projectId: 1,
          workspacePath: "/wt/other",
          filePath: "b.ts",
          enabled: true,
          knownSignature: "10:1",
          onContent: onContent2,
          onError: onError2,
        }),
      { wrapper },
    );
    const hOtherProject = renderHook(
      () =>
        useActiveFileRefresh({
          projectId: 2,
          workspacePath: "/wt/p2",
          filePath: "c.ts",
          enabled: true,
          onContent: vi.fn(),
          onError: vi.fn(),
        }),
      { wrapper },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(readFileMock).toHaveBeenCalledTimes(1);

    clearActiveFileRefreshState(1);
    await act(async () => {
      readDeferred.resolve({
        filePath: "b.ts",
        language: "typescript",
        content: "stale",
        modifiedAt: 2,
        sizeBytes: 20,
        isBinary: false,
        isTooLarge: false,
        previewKind: null,
        previewBytesBase64: "",
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onContent2).not.toHaveBeenCalled();
    expect(onError2).not.toHaveBeenCalled();
    h2.unmount();
    hOtherProject.unmount();

    // 3. 在途 read 失败期间被 clearActiveFileRefreshState 清理，不触发 onError
    statMock
      .mockResolvedValueOnce({
        filePath: "d.ts",
        sizeBytes: 20,
        modifiedAt: 2,
      })
      .mockImplementation(() => new Promise(() => undefined));
    readFileMock.mockReturnValueOnce(readErrDeferred.promise);
    const onError3 = vi.fn();
    const h3 = renderHook(
      () =>
        useActiveFileRefresh({
          projectId: 3,
          workspacePath: "/wt/3",
          filePath: "d.ts",
          enabled: true,
          knownSignature: "10:1",
          onContent: vi.fn(),
          onError: onError3,
        }),
      { wrapper },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    clearActiveFileRefreshState(3, "/wt/3");
    await act(async () => {
      readErrDeferred.reject(new Error("removed"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onError3).not.toHaveBeenCalled();
    h3.unmount();
  });

  it("clearActiveFileRefreshState 清理生效且在途 stat 结算后不再续排下轮检测", async () => {
    const statInFlightDeferred = createDeferred<{
      filePath: string;
      sizeBytes: number;
      modifiedAt: number | null;
    }>();
    statMock
      .mockResolvedValueOnce({
        filePath: "e.ts",
        sizeBytes: 10,
        modifiedAt: 1,
      })
      .mockReturnValueOnce(statInFlightDeferred.promise)
      .mockImplementation(() => new Promise(() => undefined));

    const onContent = vi.fn();
    const onError = vi.fn();

    vi.useFakeTimers();
    let unmountHook: (() => void) | undefined;
    try {
      const h = renderHook(
        () =>
          useActiveFileRefresh({
            projectId: 1,
            workspacePath: "/wt/stop",
            filePath: "e.ts",
            enabled: true,
            onContent,
            onError,
          }),
        { wrapper },
      );
      unmountHook = h.unmount;

      // 首轮 stat 建立基线
      await act(async () => {
        for (let i = 0; i < 6; i += 1) {
          await Promise.resolve();
        }
      });
      expect(statMock).toHaveBeenCalledTimes(1);

      // 推进一个周期进入第 2 轮 stat（保持在途）
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ACTIVE_FILE_REFRESH_INTERVAL_MS);
      });
      expect(statMock).toHaveBeenCalledTimes(2);

      // 清理生效并结算在途 stat
      clearActiveFileRefreshState(1, "/wt/stop");
      await act(async () => {
        statInFlightDeferred.resolve({
          filePath: "e.ts",
          sizeBytes: 20,
          modifiedAt: 2,
        });
        for (let i = 0; i < 6; i += 1) {
          await Promise.resolve();
        }
      });
      expect(statMock).toHaveBeenCalledTimes(2);
      expect(onContent).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();

      // 继续推进至少一个完整检测周期，已清理的旧 effect 不再发起新的 stat
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ACTIVE_FILE_REFRESH_INTERVAL_MS);
      });
      expect(statMock).toHaveBeenCalledTimes(2);
    } finally {
      unmountHook?.();
      vi.useRealTimers();
    }
  });

  it("clearSessionChangeRefreshStateForProject / ForSession 在途 stat 与 diff 期间阻止回写", async () => {
    const statDeferred = createDeferred<{
      filePath: string;
      sizeBytes: number;
      modifiedAt: number | null;
    }>();
    const diffDeferred = createDeferred<WorkspaceDiffContent>();
    const diffErrDeferred = createDeferred<WorkspaceDiffContent>();
    diffErrDeferred.promise.catch(() => {});

    // 1. 首轮 stat 在途时调用 clearSessionChangeRefreshStateForSession
    statMock.mockReturnValueOnce(statDeferred.promise);
    const updater1 = vi.fn();
    const h1 = renderHook(
      () =>
        useSessionActiveChangeRefresh({
          projectId: 1,
          sessionId: 71,
          changeTab: {
            mode: "file",
            fileName: "a.ts",
            filePath: "src/a.ts",
            change: {
              filePath: "src/a.ts",
              oldPath: null,
              fileName: "a.ts",
              kind: "modified",
              status: "M",
              additions: 1,
              deletions: 0,
              isBinary: false,
              contentHash: "h",
              metadataSignature: "s",
            },
            commitHash: null,
            diff: null,
            errorMessage: null,
            isLoading: false,
          },
          enabled: true,
          changesPresence: "present",
          updateSessionCache: updater1,
          resolveErrorMessage: () => "err",
        }),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });
    clearSessionChangeRefreshStateForSession(71);
    await act(async () => {
      statDeferred.resolve({
        filePath: "src/a.ts",
        sizeBytes: 10,
        modifiedAt: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(updater1).not.toHaveBeenCalled();
    h1.unmount();

    // 2. diff 成功在途期间调用 clearSessionChangeRefreshStateForProject（保留其他项目）
    statMock.mockReset();
    readSessionDiffMock.mockReset();
    statMock
      .mockResolvedValueOnce({
        filePath: "src/c.ts",
        sizeBytes: 1,
        modifiedAt: 1,
      })
      .mockResolvedValueOnce({
        filePath: "src/c.ts",
        sizeBytes: 2,
        modifiedAt: 2,
      });
    readSessionDiffMock
      .mockReturnValueOnce(diffDeferred.promise)
      .mockReturnValueOnce(diffErrDeferred.promise);

    vi.useFakeTimers();
    const updater3 = vi.fn();
    const h3 = renderHook(
      () =>
        useSessionActiveChangeRefresh({
          projectId: 6,
          sessionId: 73,
          changeTab: {
            mode: "file",
            fileName: "c.ts",
            filePath: "src/c.ts",
            change: {
              filePath: "src/c.ts",
              oldPath: null,
              fileName: "c.ts",
              kind: "modified",
              status: "M",
              additions: 1,
              deletions: 0,
              isBinary: false,
              contentHash: "h",
              metadataSignature: "s",
            },
            commitHash: null,
            diff: null,
            errorMessage: null,
            isLoading: false,
          },
          enabled: true,
          changesPresence: "present",
          updateSessionCache: updater3,
          resolveErrorMessage: () => "err",
        }),
      { wrapper },
    );
    // 第 1 次 check 建立基线
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // 推进 3000ms 进入第 2 次 check，签名变化 -> 进入 readProjectWorktreeDiff 在途
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(readSessionDiffMock).toHaveBeenCalledTimes(1);

    clearSessionChangeRefreshStateForProject(6);
    await act(async () => {
      diffDeferred.resolve({
        filePath: "src/c.ts",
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
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(updater3).not.toHaveBeenCalled();
    h3.unmount();

    // 3. diff 失败前被 clearSessionChangeRefreshStateForSession 清理
    statMock
      .mockResolvedValueOnce({
        filePath: "src/d.ts",
        sizeBytes: 1,
        modifiedAt: 1,
      })
      .mockResolvedValueOnce({
        filePath: "src/d.ts",
        sizeBytes: 2,
        modifiedAt: 2,
      });
    const updater4 = vi.fn();
    const h4 = renderHook(
      () =>
        useSessionActiveChangeRefresh({
          projectId: 7,
          sessionId: 74,
          changeTab: {
            mode: "file",
            fileName: "d.ts",
            filePath: "src/d.ts",
            change: {
              filePath: "src/d.ts",
              oldPath: null,
              fileName: "d.ts",
              kind: "modified",
              status: "M",
              additions: 1,
              deletions: 0,
              isBinary: false,
              contentHash: "h",
              metadataSignature: "s",
            },
            commitHash: null,
            diff: null,
            errorMessage: null,
            isLoading: false,
          },
          enabled: true,
          changesPresence: "present",
          updateSessionCache: updater4,
          resolveErrorMessage: () => "err",
        }),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    clearSessionChangeRefreshStateForSession(74);
    await act(async () => {
      diffErrDeferred.reject(new Error("fail"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(updater4).not.toHaveBeenCalled();
    h4.unmount();

    // 4. 第二轮签名变化需要重读 diff，但 stat 在途期间被清理 -> 提前退出且不发 readProjectWorktreeDiff
    readSessionDiffMock.mockReset();
    const statChangedDeferred = createDeferred<{
      filePath: string;
      sizeBytes: number;
      modifiedAt: number | null;
    }>();
    statMock
      .mockResolvedValueOnce({
        filePath: "src/e.ts",
        sizeBytes: 1,
        modifiedAt: 1,
      })
      .mockReturnValueOnce(statChangedDeferred.promise);
    const updater5 = vi.fn();
    const h5 = renderHook(
      () =>
        useSessionActiveChangeRefresh({
          projectId: 8,
          sessionId: 75,
          changeTab: {
            mode: "file",
            fileName: "e.ts",
            filePath: "src/e.ts",
            change: {
              filePath: "src/e.ts",
              oldPath: null,
              fileName: "e.ts",
              kind: "modified",
              status: "M",
              additions: 1,
              deletions: 0,
              isBinary: false,
              contentHash: "h",
              metadataSignature: "s",
            },
            commitHash: null,
            diff: null,
            errorMessage: null,
            isLoading: false,
          },
          enabled: true,
          changesPresence: "present",
          updateSessionCache: updater5,
          resolveErrorMessage: () => "err",
        }),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    clearSessionChangeRefreshStateForSession(75);
    await act(async () => {
      statChangedDeferred.resolve({
        filePath: "src/e.ts",
        sizeBytes: 99,
        modifiedAt: 99,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readSessionDiffMock).not.toHaveBeenCalled();
    expect(updater5).not.toHaveBeenCalled();
    h5.unmount();
    vi.useRealTimers();
  });

  it("ChangesBranchMoreMenu 删除 worktree 成功后清理对应 worktree 缓存，保留同项目其他 worktree", async () => {
    const user = userEvent.setup();
    seedWorktreeCaches(7, "/wt/del");
    seedWorktreeCaches(7, "/wt/keep");
    deleteCodeWorktreeMock.mockResolvedValueOnce(undefined);

    render(
      createElement(I18nProvider, {
        fixedLocale: "zh",
        children: createElement(ChangesBranchMoreMenu, {
          projectId: 7,
          selectedRoot: {
            branch: "issue-del",
            path: "/wt/del",
            isProjectRoot: false,
          },
        }),
      }),
    );

    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(await screen.findByText("删除"));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() => {
      expect(screen.queryByText("正在删除…")).not.toBeInTheDocument();
    });
    expect(deleteCodeWorktreeMock).toHaveBeenCalledWith({
      projectId: 7,
      workspacePath: "/wt/del",
    });

    expect(getCachedWorkspaceChanges(7, "/wt/del")).toBeNull();
    expect(getCachedWorkspaceCommitHistory(7, "/wt/del")).toBeNull();
    expect(getCachedWorkspaceDiffSnapshot(7, "/wt/del")).toBeNull();
    expect(getCachedWorkspaceExpandedCommits(7, "/wt/del").size).toBe(0);
    expect(codeFileTreeCache.has(buildCodeFileTreeCacheKey(7, "/wt/del"))).toBe(
      false,
    );

    // 同项目另一个 worktree 不受影响
    expect(getCachedWorkspaceChanges(7, "/wt/keep")).not.toBeNull();
    expect(
      codeFileTreeCache.has(buildCodeFileTreeCacheKey(7, "/wt/keep")),
    ).toBe(true);

    // 删除失败时不清理保留 worktree 缓存
    deleteCodeWorktreeMock.mockRejectedValueOnce(new Error("delete failed"));
    seedWorktreeCaches(7, "/wt/del");
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(await screen.findByText("删除"));
    const errConfirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(errConfirmDialog).getByRole("button", { name: "删除" }),
    );
    const alertText = await screen.findByText(/delete failed/);
    expect(alertText).toBeInTheDocument();
    expect(getCachedWorkspaceChanges(7, "/wt/del")).not.toBeNull();
  });

  it("useStandaloneSessionDelete / useLinkedIssueSessionDelete / useLinkedIssueBacklogReturn 仅在真实删除 worktree 时清理", async () => {
    // 1. Standalone delete: deleteWorktree=true & workspacePath 非空 -> 清理；false 或 null -> 不清理
    const standaloneWithWt = makeAgentSession({
      sessionId: 101,
      projectId: 3,
      issueId: null,
      workspacePath: "/wt/s1",
    });
    const standaloneNoWt = makeAgentSession({
      sessionId: 102,
      projectId: 3,
      issueId: null,
      workspacePath: null,
    });
    deleteAgentSessionMock.mockResolvedValue({ sessionId: 101 });

    const standaloneHook = renderHook(
      () => {
        const { messages } = useI18n();
        return useStandaloneSessionDelete({
          selectedSession: standaloneWithWt,
          currentSessionId: 101,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn().mockResolvedValue([]),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages,
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
          removeCachedSession: vi.fn(),
        });
      },
      { wrapper },
    );

    // deleteWorktree = false -> 不清理 /wt/s1
    seedWorktreeCaches(3, "/wt/s1");
    await act(async () => {
      await standaloneHook.result.current.executeDeleteSession(
        standaloneWithWt,
        false,
      );
    });
    expect(getCachedWorkspaceChanges(3, "/wt/s1")).not.toBeNull();

    // deleteWorktree = true & workspacePath = null -> 不崩溃不误清
    await act(async () => {
      await standaloneHook.result.current.executeDeleteSession(
        standaloneNoWt,
        true,
      );
    });
    expect(getCachedWorkspaceChanges(3, "/wt/s1")).not.toBeNull();

    // deleteWorktree = true & workspacePath = "/wt/s1" -> 清理 /wt/s1
    await act(async () => {
      await standaloneHook.result.current.executeDeleteSession(
        standaloneWithWt,
        true,
      );
    });
    expect(getCachedWorkspaceChanges(3, "/wt/s1")).toBeNull();
    standaloneHook.unmount();

    // 2. Linked issue session delete: 返回 worktreeCleanup 时清理，无 worktreeCleanup 时保留
    const linked = makeAgentSession({
      sessionId: 201,
      projectId: 4,
      issueId: 40,
      workspacePath: "/wt/linked",
    });
    const linkedHook = renderHook(
      () => {
        const { messages } = useI18n();
        return useLinkedIssueSessionDelete({
          selectedSession: linked,
          currentSessionId: 201,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn().mockResolvedValue([]),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages,
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
          removeCachedSession: vi.fn(),
        });
      },
      { wrapper },
    );

    seedWorktreeCaches(4, "/wt/linked");
    deleteIssueMock.mockResolvedValueOnce({
      issueId: 40,
      linkedSessionId: 201,
      worktreeCleanup: null,
    });
    await act(async () => {
      await linkedHook.result.current.executeDeleteLinkedIssue(linked, false);
    });
    expect(getCachedWorkspaceChanges(4, "/wt/linked")).not.toBeNull();

    deleteIssueMock.mockResolvedValueOnce({
      issueId: 40,
      linkedSessionId: 201,
      worktreeCleanup: {
        repoPath: "/repo",
        workspacePath: "/wt/linked",
        workspaceBranch: "issue-40",
      },
    });
    await act(async () => {
      await linkedHook.result.current.executeDeleteLinkedIssue(linked, true);
    });
    expect(getCachedWorkspaceChanges(4, "/wt/linked")).toBeNull();
    linkedHook.unmount();

    // 3. Linked issue backlog return: deleted && workspacePath 时清理；deleted=false 或 workspacePath=null 不清理
    const backlogSession = makeAgentSession({
      sessionId: 301,
      projectId: 5,
      issueId: 50,
    });
    getWorktreeStatusMock.mockResolvedValue({
      exists: true,
      canDelete: true,
      workspacePath: "/wt/backlog",
      workspaceBranch: "issue-50",
    });
    returnIssueToBacklogMock.mockResolvedValue({
      id: 50,
      status: "backlog",
      updatedAt: 1,
    });
    const backlogHook = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useLinkedIssueBacklogReturn({
          projectId: 5,
          messages,
          t,
          allSessions: [backlogSession],
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn().mockResolvedValue([]),
          selectedSession: backlogSession,
          currentSessionId: 301,
          confirm: vi.fn().mockResolvedValue(true),
          showCommandErrorAlert: vi.fn(),
          setIsTransitionMenuOpen: vi.fn(),
          reviewedIssueIdsRef: { current: new Set() },
          completedIssueIdsRef: { current: new Set() },
          closedSessionIdsRef: { current: new Set() },
          clearShellTerminalsForSession: vi.fn(),
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
          removeCachedSession: vi.fn(),
        });
      },
      { wrapper },
    );

    seedWorktreeCaches(5, "/wt/backlog");
    deleteIssueWorktreeMock.mockResolvedValueOnce({
      issueId: 50,
      deleted: false,
      workspacePath: "/wt/backlog",
    });
    await act(async () => {
      await backlogHook.result.current.handleReturnToBacklog();
    });
    expect(getCachedWorkspaceChanges(5, "/wt/backlog")).not.toBeNull();

    deleteIssueWorktreeMock.mockResolvedValueOnce({
      issueId: 50,
      deleted: true,
      workspacePath: null,
    });
    await act(async () => {
      await backlogHook.result.current.handleReturnToBacklog();
    });
    expect(getCachedWorkspaceChanges(5, "/wt/backlog")).not.toBeNull();

    deleteIssueWorktreeMock.mockResolvedValueOnce({
      issueId: 50,
      deleted: true,
      workspacePath: "/wt/backlog",
    });
    await act(async () => {
      await backlogHook.result.current.handleReturnToBacklog();
    });
    expect(getCachedWorkspaceChanges(5, "/wt/backlog")).toBeNull();
    backlogHook.unmount();
  });

  it("runCompletionFlow 仅在 completed 且确实清理 worktree 时失效对应工作区缓存", async () => {
    const basePorts = (
      overrides: Partial<CompletionFlowDecisionPorts> = {},
    ): CompletionFlowDecisionPorts => ({
      requestDirtyDecision: vi.fn(async () => ({
        decision: "skip" as const,
        branchName: null,
      })),
      requestCloseoutDecision: vi.fn(async () => ({
        action: "merge_to_base" as const,
        base: "main",
        draft: false,
      })),
      confirmContinueAfterCommit: vi.fn(async () => true),
      confirmWorktreeCleanup: vi.fn(async () => true),
      messages: {
        gitOperationBlocked: "blocked",
        noCommitDetected: "no commit",
        commitTurnFinishedDirty: "dirty",
      },
      ...overrides,
    });
    const deps = (completeMock: ReturnType<typeof vi.fn>) => ({
      completeIssueFlow: completeMock as never,
      delay: async () => undefined,
      maxDetectAttempts: 1,
      detectIntervalMs: 0,
    });

    // 1. 直接 completed 且 workspacePath 非空 -> 清理 workspacePath
    seedWorktreeCaches(1, "/wt/done");
    await runCompletionFlow(
      { projectId: 1, issueId: 10 },
      basePorts(),
      deps(vi.fn().mockResolvedValueOnce(flowResult("completed"))),
    );
    expect(getCachedWorkspaceChanges(1, "/wt/done")).toBeNull();

    // 2. workspacePath 为 null，回退到 actualPath -> 清理 actualPath
    seedWorktreeCaches(1, "/wt/actual");
    await runCompletionFlow(
      { projectId: 1, issueId: 10 },
      basePorts(),
      deps(
        vi.fn().mockResolvedValueOnce(
          flowResult("completed", {
            workspacePath: null,
            actualPath: "/wt/actual",
          }),
        ),
      ),
    );
    expect(getCachedWorkspaceChanges(1, "/wt/actual")).toBeNull();

    // 3. workspacePath 与 actualPath 皆 null -> 安全不清理已有缓存
    seedWorktreeCaches(1, "/wt/safe");
    await runCompletionFlow(
      { projectId: 1, issueId: 10 },
      basePorts(),
      deps(
        vi
          .fn()
          .mockResolvedValueOnce(
            flowResult("completed", { workspacePath: null, actualPath: null }),
          ),
      ),
    );
    expect(getCachedWorkspaceChanges(1, "/wt/safe")).not.toBeNull();

    // 4. open_pull_request 模式不清理 worktree 缓存
    seedWorktreeCaches(1, "/wt/done");
    await runCompletionFlow(
      { projectId: 1, issueId: 10 },
      basePorts({
        requestCloseoutDecision: vi.fn(async () => ({
          action: "open_pull_request" as const,
          base: "main",
          draft: false,
        })),
      }),
      deps(
        vi
          .fn()
          .mockResolvedValueOnce(flowResult("prompt_closeout_action"))
          .mockResolvedValueOnce(flowResult("completed")),
      ),
    );
    expect(getCachedWorkspaceChanges(1, "/wt/done")).not.toBeNull();

    // 5. confirm_worktree_cleanup 选择 false 保留 worktree -> 不清理；true -> 清理
    await runCompletionFlow(
      { projectId: 1, issueId: 10 },
      basePorts({ confirmWorktreeCleanup: vi.fn(async () => false) }),
      deps(
        vi
          .fn()
          .mockResolvedValueOnce(flowResult("confirm_worktree_cleanup"))
          .mockResolvedValueOnce(flowResult("completed")),
      ),
    );
    expect(getCachedWorkspaceChanges(1, "/wt/done")).not.toBeNull();

    await runCompletionFlow(
      { projectId: 1, issueId: 10 },
      basePorts({ confirmWorktreeCleanup: vi.fn(async () => true) }),
      deps(
        vi
          .fn()
          .mockResolvedValueOnce(flowResult("confirm_worktree_cleanup"))
          .mockResolvedValueOnce(flowResult("completed")),
      ),
    );
    expect(getCachedWorkspaceChanges(1, "/wt/done")).toBeNull();

    // 6. result.flow.worktreeCleanupDecision === false -> 不清理
    seedWorktreeCaches(1, "/wt/done");
    await runCompletionFlow(
      { projectId: 1, issueId: 10 },
      basePorts(),
      deps(
        vi.fn().mockResolvedValueOnce(
          flowResult("completed", {
            flow: {
              id: 1,
              issueId: 10,
              sessionId: 100,
              phase: "completed",
              ignoreDirty: false,
              dirtyDecision: null,
              continueAfterCommit: null,
              worktreeCleanupDecision: false,
              baseBranch: "main",
              workspaceBranch: "issue-10",
              workspacePath: "/wt/done",
              actualPath: "/wt/done",
              failureReason: null,
              updatedAt: 2,
            },
          }),
        ),
      ),
    );
    expect(getCachedWorkspaceChanges(1, "/wt/done")).not.toBeNull();
  });

  it("clearProjectCaches 与 clearSessionWorkspaceCache 联动清理模型与 Slash 命令缓存且保留其他作用域", async () => {
    listAgentModelsMock.mockResolvedValue({
      models: [],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: false,
        supportsModelSwitching: false,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
    });
    listAgentSlashCommandsMock.mockResolvedValue({
      commands: [],
      availability: "ready",
    });

    await fetchAgentModelsCached({ projectId: 1, sessionId: 11 });
    await fetchAgentModelsCached({ projectId: 2, sessionId: 22 });
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 11 });
    await fetchAgentSlashCommandsCached({ projectId: 2, sessionId: 22 });
    expect(listAgentModelsMock).toHaveBeenCalledTimes(2);
    expect(listAgentSlashCommandsMock).toHaveBeenCalledTimes(2);

    clearProjectCaches(1);
    // project 2 仍命中缓存，project 1 已清空需重拉
    await fetchAgentModelsCached({ projectId: 2, sessionId: 22 });
    await fetchAgentSlashCommandsCached({ projectId: 2, sessionId: 22 });
    expect(listAgentModelsMock).toHaveBeenCalledTimes(2);
    expect(listAgentSlashCommandsMock).toHaveBeenCalledTimes(2);

    await fetchAgentModelsCached({ projectId: 1, sessionId: 11 });
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 11 });
    expect(listAgentModelsMock).toHaveBeenCalledTimes(3);
    expect(listAgentSlashCommandsMock).toHaveBeenCalledTimes(3);

    // clearSessionWorkspaceCache(22) 清理 session 22，保留 project 1 / session 11
    clearSessionWorkspaceCache(22);
    await fetchAgentModelsCached({ projectId: 1, sessionId: 11 });
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 11 });
    expect(listAgentModelsMock).toHaveBeenCalledTimes(3);
    expect(listAgentSlashCommandsMock).toHaveBeenCalledTimes(3);

    await fetchAgentModelsCached({ projectId: 2, sessionId: 22 });
    await fetchAgentSlashCommandsCached({ projectId: 2, sessionId: 22 });
    expect(listAgentModelsMock).toHaveBeenCalledTimes(4);
    expect(listAgentSlashCommandsMock).toHaveBeenCalledTimes(4);
  });
});
