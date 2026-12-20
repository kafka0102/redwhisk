import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appCommandMocks = vi.hoisted(() => ({
  reloadMainWindow: vi.fn(),
  reportFrontendError: vi.fn(),
}));

vi.mock("../shared/commands/app-commands", () => ({
  reloadMainWindow: (...args: unknown[]) =>
    appCommandMocks.reloadMainWindow(...args),
  reportFrontendError: (...args: unknown[]) =>
    appCommandMocks.reportFrontendError(...args),
}));

import { AppErrorBoundary } from "./app-error-boundary";

function Boom({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error("render boom");
  }
  return <div data-testid="recovered-content">ok</div>;
}

function CustomThrow({ value }: { value: unknown }) {
  throw value;
  return null;
}

describe("AppErrorBoundary", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    appCommandMocks.reloadMainWindow.mockReset();
    appCommandMocks.reportFrontendError.mockReset();
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("捕获未处理渲染异常，上报错误上下文并支持重试、重载与重置窗口", async () => {
    const user = userEvent.setup();
    const onReload = vi.fn().mockResolvedValue(undefined);
    const onReportError = vi.fn().mockResolvedValue(undefined);

    let shouldThrow = true;
    const { rerender } = render(
      <AppErrorBoundary
        surface="main"
        onReload={onReload}
        onReportError={onReportError}
      >
        <Boom shouldThrow={shouldThrow} />
      </AppErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    await waitFor(() => {
      expect(onReportError).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "main",
          message: "render boom",
        }),
      );
    });

    await user.click(
      screen.getByRole("button", { name: /重新加载界面|Reload Interface/ }),
    );
    expect(onReload).toHaveBeenCalledWith("reload");

    await user.click(
      screen.getByRole("button", { name: /重置窗口|Reset Window/ }),
    );
    expect(onReload).toHaveBeenCalledWith("recreate");

    shouldThrow = false;
    rerender(
      <AppErrorBoundary
        surface="main"
        onReload={onReload}
        onReportError={onReportError}
      >
        <Boom shouldThrow={shouldThrow} />
      </AppErrorBoundary>,
    );
    await user.click(
      screen.getByRole("button", { name: /重试恢复|Try Again/ }),
    );
    expect(screen.getByTestId("recovered-content")).toBeInTheDocument();
  });

  it("session-monitor surface 不显示重置窗口按钮", () => {
    render(
      <AppErrorBoundary
        surface="session-monitor"
        onReload={vi.fn()}
        onReportError={vi.fn()}
      >
        <Boom shouldThrow />
      </AppErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /重置窗口|Reset Window/ }),
    ).toBeNull();
  });

  it("未传回调时默认走 reportFrontendError 与 reloadMainWindow，并在失败时安全回退", async () => {
    const user = userEvent.setup();
    appCommandMocks.reportFrontendError.mockRejectedValueOnce(
      new Error("report failed"),
    );
    appCommandMocks.reloadMainWindow
      .mockResolvedValueOnce({ action: "reload" })
      .mockRejectedValueOnce(new Error("reload failed"));

    render(
      <AppErrorBoundary surface="main">
        <Boom shouldThrow />
      </AppErrorBoundary>,
    );

    await waitFor(() => {
      expect(appCommandMocks.reportFrontendError).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "main",
          message: "render boom",
        }),
      );
    });

    await user.click(
      screen.getByRole("button", { name: /重新加载界面|Reload Interface/ }),
    );
    expect(appCommandMocks.reloadMainWindow).toHaveBeenCalledWith({
      mode: "reload",
    });

    await user.click(
      screen.getByRole("button", { name: /重新加载界面|Reload Interface/ }),
    );
    await waitFor(() => {
      expect(appCommandMocks.reloadMainWindow).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("传入的 onReload 拒绝时回退，onReportError 拒绝时静默处理", async () => {
    const user = userEvent.setup();
    const onReload = vi.fn().mockRejectedValueOnce(new Error("custom fail"));
    const onFallbackReload = vi.fn();
    const onReportError = vi
      .fn()
      .mockRejectedValueOnce(new Error("report fail"));

    render(
      <AppErrorBoundary
        surface="main"
        onFallbackReload={onFallbackReload}
        onReload={onReload}
        onReportError={onReportError}
      >
        <Boom shouldThrow />
      </AppErrorBoundary>,
    );

    await waitFor(() => {
      expect(onReportError).toHaveBeenCalledTimes(1);
    });

    await user.click(
      screen.getByRole("button", { name: /重新加载界面|Reload Interface/ }),
    );
    await waitFor(() => {
      expect(onFallbackReload).toHaveBeenCalledTimes(1);
    });
  });

  it("处理空白消息、缺失 stack、非 Error 值与空 componentStack", async () => {
    const onReportError = vi.fn().mockResolvedValue(undefined);
    const blankError = Object.assign(new Error("   "), { stack: undefined });

    const { unmount } = render(
      <AppErrorBoundary surface="main" onReportError={onReportError}>
        <CustomThrow value={blankError} />
      </AppErrorBoundary>,
    );

    await waitFor(() => {
      expect(onReportError).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "main",
          message: expect.stringMatching(
            /未知渲染错误|Unknown rendering error/,
          ),
          stack: null,
        }),
      );
    });
    unmount();

    const ref = createRef<AppErrorBoundary>();
    const onReportErrorNonError = vi.fn().mockResolvedValue(undefined);
    render(
      <AppErrorBoundary
        ref={ref}
        surface="main"
        onReportError={onReportErrorNonError}
      >
        <CustomThrow value="raw string error" />
      </AppErrorBoundary>,
    );

    await waitFor(() => {
      expect(onReportErrorNonError).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "main",
          message: expect.stringMatching(
            /未知渲染错误|Unknown rendering error/,
          ),
          stack: null,
        }),
      );
    });

    ref.current?.componentDidCatch(blankError, { componentStack: undefined });
    await waitFor(() => {
      expect(onReportErrorNonError).toHaveBeenLastCalledWith(
        expect.objectContaining({
          surface: "main",
          message: expect.stringMatching(
            /未知渲染错误|Unknown rendering error/,
          ),
          stack: null,
          componentStack: null,
        }),
      );
    });
  });
});
