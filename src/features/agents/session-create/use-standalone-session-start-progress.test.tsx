import { listen } from "@tauri-apps/api/event";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  STANDALONE_SESSION_START_PROGRESS_EVENT,
  isStandaloneSessionStartProgressEvent,
  type StandaloneSessionStartProgressEvent,
} from "../agent-session-commands";
import { createStandaloneStartRequestId } from "./standalone-session-events";
import {
  useStandaloneSessionStartProgress,
  useStandaloneSessionStartProgressMessage,
  type UseStandaloneSessionStartProgressMessageOptions,
} from "./use-standalone-session-start-progress";

const listenMock = vi.mocked(listen);

function captureStandaloneProgressListener() {
  const handlers = new Map<
    string,
    (event: { payload: StandaloneSessionStartProgressEvent }) => void
  >();
  listenMock.mockImplementation(async (name, handler) => {
    handlers.set(
      name,
      handler as (event: {
        payload: StandaloneSessionStartProgressEvent;
      }) => void,
    );
    const unlisten = vi.fn<() => void>();
    return unlisten;
  });
  return {
    emit(payload: unknown) {
      handlers.get(STANDALONE_SESSION_START_PROGRESS_EVENT)?.({
        payload: payload as StandaloneSessionStartProgressEvent,
      });
    },
  };
}

function makeWrapper(locale: "zh" | "en" = "zh") {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider fixedLocale={locale}>{children}</I18nProvider>;
  };
}

describe("isStandaloneSessionStartProgressEvent", () => {
  it("accepts valid payloads and rejects malformed or blank requestId payloads", () => {
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-1",
        projectId: 1,
        phase: "creating_worktree",
      }),
    ).toBe(true);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-inc-1",
        projectId: 1,
        phase: "copying_worktree_includes",
        command: ".worktreeinclude",
      }),
    ).toBe(true);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-inc-2",
        projectId: 1,
        phase: "copying_worktree_includes",
      }),
    ).toBe(true);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-2",
        projectId: 1,
        phase: "running_setup_command",
      }),
    ).toBe(true);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-3",
        projectId: 1,
        phase: "starting_session",
      }),
    ).toBe(true);

    expect(isStandaloneSessionStartProgressEvent(null)).toBe(false);
    expect(isStandaloneSessionStartProgressEvent("invalid")).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: 123,
        projectId: 1,
        phase: "creating_worktree",
      }),
    ).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "   ",
        projectId: 1,
        phase: "creating_worktree",
      }),
    ).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-4",
        projectId: "1",
        phase: "creating_worktree",
      }),
    ).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-5",
        projectId: 1,
        phase: "unknown_phase",
      }),
    ).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-6",
        projectId: 1,
        phase: "creating_worktree",
        command: "git worktree add -B sa-1 /tmp/wt/sa-1 main",
      }),
    ).toBe(true);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-7",
        projectId: 1,
        phase: "creating_worktree",
        command: 123,
      }),
    ).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-8",
        projectId: 1,
        phase: "creating_worktree",
        command: null,
      }),
    ).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-9",
        projectId: 1,
        phase: "creating_worktree",
        command: {},
      }),
    ).toBe(false);
    expect(
      isStandaloneSessionStartProgressEvent({
        requestId: "req-10",
        projectId: 1,
        phase: "creating_worktree",
        command: false,
      }),
    ).toBe(false);
  });
});

describe("createStandaloneStartRequestId", () => {
  it("generates unique non-empty ids with and without crypto.randomUUID", () => {
    const id1 = createStandaloneStartRequestId();
    const id2 = createStandaloneStartRequestId();
    expect(id1.trim().length).toBeGreaterThan(0);
    expect(id1).not.toBe(id2);

    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
    });
    try {
      const fallback1 = createStandaloneStartRequestId();
      const fallback2 = createStandaloneStartRequestId();
      expect(fallback1).toMatch(/^standalone-start-/);
      expect(fallback1).not.toBe(fallback2);
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        value: originalCrypto,
        configurable: true,
      });
    }
  });
});

describe("useStandaloneSessionStartProgressMessage", () => {
  beforeEach(() => {
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn<() => void>());
  });

  it("maps phases for matching projectId and requestId, ignores mismatched events, and supports sending initial message", async () => {
    const progress = captureStandaloneProgressListener();
    const initialProps: UseStandaloneSessionStartProgressMessageOptions = {
      projectId: 1,
      requestId: "req-active",
      isStartingSession: true,
    };
    const { result, rerender } = renderHook(
      (props: UseStandaloneSessionStartProgressMessageOptions) =>
        useStandaloneSessionStartProgressMessage(props),
      {
        initialProps,
        wrapper: makeWrapper("zh"),
      },
    );

    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );
    expect(result.current).toMatch(/正在(创建|启动).*会话/);

    // 隔离反例: 非法负载 / 不匹配 projectId / 不匹配 requestId 均忽略
    act(() => {
      progress.emit(null);
      progress.emit({
        requestId: "req-active",
        projectId: 999,
        phase: "creating_worktree",
      });
      progress.emit({
        requestId: "req-other",
        projectId: 1,
        phase: "creating_worktree",
      });
    });
    expect(result.current).toMatch(/正在(创建|启动).*会话/);

    act(() => {
      progress.emit({
        requestId: "req-active",
        projectId: 1,
        phase: "creating_worktree",
      });
    });
    expect(result.current).toMatch(/worktree/i);

    // 隔离反例: requestId 或 projectId 变更时，旧 progress 不得泄露
    rerender({
      projectId: 1,
      requestId: "req-rotated",
      isStartingSession: true,
    });
    expect(result.current).toMatch(/正在(创建|启动).*会话/);

    rerender({
      projectId: 2,
      requestId: "req-active",
      isStartingSession: true,
    });
    expect(result.current).toMatch(/正在(创建|启动).*会话/);

    // 切回原上下文重新推送各阶段
    rerender({
      projectId: 1,
      requestId: "req-active",
      isStartingSession: true,
    });
    act(() => {
      progress.emit({
        requestId: "req-active",
        projectId: 1,
        phase: "running_setup_command",
      });
    });
    expect(result.current).toMatch(/初始化命令/);

    act(() => {
      progress.emit({
        requestId: "req-active",
        projectId: 1,
        phase: "starting_session",
      });
    });
    expect(result.current).toMatch(/正在(创建|启动).*会话/);

    rerender({
      projectId: 1,
      requestId: "req-active",
      isStartingSession: true,
      isSendingInitialMessage: true,
    });
    expect(result.current).toMatch(/发送.*消息/);

    // 隔离反例: isStartingSession 为 false 时即便 isSendingInitialMessage 为 true 也返回默认启动文案
    rerender({
      projectId: 1,
      requestId: "req-active",
      isStartingSession: false,
      isSendingInitialMessage: true,
    });
    expect(result.current).toMatch(/正在(创建|启动).*会话/);

    // 关闭后再次以新 requestId 启动不得沿用旧 phase；requestId 为 null 时忽略事件
    rerender({
      projectId: 1,
      requestId: null,
      isStartingSession: true,
    });
    act(() => {
      progress.emit({
        requestId: "req-active",
        projectId: 1,
        phase: "creating_worktree",
      });
    });
    expect(result.current).toMatch(/正在(创建|启动).*会话/);
  });

  it("renders English copy when locale is en", async () => {
    const progress = captureStandaloneProgressListener();
    const initialProps: UseStandaloneSessionStartProgressMessageOptions = {
      projectId: 1,
      requestId: "req-en",
      isStartingSession: true,
    };
    const { result, rerender } = renderHook(
      (props: UseStandaloneSessionStartProgressMessageOptions) =>
        useStandaloneSessionStartProgressMessage(props),
      {
        initialProps,
        wrapper: makeWrapper("en"),
      },
    );

    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );
    expect(result.current).toMatch(/Starting.*session/i);

    act(() => {
      progress.emit({
        requestId: "req-en",
        projectId: 1,
        phase: "creating_worktree",
      });
    });
    expect(result.current).toMatch(/Creating worktree/i);

    act(() => {
      progress.emit({
        requestId: "req-en",
        projectId: 1,
        phase: "running_setup_command",
      });
    });
    expect(result.current).toMatch(/Running setup command/i);

    rerender({
      projectId: 1,
      requestId: "req-en",
      isStartingSession: true,
      isSendingInitialMessage: true,
    });
    expect(result.current).toMatch(/Sending initial message/i);
  });
});

describe("useStandaloneSessionStartProgress", () => {
  beforeEach(() => {
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn<() => void>());
  });

  it("guards re-entrant beginStart, tracks sending phase, and safely handles unmounted callbacks", async () => {
    const progress = captureStandaloneProgressListener();
    const { result, unmount } = renderHook(
      () => useStandaloneSessionStartProgress(7),
      { wrapper: makeWrapper("zh") },
    );

    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    let firstRequestId: string | null = null;
    let duplicateRequestId: string | null = null;
    act(() => {
      firstRequestId = result.current.beginStart();
      duplicateRequestId = result.current.beginStart();
    });
    expect(firstRequestId).toEqual(expect.any(String));
    expect(duplicateRequestId).toBeNull();
    expect(result.current.isStarting).toBe(true);

    act(() => {
      progress.emit({
        requestId: firstRequestId!,
        projectId: 7,
        phase: "creating_worktree",
      });
    });
    expect(result.current.loadingMessage).toMatch(/worktree/i);

    act(() => {
      result.current.markSendingInitialMessage();
    });
    expect(result.current.loadingMessage).toMatch(/发送.*消息/);

    act(() => {
      result.current.finishStart();
    });
    expect(result.current.isStarting).toBe(false);

    // 卸载后调用 markSendingInitialMessage 与 finishStart 不抛异常
    const { markSendingInitialMessage, finishStart } = result.current;
    unmount();
    act(() => {
      markSendingInitialMessage();
      finishStart();
    });
  });
});
