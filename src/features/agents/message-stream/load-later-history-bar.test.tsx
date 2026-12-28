import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { AgentMessageCards } from "./agent-message-cards";
import { AgentMessageStreamView } from "./agent-message-stream";
import { LoadLaterHistoryBar } from "./load-later-history-bar";
import { createInitialState } from "./message-stream-reducer";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";
import { usePrependScrollAnchor } from "./use-prepend-scroll-anchor";

function renderWithI18n(ui: React.ReactElement, locale: "zh" | "en" = "zh") {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

function makeState(
  overrides: Partial<MessageStreamState> = {},
): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    ...overrides,
  };
}

describe("LoadLaterHistoryBar 与 AgentMessageStreamView 历史窗行为", () => {
  it("LoadLaterHistoryBar 展示加载/加载中/失败重试与跳到最新按钮", () => {
    const onLoadLater = vi.fn();
    const onJumpToLatest = vi.fn();

    const { rerender } = renderWithI18n(
      <LoadLaterHistoryBar
        isLoading={false}
        onLoadLater={onLoadLater}
        onJumpToLatest={onJumpToLatest}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "加载更新记录" }));
    fireEvent.click(screen.getByRole("button", { name: "跳到最新" }));
    expect(onLoadLater).toHaveBeenCalledTimes(1);
    expect(onJumpToLatest).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="zh">
        <LoadLaterHistoryBar
          isLoading={true}
          onLoadLater={onLoadLater}
          onJumpToLatest={onJumpToLatest}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "正在加载更新记录…" }),
    ).toBeDisabled();

    rerender(
      <I18nProvider initialLocale="zh">
        <LoadLaterHistoryBar
          isLoading={false}
          error="network-err"
          onLoadLater={onLoadLater}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "加载更新记录失败，点击重试" }),
    ).toBeInTheDocument();
    expect(screen.getByText("network-err")).toBeInTheDocument();
  });

  it("hasLaterHistory === true 时渲染操作条、禁止显示正在思考，并在触底时触发 loadLater", () => {
    const onLoadLater = vi.fn();
    const onJumpToLatest = vi.fn();
    const { container } = renderWithI18n(
      <AgentMessageStreamView
        state={makeState({
          hasLaterHistory: true,
          turnStatus: "running",
          reasoningOmitted: true,
          entries: [
            {
              id: "r-1",
              kind: "reasoning",
              item: { type: "reasoning", text: "history-thinking" },
            },
          ],
        })}
        isTurnRunning={true}
        onLoadLater={onLoadLater}
        onJumpToLatest={onJumpToLatest}
        sessionFileLinks={undefined}
      />,
    );

    expect(
      screen.getByText("已省略较早或归档中的思考过程以保持流畅"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "加载更新记录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "跳到最新" }),
    ).toBeInTheDocument();
    // 历史窗口末尾不得显示「正在思考…」提示行或活跃思考中态，卡片收敛为「完成思考」。
    expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();
    expect(screen.getByText("完成思考")).toBeInTheDocument();

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    Object.defineProperty(scrollNode, "scrollHeight", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(scrollNode, "clientHeight", {
      value: 400,
      configurable: true,
    });
    Object.defineProperty(scrollNode, "scrollTop", {
      value: 590,
      configurable: true,
    });
    fireEvent.scroll(scrollNode);
    expect(onLoadLater).toHaveBeenCalledTimes(1);
  });

  it("isLoadingLater === true 时滚动触底不重复触发 onLoadLater", () => {
    const onLoadLater = vi.fn();
    const { container } = renderWithI18n(
      <AgentMessageStreamView
        state={makeState({
          hasLaterHistory: true,
          isLoadingLater: true,
        })}
        onLoadLater={onLoadLater}
        sessionFileLinks={undefined}
      />,
    );

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    Object.defineProperty(scrollNode, "scrollHeight", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(scrollNode, "clientHeight", {
      value: 400,
      configurable: true,
    });
    Object.defineProperty(scrollNode, "scrollTop", {
      value: 595,
      configurable: true,
    });
    fireEvent.scroll(scrollNode);
    expect(onLoadLater).not.toHaveBeenCalled();
  });

  it("usePrependScrollAnchor 在头部裁剪（首条变更且高度缩小）时补偿 scrollTop，isActive=false 时跳过读取", () => {
    const node = document.createElement("div");
    let scrollHeight = 1000;
    const scrollHeightGet = vi.fn(() => scrollHeight);
    Object.defineProperty(node, "scrollHeight", {
      get: scrollHeightGet,
      configurable: true,
    });
    node.scrollTop = 500;
    const scrollRef = { current: node };
    const isPinnedRef = { current: false };
    const rememberScrollPosition = vi.fn();
    const measureNav = vi.fn();

    const makeEntry = (id: string): MessageStreamEntry => ({
      id,
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: id, text: id },
    });

    const { rerender } = renderHook(
      ({
        entries,
        isActive,
      }: {
        entries: MessageStreamEntry[];
        isActive: boolean;
      }) =>
        usePrependScrollAnchor({
          scrollRef,
          isPinnedRef,
          entries,
          isActive,
          isLoadingEarlier: false,
          rememberScrollPosition,
          measureNav,
        }),
      {
        initialProps: {
          entries: [makeEntry("a"), makeEntry("b")],
          isActive: false,
        },
      },
    );

    expect(scrollHeightGet).not.toHaveBeenCalled();

    rerender({
      entries: [makeEntry("a"), makeEntry("b")],
      isActive: true,
    });
    expect(scrollHeightGet).toHaveBeenCalled();

    scrollHeight = 700;
    rerender({
      entries: [makeEntry("b"), makeEntry("c")],
      isActive: true,
    });

    expect(node.scrollTop).toBe(200);
    expect(rememberScrollPosition).toHaveBeenCalledWith(node);
    expect(measureNav).toHaveBeenCalled();

    // 验证 onLoadEarlier 触发的 prepend 锚定：首条变化时按高度差补偿 scrollTop。
    const onLoadEarlier = vi.fn();
    const prependHook = renderHook(
      ({
        entries,
        isLoadingEarlier,
      }: {
        entries: MessageStreamEntry[];
        isLoadingEarlier: boolean;
      }) =>
        usePrependScrollAnchor({
          scrollRef,
          isPinnedRef,
          entries,
          isActive: true,
          isLoadingEarlier,
          onLoadEarlier,
          rememberScrollPosition,
          measureNav,
        }),
      {
        initialProps: {
          entries: [makeEntry("b"), makeEntry("c")],
          isLoadingEarlier: false,
        },
      },
    );
    node.scrollTop = 100;
    scrollHeight = 700;
    prependHook.result.current?.();
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    scrollHeight = 950;
    prependHook.rerender({
      entries: [makeEntry("a"), makeEntry("b"), makeEntry("c")],
      isLoadingEarlier: false,
    });
    expect(node.scrollTop).toBe(350);

    // prepend 加载中（首条未变且 isLoadingEarlier=true）保持 anchor，完成后仍按差值补偿。
    prependHook.result.current?.();
    prependHook.rerender({
      entries: [makeEntry("a"), makeEntry("b"), makeEntry("c")],
      isLoadingEarlier: true,
    });
    expect(node.scrollTop).toBe(350);

    // prepend 加载失败（首条未变且 isLoadingEarlier 变 false）时清除 anchor。
    prependHook.rerender({
      entries: [makeEntry("a"), makeEntry("b"), makeEntry("c")],
      isLoadingEarlier: false,
    });
    expect(node.scrollTop).toBe(350);

    // 省略 isActive 默认为 true，scrollHeight 读取生效。
    scrollHeightGet.mockClear();
    renderHook(() =>
      usePrependScrollAnchor({
        scrollRef,
        isPinnedRef,
        entries: [makeEntry("d")],
        isLoadingEarlier: false,
        rememberScrollPosition,
        measureNav,
      }),
    );
    expect(scrollHeightGet).toHaveBeenCalled();

    // 正反例隔离：node 为 null、prevFirstId 为 null、firstEntryId 为 null、首条未变、isPinned=true、delta>=0 均不改写 scrollTop。
    const nullRefHook = renderHook(
      ({ entries }: { entries: MessageStreamEntry[] }) =>
        usePrependScrollAnchor({
          scrollRef: { current: null },
          isPinnedRef,
          entries,
          isActive: true,
          isLoadingEarlier: false,
          rememberScrollPosition,
          measureNav,
        }),
      { initialProps: { entries: [makeEntry("x")] } },
    );
    expect(() =>
      nullRefHook.rerender({ entries: [makeEntry("y")] }),
    ).not.toThrow();

    node.scrollTop = 420;
    scrollHeight = 900;
    const emptyToFilled = renderHook(
      ({ entries }: { entries: MessageStreamEntry[] }) =>
        usePrependScrollAnchor({
          scrollRef,
          isPinnedRef,
          entries,
          isActive: true,
          isLoadingEarlier: false,
          rememberScrollPosition,
          measureNav,
        }),
      { initialProps: { entries: [] as MessageStreamEntry[] } },
    );
    scrollHeight = 600;
    emptyToFilled.rerender({ entries: [makeEntry("a")] });
    expect(node.scrollTop).toBe(420);

    scrollHeight = 900;
    const filledToEmpty = renderHook(
      ({ entries }: { entries: MessageStreamEntry[] }) =>
        usePrependScrollAnchor({
          scrollRef,
          isPinnedRef,
          entries,
          isActive: true,
          isLoadingEarlier: false,
          rememberScrollPosition,
          measureNav,
        }),
      { initialProps: { entries: [makeEntry("a")] } },
    );
    scrollHeight = 400;
    filledToEmpty.rerender({ entries: [] });
    expect(node.scrollTop).toBe(420);

    scrollHeight = 900;
    const sameFirstId = renderHook(
      ({ entries }: { entries: MessageStreamEntry[] }) =>
        usePrependScrollAnchor({
          scrollRef,
          isPinnedRef,
          entries,
          isActive: true,
          isLoadingEarlier: false,
          rememberScrollPosition,
          measureNav,
        }),
      { initialProps: { entries: [makeEntry("a"), makeEntry("b")] } },
    );
    scrollHeight = 600;
    sameFirstId.rerender({ entries: [makeEntry("a")] });
    expect(node.scrollTop).toBe(420);

    isPinnedRef.current = true;
    scrollHeight = 900;
    const pinnedHook = renderHook(
      ({ entries }: { entries: MessageStreamEntry[] }) =>
        usePrependScrollAnchor({
          scrollRef,
          isPinnedRef,
          entries,
          isActive: true,
          isLoadingEarlier: false,
          rememberScrollPosition,
          measureNav,
        }),
      { initialProps: { entries: [makeEntry("a")] } },
    );
    scrollHeight = 500;
    pinnedHook.rerender({ entries: [makeEntry("b")] });
    expect(node.scrollTop).toBe(420);

    isPinnedRef.current = false;
    scrollHeight = 500;
    const growingHook = renderHook(
      ({ entries }: { entries: MessageStreamEntry[] }) =>
        usePrependScrollAnchor({
          scrollRef,
          isPinnedRef,
          entries,
          isActive: true,
          isLoadingEarlier: false,
          rememberScrollPosition,
          measureNav,
        }),
      { initialProps: { entries: [makeEntry("a")] } },
    );
    scrollHeight = 800;
    growingHook.rerender({ entries: [makeEntry("b")] });
    expect(node.scrollTop).toBe(420);
  });

  it("AgentMessageStreamView 严格隔离 isTurnRunning、reasoningOmitted、LoadLaterHistoryBar 显隐与点击透传", () => {
    const onLoadLater = vi.fn();
    const onJumpToLatest = vi.fn();

    // 1) isTurnRunning=true 但 turnStatus=idle 且无 hasLaterHistory 时仍显示「正在思考…」
    const { rerender, container } = renderWithI18n(
      <AgentMessageStreamView
        state={makeState({
          isInitialized: true,
          hasLaterHistory: false,
          turnStatus: "idle",
          reasoningOmitted: false,
        })}
        isTurnRunning={true}
        onLoadLater={onLoadLater}
        onJumpToLatest={onJumpToLatest}
        sessionFileLinks={undefined}
      />,
    );
    expect(screen.getByText("正在思考…")).toBeInTheDocument();
    expect(
      screen.queryByText("已省略较早或归档中的思考过程以保持流畅"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "加载更新记录" }),
    ).not.toBeInTheDocument();

    // 触底但 hasLaterHistory=false 不触发 onLoadLater
    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    Object.defineProperty(scrollNode, "scrollHeight", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(scrollNode, "clientHeight", {
      value: 400,
      configurable: true,
    });
    Object.defineProperty(scrollNode, "scrollTop", {
      value: 595,
      configurable: true,
    });
    fireEvent.scroll(scrollNode);
    expect(onLoadLater).not.toHaveBeenCalled();

    // 2) 未初始化时即使 reasoningOmitted=true / hasLaterHistory=true 也不渲染提示或底部操作条
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            isInitialized: false,
            hasLaterHistory: true,
            reasoningOmitted: true,
          })}
          onLoadLater={onLoadLater}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByText("已省略较早或归档中的思考过程以保持流畅"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "加载更新记录" }),
    ).not.toBeInTheDocument();

    // 3) 缺省 onLoadLater 时即使 hasLaterHistory=true 也不渲染操作条且触底不报错
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            isInitialized: true,
            hasLaterHistory: true,
          })}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "加载更新记录" }),
    ).not.toBeInTheDocument();
    fireEvent.scroll(scrollNode);

    // 4) 未触底时不触发 onLoadLater；loadLaterError 与点击 onLoadLater 均正确透传
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            isInitialized: true,
            hasLaterHistory: true,
            loadLaterError: "tail-load-err",
          })}
          onLoadLater={onLoadLater}
          onJumpToLatest={onJumpToLatest}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    Object.defineProperty(scrollNode, "scrollTop", {
      value: 100,
      configurable: true,
    });
    fireEvent.scroll(scrollNode);
    expect(onLoadLater).not.toHaveBeenCalled();
    expect(screen.getByText("tail-load-err")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "加载更新记录失败，点击重试" }),
    );
    expect(onLoadLater).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "跳到最新" }));
    expect(onJumpToLatest).toHaveBeenCalledTimes(1);

    // AgentMessageCards 省略 sourceEntries 时回退使用 entries 推导 HTML 预览路径。
    renderWithI18n(
      <AgentMessageCards
        entries={[
          {
            id: "fallback-a1",
            kind: "assistant_message",
            item: {
              type: "assistant_message",
              messageId: "fallback-a1",
              text: "fallback",
            },
          },
        ]}
        sessionFileLinks={undefined}
      />,
    );
    expect(screen.getByText("fallback")).toBeInTheDocument();
  });
});
