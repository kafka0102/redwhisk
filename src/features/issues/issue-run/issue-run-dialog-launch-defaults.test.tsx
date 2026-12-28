import type { ComponentProps } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import i18n from "../../../shared/i18n/i18n-instance";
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

const BASE_ISSUE: ComponentProps<typeof IssueRunDialog>["issue"] = {
  id: 11,
  number: 7,
  title: "Launch defaults issue",
  description: "Verify label-driven default launch mode",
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
        agentProfileId: CODEX_PROFILE.id,
        defaultModel: "codex-default",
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

function makeWorkflowNode(id: string, name: string) {
  return {
    id,
    name,
    nodeType: "agent" as const,
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card" as const,
    instruction: "Do work",
    teamMemberId: 11,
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
    nodes: [makeWorkflowNode("n-plan", "方案实施")],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 20,
    name: "Bug 快速修复",
    defaultTeamId: 1,
    templateKey: "bugfix",
    isDefault: false,
    nodes: [makeWorkflowNode("n-fix", "定位与修复")],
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
];

type BASE_ISSUE_LABEL = NonNullable<
  ComponentProps<typeof IssueRunDialog>["issue"]["labels"]
>[number];

function makeLabel(overrides: Partial<BASE_ISSUE_LABEL>): BASE_ISSUE_LABEL {
  return {
    id: 1,
    scope: "global",
    projectId: null,
    name: "feature",
    color: "#2563eb",
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  getLastUsedLaunchMock.mockReset();
  getBranchesMock.mockReset();
  getWorktreeStatusMock.mockReset();
  startAgentSessionMock.mockReset();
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
      profiles: scope === "project" ? [CODEX_PROFILE] : [],
    }),
  );
  listSavedAgentSkillsMock.mockResolvedValue({ skills: SAVED_SKILLS });
  listWorkflowDefinitionsMock.mockResolvedValue({
    workflows: DEFAULT_WORKFLOWS,
  });
  listAgentTeamsMock.mockResolvedValue({ teams: DEFAULT_TEAMS });
  listAgentSessionsMock.mockResolvedValue({ sessions: [] });
  getBranchesMock.mockResolvedValue({
    currentBranch: "main",
    localBranches: ["main"],
  });
  getWorktreeStatusMock.mockResolvedValue({
    exists: false,
    canDelete: false,
    workspacePath: null,
    workspaceBranch: null,
  });
  getIssueDetailMock.mockRejectedValue(new Error("no detail"));
  listAgentProfileModelsMock.mockResolvedValue({
    models: [
      {
        modelId: "codex-default",
        isDefault: true,
        supportedReasoningEfforts: [],
      },
    ],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: true,
    },
  });
  startAgentSessionMock.mockResolvedValue({
    issueId: BASE_ISSUE.id,
    sessionId: 901,
  });
});

describe("IssueRunDialog launch defaults", () => {
  it("无标签的 Issue 默认选中「单 Agent」模式", async () => {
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
        within(dialog).getByRole("button", { name: "单 Agent" }),
      ).toHaveAttribute("aria-pressed", "true");
    });
    expect(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("仅关联技能的标签仍默认选中「单 Agent」模式并预选推荐技能", async () => {
    const issueWithSkillOnly = {
      ...BASE_ISSUE,
      labels: [makeLabel({ name: "review", skillIds: [1], workflowIds: [] })],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithSkillOnly}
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
    expect(
      within(dialog).getByRole("combobox", { name: /执行技能/ }),
    ).toHaveTextContent("code-review");
  });

  it("配置了 projectDefaultWorkflowId 但无工作流标签时仍默认单 Agent，切到小队工作流后预选 projectDefaultWorkflowId", async () => {
    const user = userEvent.setup();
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
      ).toHaveTextContent("Bug 快速修复");
    });
  });

  it("带有效工作流标签的 Issue 默认选中「小队工作流」模式并预选命中工作流", async () => {
    const issueWithWorkflow = {
      ...BASE_ISSUE,
      labels: [makeLabel({ name: "bug", workflowIds: [20] })],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithWorkflow}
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
      ).toHaveTextContent("Bug 快速修复");
    });
    expect(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("标签声明的工作流 ID 均已失效时，首帧不阻塞且加载完成后回落为「单 Agent」", async () => {
    const deferredWorkflows = createDeferred<{
      workflows: typeof DEFAULT_WORKFLOWS;
    }>();
    listWorkflowDefinitionsMock.mockReturnValueOnce(deferredWorkflows.promise);

    const issueWithStaleWorkflow = {
      ...BASE_ISSUE,
      labels: [makeLabel({ name: "legacy", workflowIds: [999] })],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithStaleWorkflow}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    expect(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    ).toHaveAttribute("aria-pressed", "true");

    deferredWorkflows.resolve({ workflows: DEFAULT_WORKFLOWS });

    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "单 Agent" }),
      ).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("带工作流标签且工作流加载失败时保留「小队工作流」Tab 并展示错误提示", async () => {
    listWorkflowDefinitionsMock.mockRejectedValueOnce(new Error("wf down"));
    const issueWithWorkflow = {
      ...BASE_ISSUE,
      labels: [makeLabel({ name: "bug", workflowIds: [20] })],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithWorkflow}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /加载工作流与小队失败/,
    );
    expect(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("无工作流标签且工作流加载失败时默认落在「单 Agent」且可正常启动", async () => {
    listWorkflowDefinitionsMock.mockRejectedValueOnce(new Error("wf down"));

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
        within(dialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled();
    });
    expect(
      within(dialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("已完成的 Issue（isReopen）即使带有工作流标签也固定默认「单 Agent」且禁用「小队工作流」Tab", async () => {
    const deferredWorkflows = createDeferred<{
      workflows: typeof DEFAULT_WORKFLOWS;
    }>();
    listWorkflowDefinitionsMock.mockReturnValueOnce(deferredWorkflows.promise);

    const reopenIssueWithWorkflow = {
      ...BASE_ISSUE,
      status: "completed" as const,
      linkedSessionId: 50,
      linkedSessionAgentProfileId: CODEX_PROFILE.id,
      labels: [makeLabel({ name: "bug", workflowIds: [20] })],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={reopenIssueWithWorkflow}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    const workflowTab = within(dialog).getByRole("button", {
      name: "小队工作流",
    });
    expect(workflowTab).toBeDisabled();
    expect(workflowTab).toHaveAttribute("aria-pressed", "false");
    // 首帧异步未完成前即处于「单 Agent」（锁住 !isReopen）
    expect(
      within(dialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");

    deferredWorkflows.resolve({ workflows: DEFAULT_WORKFLOWS });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled();
    });
    expect(
      within(dialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("加载在途时用户手动切换 Tab，异步响应返回后不得覆盖手选模式", async () => {
    const user = userEvent.setup();
    const deferredWorkflows = createDeferred<{
      workflows: typeof DEFAULT_WORKFLOWS;
    }>();
    listWorkflowDefinitionsMock.mockReturnValueOnce(deferredWorkflows.promise);

    const issueWithWorkflow = {
      ...BASE_ISSUE,
      labels: [makeLabel({ name: "bug", workflowIds: [20] })],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={issueWithWorkflow}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    expect(
      within(dialog).getByRole("button", { name: "小队工作流" }),
    ).toHaveAttribute("aria-pressed", "true");

    await user.click(within(dialog).getByRole("button", { name: "单 Agent" }));
    expect(
      within(dialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");

    deferredWorkflows.resolve({ workflows: DEFAULT_WORKFLOWS });

    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled();
    });
    expect(
      within(dialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("同一弹窗实例 rerender 切换 issue.id 时，清除旧 issue 的手选态并按新 issue 推导默认模式", async () => {
    const user = userEvent.setup();
    const firstIssue = {
      ...BASE_ISSUE,
      id: 11,
      number: 7,
      labels: [],
    };
    const secondIssue = {
      ...BASE_ISSUE,
      id: 12,
      number: 8,
      labels: [makeLabel({ name: "bug", workflowIds: [20] })],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={firstIssue}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const firstDialog = await screen.findByRole("dialog", {
      name: "启动执行 #7",
    });
    await waitFor(() => {
      expect(
        within(firstDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled();
    });
    expect(
      within(firstDialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");

    // 在旧 issue 上手动切到「小队工作流」
    await user.click(
      within(firstDialog).getByRole("button", { name: "小队工作流" }),
    );
    expect(
      within(firstDialog).getByRole("button", { name: "小队工作流" }),
    ).toHaveAttribute("aria-pressed", "true");

    // 切换到无工作流标签的第三个 issue（阻塞异步加载以验证首帧渲染即复位）
    const deferredThirdWorkflows = createDeferred<{
      workflows: typeof DEFAULT_WORKFLOWS;
    }>();
    listWorkflowDefinitionsMock.mockReturnValueOnce(
      deferredThirdWorkflows.promise,
    );
    const thirdIssue = {
      ...BASE_ISSUE,
      id: 13,
      number: 9,
      labels: [],
    };
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={thirdIssue}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const thirdDialog = await screen.findByRole("dialog", {
      name: "启动执行 #9",
    });
    expect(
      within(thirdDialog).getByRole("button", { name: "单 Agent" }),
    ).toHaveAttribute("aria-pressed", "true");

    deferredThirdWorkflows.resolve({ workflows: DEFAULT_WORKFLOWS });
    await waitFor(() => {
      expect(
        within(thirdDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled();
    });

    // 在 thirdIssue 上再次手选「小队工作流」，再切到带失效工作流 ID 的 issue 验证异步复位不被旧 userSelected 阻断
    await user.click(
      within(thirdDialog).getByRole("button", { name: "小队工作流" }),
    );
    const staleFourthIssue = {
      ...BASE_ISSUE,
      id: 14,
      number: 10,
      labels: [makeLabel({ name: "legacy", workflowIds: [999] })],
    };
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={staleFourthIssue}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    const fourthDialog = await screen.findByRole("dialog", {
      name: "启动执行 #10",
    });
    await waitFor(() => {
      expect(
        within(fourthDialog).getByRole("button", { name: "单 Agent" }),
      ).toHaveAttribute("aria-pressed", "true");
    });

    // 再切换到带有效工作流标签的 secondIssue，复位并默认进入小队工作流
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={secondIssue}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const secondDialog = await screen.findByRole("dialog", {
      name: "启动执行 #8",
    });
    await waitFor(() => {
      expect(
        within(secondDialog).getByRole("button", { name: "小队工作流" }),
      ).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("单 Agent 智能体下拉触发器与选项列表均仅显示纯名称，不含 (Project) / (Global) 后缀", async () => {
    const user = userEvent.setup();
    const globalProfile = {
      ...CODEX_PROFILE,
      id: 102,
      name: "Claude",
      agentType: "claude" as const,
      scope: "global" as const,
      projectId: null,
      command: "claude",
    };
    listAgentProfilesMock.mockImplementation(
      async ({ scope }: { scope: "project" | "global" }) => ({
        profiles: scope === "project" ? [CODEX_PROFILE] : [globalProfile],
      }),
    );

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
    const agentTrigger = within(dialog).getByRole("combobox", {
      name: "智能体配置",
    });

    await waitFor(() => {
      expect(
        agentTrigger.querySelector('[data-slot="select-value"]'),
      ).toHaveTextContent(/^Codex$/);
    });
    expect(agentTrigger).not.toHaveTextContent(/\(Project\)|\(Global\)/);

    await user.click(agentTrigger);
    const listbox = await screen.findByRole("listbox");
    expect(within(listbox).queryByText(/\(Project\)|\(Global\)/)).toBeNull();
    const options = within(listbox).getAllByRole("option");
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      "Codex",
      "Claude",
    ]);

    await user.click(within(listbox).getByRole("option", { name: "Claude" }));
    await waitFor(() => {
      expect(
        agentTrigger.querySelector('[data-slot="select-value"]'),
      ).toHaveTextContent(/^Claude$/);
    });
    expect(agentTrigger).not.toHaveTextContent(/\(Project\)|\(Global\)/);
  });

  it("执行技能表单标签与无障碍名称在有无推荐技能及中英文下均不含括号，且随 issues.executionSkill 键变化", async () => {
    const recommendedIssue = {
      ...BASE_ISSUE,
      id: 21,
      number: 17,
      labels: [makeLabel({ skillIds: [1] })],
    };

    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    let dialog = await screen.findByRole("dialog", { name: "启动执行 #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "执行技能" }),
      ).toBeEnabled();
    });
    expect(
      dialog
        .querySelector('label[for="run-direct-skill"]')
        ?.textContent?.trim(),
    ).toBe("执行技能");

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={recommendedIssue}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    dialog = await screen.findByRole("dialog", { name: "启动执行 #17" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "执行技能" }),
      ).toBeEnabled();
    });
    expect(
      dialog
        .querySelector('label[for="run-direct-skill"]')
        ?.textContent?.trim(),
    ).toBe("执行技能");

    unmount();
    const enView = render(
      <I18nProvider fixedLocale="en">
        <IssueRunDialog
          issue={recommendedIssue}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );
    dialog = await screen.findByRole("dialog", {
      name: "Launch Execution #17",
    });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "Execution skill" }),
      ).toBeEnabled();
    });
    expect(
      dialog
        .querySelector('label[for="run-direct-skill"]')
        ?.textContent?.trim(),
    ).toBe("Execution skill");

    enView.unmount();

    const originalExecutionSkill = i18n.getResource(
      "zh",
      "translation",
      "issues.executionSkill",
    ) as string;
    try {
      i18n.addResource(
        "zh",
        "translation",
        "issues.executionSkill",
        "自定义执行技能",
      );
      render(
        <I18nProvider fixedLocale="zh">
          <IssueRunDialog
            issue={recommendedIssue}
            projectId={1}
            onClose={vi.fn()}
            onStarted={vi.fn()}
          />
        </I18nProvider>,
      );

      const overriddenDialog = await screen.findByRole("dialog", {
        name: "启动执行 #17",
      });
      await waitFor(() => {
        expect(
          within(overriddenDialog).getByRole("combobox", {
            name: "自定义执行技能",
          }),
        ).toBeEnabled();
      });
      expect(
        overriddenDialog
          .querySelector('label[for="run-direct-skill"]')
          ?.textContent?.trim(),
      ).toBe("自定义执行技能");
    } finally {
      i18n.addResource(
        "zh",
        "translation",
        "issues.executionSkill",
        originalExecutionSkill,
      );
    }
  });

  it("单 Agent 模式移除技能下拉下方摘要栏，但保留标签推荐排序、默认首项与徽标", async () => {
    const user = userEvent.setup();
    listSavedAgentSkillsMock.mockResolvedValue({
      skills: [
        ...SAVED_SKILLS,
        {
          id: 2,
          name: "local-recommended",
          scope: "project" as const,
          projectId: 1,
          skillPaths: [],
          sourceKind: "local" as const,
          sourceOrigin: "workspace",
          sourceUrl: null,
          managedPath: null,
          contentSha256: null,
          summary: "本机推荐技能摘要",
        },
        {
          id: 3,
          name: "local-plain",
          scope: "project" as const,
          projectId: 1,
          skillPaths: [],
          sourceKind: "local" as const,
          sourceOrigin: "workspace",
          sourceUrl: null,
          managedPath: null,
          contentSha256: null,
          summary: "普通本机技能摘要",
        },
      ],
    });

    const skillIssue = {
      ...BASE_ISSUE,
      id: 22,
      number: 18,
      labels: [makeLabel({ skillIds: [2] })],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={skillIssue}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "启动执行 #18" });
    const skillTrigger = within(dialog).getByRole("combobox", {
      name: "执行技能",
    });

    await waitFor(() => {
      expect(skillTrigger).toHaveTextContent("local-recommended");
    });
    expect(
      within(dialog).queryByTestId("launch-direct-skill-summary"),
    ).toBeNull();

    await user.click(skillTrigger);
    const listbox = await screen.findByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options[0]).toHaveTextContent("不使用技能");
    expect(options[1]).toHaveTextContent("local-recommended");
    expect(options[1]).toHaveTextContent("标签推荐");
    expect(options[2]).toHaveTextContent("code-review");
    expect(options[2]).toHaveTextContent("托管");
    expect(options[3]).toHaveTextContent("local-plain");
    expect(options[3]).toHaveTextContent("本机");

    await user.click(
      within(listbox).getByRole("option", { name: "不使用技能" }),
    );
    expect(
      within(dialog).queryByTestId("launch-direct-skill-summary"),
    ).toBeNull();
  });
});
