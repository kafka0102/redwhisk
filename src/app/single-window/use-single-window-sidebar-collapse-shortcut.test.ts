import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isSidebarCollapseShortcut,
  useSingleWindowSidebarCollapseShortcut,
} from "./use-single-window-sidebar-collapse-shortcut";

function setNavigatorPlatform(platform: string) {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    value: platform,
  });
}

describe("useSingleWindowSidebarCollapseShortcut", () => {
  const originalPlatform = window.navigator.platform;

  afterEach(() => {
    setNavigatorPlatform(originalPlatform);
    document.body.innerHTML = "";
  });

  it("macOS 下仅 Meta+b 触发，非 macOS 下仅 Ctrl+b 触发", () => {
    const onToggle = vi.fn();
    setNavigatorPlatform("MacIntel");
    const macHook = renderHook(() =>
      useSingleWindowSidebarCollapseShortcut(onToggle),
    );

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onToggle).toHaveBeenCalledTimes(1);

    // macOS 下 Ctrl+b 不触发
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onToggle).toHaveBeenCalledTimes(1);
    macHook.unmount();

    setNavigatorPlatform("Linux x86_64");
    const onToggleLinux = vi.fn();
    renderHook(() => useSingleWindowSidebarCollapseShortcut(onToggleLinux));

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "B",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onToggleLinux).toHaveBeenCalledTimes(1);
  });

  it("无修饰键、含 Shift/Alt、IME 组合态或输入元素/终端聚焦时不触发", () => {
    const onToggle = vi.fn();
    setNavigatorPlatform("MacIntel");
    renderHook(() => useSingleWindowSidebarCollapseShortcut(onToggle));

    // 无修饰键 b
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", bubbles: true }),
    );
    // Meta+Shift+b
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    // Meta+Alt+b
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        altKey: true,
        bubbles: true,
      }),
    );
    // IME 组合态
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        isComposing: true,
        bubbles: true,
      }),
    );

    // input 聚焦
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }),
    );

    // textarea 聚焦
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }),
    );

    // contenteditable 聚焦
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.appendChild(editable);
    editable.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }),
    );

    // xterm 终端内部聚焦
    const xterm = document.createElement("div");
    xterm.className = "xterm";
    const xtermInner = document.createElement("div");
    xterm.appendChild(xtermInner);
    document.body.appendChild(xterm);
    xtermInner.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }),
    );

    // 复合 || 门控另一侧隔离：event.target 为 window，但 document.activeElement 位于 input 内
    input.focus();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }),
    );
    input.blur();

    // select 元素聚焦
    const select = document.createElement("select");
    document.body.appendChild(select);
    select.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }),
    );

    expect(onToggle).not.toHaveBeenCalled();
  });

  it("非 macOS 下 Meta+b 不触发", () => {
    const onToggle = vi.fn();
    setNavigatorPlatform("Win32");
    renderHook(() => useSingleWindowSidebarCollapseShortcut(onToggle));

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }),
    );
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("IME keyCode 229、defaultPrevented 与 enabled=false 时不触发（enabled 省略默认 true）", () => {
    setNavigatorPlatform("MacIntel");
    const onToggleDefault = vi.fn();
    const defaultHook = renderHook(() =>
      useSingleWindowSidebarCollapseShortcut(onToggleDefault),
    );

    // keyCode === 229 且 isComposing === false
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        keyCode: 229,
        isComposing: false,
        bubbles: true,
      }),
    );

    // defaultPrevented === true
    const prevented = new KeyboardEvent("keydown", {
      key: "b",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    window.dispatchEvent(prevented);

    expect(onToggleDefault).not.toHaveBeenCalled();

    // 正常事件在默认 enabled=true 时触发
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onToggleDefault).toHaveBeenCalledTimes(1);
    defaultHook.unmount();

    // enabled: false 时不触发
    const onToggleDisabled = vi.fn();
    renderHook(() =>
      useSingleWindowSidebarCollapseShortcut(onToggleDisabled, {
        enabled: false,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onToggleDisabled).not.toHaveBeenCalled();
  });

  it("macOS 下非 b 按键（如 Meta+k / Meta+a）不触发", () => {
    const onToggle = vi.fn();
    setNavigatorPlatform("MacIntel");
    renderHook(() => useSingleWindowSidebarCollapseShortcut(onToggle));

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(onToggle).not.toHaveBeenCalled();
  });

  it("macOS 下同时按下 Meta+Ctrl+b 不触发", () => {
    const onToggle = vi.fn();
    setNavigatorPlatform("MacIntel");
    renderHook(() => useSingleWindowSidebarCollapseShortcut(onToggle));

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: true,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(onToggle).not.toHaveBeenCalled();
  });

  it("非 macOS 下同时按下 Ctrl+Meta+b 或无修饰键 b 不触发", () => {
    const onToggle = vi.fn();
    setNavigatorPlatform("Linux x86_64");
    renderHook(() => useSingleWindowSidebarCollapseShortcut(onToggle));

    // Ctrl+Meta+b
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        ctrlKey: true,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    // 无修饰键 b
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(onToggle).not.toHaveBeenCalled();
  });
});

describe("isSidebarCollapseShortcut", () => {
  const originalPlatform = window.navigator.platform;

  afterEach(() => {
    setNavigatorPlatform(originalPlatform);
    document.body.innerHTML = "";
  });

  it("仅匹配 keydown 事件，keyup 等非 keydown 事件返回 false", () => {
    const keydownEvent = new KeyboardEvent("keydown", {
      key: "b",
      metaKey: true,
    });
    const keyupEvent = new KeyboardEvent("keyup", {
      key: "b",
      metaKey: true,
    });

    expect(isSidebarCollapseShortcut(keydownEvent, { isMac: true })).toBe(true);
    expect(isSidebarCollapseShortcut(keyupEvent, { isMac: true })).toBe(false);
  });

  it("显式传入 options.isMac 时覆盖平台判断", () => {
    const metaB = new KeyboardEvent("keydown", { key: "b", metaKey: true });
    const ctrlB = new KeyboardEvent("keydown", { key: "b", ctrlKey: true });

    setNavigatorPlatform("Linux x86_64");
    expect(isSidebarCollapseShortcut(metaB, { isMac: true })).toBe(true);
    expect(isSidebarCollapseShortcut(ctrlB, { isMac: true })).toBe(false);

    setNavigatorPlatform("MacIntel");
    expect(isSidebarCollapseShortcut(ctrlB, { isMac: false })).toBe(true);
    expect(isSidebarCollapseShortcut(metaB, { isMac: false })).toBe(false);
  });
});
