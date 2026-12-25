import { act, renderHook } from "@testing-library/react";
import { useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  deleteAgentSession,
  type AgentSessionListItem,
} from "../agent-session-commands";
import { clearLinkedSessionClientState } from "../clear-linked-session-client-state";
import {
  clearConfirmReturnScrollIntent,
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
} from "../single-window/confirm-return-scroll-intent";
import { useStandaloneSessionDelete } from "../use-standalone-session-delete";
import { useMessageStreamReturnScroll } from "./message-stream-return-scroll";
import {
  createMessageStreamReturnStateWriter,
  readMessageStreamReturnState,
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
} from "./message-stream-return-state";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
  };
});

vi.mock("../../../shared/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

const deleteAgentSessionMock = vi.mocked(deleteAgentSession);

function createScrollContainer(metrics: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}) {
  const node = document.createElement("div");
  let currentScrollTop = metrics.scrollTop;
  let currentScrollHeight = metrics.scrollHeight;
  let currentClientHeight = metrics.clientHeight;

  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => currentScrollTop,
    set: (value: number) => {
      const maxScrollTop = Math.max(
        0,
        currentScrollHeight - currentClientHeight,
      );
      currentScrollTop = Math.min(Math.max(0, value), maxScrollTop);
    },
  });
  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => currentScrollHeight,
    set: (value: number) => {
      currentScrollHeight = value;
    },
  });
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => currentClientHeight,
    set: (value: number) => {
      currentClientHeight = value;
    },
  });
  return {
    node,
    setClientHeight: (value: number) => {
      currentClientHeight = value;
    },
  };
}

interface HookProps {
  sessionId: number | undefined;
  isActive: boolean;
  isTurnRunning: boolean;
  isInitialized: boolean;
  windowFocused: boolean;
  contentVersion: string;
}

function renderReturnScrollHook(node: HTMLDivElement, initialProps: HookProps) {
  const isPinnedRef = { current: false };
  const result = renderHook(
    (props: HookProps) => {
      const scrollRef = useRef<HTMLDivElement | null>(node);
      return useMessageStreamReturnScroll({
        scrollRef,
        isPinnedRef,
        sessionId: props.sessionId,
        isActive: props.isActive,
        isTurnRunning: props.isTurnRunning,
        isInitialized: props.isInitialized,
        windowFocused: props.windowFocused,
        contentVersion: props.contentVersion,
      });
    },
    { initialProps },
  );
  return { ...result, isPinnedRef };
}

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

let rafCallbacks = new Map<number, FrameRequestCallback>();
let rafNextId = 1;
let rafRequestSpy: ReturnType<typeof vi.spyOn> | null = null;
let rafCancelSpy: ReturnType<typeof vi.spyOn> | null = null;

function flushRaf(): void {
  const batch = [...rafCallbacks.entries()];
  rafCallbacks.clear();
  act(() => {
    for (const [, cb] of batch) {
      cb(performance.now());
    }
  });
}

beforeEach(() => {
  resetConfirmReturnScrollIntentsForTests();
  resetMessageStreamReturnStateCacheForTests();
  vi.clearAllMocks();
  rafCallbacks = new Map();
  rafNextId = 1;
  rafRequestSpy = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((cb) => {
      const id = rafNextId;
      rafNextId += 1;
      rafCallbacks.set(id, cb);
      return id;
    });
  rafCancelSpy = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation((id) => {
      rafCallbacks.delete(id);
    });
});

afterEach(() => {
  rafRequestSpy?.mockRestore();
  rafCancelSpy?.mockRestore();
  rafRequestSpy = null;
  rafCancelSpy = null;
});

describe("useMessageStreamReturnScroll confirm_bottom 意图消费", () => {
  it("挂起 confirmToken 时 isActive false -> true 滚到底、消费 token 并写入底部偏移", () => {
    const sessionId = 101;
    const sessionKey = sessionConfirmReturnScrollKey(sessionId);
    const { node } = createScrollContainer({
      scrollTop: 120,
      scrollHeight: 1200,
      clientHeight: 300,
    });
    const writer = createMessageStreamReturnStateWriter(sessionId);
    writeMessageStreamReturnState(writer, {
      scrollOffset: 120,
      wasTurnRunning: false,
    });

    const { rerender, isPinnedRef } = renderReturnScrollHook(node, {
      sessionId,
      isActive: false,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });

    act(() => {
      requestConfirmReturnScroll(sessionKey);
    });
    rerender({
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });
    flushRaf();

    expect(node.scrollTop).toBe(900);
    expect(isPinnedRef.current).toBe(true);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
    expect(readMessageStreamReturnState(sessionId)).toEqual({
      scrollOffset: 900,
      wasTurnRunning: false,
    });
  });

  it("isActive 已为 true 时新 confirmToken 到达立即滚到底并消费", () => {
    const sessionId = 102;
    const sessionKey = sessionConfirmReturnScrollKey(sessionId);
    const { node } = createScrollContainer({
      scrollTop: 80,
      scrollHeight: 1000,
      clientHeight: 250,
    });

    const { isPinnedRef } = renderReturnScrollHook(node, {
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });

    expect(node.scrollTop).toBe(80);
    act(() => {
      requestConfirmReturnScroll(sessionKey);
    });
    flushRaf();

    expect(node.scrollTop).toBe(750);
    expect(isPinnedRef.current).toBe(true);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
    expect(readMessageStreamReturnState(sessionId)).toEqual({
      scrollOffset: 750,
      wasTurnRunning: false,
    });
  });

  it("未初始化期间不提前消费 token，也不提前滚底；isInitialized 变 true 后落地并消费", () => {
    const sessionId = 103;
    const sessionKey = sessionConfirmReturnScrollKey(sessionId);
    const { node } = createScrollContainer({
      scrollTop: 40,
      scrollHeight: 1100,
      clientHeight: 300,
    });

    const token = requestConfirmReturnScroll(sessionKey);
    const { rerender, isPinnedRef } = renderReturnScrollHook(node, {
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: false,
      windowFocused: true,
      contentVersion: "v1",
    });

    expect(node.scrollTop).toBe(40);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBe(token);
    expect(isPinnedRef.current).toBe(false);

    rerender({
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v2",
    });
    flushRaf();

    expect(node.scrollTop).toBe(800);
    expect(isPinnedRef.current).toBe(true);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
    expect(readMessageStreamReturnState(sessionId)).toEqual({
      scrollOffset: 800,
      wasTurnRunning: false,
    });
  });

  it("clientHeight 为 0 时不提前消费 token，恢复可见高度后落地并消费", () => {
    const sessionId = 104;
    const sessionKey = sessionConfirmReturnScrollKey(sessionId);
    const { node, setClientHeight } = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 0,
    });

    const token = requestConfirmReturnScroll(sessionKey);
    const { rerender, isPinnedRef } = renderReturnScrollHook(node, {
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });

    expect(peekConfirmReturnScrollToken(sessionKey)).toBe(token);
    expect(isPinnedRef.current).toBe(false);

    setClientHeight(300);
    rerender({
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v2",
    });
    flushRaf();

    expect(node.scrollTop).toBe(600);
    expect(isPinnedRef.current).toBe(true);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
  });

  it("外部 clear 后回退至已保存偏移而不误滚底（有偏移恢复偏移，无偏移保持当前位置）", () => {
    const sessionWithOffset = 105;
    const keyWithOffset = sessionConfirmReturnScrollKey(sessionWithOffset);
    writeMessageStreamReturnState(
      createMessageStreamReturnStateWriter(sessionWithOffset),
      { scrollOffset: 210, wasTurnRunning: false },
    );
    const { node: nodeWithOffset } = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 300,
    });

    requestConfirmReturnScroll(keyWithOffset);
    const renderedWithOffset = renderReturnScrollHook(nodeWithOffset, {
      sessionId: sessionWithOffset,
      isActive: true,
      isTurnRunning: false,
      isInitialized: false,
      windowFocused: true,
      contentVersion: "v1",
    });

    act(() => {
      clearConfirmReturnScrollIntent(keyWithOffset);
    });
    renderedWithOffset.rerender({
      sessionId: sessionWithOffset,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v2",
    });
    flushRaf();

    expect(nodeWithOffset.scrollTop).toBe(210);
    expect(renderedWithOffset.isPinnedRef.current).toBe(false);

    const sessionWithoutOffset = 106;
    const keyWithoutOffset =
      sessionConfirmReturnScrollKey(sessionWithoutOffset);
    const { node: nodeWithoutOffset } = createScrollContainer({
      scrollTop: 55,
      scrollHeight: 1200,
      clientHeight: 300,
    });

    requestConfirmReturnScroll(keyWithoutOffset);
    const renderedWithoutOffset = renderReturnScrollHook(nodeWithoutOffset, {
      sessionId: sessionWithoutOffset,
      isActive: true,
      isTurnRunning: false,
      isInitialized: false,
      windowFocused: true,
      contentVersion: "v1",
    });

    act(() => {
      clearConfirmReturnScrollIntent(keyWithoutOffset);
    });
    renderedWithoutOffset.rerender({
      sessionId: sessionWithoutOffset,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v2",
    });
    flushRaf();

    expect(nodeWithoutOffset.scrollTop).toBe(55);
    expect(renderedWithoutOffset.isPinnedRef.current).toBe(false);
  });

  it("消费 token 后（蓝点）切走再切回恢复离开前偏移，不跳底", () => {
    const sessionId = 107;
    const sessionKey = sessionConfirmReturnScrollKey(sessionId);
    const { node } = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 300,
    });

    requestConfirmReturnScroll(sessionKey);
    const { rerender, isPinnedRef } = renderReturnScrollHook(node, {
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });
    flushRaf();
    expect(node.scrollTop).toBe(900);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();

    // 用户上翻阅读后切走
    node.scrollTop = 320;
    rerender({
      sessionId,
      isActive: false,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });

    // 切回（无新 confirmToken）保持 320
    node.scrollTop = 0;
    rerender({
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });
    flushRaf();

    expect(node.scrollTop).toBe(320);
    expect(isPinnedRef.current).toBe(false);
  });

  it("sessionId 为 undefined 时不崩溃且不消费其他键", () => {
    const otherKey = sessionConfirmReturnScrollKey(999);
    const token = requestConfirmReturnScroll(otherKey);
    const { node } = createScrollContainer({
      scrollTop: 15,
      scrollHeight: 600,
      clientHeight: 200,
    });

    renderReturnScrollHook(node, {
      sessionId: undefined,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });

    expect(node.scrollTop).toBe(15);
    expect(peekConfirmReturnScrollToken(otherKey)).toBe(token);
  });

  it("未初始化期间到达的新 confirmToken 覆盖旧 token，初始化完成后仅消费最新 token", () => {
    const sessionId = 108;
    const sessionKey = sessionConfirmReturnScrollKey(sessionId);
    const { node } = createScrollContainer({
      scrollTop: 20,
      scrollHeight: 1000,
      clientHeight: 250,
    });

    requestConfirmReturnScroll(sessionKey);
    const { rerender, isPinnedRef } = renderReturnScrollHook(node, {
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: false,
      windowFocused: true,
      contentVersion: "v1",
    });

    let newerToken = 0;
    act(() => {
      newerToken = requestConfirmReturnScroll(sessionKey);
    });
    expect(node.scrollTop).toBe(20);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBe(newerToken);

    rerender({
      sessionId,
      isActive: true,
      isTurnRunning: false,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v2",
    });
    flushRaf();

    expect(node.scrollTop).toBe(750);
    expect(isPinnedRef.current).toBe(true);
    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
  });

  it("无 confirmToken 时保留运行态 bottom 滚底分支", () => {
    const sessionId = 109;
    const { node } = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 200,
    });

    const { isPinnedRef } = renderReturnScrollHook(node, {
      sessionId,
      isActive: true,
      isTurnRunning: true,
      isInitialized: true,
      windowFocused: true,
      contentVersion: "v1",
    });
    flushRaf();

    expect(node.scrollTop).toBe(800);
    expect(isPinnedRef.current).toBe(true);
  });
});

describe("Session 删除清理 confirm-return-scroll-intent", () => {
  it("clearLinkedSessionClientState 清理 session 键且不误清同数字 team-collab 键", () => {
    const sessionKey = sessionConfirmReturnScrollKey(55);
    const collabKey = teamCollabConfirmReturnScrollKey(55);
    requestConfirmReturnScroll(sessionKey);
    const collabToken = requestConfirmReturnScroll(collabKey);

    clearLinkedSessionClientState({
      projectId: 1,
      sessionId: 55,
      clearToolTabsForSession: vi.fn(),
      clearSubagentsForSession: vi.fn(),
      removeCachedSession: vi.fn(),
    });

    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
    expect(peekConfirmReturnScrollToken(collabKey)).toBe(collabToken);
  });

  it("useStandaloneSessionDelete executeDeleteSession 清理 session 键且不误清同数字 team-collab 键", async () => {
    const session = makeAgentSession({
      sessionId: 77,
      projectId: 3,
      issueId: null,
    });
    const sessionKey = sessionConfirmReturnScrollKey(77);
    const collabKey = teamCollabConfirmReturnScrollKey(77);
    requestConfirmReturnScroll(sessionKey);
    const collabToken = requestConfirmReturnScroll(collabKey);
    deleteAgentSessionMock.mockResolvedValue({ sessionId: 77 });

    const { result } = renderHook(
      () => {
        const { messages } = useI18n();
        const [, setAllSessions] = useState<AgentSessionListItem[]>([session]);
        return useStandaloneSessionDelete({
          selectedSession: session,
          currentSessionId: 77,
          setAllSessions,
          refreshSessions: vi.fn().mockResolvedValue([]),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages,
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
          removeCachedSession: vi.fn(),
        });
      },
      { wrapper },
    );

    await act(async () => {
      await result.current.executeDeleteSession(session, false);
    });

    expect(peekConfirmReturnScrollToken(sessionKey)).toBeNull();
    expect(peekConfirmReturnScrollToken(collabKey)).toBe(collabToken);
  });
});
