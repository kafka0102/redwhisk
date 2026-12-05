import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import * as appCommands from "../../shared/commands/app-commands";
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import { selectShadcnOption } from "../../test/select-helpers";
import { UnifiedSettingsGeneralPanel } from "./unified-settings-general-panel";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../shared/commands/app-commands", async () => {
  const actual = await vi.importActual<typeof appCommands>(
    "../../shared/commands/app-commands",
  );
  return {
    ...actual,
    getWindowMode: vi.fn(),
    setWindowMode: vi.fn(),
    restartApp: vi.fn(),
    setAppTheme: vi.fn().mockResolvedValue(undefined),
  };
});

function createMatchMedia(matches: boolean) {
  return vi.fn().mockImplementation((query: string) => ({
    addEventListener: vi.fn(),
    addListener: vi.fn(),
    dispatchEvent: vi.fn(),
    matches,
    media: query,
    onchange: null,
    removeEventListener: vi.fn(),
    removeListener: vi.fn(),
  }));
}

function renderPanel(options?: {
  runningWindowMode?: appCommands.WindowMode;
  savedWindowMode?: appCommands.WindowMode;
  fixedLocale?: "zh" | "en";
}) {
  return render(
    <I18nProvider
      fixedLocale={options?.fixedLocale}
      initialLocale={options?.fixedLocale ? undefined : "zh"}
    >
      <WindowModeProvider
        initialState={{
          runningWindowMode: options?.runningWindowMode ?? "multi",
          savedWindowMode: options?.savedWindowMode ?? "multi",
        }}
      >
        <UnifiedSettingsGeneralPanel />
      </WindowModeProvider>
    </I18nProvider>,
  );
}

describe("UnifiedSettingsGeneralPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--content-font-size");
    vi.stubGlobal("matchMedia", createMatchMedia(false));
  });

  afterEach(() => {
    document.documentElement.style.removeProperty("--content-font-size");
  });

  it("窗口模式使用 shadcn Select（无原生 select），切换后展示重启条并支持撤销与立即重启", async () => {
    const user = userEvent.setup();
    vi.mocked(appCommands.setWindowMode)
      .mockResolvedValueOnce({
        runningWindowMode: "multi",
        savedWindowMode: "single",
      })
      .mockResolvedValueOnce({
        runningWindowMode: "multi",
        savedWindowMode: "multi",
      });
    vi.mocked(appCommands.restartApp).mockResolvedValueOnce(undefined);

    const { container } = renderPanel({ fixedLocale: "zh" });

    expect(container.querySelector("select")).toBeNull();
    expect(screen.queryByRole("button", { name: "立即重启" })).toBeNull();

    await selectShadcnOption(user, screen, "窗口模式", "单窗口工作台（默认）");

    await waitFor(() => {
      const status = screen.getByRole("status");
      expect(status.textContent).toContain(
        "需要重启才能生效：已保存为「单窗口工作台（默认）」，请重启 RedWhisk。",
      );
      expect(screen.getByText(/需要重启才能生效/)).toBeInTheDocument();
      expect(
        screen.getByText(/已保存为「单窗口工作台（默认）」，请重启 RedWhisk/),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "立即重启" }));
    expect(appCommands.restartApp).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => {
      expect(screen.queryByText(/需要重启才能生效/)).toBeNull();
    });
  });

  it("英文环境下重启提示条冒号后保留空格", () => {
    renderPanel({
      fixedLocale: "en",
      runningWindowMode: "multi",
      savedWindowMode: "single",
    });

    const status = screen.getByRole("status");
    expect(status.textContent).toContain(
      'Restart required: Saved as "Single-window workbench (default)". Please restart RedWhisk.',
    );
  });

  it("重启失败时展示错误提示", async () => {
    const user = userEvent.setup();
    vi.mocked(appCommands.restartApp).mockRejectedValueOnce({
      code: "SETTINGS_PERSISTENCE_FAILED",
      reason: "appRestartFailed",
      message: "restart failed",
    });

    renderPanel({
      fixedLocale: "zh",
      runningWindowMode: "multi",
      savedWindowMode: "single",
    });

    await user.click(screen.getByRole("button", { name: "立即重启" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /重启应用失败|restart failed/i,
      );
    });
  });

  it("保留主题（Light/Dark/System）、语言、内容字号和通知提醒交互", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "深色" }));
    expect(screen.getByRole("button", { name: "深色" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");

    vi.stubGlobal("matchMedia", createMatchMedia(true));
    await user.click(screen.getByRole("button", { name: "跟随系统" }));
    expect(screen.getByRole("button", { name: "跟随系统" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await selectShadcnOption(user, screen, "内容字号", "16");
    expect(
      document.documentElement.style.getPropertyValue("--content-font-size"),
    ).toBe("16px");

    await selectShadcnOption(user, screen, "通知提醒", "否");
    expect(
      screen.getByRole("combobox", { name: "通知提醒" }),
    ).toHaveTextContent("否");

    await selectShadcnOption(user, screen, "语言", "English");
    expect(
      screen.getByRole("heading", { name: "Language" }),
    ).toBeInTheDocument();
  });
});
