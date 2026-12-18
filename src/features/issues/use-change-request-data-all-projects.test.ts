import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CHANGE_REQUEST_SYNC_CHANGED_EVENT,
  listProjectChangeRequests,
  syncProjectChangeRequests,
  type ChangeRequestListResponse,
} from "./change-request-commands";
import { useChangeRequestData } from "./use-change-request-data";

const eventHandlers = vi.hoisted(
  () => new Map<string, (event: { payload: unknown }) => void>(),
);
const unlistenMock = vi.hoisted(() => vi.fn());

vi.mock("./change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (name: string, handler: (event: { payload: unknown }) => void) => {
      eventHandlers.set(name, handler);
      return unlistenMock;
    },
  ),
}));

vi.mock("./use-issue-auto-sync", () => ({
  usePageVisible: () => true,
  useIssueAutoSync: () => ({ noteManualResult: vi.fn() }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

const listMock = vi.mocked(listProjectChangeRequests);
const syncMock = vi.mocked(syncProjectChangeRequests);

function makeResponse(
  overrides: Partial<ChangeRequestListResponse> = {},
): ChangeRequestListResponse {
  return {
    rows: [],
    tabCount: 0,
    counts: { open: 0, closed: 0 },
    pullRequestRefs: [],
    lastSyncedAt: 1_700_000_000_000,
    syncError: null,
    ...overrides,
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

describe("useChangeRequestData (all projects)", () => {
  beforeEach(() => {
    eventHandlers.clear();
    unlistenMock.mockReset();
    listMock.mockReset().mockResolvedValue(makeResponse());
    syncMock.mockReset().mockResolvedValue({
      outcome: "skipped",
      errorCode: null,
    });
  });

  it("All 态 projectId 为 null 时仅看 enabled 拉取列表，忽略单项目 sourceMode 为 local 的限制", async () => {
    renderHook(() =>
      useChangeRequestData({
        projectId: null,
        projectIds: [1, 2],
        sourceMode: "local",
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledWith({
        projectId: null,
        filter: "open",
      });
    });

    listMock.mockClear();
    renderHook(() =>
      useChangeRequestData({
        projectId: 1,
        sourceMode: "local",
        enabled: true,
      }),
    );

    await Promise.resolve();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("All 态 runSync 受并发上限 4 约束且乱序完成时 credential_expired 优先于 cache_failed", async () => {
    const syncDeferreds = new Map<
      number,
      ReturnType<
        typeof createDeferred<{
          outcome: "synced" | "skipped" | "credential_expired" | "cache_failed";
          errorCode: string | null;
        }>
      >
    >();
    let inFlight = 0;
    let maxInFlight = 0;
    syncMock.mockImplementation((id) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const deferred = createDeferred<{
        outcome: "synced" | "skipped" | "credential_expired" | "cache_failed";
        errorCode: string | null;
      }>();
      syncDeferreds.set(id, deferred);
      return deferred.promise.finally(() => {
        inFlight -= 1;
      });
    });

    const { result } = renderHook(() =>
      useChangeRequestData({
        projectId: null,
        projectIds: [1, 2, 3, 4, 5, 6],
        sourceMode: "mixed",
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });
    listMock.mockClear();

    let runPromise: Promise<string> | undefined;
    act(() => {
      runPromise = result.current.runSync();
    });

    expect(syncMock).toHaveBeenCalledTimes(4);
    expect(maxInFlight).toBe(4);

    // 乱序完成：index 2 (project 3) 先返回 cache_failed，index 4 (project 5) 与 index 1 (project 2) 后返回 credential_expired
    await act(async () => {
      syncDeferreds
        .get(3)
        ?.resolve({ outcome: "cache_failed", errorCode: "third_cache_error" });
    });
    await waitFor(() => {
      expect(syncMock).toHaveBeenCalledTimes(5);
    });

    await act(async () => {
      syncDeferreds
        .get(1)
        ?.resolve({ outcome: "cache_failed", errorCode: "first_cache_error" });
    });
    await waitFor(() => {
      expect(syncMock).toHaveBeenCalledTimes(6);
    });

    let outcome: string | undefined;
    await act(async () => {
      syncDeferreds.get(5)?.resolve({
        outcome: "credential_expired",
        errorCode: "later_cred_error",
      });
      syncDeferreds.get(2)?.resolve({
        outcome: "credential_expired",
        errorCode: "earlier_cred_error",
      });
      syncDeferreds.get(4)?.resolve({ outcome: "synced", errorCode: null });
      syncDeferreds.get(6)?.resolve({ outcome: "synced", errorCode: null });
      outcome = await runPromise;
    });

    expect(maxInFlight).toBe(4);
    expect(syncMock).toHaveBeenCalledTimes(6);
    expect(outcome).toBe("failed");
    expect(result.current.syncError).toBe("earlier_cred_error");
    expect(listMock).not.toHaveBeenCalled();
  });

  it("All 态 runSync 抛错时记为 cache_failed 并取首个错误", async () => {
    syncMock.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({
      outcome: "cache_failed",
      errorCode: "second_error",
    });

    const { result } = renderHook(() =>
      useChangeRequestData({
        projectId: null,
        projectIds: [1, 2],
        sourceMode: "mixed",
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });

    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.runSync();
    });

    expect(outcome).toBe("failed");
    expect(result.current.syncError).toBe("cache_failed");
  });

  it("All 态 runSync 至少有一个 synced 时 reload 并返回 synced；全 skipped 返回 skipped 但仍 reload", async () => {
    syncMock
      .mockResolvedValueOnce({ outcome: "skipped", errorCode: null })
      .mockResolvedValueOnce({ outcome: "synced", errorCode: null });

    const { result } = renderHook(() =>
      useChangeRequestData({
        projectId: null,
        projectIds: [10, 20],
        sourceMode: "mixed",
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });
    listMock.mockClear();

    let firstOutcome: string | undefined;
    await act(async () => {
      firstOutcome = await result.current.runSync();
    });

    expect(firstOutcome).toBe("synced");
    expect(result.current.syncError).toBeNull();
    expect(listMock).toHaveBeenCalledTimes(1);

    listMock.mockClear();
    syncMock.mockResolvedValue({ outcome: "skipped", errorCode: null });

    let secondOutcome: string | undefined;
    await act(async () => {
      secondOutcome = await result.current.runSync();
    });

    expect(secondOutcome).toBe("skipped");
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it("All 态 projectIds 为空或省略时 runSync 直接返回 skipped 且不触发同步或 reload", async () => {
    const { result } = renderHook(() =>
      useChangeRequestData({
        projectId: null,
        sourceMode: "mixed",
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });
    listMock.mockClear();

    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.runSync();
    });

    expect(outcome).toBe("skipped");
    expect(syncMock).not.toHaveBeenCalled();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("CHANGE_REQUEST_SYNC_CHANGED_EVENT 在 All 态仅匹配 projectIds 内且 outcome 为 synced 的事件", async () => {
    renderHook(() =>
      useChangeRequestData({
        projectId: null,
        projectIds: [1, 2],
        sourceMode: "mixed",
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(eventHandlers.has(CHANGE_REQUEST_SYNC_CHANGED_EVENT)).toBe(true);
    });
    listMock.mockClear();

    const handler = eventHandlers.get(CHANGE_REQUEST_SYNC_CHANGED_EVENT)!;

    act(() => {
      handler({ payload: { projectId: 99, outcome: "synced" } });
      handler({ payload: { projectId: 1, outcome: "skipped" } });
    });
    await Promise.resolve();
    expect(listMock).not.toHaveBeenCalled();

    act(() => {
      handler({ payload: { projectId: 2, outcome: "synced" } });
    });
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });
  });

  it("切换 projectId 时立即清空旧 response 并丢弃迟到的旧请求响应", async () => {
    let resolveProject1: (value: ChangeRequestListResponse) => void = () =>
      undefined;
    listMock.mockImplementation((input) => {
      if (input.projectId === 1) {
        return new Promise((resolve) => {
          resolveProject1 = resolve;
        });
      }
      return Promise.resolve(
        makeResponse({
          rows: [
            {
              id: 201,
              projectId: 2,
              provider: "github",
              number: 5,
              title: "All scope PR",
              url: "https://github.com/acme/beta/pull/5",
              state: "open",
              authorLogin: "dev",
              sourceBranch: "feat/b",
              targetBranch: "main",
              reviewDecision: null,
              checksOk: 1,
              checksFailed: 0,
              checksPending: 0,
              remoteUpdatedAt: 1_700_000_000_000,
              linkedIssues: [],
            },
          ],
          tabCount: 1,
          counts: { open: 1, closed: 0 },
        }),
      );
    });

    const { result, rerender } = renderHook(
      ({
        projectId,
        projectIds,
        sourceMode,
      }: {
        projectId: number | null;
        projectIds?: number[];
        sourceMode: "local" | "remote" | "mixed" | null;
      }) =>
        useChangeRequestData({
          projectId,
          projectIds,
          sourceMode,
          enabled: true,
        }),
      {
        initialProps: {
          projectId: 1 as number | null,
          projectIds: undefined as number[] | undefined,
          sourceMode: "remote" as "local" | "remote" | "mixed" | null,
        },
      },
    );

    rerender({
      projectId: null,
      projectIds: [1, 2],
      sourceMode: "mixed",
    });

    await waitFor(() => {
      expect(result.current.response?.rows[0]?.title).toBe("All scope PR");
    });

    // 迟到的 projectId=1 响应不得覆盖当前 All 态数据
    await act(async () => {
      resolveProject1(
        makeResponse({
          rows: [
            {
              id: 101,
              projectId: 1,
              provider: "github",
              number: 1,
              title: "Stale Project 1 PR",
              url: "https://github.com/acme/alpha/pull/1",
              state: "open",
              authorLogin: "dev",
              sourceBranch: "feat/a",
              targetBranch: "main",
              reviewDecision: null,
              checksOk: 0,
              checksFailed: 0,
              checksPending: 0,
              remoteUpdatedAt: 1_700_000_000_000,
              linkedIssues: [],
            },
          ],
          tabCount: 1,
          counts: { open: 1, closed: 0 },
        }),
      );
      await Promise.resolve();
    });

    expect(result.current.response?.rows[0]?.title).toBe("All scope PR");

    // 再切回一个未加载的 local 项目，也不得残留 All 态 response
    rerender({
      projectId: 3,
      projectIds: undefined,
      sourceMode: "local",
    });

    expect(result.current.response).toBeNull();
  });

  it("All 态仅有 cache_failed 时乱序完成取最小索引，且 errorCode 为 null 时回退 outcome", async () => {
    const first = createDeferred<{
      outcome: "cache_failed";
      errorCode: string | null;
    }>();
    const second = createDeferred<{
      outcome: "cache_failed";
      errorCode: string | null;
    }>();
    syncMock.mockImplementation((id) =>
      id === 1 ? first.promise : second.promise,
    );

    const { result } = renderHook(() =>
      useChangeRequestData({
        projectId: null,
        projectIds: [1, 2],
        sourceMode: "mixed",
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });

    let runPromise: Promise<string> | undefined;
    act(() => {
      runPromise = result.current.runSync();
    });

    // index 1 先完成，index 0 后完成且 errorCode 为 null -> 回退 "cache_failed" 并胜出
    await act(async () => {
      second.resolve({ outcome: "cache_failed", errorCode: "second_cache" });
      await Promise.resolve();
      first.resolve({ outcome: "cache_failed", errorCode: null });
    });

    expect(await runPromise).toBe("failed");
    expect(result.current.syncError).toBe("cache_failed");

    // credential_expired 且 errorCode 为 null 时回退 "credential_expired"
    syncMock.mockReset().mockResolvedValue({
      outcome: "credential_expired",
      errorCode: null,
    });
    let credOutcome: string | undefined;
    await act(async () => {
      credOutcome = await result.current.runSync();
    });
    expect(credOutcome).toBe("failed");
    expect(result.current.syncError).toBe("credential_expired");
  });

  it("All 态 runSync 在 scopeEpoch 变化后停止启动队列中剩余项目并丢弃延迟回包", async () => {
    const syncDeferreds = new Map<
      number,
      ReturnType<typeof createDeferred<{ outcome: "synced"; errorCode: null }>>
    >();
    syncMock.mockImplementation((id) => {
      const deferred = createDeferred<{
        outcome: "synced";
        errorCode: null;
      }>();
      syncDeferreds.set(id, deferred);
      return deferred.promise;
    });

    const { result, rerender } = renderHook(
      ({
        projectId,
        projectIds,
        sourceMode,
      }: {
        projectId: number | null;
        projectIds?: number[];
        sourceMode: "local" | "remote" | "mixed" | null;
      }) =>
        useChangeRequestData({
          projectId,
          projectIds,
          sourceMode,
          enabled: true,
        }),
      {
        initialProps: {
          projectId: null as number | null,
          projectIds: [1, 2, 3, 4, 5, 6] as number[] | undefined,
          sourceMode: "mixed" as "local" | "remote" | "mixed" | null,
        },
      },
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });
    listMock.mockClear();

    let runPromise: Promise<string> | undefined;
    act(() => {
      runPromise = result.current.runSync();
    });
    expect(syncMock).toHaveBeenCalledTimes(4);

    rerender({
      projectId: 99,
      projectIds: undefined,
      sourceMode: "local",
    });

    let outcome: string | undefined;
    await act(async () => {
      for (const id of [1, 2, 3, 4]) {
        syncDeferreds.get(id)?.resolve({ outcome: "synced", errorCode: null });
      }
      outcome = await runPromise;
    });

    expect(syncMock).toHaveBeenCalledTimes(4);
    expect(outcome).toBe("skipped");
    expect(result.current.syncError).toBeNull();
    expect(listMock).not.toHaveBeenCalled();
  });
});
