import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatchWorkflowDirective,
  type DispatchWorkflowDirectiveResponse,
} from "../../../../shared/commands/workflow-directive-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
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

const DEV_NO_DEFAULT: TeamCollabDirectiveMember = {
  id: 102,
  name: "开发者",
  abbr: "DV",
  avatarColor: "#2563eb",
  isLeader: false,
  agentProfileId: 12,
  agentProfileName: "Claude Profile",
  agentType: "claude",
  defaultModel: null,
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

function makeDirectiveResponse(): DispatchWorkflowDirectiveResponse {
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
  };
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);

function renderComposer(composerState: TeamCollabComposerState, runId = 10) {
  return render(
    <I18nProvider fixedLocale="zh">
      <TeamCollabComposer
        projectId={1}
        runId={runId}
        composerState={composerState}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  listAgentProfileModelsMock.mockReset();
  dispatchWorkflowDirectiveMock.mockReset();
});

describe("resolveTeamCollabComposerState — 互异值碰撞与终态反例", () => {
  it("member.agentProfileId(99) 与 entry.agentProfile.id(12) 互异时优先取 member.agentProfileId", () => {
    const detail = makeDetail([makeNode()], { status: "completed" }, false);
    detail.run.snapshot.execution.members[1].member.agentProfileId = 99;
    detail.run.snapshot.execution.members[1].agentProfile!.id = 12;

    const state = resolveTeamCollabComposerState({
      detail,
      feed: [],
      sessions: [],
      issueStatus: "review",
    });

    expect(state.directiveMembers?.[1].agentProfileId).toBe(99);
  });

  it("running 且 leaderMember(101) 与运行中 activeMember(102) 并存时优先取 leaderMember", () => {
    const detail = makeDetail(
      [makeNode({ status: "running", teamMemberId: 102 })],
      { status: "running" },
      true,
    );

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

    expect(state.pickerMember?.id).toBe(101);
  });

  it("running 无 Leader 且 members[0] 仍有 agentProfileId(11) 时优先取运行中 activeMember(102)", () => {
    const detail = makeDetail(
      [makeNode({ status: "running", teamMemberId: 102 })],
      { status: "running" },
      false,
    );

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

    expect(state.directiveMembers?.[0].agentProfileId).toBe(11);
    expect(state.pickerMember?.id).toBe(102);
  });

  it("run 为 running 或 waiting_approval 且 issueStatus 为 completed 时不返回 run_terminal", () => {
    const runningState = resolveTeamCollabComposerState({
      detail: makeDetail(
        [makeNode({ status: "running", teamMemberId: 102 })],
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
      issueStatus: "completed",
    });
    expect(runningState.canSendDirective).toBe(true);
    expect(runningState.reason).toBe("steer_ready");

    const waitingState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode()], { status: "waiting_approval" }, true),
      feed: [],
      sessions: [],
      issueStatus: "completed",
    });
    expect(waitingState.canSendDirective).toBe(true);
    expect(waitingState.reason).toBe("directive_leader_ready");
  });
});

describe("useTeamCollabModelPicker — 跨 Profile 清空、scopeKey、effort 门控、竞态与展示名", () => {
  it("切换 pickerProfileId 加载中与 reject 均清空旧模型、capabilities 与 isModelReadOnly，且提交不携带旧模型 ID", async () => {
    const user = userEvent.setup();
    let rejectNext!: (err: Error) => void;
    listAgentProfileModelsMock
      .mockResolvedValueOnce(makeModelsResult({ isReadOnly: true }))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectNext = reject;
          }),
      );
    dispatchWorkflowDirectiveMock.mockResolvedValue(makeDirectiveResponse());

    const baseState: TeamCollabComposerState = {
      mode: "directive_leader",
      disabled: false,
      canSendDirective: true,
      directiveMembers: [LEADER_MEMBER, DEV_NO_DEFAULT],
      leaderMember: LEADER_MEMBER,
      routeAllToLeader: true,
      pickerMember: LEADER_MEMBER,
      targetNodeId: null,
      targetSessionId: null,
      targetMemberName: "架构师",
      targetAgentType: "codex",
      targetDisplayMode: null,
      reason: "directive_leader_ready",
    };

    const { rerender } = renderComposer(baseState, 10);
    await waitFor(() => {
      const readonlyModel = screen.getByLabelText("当前模型类型");
      expect(readonlyModel).toHaveTextContent("GPT 5.4");
      expect(readonlyModel).toHaveAttribute("title", "gpt-5.4");
    });

    // 切换至 Profile 12（无 defaultModel）且请求挂起中
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={{
            ...baseState,
            pickerMember: DEV_NO_DEFAULT,
          }}
        />
      </I18nProvider>,
    );

    expect(screen.queryByLabelText("当前模型类型")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "选择模型" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();

    // 挂起期间直接提交，不得携带 Profile 11 的旧模型 ID 或 effort
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "loading 提交");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "loading 提交",
      }),
    );

    // 请求 reject 后仍保持清空，且提交不携带旧模型 ID 或 effort
    await act(async () => {
      rejectNext(new Error("profile 12 fail"));
      await Promise.resolve();
    });
    expect(screen.queryByLabelText("当前模型类型")).toBeNull();
    await user.type(textarea, "reject 提交");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenLastCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "reject 提交",
      }),
    );
  });

  it("仅切换 runId、projectId 或 pickerProfileId 均重置手动模型/effort 覆盖，且不支持 effort 时 selectedEffort 为 null", async () => {
    listAgentProfileModelsMock.mockResolvedValue(makeModelsResult());

    const { result, rerender } = renderHook(
      ({
        projectId,
        runId,
        pickerMember,
      }: {
        projectId: number;
        runId: number;
        pickerMember: TeamCollabDirectiveMember;
      }) => useTeamCollabModelPicker({ projectId, runId, pickerMember }),
      {
        initialProps: {
          projectId: 1,
          runId: 10,
          pickerMember: LEADER_MEMBER,
        },
        wrapper,
      },
    );

    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("gpt-5.4");
      expect(result.current.selectedEffort).toBe("medium");
    });

    act(() => {
      result.current.selectModel("gpt-5.4-mini");
      result.current.selectEffort("xhigh");
    });
    expect(result.current.selectedModelId).toBe("gpt-5.4-mini");
    expect(result.current.selectedEffort).toBe("xhigh");

    // 仅切换 runId（同一 projectId 与同一 pickerMember）
    rerender({ projectId: 1, runId: 20, pickerMember: LEADER_MEMBER });
    await waitFor(() => {
      expect(result.current.isLoadingModels).toBe(false);
      expect(result.current.selectedModelId).toBe("gpt-5.4");
      expect(result.current.selectedEffort).toBe("medium");
    });

    // 仅切换 projectId
    act(() => {
      result.current.selectModel("gpt-5.4-mini");
      result.current.selectEffort("xhigh");
    });
    rerender({ projectId: 2, runId: 20, pickerMember: LEADER_MEMBER });
    await waitFor(() => {
      expect(result.current.isLoadingModels).toBe(false);
      expect(result.current.selectedModelId).toBe("gpt-5.4");
      expect(result.current.selectedEffort).toBe("medium");
    });

    // 仅切换 pickerProfileId（同一 member.id），且返回 supportsReasoningEffort=false（即使模型含 defaultReasoningEffort）
    act(() => {
      result.current.selectModel("gpt-5.4-mini");
      result.current.selectEffort("xhigh");
    });
    listAgentProfileModelsMock.mockResolvedValueOnce(
      makeModelsResult({
        capabilities: {
          modelTypeLabel: "Codex",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: false,
        },
      }),
    );
    rerender({
      projectId: 2,
      runId: 20,
      pickerMember: { ...LEADER_MEMBER, agentProfileId: 99 },
    });
    await waitFor(() => {
      expect(result.current.isLoadingModels).toBe(false);
      expect(result.current.capabilities.canShowModel).toBe(true);
      expect(result.current.selectedModelId).toBe("gpt-5.4");
      expect(result.current.selectedEffort).toBeNull();
    });
  });

  it("挂载态 loadModels 切换 runId 后旧请求 reject 不污染新 runId 的 modelsError 与 capabilities", async () => {
    let rejectStale!: (err: Error) => void;
    listAgentProfileModelsMock
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectStale = reject;
          }),
      )
      .mockResolvedValueOnce(makeModelsResult());

    const { result, rerender } = renderHook(
      ({ runId }: { runId: number }) =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId,
          pickerMember: LEADER_MEMBER,
        }),
      { initialProps: { runId: 10 }, wrapper },
    );

    rerender({ runId: 20 });
    await waitFor(() => {
      expect(result.current.isLoadingModels).toBe(false);
      expect(result.current.capabilities.canShowModel).toBe(true);
      expect(result.current.models).toHaveLength(2);
    });

    await act(async () => {
      rejectStale(new Error("stale load reject"));
      await Promise.resolve();
    });

    expect(result.current.modelsError).toBeNull();
    expect(result.current.capabilities.canShowModel).toBe(true);
    expect(result.current.models).toHaveLength(2);
  });

  it("挂载态并发 refreshModels 丢弃迟到 resolve 与 reject，且 isLoadingModels 仅由最新请求收尾", async () => {
    let resolveRefresh1!: (val: ListAgentModelsResult) => void;
    let resolveRefresh2!: (val: ListAgentModelsResult) => void;
    let rejectRefresh3!: (err: Error) => void;
    let resolveRefresh4!: (val: ListAgentModelsResult) => void;

    listAgentProfileModelsMock
      .mockResolvedValueOnce(makeModelsResult())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh1 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh2 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectRefresh3 = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh4 = resolve;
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

    await waitFor(() => expect(result.current.models).toHaveLength(2));

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = result.current.refreshModels();
      p2 = result.current.refreshModels();
    });
    expect(result.current.isLoadingModels).toBe(true);

    // 旧请求 #1 迟到 resolve：不得覆盖列表，且不得提前结束 loading
    await act(async () => {
      resolveRefresh1(
        makeModelsResult({
          models: [
            {
              modelId: "stale-refresh-model",
              isDefault: true,
              supportedReasoningEfforts: [],
            },
          ],
        }),
      );
      await p1;
    });
    expect(result.current.isLoadingModels).toBe(true);
    expect(result.current.models.map((m) => m.modelId)).toEqual([
      "gpt-5.4",
      "gpt-5.4-mini",
    ]);

    // 最新请求 #2 resolve：更新列表并结束 loading
    await act(async () => {
      resolveRefresh2(
        makeModelsResult({
          models: [
            {
              modelId: "fresh-refresh-model",
              isDefault: true,
              supportedReasoningEfforts: [],
            },
          ],
        }),
      );
      await p2;
    });
    expect(result.current.isLoadingModels).toBe(false);
    expect(result.current.models.map((m) => m.modelId)).toEqual([
      "fresh-refresh-model",
    ]);

    // 再次并发 #3（reject）与 #4（resolve）
    let p3!: Promise<void>;
    let p4!: Promise<void>;
    act(() => {
      p3 = result.current.refreshModels();
      p4 = result.current.refreshModels();
    });
    expect(result.current.isLoadingModels).toBe(true);

    await act(async () => {
      rejectRefresh3(new Error("stale refresh reject"));
      await p3;
    });
    expect(result.current.modelsError).toBeNull();
    expect(result.current.isLoadingModels).toBe(true);

    await act(async () => {
      resolveRefresh4(
        makeModelsResult({
          models: [
            {
              modelId: "final-refresh-model",
              isDefault: true,
              supportedReasoningEfforts: [],
            },
          ],
        }),
      );
      await p4;
    });
    expect(result.current.isLoadingModels).toBe(false);
    expect(result.current.modelsError).toBeNull();
    expect(result.current.models.map((m) => m.modelId)).toEqual([
      "final-refresh-model",
    ]);
  });

  it("pickerAgents 展示名互异值优先级：agentProfileName > name > capabilities.modelTypeLabel > 全空回退 null", async () => {
    listAgentProfileModelsMock
      .mockResolvedValueOnce(
        makeModelsResult({
          capabilities: {
            modelTypeLabel: "Label Fallback",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        makeModelsResult({
          capabilities: {
            modelTypeLabel: "Label Fallback",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        makeModelsResult({
          capabilities: {
            modelTypeLabel: "Custom Model Label",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        }),
      );

    const { result, rerender } = renderHook(
      ({ pickerMember }: { pickerMember: TeamCollabDirectiveMember | null }) =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId: 10,
          pickerMember,
        }),
      {
        initialProps: {
          pickerMember: {
            ...LEADER_MEMBER,
            agentProfileName: "Custom Profile",
            name: "Member Name",
          } as TeamCollabDirectiveMember | null,
        },
        wrapper,
      },
    );
    await waitFor(() =>
      expect(result.current.pickerAgents[0].name).toBe("Custom Profile"),
    );

    rerender({
      pickerMember: {
        ...LEADER_MEMBER,
        agentProfileId: 12,
        agentProfileName: undefined,
        name: "Member Name",
      },
    });
    await waitFor(() =>
      expect(result.current.pickerAgents[0].name).toBe("Member Name"),
    );

    rerender({
      pickerMember: {
        ...LEADER_MEMBER,
        agentProfileId: 13,
        agentProfileName: null,
        name: "",
        agentType: null,
      },
    });
    await waitFor(() =>
      expect(result.current.pickerAgents[0].name).toBe("Custom Model Label"),
    );

    rerender({ pickerMember: null });
    await waitFor(() => {
      expect(result.current.currentAgentId).toBe(-1);
      expect(result.current.pickerAgents[0].name).toBe("Codex");
    });
  });
});

describe("TeamCollabComposer — UI 显隐隔离与 directive_leader 禁用附件", () => {
  it("canShowModel=false（可写与 steer 禁用态）、supportsModelSwitching=false、supportsReasoningEffort=false 与空 modelLabel", async () => {
    const baseState: TeamCollabComposerState = {
      mode: "directive_leader",
      disabled: false,
      canSendDirective: true,
      directiveMembers: [LEADER_MEMBER, DEV_NO_DEFAULT],
      leaderMember: LEADER_MEMBER,
      routeAllToLeader: true,
      pickerMember: LEADER_MEMBER,
      targetNodeId: null,
      targetSessionId: 501,
      targetMemberName: "架构师",
      targetAgentType: "codex",
      targetDisplayMode: null,
      reason: "directive_leader_ready",
    };

    const makeDeferred = () => {
      let resolve!: (val: ListAgentModelsResult) => void;
      const promise = new Promise<ListAgentModelsResult>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    // 1. canShowModel=false + 可写态
    const req1 = makeDeferred();
    listAgentProfileModelsMock.mockImplementationOnce(() => req1.promise);
    const { container, rerender, unmount } = renderComposer(baseState);
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      req1.resolve(
        makeModelsResult({
          capabilities: {
            modelTypeLabel: "",
            canShowModel: false,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        }),
      );
      await req1.promise;
    });
    expect(screen.queryByRole("combobox", { name: "选择模型" })).toBeNull();
    expect(container.querySelector(".agents-composer__model-label")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();
    // Spec #9: directive_leader 且传入 targetSessionId > 0 时禁用添加附件
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();

    // 2. canShowModel=false + disabled=true（无 Leader，canDirective=true）
    const req2 = makeDeferred();
    listAgentProfileModelsMock.mockImplementationOnce(() => req2.promise);
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={11}
          composerState={{
            ...baseState,
            mode: "disabled_status",
            disabled: true,
            routeAllToLeader: false,
            leaderMember: null,
            reason: "run_waiting_approval",
          }}
        />
      </I18nProvider>,
    );
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      req2.resolve(
        makeModelsResult({
          capabilities: {
            modelTypeLabel: "",
            canShowModel: false,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        }),
      );
      await req2.promise;
    });
    expect(screen.queryByRole("combobox", { name: "选择模型" })).toBeNull();
    expect(container.querySelector(".agents-composer__model-label")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();

    // 3. canShowModel=true, isModelReadOnly=false, supportsModelSwitching=false -> 只读标签
    listAgentProfileModelsMock.mockResolvedValueOnce(
      makeModelsResult({
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "Codex",
          canShowModel: true,
          supportsModelSwitching: false,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: false,
        },
      }),
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={12}
          composerState={baseState}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      const readonlyModel = screen.getByLabelText("当前模型类型");
      expect(readonlyModel).toHaveTextContent("GPT 5.4");
      expect(readonlyModel).toHaveAttribute("title", "gpt-5.4");
    });
    expect(screen.queryByRole("combobox", { name: "选择模型" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();

    // 4. showReadOnlyModel=true 且 modelLabel="" -> 不渲染 .agents-composer__model-label
    const req4 = makeDeferred();
    listAgentProfileModelsMock.mockImplementationOnce(() => req4.promise);
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={13}
          composerState={{
            ...baseState,
            pickerMember: DEV_NO_DEFAULT,
          }}
        />
      </I18nProvider>,
    );
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(4);
    await act(async () => {
      req4.resolve(
        makeModelsResult({
          models: [],
          isReadOnly: true,
          capabilities: {
            modelTypeLabel: "",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        }),
      );
      await req4.promise;
    });
    expect(screen.queryByRole("combobox", { name: "选择模型" })).toBeNull();
    expect(container.querySelector(".agents-composer__model-label")).toBeNull();
    unmount();
  });
});
