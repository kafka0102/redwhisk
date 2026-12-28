import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentUiCapabilities,
  ListAgentModelsResult,
} from "../commands/standalone-agent-session-commands";
import {
  clearAgentProfileModelsCache,
  readCachedProfileModels,
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "./agent-profile-models-cache-store";

const STORAGE_KEY = "redwhisk.agentProfileModelsCache.v1";

const DEFAULT_CAPABILITIES: AgentUiCapabilities = {
  modelTypeLabel: "Model",
  canShowModel: true,
  supportsModelSwitching: true,
  supportsReasoningEffort: true,
  supportsModes: false,
  supportsTuiResume: true,
};

function makeResult(
  modelId: string,
  overrides: Partial<ListAgentModelsResult> = {},
): ListAgentModelsResult {
  return {
    models: [
      {
        modelId,
        wireModel: `${modelId}-wire`,
        displayName: `Display ${modelId}`,
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"],
        costTier: "paid",
      },
    ],
    isReadOnly: false,
    capabilities: DEFAULT_CAPABILITIES,
    ...overrides,
  };
}

describe("agent-profile-models-cache-store", () => {
  beforeEach(() => {
    clearAgentProfileModelsCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearAgentProfileModelsCache();
  });

  it("写入非回退结果并剥离 isFallback，模拟重启后可完整水合读回", () => {
    expect(readCachedProfileModels(10)).toBeNull();

    const input: ListAgentModelsResult = {
      ...makeResult("gemini-2.5-pro"),
      isReadOnly: true,
      isFallback: false,
    };
    const outcome = writeCachedProfileModels(10, input);

    expect(outcome.didPersist).toBe(true);
    expect("isFallback" in outcome.effectiveResult).toBe(false);
    expect(outcome.effectiveResult.isReadOnly).toBe(true);
    expect(outcome.effectiveResult.capabilities).toEqual(DEFAULT_CAPABILITIES);
    expect(outcome.effectiveResult.models[0]).toEqual({
      modelId: "gemini-2.5-pro",
      wireModel: "gemini-2.5-pro-wire",
      displayName: "Display gemini-2.5-pro",
      isDefault: true,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["low", "medium", "high"],
      costTier: "paid",
    });

    const raw = window.localStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as {
      version: number;
      entries: Record<
        string,
        { result: ListAgentModelsResult; updatedAt: number }
      >;
    };
    expect(parsed.version).toBe(1);
    expect("isFallback" in parsed.entries["10"]!.result).toBe(false);
    expect(typeof parsed.entries["10"]!.updatedAt).toBe("number");

    resetAgentProfileModelsMemoryCacheForTests();
    const hydrated = readCachedProfileModels(10);
    expect(hydrated).toEqual(outcome.effectiveResult);
  });

  it("支持 costTier=free 以及仅含必填字段的精简模型", () => {
    const minimal: ListAgentModelsResult = {
      models: [
        {
          modelId: "mini-free",
          supportedReasoningEfforts: [],
          costTier: "free",
        },
      ],
      capabilities: DEFAULT_CAPABILITIES,
    };

    const outcome = writeCachedProfileModels(20, minimal);
    expect(outcome.didPersist).toBe(true);

    resetAgentProfileModelsMemoryCacheForTests();
    const hydrated = readCachedProfileModels(20);
    expect(hydrated).toEqual(minimal);
    expect(hydrated?.isReadOnly).toBeUndefined();
  });

  it("isFallback=true 在已有非空缓存时不覆写内存与 localStorage 并返回旧缓存", () => {
    const real = makeResult("real-model");
    writeCachedProfileModels(11, real);

    const fallback = makeResult("static-fallback", { isFallback: true });
    const outcome = writeCachedProfileModels(11, fallback);

    expect(outcome.didPersist).toBe(false);
    expect(outcome.effectiveResult.models[0]?.modelId).toBe("real-model");
    expect(readCachedProfileModels(11)?.models[0]?.modelId).toBe("real-model");

    resetAgentProfileModelsMemoryCacheForTests();
    expect(readCachedProfileModels(11)?.models[0]?.modelId).toBe("real-model");
  });

  it("isFallback=true 在无缓存或仅存在空模型列表缓存时不落盘也不污染内存缓存", () => {
    const fallback = makeResult("static-fallback", { isFallback: true });
    const coldOutcome = writeCachedProfileModels(12, fallback);

    expect(coldOutcome.didPersist).toBe(false);
    expect(coldOutcome.effectiveResult).toEqual(fallback);
    expect(readCachedProfileModels(12)).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    // 写入空模型列表缓存后，再次收到 fallback 仍不覆写且返回 fallback
    const emptyReal: ListAgentModelsResult = {
      models: [],
      isReadOnly: false,
      capabilities: DEFAULT_CAPABILITIES,
    };
    writeCachedProfileModels(13, emptyReal);
    const afterEmptyOutcome = writeCachedProfileModels(13, fallback);
    expect(afterEmptyOutcome.didPersist).toBe(false);
    expect(afterEmptyOutcome.effectiveResult).toEqual(fallback);
    expect(readCachedProfileModels(13)?.models).toEqual([]);

    // 后续真探测结果仍可正常写入
    const real = makeResult("real-after-fallback");
    const realOutcome = writeCachedProfileModels(12, real);
    expect(realOutcome.didPersist).toBe(true);
    expect(readCachedProfileModels(12)?.models[0]?.modelId).toBe(
      "real-after-fallback",
    );
  });

  it("超过 100 条上限时按 updatedAt 淘汰最旧条目，更新已有条目会刷新其新旧顺序", () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => {
      now += 10;
      return now;
    });

    for (let id = 1; id <= 100; id += 1) {
      writeCachedProfileModels(id, makeResult(`model-${id}`));
    }

    // 刷新 id=1 的时间戳，使其不再是最旧条目（最旧变为 id=2）
    writeCachedProfileModels(1, makeResult("model-1-refreshed"));
    // 写入第 101 条，应淘汰 id=2
    writeCachedProfileModels(101, makeResult("model-101"));

    expect(readCachedProfileModels(2)).toBeNull();
    expect(readCachedProfileModels(1)?.models[0]?.modelId).toBe(
      "model-1-refreshed",
    );
    expect(readCachedProfileModels(101)?.models[0]?.modelId).toBe("model-101");

    resetAgentProfileModelsMemoryCacheForTests();
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as {
      entries: Record<string, unknown>;
    };
    expect(Object.keys(raw.entries)).toHaveLength(100);
    expect(readCachedProfileModels(2)).toBeNull();
    expect(readCachedProfileModels(1)?.models[0]?.modelId).toBe(
      "model-1-refreshed",
    );
  });

  it("水合阶段遇到超过 100 条合法记录时按 updatedAt 裁剪淘汰最旧条目", () => {
    const entries: Record<
      string,
      { result: ListAgentModelsResult; updatedAt: number }
    > = {};
    for (let id = 1; id <= 101; id += 1) {
      entries[String(id)] = {
        result: makeResult(`model-${id}`),
        updatedAt: id === 50 ? 1 : 1000 + id,
      };
    }
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, entries }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    expect(readCachedProfileModels(50)).toBeNull();
    expect(readCachedProfileModels(1)?.models[0]?.modelId).toBe("model-1");
    expect(readCachedProfileModels(101)?.models[0]?.modelId).toBe("model-101");
  });

  it("localStorage JSON 损坏或顶层 schema 非法时静默降级不抛错", () => {
    const invalidPayloads = [
      "{not-valid-json",
      "null",
      "[]",
      JSON.stringify({
        version: 2,
        entries: {
          "1": { updatedAt: 5000, result: makeResult("v2-model") },
        },
      }),
      JSON.stringify({ version: 1, entries: null }),
      JSON.stringify({
        version: 1,
        entries: [{ updatedAt: 5000, result: makeResult("from-array") }],
      }),
    ];

    for (const payload of invalidPayloads) {
      window.localStorage.setItem(STORAGE_KEY, payload);
      resetAgentProfileModelsMemoryCacheForTests();
      expect(() => readCachedProfileModels(1)).not.toThrow();
      expect(readCachedProfileModels(1)).toBeNull();
      expect(readCachedProfileModels(0)).toBeNull();
    }

    // 降级后仍可正常写入并读回
    writeCachedProfileModels(1, makeResult("recovered"));
    expect(readCachedProfileModels(1)?.models[0]?.modelId).toBe("recovered");
  });

  it("水合时严格校验每条 entry 与 model schema，非法条目丢弃且不影响同载荷合法条目", () => {
    const rawPayload = JSON.stringify({
      version: 1,
      entries: {
        // 合法条目 + supportedReasoningEfforts 规范化 + 非法可选字段忽略
        "1": {
          updatedAt: 5000,
          result: {
            models: [
              {
                modelId: "valid-model",
                wireModel: 123,
                displayName: null,
                isDefault: "yes",
                defaultReasoningEffort: 456,
                supportedReasoningEfforts: ["high", 99, null, "low"],
                costTier: "enterprise",
              },
              {
                modelId: "valid-no-efforts",
                supportedReasoningEfforts: "not-array",
              },
            ],
            isReadOnly: false,
            capabilities: DEFAULT_CAPABILITIES,
          },
        },
        "2": null,
        "3": { updatedAt: "5000", result: makeResult("bad-ts") },
        "4": { updatedAt: 5000, result: null },
        "5": {
          updatedAt: 5000,
          result: {
            models: "",
            capabilities: DEFAULT_CAPABILITIES,
          },
        },
        "6": {
          updatedAt: 5000,
          result: {
            models: [null],
            capabilities: DEFAULT_CAPABILITIES,
          },
        },
        "7": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "   ", supportedReasoningEfforts: [] }],
            capabilities: DEFAULT_CAPABILITIES,
          },
        },
        "8": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
            isReadOnly: "true",
            capabilities: DEFAULT_CAPABILITIES,
          },
        },
        "9": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
            capabilities: { ...DEFAULT_CAPABILITIES, modelTypeLabel: 123 },
          },
        },
        "10": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
          },
        },
        "11": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
            capabilities: { ...DEFAULT_CAPABILITIES, canShowModel: "yes" },
          },
        },
        "12": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
            capabilities: {
              ...DEFAULT_CAPABILITIES,
              supportsModelSwitching: 1,
            },
          },
        },
        "13": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
            capabilities: {
              ...DEFAULT_CAPABILITIES,
              supportsReasoningEffort: null,
            },
          },
        },
        "14": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
            capabilities: { ...DEFAULT_CAPABILITIES, supportsModes: "no" },
          },
        },
        "15": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: "ok", supportedReasoningEfforts: [] }],
            capabilities: { ...DEFAULT_CAPABILITIES, supportsTuiResume: 0 },
          },
        },
        "16": {
          updatedAt: 999999,
          result: makeResult("inf-ts"),
        },
        "17": {
          updatedAt: 5000,
          result: {
            models: [{ modelId: 123, supportedReasoningEfforts: [] }],
            capabilities: DEFAULT_CAPABILITIES,
          },
        },
      },
    }).replace('"updatedAt":999999', '"updatedAt":1e309');

    window.localStorage.setItem(STORAGE_KEY, rawPayload);
    resetAgentProfileModelsMemoryCacheForTests();

    const valid = readCachedProfileModels(1);
    expect(valid).toEqual({
      models: [
        {
          modelId: "valid-model",
          supportedReasoningEfforts: ["high", "low"],
        },
        {
          modelId: "valid-no-efforts",
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: DEFAULT_CAPABILITIES,
    });

    for (const invalidId of [
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    ]) {
      expect(readCachedProfileModels(invalidId)).toBeNull();
    }
  });

  it("window 为 undefined 时静默降级至纯内存缓存不抛错", () => {
    vi.stubGlobal("window", undefined);
    resetAgentProfileModelsMemoryCacheForTests();

    expect(readCachedProfileModels(30)).toBeNull();
    const outcome = writeCachedProfileModels(30, makeResult("ssr-model"));
    expect(outcome.didPersist).toBe(true);
    expect(readCachedProfileModels(30)?.models[0]?.modelId).toBe("ssr-model");
    expect(() => clearAgentProfileModelsCache()).not.toThrow();
    expect(readCachedProfileModels(30)).toBeNull();
  });

  it("localStorage getter 或 getItem/setItem/removeItem 抛异常时静默降级至纯内存缓存", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    resetAgentProfileModelsMemoryCacheForTests();
    expect(readCachedProfileModels(40)).toBeNull();
    const outcome = writeCachedProfileModels(40, makeResult("memory-only"));
    expect(outcome.didPersist).toBe(true);
    expect(readCachedProfileModels(40)?.models[0]?.modelId).toBe("memory-only");
    expect(() => clearAgentProfileModelsCache()).not.toThrow();
    expect(readCachedProfileModels(40)).toBeNull();

    vi.restoreAllMocks();
    const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    try {
      resetAgentProfileModelsMemoryCacheForTests();
      expect(readCachedProfileModels(41)).toBeNull();
      writeCachedProfileModels(41, makeResult("blocked-storage"));
      expect(readCachedProfileModels(41)?.models[0]?.modelId).toBe(
        "blocked-storage",
      );
      expect(() => clearAgentProfileModelsCache()).not.toThrow();
    } finally {
      if (descriptor) {
        Object.defineProperty(window, "localStorage", descriptor);
      }
    }
  });

  it("clearAgentProfileModelsCache 清空内存并删除 localStorage 键", () => {
    writeCachedProfileModels(50, makeResult("to-be-cleared"));
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull();

    clearAgentProfileModelsCache();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(readCachedProfileModels(50)).toBeNull();
  });
});
