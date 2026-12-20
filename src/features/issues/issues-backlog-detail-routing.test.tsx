import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import "../../shared/styles/issue-detail.css";

import { I18nProvider } from "../../shared/i18n/i18n";
import { listSavedAgentSkills } from "../../shared/agent-skills/managed-skill-commands";
import { listAgentProfiles } from "../../shared/commands/agent-profile-commands";
import { listAgentTeams } from "../../shared/commands/agent-team-commands";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import { getIssueBoardStageSettings } from "../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import {
  advanceIssueStatus,
  createIssue,
  getIssueTimeline,
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  updateIssue,
  type IssueRecord,
  type IssueStatus,
} from "./issue-commands";
import {
  applyIssueRecovery,
  getIssueDetail,
  refreshIssueRemoteAvailability,
  retryIssueCompletionWriteback,
} from "./issue-detail/issue-detail-commands";
import { isIssueEditorOpen } from "./issue-detail/issue-detail-mode";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

const crossMocks = vi.hoisted(() => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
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
    advanceIssueStatus: vi.fn(),
    createIssue: vi.fn(),
    getIssueTimeline: vi.fn(),
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
    updateIssue: vi.fn(),
  };
});
vi.mock("./issue-detail/issue-detail-commands", () => ({
  applyIssueRecovery: vi.fn(),
  getIssueDetail: vi.fn(),
  refreshIssueRemoteAvailability: vi.fn(() => new Promise(() => {})),
  retryIssueCompletionWriteback: vi.fn(),
}));
vi.mock(
  "../../shared/issues/issue-board-stage-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/issues/issue-board-stage-commands")
      >();
    return {
      ...actual,
      getIssueBoardStageSettings: vi.fn(),
    };
  },
);
vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: crossMocks.getProjectIssueSourceSettings,
  updateProjectIssueSourceSettings: crossMocks.updateProjectIssueSourceSettings,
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

function makeIssue(
  overrides: Partial<IssueBoardRecord> = {},
): IssueBoardRecord {
  return makeIssueBoardRecord({
    id: 101,
    number: 10,
    title: "待办详情测试任务",
    description: "任务描述正文",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    statusChangedAt: 1_700_000_000_000,
    ...overrides,
  });
}

function buildStatusTotals(items: readonly IssueRecord[]) {
  const totals: Record<IssueStatus, number> = {
    planning: 0,
    backlog: 0,
    running: 0,
    review: 0,
    blocked: 0,
    completed: 0,
    cancelled: 0,
  };
  for (const item of items) {
    totals[item.status] += 1;
  }
  return totals;
}

describe("IssuesActivity backlog/planning 统一详情路由与精简编辑页", () => {
  let currentIssues: IssueBoardRecord[];

  beforeAll(async () => {
    // IssueEditablePage / IssueReadOnlyPage 为 React.lazy 动态 chunk；首次冷加载易突破 findBy/waitFor 默认 1s 超时，预热模块缓存消除抖动。
    await import("./issue-detail/issue-editable-page");
    await import("./issue-detail/issue-read-only-page");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetIssuePageStateCacheForTests();
    currentIssues = [
      makeIssue({
        id: 101,
        number: 11,
        title: "本地待办任务",
        status: "backlog",
        source: "local",
      }),
      makeIssue({
        id: 102,
        number: 12,
        title: "本地待规划任务",
        status: "planning",
        source: "local",
      }),
      makeIssue({
        id: 103,
        number: 13,
        title: "远端镜像待办任务",
        status: "backlog",
        source: "remote",
        provider: "github",
        externalNumber: 88,
      }),
      makeIssue({
        id: 104,
        number: 14,
        title: "进行中任务",
        status: "running",
        source: "local",
        linkedSessionId: 901,
        linkedSessionStatus: "running",
      }),
    ];

    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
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
    crossMocks.updateProjectIssueSourceSettings.mockResolvedValue({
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
    vi.mocked(listIssues).mockImplementation(async () => ({
      issues: currentIssues,
      statusTotals: buildStatusTotals(currentIssues),
    }));
    vi.mocked(getIssueTimeline).mockResolvedValue({ entries: [] });
    vi.mocked(getIssueDetail).mockResolvedValue({
      projection: null,
      linkedChangeRequests: [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });
    vi.mocked(refreshIssueRemoteAvailability).mockImplementation(
      () => new Promise(() => {}),
    );
    vi.mocked(applyIssueRecovery).mockResolvedValue({
      projection: null,
      linkedChangeRequests: [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });
    vi.mocked(retryIssueCompletionWriteback).mockResolvedValue();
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
    vi.mocked(listWorkflowDefinitions).mockResolvedValue({ workflows: [] });
    vi.mocked(listAgentTeams).mockResolvedValue({ teams: [] });
  });

  afterEach(() => {
    cleanup();
  });

  it("isIssueEditorOpen 仅在 create 或 edit+readOnlyEditRequested 时返回 true", () => {
    expect(
      isIssueEditorOpen({
        dialogMode: null,
        readOnlyEditRequested: true,
      }),
    ).toBe(false);
    expect(
      isIssueEditorOpen({
        dialogMode: "create",
        readOnlyEditRequested: false,
      }),
    ).toBe(true);
    expect(
      isIssueEditorOpen({
        dialogMode: "edit",
        readOnlyEditRequested: false,
      }),
    ).toBe(false);
    expect(
      isIssueEditorOpen({
        dialogMode: "edit",
        readOnlyEditRequested: true,
      }),
    ).toBe(true);
  });

  it("点击 backlog 卡片进入方案 A 详情页且不聚焦标题；点编辑进入精简编辑页，保存与返回均回详情页", async () => {
    const user = userEvent.setup();
    vi.mocked(updateIssue).mockImplementation(async (input) => {
      const target = currentIssues.find((item) => item.id === input.issueId)!;
      const updated: IssueBoardRecord = {
        ...target,
        title: input.title ?? target.title,
        description: input.description ?? target.description,
        updatedAt: 1_700_000_001_000,
      };
      currentIssues = currentIssues.map((item) =>
        item.id === updated.id ? updated : item,
      );
      return updated;
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    const cardButton = await screen.findByRole("button", {
      name: "本地待办任务",
    });
    await user.click(cardButton);

    const detailRegion = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    expect(screen.queryByRole("form", { name: "编辑 Issue" })).toBeNull();
    expect(screen.queryByLabelText("标题")).toBeNull();
    expect(
      within(detailRegion).getByRole("button", { name: "编辑" }),
    ).toBeInTheDocument();
    expect(
      within(detailRegion).getByRole("button", { name: "启动执行" }),
    ).toBeInTheDocument();
    expect(
      within(detailRegion).getByRole("region", { name: "Issue 属性" }),
    ).toBeInTheDocument();

    await user.click(
      within(detailRegion).getByRole("button", { name: "编辑" }),
    );

    const editForm = await screen.findByRole(
      "form",
      { name: "编辑 Issue" },
      { timeout: 5000 },
    );
    const titleInput = within(editForm).getByLabelText("标题");
    expect(titleInput).toHaveFocus();

    // 精简编辑页顶栏：仅留返回与保存，无运行/删除/状态下拉
    expect(
      within(editForm).getByRole("button", { name: "返回" }),
    ).toBeInTheDocument();
    expect(
      within(editForm).getByRole("button", { name: "保存" }),
    ).toBeInTheDocument();
    expect(within(editForm).queryByRole("button", { name: "运行" })).toBeNull();
    expect(within(editForm).queryByRole("button", { name: "删除" })).toBeNull();
    expect(
      within(editForm).queryByRole("button", { name: "打开状态选项" }),
    ).toBeNull();

    await user.clear(titleInput);
    await user.type(titleInput, "已保存的新待办标题");
    await user.click(within(editForm).getByRole("button", { name: "保存" }));

    const updatedDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    expect(updateIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 101,
        title: "已保存的新待办标题",
      }),
    );
    expect(
      within(updatedDetail).getByRole("heading", {
        name: /已保存的新待办标题/,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "编辑 Issue" })).toBeNull();

    // 再次进入编辑后点返回，也回到详情页且不重复保存
    await user.click(
      within(updatedDetail).getByRole("button", { name: "编辑" }),
    );
    const secondEditForm = await screen.findByRole("form", {
      name: "编辑 Issue",
    });
    await user.click(
      within(secondEditForm).getByRole("button", { name: "返回" }),
    );

    const returnedDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    expect(
      within(returnedDetail).getByRole("heading", {
        name: /已保存的新待办标题/,
      }),
    ).toBeInTheDocument();
    expect(updateIssue).toHaveBeenCalledTimes(1);
  });

  it("点击 planning 与远端 remote backlog 卡片均进详情页，新建表单保留阶段与来源并在创建后返回看板", async () => {
    const user = userEvent.setup();
    vi.mocked(createIssue).mockImplementation(async (input) => {
      const created: IssueBoardRecord = makeIssue({
        id: 199,
        number: 20,
        title: input.title,
        description: input.description,
        status: input.status ?? "backlog",
        source: "local",
      });
      currentIssues = [...currentIssues, created];
      return created;
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "本地待规划任务" }),
    );
    const planningDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    expect(screen.queryByRole("form", { name: "编辑 Issue" })).toBeNull();
    expect(
      within(planningDetail).getByRole("button", { name: "编辑" }),
    ).toBeInTheDocument();
    await user.click(
      within(planningDetail).getByRole("button", { name: "返回" }),
    );

    await user.click(
      await screen.findByRole("button", { name: "远端镜像待办任务" }),
    );
    const remoteDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    expect(screen.queryByRole("form", { name: "编辑 Issue" })).toBeNull();
    await user.click(
      within(remoteDetail).getByRole("button", { name: "返回" }),
    );

    await user.click(await screen.findByRole("button", { name: "新建 Issue" }));
    const createForm = await screen.findByRole("form", { name: "新建 Issue" });
    expect(
      within(createForm).getByRole("combobox", { name: "初始阶段" }),
    ).toBeInTheDocument();
    expect(
      within(createForm).getByRole("button", { name: "创建 Issue" }),
    ).toBeInTheDocument();

    const titleInput = within(createForm).getByLabelText("标题");
    expect(titleInput).toHaveFocus();
    await user.type(titleInput, "全新创建任务");
    await user.click(
      within(createForm).getByRole("button", { name: "创建 Issue" }),
    );

    expect(
      await screen.findByRole("button", { name: "全新创建任务" }),
    ).toBeInTheDocument();
    expect(createIssue).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("form", { name: "新建 Issue" })).toBeNull();
  });

  it("requestedIssue 恢复 backlog 直接进详情页，running 详情页经更多菜单编辑时自动聚焦标题框", async () => {
    const user = userEvent.setup();
    const first = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssue={{ issueId: 101 }} />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "Issue 详情" });
    expect(screen.queryByRole("form", { name: "编辑 Issue" })).toBeNull();
    expect(screen.queryByLabelText("标题")).toBeNull();
    first.unmount();

    resetIssuePageStateCacheForTests();
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssue={{ issueId: 104 }} />
      </I18nProvider>,
    );

    const runningDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    await within(runningDetail).findByRole("heading", {
      name: /进行中任务/,
    });
    await user.click(
      within(runningDetail).getByRole("button", { name: "更多 issue 操作" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑 Issue" }),
    );

    const editForm = await screen.findByRole(
      "form",
      { name: "编辑 Issue" },
      { timeout: 5000 },
    );
    expect(within(editForm).getByLabelText("标题")).toHaveFocus();
  });

  it("在 planning 详情页点击右侧启动执行直接打开 IssueRunDialog，零 confirm 与零 updateIssue", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "本地待规划任务" }),
    );
    const detailRegion = await screen.findByRole("region", {
      name: "Issue 详情",
    });

    await user.click(
      within(detailRegion).getByRole("button", { name: "启动执行" }),
    );

    await screen.findByRole("dialog", { name: "启动执行 #12" });
    expect(screen.queryByText("确定要执行吗？")).toBeNull();
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("详情页状态下拉将 planning 切换为 backlog 及从 running 切回 backlog 均留在详情页并原地刷新", async () => {
    const user = userEvent.setup();
    vi.mocked(advanceIssueStatus).mockImplementation(async (input) => {
      const target = currentIssues.find((item) => item.id === input.issueId)!;
      const updated: IssueBoardRecord = {
        ...target,
        status: input.targetStatus,
        statusChangedAt: 1_700_000_002_000,
      };
      currentIssues = currentIssues.map((item) =>
        item.id === updated.id ? updated : item,
      );
      return updated;
    });

    const first = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssue={{ issueId: 102 }} />
      </I18nProvider>,
    );

    const planningDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    await within(planningDetail).findByRole("heading", {
      name: /本地待规划任务/,
    });
    await user.click(
      within(planningDetail).getByRole("button", { name: "打开状态选项" }),
    );
    await user.click(
      within(planningDetail).getByRole("menuitem", { name: "待办" }),
    );

    const stayedDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    expect(
      within(stayedDetail).getByRole("button", { name: "打开状态选项" }),
    ).toHaveTextContent("待办");
    expect(
      within(stayedDetail).getByRole("button", { name: "编辑" }),
    ).toBeInTheDocument();
    expect(
      within(stayedDetail).getByRole("button", { name: "启动执行" }),
    ).toBeInTheDocument();
    first.unmount();

    resetIssuePageStateCacheForTests();
    currentIssues = currentIssues.map((item) =>
      item.id === 104
        ? { ...item, linkedSessionId: null, linkedSessionStatus: null }
        : item,
    );
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssue={{ issueId: 104 }} />
      </I18nProvider>,
    );

    const runningDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    await within(runningDetail).findByRole("heading", {
      name: /进行中任务/,
    });
    expect(
      within(runningDetail).queryByRole("button", { name: "编辑" }),
    ).toBeNull();
    expect(
      within(runningDetail).queryByRole("button", { name: "启动执行" }),
    ).toBeNull();

    await user.click(
      within(runningDetail).getByRole("button", { name: "打开状态选项" }),
    );
    await user.click(
      within(runningDetail).getByRole("menuitem", { name: "待办" }),
    );
    await user.click(await screen.findByRole("button", { name: "确认" }));

    const backToBacklogDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    expect(
      within(backToBacklogDetail).getByRole("button", { name: "编辑" }),
    ).toBeInTheDocument();
    expect(
      within(backToBacklogDetail).getByRole("button", { name: "启动执行" }),
    ).toBeInTheDocument();
  });

  it("进入只读详情时复用父级标签目录颜色且不重复调用 listProjectLabels", async () => {
    const user = userEvent.setup();
    crossMocks.listProjectLabels.mockResolvedValue({
      labels: [
        {
          id: 1,
          name: "perf",
          scope: "project",
          projectId: 1,
          color: "#22aa88",
          workflowSkill: null,
          workflowIds: [],
          skillIds: [],
          del: 0,
        },
      ],
    });
    currentIssues = currentIssues.map((item) =>
      item.id === 103 ? { ...item, labels: [], remoteLabels: ["perf"] } : item,
    );
    vi.mocked(getIssueDetail).mockResolvedValue({
      projection: {
        provider: "github",
        repo: "acme/redwhisk",
        externalUrl: "https://github.com/acme/redwhisk/issues/88",
        remoteState: "open",
        authorLogin: "lin",
        assignees: [],
        labels: ["perf"],
      },
      linkedChangeRequests: [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    const cardButton = await screen.findByRole("button", {
      name: "远端镜像待办任务",
    });
    await user.click(cardButton);

    const detailRegion = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    const labelGroup = await within(detailRegion).findByRole("group", {
      name: "标签",
    });
    expect(
      within(detailRegion)
        .getByRole("region", { name: "Issue 属性" })
        .contains(labelGroup),
    ).toBe(true);

    await waitFor(() => {
      const chip = within(labelGroup).getByText("perf");
      expect(chip).toHaveClass(
        "issue-detail__readonly-label",
        "issue-detail__readonly-label--colored",
      );
      expect(chip).toHaveStyle({ backgroundColor: "#22aa88" });
      expect(window.getComputedStyle(chip).color).toBe("rgb(255, 255, 255)");
    });
    expect(crossMocks.listProjectLabels).toHaveBeenCalledTimes(1);
  });
});
