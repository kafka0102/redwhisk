import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

describe("Select primitive", () => {
  it("为 SelectItemText 暴露 data-slot 与可收缩截断类名，并通过 Portal 挂载 SelectContent", () => {
    const { container } = render(
      <Select defaultValue="long" open>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="long">
            <span className="truncate">very-long-label</span>
          </SelectItem>
        </SelectContent>
      </Select>,
    );

    const content = document.body.querySelector('[data-slot="select-content"]');
    expect(content).not.toBeNull();
    expect(container.contains(content)).toBe(false);

    const item = content?.querySelector('[data-slot="select-item"]');
    expect(item).not.toBeNull();
    expect(item?.className).toContain("min-w-0");

    const itemText = item?.querySelector('[data-slot="select-item-text"]');
    expect(itemText).not.toBeNull();
    expect(itemText?.className).toContain("min-w-0");
    expect(itemText?.className).toContain("flex-1");
    expect(itemText?.className).not.toContain("shrink-0");
  });
});
