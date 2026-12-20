import { AlertTriangle, RotateCcw, RefreshCw } from "lucide-react";
import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";

import {
  reloadMainWindow,
  reportFrontendError,
  type ReloadMainWindowMode,
  type ReportFrontendErrorInput,
} from "../shared/commands/app-commands";
import i18n, { getDefaultLocale } from "../shared/i18n/i18n-instance";
import "./app-error-boundary.css";

export interface AppErrorBoundaryProps {
  children: ReactNode;
  surface: "main" | "session-monitor";
  onReload?: (mode: ReloadMainWindowMode) => Promise<void> | void;
  onFallbackReload?: () => void;
  onReportError?: (input: ReportFrontendErrorInput) => Promise<void> | void;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  componentStack: string;
  resetKey: number;
}

function defaultReload(mode: ReloadMainWindowMode): Promise<unknown> {
  return reloadMainWindow({ mode });
}

function defaultFallbackReload(): void {
  window.location.reload();
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : translate("appErrorBoundary.unknownError");
}

function translate(key: string): string {
  const lng = getDefaultLocale();
  return i18n.t(key, { lng });
}

/**
 * 顶层渲染错误边界：捕获未处理 React 渲染异常并展示可恢复降级页，避免整屏黑/白屏。
 * 置于 I18nProvider 外层，确保即使国际化初始化抛错仍可渲染兜底恢复入口。
 */
export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
      componentStack: "",
      resetKey: 0,
    };
  }

  static getDerivedStateFromError(
    error: unknown,
  ): Partial<AppErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: getErrorMessage(error),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentStack = info.componentStack ?? "";
    console.error("[AppErrorBoundary]", error, componentStack);
    this.setState({ componentStack });
    const payload: ReportFrontendErrorInput = {
      surface: this.props.surface,
      message: getErrorMessage(error),
      stack: error instanceof Error ? (error.stack ?? null) : null,
      componentStack: componentStack.trim().length > 0 ? componentStack : null,
    };
    const report = this.props.onReportError ?? reportFrontendError;
    void Promise.resolve(report(payload)).catch(() => {
      // 上报失败不覆盖主降级 UI。
    });
  }

  private readonly handleRetry = (): void => {
    this.setState((current) => ({
      hasError: false,
      errorMessage: "",
      componentStack: "",
      resetKey: current.resetKey + 1,
    }));
  };

  private readonly handleReload = (mode: ReloadMainWindowMode): void => {
    const reload = this.props.onReload ?? defaultReload;
    const fallbackReload = this.props.onFallbackReload ?? defaultFallbackReload;
    void Promise.resolve(reload(mode)).catch(() => {
      fallbackReload();
    });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return (
        <Fragment key={this.state.resetKey}>{this.props.children}</Fragment>
      );
    }

    const detailsText = [this.state.errorMessage, this.state.componentStack]
      .filter((part) => part.trim().length > 0)
      .join("\n\n");

    return (
      <div className="app-error-boundary" role="alert">
        <div className="app-error-boundary__card">
          <div className="app-error-boundary__header">
            <AlertTriangle
              aria-hidden="true"
              className="app-error-boundary__icon"
              size={18}
              strokeWidth={2}
            />
            <div>
              <h1 className="app-error-boundary__title">
                {translate("appErrorBoundary.title")}
              </h1>
              <p className="app-error-boundary__description">
                {translate("appErrorBoundary.description")}
              </p>
            </div>
          </div>

          <p className="app-error-boundary__note">
            {translate("appErrorBoundary.backgroundSafeNote")}
          </p>

          <div className="app-error-boundary__actions">
            <button
              className="app-error-boundary__button app-error-boundary__button--primary"
              type="button"
              onClick={() => this.handleReload("reload")}
            >
              <RefreshCw aria-hidden="true" size={14} strokeWidth={1.9} />
              <span>{translate("appErrorBoundary.reloadAction")}</span>
            </button>
            <button
              className="app-error-boundary__button"
              type="button"
              onClick={this.handleRetry}
            >
              <RotateCcw aria-hidden="true" size={14} strokeWidth={1.9} />
              <span>{translate("appErrorBoundary.retryAction")}</span>
            </button>
            {this.props.surface === "main" ? (
              <button
                className="app-error-boundary__button"
                type="button"
                onClick={() => this.handleReload("recreate")}
              >
                <span>{translate("appErrorBoundary.resetWindowAction")}</span>
              </button>
            ) : null}
          </div>

          <details className="app-error-boundary__details">
            <summary className="app-error-boundary__summary">
              {translate("appErrorBoundary.detailsSummary")}
            </summary>
            <pre className="app-error-boundary__pre">{detailsText}</pre>
          </details>
        </div>
      </div>
    );
  }
}
