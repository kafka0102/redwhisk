import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LastUsedAgentLaunchPreference } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { useRunAgentModel } from "./use-run-agent-model";

const { listModelsMock } = vi.hoisted(() => ({
  listModelsMock: vi.fn(),
}));

vi.mock("../../agents/agent-session-commands", () => ({
  listAgentProfileModels: listModelsMock,
}));

function makeWrapper() {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
  };
}

function makeModelsResult(
  models: Array<{ modelId: string; isDefault?: boolean }>,
  options?: { isReadOnly?: boolean },
) {
  return {
    models: models.map((item) => ({
      modelId: item.modelId,
      isDefault: item.isDefault ?? false,
      supportedReasoningEfforts: [],
    })),
    isReadOnly: options?.isReadOnly ?? false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: true,
    },
  };
}

describe("useRunAgentModel", () => {
  beforeEach(() => {
    listModelsMock.mockReset();
    listModelsMock.mockImplementation(
      async ({ agentProfileId }: { agentProfileId: number }) => {
        if (agentProfileId === 102) {
          return makeModelsResult([
            { modelId: "opencode-default", isDefault: true },
            { modelId: "opencode-paid", isDefault: false },
          ]);
        }
        return makeModelsResult([
          { modelId: "codex-default", isDefault: true },
          { modelId: "codex-alt", isDefault: false },
        ]);
      },
    );
  });

  it("omitting optional rememberedLaunch preserves baseline default selection and sets shouldSubmitModel=false", async () => {
    const { result } = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.selectedModelId).toBe("opencode-default");
    });

    expect(result.current.isTouched).toBe(false);
    expect(result.current.shouldSubmitModel).toBe(false);

    act(() => {
      result.current.selectModel("opencode-paid");
    });

    expect(result.current.selectedModelId).toBe("opencode-paid");
    expect(result.current.isTouched).toBe(true);
    expect(result.current.shouldSubmitModel).toBe(true);
  });

  it("selects remembered model and marks shouldSubmitModel=true when rememberedLaunch matches", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "opencode-paid",
    };

    const { result } = renderHook(
      () =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.models).toHaveLength(2);
    });

    expect(result.current.selectedModelId).toBe("opencode-paid");
    expect(result.current.isTouched).toBe(false);
    expect(result.current.shouldSubmitModel).toBe(true);
  });

  it("silently falls back to default model with shouldSubmitModel=false when remembered model is missing", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "deleted-model",
    };

    const { result } = renderHook(
      () =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.models).toHaveLength(2);
    });

    expect(result.current.selectedModelId).toBe("opencode-default");
    expect(result.current.error).toBeNull();
    expect(result.current.shouldSubmitModel).toBe(false);
  });

  it("clears shouldSubmitModel and selects new agent default model when switching to another agent", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "opencode-paid",
    };

    const { result, rerender } = renderHook(
      ({ agentProfileId }: { agentProfileId: number | null }) =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId,
          rememberedLaunch,
        }),
      {
        initialProps: { agentProfileId: 102 },
        wrapper: makeWrapper(),
      },
    );

    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("opencode-paid");
      expect(result.current.shouldSubmitModel).toBe(true);
    });

    rerender({ agentProfileId: 101 });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.selectedModelId).toBe("codex-default");
    });

    expect(result.current.shouldSubmitModel).toBe(false);

    act(() => {
      result.current.selectModel("codex-alt");
    });

    expect(result.current.selectedModelId).toBe("codex-alt");
    expect(result.current.shouldSubmitModel).toBe(true);
  });

  it("keeps remembered model when still present on refresh, and resets shouldSubmitModel when removed on refresh", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "opencode-paid",
    };

    const { result } = renderHook(
      () =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("opencode-paid");
      expect(result.current.shouldSubmitModel).toBe(true);
    });

    listModelsMock.mockResolvedValueOnce(
      makeModelsResult([
        { modelId: "opencode-default", isDefault: true },
        { modelId: "opencode-paid", isDefault: false },
      ]),
    );
    act(() => {
      result.current.refreshModels();
    });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.selectedModelId).toBe("opencode-paid");
    expect(result.current.shouldSubmitModel).toBe(true);

    listModelsMock.mockResolvedValueOnce(
      makeModelsResult([{ modelId: "opencode-default", isDefault: true }]),
    );
    act(() => {
      result.current.refreshModels();
    });
    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("opencode-default");
    });
    expect(result.current.shouldSubmitModel).toBe(false);
  });

  it("handles null agentProfileId and model load errors without throwing", async () => {
    const { result, rerender } = renderHook(
      ({ agentProfileId }: { agentProfileId: number | null }) =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId,
          rememberedLaunch: { agentProfileId: 102, modelId: "opencode-paid" },
        }),
      {
        initialProps: { agentProfileId: null as number | null },
        wrapper: makeWrapper(),
      },
    );

    expect(result.current.isLoading).toBe(false);
    expect(result.current.selectedModelId).toBeNull();
    expect(result.current.shouldSubmitModel).toBe(false);
    expect(listModelsMock).not.toHaveBeenCalled();

    listModelsMock.mockRejectedValueOnce(new Error("catalog failed"));
    rerender({ agentProfileId: 102 });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.error).toContain("catalog failed");
    });
    expect(result.current.shouldSubmitModel).toBe(false);
  });
});
