import { act, render, renderHook, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { clearTerminalViewStatesForTests } from "../../../shared/terminal/terminal-view-state";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import { clearAgentModelsCacheForTest } from "../composer/agent-models-cache";
import {
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
} from "../single-window/confirm-return-scroll-intent";
import { useSingleWindowSessionActions } from "../single-window/use-single-window-session-actions";
import { WorkflowMemberTabHost } from "../workflow-run/workflow-member-tab-host";
import { AgentTuiSessionView } from "./agent-tui-session-view";
import { clearArchiveReviewScrollState } from "./archive-review-scroll-state";
import { SessionWorkspacePane } from "./session-workspace-pane";

interface MockTerminalInstance {
  baseY: number;
  viewportY: number;
  rows: number;
  cols: number;
  emitScroll: (viewportY: number) => void;
  buffer: { active: { baseY: number; viewportY: number } };
}

const mockState = vi.hoisted(() => {
  let focused = true;
  const focusListeners = new Set<() => void>();
  return {
    get windowFocused() {
      return focused;
    },
    set windowFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      for (const listener of Array.from(focusListeners)) listener();
    },
    subscribeFocus(listener: () => void) {
      focusListeners.add(listener);
      return () => {
        focusListeners.delete(listener);
      };
    },
    getFocusSnapshot() {
      return focused;
    },
    dimensions: { rows: 24, cols: 80 },
    hostWidth: 800,
    hostHeight: 400,
    terminals: [] as MockTerminalInstance[],
    outputHandler: null as
      | ((event: {
          projectId: number;
          sessionId: number;
          sequence: number;
          data: string;
        }) => void)
      | null,
  };
});

const commandMocks = vi.hoisted(() => ({
  listAgentModels: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  resizeAgentSessionTerminal: vi.fn(),
  restoreAgentSessionTerminal: vi.fn(),
  resumeAgentSession: vi.fn(),
  subscribeAgentSessionTerminalOutput: vi.fn(),
  unsubscribeAgentSessionTerminalOutput: vi.fn(),
  writeAgentSessionTerminal: vi.fn(),
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () =>
    useSyncExternalStore(
      mockState.subscribeFocus,
      mockState.getFocusSnapshot,
      mockState.getFocusSnapshot,
    ),
}));

vi.mock("../../terminals/terminal-webgl-session", () => ({
  createTerminalWebglSession: () => ({
    setActive: vi.fn(),
    recreate: vi.fn(),
    dispose: vi.fn(),
  }),
}));

vi.mock("@xterm/addon-clipboard", () => ({ ClipboardAddon: class {} }));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ ...mockState.dimensions }));
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    textarea = null;
    options: Record<string, unknown> = {};
    scrollListeners: Array<(viewportY: number) => void> = [];
    buffer = { active: { baseY: 40, viewportY: 40 } };
    reset = vi.fn();
    write = vi.fn((_data: unknown, cb?: () => void) => cb?.());
    scrollToBottom = vi.fn(() => {
      this.buffer.active.viewportY = this.buffer.active.baseY;
    });
    scrollToLine = vi.fn((line: number) => {
      this.buffer.active.viewportY = line;
    });
    clearTextureAtlas = vi.fn();
    refresh = vi.fn();
    dispose = vi.fn();
    loadAddon = vi.fn();
    attachCustomKeyEventHandler = vi.fn();
    attachCustomWheelEventHandler = vi.fn();
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => "");
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
    onScroll = vi.fn((cb: (viewportY: number) => void) => {
      this.scrollListeners.push(cb);
      return {
        dispose: () => {
          this.scrollListeners = this.scrollListeners.filter((l) => l !== cb);
        },
      };
    });
    open = vi.fn();
    focus = vi.fn();
    get baseY() {
      return this.buffer.active.baseY;
    }
    set baseY(v: number) {
      this.buffer.active.baseY = v;
    }
    get viewportY() {
      return this.buffer.active.viewportY;
    }
    set viewportY(v: number) {
      this.buffer.active.viewportY = v;
    }
    emitScroll(viewportY: number) {
      this.buffer.active.viewportY = viewportY;
      for (const l of [...this.scrollListeners]) l(viewportY);
    }
    constructor() {
      mockState.terminals.push(this as unknown as MockTerminalInstance);
    }
  },
}));

vi.mock("../agent-session-commands", () => ({
  listAgentModels: commandMocks.listAgentModels,
  readAgentSessionTerminal: commandMocks.readAgentSessionTerminal,
  resizeAgentSessionTerminal: commandMocks.resizeAgentSessionTerminal,
  restoreAgentSessionTerminal: commandMocks.restoreAgentSessionTerminal,
  resumeAgentSession: commandMocks.resumeAgentSession,
  subscribeAgentSessionTerminalOutput:
    commandMocks.subscribeAgentSessionTerminalOutput,
  unsubscribeAgentSessionTerminalOutput:
    commandMocks.unsubscribeAgentSessionTerminalOutput,
  writeAgentSessionTerminal: commandMocks.writeAgentSessionTerminal,
}));

vi.mock("../agent-terminal-events", () => ({
  subscribeAgentSessionTerminalOutput: (
    handler: (event: {
      projectId: number;
      sessionId: number;
      sequence: number;
      data: string;
    }) => void,
  ) => {
    mockState.outputHandler = handler;
    return Promise.resolve(() => {});
  },
}));

async function flushAsync() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const origResizeObserver = globalThis.ResizeObserver;
const origRect = HTMLElement.prototype.getBoundingClientRect;
const origOffsetWidth = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "offsetWidth",
);
const origOffsetHeight = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "offsetHeight",
);

beforeEach(() => {
  clearTerminalViewStatesForTests();
  resetConfirmReturnScrollIntentsForTests();
  mockState.terminals.length = 0;
  mockState.windowFocused = true;
  mockState.outputHandler = null;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => mockState.hostWidth,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => mockState.hostHeight,
  });
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({
      width: mockState.hostWidth,
      height: mockState.hostHeight,
      top: 0,
      left: 0,
      right: mockState.hostWidth,
      bottom: mockState.hostHeight,
      x: 0,
      y: 0,
      toJSON: () => {},
    }) as DOMRect;
  clearAgentModelsCacheForTest();
  commandMocks.readAgentSessionTerminal.mockReset().mockResolvedValue({
    snapshot: "line\n".repeat(60),
    isActive: true,
    sequence: 10,
  });
  commandMocks.resizeAgentSessionTerminal
    .mockReset()
    .mockResolvedValue(undefined);
  commandMocks.restoreAgentSessionTerminal.mockReset().mockResolvedValue({
    snapshot: "line\n".repeat(60),
    isActive: true,
    sequence: 10,
  });
  commandMocks.subscribeAgentSessionTerminalOutput
    .mockReset()
    .mockResolvedValue({ sequence: 10 });
  commandMocks.unsubscribeAgentSessionTerminalOutput
    .mockReset()
    .mockResolvedValue(undefined);
  commandMocks.listAgentModels.mockReset().mockResolvedValue({
    models: [],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: false,
      supportsModelSwitching: false,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: true,
    },
  });
});

afterEach(() => {
  clearTerminalViewStatesForTests();
  resetConfirmReturnScrollIntentsForTests();
  vi.unstubAllGlobals();
  if (origOffsetWidth) {
    Object.defineProperty(
      HTMLElement.prototype,
      "offsetWidth",
      origOffsetWidth,
    );
  } else {
    delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
  }
  if (origOffsetHeight) {
    Object.defineProperty(
      HTMLElement.prototype,
      "offsetHeight",
      origOffsetHeight,
    );
  } else {
    delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  }
  globalThis.ResizeObserver = origResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = origRect;
  vi.restoreAllMocks();
});

describe("Issue #597 TUI session return scroll regressions", () => {
  it.each(["claude", "claude_code", "opencode"] as const)(
    "R3-confirm: 无 Hook TUI（%s）显式待确认态（issueStatus=review 或 attention=requested），失焦期收到 PTY 输出 seq 10->11，聚焦应保持 12",
    async (agentType) => {
      const { rerender } = render(
        <AgentTuiSessionView
          projectId={1}
          sessionId={42}
          agentType={agentType}
          sessionStatus="running"
          issueStatus="review"
          isTurnRunning={false}
          isActive
        />,
      );
      await flushAsync();
      const term = mockState.terminals[0]!;
      term.baseY = 40;
      term.emitScroll(12);

      act(() => {
        mockState.windowFocused = false;
      });
      await flushAsync();
      act(() => {
        mockState.outputHandler?.({
          projectId: 1,
          sessionId: 42,
          sequence: 11,
          data: btoa("tick"),
        });
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();

      expect(term.viewportY).toBe(12);

      rerender(
        <AgentTuiSessionView
          projectId={1}
          sessionId={42}
          agentType={agentType}
          sessionStatus="running"
          issueStatus="running"
          attention="requested"
          isTurnRunning={false}
          isActive
        />,
      );
      await flushAsync();
      term.emitScroll(12);
      act(() => {
        mockState.windowFocused = false;
      });
      await flushAsync();
      act(() => {
        mockState.outputHandler?.({
          projectId: 1,
          sessionId: 42,
          sequence: 12,
          data: btoa("tick2"),
        });
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();

      expect(term.viewportY).toBe(12);
    },
  );

  it.each(["claude", "claude_code", "opencode"] as const)(
    "R3-running: 无 Hook TUI（%s）离底 12 有新输出 seq 10->11 仍保持 12，贴底 40 有新输出跟随至 60",
    async (agentType) => {
      render(
        <AgentTuiSessionView
          projectId={1}
          sessionId={42}
          agentType={agentType}
          sessionStatus="running"
          issueStatus="running"
          attention="none"
          isTurnRunning={false}
          isActive
        />,
      );
      await flushAsync();
      const term = mockState.terminals[0]!;
      term.baseY = 40;
      term.emitScroll(12);

      // 无新输出：保持离开前位置 12
      act(() => {
        mockState.windowFocused = false;
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();
      expect(term.viewportY).toBe(12);

      // 有新输出：seq 10 -> 11，离底仍保持 12
      act(() => {
        mockState.windowFocused = false;
      });
      await flushAsync();
      act(() => {
        mockState.outputHandler?.({
          projectId: 1,
          sessionId: 42,
          sequence: 11,
          data: btoa("output"),
        });
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();
      expect(term.viewportY).toBe(12);

      // 贴底 40 后失焦期间产生新输出且 baseY 增长至 60 -> 聚焦跟随至新底部 60
      term.emitScroll(40);
      act(() => {
        mockState.windowFocused = false;
      });
      await flushAsync();
      act(() => {
        term.baseY = 60;
        mockState.outputHandler?.({
          projectId: 1,
          sessionId: 42,
          sequence: 12,
          data: btoa("output2"),
        });
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();
      expect(term.viewportY).toBe(60);
    },
  );

  it("R4-tui: codex 离开时运行中、失焦期转为非运行态，聚焦保持离开位置 12", async () => {
    const { rerender } = render(
      <AgentTuiSessionView
        projectId={1}
        sessionId={43}
        agentType="codex"
        sessionStatus="running"
        isTurnRunning
        isActive
      />,
    );
    await flushAsync();
    const term = mockState.terminals[0]!;
    term.baseY = 40;
    term.emitScroll(12);

    act(() => {
      mockState.windowFocused = false;
    });
    await flushAsync();
    rerender(
      <AgentTuiSessionView
        projectId={1}
        sessionId={43}
        agentType="codex"
        sessionStatus="running"
        isTurnRunning={false}
        isActive
      />,
    );
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();

    expect(term.viewportY).toBe(12);
  });

  it("Control-tui: codex 运行中或挂起 confirm token 时离底 12 失焦重聚焦与切离切回均保持 12；贴底 40 跟随至 60", async () => {
    const { rerender } = render(
      <AgentTuiSessionView
        projectId={1}
        sessionId={44}
        agentType="codex"
        sessionStatus="running"
        isTurnRunning
        isActive
      />,
    );
    await flushAsync();
    const term = mockState.terminals[0]!;
    // 首次挂载无缓存定位到底部
    expect(term.viewportY).toBe(40);
    term.baseY = 40;
    term.emitScroll(12);

    act(() => {
      mockState.windowFocused = false;
      requestConfirmReturnScroll(sessionConfirmReturnScrollKey(44));
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);

    rerender(
      <AgentTuiSessionView
        projectId={1}
        sessionId={44}
        agentType="codex"
        sessionStatus="running"
        isTurnRunning
        isActive={false}
      />,
    );
    await flushAsync();
    rerender(
      <AgentTuiSessionView
        projectId={1}
        sessionId={44}
        agentType="codex"
        sessionStatus="running"
        isTurnRunning
        isActive
      />,
    );
    await flushAsync();
    expect(term.viewportY).toBe(12);

    term.emitScroll(40);
    act(() => {
      mockState.windowFocused = false;
    });
    await flushAsync();
    act(() => {
      term.baseY = 60;
      mockState.outputHandler?.({
        projectId: 1,
        sessionId: 44,
        sequence: 11,
        data: btoa("follow"),
      });
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(60);
  });

  it("R2b: antigravity 在 requested、none、省略 attention 及挂起 confirm token 下离底均保持 12", async () => {
    const { rerender } = render(
      <AgentTuiSessionView
        projectId={1}
        sessionId={45}
        agentType="antigravity"
        sessionStatus="running"
        attention="requested"
        isTurnRunning
        isActive
      />,
    );
    await flushAsync();
    const term = mockState.terminals[0]!;
    term.baseY = 40;
    term.emitScroll(12);

    act(() => {
      mockState.windowFocused = false;
      requestConfirmReturnScroll(sessionConfirmReturnScrollKey(45));
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);

    rerender(
      <AgentTuiSessionView
        projectId={1}
        sessionId={45}
        agentType="antigravity"
        sessionStatus="running"
        attention="none"
        isTurnRunning
        isActive
      />,
    );
    await flushAsync();
    term.emitScroll(12);
    act(() => {
      mockState.windowFocused = false;
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);

    rerender(
      <AgentTuiSessionView
        projectId={1}
        sessionId={45}
        agentType="antigravity"
        sessionStatus="running"
        isTurnRunning
        isActive
      />,
    );
    await flushAsync();
    term.emitScroll(12);
    act(() => {
      mockState.windowFocused = false;
      requestConfirmReturnScroll(sessionConfirmReturnScrollKey(45));
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);
  });

  it.each([
    "codex",
    "grok",
    "antigravity",
    "claude",
    "claude_code",
    "opencode",
  ] as const)(
    "AC6: %s 统一离底必保（无视运行态/待确认/只读/confirm token）且贴底跟随至 60",
    async (agentType) => {
      const sessionId = 100;
      const { rerender } = render(
        <AgentTuiSessionView
          projectId={1}
          sessionId={sessionId}
          agentType={agentType}
          sessionStatus="running"
          issueStatus="running"
          attention="none"
          isTurnRunning
          isActive
        />,
      );
      await flushAsync();
      const term = mockState.terminals[0]!;
      expect(term.viewportY).toBe(40);

      term.baseY = 40;
      term.emitScroll(12);
      act(() => {
        mockState.windowFocused = false;
        requestConfirmReturnScroll(sessionConfirmReturnScrollKey(sessionId));
        mockState.outputHandler?.({
          projectId: 1,
          sessionId,
          sequence: 11,
          data: btoa("delta"),
        });
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();
      expect(term.viewportY).toBe(12);

      rerender(
        <AgentTuiSessionView
          projectId={1}
          sessionId={sessionId}
          agentType={agentType}
          sessionStatus="running"
          issueStatus="review"
          attention="requested"
          readOnly
          isTurnRunning={false}
          isActive={false}
        />,
      );
      await flushAsync();
      rerender(
        <AgentTuiSessionView
          projectId={1}
          sessionId={sessionId}
          agentType={agentType}
          sessionStatus="running"
          issueStatus="review"
          attention="requested"
          readOnly
          isTurnRunning={false}
          isActive
        />,
      );
      await flushAsync();
      const activeTerm = mockState.terminals[mockState.terminals.length - 1]!;
      expect(activeTerm.viewportY).toBe(12);

      activeTerm.emitScroll(40);
      act(() => {
        mockState.windowFocused = false;
      });
      await flushAsync();
      act(() => {
        activeTerm.baseY = 60;
        mockState.outputHandler?.({
          projectId: 1,
          sessionId,
          sequence: 12,
          data: btoa("more"),
        });
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();
      expect(activeTerm.viewportY).toBe(60);
    },
  );

  it.each([
    { label: "readOnly=true", readOnly: true, issueStatus: "running" as const },
    {
      label: "issueStatus=completed",
      readOnly: false,
      issueStatus: "completed" as const,
    },
    {
      label: "issueStatus=cancelled",
      readOnly: false,
      issueStatus: "cancelled" as const,
    },
  ])(
    "只读或终态 $label 下即使 isTurnRunning=true 失焦聚焦仍保持 12",
    async ({ readOnly, issueStatus }) => {
      render(
        <AgentTuiSessionView
          projectId={1}
          sessionId={46}
          agentType="codex"
          sessionStatus="running"
          issueStatus={issueStatus}
          readOnly={readOnly}
          isTurnRunning
          isActive
        />,
      );
      await flushAsync();
      const term = mockState.terminals[0]!;
      term.baseY = 40;
      term.emitScroll(12);

      act(() => {
        mockState.windowFocused = false;
      });
      await flushAsync();
      act(() => {
        mockState.windowFocused = true;
      });
      await flushAsync();

      expect(term.viewportY).toBe(12);
    },
  );

  it("useSingleWindowSessionActions 与 SessionWorkspacePane 透传 attention 变化到 AgentTuiSessionView", async () => {
    const baseSession: AgentSessionListItem = {
      sessionId: 47,
      number: 1,
      projectId: 1,
      projectName: "Demo",
      issueId: 9,
      issueNumber: 9,
      issueTitle: "Antigravity Q",
      issueStatus: "running",
      issueSource: "local",
      issueExternalProvider: null,
      agentProfileId: 1,
      agentProfileName: "Antigravity",
      workflowSkillName: null,
      canCompleteClean: false,
      canCompleteAgentCommit: false,
      title: null,
      agentType: "antigravity",
      displayMode: "tui",
      status: "running",
      attention: "none",
      isTurnRunning: true,
      workspaceMode: "worktree",
      workingDir: "/tmp/repo",
      workspacePath: "/tmp/wt",
      originBranch: "main",
      targetBranch: "main",
      workspaceBranch: "feat/q",
      worktreeOwner: "redwhisk",
      logPath: "/tmp/runtime/session-47.log",
      runtimeLogPath: null,
      latestOutput: null,
      lastActiveAt: 1,
      startedAt: 1,
      closedAt: null,
      processingMs: 0,
      lastOutputAt: null,
      startupModel: null,
      tokenInput: null,
      tokenOutput: null,
      tokenCache: null,
      providerSessionId: null,
      originalSessionUnavailableReason: null,
      sessionKind: "single_execution",
      parentSessionId: null,
      workflowRunNodeId: null,
    };

    const getWorkspaceTabState = () => ({
      activeWorkspaceTab: "session" as const,
      changeTab: null,
      fileTab: null,
      openSubagentIds: [],
      sidePanelTab: "info" as const,
    });

    const makeArgs = (session: AgentSessionListItem) => ({
      sessionsById: new Map([[session.sessionId, session]]),
      selectedSession: session,
      setAllSessions: vi.fn(),
      refreshSessions: vi.fn(async () => [session]),
      setIsTransitionMenuOpen: vi.fn(),
      showCommandErrorAlert: vi.fn(),
      messages: {
        agentsFeature: {
          browserTool: "Browser",
          browserToolWithIndex: (index: number) => `Browser ${index}`,
        },
        toast: {
          deleteSuccess: "deleted",
        },
      } as never,
      workspaceCacheVersion: 0,
      getWorkspaceTabState,
      terminalPanelStateBySessionId: {},
      browserTabsBySessionId: {},
      clearToolTabsForSession: vi.fn(),
      clearSubagentsForSession: vi.fn(),
    });

    const { result, rerender: rerenderHook } = renderHook(
      ({ session }) => useSingleWindowSessionActions(makeArgs(session)),
      { initialProps: { session: baseSession } },
    );
    expect(result.current.sessionWorkspaces[0]?.attention).toBe("none");

    const paneView = render(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={result.current.sessionWorkspaces[0]!}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(mockState.terminals.length).toBeGreaterThan(0);
    });
    await flushAsync();
    const term = mockState.terminals[0]!;
    term.baseY = 40;
    term.emitScroll(12);

    // 切为 attention="requested"：isSameSessionWorkspaceEntry 不得误复用旧 entry
    const waitingSession: AgentSessionListItem = {
      ...baseSession,
      attention: "requested",
    };
    rerenderHook({ session: waitingSession });
    expect(result.current.sessionWorkspaces[0]?.attention).toBe("requested");

    paneView.rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={result.current.sessionWorkspaces[0]!}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    await flushAsync();

    act(() => {
      mockState.windowFocused = false;
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);
  });

  it("归档模式透传 isActive 给 AgentTuiArchiveMarkdownView 并在失活重激活后恢复滚动位置 220", async () => {
    clearArchiveReviewScrollState(48);
    commandMocks.readAgentSessionTerminal.mockResolvedValue({
      snapshot: "归档内容\n".repeat(40),
      isActive: false,
      sequence: 1,
    });
    const { container, rerender } = render(
      <AgentTuiSessionView
        projectId={1}
        sessionId={48}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="completed"
        logPath="/tmp/session-logs/archive/project-1/archive-project-1-issue-1-session-48.log"
        isActive
      />,
    );
    await waitFor(() => {
      expect(
        container.querySelector(".agent-tui-archive-markdown__body"),
      ).toBeInTheDocument();
    });
    const scroller = container.querySelector(
      ".agent-tui-archive-markdown__scroll",
    ) as HTMLElement;
    let currentTop = 0;
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      get: () => 100,
    });
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get: () => 500,
    });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => currentTop,
      set: (value: number) => {
        currentTop = Math.min(Math.max(value, 0), 400);
      },
    });
    scroller.scrollTop = 220;

    // 不触发 onScroll，仅依赖 isActive: true -> false 时 rememberScrollOffset
    rerender(
      <AgentTuiSessionView
        projectId={1}
        sessionId={48}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="completed"
        logPath="/tmp/session-logs/archive/project-1/archive-project-1-issue-1-session-48.log"
        isActive={false}
      />,
    );
    scroller.scrollTop = 0;

    rerender(
      <AgentTuiSessionView
        projectId={1}
        sessionId={48}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="completed"
        logPath="/tmp/session-logs/archive/project-1/archive-project-1-issue-1-session-48.log"
        isActive
      />,
    );
    expect(scroller.scrollTop).toBe(220);
    clearArchiveReviewScrollState(48);
  });

  it("WorkflowMemberTabHost 真实渲染 TUI 会话在 attention='requested' 与 'none' 下离底均保持 12，贴底跟随至 60", async () => {
    const waitingTui = makeAgentSession({
      sessionId: 49,
      projectId: 1,
      issueId: 9,
      agentType: "antigravity",
      displayMode: "tui",
      status: "running",
      attention: "requested",
      issueStatus: "running",
      isTurnRunning: true,
      logPath: "/tmp/runtime/session-49.log",
    });
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost isActive session={waitingTui} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(mockState.terminals.length).toBeGreaterThan(0);
    });
    await flushAsync();
    const term = mockState.terminals[0]!;
    term.baseY = 40;
    term.emitScroll(12);

    act(() => {
      mockState.windowFocused = false;
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          isActive
          session={{ ...waitingTui, attention: "none" }}
        />
      </I18nProvider>,
    );
    await flushAsync();
    term.emitScroll(12);
    act(() => {
      mockState.windowFocused = false;
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);

    term.emitScroll(40);
    act(() => {
      mockState.windowFocused = false;
    });
    await flushAsync();
    act(() => {
      term.baseY = 60;
      mockState.outputHandler?.({
        projectId: 1,
        sessionId: 49,
        sequence: 11,
        data: btoa("member"),
      });
    });
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(60);
  });
});
