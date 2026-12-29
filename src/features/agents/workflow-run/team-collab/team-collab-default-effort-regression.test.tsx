import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentModelCombobox } from "../../../../shared/agent-models/agent-model-combobox";
import {
  dispatchWorkflowDirective,
  type DispatchWorkflowDirectiveResponse,
} from "../../../../shared/commands/workflow-directive-commands";
import {
  listWorkflowRunEvents,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../../test/agent-session-fixture";
import { listAgentProfileModels } from "../../agent-session-commands";
import type {
  AgentModel,
  ListAgentModelsResult,
} from "../../agent-stream-types";
import { ComposerControls } from "../../composer/composer-controls";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import { TeamCollabOverviewPanel } from "../team-collab-overview-panel";
import { TeamCollabComposer } from "./team-collab-composer";
import type {
  TeamCollabComposerState,
  TeamCollabDirectiveMember,
} from "./team-collab-types";

const useAgentMessageStreamMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn().mockResolvedValue({ name: null, avatarPath: null }),
  updateUserProfile: vi.fn(),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn().mockResolvedValue({
    exists: true,
    isFile: true,
  }),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }),
  ),
  readSessionImagePreview: vi.fn().mockRejectedValue(new Error("none")),
  readProjectWorktreeFile: vi.fn().mockRejectedValue(new Error("none")),
}));

vi.mock("../../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
    readAgentTimeline: vi.fn().mockResolvedValue({
      items: [],
      effort: null,
      model: null,
      pendingPermissions: [],
    }),
  };
});

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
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

vi.mock("../../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    useAgentMessageStreamMock(...args),
}));

const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const dispatchWorkflowDirectiveMock = vi.mocked(dispatchWorkflowDirective);

const ANTIGRAVITY_MODELS: AgentModel[] = [
  {
    modelId: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    isDefault: false,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high"],
    supportsReasoningEffort: true,
  },
  {
    modelId: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    isDefault: true,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high"],
    supportsReasoningEffort: true,
  },
];

const ANTIGRAVITY_CATALOG: ListAgentModelsResult = {
  models: ANTIGRAVITY_MODELS,
  isReadOnly: false,
  capabilities: {
    modelTypeLabel: "Antigravity",
    canShowModel: true,
    supportsModelSwitching: true,
    supportsReasoningEffort: true,
    supportsModes: true,
    supportsTuiResume: true,
  },
};

const LEADER_MEMBER: TeamCollabDirectiveMember = {
  id: 1,
  name: "需求澄清",
  abbr: "需求",
  avatarColor: "#64748b",
  isLeader: true,
  agentProfileId: 12,
  agentProfileName: "Antigravity",
  agentType: "antigravity",
  defaultModel: "Gemini 4 Carbon",
};

function makeDirectiveResponse(): DispatchWorkflowDirectiveResponse {
  return {
    event: {
      seq: 1,
      runId: 4,
      issueId: 603,
      projectId: 1,
      nodeId: null,
      eventType: "directive_dispatched",
      attempt: 1,
      reworkCount: 0,
      payload: {},
      createdAt: 1000,
    },
    sessionId: 2001,
    targetMemberId: 1,
    targetMemberName: "需求澄清",
    origin: "user",
    directiveRoundsUsed: 1,
  };
}

function makeComposerState(
  overrides: Partial<TeamCollabComposerState> = {},
): TeamCollabComposerState {
  return {
    mode: "directive_leader",
    disabled: false,
    canSendDirective: true,
    directiveMembers: [LEADER_MEMBER],
    leaderMember: LEADER_MEMBER,
    routeAllToLeader: true,
    pickerMember: LEADER_MEMBER,
    targetNodeId: null,
    targetSessionId: null,
    targetMemberName: LEADER_MEMBER.name,
    targetAgentType: "antigravity",
    targetDisplayMode: null,
    reason: "directive_leader_ready",
    ...overrides,
  };
}

function makeOverviewDetail(options: {
  leaderMemberId: number | null;
  runningTeamMemberId: number;
}): WorkflowRunDetail {
  const runningNode = {
    id: 1,
    runId: 4,
    nodeId: "nd-clarify",
    nodeOrder: 0,
    name: "需求澄清",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    sessionId: 1932,
    teamMemberId: options.runningTeamMemberId,
    memberNameSnapshot:
      options.runningTeamMemberId === 1 ? "需求澄清" : "开发者",
    agentTypeSnapshot: "antigravity",
    startedAt: 1000,
    finishedAt: null,
  } as WorkflowRunNodeRecord;

  return {
    run: {
      id: 4,
      projectId: 1,
      issueId: 603,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "研发小队",
      workspacePath: "/repo",
      status: "running",
      revision: 1,
      activeNodeId: "nd-clarify",
      snapshot: {
        execution: {
          team: {
            enableLeader: options.leaderMemberId !== null,
            leaderMemberId: options.leaderMemberId,
          },
          members: [
            {
              member: {
                id: 1,
                name: "需求澄清",
                abbr: "需求",
                avatarColor: "#64748b",
                agentProfileId: 12,
                defaultModel: "gemini-4-neon",
              },
              agentProfile: {
                id: 12,
                name: "Antigravity",
                agentType: "antigravity",
                mode: "json",
              },
            },
            {
              member: {
                id: 2,
                name: "开发者",
                abbr: "开发",
                avatarColor: "#2563eb",
                agentProfileId: 12,
                defaultModel: "gemini-4-neon",
              },
              agentProfile: {
                id: 12,
                name: "Antigravity",
                agentType: "antigravity",
                mode: "json",
              },
            },
          ],
        },
      },
    },
    nodes: [runningNode],
  } as unknown as WorkflowRunDetail;
}

describe("小队协作默认思考等级与显示名模型对齐回归测试", () => {
  beforeEach(() => {
    listAgentProfileModelsMock.mockReset();
    listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
    dispatchWorkflowDirectiveMock
      .mockReset()
      .mockResolvedValue(makeDirectiveResponse());
    useAgentMessageStreamMock.mockReset().mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        effort: null,
      },
      dispatch: vi.fn(),
    });
  });

  it("显示名 defaultModel（Gemini 4 Carbon）匹配归一化目录后展示高且透传规范 modelId/effort", async () => {
    const user = userEvent.setup();
    listAgentProfileModelsMock.mockResolvedValue(ANTIGRAVITY_CATALOG);

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={4}
          composerState={makeComposerState()}
        />
      </I18nProvider>,
    );

    const effortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(effortTrigger).toHaveTextContent("高"));
    expect(effortTrigger).not.toHaveTextContent("低");
    expect(effortTrigger.querySelector("[data-effort-level]")).toHaveAttribute(
      "data-effort-level",
      "high",
    );

    // 下拉选项应为目录支持的 3 档，不含 Antigravity 不支持的「极高」
    await user.click(effortTrigger);
    expect(await screen.findByRole("option", { name: /低/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /中/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /高/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: /极高/ })).toBeNull();
    await user.keyboard("{Escape}");

    // 模型下拉应高亮归一化后的规范条目
    const modelTrigger = screen.getByRole("combobox", { name: "选择模型" });
    await user.click(modelTrigger);
    const carbonOption = await screen.findByRole("option", {
      name: /Gemini 4 Carbon/,
    });
    expect(carbonOption).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("option", { name: /Gemini 4 Neon/ }),
    ).toHaveAttribute("aria-selected", "false");
    await user.keyboard("{Escape}");

    // 发送 Directive 应透传规范 modelId 与真实 defaultReasoningEffort
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "继续推进");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 4,
        targetMemberId: 1,
        prompt: "继续推进",
        model: "gemini-4-carbon",
        effort: "high",
      }),
    );
  });

  it("未命中自定义模型与缺 defaultReasoningEffort 模型不回退为低且未手选时不伪造 effort 字段", async () => {
    const user = userEvent.setup();
    listAgentProfileModelsMock.mockResolvedValueOnce(ANTIGRAVITY_CATALOG);
    const customMember: TeamCollabDirectiveMember = {
      ...LEADER_MEMBER,
      defaultModel: "custom-model-v1",
    };

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={4}
          composerState={makeComposerState({
            directiveMembers: [customMember],
            leaderMember: customMember,
            pickerMember: customMember,
          })}
        />
      </I18nProvider>,
    );

    const effortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(effortTrigger).toHaveTextContent("中"));

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "自定义模型默认不带 effort");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 4,
        targetMemberId: 1,
        prompt: "自定义模型默认不带 effort",
        model: "custom-model-v1",
      }),
    );
    expect(dispatchWorkflowDirectiveMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "effort",
    );

    // 手动选择「高」后再提交则显式携带 effort: "high"
    await user.click(effortTrigger);
    await user.click(await screen.findByRole("option", { name: /^高/ }));
    await user.type(textarea, "手动切高");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenLastCalledWith({
        runId: 4,
        targetMemberId: 1,
        prompt: "手动切高",
        model: "custom-model-v1",
        effort: "high",
      }),
    );
    unmount();

    // 命中目录但缺 defaultReasoningEffort 且支持 ["low", "high", "max"] 时跳过 low 选 high 且省略 effort
    dispatchWorkflowDirectiveMock.mockClear();
    listAgentProfileModelsMock.mockResolvedValueOnce({
      ...ANTIGRAVITY_CATALOG,
      models: [
        {
          modelId: "no-default-model",
          displayName: "No Default",
          isDefault: true,
          supportedReasoningEfforts: ["low", "high", "max"],
        },
      ],
    });
    const noDefaultMember: TeamCollabDirectiveMember = {
      ...LEADER_MEMBER,
      defaultModel: "no-default-model",
    };

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={4}
          composerState={makeComposerState({
            directiveMembers: [noDefaultMember],
            leaderMember: noDefaultMember,
            pickerMember: noDefaultMember,
          })}
        />
      </I18nProvider>,
    );

    const nextEffortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(nextEffortTrigger).toHaveTextContent("高"));

    await user.type(screen.getByRole("textbox", { name: "消息输入" }), "测试");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 4,
        targetMemberId: 1,
        prompt: "测试",
        model: "no-default-model",
      }),
    );
    expect(dispatchWorkflowDirectiveMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "effort",
    );
  });

  it("活跃运行节点 effort 仅透传给同成员 picker，手动切模型后不沿用旧节点 effort", async () => {
    const user = userEvent.setup();
    const mediumDefaultCatalog: ListAgentModelsResult = {
      ...ANTIGRAVITY_CATALOG,
      models: [
        {
          modelId: "gemini-4-neon",
          displayName: "Gemini 4 Neon",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high"],
          supportsReasoningEffort: true,
        },
        {
          modelId: "gemini-4-carbon",
          displayName: "Gemini 4 Carbon",
          isDefault: false,
          defaultReasoningEffort: "low",
          supportedReasoningEfforts: ["low", "medium", "high"],
          supportsReasoningEffort: true,
        },
      ],
    };
    listAgentProfileModelsMock.mockResolvedValue(mediumDefaultCatalog);

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        effort: null,
        entries: [
          {
            id: "r1",
            kind: "reasoning",
            item: { type: "reasoning", text: "分析阶段一" },
          },
        ],
      },
      dispatch: vi.fn(),
    });

    const session = makeAgentSession({
      sessionId: 1932,
      issueId: 603,
      agentType: "antigravity",
      displayMode: "json",
      isTurnRunning: true,
    });

    const sameMemberDetail = makeOverviewDetail({
      leaderMemberId: 1,
      runningTeamMemberId: 1,
    });

    // 同成员（Leader=1, runningNode=1）：先为 effort: null（回退默认「中」），再更新为 "high"
    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={sameMemberDetail}
          sessions={[session]}
        />
      </I18nProvider>,
    );

    const effortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(effortTrigger).toHaveTextContent("中"));
    expect(
      document.querySelector(".tf-sticky-status__summary"),
    ).toHaveTextContent("分析阶段一");

    // 仅 summary 变化应更新吸顶状态条
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        effort: null,
        entries: [
          {
            id: "r2",
            kind: "reasoning",
            item: { type: "reasoning", text: "分析阶段二" },
          },
        ],
      },
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={{ ...sameMemberDetail }}
          sessions={[session]}
        />
      </I18nProvider>,
    );
    await waitFor(() =>
      expect(
        document.querySelector(".tf-sticky-status__summary"),
      ).toHaveTextContent("分析阶段二"),
    );

    // 仅 effort 变化（null -> "high"）应更新选择器为「高」
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        effort: "high",
        entries: [
          {
            id: "r2",
            kind: "reasoning",
            item: { type: "reasoning", text: "分析阶段二" },
          },
        ],
      },
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={{ ...sameMemberDetail }}
          sessions={[session]}
        />
      </I18nProvider>,
    );
    await waitFor(() => expect(effortTrigger).toHaveTextContent("高"));

    // 重复相同 activity（effort 仍为 "high"）保持短路且值不变
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={{ ...sameMemberDetail }}
          sessions={[session]}
        />
      </I18nProvider>,
    );
    expect(effortTrigger).toHaveTextContent("高");

    // 仅 isTurnRunning 变化（running -> idle）应隐藏吸顶状态条
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "idle",
        isInitialized: true,
        effort: "high",
        entries: [
          {
            id: "r2",
            kind: "reasoning",
            item: { type: "reasoning", text: "分析阶段二" },
          },
        ],
      },
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={{ ...sameMemberDetail }}
          sessions={[session]}
        />
      </I18nProvider>,
    );
    await waitFor(() =>
      expect(document.querySelector(".tf-sticky-status")).toBeNull(),
    );

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "@开发者 查一下");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 4,
        targetMemberId: 1,
        prompt: "@开发者 查一下",
        model: "gemini-4-neon",
        effort: "high",
      }),
    );

    // 手动切模型后应回到新模型默认（low），不再沿用旧节点 liveEffort（high）
    const modelTrigger = screen.getByRole("combobox", { name: "选择模型" });
    await user.click(modelTrigger);
    await user.click(
      await screen.findByRole("option", { name: /Gemini 4 Carbon/ }),
    );
    await waitFor(() => expect(effortTrigger).toHaveTextContent("低"));
    unmount();

    // 不在 thinkOptions 内的 activeSessionEffort（"ultra"）必须忽略并回退模型默认「中」
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        effort: "ultra",
      },
      dispatch: vi.fn(),
    });
    const { unmount: unmountUnsupported } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={sameMemberDetail}
          sessions={[session]}
        />
      </I18nProvider>,
    );
    const unsupportedEffortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() =>
      expect(unsupportedEffortTrigger).toHaveTextContent("中"),
    );
    unmountUnsupported();

    // 不同成员（Leader=1, runningNode=2）：不泄漏成员 2 的活跃 effort 给 Leader
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        effort: "high",
      },
      dispatch: vi.fn(),
    });
    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={makeOverviewDetail({
            leaderMemberId: 1,
            runningTeamMemberId: 2,
          })}
          sessions={[session]}
        />
      </I18nProvider>,
    );
    const isolatedEffortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(isolatedEffortTrigger).toHaveTextContent("中"));
  });

  it("ComposerControls 与 AgentModelCombobox 对显示名别名和缺省 effort 保持一致", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={ANTIGRAVITY_CATALOG.capabilities}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={ANTIGRAVITY_MODELS}
          selectedModelId="Gemini 4 Carbon"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort={null}
          thinkOptions={["low", "medium", "high"]}
          onSelectEffort={vi.fn()}
          isSending={false}
          isSubmitting={false}
          isCancelling={false}
          canSend={true}
          isReadOnly={false}
          onAddAttachment={vi.fn()}
          onSubmit={vi.fn()}
          onCancel={vi.fn()}
          usage={null}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("combobox", { name: "思考模式" }),
    ).toHaveTextContent("高");

    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={ANTIGRAVITY_CATALOG.capabilities}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={ANTIGRAVITY_MODELS}
          selectedModelId="custom-unlisted"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort={null}
          thinkOptions={["low", "medium", "high", "xhigh"]}
          onSelectEffort={vi.fn()}
          isSending={false}
          isSubmitting={false}
          isCancelling={false}
          canSend={true}
          isReadOnly={false}
          onAddAttachment={vi.fn()}
          onSubmit={vi.fn()}
          onCancel={vi.fn()}
          usage={null}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("combobox", { name: "思考模式" }),
    ).toHaveTextContent("中");

    // thinkOptions 为空且未命中模型时，effortValue 兜底为空字符串
    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={ANTIGRAVITY_CATALOG.capabilities}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={ANTIGRAVITY_MODELS}
          selectedModelId="custom-unlisted"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort={null}
          thinkOptions={[]}
          onSelectEffort={vi.fn()}
          isSending={false}
          isSubmitting={false}
          isCancelling={false}
          canSend={true}
          isReadOnly={false}
          onAddAttachment={vi.fn()}
          onSubmit={vi.fn()}
          onCancel={vi.fn()}
          usage={null}
        />
      </I18nProvider>,
    );
    expect(
      screen
        .getByRole("combobox", { name: "思考模式" })
        .querySelector("[data-effort-level]"),
    ).toHaveAttribute("data-effort-level", "");

    const { rerender: rerenderCombo } = render(
      <I18nProvider fixedLocale="zh">
        <AgentModelCombobox
          ariaLabel="成员默认模型"
          models={ANTIGRAVITY_MODELS}
          value="Gemini 4 Carbon"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("combobox", { name: "成员默认模型" }));
    expect(
      await screen.findByRole("option", { name: /Gemini 4 Carbon/ }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("option", { name: /Gemini 4 Neon/ }),
    ).toHaveAttribute("aria-selected", "false");

    // 未命中目录的自定义值不得高亮任何目录条目
    rerenderCombo(
      <I18nProvider fixedLocale="zh">
        <AgentModelCombobox
          ariaLabel="成员默认模型"
          models={ANTIGRAVITY_MODELS}
          value="custom-unlisted"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("option", { name: /Gemini 4 Carbon/ }),
    ).toHaveAttribute("aria-selected", "false");
    expect(
      screen.getByRole("option", { name: /Gemini 4 Neon/ }),
    ).toHaveAttribute("aria-selected", "false");
  });
});
