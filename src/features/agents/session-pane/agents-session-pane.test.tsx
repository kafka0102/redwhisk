import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AgentSessionListItem } from "../agent-session-commands";
import {
  AgentsSessionPane,
  type SessionWorkspaceEntry,
} from "./agents-session-pane";

vi.mock("./agent-session-view", () => ({
  AgentSessionView: ({
    isActive,
    sessionId,
  }: {
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "data-testid": `agent-session-view:${sessionId}`,
      "data-active": String(isActive),
      "aria-label": "structured",
    }),
}));

vi.mock("./agent-tui-session-view", () => ({
  AgentTuiSessionView: ({
    agentType,
    isActive,
    sessionId,
  }: {
    agentType?: string;
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "data-testid": `agent-tui-session-view:${sessionId}`,
      "data-agent-type": agentType ?? "",
      "data-active": String(isActive),
      "aria-label": "tui",
    }),
}));

vi.mock("./agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: ({
    isActive,
    sessionId,
  }: {
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "data-active": String(isActive),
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
  return {
    sessionId: 10,
    number: 1,
    projectId: 1,
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    agentProfileId: 1,
    agentProfileName: "Codex",
    workflowSkillName: null,
    canCompleteClean: false,
    canCompleteAgentCommit: false,
    title: "demo",
    agentType: "codex",
    displayMode: "json",
    status: "running",
    attention: "none",
    isTurnRunning: false,
    workspaceMode: "current_branch",
    workingDir: "/tmp",
    workspacePath: null,
    originBranch: null,
    workspaceBranch: null,
    worktreeOwner: "redwhisk",
    logPath: "/tmp/log",
    runtimeLogPath: null,
    latestOutput: null,
    lastActiveAt: 0,
    startedAt: 0,
    closedAt: null,
    processingMs: 0,
    lastOutputAt: null,
    startupModel: null,
    tokenInput: null,
    tokenOutput: null,
    tokenCache: null,
    providerSessionId: null,
    originalSessionUnavailableReason: null,
    ...overrides,
  };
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

  it("displayMode=tui 时渲染 AgentTuiSessionView，不挂载结构化消息流/composer 主路径", () => {
    renderPane({ displayMode: "tui", sessionId: 12 });

    expect(screen.getByTestId("agent-tui-session-view:12")).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-session-view:12"),
    ).not.toBeInTheDocument();
  });

  it("多会话缓存时各自按 displayMode 挂载对应视图", () => {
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
    expect(screen.getByTestId("agent-tui-session-view:22")).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-tui-session-view:21"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-session-view:22"),
    ).not.toBeInTheDocument();
  });

  it("同一缓存会话切换 displayMode 时卸掉原来的主区", () => {
    const { rerender } = renderPane({ displayMode: "tui", sessionId: 11 });
    expect(screen.getByTestId("agent-tui-session-view:11")).toBeInTheDocument();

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

describe("AgentsSessionPane display mode switch button", () => {
  function renderSwitch(options: {
    agentType: AgentSessionListItem["agentType"];
    displayMode?: "json" | "tui";
    issueStatus: "running" | "completed" | null;
  }) {
    const sessionId = 31;
    const selectedSession = buildSession({
      sessionId,
      agentType: options.agentType,
      issueStatus: options.issueStatus,
      displayMode: options.displayMode ?? "json",
      status: "stopped",
    });
    const workspace = buildWorkspace({
      sessionId,
      agentType: options.agentType,
      issueStatus: options.issueStatus,
      sessionStatus: "stopped",
      displayMode: options.displayMode ?? "json",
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

  it("shows the switch for an unfinished Codex session", () => {
    renderSwitch({ agentType: "codex", issueStatus: "running" });
    expect(
      screen.getByRole("button", { name: "Switch to terminal" }),
    ).toBeInTheDocument();
  });

  it("shows the switch for an unfinished Antigravity session", () => {
    renderSwitch({ agentType: "antigravity", issueStatus: "running" });
    expect(
      screen.getByRole("button", { name: "Switch to terminal" }),
    ).toBeInTheDocument();
  });

  it("hides the display-mode switch for DeepSeek while an issue is unfinished", () => {
    renderSwitch({
      agentType: "deepseek",
      issueStatus: "running",
    });
    expect(
      screen.queryByRole("button", { name: "Switch to terminal" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();
  });

  it("keeps a stopped unfinished issue on the session view", () => {
    renderSwitch({ agentType: "codex", issueStatus: "running" });
    expect(screen.getByTestId("agent-session-view:31")).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-archive-view:31"),
    ).not.toBeInTheDocument();
  });

  it("completed json issue renders the archive view directly without read-only switch controls", async () => {
    const { switchAgentSessionDisplayMode, resumeAgentSession } =
      await import("../agent-session-commands");
    renderSwitch({ agentType: "codex", issueStatus: "completed" });

    expect(
      screen.getByLabelText("Completed issue archive"),
    ).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("agent-archive-view:31")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(
      screen.queryByTestId("agent-session-view:31"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch to terminal" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Back to archive" }),
    ).not.toBeInTheDocument();
    expect(resumeAgentSession).not.toHaveBeenCalled();
    expect(switchAgentSessionDisplayMode).not.toHaveBeenCalled();
  });

  it("completed tui issue also renders the archive view directly without read-only switch controls", () => {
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
    expect(
      screen.queryByRole("button", { name: "Switch to terminal" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Back to archive" }),
    ).not.toBeInTheDocument();
  });

  it("shows the switch for standalone sessions (issueStatus === null) across switchable agents and hides for deepseek", () => {
    const { unmount } = renderSwitch({
      agentType: "opencode",
      issueStatus: null,
    });
    expect(
      screen.getByRole("button", { name: "Switch to terminal" }),
    ).toBeInTheDocument();
    unmount();

    const grok = renderSwitch({
      agentType: "grok",
      displayMode: "tui",
      issueStatus: null,
    });
    expect(
      screen.getByRole("button", { name: "Switch to messages" }),
    ).toBeInTheDocument();
    grok.unmount();

    renderSwitch({ agentType: "deepseek", issueStatus: null });
    expect(
      screen.queryByRole("button", { name: "Switch to terminal" }),
    ).not.toBeInTheDocument();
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
      screen.queryByRole("button", { name: "Open status options" }),
    ).not.toBeInTheDocument();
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

  it("向 AgentTuiSessionView 透传 agentType，并按 isActivityVisible（默认 true）控制 isCurrent 与 isActive", () => {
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

    const view51 = screen.getByTestId("agent-tui-session-view:51");
    const view52 = screen.getByTestId("agent-tui-session-view:52");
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
});
