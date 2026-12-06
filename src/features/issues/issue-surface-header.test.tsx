import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssueSurfaceHeader } from "./issue-surface-header";

describe("IssueSurfaceHeader", () => {
  it("dragRegion 省略或为 false 时不输出 data-tauri-drag-region，为 true 时输出 data-tauri-drag-region", () => {
    const { container, rerender } = render(
      <IssueSurfaceHeader title="标题" variant="activity" />,
    );

    const header = container.querySelector("header.issue-surface-header");
    expect(header).not.toBeNull();
    expect(header).not.toHaveAttribute("data-tauri-drag-region");

    rerender(
      <IssueSurfaceHeader title="标题" variant="activity" dragRegion={false} />,
    );
    expect(header).not.toHaveAttribute("data-tauri-drag-region");

    rerender(
      <IssueSurfaceHeader title="标题" variant="activity" dragRegion={true} />,
    );
    expect(header).toHaveAttribute("data-tauri-drag-region");
  });
});
