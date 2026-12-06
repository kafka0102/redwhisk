import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDefaultSessionInlineTerminalPanelState } from "./session-inline-terminal-panel-state";
import {
  clearAllTerminalsForSession,
  clearSessionTerminalPanelsStoreForTest,
  clearShellTerminalsForSession,
  getSessionTerminalPanelsState,
  pruneInactiveSessionTerminals,
  setSessionTerminalPanelsState,
  subscribeSessionTerminalPanelsState,
  useSessionTerminalPanelsSnapshot,
} from "./session-terminal-panels-store";

describe("session-terminal-panels-store", () => {
  afterEach(() => {
    clearSessionTerminalPanelsStoreForTest();
  });

  it("writes state and notifies subscribers asynchronously via microtask", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSessionTerminalPanelsState(listener);

    setSessionTerminalPanelsState((prev) => ({
      ...prev,
      101: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: 501,
        terminals: [
          {
            terminalSessionId: 501,
            name: "终端 1",
            workingDir: "/tmp/repo",
            launchCommand: "/bin/zsh",
          },
        ],
      },
    }));

    expect(listener).not.toHaveBeenCalled();
    expect(getSessionTerminalPanelsState()[101]?.terminals).toHaveLength(1);

    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it("coalesces multiple synchronous updates into one microtask notification", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSessionTerminalPanelsState(listener);

    setSessionTerminalPanelsState((prev) => ({
      ...prev,
      1: createDefaultSessionInlineTerminalPanelState(),
    }));
    setSessionTerminalPanelsState((prev) => ({
      ...prev,
      2: createDefaultSessionInlineTerminalPanelState(),
    }));

    expect(listener).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("updates useSessionTerminalPanelsSnapshot and resets on clearSessionTerminalPanelsStoreForTest", async () => {
    const { result } = renderHook(() => useSessionTerminalPanelsSnapshot());
    expect(result.current).toEqual({});

    await act(async () => {
      setSessionTerminalPanelsState(() => ({
        7: {
          ...createDefaultSessionInlineTerminalPanelState(),
          activeTerminalSessionId: 77,
          terminals: [
            {
              terminalSessionId: 77,
              name: "终端 1",
              workingDir: "/repo",
              launchCommand: "/bin/zsh",
            },
          ],
        },
      }));
      await Promise.resolve();
    });

    expect(result.current[7]?.activeTerminalSessionId).toBe(77);

    await act(async () => {
      clearSessionTerminalPanelsStoreForTest();
      await Promise.resolve();
    });

    expect(getSessionTerminalPanelsState()).toEqual({});
    expect(result.current).toEqual({});
  });

  it("clearShellTerminalsForSession removes shell terminals, preserves original_session, updates active/closing ids, and drops empty session entry", async () => {
    setSessionTerminalPanelsState(() => ({
      10: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: -1,
        closingTerminalSessionIds: [-1, -2],
        terminals: [
          {
            terminalSessionId: -1,
            name: "shell-1",
            workingDir: "/repo",
            launchCommand: "/bin/zsh",
          },
          {
            terminalSessionId: -2,
            name: "Claude · 原始会话",
            workingDir: "/repo",
            launchCommand: "claude --resume c1",
            kind: "original_session",
          },
        ],
      },
      11: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: -3,
        terminals: [
          {
            terminalSessionId: -3,
            name: "shell-2",
            workingDir: "/repo",
            launchCommand: "/bin/zsh",
            kind: "shell",
          },
        ],
      },
    }));
    await Promise.resolve();

    const listener = vi.fn();
    const unsubscribe = subscribeSessionTerminalPanelsState(listener);

    expect(clearShellTerminalsForSession(10)).toEqual([-1]);
    expect(getSessionTerminalPanelsState()[10]).toMatchObject({
      activeTerminalSessionId: -2,
      closingTerminalSessionIds: [-2],
      terminals: [
        {
          terminalSessionId: -2,
          kind: "original_session",
        },
      ],
    });

    // 只有 original_session 时再次清理为 no-op，不通知
    await Promise.resolve();
    listener.mockClear();
    expect(clearShellTerminalsForSession(10)).toEqual([]);
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();

    // 仅有 shell 终端时清理后直接移除 session key
    expect(clearShellTerminalsForSession(11)).toEqual([-3]);
    expect(getSessionTerminalPanelsState()[11]).toBeUndefined();

    // 不存在的 session 为 no-op
    await Promise.resolve();
    listener.mockClear();
    expect(clearShellTerminalsForSession(999)).toEqual([]);
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();

    unsubscribe();
  });

  it("clearAllTerminalsForSession removes all terminals including original_session", async () => {
    setSessionTerminalPanelsState(() => ({
      20: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: -20,
        terminals: [
          {
            terminalSessionId: -20,
            name: "Codex · 原始会话",
            workingDir: "/repo",
            launchCommand: "codex resume t1",
            kind: "original_session",
          },
        ],
      },
    }));
    await Promise.resolve();

    expect(clearAllTerminalsForSession(20)).toEqual([-20]);
    expect(getSessionTerminalPanelsState()[20]).toBeUndefined();
    expect(clearAllTerminalsForSession(20)).toEqual([]);
  });

  it("pruneInactiveSessionTerminals removes only candidate non-original terminals absent from active set", async () => {
    setSessionTerminalPanelsState(() => ({
      30: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: -101,
        terminals: [
          {
            terminalSessionId: -101,
            name: "stale-shell",
            workingDir: "/repo",
            launchCommand: "/bin/zsh",
          },
          {
            terminalSessionId: -102,
            name: "still-active-shell",
            workingDir: "/repo",
            launchCommand: "/bin/zsh",
          },
          {
            terminalSessionId: -103,
            name: "newly-opened-not-in-candidate",
            workingDir: "/repo",
            launchCommand: "/bin/zsh",
          },
          {
            terminalSessionId: -104,
            name: "Codex · 原始会话",
            workingDir: "/repo",
            launchCommand: "codex resume t2",
            kind: "original_session",
          },
        ],
      },
    }));
    await Promise.resolve();

    const listener = vi.fn();
    const unsubscribe = subscribeSessionTerminalPanelsState(listener);

    // candidate 为空时直接跳过且不通知
    expect(
      pruneInactiveSessionTerminals({
        activeTerminalSessionIds: new Set(),
        candidateTerminalSessionIds: new Set(),
      }),
    ).toEqual([]);
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();

    // 仅 -101 满足「in candidate && !in active && !== original_session」
    const pruned = pruneInactiveSessionTerminals({
      activeTerminalSessionIds: new Set([-102]),
      candidateTerminalSessionIds: new Set([-101, -102, -104]),
    });
    expect(pruned).toEqual([-101]);
    expect(getSessionTerminalPanelsState()[30]).toMatchObject({
      activeTerminalSessionId: -102,
      terminals: [
        { terminalSessionId: -102 },
        { terminalSessionId: -103 },
        { terminalSessionId: -104, kind: "original_session" },
      ],
    });

    unsubscribe();
  });
});
