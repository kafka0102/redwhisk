import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { OrderedMultiSelectChips } from "./ordered-multi-select-chips";

const ITEMS = [
  { id: 1, label: "Architect", subLabel: "Claude Code · opus" },
  { id: 2, label: "Reviewer", subLabel: "Codex · gpt-5" },
  { id: 3, label: "Tester" },
];

describe("OrderedMultiSelectChips", () => {
  it("按 selectedIds 顺序展示徽标，多项时带序号前缀且支持移除与 review 首项变体", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <OrderedMultiSelectChips
          items={ITEMS}
          selectedIds={[999, 2, 1]}
          onChange={onChange}
          addButtonLabel="添加成员"
          searchPlaceholder="搜索成员..."
          emptyText="未找到匹配成员"
          removeAriaLabel={(label) => `自定义移除 ${label}`}
          primaryBadgeVariant="review"
        />
      </I18nProvider>,
    );

    const firstChip = screen
      .getByText("1. Reviewer")
      .closest("[data-slot=badge]");
    const secondChip = screen
      .getByText("2. Architect")
      .closest("[data-slot=badge]");
    expect(firstChip?.className).toContain("--color-lane-review");
    expect(secondChip?.className).not.toContain("--color-lane-review");

    const removeReviewer = screen.getByRole("button", {
      name: "自定义移除 Reviewer",
    });
    expect(removeReviewer).toHaveAttribute("type", "button");
    await user.click(removeReviewer);
    expect(onChange).toHaveBeenCalledWith([999, 1]);
  });

  it("仅一项时不带序号前缀、默认 running 首项变体与默认移除 aria-label", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <OrderedMultiSelectChips
          items={ITEMS}
          selectedIds={[3]}
          onChange={vi.fn()}
          addButtonLabel="添加成员"
          searchPlaceholder="搜索成员..."
          emptyText="未找到匹配成员"
        />
      </I18nProvider>,
    );

    const primaryChip = screen.getByText("Tester").closest("[data-slot=badge]");
    expect(primaryChip?.className).toContain("--color-lane-running");
    expect(screen.queryByText("1. Tester")).toBeNull();
    expect(
      screen.getByRole("button", { name: "移除 Tester" }),
    ).toBeInTheDocument();
  });

  it("点击 + 按钮通过 Portal Popover 搜索过滤、追加/取消选中、空态与关闭清空搜索", async () => {
    const user = userEvent.setup();

    function ControlledChips() {
      const [selectedIds, setSelectedIds] = useState<number[]>([2]);
      return (
        <I18nProvider fixedLocale="zh">
          <div style={{ overflow: "hidden" }}>
            <OrderedMultiSelectChips
              items={ITEMS}
              selectedIds={selectedIds}
              onChange={setSelectedIds}
              addButtonLabel="添加成员"
              searchPlaceholder="搜索成员..."
              emptyText="未找到匹配成员"
            />
          </div>
        </I18nProvider>
      );
    }

    render(<ControlledChips />);

    const trigger = screen.getByRole("button", { name: /添加成员/ });
    await user.click(trigger);

    const searchInput = screen.getByPlaceholderText("搜索成员...");
    const popup = searchInput.closest("[data-slot=popover-content]");
    expect(popup?.className).toContain("z-50");

    const architectOption = screen.getByRole("option", { name: /Architect/ });
    const reviewerOption = screen.getByRole("option", { name: /Reviewer/ });
    expect(architectOption).toHaveAttribute("aria-selected", "false");
    expect(reviewerOption).toHaveAttribute("aria-selected", "true");

    await user.click(architectOption);
    expect(screen.getByText("1. Reviewer")).toBeInTheDocument();
    expect(screen.getByText("2. Architect")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Architect/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(screen.getByRole("option", { name: /Reviewer/ }));
    expect(
      screen.getByRole("button", { name: "移除 Architect" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("1. Architect")).toBeNull();

    await user.type(searchInput, "codex");
    expect(
      screen.getByRole("option", { name: /Reviewer/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Tester/ })).toBeNull();

    await user.clear(searchInput);
    await user.type(searchInput, "tester");
    expect(screen.getByRole("option", { name: /Tester/ })).toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, "nonexistent");
    expect(screen.getByText("未找到匹配成员")).toBeInTheDocument();

    await user.click(trigger);
    expect(screen.queryByPlaceholderText("搜索成员...")).toBeNull();

    await user.click(trigger);
    expect(screen.getByPlaceholderText("搜索成员...")).toHaveValue("");
  });
});
