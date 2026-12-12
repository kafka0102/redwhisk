import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getIssueBoardStageSettings,
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
  type IssueBoardStageSettingsChangedEvent,
  type IssueBoardStageSettingsRecord,
  updateIssueBoardStageSettings,
} from "./issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "./issue-stages";
import { useIssueBoardStageSettings } from "./use-issue-board-stage-settings";

const eventMocks = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, handler: (event: { payload: unknown }) => void) => {
      const set =
        eventMocks.listeners.get(eventName) ??
        new Set<(event: { payload: unknown }) => void>();
      set.add(handler);
      eventMocks.listeners.set(eventName, set);
      return Promise.resolve(() => {
        set.delete(handler);
      });
    },
  ),
}));

vi.mock("./issue-board-stage-commands", () => ({
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT:
    "issue-board-stage-settings-changed",
  getIssueBoardStageSettings: vi.fn(),
  updateIssueBoardStageSettings: vi.fn(),
}));

const getSettingsMock = vi.mocked(getIssueBoardStageSettings);
const updateSettingsMock = vi.mocked(updateIssueBoardStageSettings);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function emitBoardStageEvent(payload: unknown) {
  for (const handler of Array.from(
    eventMocks.listeners.get(ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT) ?? [],
  )) {
    handler({ payload });
  }
}

describe("useIssueBoardStageSettings", () => {
  beforeEach(() => {
    eventMocks.listeners.clear();
    getSettingsMock.mockReset();
    updateSettingsMock.mockReset();
  });

  it("初始加载设置、响应合法事件并忽略畸形事件与过期初始响应", async () => {
    const initialDeferred = createDeferred<IssueBoardStageSettingsRecord>();
    getSettingsMock.mockReturnValueOnce(initialDeferred.promise);

    const { result } = renderHook(() => useIssueBoardStageSettings());
    expect(result.current.isLoading).toBe(true);
    expect(result.current.settings).toEqual(DEFAULT_ISSUE_BOARD_STAGE_SETTINGS);

    const eventSettings: IssueBoardStageSettingsRecord = {
      enablePlanningStage: false,
      enableBlockedStage: true,
      enableCancelledStage: false,
      planningCount: 0,
      blockedCount: 2,
      cancelledCount: 3,
    };
    const validEvent: IssueBoardStageSettingsChangedEvent = {
      settings: eventSettings,
      migratedIssueCount: 1,
      affectedProjectIds: [1],
    };

    act(() => {
      emitBoardStageEvent({ invalid: true });
      emitBoardStageEvent(null);
      emitBoardStageEvent("not-object");
      emitBoardStageEvent(["not-object"]);
      emitBoardStageEvent({
        settings: "bad-settings",
        migratedIssueCount: 0,
        affectedProjectIds: [],
      });
      emitBoardStageEvent({
        settings: {
          enablePlanningStage: "yes",
          enableBlockedStage: true,
          enableCancelledStage: true,
          planningCount: 0,
          blockedCount: 0,
          cancelledCount: 0,
        },
        migratedIssueCount: 0,
        affectedProjectIds: [],
      });
      emitBoardStageEvent(validEvent);
    });

    expect(result.current.settings).toEqual(eventSettings);

    await act(async () => {
      initialDeferred.resolve({
        enablePlanningStage: true,
        enableBlockedStage: true,
        enableCancelledStage: true,
        planningCount: 99,
        blockedCount: 99,
        cancelledCount: 99,
      });
      await Promise.resolve();
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.settings).toEqual(eventSettings);
  });

  it("初始加载失败时回退默认设置并暴露 error", async () => {
    getSettingsMock.mockRejectedValueOnce({
      code: "SETTINGS_PERSISTENCE_FAILED",
      message: "读取失败",
    });

    const { result } = renderHook(() => useIssueBoardStageSettings());
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.settings).toEqual(DEFAULT_ISSUE_BOARD_STAGE_SETTINGS);
    expect(result.current.error?.code).toBe("SETTINGS_PERSISTENCE_FAILED");
  });

  it("保存期间拦截重复并发请求并在失败时保留原状态与错误，卸载后清理监听", async () => {
    const initial: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    };
    getSettingsMock.mockResolvedValueOnce(initial);

    const saveDeferred = createDeferred<IssueBoardStageSettingsRecord>();
    updateSettingsMock.mockReturnValueOnce(saveDeferred.promise);

    const { result, unmount } = renderHook(() => useIssueBoardStageSettings());
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    let firstPromise!: Promise<IssueBoardStageSettingsRecord | null>;
    let secondPromise!: Promise<IssueBoardStageSettingsRecord | null>;
    act(() => {
      firstPromise = result.current.saveSettings({
        enablePlanningStage: false,
        enableBlockedStage: true,
        enableCancelledStage: true,
        confirmMigrateToBacklog: false,
      });
      secondPromise = result.current.saveSettings({
        enablePlanningStage: false,
        enableBlockedStage: false,
        enableCancelledStage: true,
        confirmMigrateToBacklog: false,
      });
    });

    expect(result.current.isSaving).toBe(true);
    expect(updateSettingsMock).toHaveBeenCalledTimes(1);
    expect(await secondPromise).toBeNull();

    await act(async () => {
      saveDeferred.reject({
        code: "SETTINGS_VALIDATION_FAILED",
        reason: "stageMigrationConfirmationRequired",
        message: "需要确认迁移",
      });
      expect(await firstPromise).toBeNull();
    });

    expect(result.current.isSaving).toBe(false);
    expect(result.current.settings).toEqual(initial);
    expect(result.current.error?.reason).toBe(
      "stageMigrationConfirmationRequired",
    );

    unmount();
    expect(
      eventMocks.listeners.get(ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT)
        ?.size ?? 0,
    ).toBe(0);
  });

  it("保存成功时更新设置并在卸载后忽略迟到的异步响应", async () => {
    const initial: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    };
    const nextSettings: IssueBoardStageSettingsRecord = {
      enablePlanningStage: false,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    };
    getSettingsMock.mockResolvedValueOnce(initial);
    updateSettingsMock.mockResolvedValueOnce(nextSettings);

    const { result, unmount } = renderHook(() => useIssueBoardStageSettings());
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      const saved = await result.current.saveSettings({
        enablePlanningStage: false,
        enableBlockedStage: true,
        enableCancelledStage: true,
        confirmMigrateToBacklog: false,
      });
      expect(saved).toEqual(nextSettings);
    });
    expect(result.current.settings).toEqual(nextSettings);
    expect(result.current.error).toBeNull();

    unmount();

    const lateLoad = createDeferred<IssueBoardStageSettingsRecord>();
    const lateFail = createDeferred<IssueBoardStageSettingsRecord>();
    getSettingsMock.mockReturnValueOnce(lateLoad.promise);
    const second = renderHook(() => useIssueBoardStageSettings());
    second.unmount();
    await act(async () => {
      lateLoad.resolve(initial);
      await Promise.resolve();
    });

    getSettingsMock.mockReturnValueOnce(lateFail.promise);
    const third = renderHook(() => useIssueBoardStageSettings());
    third.unmount();
    await act(async () => {
      lateFail.reject(new Error("late failure"));
      await Promise.resolve();
    });

    getSettingsMock.mockResolvedValueOnce(initial);
    const saveAfterUnmount = createDeferred<IssueBoardStageSettingsRecord>();
    updateSettingsMock.mockReturnValueOnce(saveAfterUnmount.promise);
    const fourth = renderHook(() => useIssueBoardStageSettings());
    await waitFor(() => {
      expect(fourth.result.current.isLoading).toBe(false);
    });
    let lateSavePromise!: Promise<IssueBoardStageSettingsRecord | null>;
    act(() => {
      lateSavePromise = fourth.result.current.saveSettings({
        enablePlanningStage: false,
        enableBlockedStage: true,
        enableCancelledStage: true,
        confirmMigrateToBacklog: false,
      });
    });
    fourth.unmount();
    await act(async () => {
      saveAfterUnmount.resolve(nextSettings);
      expect(await lateSavePromise).toEqual(nextSettings);
    });

    getSettingsMock.mockResolvedValueOnce(initial);
    const failAfterUnmount = createDeferred<IssueBoardStageSettingsRecord>();
    updateSettingsMock.mockReturnValueOnce(failAfterUnmount.promise);
    const fifth = renderHook(() => useIssueBoardStageSettings());
    await waitFor(() => {
      expect(fifth.result.current.isLoading).toBe(false);
    });
    let lateFailSavePromise!: Promise<IssueBoardStageSettingsRecord | null>;
    act(() => {
      lateFailSavePromise = fifth.result.current.saveSettings({
        enablePlanningStage: false,
        enableBlockedStage: true,
        enableCancelledStage: true,
        confirmMigrateToBacklog: false,
      });
    });
    fifth.unmount();
    await act(async () => {
      failAfterUnmount.reject(new Error("late save error"));
      expect(await lateFailSavePromise).toBeNull();
    });
  });

  it("初始加载返回非对象或字段缺失时保留默认 7 阶段配置而不覆写为 undefined", async () => {
    getSettingsMock.mockResolvedValueOnce(
      undefined as unknown as IssueBoardStageSettingsRecord,
    );

    const { result } = renderHook(() => useIssueBoardStageSettings());
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.settings).toEqual(DEFAULT_ISSUE_BOARD_STAGE_SETTINGS);
    expect(result.current.error).toBeNull();
  });
});
