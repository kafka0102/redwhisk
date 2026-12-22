import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import type { SingleWindowCompletionPromptsRenderProps } from "../../features/agents/single-window/single-window-sessions-pane";
import {
  getProjectIcon,
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getUpdateStatus } from "../../shared/commands/app-update-commands";
import { listWorkflowRuns } from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

type RenderCompletionPromptsFn = (
  props: SingleWindowCompletionPromptsRenderProps,
) => ReactNode;

const sessionsPaneCapture = vi.hoisted(() => ({
  renderCompletionPrompts: undefined as RenderCompletionPromptsFn | undefined,
}));

const sessionFixtureState = vi.hoisted(() => ({
  sessions: [] as AgentSessionListItem[],
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => false,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    requestUserAttention: vi.fn().mockResolvedValue(undefined),
  }),
  UserAttentionType: {
    Critical: "critical",
    Informational: "informational",
  },
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn().mockResolvedValue(false),
  removeActive: vi.fn(),
  requestPermission: vi.fn().mockResolvedValue("default"),
  sendNotification: vi.fn(),
}));

vi.mock("../../shared/audio/notification-sound", () => ({
  playNotificationSound: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

vi.mock("../../shared/commands/app-update-commands", () => ({
  UPDATE_PROMPT_CHANGED_EVENT: "update-prompt-changed",
  dismissUpdatePrompt: vi.fn(),
  getUpdateStatus: vi.fn(),
}));

vi.mock("../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<typeof import("../../shared/commands/workflow-run-commands")>();
  return {
    ...actual,
    listWorkflowRuns: vi.fn().mockResolvedValue({ runs: [] }),
  };
});

vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  readAgentTimeline: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));

vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn().mockResolvedValue({ issues: [] }),
  };
});

vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn().mockResolvedValue({
    terminals: [],
    shellFailures: [],
  }),
}));

vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: () => <div data-testid="mock-issues-view" />,
}));

vi.mock("../../features/agents/single-window/single-window-draft-view", () => ({
  SingleWindowDraftView: () => <div data-testid="mock-draft-view" />,
}));

vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: (props: {
      renderCompletionPrompts?: RenderCompletionPromptsFn;
    }) => {
      sessionsPaneCapture.renderCompletionPrompts =
        props.renderCompletionPrompts;
      return <div data-testid="mock-sessions-pane" />;
    },
  }),
);

vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => <div data-testid="mock-unified-settings" />,
}));

vi.mock("../../features/studio/studio-activity", () => ({
  StudioActivity: () => <div data-testid="mock-studio-activity" />,
}));

describe("SingleWindowWorkbenchApp renderCompletionPrompts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionsPaneCapture.renderCompletionPrompts = undefined;
    sessionFixtureState.sessions = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "alpha-repo",
        title: "Alpha Session",
      }),
    ];
    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [makeSingleWindowProjectItem(1, "alpha-repo")],
    });
    vi.mocked(listAgentSessions).mockImplementation(async () => ({
      sessions: sessionFixtureState.sessions,
    }));
    vi.mocked(getProjectIcon).mockImplementation(async ({ projectId }) => ({
      projectId,
      dataUri: null,
    }));
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [] });
    vi.mocked(getUpdateStatus).mockResolvedValue({
      shouldShowPrompt: false,
      currentVersion: "0.0.23",
      hasUpdate: false,
      latestVersion: null,
      releaseUrl: null,
      ignoredVersion: null,
      snoozeUntil: null,
      checkedAt: null,
      errorCode: null,
    });
  });

  it("透传 remoteCloseRetry 与 onRemoteCloseRetryDecision 到 IssueCompletionPrompts 并支持 retry 与 skip", async () => {
    const user = userEvent.setup();
    const workbench = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    expect(await screen.findByTestId("mock-issues-view")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "执行" }));
    expect(await screen.findByTestId("mock-sessions-pane")).toBeInTheDocument();

    await waitFor(() => {
      expect(sessionsPaneCapture.renderCompletionPrompts).toBeTypeOf(
        "function",
      );
    });
    const renderCompletionPrompts =
      sessionsPaneCapture.renderCompletionPrompts!;
    workbench.unmount();

    const onRemoteCloseRetryDecision = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        {renderCompletionPrompts({
          dirty: null,
          closeout: null,
          onDirtyDecision: vi.fn(),
          onCloseoutDecision: vi.fn(),
          remoteCloseRetry: {
            attemptId: 1,
            reasonMessage: "远端关闭失败原因",
            detail: "502",
            failedTargets: ["GH #1"],
          },
          onRemoteCloseRetryDecision,
        })}
      </I18nProvider>,
    );

    const firstDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(firstDialog).toHaveTextContent("远端关闭失败原因");
    expect(firstDialog).toHaveTextContent("502");
    expect(firstDialog).toHaveTextContent("GH #1");
    const firstCheckbox = within(firstDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(firstCheckbox).toBeChecked();

    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));
    expect(onRemoteCloseRetryDecision).toHaveBeenCalledTimes(1);
    expect(onRemoteCloseRetryDecision).toHaveBeenNthCalledWith(1, "retry");

    rerender(
      <I18nProvider fixedLocale="zh">
        {renderCompletionPrompts({
          dirty: null,
          closeout: null,
          onDirtyDecision: vi.fn(),
          onCloseoutDecision: vi.fn(),
          remoteCloseRetry: {
            attemptId: 2,
            reasonMessage: "远端关闭失败原因",
            detail: "502",
            failedTargets: ["GH #1"],
          },
          onRemoteCloseRetryDecision,
        })}
      </I18nProvider>,
    );

    const secondDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    const secondCheckbox = within(secondDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(secondCheckbox).toBeChecked();
    await user.click(secondCheckbox);
    expect(secondCheckbox).not.toBeChecked();
    await user.click(
      within(secondDialog).getByRole("button", { name: "确认" }),
    );
    expect(onRemoteCloseRetryDecision).toHaveBeenCalledTimes(2);
    expect(onRemoteCloseRetryDecision).toHaveBeenNthCalledWith(2, "skip");
  });
});
