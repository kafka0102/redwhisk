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

  it("All 态 runSync 按 projectIds 逐个顺序同步：任一失败取首个 errorCode 且不 reload", async () => {
    const order: number[] = [];
    syncMock.mockImplementation(async (id) => {
      order.push(id);
      if (id === 1) {
        return { outcome: "synced", errorCode: null };
      }
      if (id === 2) {
        return { outcome: "credential_expired", errorCode: "token_expired" };
      }
      return { outcome: "cache_failed", errorCode: "second_error" };
    });

    const { result } = renderHook(() =>
      useChangeRequestData({
        projectId: null,
        projectIds: [1, 2, 3],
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

    expect(order).toEqual([1, 2, 3]);
    expect(outcome).toBe("failed");
    expect(result.current.syncError).toBe("token_expired");
    expect(listMock).not.toHaveBeenCalled();
  });

  it("All 态 runSync 抛错时记为 cache_failed 并取首个错误", async () => {
    syncMock.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({
      outcome: "credential_expired",
      errorCode: "expired",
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
});
