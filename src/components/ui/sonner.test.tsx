import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { Toaster } from "./sonner";

describe("Toaster", () => {
  const originalSetPointerCapture = Element.prototype.setPointerCapture;
  const originalReleasePointerCapture = Element.prototype.releasePointerCapture;

  beforeAll(() => {
    if (typeof Element.prototype.setPointerCapture !== "function") {
      Element.prototype.setPointerCapture = () => {};
    }
    if (typeof Element.prototype.releasePointerCapture !== "function") {
      Element.prototype.releasePointerCapture = () => {};
    }
  });

  afterAll(() => {
    Element.prototype.setPointerCapture = originalSetPointerCapture;
    Element.prototype.releasePointerCapture = originalReleasePointerCapture;
  });

  afterEach(() => {
    toast.dismiss();
  });

  it("中文模式下渲染可点击的关闭按钮并能移除 toast", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <Toaster />
      </I18nProvider>,
    );

    toast.warning("运行 #13 需要人工介入或确认。");
    expect(
      await screen.findByText("运行 #13 需要人工介入或确认。"),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(
        screen.queryByText("运行 #13 需要人工介入或确认。"),
      ).not.toBeInTheDocument();
    });
  });

  it("英文模式下关闭按钮使用英文 aria-label", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="en">
        <Toaster />
      </I18nProvider>,
    );

    toast.warning("Run #13 needs human intervention or confirmation.");
    expect(
      await screen.findByText(
        "Run #13 needs human intervention or confirmation.",
      ),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(
        screen.queryByText("Run #13 needs human intervention or confirmation."),
      ).not.toBeInTheDocument();
    });
  });
});
