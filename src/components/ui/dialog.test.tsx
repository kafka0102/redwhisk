import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "./dialog";

describe("DialogContent", () => {
  it("默认具备 grid-cols-1 与 min-w-0 收缩链类名，防止长文本撑宽隐式 auto 网格列", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>测试标题</DialogTitle>
          <span className="truncate">very-long-unbroken-content</span>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass("grid", "grid-cols-1", "min-w-0");
  });

  it("支持调用方通过 className 覆写 grid-cols-* 或 flex 布局", () => {
    const { rerender } = render(
      <Dialog open>
        <DialogContent className="grid-cols-2">
          <DialogTitle>两列弹窗</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    const twoColDialog = screen.getByRole("dialog");
    expect(twoColDialog).toHaveClass("grid", "grid-cols-2", "min-w-0");
    expect(twoColDialog).not.toHaveClass("grid-cols-1");

    rerender(
      <Dialog open>
        <DialogContent className="flex flex-col">
          <DialogTitle>弹性弹窗</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    const flexDialog = screen.getByRole("dialog");
    expect(flexDialog).toHaveClass("flex", "flex-col", "min-w-0");
    expect(flexDialog).not.toHaveClass("grid");
  });
});
