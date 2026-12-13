import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../features/agents/agent-session-commands";
import { listProjectChangeRequests } from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
} from "../../features/issues/issues-activity-cache";
import {
  getProjectIcon,
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { expectAlertDialog } from "../../test/alert-dialog-helpers";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

const childPropsCapture = vi.hoisted(() => ({
  sessionsPaneProps: null as {
    onLinkedIssueReturnedToBacklog?: (
      projectId: number,
      issueId: number,
      errorMessage?: string | null,
    ) => void;
    onOpenIssue?: (req: { issueId: number; projectId: number }) => void;
  } | null,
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
  isPermissionGranted: vi.fn().mockResolvedValue(true),
  removeActive: vi.fn().mockResolvedValue(undefined),
  requestPermission: vi.fn().mockResolvedValue("granted"),
  sendNotification: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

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
    listIssues: vi.fn(),
  };
});

vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));

vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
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

vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: (props: {
      onLinkedIssueReturnedToBacklog?: (
        projectId: number,
        issueId: number,
        errorMessage?: string | null,
      ) => void;
      onOpenIssue?: (req: { issueId: number; projectId: number }) => void;
    }) => {
      childPropsCapture.sessionsPaneProps = props;
      return <div data-testid="mock-sessions-pane">SessionsPane</div>;
    },
  }),
);

vi.mock("../../features/issues/issues-activity", () => ({
  IssuesActivity: ({
    projectId,
    requestedIssue,
  }: {
    projectId: number;
    requestedIssue?: { issueId?: number } | null;
  }) => (
    <div data-testid="mock-issues-activity">
      {`Issues:${projectId}:${requestedIssue?.issueId ?? "none"}`}
    </div>
  ),
}));

const listProjectsMock = vi.mocked(listProjects);
const initializeLocalDataMock = vi.mocked(initializeLocalData);
const getProjectIconMock = vi.mocked(getProjectIcon);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const listIssuesMock = vi.mocked(listIssues);
const listProjectChangeRequestsMock = vi.mocked(listProjectChangeRequests);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);

const PROJECTS = [
  makeSingleWindowProjectItem(1, "redwhisk"),
  makeSingleWindowProjectItem(2, "acme-api"),
];

function renderWorkbench() {
  return render(
    <I18nProvider initialLocale="zh">
      <SingleWindowWorkbenchApp />
    </I18nProvider>,
  );
}

describe("SingleWindowWorkbenchApp 退回待办自动跳转 Issues 看板", () => {
  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    childPropsCapture.sessionsPaneProps = null;
    initializeLocalDataMock.mockReset().mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockReset().mockResolvedValue({ projects: PROJECTS });
    getProjectIconMock
      .mockReset()
      .mockImplementation(async ({ projectId }) => ({
        projectId,
        dataUri: null,
      }));
    listAgentSessionsMock.mockReset().mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 202,
          projectId: 2,
          projectName: "acme-api",
          issueId: 18,
          issueNumber: 18,
          issueTitle: "返回看板测试 Issue",
          issueStatus: "running",
          status: "running",
        }),
      ],
    });
    listIssuesMock.mockReset().mockResolvedValue({
      issues: [],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    listProjectChangeRequestsMock
      .mockReset()
      .mockResolvedValue(makeEmptyChangeRequestListResponse());
    getProjectIssueSourceSettingsMock
      .mockReset()
      .mockResolvedValue(DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS);
  });

  it("All 态（含下钻后）触发 onLinkedIssueReturnedToBacklog 清缓存、退出下钻并切至全局 Issues 看板", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await user.click(screen.getByRole("button", { name: "执行" }));
    await waitFor(() => {
      expect(childPropsCapture.sessionsPaneProps).not.toBeNull();
    });

    // 先经由 Session 打开项目 2 的 Issue 18 进入 All 态下钻
    act(() => {
      childPropsCapture.sessionsPaneProps?.onOpenIssue?.({
        projectId: 2,
        issueId: 18,
      });
    });
    expect(await screen.findByTestId("mock-issues-activity")).toHaveTextContent(
      "Issues:2:18",
    );

    // 切回会话并设置缓存，模拟从 Session 退回待办
    await user.click(screen.getByRole("button", { name: "执行" }));
    issuePageStateCache.set(2, {
      dialogMode: "edit",
      form: { title: "Cached", description: "", attachments: [], labelIds: [] },
      previousSelectedIssueId: null,
      selectedIssueId: 18,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });

    act(() => {
      childPropsCapture.sessionsPaneProps?.onLinkedIssueReturnedToBacklog?.(
        2,
        18,
        null,
      );
    });

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("mock-issues-activity")).toBeNull();
    expect(issuePageStateCache.has(2)).toBe(false);
  });

  it("单项目态触发 onLinkedIssueReturnedToBacklog 清缓存并切至该项目看板，附带错误消息时顶层 AlertDialog 展示", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    expect(await screen.findByTestId("mock-issues-activity")).toHaveTextContent(
      "Issues:2:none",
    );

    await user.click(screen.getByRole("button", { name: "执行" }));
    await waitFor(() => {
      expect(childPropsCapture.sessionsPaneProps).not.toBeNull();
    });

    issuePageStateCache.set(2, {
      dialogMode: "edit",
      form: { title: "Cached", description: "", attachments: [], labelIds: [] },
      previousSelectedIssueId: null,
      selectedIssueId: 18,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });

    act(() => {
      childPropsCapture.sessionsPaneProps?.onLinkedIssueReturnedToBacklog?.(
        2,
        18,
        "Worktree cleanup failed",
      );
    });

    expect(await screen.findByTestId("mock-issues-activity")).toHaveTextContent(
      "Issues:2:none",
    );
    expect(issuePageStateCache.has(2)).toBe(false);
    expectAlertDialog("Worktree cleanup failed");
  });
});
