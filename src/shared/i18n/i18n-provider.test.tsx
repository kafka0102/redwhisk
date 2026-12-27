import { memo, useEffect } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  APP_THEME_PREFERENCE_CHANGED_EVENT,
  setAppTheme,
} from "../commands/app-commands";
import { subscribeTauriEvent } from "../tauri-event/use-tauri-event";
import { useTheme } from "./i18n";
import { I18nProvider, useAppPreferences, useI18n } from "./i18n-provider";
import {
  CONTENT_FONT_SIZE_STORAGE_KEY,
  DEFAULT_CONTENT_FONT_SIZE,
  DEFAULT_NOTIFICATION_REMINDER,
  LOCALE_STORAGE_KEY,
  NOTIFICATION_REMINDER_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "./i18n-constants";
import { createMessagesProxy } from "./messages-bridge";

vi.mock("./messages-bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./messages-bridge")>();
  return {
    ...actual,
    createMessagesProxy: vi.fn(actual.createMessagesProxy),
  };
});

vi.mock("../commands/app-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../commands/app-commands")>();
  return {
    ...actual,
    setAppTheme: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../tauri-event/use-tauri-event", () => ({
  subscribeTauriEvent: vi.fn(() => () => {}),
}));

const setAppThemeMock = vi.mocked(setAppTheme);
const subscribeTauriEventMock = vi.mocked(subscribeTauriEvent);
const createMessagesProxyMock = vi.mocked(createMessagesProxy);

function Probe() {
  const { t, locale } = useI18n();
  const { themePreference, contentFontSize, setThemePreference } =
    useAppPreferences();
  return (
    <div>
      <span data-testid="probe">
        {t("globalSettings.language")}|{locale}|{themePreference}|
        {contentFontSize}
      </span>
      <button type="button" onClick={() => setThemePreference("dark")}>
        set-dark
      </button>
      <button type="button" onClick={() => setThemePreference("system")}>
        set-system
      </button>
      <button type="button" onClick={() => setThemePreference("light")}>
        set-light
      </button>
    </div>
  );
}

describe("I18nProvider", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--content-font-size");
    setAppThemeMock.mockClear();
    subscribeTauriEventMock.mockClear();
    subscribeTauriEventMock.mockImplementation(() => () => {});
    createMessagesProxyMock.mockClear();
  });

  it("exposes t and honors an explicit zh locale", () => {
    render(
      <I18nProvider initialLocale="zh">
        <Probe />
      </I18nProvider>,
    );
    const text = screen.getByTestId("probe").textContent ?? "";
    expect(text).toContain("语言");
    expect(text).toContain("zh");
    expect(text).toContain("light");
  });

  it("defaults to en when no locale is provided", () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    const text = screen.getByTestId("probe").textContent ?? "";
    expect(text).toContain("Language");
    expect(text).toContain("en");
  });

  it("returns an English fallback when used without a provider", () => {
    function NoProvider() {
      const { t, locale } = useI18n();
      return (
        <span data-testid="bare">
          {t("globalSettings.language")}|{locale}
        </span>
      );
    }
    render(<NoProvider />);
    const text = screen.getByTestId("bare").textContent ?? "";
    // 全局默认 en，裸渲染不崩溃且走英文
    expect(text).toContain("Language");
    expect(text).toContain("en");
  });

  it("syncs preference and resolved theme to backend on local theme change", async () => {
    render(
      <I18nProvider initialLocale="zh">
        <Probe />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(setAppThemeMock).toHaveBeenCalledWith({
        theme: "light",
        themePreference: "light",
      });
    });

    setAppThemeMock.mockClear();
    await act(async () => {
      screen.getByRole("button", { name: "set-dark" }).click();
    });

    await waitFor(() => {
      expect(setAppThemeMock).toHaveBeenCalledWith({
        theme: "dark",
        themePreference: "dark",
      });
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  });

  it("subscribes to cross-window theme preference events and unsubscribes on unmount", () => {
    const unlisten = vi.fn();
    subscribeTauriEventMock.mockReturnValue(unlisten);

    const { unmount } = render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );

    expect(subscribeTauriEventMock).toHaveBeenCalledWith(
      APP_THEME_PREFERENCE_CHANGED_EVENT,
      expect.any(Function),
    );

    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("applies remote theme preference without re-invoking setAppTheme", async () => {
    let remoteHandler:
      | ((payload: { themePreference: string }) => void)
      | undefined;
    subscribeTauriEventMock.mockImplementation((_name, handler) => {
      remoteHandler = handler as (payload: { themePreference: string }) => void;
      return () => {};
    });

    render(
      <I18nProvider initialLocale="zh">
        <Probe />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(setAppThemeMock).toHaveBeenCalled();
    });
    setAppThemeMock.mockClear();

    await act(async () => {
      remoteHandler?.({ themePreference: "dark" });
    });

    await waitFor(() => {
      expect(screen.getByTestId("probe").textContent).toContain("dark");
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(setAppThemeMock).not.toHaveBeenCalled();
  });

  it("keeps System preference across windows and does not re-emit same value", async () => {
    let remoteHandler:
      | ((payload: { themePreference: string }) => void)
      | undefined;
    subscribeTauriEventMock.mockImplementation((_name, handler) => {
      remoteHandler = handler as (payload: { themePreference: string }) => void;
      return () => {};
    });
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("dark"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );

    render(
      <I18nProvider initialLocale="zh">
        <Probe />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(setAppThemeMock).toHaveBeenCalled();
    });
    setAppThemeMock.mockClear();

    await act(async () => {
      remoteHandler?.({ themePreference: "system" });
    });

    await waitFor(() => {
      expect(screen.getByTestId("probe").textContent).toContain("system");
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(setAppThemeMock).not.toHaveBeenCalled();

    setAppThemeMock.mockClear();
    await act(async () => {
      remoteHandler?.({ themePreference: "system" });
    });
    expect(setAppThemeMock).not.toHaveBeenCalled();
  });

  it("exports useTheme as an alias of useAppPreferences", () => {
    expect(useTheme).toBe(useAppPreferences);
  });

  it("isolates memoized useI18n consumers from preference changes and stabilizes preference setters", async () => {
    const onI18nRender = vi.fn();
    const seenSetters: Array<{
      setThemePreference: unknown;
      setContentFontSize: unknown;
      setNotificationReminder: unknown;
    }> = [];

    const I18nConsumer = memo(function I18nConsumer() {
      useEffect(() => {
        onI18nRender();
      });
      const { t, locale } = useI18n();
      return (
        <span data-testid="i18n-only">
          {t("globalSettings.language")}|{locale}
        </span>
      );
    });

    function PreferencesController() {
      const {
        theme,
        themePreference,
        setThemePreference,
        contentFontSize,
        setContentFontSize,
        notificationReminder,
        setNotificationReminder,
      } = useAppPreferences();
      seenSetters.push({
        setThemePreference,
        setContentFontSize,
        setNotificationReminder,
      });
      return (
        <div>
          <span data-testid="prefs-only">
            {theme}|{themePreference}|{contentFontSize}|
            {String(notificationReminder)}
          </span>
          <button type="button" onClick={() => setThemePreference("dark")}>
            pref-dark
          </button>
          <button type="button" onClick={() => setContentFontSize(16)}>
            pref-font-16
          </button>
          <button type="button" onClick={() => setNotificationReminder(false)}>
            pref-reminder-off
          </button>
        </div>
      );
    }

    render(
      <I18nProvider initialLocale="en">
        <I18nConsumer />
        <PreferencesController />
      </I18nProvider>,
    );

    expect(onI18nRender).toHaveBeenCalledTimes(1);
    const proxyCallsAfterMount = createMessagesProxyMock.mock.calls.length;
    expect(proxyCallsAfterMount).toBe(1);

    await act(async () => {
      screen.getByRole("button", { name: "pref-dark" }).click();
    });
    await act(async () => {
      screen.getByRole("button", { name: "pref-font-16" }).click();
    });
    await act(async () => {
      screen.getByRole("button", { name: "pref-reminder-off" }).click();
    });

    expect(screen.getByTestId("prefs-only").textContent).toBe(
      "dark|dark|16|false",
    );
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(window.localStorage.getItem(CONTENT_FONT_SIZE_STORAGE_KEY)).toBe(
      "16",
    );
    expect(window.localStorage.getItem(NOTIFICATION_REMINDER_STORAGE_KEY)).toBe(
      "false",
    );
    expect(
      document.documentElement.style.getPropertyValue("--content-font-size"),
    ).toBe("16px");
    expect(onI18nRender).toHaveBeenCalledTimes(1);
    expect(createMessagesProxyMock).toHaveBeenCalledTimes(proxyCallsAfterMount);

    const firstSetters = seenSetters[0];
    expect(firstSetters).toBeDefined();
    for (const entry of seenSetters.slice(1)) {
      expect(entry.setThemePreference).toBe(firstSetters.setThemePreference);
      expect(entry.setContentFontSize).toBe(firstSetters.setContentFontSize);
      expect(entry.setNotificationReminder).toBe(
        firstSetters.setNotificationReminder,
      );
    }
  });

  it("isolates memoized useAppPreferences consumers from locale changes and stabilizes setLocale", async () => {
    const onPrefsRender = vi.fn();
    const seenSetLocales: unknown[] = [];

    const PrefsConsumer = memo(function PrefsConsumer() {
      useEffect(() => {
        onPrefsRender();
      });
      const { theme, contentFontSize, notificationReminder } =
        useAppPreferences();
      return (
        <span data-testid="prefs-memo">
          {theme}|{contentFontSize}|{String(notificationReminder)}
        </span>
      );
    });

    function LocaleController() {
      const { t, locale, setLocale } = useI18n();
      seenSetLocales.push(setLocale);
      return (
        <div>
          <span data-testid="locale-state">
            {t("globalSettings.language")}|{locale}
          </span>
          <button type="button" onClick={() => setLocale("zh")}>
            set-zh
          </button>
        </div>
      );
    }

    render(
      <I18nProvider initialLocale="en">
        <PrefsConsumer />
        <LocaleController />
      </I18nProvider>,
    );

    expect(onPrefsRender).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("locale-state").textContent).toBe("Language|en");

    await act(async () => {
      screen.getByRole("button", { name: "set-zh" }).click();
    });

    expect(screen.getByTestId("locale-state").textContent).toBe("语言|zh");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("zh");
    expect(onPrefsRender).toHaveBeenCalledTimes(1);
    expect(seenSetLocales.length).toBeGreaterThanOrEqual(2);
    expect(seenSetLocales[1]).toBe(seenSetLocales[0]);
  });

  it("does not call createMessagesProxy when an extra useI18n consumer renders under a provider", () => {
    function Consumer() {
      const { t } = useI18n();
      return <span data-testid="consumer">{t("globalSettings.language")}</span>;
    }

    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <Consumer />
      </I18nProvider>,
    );

    createMessagesProxyMock.mockClear();
    rerender(
      <I18nProvider initialLocale="en">
        <Consumer />
        <Consumer />
      </I18nProvider>,
    );

    expect(createMessagesProxyMock).not.toHaveBeenCalled();
  });

  it("returns safe defaults and no-op setters when both hooks are used without a provider", async () => {
    function BareConsumer() {
      const { t, locale, messages, setLocale } = useI18n();
      const {
        theme,
        themePreference,
        setThemePreference,
        contentFontSize,
        setContentFontSize,
        notificationReminder,
        setNotificationReminder,
      } = useAppPreferences();
      return (
        <div>
          <span data-testid="bare-i18n">
            {t("globalSettings.language")}|{locale}|
            {messages.globalSettings.language}
          </span>
          <span data-testid="bare-prefs">
            {theme}|{themePreference}|{contentFontSize}|
            {String(notificationReminder)}
          </span>
          <button type="button" onClick={() => setLocale("zh")}>
            bare-locale
          </button>
          <button type="button" onClick={() => setThemePreference("dark")}>
            bare-theme
          </button>
          <button type="button" onClick={() => setContentFontSize(16)}>
            bare-font
          </button>
          <button type="button" onClick={() => setNotificationReminder(false)}>
            bare-reminder
          </button>
        </div>
      );
    }

    render(<BareConsumer />);

    expect(screen.getByTestId("bare-i18n").textContent).toBe(
      "Language|en|Language",
    );
    expect(screen.getByTestId("bare-prefs").textContent).toBe(
      `light|light|${DEFAULT_CONTENT_FONT_SIZE}|${String(DEFAULT_NOTIFICATION_REMINDER)}`,
    );

    await act(async () => {
      screen.getByRole("button", { name: "bare-locale" }).click();
      screen.getByRole("button", { name: "bare-theme" }).click();
      screen.getByRole("button", { name: "bare-font" }).click();
      screen.getByRole("button", { name: "bare-reminder" }).click();
    });

    expect(screen.getByTestId("bare-i18n").textContent).toBe(
      "Language|en|Language",
    );
    expect(screen.getByTestId("bare-prefs").textContent).toBe(
      `light|light|${DEFAULT_CONTENT_FONT_SIZE}|${String(DEFAULT_NOTIFICATION_REMINDER)}`,
    );
    expect(window.localStorage.length).toBe(0);
  });

  it("ignores setLocale when fixedLocale is provided", async () => {
    function FixedController() {
      const { locale, setLocale } = useI18n();
      return (
        <div>
          <span data-testid="fixed-locale">{locale}</span>
          <button type="button" onClick={() => setLocale("zh")}>
            try-zh
          </button>
        </div>
      );
    }

    render(
      <I18nProvider fixedLocale="en">
        <FixedController />
      </I18nProvider>,
    );

    await act(async () => {
      screen.getByRole("button", { name: "try-zh" }).click();
    });

    expect(screen.getByTestId("fixed-locale").textContent).toBe("en");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it("updates runtime state even when localStorage.setItem throws", async () => {
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("quota exceeded");
      });

    function StorageController() {
      const { locale, setLocale } = useI18n();
      const {
        themePreference,
        setThemePreference,
        contentFontSize,
        setContentFontSize,
        notificationReminder,
        setNotificationReminder,
      } = useAppPreferences();
      return (
        <div>
          <span data-testid="storage-state">
            {locale}|{themePreference}|{contentFontSize}|
            {String(notificationReminder)}
          </span>
          <button type="button" onClick={() => setLocale("zh")}>
            storage-zh
          </button>
          <button type="button" onClick={() => setThemePreference("dark")}>
            storage-dark
          </button>
          <button type="button" onClick={() => setContentFontSize(16)}>
            storage-font
          </button>
          <button type="button" onClick={() => setNotificationReminder(false)}>
            storage-reminder
          </button>
        </div>
      );
    }

    try {
      render(
        <I18nProvider initialLocale="en">
          <StorageController />
        </I18nProvider>,
      );

      await act(async () => {
        screen.getByRole("button", { name: "storage-zh" }).click();
        screen.getByRole("button", { name: "storage-dark" }).click();
        screen.getByRole("button", { name: "storage-font" }).click();
        screen.getByRole("button", { name: "storage-reminder" }).click();
      });

      expect(screen.getByTestId("storage-state").textContent).toBe(
        "zh|dark|16|false",
      );
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("refreshes resolved system theme when setThemePreference selects system", async () => {
    const originalMatchMedia = window.matchMedia;
    let matchesDark = false;
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: matchesDark && query.includes("dark"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );

    try {
      render(
        <I18nProvider initialLocale="en">
          <Probe />
        </I18nProvider>,
      );

      expect(document.documentElement).toHaveAttribute("data-theme", "light");

      matchesDark = true;
      await act(async () => {
        screen.getByRole("button", { name: "set-system" }).click();
      });

      await waitFor(() => {
        expect(document.documentElement).toHaveAttribute("data-theme", "dark");
      });
      expect(screen.getByTestId("probe").textContent).toContain("system");
      expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
