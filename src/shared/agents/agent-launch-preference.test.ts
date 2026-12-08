import { describe, expect, it } from "vitest";

import {
  deriveDefaultModelId,
  resolveAgentModelCatalogSelection,
  resolveInitialAgentModelSelection,
  resolveRefreshedAgentModelSelection,
  resolveRememberedInitialProfileId,
} from "./agent-launch-preference";

describe("deriveDefaultModelId", () => {
  it("prefers the model marked isDefault", () => {
    expect(
      deriveDefaultModelId([
        { modelId: "model-a", isDefault: false },
        { modelId: "model-b", isDefault: true },
      ]),
    ).toBe("model-b");
  });

  it("falls back to the first model when none is marked default", () => {
    expect(
      deriveDefaultModelId([
        { modelId: "model-a", isDefault: false },
        { modelId: "model-b" },
      ]),
    ).toBe("model-a");
  });

  it("returns null when model list is empty", () => {
    expect(deriveDefaultModelId([])).toBeNull();
  });
});

describe("resolveRememberedInitialProfileId", () => {
  const profiles = [{ id: 101 }, { id: 102 }, { id: 103 }];

  it("prefers rememberedProfileId when present in profiles over fallbackProfileId", () => {
    expect(resolveRememberedInitialProfileId(profiles, 102, 103)).toBe(102);
  });

  it("falls back to fallbackProfileId when rememberedProfileId is null or unavailable", () => {
    expect(resolveRememberedInitialProfileId(profiles, null, 103)).toBe(103);
    expect(resolveRememberedInitialProfileId(profiles, 999, 103)).toBe(103);
  });

  it("falls back to the first profile when neither remembered nor fallback exists", () => {
    expect(resolveRememberedInitialProfileId(profiles, 999, 888)).toBe(101);
    expect(resolveRememberedInitialProfileId(profiles, null, null)).toBe(101);
  });

  it("returns null when profiles is empty", () => {
    expect(resolveRememberedInitialProfileId([], 102, 103)).toBeNull();
  });
});

describe("resolveInitialAgentModelSelection", () => {
  const models = [
    { modelId: "model-default", isDefault: true },
    { modelId: "model-alt", isDefault: false },
  ];

  it("hits remembered model when agentProfileId matches and trimmed modelId exists", () => {
    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: 102,
        models,
        remembered: { agentProfileId: 102, modelId: "  model-alt  " },
      }),
    ).toEqual({
      selectedModelId: "model-alt",
      isRememberedHit: true,
    });
  });

  it("silently falls back to default model when agentProfileId does not match", () => {
    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: 101,
        models,
        remembered: { agentProfileId: 102, modelId: "model-alt" },
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });
  });

  it("silently falls back to default model when remembered model is missing from catalog or blank", () => {
    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: 102,
        models,
        remembered: { agentProfileId: 102, modelId: "deleted-model" },
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });

    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: 102,
        models,
        remembered: { agentProfileId: 102, modelId: "   " },
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });
  });

  it("returns null selectedModelId and isRememberedHit=false when agentProfileId is null or remembered is absent", () => {
    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: null,
        models,
        remembered: { agentProfileId: 102, modelId: "model-alt" },
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });

    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: null,
        models,
        remembered: { agentProfileId: null, modelId: "model-alt" },
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });

    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: 102,
        models,
        remembered: { agentProfileId: 102, modelId: null },
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });

    expect(
      resolveInitialAgentModelSelection({
        agentProfileId: 102,
        models,
        remembered: null,
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });
  });
});

describe("resolveRefreshedAgentModelSelection", () => {
  const models = [
    { modelId: "model-default", isDefault: true },
    { modelId: "model-alt", isDefault: false },
  ];

  it("preserves current remembered model and hit flag when still present after refresh", () => {
    expect(
      resolveRefreshedAgentModelSelection({
        models,
        currentModelId: "  model-alt  ",
        isRememberedHit: true,
      }),
    ).toEqual({
      selectedModelId: "model-alt",
      isRememberedHit: true,
    });
  });

  it("silently falls back to default model and clears hit flag when remembered model is removed", () => {
    expect(
      resolveRefreshedAgentModelSelection({
        models: [{ modelId: "model-default", isDefault: true }],
        currentModelId: "model-alt",
        isRememberedHit: true,
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });
  });

  it("resolves latest default model when isRememberedHit is false even if currentModelId still exists", () => {
    expect(
      resolveRefreshedAgentModelSelection({
        models: [
          { modelId: "model-old-default", isDefault: false },
          { modelId: "model-new-default", isDefault: true },
        ],
        currentModelId: "model-old-default",
        isRememberedHit: false,
      }),
    ).toEqual({
      selectedModelId: "model-new-default",
      isRememberedHit: false,
    });
  });

  it("falls back to default model when currentModelId is null or blank, or null on empty catalog", () => {
    expect(
      resolveRefreshedAgentModelSelection({
        models,
        currentModelId: null,
        isRememberedHit: true,
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });

    expect(
      resolveRefreshedAgentModelSelection({
        models,
        currentModelId: "   ",
        isRememberedHit: true,
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });

    expect(
      resolveRefreshedAgentModelSelection({
        models: [],
        currentModelId: "model-alt",
        isRememberedHit: true,
      }),
    ).toEqual({
      selectedModelId: null,
      isRememberedHit: false,
    });
  });
});

describe("resolveAgentModelCatalogSelection", () => {
  const models = [
    { modelId: "model-default", isDefault: true },
    { modelId: "model-alt", isDefault: false },
  ];

  it("delegates initial load to resolveInitialAgentModelSelection when forceRefresh is false", () => {
    expect(
      resolveAgentModelCatalogSelection({
        agentProfileId: 102,
        models,
        forceRefresh: false,
        currentModelId: null,
        isRememberedHit: false,
        remembered: { agentProfileId: 102, modelId: "model-alt" },
      }),
    ).toEqual({
      selectedModelId: "model-alt",
      isRememberedHit: true,
    });
  });

  it("delegates refresh load to resolveRefreshedAgentModelSelection when forceRefresh is true", () => {
    expect(
      resolveAgentModelCatalogSelection({
        agentProfileId: 102,
        models: [{ modelId: "model-default", isDefault: true }],
        forceRefresh: true,
        currentModelId: "model-alt",
        isRememberedHit: true,
        remembered: null,
      }),
    ).toEqual({
      selectedModelId: "model-default",
      isRememberedHit: false,
    });
  });
});
