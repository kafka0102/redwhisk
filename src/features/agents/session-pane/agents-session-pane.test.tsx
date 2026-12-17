import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AgentSessionListItem } from "../agent-session-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  AgentsSessionPane,
  type SessionWorkspaceEntry,
} from "./agents-session-pane";

vi.mock("./agent-session-view", () => ({
  AgentSessionView: ({
    isActive,
    projectId,
    sessionId,
    readOnly,
    isCompletedSession,
  }: {
    isActive?: boolean;
    projectId?: number;
    sessionId: number;
    readOnly?: boolean;
    isCompletedSession?: boolean;
  }) =>
    createElement("div", {
      "data-testid": `agent-session-view:${sessionId}`,
      "data-active": String(isActive),
      "data-project-id": String(projectId),
      "data-read-only": String(readOnly ?? false),
      "data-completed-session": String(isCompletedSession ?? false),
      "aria-label": "structured",
    }),
}));

vi.mock("./agent-tui-session-view", () => ({
  AgentTuiSessionView: ({
    agentType,
    isActive,
    projectId,
    sessionId,
  }: {
    agentType?: string;
    isActive?: boolean;
    projectId?: number;
    sessionId: number;
  }) =>
    createElement("div", {
      "data-testid": `agent-tui-session-view:${sessionId}`,
      "data-agent-type": agentType ?? "",
      "data-active": String(isActive),
      "data-project-id": String(projectId),
      "aria-label": "tui",
    }),
}));

vi.mock("./agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: ({
    isActive,
    projectId,
    sessionId,
  }: {
    isActive?: boolean;
    projectId?: number;
    sessionId: number;
  }) =>
    createElement("div", {
      "data-active": String(isActive),
      "data-project-id": String(projectId),
      "data-testid": `agent-archive-view:${sessionId}`,
    }),
}));

vi.mock("../agent-session-commands", () => ({
  switchAgentSessionDisplayMode: vi.fn(),
  resumeAgentSession: vi.fn(),
}));

function buildSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return makeAgentSession({
    sessionId: 10,
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    agentProfileId: 1,
    title: "demo",
    workingDir: "/tmp",
    originBranch: null,
    workspaceBranch: null,
    logPath: "/tmp/log",
    startedAt: 0,
    startupModel: null,
    ...overrides,
  });
}

function buildWorkspace(
  overrides: Partial<SessionWorkspaceEntry> = {},
): SessionWorkspaceEntry {
  return {
    sessionId: 10,
    agentType: "codex",
    sessionStatus: "running",
    issueStatus: null,
    isTurnRunning: false,
    displayMode: "json",
    logPath: "/tmp/log",
    runtimeLogPath: null,
    activeWorkspaceTab: "session",
    changeTab: null,
    fileTab: null,
    toolTabs: [],
    workspacePath: null,
    ...overrides,
  };
}

function renderPane(options: {
  displayMode: "json" | "tui";
  sessionId?: number;
}) {
  const sessionId = options.sessionId ?? 10;
  const selectedSession = buildSession({
    sessionId,
    displayMode: options.displayMode,
  });
  const workspace = buildWorkspace({
    sessionId,
    displayMode: options.displayMode,
  });

  return render(
    <AgentsSessionPane
      canRenderTransitionButton={false}
      canRenderTransitionMenu={false}
      isTransitionMenuOpen={false}
      isTransitionPending={false}
      linkedIssue={null}
      isDeletingSession={false}
      isRenamingSessionTitle={false}
      isSidePanelOpen={false}
      onAcknowledgeSessionAttention={vi.fn()}
      onCloseWorkspaceTab={vi.fn()}
      onCreateBrowserTab={vi.fn()}
      onCreateTerminalTab={vi.fn()}
      onDeleteSession={vi.fn()}
      onRenameSessionTitle={vi.fn()}
      onOpenFilePath={vi.fn()}
      onSelectWorkspaceTab={vi.fn()}
      onToggleSidePanel={vi.fn()}
      onToggleTransitionMenu={vi.fn()}
      onTransitionAction={vi.fn()}
      onTransitionMainAction={vi.fn()}
      projectId={1}
      selectedSession={selectedSession}
      cachedSessionIds={[sessionId]}
      sessionWorkspaces={[workspace]}
      transitionButtonLabel={null}
      transitionMenuOptions={[]}
      transitionPhase={null}
    />,
  );
}

describe("AgentsSessionPane displayMode 视图分流", () => {
  it("displayMode=json 时渲染结构化 AgentSessionView，不挂载 TUI 视图", () => {
    renderPane({ displayMode: "json", sessionId: 11 });

    expect(screen.getByTestId("agent-session-view:11")).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-tui-session-view:11"),
    ).not.toBeInTheDocument();
  });

  it("displayMode=tui 时渲染 AgentTuiSessionView，不挂载结构化消息流/composer 主路径", async () => {
    renderPane({ displayMode: "tui", sessionId: 12 });

    expect(
      await screen.findByTestId("agent-tui-session-view:12"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-session-view:12"),
    ).not.toBeInTheDocument();
  });

  it("多会话缓存时各自按 displayMode 挂载对应视图", async () => {
    const tuiSession = buildSession({ sessionId: 22, displayMode: "tui" });
    const workspaces: SessionWorkspaceEntry[] = [
      buildWorkspace({ sessionId: 21, displayMode: "json" }),
      buildWorkspace({ sessionId: 22, displayMode: "tui" }),
    ];

    render(
      <AgentsSessionPane
        canRenderTransitionButton={false}
        canRenderTransitionMenu={false}
        isTransitionMenuOpen={false}
        isTransitionPending={false}
        linkedIssue={null}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onToggleTransitionMenu={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={tuiSession}
        cachedSessionIds={[21, 22]}
        sessionWorkspaces={workspaces}
        transitionButtonLabel={null}
        transitionMenuOptions={[]}
        transitionPhase={null}
      />,
    );

    // 实例池常驻挂载：两个 session 的视图同时存在（hidden 切换）。
    expect(screen.getByTestId("agent-session-view:21")).toBeInTheDocument();
    expect(
      await screen.findByTestId("agent-tui-session-view:22"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-tui-session-view:21"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-session-view:22"),
    ).not.toBeInTheDocument();
  });

  it("同一缓存会话切换 displayMode 时卸掉原来的主区", async () => {
    const { rerender } = renderPane({ displayMode: "tui", sessionId: 11 });
    expect(
      await screen.findByTestId("agent-tui-session-view:11"),
    ).toBeInTheDocument();

    const selectedSession = buildSession({
      sessionId: 11,
      displayMode: "json",
    });
    rerender(
      <AgentsSessionPane
        canRenderTransitionButton={false}
        canRenderTransitionMenu={false}
        isTransitionMenuOpen={false}
        isTransitionPending={false}
        linkedIssue={null}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onToggleTransitionMenu={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={selectedSession}
        cachedSessionIds={[11]}
        sessionWorkspaces={[
          buildWorkspace({ sessionId: 11, displayMode: "json" }),
        ]}
        transitionButtonLabel={null}
        transitionMenuOptions={[]}
        transitionPhase={null}
      />,
    );

    expect(screen.getByTestId("agent-session-view:11")).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-tui-session-view:11"),
    ).not.toBeInTheDocument();
  });
});

describe("AgentsSessionPane display mode switch in topbar menu", () => {
  function renderSwitch(options: {
    agentType: AgentSessionListItem["agentType"];
    displayMode?: "json" | "tui";
    issueStatus: "running" | "completed" | null;
    sessionStatus?: AgentSessionListItem["status"];
    logPath?: string;
  }) {
    const sessionId = 31;
    const isLinked = options.issueStatus !== null;
    const selectedSession = buildSession({
      sessionId,
      issueId: isLinked ? 9 : null,
      issueNumber: isLinked ? 9 : null,
      issueTitle: isLinked ? "Issue #9" : null,
      agentType: options.agentType,
      issueStatus: options.issueStatus,
      displayMode: options.displayMode ?? "json",
      status: options.sessionStatus ?? "stopped",
      logPath: options.logPath ?? "/tmp/log",
    });
    const workspace = buildWorkspace({
      sessionId,
      issueId: isLinked ? 9 : null,
      agentType: options.agentType,
      issueStatus: options.issueStatus,
      sessionStatus: options.sessionStatus ?? "stopped",
      displayMode: options.displayMode ?? "json",
      logPath: options.logPath ?? "/tmp/log",
    });
    return render(
      <AgentsSessionPane
        canRenderTransitionButton={options.issueStatus === "running"}
        canRenderTransitionMenu={options.issueStatus === "running"}
        isTransitionPending={false}
        linkedIssue={
          isLinked
            ? {
                issueId: 9,
                issueNumber: 9,
                issueStatus: options.issueStatus,
                issueTitle: "Issue #9",
              }
            : null
        }
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={selectedSession}
        cachedSessionIds={[sessionId]}
        sessionWorkspaces={[workspace]}
        transitionButtonLabel={
          options.issueStatus === "running" ? "Mark review" : null
        }
        transitionMenuOptions={
          options.issueStatus === "running"
            ? [
                { action: "review", label: "Review" },
                { action: "done", label: "Done" },
              ]
            : []
        }
        transitionPhase={options.issueStatus}
      />,
    );
  }

  it("shows Switch to TUI inside the topbar menu for an unfinished Codex session", () => {
    renderSwitch({ agentType: "codex", issueStatus: "running" });
    fireEvent.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "Switch to TUI" }),
    ).toBeInTheDocument();
  });

  it("shows Switch to TUI inside the topbar menu for an unfinished Antigravity session", () => {
    renderSwitch({ agentType: "antigravity", issueStatus: "running" });
    fireEvent.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "Switch to TUI" }),
    ).toBeInTheDocument();
  });

  it("hides the display-mode switch in topbar menu for DeepSeek while an issue is unfinished", () => {
    renderSwitch({
      agentType: "deepseek",
      issueStatus: "running",
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Switch to TUI" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Delete" }),
    ).toBeInTheDocument();
  });

  it("keeps a stopped unfinished issue on the session view", () => {
    renderSwitch({ agentType: "codex", issueStatus: "running" });
    expect(screen.getByTestId("agent-session-view:31")).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-archive-view:31"),
    ).not.toBeInTheDocument();
  });

  it("completed json issue renders the readonly session view directly without display-mode switch controls", async () => {
    const { switchAgentSessionDisplayMode, resumeAgentSession } =
      await import("../agent-session-commands");
    renderSwitch({ agentType: "codex", issueStatus: "completed" });

    const view = screen.getByTestId("agent-session-view:31");
    expect(view).toHaveAttribute("data-active", "true");
    expect(view).toHaveAttribute("data-read-only", "true");
    expect(view).toHaveAttribute("data-completed-session", "true");
    expect(
      screen.queryByTestId("agent-archive-view:31"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Completed issue archive"),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "More session actions" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Switch to TUI" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Delete" }),
    ).toBeInTheDocument();
    expect(resumeAgentSession).not.toHaveBeenCalled();
    expect(switchAgentSessionDisplayMode).not.toHaveBeenCalled();
  });

  it("completed tui issue also renders the archive view directly without display-mode switch controls", () => {
    renderSwitch({
      agentType: "codex",
      displayMode: "tui",
      issueStatus: "completed",
    });

    expect(
      screen.getByLabelText("Completed issue archive"),
    ).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("agent-archive-view:31")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(
      screen.queryByTestId("agent-tui-session-view:31"),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "More session actions" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Switch to TUI" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();
  });

  it("shows the switch in topbar menu for standalone sessions across switchable agents and hides for deepseek or completed archive", () => {
    const { unmount } = renderSwitch({
      agentType: "opencode",
      issueStatus: null,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "Switch to TUI" }),
    ).toBeInTheDocument();
    unmount();

    const grok = renderSwitch({
      agentType: "grok",
      displayMode: "tui",
      issueStatus: null,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "Switch to messages" }),
    ).toBeInTheDocument();
    grok.unmount();

    const deepseek = renderSwitch({
      agentType: "deepseek",
      issueStatus: null,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Switch to TUI" }),
    ).not.toBeInTheDocument();
    deepseek.unmount();

    renderSwitch({
      agentType: "codex",
      issueStatus: null,
      sessionStatus: "closed",
      logPath:
        "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-31.log",
    });
    fireEvent.click(
      screen.getByRole("button", { name: "More session actions" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Switch to TUI" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Rename session" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Delete" }),
    ).toBeInTheDocument();
  });
});

describe("AgentsSessionPane 独立 Session 标题栏与内联编辑", () => {
  it("hides issue status transition controls and enters inline edit on clicking standalone title with Enter/Esc support", async () => {
    const user = userEvent.setup();
    const onRenameSessionTitle = vi.fn().mockResolvedValue(undefined);
    const session = buildSession({ sessionId: 41, title: "Initial Title" });

    render(
      <AgentsSessionPane
        canRenderTransitionButton={false}
        canRenderTransitionMenu={false}
        isTransitionMenuOpen={false}
        isTransitionPending={false}
        linkedIssue={null}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={onRenameSessionTitle}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onToggleTransitionMenu={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={session}
        cachedSessionIds={[41]}
        sessionWorkspaces={[buildWorkspace({ sessionId: 41 })]}
        transitionButtonLabel={null}
        transitionMenuOptions={[]}
        transitionPhase={null}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Mark review" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Mark done" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open status options" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open session side panel" }),
    ).toBeInTheDocument();

    const titleButton = screen.getByRole("button", {
      name: "Edit session title",
    });
    expect(titleButton).toHaveTextContent("Initial Title");

    await user.click(titleButton);
    const input = screen.getByRole("textbox", { name: "Session title" });
    await user.clear(input);
    await user.type(input, "Draft Title{Escape}");
    expect(onRenameSessionTitle).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Edit session title" }),
    ).toHaveTextContent("Initial Title");

    await user.click(
      screen.getByRole("button", { name: "Edit session title" }),
    );
    const inputAgain = screen.getByRole("textbox", { name: "Session title" });
    await user.clear(inputAgain);
    await user.type(inputAgain, "Saved Title{Enter}");
    await waitFor(() => {
      expect(onRenameSessionTitle).toHaveBeenCalledWith(41, "Saved Title");
    });
  });

  it("renders linked issue heading as non-editable text", () => {
    const session = buildSession({
      sessionId: 42,
      issueId: 9,
      issueNumber: 9,
      issueTitle: "Linked Issue",
      issueStatus: "running",
    });

    render(
      <AgentsSessionPane
        canRenderTransitionButton
        canRenderTransitionMenu
        isTransitionMenuOpen={false}
        isTransitionPending={false}
        linkedIssue={{
          issueId: 9,
          issueNumber: 9,
          issueStatus: "running",
          issueTitle: "Linked Issue",
        }}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onToggleTransitionMenu={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={session}
        cachedSessionIds={[42]}
        sessionWorkspaces={[
          buildWorkspace({ sessionId: 42, issueStatus: "running" }),
        ]}
        transitionButtonLabel="Mark review"
        transitionMenuOptions={[]}
        transitionPhase="running"
      />,
    );

    expect(
      screen.getByRole("heading", { level: 3, name: "#9 Linked Issue" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit session title" }),
    ).not.toBeInTheDocument();
  });

  it("向 AgentTuiSessionView 透传 agentType，并按 isActivityVisible（默认 true）控制 isCurrent 与 isActive", async () => {
    const s1 = buildSession({
      sessionId: 51,
      agentType: "claude",
      displayMode: "tui",
    });
    const s2 = buildSession({
      sessionId: 52,
      agentType: "codex",
      displayMode: "tui",
    });
    const workspaces = [
      buildWorkspace({
        sessionId: 51,
        agentType: "claude",
        displayMode: "tui",
      }),
      buildWorkspace({
        sessionId: 52,
        agentType: "codex",
        displayMode: "tui",
      }),
    ];

    const baseProps = {
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      isTransitionMenuOpen: false,
      isTransitionPending: false,
      linkedIssue: null,
      isDeletingSession: false,
      isRenamingSessionTitle: false,
      isSidePanelOpen: false,
      onAcknowledgeSessionAttention: vi.fn(),
      onCloseWorkspaceTab: vi.fn(),
      onCreateBrowserTab: vi.fn(),
      onCreateTerminalTab: vi.fn(),
      onDeleteSession: vi.fn(),
      onRenameSessionTitle: vi.fn(),
      onOpenFilePath: vi.fn(),
      onSelectWorkspaceTab: vi.fn(),
      onToggleSidePanel: vi.fn(),
      onToggleTransitionMenu: vi.fn(),
      onTransitionAction: vi.fn(),
      onTransitionMainAction: vi.fn(),
      projectId: 1,
      selectedSession: s1,
      cachedSessionIds: [51, 52],
      sessionWorkspaces: workspaces,
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      transitionPhase: null,
    };

    const { rerender } = render(<AgentsSessionPane {...baseProps} />);

    const view51 = await screen.findByTestId("agent-tui-session-view:51");
    const view52 = await screen.findByTestId("agent-tui-session-view:52");
    expect(view51).toHaveAttribute("data-agent-type", "claude");
    expect(view51).toHaveAttribute("data-active", "true");
    expect(view52).toHaveAttribute("data-agent-type", "codex");
    expect(view52).toHaveAttribute("data-active", "false");
    expect(view51.closest(".session-workspace-host")).not.toHaveAttribute(
      "hidden",
    );
    expect(view52.closest(".session-workspace-host")).toHaveAttribute("hidden");

    rerender(<AgentsSessionPane {...baseProps} isActivityVisible={false} />);

    expect(view51).toHaveAttribute("data-active", "false");
    expect(view52).toHaveAttribute("data-active", "false");
    expect(view51.closest(".session-workspace-host")).toHaveAttribute("hidden");
    expect(view52.closest(".session-workspace-host")).toHaveAttribute("hidden");

    rerender(<AgentsSessionPane {...baseProps} selectedSession={s2} />);

    expect(view51).toHaveAttribute("data-active", "false");
    expect(view52).toHaveAttribute("data-active", "true");
  });

  it("已完成会话同 Session 切工作区 Tab 保持归档视图，切离 Session 或离开页面时同步更新 data-active", () => {
    const sCompleted = buildSession({
      sessionId: 61,
      issueStatus: "completed",
      status: "closed",
    });
    const sOther = buildSession({
      sessionId: 62,
      issueStatus: "running",
      status: "running",
    });
    const completedWorkspace = buildWorkspace({
      sessionId: 61,
      displayMode: "tui",
      issueStatus: "completed",
      sessionStatus: "closed",
      toolTabs: [
        {
          id: "terminal:-1",
          kind: "terminal",
          label: "Terminal 1",
          content: createElement("div", { "data-testid": "tool-terminal-1" }),
        },
      ],
    });
    const otherWorkspace = buildWorkspace({
      sessionId: 62,
      issueStatus: "running",
      sessionStatus: "running",
    });

    const baseProps = {
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      isTransitionMenuOpen: false,
      isTransitionPending: false,
      linkedIssue: null,
      isDeletingSession: false,
      isRenamingSessionTitle: false,
      isSidePanelOpen: false,
      onAcknowledgeSessionAttention: vi.fn(),
      onCloseWorkspaceTab: vi.fn(),
      onCreateBrowserTab: vi.fn(),
      onCreateTerminalTab: vi.fn(),
      onDeleteSession: vi.fn(),
      onRenameSessionTitle: vi.fn(),
      onOpenFilePath: vi.fn(),
      onSelectWorkspaceTab: vi.fn(),
      onToggleSidePanel: vi.fn(),
      onToggleTransitionMenu: vi.fn(),
      onTransitionAction: vi.fn(),
      onTransitionMainAction: vi.fn(),
      projectId: 1,
      selectedSession: sCompleted,
      cachedSessionIds: [61, 62],
      sessionWorkspaces: [completedWorkspace, otherWorkspace],
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      transitionPhase: null,
    };

    const { rerender } = render(<AgentsSessionPane {...baseProps} />);

    expect(
      screen.getByLabelText("Completed issue archive"),
    ).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("agent-archive-view:61")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(
      screen.queryByRole("button", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();

    // 同一 Session 内切到工具终端 Tab，归档视图继续常驻挂载
    rerender(
      <AgentsSessionPane
        {...baseProps}
        sessionWorkspaces={[
          { ...completedWorkspace, activeWorkspaceTab: "terminal:-1" },
          otherWorkspace,
        ]}
      />,
    );
    expect(screen.getByTestId("agent-archive-view:61")).toBeInTheDocument();
    expect(screen.getByTestId("tool-terminal-1")).toBeInTheDocument();

    // 切回同 Session 的 Session Tab 仍保持归档视图激活
    rerender(<AgentsSessionPane {...baseProps} />);
    expect(screen.getByTestId("agent-archive-view:61")).toHaveAttribute(
      "data-active",
      "true",
    );

    // 切到其他 Session（isCurrent -> false）：归档视图失活
    rerender(<AgentsSessionPane {...baseProps} selectedSession={sOther} />);
    expect(screen.getByTestId("agent-archive-view:61")).toHaveAttribute(
      "data-active",
      "false",
    );

    // 切回 Session 61：归档视图恢复激活
    rerender(<AgentsSessionPane {...baseProps} selectedSession={sCompleted} />);
    expect(
      screen.getByLabelText("Completed issue archive"),
    ).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("agent-archive-view:61")).toHaveAttribute(
      "data-active",
      "true",
    );

    // 离开页面（isActivityVisible -> false）：归档视图失活
    rerender(<AgentsSessionPane {...baseProps} isActivityVisible={false} />);
    expect(screen.getByTestId("agent-archive-view:61")).toHaveAttribute(
      "data-active",
      "false",
    );

    // 回到页面（isActivityVisible -> true）：归档视图恢复激活
    rerender(<AgentsSessionPane {...baseProps} isActivityVisible />);
    expect(
      screen.getByLabelText("Completed issue archive"),
    ).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("agent-archive-view:61")).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  it("SessionWorkspaceEntry.projectId 省略时回退顶层 AgentsSessionPane.projectId，有值时覆盖顶层 projectId", async () => {
    const selectedSession = buildSession({
      sessionId: 71,
      displayMode: "json",
    });
    const workspaceWithoutProjectId = buildWorkspace({
      sessionId: 71,
      displayMode: "json",
    });
    const workspaceWithOverrideProjectId = buildWorkspace({
      sessionId: 72,
      projectId: 88,
      displayMode: "tui",
    });
    const archiveWorkspaceWithoutProjectId = buildWorkspace({
      sessionId: 73,
      displayMode: "tui",
      issueStatus: "completed",
      sessionStatus: "closed",
    });
    const jsonCompletedWorkspaceWithoutProjectId = buildWorkspace({
      sessionId: 74,
      displayMode: "json",
      issueStatus: "completed",
      sessionStatus: "closed",
    });

    const baseProps = {
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      isTransitionMenuOpen: false,
      isTransitionPending: false,
      linkedIssue: null,
      isDeletingSession: false,
      isRenamingSessionTitle: false,
      isSidePanelOpen: false,
      onAcknowledgeSessionAttention: vi.fn(),
      onCloseWorkspaceTab: vi.fn(),
      onCreateBrowserTab: vi.fn(),
      onCreateTerminalTab: vi.fn(),
      onDeleteSession: vi.fn(),
      onRenameSessionTitle: vi.fn(),
      onOpenFilePath: vi.fn(),
      onSelectWorkspaceTab: vi.fn(),
      onToggleSidePanel: vi.fn(),
      onToggleTransitionMenu: vi.fn(),
      onTransitionAction: vi.fn(),
      onTransitionMainAction: vi.fn(),
      projectId: 15,
      selectedSession,
      cachedSessionIds: [71, 72, 73, 74],
      sessionWorkspaces: [
        workspaceWithoutProjectId,
        workspaceWithOverrideProjectId,
        archiveWorkspaceWithoutProjectId,
        jsonCompletedWorkspaceWithoutProjectId,
      ],
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      transitionPhase: null,
    };

    const { rerender } = render(<AgentsSessionPane {...baseProps} />);

    // 省略 workspace.projectId 时回退到顶层 projectId=15
    expect(screen.getByTestId("agent-session-view:71")).toHaveAttribute(
      "data-project-id",
      "15",
    );
    expect(screen.getByTestId("agent-archive-view:73")).toHaveAttribute(
      "data-project-id",
      "15",
    );
    expect(screen.getByTestId("agent-session-view:74")).toHaveAttribute(
      "data-project-id",
      "15",
    );
    expect(screen.getByTestId("agent-session-view:74")).toHaveAttribute(
      "data-read-only",
      "true",
    );
    // workspace.projectId=88 覆盖顶层 projectId=15
    expect(
      await screen.findByTestId("agent-tui-session-view:72"),
    ).toHaveAttribute("data-project-id", "88");

    rerender(
      <AgentsSessionPane
        {...baseProps}
        sessionWorkspaces={[
          workspaceWithoutProjectId,
          workspaceWithOverrideProjectId,
          { ...archiveWorkspaceWithoutProjectId, projectId: 99 },
          { ...jsonCompletedWorkspaceWithoutProjectId, projectId: 100 },
        ]}
      />,
    );
    expect(screen.getByTestId("agent-archive-view:73")).toHaveAttribute(
      "data-project-id",
      "99",
    );
    expect(screen.getByTestId("agent-session-view:74")).toHaveAttribute(
      "data-project-id",
      "100",
    );
  });

  it("省略 onOpenSubagentTab 与 onSessionSubagentsChange 时正常渲染不崩溃", () => {
    const session = buildSession({ sessionId: 81 });
    render(
      <AgentsSessionPane
        canRenderTransitionButton={false}
        canRenderTransitionMenu={false}
        isTransitionMenuOpen={false}
        isTransitionPending={false}
        linkedIssue={null}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onToggleTransitionMenu={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={session}
        cachedSessionIds={[81]}
        sessionWorkspaces={[buildWorkspace({ sessionId: 81 })]}
        transitionButtonLabel={null}
        transitionMenuOptions={[]}
        transitionPhase={null}
      />,
    );

    expect(screen.getByTestId("agent-session-view:81")).toBeInTheDocument();
  });

  it("省略 layoutMode 默认使用 legacy 保留 .agents-session-toolbar；传入 layoutMode=single-row 时移除标题行并通过分体下拉弹窗重命名与触发运行中视图切换确认", async () => {
    const user = userEvent.setup();
    const onRenameSessionTitle = vi.fn().mockResolvedValue(undefined);
    const onCompleteStandaloneSession = vi.fn();
    const session = buildSession({
      sessionId: 91,
      title: "Standalone Original",
      status: "running",
      issueId: null,
      issueStatus: null,
    });
    const baseProps = {
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      isTransitionPending: false,
      linkedIssue: null,
      isDeletingSession: false,
      isRenamingSessionTitle: false,
      isSidePanelOpen: false,
      onAcknowledgeSessionAttention: vi.fn(),
      onCloseWorkspaceTab: vi.fn(),
      onCreateBrowserTab: vi.fn(),
      onCreateTerminalTab: vi.fn(),
      onCompleteStandaloneSession,
      onDeleteSession: vi.fn(),
      onRenameSessionTitle,
      onOpenFilePath: vi.fn(),
      onSelectWorkspaceTab: vi.fn(),
      onToggleSidePanel: vi.fn(),
      onTransitionAction: vi.fn(),
      onTransitionMainAction: vi.fn(),
      projectId: 1,
      selectedSession: session,
      cachedSessionIds: [91],
      sessionWorkspaces: [
        buildWorkspace({ sessionId: 91, sessionStatus: "running" }),
      ],
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      transitionPhase: null,
    };

    const { container, rerender } = render(
      <AgentsSessionPane {...baseProps} />,
    );
    expect(container.querySelector(".agents-session-toolbar")).not.toBeNull();
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).toBeNull();

    rerender(<AgentsSessionPane {...baseProps} layoutMode="single-row" />);
    expect(container.querySelector(".agents-session-toolbar")).toBeNull();
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).not.toBeNull();

    // 省略 isCompletingStandalone 默认不禁用完成按钮
    const completeButton = screen.getByRole("button", { name: "Mark done" });
    expect(completeButton).not.toBeDisabled();
    await user.click(completeButton);
    expect(onCompleteStandaloneSession).toHaveBeenCalledTimes(1);

    // ▾ -> Rename session 弹出对话框并提交
    await user.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Rename session" }));
    const input = await screen.findByRole("textbox", { name: "Session title" });
    await user.clear(input);
    await user.type(input, "Renamed via dialog");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onRenameSessionTitle).toHaveBeenCalledWith(
        91,
        "Renamed via dialog",
      );
    });

    // ▾ -> Switch to TUI 运行中切换视图弹出确认框
    await user.click(
      screen.getByRole("button", { name: "Open status options" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Switch to TUI" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "A session cannot run two tasks at once",
    );
  });

  it("透传 isCompletingStandalone、onDeleteLinkedIssue、onDisplayModeSwitchError 与 onCloseTransitionMenu，且已完成独立 Session 在传统双行仍支持标题编辑", async () => {
    const user = userEvent.setup();
    const { switchAgentSessionDisplayMode } =
      await import("../agent-session-commands");
    vi.mocked(switchAgentSessionDisplayMode).mockRejectedValueOnce(
      new Error("pane switch failed"),
    );

    const onDeleteLinkedIssue = vi.fn();
    const onDisplayModeSwitchError = vi.fn();
    const onCloseTransitionMenu = vi.fn();

    const completedStandalone = buildSession({
      sessionId: 92,
      title: "Archived Standalone",
      status: "closed",
      issueId: null,
      issueStatus: null,
      logPath:
        "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-92.log",
    });

    const { rerender } = render(
      <AgentsSessionPane
        canRenderTransitionButton={false}
        canRenderTransitionMenu={false}
        isCompletingStandalone={true}
        isTransitionPending={false}
        linkedIssue={null}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={buildSession({
          sessionId: 92,
          title: "Active Standalone",
          status: "stopped",
          issueId: null,
        })}
        cachedSessionIds={[92]}
        sessionWorkspaces={[buildWorkspace({ sessionId: 92 })]}
        transitionButtonLabel={null}
        transitionMenuOptions={[]}
        transitionPhase={null}
      />,
    );
    expect(screen.getByRole("button", { name: "Mark done" })).toBeDisabled();

    // 传统双行下已完成独立 Session 保留内联编辑并显示 ⋯ 菜单
    rerender(
      <AgentsSessionPane
        canRenderTransitionButton={false}
        canRenderTransitionMenu={false}
        isTransitionPending={false}
        linkedIssue={null}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={completedStandalone}
        cachedSessionIds={[92]}
        sessionWorkspaces={[
          buildWorkspace({
            sessionId: 92,
            sessionStatus: "closed",
            logPath: completedStandalone.logPath,
          }),
        ]}
        transitionButtonLabel={null}
        transitionMenuOptions={[]}
        transitionPhase={null}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Edit session title" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "More session actions" }),
    ).toBeInTheDocument();

    // 关联 Issue：受控开关透传 onCloseTransitionMenu，删除走 onDeleteLinkedIssue，切模式错误走 onDisplayModeSwitchError
    const linkedSession = buildSession({
      sessionId: 93,
      projectId: 7,
      issueId: 19,
      issueNumber: 19,
      issueTitle: "Linked",
      issueStatus: "review",
      status: "stopped",
      displayMode: "json",
    });
    rerender(
      <AgentsSessionPane
        layoutMode="single-row"
        canRenderTransitionButton={true}
        canRenderTransitionMenu={true}
        isTransitionMenuOpen={true}
        isTransitionPending={false}
        linkedIssue={{
          issueId: 19,
          issueNumber: 19,
          issueStatus: "review",
          issueTitle: "Linked",
        }}
        isDeletingSession={false}
        isRenamingSessionTitle={false}
        isSidePanelOpen={false}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseTransitionMenu={onCloseTransitionMenu}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onDeleteLinkedIssue={onDeleteLinkedIssue}
        onDeleteSession={vi.fn()}
        onDisplayModeSwitchError={onDisplayModeSwitchError}
        onRenameSessionTitle={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onToggleSidePanel={vi.fn()}
        onToggleTransitionMenu={vi.fn()}
        onTransitionAction={vi.fn()}
        onTransitionMainAction={vi.fn()}
        projectId={1}
        selectedSession={linkedSession}
        cachedSessionIds={[93]}
        sessionWorkspaces={[
          buildWorkspace({
            sessionId: 93,
            projectId: 7,
            issueId: 19,
            issueStatus: "review",
            sessionStatus: "stopped",
          }),
        ]}
        transitionButtonLabel="Mark done"
        transitionMenuOptions={[]}
        transitionPhase="review"
      />,
    );

    await user.click(screen.getByRole("menuitem", { name: "Switch to TUI" }));
    expect(onCloseTransitionMenu).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(onDisplayModeSwitchError).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(onDeleteLinkedIssue).toHaveBeenCalledTimes(1);
  });

  it("默认 canRerunReviewWorkflow=false 即使传入 onRerunReviewWorkflow 也不渲染退回重跑项，传 true 才渲染并触发", async () => {
    const user = userEvent.setup();
    const onRerunReviewWorkflow = vi.fn();
    const reviewSession = buildSession({
      sessionId: 94,
      projectId: 7,
      issueId: 20,
      issueNumber: 20,
      issueTitle: "Review Item",
      issueStatus: "review",
      status: "stopped",
      displayMode: "json",
    });
    const baseProps = {
      layoutMode: "single-row" as const,
      canRenderTransitionButton: true,
      canRenderTransitionMenu: true,
      isTransitionMenuOpen: true,
      isTransitionPending: false,
      linkedIssue: {
        issueId: 20,
        issueNumber: 20,
        issueStatus: "review" as const,
        issueTitle: "Review Item",
      },
      isDeletingSession: false,
      isRenamingSessionTitle: false,
      isSidePanelOpen: false,
      onAcknowledgeSessionAttention: vi.fn(),
      onCloseWorkspaceTab: vi.fn(),
      onCreateBrowserTab: vi.fn(),
      onCreateTerminalTab: vi.fn(),
      onDeleteSession: vi.fn(),
      onRenameSessionTitle: vi.fn(),
      onOpenFilePath: vi.fn(),
      onRerunReviewWorkflow,
      onSelectWorkspaceTab: vi.fn(),
      onToggleSidePanel: vi.fn(),
      onTransitionAction: vi.fn(),
      onTransitionMainAction: vi.fn(),
      projectId: 1,
      selectedSession: reviewSession,
      cachedSessionIds: [94],
      sessionWorkspaces: [
        buildWorkspace({
          sessionId: 94,
          projectId: 7,
          issueId: 20,
          issueStatus: "review",
          sessionStatus: "stopped",
        }),
      ],
      transitionButtonLabel: "Mark done",
      transitionMenuOptions: [],
      transitionPhase: "review" as const,
    };

    const { rerender } = render(<AgentsSessionPane {...baseProps} />);
    expect(
      screen.queryByRole("menuitem", { name: "Rerun from node…" }),
    ).toBeNull();

    rerender(
      <AgentsSessionPane {...baseProps} canRerunReviewWorkflow={true} />,
    );
    const item = screen.getByRole("menuitem", { name: "Rerun from node…" });
    await user.click(item);
    expect(onRerunReviewWorkflow).toHaveBeenCalledTimes(1);
  });
});
