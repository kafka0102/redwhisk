import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  clearConfirmReturnScrollIntent,
  consumeConfirmReturnScrollToken,
  MAX_CONFIRM_RETURN_SCROLL_INTENTS,
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
  usePendingConfirmReturnScrollToken,
} from "./confirm-return-scroll-intent";

beforeEach(() => {
  resetConfirmReturnScrollIntentsForTests();
});

describe("confirm-return-scroll-intent", () => {
  it("命名空间隔离：同数字 sessionId 与 runId 读写和清理互不影响", () => {
    const sessionKey = sessionConfirmReturnScrollKey(42);
    const collabKey = teamCollabConfirmReturnScrollKey(42);

    expect(sessionKey).toBe("session:42");
    expect(collabKey).toBe("team-collab:42");
    expect(sessionKey).not.toBe(collabKey);

    const sessionToken = requestConfirmReturnScroll(sessionKey);
    const collabToken = requestConfirmReturnScroll(collabKey);

    expect(sessionToken).toBeGreaterThan(0);
    expect(collabToken).toBeGreaterThan(sessionToken);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBe(sessionToken);
    expect(peekConfirmReturnScrollToken(collabKey)).toBe(collabToken);

    clearConfirmReturnScrollIntent(sessionKey);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
    expect(peekConfirmReturnScrollToken(collabKey)).toBe(collabToken);

    expect(consumeConfirmReturnScrollToken(collabKey, collabToken)).toBe(true);
    expect(peekConfirmReturnScrollToken(collabKey)).toBeNull();
  });

  it("重复请求产生严格递增正整数 token 并响应式通知订阅者", () => {
    const key = sessionConfirmReturnScrollKey(7);
    let renderCount = 0;

    const { result } = renderHook(
      ({ targetKey }) => {
        renderCount += 1;
        return usePendingConfirmReturnScrollToken(targetKey);
      },
      { initialProps: { targetKey: key } },
    );

    expect(result.current).toBeNull();
    const initialRenders = renderCount;

    let firstToken = 0;
    act(() => {
      firstToken = requestConfirmReturnScroll(key);
    });
    expect(firstToken).toBeGreaterThan(0);
    expect(result.current).toBe(firstToken);
    expect(renderCount).toBe(initialRenders + 1);

    let secondToken = 0;
    act(() => {
      secondToken = requestConfirmReturnScroll(key);
    });
    expect(secondToken).toBeGreaterThan(firstToken);
    expect(result.current).toBe(secondToken);
    expect(renderCount).toBe(initialRenders + 2);
  });

  it("consumeConfirmReturnScrollToken 仅在 token 严格匹配时删除并通知", () => {
    const key = sessionConfirmReturnScrollKey(9);
    let renderCount = 0;

    const { result } = renderHook(() => {
      renderCount += 1;
      return usePendingConfirmReturnScrollToken(key);
    });

    // 键不存在时消费：返回 false 且不触发重渲染
    const emptyRenders = renderCount;
    act(() => {
      expect(consumeConfirmReturnScrollToken(key, 1)).toBe(false);
    });
    expect(renderCount).toBe(emptyRenders);

    let currentToken = 0;
    act(() => {
      currentToken = requestConfirmReturnScroll(key);
    });
    const afterRequestRenders = renderCount;

    // token 不匹配时消费：保留当前 token 且不触发重渲染
    act(() => {
      expect(consumeConfirmReturnScrollToken(key, currentToken - 1)).toBe(
        false,
      );
    });
    expect(peekConfirmReturnScrollToken(key)).toBe(currentToken);
    expect(renderCount).toBe(afterRequestRenders);

    // 匹配消费：删除并通知
    act(() => {
      expect(consumeConfirmReturnScrollToken(key, currentToken)).toBe(true);
    });
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(result.current).toBeNull();
    expect(renderCount).toBe(afterRequestRenders + 1);
  });

  it("clearConfirmReturnScrollIntent 存在时删除并通知，不存在时不通知", () => {
    const key = teamCollabConfirmReturnScrollKey(11);
    let renderCount = 0;

    const { result } = renderHook(() => {
      renderCount += 1;
      return usePendingConfirmReturnScrollToken(key);
    });

    const emptyRenders = renderCount;
    act(() => {
      clearConfirmReturnScrollIntent(key);
    });
    expect(renderCount).toBe(emptyRenders);

    act(() => {
      requestConfirmReturnScroll(key);
    });
    const afterRequestRenders = renderCount;
    expect(result.current).not.toBeNull();

    act(() => {
      clearConfirmReturnScrollIntent(key);
    });
    expect(result.current).toBeNull();
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(renderCount).toBe(afterRequestRenders + 1);
  });

  it("usePendingConfirmReturnScrollToken(null) 返回 null 且不受请求通知影响", () => {
    let renderCount = 0;
    const { result } = renderHook(() => {
      renderCount += 1;
      return usePendingConfirmReturnScrollToken(null);
    });

    expect(result.current).toBeNull();
    const initialRenders = renderCount;

    act(() => {
      requestConfirmReturnScroll(sessionConfirmReturnScrollKey(1));
    });
    expect(result.current).toBeNull();
    expect(renderCount).toBe(initialRenders);
  });

  it("达到 LRU 上限 200 时淘汰最久未访问键", () => {
    expect(MAX_CONFIRM_RETURN_SCROLL_INTENTS).toBe(200);

    const tokens = new Map<string, number>();
    for (let i = 1; i <= MAX_CONFIRM_RETURN_SCROLL_INTENTS; i += 1) {
      const key = sessionConfirmReturnScrollKey(i);
      tokens.set(key, requestConfirmReturnScroll(key));
    }

    // 访问 key 1 刷新其活跃度，使 key 2 成为最久未访问键
    const key1 = sessionConfirmReturnScrollKey(1);
    const key2 = sessionConfirmReturnScrollKey(2);
    expect(peekConfirmReturnScrollToken(key1)).toBe(tokens.get(key1));

    const { result } = renderHook(() =>
      usePendingConfirmReturnScrollToken(key2),
    );
    expect(result.current).toBe(tokens.get(key2));

    const key201 = sessionConfirmReturnScrollKey(201);
    let token201 = 0;
    act(() => {
      token201 = requestConfirmReturnScroll(key201);
    });

    expect(result.current).toBeNull();
    expect(peekConfirmReturnScrollToken(key1)).toBe(tokens.get(key1));
    expect(peekConfirmReturnScrollToken(key2)).toBeNull();
    expect(peekConfirmReturnScrollToken(key201)).toBe(token201);
  });

  it("同键多订阅者卸载其一时仍持续通知其余订阅者", () => {
    const key = sessionConfirmReturnScrollKey(303);
    const first = renderHook(() => usePendingConfirmReturnScrollToken(key));
    const second = renderHook(() => usePendingConfirmReturnScrollToken(key));

    first.unmount();

    let token = 0;
    act(() => {
      token = requestConfirmReturnScroll(key);
    });
    expect(second.result.current).toBe(token);
  });
});
