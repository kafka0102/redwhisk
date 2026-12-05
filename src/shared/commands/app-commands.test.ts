import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  APP_THEME_PREFERENCE_CHANGED_EVENT,
  WINDOW_MODE_STORAGE_KEY,
  getInitialWindowMode,
  getWindowMode,
  isAppThemePreferenceChangedEvent,
  restartApp,
  setWindowMode,
  writeWindowModeMirror,
} from "./app-commands";

describe("app-commands theme preference event", () => {
  it("exports the cross-window event name", () => {
    expect(APP_THEME_PREFERENCE_CHANGED_EVENT).toBe(
      "app-theme-preference-changed",
    );
  });

  it("accepts valid preference payloads and rejects invalid ones", () => {
    expect(isAppThemePreferenceChangedEvent({ themePreference: "light" })).toBe(
      true,
    );
    expect(isAppThemePreferenceChangedEvent({ themePreference: "dark" })).toBe(
      true,
    );
    expect(
      isAppThemePreferenceChangedEvent({ themePreference: "system" }),
    ).toBe(true);
    expect(isAppThemePreferenceChangedEvent({ themePreference: "blue" })).toBe(
      false,
    );
    expect(isAppThemePreferenceChangedEvent(null)).toBe(false);
    expect(isAppThemePreferenceChangedEvent({})).toBe(false);
  });
});

describe("app-commands window mode commands and localStorage mirror", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    window.localStorage.clear();
  });

  it("calls get_window_mode, set_window_mode, and restart_app through invokeCommand", async () => {
    invokeCommandMock
      .mockResolvedValueOnce({
        runningWindowMode: "multi",
        savedWindowMode: "single",
      })
      .mockResolvedValueOnce({
        runningWindowMode: "multi",
        savedWindowMode: "single",
      })
      .mockResolvedValueOnce(undefined);

    const fetched = await getWindowMode();
    expect(invokeCommandMock).toHaveBeenNthCalledWith(1, "get_window_mode");
    expect(fetched).toEqual({
      runningWindowMode: "multi",
      savedWindowMode: "single",
    });

    const updated = await setWindowMode({ windowMode: "single" });
    expect(invokeCommandMock).toHaveBeenNthCalledWith(2, "set_window_mode", {
      input: { windowMode: "single" },
    });
    expect(updated).toEqual({
      runningWindowMode: "multi",
      savedWindowMode: "single",
    });

    await restartApp();
    expect(invokeCommandMock).toHaveBeenNthCalledWith(3, "restart_app");
  });

  it("reads single/multi from localStorage mirror and falls back to single on missing or invalid values", () => {
    expect(WINDOW_MODE_STORAGE_KEY).toBe("redwhisk.window-mode");
    expect(getInitialWindowMode()).toBe("single");

    writeWindowModeMirror("single");
    expect(window.localStorage.getItem(WINDOW_MODE_STORAGE_KEY)).toBe("single");
    expect(getInitialWindowMode()).toBe("single");

    writeWindowModeMirror("multi");
    expect(window.localStorage.getItem(WINDOW_MODE_STORAGE_KEY)).toBe("multi");
    expect(getInitialWindowMode()).toBe("multi");

    for (const invalid of ["", "tabs", "SINGLE", " single "]) {
      window.localStorage.setItem(WINDOW_MODE_STORAGE_KEY, invalid);
      expect(getInitialWindowMode()).toBe("single");
    }
  });

  it("falls back safely when localStorage access throws", () => {
    const getItemSpy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage blocked");
      });
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage blocked");
      });

    expect(getInitialWindowMode()).toBe("single");
    expect(() => writeWindowModeMirror("single")).not.toThrow();

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });
});
