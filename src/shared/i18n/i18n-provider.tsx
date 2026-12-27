import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import i18next from "./i18n-instance";
import {
  CONTENT_FONT_SIZE_STORAGE_KEY,
  DEFAULT_CONTENT_FONT_SIZE,
  DEFAULT_NOTIFICATION_REMINDER,
  LOCALE_STORAGE_KEY,
  NOTIFICATION_REMINDER_STORAGE_KEY,
  getInitialContentFontSize,
  getInitialNotificationReminder,
  getInitialThemePreference,
  resolveDocumentTheme,
  THEME_STORAGE_KEY,
  type ContentFontSize,
  type Locale,
  type ThemePreference,
} from "./i18n-constants";
import { createMessagesProxy } from "./messages-bridge";
import type { I18nMessages } from "./messages";
import {
  APP_THEME_PREFERENCE_CHANGED_EVENT,
  isAppThemePreferenceChangedEvent,
  setAppTheme,
} from "../commands/app-commands";
import { subscribeTauriEvent } from "../tauri-event/use-tauri-event";

interface I18nContextValue {
  t: TFunction;
  i18n: ReturnType<typeof useTranslation>["i18n"];
  messages: I18nMessages;
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

interface AppPreferencesContextValue {
  theme: "light" | "dark";
  themePreference: ThemePreference;
  setThemePreference: (themePreference: ThemePreference) => void;
  contentFontSize: ContentFontSize;
  setContentFontSize: (size: ContentFontSize) => void;
  notificationReminder: boolean;
  setNotificationReminder: (value: boolean) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);
const AppPreferencesContext = createContext<AppPreferencesContextValue | null>(
  null,
);

const noop = () => {
  // No provider: ignore in isolated renders.
};

const FALLBACK_APP_PREFERENCES: AppPreferencesContextValue = {
  theme: "light",
  themePreference: "light",
  setThemePreference: noop,
  contentFontSize: DEFAULT_CONTENT_FONT_SIZE,
  setContentFontSize: noop,
  notificationReminder: DEFAULT_NOTIFICATION_REMINDER,
  setNotificationReminder: noop,
};

function createFallbackI18nValue(): I18nContextValue {
  const t = i18next.t;
  return {
    t,
    i18n: i18next,
    messages: createMessagesProxy(t),
    locale: i18next.language as Locale,
    setLocale: noop,
  };
}

export function I18nProvider({
  children,
  fixedLocale,
  initialLocale,
}: {
  children: ReactNode;
  fixedLocale?: Locale;
  initialLocale?: Locale;
}) {
  // 每实例 locale state：用 useTranslation({lng}) 按实例同步绑定语言，
  // 不依赖/不修改全局 i18next，避免跨用例泄漏与异步生效问题。
  // fixedLocale 锁定不可切换；initialLocale 仅作初值；均未给则默认 en（兼容既有测试）。
  // 生产首启 zh 由 app.tsx 显式传 initialLocale={getDefaultLocale()} 实现。
  const [locale, setLocaleState] = useState<Locale>(
    fixedLocale ?? initialLocale ?? "en",
  );
  const { t, i18n } = useTranslation(undefined, { lng: locale });

  const messages = useMemo(
    () => createMessagesProxy(t),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, t],
  );
  const [themePreference, setThemePreferenceState] = useState<ThemePreference>(
    getInitialThemePreference,
  );
  const [systemTheme, setSystemTheme] = useState<"light" | "dark">(
    getSystemTheme,
  );
  const [contentFontSize, setContentFontSizeState] = useState<ContentFontSize>(
    getInitialContentFontSize,
  );
  const [notificationReminder, setNotificationReminderState] = useState(
    getInitialNotificationReminder,
  );
  const theme = resolveDocumentTheme(themePreference, systemTheme);
  // 远端跨窗事件应用本地状态时跳过一次后端写回，避免环路广播。
  const skipBackendThemeSyncRef = useRef(false);
  const themePreferenceRef = useRef(themePreference);

  useEffect(() => {
    themePreferenceRef.current = themePreference;
  });

  useEffect(() => {
    if (themePreference !== "system" || !canMatchDarkScheme()) {
      return;
    }

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    function handleChange(event: MediaQueryListEvent) {
      setSystemTheme(event.matches ? "dark" : "light");
    }

    mediaQuery.addEventListener("change", handleChange);
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, [themePreference]);

  useEffect(() => {
    window.document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (skipBackendThemeSyncRef.current) {
      skipBackendThemeSyncRef.current = false;
      return;
    }
    void setAppTheme({ theme, themePreference }).catch(() => {
      // 后端未就绪或同步失败时忽略；theme 下次变化会重试。
    });
  }, [theme, themePreference]);

  useEffect(() => {
    return subscribeTauriEvent(
      APP_THEME_PREFERENCE_CHANGED_EVENT,
      (payload) => {
        if (!isAppThemePreferenceChangedEvent(payload)) {
          return;
        }
        const nextPreference = payload.themePreference;
        if (nextPreference === themePreferenceRef.current) {
          return;
        }
        skipBackendThemeSyncRef.current = true;
        if (nextPreference === "system") {
          setSystemTheme(getSystemTheme());
        }
        setThemePreferenceState(nextPreference);
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, nextPreference);
        } catch {
          // Ignore persistence failures; runtime state still updates.
        }
      },
    );
  }, []);

  useEffect(() => {
    window.document.documentElement.style.setProperty(
      "--content-font-size",
      `${contentFontSize}px`,
    );
  }, [contentFontSize]);

  const setLocale = useCallback(
    (nextLocale: Locale) => {
      if (fixedLocale) {
        return;
      }
      setLocaleState(nextLocale);
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, nextLocale);
      } catch {
        // Ignore persistence failures; runtime locale still updates.
      }
    },
    [fixedLocale],
  );

  const setThemePreference = useCallback(
    (nextThemePreference: ThemePreference) => {
      if (nextThemePreference === "system") {
        setSystemTheme(getSystemTheme());
      }
      setThemePreferenceState(nextThemePreference);
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, nextThemePreference);
      } catch {
        // Ignore persistence failures; runtime state still updates.
      }
    },
    [],
  );

  const setContentFontSize = useCallback(
    (nextContentFontSize: ContentFontSize) => {
      setContentFontSizeState(nextContentFontSize);
      try {
        window.localStorage.setItem(
          CONTENT_FONT_SIZE_STORAGE_KEY,
          String(nextContentFontSize),
        );
      } catch {
        // Ignore persistence failures; runtime state still updates.
      }
    },
    [],
  );

  const setNotificationReminder = useCallback(
    (nextNotificationReminder: boolean) => {
      setNotificationReminderState(nextNotificationReminder);
      try {
        window.localStorage.setItem(
          NOTIFICATION_REMINDER_STORAGE_KEY,
          String(nextNotificationReminder),
        );
      } catch {
        // Ignore persistence failures; runtime state still updates.
      }
    },
    [],
  );

  const i18nValue = useMemo<I18nContextValue>(
    () => ({
      t,
      i18n,
      messages,
      locale,
      setLocale,
    }),
    [t, i18n, messages, locale, setLocale],
  );

  const preferencesValue = useMemo<AppPreferencesContextValue>(
    () => ({
      theme,
      themePreference,
      setThemePreference,
      contentFontSize,
      setContentFontSize,
      notificationReminder,
      setNotificationReminder,
    }),
    [
      theme,
      themePreference,
      setThemePreference,
      contentFontSize,
      setContentFontSize,
      notificationReminder,
      setNotificationReminder,
    ],
  );

  return (
    <I18nextProvider i18n={i18next}>
      <I18nContext.Provider value={i18nValue}>
        <AppPreferencesContext.Provider value={preferencesValue}>
          {children}
        </AppPreferencesContext.Provider>
      </I18nContext.Provider>
    </I18nextProvider>
  );
}

function useI18n(): I18nContextValue {
  return useContext(I18nContext) ?? createFallbackI18nValue();
}

function useAppPreferences(): AppPreferencesContextValue {
  return useContext(AppPreferencesContext) ?? FALLBACK_APP_PREFERENCES;
}

// eslint-disable-next-line react-refresh/only-export-components
export { useI18n, useAppPreferences };

function getSystemTheme(): "light" | "dark" {
  if (!canMatchDarkScheme()) {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function canMatchDarkScheme() {
  return (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
  );
}
