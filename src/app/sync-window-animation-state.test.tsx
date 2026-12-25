import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const focusState = vi.hoisted(() => ({ value: true }));

vi.mock("../shared/window/use-app-window-focus", () => ({
  useAppWindowFocus: () => focusState.value,
}));

import {
  WINDOW_ANIMATIONS_PAUSED_ATTR,
  WindowAnimationPauseSync,
} from "./sync-window-animation-state";

describe("WindowAnimationPauseSync", () => {
  afterEach(() => {
    focusState.value = true;
    document.documentElement.removeAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR);
    vi.restoreAllMocks();
  });

  it("窗口失焦/聚焦时切换暂停属性，并在卸载时清理", () => {
    focusState.value = true;
    const { rerender, unmount } = render(<WindowAnimationPauseSync />);

    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBeNull();

    focusState.value = false;
    rerender(<WindowAnimationPauseSync />);
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBe("true");

    focusState.value = true;
    rerender(<WindowAnimationPauseSync />);
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBeNull();

    focusState.value = false;
    rerender(<WindowAnimationPauseSync />);
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBe("true");

    unmount();
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBeNull();
  });

  it("visibilitychange 切到 hidden/visible 时正确暂停与恢复", () => {
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );

    const { unmount } = render(<WindowAnimationPauseSync />);
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBeNull();

    act(() => {
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBe("true");

    act(() => {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBeNull();

    unmount();
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBeNull();
  });

  it("聚焦但文档隐藏时保持暂停，直到文档恢复可见", () => {
    let visibility: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    focusState.value = true;

    const { rerender, unmount } = render(<WindowAnimationPauseSync />);
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBe("true");

    focusState.value = false;
    rerender(<WindowAnimationPauseSync />);
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBe("true");

    focusState.value = true;
    rerender(<WindowAnimationPauseSync />);
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBe("true");

    act(() => {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(
      document.documentElement.getAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR),
    ).toBeNull();

    unmount();
  });

  it("app.css 暂停规则排除 Base UI 浮层进出场动画属性", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/app.css"), "utf8");
    expect(css).toMatch(
      /\*:not\(\[data-open\]\):not\(\[data-closed\]\):not\(\[data-state="delayed-open"\]\)/,
    );
  });
});
