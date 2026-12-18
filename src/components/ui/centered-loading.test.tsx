import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CenteredLoading } from "./centered-loading";

describe("CenteredLoading", () => {
  it("默认使用 fill 变体且仅在无障碍标签中暴露文案，不渲染可见文本", () => {
    render(<CenteredLoading label="加载中..." />);

    const status = screen.getByRole("status", { name: "加载中..." });
    expect(status).toHaveClass("centered-loading");
    expect(status).not.toHaveClass("centered-loading--overlay");
    expect(status).not.toHaveClass("centered-loading--compact");
    expect(status.textContent).toBe("");

    const icon = status.querySelector("svg.centered-loading__spinner");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("width", "20");
    expect(icon).toHaveAttribute("height", "20");
  });

  it("overlay 变体附带 centered-loading--overlay 并使用 20px 图标", () => {
    render(<CenteredLoading label="正在加载 issues..." variant="overlay" />);

    const status = screen.getByRole("status", { name: "正在加载 issues..." });
    expect(status).toHaveClass("centered-loading", "centered-loading--overlay");
    expect(status).not.toHaveClass("centered-loading--compact");

    const icon = status.querySelector("svg.centered-loading__spinner");
    expect(icon).toHaveAttribute("width", "20");
    expect(icon).toHaveAttribute("height", "20");
  });

  it("compact 变体附带 centered-loading--compact、自定义 className 与 16px 图标", () => {
    render(
      <CenteredLoading
        className="custom-loading"
        label="正在加载总结..."
        variant="compact"
      />,
    );

    const status = screen.getByRole("status", { name: "正在加载总结..." });
    expect(status).toHaveClass(
      "centered-loading",
      "centered-loading--compact",
      "custom-loading",
    );
    expect(status).not.toHaveClass("centered-loading--overlay");

    const icon = status.querySelector("svg.centered-loading__spinner");
    expect(icon).toHaveAttribute("width", "16");
    expect(icon).toHaveAttribute("height", "16");
  });
});
