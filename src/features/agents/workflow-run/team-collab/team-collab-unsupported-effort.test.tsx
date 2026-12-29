import {
  act,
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
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { listAgentProfileModels } from "../../agent-session-commands";
import type {
  AgentModel,
  ListAgentModelsResult,
} from "../../agent-stream-types";
import {
  reconcileEffortOverrideForModel,
  resolveModelEffortSupport,
} from "../../composer/effort-level-meta";
import { TeamCollabComposer } from "./team-collab-composer";
import type {
  TeamCollabComposerState,
  TeamCollabDirectiveMember,
} from "./team-collab-types";
import { useTeamCollabModelPicker } from "./use-team-collab-model-picker";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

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

const FALLBACK_OPTIONS = ["low", "medium", "high", "xhigh"] as const;

const UNSUPPORTED_MODEL: AgentModel = {
  modelId: "gemini-pro-orchestrator-neon",
  displayName: "Orchestrator (Neon)",
  isDefault: true,
  supportedReasoningEfforts: [],
  supportsReasoningEffort: false,
};

const SUPPORTED_MODEL_3: AgentModel = {
  modelId: "gemini-4-neon",
  displayName: "Gemini 4 Neon",
  isDefault: false,
  defaultReasoningEffort: "high",
  supportedReasoningEfforts: ["low", "medium", "high"],
  supportsReasoningEffort: true,
};

const SUPPORTED_MODEL_4: AgentModel = {
  modelId: "gpt-5-codex",
  displayName: "GPT-5 Codex",
  isDefault: false,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
};

const CODEX_LEGACY_EMPTY_MODEL: AgentModel = {
  modelId: "codex-legacy",
  displayName: "Codex Legacy",
  supportedReasoningEfforts: [],
};

const CASED_EFFORT_MODEL: AgentModel = {
  modelId: "cased-model",
  displayName: "Cased Model",
  defaultReasoningEffort: "Medium",
  supportedReasoningEfforts: ["Low", "Medium", "High"],
  supportsReasoningEffort: true,
};

const ANTIGRAVITY_CATALOG: ListAgentModelsResult = {
  models: [UNSUPPORTED_MODEL, SUPPORTED_MODEL_3, SUPPORTED_MODEL_4],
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
  defaultModel: "gemini-pro-orchestrator-neon",
};

function makeDirectiveResponse(): DispatchWorkflowDirectiveResponse {
  return {
    event: {
      seq: 1,
      runId: 4,
      issueId: 661,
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
  member: TeamCollabDirectiveMember = LEADER_MEMBER,
): TeamCollabComposerState {
  return {
    mode: "directive_leader",
    disabled: false,
    canSendDirective: true,
    directiveMembers: [member],
    leaderMember: member,
    routeAllToLeader: true,
    pickerMember: member,
    targetNodeId: null,
    targetSessionId: null,
    targetMemberName: member.name,
    targetAgentType: member.agentType ?? null,
    targetDisplayMode: null,
    reason: "directive_leader_ready",
  };
}

describe("resolveModelEffortSupport & reconcileEffortOverrideForModel (AC-13)", () => {
  it("当 provider 不支持或 model.supportsReasoningEffort === false 时关闭下拉并清空选项与默认档位", () => {
    expect(
      resolveModelEffortSupport(SUPPORTED_MODEL_3, false, FALLBACK_OPTIONS),
    ).toEqual({
      showThinkSelect: false,
      thinkOptions: [],
      defaultEffort: null,
    });

    expect(
      resolveModelEffortSupport(UNSUPPORTED_MODEL, true, FALLBACK_OPTIONS),
    ).toEqual({
      showThinkSelect: false,
      thinkOptions: [],
      defaultEffort: null,
    });
  });

  it("支持时优先使用模型 supportedReasoningEfforts，Codex 空列表且 supportsReasoningEffort 未指定时回退 fallbackOptions", () => {
    expect(
      resolveModelEffortSupport(SUPPORTED_MODEL_3, true, FALLBACK_OPTIONS),
    ).toEqual({
      showThinkSelect: true,
      thinkOptions: ["low", "medium", "high"],
      defaultEffort: "high",
    });

    expect(
      resolveModelEffortSupport(
        CODEX_LEGACY_EMPTY_MODEL,
        true,
        FALLBACK_OPTIONS,
      ),
    ).toEqual({
      showThinkSelect: true,
      thinkOptions: FALLBACK_OPTIONS,
      defaultEffort: "medium",
    });

    expect(
      resolveModelEffortSupport(undefined, true, FALLBACK_OPTIONS),
    ).toEqual({
      showThinkSelect: true,
      thinkOptions: FALLBACK_OPTIONS,
      defaultEffort: "medium",
    });
  });

  it("reconcileEffortOverrideForModel 忽略大小写匹配规范项并清理不兼容或不支持的覆盖值", () => {
    expect(
      reconcileEffortOverrideForModel(
        "high",
        UNSUPPORTED_MODEL,
        true,
        FALLBACK_OPTIONS,
      ),
    ).toBeNull();
    expect(
      reconcileEffortOverrideForModel(
        "high",
        SUPPORTED_MODEL_3,
        false,
        FALLBACK_OPTIONS,
      ),
    ).toBeNull();
    expect(
      reconcileEffortOverrideForModel(
        null,
        SUPPORTED_MODEL_3,
        true,
        FALLBACK_OPTIONS,
      ),
    ).toBeNull();
    expect(
      reconcileEffortOverrideForModel(
        "   ",
        SUPPORTED_MODEL_3,
        true,
        FALLBACK_OPTIONS,
      ),
    ).toBeNull();
    expect(
      reconcileEffortOverrideForModel(
        "xhigh",
        SUPPORTED_MODEL_3,
        true,
        FALLBACK_OPTIONS,
      ),
    ).toBeNull();
    expect(
      reconcileEffortOverrideForModel(
        " HIGH ",
        CASED_EFFORT_MODEL,
        true,
        FALLBACK_OPTIONS,
      ),
    ).toBe("High");
  });
});

describe("TeamCollabModelPicker & TeamCollabComposer 无思考等级模型适配 (AC-14)", () => {
  beforeEach(() => {
    listAgentProfileModelsMock.mockReset();
    dispatchWorkflowDirectiveMock
      .mockReset()
      .mockResolvedValue(makeDirectiveResponse());
  });

  it("模型 supportsReasoningEffort=false 时隐藏思考下拉、不回退「中」、忽略 activeSessionEffort 且发送不含 effort", async () => {
    const user = userEvent.setup();
    listAgentProfileModelsMock.mockResolvedValue(ANTIGRAVITY_CATALOG);

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={4}
          composerState={makeComposerState()}
          activeSessionEffort="high"
        />
      </I18nProvider>,
    );

    const modelTrigger = await screen.findByRole("combobox", {
      name: "选择模型",
    });
    await waitFor(() =>
      expect(modelTrigger).toHaveTextContent("Orchestrator (Neon)"),
    );
    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "不带 effort");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 4,
        targetMemberId: 1,
        prompt: "不带 effort",
        model: "gemini-pro-orchestrator-neon",
      }),
    );
    expect(dispatchWorkflowDirectiveMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "effort",
    );

    // 切到支持思考等级的模型后下拉自动重现并采用新模型默认档位「高」
    await user.click(modelTrigger);
    await user.click(
      await screen.findByRole("option", { name: /Gemini 4 Neon/ }),
    );
    const effortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(effortTrigger).toHaveTextContent("高"));

    // 再次切回无思考等级模型后下拉自动隐藏，且不沿用前一个模型的手选覆盖
    await user.click(effortTrigger);
    await user.click(await screen.findByRole("option", { name: /^低/ }));
    await waitFor(() => expect(effortTrigger).toHaveTextContent("低"));

    await user.click(modelTrigger);
    await user.click(
      await screen.findByRole("option", { name: /Orchestrator \(Neon\)/ }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull(),
    );

    // 切回 Gemini 4 Neon 时此前覆盖已被清理，回到模型默认「高」
    await user.click(modelTrigger);
    await user.click(
      await screen.findByRole("option", { name: /Gemini 4 Neon/ }),
    );
    const restoredTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(restoredTrigger).toHaveTextContent("高"));
  });

  it("useTeamCollabModelPicker 切模型时清理不兼容旧覆盖并规范化大小写匹配的 effortOverride / liveEffort", async () => {
    listAgentProfileModelsMock.mockResolvedValue({
      ...ANTIGRAVITY_CATALOG,
      models: [
        UNSUPPORTED_MODEL,
        SUPPORTED_MODEL_3,
        SUPPORTED_MODEL_4,
        CASED_EFFORT_MODEL,
      ],
    });
    const codexMember: TeamCollabDirectiveMember = {
      ...LEADER_MEMBER,
      defaultModel: "gpt-5-codex",
    };

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result } = renderHook(
      ({ activeSessionEffort }: { activeSessionEffort: string | null }) =>
        useTeamCollabModelPicker({
          projectId: 1,
          runId: 4,
          pickerMember: codexMember,
          activeSessionEffort,
        }),
      {
        wrapper,
        initialProps: { activeSessionEffort: "HIGH" as string | null },
      },
    );

    await waitFor(() => expect(result.current.models).toHaveLength(4));
    expect(result.current.showThinkSelect).toBe(true);
    expect(result.current.directiveEffort).toBe("high");

    // 手选 xhigh（仅 gpt-5-codex 支持），再切到 gemini-4-neon（仅支持 low/medium/high）
    act(() => result.current.selectEffort("xhigh"));
    expect(result.current.directiveEffort).toBe("xhigh");

    act(() => result.current.selectModel("gemini-4-neon"));
    expect(result.current.showThinkSelect).toBe(true);
    expect(result.current.directiveEffort).toBe("high");

    // 切到大小写选项模型并设置小写 "low"，应规范化为 "Low"
    act(() => result.current.selectModel("cased-model"));
    act(() => result.current.selectEffort("low"));
    expect(result.current.directiveEffort).toBe("Low");
    expect(result.current.selectedEffort).toBe("Low");

    // 切到无思考等级模型后全部归零
    act(() => result.current.selectModel("gemini-pro-orchestrator-neon"));
    expect(result.current.showThinkSelect).toBe(false);
    expect(result.current.thinkOptions).toEqual([]);
    expect(result.current.directiveEffort).toBeNull();
    expect(result.current.selectedEffort).toBeNull();
  });
});
