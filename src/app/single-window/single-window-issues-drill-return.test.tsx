import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  injectAgentSessionPrompt,
  listAgentProfileModels,
  listAgentSessions,
  resumeAgentSession,
} from "../../features/agents/agent-session-commands";
import {
  listProjectChangeRequests,
  syncProjectChangeRequests,
} from "../../features/issues/change-request-commands";
import {
  advanceIssueStatus,
  completeIssueFlow,
  createIssue,
  deleteIssue,
  getIssueTimeline,
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  markIssueReview,
  startAgentSession,
  updateIssue,
} from "../../features/issues/issue-commands";
import { getIssueDetail } from "../../features/issues/issue-detail/issue-detail-commands";
import {
  getIssueSyncStatus,
  syncProjectIssues,
  type IssueBoardRecord,
} from "../../features/issues/issue-mirror-commands";
import { resetIssuePageStateCacheForTests } from "../../features/issues/issues-activity-cache";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import {
  getProjectIssueSourceSettings,
  updateProjectIssueSourceSettings,
} from "../../features/settings/issue-source-commands";
import { listProjectLabels } from "../../features/settings/settings-commands";
import { ensureProjectTerminals } from "../../features/terminals/project-terminal-commands";
import { getLastUsedAgentLaunch } from "../../shared/commands/agent-launch-preference-commands";
import { listAgentProfiles } from "../../shared/commands/agent-profile-commands";
import { listAgentTeams } from "../../shared/commands/agent-team-commands";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import { startWorkflowRun } from "../../shared/commands/workflow-run-commands";
import { listSavedAgentSkills } from "../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { setRichTextEditorValue } from "../../test/rich-text-editor-helpers";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyAgentProfileListResponse,
  makeEmptyChangeRequestListResponse,
  makeEmptyEnsureProjectTerminalsResult,
  makeEmptyProjectLabelListResponse,
  makeEmptySavedAgentSkillListResponse,
  makeSingleWindowAgentProfile,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { toSingleWindowProjectSummary } from "./single-window-types";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  unlisten: vi.fn(),
}));

const sessionPaneCallbacks = vi.hoisted(() => ({
  onOpenIssue: null as
    | null
    | ((req: {
        issueId: number;
        projectId: number;
        sessionId: number;
      }) => void),
  onLinkedIssueDeleted: null as
    | null
    | ((projectId: number, issueId: number) => void),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      const entry = { eventName, callback };
      tauriEventMocks.listeners.push(entry);
      return Promise.resolve(() => {
        tauriEventMocks.unlisten();
        const index = tauriEventMocks.listeners.indexOf(entry);
        if (index >= 0) {
          tauriEventMocks.listeners.splice(index, 1);
        }
      });
    },
  ),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
  invoke: vi.fn(),
}));
vi.mock("../../features/agents/agent-session-commands", () => ({
  injectAgentSessionPrompt: vi.fn(),
  listAgentProfileModels: vi.fn(),
  listAgentSessions: vi.fn(),
  resumeAgentSession: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));
vi.mock("../../shared/commands/agent-launch-preference-commands", () => ({
  getLastUsedAgentLaunch: vi.fn(),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    completeIssueFlow: vi.fn(),
    createIssue: vi.fn(),
    deleteIssue: vi.fn(),
    getIssueTimeline: vi.fn(),
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
    markIssueReview: vi.fn(),
    startAgentSession: vi.fn(),
    updateIssue: vi.fn(),
  };
});
vi.mock("../../features/issues/issue-detail/issue-detail-commands", () => ({
  applyIssueRecovery: vi.fn(),
  getIssueDetail: vi.fn(),
  refreshIssueRemoteAvailability: vi.fn(() => new Promise(() => {})),
  retryIssueCompletionWriteback: vi.fn(),
}));
vi.mock(
  "../../features/issues/issue-mirror-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../features/issues/issue-mirror-commands")
      >();
    return {
      ...actual,
      getIssueSyncStatus: vi.fn(),
      syncProjectIssues: vi.fn(),
    };
  },
);
vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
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
vi.mock(
  "../../shared/commands/workflow-run-commands",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../shared/commands/workflow-run-commands")
    >()),
    listWorkflowRuns: vi.fn().mockResolvedValue({ runs: [] }),
    startWorkflowRun: vi.fn(),
  }),
);
vi.mock("../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn(),
}));
vi.mock("../../features/settings/settings-commands", () => ({
  listAgentProfiles: vi.fn(),
  listProjectLabels: vi.fn(),
  listSavedAgentSkills: vi.fn(),
}));
vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn(),
}));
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
vi.mock("../../features/agents/single-window/single-window-draft-view", () => ({
  SingleWindowDraftView: () => <div data-testid="mock-draft-view" />,
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: ({
      selectedSession,
      onOpenIssue,
      onLinkedIssueDeleted,
    }: {
      selectedSession: { sessionId: number; projectId: number } | null;
      onOpenIssue?: (req: {
        issueId: number;
        projectId: number;
        sessionId: number;
      }) => void;
      onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
    }) => {
      sessionPaneCallbacks.onOpenIssue = onOpenIssue ?? null;
      sessionPaneCallbacks.onLinkedIssueDeleted = onLinkedIssueDeleted ?? null;
      return (
        <div data-testid="mock-sessions-pane">
          <span>
            {selectedSession
              ? `SessionPane:${selectedSession.sessionId}`
              : "SessionPane:empty"}
          </span>
          <button
            type="button"
            onClick={() =>
              onOpenIssue?.({ issueId: 201, projectId: 2, sessionId: 500 })
            }
          >
            从会话打开 Beta Issue
          </button>
          <button type="button" onClick={() => onLinkedIssueDeleted?.(2, 201)}>
            删除会话关联 Issue 201
          </button>
        </div>
      );
    },
  }),
);
vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));
vi.mock("../../features/issues/change-request-panel", () => ({
  ChangeRequestPanel: () => <div data-testid="mock-pr-panel" />,
}));
vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-code-activity">Code:{projectId}</div>
  ),
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-changes-activity">Changes:{projectId}</div>
  ),
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-terminals-activity">Terminals:{projectId}</div>
  ),
}));
vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => <div data-testid="mock-unified-settings" />,
}));

function makeIssue(
  overrides: Partial<IssueBoardRecord> = {},
): IssueBoardRecord {
  return makeIssueBoardRecord({
    title: "默认测试 Issue",
    ...overrides,
  });
}

function renderWorkbench() {
  return render(
    <I18nProvider initialLocale="zh">
      <SingleWindowWorkbenchApp />
    </I18nProvider>,
  );
}

describe("SingleWindow 全局态下钻退出与 Issue 计数保持", () => {
  beforeAll(async () => {
    await import("../../features/issues/issue-detail/issue-editable-page");
    await import("../../features/issues/issue-detail/issue-read-only-page");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    tauriEventMocks.listeners.length = 0;
    sessionPaneCallbacks.onOpenIssue = null;
    sessionPaneCallbacks.onLinkedIssueDeleted = null;
    resetIssuePageStateCacheForTests();

    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [
        makeSingleWindowProjectItem(1, "Alpha"),
        makeSingleWindowProjectItem(2, "Beta"),
      ],
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 500,
          projectId: 2,
          projectName: "Beta",
          title: "Beta 会话",
        }),
      ],
    });
    vi.mocked(getProjectIssueSourceSettings).mockResolvedValue({
      ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
      issueSourceMode: "local",
    });
    vi.mocked(updateProjectIssueSourceSettings).mockResolvedValue({
      ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
      issueSourceMode: "local",
    });
    vi.mocked(getIssueSyncStatus).mockResolvedValue({
      lastSyncedAt: null,
      syncError: null,
    });
    vi.mocked(syncProjectIssues).mockResolvedValue({ outcome: "synced" });
    vi.mocked(getProjectGitBranches).mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
    });
    vi.mocked(getIssueWorktreeStatus).mockResolvedValue({
      exists: false,
      canDelete: false,
      workspaceBranch: null,
      workspacePath: null,
    });
    vi.mocked(listAgentProfiles).mockImplementation(async (input) =>
      input.scope === "global"
        ? makeEmptyAgentProfileListResponse([makeSingleWindowAgentProfile()])
        : makeEmptyAgentProfileListResponse(),
    );
    vi.mocked(listAgentProfileModels).mockResolvedValue({
      models: [],
      isReadOnly: true,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: true,
      },
    });
    vi.mocked(getLastUsedAgentLaunch).mockResolvedValue({
      agentProfileId: null,
      modelId: null,
    });
    vi.mocked(listProjectLabels).mockResolvedValue(
      makeEmptyProjectLabelListResponse(),
    );
    vi.mocked(listSavedAgentSkills).mockResolvedValue(
      makeEmptySavedAgentSkillListResponse(),
    );
    vi.mocked(listAgentTeams).mockResolvedValue({
      teams: [
        {
          id: 1,
          name: "默认小队",
          description: "",
          isDefault: true,
          enableLeader: false,
          leaderMemberId: null,
          maxDispatchRounds: 1,
          members: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    vi.mocked(listWorkflowDefinitions).mockResolvedValue({
      workflows: [
        {
          id: 1,
          name: "标准研发交付",
          defaultTeamId: 1,
          templateKey: "fullstack",
          isDefault: true,
          nodes: [
            {
              id: "impl",
              name: "实施",
              nodeType: "interactive",
              enabled: true,
              optional: false,
              rejectToNodeId: null,
              maxReworks: 1,
              reportMode: "card",
              instruction: "",
              teamMemberId: null,
              modelOverride: null,
              requireConfirmAfter: false,
              command: "",
              timeoutSec: 60,
              approvalChecklist: "",
              subWorkflowId: null,
            },
          ],
          boundProjectNames: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    vi.mocked(ensureProjectTerminals).mockResolvedValue(
      makeEmptyEnsureProjectTerminalsResult(),
    );
    vi.mocked(listProjectChangeRequests).mockResolvedValue(
      makeEmptyChangeRequestListResponse(),
    );
    vi.mocked(syncProjectChangeRequests).mockResolvedValue({
      outcome: "synced",
      errorCode: null,
    });
    vi.mocked(getIssueDetail).mockResolvedValue({
      projection: null,
      linkedChangeRequests: [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });
    vi.mocked(getIssueTimeline).mockResolvedValue({ entries: [] });
    vi.mocked(injectAgentSessionPrompt).mockResolvedValue({
      delivered: true,
    } as never);
    vi.mocked(resumeAgentSession).mockResolvedValue(undefined as never);

    vi.mocked(listIssues).mockImplementation(async (input) => {
      if (input.projectId === null) {
        return {
          issues: [
            makeIssue({
              id: 101,
              projectId: 1,
              number: 11,
              title: "Alpha 待办任务",
              description: "待办任务描述正文",
              status: "backlog",
            }),
            makeIssue({
              id: 201,
              projectId: 2,
              number: 22,
              title: "Beta 运行中任务",
              status: "running",
              linkedSessionId: 500,
              linkedSessionStatus: "running",
            }),
          ],
          statusTotals: {
            planning: 0,
            backlog: 1,
            running: 1,
            review: 0,
            blocked: 0,
            completed: 0,
            cancelled: 0,
          },
        };
      }
      if (input.projectId === 1) {
        return {
          issues: [
            makeIssue({
              id: 101,
              projectId: 1,
              number: 11,
              title: "Alpha 待办任务",
              description: "待办任务描述正文",
              status: "backlog",
            }),
          ],
          statusTotals: {
            planning: 0,
            backlog: 1,
            running: 0,
            review: 0,
            blocked: 0,
            completed: 0,
            cancelled: 0,
          },
        };
      }
      return {
        issues: [
          makeIssue({
            id: 201,
            projectId: 2,
            number: 22,
            title: "Beta 运行中任务",
            status: "running",
            linkedSessionId: 500,
            linkedSessionStatus: "running",
          }),
        ],
        statusTotals: {
          planning: 0,
          backlog: 0,
          running: 1,
          review: 0,
          blocked: 0,
          completed: 0,
          cancelled: 0,
        },
      };
    });
  });

  it("场景 1A: All 态打开 Issue 切离返回后顶部 Issues Tab 计数保留且保存后直接回到全局 Issues 看板", async () => {
    const user = userEvent.setup();
    vi.mocked(updateIssue).mockResolvedValue(
      makeIssue({
        id: 101,
        projectId: 1,
        number: 11,
        title: "Alpha 待办任务（已保存）",
        status: "backlog",
      }),
    );
    renderWorkbench();

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await screen.findByText("Alpha 待办任务");
    await waitFor(() => {
      const titleGroup = screen.getByRole("heading", {
        name: "Issues",
      }).parentElement;
      expect(titleGroup).toHaveTextContent(/^Issues$/);
      expect(titleGroup?.querySelector(".issue-board-tab__count")).toBeNull();
    });

    await user.click(screen.getByRole("button", { name: "Alpha 待办任务" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "编辑" }));
    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");

    // 切去会话再返回 Issues
    await user.click(within(nav).getByRole("button", { name: "执行" }));
    expect(await screen.findByTestId("mock-sessions-pane")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");
    expect(
      screen.queryByRole("heading", { name: "Issues" }),
    ).not.toBeInTheDocument();

    const titleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(titleInput);
    await user.type(titleInput, "Alpha 待办任务（已保存）");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(document.querySelector(".activity-surface--issues")).toBeNull();
  });

  it("场景 1B-1: All 态下钻新建提交与删除 Issue 后均直接回到全局 Issues 看板", async () => {
    const user = userEvent.setup();
    vi.mocked(createIssue).mockResolvedValue(
      makeIssue({
        id: 109,
        projectId: 1,
        number: 19,
        title: "全局新建的新任务",
        status: "backlog",
      }),
    );
    vi.mocked(deleteIssue).mockResolvedValue({ deleted: true } as never);
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });

    // 新建提交 -> 回到全局看板
    await user.click(screen.getByRole("button", { name: "新建 Issue" }));
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    await user.click(within(listbox).getByRole("option", { name: "Alpha" }));
    await user.type(await screen.findByLabelText("标题"), "全局新建的新任务");
    await setRichTextEditorValue("任务正文");
    await user.click(screen.getByRole("button", { name: "创建 Issue" }));

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 删除 -> 进详情页更多菜单删除并回到全局看板
    await user.click(screen.getByRole("button", { name: "Alpha 待办任务" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更多 issue 操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "删除" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "删除" }),
    );

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("场景 1B-2: All 态下钻退回待办、重新打开已完成 Issue、以及只读转编辑保存遵循正确返回边界", async () => {
    const user = userEvent.setup();
    vi.mocked(listIssues).mockImplementation(async (input) => {
      if (input.projectId === null) {
        return {
          issues: [
            makeIssue({
              id: 201,
              projectId: 2,
              number: 22,
              title: "Beta 运行中任务",
              status: "running",
              linkedSessionId: 500,
              linkedSessionStatus: "running",
            }),
            makeIssue({
              id: 202,
              projectId: 2,
              number: 23,
              title: "Beta 已完成未合入",
              status: "completed",
            }),
          ],
          statusTotals: {
            planning: 0,
            backlog: 0,
            running: 1,
            review: 0,
            blocked: 0,
            completed: 1,
            cancelled: 0,
          },
        };
      }
      return {
        issues: [
          makeIssue({
            id: 201,
            projectId: 2,
            number: 22,
            title: "Beta 运行中任务",
            status: "running",
            linkedSessionId: 500,
            linkedSessionStatus: "running",
          }),
          makeIssue({
            id: 202,
            projectId: 2,
            number: 23,
            title: "Beta 已完成未合入",
            status: "completed",
          }),
        ],
        statusTotals: {
          planning: 0,
          backlog: 0,
          running: 1,
          review: 0,
          blocked: 0,
          completed: 1,
          cancelled: 0,
        },
      };
    });
    vi.mocked(getIssueDetail).mockImplementation(async ({ issueId }) => ({
      projection: null,
      linkedChangeRequests:
        issueId === 202
          ? [
              {
                provider: "github",
                number: 77,
                title: "Closed unmerged PR",
                url: "https://github.com/org/repo/pull/77",
                sourceBranch: "feat/closed",
                targetBranch: "main",
                state: "closed",
                checksOk: 0,
                checksFailed: 0,
                checksPending: 0,
              },
            ]
          : [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    }));
    vi.mocked(advanceIssueStatus).mockResolvedValue(
      makeIssue({
        id: 201,
        projectId: 2,
        number: 22,
        title: "Beta 运行中任务",
        status: "backlog",
      }),
    );
    vi.mocked(updateIssue).mockResolvedValue(
      makeIssue({
        id: 201,
        projectId: 2,
        number: 22,
        title: "Beta 只读转编辑保存",
        status: "running",
        linkedSessionId: 500,
        linkedSessionStatus: "running",
      }),
    );

    renderWorkbench();
    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await screen.findByText("Beta 运行中任务");

    // 1. 只读转编辑保存应回到只读页（不退出下钻）
    await user.click(screen.getByRole("button", { name: "Beta 运行中任务" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更多 issue 操作" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑 Issue" }),
    );
    const titleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(titleInput);
    await user.type(titleInput, "Beta 只读转编辑保存");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    // 2. 退回待办 -> 留在详情页原地刷新后点返回回到全局看板
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(await screen.findByRole("menuitem", { name: "待办" }));
    const confirmBacklogDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmBacklogDialog).getByRole("button", { name: "确认" }),
    );

    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "编辑" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 3. 重新打开已完成 Issue -> 直接回到全局看板
    await user.click(screen.getByRole("button", { name: "Beta 已完成未合入" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", { name: "打开关联 PR 选项" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "重新打开 Issue" }),
    );

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("场景 1B-3: 全局看板点运行取消弹窗回到全局看板；编辑页点运行取消留在编辑页；启动后与会话往返切回 Issues 回到全局看板", async () => {
    const user = userEvent.setup();
    vi.mocked(startAgentSession).mockResolvedValue({
      issueId: 101,
      sessionId: 501,
    });
    vi.mocked(startWorkflowRun).mockResolvedValue({
      run: { id: 1, issueId: 101, anchorSessionId: 501 },
      nodes: [],
    } as never);
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 500,
          projectId: 2,
          projectName: "Beta",
          title: "Beta 会话",
        }),
        makeAgentSession({
          sessionId: 501,
          projectId: 1,
          projectName: "Alpha",
          issueId: 101,
          issueNumber: 11,
          issueTitle: "Alpha 待办任务",
          issueStatus: "running",
        }),
      ],
    });
    renderWorkbench();

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await screen.findByText("Alpha 待办任务");

    // 1. 全局看板直接点运行 -> 取消 Run 弹窗 -> 回到全局看板
    await user.click(
      screen.getByRole("button", { name: "运行 Alpha 待办任务" }),
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭运行弹窗" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 2. 详情页内直接点启动执行 -> 取消 Run 弹窗 -> 留在详情页（隔离反例）
    await user.click(screen.getByRole("button", { name: "Alpha 待办任务" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "启动执行" }));
    expect(
      await screen.findByRole("button", { name: "关闭运行弹窗" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭运行弹窗" }));
    expect(
      screen.getByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 2.5. 全局看板点运行并启动会话 -> 跳往 Session 后再切回 Issues 应回到全局看板
    await screen.findByText("Alpha 待办任务");
    await user.click(
      screen.getByRole("button", { name: "运行 Alpha 待办任务" }),
    );
    const runDialog = await screen.findByRole("dialog");
    const startButton = within(runDialog).getByRole("button", { name: "开始" });
    await waitFor(() => {
      expect(startButton).toBeEnabled();
    });
    await user.click(startButton);
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:501",
      );
    });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 2.6. 单项目看板直接点运行 -> 取消 Run 弹窗 -> 留在单项目看板（锁定 !onCloseToParent 分支）
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", { name: "运行 Alpha 待办任务" }),
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭运行弹窗" }));
    expect(
      screen.getByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "全局 Issues 看板" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /^Alpha \(切换项目范围\)$/ }),
    );
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await screen.findByText("Beta 运行中任务");

    // 3. 只读详情点「前往执行页处理 →」跳至 Session，再切回 Issues 应回到全局看板
    await user.click(screen.getByRole("button", { name: "Beta 运行中任务" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", { name: "前往执行页处理 →" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:500",
      );
    });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 4. 从会话打开 Issue 再点左上角返回回会话，再切回 Issues 应回到全局看板
    await user.click(within(nav).getByRole("button", { name: "执行" }));
    await user.click(
      screen.getByRole("button", { name: "从会话打开 Beta Issue" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toBeInTheDocument();
    });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 5. All 态下钻某 Issue 后切去会话删除该关联 Issue，再切回 Issues 应回到全局看板
    await user.click(screen.getByRole("button", { name: "Beta 运行中任务" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "执行" }));
    await user.click(
      screen.getByRole("button", { name: "删除会话关联 Issue 201" }),
    );
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("场景 1B-4: All 态完成冲突转交会话后切回 Issues 回到全局看板", async () => {
    const user = userEvent.setup();
    vi.mocked(markIssueReview).mockResolvedValue(
      makeIssue({
        id: 201,
        projectId: 2,
        number: 22,
        title: "Beta 运行中任务",
        status: "review",
        linkedSessionId: 500,
        linkedSessionStatus: "running",
      }),
    );
    vi.mocked(completeIssueFlow).mockResolvedValue({
      action: "blocked",
      mergeBlockReason: "merge_conflict",
      issue: makeIssue({
        id: 201,
        projectId: 2,
        number: 22,
        title: "Beta 运行中任务",
        status: "review",
        linkedSessionId: 500,
        linkedSessionStatus: "running",
      }),
      sessionId: 500,
      targetBranch: "main",
      workspaceBranch: "issue-22-beta",
      workspacePath: "/tmp/Beta-wt",
      drifted: false,
      message: "merge conflict",
    } as never);

    renderWorkbench();
    const nav = screen.getByRole("navigation", { name: "主导航" });
    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await screen.findByText("Beta 运行中任务");

    await user.click(screen.getByRole("button", { name: "Beta 运行中任务" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(await screen.findByRole("menuitem", { name: "已完成" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:500",
      );
    });

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("SingleWindowIssuesView 省略 globalIssueCount 与 onGlobalIssueCountChange 时回退本地状态", async () => {
    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "Alpha")),
    ];
    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView
          projects={projects}
          projectScope="all"
          issuesDrill={null}
          requestedIssue={null}
          issueCreateRequest={null}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={vi.fn()}
          onOpenIssueInProject={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      const titleGroup = screen.getByRole("heading", {
        name: "Issues",
      }).parentElement;
      expect(titleGroup).toHaveTextContent(/^Issues$/);
      expect(titleGroup?.querySelector(".issue-board-tab__count")).toBeNull();
    });
  });
});
