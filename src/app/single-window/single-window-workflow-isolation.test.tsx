import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../features/agents/agent-session-commands";
import { clearSessionWorkspaceCacheForTest } from "../../features/agents/session-workspace/use-session-workspace-cache";
import { listIssues } from "../../features/issues/issue-commands";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { listAgentTeams } from "../../shared/commands/agent-team-commands";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import {
  WORKFLOW_RUN_UPDATED_EVENT,
  listWorkflowRuns,
} from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { openShadcnSelect } from "../../test/select-helpers";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  BRIDGE_DEFAULT_TEAMS,
  BRIDGE_DEFAULT_WORKFLOWS,
  makeBridgeNode as mkNode,
  makeBridgeRun as mkRun,
  makeBridgeWorkflowSession as wfSession,
} from "./single-window-workflow-bridge-test-fixtures";

const bus = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    cb: (e: { payload: unknown }) => void;
  }>,
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => false,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    requestUserAttention: vi.fn(),
  }),
  UserAttentionType: { Critical: "critical", Informational: "informational" },
}));
vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn().mockResolvedValue(true),
  removeActive: vi.fn().mockResolvedValue(undefined),
  requestPermission: vi.fn().mockResolvedValue("granted"),
  sendNotification: vi.fn(),
}));
vi.mock("../../shared/audio/notification-sound", () => ({
  playNotificationSound: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((eventName: string, cb: (e: { payload: unknown }) => void) => {
    const e = { eventName, cb };
    bus.listeners.push(e);
    return Promise.resolve(() =>
      bus.listeners.splice(bus.listeners.indexOf(e), 1),
    );
  }),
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
vi.mock("../../features/agents/agent-session-commands", async (o) => ({
  ...(await o<typeof import("../../features/agents/agent-session-commands")>()),
  listAgentSessions: vi.fn(),
}));
vi.mock("../../shared/commands/workflow-run-commands", async (o) => ({
  ...(await o<typeof import("../../shared/commands/workflow-run-commands")>()),
  listWorkflowRuns: vi.fn(),
}));
vi.mock("../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn(),
}));
vi.mock("../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn(),
}));
vi.mock("../../features/issues/issue-commands", async (o) => ({
  ...(await o<typeof import("../../features/issues/issue-commands")>()),
  listIssues: vi.fn(),
}));
vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn().mockResolvedValue({ terminals: [] }),
}));
vi.mock("../../features/app-update/use-update-status", () => ({
  useUpdateStatus: () => ({ status: null, dismiss: vi.fn() }),
}));
vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: () => <div data-testid="mock-issues" />,
}));
vi.mock("../../features/agents/session-pane/agent-session-view", () => ({
  AgentSessionView: ({ sessionId }: { sessionId: number }) => (
    <div data-testid={`member-json-view-${sessionId}`} />
  ),
}));
vi.mock("../../features/agents/session-pane/agent-tui-session-view", () => ({
  AgentTuiSessionView: ({ sessionId }: { sessionId: number }) => (
    <div data-testid={`member-tui-view-${sessionId}`} />
  ),
}));

const listSessionsMock = vi.mocked(listAgentSessions);
const listRunsMock = vi.mocked(listWorkflowRuns);
const listProjectsMock = vi.mocked(listProjects);

function emitRunUpdated(runId: number, projectId = 1) {
  act(() => {
    for (const l of bus.listeners) {
      if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
        l.cb({ payload: { projectId, issueId: 40, runId } });
      }
    }
  });
}

const waitRun = (
  id: number,
  projectId: number,
  workflowNameSnapshot = "端到端研发流",
  anchorSessionId: number | null = null,
) =>
  mkRun(
    id,
    {
      projectId,
      issueId: 40 + id,
      anchorSessionId,
      status: "waiting_approval",
      workflowNameSnapshot,
    },
    [mkNode("n0", 0, `审批${id}`, "approval", "waiting_approval", null)],
  );

describe("SingleWindowWorkbenchApp 工作流隔离门控", () => {
  beforeEach(() => {
    bus.listeners.length = 0;
    clearSessionWorkspaceCacheForTest();
    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockResolvedValue({
      projects: [
        makeSingleWindowProjectItem(1, "Alpha"),
        { ...makeSingleWindowProjectItem(2, "HiddenBeta"), hiddenInAll: true },
      ],
    });
    listSessionsMock.mockReset().mockResolvedValue({ sessions: [] });
    listRunsMock.mockReset().mockResolvedValue({ runs: [] });
    vi.mocked(listWorkflowDefinitions)
      .mockReset()
      .mockResolvedValue({ workflows: BRIDGE_DEFAULT_WORKFLOWS });
    vi.mocked(listAgentTeams)
      .mockReset()
      .mockResolvedValue({ teams: BRIDGE_DEFAULT_TEAMS });
    vi.mocked(listIssues).mockReset().mockResolvedValue({ issues: [] });
  });

  it("正数 anchorSessionId 仅计数 1 次；hiddenInAll 仅在单独选中时可见并计数", async () => {
    const user = userEvent.setup();
    listSessionsMock.mockResolvedValue({
      sessions: [
        wfSession(100, {
          projectId: 1,
          issueTitle: "锚点运行单",
          workflowRunNodeId: "run:40:node:n0:attempt:1",
        }),
      ],
    });
    listRunsMock.mockResolvedValue({
      runs: [waitRun(40, 1, "锚点流", 100), waitRun(31, 2, "隐藏项目流")],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    const execNav = screen.getByRole("button", { name: /执行/ });
    await waitFor(() => expect(execNav).toHaveTextContent("1"));

    // 切至 HiddenBeta：仅显示隐藏项目的合成运行，角标仍为 1
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    await user.click(await screen.findByRole("button", { name: /HiddenBeta/ }));
    await user.click(execNav);
    await waitFor(() => expect(execNav).toHaveTextContent("1"));
    expect(screen.queryByText("锚点运行单")).toBeNull();
  });

  it("等长度负 ID 合成集合 (-30 -> -31) 切换同步更新 attention 高亮，且切离 sessions 不清零新待确认", async () => {
    const user = userEvent.setup();
    const run30Wait = waitRun(30, 1);
    const run30Run = mkRun(
      30,
      { projectId: 1, issueId: 70, anchorSessionId: null, status: "running" },
      [mkNode("n0", 0, "执行30", "agent", "running", null)],
    );
    const run31Wait = waitRun(31, 1, "新待确认流31");
    listRunsMock.mockResolvedValue({ runs: [run30Wait] });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    const execNav = screen.getByRole("button", { name: /执行/ });
    await user.click(execNav);
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /全部/ }));

    await waitFor(() =>
      expect(container.querySelectorAll(".exec-item--attention")).toHaveLength(
        1,
      ),
    );
    expect(
      container.querySelector(".exec-item--attention")?.textContent,
    ).toContain("端到端研发流");

    // 切换到等长度新集合 {-31}：run30 恢复 running（选中它先清除已读影响，观察 run31 新高亮）
    listRunsMock.mockResolvedValue({ runs: [run30Run, run31Wait] });
    emitRunUpdated(31);
    await waitFor(() =>
      expect(
        container.querySelector(".exec-item--attention")?.textContent,
      ).toContain("新待确认流31"),
    );

    // 选中 -30（running），切到 Issues 视图后让 -30 转入 waiting_approval：角标保持不被清零
    await user.click(screen.getByText("端到端研发流"));
    await user.click(screen.getByRole("button", { name: "Issues" }));
    listRunsMock.mockResolvedValue({ runs: [run30Wait] });
    emitRunUpdated(30);
    await waitFor(() => expect(execNav).toHaveTextContent("1"));
  });
});
