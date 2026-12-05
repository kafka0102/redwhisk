import { invokeCommand } from "./command-client";

/** 与 Rust `ThemePreference` 同步（camelCase）。 */
export type ThemePreference = "light" | "dark" | "system";

/** 终端背景主题，对应后端 `TerminalBackgroundTheme`（已解析，不含 `system`）。 */
export type TerminalBackgroundTheme = "light" | "dark";

export interface SetAppThemeInput {
  themePreference: ThemePreference;
  theme: TerminalBackgroundTheme;
}

/** 与 Rust `AppThemePreferenceChangedEvent` 同步。 */
export interface AppThemePreferenceChangedEvent {
  themePreference: ThemePreference;
}

/** 全局主题偏好变更事件（跨窗 UI 同步）。 */
export const APP_THEME_PREFERENCE_CHANGED_EVENT =
  "app-theme-preference-changed";

/**
 * 将应用主题偏好与本窗已解析的终端背景主题同步给后端：
 * 更新后续 spawn 的 `COLORFGBG`，并广播跨窗偏好变更事件。
 */
export function setAppTheme(input: SetAppThemeInput): Promise<void> {
  return invokeCommand<void>("set_app_theme", { input });
}

/** 与 Rust `WindowMode` 同步（snake_case）。 */
export type WindowMode = "single" | "multi";

/** 与 Rust `WindowModeState` 同步（camelCase）。 */
export interface WindowModeState {
  runningWindowMode: WindowMode;
  savedWindowMode: WindowMode;
}

/** 与 Rust `SetWindowModeInput` 同步（camelCase）。 */
export interface SetWindowModeInput {
  windowMode: WindowMode;
}

/** 前端本地镜像键：用于首帧同步读取，避免等待后端异步 IPC 产生外壳闪烁。 */
export const WINDOW_MODE_STORAGE_KEY = "redwhisk.window-mode";

export function getWindowMode(): Promise<WindowModeState> {
  return invokeCommand<WindowModeState>("get_window_mode");
}

export function setWindowMode(
  input: SetWindowModeInput,
): Promise<WindowModeState> {
  return invokeCommand<WindowModeState>("set_window_mode", { input });
}

export function restartApp(): Promise<void> {
  return invokeCommand<void>("restart_app");
}

export function getInitialWindowMode(): WindowMode {
  try {
    if (typeof window === "undefined") {
      return "single";
    }
    const stored = window.localStorage.getItem(WINDOW_MODE_STORAGE_KEY);
    if (stored === "single" || stored === "multi") {
      return stored;
    }
    return "single";
  } catch {
    return "single";
  }
}

export function writeWindowModeMirror(mode: WindowMode): void {
  try {
    if (typeof window === "undefined") {
      return;
    }
    window.localStorage.setItem(WINDOW_MODE_STORAGE_KEY, mode);
  } catch {
    // 忽略不可用的 localStorage（受限环境或无痕模式）。
  }
}

export function isAppThemePreferenceChangedEvent(
  value: unknown,
): value is AppThemePreferenceChangedEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.themePreference === "light" ||
    record.themePreference === "dark" ||
    record.themePreference === "system"
  );
}
