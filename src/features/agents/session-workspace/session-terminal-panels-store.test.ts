import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDefaultSessionInlineTerminalPanelState } from "./session-inline-terminal-panel-state";
import {
  clearSessionTerminalPanelsStoreForTest,
  getSessionTerminalPanelsState,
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
});
