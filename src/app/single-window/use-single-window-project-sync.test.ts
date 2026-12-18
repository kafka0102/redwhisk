import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, useRef, useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  createProject,
  listProjects,
} from "../../features/project/project-commands";
import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import {
  toSingleWindowProjectSummary,
  type SingleWindowDraftSession,
  type SingleWindowProjectScope,
} from "./single-window-types";
import { useSingleWindowProjectSync } from "./use-single-window-project-sync";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      const entry = { eventName, callback };
      tauriEventMocks.listeners.push(entry);
      return Promise.resolve(() => {
        tauriEventMocks.unlisten();
        const index = tauriEventMocks.listeners.indexOf(entry);
        if (index >= 0) {
          tauriEventMocks.listeners.splice(index, 1);
        }
      });
    },
  ),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

const createProjectMock = vi.mocked(createProject);
const listProjectsMock = vi.mocked(listProjects);

function setupSyncHook(initial: {
  sessions?: AgentSessionListItem[];
  scope?: SingleWindowProjectScope;
  workspaceProjectId?: number | null;
  selectedSessionId?: number | null;
  draftSession?: SingleWindowDraftSession | null;
}) {
  const refreshSessions = vi
    .fn<() => Promise<AgentSessionListItem[]>>()
    .mockResolvedValue([]);
  const onProjectCreated = vi.fn<(projectId: number) => void>();
  const onProjectRemovedCleanup = vi.fn<(projectId: number) => void>();

  return renderHook(
    () => {
      const allSessionsRef = useRef<AgentSessionListItem[]>(
        initial.sessions ?? [],
      );
      const [projectScope, setProjectScope] =
        useState<SingleWindowProjectScope>(initial.scope ?? "all");
      const [workspaceProjectId, setWorkspaceProjectId] = useState<
        number | null
      >(initial.workspaceProjectId ?? null);
      const [selectedSessionId, setSelectedSessionId] = useState<number | null>(
        initial.selectedSessionId ?? null,
      );
      const [draftSession, setDraftSession] =
        useState<SingleWindowDraftSession | null>(initial.draftSession ?? null);
      const [, setNoticeError] = useState<string | null>(null);

      const sync = useSingleWindowProjectSync({
        setNoticeError,
        allSessionsRef,
        refreshSessions,
        setProjectScope,
        setWorkspaceProjectId,
        onProjectCreated,
        onProjectRemovedCleanup,
        setSelectedSessionId,
        setDraftSession,
      });

      return {
        ...sync,
        projectScope,
        workspaceProjectId,
        selectedSessionId,
        draftSession,
        refreshSessions,
        onProjectCreated,
        onProjectRemovedCleanup,
      };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(I18nProvider, { initialLocale: "zh", children }),
    },
  );
}

describe("useSingleWindowProjectSync", () => {
  beforeEach(() => {
    tauriEventMocks.listeners.length = 0;
    tauriEventMocks.unlisten.mockReset();
    createProjectMock.mockReset();
    listProjectsMock.mockReset();
  });

  it("并发 refreshProjects 乱序返回时不让慢请求覆盖新请求", async () => {
    let resolveFirst!: (val: {
      projects: ReturnType<typeof makeSingleWindowProjectItem>[];
    }) => void;
    let resolveSecond!: (val: {
      projects: ReturnType<typeof makeSingleWindowProjectItem>[];
    }) => void;

    listProjectsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result } = setupSyncHook({});

    let firstPromise!: Promise<unknown>;
    let secondPromise!: Promise<unknown>;
    act(() => {
      firstPromise = result.current.refreshProjects();
      secondPromise = result.current.refreshProjects();
    });

    // 后发请求先返回 [2]
    await act(async () => {
      resolveSecond({ projects: [makeSingleWindowProjectItem(2, "newer")] });
      await secondPromise;
    });
    expect(result.current.projects.map((p) => p.name)).toEqual(["newer"]);

    // 先发请求后返回 [1]，不应覆盖 [2]
    await act(async () => {
      resolveFirst({ projects: [makeSingleWindowProjectItem(1, "stale")] });
      await firstPromise;
    });
    expect(result.current.projects.map((p) => p.name)).toEqual(["newer"]);
  });

  it("handleProjectRemoved 仅清理命中被移除项目的 scope/锚定/选中会话/Draft，并使在途旧刷新失效", async () => {
    let resolveStale!: (val: {
      projects: ReturnType<typeof makeSingleWindowProjectItem>[];
    }) => void;
    listProjectsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );

    const sessions = [
      makeAgentSession({ sessionId: 10, projectId: 1 }),
      makeAgentSession({ sessionId: 20, projectId: 2 }),
    ];

    // 1) 命中被移除项目 2：全部置空 / 回退 all，并触发 MRU 与终端清理回调
    const hitHook = setupSyncHook({
      sessions,
      scope: 2,
      workspaceProjectId: 2,
      selectedSessionId: 20,
      draftSession: { projectId: 2 },
    });

    act(() => {
      hitHook.result.current.applyProjectList([
        makeSingleWindowProjectItem(1, "alpha"),
        makeSingleWindowProjectItem(2, "beta"),
      ]);
    });

    let stalePromise!: Promise<unknown>;
    act(() => {
      stalePromise = hitHook.result.current.refreshProjects();
    });

    act(() => {
      hitHook.result.current.handleProjectRemoved(2);
    });

    expect(hitHook.result.current.projects.map((p) => p.id)).toEqual([1]);
    expect(hitHook.result.current.projectScope).toBe("all");
    expect(hitHook.result.current.workspaceProjectId).toBeNull();
    expect(hitHook.result.current.onProjectRemovedCleanup).toHaveBeenCalledWith(
      2,
    );
    expect(hitHook.result.current.selectedSessionId).toBeNull();
    expect(hitHook.result.current.draftSession).toBeNull();
    expect(hitHook.result.current.refreshSessions).toHaveBeenCalledTimes(1);

    // 移除前在途的 listProjects 晚到返回时绝不复活项目 2
    await act(async () => {
      resolveStale({
        projects: [
          makeSingleWindowProjectItem(1, "alpha"),
          makeSingleWindowProjectItem(2, "beta"),
        ],
      });
      await stalePromise;
    });
    expect(hitHook.result.current.projects.map((p) => p.id)).toEqual([1]);

    // 2) 未命中被移除项目 2（当前处于项目 1）：保留全部状态并仍触发清理回调
    const keepHook = setupSyncHook({
      sessions,
      scope: 1,
      workspaceProjectId: 1,
      selectedSessionId: 10,
      draftSession: { projectId: 1 },
    });

    act(() => {
      keepHook.result.current.applyProjectList([
        makeSingleWindowProjectItem(1, "alpha"),
        makeSingleWindowProjectItem(2, "beta"),
      ]);
      keepHook.result.current.handleProjectRemoved(2);
    });

    expect(keepHook.result.current.projects.map((p) => p.id)).toEqual([1]);
    expect(keepHook.result.current.projectScope).toBe(1);
    expect(keepHook.result.current.workspaceProjectId).toBe(1);
    expect(
      keepHook.result.current.onProjectRemovedCleanup,
    ).toHaveBeenCalledWith(2);
    expect(keepHook.result.current.selectedSessionId).toBe(10);
    expect(keepHook.result.current.draftSession).toEqual({ projectId: 1 });
  });

  it("PROJECT_LIST_CHANGED_EVENT 防抖拉取并在卸载时清理定时器和订阅", async () => {
    listProjectsMock.mockResolvedValue({
      projects: [makeSingleWindowProjectItem(1, "synced")],
    });

    const { result, unmount } = setupSyncHook({});

    await act(async () => {
      for (const listener of tauriEventMocks.listeners) {
        if (listener.eventName === PROJECT_LIST_CHANGED_EVENT) {
          listener.callback({
            payload: { projectId: 1, reason: "global_visibility_changed" },
          });
        }
      }
    });

    await waitFor(() => {
      expect(result.current.projects.map((p) => p.name)).toEqual(["synced"]);
    });

    unmount();
    expect(tauriEventMocks.unlisten).toHaveBeenCalled();
  });

  it("handleCreateProjectConfirmed 仅在无局部记忆项目时写入新项目，已有项目时不抢占并通知 MRU", async () => {
    const createdProject = {
      id: 3,
      name: "gamma-repo",
      repoPath: "/tmp/gamma-repo",
      worktreeLocation: "repo_sibling" as const,
      worktreeSetupCommand: "",
      completionAction: "merge_to_base" as const,
      prTarget: "issue_base" as const,
      prDraft: false,
      confirmCompletionAction: false,
      createdAt: 1_700_000_000_000,
      lastOpenedAt: 1_700_000_000_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      defaultWorkflowId: null,
      codeWorkspaces: [],
    };
    const createInput = {
      name: "gamma-repo",
      repoPath: "/tmp/gamma-repo",
      worktreeLocation: "repo_sibling" as const,
      worktreeSetupCommand: "",
    };

    // 1) 空态创建：写入局部记忆项目并触发 onProjectCreated
    createProjectMock.mockResolvedValueOnce(createdProject);
    const emptyHook = setupSyncHook({
      workspaceProjectId: null,
    });
    await act(async () => {
      await emptyHook.result.current.handleCreateProjectConfirmed(createInput);
    });
    expect(emptyHook.result.current.workspaceProjectId).toBe(3);
    expect(emptyHook.result.current.onProjectCreated).toHaveBeenCalledWith(3);

    // 2) 已有记忆项目时创建：保留原项目，不被新项目抢占，但仍触发 onProjectCreated
    createProjectMock.mockResolvedValueOnce(createdProject);
    const occupiedHook = setupSyncHook({
      workspaceProjectId: 1,
    });
    act(() => {
      occupiedHook.result.current.applyProjectList([
        makeSingleWindowProjectItem(1, "alpha"),
      ]);
    });
    await act(async () => {
      await occupiedHook.result.current.handleCreateProjectConfirmed(
        createInput,
      );
    });
    expect(occupiedHook.result.current.workspaceProjectId).toBe(1);
    expect(occupiedHook.result.current.onProjectCreated).toHaveBeenCalledWith(
      3,
    );
    expect(occupiedHook.result.current.projects.map((p) => p.id)).toEqual([
      1, 3,
    ]);
  });

  it("PROJECT_LIST_CHANGED_EVENT 刷新或列表缩减时自动清理消失项目且不重复清理已移除项目", async () => {
    const hook = setupSyncHook({});

    // 1. 初始列表 [1, 2]
    act(() => {
      hook.result.current.applyProjectList([
        makeSingleWindowProjectItem(1, "alpha"),
        makeSingleWindowProjectItem(2, "beta"),
      ]);
    });
    expect(hook.result.current.onProjectRemovedCleanup).not.toHaveBeenCalled();

    // 2. 收到 PROJECT_LIST_CHANGED_EVENT，刷新仅剩 [1]（项目 2 消失）-> 自动触发清理 2
    listProjectsMock.mockResolvedValueOnce({
      projects: [makeSingleWindowProjectItem(1, "alpha")],
    });
    await act(async () => {
      for (const listener of tauriEventMocks.listeners) {
        if (listener.eventName === PROJECT_LIST_CHANGED_EVENT) {
          listener.callback({
            payload: { projectId: 2, reason: "deleted" },
          });
        }
      }
    });
    await waitFor(() => {
      expect(hook.result.current.projects.map((p) => p.id)).toEqual([1]);
    });
    expect(hook.result.current.onProjectRemovedCleanup).toHaveBeenCalledTimes(
      1,
    );
    expect(hook.result.current.onProjectRemovedCleanup).toHaveBeenCalledWith(2);

    // 3. 通过 handleCreateProjectConfirmed 新增项目 3，再通过 handleProjectUpdated 更新后，
    //    若由 handleProjectRemoved(3) 移除，后续 refreshProjects 不重复触发清理
    const createdProject3 = {
      id: 3,
      name: "gamma",
      repoPath: "/tmp/gamma",
      worktreeLocation: "repo_sibling" as const,
      worktreeSetupCommand: "",
      completionAction: "merge_to_base" as const,
      prTarget: "issue_base" as const,
      prDraft: false,
      confirmCompletionAction: false,
      createdAt: 1_700_000_000_000,
      lastOpenedAt: 1_700_000_000_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      defaultWorkflowId: null,
      codeWorkspaces: [],
    };
    createProjectMock.mockResolvedValueOnce(createdProject3);
    await act(async () => {
      await hook.result.current.handleCreateProjectConfirmed({
        name: "gamma",
        repoPath: "/tmp/gamma",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
      });
    });
    act(() => {
      hook.result.current.handleProjectUpdated(
        toSingleWindowProjectSummary(
          makeSingleWindowProjectItem(3, "gamma-renamed"),
        ),
      );
      hook.result.current.handleProjectRemoved(3);
    });
    expect(hook.result.current.onProjectRemovedCleanup).toHaveBeenCalledTimes(
      2,
    );
    expect(
      hook.result.current.onProjectRemovedCleanup,
    ).toHaveBeenLastCalledWith(3);

    // handleProjectRemoved(3) 已从 projectsRef 移除 3，后续 listProjects 返回 [1] 不重复清理 3
    listProjectsMock.mockResolvedValueOnce({
      projects: [makeSingleWindowProjectItem(1, "alpha")],
    });
    await act(async () => {
      await hook.result.current.refreshProjects();
    });
    expect(hook.result.current.onProjectRemovedCleanup).toHaveBeenCalledTimes(
      2,
    );

    // 4. applyProjectList 若直接传空列表，也对账清理剩余的项目 1
    act(() => {
      hook.result.current.applyProjectList([]);
    });
    expect(hook.result.current.onProjectRemovedCleanup).toHaveBeenCalledTimes(
      3,
    );
    expect(
      hook.result.current.onProjectRemovedCleanup,
    ).toHaveBeenLastCalledWith(1);
  });
});
