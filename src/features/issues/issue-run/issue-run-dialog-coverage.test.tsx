import type { ComponentProps } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearAgentProfileModelsCache } from "../../../shared/agent-models/agent-profile-models-cache-store";
import { startWorkflowRun } from "../../../shared/commands/workflow-run-commands";
import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../test/select-helpers";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  startAgentSession,
} from "../issue-commands";
import { getIssueDetail } from "../issue-detail/issue-detail-commands";
import { resolveInitialTargetBranch } from "./issue-run-defaults";
import { IssueRunDialog } from "./issue-run-dialog";
import { LaunchWorkflowPanel } from "./launch-workflow-panel";

const {
  listAgentProfilesMock,
  listSavedAgentSkillsMock,
  listWorkflowDefinitionsMock,
  listAgentTeamsMock,
  listAgentSessionsMock,
  resumeAgentSessionMock,
  listAgentProfileModelsMock,
} = vi.hoisted(() => ({
  listAgentProfilesMock: vi.fn(),
  listSavedAgentSkillsMock: vi.fn(),
  listWorkflowDefinitionsMock: vi.fn(),
  listAgentTeamsMock: vi.fn(),
  listAgentSessionsMock: vi.fn(),
  resumeAgentSessionMock: vi.fn(),
  listAgentProfileModelsMock: vi.fn(),
}));

vi.mock("../../../shared/commands/workflow-run-commands", () => ({
  startWorkflowRun: vi.fn(),
}));
vi.mock("../../../shared/commands/agent-launch-preference-commands", () => ({
  getLastUsedAgentLaunch: vi.fn(),
}));
vi.mock("../issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../issue-commands")>();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    startAgentSession: vi.fn(),
  };
});
vi.mock("../issue-detail/issue-detail-commands", () => ({
  getIssueDetail: vi.fn(),
}));
vi.mock("../../../shared/commands/agent-profile-commands", () => ({
  listAgentProfiles: listAgentProfilesMock,
}));
vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSavedAgentSkills: listSavedAgentSkillsMock,
}));
vi.mock("../../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: listWorkflowDefinitionsMock,
}));
vi.mock("../../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: listAgentTeamsMock,
}));
vi.mock("../../agents/agent-session-commands", () => ({
  listAgentSessions: listAgentSessionsMock,
  resumeAgentSession: resumeAgentSessionMock,
  listAgentProfileModels: listAgentProfileModelsMock,
}));

const CODEX_PROFILE = {
  id: 101,
  name: "Codex",
  agentType: "codex" as const,
  scope: "project" as const,
  projectId: 1,
  displayMode: "json" as const,
  command: "codex",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 0,
};

const DISABLED_PROFILE = {
  ...CODEX_PROFILE,
  id: 100,
  name: "Disabled",
  enabled: false,
};

const BASE_ISSUE: ComponentProps<typeof IssueRunDialog>["issue"] = {
  id: 11,
  number: 7,
  title: "Coverage issue",
  description: "Verify edge branches",
  status: "backlog",
  linkedSessionId: null,
  linkedSessionAgentProfileId: null,
  labels: [],
  attachments: [],
};

const WORKFLOW_ISSUE: ComponentProps<typeof IssueRunDialog>["issue"] = {
  ...BASE_ISSUE,
  labels: [
    {
      id: 1,
      name: "wf",
      scope: "global",
      projectId: null,
      color: "#2563eb",
      workflowSkill: null,
      workflowIds: [10],
      skillIds: [],
    },
  ],
};

const TEAM_WITH_DISABLED_MEMBER = {
  id: 1,
  name: "Team Alpha",
  description: "",
  isDefault: true,
  enableLeader: false,
  leaderMemberId: null,
  maxDispatchRounds: 1,
  members: [
    {
      id: 11,
      teamId: 1,
      name: "Dev",
      abbr: "DEV",
      avatarColor: "#2563eb",
      summary: "",
      agentProfileId: DISABLED_PROFILE.id,
      defaultModel: null,
      toolPermission: "read_write" as const,
      instructions: "",
      sortOrder: 0,
      requiredSkillIds: [],
      availableSkillIds: [],
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  createdAt: 1,
  updatedAt: 1,
};

function makeWorkflow(
  id: number,
  name: string,
  nodes: Array<{
    id: string;
    name: string;
    nodeType: "interactive" | "agent" | "script";
    enabled: boolean;
    teamMemberId: number | null;
  }>,
) {
  return {
    id,
    name,
    defaultTeamId: 1,
    templateKey: "custom",
    isDefault: true,
    nodes: nodes.map((n) => ({
      ...n,
      optional: false,
      rejectToNodeId: null,
      maxReworks: 1,
      reportMode: "card" as const,
      instruction: "",
      modelOverride: null,
      requireConfirmAfter: false,
      command: "",
      timeoutSec: 60,
      approvalChecklist: "",
      subWorkflowId: null,
    })),
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("IssueRunDialog edge & keyboard coverage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getLastUsedAgentLaunch).mockResolvedValue({
      agentProfileId: null,
      modelId: null,
    });
    listAgentProfilesMock.mockImplementation(
      async ({ scope }: { scope: "project" | "global" }) => ({
        profiles: scope === "project" ? [DISABLED_PROFILE, CODEX_PROFILE] : [],
      }),
    );
    listSavedAgentSkillsMock.mockResolvedValue({ skills: [] });
    listWorkflowDefinitionsMock.mockResolvedValue({
      workflows: [
        makeWorkflow(10, "Empty Steps Flow", [
          {
            id: "off",
            name: "Off",
            nodeType: "agent",
            enabled: false,
            teamMemberId: 11,
          },
        ]),
      ],
    });
    listAgentTeamsMock.mockResolvedValue({
      teams: [TEAM_WITH_DISABLED_MEMBER],
    });
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    vi.mocked(getProjectGitBranches).mockResolvedValue({
      currentBranch: "",
      localBranches: ["develop"],
    });
    vi.mocked(getIssueWorktreeStatus).mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    vi.mocked(getIssueDetail).mockRejectedValue(new Error("none"));
    listAgentProfileModelsMock.mockRejectedValue(new Error("models err"));
    vi.mocked(startAgentSession).mockResolvedValue({
      issueId: BASE_ISSUE.id,
      sessionId: 901,
    });
  });

  it("handles empty workflow steps, Tab/Shift+Tab focus trap, backdrop click, and Escape key", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={1}
          onClose={onClose}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    expect(
      await within(dialog).findByText("暂无已启用步骤"),
    ).toBeInTheDocument();
    await selectShadcnOption(user, within(dialog), "开发模式", "工作树");
    expect(
      within(dialog).getByRole("combobox", { name: "目标分支" }),
    ).toHaveTextContent("develop");

    // Tab wrap from last focusable to first, Shift+Tab back to last
    const startBtn = within(dialog).getByRole("button", { name: "开始" });
    const closeBtn = within(dialog).getByRole("button", {
      name: "关闭运行弹窗",
    });
    startBtn.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(closeBtn).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(startBtn).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Enter" });

    // Escape closes dialog
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Backdrop mouseDown closes dialog
    const overlay = document.querySelector(".issue-dialog-overlay")!;
    fireEvent.mouseDown(overlay);
    expect(onClose).toHaveBeenCalledTimes(2);

    unmount();
    void user;
  });

  it("ignores Escape while starting and handles AGENT_SESSION_ALREADY_EXISTS without sessionId detail", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onStarted = vi.fn();
    vi.mocked(getProjectGitBranches).mockResolvedValueOnce({
      currentBranch: "main",
      localBranches: ["main"],
    });
    let resolveStart!: (value: never) => void;
    vi.mocked(startWorkflowRun).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve as (value: never) => void;
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={1}
          onClose={onClose}
          onStarted={onStarted}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    const startButton = within(dialog).getByRole("button", { name: "开始" });
    act(() => {
      fireEvent.click(startButton);
      fireEvent.click(startButton);
    });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(startWorkflowRun).toHaveBeenCalledTimes(1));

    resolveStart({
      run: { id: 77, issueId: BASE_ISSUE.id, anchorSessionId: 901 },
      nodes: [],
    } as never);
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));

    // Second launch: AGENT_SESSION_ALREADY_EXISTS with non-numeric sessionId
    vi.mocked(startWorkflowRun).mockRejectedValueOnce({
      code: "AGENT_SESSION_ALREADY_EXISTS",
      message: "exists",
      details: [{ "@type": "Other" }],
    });
    await user.click(within(dialog).getByRole("button", { name: "开始" }));
    await waitFor(() =>
      expect(onStarted).toHaveBeenCalledWith({
        issueId: BASE_ISSUE.id,
        sessionId: null,
      }),
    );
  });

  it("handles listAgentTeams failure, empty workflows, profile load failure, and unmount while loading", async () => {
    const user = userEvent.setup();
    listAgentTeamsMock.mockRejectedValueOnce(new Error("teams down"));
    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/teams down/);

    // Empty workflows + listAgentTeams both fail -> first error kept
    listWorkflowDefinitionsMock.mockRejectedValueOnce(new Error("wf first"));
    listAgentTeamsMock.mockRejectedValueOnce(new Error("team second"));
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...WORKFLOW_ISSUE, id: 12 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/wf first/);

    // Empty workflows without error -> falls back to direct, switch to workflow tab to verify empty state
    listWorkflowDefinitionsMock.mockResolvedValueOnce({ workflows: [] });
    listAgentTeamsMock.mockResolvedValueOnce({
      teams: [TEAM_WITH_DISABLED_MEMBER],
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...WORKFLOW_ISSUE, id: 13 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "小队工作流" }));
    expect(
      await screen.findByText(/暂无可用工作流或执行小队/),
    ).toBeInTheDocument();

    // listAgentProfiles rejection
    listAgentProfilesMock.mockRejectedValueOnce(new Error("profiles fail"));
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...BASE_ISSUE, id: 14 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("status", { name: "运行状态" }),
    ).toHaveTextContent("profiles fail");

    // Unmount while context load is pending, then resolve & reject safely
    let resolvePending!: (val: { profiles: [] }) => void;
    listAgentProfilesMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...BASE_ISSUE, id: 15 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    unmount();
    resolvePending({ profiles: [] });

    let rejectPending!: (err: Error) => void;
    listAgentProfilesMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectPending = reject;
        }),
    );
    const secondMount = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...BASE_ISSUE, id: 16 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    secondMount.unmount();
    rejectPending(new Error("late fail"));

    expect(
      resolveInitialTargetBranch({ currentBranch: "", localBranches: [] }),
    ).toBe("");
  });

  it("handles advanced model cache, skill without summary fallback, and current_branch reopen", async () => {
    const user = userEvent.setup();
    listWorkflowDefinitionsMock.mockResolvedValue({
      workflows: [
        makeWorkflow(10, "AI Flow", [
          {
            id: "step-1",
            name: "Step One",
            nodeType: "agent",
            enabled: true,
            teamMemberId: 11,
          },
        ]),
      ],
    });
    listSavedAgentSkillsMock.mockResolvedValue({
      skills: [
        {
          id: 5,
          name: "no-summary-skill",
          scope: "global",
          projectId: null,
          skillPaths: [],
          sourceKind: "managed",
          sourceOrigin: "git",
          sourceUrl: null,
          managedPath: "/skills/x",
          contentSha256: "abc",
          summary: "   ",
        },
      ],
    });
    vi.mocked(getProjectGitBranches).mockResolvedValue({
      currentBranch: "feature/x",
      localBranches: ["feature/x"],
    });
    resumeAgentSessionMock.mockResolvedValue({});

    listAgentProfileModelsMock.mockResolvedValue({
      models: [
        { modelId: "m-one", isDefault: true, supportedReasoningEfforts: [] },
        { modelId: "m-two", isDefault: false, supportedReasoningEfforts: [] },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: true,
        supportsTuiResume: true,
      },
    });

    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{
            ...BASE_ISSUE,
            labels: [
              {
                id: 1,
                name: "lbl",
                scope: "global",
                projectId: null,
                color: "#000",
                workflowSkill: null,
                workflowIds: [],
                skillIds: [5],
              },
            ],
          }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await user.click(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    );
    const advToggle = await within(dialog).findByRole("button", {
      name: /高级配置 · 分阶段智能体与模型/,
    });
    listAgentProfileModelsMock.mockClear();
    await user.click(advToggle);
    await waitFor(() =>
      expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1),
    );
    // Re-toggle does not duplicate call
    await user.click(advToggle);
    await user.click(advToggle);
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);

    // Switch to direct mode to verify selected skill without rendering summary bar
    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "执行技能" }),
      ).toHaveTextContent("no-summary-skill");
    });
    expect(
      within(dialog).queryByTestId("launch-direct-skill-summary"),
    ).toBeNull();

    // Reopen completed issue with null linkedSessionAgentProfileId in current_branch mode
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{
            ...BASE_ISSUE,
            id: 99,
            status: "completed",
            linkedSessionId: 88,
            linkedSessionAgentProfileId: null,
          }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    const reopenDialog = await screen.findByRole("dialog", {
      name: "启动执行 #7",
    });
    await waitFor(() =>
      expect(
        within(reopenDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(reopenDialog).getByRole("button", { name: "开始" }),
    );
    await waitFor(() =>
      expect(resumeAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 88,
        reopenCompleted: true,
        workspaceBranch: null,
      }),
    );
    unmount();

    // Covers empty profiles in advanced panel + wireModel + unmounted model resolve/reject
    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    listWorkflowDefinitionsMock.mockResolvedValue({
      workflows: [
        makeWorkflow(10, "Empty Profiles AI Flow", [
          {
            id: "step-1",
            name: "Step One",
            nodeType: "agent",
            enabled: true,
            teamMemberId: null,
          },
        ]),
      ],
    });
    const emptyProfilesMount = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...WORKFLOW_ISSUE, id: 201 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    const emptyAdv = await screen.findByRole("button", {
      name: /高级配置 · 分阶段智能体与模型/,
    });
    await user.click(emptyAdv);
    emptyProfilesMount.unmount();

    listAgentProfilesMock.mockImplementation(
      async ({ scope }: { scope: "project" | "global" }) => ({
        profiles: scope === "project" ? [CODEX_PROFILE] : [],
      }),
    );
    let resolveModel!: (v: unknown) => void;
    let rejectModel!: (e: Error) => void;
    listAgentProfileModelsMock.mockResolvedValue({
      models: [
        {
          modelId: "m-one",
          wireModel: "wire-one",
          displayName: "Display One",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "m-two",
          wireModel: "",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: true,
        supportsTuiResume: true,
      },
    });
    const wireMount = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...WORKFLOW_ISSUE, id: 202 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    const wireAdv = await screen.findByRole("button", {
      name: /高级配置 · 分阶段智能体与模型/,
    });
    await user.click(wireAdv);
    const modelCombo = await screen.findByRole("combobox", {
      name: "Step One 模型",
    });
    await waitFor(() => expect(modelCombo).toHaveTextContent("Display One"));
    expect(modelCombo).toHaveAttribute("title", "m-one");
    await user.click(modelCombo);
    const displayOption = await screen.findByRole("option", {
      name: "Display One",
    });
    expect(displayOption).toHaveAttribute("title", "m-one");
    wireMount.unmount();

    // Unmount while advanced model fetch is pending, resolve + reject late
    listAgentProfileModelsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveModel = resolve;
        }),
    );
    const lateResolveMount = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...WORKFLOW_ISSUE, id: 203 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", {
        name: /高级配置 · 分阶段智能体与模型/,
      }),
    );
    lateResolveMount.unmount();
    resolveModel({ models: [], isReadOnly: false, capabilities: {} });

    listAgentProfileModelsMock.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectModel = reject;
        }),
    );
    const lateRejectMount = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{ ...WORKFLOW_ISSUE, id: 204 }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", {
        name: /高级配置 · 分阶段智能体与模型/,
      }),
    );
    lateRejectMount.unmount();
    rejectModel(new Error("late model err"));
  });

  it("LaunchWorkflowPanel 在 teams 非空但 selectedTeamId 缺失（selectedTeam === null）时展开高级配置安全回退默认智能体", async () => {
    const user = userEvent.setup();
    const ensureModels = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <LaunchWorkflowPanel
          workflows={[
            makeWorkflow(10, "Orphan Team Flow", [
              {
                id: "step-1",
                name: "Step One",
                nodeType: "agent",
                enabled: true,
                teamMemberId: 11,
              },
            ]),
          ]}
          recommendedWorkflowIds={[]}
          teams={[TEAM_WITH_DISABLED_MEMBER]}
          profiles={[CODEX_PROFILE]}
          selectedWorkflowId={10}
          selectedTeamId={999}
          overrides={{}}
          modelsByProfileId={{}}
          isLoading={false}
          disabled={false}
          workflowError={null}
          onSelectWorkflow={vi.fn()}
          onSelectTeam={vi.fn()}
          onUpdateNodeOverride={vi.fn()}
          onResetOverrides={vi.fn()}
          onEnsureProfileModels={ensureModels}
        />
      </I18nProvider>,
    );

    const advToggle = screen.getByRole("button", {
      name: /高级配置 · 分阶段智能体与模型/,
    });
    await user.click(advToggle);

    expect(
      screen.getByRole("combobox", { name: "Step One 智能体" }),
    ).toHaveTextContent("Codex");
    expect(ensureModels).toHaveBeenCalledWith(CODEX_PROFILE.id);
  });

  it("listAgentProfileModels 首次 reject 失败后再次触发同一 profile 可重新拉取，且切换 projectId 清空旧缓存并忽略过期响应", async () => {
    const user = userEvent.setup();
    listWorkflowDefinitionsMock.mockResolvedValue({
      workflows: [
        makeWorkflow(10, "Retry Flow", [
          {
            id: "step-1",
            name: "Step One",
            nodeType: "agent",
            enabled: true,
            teamMemberId: 11,
          },
        ]),
      ],
    });
    listAgentProfilesMock.mockImplementation(
      async ({ scope }: { scope: "project" | "global" }) => ({
        profiles: scope === "project" ? [CODEX_PROFILE] : [],
      }),
    );

    const modelsPayloadP1 = {
      models: [
        { modelId: "p1-a", isDefault: true, supportedReasoningEfforts: [] },
        { modelId: "p1-b", isDefault: false, supportedReasoningEfforts: [] },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: true,
        supportsTuiResume: true,
      },
    };
    const modelsPayloadP2 = {
      models: [
        { modelId: "p2-a", isDefault: true, supportedReasoningEfforts: [] },
        { modelId: "p2-b", isDefault: false, supportedReasoningEfforts: [] },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: true,
        supportsTuiResume: true,
      },
    };

    vi.mocked(getProjectGitBranches).mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
    });
    listAgentProfileModelsMock.mockResolvedValue(modelsPayloadP1);

    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    const advToggle = within(dialog).getByRole("button", {
      name: /高级配置 · 分阶段智能体与模型/,
    });

    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    clearAgentProfileModelsCache();
    listAgentProfileModelsMock.mockClear();
    listAgentProfileModelsMock
      .mockRejectedValueOnce(new Error("transient failure"))
      .mockResolvedValueOnce(modelsPayloadP1);

    await user.click(advToggle);
    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "Step One 智能体" }),
      ).toHaveTextContent("Codex"),
    );
    // 首次失败时无可选模型，重新收起再展开可重新发起请求并加载成功
    expect(
      within(dialog).queryByRole("combobox", { name: "Step One 模型" }),
    ).toBeNull();
    await user.click(advToggle);
    await user.click(advToggle);

    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "Step One 模型" }),
      ).toHaveTextContent("p1-a"),
    );
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(2);

    // 切换 step 覆写使其存在自定义模型选择，再切换 projectId 到 2 验证旧缓存与选择态被清空
    await selectShadcnOption(user, within(dialog), "Step One 模型", "p1-b");
    expect(advToggle).toHaveTextContent("已自定义 1 项");

    listAgentProfileModelsMock.mockResolvedValue(modelsPayloadP2);

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={2}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(advToggle).toHaveTextContent("默认继承小队");
      expect(
        within(dialog).getByRole("combobox", { name: "Step One 模型" }),
      ).toHaveTextContent("p2-a");
    });

    // 在 projectId=2 仍挂载时，从 projectId=3 挂起一次请求再切回 projectId=2，确保过时请求晚到被忽略
    let resolveStaleP3!: (value: typeof modelsPayloadP1) => void;
    listAgentProfileModelsMock.mockImplementation(async ({ projectId }) => {
      if (projectId === 3) {
        return new Promise((resolve) => {
          resolveStaleP3 = resolve;
        });
      }
      return modelsPayloadP2;
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={3}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      // 全局共享持久化缓存按 profile 复用：切换项目时 0ms 保留共享缓存并向新项目重新发起拉取
      expect(
        within(dialog).getByRole("combobox", { name: "Step One 模型" }),
      ).toHaveTextContent("p2-a");
      expect(listAgentProfileModelsMock).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 3 }),
      );
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={2}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "Step One 模型" }),
      ).toHaveTextContent("p2-a"),
    );

    resolveStaleP3(modelsPayloadP1);
    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "Step One 模型" }),
      ).toHaveTextContent("p2-a"),
    );

    // 收起高级配置后切换 projectId=4，触发不经子组件 effect 的缓存清空分支
    await user.click(advToggle);
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={WORKFLOW_ISSUE}
          projectId={4}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(advToggle);
    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "Step One 模型" }),
      ).toHaveTextContent("p2-a"),
    );
    expect(listAgentProfileModelsMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 4 }),
    );
    unmount();
  });
});
