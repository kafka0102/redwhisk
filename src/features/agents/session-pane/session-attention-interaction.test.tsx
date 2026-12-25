import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { readAgentSessionTerminal } from "../agent-session-commands";
import { AgentMessageStreamView } from "../message-stream/agent-message-stream";
import { createInitialState } from "../message-stream/message-stream-reducer";
import { useMessageStreamReturnScroll } from "../message-stream/message-stream-return-scroll";
import {
  createMessageStreamReturnStateWriter,
  writeMessageStreamReturnState,
} from "../message-stream/message-stream-return-state";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import {
  clearConfirmReturnScrollIntent,
  requestConfirmReturnScroll,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
} from "../single-window/confirm-return-scroll-intent";
import { SingleWindowSessionsPane } from "../single-window/single-window-sessions-pane";
import {
  createTeamCollabReturnStateWriter,
  resetTeamCollabReturnStateCacheForTests,
  writeTeamCollabReturnState,
} from "../workflow-run/team-collab/team-collab-return-state";
import { useTeamCollabReturnScroll } from "../workflow-run/team-collab/use-team-collab-return-scroll";
import { AgentTuiArchiveMarkdownView } from "./agent-tui-archive-markdown-view";
import { AgentsSessionPane } from "./agents-session-pane";
import {
  createArchiveReviewScrollWriter,
  resetArchiveReviewScrollStateForTests,
  writeArchiveReviewScrollOffset,
} from "./archive-review-scroll-state";
import {
  isProgrammaticScrollSuppressed,
  markProgrammaticScroll,
} from "./programmatic-scroll-guard";
import {
  type SessionAttentionInteractionSource,
  useSessionAttentionInteractionHandlers,
} from "./session-attention-interaction";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "./session-workspace-pane";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
  useWindowFocusState: () => ({ isFocused: true, isNativeSupported: true }),
}));
vi.mock("../agent-session-commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agent-session-commands")>()),
  readAgentSessionTerminal: vi
    .fn()
    .mockResolvedValue({ snapshot: "归档内容", cursorX: 0, cursorY: 0 }),
  switchAgentSessionDisplayMode: vi.fn(),
}));
vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: () => ({
    state: { ...createInitialState(), isInitialized: true },
    dispatch: vi.fn(),
  }),
}));
vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: vi.fn().mockResolvedValue({ receipts: [] }),
}));
vi.mock("../../issues/issue-commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../issues/issue-commands")>()),
  listIssues: vi.fn().mockResolvedValue({ issues: [] }),
}));
vi.mock("../session-workspace/session-workspace-commands", () => ({
  getProjectWorktreeChanges: vi
    .fn()
    .mockResolvedValue({ signature: "empty", files: [] }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "empty",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi
    .fn()
    .mockResolvedValue({ signature: "empty", entries: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));
vi.mock("../session-workspace/session-workspace-tabs", () => ({
  SessionWorkspaceTabs: ({
    sessionId,
    sessionContent,
    teamCollabContent,
  }: {
    sessionId: number;
    sessionContent: ReactNode;
    teamCollabContent?: ReactNode;
  }) => (
    <div data-testid={`workspace-tabs-${sessionId}`}>
      {sessionContent}
      {teamCollabContent}
    </div>
  ),
}));
vi.mock("./agent-session-view", () => ({
  AgentSessionView: ({ sessionId }: { sessionId: number }) => (
    <div data-testid={`json-session-view-${sessionId}`} />
  ),
}));
vi.mock("./agent-tui-session-view", () => ({
  AgentTuiSessionView: ({ sessionId }: { sessionId: number }) => (
    <div data-testid={`tui-session-view-${sessionId}`} />
  ),
}));

const readTerminalMock = vi.mocked(readAgentSessionTerminal);

function setMetrics(
  el: HTMLElement,
  scrollHeight: number,
  clientHeight: number,
  scrollTop: number,
) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    value: clientHeight,
  });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    writable: true,
    value: scrollTop,
  });
}

function assertProgrammaticScrollSuppressed(
  scroller: HTMLElement,
  expectedTop: number,
  onInteraction: ReturnType<typeof vi.fn>,
) {
  expect(scroller.scrollTop).toBe(expectedTop);
  expect(isProgrammaticScrollSuppressed(scroller)).toBe(true);
  scroller.dispatchEvent(new Event("scroll"));
  expect(onInteraction).not.toHaveBeenCalled();
}

function makeWorkspace(
  overrides: Partial<SessionWorkspaceEntry> = {},
): SessionWorkspaceEntry {
  return {
    sessionId: 10,
    projectId: 7,
    issueId: 40,
    agentType: "codex",
    sessionStatus: "running",
    issueStatus: "running",
    isTurnRunning: false,
    displayMode: "json",
    logPath: "/tmp/session.log",
    runtimeLogPath: null,
    activeWorkspaceTab: "session",
    changeTab: null,
    fileTab: null,
    toolTabs: [],
    workspacePath: "/workspace",
    ...overrides,
  };
}

function Harness({
  sessionId,
  isCurrent,
  onSessionPaneInteraction,
  onFallbackMouseDown,
}: {
  sessionId: number;
  isCurrent: boolean;
  onSessionPaneInteraction?: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
  onFallbackMouseDown?: (sessionId: number) => void;
}) {
  const handlers = useSessionAttentionInteractionHandlers({
    sessionId,
    isCurrent,
    onSessionPaneInteraction,
    onFallbackMouseDown,
  });
  return (
    <div data-testid="interaction-host" {...handlers}>
      <div data-testid="scroller" />
      <div className="xterm-viewport" data-testid="xterm-viewport">
        <div data-testid="xterm-inner" />
      </div>
      <svg data-testid="svg-node" />
    </div>
  );
}

function MessageReturnHarness(props: {
  sessionId: number;
  isActive: boolean;
  isTurnRunning: boolean;
  onInteraction: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isPinnedRef = useRef(true);
  useMessageStreamReturnScroll({
    scrollRef,
    isPinnedRef,
    sessionId: props.sessionId,
    isActive: props.isActive,
    isTurnRunning: props.isTurnRunning,
    isInitialized: true,
    windowFocused: true,
    contentVersion: "v1",
  });
  const handlers = useSessionAttentionInteractionHandlers({
    sessionId: props.sessionId,
    isCurrent: true,
    onSessionPaneInteraction: props.onInteraction,
  });
  return (
    <div {...handlers}>
      <div
        ref={(node) => {
          scrollRef.current = node;
          if (node) setMetrics(node, 600, 200, node.scrollTop || 0);
        }}
        data-testid="msg-return-scroller"
      />
    </div>
  );
}

function TeamReturnHarness(props: {
  runId: number;
  isActive: boolean;
  isRunning: boolean;
  contentVersion: string;
  onInteraction: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useTeamCollabReturnScroll({
    scrollRef,
    runId: props.runId,
    isActive: props.isActive,
    isRunning: props.isRunning,
    isInitialized: true,
    contentVersion: props.contentVersion,
  });
  const handlers = useSessionAttentionInteractionHandlers({
    sessionId: -props.runId,
    isCurrent: true,
    onSessionPaneInteraction: props.onInteraction,
  });
  return (
    <div {...handlers}>
      <div
        ref={(node) => {
          scrollRef.current = node;
          if (node) setMetrics(node, 600, 200, node.scrollTop || 0);
        }}
        data-testid="team-return-scroller"
      />
    </div>
  );
}

function makeStreamState(): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    turnStatus: "running",
    entries: [
      {
        id: "a1",
        kind: "assistant_message",
        item: { type: "assistant_message", messageId: "a1", text: "hello" },
      },
    ],
  };
}

describe("programmatic-scroll-guard", () => {
  afterEach(() => vi.useRealTimers());

  it("未标记返回 false，默认 120ms 窗口期内返回 true，到期后返回 false 且元素互不串台", () => {
    vi.useFakeTimers();
    const first = document.createElement("div");
    const second = document.createElement("div");
    expect(isProgrammaticScrollSuppressed(first)).toBe(false);
    markProgrammaticScroll(first);
    expect(isProgrammaticScrollSuppressed(first)).toBe(true);
    expect(isProgrammaticScrollSuppressed(second)).toBe(false);
    act(() => vi.advanceTimersByTime(119));
    expect(isProgrammaticScrollSuppressed(first)).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(isProgrammaticScrollSuppressed(first)).toBe(false);
  });

  it("支持自定义 durationMs 抑制窗口", () => {
    vi.useFakeTimers();
    const node = document.createElement("div");
    markProgrammaticScroll(node, 40);
    act(() => vi.advanceTimersByTime(39));
    expect(isProgrammaticScrollSuppressed(node)).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(isProgrammaticScrollSuppressed(node)).toBe(false);
  });
});

describe("useSessionAttentionInteractionHandlers", () => {
  afterEach(() => vi.useRealTimers());

  it("isCurrent=false 时忽略全部四类事件", () => {
    const onInteraction = vi.fn();
    const onFallback = vi.fn();
    render(
      <Harness
        isCurrent={false}
        onFallbackMouseDown={onFallback}
        onSessionPaneInteraction={onInteraction}
        sessionId={42}
      />,
    );
    const host = screen.getByTestId("interaction-host");
    const scroller = screen.getByTestId("scroller");
    setMetrics(scroller, 600, 200, 0);
    fireEvent.wheel(host);
    fireEvent.mouseDown(host);
    fireEvent.keyDown(host, { key: "a" });
    scroller.dispatchEvent(new Event("scroll"));
    setMetrics(scroller, 600, 200, 40);
    scroller.dispatchEvent(new Event("scroll"));
    expect(onInteraction).not.toHaveBeenCalled();
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("wheel 无滚动条也触发，mousedown 优先走 onSessionPaneInteraction，省略时走回退", () => {
    const onInteraction = vi.fn();
    const onFallback = vi.fn();
    const { rerender } = render(
      <Harness
        isCurrent={true}
        onFallbackMouseDown={onFallback}
        onSessionPaneInteraction={onInteraction}
        sessionId={17}
      />,
    );
    const host = screen.getByTestId("interaction-host");
    fireEvent.wheel(host);
    fireEvent.mouseDown(host);
    expect(onInteraction).toHaveBeenNthCalledWith(1, 17, "wheel");
    expect(onInteraction).toHaveBeenNthCalledWith(2, 17, "pointer");
    expect(onFallback).not.toHaveBeenCalled();
    rerender(
      <Harness
        isCurrent={true}
        onFallbackMouseDown={onFallback}
        sessionId={17}
      />,
    );
    fireEvent.wheel(host);
    fireEvent.mouseDown(host);
    fireEvent.keyDown(host, { key: "Enter" });
    const scroller = screen.getByTestId("scroller");
    setMetrics(scroller, 600, 200, 0);
    scroller.dispatchEvent(new Event("scroll"));
    setMetrics(scroller, 600, 200, 40);
    scroller.dispatchEvent(new Event("scroll"));
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith(17);
  });

  it("keydown 忽略纯修饰键，其他按键触发 keyboard", () => {
    const onInteraction = vi.fn();
    render(
      <Harness
        isCurrent={true}
        onSessionPaneInteraction={onInteraction}
        sessionId={23}
      />,
    );
    const host = screen.getByTestId("interaction-host");
    for (const key of [
      "Meta",
      "Control",
      "Alt",
      "Shift",
      "CapsLock",
      "Process",
      "Unidentified",
    ]) {
      fireEvent.keyDown(host, { key });
    }
    expect(onInteraction).not.toHaveBeenCalled();
    fireEvent.keyDown(host, { key: "ArrowDown" });
    expect(onInteraction).toHaveBeenCalledTimes(1);
    expect(onInteraction).toHaveBeenCalledWith(23, "keyboard");
  });

  it("scroll 过滤非 HTMLElement、clientHeight=0、xterm-viewport、程序化抑制与布局尺寸变化", () => {
    vi.useFakeTimers();
    const onInteraction = vi.fn();
    render(
      <Harness
        isCurrent={true}
        onSessionPaneInteraction={onInteraction}
        sessionId={-9}
      />,
    );
    const scroller = screen.getByTestId("scroller");
    const svg = screen.getByTestId("svg-node");
    setMetrics(svg, 400, 200, 0);
    svg.dispatchEvent(new Event("scroll"));
    setMetrics(svg, 400, 200, 40);
    svg.dispatchEvent(new Event("scroll"));
    setMetrics(scroller, 400, 0, 0);
    scroller.dispatchEvent(new Event("scroll"));
    setMetrics(scroller, 400, 0, 40);
    scroller.dispatchEvent(new Event("scroll"));
    for (const node of [
      screen.getByTestId("xterm-viewport"),
      screen.getByTestId("xterm-inner"),
    ]) {
      setMetrics(node, 500, 200, 0);
      node.dispatchEvent(new Event("scroll"));
      setMetrics(node, 500, 200, 80);
      node.dispatchEvent(new Event("scroll"));
    }
    setMetrics(scroller, 600, 200, 0);
    scroller.dispatchEvent(new Event("scroll"));
    markProgrammaticScroll(scroller);
    setMetrics(scroller, 600, 200, 400);
    scroller.dispatchEvent(new Event("scroll"));
    act(() => vi.advanceTimersByTime(150));
    scroller.dispatchEvent(new Event("scroll"));
    setMetrics(scroller, 500, 200, 300);
    scroller.dispatchEvent(new Event("scroll"));
    setMetrics(scroller, 500, 240, 260);
    scroller.dispatchEvent(new Event("scroll"));
    expect(onInteraction).not.toHaveBeenCalled();
    setMetrics(scroller, 500, 240, 180);
    scroller.dispatchEvent(new Event("scroll"));
    expect(onInteraction).toHaveBeenCalledTimes(1);
    expect(onInteraction).toHaveBeenCalledWith(-9, "scroll");
  });
});

describe("四处程序化 scrollTop 写入抑制", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetTeamCollabReturnStateCacheForTests();
    resetArchiveReviewScrollStateForTests();
    readTerminalMock.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    clearConfirmReturnScrollIntent(sessionConfirmReturnScrollKey(101));
    clearConfirmReturnScrollIntent(teamCollabConfirmReturnScrollKey(201));
  });

  it("AgentMessageStreamView rAF 自动滚底前调用 markProgrammaticScroll", () => {
    const onInteraction = vi.fn();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const Wrapper = ({ messageCount }: { messageCount: number }) => {
      const handlers = useSessionAttentionInteractionHandlers({
        sessionId: 88,
        isCurrent: true,
        onSessionPaneInteraction: onInteraction,
      });
      const base = makeStreamState();
      const entries = Array.from({ length: messageCount }, (_, idx) => ({
        ...base.entries[0]!,
        id: `a${idx + 1}`,
      }));
      return (
        <I18nProvider fixedLocale="zh">
          <div {...handlers}>
            <AgentMessageStreamView
              autoScrollOnActivate={true}
              isActive={true}
              isTurnRunning={true}
              sessionFileLinks={undefined}
              sessionId={88}
              state={{ ...base, entries }}
            />
          </div>
        </I18nProvider>
      );
    };
    const { container, rerender } = render(<Wrapper messageCount={1} />);
    const scroller = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    // 先让 useMessageStreamReturnScroll 消费掉初始 pendingReturnScroll，确保后续走 rAF 分支
    setMetrics(scroller, 600, 200, 395);
    rerender(<Wrapper messageCount={2} />);
    act(() => {
      const pending = rafCallbacks.splice(0);
      for (const cb of pending) cb(16);
    });
    act(() => vi.advanceTimersByTime(150));
    setMetrics(scroller, 600, 200, 395);
    markProgrammaticScroll(scroller);
    scroller.dispatchEvent(new Event("scroll"));
    act(() => vi.advanceTimersByTime(150));
    rafCallbacks.length = 0;
    rerender(<Wrapper messageCount={3} />);
    act(() => {
      const pending = rafCallbacks.splice(0);
      for (const cb of pending) cb(16);
    });
    assertProgrammaticScrollSuppressed(scroller, 600, onInteraction);
  });

  it("useMessageStreamReturnScroll 三个写入点均调用 markProgrammaticScroll", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const flushRaf = () => {
      act(() => {
        const pending = rafCallbacks.splice(0);
        for (const cb of pending) cb(16);
      });
    };
    const onInteraction = vi.fn();
    const { rerender } = render(
      <MessageReturnHarness
        isActive={false}
        isTurnRunning={false}
        onInteraction={onInteraction}
        sessionId={101}
      />,
    );
    const scroller = screen.getByTestId("msg-return-scroller");
    scroller.dispatchEvent(new Event("scroll"));

    writeMessageStreamReturnState(createMessageStreamReturnStateWriter(101), {
      scrollOffset: 240,
      wasTurnRunning: false,
    });
    rerender(
      <MessageReturnHarness
        isActive={true}
        isTurnRunning={false}
        onInteraction={onInteraction}
        sessionId={101}
      />,
    );
    flushRaf();
    assertProgrammaticScrollSuppressed(scroller, 240, onInteraction);

    act(() => vi.advanceTimersByTime(150));
    rerender(
      <MessageReturnHarness
        isActive={false}
        isTurnRunning={true}
        onInteraction={onInteraction}
        sessionId={101}
      />,
    );
    rerender(
      <MessageReturnHarness
        isActive={true}
        isTurnRunning={true}
        onInteraction={onInteraction}
        sessionId={101}
      />,
    );
    flushRaf();
    assertProgrammaticScrollSuppressed(scroller, 400, onInteraction);

    act(() => vi.advanceTimersByTime(150));
    setMetrics(scroller, 600, 200, 50);
    markProgrammaticScroll(scroller);
    scroller.dispatchEvent(new Event("scroll"));
    act(() => vi.advanceTimersByTime(150));
    act(() => requestConfirmReturnScroll(sessionConfirmReturnScrollKey(101)));
    flushRaf();
    assertProgrammaticScrollSuppressed(scroller, 400, onInteraction);
  });

  it("useTeamCollabReturnScroll 四个写入点均调用 markProgrammaticScroll", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const flushRaf = () => {
      act(() => {
        const pending = rafCallbacks.splice(0);
        for (const cb of pending) cb(16);
      });
    };
    const onInteraction = vi.fn();
    const { rerender } = render(
      <TeamReturnHarness
        contentVersion="v1"
        isActive={false}
        isRunning={false}
        onInteraction={onInteraction}
        runId={201}
      />,
    );
    const scroller = screen.getByTestId("team-return-scroller");
    scroller.dispatchEvent(new Event("scroll"));

    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(201), {
      scrollOffset: 180,
    });
    rerender(
      <TeamReturnHarness
        contentVersion="v1"
        isActive={true}
        isRunning={false}
        onInteraction={onInteraction}
        runId={201}
      />,
    );
    flushRaf();
    assertProgrammaticScrollSuppressed(scroller, 180, onInteraction);

    act(() => vi.advanceTimersByTime(150));
    rerender(
      <TeamReturnHarness
        contentVersion="v1"
        isActive={false}
        isRunning={true}
        onInteraction={onInteraction}
        runId={201}
      />,
    );
    rerender(
      <TeamReturnHarness
        contentVersion="v1"
        isActive={true}
        isRunning={true}
        onInteraction={onInteraction}
        runId={201}
      />,
    );
    flushRaf();
    assertProgrammaticScrollSuppressed(scroller, 400, onInteraction);

    act(() => vi.advanceTimersByTime(150));
    setMetrics(scroller, 600, 200, 390);
    markProgrammaticScroll(scroller);
    scroller.dispatchEvent(new Event("scroll"));
    act(() => vi.advanceTimersByTime(150));
    rerender(
      <TeamReturnHarness
        contentVersion="v2"
        isActive={true}
        isRunning={true}
        onInteraction={onInteraction}
        runId={201}
      />,
    );
    flushRaf();
    assertProgrammaticScrollSuppressed(scroller, 400, onInteraction);

    act(() => vi.advanceTimersByTime(150));
    setMetrics(scroller, 600, 200, 40);
    markProgrammaticScroll(scroller);
    scroller.dispatchEvent(new Event("scroll"));
    act(() => vi.advanceTimersByTime(150));
    act(() =>
      requestConfirmReturnScroll(teamCollabConfirmReturnScrollKey(201)),
    );
    flushRaf();
    assertProgrammaticScrollSuppressed(scroller, 400, onInteraction);
  });

  it("AgentTuiArchiveMarkdownView 恢复偏移与切换会话归零前均调用 markProgrammaticScroll", async () => {
    vi.useRealTimers();
    const onInteraction = vi.fn();
    writeArchiveReviewScrollOffset(createArchiveReviewScrollWriter(301), 160);
    const ArchiveWrapper = ({ sessionId }: { sessionId: number }) => {
      const handlers = useSessionAttentionInteractionHandlers({
        sessionId,
        isCurrent: true,
        onSessionPaneInteraction: onInteraction,
      });
      return (
        <I18nProvider fixedLocale="zh">
          <div {...handlers}>
            <AgentTuiArchiveMarkdownView
              isActive={true}
              projectId={7}
              sessionId={sessionId}
            />
          </div>
        </I18nProvider>
      );
    };
    const { container, rerender } = render(<ArchiveWrapper sessionId={301} />);
    const scroller = container.querySelector(
      ".agent-tui-archive-markdown__scroll",
    ) as HTMLDivElement;
    setMetrics(scroller, 600, 200, 0);
    scroller.dispatchEvent(new Event("scroll"));
    await waitFor(() => expect(scroller.scrollTop).toBe(160));
    assertProgrammaticScrollSuppressed(scroller, 160, onInteraction);

    vi.useFakeTimers();
    act(() => vi.advanceTimersByTime(150));
    rerender(<ArchiveWrapper sessionId={302} />);
    assertProgrammaticScrollSuppressed(scroller, 0, onInteraction);
  });
});

describe("SessionWorkspacePane 三分支与上层透传链路", () => {
  it("synthetic / JSON / TUI 三分支均透传 onSessionPaneInteraction，省略时仅非合成卡回退", () => {
    const onInteraction = vi.fn();
    const onAcknowledge = vi.fn();
    const cases = [
      {
        label: "synthetic",
        workspace: makeWorkspace({ sessionId: -30, displayMode: "json" }),
        expectsFallback: false,
      },
      {
        label: "json",
        workspace: makeWorkspace({ sessionId: 10, displayMode: "json" }),
        expectsFallback: true,
      },
      {
        label: "tui",
        workspace: makeWorkspace({ sessionId: 20, displayMode: "tui" }),
        expectsFallback: true,
      },
    ];
    for (const item of cases) {
      onInteraction.mockClear();
      onAcknowledge.mockClear();
      const { container, rerender, unmount } = render(
        <I18nProvider fixedLocale="zh">
          <SessionWorkspacePane
            isCurrent={true}
            projectId={7}
            workspace={item.workspace}
            onAcknowledgeSessionAttention={onAcknowledge}
            onCloseWorkspaceTab={vi.fn()}
            onCreateBrowserTab={vi.fn()}
            onCreateTerminalTab={vi.fn()}
            onOpenFilePath={vi.fn()}
            onSelectWorkspaceTab={vi.fn()}
            onSessionPaneInteraction={onInteraction}
          />
        </I18nProvider>,
      );
      const host = container.querySelector(
        ".session-workspace-host",
      ) as HTMLElement;
      fireEvent.wheel(host);
      fireEvent.mouseDown(host);
      fireEvent.keyDown(host, { key: "Enter" });
      expect(onInteraction).toHaveBeenNthCalledWith(
        1,
        item.workspace.sessionId,
        "wheel",
      );
      expect(onInteraction).toHaveBeenNthCalledWith(
        2,
        item.workspace.sessionId,
        "pointer",
      );
      expect(onInteraction).toHaveBeenNthCalledWith(
        3,
        item.workspace.sessionId,
        "keyboard",
      );
      expect(onAcknowledge).not.toHaveBeenCalled();

      rerender(
        <I18nProvider fixedLocale="zh">
          <SessionWorkspacePane
            isCurrent={true}
            projectId={7}
            workspace={item.workspace}
            onAcknowledgeSessionAttention={onAcknowledge}
            onCloseWorkspaceTab={vi.fn()}
            onCreateBrowserTab={vi.fn()}
            onCreateTerminalTab={vi.fn()}
            onOpenFilePath={vi.fn()}
            onSelectWorkspaceTab={vi.fn()}
          />
        </I18nProvider>,
      );
      fireEvent.mouseDown(host);
      expect(onAcknowledge, item.label).toHaveBeenCalledTimes(
        item.expectsFallback ? 1 : 0,
      );
      unmount();
    }
  });

  it("AgentsSessionPane 与 SingleWindowSessionsPane 透传负数合成卡交互", () => {
    const onInteraction = vi.fn();
    const onAcknowledge = vi.fn();
    const synthetic = makeAgentSession({
      sessionId: -30,
      projectId: 7,
      issueId: 40,
      issueNumber: 40,
      issueTitle: "合成卡片",
      issueStatus: "running",
      status: "running",
    });
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentsSessionPane
          cachedSessionIds={[-30]}
          canRenderTransitionButton={false}
          canRenderTransitionMenu={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isTransitionPending={false}
          linkedIssue={null}
          projectId={7}
          selectedSession={synthetic}
          sessionWorkspaces={[makeWorkspace({ sessionId: -30 })]}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          onAcknowledgeSessionAttention={onAcknowledge}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onDeleteSession={vi.fn()}
          onOpenFilePath={vi.fn()}
          onRenameSessionTitle={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onSessionPaneInteraction={onInteraction}
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );
    fireEvent.mouseDown(
      container.querySelector(".session-workspace-host") as HTMLElement,
    );
    expect(onInteraction).toHaveBeenCalledWith(-30, "pointer");
    expect(onAcknowledge).not.toHaveBeenCalled();

    onInteraction.mockClear();
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[synthetic]}
          isActivityVisible={true}
          refreshSessions={vi.fn().mockResolvedValue([synthetic])}
          selectedSession={synthetic}
          setAllSessions={vi.fn()}
          onSessionPaneInteraction={onInteraction}
        />
      </I18nProvider>,
    );
    fireEvent.wheel(
      container.querySelector(".session-workspace-host") as HTMLElement,
    );
    expect(onInteraction).toHaveBeenCalledWith(-30, "wheel");
  });
});
