import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  UserProfileChangedEvent,
  UserProfileRecord,
} from "../commands/user-profile-commands";

const mockState = vi.hoisted(() => ({
  listeners: new Map<
    string,
    Set<(event: { payload: UserProfileChangedEvent }) => void>
  >(),
  unlistenSpy: vi.fn(),
  listenMock: vi.fn(),
  getUserProfileMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => mockState.listenMock(...args),
}));

vi.mock("../commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: (...args: unknown[]) => mockState.getUserProfileMock(...args),
  updateUserProfile: vi.fn(),
}));

import { USER_PROFILE_CHANGED_EVENT } from "../commands/user-profile-commands";
import {
  publishUserProfileAvatar,
  resetUserProfileAvatarStoreForTests,
  useUserProfileAvatar,
} from "./use-user-profile-avatar";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function emitUserProfileChanged(payload: UserProfileChangedEvent): void {
  const handlers = mockState.listeners.get(USER_PROFILE_CHANGED_EVENT);
  if (!handlers) {
    return;
  }
  for (const handler of Array.from(handlers)) {
    handler({ payload });
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useUserProfileAvatar", () => {
  beforeEach(() => {
    resetUserProfileAvatarStoreForTests();
    mockState.listeners.clear();
    mockState.unlistenSpy.mockReset();
    mockState.listenMock.mockReset();
    mockState.getUserProfileMock.mockReset();
    mockState.listenMock.mockImplementation(
      (
        eventName: string,
        handler: (event: { payload: UserProfileChangedEvent }) => void,
      ) => {
        const set =
          mockState.listeners.get(eventName) ??
          new Set<(event: { payload: UserProfileChangedEvent }) => void>();
        set.add(handler);
        mockState.listeners.set(eventName, set);
        return Promise.resolve(() => {
          mockState.unlistenSpy(eventName);
          set.delete(handler);
        });
      },
    );
  });

  afterEach(() => {
    resetUserProfileAvatarStoreForTests();
  });

  it("normalizes empty, whitespace-only, null, and padded avatarPath values", async () => {
    mockState.getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: "   ",
    });

    const { result } = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(result.current).toBeNull();

    act(() => {
      publishUserProfileAvatar("  /Users/alice/avatars/profile-1.png  ");
    });
    expect(result.current).toBe("/Users/alice/avatars/profile-1.png");

    act(() => {
      publishUserProfileAvatar("");
    });
    expect(result.current).toBeNull();

    act(() => {
      publishUserProfileAvatar("/Users/alice/avatars/profile-2.png");
    });
    expect(result.current).toBe("/Users/alice/avatars/profile-2.png");

    act(() => {
      publishUserProfileAvatar(null);
    });
    expect(result.current).toBeNull();
  });

  it("deduplicates concurrent mounts to a single getUserProfile and listen, and unlistens only when count reaches 0", async () => {
    mockState.getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-10-1.png",
    });

    const first = renderHook(() => useUserProfileAvatar());
    const second = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();

    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);
    expect(mockState.listenMock).toHaveBeenCalledTimes(1);
    expect(mockState.listenMock).toHaveBeenCalledWith(
      USER_PROFILE_CHANGED_EVENT,
      expect.any(Function),
    );
    expect(first.result.current).toBe("/Users/alice/avatars/profile-10-1.png");
    expect(second.result.current).toBe("/Users/alice/avatars/profile-10-1.png");

    first.unmount();
    expect(mockState.unlistenSpy).not.toHaveBeenCalled();

    // 仍有存活消费者期间新增消费者（1 -> 2），不重复请求或订阅
    const third = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);
    expect(mockState.listenMock).toHaveBeenCalledTimes(1);
    expect(third.result.current).toBe("/Users/alice/avatars/profile-10-1.png");

    second.unmount();
    expect(mockState.unlistenSpy).not.toHaveBeenCalled();

    third.unmount();
    expect(mockState.unlistenSpy).toHaveBeenCalledTimes(1);
    expect(mockState.unlistenSpy).toHaveBeenCalledWith(
      USER_PROFILE_CHANGED_EVENT,
    );
  });

  it("prevents slow getUserProfile resolution from overwriting newer user-profile-changed event", async () => {
    const deferred = createDeferred<UserProfileRecord>();
    mockState.getUserProfileMock.mockReturnValueOnce(deferred.promise);

    const { result } = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();

    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-new.png",
      });
    });
    expect(result.current).toBe("/Users/alice/avatars/profile-new.png");

    await act(async () => {
      deferred.resolve({
        id: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-stale.png",
      });
      await Promise.resolve();
    });

    expect(result.current).toBe("/Users/alice/avatars/profile-new.png");
  });

  it("prevents slow getUserProfile resolution from overwriting newer publishUserProfileAvatar including null", async () => {
    const deferred = createDeferred<UserProfileRecord>();
    mockState.getUserProfileMock.mockReturnValueOnce(deferred.promise);

    const { result } = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();

    act(() => {
      publishUserProfileAvatar(null);
    });
    expect(result.current).toBeNull();

    await act(async () => {
      deferred.resolve({
        id: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-stale.png",
      });
      await Promise.resolve();
    });

    expect(result.current).toBeNull();
  });

  it("degrades silently to null on reject, unmocked undefined return, or sync throw, and recovers on remount", async () => {
    mockState.getUserProfileMock.mockReturnValueOnce(undefined);
    const first = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(first.result.current).toBeNull();
    first.unmount();

    mockState.getUserProfileMock.mockImplementationOnce(() => {
      throw new Error("not mocked");
    });
    const second = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(second.result.current).toBeNull();
    second.unmount();

    mockState.getUserProfileMock.mockRejectedValueOnce(new Error("db offline"));
    const third = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(third.result.current).toBeNull();
    third.unmount();

    mockState.getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-recovered.png",
    });
    const fourth = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(fourth.result.current).toBe(
      "/Users/alice/avatars/profile-recovered.png",
    );
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(4);
    fourth.unmount();
  });

  it("handles duplicate, varying sequence, and reconnect user-profile-changed events safely", async () => {
    mockState.getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-1.png",
    });

    const first = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(first.result.current).toBe("/Users/alice/avatars/profile-1.png");

    // 重复同值事件与连续变化事件均不报错且保持最新结果
    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-1.png",
      });
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-2.png",
      });
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-3.png",
      });
    });
    expect(first.result.current).toBe("/Users/alice/avatars/profile-3.png");

    // 异常空 payload 事件安全降级为 null 而不抛错
    act(() => {
      emitUserProfileChanged(undefined as unknown as UserProfileChangedEvent);
    });
    expect(first.result.current).toBeNull();

    // 全卸载断开后重挂：重新拉取最新档案、重新订阅并在重连后继续接收事件
    first.unmount();
    expect(mockState.unlistenSpy).toHaveBeenCalledTimes(1);

    mockState.getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-reconnected.png",
    });

    const reconnected = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(mockState.listenMock).toHaveBeenCalledTimes(2);
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(2);
    expect(reconnected.result.current).toBe(
      "/Users/alice/avatars/profile-reconnected.png",
    );

    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-4.png",
      });
    });
    expect(reconnected.result.current).toBe(
      "/Users/alice/avatars/profile-4.png",
    );
    reconnected.unmount();
  });

  it("invalidates stale in-flight getUserProfile across full unmount so late resolve or reject neither overwrites state nor clears new inFlight", async () => {
    const staleBeforeDisconnect = createDeferred<UserProfileRecord>();
    const freshAfterReconnect = createDeferred<UserProfileRecord>();
    mockState.getUserProfileMock
      .mockReturnValueOnce(staleBeforeDisconnect.promise)
      .mockReturnValueOnce(freshAfterReconnect.promise);

    const initial = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);

    // 全部卸载（1 -> 0）：使断连前在途请求失效，并复位加载态
    initial.unmount();
    expect(mockState.unlistenSpy).toHaveBeenCalledTimes(1);

    // 重挂（0 -> 1）：发起新的 getUserProfile 请求
    const reconnectedFirst = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(2);
    expect(mockState.listenMock).toHaveBeenCalledTimes(2);

    // 断连前的旧请求在重挂发出新请求后才迟到 resolve：不得覆盖快照，也不得清掉新请求的 inFlight
    await act(async () => {
      staleBeforeDisconnect.resolve({
        id: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-stale-before-disconnect.png",
      });
      await Promise.resolve();
    });
    expect(reconnectedFirst.result.current).toBeNull();

    // 此时新请求仍在途，新增第二个消费者（1 -> 2）不得触发第 3 次 getUserProfile
    const reconnectedSecond = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(2);
    expect(mockState.listenMock).toHaveBeenCalledTimes(2);

    // 重挂的新请求完成：所有消费者同步到最新头像
    await act(async () => {
      freshAfterReconnect.resolve({
        id: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-fresh-after-reconnect.png",
      });
      await Promise.resolve();
    });
    expect(reconnectedFirst.result.current).toBe(
      "/Users/alice/avatars/profile-fresh-after-reconnect.png",
    );
    expect(reconnectedSecond.result.current).toBe(
      "/Users/alice/avatars/profile-fresh-after-reconnect.png",
    );

    reconnectedFirst.unmount();
    reconnectedSecond.unmount();
  });

  it("ignores late reject from pre-disconnect getUserProfile without clearing new request inFlight or loaded state", async () => {
    const staleReject = createDeferred<UserProfileRecord>();
    const freshAfterReconnect = createDeferred<UserProfileRecord>();
    mockState.getUserProfileMock
      .mockReturnValueOnce(staleReject.promise)
      .mockReturnValueOnce(freshAfterReconnect.promise);

    const initial = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    initial.unmount();

    const reconnectedFirst = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(2);

    // 旧请求迟到 reject：不得将当前重挂新请求的 inFlight/loaded 状态清零
    await act(async () => {
      staleReject.reject(new Error("stale disconnect error"));
      await Promise.resolve();
    });

    const reconnectedSecond = renderHook(() => useUserProfileAvatar());
    await flushMicrotasks();
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      freshAfterReconnect.resolve({
        id: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-fresh-2.png",
      });
      await Promise.resolve();
    });
    expect(reconnectedFirst.result.current).toBe(
      "/Users/alice/avatars/profile-fresh-2.png",
    );
    expect(reconnectedSecond.result.current).toBe(
      "/Users/alice/avatars/profile-fresh-2.png",
    );

    reconnectedFirst.unmount();
    reconnectedSecond.unmount();
  });
});
