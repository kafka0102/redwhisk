import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentMessageStreamView } from "./agent-message-stream";
import {
  createMessageStreamReturnStateWriter,
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
} from "./message-stream-return-state";
import type { MessageStreamState } from "./message-stream-types";
import { useScrollNav } from "./scroll-nav";
import type { SessionFileLinks } from "./session-file-links";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn(() => Promise.reject(new Error("not found"))),
  readProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
}));

const STREAM_FILE_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 1,
  workspacePath: null,
  homePath: null,
  openFilePath: () => {},
};

interface QueuedRafFrame {
  id: number;
  callback: FrameRequestCallback;
}

function installManualRafQueue() {
  let nextId = 1;
  let cancelCount = 0;
  const queue: QueuedRafFrame[] = [];

  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    queue.push({ id, callback: cb });
    return id;
  });

  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    const index = queue.findIndex((frame) => frame.id === id);
    if (index >= 0) {
      queue.splice(index, 1);
      cancelCount += 1;
    }
  });

  return {
    pendingIds: () => queue.map((frame) => frame.id),
    get cancelCount() {
      return cancelCount;
    },
    flushNext: () => {
      act(() => {
        const frame = queue.shift();
        frame?.callback(performance.now());
      });
    },
    flushAll: () => {
      act(() => {
        while (queue.length > 0) {
          const frame = queue.shift();
          frame?.callback(performance.now());
        }
      });
    },
  };
}

function instrumentScrollNode(
  node: HTMLElement,
  initial: {
    clientHeight: number;
    scrollHeight: number;
    scrollTop: number;
    clampScrollTop?: boolean;
  },
) {
  let clientHeight = initial.clientHeight;
  let scrollHeight = initial.scrollHeight;
  let scrollTop = initial.scrollTop;
  const accessLog: string[] = [];

  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => {
      accessLog.push("get:clientHeight");
      return clientHeight;
    },
  });

  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => {
      accessLog.push("get:scrollHeight");
      return scrollHeight;
    },
  });

  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => {
      accessLog.push("get:scrollTop");
      return scrollTop;
    },
    set: (value: number) => {
      accessLog.push(`set:scrollTop:${value}`);
      if (initial.clampScrollTop) {
        const maxTop = Math.max(0, scrollHeight - clientHeight);
        scrollTop = Math.max(0, Math.min(value, maxTop));
      } else {
        scrollTop = value;
      }
    },
  });

  return {
    accessLog,
    clearLog: () => {
      accessLog.length = 0;
    },
    setMetrics: (next: {
      clientHeight?: number;
      scrollHeight?: number;
      scrollTop?: number;
    }) => {
      if (next.clientHeight !== undefined) {
        clientHeight = next.clientHeight;
      }
      if (next.scrollHeight !== undefined) {
        scrollHeight = next.scrollHeight;
      }
      if (next.scrollTop !== undefined) {
        scrollTop = next.scrollTop;
      }
    },
    readScrollTopRaw: () => scrollTop,
  };
}

function createStreamState(assistantText: string): MessageStreamState {
  return {
    entries: [
      {
        id: "u1",
        kind: "user_message",
        item: { type: "user_message", text: "开始", messageId: "u1" },
      },
      {
        id: "a1",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: assistantText,
          messageId: "a1",
        },
      },
    ],
    turnStatus: "running",
    usage: null,
    pendingPermissions: [],
    mode: null,
    model: null,
    effort: null,
    lastSeq: null,
    lastError: null,
    turnInterrupted: false,
    interruptedStopReason: null,
    subagentInterrupted: false,
    subagents: [],
    isInitialized: true,
    expandedEntryIds: [],
    entryLoadErrors: {},
    unclaimedUserEchoId: null,
  };
}

describe("AgentMessageStreamView 单 rAF 先读后写合帧与 useScrollNav 预读指标", () => {
  beforeEach(() => {
    resetMessageStreamReturnStateCacheForTests();
  });

  afterEach(() => {
    resetMessageStreamReturnStateCacheForTests();
    vi.restoreAllMocks();
  });

  it("省略 isActive 默认启用单 rAF 合帧：连续更新取消前帧，flush 前不写 scrollTop，flush 时先读后写且零二次读 DOM", () => {
    const raf = installManualRafQueue();
    const { container, rerender } = render(
      <AgentMessageStreamView
        state={createStreamState("第一段")}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = instrumentScrollNode(scroll, {
      clientHeight: 100,
      scrollHeight: 500,
      scrollTop: 0,
    });

    // 首次挂载仅排队 1 帧 rAF，flush 前未同步写 scrollTop
    expect(raf.pendingIds()).toHaveLength(1);
    expect(metrics.readScrollTopRaw()).toBe(0);
    expect(
      metrics.accessLog.filter((entry) => entry.startsWith("set:scrollTop")),
    ).toEqual([]);

    // 连续触发第二次流式更新：取消上一帧未执行 rAF，仍保持仅 1 帧待执行且不提前写 DOM
    rerender(
      <AgentMessageStreamView
        state={createStreamState("第一段\n第二段")}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    expect(raf.cancelCount).toBe(1);
    expect(raf.pendingIds()).toHaveLength(1);
    expect(metrics.readScrollTopRaw()).toBe(0);

    metrics.setMetrics({ scrollHeight: 640 });
    metrics.clearLog();

    raf.flushAll();

    // rAF flush 后完成贴底与跳转按钮更新，且所有 DOM 读严格先于写、无 measureNav 二次读
    expect(metrics.readScrollTopRaw()).toBe(640);
    expect(
      screen.getByRole("button", { name: "Scroll to top" }),
    ).toBeInTheDocument();
    expect(metrics.accessLog).toEqual([
      "get:scrollHeight",
      "get:clientHeight",
      "get:scrollTop",
      "set:scrollTop:640",
    ]);
  });

  it("独立门控 1：isActive={false} 不调度 rAF 且不改写 scrollTop，切回 isActive={true} 后恢复", () => {
    const raf = installManualRafQueue();
    const { container, rerender } = render(
      <AgentMessageStreamView
        state={createStreamState("初始")}
        isActive={false}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = instrumentScrollNode(scroll, {
      clientHeight: 100,
      scrollHeight: 500,
      scrollTop: 50,
    });

    expect(raf.pendingIds()).toEqual([]);

    rerender(
      <AgentMessageStreamView
        state={createStreamState("初始+追加")}
        isActive={false}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    expect(raf.pendingIds()).toEqual([]);
    expect(metrics.readScrollTopRaw()).toBe(50);

    // 切回 isActive={true} 后分别排入 return-scroll 与 nav/auto-scroll 帧，flush 后完成贴底与 nav 更新
    rerender(
      <AgentMessageStreamView
        state={createStreamState("初始+追加")}
        isActive={true}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    expect(raf.pendingIds()).toHaveLength(2);
    raf.flushAll();
    expect(metrics.readScrollTopRaw()).toBe(500);
    expect(
      screen.getByRole("button", { name: "Scroll to top" }),
    ).toBeInTheDocument();
  });

  it("独立门控 2：pendingReturnScrollRef 非空且 isPinnedRef 为 true 时，rAF 仅更新 nav 不覆写 scrollTop", () => {
    const raf = installManualRafQueue();
    writeMessageStreamReturnState(createMessageStreamReturnStateWriter(42), {
      scrollOffset: 650,
      wasTurnRunning: false,
    });

    const { container, rerender } = render(
      <AgentMessageStreamView
        state={createStreamState("初始内容")}
        sessionId={42}
        isActive={true}
        autoScrollOnActivate={false}
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = instrumentScrollNode(scroll, {
      clientHeight: 100,
      scrollHeight: 500,
      scrollTop: 0,
      clampScrollTop: true,
    });

    // 通过内容更新调度 return-scroll 帧（rAF #1）与 nav/auto-scroll 帧（rAF #2）：
    // 先执行 rAF #1 将 scrollOffset(650) 夹到 maxTop(400) 且保留 pendingReturnScrollRef 非空，
    // 再增高至 620 后执行 rAF #2 以隔离锁定 !pendingReturnScrollRef.current 门控。
    rerender(
      <AgentMessageStreamView
        state={createStreamState("初始内容+继续流式")}
        sessionId={42}
        isActive={true}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    raf.flushNext();
    expect(metrics.readScrollTopRaw()).toBe(400);

    // rAF #2 flush 前模拟内容继续增高至 620，清理日志后 flush
    metrics.setMetrics({ scrollHeight: 620 });
    metrics.clearLog();
    raf.flushAll();

    expect(
      metrics.accessLog.filter((entry) => entry.startsWith("set:scrollTop")),
    ).toEqual([]);
    expect(metrics.readScrollTopRaw()).toBe(400);
    expect(
      screen.getByRole("button", { name: "Scroll to bottom" }),
    ).toBeInTheDocument();
  });

  it("独立门控 3：isPinnedRef 为 false（用户上滚脱底）且无 pendingReturnScroll 时，rAF 仅更新 nav 不覆写 scrollTop", () => {
    const raf = installManualRafQueue();
    const { container, rerender } = render(
      <AgentMessageStreamView
        state={createStreamState("第一段")}
        isActive={true}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = instrumentScrollNode(scroll, {
      clientHeight: 100,
      scrollHeight: 500,
      scrollTop: 400,
    });

    raf.flushAll();
    expect(metrics.readScrollTopRaw()).toBe(500);

    // 用户向上滚动脱底（距底 > 80px，且方向为 up）
    metrics.setMetrics({ scrollTop: 320 });
    fireEvent.scroll(scroll);
    metrics.setMetrics({ scrollTop: 100 });
    fireEvent.scroll(scroll);

    metrics.setMetrics({ scrollHeight: 700 });
    metrics.clearLog();

    rerender(
      <AgentMessageStreamView
        state={createStreamState("第一段+新流式内容")}
        isActive={true}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    raf.flushAll();

    expect(
      metrics.accessLog.filter((entry) => entry.startsWith("set:scrollTop")),
    ).toEqual([]);
    expect(metrics.readScrollTopRaw()).toBe(100);
    expect(
      screen.getByRole("button", { name: "Scroll to top" }),
    ).toBeInTheDocument();
  });

  it("独立门控 4：clientHeight === 0（被其他子 tab 遮蔽）且无 pendingReturnScroll、isPinned 为 true 时，rAF 不覆写 scrollTop", () => {
    const raf = installManualRafQueue();
    const { container, rerender } = render(
      <AgentMessageStreamView
        state={createStreamState("第一段")}
        isActive={true}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = instrumentScrollNode(scroll, {
      clientHeight: 100,
      scrollHeight: 500,
      scrollTop: 400,
    });

    raf.flushAll();
    expect(metrics.readScrollTopRaw()).toBe(500);

    metrics.setMetrics({ clientHeight: 0, scrollHeight: 0 });
    metrics.clearLog();

    rerender(
      <AgentMessageStreamView
        state={createStreamState("第一段+零高度期间流式文本")}
        isActive={true}
        autoScrollOnActivate
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    raf.flushAll();

    expect(
      metrics.accessLog.filter((entry) => entry.startsWith("set:scrollTop")),
    ).toEqual([]);
    expect(metrics.readScrollTopRaw()).toBe(500);
  });

  it("独立门控 5：turnStatus='running' 但 autoScrollOnActivate={false}（如待确认态）且无 pending、isPinned 为 true 时，rAF 仅更新 nav 不覆写 scrollTop", () => {
    const raf = installManualRafQueue();
    const { container } = render(
      <AgentMessageStreamView
        state={createStreamState("待确认态运行输出")}
        isActive={true}
        autoScrollOnActivate={false}
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = instrumentScrollNode(scroll, {
      clientHeight: 100,
      scrollHeight: 500,
      scrollTop: 0,
    });

    raf.flushAll();

    expect(
      metrics.accessLog.filter((entry) => entry.startsWith("set:scrollTop")),
    ).toEqual([]);
    expect(metrics.readScrollTopRaw()).toBe(0);
    expect(
      screen.getByRole("button", { name: "Scroll to bottom" }),
    ).toBeInTheDocument();
  });

  it("useScrollNav：传入 premeasuredMetrics 不读取 DOM；省略参数与 handleScroll 走 DOM 读取；ref 为空安全返回", () => {
    const node = document.createElement("div");
    const metrics = instrumentScrollNode(node, {
      clientHeight: 100,
      scrollHeight: 500,
      scrollTop: 0,
    });
    const scrollRef = createRef<HTMLDivElement>();
    const { result } = renderHook(() => useScrollNav(scrollRef));

    // scrollRef.current 为 null 时无参调用安全返回
    act(() => {
      result.current.measureNav();
    });
    expect(result.current.navTarget).toBe("hidden");

    // 传入 premeasuredMetrics 时直接生效，零 DOM 读
    metrics.clearLog();
    act(() => {
      result.current.measureNav({
        scrollHeight: 500,
        clientHeight: 100,
        scrollTop: 400,
      });
    });
    expect(result.current.navTarget).toBe("to-top");
    expect(metrics.accessLog).toEqual([]);

    // 挂载 ref 后省略 premeasuredMetrics：从 DOM 读取
    scrollRef.current = node;
    metrics.clearLog();
    act(() => {
      result.current.measureNav();
    });
    expect(result.current.navTarget).toBe("to-bottom");
    expect(metrics.accessLog).toEqual([
      "get:scrollHeight",
      "get:clientHeight",
      "get:scrollTop",
    ]);

    // handleScroll 仍从 DOM 读取并计算方向
    metrics.setMetrics({ scrollTop: 220 });
    act(() => {
      result.current.handleScroll(node);
    });
    metrics.setMetrics({ scrollTop: 120 });
    metrics.clearLog();
    act(() => {
      result.current.handleScroll(node);
    });
    expect(result.current.navTarget).toBe("to-top");
    expect(metrics.accessLog.length).toBeGreaterThan(0);
  });

  it("卸载时取消待执行 rAF，且即使残留回调在 node 置空后执行也安全退出不抛错", () => {
    const capturedCallbacks: FrameRequestCallback[] = [];
    const cancelSpy = vi.fn();
    let nextId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      capturedCallbacks.push(cb);
      return nextId++;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(cancelSpy);

    const { unmount } = render(
      <AgentMessageStreamView
        state={createStreamState("待卸载流")}
        sessionFileLinks={STREAM_FILE_LINKS}
      />,
    );
    expect(capturedCallbacks).toHaveLength(1);

    unmount();
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    expect(() => {
      act(() => {
        capturedCallbacks[0]?.(performance.now());
      });
    }).not.toThrow();
  });
});
