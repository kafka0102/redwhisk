import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toCommandError } from "../commands/command-error";
import { evictLruEntries, touchLruEntry } from "../workspace/lru-map";
import {
  listAgentSkills,
  refreshAgentSkills,
  subscribeAgentSkillsUpdated,
  type AgentSkillRecord,
  type AgentSkillRefreshStatus,
  type AgentSkillsUpdatedEvent,
  type AgentType,
  type ListAgentSkillsInput,
} from "./agent-skill-commands";

export interface UseAgentSkillsOptions {
  agentType?: AgentType;
  projectId?: number | null;
  workspacePath?: string | null;
  enabled?: boolean;
}

export interface UseAgentSkillsResult {
  skills: AgentSkillRecord[];
  globalStatus: AgentSkillRefreshStatus;
  projectStatus: AgentSkillRefreshStatus;
  isLoading: boolean;
  isRefreshing: boolean;
  error: string | null;
  refresh: () => Promise<AgentSkillRecord[]>;
}

interface SkillCacheEntry {
  skills: AgentSkillRecord[];
  globalStatus: AgentSkillRefreshStatus;
  projectStatus: AgentSkillRefreshStatus;
  lastError: string | null;
  signature: string;
}

interface SkillUpdateSubscriber {
  cacheKey: string;
  projectId: number | null;
  workspacePath: string | null;
  onMatch: () => void;
}

interface RefreshState {
  key: string;
  isRefreshing: boolean;
  error: string | null;
}

const EMPTY_SKILLS: AgentSkillRecord[] = [];
const IDLE_REFRESH_STATE: RefreshState = {
  key: "",
  isRefreshing: false,
  error: null,
};

const MAX_SKILL_CACHE_ENTRIES = 64;
const skillCache = new Map<string, SkillCacheEntry>();
const inFlightRequests = new Map<string, Promise<SkillCacheEntry>>();
const fetchSequenceByKey = new Map<string, number>();
const storeListeners = new Set<() => void>();
const activeUpdateSubscribers = new Set<SkillUpdateSubscriber>();
let sharedUpdateUnlisten: (() => void) | null = null;

function hasActiveSubscriber(cacheKey: string): boolean {
  for (const subscriber of activeUpdateSubscribers) {
    if (subscriber.cacheKey === cacheKey) {
      return true;
    }
  }
  return false;
}

function writeSkillCacheEntry(cacheKey: string, entry: SkillCacheEntry): void {
  touchLruEntry(skillCache, cacheKey, entry);
  evictLruEntries(
    skillCache,
    MAX_SKILL_CACHE_ENTRIES,
    (key) => inFlightRequests.has(key) || hasActiveSubscriber(key),
    (evictedKey) => {
      fetchSequenceByKey.delete(evictedKey);
    },
  );
}

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function notifyStore(): void {
  for (const listener of storeListeners) {
    listener();
  }
}

function buildCacheKey(
  agentType: AgentType | undefined,
  projectId: number | null,
  workspacePath: string | null,
): string {
  return `${agentType ?? "all"}::${projectId ?? "none"}::${workspacePath ?? "none"}`;
}

function buildSkillsSignature(skills: readonly AgentSkillRecord[]): string {
  return JSON.stringify(
    skills.map((skill) => [
      skill.path,
      skill.name,
      skill.description,
      skill.userInvocable,
      skill.disableModelInvocation,
      skill.overridesGlobal,
    ]),
  );
}

function matchesSkillUpdateScope(
  event: AgentSkillsUpdatedEvent,
  projectId: number | null,
  workspacePath: string | null,
): boolean {
  if (event.scope === "global") {
    return true;
  }
  if (projectId == null || event.projectId !== projectId) {
    return false;
  }
  if (event.workspacePath == null) {
    return true;
  }
  return workspacePath === event.workspacePath;
}

function handleGlobalSkillUpdate(event: AgentSkillsUpdatedEvent): void {
  const triggeredKeys = new Set<string>();
  for (const subscriber of activeUpdateSubscribers) {
    if (
      !triggeredKeys.has(subscriber.cacheKey) &&
      matchesSkillUpdateScope(
        event,
        subscriber.projectId,
        subscriber.workspacePath,
      )
    ) {
      triggeredKeys.add(subscriber.cacheKey);
      subscriber.onMatch();
    }
  }
}

function registerSkillUpdateSubscriber(
  subscriber: SkillUpdateSubscriber,
): () => void {
  activeUpdateSubscribers.add(subscriber);
  if (!sharedUpdateUnlisten) {
    sharedUpdateUnlisten = subscribeAgentSkillsUpdated(handleGlobalSkillUpdate);
  }
  return () => {
    activeUpdateSubscribers.delete(subscriber);
    if (activeUpdateSubscribers.size === 0 && sharedUpdateUnlisten) {
      sharedUpdateUnlisten();
      sharedUpdateUnlisten = null;
    }
  };
}

function fetchSkillsToCache(
  cacheKey: string,
  input: ListAgentSkillsInput,
  forceFresh: boolean,
): Promise<SkillCacheEntry> {
  if (!forceFresh) {
    const existing = inFlightRequests.get(cacheKey);
    if (existing) {
      return existing;
    }
  }

  const seq = (fetchSequenceByKey.get(cacheKey) ?? 0) + 1;
  fetchSequenceByKey.set(cacheKey, seq);

  const request = (async (): Promise<SkillCacheEntry> => {
    try {
      const response = await listAgentSkills(input);
      const signature = buildSkillsSignature(response.skills);
      const prev = skillCache.get(cacheKey);
      const skills =
        prev && prev.signature === signature ? prev.skills : response.skills;
      const nextEntry: SkillCacheEntry = {
        skills,
        globalStatus: response.globalStatus,
        projectStatus: response.projectStatus,
        lastError: response.lastError,
        signature,
      };
      if (fetchSequenceByKey.get(cacheKey) === seq) {
        writeSkillCacheEntry(cacheKey, nextEntry);
      }
      return nextEntry;
    } catch (error) {
      const prev = skillCache.get(cacheKey);
      const message = toCommandError(error).message;
      if (fetchSequenceByKey.get(cacheKey) === seq) {
        writeSkillCacheEntry(cacheKey, {
          skills: prev ? prev.skills : EMPTY_SKILLS,
          globalStatus: prev ? prev.globalStatus : "failed",
          projectStatus: prev ? prev.projectStatus : "failed",
          lastError: message,
          signature: prev ? prev.signature : "",
        });
      }
      throw error;
    } finally {
      if (fetchSequenceByKey.get(cacheKey) === seq) {
        inFlightRequests.delete(cacheKey);
      }
      notifyStore();
    }
  })();

  inFlightRequests.set(cacheKey, request);
  notifyStore();
  return request;
}

/**
 * 清理模块级 Skill SWR 缓存、在途请求表与全局事件订阅（仅限单测调用）。
 */
export function clearAgentSkillsCacheForTesting(): void {
  skillCache.clear();
  inFlightRequests.clear();
  fetchSequenceByKey.clear();
  activeUpdateSubscribers.clear();
  if (sharedUpdateUnlisten) {
    sharedUpdateUnlisten();
    sharedUpdateUnlisten = null;
  }
  notifyStore();
}

/**
 * 按 `(agentType, projectId, workspacePath)` 提供首帧 0ms 缓存读取、
 * 同键并发去重、按作用域精准增量同步与手动 `refresh()` 的共享 Hook。
 */
export function useAgentSkills({
  agentType,
  projectId = null,
  workspacePath = null,
  enabled = true,
}: UseAgentSkillsOptions): UseAgentSkillsResult {
  const cacheKey = buildCacheKey(agentType, projectId, workspacePath);
  const mountedRef = useRef(true);
  const [refreshState, setRefreshState] =
    useState<RefreshState>(IDLE_REFRESH_STATE);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const getSnapshot = () => (enabled ? skillCache.get(cacheKey) : undefined);
  const cachedEntry = useSyncExternalStore(
    subscribeStore,
    getSnapshot,
    getSnapshot,
  );

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const input: ListAgentSkillsInput = {
      agentType,
      projectId,
      workspacePath,
    };
    void fetchSkillsToCache(cacheKey, input, false).catch(() => {});
    return registerSkillUpdateSubscriber({
      cacheKey,
      projectId,
      workspacePath,
      onMatch: () => {
        void fetchSkillsToCache(cacheKey, input, true).catch(() => {});
      },
    });
  }, [agentType, cacheKey, enabled, projectId, workspacePath]);

  const refresh = useCallback(async (): Promise<AgentSkillRecord[]> => {
    if (!enabled) {
      return [];
    }
    const targetKey = cacheKey;
    setRefreshState({ key: targetKey, isRefreshing: true, error: null });
    try {
      await refreshAgentSkills({ projectId, workspacePath });
      const entry = await fetchSkillsToCache(
        targetKey,
        { agentType, projectId, workspacePath },
        true,
      );
      if (mountedRef.current) {
        setRefreshState({ key: targetKey, isRefreshing: false, error: null });
      }
      return entry.skills;
    } catch (error) {
      const message = toCommandError(error).message;
      if (mountedRef.current) {
        setRefreshState({
          key: targetKey,
          isRefreshing: false,
          error: message,
        });
      }
      throw error;
    }
  }, [agentType, cacheKey, enabled, projectId, workspacePath]);

  const activeRefresh =
    refreshState.key === cacheKey ? refreshState : IDLE_REFRESH_STATE;

  return {
    skills: cachedEntry ? cachedEntry.skills : EMPTY_SKILLS,
    globalStatus: cachedEntry ? cachedEntry.globalStatus : "idle",
    projectStatus: cachedEntry ? cachedEntry.projectStatus : "idle",
    isLoading: enabled && cachedEntry === undefined,
    isRefreshing: enabled && activeRefresh.isRefreshing,
    error: enabled
      ? (activeRefresh.error ?? cachedEntry?.lastError ?? null)
      : null,
    refresh,
  };
}
