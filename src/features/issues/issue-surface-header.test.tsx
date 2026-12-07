import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import { IssueSurfaceHeader } from "./issue-surface-header";

describe("IssueSurfaceHeader", () => {
  it("dragRegion 省略或为 false 时不输出 data-tauri-drag-region，为 true 时输出 deep 且 actions 阻断拖拽", () => {
    const { container, rerender } = render(
      <IssueSurfaceHeader
        title="标题"
        variant="activity"
        actions={<button type="button">操作</button>}
      />,
    );

    const header = container.querySelector("header.issue-surface-header")!;
    const title = container.querySelector(".issue-surface-header__title")!;
    const actions = container.querySelector(".issue-surface-header__actions")!;
    expect(header).not.toBeNull();
    expect(header).not.toHaveAttribute("data-tauri-drag-region");
    expect(actions).not.toHaveAttribute("data-tauri-drag-region");
    expect(isTauriDragRegionTarget(header)).toBe(false);

    rerender(
      <IssueSurfaceHeader
        title="标题"
        variant="activity"
        dragRegion={false}
        actions={<button type="button">操作</button>}
      />,
    );
    expect(header).not.toHaveAttribute("data-tauri-drag-region");
    expect(actions).not.toHaveAttribute("data-tauri-drag-region");
    expect(isTauriDragRegionTarget(header)).toBe(false);

    rerender(
      <IssueSurfaceHeader
        title="标题"
        variant="activity"
        dragRegion={true}
        actions={<button type="button">操作</button>}
      />,
    );
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(actions).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(header)).toBe(true);
    expect(isTauriDragRegionTarget(title)).toBe(true);
    expect(isTauriDragRegionTarget(actions)).toBe(false);
    expect(isTauriDragRegionTarget(actions.querySelector("button")!)).toBe(
      false,
    );
  });
});
