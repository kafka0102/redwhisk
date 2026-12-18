import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  resetMockWindowFocus,
  setMockWindowFocused,
  useMockWindowFocus,
} from "../../../test/window-focus-mock";
import { listAgentSessions } from "../agent-session-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  isAgentSessionListChangedFor,
  type AgentSessionListChangedEvent,
} from "../agent-session-events";
import {
  SESSION_LIST_EVENT_REFRESH_DEBOUNCE_MS,
  subscribeDebouncedSessionListChange,
} from "../agent-session-list-change-subscription";
import { AgentSessionMonitorButton } from "./agent-session-monitor-button";
import {
  closeSessionMonitorWindow,
  listMonitoredAgentSessions,
} from "./session-monitor-commands";
import {
  DEFAULT_MONITOR_REFRESH_INTERVAL_MS,
  useAgentSessionMonitor,
} from "./use-agent-session-monitor";

vi.mock("../agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
}));

vi.mock("./session-monitor-commands", () => ({
  closeSessionMonitorWindow: vi.fn(),
  listMonitoredAgentSessions: vi.fn(),
}));

const eventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentSessionListChangedEvent }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentSessionListChangedEvent }) => void,
    ) => {
      eventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(eventMocks.unlisten);
    },
  ),
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: useMockWindowFocus,
}));

const windowMocks = vi.hoisted(() => ({
  setPosition: vi.fn(),
  setSize: vi.fn(),
  startDragging: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => ({
    label: "session-monitor",
    setPosition: windowMocks.setPosition,
    setSize: windowMocks.setSize,
    startDragging: windowMocks.startDragging,
  })),
  LogicalPosition: class LogicalPosition {
    constructor(
      public x: number,
      public y: number,
    ) {}
  },
  LogicalSize: class LogicalSize {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
  primaryMonitor: vi.fn().mockResolvedValue({
    scaleFactor: 1,
    workArea: {
      position: { x: 0, y: 0 },
      size: { height: 900, width: 1440 },
    },
  }),
}));

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const closeSessionMonitorWindowMock = vi.mocked(closeSessionMonitorWindow);
const listMonitoredAgentSessionsMock = vi.mocked(listMonitoredAgentSessions);

function setVisibility(visible: boolean) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function dispatchSessionListChanged(payload: AgentSessionListChangedEvent) {
  for (const listener of eventMocks.listeners) {
    if (listener.eventName === AGENT_SESSION_LIST_CHANGED_EVENT) {
      listener.callback({ payload });
    }
  }
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("AgentSessionMonitorButton", () => {
  beforeEach(() => {
    resetMockWindowFocus(true);
    setVisibility(true);
    eventMocks.listeners = [];
    eventMocks.unlisten.mockReset();
    windowMocks.setPosition.mockReset();
    windowMocks.setPosition.mockResolvedValue(undefined);
    windowMocks.setSize.mockReset();
    windowMocks.setSize.mockResolvedValue(undefined);
    windowMocks.startDragging.mockReset();
    windowMocks.startDragging.mockResolvedValue(undefined);
    closeSessionMonitorWindowMock.mockReset();
    closeSessionMonitorWindowMock.mockResolvedValue({
      windowLabel: "session-monitor",
    });
    listAgentSessionsMock.mockReset();
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    listMonitoredAgentSessionsMock.mockReset();
    listMonitoredAgentSessionsMock.mockResolvedValue({ sessions: [] });
  });

  afterEach(() => {
    resetMockWindowFocus(true);
    setVisibility(true);
  });

  it("shows every running session on hover", async () => {
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        session({ sessionId: 1, title: "Closed", status: "closed" }),
        session({ sessionId: 2, title: "Runner B", lastActiveAt: 20 }),
        session({ sessionId: 3, title: "Runner A", lastActiveAt: 30 }),
      ],
    });

    renderButton();
    await user.hover(screen.getByRole("button", { name: "Session monitor" }));

    const list = await screen.findByRole("list", {
      name: "Monitored sessions",
    });
    expect(within(list).getByText("Runner A")).toBeInTheDocument();
    expect(within(list).getByText("Runner B")).toBeInTheDocument();
    expect(within(list).queryByText("Closed")).not.toBeInTheDocument();
  });

  it("keeps only the three most recent sessions when none are running", async () => {
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        session({
          sessionId: 1,
          title: "Old",
          status: "closed",
          lastActiveAt: 10,
        }),
        session({
          sessionId: 2,
          title: "New",
          status: "closed",
          lastActiveAt: 40,
        }),
        session({
          sessionId: 3,
          title: "Middle",
          status: "crashed",
          lastActiveAt: 20,
        }),
        session({
          sessionId: 4,
          title: "Recent",
          status: "stopped",
          lastActiveAt: 30,
        }),
      ],
    });

    renderButton();
    await user.hover(screen.getByRole("button", { name: "Session monitor" }));

    const list = await screen.findByRole("list", {
      name: "Monitored sessions",
    });
    expect(within(list).getByText("New")).toBeInTheDocument();
    expect(within(list).getByText("Recent")).toBeInTheDocument();
    expect(within(list).getByText("Middle")).toBeInTheDocument();
    expect(within(list).queryByText("Old")).not.toBeInTheDocument();
  });

  it("reveals a view action for the selected session", async () => {
    const user = userEvent.setup();
    const onViewSession = vi.fn();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [session({ sessionId: 7, title: "Selected run" })],
    });

    renderButton({ onViewSession });
    await user.hover(screen.getByRole("button", { name: "Session monitor" }));
    await user.click(
      await screen.findByRole("button", { name: /Selected run/ }),
    );
    await user.click(screen.getByRole("button", { name: "View session" }));

    expect(onViewSession).toHaveBeenCalledWith(7, 1);
  });

  it("loads sessions globally in desktop mode without a current project", async () => {
    const user = userEvent.setup();
    listMonitoredAgentSessionsMock.mockResolvedValue({
      sessions: [session({ projectId: 9, sessionId: 8, title: "Global run" })],
    });
    const onViewSession = vi.fn();

    renderButton({ mode: "desktop", onViewSession, projectId: null });
    await user.hover(screen.getByRole("button", { name: "Session monitor" }));
    await user.click(await screen.findByRole("button", { name: /Global run/ }));
    await user.click(screen.getByRole("button", { name: "View session" }));

    expect(listMonitoredAgentSessionsMock).toHaveBeenCalled();
    expect(listAgentSessionsMock).not.toHaveBeenCalled();
    expect(onViewSession).toHaveBeenCalledWith(8, 9);
  });

  it("refreshes sessions while the monitor is open", async () => {
    const user = userEvent.setup();
    listAgentSessionsMock
      .mockResolvedValueOnce({ sessions: [] })
      .mockResolvedValue({ sessions: [session({ title: "Loaded later" })] });

    renderButton();
    await user.hover(screen.getByRole("button", { name: "Session monitor" }));

    await waitFor(() => {
      expect(screen.getByText("Loaded later")).toBeInTheDocument();
    });
  });

  it("resizes the native desktop monitor window when opened", async () => {
    const user = userEvent.setup();

    renderButton({ mode: "desktop" });

    await waitFor(() => {
      expect(windowMocks.setSize).toHaveBeenCalledWith(
        expect.objectContaining({ height: 44, width: 44 }),
      );
    });

    await user.hover(screen.getByRole("button", { name: "Session monitor" }));

    await waitFor(() => {
      expect(windowMocks.setSize).toHaveBeenCalledWith(
        expect.objectContaining({ height: 460, width: 360 }),
      );
      expect(windowMocks.setPosition).toHaveBeenCalledWith(
        expect.objectContaining({ x: 1072, y: 220 }),
      );
    });
  });

  it("keeps a dragged desktop monitor position while expanding", async () => {
    const user = userEvent.setup();

    renderButton({ mode: "desktop" });

    await waitFor(() => {
      expect(windowMocks.setPosition).toHaveBeenCalledTimes(1);
    });
    const button = screen.getByRole("button", { name: "Session monitor" });

    await user.pointer({
      keys: "[MouseLeft>]",
      target: button,
    });
    await user.pointer({ keys: "[/MouseLeft]", target: button });
    windowMocks.setPosition.mockClear();

    await user.hover(button);

    await waitFor(() => {
      expect(windowMocks.setSize).toHaveBeenCalledWith(
        expect.objectContaining({ height: 460, width: 360 }),
      );
    });
    expect(windowMocks.setPosition).not.toHaveBeenCalled();
  });

  it("supports dragging and closing the desktop monitor from the context menu", async () => {
    const user = userEvent.setup();

    renderButton({ mode: "desktop" });
    const button = screen.getByRole("button", { name: "Session monitor" });

    await user.pointer({
      keys: "[MouseLeft>]",
      target: button,
    });
    expect(windowMocks.startDragging).toHaveBeenCalled();

    await user.pointer({
      keys: "[MouseRight]",
      target: button,
    });
    await user.click(await screen.findByRole("menuitem", { name: "Close" }));

    expect(closeSessionMonitorWindowMock).toHaveBeenCalledWith({
      ownerWindowLabel: "session-monitor",
    });
  });

  describe("focus gating, event-driven refresh, and deduplication", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("has zero event subscriptions and zero polling while closed", async () => {
      render(
        <I18nProvider>
          <AgentSessionMonitorButton onViewSession={vi.fn()} projectId={1} />
        </I18nProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      await flushMicrotasks();

      expect(
        eventMocks.listeners.filter(
          (listener) => listener.eventName === AGENT_SESSION_LIST_CHANGED_EVENT,
        ),
      ).toHaveLength(0);
      expect(listAgentSessionsMock).not.toHaveBeenCalled();
    });

    it("issues only a single initial fetch when opened while focused and defaults polling to 10s", async () => {
      listAgentSessionsMock.mockResolvedValue({
        sessions: [session({ sessionId: 1, title: "Focused run" })],
      });

      render(
        <I18nProvider>
          <AgentSessionMonitorButton onViewSession={vi.fn()} projectId={1} />
        </I18nProvider>,
      );

      act(() => {
        fireEvent.mouseEnter(
          screen.getByRole("button", { name: "Session monitor" }),
        );
      });
      await flushMicrotasks();

      // 聚焦展开时只发 1 次首拉，不因首拉 + useConditionalPolling 激活双发。
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Focused run")).toBeInTheDocument();

      // 未传 refreshIntervalMs 时默认按 10_000ms 兜底轮询。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          DEFAULT_MONITOR_REFRESH_INTERVAL_MS - 1,
        );
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
    });

    it("pauses 10s polling when unfocused, refreshes via debounced events for global or scoped projectId, and catches up on refocus", async () => {
      // 1) 桌面模式 projectId=null：失焦 hover 打开，停止 10s 定时，但任意项目事件仍可 500ms 去抖刷新。
      act(() => {
        setMockWindowFocused(false);
      });
      listMonitoredAgentSessionsMock
        .mockResolvedValueOnce({ sessions: [] })
        .mockResolvedValueOnce({
          sessions: [
            session({ projectId: 99, sessionId: 11, title: "Event global" }),
          ],
        })
        .mockResolvedValueOnce({
          sessions: [
            session({
              projectId: 99,
              sessionId: 11,
              title: "Refocused global",
            }),
          ],
        });

      const desktopView = render(
        <I18nProvider>
          <AgentSessionMonitorButton mode="desktop" onViewSession={vi.fn()} />
        </I18nProvider>,
      );

      act(() => {
        fireEvent.mouseEnter(
          screen.getByRole("button", { name: "Session monitor" }),
        );
      });
      await flushMicrotasks();
      expect(listMonitoredAgentSessionsMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await flushMicrotasks();
      expect(listMonitoredAgentSessionsMock).toHaveBeenCalledTimes(1);

      // 500ms 窗口内连发两条事件应合并为 1 次刷新。
      act(() => {
        dispatchSessionListChanged({
          projectId: 99,
          sessionId: null,
          reason: "turn_started",
        });
        dispatchSessionListChanged({
          projectId: 99,
          sessionId: 11,
          reason: "turn_finished",
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      await flushMicrotasks();
      expect(listMonitoredAgentSessionsMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Event global")).toBeInTheDocument();

      // 恢复聚焦后立即补拉 1 次并恢复定时器。
      act(() => {
        setMockWindowFocused(true);
      });
      await flushMicrotasks();
      expect(listMonitoredAgentSessionsMock).toHaveBeenCalledTimes(3);
      expect(screen.getByText("Refocused global")).toBeInTheDocument();

      desktopView.unmount();

      // 2) 指定 projectId=1：失焦期间仅响应 projectId=1 事件，忽略其他项目事件。
      eventMocks.listeners = [];
      act(() => {
        setMockWindowFocused(false);
      });
      listAgentSessionsMock
        .mockResolvedValueOnce({ sessions: [] })
        .mockResolvedValueOnce({
          sessions: [
            session({ projectId: 1, sessionId: 22, title: "Scoped update" }),
          ],
        });

      render(
        <I18nProvider>
          <AgentSessionMonitorButton onViewSession={vi.fn()} projectId={1} />
        </I18nProvider>,
      );

      act(() => {
        fireEvent.mouseEnter(
          screen.getByRole("button", { name: "Session monitor" }),
        );
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      // 其他项目事件不应触发刷新。
      act(() => {
        dispatchSessionListChanged({
          projectId: 2,
          sessionId: null,
          reason: "turn_finished",
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      // 匹配项目事件应触发去抖刷新。
      act(() => {
        dispatchSessionListChanged({
          projectId: 1,
          sessionId: 22,
          reason: "turn_finished",
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Scoped update")).toBeInTheDocument();
    });

    it("pauses 10s polling when hidden and catches up immediately when visible again", async () => {
      listAgentSessionsMock.mockResolvedValue({
        sessions: [session({ sessionId: 1, title: "Visible run" })],
      });

      render(
        <I18nProvider>
          <AgentSessionMonitorButton onViewSession={vi.fn()} projectId={1} />
        </I18nProvider>,
      );

      act(() => {
        fireEvent.mouseEnter(
          screen.getByRole("button", { name: "Session monitor" }),
        );
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      act(() => {
        setVisibility(false);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      act(() => {
        setVisibility(true);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
    });

    it("deduplicates in-flight fetches, runs refreshAfterIdle after settle, and cancels when closed before settle", async () => {
      let resolveFirst!: (val: { sessions: AgentSessionListItem[] }) => void;
      listAgentSessionsMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockResolvedValueOnce({
          sessions: [session({ sessionId: 1, title: "After idle" })],
        });

      render(
        <I18nProvider>
          <AgentSessionMonitorButton onViewSession={vi.fn()} projectId={1} />
        </I18nProvider>,
      );

      const trigger = screen.getByRole("button", { name: "Session monitor" });
      act(() => {
        fireEvent.mouseEnter(trigger);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      // 请求在途期间即使 10s tick 与去抖事件到达，也不得叠发第 2 个并发请求。
      act(() => {
        dispatchSessionListChanged({
          projectId: 1,
          sessionId: null,
          reason: "turn_finished",
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      // 在途请求结算后，refreshAfterIdle 立即补拉 1 次。
      await act(async () => {
        resolveFirst({ sessions: [] });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("After idle")).toBeInTheDocument();

      // 反例：若结算前面板已关闭（isStillWanted=false），结算后不得再补拉。
      let resolveSecondPending!: (val: {
        sessions: AgentSessionListItem[];
      }) => void;
      listAgentSessionsMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondPending = resolve;
          }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(3);

      act(() => {
        dispatchSessionListChanged({
          projectId: 1,
          sessionId: null,
          reason: "turn_finished",
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      // 关闭浮窗（mouseLeave + 150ms 延迟）。
      act(() => {
        fireEvent.mouseLeave(trigger.closest(".agent-session-monitor")!);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });

      await act(async () => {
        resolveSecondPending({ sessions: [] });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(3);
    });

    it("skips setSessions when signature is unchanged and still clears errorMessage on recovery", async () => {
      const initial = session({
        sessionId: 5,
        title: "Stable",
        lastActiveAt: 100,
      });
      listAgentSessionsMock
        .mockResolvedValueOnce({ sessions: [initial] })
        .mockResolvedValueOnce({ sessions: [{ ...initial }] })
        .mockRejectedValueOnce(new Error("Temporary error"))
        .mockResolvedValueOnce({ sessions: [{ ...initial }] });

      const { result } = renderHook(
        () => useAgentSessionMonitor({ isOpen: true, projectId: 1 }),
        {
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      await flushMicrotasks();
      const firstVisible = result.current.visibleSessions;
      expect(firstVisible).toHaveLength(1);
      expect(result.current.errorMessage).toBeNull();

      // 同 signature 刷新不应重建 visibleSessions 引用。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await flushMicrotasks();
      expect(result.current.visibleSessions).toBe(firstVisible);

      // 下一轮失败展示 errorMessage。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await flushMicrotasks();
      expect(result.current.errorMessage).toBe("Temporary error");

      // 错误恢复即使返回同 signature 列表也必须清除 errorMessage。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await flushMicrotasks();
      expect(result.current.errorMessage).toBeNull();
      expect(result.current.visibleSessions).toBe(firstVisible);
    });

    it("guards stale responses on unmount, close, and projectId switch", async () => {
      // 1) 展开后微任务前立即 unmount：!isMountedRef.current 拦截，不发 IPC。
      const mountHook = renderHook(
        () => useAgentSessionMonitor({ isOpen: true, projectId: 1 }),
        {
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      mountHook.unmount();
      await flushMicrotasks();
      expect(listAgentSessionsMock).not.toHaveBeenCalled();

      // 2) 展开后微任务前立即关闭 isOpen：requestSeqRef 拦截，不发 IPC。
      const toggleHook = renderHook(
        ({ isOpen }: { isOpen: boolean }) =>
          useAgentSessionMonitor({ isOpen, projectId: 1 }),
        {
          initialProps: { isOpen: true },
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      toggleHook.rerender({ isOpen: false });
      await flushMicrotasks();
      expect(listAgentSessionsMock).not.toHaveBeenCalled();
      toggleHook.unmount();

      // 3) projectId 切换期间旧项目响应（成功或失败）不得污染新项目数据与 loading。
      let resolveProj1!: (val: { sessions: AgentSessionListItem[] }) => void;
      let rejectProj1: ((err: Error) => void) | undefined;
      let resolveProj2!: (val: { sessions: AgentSessionListItem[] }) => void;
      listAgentSessionsMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveProj1 = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveProj2 = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              rejectProj1 = reject;
            }),
        )
        .mockResolvedValueOnce({
          sessions: [session({ projectId: 3, sessionId: 30, title: "Proj 3" })],
        });

      const switchHook = renderHook(
        ({ projectId }: { projectId: number }) =>
          useAgentSessionMonitor({ isOpen: true, projectId }),
        {
          initialProps: { projectId: 1 },
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      await flushMicrotasks();
      expect(switchHook.result.current.isLoading).toBe(true);

      switchHook.rerender({ projectId: 2 });
      await flushMicrotasks();
      expect(switchHook.result.current.isLoading).toBe(true);

      // 旧项目 1 迟到成功响应应被丢弃，且不得把项目 2 的 isLoading 提前置为 false。
      await act(async () => {
        resolveProj1({
          sessions: [
            session({ projectId: 1, sessionId: 10, title: "Proj 1 stale" }),
          ],
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(switchHook.result.current.isLoading).toBe(true);
      expect(switchHook.result.current.visibleSessions).toEqual([]);

      await act(async () => {
        resolveProj2({
          sessions: [session({ projectId: 2, sessionId: 20, title: "Proj 2" })],
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(switchHook.result.current.isLoading).toBe(false);
      expect(switchHook.result.current.visibleSessions[0]?.title).toBe(
        "Proj 2",
      );

      // 旧项目 1 迟到失败也不得污染新项目错误态。
      switchHook.rerender({ projectId: 1 });
      await flushMicrotasks();
      switchHook.rerender({ projectId: 3 });
      await flushMicrotasks();
      await act(async () => {
        rejectProj1?.(new Error("Stale failure"));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(switchHook.result.current.errorMessage).toBeNull();
      expect(switchHook.result.current.visibleSessions[0]?.title).toBe(
        "Proj 3",
      );
    });

    it("recovers from in-flight isOpen true -> false -> true while unfocused without getting stuck loading", async () => {
      act(() => {
        setMockWindowFocused(false);
      });
      let resolveFirst!: (val: { sessions: AgentSessionListItem[] }) => void;
      listAgentSessionsMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockResolvedValueOnce({
          sessions: [
            session({
              projectId: 1,
              sessionId: 2,
              title: "Fresh after reopen",
            }),
          ],
        });

      render(
        <I18nProvider>
          <AgentSessionMonitorButton onViewSession={vi.fn()} projectId={1} />
        </I18nProvider>,
      );

      const trigger = screen.getByRole("button", { name: "Session monitor" });
      act(() => {
        fireEvent.mouseEnter(trigger);
      });
      await flushMicrotasks();
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Loading sessions...")).toBeInTheDocument();

      // 在途期间关闭浮窗，再在旧请求尚未结算时重新展开。
      act(() => {
        fireEvent.mouseLeave(trigger.closest(".agent-session-monitor")!);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(screen.queryByText("Loading sessions...")).not.toBeInTheDocument();

      act(() => {
        fireEvent.mouseEnter(trigger);
      });
      await flushMicrotasks();
      expect(screen.getByText("Loading sessions...")).toBeInTheDocument();

      // 旧请求结算后应丢弃陈旧结果并通过 refreshAfterIdle 补拉最新会话、解除 loading。
      await act(async () => {
        resolveFirst({
          sessions: [
            session({
              projectId: 1,
              sessionId: 1,
              title: "Stale before reopen",
            }),
          ],
        });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("Loading sessions...")).not.toBeInTheDocument();
      expect(screen.getByText("Fresh after reopen")).toBeInTheDocument();
      expect(screen.queryByText("Stale before reopen")).not.toBeInTheDocument();
    });

    it("resets loading on close, recovers on projectId 1 -> 2 -> 1 while in flight, and guards refreshAfterIdle", async () => {
      // 1) 关闭时复位 isLoading=false，切回 projectId=1 时若原请求仍在途先恢复 loading 并在结算后补拉。
      let resolveProj1Pending!: (val: {
        sessions: AgentSessionListItem[];
      }) => void;
      listAgentSessionsMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveProj1Pending = resolve;
            }),
        )
        .mockResolvedValueOnce({
          sessions: [
            session({ projectId: 2, sessionId: 20, title: "Proj 2 settled" }),
          ],
        })
        .mockResolvedValueOnce({
          sessions: [
            session({ projectId: 1, sessionId: 11, title: "Proj 1 fresh" }),
          ],
        });

      const switchHook = renderHook(
        ({ isOpen, projectId }: { isOpen: boolean; projectId: number }) =>
          useAgentSessionMonitor({ isOpen, projectId }),
        {
          initialProps: { isOpen: true, projectId: 1 },
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      await flushMicrotasks();
      expect(switchHook.result.current.isLoading).toBe(true);

      // 切到项目 2 迅速结算（isLoading 变为 false），再切回仍在途的项目 1。
      switchHook.rerender({ isOpen: true, projectId: 2 });
      await flushMicrotasks();
      expect(switchHook.result.current.isLoading).toBe(false);
      expect(switchHook.result.current.visibleSessions[0]?.title).toBe(
        "Proj 2 settled",
      );

      switchHook.rerender({ isOpen: true, projectId: 1 });
      await flushMicrotasks();
      expect(switchHook.result.current.isLoading).toBe(true);

      await act(async () => {
        resolveProj1Pending({
          sessions: [
            session({ projectId: 1, sessionId: 10, title: "Proj 1 stale" }),
          ],
        });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(switchHook.result.current.isLoading).toBe(false);
      expect(switchHook.result.current.visibleSessions[0]?.title).toBe(
        "Proj 1 fresh",
      );
      expect(listAgentSessionsMock.mock.calls.map(([id]) => id)).toEqual([
        1, 2, 1,
      ]);

      // 关闭时复位 isLoading=false。
      let resolveClosePending!: (val: {
        sessions: AgentSessionListItem[];
      }) => void;
      listAgentSessionsMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveClosePending = resolve;
          }),
      );
      switchHook.rerender({ isOpen: true, projectId: 4 });
      await flushMicrotasks();
      expect(switchHook.result.current.isLoading).toBe(true);
      switchHook.rerender({ isOpen: false, projectId: 4 });
      await flushMicrotasks();
      expect(switchHook.result.current.isLoading).toBe(false);
      await act(async () => {
        resolveClosePending({ sessions: [] });
        await Promise.resolve();
      });
      switchHook.unmount();

      // 2) 复合门控隔离：unmount 取消排队的 refreshAfterIdle。
      listAgentSessionsMock.mockReset();
      let resolveUnmountWait!: (val: {
        sessions: AgentSessionListItem[];
      }) => void;
      listAgentSessionsMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveUnmountWait = resolve;
          }),
      );
      const unmountHook = renderHook(
        ({ isOpen }: { isOpen: boolean }) =>
          useAgentSessionMonitor({ isOpen, projectId: 1 }),
        {
          initialProps: { isOpen: true },
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      await flushMicrotasks();
      unmountHook.rerender({ isOpen: false });
      await flushMicrotasks();
      unmountHook.rerender({ isOpen: true });
      await flushMicrotasks();
      unmountHook.unmount();
      await act(async () => {
        resolveUnmountWait({ sessions: [] });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      // 3) 复合门控隔离：isOpen 重新关掉取消排队的 refreshAfterIdle。
      listAgentSessionsMock.mockReset();
      let resolveCloseWait!: (val: {
        sessions: AgentSessionListItem[];
      }) => void;
      listAgentSessionsMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCloseWait = resolve;
          }),
      );
      const closeHook = renderHook(
        ({ isOpen }: { isOpen: boolean }) =>
          useAgentSessionMonitor({ isOpen, projectId: 1 }),
        {
          initialProps: { isOpen: true },
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      await flushMicrotasks();
      closeHook.rerender({ isOpen: false });
      await flushMicrotasks();
      closeHook.rerender({ isOpen: true });
      await flushMicrotasks();
      closeHook.rerender({ isOpen: false });
      await flushMicrotasks();
      await act(async () => {
        resolveCloseWait({ sessions: [] });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);
      expect(closeHook.result.current.isLoading).toBe(false);
      closeHook.unmount();

      // 4) 复合门控隔离：切到其他 projectId 后取消旧项目的 refreshAfterIdle。
      listAgentSessionsMock.mockReset();
      let resolveProjWait!: (val: { sessions: AgentSessionListItem[] }) => void;
      listAgentSessionsMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveProjWait = resolve;
            }),
        )
        .mockResolvedValue({ sessions: [] });
      const projSwitchHook = renderHook(
        ({ projectId }: { projectId: number }) =>
          useAgentSessionMonitor({ isOpen: true, projectId }),
        {
          initialProps: { projectId: 1 },
          wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
        },
      );
      await flushMicrotasks();
      projSwitchHook.rerender({ projectId: 2 });
      await flushMicrotasks();
      projSwitchHook.rerender({ projectId: 1 });
      await flushMicrotasks();
      projSwitchHook.rerender({ projectId: 3 });
      await flushMicrotasks();
      await act(async () => {
        resolveProjWait({ sessions: [] });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listAgentSessionsMock.mock.calls.map(([id]) => id)).toEqual([
        1, 2, 3,
      ]);
      projSwitchHook.unmount();
    });
  });
});

describe("isAgentSessionListChangedFor", () => {
  it("matches all projects when scope.projectId is omitted or null and filters when specified", () => {
    const event = { projectId: 7, sessionId: 42, reason: "turn_finished" };
    expect(isAgentSessionListChangedFor(event, {})).toBe(true);
    expect(isAgentSessionListChangedFor(event, { projectId: null })).toBe(true);
    expect(isAgentSessionListChangedFor(event, { projectId: 7 })).toBe(true);
    expect(isAgentSessionListChangedFor(event, { projectId: 8 })).toBe(false);
    expect(
      isAgentSessionListChangedFor(event, { projectId: 7, sessionId: 42 }),
    ).toBe(true);
    expect(
      isAgentSessionListChangedFor(event, { projectId: 7, sessionId: 99 }),
    ).toBe(false);
    expect(
      isAgentSessionListChangedFor(
        { projectId: 7, sessionId: null, reason: "created" },
        { projectId: 7, sessionId: 99 },
      ),
    ).toBe(true);
  });
});

describe("subscribeDebouncedSessionListChange", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    eventMocks.listeners = [];
    eventMocks.unlisten.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("receives events for any project when projectId is omitted in scope", () => {
    const onInvalidate = vi.fn();
    const unsubscribe = subscribeDebouncedSessionListChange({}, onInvalidate);

    act(() => {
      dispatchSessionListChanged({
        projectId: 77,
        sessionId: null,
        reason: "turn_finished",
      });
      dispatchSessionListChanged({
        projectId: 88,
        sessionId: 5,
        reason: "created",
      });
    });

    expect(onInvalidate).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(SESSION_LIST_EVENT_REFRESH_DEBOUNCE_MS);
    });
    expect(onInvalidate).toHaveBeenCalledTimes(1);

    act(() => {
      dispatchSessionListChanged({
        projectId: 99,
        sessionId: 9,
        reason: "turn_started",
      });
      vi.advanceTimersByTime(SESSION_LIST_EVENT_REFRESH_DEBOUNCE_MS);
    });
    expect(onInvalidate).toHaveBeenCalledTimes(2);

    unsubscribe();
  });
});

function renderButton({
  mode,
  onViewSession = vi.fn(),
  projectId = 1,
}: {
  mode?: "in-app" | "desktop";
  onViewSession?: (sessionId: number, projectId: number) => void;
  projectId?: number | null;
} = {}) {
  return render(
    <I18nProvider>
      <AgentSessionMonitorButton
        mode={mode}
        onViewSession={onViewSession}
        projectId={projectId ?? undefined}
        refreshIntervalMs={10}
      />
    </I18nProvider>,
  );
}

function session(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return makeAgentSession({
    sessionId: 1,
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    agentProfileId: 1,
    agentProfileName: "Test Profile",
    isTurnRunning: true,
    originBranch: null,
    workspaceBranch: null,
    lastActiveAt: 1_780_637_000_000,
    startedAt: 1,
    title: "Session",
    startupModel: null,
    ...overrides,
  });
}
