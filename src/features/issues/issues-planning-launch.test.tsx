import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { listSavedAgentSkills } from "../../shared/agent-skills/managed-skill-commands";
import { listAgentProfiles } from "../../shared/commands/agent-profile-commands";
import { listAgentTeams } from "../../shared/commands/agent-team-commands";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  type IssueRecord,
} from "./issue-commands";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

const crossMocks = vi.hoisted(() => ({
  getProjectIssueSourceSettings: vi.fn(),
  listProjectLabels: vi.fn(),
  listAgentProfileModels: vi.fn(),
  listAgentSessions: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
  };
});
vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: crossMocks.getProjectIssueSourceSettings,
}));
vi.mock("../settings/settings-commands", () => ({
  listProjectLabels: crossMocks.listProjectLabels,
}));
vi.mock("../agents/agent-session-commands", () => ({
  listAgentProfileModels: crossMocks.listAgentProfileModels,
  listAgentSessions: crossMocks.listAgentSessions,
  resumeAgentSession: vi.fn(),
}));
vi.mock("../../shared/commands/agent-profile-commands", () => ({
  listAgentProfiles: vi.fn(),
}));
vi.mock("../../shared/agent-skills/managed-skill-commands", () => ({
  listSavedAgentSkills: vi.fn(),
}));
vi.mock("../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn(),
}));
vi.mock("../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn(),
}));

function makePlanningIssue(): IssueRecord {
  return {
    id: 201,
    number: 42,
    projectId: 1,
    title: "规划中任务",
    description: "",
    attachments: [],
    labels: [],
    status: "planning",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    statusChangedAt: 1_700_000_000_000,
    parentIssueId: null,
    stage: 0,
  };
}

describe("IssuesActivity planning 启动与 projectDefaultWorkflowId 透传隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetIssuePageStateCacheForTests();
    crossMocks.getProjectIssueSourceSettings.mockResolvedValue({
      issueSourceMode: "local",
      connection: {
        provider: null,
        owner: "",
        repo: "",
        tokenConfigured: false,
      },
      autoSyncEnabled: false,
      syncIntervalMinutes: 15,
      lastSyncedAt: null,
      lastSyncError: null,
    });
    crossMocks.listProjectLabels.mockResolvedValue({ labels: [] });
    crossMocks.listAgentSessions.mockResolvedValue({ sessions: [] });
    crossMocks.listAgentProfileModels.mockResolvedValue({
      models: [],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: false,
        supportsModelSwitching: false,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
    });
    vi.mocked(getProjectGitBranches).mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
    });
    vi.mocked(getIssueWorktreeStatus).mockResolvedValue({
      exists: false,
      branchName: null,
      worktreePath: null,
      isDirty: false,
    } as never);
    vi.mocked(listIssues).mockResolvedValue({
      issues: [makePlanningIssue()],
      statusTotals: {
        planning: 1,
        backlog: 0,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    vi.mocked(listAgentProfiles).mockResolvedValue({
      profiles: [
        {
          id: 1,
          name: "Codex",
          agentType: "codex",
          scope: "project",
          projectId: 1,
          displayMode: "json",
          command: "codex",
          mode: "",
          dangerous: false,
          defaultSkill: "",
          promptTemplate: "",
          del: 0,
          enabled: true,
          displayOrder: 0,
        },
      ],
    });
    vi.mocked(listSavedAgentSkills).mockResolvedValue({ skills: [] });
    vi.mocked(listWorkflowDefinitions).mockResolvedValue({
      workflows: [
        {
          id: 10,
          name: "标准研发交付",
          defaultTeamId: 100,
          templateKey: null,
          isDefault: true,
          nodes: [],
          boundProjectNames: [],
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 20,
          name: "Bug 快速修复",
          defaultTeamId: 100,
          templateKey: null,
          isDefault: false,
          nodes: [],
          boundProjectNames: [],
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    });
    vi.mocked(listAgentTeams).mockResolvedValue({
      teams: [
        {
          id: 100,
          name: "默认开发小队",
          description: "",
          isDefault: true,
          enableLeader: true,
          leaderMemberId: null,
          maxDispatchRounds: 3,
          members: [],
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    });
  });

  it("planning 状态允许运行且省略/传入 projectDefaultWorkflowId 分别命中全局默认与项目默认工作流", async () => {
    const user = userEvent.setup();
    const first = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{
            issueId: 201,
            intent: "run",
          }}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #42" });
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "单 Agent" }),
      ).toHaveAttribute("aria-pressed", "true"),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    );
    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "工作流" }),
      ).toHaveTextContent("标准研发交付"),
    );

    first.unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectDefaultWorkflowId={20}
          projectId={1}
          requestedIssue={{
            issueId: 201,
            intent: "run",
          }}
        />
      </I18nProvider>,
    );

    const nextDialog = await screen.findByRole("dialog", {
      name: "启动执行 #42",
    });
    await waitFor(() =>
      expect(
        within(nextDialog).getByRole("button", { name: "单 Agent" }),
      ).toHaveAttribute("aria-pressed", "true"),
    );
    await user.click(
      within(nextDialog).getByRole("button", { name: "小队工作流" }),
    );
    await waitFor(() =>
      expect(
        within(nextDialog).getByRole("combobox", { name: "工作流" }),
      ).toHaveTextContent("Bug 快速修复"),
    );
  });
});
