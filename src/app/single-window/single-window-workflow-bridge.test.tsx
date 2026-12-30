import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  beforeAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  listAgentSessions,
  readAgentTimeline,
  sendAgentMessage,
  setAgentSessionAttention,
  switchAgentSessionDisplayMode,
} from "../../features/agents/agent-session-commands";
import { clearSessionWorkspaceCacheForTest } from "../../features/agents/session-workspace/use-session-workspace-cache";
import { listIssues } from "../../features/issues/issue-commands";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { listSessionSkillReceipts } from "../../shared/agent-skills/managed-skill-commands";
import { listAgentTeams } from "../../shared/commands/agent-team-commands";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import {
  WORKFLOW_RUN_UPDATED_EVENT,
  completeWorkflowInteractiveNode,
  decideWorkflowGate,
  listWorkflowRunEvents,
  listWorkflowRuns,
  promoteSessionToWorkflow,
} from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { openShadcnSelect } from "../../test/select-helpers";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  BRIDGE_DEFAULT_TEAMS,
  BRIDGE_DEFAULT_WORKFLOWS,
  BRIDGE_REVIEW_RUN,
  BRIDGE_RUNNING_RUN,
  BRIDGE_WAIT_RUN,
  makeBridgeNode as mkNode,
  makeBridgeRun as mkRun,
  makeBridgeWorkflowSession as wfSession,
} from "./single-window-workflow-bridge-test-fixtures";

const bus = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    cb: (e: { payload: unknown }) => void;
  }>,
  open: null as ((id: number) => void) | null,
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
  readAgentTimeline: vi.fn(),
  sendAgentMessage: vi.fn(),
  setAgentSessionAttention: vi.fn(),
  switchAgentSessionDisplayMode: vi.fn(),
}));
vi.mock("../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: vi.fn(),
}));
vi.mock("../../shared/commands/workflow-run-commands", async (o) => ({
  ...(await o<typeof import("../../shared/commands/workflow-run-commands")>()),
  listWorkflowRuns: vi.fn(),
  listWorkflowRunEvents: vi.fn(),
  decideWorkflowGate: vi.fn(),
  completeWorkflowInteractiveNode: vi.fn(),
  promoteSessionToWorkflow: vi.fn(),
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
  SingleWindowIssuesView: ({
    onOpenAgentSession,
  }: {
    onOpenAgentSession: (id: number) => void;
  }) => {
    bus.open = onOpenAgentSession;
    return <div data-testid="mock-issues" />;
  },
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

const [
  listSessionsMock,
  listRunsMock,
  decideGateMock,
  completeMock,
  promoteMock,
] = [
  vi.mocked(listAgentSessions),
  vi.mocked(listWorkflowRuns),
  vi.mocked(decideWorkflowGate),
  vi.mocked(completeWorkflowInteractiveNode),
  vi.mocked(promoteSessionToWorkflow),
];
const guardedIpcs = [
  readAgentTimeline,
  listSessionSkillReceipts,
  sendAgentMessage,
  switchAgentSessionDisplayMode,
  setAgentSessionAttention,
];
const btn = (name: string | RegExp) => screen.getByRole("button", { name });

describe("SingleWindowWorkbenchApp 工作流总接线", () => {
  beforeAll(async () => {
    await import("../../features/agents/single-window/single-window-sessions-pane");
    await import("../../features/agents/workflow-run/team-collab-overview-panel");
    await import("../../features/agents/workflow-run/workflow-member-tab-host");
  });

  beforeEach(() => {
    bus.listeners.length = 0;
    bus.open = null;
    clearSessionWorkspaceCacheForTest();
    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [makeSingleWindowProjectItem(1, "Alpha")],
    });
    listSessionsMock.mockReset().mockResolvedValue({ sessions: [] });
    listRunsMock.mockReset().mockResolvedValue({ runs: [] });
    vi.mocked(listWorkflowRunEvents)
      .mockReset()
      .mockResolvedValue({ events: [] });
    decideGateMock.mockReset();
    completeMock.mockReset();
    promoteMock.mockReset();
    vi.mocked(listWorkflowDefinitions)
      .mockReset()
      .mockResolvedValue({ workflows: BRIDGE_DEFAULT_WORKFLOWS });
    vi.mocked(listAgentTeams)
      .mockReset()
      .mockResolvedValue({ teams: BRIDGE_DEFAULT_TEAMS });
    vi.mocked(listIssues).mockReset().mockResolvedValue({ issues: [] });
    guardedIpcs.forEach((fn) => vi.mocked(fn).mockReset());
  });

  afterEach(() => {
    toast.dismiss();
  });

  it("非 AI 首节点 -run.id：角标/扫光/零旧 IPC/审批迁移/成员 Tab 开关与门禁动作", async () => {
    const user = userEvent.setup();
    listRunsMock.mockResolvedValue({ runs: [BRIDGE_WAIT_RUN] });
    decideGateMock.mockResolvedValue(BRIDGE_RUNNING_RUN);
    completeMock.mockResolvedValue(BRIDGE_RUNNING_RUN);

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );
    const execNav = btn(/执行/);
    await waitFor(() => expect(execNav).toHaveTextContent("1"));
    await user.click(execNav);
    const card = await waitFor(() => {
      const el = container.querySelector(".exec-item--attention");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(card.querySelector(".exec-dot--confirm")).not.toBeNull();
    await user.click(card);
    await waitFor(
      () =>
        expect(container.querySelector(".team-feed")).toHaveTextContent(
          "启动审批",
        ),
      { timeout: 5000 },
    );
    expect(card).not.toHaveClass("exec-item--attention");
    expect(card.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(execNav).toHaveTextContent("1");
    guardedIpcs.forEach((fn) => expect(fn).not.toHaveBeenCalled());

    await user.click(btn("打开状态选项"));
    await user.click(screen.getByRole("menuitem", { name: "退回阶段重跑…" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.click(btn("取消"));

    listRunsMock.mockResolvedValue({ runs: [BRIDGE_RUNNING_RUN] });
    listSessionsMock.mockResolvedValue({
      sessions: [
        wfSession(501, {
          issueTitle: "端到端研发流",
          displayMode: "tui",
          workflowRunNodeId: "run:30:node:n1:attempt:1",
        }),
      ],
    });
    await user.click(screen.getAllByRole("button", { name: "批准继续" })[0]);
    await waitFor(() =>
      expect(container.querySelector(".exec-dot--confirm")).toBeNull(),
    );
    expect(container.querySelector(".exec-item--attention")).toBeNull();
    expect(decideGateMock).toHaveBeenCalledWith({
      runId: 30,
      nodeId: "n0",
      action: "approve",
    });
    expect(execNav).not.toHaveTextContent("1");

    await user.click(await screen.findByRole("button", { name: "完成本阶段" }));
    await waitFor(() =>
      expect(completeMock).toHaveBeenCalledWith({ runId: 30, nodeId: "n1" }),
    );
    const openBtns = screen.getAllByRole("button", { name: "在 Tab 打开会话" });
    await user.click(openBtns[0]);
    expect(await screen.findByTestId("member-tui-view-501")).toBeVisible();
    await user.click(btn(/关闭.*需求澄清成员/));
    await user.click(openBtns[openBtns.length - 1]);
    expect(await screen.findByText("成员会话尚未就绪或已移除。")).toBeVisible();
    await user.click(btn(/关闭.*#502/));
    await user.click(btn("带补充说明重跑…"));
    await user.type(
      await screen.findByLabelText("补充重跑原因（可选）"),
      "修复编译失败",
    );
    await user.click(btn("确认重跑"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(decideGateMock).toHaveBeenCalledWith({
      runId: 30,
      nodeId: "n2",
      action: "rerun",
      reason: "修复编译失败",
    });
  });

  it("支持自由对话「转为工作流」、review 态打回与 openSessionById(-runId / memberId) 重映射", async () => {
    const user = userEvent.setup();
    listSessionsMock.mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 80,
          projectId: 1,
          issueId: null,
          issueNumber: null,
          issueTitle: null,
          issueStatus: null,
          title: "自由探索会话",
          status: "running",
        }),
        wfSession(90, {
          issueStatus: "review",
          status: "closed",
          workflowRunNodeId: "run:31:node:n1:attempt:1",
        }),
        wfSession(91, {
          issueStatus: "review",
          status: "closed",
          workflowRunNodeId: "run:31:node:n2:attempt:1",
        }),
      ],
    });
    listRunsMock.mockResolvedValue({ runs: [BRIDGE_REVIEW_RUN] });
    promoteMock.mockResolvedValue(
      mkRun(32, { status: "running", anchorSessionId: null }, [
        mkNode("n0", 0, "审批", "approval", "waiting_approval", null),
      ]),
    );
    decideGateMock.mockResolvedValue(
      mkRun(
        31,
        { status: "running", anchorSessionId: 90, revision: 2 },
        BRIDGE_REVIEW_RUN.nodes,
      ),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );
    await waitFor(() => expect(listRunsMock).toHaveBeenCalled());
    await act(async () => {
      bus.open?.(-32);
    });
    expect(
      await screen.findByText("未找到会话 #-32，可能已被删除。"),
    ).toBeVisible();
    await user.click(btn("确定"));
    await act(async () => {
      bus.open?.(91);
    });
    expect(
      await screen.findByTestId("member-json-view-91", undefined, {
        timeout: 5000,
      }),
    ).toBeVisible();

    await user.click(screen.getByRole("tab", { name: /^全部 \(/ }));
    await user.click(await screen.findByText("自由探索会话"));
    await user.click(btn("打开状态选项"));
    await user.click(screen.getByRole("menuitem", { name: "转为工作流" }));
    await waitFor(() => expect(btn("启动工作流")).toBeEnabled());
    await user.click(btn("启动工作流"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(promoteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceSessionId: 80,
        newIssueTitle: "自由探索会话",
      }),
    );

    await user.click(await screen.findByText("待评审单"));
    await user.click(btn("打开状态选项"));
    await user.click(screen.getByRole("menuitem", { name: "退回节点重跑…" }));
    await openShadcnSelect(user, screen, "目标阶段");
    await user.click(await screen.findByRole("option", { name: /代码实现/ }));
    await user.type(screen.getByLabelText("退回说明（可选）"), "回归失败重跑");
    await user.click(btn("确认退回"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(decideGateMock).toHaveBeenCalledWith({
      runId: 31,
      nodeId: "n2",
      action: "reject_to",
      targetNodeId: "n2",
      reason: "回归失败重跑",
    });
    await act(async () => {
      for (const l of bus.listeners)
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT)
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 31 } });
    });
  });

  it("非当前工作流视图收到 waiting_approval 弹出可关闭 toast 且退回 running 自动消失，停留在当前工作流时不重复弹出", async () => {
    const user = userEvent.setup();
    listSessionsMock.mockResolvedValue({
      sessions: [
        wfSession(501, {
          issueTitle: "端到端研发流",
          displayMode: "tui",
          workflowRunNodeId: "run:30:node:n1:attempt:1",
        }),
      ],
    });
    listRunsMock.mockResolvedValue({ runs: [BRIDGE_RUNNING_RUN] });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );
    await waitFor(() => expect(listRunsMock).toHaveBeenCalled());

    const emitRunStatus = async (
      runId: number,
      status: "waiting_approval" | "running",
    ) => {
      await act(async () => {
        for (const l of bus.listeners) {
          if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
            l.cb({
              payload: {
                projectId: 1,
                issueId: 40,
                runId,
                status,
                activeNodeId: "n0",
                anchorSessionId: null,
              },
            });
          }
        }
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    // 场景 A：不在 Sessions 工作流卡上，waiting_approval 弹出新文案且带关闭按钮
    await emitRunStatus(30, "waiting_approval");
    expect(
      await screen.findByText("运行 #30 需要人工介入或确认。"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "关闭" })).toBeVisible();

    // 退回上游进入 running 后自动关闭
    await emitRunStatus(30, "running");
    await waitFor(() => {
      expect(
        screen.queryByText("运行 #30 需要人工介入或确认。"),
      ).not.toBeInTheDocument();
    });

    // 场景 B：进入 Sessions 视图选中该工作流卡，再次收到 waiting_approval 不弹 toast
    await user.click(btn(/执行/));
    const card = await waitFor(() => {
      const el = container.querySelector(".exec-item");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await user.click(card);
    await waitFor(() =>
      expect(container.querySelector(".team-feed")).not.toBeNull(),
    );

    await emitRunStatus(30, "waiting_approval");
    expect(
      screen.queryByText("运行 #30 需要人工介入或确认。"),
    ).not.toBeInTheDocument();
  });
});
