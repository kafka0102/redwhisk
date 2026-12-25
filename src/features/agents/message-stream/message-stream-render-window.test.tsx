import { act, fireEvent, render, renderHook } from "@testing-library/react";
import hljsCore from "highlight.js/lib/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
} from "../single-window/confirm-return-scroll-intent";
import { AgentMessageCards } from "./agent-message-cards";
import { AgentMessageStreamView } from "./agent-message-stream";
import { clearCodeHighlightCacheForTest } from "./code-highlight-cache";
import { createInitialState } from "./message-stream-reducer";
import {
  expandMessageStreamWindow,
  MESSAGE_STREAM_COLLAPSE_THRESHOLD_BLOCKS,
  MESSAGE_STREAM_EXPAND_STEP_BLOCKS,
  MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS,
  MESSAGE_STREAM_PREPEND_TRIGGER_PX,
  sliceMessageStreamWindow,
} from "./message-stream-render-window";
import {
  createMessageStreamReturnStateWriter,
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
} from "./message-stream-return-state";
import { ReasoningCard } from "./message-stream-simple-cards";
import { useMessageStreamReturnScroll } from "./message-stream-return-scroll";
import { useMessageStreamRenderWindow } from "./use-message-stream-render-window";
import { groupMessageStreamBlocks } from "./worklog-blocks";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";

const focusState = vi.hoisted(() => ({
  windowFocused: true,
}));

vi.mock("../../../shared/window/use-app-window-focus", () => ({
  useAppWindowFocus: () => focusState.windowFocused,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => focusState.windowFocused,
  useWindowFocusState: () => ({
    isFocused: focusState.windowFocused,
    isNativeSupported: true,
  }),
}));

interface ManualRafQueue {
  flushNext: () => number;
  flushAll: (maxFrames?: number) => number;
  pendingCount: () => number;
  restore: () => void;
}

function installManualRafQueue(): ManualRafQueue {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  const requestSpy = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((callback: FrameRequestCallback) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    });
  const cancelSpy = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation((id: number) => {
      callbacks.delete(id);
    });

  const flushBatch = (): number => {
    if (callbacks.size === 0) {
      return 0;
    }
    const batch = [...callbacks.entries()];
    callbacks.clear();
    act(() => {
      for (const [, callback] of batch) {
        callback(16);
      }
    });
    return batch.length;
  };

  return {
    flushNext: flushBatch,
    flushAll: (maxFrames = 10) => {
      let total = 0;
      let frames = 0;
      while (callbacks.size > 0 && frames < maxFrames) {
        total += flushBatch();
        frames += 1;
      }
      return total;
    },
    pendingCount: () => callbacks.size,
    restore: () => {
      requestSpy.mockRestore();
      cancelSpy.mockRestore();
    },
  };
}

function makeAssistantEntries(
  count: number,
  options?: { withCodeFence?: boolean; prefix?: string },
): MessageStreamEntry[] {
  const prefix = options?.prefix ?? "msg";
  return Array.from({ length: count }, (_, index) => {
    const label = `${prefix}-${index}`;
    const text = options?.withCodeFence
      ? `${label}\n\n\`\`\`ts\nconst v${index} = ${index};\n\`\`\``
      : label;
    return {
      id: label,
      kind: "assistant_message",
      item: {
        type: "assistant_message",
        text,
      },
    };
  });
}

function makeState(
  entries: MessageStreamEntry[],
  overrides?: Partial<MessageStreamState>,
): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    turnStatus: "idle",
    entries,
    ...overrides,
  };
}

function defineScrollGeometry(
  node: HTMLElement,
  initial: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  let scrollHeight = initial.scrollHeight;
  let clientHeight = initial.clientHeight;
  let scrollTop = initial.scrollTop;

  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });

  return {
    setMetrics: (
      next: Partial<{
        scrollHeight: number;
        clientHeight: number;
        scrollTop: number;
      }>,
    ) => {
      if (next.scrollHeight !== undefined) scrollHeight = next.scrollHeight;
      if (next.clientHeight !== undefined) clientHeight = next.clientHeight;
      if (next.scrollTop !== undefined) scrollTop = next.scrollTop;
    },
    getScrollTop: () => scrollTop,
  };
}

function getAssistantCount(container: HTMLElement): number {
  return container.querySelectorAll(".agents-message__entry--assistant").length;
}

function viewEl(
  sessionId: number,
  state: MessageStreamState,
  isActive = true,
  onLoadEarlier?: () => void,
) {
  return (
    <I18nProvider initialLocale="zh">
      <AgentMessageStreamView
        sessionId={sessionId}
        isActive={isActive}
        state={state}
        onLoadEarlier={onLoadEarlier}
        sessionFileLinks={undefined}
      />
    </I18nProvider>
  );
}

describe("message-stream-render-window 纯函数契约", () => {
  it("导出固定常量并按尾部窗口切片与封顶扩展", () => {
    expect(MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS).toBe(48);
    expect(MESSAGE_STREAM_EXPAND_STEP_BLOCKS).toBe(40);
    expect(MESSAGE_STREAM_PREPEND_TRIGGER_PX).toBe(240);
    expect(MESSAGE_STREAM_COLLAPSE_THRESHOLD_BLOCKS).toBe(96);

    const items = Array.from({ length: 100 }, (_, i) => i);
    const sliced = sliceMessageStreamWindow(items, 48);
    expect(sliced.startIndex).toBe(52);
    expect(sliced.hiddenBlockCount).toBe(52);
    expect(sliced.visibleBlocks).toHaveLength(48);
    expect(sliced.visibleBlocks[0]).toBe(52);
    expect(sliced.visibleBlocks[47]).toBe(99);

    const full = sliceMessageStreamWindow(items, 120);
    expect(full.startIndex).toBe(0);
    expect(full.hiddenBlockCount).toBe(0);
    expect(full.visibleBlocks).toHaveLength(100);

    expect(expandMessageStreamWindow(48, 100)).toBe(88);
    expect(expandMessageStreamWindow(88, 100)).toBe(100);
    expect(expandMessageStreamWindow(48, 100, 10)).toBe(58);
  });
});

describe("AgentMessageCards 与 AgentMessageStreamView 反向分页窗口", () => {
  let raf: ManualRafQueue;

  beforeEach(() => {
    focusState.windowFocused = true;
    resetConfirmReturnScrollIntentsForTests();
    resetMessageStreamReturnStateCacheForTests();
    clearCodeHighlightCacheForTest();
    raf = installManualRafQueue();
  });

  afterEach(() => {
    raf.restore();
    vi.restoreAllMocks();
    resetConfirmReturnScrollIntentsForTests();
    resetMessageStreamReturnStateCacheForTests();
    clearCodeHighlightCacheForTest();
  });

  it("100 块首屏仅挂载尾部 48 块且未挂载块不触发 hljs.highlight", () => {
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const entries = makeAssistantEntries(100, { withCodeFence: true });

    const { container } = render(viewEl(1, makeState(entries)));

    expect(getAssistantCount(container)).toBe(48);
    expect(container.textContent).not.toContain("msg-0");
    expect(container.textContent).not.toContain("msg-51");
    expect(container.textContent).toContain("msg-52");
    expect(container.textContent).toContain("msg-99");
    expect(highlightSpy).toHaveBeenCalledTimes(48);
  });

  it("独立调用 AgentMessageCards 省略 blocks 时默认切片尾部 48 块", () => {
    const entries = makeAssistantEntries(100);
    const { container } = render(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards entries={entries} sessionFileLinks={undefined} />
      </I18nProvider>,
    );

    expect(getAssistantCount(container)).toBe(48);
    expect(container.textContent).not.toContain("msg-51");
    expect(container.textContent).toContain("msg-52");
    expect(container.textContent).toContain("msg-99");
  });

  it("上滚接近顶部前向挂载 40 块并按高度差精确锚定 scrollTop", () => {
    const entries = makeAssistantEntries(100);
    const onLoadEarlier = vi.fn();

    const { container } = render(
      viewEl(
        2,
        makeState(entries, { hasEarlierHistory: true }),
        true,
        onLoadEarlier,
      ),
    );

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    const geometry = defineScrollGeometry(scrollNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 241,
    });

    // 本地仍有隐藏块时隐藏磁盘加载条
    expect(
      container.querySelector(".agents-message-stream__load-earlier"),
    ).toBeNull();

    // 阈值外不扩展
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(48);

    // 触发扩展（240px 边界）：先更新高度模拟前插增长
    geometry.setMetrics({ scrollTop: 240 });
    fireEvent.scroll(scrollNode);
    // 在 useLayoutEffect 触发后重新渲染期间新高度已变化：用 observer/getter 模拟
    expect(getAssistantCount(container)).toBe(88);
    expect(container.textContent).toContain("msg-12");
    expect(container.textContent).not.toContain("msg-11");
    expect(
      container.querySelector(".agents-message-stream__load-earlier"),
    ).toBeNull();

    // 再向上触发一次：88 -> 100，本地展完后显示磁盘加载条
    geometry.setMetrics({ scrollTop: 100, scrollHeight: 1800 });
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(100);
    expect(container.textContent).toContain("msg-0");
    expect(
      container.querySelector(".agents-message-stream__load-earlier"),
    ).not.toBeNull();
  });

  it("前向扩展在 useLayoutEffect 内按 prevScrollHeight delta 补偿 scrollTop", () => {
    const entries = makeAssistantEntries(100);
    const currentScrollHeight = 1000;
    let currentScrollTop = 120;

    const { container } = render(viewEl(3, makeState(entries)));

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    Object.defineProperty(scrollNode, "scrollHeight", {
      configurable: true,
      get: () => {
        // 挂载 88 块后 DOM 增高至 1800
        return getAssistantCount(container) > 48 ? 1800 : currentScrollHeight;
      },
    });
    Object.defineProperty(scrollNode, "clientHeight", {
      configurable: true,
      get: () => 400,
    });
    Object.defineProperty(scrollNode, "scrollTop", {
      configurable: true,
      get: () => currentScrollTop,
      set: (value: number) => {
        currentScrollTop = value;
      },
    });

    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(88);
    expect(currentScrollTop).toBe(120 + (1800 - 1000));
  });

  it("clientHeight 为 0 或失活时不触发上滚扩展，切离贴底收窄而中段停驻保持窗口", () => {
    const entries = makeAssistantEntries(100);
    const { container, rerender } = render(viewEl(4, makeState(entries), true));

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    const geometry = defineScrollGeometry(scrollNode, {
      scrollHeight: 1000,
      clientHeight: 0,
      scrollTop: 0,
    });

    // clientHeight === 0 阻断扩展
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(48);

    // 展开至 88 块并停在中段（非贴底）
    geometry.setMetrics({ clientHeight: 400, scrollTop: 50 });
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(88);

    geometry.setMetrics({ scrollHeight: 1800, scrollTop: 500 });
    fireEvent.scroll(scrollNode);

    // 中段切离保持窗口
    rerender(viewEl(4, makeState(entries), false));
    // 失活期间上滚也不扩展
    geometry.setMetrics({ scrollTop: 0 });
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(88);

    // 切回后贴底再切离 -> 收窄回 48
    rerender(viewEl(4, makeState(entries), true));
    geometry.setMetrics({
      scrollHeight: 1800,
      clientHeight: 400,
      scrollTop: 1400,
    });
    fireEvent.scroll(scrollNode);
    rerender(viewEl(4, makeState(entries), false));
    expect(getAssistantCount(container)).toBe(48);
  });

  it("稳态贴底 >96 且无选区时自动收窄，有非折叠选区时不收窄", () => {
    const entries = makeAssistantEntries(100);
    const { container } = render(viewEl(5, makeState(entries), true));

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    const geometry = defineScrollGeometry(scrollNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 50,
    });

    // 展开 48 -> 88 -> 100
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(88);
    geometry.setMetrics({ scrollTop: 50, scrollHeight: 1800 });
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(100);

    // 有非折叠选区：贴底不收窄
    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
    } as Selection);
    geometry.setMetrics({
      scrollHeight: 2200,
      clientHeight: 400,
      scrollTop: 1800,
    });
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(100);

    // 选区为 null 或折叠：贴底且 >96 自动收窄回 48
    selectionSpy.mockReturnValue(null);
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(48);

    // 覆盖 ReasoningCard 自身门控：durationMs != null 且 inProgress=true 仍结算
    const reasoningView = render(
      <ReasoningCard
        item={{ type: "reasoning", text: "已完成思考", durationMs: 2500 }}
        inProgress={true}
        thinkingLabel="思考中"
        settledLabel="已思考"
        completedLabel={(s) => `思考 ${s}s`}
      />,
    );
    expect(
      reasoningView.container.querySelector("[data-reasoning-state]"),
    ).toHaveAttribute("data-reasoning-state", "settled");
    reasoningView.unmount();
  });

  it("窗口恰好 96 块时稳态贴底不触发收窄，且历史 offset 超出全部展开高度时有限停止不死循环", () => {
    const entries96 = makeAssistantEntries(96);
    const { container, rerender } = render(viewEl(11, makeState(entries96)));

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    const geometry = defineScrollGeometry(scrollNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 50,
    });
    // 48 -> 88 -> 96
    fireEvent.scroll(scrollNode);
    geometry.setMetrics({ scrollHeight: 1600, scrollTop: 50 });
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(96);

    // 恰好 96 块（未超阈值 96）：贴底不收窄
    geometry.setMetrics({
      scrollHeight: 1800,
      clientHeight: 400,
      scrollTop: 1400,
    });
    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(96);

    // 无更多隐藏块时 offset 仍超出 maxScrollTop：有限停止并落在 maxScrollTop
    const sessionId = 12;
    const writer = createMessageStreamReturnStateWriter(sessionId);
    writeMessageStreamReturnState(writer, {
      scrollOffset: 9999,
      wasTurnRunning: false,
    });
    const s12 = makeState(makeAssistantEntries(60, { prefix: "s12" }));
    rerender(viewEl(sessionId, s12, false));
    const node12 = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    const geo12 = defineScrollGeometry(node12, {
      scrollHeight: 1200,
      clientHeight: 400,
      scrollTop: 0,
    });
    rerender(viewEl(sessionId, s12, true));
    act(() => {
      raf.flushAll(5);
    });
    expect(getAssistantCount(container)).toBe(60);
    expect(geo12.getScrollTop()).toBe(800);
    expect(raf.pendingCount()).toBe(0);
  });

  it("历史 offset 返回超出当前高度时经 onNeedEarlierContent 扩展本地窗口后落地，无更多隐藏块时不死循环", () => {
    const sessionId = 6;
    const writer = createMessageStreamReturnStateWriter(sessionId);
    writeMessageStreamReturnState(writer, {
      scrollOffset: 1500,
      wasTurnRunning: false,
    });

    const entries = makeAssistantEntries(100);
    const { container, rerender } = render(
      viewEl(sessionId, makeState(entries), false),
    );

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    let scrollTop = 0;
    Object.defineProperty(scrollNode, "scrollHeight", {
      configurable: true,
      get: () => (getAssistantCount(container) > 48 ? 2200 : 1000),
    });
    Object.defineProperty(scrollNode, "clientHeight", {
      configurable: true,
      get: () => 400,
    });
    Object.defineProperty(scrollNode, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });

    // 切回触发 offset 恢复：首帧 maxScrollTop=600 < 1500 -> 触发扩展至 88 块并保留 pendingReturnScroll
    rerender(viewEl(sessionId, makeState(entries), true));

    act(() => {
      raf.flushNext();
    });
    expect(getAssistantCount(container)).toBe(88);

    // 扩展完成后下一帧继续恢复至 1500
    act(() => {
      raf.flushAll();
    });
    expect(scrollTop).toBe(1500);
    expect(raf.pendingCount()).toBe(0);
  });

  it("confirm_bottom 橘红切入滚底协同扩展后的窗口并精确消费 token", () => {
    const sessionId = 7;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const entries = makeAssistantEntries(100);

    const { container, rerender } = render(
      viewEl(sessionId, makeState(entries), false),
    );

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    const geometry = defineScrollGeometry(scrollNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 100,
    });

    const token = requestConfirmReturnScroll(key);
    expect(peekConfirmReturnScrollToken(key)).toBe(token);

    rerender(viewEl(sessionId, makeState(entries), true));

    act(() => {
      raf.flushAll();
    });
    expect(geometry.getScrollTop()).toBe(600);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
  });

  it("切换 sessionId 重置渲染窗口为 48 块，且本地展完后磁盘前插新块立即挂载", () => {
    const sessionA = makeAssistantEntries(100, { prefix: "a" });
    const sessionB = makeAssistantEntries(100, { prefix: "b" });

    const { container, rerender } = render(viewEl(8, makeState(sessionA)));

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    defineScrollGeometry(scrollNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 100,
    });

    fireEvent.scroll(scrollNode);
    expect(getAssistantCount(container)).toBe(88);

    // 切到会话 B 重置为 48
    rerender(viewEl(9, makeState(sessionB)));
    expect(getAssistantCount(container)).toBe(48);

    // 会话 C 初始 48 块（hiddenBlockCount === 0）磁盘前插 10 块后 58 块全部立即挂载
    const initialC = makeAssistantEntries(48, { prefix: "c" });
    const prependedC = [
      ...makeAssistantEntries(10, { prefix: "c-old" }),
      ...initialC,
    ];
    rerender(viewEl(10, makeState(initialC, { hasEarlierHistory: true })));
    expect(getAssistantCount(container)).toBe(48);

    rerender(viewEl(10, makeState(prependedC, { hasEarlierHistory: false })));
    expect(getAssistantCount(container)).toBe(58);
    expect(container.textContent).toContain("c-old-0");

    // 会话 D 仍有隐藏块（100 块）时发生磁盘前插 10 块：不自动扩窗，仍保持 48 块
    const initialD = makeAssistantEntries(100, { prefix: "d" });
    const prependedD = [
      ...makeAssistantEntries(10, { prefix: "d-old" }),
      ...initialD,
    ];
    rerender(viewEl(13, makeState(initialD, { hasEarlierHistory: true })));
    expect(getAssistantCount(container)).toBe(48);
    rerender(viewEl(13, makeState(prependedD, { hasEarlierHistory: false })));
    expect(getAssistantCount(container)).toBe(48);
    expect(container.textContent).not.toContain("d-old-0");
  });

  it("空流加载后记录首块支持前插，且扩窗未提交前切会话会丢弃过期锚点", () => {
    const blocksA = groupMessageStreamBlocks(
      makeAssistantEntries(100, { prefix: "ha" }),
    );
    const blocksB = groupMessageStreamBlocks(
      makeAssistantEntries(100, { prefix: "hb" }),
    );
    const scrollNode = document.createElement("div");
    defineScrollGeometry(scrollNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 100,
    });
    const scrollRef = { current: scrollNode };
    const isPinnedRef = { current: false };
    const pendingReturnScrollRef = { current: null };
    const rememberScrollPosition = vi.fn();
    const measureNav = vi.fn();

    const { result, rerender } = renderHook(
      ({ sessionId, allBlocks }) =>
        useMessageStreamRenderWindow({
          allBlocks,
          sessionId,
          isActive: true,
          scrollRef,
          isPinnedRef,
          pendingReturnScrollRef,
          rememberScrollPosition,
          measureNav,
        }),
      { initialProps: { sessionId: 20, allBlocks: blocksA } },
    );

    // 同一 act 内先记录扩窗锚点再切换 sessionId，旧锚点不得误改新会话滚动位置
    act(() => {
      expect(result.current.expandEarlierWindow()).toBe(true);
      rerender({ sessionId: 21, allBlocks: blocksB });
    });
    expect(scrollNode.scrollTop).toBe(100);
    expect(rememberScrollPosition).not.toHaveBeenCalled();
    expect(result.current.visibleBlocks).toHaveLength(48);

    // 同一 act 内扩窗同时列表缩至原首块（firstVisibleBlockId 未变）：不误清/误补偿
    rerender({ sessionId: 24, allBlocks: blocksA });
    act(() => {
      expect(result.current.expandEarlierWindow()).toBe(true);
      rerender({ sessionId: 24, allBlocks: blocksA.slice(52) });
    });
    expect(scrollNode.scrollTop).toBe(100);
    expect(rememberScrollPosition).not.toHaveBeenCalled();

    // 切到空会话后首帧加载 48 块，再前插 5 块仍全部可见
    const emptyBlocks = groupMessageStreamBlocks([]);
    const initialBlocks = groupMessageStreamBlocks(
      makeAssistantEntries(48, { prefix: "e" }),
    );
    const prependedBlocks = groupMessageStreamBlocks([
      ...makeAssistantEntries(5, { prefix: "e-old" }),
      ...makeAssistantEntries(48, { prefix: "e" }),
    ]);
    rerender({ sessionId: 22, allBlocks: emptyBlocks });
    rerender({ sessionId: 22, allBlocks: initialBlocks });
    rerender({ sessionId: 22, allBlocks: prependedBlocks });
    expect(result.current.visibleBlocks).toHaveLength(53);

    // 展开至 100 块后贴底且选区折叠（isCollapsed: true）自动收窄回 48
    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: true,
    } as Selection);
    const full100 = groupMessageStreamBlocks(
      makeAssistantEntries(100, { prefix: "col" }),
    );
    rerender({ sessionId: 23, allBlocks: full100 });
    act(() => {
      result.current.expandEarlierWindow();
    });
    act(() => {
      result.current.expandEarlierWindow();
    });
    expect(result.current.visibleBlocks).toHaveLength(100);
    isPinnedRef.current = true;
    defineScrollGeometry(scrollNode, {
      scrollHeight: 2200,
      clientHeight: 400,
      scrollTop: 1800,
    });
    act(() => {
      result.current.handleWindowScroll(scrollNode);
    });
    expect(result.current.visibleBlocks).toHaveLength(48);
    selectionSpy.mockRestore();
  });

  it("补齐门控隔离：offset 已满足不扩窗、省略 onNeedEarlierContent 不抛错、全替换/无 DOM/待恢复/非贴底/无 getSelection", () => {
    // 1) offset 已满足（maxScrollTop=600 >= 300）时不触发扩窗，仍保留 48 块
    const savedId = 30;
    writeMessageStreamReturnState(
      createMessageStreamReturnStateWriter(savedId),
      { scrollOffset: 300, wasTurnRunning: false },
    );
    const entries100 = makeAssistantEntries(100, { prefix: "sat" });
    const satView = render(viewEl(savedId, makeState(entries100), false));
    const satNode = satView.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    const satGeo = defineScrollGeometry(satNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 0,
    });
    satView.rerender(viewEl(savedId, makeState(entries100), true));
    act(() => {
      raf.flushAll();
    });
    expect(getAssistantCount(satView.container)).toBe(48);
    expect(satGeo.getScrollTop()).toBe(300);
    satView.unmount();

    // 2) 省略 onNeedEarlierContent 且 offset > maxScrollTop 时不抛错并停在 maxScrollTop
    const omittedId = 31;
    writeMessageStreamReturnState(
      createMessageStreamReturnStateWriter(omittedId),
      { scrollOffset: 2000, wasTurnRunning: false },
    );
    const omittedNode = document.createElement("div");
    const omittedGeo = defineScrollGeometry(omittedNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 0,
    });
    const returnHook = renderHook(
      ({ isActive }) =>
        useMessageStreamReturnScroll({
          scrollRef: { current: omittedNode },
          isPinnedRef: { current: false },
          sessionId: omittedId,
          isActive,
          isTurnRunning: false,
          isInitialized: true,
          windowFocused: true,
          contentVersion: "1",
        }),
      { initialProps: { isActive: false } },
    );
    returnHook.rerender({ isActive: true });
    act(() => {
      raf.flushAll();
    });
    expect(omittedGeo.getScrollTop()).toBe(600);
    returnHook.unmount();

    // 3) 同会话全量替换 48 块（prependedCount=-1）不缩短窗口
    const replacedNode = document.createElement("div");
    defineScrollGeometry(replacedNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 100,
    });
    const old48 = groupMessageStreamBlocks(
      makeAssistantEntries(48, { prefix: "old48" }),
    );
    const new48 = groupMessageStreamBlocks(
      makeAssistantEntries(48, { prefix: "new48" }),
    );
    const replaceHook = renderHook(
      ({
        allBlocks,
        isActive,
        scrollRef,
        isPinnedRef,
        pendingReturnScrollRef,
      }) =>
        useMessageStreamRenderWindow({
          allBlocks,
          sessionId: 32,
          isActive,
          scrollRef,
          isPinnedRef,
          pendingReturnScrollRef,
          rememberScrollPosition: vi.fn(),
          measureNav: vi.fn(),
        }),
      {
        initialProps: {
          allBlocks: old48,
          isActive: true,
          scrollRef: { current: replacedNode as HTMLDivElement | null },
          isPinnedRef: { current: true },
          pendingReturnScrollRef: { current: null as unknown },
        },
      },
    );
    replaceHook.rerender({
      allBlocks: [],
      isActive: true,
      scrollRef: { current: replacedNode },
      isPinnedRef: { current: true },
      pendingReturnScrollRef: { current: null },
    });
    replaceHook.rerender({
      allBlocks: new48,
      isActive: true,
      scrollRef: { current: replacedNode },
      isPinnedRef: { current: true },
      pendingReturnScrollRef: { current: null },
    });
    expect(replaceHook.result.current.visibleBlocks).toHaveLength(48);

    // 4) pendingReturnScrollRef 非空时不触发上滚扩展；空 pending 且 scrollRef=null 扩窗不抛错
    const blocks100 = groupMessageStreamBlocks(
      makeAssistantEntries(100, { prefix: "g" }),
    );
    const pendingRef = { current: { kind: "offset", offset: 1500 } as unknown };
    replaceHook.rerender({
      allBlocks: blocks100,
      isActive: true,
      scrollRef: { current: null },
      isPinnedRef: { current: false },
      pendingReturnScrollRef: pendingRef,
    });
    defineScrollGeometry(replacedNode, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 0,
    });
    act(() => {
      replaceHook.result.current.handleWindowScroll(replacedNode);
    });
    expect(replaceHook.result.current.visibleBlocks).toHaveLength(48);

    replaceHook.rerender({
      allBlocks: blocks100,
      isActive: true,
      scrollRef: { current: null },
      isPinnedRef: { current: false },
      pendingReturnScrollRef: { current: null },
    });
    act(() => {
      expect(replaceHook.result.current.expandEarlierWindow()).toBe(true);
    });
    expect(replaceHook.result.current.visibleBlocks).toHaveLength(88);

    // 5) 仍处于 isActive=true 且传入新 isPinnedRef 时不得误触发切离收窄
    replaceHook.rerender({
      allBlocks: blocks100,
      isActive: true,
      scrollRef: { current: replacedNode },
      isPinnedRef: { current: true },
      pendingReturnScrollRef: { current: null },
    });
    expect(replaceHook.result.current.visibleBlocks).toHaveLength(88);

    // 6) 扩至 100 块后：非贴底滚动不收窄；贴底且 scrollTop=0 且 hiddenBlockCount=0 时走收窄而不提前返回
    act(() => {
      replaceHook.result.current.expandEarlierWindow();
    });
    expect(replaceHook.result.current.visibleBlocks).toHaveLength(100);
    replaceHook.rerender({
      allBlocks: blocks100,
      isActive: true,
      scrollRef: { current: replacedNode },
      isPinnedRef: { current: false },
      pendingReturnScrollRef: { current: null },
    });
    defineScrollGeometry(replacedNode, {
      scrollHeight: 2200,
      clientHeight: 400,
      scrollTop: 500,
    });
    act(() => {
      replaceHook.result.current.handleWindowScroll(replacedNode);
    });
    expect(replaceHook.result.current.visibleBlocks).toHaveLength(100);

    // 短容器：scrollTop=0 且 isPinnedRef=true 且 hiddenBlockCount=0；缺失 getSelection 也不抛错
    const origGetSelection = window.getSelection;
    Object.defineProperty(window, "getSelection", {
      configurable: true,
      value: undefined,
    });
    try {
      replaceHook.rerender({
        allBlocks: blocks100,
        isActive: true,
        scrollRef: { current: replacedNode },
        isPinnedRef: { current: true },
        pendingReturnScrollRef: { current: null },
      });
      defineScrollGeometry(replacedNode, {
        scrollHeight: 400,
        clientHeight: 400,
        scrollTop: 0,
      });
      act(() => {
        replaceHook.result.current.handleWindowScroll(replacedNode);
      });
      expect(replaceHook.result.current.visibleBlocks).toHaveLength(48);
    } finally {
      Object.defineProperty(window, "getSelection", {
        configurable: true,
        value: origGetSelection,
      });
    }
    replaceHook.unmount();
  });
});
