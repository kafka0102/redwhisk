import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  readCachedProfileModels,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import type { LaunchProfileModelsEntry } from "./launch-workflow-panel";

interface ProjectModelsCacheState {
  projectId: number;
  byProfileId: Record<number, LaunchProfileModelsEntry>;
}

interface UseLaunchProfileModelsCacheArgs {
  projectId: number;
  listProfileModels: (input: {
    projectId?: number | null;
    agentProfileId: number;
    forceRefresh?: boolean;
  }) => Promise<ListAgentModelsResult>;
}

/**
 * 按项目隔离并接入全局共享持久化模型缓存（SWR）：
 * - 命中持久化缓存时 0ms 展示并在后台常规刷新；
 * - 自动刷新失败静默不报错且保留已有列表（无缓存时允许后续重试）；
 * - 切换 projectId 时清空会话态并忽略旧项目过时响应。
 */
export function useLaunchProfileModelsCache({
  projectId,
  listProfileModels,
}: UseLaunchProfileModelsCacheArgs) {
  const [modelsState, setModelsState] = useState<ProjectModelsCacheState>(
    () => ({ projectId, byProfileId: {} }),
  );
  const modelsCacheRef = useRef<ProjectModelsCacheState>({
    projectId,
    byProfileId: {},
  });
  const modelsFetchInFlightRef = useRef(new Map<string, object>());
  const refreshedInSessionRef = useRef(new Set<string>());
  const activeProjectIdRef = useRef(projectId);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeProjectIdRef.current = projectId;
    for (const key of modelsFetchInFlightRef.current.keys()) {
      if (!key.startsWith(`${projectId}:`)) {
        modelsFetchInFlightRef.current.delete(key);
      }
    }
    for (const key of refreshedInSessionRef.current) {
      if (!key.startsWith(`${projectId}:`)) {
        refreshedInSessionRef.current.delete(key);
      }
    }
    if (modelsCacheRef.current.projectId !== projectId) {
      modelsCacheRef.current = { projectId, byProfileId: {} };
    }
  }, [projectId]);

  const writeEntry = useCallback(
    (
      targetProjectId: number,
      agentProfileId: number,
      entry: LaunchProfileModelsEntry,
    ) => {
      const baseCache =
        modelsCacheRef.current.projectId === targetProjectId
          ? modelsCacheRef.current.byProfileId
          : {};
      modelsCacheRef.current = {
        projectId: targetProjectId,
        byProfileId: {
          ...baseCache,
          [agentProfileId]: entry,
        },
      };
      setModelsState((prev) => ({
        projectId: targetProjectId,
        byProfileId: {
          ...(prev.projectId === targetProjectId ? prev.byProfileId : {}),
          [agentProfileId]: entry,
        },
      }));
    },
    [],
  );

  const ensureProfileModels = useCallback(
    (agentProfileId: number) => {
      const requestProjectId = projectId;
      const requestKey = `${requestProjectId}:${agentProfileId}`;
      if (modelsFetchInFlightRef.current.has(requestKey)) {
        return;
      }
      const existingEntry =
        modelsCacheRef.current.projectId === requestProjectId
          ? modelsCacheRef.current.byProfileId[agentProfileId]
          : undefined;
      if (refreshedInSessionRef.current.has(requestKey)) {
        return;
      }

      const persisted = readCachedProfileModels(agentProfileId);
      const fallbackEntry: LaunchProfileModelsEntry | null =
        existingEntry && existingEntry.models.length > 0
          ? {
              isLoading: false,
              isReadOnly: existingEntry.isReadOnly,
              models: existingEntry.models,
              error: null,
            }
          : persisted !== null
            ? {
                isLoading: false,
                isReadOnly: persisted.isReadOnly === true,
                models: persisted.models,
                error: null,
              }
            : null;

      writeEntry(
        requestProjectId,
        agentProfileId,
        fallbackEntry ?? {
          isLoading: true,
          isReadOnly: false,
          models: [],
          error: null,
        },
      );

      const requestToken = {};
      const isCurrentRequest = () =>
        mountedRef.current &&
        activeProjectIdRef.current === requestProjectId &&
        modelsFetchInFlightRef.current.get(requestKey) === requestToken;
      modelsFetchInFlightRef.current.set(requestKey, requestToken);
      void listProfileModels({ projectId: requestProjectId, agentProfileId })
        .then((result) => {
          if (!isCurrentRequest()) {
            return;
          }
          const { effectiveResult } = writeCachedProfileModels(
            agentProfileId,
            result,
          );
          refreshedInSessionRef.current.add(requestKey);
          writeEntry(requestProjectId, agentProfileId, {
            isLoading: false,
            isReadOnly: effectiveResult.isReadOnly === true,
            models: effectiveResult.models,
            error: null,
          });
        })
        .catch(() => {
          if (!isCurrentRequest()) {
            return;
          }
          // 自动加载与后台刷新失败静默不报错，也不标记会话已刷新以便后续重试。
          writeEntry(
            requestProjectId,
            agentProfileId,
            fallbackEntry ?? {
              isLoading: false,
              isReadOnly: false,
              models: [],
              error: null,
            },
          );
        })
        .finally(() => {
          if (modelsFetchInFlightRef.current.get(requestKey) === requestToken) {
            modelsFetchInFlightRef.current.delete(requestKey);
          }
        });
    },
    [listProfileModels, projectId, writeEntry],
  );

  const modelsByProfileId = useMemo(
    () => (modelsState.projectId === projectId ? modelsState.byProfileId : {}),
    [modelsState, projectId],
  );

  return {
    modelsByProfileId,
    ensureProfileModels,
  };
}
