import { createElement } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentsActivity } from "./agents-activity";
import {
  agentsActivityCompletedSession,
  agentsActivityRunningSession,
  defaultAgentsActivityIssues,
  deferred,
  findSessionList,
  getSessionRowByIssue,
} from "./agents-activity-test-support";
import {
  listAgentSessions,
  openOriginalAgentSession,
} from "./agent-session-commands";
import { clearSessionReturnState } from "./session-pane/session-return-cache";
import { clearSessionWorkspaceCacheForTest } from "./session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "./use-session-tool-tabs";
import { writeClipboardText } from "../../shared/commands/clipboard-commands";
import { resetActiveFileRefreshStateForTests } from "../../shared/workspace/use-active-file-refresh";

const issueCommandMocks = vi.hoisted(() => ({
  completeIssueClean: vi.fn(),
  completeIssueFlow: vi.fn(),
  completeIssueManual: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
  listIssues: vi.fn(),
  markIssueReview: vi.fn(),
  updateIssue: vi.fn(),
}));

const terminalCommandMocks = vi.hoisted(() => ({
  closeProjectTerminal: vi.fn(),
  createTemporaryProjectTerminal: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("./session-pane/agent-session-view", () => ({
  AgentSessionView: ({
    isActive,
    sessionId,
  }: {
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "aria-label": "Agent session message stream",
      "data-active": String(isActive),
      "data-session-id": String(sessionId),
      "data-testid": "agent-session-view",
    }),
}));

vi.mock("./session-pane/agent-tui-session-view", () => ({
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
      "aria-label": "Agent TUI session view",
      "data-active": String(isActive),
      "data-agent-type": agentType ?? "",
      "data-session-id": String(sessionId),
      "data-testid": "agent-tui-session-view",
    }),
}));

vi.mock("../terminals/project-terminal", () => ({
  ProjectTerminal: ({
    projectId,
    sessionId,
  }: {
    projectId: number;
    sessionId: number;
  }) =>
    createElement(
      "div",
      {
        "data-testid": `inline-project-terminal:${projectId}:${sessionId}`,
      },
      `terminal ${sessionId}`,
    ),
}));

vi.mock("./agent-session-commands", () => ({
  deleteAgentSession: vi.fn(),
  injectAgentSessionPrompt: vi.fn(),
  listAgentSessions: vi.fn(),
  openOriginalAgentSession: vi.fn(),
  readAgentSessionTerminal: vi
    .fn()
    .mockResolvedValue({ snapshot: "", isActive: false }),
  resumeAgentSession: vi.fn(),
  setAgentSessionAttention: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
  sendAgentMessage: vi.fn(),
}));

vi.mock("../../shared/commands/clipboard-commands", () => ({
  writeClipboardText: vi.fn(),
}));

vi.mock("./session-workspace/session-workspace-commands", () => ({
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi
    .fn()
    .mockResolvedValue({ signature: "changes", files: [] }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "commits",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi
    .fn()
    .mockResolvedValue({ signature: "tree", nodes: [] }),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock("../issues/issue-commands", () => issueCommandMocks);
vi.mock("../terminals/project-terminal-commands", () => terminalCommandMocks);

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const openOriginalAgentSessionMock = vi.mocked(openOriginalAgentSession);
const writeClipboardTextMock = vi.mocked(writeClipboardText);

describe("AgentsActivity Session info ID copy and open original session tab", () => {
  beforeEach(() => {
    listAgentSessionsMock.mockReset();
    openOriginalAgentSessionMock.mockReset();
    writeClipboardTextMock.mockReset();
    writeClipboardTextMock.mockResolvedValue(undefined);
    terminalCommandMocks.closeProjectTerminal.mockReset();
    terminalCommandMocks.closeProjectTerminal.mockResolvedValue(undefined);
    issueCommandMocks.listIssues.mockReset();
    issueCommandMocks.listIssues.mockResolvedValue({
      issues: defaultAgentsActivityIssues(),
    });
  });

  afterEach(() => {
    clearSessionToolTabsCacheForTest();
    clearSessionWorkspaceCacheForTest();
    resetActiveFileRefreshStateForTests();
  });

  it("copies Agent session ID via writeClipboardText and opens, refocuses, closes, and reopens original session terminal tab while preserving archive view", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [agentsActivityCompletedSession()],
    });
    openOriginalAgentSessionMock
      .mockResolvedValueOnce({
        terminalSessionId: -91,
        name: "Codex",
        workingDir: "/tmp/repo",
        launchCommand: "codex resume codex-thread-99",
        usedFallbackDir: false,
      })
      .mockResolvedValueOnce({
        terminalSessionId: -92,
        name: "Codex",
        workingDir: "/tmp/repo",
        launchCommand: "codex resume codex-thread-99",
        usedFallbackDir: false,
      });

    render(<AgentsActivity activeSessionId={301} projectId={1} />);

    await screen.findByRole("heading", { name: "#20 Existing issue" });
    const archivePane = screen
      .getByLabelText("Completed issue archive")
      .closest(".session-workspace-tabs__pane");
    expect(archivePane).not.toHaveAttribute("hidden");

    await user.click(
      screen.getByRole("button", { name: "Open session side panel" }),
    );
    const panel = await screen.findByRole("complementary", {
      name: "Session side panel",
    });
    await within(panel).findByText("Existing description");

    expect(within(panel).getByText("Agent session ID")).toBeInTheDocument();
    expect(within(panel).getByText("codex-thread-99")).toBeInTheDocument();
    await user.click(
      within(panel).getByRole("button", { name: "Copy Agent session ID" }),
    );
    expect(writeClipboardTextMock).toHaveBeenCalledWith("codex-thread-99");
    expect(within(panel).getByText("Copied")).toBeInTheDocument();

    await user.click(
      within(panel).getByRole("button", { name: "Open original session" }),
    );

    await waitFor(() => {
      expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(1);
      expect(openOriginalAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 301,
      });
    });

    const originalTab = await screen.findByRole("tab", {
      name: "Codex · Original session",
    });
    expect(originalTab).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByTestId("inline-project-terminal:1:-91"),
    ).toBeInTheDocument();

    // 原「会话」归档 Tab 仍保留在 DOM（仅 hidden 隐藏，未卸载或覆盖）
    const sessionTab = screen.getByRole("tab", { name: "Session" });
    expect(sessionTab).toBeInTheDocument();
    expect(archivePane).toBeInTheDocument();
    expect(archivePane).toHaveAttribute("hidden");

    // 切回「会话」归档 Tab 后再次点击「打开原始会话」，直接聚焦既有 Tab，不重发请求
    await user.click(sessionTab);
    expect(sessionTab).toHaveAttribute("aria-selected", "true");
    expect(archivePane).not.toHaveAttribute("hidden");

    await user.click(
      within(panel).getByRole("button", { name: "Open original session" }),
    );
    expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(1);
    expect(originalTab).toHaveAttribute("aria-selected", "true");
    expect(archivePane).toHaveAttribute("hidden");

    // 关闭该终端 Tab 调用 closeProjectTerminal，关闭后再次点击可重新拉起
    await user.click(
      screen.getByRole("button", { name: "Close Codex · Original session" }),
    );
    await waitFor(() => {
      expect(terminalCommandMocks.closeProjectTerminal).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: -91,
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: "Codex · Original session" }),
      ).not.toBeInTheDocument();
    });
    expect(sessionTab).toHaveAttribute("aria-selected", "true");
    expect(archivePane).not.toHaveAttribute("hidden");

    await user.click(
      within(panel).getByRole("button", { name: "Open original session" }),
    );
    await waitFor(() => {
      expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByTestId("inline-project-terminal:1:-92"),
    ).toBeInTheDocument();
  });

  it("disables Open original session button while request is pending and avoids duplicate calls", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    const pending =
      deferred<Awaited<ReturnType<typeof openOriginalAgentSession>>>();
    openOriginalAgentSessionMock.mockReturnValueOnce(pending.promise);
    listAgentSessionsMock.mockResolvedValue({
      sessions: [agentsActivityCompletedSession()],
    });

    render(<AgentsActivity activeSessionId={301} projectId={1} />);
    await screen.findByRole("heading", { name: "#20 Existing issue" });

    await user.click(
      screen.getByRole("button", { name: "Open session side panel" }),
    );
    const panel = await screen.findByRole("complementary", {
      name: "Session side panel",
    });
    await within(panel).findByText("Existing description");

    const openButton = within(panel).getByRole("button", {
      name: "Open original session",
    });
    await user.click(openButton);

    expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(1);
    expect(openButton).toBeDisabled();

    pending.resolve({
      terminalSessionId: -93,
      name: "Codex",
      workingDir: "/tmp/repo",
      launchCommand: "codex resume codex-thread-99",
      usedFallbackDir: false,
    });

    expect(
      await screen.findByRole("tab", { name: "Codex · Original session" }),
    ).toBeInTheDocument();
    expect(openButton).toBeEnabled();
  });

  it("shows AlertDialog without inserting an empty tab when openOriginalAgentSession rejects", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    openOriginalAgentSessionMock.mockRejectedValueOnce(
      new Error("Original workspace directory is missing."),
    );
    listAgentSessionsMock.mockResolvedValue({
      sessions: [agentsActivityCompletedSession()],
    });

    render(<AgentsActivity activeSessionId={301} projectId={1} />);
    await screen.findByRole("heading", { name: "#20 Existing issue" });

    await user.click(
      screen.getByRole("button", { name: "Open session side panel" }),
    );
    const panel = await screen.findByRole("complementary", {
      name: "Session side panel",
    });
    await within(panel).findByText("Existing description");

    await user.click(
      within(panel).getByRole("button", { name: "Open original session" }),
    );

    const alertDialog = await screen.findByRole("dialog", {
      name: "Original workspace directory is missing.",
    });
    expect(
      alertDialog.querySelector('[data-slot="alert-dialog-icon"]'),
    ).toHaveAttribute("data-type", "error");
    expect(
      within(alertDialog).getByText("Original workspace directory is missing."),
    ).toBeInTheDocument();

    await user.click(within(alertDialog).getByRole("button", { name: "OK" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(
      screen.queryByRole("tab", { name: /Original session/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Session" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByLabelText("Completed issue archive"),
    ).toBeInTheDocument();
  });

  it("hides Open original session for running session and shows disabled hint when completed session is unavailable", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        agentsActivityRunningSession(301, "Existing issue"),
        agentsActivityCompletedSession({
          sessionId: 302,
          number: 21,
          issueId: 21,
          issueNumber: 21,
          issueTitle: "Running issue",
          agentType: "grok",
          providerSessionId: "grok-1",
          originalSessionUnavailableReason:
            "workspace_missing_unsupported_agent",
        }),
      ],
    });

    render(<AgentsActivity activeSessionId={301} projectId={1} />);
    await screen.findByRole("heading", { name: "#20 Existing issue" });

    await user.click(
      screen.getByRole("button", { name: "Open session side panel" }),
    );
    const panel = await screen.findByRole("complementary", {
      name: "Session side panel",
    });
    await within(panel).findByText("Existing description");
    expect(within(panel).getByText("Agent session ID")).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: "Open original session" }),
    ).not.toBeInTheDocument();

    const sessionList = await findSessionList();
    await user.click(getSessionRowByIssue(sessionList, 21, "Running issue"));
    await within(panel).findByText("Running description");

    const openButton = within(panel).getByRole("button", {
      name: "Open original session",
    });
    expect(openButton).toBeDisabled();
    expect(
      within(panel).getByText(
        "The original workspace directory no longer exists, and this agent cannot resume in the project directory.",
      ),
    ).toBeInTheDocument();
  });
});
