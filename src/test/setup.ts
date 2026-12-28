import { cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";

import { clearAgentProfileModelsCache } from "../shared/agent-models/agent-profile-models-cache-store";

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

// jsdom 不实现 requestIdleCallback / cancelIdleCallback。部分工作区组件与测试
// 环境下可能延迟加载非关键内容，测试环境下缺失会抛
// "window.requestIdleCallback is not a function" 并污染后续测试。
// 这里提供一个异步执行的 polyfill，使回调可正常调度触发。
if (
  typeof window !== "undefined" &&
  typeof window.requestIdleCallback !== "function"
) {
  window.requestIdleCallback = (callback: IdleRequestCallback) => {
    const handle = window.setTimeout(() => callback({} as IdleDeadline), 0);
    return handle as unknown as number;
  };
}

if (
  typeof window !== "undefined" &&
  typeof window.cancelIdleCallback !== "function"
) {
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

// jsdom 默认 document.hasFocus() 返回 false（仅在 DOM 元素获得焦点后才变 true），
// 与桌面应用前台窗口默认聚焦语义不符；需要模拟窗口失焦的用例可自行覆盖并派发 blur/focus。
if (typeof document !== "undefined") {
  Object.defineProperty(document, "hasFocus", {
    configurable: true,
    value: () => true,
  });
}

afterEach(() => {
  cleanup();
  clearAgentProfileModelsCache();
});
