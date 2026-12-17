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
import type { StandaloneSessionStartContext } from "../single-window/single-window-draft-session";
import { createStandaloneStartRequestId } from "./standalone-session-events";
import { useStandaloneSessionStartProgress } from "./use-standalone-session-start-progress";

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

function makeContext(
  overrides: Partial<StandaloneSessionStartContext> = {},
): StandaloneSessionStartContext {
  return {
    workspaceMode: "worktree",
    targetBranch: "main",
    hasWorktreeInclude: true,
    worktreeSetupCommand: "pnpm install",
    displayMode: "json",
    agentName: "Codex",
    modelId: "gpt-5.3-codex",
    initialMessage: "实现步骤进度\n补充单测",
    ...overrides,
  };
}

describe("useStandaloneSessionStartProgress", () => {
  beforeEach(() => {
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn<() => void>());
  });

  it("JSON + Worktree + .worktreeinclude + setup 生成 5 步并随事件与 markSendingInitialMessage 推进", async () => {
    const progress = captureStandaloneProgressListener();
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });

    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    let reqId: string | null = null;
    act(() => {
      reqId = result.current.beginStart(makeContext());
    });
    expect(reqId).toEqual(expect.any(String));
    expect(result.current.isStarting).toBe(true);
    expect(result.current.startProgress.title).toBe("正在创建智能体会话…");
    expect(result.current.startProgress.activeIndex).toBe(0);
    expect(result.current.startProgress.steps).toEqual([
      {
        key: "creating_worktree",
        label: "创建 worktree",
        detail: "基于 main",
        fullDetail: "基于 main",
        status: "active",
      },
      {
        key: "copying_worktree_includes",
        label: "复制包含清单",
        detail: ".worktreeinclude",
        fullDetail: ".worktreeinclude",
        status: "pending",
      },
      {
        key: "running_setup_command",
        label: "执行初始化命令",
        detail: "pnpm install",
        fullDetail: "pnpm install",
        status: "pending",
      },
      {
        key: "starting_session",
        label: "创建智能体会话",
        detail: "Codex · gpt-5.3-codex",
        fullDetail: "Codex · gpt-5.3-codex",
        status: "pending",
      },
      {
        key: "sending_initial_message",
        label: "发送首条消息",
        detail: "实现步骤进度 ; 补充单测",
        fullDetail: "实现步骤进度\n补充单测",
        status: "pending",
      },
    ]);

    const worktreeCmd = "git worktree add -B sa-1 '/tmp/wt dir' main";
    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "creating_worktree",
        command: worktreeCmd,
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(0);
    expect(result.current.startProgress.steps[0]).toMatchObject({
      status: "active",
      detail: worktreeCmd,
      fullDetail: worktreeCmd,
    });

    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "copying_worktree_includes",
        command: ".worktreeinclude",
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(1);
    expect(result.current.startProgress.steps[0].status).toBe("done");
    expect(result.current.startProgress.steps[1].status).toBe("active");

    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "running_setup_command",
        command: "pnpm install",
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(2);

    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "starting_session",
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(3);

    act(() => {
      result.current.markSendingInitialMessage();
    });
    expect(result.current.startProgress.activeIndex).toBe(4);
    expect(
      result.current.startProgress.steps.map((step) => step.status),
    ).toEqual(["done", "done", "done", "done", "active"]);
  });

  it("JSON + Worktree + .worktreeinclude 无 setup 生成 4 步", async () => {
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    act(() => {
      result.current.beginStart(
        makeContext({
          hasWorktreeInclude: true,
          worktreeSetupCommand: "  \n ",
        }),
      );
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "starting_session",
      "sending_initial_message",
    ]);
  });

  it("JSON + Worktree 无清单有 setup 生成 4 步", async () => {
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    act(() => {
      result.current.beginStart(
        makeContext({
          hasWorktreeInclude: false,
          worktreeSetupCommand: "pnpm install",
        }),
      );
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "creating_worktree",
      "running_setup_command",
      "starting_session",
      "sending_initial_message",
    ]);
  });

  it("JSON + 当前分支即使 hasWorktreeInclude 为 true 且存在 setup 命令仍仅 2 步", async () => {
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    act(() => {
      result.current.beginStart(
        makeContext({
          workspaceMode: "current_branch",
          hasWorktreeInclude: true,
          worktreeSetupCommand: "pnpm install",
          displayMode: "json",
        }),
      );
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "starting_session",
      "sending_initial_message",
    ]);
    expect(result.current.startProgress.activeIndex).toBe(0);
  });

  it("TUI + Worktree + .worktreeinclude + setup 生成 4 步且无 sending_initial_message", async () => {
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    act(() => {
      result.current.beginStart(
        makeContext({
          displayMode: "tui",
          agentName: "OpenCode",
          modelId: null,
        }),
      );
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
    ]);
    expect(result.current.startProgress.steps[3].detail).toBe("OpenCode");
  });

  it("TUI + 当前分支仅 1 步且即使含清单与 setup 也维持 1 步", async () => {
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    act(() => {
      result.current.beginStart(
        makeContext({
          workspaceMode: "current_branch",
          hasWorktreeInclude: true,
          worktreeSetupCommand: "pnpm install",
          displayMode: "tui",
        }),
      );
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "starting_session",
    ]);
    expect(result.current.startProgress.activeIndex).toBe(0);
  });

  it("按 projectId + requestId 过滤事件，忽略未启动、非法载荷及不匹配事件", async () => {
    const progress = captureStandaloneProgressListener();
    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useStandaloneSessionStartProgress(projectId),
      {
        initialProps: { projectId: 7 },
        wrapper: makeWrapper("zh"),
      },
    );
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    // requestId 为 null（尚未 beginStart）时忽略匹配 projectId 事件
    act(() => {
      progress.emit({
        requestId: "req-before-start",
        projectId: 7,
        phase: "running_setup_command",
      });
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "starting_session",
    ]);

    let reqId: string | null = null;
    act(() => {
      reqId = result.current.beginStart(makeContext());
    });

    // 非法载荷 / 错误 projectId / 错误 requestId 均忽略
    act(() => {
      progress.emit(null);
      progress.emit({
        requestId: reqId,
        projectId: 999,
        phase: "starting_session",
      });
      progress.emit({
        requestId: "req-other",
        projectId: 7,
        phase: "starting_session",
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(0);

    // projectId 变更后忽略旧 projectId 事件
    rerender({ projectId: 8 });
    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "starting_session",
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(0);
  });

  it("主仓缺失但目标分支回退收到 copying_worktree_includes 时在正确位置动态补插", async () => {
    const progress = captureStandaloneProgressListener();
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    let reqId: string | null = null;
    act(() => {
      reqId = result.current.beginStart(
        makeContext({ hasWorktreeInclude: false }),
      );
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "creating_worktree",
      "running_setup_command",
      "starting_session",
      "sending_initial_message",
    ]);

    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "copying_worktree_includes",
        command: ".worktreeinclude",
      });
    });
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
      "sending_initial_message",
    ]);
    expect(result.current.startProgress.activeIndex).toBe(1);
    expect(result.current.startProgress.steps[1]).toMatchObject({
      status: "active",
      detail: ".worktreeinclude",
    });
  });

  it("乱序旧阶段不回退并更新命令，重复同命令或无命令事件保持幂等", async () => {
    const progress = captureStandaloneProgressListener();
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    let reqId: string | null = null;
    act(() => {
      reqId = result.current.beginStart(makeContext());
    });

    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "starting_session",
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(3);

    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "creating_worktree",
        command: "git worktree add -B sa-9 /tmp/wt-9 main",
      });
    });
    expect(result.current.startProgress.activeIndex).toBe(3);
    expect(result.current.startProgress.steps[0]).toMatchObject({
      status: "done",
      detail: "git worktree add -B sa-9 /tmp/wt-9 main",
    });

    const snapshotSteps = result.current.startProgress.steps;
    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "creating_worktree",
        command: "git worktree add -B sa-9 /tmp/wt-9 main",
      });
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "creating_worktree",
      });
    });
    expect(result.current.startProgress.steps).toEqual(snapshotSteps);

    act(() => {
      progress.emit({
        requestId: reqId!,
        projectId: 7,
        phase: "creating_worktree",
        command: "git worktree add -B sa-9 /tmp/wt-9-updated main",
      });
    });
    expect(result.current.startProgress.steps[0].detail).toBe(
      "git worktree add -B sa-9 /tmp/wt-9-updated main",
    );
  });

  it("支持英文双语标签、markSendingInitialMessage 幂等推至末步及卸载后安全调用", async () => {
    const progress = captureStandaloneProgressListener();
    const { result, unmount } = renderHook(
      () => useStandaloneSessionStartProgress(7),
      { wrapper: makeWrapper("en") },
    );
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    act(() => {
      result.current.beginStart(makeContext());
    });
    expect(result.current.startProgress.title).toBe("Starting agent session…");
    expect(result.current.startProgress.steps.map((s) => s.label)).toEqual([
      "Create worktree",
      "Copy included files",
      "Run setup command",
      "Create agent session",
      "Send initial message",
    ]);
    expect(result.current.startProgress.steps[0].detail).toBe("From main");

    act(() => {
      result.current.markSendingInitialMessage();
      result.current.markSendingInitialMessage();
    });
    expect(result.current.startProgress.activeIndex).toBe(4);
    expect(result.current.startProgress.steps[4].status).toBe("active");

    const { markSendingInitialMessage, finishStart } = result.current;
    unmount();
    act(() => {
      progress.emit({
        requestId: "any",
        projectId: 7,
        phase: "starting_session",
      });
      markSendingInitialMessage();
      finishStart();
    });
  });

  it("guards re-entrant beginStart, supports omitted context and blank targetBranch, and finishStart resets without stale state", async () => {
    const progress = captureStandaloneProgressListener();
    const { result } = renderHook(() => useStandaloneSessionStartProgress(7), {
      wrapper: makeWrapper("zh"),
    });
    await waitFor(() =>
      expect(listenMock).toHaveBeenCalledWith(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        expect.any(Function),
      ),
    );

    // 省略可选 context 时安全回退为单步，且并发重入拦截返回 null
    let omittedId: string | null = null;
    let duplicateId: string | null = null;
    act(() => {
      omittedId = result.current.beginStart();
      duplicateId = result.current.beginStart(makeContext());
    });
    expect(omittedId).toEqual(expect.any(String));
    expect(duplicateId).toBeNull();
    expect(result.current.isStarting).toBe(true);
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "starting_session",
    ]);

    act(() => {
      result.current.finishStart();
    });
    expect(result.current.isStarting).toBe(false);

    // 空白 targetBranch 不展示 "基于 …"，推进后再 finishStart 与重试不残留旧命令/旧阶段
    let firstId: string | null = null;
    act(() => {
      firstId = result.current.beginStart(makeContext({ targetBranch: "   " }));
    });
    expect(result.current.startProgress.steps[0].detail).toBeUndefined();

    act(() => {
      progress.emit({
        requestId: firstId!,
        projectId: 7,
        phase: "creating_worktree",
        command: "git worktree add -B sa-old /tmp/wt-old main",
      });
      progress.emit({
        requestId: firstId!,
        projectId: 7,
        phase: "running_setup_command",
      });
      result.current.markSendingInitialMessage();
    });
    expect(result.current.startProgress.activeIndex).toBe(4);

    act(() => {
      result.current.finishStart();
    });
    expect(result.current.isStarting).toBe(false);
    expect(result.current.startProgress.activeIndex).toBe(0);
    expect(result.current.startProgress.steps.map((s) => s.key)).toEqual([
      "starting_session",
    ]);

    act(() => {
      result.current.beginStart(makeContext({ targetBranch: "develop" }));
    });
    expect(result.current.startProgress.activeIndex).toBe(0);
    expect(result.current.startProgress.steps[0].detail).toBe("基于 develop");
    expect(result.current.startProgress.steps[0].status).toBe("active");
    expect(result.current.startProgress.steps[4].status).toBe("pending");
  });
});
