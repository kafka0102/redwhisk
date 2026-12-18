import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { useWindowFocus } from "../../shared/window/use-window-focus";
import {
  getIssueSyncStatus,
  ISSUE_SYNC_CHANGED_EVENT,
  syncProjectIssues,
  type IssueSyncStatus,
} from "./issue-mirror-commands";
import {
  useAllProjectsIssueSync,
  type AllProjectsIssueSourceSettings,
} from "./use-all-projects-issue-sync";
import { usePageVisible, type AutoSyncResult } from "./use-issue-auto-sync";

const eventHandlers = vi.hoisted(
  () => new Map<string, (event: { payload: unknown }) => void>(),
);
const unlistenMock = vi.hoisted(() => vi.fn());
const autoSyncOptionsRef = vi.hoisted(() => ({
  current: null as null | {
    isActive: boolean;
    intervalSeconds: number;
    runSync: () => Promise<AutoSyncResult>;
  },
}));
const noteManualResultMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (name: string, handler: (event: { payload: unknown }) => void) => {
      eventHandlers.set(name, handler);
      return unlistenMock;
    },
  ),
}));

const getSettingsMock =
  vi.fn<(projectId: number) => Promise<AllProjectsIssueSourceSettings>>();

vi.mock("./issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(),
  syncProjectIssues: vi.fn(),
}));

vi.mock("./use-issue-auto-sync", () => ({
  usePageVisible: vi.fn(() => true),
  useIssueAutoSync: vi.fn((options) => {
    autoSyncOptionsRef.current = options;
    return { noteManualResult: noteManualResultMock };
  }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: vi.fn(() => true),
}));

const getStatusMock = vi.mocked(getIssueSyncStatus);
const syncMock = vi.mocked(syncProjectIssues);
const usePageVisibleMock = vi.mocked(usePageVisible);
const useWindowFocusMock = vi.mocked(useWindowFocus);

function makeSettings(
  projectId: number,
  overrides: Partial<AllProjectsIssueSourceSettings> = {},
): AllProjectsIssueSourceSettings {
  return {
    projectId,
    issueSourceMode: "local",
    issueSyncEnabled: true,
    connection: {
      provider: "github",
    },
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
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

describe("useAllProjectsIssueSync", () => {
  beforeEach(() => {
    eventHandlers.clear();
    unlistenMock.mockReset();
    autoSyncOptionsRef.current = null;
    noteManualResultMock.mockReset();
    usePageVisibleMock.mockReturnValue(true);
    useWindowFocusMock.mockReturnValue(true);
    getSettingsMock
      .mockReset()
      .mockImplementation(async (id) =>
        makeSettings(id, { issueSourceMode: "local" }),
      );
    getStatusMock.mockReset().mockResolvedValue({
      lastSyncedAt: null,
      syncError: null,
    });
    syncMock.mockReset().mockResolvedValue({ outcome: "synced" });
  });

  it("仅筛选 remote/mixed 项目并聚合单一或混合 provider 与最新同步时间", async () => {
    getSettingsMock.mockImplementation(async (id) => {
      if (id === 1) {
        return makeSettings(1, { issueSourceMode: "local" });
      }
      if (id === 2) {
        return makeSettings(2, {
          issueSourceMode: "remote",
          connection: { ...makeSettings(2).connection, provider: "github" },
        });
      }
      return makeSettings(3, {
        issueSourceMode: "mixed",
        connection: { ...makeSettings(3).connection, provider: "github" },
      });
    });
    getStatusMock.mockImplementation(async (id) => {
      if (id === 2) {
        return { lastSyncedAt: 1_000, syncError: null };
      }
      return { lastSyncedAt: 2_500, syncError: null };
    });

    const { result, rerender } = renderHook(
      ({ projectIds }: { projectIds: number[] }) =>
        useAllProjectsIssueSync({
          enabled: true,
          autoSyncEnabled: true,
          projectIds,
          loadProjectIssueSourceSettings: getSettingsMock,
        }),
      { initialProps: { projectIds: [1, 2, 3] } },
    );

    await flushMicrotasks();

    expect(result.current.hasSyncableProjects).toBe(true);
    expect(result.current.provider).toBe("github");
    expect(result.current.status).toEqual({
      lastSyncedAt: 2_500,
      syncError: null,
    });
    expect(getStatusMock).not.toHaveBeenCalledWith(1);

    // 若项目 3 改为 gitlab（多平台共存），provider 须回落为 null
    getSettingsMock.mockImplementation(async (id) =>
      id === 2
        ? makeSettings(2, {
            issueSourceMode: "remote",
            connection: { ...makeSettings(2).connection, provider: "github" },
          })
        : makeSettings(3, {
            issueSourceMode: "mixed",
            connection: { ...makeSettings(3).connection, provider: "gitlab" },
          }),
    );

    rerender({ projectIds: [2, 3] });
    await flushMicrotasks();

    expect(result.current.hasSyncableProjects).toBe(true);
    expect(result.current.provider).toBeNull();
  });

  it("自动同步门控全部子条件独立生效，且自动同步只跑开启 issueSyncEnabled 的项目而手动同步全量可见远端项目", async () => {
    getSettingsMock.mockImplementation(async (id) => {
      if (id === 1) {
        return makeSettings(1, {
          issueSourceMode: "remote",
          issueSyncEnabled: true,
        });
      }
      if (id === 2) {
        return makeSettings(2, {
          issueSourceMode: "mixed",
          issueSyncEnabled: false,
        });
      }
      return makeSettings(3, {
        issueSourceMode: "local",
        issueSyncEnabled: true,
      });
    });

    const { result, rerender } = renderHook(
      ({
        enabled,
        autoSyncEnabled,
        projectIds,
      }: {
        enabled: boolean;
        autoSyncEnabled: boolean;
        projectIds: number[];
      }) =>
        useAllProjectsIssueSync({
          enabled,
          autoSyncEnabled,
          projectIds,
          loadProjectIssueSourceSettings: getSettingsMock,
        }),
      {
        initialProps: {
          enabled: true,
          autoSyncEnabled: true,
          projectIds: [1, 2, 3],
        },
      },
    );

    await flushMicrotasks();

    expect(autoSyncOptionsRef.current?.isActive).toBe(true);
    expect(autoSyncOptionsRef.current?.intervalSeconds).toBe(60);

    // 触发自动同步回调：只同步开启了 issueSyncEnabled 的项目 1
    let autoOutcome: AutoSyncResult | undefined;
    await act(async () => {
      autoOutcome = await autoSyncOptionsRef.current?.runSync();
    });
    expect(autoOutcome).toBe("synced");
    expect(syncMock).toHaveBeenCalledTimes(1);
    expect(syncMock).toHaveBeenCalledWith(1);

    // 触发手动刷新：同步全部可同步项目 [1, 2]，排除 local 项目 3
    syncMock.mockClear();
    act(() => {
      result.current.refresh();
    });
    await flushMicrotasks();
    expect(syncMock).toHaveBeenCalledTimes(2);
    expect(syncMock).toHaveBeenNthCalledWith(1, 1, { fullSync: true });
    expect(syncMock).toHaveBeenNthCalledWith(2, 2, { fullSync: true });
    expect(noteManualResultMock).toHaveBeenCalledWith("synced");

    // 逐一隔离 4 个布尔门控子条件（任一为假 isActive 即 false）
    rerender({ enabled: true, autoSyncEnabled: false, projectIds: [1, 2, 3] });
    expect(autoSyncOptionsRef.current?.isActive).toBe(false);

    rerender({ enabled: false, autoSyncEnabled: true, projectIds: [1, 2, 3] });
    expect(autoSyncOptionsRef.current?.isActive).toBe(false);

    usePageVisibleMock.mockReturnValue(false);
    rerender({ enabled: true, autoSyncEnabled: true, projectIds: [1, 2, 3] });
    await flushMicrotasks();
    expect(autoSyncOptionsRef.current?.isActive).toBe(false);

    usePageVisibleMock.mockReturnValue(true);
    useWindowFocusMock.mockReturnValue(false);
    rerender({ enabled: true, autoSyncEnabled: true, projectIds: [1, 2, 3] });
    await flushMicrotasks();
    expect(autoSyncOptionsRef.current?.isActive).toBe(false);

    // 全项目均关闭 issueSyncEnabled 时也不启用自动同步
    useWindowFocusMock.mockReturnValue(true);
    getSettingsMock.mockResolvedValue(
      makeSettings(2, { issueSourceMode: "remote", issueSyncEnabled: false }),
    );
    rerender({ enabled: true, autoSyncEnabled: true, projectIds: [2] });
    await flushMicrotasks();
    expect(autoSyncOptionsRef.current?.isActive).toBe(false);
  });

  it("串行同步部分失败或抛错时继续完成其余项目并聚合错误状态，且并发重入直接返回 skipped", async () => {
    getSettingsMock.mockImplementation(async (id) =>
      makeSettings(id, { issueSourceMode: "remote" }),
    );
    let resolveFirst: (val: { outcome: "synced" }) => void = () => undefined;
    syncMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("network boom"))
      .mockResolvedValueOnce({ outcome: "credential_expired" });

    getStatusMock.mockImplementation(async (id) => {
      if (id === 1) {
        return { lastSyncedAt: 5_000, syncError: null };
      }
      if (id === 2) {
        return { lastSyncedAt: null, syncError: null };
      }
      return { lastSyncedAt: null, syncError: "credential_expired" };
    });

    const { result } = renderHook(() =>
      useAllProjectsIssueSync({
        enabled: true,
        autoSyncEnabled: false,
        projectIds: [1, 2, 3],
        loadProjectIssueSourceSettings: getSettingsMock,
      }),
    );

    await flushMicrotasks();
    getStatusMock.mockClear();

    let firstPromise: Promise<AutoSyncResult> | undefined;
    let reentryOutcome: AutoSyncResult | undefined;
    await act(async () => {
      firstPromise = result.current.runSync();
      reentryOutcome = await result.current.runSync();
    });
    expect(reentryOutcome).toBe("skipped");
    expect(result.current.syncing).toBe(true);

    let firstOutcome: AutoSyncResult | undefined;
    await act(async () => {
      resolveFirst({ outcome: "synced" });
      firstOutcome = await firstPromise;
    });

    expect(firstOutcome).toBe("failed");
    expect(result.current.syncing).toBe(false);
    expect(syncMock).toHaveBeenCalledTimes(3);
    expect(result.current.status).toEqual({
      lastSyncedAt: 5_000,
      syncError: "credential_expired",
    });

    // 若全部 sync 仅返回 cache_failed 而状态回读无 error 字段，则使用 fallbackError 兜底显示
    syncMock.mockReset().mockResolvedValue({ outcome: "cache_failed" });
    getStatusMock.mockResolvedValue({ lastSyncedAt: null, syncError: null });
    let fallbackOutcome: AutoSyncResult | undefined;
    await act(async () => {
      fallbackOutcome = await result.current.runSync();
    });
    expect(fallbackOutcome).toBe("failed");
    expect(result.current.status).toEqual({
      lastSyncedAt: null,
      syncError: "cache_failed",
    });
  });

  it("切离 Tab（enabled=false）或卸载时丢弃在途设置与同步响应并忽略无关事件", async () => {
    let resolveSettings: (value: AllProjectsIssueSourceSettings) => void = () =>
      undefined;
    getSettingsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        }),
    );

    const { result, rerender, unmount } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useAllProjectsIssueSync({
          enabled,
          autoSyncEnabled: enabled,
          projectIds: [1],
          loadProjectIssueSourceSettings: getSettingsMock,
        }),
      { initialProps: { enabled: true } },
    );

    // 切离后滞后的设置响应落地不应污染当前禁用态
    rerender({ enabled: false });
    await act(async () => {
      resolveSettings(makeSettings(1, { issueSourceMode: "remote" }));
      await Promise.resolve();
    });
    expect(result.current.hasSyncableProjects).toBe(false);
    expect(result.current.status).toBeNull();

    // 重新切回，使项目 1 成为可同步状态，再发起同步并在途卸载
    getSettingsMock.mockResolvedValue(
      makeSettings(1, { issueSourceMode: "remote" }),
    );
    let resolveSync: (value: { outcome: "synced" }) => void = () => undefined;
    syncMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSync = resolve;
        }),
    );

    rerender({ enabled: true });
    await flushMicrotasks();

    let syncPromise: Promise<AutoSyncResult> | undefined;
    act(() => {
      syncPromise = result.current.runSync();
    });
    expect(result.current.syncing).toBe(true);

    unmount();
    expect(unlistenMock).toHaveBeenCalled();

    let unmountedOutcome: AutoSyncResult | undefined;
    await act(async () => {
      resolveSync({ outcome: "synced" });
      unmountedOutcome = await syncPromise;
    });
    expect(unmountedOutcome).toBe("skipped");
  });

  it("单个项目设置读取或状态读取异常时容错降级且响应 PROJECT_LIST_CHANGED_EVENT 重拉", async () => {
    getSettingsMock.mockImplementation(async (id) => {
      if (id === 1) {
        throw new Error("settings error");
      }
      return makeSettings(2, { issueSourceMode: "remote" });
    });
    getStatusMock.mockRejectedValue(new Error("status error"));

    const { result } = renderHook(() =>
      useAllProjectsIssueSync({
        enabled: true,
        autoSyncEnabled: false,
        projectIds: [1, 2],
        loadProjectIssueSourceSettings: getSettingsMock,
      }),
    );

    await flushMicrotasks();
    expect(result.current.hasSyncableProjects).toBe(true);
    expect(result.current.status).toBeNull();

    // PROJECT_LIST_CHANGED_EVENT 到来后，项目 2 变成 local -> toolbar 消失
    getSettingsMock.mockResolvedValue(
      makeSettings(2, { issueSourceMode: "local" }),
    );
    const projectListener = eventHandlers.get(PROJECT_LIST_CHANGED_EVENT);
    expect(projectListener).toBeDefined();

    await act(async () => {
      projectListener?.({
        payload: { projectId: 2, reason: "issue_source_settings" },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.hasSyncableProjects).toBe(false);

    // ISSUE_SYNC_CHANGED_EVENT 非法 payload 与非可见远端项目不触发状态读取
    getStatusMock.mockClear();
    const syncListener = eventHandlers.get(ISSUE_SYNC_CHANGED_EVENT);
    await act(async () => {
      syncListener?.({ payload: { projectId: "bad" } });
      syncListener?.({ payload: { projectId: 2, outcome: "synced" } });
      await Promise.resolve();
    });
    expect(getStatusMock).not.toHaveBeenCalled();

    // PROJECT_LIST_CHANGED_EVENT 后项目 2 再次变为 remote，随后状态正常恢复
    const validStatus: IssueSyncStatus = {
      lastSyncedAt: 9_999,
      syncError: null,
    };
    getSettingsMock.mockResolvedValue(
      makeSettings(2, { issueSourceMode: "remote" }),
    );
    getStatusMock.mockResolvedValue(validStatus);
    await act(async () => {
      projectListener?.({
        payload: { projectId: 2, reason: "issue_source_settings" },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.hasSyncableProjects).toBe(true);
    expect(result.current.status).toEqual(validStatus);
  });

  it("覆盖无平台字段跳过、全本地/全 skipped 调用、未设返回值兜底与状态回读及拒绝态在途切离", async () => {
    // 1. 远端项目 1 无 provider（null），项目 2 为 gitlab -> 聚合出 gitlab；纯 local 时 runSync 返回 skipped
    getSettingsMock.mockImplementation(async (id) =>
      makeSettings(id, { issueSourceMode: "local" }),
    );
    const { result, rerender } = renderHook(
      ({ enabled, projectIds }: { enabled: boolean; projectIds: number[] }) =>
        useAllProjectsIssueSync({
          enabled,
          autoSyncEnabled: false,
          projectIds,
          loadProjectIssueSourceSettings: getSettingsMock,
        }),
      { initialProps: { enabled: true, projectIds: [1] } },
    );
    await flushMicrotasks();

    let emptyOutcome: AutoSyncResult | undefined;
    await act(async () => {
      emptyOutcome = await result.current.runSync();
    });
    expect(emptyOutcome).toBe("skipped");
    expect(syncMock).not.toHaveBeenCalled();

    // 切入含 provider=null + gitlab 的项目组合，同时测 status 乱序加载丢弃过期结果
    getSettingsMock.mockImplementation(async (id) =>
      id === 1
        ? makeSettings(1, {
            issueSourceMode: "remote",
            connection: { provider: null },
          })
        : makeSettings(2, {
            issueSourceMode: "mixed",
            connection: { provider: "gitlab" },
          }),
    );
    let resolveSlowStatus: (val: IssueSyncStatus) => void = () => undefined;
    getStatusMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSlowStatus = resolve;
        }),
    );

    rerender({ enabled: true, projectIds: [1, 2] });
    await flushMicrotasks();
    expect(result.current.provider).toBe("gitlab");

    // 切离后慢 status 回包被丢弃
    rerender({ enabled: false, projectIds: [1, 2] });
    await act(async () => {
      resolveSlowStatus({ lastSyncedAt: 123_456, syncError: null });
      await Promise.resolve();
    });
    expect(result.current.status).toBeNull();

    // 2. sync 返回 skipped 与 undefined 兜底
    getStatusMock.mockReset().mockResolvedValue({
      lastSyncedAt: 8_888,
      syncError: null,
    });
    rerender({ enabled: true, projectIds: [2] });
    await flushMicrotasks();

    syncMock.mockResolvedValueOnce({ outcome: "skipped" });
    let skippedOutcome: AutoSyncResult | undefined;
    await act(async () => {
      skippedOutcome = await result.current.runSync();
    });
    expect(skippedOutcome).toBe("skipped");

    syncMock.mockResolvedValueOnce(undefined as never);
    let undefinedOutcome: AutoSyncResult | undefined;
    await act(async () => {
      undefinedOutcome = await result.current.runSync();
    });
    expect(undefinedOutcome).toBe("failed");
    expect(result.current.status?.syncError).toBe("cache_failed");

    // 3. sync 抛出错误且在途期间 enabled 变为 false -> 返回 skipped
    let rejectSync: (err: Error) => void = () => undefined;
    syncMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectSync = reject;
        }),
    );
    let rejectedPromise: Promise<AutoSyncResult> | undefined;
    act(() => {
      rejectedPromise = result.current.runSync();
    });
    rerender({ enabled: false, projectIds: [2] });
    let rejectedAfterDisable: AutoSyncResult | undefined;
    await act(async () => {
      rejectSync(new Error("late failure"));
      rejectedAfterDisable = await rejectedPromise;
    });
    expect(rejectedAfterDisable).toBe("skipped");

    // 4. sync 完成后在 fetchAndStoreStatuses 阶段等待期间切走 -> 返回 skipped
    rerender({ enabled: true, projectIds: [2] });
    await flushMicrotasks();
    syncMock.mockResolvedValueOnce({ outcome: "synced" });
    let resolveTrailingStatus: (val: IssueSyncStatus) => void = () => undefined;
    getStatusMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTrailingStatus = resolve;
        }),
    );
    let trailingPromise: Promise<AutoSyncResult> | undefined;
    await act(async () => {
      trailingPromise = result.current.runSync();
      await Promise.resolve();
    });
    rerender({ enabled: false, projectIds: [2] });
    let trailingOutcome: AutoSyncResult | undefined;
    await act(async () => {
      resolveTrailingStatus({ lastSyncedAt: 9_999, syncError: null });
      trailingOutcome = await trailingPromise;
    });
    expect(trailingOutcome).toBe("skipped");
  });

  it("在途同步期间切离再回切同一 scope 时重置 syncing 且旧同步落地后可立即发起新同步", async () => {
    getSettingsMock.mockResolvedValue(
      makeSettings(1, { issueSourceMode: "remote" }),
    );
    let resolveFirstSync: (val: { outcome: "synced" }) => void = () =>
      undefined;
    syncMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstSync = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ enabled, projectIds }: { enabled: boolean; projectIds: number[] }) =>
        useAllProjectsIssueSync({
          enabled,
          autoSyncEnabled: false,
          projectIds,
          loadProjectIssueSourceSettings: getSettingsMock,
        }),
      { initialProps: { enabled: true, projectIds: [1] } },
    );

    await flushMicrotasks();

    let firstPromise: Promise<AutoSyncResult> | undefined;
    act(() => {
      firstPromise = result.current.runSync();
    });
    expect(result.current.syncing).toBe(true);

    // 切离后立即回切相同 projectIds，旧同步仍在途时 syncing 也不得卡死为 true
    rerender({ enabled: false, projectIds: [1] });
    expect(result.current.syncing).toBe(false);

    rerender({ enabled: true, projectIds: [1] });
    expect(result.current.syncing).toBe(false);
    await flushMicrotasks();
    expect(result.current.syncing).toBe(false);

    // 旧同步最终落地返回 skipped 且不卡死 syncing
    let firstOutcome: AutoSyncResult | undefined;
    await act(async () => {
      resolveFirstSync({ outcome: "synced" });
      firstOutcome = await firstPromise;
    });
    expect(firstOutcome).toBe("skipped");
    expect(result.current.syncing).toBe(false);

    // 切回后可立即发起新一轮同步并完整跑完
    let resolveSecondSync: (val: { outcome: "synced" }) => void = () =>
      undefined;
    syncMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecondSync = resolve;
        }),
    );
    let secondPromise: Promise<AutoSyncResult> | undefined;
    act(() => {
      secondPromise = result.current.runSync();
    });
    expect(result.current.syncing).toBe(true);

    let secondOutcome: AutoSyncResult | undefined;
    await act(async () => {
      resolveSecondSync({ outcome: "synced" });
      secondOutcome = await secondPromise;
    });
    expect(secondOutcome).toBe("synced");
    expect(result.current.syncing).toBe(false);
    expect(syncMock).toHaveBeenCalledTimes(2);
  });

  it("同 epoch 内触发 PROJECT_LIST_CHANGED_EVENT 时丢弃先发后至的旧 metadata 结果", async () => {
    let resolveSlowSettings: (
      val: AllProjectsIssueSourceSettings,
    ) => void = () => undefined;
    getSettingsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowSettings = resolve;
        }),
    );

    const { result } = renderHook(() =>
      useAllProjectsIssueSync({
        enabled: true,
        autoSyncEnabled: false,
        projectIds: [1],
        loadProjectIssueSourceSettings: getSettingsMock,
      }),
    );

    await flushMicrotasks();
    expect(getSettingsMock).toHaveBeenCalledTimes(1);

    // 同 epoch 下触发 PROJECT_LIST_CHANGED_EVENT，第二次配置先快返回 github 远端配置
    getSettingsMock.mockResolvedValue(
      makeSettings(1, {
        issueSourceMode: "remote",
        connection: { provider: "github" },
      }),
    );
    const freshStatus: IssueSyncStatus = {
      lastSyncedAt: 9_000,
      syncError: null,
    };
    getStatusMock.mockResolvedValue(freshStatus);

    const projectListener = eventHandlers.get(PROJECT_LIST_CHANGED_EVENT);
    expect(projectListener).toBeDefined();
    await act(async () => {
      projectListener?.({
        payload: { projectId: 1, reason: "issue_source_settings" },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.hasSyncableProjects).toBe(true);
    expect(result.current.provider).toBe("github");
    expect(result.current.status).toEqual(freshStatus);

    // 第一次慢配置（无远端/gitlab）随后落地，不得回滚覆盖第二次新结果
    await act(async () => {
      resolveSlowSettings(
        makeSettings(1, {
          issueSourceMode: "local",
          connection: { provider: "gitlab" },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.hasSyncableProjects).toBe(true);
    expect(result.current.provider).toBe("github");
    expect(result.current.status).toEqual(freshStatus);
  });

  it("同 epoch 内触发 ISSUE_SYNC_CHANGED_EVENT 时丢弃先发后至的旧 status 结果", async () => {
    getSettingsMock.mockResolvedValue(
      makeSettings(1, { issueSourceMode: "remote" }),
    );
    let resolveSlowStatus: (val: IssueSyncStatus) => void = () => undefined;
    getStatusMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowStatus = resolve;
        }),
    );

    const { result } = renderHook(() =>
      useAllProjectsIssueSync({
        enabled: true,
        autoSyncEnabled: false,
        projectIds: [1],
        loadProjectIssueSourceSettings: getSettingsMock,
      }),
    );

    // 等待 metadata 提交及 syncableIdsRef / 事件监听就绪，同时第一次 status 仍在挂起
    await flushMicrotasks();
    expect(result.current.hasSyncableProjects).toBe(true);
    expect(getStatusMock).toHaveBeenCalledTimes(1);

    // 同 epoch 下触发 ISSUE_SYNC_CHANGED_EVENT，第二次状态读取先快返回最新时间戳并清空错误
    const latestStatus: IssueSyncStatus = {
      lastSyncedAt: 20_000,
      syncError: null,
    };
    getStatusMock.mockResolvedValue(latestStatus);
    const syncListener = eventHandlers.get(ISSUE_SYNC_CHANGED_EVENT);
    expect(syncListener).toBeDefined();
    await act(async () => {
      syncListener?.({ payload: { projectId: 1, outcome: "synced" } });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.status).toEqual(latestStatus);

    // 第一次慢状态读取随后返回旧时间与错误，不得覆盖第二次最新状态
    await act(async () => {
      resolveSlowStatus({
        lastSyncedAt: 1_000,
        syncError: "cache_failed",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.status).toEqual(latestStatus);
  });

  it("元数据、状态与同步均受有界并发上限 4 约束且并行启动多项目", async () => {
    const projectIds = [1, 2, 3, 4, 5, 6];
    const settingsDeferreds = new Map<
      number,
      ReturnType<typeof createDeferred<AllProjectsIssueSourceSettings>>
    >();
    const statusDeferreds = new Map<
      number,
      ReturnType<typeof createDeferred<IssueSyncStatus>>
    >();
    const syncDeferreds = new Map<
      number,
      ReturnType<typeof createDeferred<{ outcome: "synced" }>>
    >();

    let settingsInFlight = 0;
    let settingsMaxInFlight = 0;
    getSettingsMock.mockImplementation((id) => {
      settingsInFlight += 1;
      settingsMaxInFlight = Math.max(settingsMaxInFlight, settingsInFlight);
      const deferred = createDeferred<AllProjectsIssueSourceSettings>();
      settingsDeferreds.set(id, deferred);
      return deferred.promise.finally(() => {
        settingsInFlight -= 1;
      });
    });

    let statusInFlight = 0;
    let statusMaxInFlight = 0;
    getStatusMock.mockImplementation((id) => {
      statusInFlight += 1;
      statusMaxInFlight = Math.max(statusMaxInFlight, statusInFlight);
      const deferred = createDeferred<IssueSyncStatus>();
      statusDeferreds.set(id, deferred);
      return deferred.promise.finally(() => {
        statusInFlight -= 1;
      });
    });

    let syncInFlight = 0;
    let syncMaxInFlight = 0;
    syncMock.mockImplementation((id) => {
      syncInFlight += 1;
      syncMaxInFlight = Math.max(syncMaxInFlight, syncInFlight);
      const deferred = createDeferred<{ outcome: "synced" }>();
      syncDeferreds.set(id, deferred);
      return deferred.promise.finally(() => {
        syncInFlight -= 1;
      });
    });

    const { result } = renderHook(() =>
      useAllProjectsIssueSync({
        enabled: true,
        autoSyncEnabled: false,
        projectIds,
        loadProjectIssueSourceSettings: getSettingsMock,
      }),
    );

    expect(getSettingsMock).toHaveBeenCalledTimes(4);
    expect(settingsMaxInFlight).toBe(4);

    await act(async () => {
      settingsDeferreds
        .get(1)
        ?.resolve(makeSettings(1, { issueSourceMode: "remote" }));
    });
    await waitFor(() => {
      expect(getSettingsMock).toHaveBeenCalledTimes(5);
    });

    await act(async () => {
      settingsDeferreds
        .get(2)
        ?.resolve(makeSettings(2, { issueSourceMode: "remote" }));
    });
    await waitFor(() => {
      expect(getSettingsMock).toHaveBeenCalledTimes(6);
    });

    await act(async () => {
      for (const id of [3, 4, 5, 6]) {
        settingsDeferreds
          .get(id)
          ?.resolve(makeSettings(id, { issueSourceMode: "remote" }));
      }
    });
    await waitFor(() => {
      expect(getStatusMock).toHaveBeenCalledTimes(4);
    });
    expect(settingsMaxInFlight).toBe(4);
    expect(statusMaxInFlight).toBe(4);

    await act(async () => {
      statusDeferreds.get(1)?.resolve({ lastSyncedAt: 100, syncError: null });
    });
    await waitFor(() => {
      expect(getStatusMock).toHaveBeenCalledTimes(5);
    });

    await act(async () => {
      statusDeferreds.get(2)?.resolve({ lastSyncedAt: 200, syncError: null });
    });
    await waitFor(() => {
      expect(getStatusMock).toHaveBeenCalledTimes(6);
    });

    await act(async () => {
      for (const id of [3, 4, 5, 6]) {
        statusDeferreds
          .get(id)
          ?.resolve({ lastSyncedAt: id * 100, syncError: null });
      }
    });
    await waitFor(() => {
      expect(result.current.status?.lastSyncedAt).toBe(600);
    });
    expect(statusMaxInFlight).toBe(4);

    // runSync 同样受并发 4 约束
    getStatusMock.mockReset().mockResolvedValue({
      lastSyncedAt: 999,
      syncError: null,
    });
    let syncPromise: Promise<AutoSyncResult> | undefined;
    act(() => {
      syncPromise = result.current.runSync();
    });
    expect(syncMock).toHaveBeenCalledTimes(4);
    expect(syncMaxInFlight).toBe(4);

    await act(async () => {
      syncDeferreds.get(1)?.resolve({ outcome: "synced" });
    });
    await waitFor(() => {
      expect(syncMock).toHaveBeenCalledTimes(5);
    });

    await act(async () => {
      syncDeferreds.get(2)?.resolve({ outcome: "synced" });
    });
    await waitFor(() => {
      expect(syncMock).toHaveBeenCalledTimes(6);
    });

    let outcome: AutoSyncResult | undefined;
    await act(async () => {
      for (const id of [3, 4, 5, 6]) {
        syncDeferreds.get(id)?.resolve({ outcome: "synced" });
      }
      outcome = await syncPromise;
    });
    expect(syncMaxInFlight).toBe(4);
    expect(outcome).toBe("synced");
  });

  it("scopeEpoch 变化后停止启动队列中剩余项目并丢弃在途结果", async () => {
    const projectIds = [1, 2, 3, 4, 5, 6];
    const settingsDeferreds = new Map<
      number,
      ReturnType<typeof createDeferred<AllProjectsIssueSourceSettings>>
    >();
    getSettingsMock.mockImplementation((id) => {
      const deferred = createDeferred<AllProjectsIssueSourceSettings>();
      settingsDeferreds.set(id, deferred);
      return deferred.promise;
    });

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useAllProjectsIssueSync({
          enabled,
          autoSyncEnabled: false,
          projectIds,
          loadProjectIssueSourceSettings: getSettingsMock,
        }),
      { initialProps: { enabled: true } },
    );

    expect(getSettingsMock).toHaveBeenCalledTimes(4);
    rerender({ enabled: false });

    await act(async () => {
      for (const id of [1, 2, 3, 4]) {
        settingsDeferreds
          .get(id)
          ?.resolve(makeSettings(id, { issueSourceMode: "remote" }));
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getSettingsMock).toHaveBeenCalledTimes(4);
    expect(result.current.hasSyncableProjects).toBe(false);

    // 再测 status 与 runSync 在 >4 项目中切离时不启动第 5、6 项
    getSettingsMock.mockImplementation(async (id) =>
      makeSettings(id, { issueSourceMode: "remote" }),
    );
    const statusDeferreds = new Map<
      number,
      ReturnType<typeof createDeferred<IssueSyncStatus>>
    >();
    getStatusMock.mockImplementation((id) => {
      const deferred = createDeferred<IssueSyncStatus>();
      statusDeferreds.set(id, deferred);
      return deferred.promise;
    });

    rerender({ enabled: true });
    await flushMicrotasks();
    expect(getStatusMock).toHaveBeenCalledTimes(4);

    rerender({ enabled: false });
    await act(async () => {
      for (const id of [1, 2, 3, 4]) {
        statusDeferreds
          .get(id)
          ?.resolve({ lastSyncedAt: 100, syncError: null });
      }
      await Promise.resolve();
    });
    expect(getStatusMock).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBeNull();

    getStatusMock.mockResolvedValue({ lastSyncedAt: 100, syncError: null });
    const syncDeferreds = new Map<
      number,
      ReturnType<typeof createDeferred<{ outcome: "synced" }>>
    >();
    syncMock.mockImplementation((id) => {
      const deferred = createDeferred<{ outcome: "synced" }>();
      syncDeferreds.set(id, deferred);
      return deferred.promise;
    });

    rerender({ enabled: true });
    await flushMicrotasks();
    getStatusMock.mockClear();

    let syncPromise: Promise<AutoSyncResult> | undefined;
    act(() => {
      syncPromise = result.current.runSync();
    });
    expect(syncMock).toHaveBeenCalledTimes(4);

    rerender({ enabled: false });
    let outcome: AutoSyncResult | undefined;
    await act(async () => {
      for (const id of [1, 2, 3, 4]) {
        syncDeferreds.get(id)?.resolve({ outcome: "synced" });
      }
      outcome = await syncPromise;
    });
    expect(syncMock).toHaveBeenCalledTimes(4);
    expect(getStatusMock).not.toHaveBeenCalled();
    expect(outcome).toBe("skipped");
  });

  it("高并发乱序完成时 credential_expired 优先于先返回的 cache_failed（含 status 聚合）", async () => {
    getSettingsMock.mockImplementation(async (id) =>
      makeSettings(id, { issueSourceMode: "remote" }),
    );
    const syncDeferreds = new Map<
      number,
      ReturnType<
        typeof createDeferred<{
          outcome: "synced" | "cache_failed" | "credential_expired";
        }>
      >
    >();
    syncMock.mockImplementation((id) => {
      const deferred = createDeferred<{
        outcome: "synced" | "cache_failed" | "credential_expired";
      }>();
      syncDeferreds.set(id, deferred);
      return deferred.promise;
    });
    getStatusMock.mockImplementation(async (id) => {
      if (id === 2) {
        return { lastSyncedAt: 100, syncError: "cache_failed" };
      }
      return { lastSyncedAt: null, syncError: null };
    });

    const { result, rerender } = renderHook(
      ({ projectIds }: { projectIds: number[] }) =>
        useAllProjectsIssueSync({
          enabled: true,
          autoSyncEnabled: false,
          projectIds,
          loadProjectIssueSourceSettings: getSettingsMock,
        }),
      { initialProps: { projectIds: [1, 2, 3] } },
    );

    await flushMicrotasks();

    let runPromise: Promise<AutoSyncResult> | undefined;
    act(() => {
      runPromise = result.current.runSync();
    });

    // index 1 (project 2) 先完成 cache_failed，index 2 (project 3) 后完成 credential_expired
    await act(async () => {
      syncDeferreds.get(2)?.resolve({ outcome: "cache_failed" });
      await Promise.resolve();
      syncDeferreds.get(3)?.resolve({ outcome: "credential_expired" });
      await Promise.resolve();
      syncDeferreds.get(1)?.resolve({ outcome: "synced" });
    });

    const outcome = await runPromise;
    expect(outcome).toBe("failed");
    expect(result.current.status?.syncError).toBe("credential_expired");

    // 初始加载阶段（fallbackError 为 null）若较低索引 status 为 cache_failed、较高索引为 credential_expired，仍优先取 credential_expired
    getStatusMock.mockImplementation(async (id) => {
      if (id === 1) {
        return { lastSyncedAt: 100, syncError: "cache_failed" };
      }
      return { lastSyncedAt: 200, syncError: "credential_expired" };
    });
    rerender({ projectIds: [1, 2] });
    await flushMicrotasks();
    expect(result.current.status).toEqual({
      lastSyncedAt: 200,
      syncError: "credential_expired",
    });
  });
});
