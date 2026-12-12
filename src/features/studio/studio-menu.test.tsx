import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { StudioMenu } from "./studio-menu";

describe("StudioMenu", () => {
  it("无分组小标题与分割线，直排 5 个工作室入口并支持切换与 aria-pressed", async () => {
    const user = userEvent.setup();
    const onSelectSection = vi.fn();

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <StudioMenu activeSection="agents" onSelectSection={onSelectSection} />
      </I18nProvider>,
    );

    expect(container.querySelector(".studio-menu__group-label")).toBeNull();
    expect(container.querySelector(".studio-menu__divider")).toBeNull();
    expect(screen.queryByText("全局")).toBeNull();
    expect(screen.queryByText("项目")).toBeNull();
    expect(screen.queryByText("其他")).toBeNull();

    const expectedLabels = ["智能体", "技能", "小队", "工作流", "标签"];
    expect(
      screen.getAllByRole("button").map((button) => button.textContent?.trim()),
    ).toEqual(expectedLabels);

    expect(screen.getByRole("button", { name: "智能体" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "标签" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await user.click(screen.getByRole("button", { name: "技能" }));
    expect(onSelectSection).toHaveBeenCalledWith("skills");

    await user.click(screen.getByRole("button", { name: "小队" }));
    expect(onSelectSection).toHaveBeenCalledWith("teams");

    await user.click(screen.getByRole("button", { name: "工作流" }));
    expect(onSelectSection).toHaveBeenCalledWith("workflows");

    await user.click(screen.getByRole("button", { name: "标签" }));
    expect(onSelectSection).toHaveBeenCalledWith("labels");
  });
});
