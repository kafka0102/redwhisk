import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearAgentProfileModelsCache,
  readCachedProfileModels,
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  listAgentModels,
  listAgentProfileModels,
  setAgentModel,
} from "../agent-session-commands";
import type {
  AgentModel,
  AgentUiCapabilities,
  ListAgentModelsResult,
} from "../agent-stream-types";
import {
  createInitialState,
  messageStreamReducer,
} from "../message-stream/message-stream-reducer";
import { AgentComposer } from "./agent-composer";
import { clearAgentModelsCacheForTest } from "./agent-models-cache";
import { ComposerControls } from "./composer-controls";
import { useAgentModels } from "./use-agent-models";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentModels: vi.fn(),
    listAgentProfileModels: vi.fn(),
    setAgentModel: vi.fn(),
  };
});

vi.mock("./use-composer-trigger-menu", () => ({
  useComposerTriggerMenu: () => ({
    menuProps: {
      open: false,
      kind: "skill",
      skills: [],
      commands: [],
      highlightedIndex: 0,
      onHighlightIndex: vi.fn(),
      onSelectSkill: vi.fn(),
      onSelectCommand: vi.fn(),
    },
    handleTextareaChange: vi.fn(),
    handleTextareaKeyDown: vi.fn(() => false),
    handleCompositionStart: vi.fn(),
    handleCompositionEnd: vi.fn(),
    syncCursorFromTextarea: vi.fn(),
    isImeEvent: vi.fn(() => false),
  }),
}));

const listAgentModelsMock = vi.mocked(listAgentModels);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const setAgentModelMock = vi.mocked(setAgentModel);

const BASE_CAPABILITIES: AgentUiCapabilities = {
  modelTypeLabel: "Antigravity",
  canShowModel: true,
  supportsModelSwitching: true,
  supportsReasoningEffort: true,
  supportsModes: true,
  supportsTuiResume: true,
};

const UNSUPPORTED_MODEL: AgentModel = {
  modelId: "gemini-pro-orchestrator-neon",
  displayName: "Orchestrator (Neon)",
  isDefault: true,
  supportedReasoningEfforts: [],
  supportsReasoningEffort: false,
};

const SUPPORTED_MODEL: AgentModel = {
  modelId: "gemini-4-neon",
  displayName: "Gemini 4 Neon",
  isDefault: false,
  defaultReasoningEffort: "high",
  supportedReasoningEfforts: ["low", "medium", "high"],
  supportsReasoningEffort: true,
};

const CODEX_LEGACY_MODEL: AgentModel = {
  modelId: "codex-legacy",
  displayName: "Codex Legacy",
  supportedReasoningEfforts: [],
};

const STORAGE_KEY = "redwhisk.agentProfileModelsCache.v1";

describe("单会话输入框无思考等级模型隐藏与刷新联动 (AC-15)", () => {
  beforeEach(() => {
    clearAgentModelsCacheForTest();
    clearAgentProfileModelsCache();
    listAgentModelsMock.mockReset();
    listAgentProfileModelsMock.mockReset();
    setAgentModelMock.mockReset();
  });

  afterEach(() => {
    clearAgentProfileModelsCache();
  });

  it("ComposerControls 在 model.supportsReasoningEffort=false 时隐藏思考下拉，undefined 空列表模型保留回退", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={BASE_CAPABILITIES}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={[UNSUPPORTED_MODEL, SUPPORTED_MODEL, CODEX_LEGACY_MODEL]}
          selectedModelId="gemini-pro-orchestrator-neon"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort="high"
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

    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();

    // 切到 Codex 空列表模型（supportsReasoningEffort === undefined）时保留回退选项
    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={BASE_CAPABILITIES}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={[UNSUPPORTED_MODEL, SUPPORTED_MODEL, CODEX_LEGACY_MODEL]}
          selectedModelId="codex-legacy"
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

    // 显式 effort="low" 优先于模型默认 defaultReasoningEffort="high"
    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={BASE_CAPABILITIES}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={[SUPPORTED_MODEL]}
          selectedModelId="gemini-4-neon"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort="low"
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
    ).toHaveTextContent("低");

    // isReadOnly=true 时即使模型与 provider 均支持思考等级也隐藏下拉
    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={BASE_CAPABILITIES}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={[SUPPORTED_MODEL]}
          selectedModelId="gemini-4-neon"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort="high"
          thinkOptions={["low", "medium", "high"]}
          onSelectEffort={vi.fn()}
          isSending={false}
          isSubmitting={false}
          isCancelling={false}
          canSend={true}
          isReadOnly={true}
          onAddAttachment={vi.fn()}
          onSubmit={vi.fn()}
          onCancel={vi.fn()}
          usage={null}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();

    // provider 不支持思考等级时同样隐藏下拉
    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={{
            ...BASE_CAPABILITIES,
            supportsReasoningEffort: false,
          }}
          pickerAgents={[
            {
              id: 12,
              name: "Antigravity",
              agentType: "antigravity",
              displayOrder: 0,
            },
          ]}
          currentAgentId={12}
          models={[SUPPORTED_MODEL]}
          selectedModelId="gemini-4-neon"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort="high"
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
    expect(screen.queryByRole("combobox", { name: "思考模式" })).toBeNull();
  });

  it("AgentComposer 在当前模型 supportsReasoningEffort=false 时隐藏下拉，切到支持模型后恢复", async () => {
    listAgentModelsMock.mockResolvedValue({
      models: [UNSUPPORTED_MODEL, SUPPORTED_MODEL],
      isReadOnly: false,
      capabilities: BASE_CAPABILITIES,
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={101}
          agentProfileId={12}
          turnStatus="idle"
          usage={null}
          currentModelId="gemini-pro-orchestrator-neon"
          currentEffort="high"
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

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={101}
          agentProfileId={12}
          turnStatus="idle"
          usage={null}
          currentModelId="gemini-4-neon"
          currentEffort={null}
        />
      </I18nProvider>,
    );

    const effortTrigger = await screen.findByRole("combobox", {
      name: "思考模式",
    });
    await waitFor(() => expect(effortTrigger).toHaveTextContent("高"));
  });

  it("useAgentModels.selectModel 成功后触发非阻塞 refreshModels，失败时不触发", async () => {
    let resolveRefresh!: (result: ListAgentModelsResult) => void;
    listAgentModelsMock.mockResolvedValue({
      models: [SUPPORTED_MODEL],
      isReadOnly: false,
      capabilities: BASE_CAPABILITIES,
    });
    listAgentProfileModelsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    setAgentModelMock.mockResolvedValueOnce(undefined);

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const { result } = renderHook(
      () =>
        useAgentModels({
          projectId: 1,
          sessionId: 202,
          agentProfileId: 12,
          currentModelId: "gemini-4-neon",
          enabled: true,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.models).toHaveLength(1));

    let selectResolved = false;
    await act(async () => {
      await result.current
        .selectModel("gemini-pro-orchestrator-neon")
        .then(() => {
          selectResolved = true;
        });
    });

    // refreshModels 尚未 resolve 时，selectModel 应已完成（非阻塞）
    expect(selectResolved).toBe(true);
    expect(setAgentModelMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 202,
      modelId: "gemini-pro-orchestrator-neon",
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);
    expect(listAgentProfileModelsMock).toHaveBeenCalledWith({
      projectId: 1,
      agentProfileId: 12,
      forceRefresh: true,
    });

    await act(async () => {
      resolveRefresh({
        models: [UNSUPPORTED_MODEL, SUPPORTED_MODEL],
        isReadOnly: false,
        capabilities: BASE_CAPABILITIES,
      });
    });

    await waitFor(() => expect(result.current.models).toHaveLength(2));

    // setAgentModel 失败时不触发 refreshModels
    setAgentModelMock.mockRejectedValueOnce(new Error("switch failed"));
    await act(async () => {
      await result.current.selectModel("bad-model");
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);
    expect(result.current.error).toContain("switch failed");
  });

  it("message-stream-event-batch 收到 effort_changed { effort: null } 时将 state.effort 置为 null", () => {
    const initial = {
      ...createInitialState(),
      effort: "high",
    };
    const next = messageStreamReducer(initial, {
      type: "EVENT",
      event: { type: "effort_changed", effort: null },
    });
    expect(next.effort).toBeNull();
  });

  it("agent-profile-models-cache-store 保留 supportsReasoningEffort 布尔值并忽略缺失或非布尔值", () => {
    writeCachedProfileModels(77, {
      models: [UNSUPPORTED_MODEL, SUPPORTED_MODEL, CODEX_LEGACY_MODEL],
      isReadOnly: false,
      capabilities: BASE_CAPABILITIES,
    });

    resetAgentProfileModelsMemoryCacheForTests();
    const hydrated = readCachedProfileModels(77);
    expect(hydrated?.models[0]?.supportsReasoningEffort).toBe(false);
    expect(hydrated?.models[1]?.supportsReasoningEffort).toBe(true);
    expect("supportsReasoningEffort" in hydrated!.models[2]!).toBe(false);

    // 注入非布尔 supportsReasoningEffort 时水合应丢弃该字段但保留模型本身
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        entries: {
          "78": {
            updatedAt: Date.now(),
            result: {
              models: [
                {
                  modelId: "non-bool-string",
                  supportedReasoningEfforts: [],
                  supportsReasoningEffort: "false",
                },
                {
                  modelId: "non-bool-null",
                  supportedReasoningEfforts: [],
                  supportsReasoningEffort: null,
                },
              ],
              capabilities: BASE_CAPABILITIES,
            },
          },
        },
      }),
    );
    resetAgentProfileModelsMemoryCacheForTests();
    const nonBoolHydrated = readCachedProfileModels(78);
    expect(nonBoolHydrated?.models).toHaveLength(2);
    expect("supportsReasoningEffort" in nonBoolHydrated!.models[0]!).toBe(
      false,
    );
    expect("supportsReasoningEffort" in nonBoolHydrated!.models[1]!).toBe(
      false,
    );
  });
});
