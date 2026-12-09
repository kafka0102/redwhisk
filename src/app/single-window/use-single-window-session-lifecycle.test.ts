import { act, renderHook, waitFor } from "@testing-library/react";
import {
  createElement,
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction,
} from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "../../features/agents/agent-session-events";
import type { SingleWindowSessionStatusTab } from "../../features/agents/single-window/single-window-session-grouping";
import {
  initializeLocalData,
  listProjects,
  type LocalDataStatus,
  type ProjectListItem,
} from "../../features/project/project-commands";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import type {
  SingleWindowDraftSession,
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
} from "./single-window-types";
import { useSingleWindowSessionLifecycle } from "./use-single-window-session-lifecycle";

const eventMock = vi.hoisted(() => ({
  handlers: new Map<string, Set<(payload: unknown) => void>>(),
}));

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

vi.mock("../../shared/tauri-event/use-tauri-event", () => ({
  subscribeTauriEvent: vi.fn(
    (name: string, handler: (payload: unknown) => void) => {
      const existing = eventMock.handlers.get(name) ?? new Set();
      existing.add(handler);
      eventMock.handlers.set(name, existing);
      return () => {
        existing.delete(handler);
      };
    },
  ),
}));

vi.mock("../../features/project/project-commands", () => ({
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
}));

vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
}));

const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const listAgentSessionsMock = vi.mocked(listAgentSessions);

function createWrapper() {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(I18nProvider, { initialLocale: "zh", children });
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderLifecycleHarness(options?: {
  initialSessions?: AgentSessionListItem[];
  initialScope?: SingleWindowProjectScope;
  refreshSessions?: () => Promise<AgentSessionListItem[]>;
}) {
  const applyProjectList = vi.fn<(projects: ProjectListItem[]) => void>();
  const onTouchProjectMru = vi.fn();
  const setNoticeErrorSpy = vi.fn<(next: string | null) => void>();
  const refreshSessionsMock =
    options?.refreshSessions ?? vi.fn(async () => [] as AgentSessionListItem[]);

  const rendered = renderHook(
    () => {
      const { t } = useI18n();
      const tRef = useRef(t);
      tRef.current = t;

      const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>(
        options?.initialSessions ?? [],
      );
      const allSessionsRef = useRef(allSessions);
      allSessionsRef.current = allSessions;

      const [projectScope, setProjectScope] =
        useState<SingleWindowProjectScope>(options?.initialScope ?? "all");
      const projectScopeRef = useRef(projectScope);
      projectScopeRef.current = projectScope;

      const [activeView, setActiveView] =
        useState<SingleWindowPrimaryView>("issues");
      const [draftSession, setDraftSession] =
        useState<SingleWindowDraftSession | null>({ projectId: 9 });
      const [statusTab, setStatusTab] =
        useState<SingleWindowSessionStatusTab>("completed");
      const [selectedSessionId, setSelectedSessionId] = useState<number | null>(
        null,
      );
      const [noticeError, setNoticeErrorState] = useState<string | null>(null);

      const setNoticeError = useCallback(
        (next: SetStateAction<string | null>) => {
          setNoticeErrorState((prev) => {
            const resolved = typeof next === "function" ? next(prev) : next;
            setNoticeErrorSpy(resolved);
            return resolved;
          });
        },
        [],
      );

      const { openSessionById } = useSingleWindowSessionLifecycle({
        allSessions,
        setAllSessions,
        allSessionsRef,
        projectScopeRef,
        tRef,
        refreshSessions: refreshSessionsMock,
        applyProjectList,
        setProjectScope,
        setActiveView,
        setDraftSession,
        setStatusTab,
        setSelectedSessionId,
        setNoticeError,
        onTouchProjectMru,
      });

      return {
        allSessions,
        projectScope,
        activeView,
        draftSession,
        statusTab,
        selectedSessionId,
        noticeError,
        openSessionById,
      };
    },
    { wrapper: createWrapper() },
  );

  return {
    ...rendered,
    applyProjectList,
    onTouchProjectMru,
    setNoticeErrorSpy,
    refreshSessionsMock,
  };
}

function emitSessionListChanged(event: AgentSessionListChangedEvent) {
  for (const handler of eventMock.handlers.get(
    AGENT_SESSION_LIST_CHANGED_EVENT,
  ) ?? []) {
    handler(event);
  }
}

describe("useSingleWindowSessionLifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventMock.handlers.clear();
    initializeLocalDataMock.mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockResolvedValue({
      projects: [makeSingleWindowProjectItem(1, "redwhisk")],
    });
    listAgentSessionsMock.mockResolvedValue({
      sessions: [],
    });
  });

  it("initializeLocalData 失败时在挂载态写入 noticeError，卸载后忽略异常", async () => {
    initializeLocalDataMock.mockRejectedValueOnce(new Error("init boom"));
    const mounted = renderLifecycleHarness();

    await waitFor(() => {
      expect(mounted.result.current.noticeError).toBe("init boom");
    });
    expect(listProjectsMock).not.toHaveBeenCalled();

    const deferred = createDeferred<LocalDataStatus>();
    initializeLocalDataMock.mockReturnValueOnce(deferred.promise);
    const unmounted = renderLifecycleHarness();
    unmounted.unmount();

    await act(async () => {
      deferred.reject(new Error("late init boom"));
      await deferred.promise.catch(() => {});
    });
    expect(unmounted.setNoticeErrorSpy).not.toHaveBeenCalled();
  });

  it("listProjects 或 listAgentSessions 初始化失败时写入错误提示，卸载后不再回写状态", async () => {
    listProjectsMock.mockRejectedValueOnce(new Error("projects failed"));
    listAgentSessionsMock.mockRejectedValueOnce(new Error("sessions failed"));

    const failed = renderLifecycleHarness();
    await waitFor(() => {
      expect(failed.setNoticeErrorSpy).toHaveBeenCalledWith("projects failed");
      expect(failed.setNoticeErrorSpy).toHaveBeenCalledWith("sessions failed");
    });
    expect(failed.applyProjectList).not.toHaveBeenCalled();

    const projectsDeferred = createDeferred<{ projects: ProjectListItem[] }>();
    const sessionsDeferred = createDeferred<{
      sessions: AgentSessionListItem[];
    }>();
    listProjectsMock.mockReturnValueOnce(projectsDeferred.promise);
    listAgentSessionsMock.mockReturnValueOnce(sessionsDeferred.promise);

    const pending = renderLifecycleHarness();
    await waitFor(() => {
      expect(listProjectsMock).toHaveBeenCalledTimes(2);
    });
    pending.unmount();

    await act(async () => {
      projectsDeferred.resolve({
        projects: [makeSingleWindowProjectItem(2, "late")],
      });
      sessionsDeferred.resolve({ sessions: [] });
      await Promise.all([projectsDeferred.promise, sessionsDeferred.promise]);
    });
    expect(pending.applyProjectList).not.toHaveBeenCalled();
  });

  it("会话列表事件触发刷新失败时在挂载态报错，卸载后静默丢弃成功或失败结果", async () => {
    const mounted = renderLifecycleHarness();
    await waitFor(() => {
      expect(mounted.applyProjectList).toHaveBeenCalledTimes(1);
    });

    listAgentSessionsMock.mockRejectedValueOnce(new Error("refresh error"));
    await act(async () => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 10,
        reason: "session_started",
      });
    });
    await waitFor(() => {
      expect(mounted.result.current.noticeError).toBe("refresh error");
    });

    const lateResolve = createDeferred<{ sessions: AgentSessionListItem[] }>();
    listAgentSessionsMock.mockReturnValueOnce(lateResolve.promise);
    mounted.setNoticeErrorSpy.mockClear();

    await act(async () => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 10,
        reason: "session_started",
      });
    });
    mounted.unmount();

    await act(async () => {
      lateResolve.resolve({ sessions: [] });
      await lateResolve.promise;
    });

    const unmountedErr = renderLifecycleHarness();
    await waitFor(() => {
      expect(unmountedErr.applyProjectList).toHaveBeenCalledTimes(1);
    });
    const lateReject = createDeferred<{ sessions: AgentSessionListItem[] }>();
    listAgentSessionsMock.mockReturnValueOnce(lateReject.promise);
    unmountedErr.setNoticeErrorSpy.mockClear();

    await act(async () => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 10,
        reason: "session_started",
      });
    });
    unmountedErr.unmount();

    await act(async () => {
      lateReject.reject(new Error("after unmount"));
      await lateReject.promise.catch(() => {});
    });
    expect(unmountedErr.setNoticeErrorSpy).not.toHaveBeenCalled();
  });

  it("openSessionById 对 backlog 关联会话回落 running Tab，并覆盖刷新失败与未找到分支", async () => {
    const backlogSession = makeAgentSession({
      sessionId: 501,
      projectId: 2,
      projectName: "acme-api",
      issueId: 19,
      issueStatus: "backlog",
      status: "stopped",
      title: "Backlog 关联会话",
    });

    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [backlogSession],
    });
    const refreshSessions = vi
      .fn<() => Promise<AgentSessionListItem[]>>()
      .mockRejectedValueOnce(new Error("reload failed"))
      .mockResolvedValueOnce([]);

    const { result, onTouchProjectMru } = renderLifecycleHarness({
      initialSessions: [backlogSession],
      initialScope: 1,
      refreshSessions,
    });

    await waitFor(() => {
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);
      expect(result.current.allSessions).toHaveLength(1);
    });

    await act(async () => {
      await result.current.openSessionById(501);
    });
    expect(result.current.statusTab).toBe("running");
    expect(result.current.activeView).toBe("sessions");
    expect(result.current.draftSession).toBeNull();
    expect(result.current.projectScope).toBe("all");
    expect(result.current.selectedSessionId).toBe(501);
    expect(onTouchProjectMru).toHaveBeenCalledWith(2);

    await act(async () => {
      await result.current.openSessionById(999);
    });
    expect(result.current.noticeError).toBe("reload failed");
    expect(toastMock.error).toHaveBeenCalledWith("reload failed");

    await act(async () => {
      await result.current.openSessionById(999);
    });
    expect(result.current.noticeError).toContain("999");
    expect(toastMock.error).toHaveBeenLastCalledWith(
      expect.stringContaining("999"),
    );
  });
});
