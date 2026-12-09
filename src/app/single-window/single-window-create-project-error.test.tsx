import { open } from "@tauri-apps/plugin-dialog";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../features/agents/agent-session-commands";
import {
  listProjectChangeRequests,
  syncProjectChangeRequests,
} from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import {
  initializeLocalData,
  listProjects,
  validateProjectRepoPath,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { ensureProjectTerminals } from "../../features/terminals/project-terminal-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import type { Locale } from "../../shared/i18n/messages";
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import {
  expectAlertDialog,
  expectNoAlertDialog,
} from "../../test/alert-dialog-helpers";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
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
  SingleWindowDraftView: () => <div data-testid="mock-draft-view">Draft</div>,
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: () => (
      <div data-testid="mock-sessions-pane">SessionPane</div>
    ),
  }),
);
vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => (
    <div data-testid="mock-unified-settings">Settings</div>
  ),
}));
vi.mock("../../features/issues/issues-activity", () => ({
  IssuesActivity: () => <div data-testid="mock-issues-activity">Issues</div>,
}));
vi.mock("../../features/issues/change-request-panel", () => ({
  ChangeRequestPanel: () => <div data-testid="mock-pr-panel">PRs</div>,
}));
vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: () => <div data-testid="mock-code-activity">Code</div>,
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: () => <div data-testid="mock-changes-activity">Changes</div>,
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: () => (
    <div data-testid="mock-terminals-activity">Terminals</div>
  ),
}));

const openDialogMock = vi.mocked(open);
const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const validateProjectRepoPathMock = vi.mocked(validateProjectRepoPath);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);
const listIssuesMock = vi.mocked(listIssues);
const listProjectChangeRequestsMock = vi.mocked(listProjectChangeRequests);
const syncProjectChangeRequestsMock = vi.mocked(syncProjectChangeRequests);
const ensureProjectTerminalsMock = vi.mocked(ensureProjectTerminals);

function renderWorkbench(initialLocale: Locale = "zh") {
  return render(
    <I18nProvider initialLocale={initialLocale}>
      <WindowModeProvider
        initialState={{
          runningWindowMode: "single",
          savedWindowMode: "single",
        }}
      >
        <SingleWindowWorkbenchApp />
      </WindowModeProvider>
    </I18nProvider>,
  );
}

describe("SingleWindowWorkbenchApp top-bar errors moved to AlertDialog", () => {
  beforeEach(() => {
    openDialogMock.mockReset();
    validateProjectRepoPathMock.mockReset();
    initializeLocalDataMock.mockReset().mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockReset().mockResolvedValue({
      projects: [makeSingleWindowProjectItem(1, "redwhisk")],
    });
    listAgentSessionsMock.mockReset().mockResolvedValue({ sessions: [] });
    getProjectIssueSourceSettingsMock
      .mockReset()
      .mockResolvedValue(DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS);
    listIssuesMock.mockReset().mockResolvedValue({
      issues: [],
      statusTotals: { backlog: 0, running: 0, review: 0, completed: 0 },
    });
    listProjectChangeRequestsMock
      .mockReset()
      .mockResolvedValue(makeEmptyChangeRequestListResponse());
    syncProjectChangeRequestsMock.mockReset().mockResolvedValue({
      outcome: "skipped",
      errorCode: null,
    });
    ensureProjectTerminalsMock.mockReset();
  });

  it("选择非 Git 目录添加项目时改为居中错误弹窗并用「确定」关闭（中文）", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValueOnce("/tmp/plain-dir");
    validateProjectRepoPathMock.mockRejectedValueOnce({
      code: "PROJECT_REPO_NOT_GIT_REPOSITORY",
      message: "所选目录不是 Git Repository。",
    });

    renderWorkbench("zh");
    await screen.findByRole("region", { name: "全局 Issues 看板" });

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "添加项目…" }));

    const dialog = await expectAlertDialog("所选目录不是 Git Repository。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".sw-notice-bar")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "新建项目" }),
    ).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
  });

  it("英文环境下选择非 Git 目录时弹出英文错误文案并用 OK 关闭", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValueOnce("/tmp/plain-dir");
    validateProjectRepoPathMock.mockRejectedValueOnce({
      code: "PROJECT_REPO_NOT_GIT_REPOSITORY",
      message: "所选目录不是 Git Repository。",
    });

    renderWorkbench("en");
    await screen.findByRole("region", { name: "Global issues board" });

    await user.click(screen.getByRole("button", { name: /^All projects$/ }));
    await user.click(screen.getByRole("button", { name: "Add project…" }));

    const dialog = await expectAlertDialog(
      "The selected directory is not a Git repository.",
      { type: "error", acknowledgeLabel: "OK" },
    );
    expect(document.querySelector(".sw-notice-bar")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "OK" }));
    expectNoAlertDialog();
  });

  it("单窗口启动 initializeLocalData 失败时不再渲染顶栏横幅而是弹出居中错误弹窗", async () => {
    const user = userEvent.setup();
    initializeLocalDataMock.mockRejectedValueOnce({
      code: "LOCAL_DATA_INITIALIZATION_FAILED",
      message: "本地数据初始化失败。",
    });

    renderWorkbench("zh");

    const dialog = await expectAlertDialog("本地数据初始化失败。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".sw-notice-bar")).toBeNull();

    await waitFor(() => {
      expect(initializeLocalDataMock).toHaveBeenCalledTimes(1);
    });
    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
  });
});
