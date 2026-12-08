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
import type {
  SingleWindowAnchoredProjectState,
  SingleWindowDraftSession,
  SingleWindowProjectScope,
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
  anchoredProjectState?: SingleWindowAnchoredProjectState;
  selectedSessionId?: number | null;
  draftSession?: SingleWindowDraftSession | null;
}) {
  const refreshSessions = vi
    .fn<() => Promise<AgentSessionListItem[]>>()
    .mockResolvedValue([]);

  return renderHook(
    () => {
      const allSessionsRef = useRef<AgentSessionListItem[]>(
        initial.sessions ?? [],
      );
      const [projectScope, setProjectScope] =
        useState<SingleWindowProjectScope>(initial.scope ?? "all");
      const [anchoredProjectState, setAnchoredProjectState] =
        useState<SingleWindowAnchoredProjectState>(
          initial.anchoredProjectState ?? {
            projectId: null,
            isLocked: false,
          },
        );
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
        setAnchoredProjectState,
        setSelectedSessionId,
        setDraftSession,
      });

      return {
        ...sync,
        projectScope,
        anchoredProjectState,
        selectedSessionId,
        draftSession,
        refreshSessions,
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

    // 1) 命中被移除项目 2：全部置空并解锁 / 回退 all
    const hitHook = setupSyncHook({
      sessions,
      scope: 2,
      anchoredProjectState: { projectId: 2, isLocked: true },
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
    expect(hitHook.result.current.anchoredProjectState).toEqual({
      projectId: null,
      isLocked: false,
    });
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

    // 2) 未命中被移除项目 2（当前处于项目 1）：保留全部状态与锁定态
    const keepHook = setupSyncHook({
      sessions,
      scope: 1,
      anchoredProjectState: { projectId: 1, isLocked: true },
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
    expect(keepHook.result.current.anchoredProjectState).toEqual({
      projectId: 1,
      isLocked: true,
    });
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

  it("handleCreateProjectConfirmed 仅在工作区未锚定项目时锚定新项目，已有锚定项目时不抢占", async () => {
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
      codeWorkspaces: [],
    };
    const createInput = {
      name: "gamma-repo",
      repoPath: "/tmp/gamma-repo",
      worktreeLocation: "repo_sibling" as const,
      worktreeSetupCommand: "",
    };

    // 1) 空态创建：锚定并锁定新项目
    createProjectMock.mockResolvedValueOnce(createdProject);
    const emptyHook = setupSyncHook({
      anchoredProjectState: { projectId: null, isLocked: false },
    });
    await act(async () => {
      await emptyHook.result.current.handleCreateProjectConfirmed(createInput);
    });
    expect(emptyHook.result.current.anchoredProjectState).toEqual({
      projectId: 3,
      isLocked: true,
    });

    // 2) 已有未锁定锚定项目时创建：保留原项目与未锁定态，不被新项目抢占
    createProjectMock.mockResolvedValueOnce(createdProject);
    const unlockedHook = setupSyncHook({
      anchoredProjectState: { projectId: 1, isLocked: false },
    });
    act(() => {
      unlockedHook.result.current.applyProjectList([
        makeSingleWindowProjectItem(1, "alpha"),
      ]);
    });
    await act(async () => {
      await unlockedHook.result.current.handleCreateProjectConfirmed(
        createInput,
      );
    });
    expect(unlockedHook.result.current.anchoredProjectState).toEqual({
      projectId: 1,
      isLocked: false,
    });

    // 3) 已有锁定锚定项目时创建：保留原项目与锁定态，不被新项目抢占
    createProjectMock.mockResolvedValueOnce(createdProject);
    const occupiedHook = setupSyncHook({
      anchoredProjectState: { projectId: 1, isLocked: true },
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
    expect(occupiedHook.result.current.anchoredProjectState).toEqual({
      projectId: 1,
      isLocked: true,
    });
    expect(occupiedHook.result.current.projects.map((p) => p.id)).toEqual([
      1, 3,
    ]);
  });
});
