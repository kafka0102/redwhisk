import { cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";

// 限制 jsdom 失败时的默认 DOM dump 长度，避免代理/CI 输出被截断；调试时可用环境变量覆盖。
if (
  typeof process !== "undefined" &&
  process.env &&
  !process.env.DEBUG_PRINT_LIMIT
) {
  process.env.DEBUG_PRINT_LIMIT = "1500";
}

// 非 Tauri 环境默认 stub listen，避免 I18nProvider 等全局订阅在 jsdom 中产生
// unhandled rejection；需要断言订阅行为的用例可在文件内覆盖 mock。
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

// jsdom 不实现 requestIdleCallback / cancelIdleCallback。源码（如
// agents-activity.tsx 的 loadSessions）在 session 列表加载后用它延迟加载非关键
// 内容，测试环境下缺失会抛 "window.requestIdleCallback is not a function" 并
// 污染后续测试。这里提供一个同步执行的 polyfill，使回调立即触发。
if (typeof window.requestIdleCallback !== "function") {
  window.requestIdleCallback = (callback: IdleRequestCallback) => {
    const handle = window.setTimeout(() => callback({} as IdleDeadline), 0);
    return handle as unknown as number;
  };
}

if (typeof window.cancelIdleCallback !== "function") {
  window.cancelIdleCallback = (handle: number) => {
    window.clearTimeout(handle);
  };
}

// jsdom 未实现 HTMLCanvasElement.getContext()；@xterm/xterm 初始化会直接调用它并向
// stderr 持续打印 "Not implemented: HTMLCanvasElement's getContext() method"。
if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as typeof HTMLCanvasElement.prototype.getContext;
}

afterEach(() => {
  cleanup();
});
