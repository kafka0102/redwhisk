import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { MessageStreamState } from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import { AgentMessageStreamView } from "./agent-message-stream";
import { AgentTuiArchiveMarkdownView } from "../session-pane/agent-tui-archive-markdown-view";
import { resetArchiveReviewScrollStateForTests } from "../session-pane/archive-review-scroll-state";
import { UserMessageBubble } from "./user-message-bubble";

const commandMocks = vi.hoisted(() => ({
  readAgentSessionTerminal: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("../agent-session-commands", () => ({
  readAgentTimeline: vi.fn(),
  readAgentSessionTerminal: commandMocks.readAgentSessionTerminal,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
  useWindowFocusState: () => ({ isFocused: true, isNativeSupported: true }),
}));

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

vi.mock("../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: vi.fn(async () => true),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const { copyTextToClipboard } =
  await import("../../../shared/commands/copy-text-to-clipboard");
const copyTextToClipboardMock = vi.mocked(copyTextToClipboard);

const { toast } = await import("../../../shared/toast");
const toastErrorMock = vi.mocked(toast.error);

const STREAM_FILE_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 1,
  workspacePath: "/tmp/ws",
  homePath: "/tmp/home",
  openFilePath: () => {},
};

function createMessageStreamState(
  overrides: Partial<MessageStreamState> = {},
): MessageStreamState {
  return {
    entries: [],
    turnStatus: "idle",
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
    ...overrides,
  };
}

function timelineLine(item: Record<string, unknown>): string {
  return JSON.stringify({
    event: { type: "timeline", item },
  });
}

function mockContentMetrics(
  element: HTMLElement,
  metrics: { clientHeight: number; scrollHeight: number },
) {
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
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

describe("UserMessageBubble", () => {
  let resizeCallbacks: ResizeObserverCallback[] = [];

  beforeEach(() => {
    copyTextToClipboardMock.mockReset();
    copyTextToClipboardMock.mockResolvedValue(true);
    toastErrorMock.mockReset();
    commandMocks.readAgentSessionTerminal.mockReset();
    resizeCallbacks = [];

    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetArchiveReviewScrollStateForTests();
    vi.restoreAllMocks();
  });

  function notifyResize() {
    act(() => {
      for (const callback of resizeCallbacks) {
        callback([], {} as ResizeObserver);
      }
    });
  }

  it("省略 maxLines 时默认按 5 行折叠，显式传入 maxLines={3} 时按 3 行折叠", () => {
    const defaultView = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text={"line1\nline2\nline3\nline4\nline5\nline6"} />
      </I18nProvider>,
    );
    const defaultText = defaultView.container.querySelector<HTMLElement>(
      ".agents-message__text",
    );
    expect(defaultText).not.toBeNull();
    expect(defaultText?.style.webkitLineClamp).toBe("5");
    expect(defaultText?.className).toContain(
      "expandable-text__content--clamped",
    );
    defaultView.unmount();

    const customView = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text={"line1\nline2\nline3\nline4"} maxLines={3} />
      </I18nProvider>,
    );
    const customText = customView.container.querySelector<HTMLElement>(
      ".agents-message__text",
    );
    expect(customText).not.toBeNull();
    expect(customText?.style.webkitLineClamp).toBe("3");
  });

  it("省略 children 时不渲染附件区域，传入 children 时渲染在气泡内正文下方", () => {
    const withoutChildren = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text="纯文本用户消息" />
      </I18nProvider>,
    );
    const bubbleWithout = withoutChildren.container.querySelector<HTMLElement>(
      ".agents-message__bubble--user",
    );
    expect(bubbleWithout).not.toBeNull();
    expect(bubbleWithout?.className).not.toContain(
      "agents-message__bubble--user-attachments-only",
    );
    expect(bubbleWithout?.querySelector(".expandable-text")).not.toBeNull();
    expect(bubbleWithout?.children).toHaveLength(2);
    withoutChildren.unmount();

    const withChildren = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text="附带图片的用户消息">
          <div data-testid="user-attachments">附件内容</div>
        </UserMessageBubble>
      </I18nProvider>,
    );
    const bubbleWith = withChildren.container.querySelector<HTMLElement>(
      ".agents-message__bubble--user",
    );
    expect(bubbleWith).not.toBeNull();
    const textContainer =
      bubbleWith?.querySelector<HTMLElement>(".expandable-text");
    const attachments = within(bubbleWith!).getByTestId("user-attachments");
    expect(textContainer).not.toBeNull();
    expect(
      textContainer!.compareDocumentPosition(attachments) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    withChildren.unmount();

    const attachmentsOnly = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text={"   \n  "}>
          <div data-testid="only-attachments">纯附件</div>
        </UserMessageBubble>
      </I18nProvider>,
    );
    const bubbleOnly = attachmentsOnly.container.querySelector<HTMLElement>(
      ".agents-message__bubble--user",
    );
    expect(bubbleOnly).not.toBeNull();
    expect(bubbleOnly?.className).toContain(
      "agents-message__bubble--user-attachments-only",
    );
    expect(bubbleOnly?.querySelector(".expandable-text")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "复制用户消息" }),
    ).not.toBeInTheDocument();
    expect(
      within(bubbleOnly!).getByTestId("only-attachments"),
    ).toBeInTheDocument();
  });

  it("折叠态点击复制仍传完整原文，成功切 Check 与 data-copied='true' 并在 1500ms 后复位", async () => {
    vi.useFakeTimers();
    const fullText = Array.from(
      { length: 10 },
      (_, index) => `第 ${index + 1} 行完整原文`,
    ).join("\n");

    const view = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text={fullText} />
      </I18nProvider>,
    );

    const textEl = view.container.querySelector<HTMLElement>(
      ".agents-message__text",
    );
    expect(textEl).not.toBeNull();
    mockContentMetrics(textEl!, { clientHeight: 70, scrollHeight: 280 });
    notifyResize();
    expect(
      screen.getByRole("button", { name: "展开更多" }),
    ).toBeInTheDocument();

    const copyBtn = screen.getByRole("button", { name: "复制用户消息" });
    expect(copyBtn).toHaveAttribute("data-copied", "false");
    expect(copyBtn.querySelector("svg.lucide-copy")).not.toBeNull();
    expect(copyBtn.querySelector("svg.lucide-check")).toBeNull();
    expect(copyBtn.className).not.toContain("agents-message__copy-btn--copied");

    await act(async () => {
      fireEvent.click(copyBtn);
      await Promise.resolve();
    });

    expect(copyTextToClipboardMock).toHaveBeenCalledTimes(1);
    expect(copyTextToClipboardMock).toHaveBeenCalledWith(fullText);
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(copyBtn).toHaveAttribute("data-copied", "true");
    expect(copyBtn.className).toContain("agents-message__copy-btn--copied");
    expect(copyBtn.querySelector("svg.lucide-check")).not.toBeNull();
    expect(copyBtn.querySelector("svg.lucide-copy")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(copyBtn).toHaveAttribute("data-copied", "true");
    expect(copyBtn.querySelector("svg.lucide-check")).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(copyBtn).toHaveAttribute("data-copied", "false");
    expect(copyBtn.className).not.toContain("agents-message__copy-btn--copied");
    expect(copyBtn.querySelector("svg.lucide-copy")).not.toBeNull();
    expect(copyBtn.querySelector("svg.lucide-check")).toBeNull();
  });

  it("1500ms 内连续点击会清除旧定时器并重置 1500ms 复位计时", async () => {
    vi.useFakeTimers();

    render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text="连续点击复制" />
      </I18nProvider>,
    );

    const copyBtn = screen.getByRole("button", { name: "复制用户消息" });

    await act(async () => {
      fireEvent.click(copyBtn);
      await Promise.resolve();
    });
    expect(copyBtn).toHaveAttribute("data-copied", "true");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(copyBtn).toHaveAttribute("data-copied", "true");

    await act(async () => {
      fireEvent.click(copyBtn);
      await Promise.resolve();
    });
    expect(copyTextToClipboardMock).toHaveBeenCalledTimes(2);
    expect(copyBtn).toHaveAttribute("data-copied", "true");

    // 距第一次点击已过去 1600ms（若未清除旧定时器则此时会误复位），距第二次点击仅 600ms。
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(copyBtn).toHaveAttribute("data-copied", "true");
    expect(copyBtn.querySelector("svg.lucide-check")).not.toBeNull();

    // 再过 899ms（距第二次点击 1499ms）仍保持 Check。
    act(() => {
      vi.advanceTimersByTime(899);
    });
    expect(copyBtn).toHaveAttribute("data-copied", "true");

    // 到达第二次点击后整 1500ms 自动复位。
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(copyBtn).toHaveAttribute("data-copied", "false");
    expect(copyBtn.querySelector("svg.lucide-copy")).not.toBeNull();
  });

  it("复制失败（返回 false）保持 Copy 并触发中/英 i18n toast.error", async () => {
    copyTextToClipboardMock.mockResolvedValue(false);

    const zhView = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text="失败场景中文" />
      </I18nProvider>,
    );
    const zhBtn = screen.getByRole("button", { name: "复制用户消息" });
    await act(async () => {
      fireEvent.click(zhBtn);
      await Promise.resolve();
    });
    expect(zhBtn).toHaveAttribute("data-copied", "false");
    expect(zhBtn.querySelector("svg.lucide-copy")).not.toBeNull();
    expect(zhBtn.querySelector("svg.lucide-check")).toBeNull();
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
    expect(toastErrorMock).toHaveBeenCalledWith("复制失败");
    zhView.unmount();

    toastErrorMock.mockReset();
    render(
      <I18nProvider initialLocale="en">
        <UserMessageBubble text="Failure scenario English" />
      </I18nProvider>,
    );
    const enBtn = screen.getByRole("button", { name: "Copy user message" });
    await act(async () => {
      fireEvent.click(enBtn);
      await Promise.resolve();
    });
    expect(enBtn).toHaveAttribute("data-copied", "false");
    expect(enBtn.querySelector("svg.lucide-copy")).not.toBeNull();
    expect(enBtn.querySelector("svg.lucide-check")).toBeNull();
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
    expect(toastErrorMock).toHaveBeenCalledWith("Failed to copy");
  });

  it("复制挂起期间卸载组件后 resolve 不抛错也不更新状态，且卸载会清理已有定时器", async () => {
    vi.useFakeTimers();
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    // 场景 A：复制成功开启 1500ms 定时器后提前卸载，定时器必须被清理。
    const firstView = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text="定时器清理" />
      </I18nProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制用户消息" }));
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(1);
    firstView.unmount();
    expect(vi.getTimerCount()).toBe(0);

    // 场景 B：复制 Promise 挂起未完成时卸载，随后 resolve(true) 与 resolve(false) 均安全跳过 setState/定时器/toast。
    const deferredSuccess = createDeferred<boolean>();
    copyTextToClipboardMock.mockReturnValueOnce(deferredSuccess.promise);
    const pendingSuccessView = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text="挂起成功卸载" />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "复制用户消息" }));
    pendingSuccessView.unmount();

    await act(async () => {
      deferredSuccess.resolve(true);
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(toastErrorMock).not.toHaveBeenCalled();

    const deferredFail = createDeferred<boolean>();
    copyTextToClipboardMock.mockReturnValueOnce(deferredFail.promise);
    const pendingFailView = render(
      <I18nProvider initialLocale="zh">
        <UserMessageBubble text="挂起失败卸载" />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "复制用户消息" }));
    pendingFailView.unmount();

    await act(async () => {
      deferredFail.resolve(false);
      await Promise.resolve();
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("AgentMessageStreamView 实时 user_message（含附件）支持点击复制与失败报错", async () => {
    const userText =
      "请看这张截图\n[附件] clip.png: /data/app/agent-attachments/1/clip.png";
    const state = createMessageStreamState({
      entries: [
        {
          id: "u-live",
          kind: "user_message",
          item: {
            type: "user_message",
            text: userText,
            messageId: "u-live",
          },
        },
      ],
    });

    const view = render(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={state}
          sessionFileLinks={STREAM_FILE_LINKS}
        />
      </I18nProvider>,
    );

    const userBubble = view.container.querySelector<HTMLElement>(
      ".agents-message__entry--user .agents-message__bubble--user",
    );
    expect(userBubble).not.toBeNull();
    expect(
      userBubble?.querySelector(".agents-message__user-attachments"),
    ).not.toBeNull();

    const copyBtn = within(userBubble!).getByRole("button", {
      name: "复制用户消息",
    });
    await act(async () => {
      fireEvent.click(copyBtn);
      await Promise.resolve();
    });
    expect(copyTextToClipboardMock).toHaveBeenCalledWith(userText);
    expect(copyBtn).toHaveAttribute("data-copied", "true");

    copyTextToClipboardMock.mockResolvedValueOnce(false);
    await act(async () => {
      fireEvent.click(copyBtn);
      await Promise.resolve();
    });
    expect(toastErrorMock).toHaveBeenCalledWith("复制失败");
  });

  it("AgentTuiArchiveMarkdownView JSON 归档与 TUI › 归档用户卡均可复制与失败报错", async () => {
    const jsonUserText = "JSON 归档里的用户提示词\n第二行";
    commandMocks.readAgentSessionTerminal.mockResolvedValueOnce({
      snapshot: [
        timelineLine({
          type: "user_message",
          text: jsonUserText,
          messageId: "u-json",
        }),
        timelineLine({
          type: "assistant_message",
          text: "归档回复",
          messageId: "a-json",
        }),
      ].join("\n"),
      isActive: false,
    });

    const jsonView = render(
      <I18nProvider initialLocale="zh">
        <AgentTuiArchiveMarkdownView projectId={1} sessionId={101} />
      </I18nProvider>,
    );

    const jsonArticles = await screen.findAllByRole("article");
    const jsonUserCard = jsonArticles.find((card) =>
      card.classList.contains("agents-message__entry--user"),
    );
    expect(jsonUserCard).toBeDefined();

    const jsonCopyBtn = within(jsonUserCard!).getByRole("button", {
      name: "复制用户消息",
    });
    await act(async () => {
      fireEvent.click(jsonCopyBtn);
      await Promise.resolve();
    });
    expect(copyTextToClipboardMock).toHaveBeenCalledWith(jsonUserText);
    expect(jsonCopyBtn).toHaveAttribute("data-copied", "true");

    copyTextToClipboardMock.mockResolvedValueOnce(false);
    await act(async () => {
      fireEvent.click(jsonCopyBtn);
      await Promise.resolve();
    });
    expect(toastErrorMock).toHaveBeenCalledWith("复制失败");
    jsonView.unmount();

    copyTextToClipboardMock.mockClear();
    toastErrorMock.mockClear();

    commandMocks.readAgentSessionTerminal.mockResolvedValueOnce({
      snapshot: [
        "› 第一问第一行",
        "›",
        "› 第一问第二行",
        "",
        "# 结论一",
        "",
      ].join("\n"),
      isActive: false,
    });

    render(
      <I18nProvider initialLocale="en">
        <AgentTuiArchiveMarkdownView projectId={1} sessionId={102} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Copy user message" }),
      ).toBeInTheDocument();
    });
    const tuiCopyBtn = screen.getByRole("button", {
      name: "Copy user message",
    });
    await act(async () => {
      fireEvent.click(tuiCopyBtn);
      await Promise.resolve();
    });
    expect(copyTextToClipboardMock).toHaveBeenCalledWith(
      "第一问第一行\n\n第一问第二行",
    );
    expect(tuiCopyBtn).toHaveAttribute("data-copied", "true");

    copyTextToClipboardMock.mockResolvedValueOnce(false);
    await act(async () => {
      fireEvent.click(tuiCopyBtn);
      await Promise.resolve();
    });
    expect(toastErrorMock).toHaveBeenCalledWith("Failed to copy");
  });
});
