import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { BackButton } from "./back-button";

describe("BackButton", () => {
  it("省略 label 时按语言渲染纯「返回」/「Back」，并透传 disabled、className 与 title", () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <BackButton onClick={onClick} />
      </I18nProvider>,
    );

    const btn = screen.getByRole("button", { name: "返回" });
    expect(btn).toHaveTextContent("返回");
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="en">
        <BackButton
          label="Back"
          disabled
          className="custom-back"
          title="Back tooltip"
          onClick={onClick}
        />
      </I18nProvider>,
    );

    const enBtn = screen.getByRole("button", { name: "Back" });
    expect(enBtn).toHaveTextContent("Back");
    expect(enBtn).toBeDisabled();
    expect(enBtn).toHaveClass("custom-back");
    expect(enBtn).toHaveAttribute("title", "Back tooltip");
  });
});
