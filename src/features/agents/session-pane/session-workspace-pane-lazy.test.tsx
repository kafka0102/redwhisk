import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "./session-workspace-pane";

const tuiViewSpy = vi.hoisted(() => ({
  moduleEvaluations: 0,
  lastProps: null as Record<string, unknown> | null,
}));

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/tester",
}));

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: () => ({
    state: {
      entries: [],
      subagents: [],
      turnStatus: "idle",
      isLoading: false,
      errorMessage: null,
    },
    dispatch: vi.fn(),
  }),
}));

vi.mock("../message-stream/use-expand-timeline-entry", () => ({
  useExpandTimelineEntry: () => vi.fn(),
}));

vi.mock("../session-workspace/session-subagent-tab-view", () => ({
  SessionSubagentTabView: () => <div data-testid="mock-subagent-tab-view" />,
}));

vi.mock("../session-workspace/session-workspace-tabs", () => ({
  SessionWorkspaceTabs: ({ sessionContent }: { sessionContent: ReactNode }) => (
    <div data-testid="mock-session-workspace-tabs">{sessionContent}</div>
  ),
}));

vi.mock("./agent-session-view", () => ({
  AgentSessionView: (props: Record<string, unknown>) => (
    <div
      data-session-id={String(props.sessionId)}
      data-testid="mock-agent-session-view"
    />
  ),
}));

vi.mock("./agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: (props: Record<string, unknown>) => (
    <div
      data-session-id={String(props.sessionId)}
      data-testid="mock-agent-tui-archive-view"
    />
  ),
}));

vi.mock("./agent-tui-session-view", () => {
  tuiViewSpy.moduleEvaluations += 1;
  return {
    AgentTuiSessionView: (props: Record<string, unknown>) => {
      tuiViewSpy.lastProps = props;
      return (
        <div
          data-active={String(props.isActive)}
          data-agent-type={String(props.agentType)}
          data-attention={String(props.attention)}
          data-is-turn-running={String(props.isTurnRunning)}
          data-issue-status={String(props.issueStatus)}
          data-log-path={String(props.logPath)}
          data-project-id={String(props.projectId)}
          data-session-id={String(props.sessionId)}
          data-session-status={String(props.sessionStatus)}
          data-testid="mock-agent-tui-session-view"
        />
      );
    },
  };
});

function makeWorkspaceEntry(
  overrides: Partial<SessionWorkspaceEntry> = {},
): SessionWorkspaceEntry {
  return {
    sessionId: 11,
    issueId: 8,
    agentType: "codex",
    agentProfileId: 3,
    agentProfileName: "Codex",
    sessionStatus: "running",
    issueStatus: "running",
    isTurnRunning: false,
    displayMode: "json",
    logPath: "/tmp/runtime/session.log",
    runtimeLogPath: null,
    activeWorkspaceTab: "session",
    changeTab: null,
    fileTab: null,
    openSubagentIds: [],
    toolTabs: [],
    workspacePath: "/tmp/repo",
    ...overrides,
  };
}

function renderPane(workspace: SessionWorkspaceEntry, isCurrent = true) {
  return (
    <I18nProvider fixedLocale="zh">
      <SessionWorkspacePane
        isCurrent={isCurrent}
        projectId={7}
        workspace={workspace}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />
    </I18nProvider>
  );
}

describe("SessionWorkspacePane AgentTuiSessionView 懒加载隔离", () => {
  it("JSON 会话与 TUI 归档完成态时不解析也不渲染 AgentTuiSessionView", () => {
    const { rerender } = render(
      renderPane(makeWorkspaceEntry({ sessionId: 11, displayMode: "json" })),
    );

    expect(screen.getByTestId("mock-agent-session-view")).toHaveAttribute(
      "data-session-id",
      "11",
    );
    expect(tuiViewSpy.moduleEvaluations).toBe(0);
    expect(screen.queryByTestId("mock-agent-tui-session-view")).toBeNull();

    rerender(
      renderPane(
        makeWorkspaceEntry({
          sessionId: 12,
          displayMode: "tui",
          sessionStatus: "closed",
          issueStatus: "completed",
          logPath: "/repo/.redwhisk/session-logs/archive/12.log",
        }),
      ),
    );

    expect(screen.getByTestId("mock-agent-tui-archive-view")).toHaveAttribute(
      "data-session-id",
      "12",
    );
    expect(tuiViewSpy.moduleEvaluations).toBe(0);
    expect(screen.queryByTestId("mock-agent-tui-session-view")).toBeNull();

    rerender(
      renderPane(
        makeWorkspaceEntry({
          sessionId: 13,
          issueId: null,
          issueStatus: null,
          displayMode: "tui",
          sessionStatus: "closed",
          logPath: "/repo/.redwhisk/session-logs/archive/13.log",
        }),
      ),
    );

    expect(screen.getByTestId("mock-agent-tui-archive-view")).toHaveAttribute(
      "data-session-id",
      "13",
    );
    expect(tuiViewSpy.moduleEvaluations).toBe(0);
    expect(screen.queryByTestId("mock-agent-tui-session-view")).toBeNull();
  });

  it("切换至实时 TUI 会话时才经 Suspense 加载 AgentTuiSessionView 并透传 props", async () => {
    expect(tuiViewSpy.moduleEvaluations).toBe(0);

    const { rerender } = render(
      renderPane(makeWorkspaceEntry({ sessionId: 20, displayMode: "json" })),
    );
    expect(tuiViewSpy.moduleEvaluations).toBe(0);

    rerender(
      renderPane(
        makeWorkspaceEntry({
          sessionId: 21,
          displayMode: "tui",
          sessionStatus: "running",
          attention: "requested",
          issueStatus: "running",
          isTurnRunning: true,
          logPath: "/tmp/runtime/21.log",
        }),
        false,
      ),
    );

    const tuiView = await screen.findByTestId("mock-agent-tui-session-view");
    expect(tuiViewSpy.moduleEvaluations).toBe(1);
    expect(tuiView).toHaveAttribute("data-active", "false");
    expect(tuiView).toHaveAttribute("data-project-id", "7");
    expect(tuiView).toHaveAttribute("data-session-id", "21");
    expect(tuiView).toHaveAttribute("data-agent-type", "codex");
    expect(tuiView).toHaveAttribute("data-attention", "requested");
    expect(tuiView).toHaveAttribute("data-issue-status", "running");
    expect(tuiView).toHaveAttribute("data-is-turn-running", "true");
    expect(tuiView).toHaveAttribute("data-log-path", "/tmp/runtime/21.log");
    expect(tuiView).toHaveAttribute("data-session-status", "running");

    rerender(
      renderPane(
        makeWorkspaceEntry({
          sessionId: 21,
          displayMode: "tui",
          sessionStatus: "running",
          issueStatus: "running",
          isTurnRunning: true,
          logPath: "/tmp/runtime/21.log",
        }),
        true,
      ),
    );

    expect(screen.getByTestId("mock-agent-tui-session-view")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(tuiViewSpy.lastProps?.isActive).toBe(true);
  });
});
