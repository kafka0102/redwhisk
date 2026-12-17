import { listen } from "@tauri-apps/api/event";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listSavedAgentSkills } from "../../shared/agent-skills/managed-skill-commands";
import { getLastUsedAgentLaunch } from "../../shared/commands/agent-launch-preference-commands";
import { listAgentProfiles } from "../../shared/commands/agent-profile-commands";
import { listAgentTeams } from "../../shared/commands/agent-team-commands";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import { startWorkflowRun } from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { selectShadcnOption } from "../../test/select-helpers";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  startAgentSession,
  type IssueSessionStartProgressPhase,
  type StartAgentSessionResult,
} from "./issue-commands";
import { getIssueDetail } from "./issue-detail/issue-detail-commands";
import { buildIssueStartAttemptContext } from "./issue-run/issue-run-submit";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";
import { useIssueSessionStartProgress } from "./use-issue-session-start-progress";

const crossMocks = vi.hoisted(() => ({
  getProjectIssueSourceSettings: vi.fn(),
  listProjectLabels: vi.fn(),
  listAgentProfileModels: vi.fn(),
  listAgentSessions: vi.fn(),
  resumeAgentSession: vi.fn(),
}));

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
    startAgentSession: vi.fn(),
  };
});

vi.mock("./issue-detail/issue-detail-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("./issue-detail/issue-detail-commands")
    >();
  return {
    ...actual,
    getIssueDetail: vi.fn(),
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
  resumeAgentSession: crossMocks.resumeAgentSession,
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

vi.mock("../../shared/commands/workflow-run-commands", () => ({
  startWorkflowRun: vi.fn(),
}));

vi.mock("../../shared/commands/agent-launch-preference-commands", () => ({
  getLastUsedAgentLaunch: vi.fn(),
}));

const listenMock = vi.mocked(listen);
const listIssuesMock = vi.mocked(listIssues);
const getProjectGitBranchesMock = vi.mocked(getProjectGitBranches);
const getIssueWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const startAgentSessionMock = vi.mocked(startAgentSession);
const getIssueDetailMock = vi.mocked(getIssueDetail);
const listAgentProfilesMock = vi.mocked(listAgentProfiles);
const listSavedAgentSkillsMock = vi.mocked(listSavedAgentSkills);
const listWorkflowDefinitionsMock = vi.mocked(listWorkflowDefinitions);
const listAgentTeamsMock = vi.mocked(listAgentTeams);
const startWorkflowRunMock = vi.mocked(startWorkflowRun);
const getLastUsedAgentLaunchMock = vi.mocked(getLastUsedAgentLaunch);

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

const WORKFLOW_TEAMS = [
  {
    id: 1,
    name: "核心研发小队",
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
        defaultModel: "gpt-5",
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
  },
];

const WORKFLOW_DEFS = [
  {
    id: 10,
    name: "标准研发交付",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [
      {
        id: "n-plan",
        name: "方案规划",
        nodeType: "interactive" as const,
        enabled: true,
        optional: false,
        rejectToNodeId: null,
        maxReworks: 1,
        reportMode: "card" as const,
        instruction: "规划后执行",
        teamMemberId: 11,
        subWorkflowId: null,
        modelOverride: null,
        requireConfirmAfter: false,
        command: "",
        timeoutSec: 60,
        approvalChecklist: "",
      },
    ],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
];

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function captureStartProgressListener() {
  const handlers = new Map<string, (event: { payload: unknown }) => void>();
  listenMock.mockImplementation(async (name, handler) => {
    handlers.set(name, handler as (event: { payload: unknown }) => void);
    return () => {};
  });
  return {
    emit(payload: {
      projectId: number;
      issueId: number;
      phase: IssueSessionStartProgressPhase;
      command?: string;
    }) {
      act(() => {
        handlers.get("issue-session-start-progress")?.({ payload });
      });
    },
    emitRaw(payload: unknown) {
      act(() => {
        handlers.get("issue-session-start-progress")?.({ payload });
      });
    },
  };
}

function renderActivity(
  locale: "zh" | "en",
  props?: Partial<ComponentProps<typeof IssuesActivity>>,
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <IssuesActivity projectId={1} {...props} />
    </I18nProvider>,
  );
}

describe("Issue session start step progress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetIssuePageStateCacheForTests();
    listenMock.mockImplementation(async () => () => {});
    crossMocks.getProjectIssueSourceSettings.mockResolvedValue({
      projectId: 1,
      issueSourceMode: "local",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: false,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "local",
      issueProgressMode: "card_plus_milestones",
      localIssueCount: 1,
      remoteIssueCount: 0,
      connection: {
        provider: null,
        hostUrl: null,
        repoPath: null,
        login: null,
        cliInstalled: false,
        cliAuthenticated: false,
        authStatus: "unknown",
        checkedAt: 1,
      },
    });
    crossMocks.listProjectLabels.mockResolvedValue({ labels: [] });
    crossMocks.listAgentSessions.mockResolvedValue({ sessions: [] });
    crossMocks.listAgentProfileModels.mockResolvedValue({
      models: [
        { modelId: "gpt-5", isDefault: true, supportedReasoningEfforts: [] },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
    });
    crossMocks.resumeAgentSession.mockResolvedValue({
      sessionId: 401,
      threadId: "thread-reopen",
    });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop"],
      hasWorktreeInclude: false,
    });
    getIssueWorktreeStatusMock.mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    getIssueDetailMock.mockRejectedValue(new Error("no remote detail"));
    listAgentProfilesMock.mockImplementation(async ({ scope }) => ({
      profiles: scope === "project" ? [CODEX_PROFILE] : [],
    }));
    listSavedAgentSkillsMock.mockResolvedValue({ skills: [] });
    listWorkflowDefinitionsMock.mockResolvedValue({ workflows: [] });
    listAgentTeamsMock.mockResolvedValue({ teams: [] });
    getLastUsedAgentLaunchMock.mockResolvedValue({
      agentProfileId: null,
      modelId: null,
    });
  });

  it("单 Agent worktree + hasWorktreeInclude + 长命令渲染 4 步并原地替换 git worktree 命令且单调推进", async () => {
    const user = userEvent.setup();
    const progress = captureStartProgressListener();
    const pendingStart = createDeferred<StartAgentSessionResult>();
    const issue = makeIssueBoardRecord({
      id: 101,
      number: 12,
      title: "接入步骤进度",
      description: "需要 worktree 和初始化命令",
      status: "backlog",
    });
    listIssuesMock.mockResolvedValue({ issues: [issue] });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop"],
      hasWorktreeInclude: true,
    });
    startAgentSessionMock.mockReturnValue(pendingStart.promise);

    const longSetup =
      "pnpm install --frozen-lockfile && pnpm --filter web build --very-long-flag";
    renderActivity("zh", { worktreeSetupCommand: longSetup });

    const runButton = await screen.findByRole("button", {
      name: `运行 ${issue.title}`,
    });
    await user.click(runButton);

    const launchDialog = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    await waitFor(() =>
      expect(
        within(launchDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(launchDialog).getByRole("button", { name: "开始" }),
    );

    const progressDialog = await screen.findByRole("dialog");
    expect(
      within(progressDialog).getByRole("heading", {
        name: "正在创建智能体会话...",
      }),
    ).toBeInTheDocument();
    expect(within(progressDialog).getByText("1 / 4")).toBeInTheDocument();

    const initialItems = within(progressDialog).getAllByRole("listitem");
    expect(initialItems.map((item) => item.dataset.stepKey)).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
    ]);
    expect(initialItems[0]).toHaveAttribute("data-step-status", "active");
    expect(initialItems[0]).toHaveAttribute("aria-current", "step");
    expect(
      within(initialItems[0]).getByText("创建 worktree"),
    ).toBeInTheDocument();
    expect(within(initialItems[0]).getByText("基于 main")).toBeInTheDocument();
    expect(
      within(initialItems[1]).getByText("复制包含清单"),
    ).toBeInTheDocument();
    expect(
      within(initialItems[1]).getByText(".worktreeinclude"),
    ).toBeInTheDocument();
    expect(
      within(initialItems[2]).getByText("执行初始化命令"),
    ).toBeInTheDocument();
    const setupDetail = within(initialItems[2]).getByText(longSetup);
    expect(setupDetail).toHaveClass("truncate");
    expect(setupDetail).toHaveAttribute("title", longSetup);
    expect(
      within(initialItems[3]).getByText("启动智能体会话"),
    ).toBeInTheDocument();
    expect(
      within(initialItems[3]).getByText("Codex · gpt-5"),
    ).toBeInTheDocument();

    const fullWorktreeCmd =
      "git worktree add -B issue-12 '/tmp/ws with spaces/wt-12' main";
    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "creating_worktree",
      command: fullWorktreeCmd,
    });
    expect(
      await within(progressDialog).findByText(fullWorktreeCmd),
    ).toHaveAttribute("title", fullWorktreeCmd);
    expect(
      within(progressDialog).queryByText("基于 main"),
    ).not.toBeInTheDocument();
    expect(within(progressDialog).getByText("1 / 4")).toBeInTheDocument();

    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "copying_worktree_includes",
      command: ".worktreeinclude",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("2 / 4")).toBeInTheDocument(),
    );
    expect(within(progressDialog).getAllByRole("listitem")[0]).toHaveAttribute(
      "data-step-status",
      "done",
    );
    expect(within(progressDialog).getAllByRole("listitem")[1]).toHaveAttribute(
      "data-step-status",
      "active",
    );

    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "running_setup_command",
      command: longSetup,
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("3 / 4")).toBeInTheDocument(),
    );

    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "starting_session",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("4 / 4")).toBeInTheDocument(),
    );
    expect(within(progressDialog).getAllByRole("listitem")[3]).toHaveAttribute(
      "aria-current",
      "step",
    );

    pendingStart.resolve({ sessionId: 501, issueId: issue.id });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("worktree + hasWorktreeInclude 无 setup 为 3 步；无清单无 setup 为 2 步", async () => {
    const user = userEvent.setup();
    const pendingFirst = createDeferred<StartAgentSessionResult>();
    const issue = makeIssueBoardRecord({
      id: 102,
      number: 13,
      title: "变体步数测试",
      description: "测试 3 步与 2 步",
      status: "backlog",
    });
    listIssuesMock.mockResolvedValue({ issues: [issue] });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
      hasWorktreeInclude: true,
    });
    startAgentSessionMock.mockReturnValueOnce(pendingFirst.promise);

    const view = renderActivity("zh", { worktreeSetupCommand: "   " });
    await user.click(
      await screen.findByRole("button", { name: `运行 ${issue.title}` }),
    );
    const dialog1 = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    await waitFor(() =>
      expect(
        within(dialog1).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(within(dialog1).getByRole("button", { name: "开始" }));

    const progress1 = await screen.findByRole("dialog");
    expect(within(progress1).getByText("1 / 3")).toBeInTheDocument();
    expect(
      within(progress1)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "starting_session",
    ]);

    pendingFirst.resolve({ sessionId: 502, issueId: issue.id });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    view.unmount();

    resetIssuePageStateCacheForTests();
    const pendingSecond = createDeferred<StartAgentSessionResult>();
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
      hasWorktreeInclude: false,
    });
    startAgentSessionMock.mockReturnValueOnce(pendingSecond.promise);

    renderActivity("zh", { worktreeSetupCommand: "" });
    await user.click(
      await screen.findByRole("button", { name: `运行 ${issue.title}` }),
    );
    const dialog2 = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    await waitFor(() =>
      expect(
        within(dialog2).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(within(dialog2).getByRole("button", { name: "开始" }));

    const progress2 = await screen.findByRole("dialog");
    expect(within(progress2).getByText("1 / 2")).toBeInTheDocument();
    expect(
      within(progress2)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual(["creating_worktree", "starting_session"]);

    pendingSecond.resolve({ sessionId: 503, issueId: issue.id });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("多行 setup 命令以 ' ; ' 折叠展示且 title 保留换行原文", async () => {
    const user = userEvent.setup();
    const progress = captureStartProgressListener();
    const pendingStart = createDeferred<StartAgentSessionResult>();
    const issue = makeIssueBoardRecord({
      id: 103,
      number: 14,
      title: "多行初始化命令",
      description: "验证折叠与 title 原文",
      status: "backlog",
    });
    listIssuesMock.mockResolvedValue({ issues: [issue] });
    startAgentSessionMock.mockReturnValue(pendingStart.promise);

    const multilineSetup = "  pnpm install  \n\n  pnpm build \r\n pnpm test ";
    renderActivity("zh", { worktreeSetupCommand: multilineSetup });

    await user.click(
      await screen.findByRole("button", { name: `运行 ${issue.title}` }),
    );
    const launchDialog = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    await waitFor(() =>
      expect(
        within(launchDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(launchDialog).getByRole("button", { name: "开始" }),
    );

    const progressDialog = await screen.findByRole("dialog");
    const setupDetail = within(progressDialog).getByText(
      "pnpm install ; pnpm build ; pnpm test",
    );
    expect(setupDetail).toHaveAttribute("title", multilineSetup.trim());

    const eventMultiline = "echo first\necho second";
    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "running_setup_command",
      command: eventMultiline,
    });
    const updatedDetail = await within(progressDialog).findByText(
      "echo first ; echo second",
    );
    expect(updatedDetail).toHaveAttribute("title", eventMultiline);

    pendingStart.resolve({ sessionId: 504, issueId: issue.id });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("current_branch 即使 hasWorktreeInclude 为 true 且存在 setup 命令仍仅展示 1 / 1", async () => {
    const user = userEvent.setup();
    const pendingStart = createDeferred<StartAgentSessionResult>();
    const issue = makeIssueBoardRecord({
      id: 104,
      number: 15,
      title: "当前分支单步",
      description: "验证 current_branch",
      status: "backlog",
    });
    listIssuesMock.mockResolvedValue({ issues: [issue] });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "feat/custom",
      localBranches: ["main", "feat/custom"],
      hasWorktreeInclude: true,
    });
    startAgentSessionMock.mockReturnValue(pendingStart.promise);

    renderActivity("zh", { worktreeSetupCommand: "pnpm install" });
    await user.click(
      await screen.findByRole("button", { name: `运行 ${issue.title}` }),
    );
    const launchDialog = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    await waitFor(() =>
      expect(
        within(launchDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(launchDialog).getByRole("button", { name: "开始" }),
    );

    const progressDialog = await screen.findByRole("dialog");
    expect(within(progressDialog).getByText("1 / 1")).toBeInTheDocument();
    const items = within(progressDialog).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveAttribute("data-step-key", "starting_session");
    expect(within(items[0]).getByText("启动智能体会话")).toBeInTheDocument();

    pendingStart.resolve({ sessionId: 505, issueId: issue.id });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("工作流模式展示 Workflow · Agent 摘要与启动工作流会话文案，并响应进度事件", async () => {
    const user = userEvent.setup();
    const progress = captureStartProgressListener();
    const pendingWorkflow = createDeferred<{
      run: { id: number; issueId: number; anchorSessionId: number };
      nodes: [];
    }>();
    const workflowIssue = makeIssueBoardRecord({
      id: 105,
      number: 16,
      title: "工作流启动",
      description: "走工作流模式",
      status: "backlog",
      labels: [
        {
          id: 1,
          name: "feature",
          scope: "global" as const,
          projectId: null,
          color: "#2563eb",
          workflowSkill: null,
          workflowIds: [10],
          skillIds: [],
        },
      ],
    });
    listIssuesMock.mockResolvedValue({ issues: [workflowIssue] });
    listWorkflowDefinitionsMock.mockResolvedValue({ workflows: WORKFLOW_DEFS });
    listAgentTeamsMock.mockResolvedValue({ teams: WORKFLOW_TEAMS });
    startWorkflowRunMock.mockReturnValue(pendingWorkflow.promise as never);

    const view = renderActivity("en", { worktreeSetupCommand: "" });
    await user.click(
      await screen.findByRole("button", { name: `Run ${workflowIssue.title}` }),
    );
    const launchDialog = await screen.findByRole("dialog", {
      name: `Launch Execution #${workflowIssue.number}`,
    });
    await waitFor(() =>
      expect(
        within(launchDialog).getByRole("button", { name: "Start" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(launchDialog).getByRole("button", { name: "Start" }),
    );

    const progressDialog = await screen.findByRole("dialog");
    expect(
      within(progressDialog).getByRole("heading", {
        name: "Starting agent session...",
      }),
    ).toBeInTheDocument();
    expect(within(progressDialog).getByText("1 / 2")).toBeInTheDocument();
    expect(
      within(progressDialog).getByText("Start workflow session"),
    ).toBeInTheDocument();
    expect(
      within(progressDialog).getByText("标准研发交付 · Codex"),
    ).toBeInTheDocument();

    progress.emit({
      projectId: 1,
      issueId: workflowIssue.id,
      phase: "starting_session",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("2 / 2")).toBeInTheDocument(),
    );
    expect(within(progressDialog).getAllByRole("listitem")[1]).toHaveAttribute(
      "aria-current",
      "step",
    );

    pendingWorkflow.resolve({
      run: { id: 77, issueId: workflowIssue.id, anchorSessionId: 888 },
      nodes: [],
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    view.unmount();

    resetIssuePageStateCacheForTests();
    const pendingZh = createDeferred<{
      run: { id: number; issueId: number; anchorSessionId: number };
      nodes: [];
    }>();
    startWorkflowRunMock.mockReturnValue(pendingZh.promise as never);
    renderActivity("zh", { worktreeSetupCommand: "" });
    await user.click(
      await screen.findByRole("button", {
        name: `运行 ${workflowIssue.title}`,
      }),
    );
    const launchZh = await screen.findByRole("dialog", {
      name: `启动执行 #${workflowIssue.number}`,
    });
    await waitFor(() =>
      expect(
        within(launchZh).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(within(launchZh).getByRole("button", { name: "开始" }));

    const progressZh = await screen.findByRole("dialog");
    expect(
      within(progressZh).getByRole("heading", {
        name: "正在创建智能体会话...",
      }),
    ).toBeInTheDocument();
    expect(within(progressZh).getByText("启动工作流会话")).toBeInTheDocument();
    expect(
      within(progressZh).getByText("标准研发交付 · Codex"),
    ).toBeInTheDocument();

    pendingZh.resolve({
      run: { id: 78, issueId: workflowIssue.id, anchorSessionId: 889 },
      nodes: [],
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("已完成 Issue 重开默认 1 / 1；若后端重建缺失 worktree 则动态补插前置步并单调推进", async () => {
    const user = userEvent.setup();
    const progress = captureStartProgressListener();
    const pendingResume = createDeferred<{
      sessionId: number;
      threadId: string;
    }>();
    const reopenable = makeIssueBoardRecord({
      id: 106,
      number: 25,
      title: "已完成的重开 Issue",
      status: "completed",
      linkedSessionId: 401,
      linkedSessionStatus: "closed",
      linkedSessionAgentProfileId: CODEX_PROFILE.id,
      linkedSessionDisplayMode: "json",
      linkedSessionProviderSessionId: "thread-reopen",
      linkedSessionAgentType: "codex",
    });
    listIssuesMock.mockResolvedValue({ issues: [reopenable] });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
      hasWorktreeInclude: true,
    });
    crossMocks.resumeAgentSession.mockReturnValue(pendingResume.promise);

    renderActivity("zh", { worktreeSetupCommand: "pnpm install" });
    await user.click(
      await screen.findByRole("button", { name: reopenable.title }),
    );
    const detail = await screen.findByRole("region", { name: "Issue 详情" });
    await user.click(
      within(detail).getByRole("button", { name: "打开状态选项" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "进行中" }));

    const launchDialog = await screen.findByRole("dialog", {
      name: `启动执行 #${reopenable.number}`,
    });
    await selectShadcnOption(user, within(launchDialog), "开发模式", "工作树");
    await waitFor(() =>
      expect(
        within(launchDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(launchDialog).getByRole("button", { name: "开始" }),
    );

    const progressDialog = await screen.findByRole("dialog");
    expect(within(progressDialog).getByText("1 / 1")).toBeInTheDocument();
    expect(
      within(progressDialog)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual(["starting_session"]);

    progress.emit({
      projectId: 1,
      issueId: reopenable.id,
      phase: "creating_worktree",
      command: "git worktree add -B issue-25 /tmp/wt-25 main",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("1 / 2")).toBeInTheDocument(),
    );

    progress.emit({
      projectId: 1,
      issueId: reopenable.id,
      phase: "copying_worktree_includes",
      command: ".worktreeinclude",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("2 / 3")).toBeInTheDocument(),
    );

    progress.emit({
      projectId: 1,
      issueId: reopenable.id,
      phase: "running_setup_command",
      command: "pnpm install",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("3 / 4")).toBeInTheDocument(),
    );

    progress.emit({
      projectId: 1,
      issueId: reopenable.id,
      phase: "starting_session",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("4 / 4")).toBeInTheDocument(),
    );
    expect(
      within(progressDialog)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
    ]);

    pendingResume.resolve({ sessionId: 401, threadId: "thread-reopen" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("目标分支回退：主仓 hasWorktreeInclude 为 false 但运行时收到 copying_worktree_includes 时动态补插", async () => {
    const user = userEvent.setup();
    const progress = captureStartProgressListener();
    const pendingStart = createDeferred<StartAgentSessionResult>();
    const issue = makeIssueBoardRecord({
      id: 107,
      number: 17,
      title: "分支回退清单",
      description: "验证目标分支存在 .worktreeinclude 时动态补插",
      status: "backlog",
    });
    listIssuesMock.mockResolvedValue({ issues: [issue] });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "feat/with-include"],
      hasWorktreeInclude: false,
    });
    startAgentSessionMock.mockReturnValue(pendingStart.promise);

    renderActivity("zh", { worktreeSetupCommand: "pnpm install" });
    await user.click(
      await screen.findByRole("button", { name: `运行 ${issue.title}` }),
    );
    const launchDialog = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    await selectShadcnOption(
      user,
      within(launchDialog),
      "目标分支",
      "feat/with-include",
    );
    await waitFor(() =>
      expect(
        within(launchDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(launchDialog).getByRole("button", { name: "开始" }),
    );

    const progressDialog = await screen.findByRole("dialog");
    expect(within(progressDialog).getByText("1 / 3")).toBeInTheDocument();
    expect(
      within(progressDialog)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual([
      "creating_worktree",
      "running_setup_command",
      "starting_session",
    ]);

    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "copying_worktree_includes",
      command: ".worktreeinclude",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("2 / 4")).toBeInTheDocument(),
    );
    expect(
      within(progressDialog)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
    ]);
    expect(
      within(progressDialog).getByText("复制包含清单"),
    ).toBeInTheDocument();

    pendingStart.resolve({ sessionId: 506, issueId: issue.id });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("忽略他项目/他 Issue/非法事件、乱序旧阶段不回退、失败重试清空旧进度从步骤 1 开始", async () => {
    const user = userEvent.setup();
    const progress = captureStartProgressListener();
    const firstPending = createDeferred<StartAgentSessionResult>();
    const issue = makeIssueBoardRecord({
      id: 108,
      number: 18,
      title: "过滤与重试复位",
      description: "验证过滤与重试复位",
      status: "backlog",
    });
    listIssuesMock.mockResolvedValue({ issues: [issue] });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
      hasWorktreeInclude: true,
    });
    startAgentSessionMock.mockReturnValueOnce(firstPending.promise);

    renderActivity("zh", { worktreeSetupCommand: "pnpm install" });
    await user.click(
      await screen.findByRole("button", { name: `运行 ${issue.title}` }),
    );
    const launchDialog = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    await waitFor(() =>
      expect(
        within(launchDialog).getByRole("button", { name: "开始" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(launchDialog).getByRole("button", { name: "开始" }),
    );

    const progressDialog = await screen.findByRole("dialog");
    expect(within(progressDialog).getByText("1 / 4")).toBeInTheDocument();

    // 他项目、他 Issue、非法载荷均忽略
    progress.emit({
      projectId: 999,
      issueId: issue.id,
      phase: "starting_session",
    });
    progress.emit({
      projectId: 1,
      issueId: issue.id + 1,
      phase: "starting_session",
    });
    progress.emitRaw({ projectId: 1, issueId: issue.id, phase: "unknown" });
    expect(within(progressDialog).getByText("1 / 4")).toBeInTheDocument();

    // 先跳到 starting_session，再收到旧阶段 creating_worktree 不回退，但更新该步命令
    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "starting_session",
    });
    await waitFor(() =>
      expect(within(progressDialog).getByText("4 / 4")).toBeInTheDocument(),
    );
    progress.emit({
      projectId: 1,
      issueId: issue.id,
      phase: "creating_worktree",
      command: "git worktree add -B issue-18 /tmp/wt-18 main",
    });
    expect(
      await within(progressDialog).findByText(
        "git worktree add -B issue-18 /tmp/wt-18 main",
      ),
    ).toBeInTheDocument();
    expect(within(progressDialog).getByText("4 / 4")).toBeInTheDocument();
    expect(within(progressDialog).getAllByRole("listitem")[3]).toHaveAttribute(
      "aria-current",
      "step",
    );

    // 失败后恢复 RunDialog，重试从 1 / 4 与基于 main 开始
    firstPending.reject(new Error("launch failed once"));
    const restoredDialog = await screen.findByRole("dialog", {
      name: `启动执行 #${issue.number}`,
    });
    expect(
      await within(restoredDialog).findByText("launch failed once"),
    ).toBeInTheDocument();

    const retryPending = createDeferred<StartAgentSessionResult>();
    startAgentSessionMock.mockReturnValueOnce(retryPending.promise);
    await user.click(
      within(restoredDialog).getByRole("button", { name: "开始" }),
    );

    const retryProgress = await screen.findByRole("dialog");
    expect(within(retryProgress).getByText("1 / 4")).toBeInTheDocument();
    expect(within(retryProgress).getByText("基于 main")).toBeInTheDocument();
    expect(
      within(retryProgress).queryByText(
        "git worktree add -B issue-18 /tmp/wt-18 main",
      ),
    ).not.toBeInTheDocument();
    expect(within(retryProgress).getAllByRole("listitem")[0]).toHaveAttribute(
      "aria-current",
      "step",
    );

    retryPending.resolve({ sessionId: 507, issueId: issue.id });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("buildIssueStartAttemptContext 与 useIssueSessionStartProgress 覆盖空解析回退、重复阶段幂等更新与非启动态过滤", () => {
    const missingWorkflowContext = buildIssueStartAttemptContext({
      workspaceMode: "worktree",
      targetBranch: "main",
      hasWorktreeInclude: undefined,
      worktreeSetupCommand: "",
      isReopen: false,
      launchMode: "workflow",
      selectedProfile: null,
      selectedModelId: null,
      selectedWorkflow: null,
      workflowLaunchResolution: null,
      profiles: [],
    });
    expect(missingWorkflowContext).toEqual({
      workspaceMode: "worktree",
      targetBranch: "main",
      hasWorktreeInclude: false,
      worktreeSetupCommand: "",
      isReopen: false,
      launchMode: "workflow",
      sessionDetail: null,
    });

    const missingAgentContext = buildIssueStartAttemptContext({
      workspaceMode: "worktree",
      targetBranch: "main",
      hasWorktreeInclude: true,
      worktreeSetupCommand: "pnpm test",
      isReopen: false,
      launchMode: "workflow",
      selectedProfile: null,
      selectedModelId: null,
      selectedWorkflow: { name: "发布流" },
      workflowLaunchResolution: { agentProfileId: 999 },
      profiles: [CODEX_PROFILE],
    });
    expect(missingAgentContext.sessionDetail).toBe("发布流");

    const emptyDirectContext = buildIssueStartAttemptContext({
      workspaceMode: "current_branch",
      targetBranch: "main",
      worktreeSetupCommand: "",
      isReopen: true,
      launchMode: "direct",
      selectedProfile: null,
      selectedModelId: null,
      selectedWorkflow: null,
      workflowLaunchResolution: null,
      profiles: [],
    });
    expect(emptyDirectContext.sessionDetail).toBeNull();

    const progress = captureStartProgressListener();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const initialHookProps: {
      issueId: number | null;
      isStartingSession: boolean;
      startContext: ReturnType<typeof buildIssueStartAttemptContext> | null;
    } = {
      issueId: 10,
      isStartingSession: false,
      startContext: null,
    };
    const { result, rerender } = renderHook(
      (props) =>
        useIssueSessionStartProgress({
          projectId: 1,
          ...props,
        }),
      {
        wrapper,
        initialProps: initialHookProps,
      },
    );

    // 非启动态忽略匹配事件；startContext=null 仅保留 1 步
    progress.emit({
      projectId: 1,
      issueId: 10,
      phase: "running_setup_command",
      command: "echo ignored",
    });
    expect(result.current.steps.map((step) => step.key)).toEqual([
      "starting_session",
    ]);

    // 启动中但 issueId=null 时忽略事件
    rerender({
      issueId: null,
      isStartingSession: true,
      startContext: missingAgentContext,
    });
    progress.emit({
      projectId: 1,
      issueId: 10,
      phase: "running_setup_command",
      command: "echo ignored",
    });
    expect(result.current.activeIndex).toBe(0);

    // 传入合法 issueId：先无 command 到达，再带 command 到达更新，再重复同 command / 无 command 保持幂等
    rerender({
      issueId: 10,
      isStartingSession: true,
      startContext: missingAgentContext,
    });
    progress.emit({
      projectId: 1,
      issueId: 10,
      phase: "creating_worktree",
    });
    expect(result.current.steps[0].detail).toBe("基于 main");

    progress.emit({
      projectId: 1,
      issueId: 10,
      phase: "creating_worktree",
      command: "git worktree add -B issue-10 /tmp/wt-10 main",
    });
    expect(result.current.steps[0].detail).toBe(
      "git worktree add -B issue-10 /tmp/wt-10 main",
    );

    const prevSteps = result.current.steps;
    progress.emit({
      projectId: 1,
      issueId: 10,
      phase: "creating_worktree",
      command: "git worktree add -B issue-10 /tmp/wt-10 main",
    });
    progress.emit({
      projectId: 1,
      issueId: 10,
      phase: "creating_worktree",
    });
    expect(result.current.steps).toEqual(prevSteps);
  });
});
