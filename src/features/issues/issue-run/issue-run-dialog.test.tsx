import type { ComponentProps } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { startWorkflowRun } from "../../../shared/commands/workflow-run-commands";
import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../../test/select-helpers";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  startAgentSession,
} from "../issue-commands";
import { getIssueDetail } from "../issue-detail/issue-detail-commands";
import { IssueRunDialog } from "./issue-run-dialog";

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

const getLastUsedLaunchMock = vi.mocked(getLastUsedAgentLaunch);
const startWorkflowRunMock = vi.mocked(startWorkflowRun);
const getBranchesMock = vi.mocked(getProjectGitBranches);
const getWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const startAgentSessionMock = vi.mocked(startAgentSession);
const getIssueDetailMock = vi.mocked(getIssueDetail);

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

const OPENCODE_PROFILE = {
  id: 102,
  name: "OpenCode",
  agentType: "opencode" as const,
  scope: "global" as const,
  projectId: null,
  displayMode: "tui" as const,
  command: "opencode",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 1,
};

const CLAUDE_PROFILE = {
  id: 103,
  name: "Claude",
  agentType: "claude" as const,
  scope: "global" as const,
  projectId: null,
  displayMode: "json" as const,
  command: "claude",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 2,
};

const BASE_ISSUE: ComponentProps<typeof IssueRunDialog>["issue"] = {
  id: 11,
  number: 7,
  title: "Remember launch",
  description: "Ensure IssueRunDialog applies global launch preference",
  status: "backlog",
  linkedSessionId: null,
  linkedSessionAgentProfileId: null,
  labels: [],
  attachments: [],
};

const DEFAULT_TEAMS = [
  {
    id: 1,
    name: "默认研发小队",
    description: "",
    isDefault: true,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 1,
    members: [
      {
        id: 11,
        teamId: 1,
        name: "实施工程师",
        abbr: "DEV",
        avatarColor: "#2563eb",
        summary: "",
        agentProfileId: OPENCODE_PROFILE.id,
        defaultModel: "opencode-default",
        toolPermission: "read_write" as const,
        instructions: "",
        sortOrder: 0,
        requiredSkillIds: [2],
        availableSkillIds: [1],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 2,
    name: "快速修复小队",
    description: "",
    isDefault: false,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 1,
    members: [
      {
        id: 21,
        teamId: 2,
        name: "Bug 猎手",
        abbr: "FIX",
        avatarColor: "#dc2626",
        summary: "",
        agentProfileId: CLAUDE_PROFILE.id,
        defaultModel: null,
        toolPermission: "read_write" as const,
        instructions: "",
        sortOrder: 0,
        requiredSkillIds: [],
        availableSkillIds: [1],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  },
];

function makeWorkflowNode(
  id: string,
  name: string,
  nodeType: "interactive" | "agent" | "script" | "approval",
  enabled = true,
  teamMemberId: number | null = 11,
  instruction = "",
) {
  return {
    id,
    name,
    nodeType,
    enabled,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card" as const,
    instruction,
    teamMemberId,
    modelOverride: null,
    requireConfirmAfter: false,
    command: "",
    timeoutSec: 60,
    approvalChecklist: "",
  };
}

const DEFAULT_WORKFLOWS = [
  {
    id: 10,
    name: "标准研发交付",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [
      makeWorkflowNode(
        "n-plan",
        "方案规划",
        "interactive",
        true,
        11,
        "先规划再实施",
      ),
      makeWorkflowNode("n-disabled", "已停用节点", "agent", false, 11),
      makeWorkflowNode("n-lint", "静态检查", "script", true, null),
    ],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 20,
    name: "Bug 快速修复",
    defaultTeamId: 2,
    templateKey: "bugfix",
    isDefault: false,
    nodes: [makeWorkflowNode("n-fix", "定位与修复", "agent", true, 21)],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 30,
    name: "纯脚本审批流",
    defaultTeamId: 1,
    templateKey: "script",
    isDefault: false,
    nodes: [makeWorkflowNode("n-check", "检查脚本", "script", true, null)],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
];

const SAVED_SKILLS = [
  {
    id: 1,
    name: "code-review",
    scope: "global" as const,
    projectId: null,
    skillPaths: [],
    sourceKind: "managed" as const,
    sourceOrigin: "git",
    sourceUrl: null,
    managedPath: "/skills/code-review",
    contentSha256: "abc",
    summary: "托管审查技能摘要内容",
  },
  {
    id: 2,
    name: "tdd-local",
    scope: "global" as const,
    projectId: null,
    skillPaths: [{ agentType: "codex" as const, path: "/local/tdd/SKILL.md" }],
    sourceKind: "local" as const,
    sourceOrigin: "local",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "本地 TDD 红绿重构技能",
  },
];

function makeModelsResult(
  models: Array<{ modelId: string; isDefault?: boolean }>,
) {
  return {
    models: models.map((item) => ({
      modelId: item.modelId,
      isDefault: item.isDefault ?? false,
      supportedReasoningEfforts: [],
    })),
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: true,
    },
  };
}

beforeEach(() => {
  getLastUsedLaunchMock.mockReset();
  getBranchesMock.mockReset();
  getWorktreeStatusMock.mockReset();
  startAgentSessionMock.mockReset();
  startWorkflowRunMock.mockReset();
  getIssueDetailMock.mockReset();
  listAgentProfilesMock.mockReset();
  listSavedAgentSkillsMock.mockReset();
  listWorkflowDefinitionsMock.mockReset();
  listAgentTeamsMock.mockReset();
  listAgentSessionsMock.mockReset();
  resumeAgentSessionMock.mockReset();
  listAgentProfileModelsMock.mockReset();

  getLastUsedLaunchMock.mockResolvedValue({
    agentProfileId: null,
    modelId: null,
  });
  listAgentProfilesMock.mockImplementation(
    async ({ scope }: { scope: "project" | "global" }) => ({
      profiles:
        scope === "project"
          ? [CODEX_PROFILE]
          : [OPENCODE_PROFILE, CLAUDE_PROFILE],
    }),
  );
  listSavedAgentSkillsMock.mockResolvedValue({ skills: [] });
  listWorkflowDefinitionsMock.mockResolvedValue({
    workflows: DEFAULT_WORKFLOWS,
  });
  listAgentTeamsMock.mockResolvedValue({ teams: DEFAULT_TEAMS });
  listAgentSessionsMock.mockResolvedValue({ sessions: [] });
  getBranchesMock.mockResolvedValue({
    currentBranch: "main",
    localBranches: ["main", "develop"],
  });
  getWorktreeStatusMock.mockResolvedValue({
    exists: false,
    canDelete: false,
    workspacePath: null,
    workspaceBranch: null,
  });
  getIssueDetailMock.mockRejectedValue(new Error("no detail"));
  listAgentProfileModelsMock.mockImplementation(
    async ({ agentProfileId }: { agentProfileId: number }) => {
      if (agentProfileId === OPENCODE_PROFILE.id) {
        return makeModelsResult([
          { modelId: "opencode-default", isDefault: true },
          { modelId: "opencode-paid", isDefault: false },
        ]);
      }
      return makeModelsResult([
        { modelId: "codex-default", isDefault: true },
        { modelId: "codex-alt", isDefault: false },
      ]);
    },
  );
  startAgentSessionMock.mockResolvedValue({
    issueId: BASE_ISSUE.id,
    sessionId: 901,
  });
  startWorkflowRunMock.mockResolvedValue({
    run: { id: 77, issueId: BASE_ISSUE.id, anchorSessionId: 901 },
    nodes: [],
  } as never);
});

describe("IssueRunDialog AC-8", () => {
  it("prioritizes global rememberedLaunch over recent issue session, and submits remembered model without UI change", async () => {
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        {
          sessionId: 50,
          issueId: 9,
          agentProfileId: CODEX_PROFILE.id,
          workspaceMode: "worktree",
          startedAt: 5000,
          lastActiveAt: 5000,
          closedAt: 6000,
        },
      ],
    });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体配置" }),
      ).toHaveTextContent("OpenCode");
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-paid");
    });

    expect(
      within(dialog).getByRole("status", { name: "运行状态" }),
    ).toBeEmptyDOMElement();

    await user.click(within(dialog).getByRole("button", { name: "开始" }));

    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          issueId: BASE_ISSUE.id,
          agentProfileId: OPENCODE_PROFILE.id,
          model: "opencode-paid",
        }),
      );
    });
  });

  it("falls back to recent issue session when remembered agent is unavailable, and falls back silently when model is missing", async () => {
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        {
          sessionId: 40,
          issueId: 8,
          agentProfileId: CODEX_PROFILE.id,
          workspaceMode: "current_branch",
          startedAt: 4000,
          closedAt: null,
        },
        {
          sessionId: 50,
          issueId: 9,
          agentProfileId: CLAUDE_PROFILE.id,
          workspaceMode: "worktree",
          startedAt: 5000,
          lastActiveAt: 7000,
          closedAt: null,
        },
        {
          sessionId: 51,
          issueId: 10,
          agentProfileId: OPENCODE_PROFILE.id,
          workspaceMode: "worktree",
          startedAt: 5000,
          lastActiveAt: 7000,
          closedAt: null,
        },
      ],
    });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: 999,
      modelId: "opencode-paid",
    });

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体配置" }),
      ).toHaveTextContent("OpenCode");
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-default");
    });

    unmount();

    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "deleted-model",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const nextDialog = await screen.findByRole("dialog", {
      name: "启动执行 #7",
    });
    await user.click(
      within(nextDialog).getByRole("button", { name: "单 Agent" }),
    );
    await waitFor(() => {
      expect(
        within(nextDialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-default");
    });
    expect(
      within(nextDialog).getByRole("status", { name: "运行状态" }),
    ).toBeEmptyDOMElement();

    await user.click(within(nextDialog).getByRole("button", { name: "开始" }));

    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledTimes(1);
    });
    expect(startAgentSessionMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("keeps completed issue locked to linkedSessionAgentProfileId despite rememberedLaunch", async () => {
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{
            ...BASE_ISSUE,
            status: "completed",
            linkedSessionId: 88,
            linkedSessionAgentProfileId: CODEX_PROFILE.id,
          }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    expect(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => {
      const agentSelect = within(dialog).getByRole("combobox", {
        name: "智能体配置",
      });
      expect(agentSelect).toHaveTextContent("Codex");
      expect(agentSelect).toBeDisabled();
    });
  });

  it("clears shouldSubmitModel when switching agent and does not re-apply remembered model when switching back", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-paid");
    });

    await openShadcnSelect(user, within(dialog), "智能体配置");
    await user.click(await screen.findByRole("option", { name: /Codex/ }));

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("codex-default");
    });

    await openShadcnSelect(user, within(dialog), "智能体配置");
    await user.click(await screen.findByRole("option", { name: /OpenCode/ }));

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-default");
    });

    await user.click(within(dialog).getByRole("button", { name: "开始" }));

    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledTimes(1);
    });
    expect(startAgentSessionMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("degrades silently when getLastUsedAgentLaunch rejects", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockRejectedValue(new Error("read failed"));

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体配置" }),
      ).toHaveTextContent("Codex");
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("codex-default");
    });
    expect(
      within(dialog).getByRole("status", { name: "运行状态" }),
    ).toBeEmptyDOMElement();
  });

  it("handles empty visible profiles gracefully without throwing", async () => {
    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("status", { name: "运行状态" }),
      ).toHaveTextContent("未找到可用于当前智能体类型的智能体配置。");
    });
    expect(within(dialog).getByRole("button", { name: "开始" })).toBeDisabled();
  });
});

describe("IssueRunDialog 智能双模式与标签推荐", () => {
  it("默认打开小队工作流模式、按标签推荐排序工作流并联动小队，支持折叠高级配置覆写、恢复默认与过渡启动", async () => {
    const user = userEvent.setup();
    const onStarted = vi.fn();
    listSavedAgentSkillsMock.mockResolvedValue({ skills: SAVED_SKILLS });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{
            ...BASE_ISSUE,
            status: "planning",
            labels: [
              {
                id: 1,
                name: "bug",
                scope: "global",
                projectId: null,
                color: "#ef4444",
                workflowSkill: null,
                workflowIds: [20],
                skillIds: [2],
              },
            ],
          }}
          projectId={1}
          projectDefaultWorkflowId={10}
          onClose={vi.fn()}
          onStarted={onStarted}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    expect(within(dialog).getByText("启动执行")).toBeInTheDocument();
    expect(within(dialog).getByText("#7")).toBeInTheDocument();

    const workflowTab = within(dialog).getByRole("button", {
      name: "小队工作流",
    });
    const directTab = within(dialog).getByRole("button", { name: "单 Agent" });
    expect(workflowTab).toHaveAttribute("aria-pressed", "true");
    expect(directTab).toHaveAttribute("aria-pressed", "false");

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "工作流" }),
      ).toHaveTextContent("Bug 快速修复");
      expect(
        within(dialog).getByRole("combobox", { name: "执行小队" }),
      ).toHaveTextContent("快速修复小队");
    });

    // 验证标签推荐排序与徽标
    await openShadcnSelect(user, within(dialog), "工作流");
    const wfOptions = await screen.findAllByRole("option");
    expect(wfOptions[0]).toHaveTextContent("Bug 快速修复");
    expect(wfOptions[0]).toHaveTextContent("标签推荐");
    await user.click(wfOptions[1]); // 切换到 "标准研发交付"

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "执行小队" }),
      ).toHaveTextContent("默认研发小队");
    });
    // 紧凑节点预览条仅含 enabled 节点
    expect(within(dialog).getByText("方案规划 → 静态检查")).toBeInTheDocument();

    // 默认折叠高级配置
    const advToggle = within(dialog).getByRole("button", {
      name: /高级配置 · 分阶段智能体与模型/,
    });
    expect(advToggle).toHaveAttribute("aria-expanded", "false");
    expect(advToggle).toHaveTextContent("默认继承小队");

    // 展开后覆写步骤智能体与模型
    await user.click(advToggle);
    expect(advToggle).toHaveAttribute("aria-expanded", "true");
    await selectShadcnOption(user, within(dialog), "方案规划 智能体", "Codex");
    expect(advToggle).toHaveTextContent("已自定义 1 项");

    await selectShadcnOption(
      user,
      within(dialog),
      "方案规划 模型",
      "codex-alt",
    );

    // 恢复默认清空覆写
    await user.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    expect(advToggle).toHaveTextContent("默认继承小队");

    // 再次覆写并切换小队验证清空 overrides
    await selectShadcnOption(user, within(dialog), "方案规划 智能体", "Codex");
    expect(advToggle).toHaveTextContent("已自定义 1 项");
    await selectShadcnOption(user, within(dialog), "执行小队", "快速修复小队");
    expect(advToggle).toHaveTextContent("默认继承小队");

    // 切回默认研发小队并覆写提交
    await selectShadcnOption(user, within(dialog), "执行小队", "默认研发小队");
    await selectShadcnOption(user, within(dialog), "方案规划 智能体", "Codex");
    await selectShadcnOption(
      user,
      within(dialog),
      "方案规划 模型",
      "codex-alt",
    );

    await user.click(within(dialog).getByRole("button", { name: "开始" }));
    await waitFor(() => {
      expect(startWorkflowRunMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          issueId: BASE_ISSUE.id,
          workflowId: 10,
          teamId: 1,
          overrides: [
            {
              nodeId: "n-plan",
              agentProfileId: CODEX_PROFILE.id,
              model: "codex-alt",
            },
          ],
          workspaceMode: "worktree",
        }),
      );
    });
    expect(onStarted).toHaveBeenCalledWith({
      issueId: BASE_ISSUE.id,
      sessionId: 901,
      runId: 77,
    });
  });

  it("projectDefaultWorkflowId 可选 prop 隔离：无标签命中时省略回退全局默认，传入则优先命中项目默认", async () => {
    const user = userEvent.setup();
    const workflowsWithNonDefaultProject = [
      { ...DEFAULT_WORKFLOWS[0], isDefault: true },
      { ...DEFAULT_WORKFLOWS[1], isDefault: false },
    ];
    listWorkflowDefinitionsMock.mockResolvedValue({
      workflows: workflowsWithNonDefaultProject,
    });

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "单 Agent" }),
      ).toHaveAttribute("aria-pressed", "true");
    });
    await user.click(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "工作流" }),
      ).toHaveTextContent("标准研发交付");
    });

    unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          projectDefaultWorkflowId={20}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const nextDialog = await screen.findByRole("dialog", {
      name: "启动执行 #7",
    });
    await waitFor(() => {
      expect(
        within(nextDialog).getByRole("button", { name: "单 Agent" }),
      ).toHaveAttribute("aria-pressed", "true");
    });
    await user.click(
      within(nextDialog).getByRole("button", { name: "小队工作流" }),
    );
    await waitFor(() => {
      expect(
        within(nextDialog).getByRole("combobox", { name: "工作流" }),
      ).toHaveTextContent("Bug 快速修复");
    });
  });

  it("纯非 AI 工作流在无可用智能体配置时仍可启动并直接调用 startWorkflowRun 返回 runId", async () => {
    const user = userEvent.setup();
    const onStarted = vi.fn();
    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    startWorkflowRunMock.mockResolvedValueOnce({
      run: { id: 55, issueId: BASE_ISSUE.id, anchorSessionId: null },
      nodes: [],
    } as never);

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{
            ...BASE_ISSUE,
            labels: [
              {
                id: 1,
                name: "quality",
                scope: "global",
                projectId: null,
                color: "#3b82f6",
                workflowSkill: null,
                workflowIds: [30],
                skillIds: [],
              },
            ],
          }}
          projectId={1}
          onClose={vi.fn()}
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
    await user.click(within(dialog).getByRole("button", { name: "开始" }));

    await waitFor(() =>
      expect(startWorkflowRunMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          issueId: BASE_ISSUE.id,
          workflowId: 30,
          teamId: 1,
        }),
      ),
    );
    expect(onStarted).toHaveBeenCalledWith({
      issueId: BASE_ISSUE.id,
      sessionId: null,
      runId: 55,
    });
  });

  it("纯脚本审批工作流不含 AI 节点时隐藏高级配置，单 Agent 支持技能排序、1 行摘要、skillIds 透传与不使用技能", async () => {
    const user = userEvent.setup();
    listSavedAgentSkillsMock.mockResolvedValue({ skills: SAVED_SKILLS });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{
            ...BASE_ISSUE,
            status: "planning",
            labels: [
              {
                id: 1,
                name: "quality",
                scope: "global",
                projectId: null,
                color: "#3b82f6",
                workflowSkill: "tdd-local",
                workflowIds: [30],
                skillIds: [1],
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
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "工作流" }),
      ).toHaveTextContent("纯脚本审批流");
    });
    expect(
      within(dialog).queryByRole("button", {
        name: /高级配置 · 分阶段智能体与模型/,
      }),
    ).toBeNull();

    // 切到单 Agent：标签 skillIds=[1] 排前且默认选中（忽略旧 workflowSkill）
    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "执行技能（可选）" }),
      ).toHaveTextContent("code-review");
    });
    const summaryStrip = within(dialog).getByTestId(
      "launch-direct-skill-summary",
    );
    expect(summaryStrip).toHaveTextContent("code-review");
    expect(summaryStrip).toHaveTextContent("托管审查技能摘要内容");

    // 校验选项排序与末尾 "不使用技能"
    await openShadcnSelect(user, within(dialog), "执行技能（可选）");
    const skillOptions = await screen.findAllByRole("option");
    expect(skillOptions.map((item) => item.textContent)).toEqual([
      "code-review标签推荐",
      "tdd-local本机",
      "不使用技能",
    ]);
    await user.click(skillOptions[0]);

    // 提交选定技能 -> 传 skillIds: [1]
    await user.click(within(dialog).getByRole("button", { name: "开始" }));
    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          skillIds: [1],
        }),
      );
    });

    // 选择 "不使用技能" -> 隐藏摘要并传 skillIds: undefined
    await selectShadcnOption(
      user,
      within(dialog),
      "执行技能（可选）",
      "不使用技能",
    );
    expect(
      within(dialog).queryByTestId("launch-direct-skill-summary"),
    ).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "开始" }));
    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledTimes(2);
    });
    expect(startAgentSessionMock.mock.calls[1]?.[0]?.skillIds).toBeUndefined();
  });

  it("工作流/小队加载失败时提示错误并允许切换单 Agent 正常启动，同时校验 hidden/onStartAttempt/onStartError", async () => {
    const user = userEvent.setup();
    const onStartAttempt = vi.fn();
    const onStartError = vi.fn();
    listWorkflowDefinitionsMock.mockRejectedValue(new Error("wf down"));
    startAgentSessionMock.mockRejectedValueOnce(new Error("boom"));
    const issueWithWorkflowLabel = {
      ...BASE_ISSUE,
      labels: [
        {
          id: 1,
          name: "bug",
          scope: "global" as const,
          projectId: null,
          color: "#ef4444",
          workflowSkill: null,
          workflowIds: [20],
          skillIds: [],
        },
      ],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithWorkflowLabel}
          projectId={1}
          hidden
          onClose={vi.fn()}
          onStartAttempt={onStartAttempt}
          onStartError={onStartError}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithWorkflowLabel}
          projectId={1}
          onClose={vi.fn()}
          onStartAttempt={onStartAttempt}
          onStartError={onStartError}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /加载工作流与小队失败/,
    );
    expect(within(dialog).getByRole("button", { name: "开始" })).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled();
    });

    await user.click(within(dialog).getByRole("button", { name: "开始" }));
    await waitFor(() => {
      expect(onStartAttempt).toHaveBeenCalledTimes(1);
      expect(onStartError).toHaveBeenCalledTimes(1);
    });
  });

  it("中文与英文下带标签推荐的 Label 渲染为规范单文本且无多余空格", async () => {
    const user = userEvent.setup();
    listSavedAgentSkillsMock.mockResolvedValue({ skills: SAVED_SKILLS });
    const issueWithRecs = {
      ...BASE_ISSUE,
      status: "planning" as const,
      labels: [
        {
          id: 1,
          name: "bug",
          scope: "global" as const,
          projectId: null,
          color: "#ef4444",
          workflowSkill: null,
          workflowIds: [20],
          skillIds: [2],
        },
      ],
    };

    const zhView = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithRecs}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const zhDialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await waitFor(() => {
      const wfLabel = zhDialog.querySelector(
        'label[for="run-launch-workflow"]',
      );
      expect(wfLabel?.textContent).toBe("工作流（已按标签优先排序）");
      expect(wfLabel?.textContent).not.toMatch(/\s{2,}/);
    });

    await user.click(
      within(zhDialog).getByRole("button", { name: "单 Agent" }),
    );
    const zhSkillLabel = zhDialog.querySelector(
      'label[for="run-direct-skill"]',
    );
    expect(zhSkillLabel?.textContent).toBe(
      "执行技能（可选 · 已按标签优先排序并默认首项）",
    );
    expect(zhSkillLabel?.textContent).not.toMatch(/\s{2,}/);
    zhView.unmount();

    const enView = render(
      <I18nProvider fixedLocale="en">
        <IssueRunDialog
          issue={issueWithRecs}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const enDialog = await screen.findByRole("dialog", {
      name: "Launch Execution #7",
    });
    await waitFor(() => {
      const wfLabel = enDialog.querySelector(
        'label[for="run-launch-workflow"]',
      );
      expect(wfLabel?.textContent).toBe("Workflow (prioritized by labels)");
      expect(wfLabel?.textContent).not.toMatch(/\s{2,}/);
    });

    await user.click(
      within(enDialog).getByRole("button", { name: "Single Agent" }),
    );
    const enSkillLabel = enDialog.querySelector(
      'label[for="run-direct-skill"]',
    );
    expect(enSkillLabel?.textContent).toBe(
      "Execution skill (optional · prioritized by labels)",
    );
    expect(enSkillLabel?.textContent).not.toMatch(/\s{2,}/);
    enView.unmount();
  });
});
