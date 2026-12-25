import { act, render } from "@testing-library/react";
import hljsCore from "highlight.js/lib/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  clearCodeHighlightCacheForTest,
  CODE_HIGHLIGHT_CACHE_MAX_CHARS,
  CODE_HIGHLIGHT_CACHE_MAX_ENTRIES,
  DEFERRED_HIGHLIGHT_CHAR_THRESHOLD,
  getCachedHighlight,
  setCachedHighlight,
} from "./code-highlight-cache";
import { MessageCodeBlock } from "./message-code-block";

interface ManualRafQueue {
  flushAll: () => number;
  pendingCount: () => number;
  cancelSpy: ReturnType<typeof vi.spyOn>;
  requestSpy: ReturnType<typeof vi.spyOn>;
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

  return {
    flushAll: () => {
      let total = 0;
      while (callbacks.size > 0) {
        const batch = [...callbacks.entries()];
        callbacks.clear();
        act(() => {
          for (const [, callback] of batch) {
            callback(16);
          }
        });
        total += batch.length;
      }
      return total;
    },
    pendingCount: () => callbacks.size,
    cancelSpy,
    requestSpy,
    restore: () => {
      requestSpy.mockRestore();
      cancelSpy.mockRestore();
    },
  };
}

function makeCodeOfLength(length: number, seed = "a"): string {
  const prefix = `const ${seed} = "`;
  const suffix = `";`;
  return `${prefix}${"x".repeat(Math.max(0, length - prefix.length - suffix.length))}${suffix}`;
}

describe("code-highlight-cache 有界 LRU 缓存", () => {
  beforeEach(() => {
    clearCodeHighlightCacheForTest();
  });

  afterEach(() => {
    clearCodeHighlightCacheForTest();
  });

  it("导出上限常量并区分未缓存 undefined 与已缓存失败 null", () => {
    expect(CODE_HIGHLIGHT_CACHE_MAX_ENTRIES).toBe(200);
    expect(CODE_HIGHLIGHT_CACHE_MAX_CHARS).toBe(2_000_000);

    expect(getCachedHighlight("ts:missing")).toBeUndefined();
    setCachedHighlight("ts:fail", null);
    expect(getCachedHighlight("ts:fail")).toBeNull();
    setCachedHighlight("ts:ok", "<span>ok</span>");
    expect(getCachedHighlight("ts:ok")).toBe("<span>ok</span>");

    clearCodeHighlightCacheForTest();
    expect(getCachedHighlight("ts:ok")).toBeUndefined();
  });

  it("超出条数上限时淘汰最旧项且读取命中刷新 LRU 顺序", () => {
    for (let i = 0; i < CODE_HIGHLIGHT_CACHE_MAX_ENTRIES; i += 1) {
      setCachedHighlight(`k-${i}`, `<span>${i}</span>`);
    }
    // 访问 k-0 刷新其活跃度
    expect(getCachedHighlight("k-0")).toBe("<span>0</span>");

    setCachedHighlight("k-200", "<span>200</span>");
    expect(getCachedHighlight("k-0")).toBe("<span>0</span>");
    expect(getCachedHighlight("k-1")).toBeUndefined();
    expect(getCachedHighlight("k-200")).toBe("<span>200</span>");
  });

  it("超出总字符预算时淘汰最旧项，单条超预算直接跳过且不清空既有缓存", () => {
    const chunk = "a".repeat(800_000);
    setCachedHighlight("big-1", chunk);
    setCachedHighlight("big-2", chunk);
    // 单条超过总预算：不写入且不影响已有条目
    setCachedHighlight("huge", "z".repeat(CODE_HIGHLIGHT_CACHE_MAX_CHARS + 1));
    expect(getCachedHighlight("huge")).toBeUndefined();
    expect(getCachedHighlight("big-1")).toBe(chunk);
    expect(getCachedHighlight("big-2")).toBe(chunk);

    // 写入 800_000 后总计 2_400_000 > 2_000_000 -> 淘汰 big-1
    setCachedHighlight("big-3", chunk);
    expect(getCachedHighlight("big-1")).toBeUndefined();
    expect(getCachedHighlight("big-2")).toBe(chunk);
    expect(getCachedHighlight("big-3")).toBe(chunk);

    // 覆盖已有键时扣减旧字符预算，避免误淘汰 big-2
    setCachedHighlight("big-3", "b".repeat(400_000));
    setCachedHighlight("big-4", "c".repeat(800_000));
    expect(getCachedHighlight("big-2")).toBe(chunk);
    expect(getCachedHighlight("big-3")).toBe("b".repeat(400_000));
    expect(getCachedHighlight("big-4")).toBe("c".repeat(800_000));
  });
});

describe("MessageCodeBlock 延迟高亮与缓存复用", () => {
  let raf: ManualRafQueue;

  beforeEach(() => {
    clearCodeHighlightCacheForTest();
    raf = installManualRafQueue();
  });

  afterEach(() => {
    raf.restore();
    vi.restoreAllMocks();
    clearCodeHighlightCacheForTest();
  });

  it("阈值常量为 2000，恰好 2000 字符的非流式块同步高亮且不调度 rAF", () => {
    expect(DEFERRED_HIGHLIGHT_CHAR_THRESHOLD).toBe(2_000);
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const code = makeCodeOfLength(2_000, "boundary");

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={code} />
      </I18nProvider>,
    );

    expect(highlightSpy).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
    expect(container.querySelector("pre code .hljs-keyword")).not.toBeNull();
  });

  it("超过 2000 字符的非流式块首帧纯文本、rAF 后高亮，重挂载命中缓存跳过 hljs.highlight", () => {
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const longCode = makeCodeOfLength(2_001, "longBlock");

    const view = render(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={longCode} />
      </I18nProvider>,
    );

    // 首帧纯文本，不调用 hljs.highlight，等待 rAF
    expect(highlightSpy).toHaveBeenCalledTimes(0);
    expect(raf.pendingCount()).toBe(1);
    expect(view.container.querySelector("pre code .hljs-keyword")).toBeNull();
    expect(view.container.querySelector("pre code")?.textContent).toBe(
      longCode,
    );

    // flush rAF 后异步高亮并写入缓存
    act(() => {
      raf.flushAll();
    });
    expect(highlightSpy).toHaveBeenCalledTimes(1);
    expect(
      view.container.querySelector("pre code .hljs-keyword"),
    ).not.toBeNull();

    // 切换到另一段未缓存超长代码时，在下一帧 rAF 前必须渲染纯文本而非旧代码高亮 HTML
    const otherLongCode = makeCodeOfLength(2_005, "otherLong");
    view.rerender(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={otherLongCode} />
      </I18nProvider>,
    );
    expect(view.container.querySelector("pre code .hljs-keyword")).toBeNull();
    expect(view.container.querySelector("pre code")?.textContent).toBe(
      otherLongCode,
    );
    act(() => {
      raf.flushAll();
    });
    expect(highlightSpy).toHaveBeenCalledTimes(2);
    view.unmount();

    // 重挂载命中缓存：同步高亮且跳过 hljs.highlight 与 rAF
    const remount = render(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={longCode} />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(2);
    expect(raf.pendingCount()).toBe(0);
    expect(
      remount.container.querySelector("pre code .hljs-keyword"),
    ).not.toBeNull();
  });

  it("卸载或 props 变更前取消待执行的 rAF，避免过期高亮计算", () => {
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const codeA = makeCodeOfLength(2_050, "first");
    const codeB = makeCodeOfLength(2_050, "second");

    const view = render(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={codeA} />
      </I18nProvider>,
    );
    expect(raf.pendingCount()).toBe(1);

    // 变更 code 取消旧 rAF 并调度新 rAF
    view.rerender(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={codeB} />
      </I18nProvider>,
    );
    expect(raf.cancelSpy).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(1);

    // 卸载取消当前 rAF
    view.unmount();
    expect(raf.cancelSpy).toHaveBeenCalledTimes(2);
    expect(raf.pendingCount()).toBe(0);
    expect(highlightSpy).toHaveBeenCalledTimes(0);
  });

  it("流式 150ms 节流结算写入缓存，转非流式时命中缓存", () => {
    vi.useFakeTimers();
    try {
      const highlightSpy = vi.spyOn(hljsCore, "highlight");
      const code = "const streamed = 1;";

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <MessageCodeBlock
            className="language-ts"
            code={code}
            isStreaming={true}
          />
        </I18nProvider>,
      );
      expect(highlightSpy).toHaveBeenCalledTimes(1);

      // 流式转非流式：直接命中缓存，不再次调用 hljs.highlight
      rerender(
        <I18nProvider initialLocale="zh">
          <MessageCodeBlock
            className="language-ts"
            code={code}
            isStreaming={false}
          />
        </I18nProvider>,
      );
      expect(highlightSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("高亮异常缓存 null 不重复调用 hljs.highlight，未注册语言不调用也不调度 rAF", () => {
    const failingSpy = vi
      .spyOn(hljsCore, "highlight")
      .mockImplementation(() => {
        throw new Error("boom");
      });
    const badCode = "const bad = 1;";
    const first = render(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={badCode} />
      </I18nProvider>,
    );
    expect(first.container.querySelector("pre code")?.textContent).toBe(
      badCode,
    );
    expect(failingSpy).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = render(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock className="language-ts" code={badCode} />
      </I18nProvider>,
    );
    expect(second.container.querySelector("pre code")?.textContent).toBe(
      badCode,
    );
    expect(failingSpy).toHaveBeenCalledTimes(1);
    second.unmount();

    // 未注册语言（即使超过阈值）不调用 hljs.highlight 也不调度 rAF
    const longUnknown = makeCodeOfLength(2_050, "unknownLang");
    const unknown = render(
      <I18nProvider initialLocale="zh">
        <MessageCodeBlock
          className="language-unknown-lang"
          code={longUnknown}
        />
      </I18nProvider>,
    );
    expect(unknown.container.querySelector("pre code")?.textContent).toBe(
      longUnknown,
    );
    expect(failingSpy).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
  });
});
