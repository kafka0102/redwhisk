import { act, render, renderHook, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const configureMonacoEditorMock = vi.hoisted(() => vi.fn());

vi.mock("./monaco-editor-setup", () => ({
  configureMonacoEditor: configureMonacoEditorMock,
}));

import {
  resetMonacoEditorReadyForTests,
  useMonacoEditorReady,
} from "./use-monaco-editor-ready";

describe("useMonacoEditorReady", () => {
  beforeEach(() => {
    configureMonacoEditorMock.mockReset();
    resetMonacoEditorReadyForTests();
  });

  it("configures monaco on demand and reports ready", async () => {
    const { result } = renderHook(() => useMonacoEditorReady());

    expect(result.current).toBe(false);
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
    expect(configureMonacoEditorMock).toHaveBeenCalledTimes(1);
  });

  it("returns true synchronously on subsequent mount without re-configuring", async () => {
    const first = renderHook(() => useMonacoEditorReady());
    await waitFor(() => {
      expect(first.result.current).toBe(true);
    });
    expect(configureMonacoEditorMock).toHaveBeenCalledTimes(1);

    const second = renderHook(() => useMonacoEditorReady());
    expect(second.result.current).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(configureMonacoEditorMock).toHaveBeenCalledTimes(1);
  });

  it("shares a single configure call across concurrent mounts", async () => {
    const states: Record<string, boolean> = {};
    function Probe({ id }: { id: string }) {
      const ready = useMonacoEditorReady();
      states[id] = ready;
      return createElement("span", { "data-testid": id }, String(ready));
    }

    const { getByTestId } = render(
      createElement(
        "div",
        null,
        createElement(Probe, { id: "first" }),
        createElement(Probe, { id: "second" }),
      ),
    );

    expect(states.first).toBe(false);
    expect(states.second).toBe(false);

    await waitFor(() => {
      expect(getByTestId("first").textContent).toBe("true");
      expect(getByTestId("second").textContent).toBe("true");
    });
    expect(configureMonacoEditorMock).toHaveBeenCalledTimes(1);
  });

  it("degrades to ready on configure failure and retries on next mount", async () => {
    configureMonacoEditorMock.mockImplementationOnce(() => {
      throw new Error("worker setup failed");
    });

    const first = renderHook(() => useMonacoEditorReady());
    expect(first.result.current).toBe(false);
    await waitFor(() => {
      expect(first.result.current).toBe(true);
    });
    expect(configureMonacoEditorMock).toHaveBeenCalledTimes(1);

    const second = renderHook(() => useMonacoEditorReady());
    expect(second.result.current).toBe(false);
    await waitFor(() => {
      expect(second.result.current).toBe(true);
    });
    expect(configureMonacoEditorMock).toHaveBeenCalledTimes(2);

    const third = renderHook(() => useMonacoEditorReady());
    expect(third.result.current).toBe(true);
    expect(configureMonacoEditorMock).toHaveBeenCalledTimes(2);
  });

  it("does not update unmounted consumer after async configure settles", async () => {
    const first = renderHook(() => useMonacoEditorReady());
    expect(first.result.current).toBe(false);
    first.unmount();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(first.result.current).toBe(false);
  });

  it("does not update unmounted consumer when configure fails", async () => {
    configureMonacoEditorMock.mockImplementationOnce(() => {
      throw new Error("worker setup failed");
    });

    const first = renderHook(() => useMonacoEditorReady());
    expect(first.result.current).toBe(false);
    first.unmount();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(first.result.current).toBe(false);
  });
});
