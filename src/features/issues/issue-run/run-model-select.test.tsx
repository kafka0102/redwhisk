import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentModel } from "../../../shared/commands/standalone-agent-session-commands";
import { RunModelSelect } from "./run-model-select";

const TWO_MODELS: AgentModel[] = [
  {
    modelId: "model-a",
    displayName: "Model A",
    isDefault: true,
    supportedReasoningEfforts: [],
  },
  {
    modelId: "model-b",
    displayName: "Model B",
    isDefault: false,
    supportedReasoningEfforts: [],
  },
];

function renderSelect(
  props: Partial<Parameters<typeof RunModelSelect>[0]> = {},
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <RunModelSelect
        models={TWO_MODELS}
        isReadOnly={false}
        selectedModelId="model-a"
        isLoading={false}
        error={null}
        disabled={false}
        onSelectModel={vi.fn()}
        onRefresh={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );
}

describe("RunModelSelect", () => {
  it("renders disabled loading Select placeholder only when loading with empty models", () => {
    renderSelect({ models: [], isLoading: true, selectedModelId: null });

    const trigger = screen.getByRole("combobox", { name: "选择模型" });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveTextContent("加载中...");
  });

  it("keeps AgentModelCombobox rendered during manual refresh when models already exist", () => {
    renderSelect({ isLoading: true });

    const trigger = screen.getByRole("combobox", { name: "选择模型" });
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveTextContent("Model A");
    expect(trigger).not.toHaveTextContent("加载中...");
  });

  it("keeps AgentModelCombobox visible and shows error message below it when manual refresh fails", () => {
    renderSelect({ error: "network timeout" });

    const trigger = screen.getByRole("combobox", { name: "选择模型" });
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveTextContent("Model A");
    expect(screen.getByRole("status")).toHaveTextContent("network timeout");
  });

  it("returns null when fewer than 2 models, readOnly, or empty with error", () => {
    const single = renderSelect({ models: [TWO_MODELS[0]] });
    expect(single.container).toBeEmptyDOMElement();
    single.unmount();

    const readOnly = renderSelect({ isReadOnly: true });
    expect(readOnly.container).toBeEmptyDOMElement();
    readOnly.unmount();

    const emptyError = renderSelect({
      models: [],
      error: "boom",
      selectedModelId: null,
    });
    expect(emptyError.container).toBeEmptyDOMElement();
  });
});
