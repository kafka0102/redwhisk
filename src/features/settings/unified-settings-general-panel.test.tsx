import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { selectShadcnOption } from "../../test/select-helpers";
import { UnifiedSettingsGeneralPanel } from "./unified-settings-general-panel";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../shared/commands/app-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../shared/commands/app-commands")>();
  return {
    ...actual,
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

function renderPanel(options?: { fixedLocale?: "zh" | "en" }) {
  return render(
    <I18nProvider
      fixedLocale={options?.fixedLocale}
      initialLocale={options?.fixedLocale ? undefined : "zh"}
    >
      <UnifiedSettingsGeneralPanel />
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

  it("不再渲染窗口模式选择器、待重启横幅与重启按钮，同时仍完整渲染主题/语言/正文字号/通知提醒 4 项设置", () => {
    const { container } = renderPanel({ fixedLocale: "zh" });

    expect(container.querySelector("select")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "窗口模式" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "窗口模式" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/需要重启才能生效/)).toBeNull();
    expect(screen.queryByRole("button", { name: "立即重启" })).toBeNull();
    expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();

    expect(screen.getByRole("heading", { name: "主题" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "语言" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "内容字号" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "通知提醒" }),
    ).toBeInTheDocument();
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
