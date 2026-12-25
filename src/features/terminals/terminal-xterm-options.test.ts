import { render } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const terminalOptionsSpy = vi.fn();

vi.mock("@xterm/xterm", () => {
  class Terminal {
    options: Record<string, unknown>;
    textarea: HTMLTextAreaElement | null = null;
    constructor(options: Record<string, unknown>) {
      terminalOptionsSpy(options);
      this.options = { ...options };
    }
    loadAddon = vi.fn();
    open = vi.fn();
    attachCustomKeyEventHandler = vi.fn();
    attachCustomWheelEventHandler = vi.fn();
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => "");
    dispose = vi.fn();
  }
  return { Terminal };
});

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
    dispose = vi.fn();
  },
}));

vi.mock("@xterm/addon-clipboard", () => ({
  ClipboardAddon: class {
    dispose = vi.fn();
  },
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss = vi.fn();
    dispose = vi.fn();
  },
}));

vi.mock("./terminal-surface-runtime", () => ({
  isCopyShortcut: () => false,
  supportsXtermRuntime: () => true,
}));

vi.mock("./terminal-drag-drop", () => ({
  attachTerminalDragDrop: () => () => undefined,
}));

vi.mock("./terminal-scroll-nav", () => ({
  attachTerminalScrollNav: () => ({
    jump: vi.fn(),
    dispose: vi.fn(),
  }),
}));

vi.mock("./terminal-surface-return-scroll", () => ({
  attachTerminalVisibilityAndReturnScroll: () => ({
    controller: {},
    markOutputSubscribed: vi.fn(),
    refreshLiveVisibility: vi.fn().mockResolvedValue(undefined),
    isTerminalVisible: () => false,
    dispose: vi.fn(),
  }),
  useTerminalSurfaceReturnScroll: () => ({
    controllerRef: { current: null },
    isActiveRef: { current: true },
    isWindowFocusedRef: { current: true },
    scrollToBottomOnReturnRef: { current: false },
    consumeConfirmReturnScroll: vi.fn(),
  }),
}));

vi.mock("./terminal-live-pipeline", () => ({
  TerminalLivePipeline: class {
    handleOutput = vi.fn();
    dispose = vi.fn();
  },
}));

vi.mock("./project-terminal-status-bar", () => ({
  ProjectTerminalStatusBar: () => null,
}));

vi.mock("./project-terminal-commands", () => ({
  readProjectTerminal: vi.fn().mockResolvedValue({ isActive: true }),
  resizeProjectTerminal: vi.fn().mockResolvedValue(undefined),
  restoreProjectTerminal: vi.fn().mockResolvedValue({}),
  subscribeProjectTerminalOutput: vi.fn().mockResolvedValue(undefined),
  unsubscribeProjectTerminalOutput: vi.fn().mockResolvedValue(undefined),
  writeProjectTerminal: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../agents/agent-terminal-events", () => ({
  subscribeAgentSessionTerminalOutput: vi
    .fn()
    .mockResolvedValue(() => undefined),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

import { I18nProvider } from "../../shared/i18n/i18n";
import { ProjectTerminal } from "./project-terminal";
import { TerminalSurface } from "./terminal-surface";
import type { TerminalTransport } from "./terminal-types";
import {
  AGENT_TUI_TERMINAL_SCROLLBACK,
  createTerminalXtermOptions,
  PROJECT_TERMINAL_SCROLLBACK,
} from "./terminal-xterm-options";

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(I18nProvider, { fixedLocale: "zh", children });

describe("terminal-xterm-options scrollback profile", () => {
  beforeEach(() => {
    terminalOptionsSpy.mockClear();
  });

  it("导出分级 scrollback 常量并按 profile 解析", () => {
    expect(PROJECT_TERMINAL_SCROLLBACK).toBe(3_000);
    expect(AGENT_TUI_TERMINAL_SCROLLBACK).toBe(5_000);

    expect(
      createTerminalXtermOptions({
        contentFontSize: 13,
        theme: "light",
      }).scrollback,
    ).toBe(3_000);

    expect(
      createTerminalXtermOptions({
        contentFontSize: 13,
        scrollbackProfile: "project",
        theme: "dark",
      }).scrollback,
    ).toBe(3_000);

    expect(
      createTerminalXtermOptions({
        contentFontSize: 13,
        scrollbackProfile: "agent-tui",
        theme: "dark",
      }).scrollback,
    ).toBe(5_000);
  });

  it("ProjectTerminal 保持默认 project（3_000）", () => {
    render(
      createElement(ProjectTerminal, {
        projectId: 1,
        sessionId: 7,
        isActive: true,
      }),
      { wrapper },
    );

    expect(terminalOptionsSpy).toHaveBeenCalledTimes(1);
    expect(terminalOptionsSpy.mock.calls[0]?.[0]?.scrollback).toBe(3_000);
  });

  it("TerminalSurface 透传 scrollbackProfile（project / agent-tui / 省略）", () => {
    const transport: TerminalTransport = {
      readSnapshot: vi.fn().mockResolvedValue({ isActive: true }),
      resize: vi.fn().mockResolvedValue(undefined),
      restore: vi.fn().mockResolvedValue({}),
      setLiveSubscription: vi.fn().mockResolvedValue(undefined),
      subscribeOutput: vi.fn().mockResolvedValue(() => undefined),
      write: vi.fn().mockResolvedValue(undefined),
    };

    render(
      createElement(TerminalSurface, {
        ariaLabel: "Omitted profile",
        transport,
        transportKey: "o1",
      }),
      { wrapper },
    );
    render(
      createElement(TerminalSurface, {
        ariaLabel: "Explicit project",
        scrollbackProfile: "project",
        transport,
        transportKey: "p1",
      }),
      { wrapper },
    );
    render(
      createElement(TerminalSurface, {
        ariaLabel: "Explicit agent tui",
        scrollbackProfile: "agent-tui",
        transport,
        transportKey: "a1",
      }),
      { wrapper },
    );
    expect(terminalOptionsSpy.mock.calls[0]?.[0]?.scrollback).toBe(3_000);
    expect(terminalOptionsSpy.mock.calls[1]?.[0]?.scrollback).toBe(3_000);
    expect(terminalOptionsSpy.mock.calls[2]?.[0]?.scrollback).toBe(5_000);
  });
});
