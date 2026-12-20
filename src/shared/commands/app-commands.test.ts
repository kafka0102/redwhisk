import { describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  APP_THEME_PREFERENCE_CHANGED_EVENT,
  isAppThemePreferenceChangedEvent,
  reloadMainWindow,
  reportFrontendError,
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

  it("calls reload_main_window and report_frontend_error via invokeCommand", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce({ action: "reload" });
    await expect(reloadMainWindow({ mode: "reload" })).resolves.toEqual({
      action: "reload",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("reload_main_window", {
      input: { mode: "reload" },
    });

    invokeCommandMock.mockResolvedValueOnce({ action: "recreate" });
    await expect(reloadMainWindow({ mode: "recreate" })).resolves.toEqual({
      action: "recreate",
    });
    expect(invokeCommandMock).toHaveBeenLastCalledWith("reload_main_window", {
      input: { mode: "recreate" },
    });

    invokeCommandMock.mockResolvedValueOnce(undefined);
    await reportFrontendError({
      surface: "main",
      message: "boom",
      stack: "Error: boom",
      componentStack: "at App",
    });
    expect(invokeCommandMock).toHaveBeenLastCalledWith(
      "report_frontend_error",
      {
        input: {
          surface: "main",
          message: "boom",
          stack: "Error: boom",
          componentStack: "at App",
        },
      },
    );

    invokeCommandMock.mockRejectedValueOnce(new Error("reload failed"));
    await expect(reloadMainWindow({ mode: "reload" })).rejects.toThrow(
      "reload failed",
    );
  });
});
