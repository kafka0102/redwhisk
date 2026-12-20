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

/** 与 Rust `ReloadMainWindowMode` 同步。 */
export type ReloadMainWindowMode = "reload" | "recreate";

export interface ReloadMainWindowInput {
  mode: ReloadMainWindowMode;
}

export interface ReloadMainWindowResponse {
  action: ReloadMainWindowMode;
}

export interface ReportFrontendErrorInput {
  surface: string;
  message: string;
  stack: string | null;
  componentStack: string | null;
}

/**
 * 触发主窗口前端重载或兜底重建（保留后台 Agent 会话与项目终端）。
 */
export function reloadMainWindow(
  input: ReloadMainWindowInput,
): Promise<ReloadMainWindowResponse> {
  return invokeCommand<ReloadMainWindowResponse>("reload_main_window", {
    input,
  });
}

/**
 * 上报前端顶层 ErrorBoundary 捕获的未处理渲染异常至后端错误日志。
 */
export function reportFrontendError(
  input: ReportFrontendErrorInput,
): Promise<void> {
  return invokeCommand<void>("report_frontend_error", { input });
}

/**
 * 将应用主题偏好与本窗已解析的终端背景主题同步给后端：
 * 更新后续 spawn 的 `COLORFGBG`，并广播跨窗偏好变更事件。
 */
export function setAppTheme(input: SetAppThemeInput): Promise<void> {
  return invokeCommand<void>("set_app_theme", { input });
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
