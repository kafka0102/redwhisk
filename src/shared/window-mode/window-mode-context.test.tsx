import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as appCommands from "../commands/app-commands";
import { useWindowMode } from "./use-window-mode";
import { WindowModeProvider } from "./window-mode-context";

vi.mock("../commands/app-commands", async () => {
  const actual = await vi.importActual<typeof appCommands>(
    "../commands/app-commands",
  );
  return {
    ...actual,
    getWindowMode: vi.fn(),
    setWindowMode: vi.fn(),
    restartApp: vi.fn(),
  };
});

function WindowModeProbe() {
  const {
    runningWindowMode,
    savedWindowMode,
    hasPendingRestart,
    isSaving,
    errorMessage,
    selectWindowMode,
    undoWindowMode,
    restartApplication,
  } = useWindowMode();

  return (
    <div>
      <span data-testid="running-mode">{runningWindowMode}</span>
      <span data-testid="saved-mode">{savedWindowMode}</span>
      <span data-testid="pending-restart">{String(hasPendingRestart)}</span>
      <span data-testid="is-saving">{String(isSaving)}</span>
      <span data-testid="error-message">{errorMessage ?? ""}</span>
      <button type="button" onClick={() => void selectWindowMode("single")}>
        select-single
      </button>
      <button type="button" onClick={() => void selectWindowMode("multi")}>
        select-multi
      </button>
      <button type="button" onClick={() => void undoWindowMode()}>
        undo
      </button>
      <button type="button" onClick={() => void restartApplication()}>
        restart
      </button>
    </div>
  );
}

describe("WindowModeProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it("启动时同步后端 getWindowMode，切换为 single 后进入待重启，撤销后恢复", async () => {
    const user = userEvent.setup();
    vi.mocked(appCommands.getWindowMode).mockResolvedValue({
      runningWindowMode: "multi",
      savedWindowMode: "multi",
    });
    vi.mocked(appCommands.setWindowMode)
      .mockResolvedValueOnce({
        runningWindowMode: "multi",
        savedWindowMode: "single",
      })
      .mockResolvedValueOnce({
        runningWindowMode: "multi",
        savedWindowMode: "multi",
      });

    render(
      <WindowModeProvider>
        <WindowModeProbe />
      </WindowModeProvider>,
    );

    await waitFor(() => {
      expect(appCommands.getWindowMode).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("running-mode").textContent).toBe("multi");
    expect(screen.getByTestId("saved-mode").textContent).toBe("multi");
    expect(screen.getByTestId("pending-restart").textContent).toBe("false");
    expect(
      window.localStorage.getItem(appCommands.WINDOW_MODE_STORAGE_KEY),
    ).toBe("multi");

    await user.click(screen.getByRole("button", { name: "select-single" }));

    await waitFor(() => {
      expect(screen.getByTestId("saved-mode").textContent).toBe("single");
      expect(screen.getByTestId("pending-restart").textContent).toBe("true");
    });
    expect(appCommands.setWindowMode).toHaveBeenNthCalledWith(1, {
      windowMode: "single",
    });
    expect(
      window.localStorage.getItem(appCommands.WINDOW_MODE_STORAGE_KEY),
    ).toBe("single");

    await user.click(screen.getByRole("button", { name: "undo" }));

    await waitFor(() => {
      expect(screen.getByTestId("saved-mode").textContent).toBe("multi");
      expect(screen.getByTestId("pending-restart").textContent).toBe("false");
    });
    expect(appCommands.setWindowMode).toHaveBeenNthCalledWith(2, {
      windowMode: "multi",
    });
    expect(
      window.localStorage.getItem(appCommands.WINDOW_MODE_STORAGE_KEY),
    ).toBe("multi");
  });

  it("首帧同步读取 localStorage 镜像并在非法值时回退 single", async () => {
    window.localStorage.setItem(appCommands.WINDOW_MODE_STORAGE_KEY, "multi");
    vi.mocked(appCommands.getWindowMode).mockReturnValue(new Promise(() => {}));

    const { unmount } = render(
      <WindowModeProvider>
        <WindowModeProbe />
      </WindowModeProvider>,
    );

    expect(screen.getByTestId("running-mode").textContent).toBe("multi");
    expect(screen.getByTestId("saved-mode").textContent).toBe("multi");
    expect(screen.getByTestId("pending-restart").textContent).toBe("false");
    unmount();

    window.localStorage.setItem(appCommands.WINDOW_MODE_STORAGE_KEY, "invalid");
    render(
      <WindowModeProvider>
        <WindowModeProbe />
      </WindowModeProvider>,
    );

    expect(screen.getByTestId("running-mode").textContent).toBe("single");
    expect(screen.getByTestId("saved-mode").textContent).toBe("single");
  });

  it("切回运行中模式时自动收起待重启提示", async () => {
    const user = userEvent.setup();
    vi.mocked(appCommands.getWindowMode).mockResolvedValue({
      runningWindowMode: "multi",
      savedWindowMode: "single",
    });
    vi.mocked(appCommands.setWindowMode).mockResolvedValueOnce({
      runningWindowMode: "multi",
      savedWindowMode: "multi",
    });

    render(
      <WindowModeProvider>
        <WindowModeProbe />
      </WindowModeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("pending-restart").textContent).toBe("true");
    });

    await user.click(screen.getByRole("button", { name: "select-multi" }));

    await waitFor(() => {
      expect(screen.getByTestId("pending-restart").textContent).toBe("false");
    });
  });

  it("保存失败与重启失败时暴露错误文案且不篡改已保存状态", async () => {
    const user = userEvent.setup();
    vi.mocked(appCommands.setWindowMode).mockRejectedValueOnce({
      code: "SETTINGS_PERSISTENCE_FAILED",
      reason: "windowModeInvalid",
      message: "invalid window mode",
    });
    vi.mocked(appCommands.restartApp)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({
        code: "SETTINGS_PERSISTENCE_FAILED",
        reason: "appRestartFailed",
        message: "restart failed",
      });

    render(
      <WindowModeProvider
        initialState={{ runningWindowMode: "multi", savedWindowMode: "multi" }}
      >
        <WindowModeProbe />
      </WindowModeProvider>,
    );

    expect(appCommands.getWindowMode).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "select-single" }));

    await waitFor(() => {
      expect(screen.getByTestId("error-message").textContent).not.toBe("");
    });
    expect(screen.getByTestId("saved-mode").textContent).toBe("multi");
    expect(screen.getByTestId("pending-restart").textContent).toBe("false");

    await user.click(screen.getByRole("button", { name: "restart" }));
    await waitFor(() => {
      expect(appCommands.restartApp).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("error-message").textContent).toBe("");

    await user.click(screen.getByRole("button", { name: "restart" }));
    await waitFor(() => {
      expect(appCommands.restartApp).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("error-message").textContent).not.toBe("");
    });
  });

  it("仅传部分 initialState 字段时按规则回落省略字段", () => {
    window.localStorage.setItem(appCommands.WINDOW_MODE_STORAGE_KEY, "multi");

    const { unmount } = render(
      <WindowModeProvider initialState={{ runningWindowMode: "single" }}>
        <WindowModeProbe />
      </WindowModeProvider>,
    );

    expect(appCommands.getWindowMode).not.toHaveBeenCalled();
    expect(screen.getByTestId("running-mode").textContent).toBe("single");
    expect(screen.getByTestId("saved-mode").textContent).toBe("single");
    expect(screen.getByTestId("pending-restart").textContent).toBe("false");
    unmount();

    render(
      <WindowModeProvider initialState={{ savedWindowMode: "single" }}>
        <WindowModeProbe />
      </WindowModeProvider>,
    );

    expect(appCommands.getWindowMode).not.toHaveBeenCalled();
    expect(screen.getByTestId("running-mode").textContent).toBe("multi");
    expect(screen.getByTestId("saved-mode").textContent).toBe("single");
    expect(screen.getByTestId("pending-restart").textContent).toBe("true");
  });

  it("未包裹 WindowModeProvider 时返回安全默认值 single", () => {
    render(<WindowModeProbe />);

    expect(screen.getByTestId("running-mode").textContent).toBe("single");
    expect(screen.getByTestId("saved-mode").textContent).toBe("single");
    expect(screen.getByTestId("pending-restart").textContent).toBe("false");
  });
});
