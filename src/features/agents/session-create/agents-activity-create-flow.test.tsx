import { createElement } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  listAgentProfileModels,
  listAgentSessions,
  startStandaloneAgentSession,
} from "../agent-session-commands";
import { AgentsActivity } from "../agents-activity";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
} from "./standalone-session-commands";
import { resetStandaloneCreatePreferencesForTests } from "./standalone-session-preferences";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("../session-pane/agent-session-view", () => ({
  AgentSessionView: () =>
    createElement("div", { "data-testid": "agent-session-view" }),
}));

vi.mock("../session-pane/agent-tui-session-view", () => ({
  AgentTuiSessionView: () =>
    createElement("div", { "data-testid": "agent-tui-session-view" }),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentSessions: vi.fn(),
    listAgentProfileModels: vi.fn(),
    startStandaloneAgentSession: vi.fn(),
  };
});

vi.mock("./standalone-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./standalone-session-commands")>();
  return {
    ...actual,
    listVisibleEnabledAgentProfiles: vi.fn(),
    getLaunchProjectGitBranches: vi.fn(),
  };
});

const listSessionsMock = vi.mocked(listAgentSessions);
const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listModelsMock = vi.mocked(listAgentProfileModels);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);

describe("AgentsActivity standalone session creation flow", () => {
  beforeEach(() => {
    resetStandaloneCreatePreferencesForTests();
    listSessionsMock.mockReset();
    listProfilesMock.mockReset();
    getBranchesMock.mockReset();
    listModelsMock.mockReset();
    startStandaloneMock.mockReset();

    listSessionsMock.mockResolvedValue({ sessions: [] });
    getBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop"],
    });
    listModelsMock.mockResolvedValue({
      models: [
        { modelId: "gpt-5.5", isDefault: true, supportedReasoningEfforts: [] },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenAI",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: true,
      },
    });
  });

  it("shows confirmation guiding to Settings when no enabled agent exists", async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();
    listProfilesMock.mockResolvedValue([]);

    render(
      <I18nProvider fixedLocale="zh">
        <AgentsActivity
          activeSessionId={null}
          onOpenProjectSettings={onOpenProjectSettings}
          projectId={1}
        />
      </I18nProvider>,
    );

    const newButton = await screen.findByRole("button", { name: "新建会话" });
    await user.click(newButton);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("没有可用的智能体");
    await user.click(within(dialog).getByRole("button", { name: "前往设置" }));

    expect(onOpenProjectSettings).toHaveBeenCalledTimes(1);
  });

  it("opens SessionCreateDialog when enabled agent exists, refreshes and selects new session on submit", async () => {
    const user = userEvent.setup();
    const onSelectSession = vi.fn();
    listProfilesMock.mockResolvedValue([
      {
        id: 101,
        name: "Codex Main",
        agentType: "codex",
        scope: "global",
        projectId: null,
        displayMode: "json",
        enabled: true,
        displayOrder: 0,
      },
    ]);
    startStandaloneMock.mockResolvedValue({ sessionId: 901 });
    const createdSession = makeAgentSession({
      sessionId: 901,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "新会话",
    });
    listSessionsMock
      .mockResolvedValueOnce({ sessions: [] })
      .mockResolvedValueOnce({ sessions: [createdSession] });

    render(
      <I18nProvider fixedLocale="zh">
        <AgentsActivity
          activeSessionId={null}
          onSelectSession={onSelectSession}
          projectId={1}
        />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "新建会话" }));

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: 101,
        workspaceMode: "worktree",
        targetBranch: "main",
        requestId: expect.any(String),
      });
    });
    await waitFor(() => {
      expect(onSelectSession).toHaveBeenCalledWith(901);
    });
    expect(
      screen.queryByRole("dialog", { name: "新建独立会话" }),
    ).not.toBeInTheDocument();
  });
});
