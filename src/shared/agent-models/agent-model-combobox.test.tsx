import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  AgentModelCombobox,
  type AgentModelOption,
} from "./agent-model-combobox";

const SAMPLE_MODELS: AgentModelOption[] = [
  {
    modelId: "gpt-4.1",
    displayName: "GPT-4.1",
    isDefault: true,
    costTier: "free",
  },
  {
    modelId: "claude-sonnet-4",
    wireModel: "anthropic/claude-sonnet-4",
    displayName: "Claude Sonnet 4",
    isDefault: false,
    costTier: "paid",
  },
  {
    modelId: "o3-mini",
    displayName: "o3 mini",
    isDefault: false,
    costTier: "free",
  },
];

function renderCombobox(
  props: Partial<React.ComponentProps<typeof AgentModelCombobox>> = {},
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <AgentModelCombobox
        models={SAMPLE_MODELS}
        value="gpt-4.1"
        onChange={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );
}

describe("AgentModelCombobox", () => {
  it("renders selected model and filters options by search keyword", () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });

    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveTextContent("GPT-4.1");
    expect(trigger).toHaveAttribute("title", "gpt-4.1");

    fireEvent.click(trigger);

    const searchInput = screen.getByRole("searchbox");
    fireEvent.change(searchInput, { target: { value: "anthropic" } });

    const claudeOption = screen.getByRole("option", {
      name: /Claude Sonnet 4/i,
    });
    expect(claudeOption).toBeInTheDocument();
    expect(claudeOption).toHaveAttribute("title", "claude-sonnet-4");
    expect(
      screen.queryByRole("option", { name: /o3 mini/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(claudeOption);
    expect(onChange).toHaveBeenCalledWith("claude-sonnet-4");
  });

  it("D4: 按 displayName -> wireModel -> modelId 展示并仅在展示名不同时附 title", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <AgentModelCombobox
          models={[
            {
              modelId: "alias-1",
              wireModel: "wire-1",
              displayName: "Display One",
            },
            {
              modelId: "alias-2",
              wireModel: "wire-2",
            },
            {
              modelId: "raw-same",
              displayName: "raw-same",
            },
          ]}
          value="raw-same"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveTextContent("raw-same");
    expect(trigger).not.toHaveAttribute("title");

    fireEvent.click(trigger);
    const displayOption = screen.getByRole("option", { name: "Display One" });
    expect(displayOption).toHaveAttribute("title", "alias-1");
    const wireOption = screen.getByRole("option", { name: "wire-2" });
    expect(wireOption).toHaveAttribute("title", "alias-2");
    const sameOption = screen.getByRole("option", { name: "raw-same" });
    expect(sameOption).not.toHaveAttribute("title");
  });

  it("shows cost tier filter pills only when any model has costTier and filters options", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentModelCombobox
          models={[
            { modelId: "gpt-5.5", isDefault: true },
            { modelId: "gpt-5.2", isDefault: false },
          ]}
          value="gpt-5.5"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("combobox"));
    expect(
      screen.queryByRole("button", { name: "仅免费" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentModelCombobox
          models={SAMPLE_MODELS}
          value="gpt-4.1"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "仅免费" }));
    expect(
      screen.getByRole("option", { name: /GPT-4\.1/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /o3 mini/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /Claude Sonnet 4/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "收费" }));
    expect(
      screen.getByRole("option", { name: /Claude Sonnet 4/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /GPT-4\.1/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(
      screen.getByRole("option", { name: /GPT-4\.1/i }),
    ).toBeInTheDocument();
  });

  it("supports custom model ID input via Enter and button even when loading or failed", () => {
    const onChange = vi.fn();
    const onRefresh = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentModelCombobox
          models={[]}
          value=""
          onChange={onChange}
          onRefresh={onRefresh}
          loading
          allowCustomInput
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole("combobox");
    expect(trigger).toBeEnabled();
    fireEvent.click(trigger);

    expect(screen.getByText("正在加载模型...")).toBeInTheDocument();

    const customInput = screen.getByLabelText("手动输入模型 ID");
    fireEvent.change(customInput, { target: { value: "  custom/my-model  " } });
    fireEvent.keyDown(customInput, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("custom/my-model");

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentModelCombobox
          models={[]}
          value="custom/my-model"
          onChange={onChange}
          onRefresh={onRefresh}
          error="load failed"
          allowCustomInput
        />
      </I18nProvider>,
    );

    expect(screen.getByText(/load failed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: "刷新模型" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const nextInput = screen.getByLabelText("手动输入模型 ID");
    fireEvent.change(nextInput, { target: { value: "grok-4" } });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(onChange).toHaveBeenCalledWith("grok-4");
  });

  it("shows empty placeholder and hides custom input when read-only", () => {
    renderCombobox({
      models: [],
      value: null,
      isReadOnly: true,
      allowCustomInput: true,
    });

    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveTextContent("默认（随智能体配置）");
    fireEvent.click(trigger);

    expect(screen.getByText("暂无可选模型")).toBeInTheDocument();
    expect(screen.queryByLabelText("手动输入模型 ID")).not.toBeInTheDocument();
  });
});
