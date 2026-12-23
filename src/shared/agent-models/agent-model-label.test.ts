import { describe, expect, it } from "vitest";

import {
  findAgentModelByIdOrAlias,
  formatSessionStartupModel,
  getAgentModelDisplayLabel,
  getAgentModelIdTooltip,
  getSessionStartupModelTooltip,
} from "./agent-model-label";

describe("agent-model-label", () => {
  it("D1: 按 displayName -> wireModel -> modelId -> fallbackId 顺序返回裁剪后的展示名", () => {
    expect(
      getAgentModelDisplayLabel({
        modelId: " m1 ",
        wireModel: " w1 ",
        displayName: " D1 ",
      }),
    ).toBe("D1");
    expect(
      getAgentModelDisplayLabel({
        modelId: " m1 ",
        wireModel: " w1 ",
        displayName: "   ",
      }),
    ).toBe("w1");
    expect(
      getAgentModelDisplayLabel({
        modelId: " m1 ",
        wireModel: "  ",
        displayName: null,
      }),
    ).toBe("m1");
    expect(
      getAgentModelDisplayLabel(
        { modelId: "  ", wireModel: "", displayName: "" },
        " fallback-id ",
      ),
    ).toBe("fallback-id");
    expect(getAgentModelDisplayLabel(null, " fb ")).toBe("fb");
    expect(getAgentModelDisplayLabel(undefined, "   ")).toBe("");
    expect(getAgentModelDisplayLabel(null)).toBe("");
  });

  it("D2: 仅当实际 ID 非空且与展示名不同时返回实际 ID 作为 tooltip", () => {
    expect(
      getAgentModelIdTooltip({
        modelId: " gemini-pro-orchestrator-neon ",
        displayName: "Orchestrator (Neon)",
      }),
    ).toBe("gemini-pro-orchestrator-neon");
    expect(
      getAgentModelIdTooltip({
        modelId: "alias-grok",
        wireModel: "grok-4.7",
      }),
    ).toBe("alias-grok");
    expect(
      getAgentModelIdTooltip(
        { modelId: "", displayName: "Custom Display" },
        " custom-id ",
      ),
    ).toBe("custom-id");
    expect(
      getAgentModelIdTooltip({
        modelId: "gpt-5",
        displayName: "gpt-5",
      }),
    ).toBeUndefined();
    expect(getAgentModelIdTooltip(null, "raw-only")).toBeUndefined();
    expect(getAgentModelIdTooltip(null, "   ")).toBeUndefined();
    expect(getAgentModelIdTooltip(undefined)).toBeUndefined();
  });

  it("D3: 会话运行参数模型优先 startupModelDisplayName，回退 startupModel 与 fallback", () => {
    expect(
      formatSessionStartupModel(
        {
          startupModel: "gemini-pro-orchestrator-neon",
          startupModelDisplayName: " Orchestrator (Neon) ",
        },
        "-",
      ),
    ).toBe("Orchestrator (Neon)");
    expect(
      formatSessionStartupModel(
        {
          startupModel: " gpt-5.5 ",
          startupModelDisplayName: "   ",
        },
        "-",
      ),
    ).toBe("gpt-5.5");
    expect(
      formatSessionStartupModel(
        { startupModel: null, startupModelDisplayName: null },
        "-",
      ),
    ).toBe("-");
    expect(formatSessionStartupModel(null, "暂无")).toBe("暂无");
  });

  it("D3: 仅当 startupModelDisplayName 与 startupModel 均非空且不同时返回 tooltip", () => {
    expect(
      getSessionStartupModelTooltip({
        startupModel: " gemini-pro-orchestrator-neon ",
        startupModelDisplayName: " Orchestrator (Neon) ",
      }),
    ).toBe("gemini-pro-orchestrator-neon");
    expect(
      getSessionStartupModelTooltip({
        startupModel: "gpt-5.5",
        startupModelDisplayName: "gpt-5.5",
      }),
    ).toBeUndefined();
    expect(
      getSessionStartupModelTooltip({
        startupModel: "gpt-5.5",
        startupModelDisplayName: "  ",
      }),
    ).toBeUndefined();
    expect(
      getSessionStartupModelTooltip({
        startupModel: "  ",
        startupModelDisplayName: "GPT-5.5",
      }),
    ).toBeUndefined();
    expect(getSessionStartupModelTooltip(null)).toBeUndefined();
  });

  it("D4: findAgentModelByIdOrAlias 按精确 modelId -> 忽略大小写 modelId -> displayName/剥离强度后缀 -> wireModel 匹配", () => {
    const models = [
      {
        modelId: "gemini-4-neon",
        displayName: "Gemini 4 Neon",
      },
      {
        modelId: "gemini-pro-orchestrator-neon",
        displayName: "Orchestrator (Neon)",
      },
      {
        modelId: "alias-grok",
        wireModel: "grok-4.7",
        displayName: "Grok Alias",
      },
    ];

    expect(findAgentModelByIdOrAlias(models, "gemini-4-neon")?.modelId).toBe(
      "gemini-4-neon",
    );
    expect(findAgentModelByIdOrAlias(models, "GEMINI-4-NEON")?.modelId).toBe(
      "gemini-4-neon",
    );
    expect(
      findAgentModelByIdOrAlias(models, " Orchestrator (Neon) ")?.modelId,
    ).toBe("gemini-pro-orchestrator-neon");
    expect(
      findAgentModelByIdOrAlias(models, "Gemini 4 Neon (High)")?.modelId,
    ).toBe("gemini-4-neon");
    expect(
      findAgentModelByIdOrAlias(models, "Gemini 4 Neon (Beta)"),
    ).toBeUndefined();
    expect(findAgentModelByIdOrAlias(models, "GROK-4.7")?.modelId).toBe(
      "alias-grok",
    );
    expect(findAgentModelByIdOrAlias(models, "   ")).toBeUndefined();
    expect(findAgentModelByIdOrAlias(models, null)).toBeUndefined();
    expect(findAgentModelByIdOrAlias(models, undefined)).toBeUndefined();
    expect(
      findAgentModelByIdOrAlias(
        [{ modelId: "  ", displayName: "  ", wireModel: "  " }],
        "unknown",
      ),
    ).toBeUndefined();
  });
});
