import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { open } from "@tauri-apps/plugin-dialog";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatchWorkflowDirective,
  type DispatchWorkflowDirectiveResponse,
} from "../../../../shared/commands/workflow-directive-commands";
import {
  steerWorkflowRunNode,
  type WorkflowRunDetail,
  type WorkflowRunEventRecord,
  type WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import { saveAgentAttachment } from "../../agent-session-commands";
import { assembleTeamCollabFeed } from "./team-collab-assembler";
import { TeamCollabComposer } from "./team-collab-composer";
import { TeamCollabDirectiveCard } from "./team-collab-directive-card";
import {
  detectActiveMentionQuery,
  parseDirectiveMention,
  resolveTeamCollabComposerState,
} from "./team-collab-steps-and-composer";
import type {
  TeamCollabComposerState,
  TeamCollabDirectiveItem,
} from "./team-collab-types";
import { useTeamCollabComposer } from "./use-team-collab-composer";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("../../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../../agent-session-commands")>();
  return {
    ...actual,
    saveAgentAttachment: vi.fn(),
  };
});

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    steerWorkflowRunNode: vi.fn(),
  };
});

vi.mock(
  "../../../../shared/commands/workflow-directive-commands",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../../shared/commands/workflow-directive-commands")
      >();
    return {
      ...actual,
      dispatchWorkflowDirective: vi.fn(),
    };
  },
);

const openMock = vi.mocked(open);
const saveAgentAttachmentMock = vi.mocked(saveAgentAttachment);
const steerWorkflowRunNodeMock = vi.mocked(steerWorkflowRunNode);
const dispatchWorkflowDirectiveMock = vi.mocked(dispatchWorkflowDirective);

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 10,
    nodeId: "n-dev",
    nodeOrder: 0,
    name: "编码实现",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 2,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 101,
    memberNameSnapshot: "架构师",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeDetail(
  nodes: WorkflowRunNodeRecord[],
  runOverrides: Partial<WorkflowRunDetail["run"]> = {},
): WorkflowRunDetail {
  return {
    run: {
      id: 10,
      projectId: 1,
      issueId: 42,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "标准研发流",
      teamNameSnapshot: "核心小队",
      snapshot: {
        execution: {
          workflow: {
            id: 1,
            name: "标准研发流",
            defaultTeamId: 2,
            templateKey: null,
            isDefault: true,
            nodes: [],
            boundProjectNames: [],
            createdAt: 0,
            updatedAt: 0,
          },
          team: {
            id: 2,
            name: "核心小队",
            description: "",
            isDefault: true,
            enableLeader: true,
            leaderMemberId: 101,
            maxDispatchRounds: 6,
            members: [],
            createdAt: 0,
            updatedAt: 0,
          },
          members: [
            {
              member: {
                id: 101,
                teamId: 2,
                name: "架构师",
                abbr: "AR",
                avatarColor: "#0f766e",
                summary: "",
                agentProfileId: 11,
                defaultModel: null,
                toolPermission: "read_write",
                instructions: "",
                sortOrder: 0,
                requiredSkillIds: [],
                availableSkillIds: [],
                createdAt: 0,
                updatedAt: 0,
              },
              agentProfile: {
                id: 11,
                name: "Codex Profile",
                agentType: "codex",
                command: "codex",
                mode: "json",
                dangerous: false,
                enabled: true,
              },
              requiredSkills: [],
              availableSkills: [],
            },
            {
              member: {
                id: 102,
                teamId: 2,
                name: "开发者",
                abbr: "DV",
                avatarColor: "#2563eb",
                summary: "",
                agentProfileId: 12,
                defaultModel: null,
                toolPermission: "read_write",
                instructions: "",
                sortOrder: 1,
                requiredSkillIds: [],
                availableSkillIds: [],
                createdAt: 0,
                updatedAt: 0,
              },
              agentProfile: {
                id: 12,
                name: "Claude Profile",
                agentType: "claude",
                command: "claude",
                mode: "json",
                dangerous: false,
                enabled: true,
              },
              requiredSkills: [],
              availableSkills: [],
            },
          ],
        },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "current_branch",
        targetBranch: null,
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: "running",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? null,
      anchorSessionId: 501,
      sourceSessionId: null,
      workspaceMode: "current_branch",
      workspacePath: "/repo",
      targetBranch: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 0,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1000,
      finishedAt: null,
      updatedAt: 1000,
      ...runOverrides,
    },
    nodes,
  };
}

function makeDirectiveComposerState(
  overrides: Partial<TeamCollabComposerState> = {},
): TeamCollabComposerState {
  return {
    mode: "disabled_status",
    disabled: true,
    canSendDirective: true,
    directiveMembers: [
      {
        id: 101,
        name: "架构师",
        abbr: "AR",
        avatarColor: "#0f766e",
        isLeader: true,
      },
      {
        id: 102,
        name: "开发者",
        abbr: "DV",
        avatarColor: "#2563eb",
        isLeader: false,
      },
    ],
    targetNodeId: null,
    targetSessionId: null,
    targetMemberName: null,
    targetAgentType: null,
    targetDisplayMode: null,
    reason: "run_waiting_approval",
    ...overrides,
  };
}

function renderComposer(
  composerState: TeamCollabComposerState,
  extra: Partial<Parameters<typeof TeamCollabComposer>[0]> = {},
  locale: Locale = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabComposer
        projectId={1}
        runId={10}
        composerState={composerState}
        {...extra}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  openMock.mockReset();
  saveAgentAttachmentMock.mockReset();
  steerWorkflowRunNodeMock.mockReset();
  dispatchWorkflowDirectiveMock.mockReset();
});

describe("resolveTeamCollabComposerState — @成员 Directive 解耦", () => {
  it("waiting_approval / failed（启用 Leader 返回 directive_leader；无 Leader 返回对应停泊引导）/ no_running_node / non_steerable_node 开放 canSendDirective", () => {
    const waitingState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode({ status: "waiting_approval" })], {
        status: "waiting_approval",
      }),
      feed: [],
      sessions: [],
    });
    expect(waitingState).toMatchObject({
      mode: "directive_leader",
      disabled: false,
      reason: "directive_leader_ready",
      canSendDirective: true,
    });
    expect(waitingState.directiveMembers).toHaveLength(2);
    expect(
      waitingState.directiveMembers?.find((m) => m.id === 101)?.isLeader,
    ).toBe(true);

    const failedDetail = makeDetail([makeNode({ status: "failed" })], {
      status: "failed",
    });
    expect(
      resolveTeamCollabComposerState({
        detail: failedDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({
      mode: "directive_leader",
      disabled: false,
      reason: "directive_leader_ready",
      canSendDirective: true,
    });

    const noLeaderFailed = makeDetail([makeNode({ status: "failed" })], {
      status: "failed",
    });
    noLeaderFailed.run.snapshot.execution.team.enableLeader = false;
    noLeaderFailed.run.snapshot.execution.team.leaderMemberId = null;
    expect(
      resolveTeamCollabComposerState({
        detail: noLeaderFailed,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({
      mode: "disabled_status",
      disabled: true,
      reason: "run_failed_parked",
      canSendDirective: true,
    });

    const noRunningNodeState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode({ status: "pending" })], {
        status: "running",
      }),
      feed: [],
      sessions: [],
    });
    expect(noRunningNodeState).toMatchObject({
      mode: "disabled_status",
      reason: "no_running_node",
      canSendDirective: true,
    });

    const scriptNodeState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode({ nodeType: "script", status: "running" })]),
      feed: [],
      sessions: [],
    });
    expect(scriptNodeState).toMatchObject({
      mode: "disabled_status",
      reason: "non_steerable_node",
      canSendDirective: true,
    });
  });

  it("cancelled / completed / 无团队成员 / null detail 下禁用 @ 发送", () => {
    expect(
      resolveTeamCollabComposerState({
        detail: null,
        feed: [],
        sessions: [],
      }).canSendDirective,
    ).toBe(false);

    expect(
      resolveTeamCollabComposerState({
        detail: makeDetail([makeNode({ status: "failed" })], {
          status: "cancelled",
        }),
        feed: [],
        sessions: [],
      }).canSendDirective,
    ).toBe(false);

    expect(
      resolveTeamCollabComposerState({
        detail: makeDetail([makeNode({ status: "succeeded" })], {
          status: "completed",
        }),
        feed: [],
        sessions: [],
        issueStatus: "completed",
      }).canSendDirective,
    ).toBe(false);

    expect(
      resolveTeamCollabComposerState({
        detail: makeDetail([makeNode({ status: "succeeded" })], {
          status: "completed",
        }),
        feed: [],
        sessions: [],
        issueStatus: "cancelled",
      }).canSendDirective,
    ).toBe(false);

    const noMemberDetail = makeDetail(
      [makeNode({ status: "waiting_approval" })],
      {
        status: "waiting_approval",
      },
    );
    noMemberDetail.run.snapshot.execution.members = [];
    expect(
      resolveTeamCollabComposerState({
        detail: noMemberDetail,
        feed: [],
        sessions: [],
      }).canSendDirective,
    ).toBe(false);

    // abbr/avatarColor 回退分支与 detectActiveMentionQuery / parseDirectiveMention 边界
    const fallbackDetail = makeDetail(
      [makeNode({ status: "waiting_approval" })],
      {
        status: "waiting_approval",
      },
    );
    fallbackDetail.run.snapshot.execution.team.enableLeader = false;
    fallbackDetail.run.snapshot.execution.members[0].member.name = "  ";
    fallbackDetail.run.snapshot.execution.members[0].member.abbr = "  ";
    fallbackDetail.run.snapshot.execution.members[0].member.avatarColor = "";
    const fallbackState = resolveTeamCollabComposerState({
      detail: fallbackDetail,
      feed: [],
      sessions: [],
    });
    expect(fallbackState.directiveMembers?.[0]).toMatchObject({
      abbr: "AI",
      avatarColor: "#64748b",
      isLeader: false,
    });

    expect(detectActiveMentionQuery("hello@world", null)).toBeNull();
    expect(detectActiveMentionQuery("@abc", 10)).toMatchObject({
      query: "abc",
    });
    expect(detectActiveMentionQuery("@abc", 0)).toBeNull();
    expect(
      parseDirectiveMention("hello", fallbackState.directiveMembers ?? []),
    ).toBeNull();
    expect(
      parseDirectiveMention("@架构师   ", [
        {
          id: 1,
          name: "架构师",
          abbr: "AR",
          avatarColor: "#000",
          isLeader: true,
        },
      ]),
    ).toBeNull();
    expect(
      parseDirectiveMention("@架构师hi", [
        {
          id: 1,
          name: "架构师",
          abbr: "AR",
          avatarColor: "#000",
          isLeader: true,
        },
      ]),
    ).toBeNull();
    expect(
      parseDirectiveMention("@不存在 测试", [
        {
          id: 1,
          name: "架构师",
          abbr: "AR",
          avatarColor: "#000",
          isLeader: true,
        },
      ]),
    ).toBeNull();
  });
});

describe("TeamCollabComposer — @成员补全与路由分发", () => {
  it("waiting_approval 下输入 @ 弹出带 Leader 徽标的成员菜单，键盘/点击选择后路由至 dispatchWorkflowDirective，普通无 @ 文本保持禁用解释", async () => {
    const user = userEvent.setup();
    const onDirectiveDispatched = vi.fn();
    const onNoticeError = vi.fn();
    const directiveResponse: DispatchWorkflowDirectiveResponse = {
      event: {
        seq: 30,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_dispatched",
        attempt: 1,
        reworkCount: 0,
        payload: {
          origin: "engine",
          targetMemberId: 101,
          targetMemberName: "架构师",
          round: 1,
          prompt: "检查并发竞态",
          sessionId: 888,
        },
        createdAt: 5000,
      },
      sessionId: 888,
      targetMemberId: 101,
      targetMemberName: "架构师",
      origin: "engine",
      directiveRoundsUsed: 1,
    };
    dispatchWorkflowDirectiveMock.mockResolvedValue(directiveResponse);

    const { container } = renderComposer(makeDirectiveComposerState(), {
      onDirectiveDispatched,
      onNoticeError,
    });

    expect(container.querySelector(".composer-steer-bar")).toBeNull();
    expect(container.querySelector(".composer-steer-bar__hint")).toBeNull();
    expect(container).not.toHaveTextContent(
      /Shift\+Enter|⌘\+Enter|Ctrl\+Enter|Enter 发送/,
    );
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    expect(textarea).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent(/等待人工确认/);

    await user.type(textarea, "普通文本没有艾特");
    const sendBtn = screen.getByRole("button", { name: "发送消息" });
    expect(sendBtn).toBeDisabled();

    await user.clear(textarea);
    await user.type(textarea, "@");

    const listbox = screen.getByRole("listbox");
    expect(listbox).toHaveTextContent("架构师");
    expect(listbox).toHaveTextContent("Leader");
    expect(listbox).toHaveTextContent("开发者");

    await user.type(textarea, "架构");
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("架构师");

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(dispatchWorkflowDirectiveMock).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("@架构师 ");

    await user.type(textarea, "检查并发竞态");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/暂停或已结束/)).toBeNull();
    expect(sendBtn).toBeEnabled();
    await user.click(sendBtn);

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "检查并发竞态",
      }),
    );
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();
    expect(onDirectiveDispatched).toHaveBeenCalledWith(directiveResponse);
    expect(textarea).toHaveValue("");
    expect(onNoticeError).not.toHaveBeenCalled();
  });

  it("steer 模式下无 @ 走 steerWorkflowRunNode，有 @成员 走 dispatchWorkflowDirective，且指令异常展示告警", async () => {
    const user = userEvent.setup();
    const onNoticeError = vi.fn();
    steerWorkflowRunNodeMock.mockResolvedValue({
      event: {
        seq: 1,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-dev",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 1000,
      },
      deliveryMode: "steered",
    });
    dispatchWorkflowDirectiveMock.mockRejectedValue(
      new Error("circuit breaker tripped"),
    );

    renderComposer(
      makeDirectiveComposerState({
        mode: "steer",
        disabled: false,
        reason: "steer_ready",
        targetNodeId: "n-dev",
        targetSessionId: 501,
        targetMemberName: "架构师",
        targetAgentType: "codex",
        targetDisplayMode: "json",
      }),
      { onNoticeError },
    );

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "继续补充日志");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(steerWorkflowRunNodeMock).toHaveBeenCalledWith({
        runId: 10,
        nodeId: "n-dev",
        message: "继续补充日志",
      }),
    );
    expect(dispatchWorkflowDirectiveMock).not.toHaveBeenCalled();

    await user.type(textarea, "@开发者 补充单测");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 102,
        prompt: "补充单测",
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "circuit breaker tripped",
    );
    expect(onNoticeError).toHaveBeenCalledWith("circuit breaker tripped");
  });

  it("@成员指令分发不消费、不清空也不发送草稿附件（即使存在 saving 附件也不阻塞），不触发 steerWorkflowRunNode", async () => {
    const user = userEvent.setup();
    dispatchWorkflowDirectiveMock.mockResolvedValue({
      event: {
        seq: 40,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_dispatched",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 6000,
      },
      sessionId: 888,
      targetMemberId: 102,
      targetMemberName: "开发者",
      origin: "engine",
      directiveRoundsUsed: 1,
    });

    const { container } = renderComposer(
      makeDirectiveComposerState({
        mode: "steer",
        disabled: false,
        reason: "steer_ready",
        targetNodeId: "n-dev",
        targetSessionId: 501,
        targetMemberName: "架构师",
        targetAgentType: "codex",
        targetDisplayMode: "json",
      }),
    );

    expect(container.querySelector(".composer-steer-bar")).toBeNull();
    const attachBtn = screen.getByRole("button", { name: "添加附件" });
    expect(attachBtn).toBeEnabled();

    openMock.mockResolvedValueOnce("/tmp/report.pdf");
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/app/att/report.pdf",
      displayName: "report.pdf",
      kind: "pdf",
    });
    await user.click(attachBtn);
    await waitFor(() =>
      expect(
        container.querySelector('[data-status="saved"]'),
      ).toHaveTextContent("report.pdf"),
    );

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "@开发者 补充单测");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 102,
        prompt: "补充单测",
      }),
    );
    expect(
      "attachments" in dispatchWorkflowDirectiveMock.mock.calls[0][0],
    ).toBe(false);
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-status="saved"]')).toHaveTextContent(
      "report.pdf",
    );
    expect(textarea).toHaveValue("");

    // 再追加一个 saving 附件，发送 @指令 仍优先放行且不清空附件
    let resolveSlow!: (res: {
      path: string;
      displayName: string;
      kind: "image" | "pdf" | "word" | "text" | "generic";
    }) => void;
    openMock.mockResolvedValueOnce("/tmp/pending.png");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlow = resolve;
        }),
    );
    await user.click(attachBtn);
    await waitFor(() =>
      expect(
        container.querySelector('[data-status="saving"]'),
      ).toHaveTextContent("pending.png"),
    );
    await user.type(textarea, "@架构师 紧急核对");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "紧急核对",
      }),
    );
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-status="saved"]')).toHaveTextContent(
      "report.pdf",
    );
    expect(container.querySelector('[data-status="saving"]')).toHaveTextContent(
      "pending.png",
    );

    // 完成后改发普通无 @ 消息：携带全部 saved 附件走 steerWorkflowRunNode 并清空
    await act(async () => {
      resolveSlow({
        path: "/app/att/pending.png",
        displayName: "pending.png",
        kind: "image",
      });
      await Promise.resolve();
    });
    steerWorkflowRunNodeMock.mockResolvedValueOnce({
      event: {
        seq: 41,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-dev",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 6100,
      },
      deliveryMode: "steered",
    });
    await user.type(textarea, "请查看两个附件");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => {
      expect(steerWorkflowRunNodeMock).toHaveBeenCalledWith({
        runId: 10,
        nodeId: "n-dev",
        message: "请查看两个附件",
        attachments: [
          {
            path: "/app/att/report.pdf",
            displayName: "report.pdf",
            kind: "pdf",
          },
          {
            path: "/app/att/pending.png",
            displayName: "pending.png",
            kind: "image",
          },
        ],
      });
      expect(textarea).toHaveValue("");
    });
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();
  });

  it("覆盖 @ 补全菜单键盘导航(ArrowDown/ArrowUp/Tab/Escape)、鼠标悬停点击、缩写过滤与 epoch 防并发污染", async () => {
    const user = userEvent.setup();
    const onDirectiveDispatched = vi.fn();
    const onNoticeError = vi.fn();
    const state = makeDirectiveComposerState();

    const { rerender, unmount } = renderComposer(state, {
      onDirectiveDispatched,
      onNoticeError,
    });
    const textarea = screen.getByRole("textbox", { name: "消息输入" });

    // waiting_approval 下输入普通文本按 Enter 不提交
    await user.type(textarea, "普通说明");
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(dispatchWorkflowDirectiveMock).not.toHaveBeenCalled();

    await user.clear(textarea);
    await user.type(textarea, "@");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // ArrowDown -> ArrowUp -> Tab 插入第二项后再 Escape
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    const opts = screen.getAllByRole("option");
    expect(opts[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(opts[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea).toHaveValue("@架构师 ");

    // 空匹配结果后按 Escape 关闭菜单
    await user.clear(textarea);
    await user.type(textarea, "@ZZZ");
    expect(screen.getByText("没有匹配的团队成员")).toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();

    // 缩写过滤 + Escape 关闭 + 鼠标悬停与点击插入
    await user.clear(textarea);
    await user.type(textarea, "@DV");
    const devOpt = screen.getByRole("option", { name: /@开发者/ });
    fireEvent.mouseEnter(devOpt);
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();

    // 点击文本触发 onSyncCursor
    fireEvent.click(textarea);
    const devOptReopen = screen.getByRole("option", { name: /@开发者/ });
    fireEvent.mouseDown(devOptReopen);
    expect(textarea).toHaveValue("@开发者 ");

    // 并发 epoch：Run 10 挂起 -> 切 Run 20 -> Run 10 resolve/reject 均被忽略
    let resolveRun10!: (val: DispatchWorkflowDirectiveResponse) => void;
    let rejectRun10!: (err: Error) => void;
    dispatchWorkflowDirectiveMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRun10 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectRun10 = reject;
          }),
      );

    await user.type(textarea, "第一条");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    // 提交挂起期间按 Enter 防重入
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={20}
          composerState={state}
          onDirectiveDispatched={onDirectiveDispatched}
          onNoticeError={onNoticeError}
        />
      </I18nProvider>,
    );
    resolveRun10({
      event: {
        seq: 99,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_dispatched",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 1000,
      },
      sessionId: 1,
      targetMemberId: 102,
      targetMemberName: "开发者",
      origin: "engine",
      directiveRoundsUsed: 1,
    });
    await Promise.resolve();
    expect(onDirectiveDispatched).not.toHaveBeenCalled();

    const box20 = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(box20, "@架构师 第二条");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    // Run 20 切到 Run 30 使 Run 20 reject 被忽略（覆盖 epochRef !== requestEpoch 分支）
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={30}
          composerState={state}
          onDirectiveDispatched={onDirectiveDispatched}
          onNoticeError={onNoticeError}
        />
      </I18nProvider>,
    );
    unmount();
    rejectRun10(new Error("late directive error"));
    await Promise.resolve();
    expect(onNoticeError).not.toHaveBeenCalled();
  });
});

describe("assembleTeamCollabFeed & TeamCollabDirectiveCard — 指令来源区分与熔断告警", () => {
  it("装配并渲染确定性引擎调度、Leader 提议、指令完成与乒乓熔断卡片，且可选 onOpenSessionTab 按需显隐", () => {
    const events: WorkflowRunEventRecord[] = [
      {
        seq: 1,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-dev",
        eventType: "directive_dispatched",
        attempt: 1,
        reworkCount: 0,
        payload: {
          origin: "engine",
          fromMemberId: null,
          targetMemberId: 101,
          targetMemberName: "架构师",
          sessionId: 701,
          round: 1,
          prompt: "梳理接口边界",
        },
        createdAt: 2000,
      },
      {
        seq: 2,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-dev",
        eventType: "directive_dispatched",
        attempt: 2,
        reworkCount: 0,
        payload: {
          origin: "leader",
          fromMemberId: 101,
          targetMemberId: 102,
          targetMemberName: "开发者",
          sessionId: 0,
          round: 2,
          prompt: "补齐回归测试",
        },
        createdAt: 3000,
      },
      {
        seq: 3,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-dev",
        eventType: "directive_completed",
        attempt: 2,
        reworkCount: 0,
        payload: {
          memberId: 102,
          memberName: "开发者",
          round: 2,
          summary: "已完成回归测试并全部通过",
          artifacts: ["src/foo.test.ts"],
        },
        createdAt: 4000,
      },
      {
        seq: 4,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-dev",
        eventType: "circuit_breaker_tripped",
        attempt: 2,
        reworkCount: 0,
        payload: {
          tripReason: "consecutive_pair_ping_pong",
          roundsUsed: 4,
          maxDispatchRounds: 6,
          consecutivePairRounds: 4,
          fromMemberId: 101,
          toMemberId: 102,
        },
        createdAt: 5000,
      },
    ];

    const detail = makeDetail([makeNode({ status: "waiting_approval" })], {
      status: "waiting_approval",
    });
    const feed = assembleTeamCollabFeed({
      detail,
      events,
      sessions: [],
    });

    const directiveItems = feed.filter(
      (item): item is TeamCollabDirectiveItem => item.kind === "directive",
    );
    expect(directiveItems).toHaveLength(4);
    expect(directiveItems[0]).toMatchObject({
      eventType: "directive_dispatched",
      origin: "engine",
      targetMemberName: "架构师",
      sessionId: 701,
    });
    expect(directiveItems[1]).toMatchObject({
      eventType: "directive_dispatched",
      origin: "leader",
      fromMemberName: "架构师",
      targetMemberName: "开发者",
    });
    expect(directiveItems[2]).toMatchObject({
      eventType: "directive_completed",
      summary: "已完成回归测试并全部通过",
    });
    expect(directiveItems[3]).toMatchObject({
      eventType: "circuit_breaker_tripped",
      tripReason: "consecutive_pair_ping_pong",
      consecutivePairRounds: 4,
    });

    const onOpenSessionTab = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <div>
          {directiveItems.map((item) => (
            <TeamCollabDirectiveCard
              key={item.id}
              item={item}
              onOpenSessionTab={onOpenSessionTab}
            />
          ))}
        </div>
      </I18nProvider>,
    );

    expect(
      screen.getAllByText("[确定性引擎调度]").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("[Leader 提议]")).toBeInTheDocument();
    expect(screen.getByText("梳理接口边界")).toBeInTheDocument();
    expect(screen.getByText("已完成回归测试并全部通过")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/熔断/);

    const openButtons = screen.getAllByRole("button", { name: /打开会话/ });
    expect(openButtons).toHaveLength(1);
    fireEvent.click(openButtons[0]);
    expect(onOpenSessionTab).toHaveBeenCalledWith(701);

    // 省略可选 onOpenSessionTab 时不渲染打开会话按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard item={directiveItems[0]} />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: /打开会话/ })).toBeNull();

    // 覆盖 member origin、空 payload/回退值、max_dispatch_rounds_exceeded、自定义 reason 及英文 locale
    const edgeEvents: WorkflowRunEventRecord[] = [
      {
        seq: 10,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_dispatched",
        attempt: 2,
        reworkCount: 0,
        payload: { origin: "member", targetMemberId: 999 },
        createdAt: 0,
      },
      {
        seq: 11,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_completed",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 1000,
      },
      {
        seq: 12,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "circuit_breaker_tripped",
        attempt: 1,
        reworkCount: 0,
        payload: { tripReason: "max_dispatch_rounds_exceeded" },
        createdAt: 2000,
      },
      {
        seq: 13,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "circuit_breaker_tripped",
        attempt: 1,
        reworkCount: 0,
        payload: { tripReason: "custom_reason" },
        createdAt: 3000,
      },
      {
        seq: 14,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "circuit_breaker_tripped",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 0,
      },
      {
        seq: 15,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_completed",
        attempt: 1,
        reworkCount: 0,
        payload: {
          memberId: 101,
          summary: "补充摘要",
          artifacts: [123, "  ", "a.ts"],
        },
        createdAt: 0,
      },
    ];
    const edgeFeed = assembleTeamCollabFeed({
      detail,
      events: edgeEvents,
      sessions: [],
    }).filter((i): i is TeamCollabDirectiveItem => i.kind === "directive");
    expect(edgeFeed).toHaveLength(6);

    render(
      <I18nProvider fixedLocale="en">
        <div>
          {edgeFeed.map((item) => (
            <TeamCollabDirectiveCard key={item.id} item={item} />
          ))}
        </div>
      </I18nProvider>,
    );
    expect(screen.getByText("[Member Directive]")).toBeInTheDocument();
    expect(
      screen.getByText(/Max dispatch rounds exceeded/),
    ).toBeInTheDocument();
    expect(screen.getByText(/custom_reason/)).toBeInTheDocument();

    // textareaRef 未挂载时 syncCursor 回退到文本末尾长度
    const emptyRef = { current: null };
    const { result } = renderHook(
      () =>
        useTeamCollabComposer({
          projectId: 1,
          runId: 10,
          composerState: makeDirectiveComposerState(),
          activeSlotAttempt: 1,
          textareaRef: emptyRef,
        }),
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );
    act(() => {
      result.current.handleTextareaChange("@架", null);
    });
    act(() => {
      result.current.syncCursor();
    });
    expect(result.current.activeMention).toMatchObject({ query: "架" });
  });
});
