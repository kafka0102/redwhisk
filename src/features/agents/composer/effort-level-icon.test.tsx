// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentModel, AgentUiCapabilities } from "../agent-stream-types";
import type { AgentModelPickerAgentOption } from "./agent-model-picker-types";
import { ComposerControls } from "./composer-controls";
import { EffortSignalIcon } from "./effort-level-icon";
import {
  getEffortLevelMeta,
  resolveDefaultReasoningEffort,
} from "./effort-level-meta";

const BASE_CAPABILITIES: AgentUiCapabilities = {
  modelTypeLabel: "Codex",
  canShowModel: true,
  supportsModelSwitching: true,
  supportsReasoningEffort: true,
  supportsModes: false,
  supportsTuiResume: false,
};

const BASE_MODELS: AgentModel[] = [
  {
    modelId: "gpt-5",
    displayName: "GPT-5",
    isDefault: true,
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
];

const BASE_AGENTS: AgentModelPickerAgentOption[] = [
  {
    id: 1,
    name: "Codex",
    agentType: "codex",
    displayOrder: 0,
  },
];

function renderControls(
  overrides: Partial<Parameters<typeof ComposerControls>[0]> = {},
  locale: "zh" | "en" = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <ComposerControls
        capabilities={BASE_CAPABILITIES}
        pickerAgents={BASE_AGENTS}
        currentAgentId={1}
        models={BASE_MODELS}
        selectedModelId="gpt-5"
        isLoadingModels={false}
        modelsError={null}
        isModelReadOnly={false}
        onSelectModel={vi.fn()}
        effort="xhigh"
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
        usage={{
          contextWindowUsedTokens: 40_000,
          contextWindowMaxTokens: 200_000,
        }}
        {...overrides}
      />
    </I18nProvider>,
  );
}

describe("EffortSignalIcon", () => {
  it.each([
    { level: "low", activeBars: 1, modifier: "effort-ico--low" },
    { level: "medium", activeBars: 2, modifier: "effort-ico--medium" },
    { level: "high", activeBars: 3, modifier: "effort-ico--high" },
    { level: "xhigh", activeBars: 4, modifier: "effort-ico--xhigh" },
    { level: "max", activeBars: 4, modifier: "effort-ico--xhigh" },
    { level: "ultra", activeBars: 4, modifier: "effort-ico--xhigh" },
    { level: "unknown", activeBars: 3, modifier: "effort-ico--high" },
    { level: "", activeBars: 3, modifier: "effort-ico--high" },
    { level: undefined, activeBars: 3, modifier: "effort-ico--high" },
  ])(
    "renders $activeBars active signal bars for level $level",
    ({ level, activeBars, modifier }) => {
      const { container } = render(<EffortSignalIcon level={level} />);
      const root = container.querySelector(".effort-ico");
      expect(root).not.toBeNull();
      expect(root?.classList.contains(modifier)).toBe(true);

      const bars = Array.from(container.querySelectorAll(".effort-ico__bar"));
      expect(bars).toHaveLength(4);
      const activeCount = bars.filter((bar) =>
        bar.classList.contains("is-active"),
      ).length;
      expect(activeCount).toBe(activeBars);
    },
  );

  it("merges custom className onto .effort-ico root", () => {
    const { container } = render(
      <EffortSignalIcon level="high" className="custom-signal" />,
    );
    const root = container.querySelector(".effort-ico");
    expect(root).toHaveClass("effort-ico--high", "custom-signal");
  });
});

describe("getEffortLevelMeta", () => {
  it("returns distinct description keys for supported effort levels and falls back for unknown values", () => {
    expect(getEffortLevelMeta("low").descriptionKey).toBe("effortLowDesc");
    expect(getEffortLevelMeta("medium").descriptionKey).toBe(
      "effortMediumDesc",
    );
    expect(getEffortLevelMeta("high").descriptionKey).toBe("effortHighDesc");
    expect(getEffortLevelMeta("xhigh").descriptionKey).toBe("effortXhighDesc");
    expect(getEffortLevelMeta("max").descriptionKey).toBe("effortXhighDesc");
    expect(getEffortLevelMeta("ultra").descriptionKey).toBe("effortXhighDesc");
    expect(getEffortLevelMeta("custom").descriptionKey).toBe("effortHighDesc");
    expect(getEffortLevelMeta(undefined).descriptionKey).toBe("effortHighDesc");
  });
});

describe("resolveDefaultReasoningEffort", () => {
  it("优先保留显式 defaultReasoningEffort（含 low 与未知值），缺失时按 medium -> high -> 首项 -> null 回退", () => {
    expect(
      resolveDefaultReasoningEffort("low", ["low", "medium", "high"]),
    ).toBe("low");
    expect(
      resolveDefaultReasoningEffort(" turbo ", ["low", "medium", "high"]),
    ).toBe("turbo");
    expect(
      resolveDefaultReasoningEffort(null, ["low", "medium", "high", "xhigh"]),
    ).toBe("medium");
    expect(resolveDefaultReasoningEffort("   ", ["low", "high", "max"])).toBe(
      "high",
    );
    expect(resolveDefaultReasoningEffort(undefined, ["low", "xhigh"])).toBe(
      "low",
    );
    expect(resolveDefaultReasoningEffort(null, [])).toBeNull();
  });
});

describe("ComposerControls", () => {
  it("renders Plus icon (never Paperclip) on attachment button and preserves click + disabled contract", async () => {
    const user = userEvent.setup();
    const onAddAttachment = vi.fn();
    const { rerender } = renderControls({ onAddAttachment, isReadOnly: false });

    const attachBtn = screen.getByRole("button", { name: "添加附件" });
    expect(attachBtn.querySelector(".lucide-plus")).not.toBeNull();
    expect(attachBtn.querySelector(".lucide-paperclip")).toBeNull();
    expect(attachBtn).toBeEnabled();

    await user.click(attachBtn);
    expect(onAddAttachment).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={BASE_CAPABILITIES}
          pickerAgents={BASE_AGENTS}
          currentAgentId={1}
          models={BASE_MODELS}
          selectedModelId="gpt-5"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort="high"
          thinkOptions={["low", "medium", "high", "xhigh"]}
          onSelectEffort={vi.fn()}
          isSending={false}
          isSubmitting={false}
          isCancelling={false}
          canSend={true}
          isReadOnly={true}
          onAddAttachment={onAddAttachment}
          onSubmit={vi.fn()}
          onCancel={vi.fn()}
          usage={null}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();
  });

  it("renders EffortSignalIcon in SelectTrigger and SelectItems with Chinese xhigh label 极高 and short descriptions", async () => {
    const user = userEvent.setup();
    renderControls({ effort: "xhigh" }, "zh");

    const trigger = screen.getByRole("combobox", { name: "思考模式" });
    expect(trigger.querySelector(".effort-ico--xhigh")).not.toBeNull();
    expect(trigger).toHaveTextContent("极高");
    expect(trigger).not.toHaveTextContent("超高");

    await user.click(trigger);

    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(4);
    expect(options[0].querySelector(".effort-ico--low")).not.toBeNull();
    expect(options[0]).toHaveTextContent("快速响应");
    expect(options[1].querySelector(".effort-ico--medium")).not.toBeNull();
    expect(options[1]).toHaveTextContent("均衡推理");
    expect(options[2].querySelector(".effort-ico--high")).not.toBeNull();
    expect(options[2]).toHaveTextContent("深度分析");
    expect(options[3].querySelector(".effort-ico--xhigh")).not.toBeNull();
    expect(options[3]).toHaveTextContent("极高");
    expect(options[3]).toHaveTextContent("最大推理");
  });

  it("renders AgentModelPicker in editable mode and falls back to read-only model label when model switching is unavailable", () => {
    const { rerender } = renderControls({
      isModelReadOnly: false,
      selectedModelId: "gpt-5",
    });
    expect(document.getElementById("agent-composer-model")).not.toBeNull();
    expect(document.querySelector(".agents-composer__model-label")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={{
            ...BASE_CAPABILITIES,
            supportsModelSwitching: false,
          }}
          pickerAgents={BASE_AGENTS}
          currentAgentId={1}
          models={BASE_MODELS}
          selectedModelId="gpt-5"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={true}
          onSelectModel={vi.fn()}
          effort="high"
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
          usage={{
            contextWindowUsedTokens: 40_000,
            contextWindowMaxTokens: 200_000,
          }}
        />
      </I18nProvider>,
    );

    expect(document.getElementById("agent-composer-model")).toBeNull();
    const readOnlyLabel = document.querySelector(
      ".agents-composer__model-label",
    );
    expect(readOnlyLabel).toHaveTextContent("GPT-5");
    expect(readOnlyLabel).toHaveAttribute("title", "gpt-5");
    expect(document.querySelector(".agents-composer__meter")).not.toBeNull();
  });

  it("falls back to capabilities.modelTypeLabel in read-only mode when selectedModelId is null and models is empty", () => {
    renderControls({
      capabilities: {
        ...BASE_CAPABILITIES,
        modelTypeLabel: "Codex Fallback",
        supportsModelSwitching: false,
      },
      models: [],
      selectedModelId: null,
      isModelReadOnly: true,
    });

    const readOnlyLabel = document.querySelector(
      ".agents-composer__model-label",
    );
    expect(readOnlyLabel).toHaveTextContent("Codex Fallback");
    expect(readOnlyLabel).not.toHaveAttribute("title");
  });

  it("renders cancel button with disabled isCancelling spinner and triggers onCancel / onSubmit", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onSubmit = vi.fn();
    const { rerender } = renderControls({
      isSending: true,
      isCancelling: false,
      canSend: true,
      onCancel,
      onSubmit,
    });

    const cancelBtn = screen.getByRole("button", { name: "终止当前任务" });
    expect(cancelBtn).toBeEnabled();
    await user.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);

    const sendBtn = screen.getByRole("button", { name: "发送消息" });
    await user.click(sendBtn);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <ComposerControls
          capabilities={BASE_CAPABILITIES}
          pickerAgents={BASE_AGENTS}
          currentAgentId={1}
          models={BASE_MODELS}
          selectedModelId="gpt-5"
          isLoadingModels={false}
          modelsError={null}
          isModelReadOnly={false}
          onSelectModel={vi.fn()}
          effort="high"
          thinkOptions={["low", "medium", "high", "xhigh"]}
          onSelectEffort={vi.fn()}
          isSending={true}
          isSubmitting={false}
          isCancelling={true}
          canSend={false}
          isReadOnly={false}
          onAddAttachment={vi.fn()}
          onSubmit={onSubmit}
          onCancel={onCancel}
          usage={null}
        />
      </I18nProvider>,
    );

    const cancellingBtn = screen.getByRole("button", { name: "终止当前任务" });
    expect(cancellingBtn).toBeDisabled();
    expect(
      cancellingBtn.querySelector(".agents-message__spinner"),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "发送消息" }),
    ).not.toBeInTheDocument();
  });
});
