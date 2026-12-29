import type {
  AgentModel,
  AgentUiCapabilities,
  ListAgentModelsResult,
} from "../commands/standalone-agent-session-commands";

const STORAGE_KEY = "redwhisk.agentProfileModelsCache.v1";
const CACHE_SCHEMA_VERSION = 1;
const MAX_CACHE_ENTRIES = 100;

interface PersistedProfileModelsEntry {
  result: ListAgentModelsResult;
  updatedAt: number;
}

interface PersistedProfileModelsPayload {
  version: typeof CACHE_SCHEMA_VERSION;
  entries: Record<string, PersistedProfileModelsEntry>;
}

export interface WriteCachedProfileModelsOutcome {
  effectiveResult: ListAgentModelsResult;
  didPersist: boolean;
}

const CAPABILITY_BOOLEAN_KEYS = [
  "canShowModel",
  "supportsModelSwitching",
  "supportsReasoningEffort",
  "supportsModes",
  "supportsTuiResume",
] as const;

const memoryCache = new Map<string, PersistedProfileModelsEntry>();
let hydrated = false;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function normalizeReasoningEfforts(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === "string");
}

function parseAgentModel(raw: unknown): AgentModel | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (typeof raw.modelId !== "string" || raw.modelId.trim().length === 0) {
    return null;
  }

  const model: AgentModel = {
    modelId: raw.modelId,
    supportedReasoningEfforts: normalizeReasoningEfforts(
      raw.supportedReasoningEfforts,
    ),
  };

  if (typeof raw.wireModel === "string") {
    model.wireModel = raw.wireModel;
  }
  if (typeof raw.displayName === "string") {
    model.displayName = raw.displayName;
  }
  if (typeof raw.isDefault === "boolean") {
    model.isDefault = raw.isDefault;
  }
  if (typeof raw.defaultReasoningEffort === "string") {
    model.defaultReasoningEffort = raw.defaultReasoningEffort;
  }
  if (typeof raw.supportsReasoningEffort === "boolean") {
    model.supportsReasoningEffort = raw.supportsReasoningEffort;
  }
  if (raw.costTier === "free" || raw.costTier === "paid") {
    model.costTier = raw.costTier;
  }

  return model;
}

function parseCapabilities(raw: unknown): AgentUiCapabilities | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (typeof raw.modelTypeLabel !== "string") {
    return null;
  }
  for (const key of CAPABILITY_BOOLEAN_KEYS) {
    if (typeof raw[key] !== "boolean") {
      return null;
    }
  }
  return {
    modelTypeLabel: raw.modelTypeLabel,
    canShowModel: raw.canShowModel as boolean,
    supportsModelSwitching: raw.supportsModelSwitching as boolean,
    supportsReasoningEffort: raw.supportsReasoningEffort as boolean,
    supportsModes: raw.supportsModes as boolean,
    supportsTuiResume: raw.supportsTuiResume as boolean,
  };
}

function parsePersistedResult(raw: unknown): ListAgentModelsResult | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.models)) {
    return null;
  }
  if (raw.isReadOnly !== undefined && typeof raw.isReadOnly !== "boolean") {
    return null;
  }
  const capabilities = parseCapabilities(raw.capabilities);
  if (capabilities === null) {
    return null;
  }

  const models: AgentModel[] = [];
  for (const item of raw.models) {
    const parsedModel = parseAgentModel(item);
    if (parsedModel === null) {
      return null;
    }
    models.push(parsedModel);
  }

  const result: ListAgentModelsResult = {
    models,
    capabilities,
  };
  if (raw.isReadOnly !== undefined) {
    result.isReadOnly = raw.isReadOnly;
  }
  return result;
}

function normalizeResultForWrite(
  result: ListAgentModelsResult,
): ListAgentModelsResult {
  const normalized: ListAgentModelsResult = {
    models: result.models.map((model) => ({
      ...model,
      supportedReasoningEfforts: normalizeReasoningEfforts(
        model.supportedReasoningEfforts,
      ),
    })),
    capabilities: result.capabilities,
  };
  if (result.isReadOnly !== undefined) {
    normalized.isReadOnly = result.isReadOnly;
  }
  return normalized;
}

function findOldestCacheKey(): string {
  let oldestKey = "";
  let oldestUpdatedAt = Number.POSITIVE_INFINITY;
  for (const [key, entry] of memoryCache.entries()) {
    if (entry.updatedAt < oldestUpdatedAt) {
      oldestUpdatedAt = entry.updatedAt;
      oldestKey = key;
    }
  }
  return oldestKey;
}

function pruneCacheToLimit(): void {
  while (memoryCache.size > MAX_CACHE_ENTRIES) {
    memoryCache.delete(findOldestCacheKey());
  }
}

function hydrateFromStorageIfNeeded(): void {
  if (hydrated) {
    return;
  }
  hydrated = true;

  const storage = getLocalStorage();
  if (!storage) {
    return;
  }

  let rawText: string | null;
  try {
    rawText = storage.getItem(STORAGE_KEY);
  } catch {
    return;
  }
  if (rawText === null) {
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return;
  }

  if (
    !isPlainObject(parsed) ||
    parsed.version !== CACHE_SCHEMA_VERSION ||
    !isPlainObject(parsed.entries)
  ) {
    return;
  }

  for (const [key, rawEntry] of Object.entries(parsed.entries)) {
    if (!isPlainObject(rawEntry) || !Number.isFinite(rawEntry.updatedAt)) {
      continue;
    }
    const result = parsePersistedResult(rawEntry.result);
    if (result === null) {
      continue;
    }
    memoryCache.set(key, {
      result,
      updatedAt: rawEntry.updatedAt as number,
    });
  }

  pruneCacheToLimit();
}

function persistToStorage(): void {
  const storage = getLocalStorage();
  if (!storage) {
    return;
  }
  const entries: Record<string, PersistedProfileModelsEntry> = {};
  for (const [key, entry] of memoryCache.entries()) {
    entries[key] = entry;
  }
  const payload: PersistedProfileModelsPayload = {
    version: CACHE_SCHEMA_VERSION,
    entries,
  };
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // localStorage 写入失败（如配额满或安全策略拒绝）时静默降级至纯内存缓存
  }
}

export function readCachedProfileModels(
  agentProfileId: number,
): ListAgentModelsResult | null {
  hydrateFromStorageIfNeeded();
  return memoryCache.get(String(agentProfileId))?.result ?? null;
}

export function writeCachedProfileModels(
  agentProfileId: number,
  result: ListAgentModelsResult,
): WriteCachedProfileModelsOutcome {
  hydrateFromStorageIfNeeded();
  const key = String(agentProfileId);
  const existing = memoryCache.get(key)?.result ?? null;

  if (result.isFallback === true) {
    if (existing !== null && existing.models.length > 0) {
      return {
        effectiveResult: existing,
        didPersist: false,
      };
    }
    return {
      effectiveResult: result,
      didPersist: false,
    };
  }

  const normalized = normalizeResultForWrite(result);
  memoryCache.delete(key);
  memoryCache.set(key, {
    result: normalized,
    updatedAt: Date.now(),
  });
  pruneCacheToLimit();
  persistToStorage();

  return {
    effectiveResult: normalized,
    didPersist: true,
  };
}

export function clearAgentProfileModelsCache(): void {
  memoryCache.clear();
  hydrated = false;
  const storage = getLocalStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // 静默忽略存储清理异常
  }
}

export function resetAgentProfileModelsMemoryCacheForTests(): void {
  memoryCache.clear();
  hydrated = false;
}
