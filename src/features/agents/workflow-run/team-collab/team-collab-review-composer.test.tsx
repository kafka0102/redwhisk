import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatchWorkflowDirective,
  type DispatchWorkflowDirectiveResponse,
} from "../../../../shared/commands/workflow-directive-commands";
import {
  steerWorkflowRunNode,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../../test/agent-session-fixture";
import { listAgentProfileModels } from "../../agent-session-commands";
import type { ListAgentModelsResult } from "../../agent-stream-types";
import { TeamCollabComposer } from "./team-collab-composer";
import { resolveTeamCollabComposerState } from "./team-collab-steps-and-composer";
import type {
  TeamCollabComposerState,
  TeamCollabDirectiveMember,
} from "./team-collab-types";
import { useTeamCollabModelPicker } from "./use-team-collab-model-picker";

vi.mock("../../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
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

const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const steerWorkflowRunNodeMock = vi.mocked(steerWorkflowRunNode);
const dispatchWorkflowDirectiveMock = vi.mocked(dispatchWorkflowDirective);

const LEADER_MEMBER: TeamCollabDirectiveMember = {
  id: 101,
  name: "架构师",
  abbr: "AR",
  avatarColor: "#0f766e",
  isLeader: true,
  agentProfileId: 11,
  agentProfileName: "Codex Profile",
  agentType: "codex",
  defaultModel: "gpt-5.4",
};

const DEV_MEMBER: TeamCollabDirectiveMember = {
  id: 102,
  name: "开发者",
  abbr: "DV",
  avatarColor: "#2563eb",
  isLeader: false,
  agentProfileId: 12,
  agentProfileName: "Claude Profile",
  agentType: "claude",
  defaultModel: "claude-sonnet-4",
};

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
    status: "succeeded",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 2,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 102,
    memberNameSnapshot: "开发者",
    agentTypeSnapshot: "claude",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: 2000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeDetail(
  nodes: WorkflowRunNodeRecord[],
  runOverrides: Partial<WorkflowRunDetail["run"]> = {},
  enableLeader = true,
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
            enableLeader,
            leaderMemberId: enableLeader ? 101 : null,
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
                defaultModel: "gpt-5.4",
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
                defaultModel: "claude-sonnet-4",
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
      status: "completed",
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
      finishedAt: 2000,
      updatedAt: 2000,
      ...runOverrides,
    },
    nodes,
  };
}

function makeModelsResult(
  overrides: Partial<ListAgentModelsResult> = {},
): ListAgentModelsResult {
  return {
    models: [
      {
        modelId: "gpt-5.4",
        wireModel: "gpt-5.4",
        displayName: "GPT 5.4",
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"],
      },
      {
        modelId: "gpt-5.4-mini",
        wireModel: "gpt-5.4-mini",
        displayName: "GPT 5.4 Mini",
        isDefault: true,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: ["low", "high", "xhigh"],
      },
    ],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: false,
      supportsTuiResume: false,
    },
    ...overrides,
  };
}

function makeDirectiveResponse(
  overrides: Partial<DispatchWorkflowDirectiveResponse> = {},
): DispatchWorkflowDirectiveResponse {
  return {
    event: {
      seq: 12,
      runId: 10,
      issueId: 42,
      projectId: 1,
      nodeId: null,
      eventType: "directive_dispatched",
      attempt: 1,
      reworkCount: 0,
      payload: {},
      createdAt: 3000,
    },
    sessionId: 700,
    targetMemberId: 101,
    targetMemberName: "架构师",
    origin: "engine",
    directiveRoundsUsed: 1,
    ...overrides,
  };
}

function renderComposer(
  composerState: TeamCollabComposerState,
  runId = 10,
  projectId = 1,
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <TeamCollabComposer
        projectId={projectId}
        runId={runId}
        composerState={composerState}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  listAgentProfileModelsMock.mockReset();
  steerWorkflowRunNodeMock.mockReset();
  dispatchWorkflowDirectiveMock.mockReset();
});

describe("resolveTeamCollabComposerState — 验收期状态与 Leader 路由", () => {
  it("completed + review/running/省略 issueStatus（有 Leader）返回 directive_leader 且填充成员元数据与 pickerMember", () => {
    for (const issueStatus of ["review", "running", undefined] as const) {
      const state = resolveTeamCollabComposerState({
        detail: makeDetail([makeNode()], { status: "completed" }, true),
        feed: [],
        sessions: [],
        issueStatus,
      });

      expect(state).toMatchObject({
        mode: "directive_leader",
        disabled: false,
        canSendDirective: true,
        routeAllToLeader: true,
        reason: "directive_leader_ready",
        targetNodeId: null,
        targetSessionId: null,
        targetMemberName: "架构师",
        targetAgentType: "codex",
        targetDisplayMode: null,
        leaderMember: LEADER_MEMBER,
        pickerMember: LEADER_MEMBER,
      });
      expect(state.directiveMembers).toEqual([LEADER_MEMBER, DEV_MEMBER]);
    }
  });

  it("completed + review（无 Leader）返回 run_completed_review 并开放 canSendDirective 且 pickerMember 回退至首个有 Profile 的成员", () => {
    const state = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "completed" }, false),
      feed: [],
      sessions: [],
      issueStatus: "review",
    });

    expect(state).toMatchObject({
      mode: "disabled_status",
      disabled: true,
      canSendDirective: true,
      routeAllToLeader: false,
      leaderMember: null,
      reason: "run_completed_review",
      pickerMember: {
        ...LEADER_MEMBER,
        isLeader: false,
      },
    });
  });

  it("completed + 终态 Issue(completed/cancelled) 与 cancelled Run 返回 run_terminal 并关闭 canSendDirective", () => {
    const completedIssueState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "completed" }, true),
      feed: [],
      sessions: [],
      issueStatus: "completed",
    });
    expect(completedIssueState).toMatchObject({
      mode: "disabled_status",
      disabled: true,
      canSendDirective: false,
      routeAllToLeader: false,
      reason: "run_terminal",
    });

    const cancelledIssueState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "completed" }, true),
      feed: [],
      sessions: [],
      issueStatus: "cancelled",
    });
    expect(cancelledIssueState).toMatchObject({
      mode: "disabled_status",
      disabled: true,
      canSendDirective: false,
      routeAllToLeader: false,
      reason: "run_terminal",
    });

    const cancelledRunState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "cancelled" }, true),
      feed: [],
      sessions: [],
      issueStatus: "review",
    });
    expect(cancelledRunState).toMatchObject({
      mode: "disabled_status",
      disabled: true,
      canSendDirective: false,
      routeAllToLeader: false,
      reason: "run_terminal",
    });
  });

  it("running 无 Leader 时 pickerMember 优先取活跃运行节点对应成员；member 缺省 agentProfileId 时回退 agentProfile.id", () => {
    const detail = makeDetail(
      [makeNode({ status: "running", teamMemberId: 102 })],
      { status: "running" },
      false,
    );
    detail.run.snapshot.execution.members[0].member.agentProfileId = null;
    detail.run.snapshot.execution.members[0].agentProfile = null;
    detail.run.snapshot.execution.members[1].member.agentProfileId = null;

    const state = resolveTeamCollabComposerState({
      detail,
      feed: [],
      sessions: [
        makeAgentSession({
          sessionId: 501,
          agentType: "codex",
          displayMode: "json",
          isTurnRunning: true,
        }),
      ],
      issueStatus: "running",
    });
    expect(state.mode).toBe("steer");
    expect(state.pickerMember).toMatchObject({
      id: 102,
      agentProfileId: 12,
      agentProfileName: "Claude Profile",
      agentType: "claude",
    });

    // 无 leaderId 匹配、无运行节点匹配、所有成员均无 profile 时返回 null
    const orphanDetail = makeDetail(
      [makeNode({ status: "running", teamMemberId: 999 })],
      { status: "completed" },
      true,
    );
    orphanDetail.run.snapshot.execution.team.leaderMemberId = 888;
    orphanDetail.run.snapshot.execution.members[0].member.agentProfileId = null;
    orphanDetail.run.snapshot.execution.members[0].agentProfile = null;
    orphanDetail.run.snapshot.execution.members[0].member.defaultModel = null;
    orphanDetail.run.snapshot.execution.members[1].member.agentProfileId = null;
    orphanDetail.run.snapshot.execution.members[1].agentProfile = null;
    const orphanState = resolveTeamCollabComposerState({
      detail: orphanDetail,
      feed: [],
      sessions: [],
      issueStatus: "review",
    });
    expect(orphanState).toMatchObject({
      mode: "disabled_status",
      leaderMember: null,
      routeAllToLeader: false,
      pickerMember: null,
      reason: "run_completed_review",
    });

    // Leader agentProfile 为空时 targetAgentType 回退 null
    const nullProfileLeader = makeDetail(
      [makeNode()],
      { status: "completed" },
      true,
    );
    nullProfileLeader.run.snapshot.execution.members[0].agentProfile = null;
    const nullProfileLeaderState = resolveTeamCollabComposerState({
      detail: nullProfileLeader,
      feed: [],
      sessions: [],
      issueStatus: "review",
    });
    expect(nullProfileLeaderState).toMatchObject({
      mode: "directive_leader",
      targetAgentType: null,
    });
  });
});

describe("TeamCollabComposer — AC-10 Leader 统一中转与模型/Effort 选择器", () => {
  it("completed + review（有 Leader）：可写无只读提示，默认 Leader 模型，纯文本与 @成员 均路由至 Leader 并保留原文，支持手动切模型与 Effort", async () => {
    const user = userEvent.setup();
    listAgentProfileModelsMock.mockResolvedValue(makeModelsResult());
    dispatchWorkflowDirectiveMock.mockResolvedValue(makeDirectiveResponse());

    const state = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "completed" }, true),
      feed: [],
      sessions: [],
      issueStatus: "review",
    });

    renderComposer(state);

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    expect(textarea).toBeEnabled();
    expect(textarea).toHaveAttribute(
      "placeholder",
      "给 Leader（架构师）发消息，或输入 @ 提及成员…",
    );
    expect(screen.queryByRole("status")).toBeNull();

    await waitFor(() =>
      expect(listAgentProfileModelsMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: 11,
      }),
    );

    const modelTrigger = await screen.findByRole("combobox", {
      name: "选择模型",
    });
    expect(modelTrigger).toHaveTextContent("GPT 5.4");
    expect(modelTrigger).toHaveAttribute("title", "gpt-5.4");
    const effortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    expect(effortTrigger).toHaveTextContent("中");

    // 空白文本在 directive_leader 模式下不发送
    await user.type(textarea, "   ");
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(dispatchWorkflowDirectiveMock).not.toHaveBeenCalled();
    await user.clear(textarea);

    // 纯文本直达 Leader 并携带默认 model / effort
    await user.type(textarea, "请总结验收结论");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "请总结验收结论",
        model: "gpt-5.4",
        effort: "medium",
      }),
    );

    // 切换模型与 Effort，并通过 @ 菜单选中成员，仍路由至 Leader 且保留 @成员 原文
    await user.click(modelTrigger);
    await user.click(
      await screen.findByRole("option", { name: /GPT 5\.4 Mini/ }),
    );
    await waitFor(() => expect(modelTrigger).toHaveTextContent("GPT 5.4 Mini"));

    await user.click(effortTrigger);
    await user.click(await screen.findByRole("option", { name: /极高/ }));

    await user.type(textarea, "@");
    const devOption = await screen.findByRole("option", { name: /@开发者/ });
    fireEvent.mouseDown(devOption);
    expect(textarea).toHaveValue("@开发者 ");
    await user.type(textarea, "补一条边界测试");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenLastCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "@开发者 补一条边界测试",
        model: "gpt-5.4-mini",
        effort: "xhigh",
      }),
    );
  });

  it("completed + review（无 Leader）：提示 @成员名 内容，无 @ 禁用发送，有 @ 直达目标成员并透传 model/effort", async () => {
    const user = userEvent.setup();
    listAgentProfileModelsMock.mockResolvedValue(makeModelsResult());
    dispatchWorkflowDirectiveMock.mockResolvedValue(
      makeDirectiveResponse({
        targetMemberId: 102,
        targetMemberName: "开发者",
      }),
    );

    const state = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "completed" }, false),
      feed: [],
      sessions: [],
      issueStatus: "review",
    });

    renderComposer(state);

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    const sendButton = screen.getByRole("button", { name: "发送消息" });
    expect(textarea).toBeEnabled();
    expect(textarea).toHaveAttribute(
      "placeholder",
      expect.stringContaining("@成员名"),
    );
    expect(sendButton).toBeDisabled();

    await waitFor(() =>
      expect(listAgentProfileModelsMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: 11,
      }),
    );
    await screen.findByRole("combobox", { name: "选择模型" });

    await user.type(textarea, "没有艾特不能发");
    expect(sendButton).toBeDisabled();

    await user.clear(textarea);
    await user.type(textarea, "@开发者 补充单测");
    expect(sendButton).toBeEnabled();
    await user.click(sendButton);

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 102,
        prompt: "补充单测",
        model: "gpt-5.4",
        effort: "medium",
      }),
    );
  });

  it("completed + 终态 Issue 与 cancelled Run：输入框只读并展示 composerReasonRunTerminal，且不触发模型 IPC", () => {
    for (const [runStatus, issueStatus] of [
      ["completed", "completed"],
      ["completed", "cancelled"],
      ["cancelled", "review"],
    ] as const) {
      const state = resolveTeamCollabComposerState({
        detail: makeDetail([makeNode()], { status: runStatus }, true),
        feed: [],
        sessions: [],
        issueStatus,
      });

      const { unmount } = renderComposer(state);
      expect(screen.getByRole("textbox", { name: "消息输入" })).toBeDisabled();
      expect(
        screen.getByText("当前工作流已结束，无法发送协作消息。"),
      ).toBeInTheDocument();
      expect(listAgentProfileModelsMock).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("running 态无 @ 走 steerWorkflowRunNode，有 @ 且启用 Leader 经 Leader 中转并保留原文", async () => {
    const user = userEvent.setup();
    listAgentProfileModelsMock.mockResolvedValue(makeModelsResult());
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
    dispatchWorkflowDirectiveMock.mockResolvedValue(makeDirectiveResponse());

    const state = resolveTeamCollabComposerState({
      detail: makeDetail(
        [makeNode({ status: "running" })],
        { status: "running" },
        true,
      ),
      feed: [],
      sessions: [
        makeAgentSession({
          sessionId: 501,
          agentType: "codex",
          displayMode: "json",
          isTurnRunning: true,
        }),
      ],
      issueStatus: "running",
    });

    renderComposer(state);
    await screen.findByRole("combobox", { name: "选择模型" });

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "顺便检查日志");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(steerWorkflowRunNodeMock).toHaveBeenCalledWith({
        runId: 10,
        nodeId: "n-dev",
        message: "顺便检查日志",
      }),
    );
    expect(dispatchWorkflowDirectiveMock).not.toHaveBeenCalled();

    await user.type(textarea, "@开发者 核对超时");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "@开发者 核对超时",
        model: "gpt-5.4",
        effort: "medium",
      }),
    );
  });

  it("模型目录支持 forceRefresh 刷新、切换 runId 重置覆盖、报错不崩与乱序响应丢弃", async () => {
    const user = userEvent.setup();
    let resolveStale!: (value: ListAgentModelsResult) => void;
    listAgentProfileModelsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockResolvedValueOnce(makeModelsResult())
      .mockRejectedValueOnce(new Error("catalog unavailable"))
      .mockResolvedValueOnce(
        makeModelsResult({
          isReadOnly: true,
        }),
      );

    const state = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "completed" }, true),
      feed: [],
      sessions: [],
      issueStatus: "review",
    });

    const { rerender } = renderComposer(state, 10);

    // 切换 runId=20 使 runId=10 的挂起请求过期
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer projectId={1} runId={20} composerState={state} />
      </I18nProvider>,
    );

    const modelTrigger = await screen.findByRole("combobox", {
      name: "选择模型",
    });
    await act(async () => {
      resolveStale(
        makeModelsResult({
          models: [
            {
              modelId: "stale-model",
              isDefault: true,
              supportedReasoningEfforts: [],
            },
          ],
        }),
      );
      await Promise.resolve();
    });
    expect(modelTrigger).toHaveTextContent("GPT 5.4");

    // 切换模型后手动刷新传 forceRefresh 且报错不崩
    await user.click(modelTrigger);
    await user.click(
      await screen.findByRole("option", { name: /GPT 5\.4 Mini/ }),
    );
    expect(modelTrigger).toHaveTextContent("GPT 5.4 Mini");

    await user.click(modelTrigger);
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    await waitFor(() =>
      expect(listAgentProfileModelsMock).toHaveBeenNthCalledWith(3, {
        projectId: 1,
        agentProfileId: 11,
        forceRefresh: true,
      }),
    );
    expect(await screen.findByText(/catalog unavailable/)).toBeInTheDocument();

    // 再次刷新返回只读目录，渲染只读模型标签
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    await waitFor(() => {
      const readonlyModel = screen.getByLabelText("当前模型类型");
      expect(readonlyModel).toHaveTextContent("GPT 5.4 Mini");
      expect(readonlyModel).toHaveAttribute("title", "gpt-5.4-mini");
    });
  });

  it("空模型列表且无 modelTypeLabel 时占位回退 modelPlaceholder，未知推理强度原样展示", async () => {
    listAgentProfileModelsMock.mockResolvedValueOnce(
      makeModelsResult({
        models: [],
        capabilities: {
          modelTypeLabel: "",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: false,
          supportsTuiResume: false,
        },
      }),
    );

    const detail = makeDetail([makeNode()], { status: "completed" }, true);
    detail.run.snapshot.execution.members[0].member.defaultModel = null;
    const state = resolveTeamCollabComposerState({
      detail,
      feed: [],
      sessions: [],
      issueStatus: "review",
    });

    const { unmount } = renderComposer(state);
    const modelTrigger = await screen.findByRole("combobox", {
      name: "选择模型",
    });
    expect(modelTrigger).toHaveTextContent("无");
    unmount();

    listAgentProfileModelsMock.mockResolvedValueOnce(
      makeModelsResult({
        models: [
          {
            modelId: "gpt-custom",
            isDefault: true,
            defaultReasoningEffort: "turbo",
            supportedReasoningEfforts: ["turbo", "high"],
          },
        ],
      }),
    );
    renderComposer(state);
    const effortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    expect(effortTrigger).toHaveTextContent("turbo");
  });
});

describe("useTeamCollabModelPicker — 竞态、卸载、重置与默认派生", () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <I18nProvider fixedLocale="zh">{children}</I18nProvider>
  );

  it("无 agentProfileId 不发起 IPC 且 refreshModels 立即返回；切换成员/runId 重置手动覆盖", async () => {
    const noProfileMember: TeamCollabDirectiveMember = {
      id: 201,
      name: "纯成员",
      abbr: "PM",
      avatarColor: "#64748b",
      isLeader: false,
      agentProfileId: null,
      agentProfileName: null,
      agentType: null,
      defaultModel: null,
    };
    const { result, rerender } = renderHook(
      ({
        runId,
        pickerMember,
      }: {
        runId: number;
        pickerMember: TeamCollabDirectiveMember | null;
      }) =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId,
          pickerMember,
        }),
      {
        initialProps: { runId: 10, pickerMember: noProfileMember },
        wrapper,
      },
    );

    expect(listAgentProfileModelsMock).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.refreshModels();
    });
    expect(listAgentProfileModelsMock).not.toHaveBeenCalled();
    expect(result.current.selectedModelId).toBeNull();
    expect(result.current.selectedEffort).toBeNull();

    // 切换至无 defaultModel 的 Leader，派生列表默认模型与缺省 effort（medium）
    listAgentProfileModelsMock.mockResolvedValueOnce(
      makeModelsResult({
        models: [
          {
            modelId: "m-custom",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        capabilities: {
          modelTypeLabel: "",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: false,
          supportsTuiResume: false,
        },
      }),
    );
    const leaderNoDefault: TeamCollabDirectiveMember = {
      ...LEADER_MEMBER,
      defaultModel: "  ",
    };
    rerender({ runId: 10, pickerMember: leaderNoDefault });
    await waitFor(() =>
      expect(result.current.selectedModelId).toBe("m-custom"),
    );
    expect(result.current.thinkOptions).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(result.current.selectedEffort).toBe("medium");

    // 手动覆盖 effort 与 model，再切换 pickerMember.id 验证覆盖重置
    act(() => {
      result.current.selectEffort("xhigh");
      result.current.selectModel("m-override");
    });
    expect(result.current.selectedModelId).toBe("m-override");
    expect(result.current.selectedEffort).toBe("xhigh");

    listAgentProfileModelsMock.mockResolvedValueOnce(
      makeModelsResult({
        models: [],
        capabilities:
          undefined as unknown as ListAgentModelsResult["capabilities"],
      }),
    );
    rerender({ runId: 10, pickerMember: DEV_MEMBER });
    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("claude-sonnet-4");
      expect(result.current.selectedEffort).toBeNull();
    });
  });

  it("卸载后丢弃 loadModels / refreshModels 的迟到 resolve 与 reject，且不崩", async () => {
    let resolveLoad!: (val: ListAgentModelsResult) => void;
    let rejectLoad!: (err: Error) => void;
    let resolveRefresh!: (val: ListAgentModelsResult) => void;
    let rejectRefresh!: (err: Error) => void;

    listAgentProfileModelsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectLoad = reject;
          }),
      )
      .mockResolvedValueOnce(makeModelsResult())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve;
          }),
      )
      .mockResolvedValueOnce(makeModelsResult())
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectRefresh = reject;
          }),
      );

    const h1 = renderHook(
      () =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId: 10,
          pickerMember: LEADER_MEMBER,
        }),
      { wrapper },
    );
    h1.unmount();
    await act(async () => {
      resolveLoad(makeModelsResult());
      await Promise.resolve();
    });

    const h2 = renderHook(
      () =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId: 11,
          pickerMember: LEADER_MEMBER,
        }),
      { wrapper },
    );
    h2.unmount();
    await act(async () => {
      rejectLoad(new Error("late load reject"));
      await Promise.resolve();
    });

    const h3 = renderHook(
      () =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId: 12,
          pickerMember: LEADER_MEMBER,
        }),
      { wrapper },
    );
    let p3!: Promise<void>;
    act(() => {
      p3 = h3.result.current.refreshModels();
    });
    h3.unmount();
    await act(async () => {
      resolveRefresh(makeModelsResult());
      await p3;
    });

    const h4 = renderHook(
      () =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId: 13,
          pickerMember: LEADER_MEMBER,
        }),
      { wrapper },
    );
    let p4!: Promise<void>;
    act(() => {
      p4 = h4.result.current.refreshModels();
    });
    h4.unmount();
    await act(async () => {
      rejectRefresh(new Error("late refresh reject"));
      await p4;
    });

    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(6);
  });

  it("loadModels 失败记录 modelsError 并回退安全能力；refreshModels 支持缺省 capabilities", async () => {
    listAgentProfileModelsMock
      .mockRejectedValueOnce(new Error("initial fail"))
      .mockResolvedValueOnce(
        makeModelsResult({
          capabilities:
            undefined as unknown as ListAgentModelsResult["capabilities"],
        }),
      );

    const { result } = renderHook(
      () =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId: 10,
          pickerMember: LEADER_MEMBER,
        }),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current.modelsError).toBe("initial fail"),
    );
    expect(result.current.capabilities.canShowModel).toBe(false);

    await act(async () => {
      await result.current.refreshModels();
    });
    expect(result.current.modelsError).toBeNull();
    expect(result.current.capabilities.canShowModel).toBe(false);
  });
});
