import { act, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  resetArchiveReviewScrollStateForTests,
  writeArchiveReviewScrollOffset,
  createArchiveReviewScrollWriter,
} from "../session-pane/archive-review-scroll-state";
import {
  resetConfirmReturnScrollIntentsForTests,
  requestConfirmReturnScroll,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
  peekConfirmReturnScrollToken,
} from "../single-window/confirm-return-scroll-intent";
import {
  resetTeamCollabReturnStateCacheForTests,
  writeTeamCollabReturnState,
  createTeamCollabReturnStateWriter,
  readTeamCollabReturnState,
} from "../workflow-run/team-collab/team-collab-return-state";
import { useTeamCollabReturnScroll } from "../workflow-run/team-collab/use-team-collab-return-scroll";
import { AgentTuiArchiveMarkdownView } from "../session-pane/agent-tui-archive-markdown-view";
import { useMessageStreamReturnScroll } from "./message-stream-return-scroll";
import {
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
  createMessageStreamReturnStateWriter,
  readMessageStreamReturnState,
} from "./message-stream-return-state";

const mockReadAgentSessionTerminal = vi.hoisted(() => vi.fn());
const focusState = vi.hoisted(() => ({ windowFocused: true }));

vi.mock("../agent-session-commands", () => ({
  readAgentSessionTerminal: mockReadAgentSessionTerminal,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => focusState.windowFocused,
}));

vi.mock("../../../shared/window/use-app-window-focus", () => ({
  useAppWindowFocus: () => focusState.windowFocused,
}));

interface RafQueueController {
  pendingCount: () => number;
  scheduledCount: () => number;
  cancelledIds: number[];
  flushNextFrame: () => void;
  restore: () => void;
}

function installManualRafQueue(): RafQueueController {
  let nextId = 1;
  let scheduled = 0;
  const cancelledIds: number[] = [];
  const callbacks = new Map<number, FrameRequestCallback>();

  const requestSpy = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((callback: FrameRequestCallback) => {
      const id = nextId;
      nextId += 1;
      scheduled += 1;
      callbacks.set(id, callback);
      return id;
    });
  const cancelSpy = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation((id: number) => {
      cancelledIds.push(id);
      callbacks.delete(id);
    });

  return {
    pendingCount: () => callbacks.size,
    scheduledCount: () => scheduled,
    cancelledIds,
    flushNextFrame: () => {
      const batch = [...callbacks.entries()];
      callbacks.clear();
      act(() => {
        for (const [, callback] of batch) {
          callback(performance.now());
        }
      });
    },
    restore: () => {
      requestSpy.mockRestore();
      cancelSpy.mockRestore();
    },
  };
}

interface InstrumentedScrollContainer {
  node: HTMLDivElement;
  counts: {
    clientHeightReads: number;
    scrollHeightReads: number;
    scrollTopReads: number;
    scrollTopWrites: number;
    readsAfterWrite: number;
  };
  resetCounts: () => void;
  setScrollHeight: (value: number) => void;
  setClientHeight: (value: number) => void;
  getRawScrollTop: () => number;
}

function createInstrumentedScrollContainer(
  clientHeightValue: number,
  scrollHeightValue: number,
): InstrumentedScrollContainer {
  const node = document.createElement("div");
  let clientHeight = clientHeightValue;
  let scrollHeight = scrollHeightValue;
  let scrollTop = 0;
  let hasWritten = false;
  const counts = {
    clientHeightReads: 0,
    scrollHeightReads: 0,
    scrollTopReads: 0,
    scrollTopWrites: 0,
    readsAfterWrite: 0,
  };

  const trackRead = (
    field: "clientHeightReads" | "scrollHeightReads" | "scrollTopReads",
  ) => {
    counts[field] += 1;
    if (hasWritten) {
      counts.readsAfterWrite += 1;
    }
  };

  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => {
      trackRead("clientHeightReads");
      return clientHeight;
    },
  });
  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => {
      trackRead("scrollHeightReads");
      return scrollHeight;
    },
  });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => {
      trackRead("scrollTopReads");
      return scrollTop;
    },
    set: (next: number) => {
      hasWritten = true;
      counts.scrollTopWrites += 1;
      const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
      scrollTop = Math.min(Math.max(0, next), maxScrollTop);
    },
  });

  return {
    node,
    counts,
    resetCounts: () => {
      hasWritten = false;
      counts.clientHeightReads = 0;
      counts.scrollHeightReads = 0;
      counts.scrollTopReads = 0;
      counts.scrollTopWrites = 0;
      counts.readsAfterWrite = 0;
    },
    setScrollHeight: (value: number) => {
      scrollHeight = value;
    },
    setClientHeight: (value: number) => {
      clientHeight = value;
    },
    getRawScrollTop: () => scrollTop,
  };
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(): void {}
  disconnect(): void {}
  trigger(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

describe("return scroll rAF batching and single-read geometry", () => {
  let raf: RafQueueController;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    focusState.windowFocused = true;
    resetMessageStreamReturnStateCacheForTests();
    resetArchiveReviewScrollStateForTests();
    resetTeamCollabReturnStateCacheForTests();
    resetConfirmReturnScrollIntentsForTests();
    mockReadAgentSessionTerminal.mockReset();
    MockResizeObserver.instances = [];
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;
    raf = installManualRafQueue();
  });

  afterEach(() => {
    raf.restore();
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it("useMessageStreamReturnScroll defers return read/write to a single rAF with zero commit reads and zero reads after write", () => {
    const container = createInstrumentedScrollContainer(400, 2000);
    writeMessageStreamReturnState(createMessageStreamReturnStateWriter(10), {
      scrollOffset: 600,
      wasTurnRunning: false,
    });

    const { rerender, unmount } = renderHook(
      (props: {
        isActive: boolean;
        isTurnRunning: boolean;
        contentVersion: string;
      }) => {
        const scrollRef = useRef<HTMLDivElement | null>(container.node);
        const isPinnedRef = useRef(false);
        return useMessageStreamReturnScroll({
          scrollRef,
          isPinnedRef,
          sessionId: 10,
          isActive: props.isActive,
          isTurnRunning: props.isTurnRunning,
          isInitialized: true,
          windowFocused: focusState.windowFocused,
          contentVersion: props.contentVersion,
        });
      },
      {
        initialProps: {
          isActive: false,
          isTurnRunning: false,
          contentVersion: "v1",
        },
      },
    );

    container.resetCounts();
    const scheduledBefore = raf.scheduledCount();

    rerender({ isActive: true, isTurnRunning: false, contentVersion: "v1" });
    rerender({ isActive: true, isTurnRunning: false, contentVersion: "v2" });

    // commit 期不得读取 clientHeight / scrollHeight，且同帧多次变更合并为 1 次 rAF
    expect(container.counts.clientHeightReads).toBe(0);
    expect(container.counts.scrollHeightReads).toBe(0);
    expect(raf.scheduledCount() - scheduledBefore).toBe(1);

    raf.flushNextFrame();
    expect(container.counts.clientHeightReads).toBeLessThanOrEqual(1);
    expect(container.counts.scrollHeightReads).toBeLessThanOrEqual(1);
    expect(container.counts.readsAfterWrite).toBe(0);
    expect(container.getRawScrollTop()).toBe(600);

    // 蓝点切离后取消挂起 rAF
    rerender({ isActive: false, isTurnRunning: false, contentVersion: "v2" });
    container.resetCounts();
    rerender({ isActive: true, isTurnRunning: false, contentVersion: "v3" });
    expect(raf.pendingCount()).toBe(1);
    rerender({ isActive: false, isTurnRunning: false, contentVersion: "v3" });
    expect(raf.pendingCount()).toBe(0);

    // 绿点滚底
    container.resetCounts();
    rerender({ isActive: true, isTurnRunning: true, contentVersion: "v4" });
    expect(container.counts.clientHeightReads).toBe(0);
    expect(container.counts.scrollHeightReads).toBe(0);
    raf.flushNextFrame();
    expect(container.counts.readsAfterWrite).toBe(0);
    expect(container.getRawScrollTop()).toBe(1600);

    // 橘红 confirm_bottom
    const key = sessionConfirmReturnScrollKey(10);
    const token = requestConfirmReturnScroll(key);
    container.setScrollHeight(2400);
    container.resetCounts();
    rerender({ isActive: true, isTurnRunning: false, contentVersion: "v5" });
    expect(container.counts.clientHeightReads).toBe(0);
    expect(container.counts.scrollHeightReads).toBe(0);
    raf.flushNextFrame();
    expect(container.counts.readsAfterWrite).toBe(0);
    expect(container.getRawScrollTop()).toBe(2000);
    expect(readMessageStreamReturnState(10)?.scrollOffset).toBe(2000);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(token).toBeGreaterThan(0);

    // 卸载取消挂起 rAF
    rerender({ isActive: false, isTurnRunning: false, contentVersion: "v5" });
    rerender({ isActive: true, isTurnRunning: false, contentVersion: "v6" });
    expect(raf.pendingCount()).toBe(1);
    unmount();
    expect(raf.pendingCount()).toBe(0);
  });

  it("useMessageStreamReturnScroll covers fallback, zero-height, null-ref, and ResizeObserver guards", () => {
    const container = createInstrumentedScrollContainer(400, 2000);
    const scrollRefObj: { current: HTMLDivElement | null } = {
      current: container.node,
    };
    const { rerender, unmount } = renderHook(
      (props: {
        sessionId: number | undefined;
        isActive: boolean;
        isTurnRunning: boolean;
        isInitialized: boolean;
        contentVersion: string;
      }) => {
        const isPinnedRef = useRef(false);
        return useMessageStreamReturnScroll({
          scrollRef: scrollRefObj,
          isPinnedRef,
          sessionId: props.sessionId,
          isActive: props.isActive,
          isTurnRunning: props.isTurnRunning,
          isInitialized: props.isInitialized,
          windowFocused: focusState.windowFocused,
          contentVersion: props.contentVersion,
        });
      },
      {
        initialProps: {
          sessionId: 20 as number | undefined,
          isActive: true,
          isTurnRunning: true,
          isInitialized: false,
          contentVersion: "v1",
        },
      },
    );

    // pending=bottom 且未初始化期间切为非运行态且无已保存偏移 -> 不滚底、不抛错
    rerender({
      sessionId: 20,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      contentVersion: "v2",
    });
    raf.flushNextFrame();
    expect(container.getRawScrollTop()).toBe(0);

    // 有已保存偏移时，bottom 回退至保存位置
    writeMessageStreamReturnState(createMessageStreamReturnStateWriter(21), {
      scrollOffset: 320,
      wasTurnRunning: false,
    });
    const fallbackHook = renderHook(
      (props: { isTurnRunning: boolean; isInitialized: boolean }) => {
        const scrollRef = useRef<HTMLDivElement | null>(container.node);
        const isPinnedRef = useRef(false);
        return useMessageStreamReturnScroll({
          scrollRef,
          isPinnedRef,
          sessionId: 21,
          isActive: true,
          isTurnRunning: props.isTurnRunning,
          isInitialized: props.isInitialized,
          windowFocused: focusState.windowFocused,
          contentVersion: "v1",
        });
      },
      { initialProps: { isTurnRunning: true, isInitialized: false } },
    );
    fallbackHook.rerender({ isTurnRunning: false, isInitialized: true });
    raf.flushNextFrame();
    expect(container.getRawScrollTop()).toBe(320);
    fallbackHook.unmount();

    // null ref 与 clientHeight=0 在 rAF 内安全早退
    container.setClientHeight(0);
    rerender({
      sessionId: 20,
      isActive: false,
      isTurnRunning: false,
      isInitialized: true,
      contentVersion: "v2",
    });
    rerender({
      sessionId: 20,
      isActive: true,
      isTurnRunning: true,
      isInitialized: true,
      contentVersion: "v3",
    });
    raf.flushNextFrame();
    expect(container.getRawScrollTop()).toBe(320);

    scrollRefObj.current = null;
    rerender({
      sessionId: 20,
      isActive: false,
      isTurnRunning: true,
      isInitialized: true,
      contentVersion: "v3",
    });
    rerender({
      sessionId: 20,
      isActive: true,
      isTurnRunning: true,
      isInitialized: true,
      contentVersion: "v4",
    });
    raf.flushNextFrame();
    scrollRefObj.current = container.node;
    container.setClientHeight(400);

    // ResizeObserver: becameHidden (active/inactive) 与 becameVisible (inactive/undefined session/active)
    const observer = MockResizeObserver.instances[0];
    expect(observer).toBeDefined();
    container.setClientHeight(0);
    rerender({
      sessionId: 20,
      isActive: false,
      isTurnRunning: false,
      isInitialized: true,
      contentVersion: "v4",
    });
    act(() => observer.trigger());

    container.setClientHeight(400);
    act(() => observer.trigger());
    expect(raf.pendingCount()).toBe(0);

    container.setClientHeight(0);
    rerender({
      sessionId: undefined,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      contentVersion: "v5",
    });
    act(() => observer.trigger());
    container.setClientHeight(400);
    act(() => observer.trigger());
    expect(raf.pendingCount()).toBe(0);

    writeMessageStreamReturnState(createMessageStreamReturnStateWriter(20), {
      scrollOffset: 500,
      wasTurnRunning: false,
    });
    container.setClientHeight(0);
    rerender({
      sessionId: 20,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      contentVersion: "v6",
    });
    act(() => observer.trigger());
    container.setClientHeight(400);
    act(() => observer.trigger());
    expect(raf.pendingCount()).toBe(1);
    raf.flushNextFrame();
    expect(container.getRawScrollTop()).toBe(500);

    // becameHidden while active cancels pending rAF and persists current position
    rerender({
      sessionId: 20,
      isActive: false,
      isTurnRunning: false,
      isInitialized: true,
      contentVersion: "v6",
    });
    rerender({
      sessionId: 20,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      contentVersion: "v7",
    });
    expect(raf.pendingCount()).toBe(1);
    container.setClientHeight(0);
    act(() => observer.trigger());
    expect(raf.pendingCount()).toBe(0);

    unmount();
  });

  it("useTeamCollabReturnScroll skips stale scheduled bottom follow when unpinned before rAF flush", () => {
    const container = createInstrumentedScrollContainer(300, 1500);
    const { result, rerender, unmount } = renderHook(
      (props: { isRunning: boolean; contentVersion: string }) => {
        const scrollRef = useRef<HTMLDivElement | null>(container.node);
        return useTeamCollabReturnScroll({
          scrollRef,
          runId: 88,
          isActive: true,
          isRunning: props.isRunning,
          isInitialized: true,
          contentVersion: props.contentVersion,
        });
      },
      { initialProps: { isRunning: true, contentVersion: "v1" } },
    );
    raf.flushNextFrame();
    expect(container.getRawScrollTop()).toBe(1200);

    container.setScrollHeight(1900);
    rerender({ isRunning: true, contentVersion: "v2" });
    expect(raf.pendingCount()).toBe(1);
    // rAF 执行前用户上翻超过贴底阈值，flush 时不应再拽底
    container.node.scrollTop = 400;
    act(() => {
      result.current.handleScroll(container.node);
    });
    raf.flushNextFrame();
    expect(container.getRawScrollTop()).toBe(400);
    unmount();
  });

  it("useTeamCollabReturnScroll batches return restore and running pin-to-bottom into one rAF with zero commit reads", () => {
    const container = createInstrumentedScrollContainer(300, 1500);
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(42), {
      scrollOffset: 450,
    });

    const { rerender, unmount } = renderHook(
      (props: {
        isActive: boolean;
        isRunning: boolean;
        contentVersion: string;
      }) => {
        const scrollRef = useRef<HTMLDivElement | null>(container.node);
        return useTeamCollabReturnScroll({
          scrollRef,
          runId: 42,
          isActive: props.isActive,
          isRunning: props.isRunning,
          isInitialized: true,
          contentVersion: props.contentVersion,
        });
      },
      {
        initialProps: {
          isActive: false,
          isRunning: false,
          contentVersion: "v1",
        },
      },
    );

    container.resetCounts();
    const scheduledBefore = raf.scheduledCount();

    rerender({ isActive: true, isRunning: false, contentVersion: "v1" });
    rerender({ isActive: true, isRunning: false, contentVersion: "v2" });

    expect(container.counts.clientHeightReads).toBe(0);
    expect(container.counts.scrollHeightReads).toBe(0);
    expect(raf.scheduledCount() - scheduledBefore).toBe(1);

    raf.flushNextFrame();
    expect(container.counts.clientHeightReads).toBeLessThanOrEqual(1);
    expect(container.counts.scrollHeightReads).toBeLessThanOrEqual(1);
    expect(container.counts.readsAfterWrite).toBe(0);
    expect(container.getRawScrollTop()).toBe(450);

    // 绿点切回并运行态增长
    rerender({ isActive: false, isRunning: true, contentVersion: "v2" });
    container.resetCounts();
    rerender({ isActive: true, isRunning: true, contentVersion: "v3" });
    expect(container.counts.clientHeightReads).toBe(0);
    raf.flushNextFrame();
    expect(container.counts.readsAfterWrite).toBe(0);
    expect(container.getRawScrollTop()).toBe(1200);

    container.setScrollHeight(1800);
    container.resetCounts();
    const beforeGrowth = raf.scheduledCount();
    rerender({ isActive: true, isRunning: true, contentVersion: "v4" });
    rerender({ isActive: true, isRunning: true, contentVersion: "v5" });
    expect(container.counts.clientHeightReads).toBe(0);
    expect(container.counts.scrollHeightReads).toBe(0);
    expect(raf.scheduledCount() - beforeGrowth).toBe(1);
    raf.flushNextFrame();
    expect(container.counts.readsAfterWrite).toBe(0);
    expect(container.getRawScrollTop()).toBe(1500);

    // 橘红 confirm_bottom
    const key = teamCollabConfirmReturnScrollKey(42);
    requestConfirmReturnScroll(key);
    container.setScrollHeight(2100);
    container.resetCounts();
    rerender({ isActive: true, isRunning: false, contentVersion: "v6" });
    expect(container.counts.clientHeightReads).toBe(0);
    raf.flushNextFrame();
    expect(container.counts.readsAfterWrite).toBe(0);
    expect(container.getRawScrollTop()).toBe(1800);
    expect(readTeamCollabReturnState(42)?.scrollOffset).toBe(1800);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();

    // 卸载取消挂起 rAF
    rerender({ isActive: true, isRunning: true, contentVersion: "v7" });
    expect(raf.pendingCount()).toBe(1);
    unmount();
    expect(raf.pendingCount()).toBe(0);
  });

  it("AgentTuiArchiveMarkdownView batches restore and nav measurement into one rAF with zero commit reads and zero reads after write", async () => {
    mockReadAgentSessionTerminal.mockResolvedValue({
      snapshot: "› question\n\nanswer line",
    });
    writeArchiveReviewScrollOffset(createArchiveReviewScrollWriter(77), 500);

    const { container, rerender, unmount } = render(
      <I18nProvider initialLocale="zh">
        <AgentTuiArchiveMarkdownView
          projectId={1}
          sessionId={77}
          isActive={false}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(mockReadAgentSessionTerminal).toHaveBeenCalledTimes(1);
    });
    const renderArchive = (sessionId: number, isActive: boolean) => (
      <I18nProvider initialLocale="zh">
        <AgentTuiArchiveMarkdownView
          projectId={1}
          sessionId={sessionId}
          isActive={isActive}
        />
      </I18nProvider>
    );
    // 清空异步加载阶段的待处理帧
    raf.flushNextFrame();

    const scrollNode = container.querySelector(
      ".agent-tui-archive-markdown__scroll",
    ) as HTMLDivElement;
    expect(scrollNode).not.toBeNull();

    let clientHeightReads = 0;
    let scrollHeightReads = 0;
    let hasWritten = false;
    let readsAfterWrite = 0;
    let scrollTop = 0;

    Object.defineProperty(scrollNode, "clientHeight", {
      configurable: true,
      get: () => {
        clientHeightReads += 1;
        if (hasWritten) readsAfterWrite += 1;
        return 300;
      },
    });
    Object.defineProperty(scrollNode, "scrollHeight", {
      configurable: true,
      get: () => {
        scrollHeightReads += 1;
        if (hasWritten) readsAfterWrite += 1;
        return 1400;
      },
    });
    Object.defineProperty(scrollNode, "scrollTop", {
      configurable: true,
      get: () => {
        if (hasWritten) readsAfterWrite += 1;
        return scrollTop;
      },
      set: (next: number) => {
        hasWritten = true;
        scrollTop = Math.min(Math.max(0, next), 1100);
      },
    });

    const scheduledBefore = raf.scheduledCount();
    rerender(renderArchive(77, true));

    // commit 期不得读取几何属性，且仅排 1 次 rAF（不含多余的独立 measureNav rAF）
    expect(clientHeightReads).toBe(0);
    expect(scrollHeightReads).toBe(0);
    expect(raf.scheduledCount() - scheduledBefore).toBe(1);

    raf.flushNextFrame();
    expect(clientHeightReads).toBe(1);
    expect(scrollHeightReads).toBe(1);
    expect(readsAfterWrite).toBe(0);
    expect(scrollTop).toBe(500);
    expect(raf.pendingCount()).toBe(0);

    // 切离取消挂起 rAF
    rerender(renderArchive(77, false));
    rerender(renderArchive(77, true));
    expect(raf.pendingCount()).toBe(1);
    rerender(renderArchive(77, false));
    expect(raf.pendingCount()).toBe(0);

    // 卸载取消挂起 rAF
    rerender(renderArchive(77, true));
    expect(raf.pendingCount()).toBe(1);
    // sessionId 切换且 isActive=false 时取消挂起帧
    rerender(renderArchive(78, false));
    expect(raf.pendingCount()).toBe(0);
    rerender(renderArchive(78, true));
    expect(raf.pendingCount()).toBe(1);
    unmount();
    expect(raf.pendingCount()).toBe(0);
  });

  it("AgentTuiArchiveMarkdownView does not write scrollTop or clear pending offset when clientHeight is 0", async () => {
    mockReadAgentSessionTerminal.mockResolvedValue({
      snapshot: "› q\n\nanswer",
    });
    writeArchiveReviewScrollOffset(createArchiveReviewScrollWriter(79), 500);
    const renderArchive = (isActive: boolean) => (
      <I18nProvider initialLocale="zh">
        <AgentTuiArchiveMarkdownView
          projectId={1}
          sessionId={79}
          isActive={isActive}
        />
      </I18nProvider>
    );
    const { container, rerender, unmount } = render(renderArchive(false));
    await waitFor(() => {
      expect(mockReadAgentSessionTerminal).toHaveBeenCalledTimes(1);
    });
    const scrollNode = container.querySelector(
      ".agent-tui-archive-markdown__scroll",
    ) as HTMLDivElement;
    let writes = 0;
    let scrollTop = 0;
    Object.defineProperty(scrollNode, "clientHeight", {
      configurable: true,
      get: () => 0,
    });
    Object.defineProperty(scrollNode, "scrollHeight", {
      configurable: true,
      get: () => 1400,
    });
    Object.defineProperty(scrollNode, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (next: number) => {
        writes += 1;
        scrollTop = next;
      },
    });
    rerender(renderArchive(true));
    raf.flushNextFrame();
    expect(writes).toBe(0);
    expect(scrollTop).toBe(0);
    unmount();
  });

  it("kills remaining message-stream and team-collab compound gate mutations", () => {
    // --- message-stream-return-scroll.ts ---
    const msBox = createInstrumentedScrollContainer(400, 2000);
    const msKey = sessionConfirmReturnScrollKey(30);
    const msToken = requestConfirmReturnScroll(msKey);
    let msPendingHidden = false;
    const ms = renderHook(
      (props: {
        isActive: boolean;
        isInitialized: boolean;
        isSyncing: boolean;
        contentVersion: string;
      }) => {
        const scrollRef = useRef<HTMLDivElement | null>(msBox.node);
        const isPinnedRef = useRef(false);
        return useMessageStreamReturnScroll({
          scrollRef,
          isPinnedRef,
          sessionId: 30,
          isActive: props.isActive,
          isTurnRunning: false,
          isInitialized: props.isInitialized,
          isSyncing: props.isSyncing,
          hasPendingHiddenSync: () => msPendingHidden,
          windowFocused: true,
          contentVersion: props.contentVersion,
        });
      },
      {
        initialProps: {
          isActive: true,
          isInitialized: false,
          isSyncing: false,
          contentVersion: "v1",
        },
      },
    );
    // !isInitialized 阻断消费
    raf.flushNextFrame();
    expect(peekConfirmReturnScrollToken(msKey)).toBe(msToken);
    // isSyncing 阻断消费
    ms.rerender({
      isActive: true,
      isInitialized: true,
      isSyncing: true,
      contentVersion: "v2",
    });
    raf.flushNextFrame();
    expect(peekConfirmReturnScrollToken(msKey)).toBe(msToken);
    // hasPendingHiddenSync() 阻断消费
    msPendingHidden = true;
    ms.rerender({
      isActive: true,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v3",
    });
    raf.flushNextFrame();
    expect(peekConfirmReturnScrollToken(msKey)).toBe(msToken);
    // pending 未落地时切离不覆写已保存偏移 (L206 pendingReturnScrollRef.current !== null)
    writeMessageStreamReturnState(createMessageStreamReturnStateWriter(30), {
      scrollOffset: 550,
      wasTurnRunning: false,
    });
    msBox.node.scrollTop = 10;
    ms.rerender({
      isActive: false,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v3",
    });
    expect(readMessageStreamReturnState(30)?.scrollOffset).toBe(550);
    // becameHidden while !isActive 且 pending === null 时不调用 rememberReturnState 多读 clientHeight (L429 ctx.isActive)
    const msObs = MockResizeObserver.instances[0];
    expect(msObs).toBeDefined();
    ms.result.current.pendingReturnScrollRef.current = null;
    msBox.setClientHeight(0);
    msBox.resetCounts();
    act(() => msObs.trigger());
    expect(msBox.counts.clientHeightReads).toBe(1);
    // !becameVisible while isActive 不排 rAF (L434 !becameVisible)
    msBox.setClientHeight(400);
    msPendingHidden = false;
    ms.rerender({
      isActive: true,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v4",
    });
    raf.flushNextFrame();
    expect(peekConfirmReturnScrollToken(msKey)).toBeNull();
    // pending === null 时改 contentVersion 不排 rAF (L444)
    ms.rerender({
      isActive: true,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v5",
    });
    expect(raf.pendingCount()).toBe(0);
    act(() => msObs.trigger());
    raf.flushNextFrame();
    act(() => msObs.trigger());
    expect(raf.pendingCount()).toBe(0);
    // !pendingScroll inside rAF (L226 [2/5])
    ms.rerender({
      isActive: false,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v5",
    });
    ms.rerender({
      isActive: true,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v6",
    });
    expect(raf.pendingCount()).toBe(1);
    ms.result.current.pendingReturnScrollRef.current = null;
    msBox.resetCounts();
    raf.flushNextFrame();
    expect(msBox.counts.clientHeightReads).toBe(0);
    ms.unmount();

    // --- use-team-collab-return-scroll.ts ---
    const tcBox = createInstrumentedScrollContainer(300, 1500);
    const tcRefObj: { current: HTMLDivElement | null } = {
      current: tcBox.node,
    };
    const tcKey = teamCollabConfirmReturnScrollKey(91);
    const tcToken = requestConfirmReturnScroll(tcKey);
    const tc = renderHook(
      (props: {
        isActive: boolean;
        isRunning: boolean;
        isInitialized: boolean;
        isSyncing: boolean;
        contentVersion: string;
      }) =>
        useTeamCollabReturnScroll({
          scrollRef: tcRefObj,
          runId: 91,
          isActive: props.isActive,
          isRunning: props.isRunning,
          isInitialized: props.isInitialized,
          isSyncing: props.isSyncing,
          contentVersion: props.contentVersion,
        }),
      {
        initialProps: {
          isActive: true,
          isRunning: false,
          isInitialized: true,
          isSyncing: true,
          contentVersion: "v1",
        },
      },
    );
    const tcBase = {
      isActive: true,
      isRunning: false,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v1",
    };
    // isSyncing 阻断消费 (L173 [3/3])
    raf.flushNextFrame();
    expect(peekConfirmReturnScrollToken(tcKey)).toBe(tcToken);
    // !node 安全早退 (L173 [1/3])
    tcRefObj.current = null;
    tc.rerender({ ...tcBase, contentVersion: "v2" });
    raf.flushNextFrame();
    expect(peekConfirmReturnScrollToken(tcKey)).toBe(tcToken);
    // 消费后测试 L383 三个独立条件：!autoScrollOnActivate / !isInitialized / !isPinnedRef
    tcRefObj.current = tcBox.node;
    tc.rerender({ ...tcBase, contentVersion: "v3" });
    raf.flushNextFrame();
    expect(peekConfirmReturnScrollToken(tcKey)).toBeNull();
    expect(raf.pendingCount()).toBe(0);
    // L383 [1/3] autoScrollOnActivate=false 不排 rAF
    tc.rerender({ ...tcBase, contentVersion: "v4" });
    expect(raf.pendingCount()).toBe(0);
    // L383 [2/3] isInitialized=false 不排 rAF
    tc.rerender({
      ...tcBase,
      isRunning: true,
      isInitialized: false,
      contentVersion: "v5",
    });
    expect(raf.pendingCount()).toBe(0);
    // L383 [3/3] isPinned=false 不排 rAF
    tcBox.node.scrollTop = 100;
    act(() => tc.result.current.handleScroll(tcBox.node));
    tc.rerender({ ...tcBase, isRunning: true, contentVersion: "v6" });
    expect(raf.pendingCount()).toBe(0);
    // L178 [1/2] 排帧后 flush 前切为 !autoScrollOnActivate 不再拽底
    tcBox.node.scrollTop = 1190;
    act(() => tc.result.current.handleScroll(tcBox.node));
    tcBox.setScrollHeight(1900);
    tc.rerender({ ...tcBase, isRunning: true, contentVersion: "v7" });
    expect(raf.pendingCount()).toBe(1);
    tc.rerender({ ...tcBase, isRunning: false, contentVersion: "v7" });
    raf.flushNextFrame();
    expect(tcBox.getRawScrollTop()).toBe(1190);
    tc.unmount();
  });
});
