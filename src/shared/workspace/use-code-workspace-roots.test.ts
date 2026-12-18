import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetMockWindowFocus,
  setMockWindowFocused,
  useMockWindowFocus,
} from "../../test/window-focus-mock";
import type { CodeWorkspaceRoot } from "./workspace-commands";
import type { CodeWorkspaceRootsUpdatedEvent } from "./workspace-commands";
import { useCodeWorkspaceRoots } from "./use-code-workspace-roots";

const eventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: CodeWorkspaceRootsUpdatedEvent }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: CodeWorkspaceRootsUpdatedEvent }) => void,
    ) => {
      eventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(eventMocks.unlisten);
    },
  ),
}));

vi.mock("../window/use-window-focus", () => ({
  useWindowFocus: useMockWindowFocus,
}));

vi.mock("./workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  listCodeWorkspaceRoots: vi.fn(),
}));

import { listCodeWorkspaceRoots } from "./workspace-commands";

const listRootsMock = vi.mocked(listCodeWorkspaceRoots);

const mainRoot: CodeWorkspaceRoot = {
  branch: "main",
  path: "/tmp/redwhisk",
  isProjectRoot: true,
};
const issueRoot: CodeWorkspaceRoot = {
  branch: "issue-1",
  path: "/tmp/redwhisk.wt/issue-1",
  isProjectRoot: false,
};

function setVisibility(visible: boolean) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useCodeWorkspaceRoots", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMockWindowFocus(true);
    eventMocks.listeners = [];
    eventMocks.unlisten.mockReset();
    listRootsMock.mockReset();
    setVisibility(true);
  });

  afterEach(() => {
    resetMockWindowFocus(true);
    setVisibility(true);
    vi.useRealTimers();
  });

  it("returns the initial roots snapshot before the first fetch resolves", () => {
    listRootsMock.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() =>
      useCodeWorkspaceRoots(1, [mainRoot], true),
    );
    expect(result.current.roots).toEqual([mainRoot]);
  });

  it("fetches fresh roots on mount and adopts them when changed", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot, issueRoot] });
    const { result } = renderHook(() =>
      useCodeWorkspaceRoots(1, [mainRoot], true),
    );
    await settle();
    expect(listRootsMock).toHaveBeenCalledWith(1);
    expect(result.current.roots).toEqual([mainRoot, issueRoot]);
  });

  it("updates roots from the backend event for the matching project", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot] });
    const { result } = renderHook(() =>
      useCodeWorkspaceRoots(1, [mainRoot], true),
    );
    await settle();

    act(() => {
      eventMocks.listeners
        .filter((l) => l.eventName === "code-workspace-roots-updated")
        .forEach((l) =>
          l.callback({
            payload: { projectId: 1, roots: [mainRoot, issueRoot] },
          }),
        );
    });
    expect(result.current.roots).toEqual([mainRoot, issueRoot]);
  });

  it("ignores backend events for other projects", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot] });
    const { result } = renderHook(() =>
      useCodeWorkspaceRoots(1, [mainRoot], true),
    );
    await settle();

    act(() => {
      eventMocks.listeners
        .filter((l) => l.eventName === "code-workspace-roots-updated")
        .forEach((l) =>
          l.callback({
            payload: { projectId: 999, roots: [mainRoot, issueRoot] },
          }),
        );
    });
    expect(result.current.roots).toEqual([mainRoot]);
  });

  it("polls listCodeWorkspaceRoots every 15s while visible", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot] });
    renderHook(() => useCodeWorkspaceRoots(1, [mainRoot], true));
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(listRootsMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(listRootsMock).toHaveBeenCalledTimes(3);
  });

  it("pauses polling while the document is hidden", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot] });
    renderHook(() => useCodeWorkspaceRoots(1, [mainRoot], true));
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    act(() => setVisibility(false));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listRootsMock).toHaveBeenCalledTimes(1);
  });

  it("does not fetch or poll when disabled", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot] });
    renderHook(() => useCodeWorkspaceRoots(1, [mainRoot], false));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(listRootsMock).not.toHaveBeenCalled();
  });

  it("unlistens on unmount", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot] });
    const { unmount } = renderHook(() =>
      useCodeWorkspaceRoots(1, [mainRoot], true),
    );
    await settle();
    unmount();
    expect(eventMocks.unlisten).toHaveBeenCalled();
  });

  it("issues only one initial fetch on active mount and pauses/catches up on window focus", async () => {
    listRootsMock.mockResolvedValue({ roots: [mainRoot] });
    renderHook(() => useCodeWorkspaceRoots(1, [mainRoot], true));
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    act(() => {
      setMockWindowFocused(false);
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    act(() => {
      setMockWindowFocused(true);
    });
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(3);
  });

  it("deduplicates in-flight 15s ticks and runs refreshAfterIdle once after settle on event", async () => {
    let resolveFirst!: (value: { roots: CodeWorkspaceRoot[] }) => void;
    listRootsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ roots: [mainRoot, issueRoot] });

    const { result } = renderHook(() =>
      useCodeWorkspaceRoots(1, [mainRoot], true),
    );
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    // 在途期间 15s tick 与事件均不叠发并发请求。
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    act(() => {
      for (const listener of eventMocks.listeners) {
        listener.callback({
          payload: { projectId: 1, roots: [mainRoot, issueRoot] },
        });
      }
    });
    expect(result.current.roots).toEqual([mainRoot, issueRoot]);
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    // 旧请求落地过时结果应被递增 epoch 丢弃，且结算后 refreshAfterIdle 补拉 1 次。
    await act(async () => {
      resolveFirst({ roots: [mainRoot] });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.roots).toEqual([mainRoot, issueRoot]);
    expect(listRootsMock).toHaveBeenCalledTimes(2);
  });

  it("cancels queued refreshAfterIdle on unmount, disable, project switch, or backgrounding", async () => {
    const dispatchEvent = (projectId: number) => {
      for (const listener of eventMocks.listeners) {
        if (listener.eventName === "code-workspace-roots-updated") {
          listener.callback({
            payload: { projectId, roots: [mainRoot, issueRoot] },
          });
        }
      }
    };

    // 1) 卸载取消
    let resolveUnmount!: (val: { roots: CodeWorkspaceRoot[] }) => void;
    listRootsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUnmount = resolve;
        }),
    );
    const view1 = renderHook(() => useCodeWorkspaceRoots(1, [mainRoot], true));
    await settle();
    act(() => dispatchEvent(1));
    view1.unmount();
    await act(async () => {
      resolveUnmount({ roots: [mainRoot] });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listRootsMock).toHaveBeenCalledTimes(1);

    // 2) enabled=false 取消
    listRootsMock.mockReset();
    let resolveDisable!: (val: { roots: CodeWorkspaceRoot[] }) => void;
    listRootsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDisable = resolve;
        }),
    );
    const view2 = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useCodeWorkspaceRoots(1, [mainRoot], enabled),
      { initialProps: { enabled: true } },
    );
    await settle();
    act(() => dispatchEvent(1));
    view2.rerender({ enabled: false });
    await act(async () => {
      resolveDisable({ roots: [mainRoot] });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listRootsMock).toHaveBeenCalledTimes(1);
    view2.unmount();

    // 3) 切 projectId 取消旧项目补拉
    listRootsMock.mockReset();
    let resolveProjSwitch!: (val: { roots: CodeWorkspaceRoot[] }) => void;
    listRootsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveProjSwitch = resolve;
          }),
      )
      .mockResolvedValue({ roots: [mainRoot] });
    const view3 = renderHook(
      ({ projectId }: { projectId: number }) =>
        useCodeWorkspaceRoots(projectId, [mainRoot], true),
      { initialProps: { projectId: 1 } },
    );
    await settle();
    act(() => dispatchEvent(1));
    view3.rerender({ projectId: 2 });
    await settle();
    await act(async () => {
      resolveProjSwitch({ roots: [mainRoot] });
      await Promise.resolve();
      await Promise.resolve();
    });
    // 只有最初 projectId=1 的 1 次 + 切换后 projectId=2 的 1 次，没有对 projectId=1 的补拉。
    expect(listRootsMock.mock.calls.map(([id]) => id)).toEqual([1, 2]);
    view3.unmount();

    // 4) 失焦/隐藏取消后台补拉
    listRootsMock.mockReset();
    let resolveBlur!: (val: { roots: CodeWorkspaceRoot[] }) => void;
    listRootsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBlur = resolve;
        }),
    );
    const view4 = renderHook(() => useCodeWorkspaceRoots(1, [mainRoot], true));
    await settle();
    act(() => dispatchEvent(1));
    act(() => setMockWindowFocused(false));
    await act(async () => {
      resolveBlur({ roots: [mainRoot] });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listRootsMock).toHaveBeenCalledTimes(1);
    view4.unmount();
  });

  it("discards stale project responses after projectId switch and settles in-flight keys", async () => {
    let resolveProj1!: (value: { roots: CodeWorkspaceRoot[] }) => void;
    listRootsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveProj1 = resolve;
          }),
      )
      .mockResolvedValueOnce({ roots: [mainRoot, issueRoot] })
      .mockResolvedValueOnce({ roots: [mainRoot] });

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useCodeWorkspaceRoots(projectId, [mainRoot], true),
      { initialProps: { projectId: 1 } },
    );
    await settle();

    rerender({ projectId: 2 });
    await settle();
    expect(result.current.roots).toEqual([mainRoot, issueRoot]);

    // 旧项目 1 的迟到响应应被 epoch 丢弃，且 finally 正常释放 "roots:1" 在途键。
    await act(async () => {
      resolveProj1({ roots: [mainRoot] });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.roots).toEqual([mainRoot, issueRoot]);

    // 切回项目 1 应能正常发新请求（验证上次结算已清理在途锁）。
    rerender({ projectId: 1 });
    await settle();
    expect(listRootsMock.mock.calls.map(([id]) => id)).toEqual([1, 2, 1]);
    expect(result.current.roots).toEqual([mainRoot]);
  });
});
