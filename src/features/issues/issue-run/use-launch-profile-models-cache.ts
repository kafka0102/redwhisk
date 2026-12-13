import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import { useI18n } from "../../../shared/i18n/i18n";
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
 * 按项目隔离并缓存 LaunchWorkflowPanel 各智能体 Profile 的可用模型列表；
 * 失败后自动清理 in-flight 占位以便重试，切换 projectId 时清空旧缓存并忽略过时响应。
 */
export function useLaunchProfileModelsCache({
  projectId,
  listProfileModels,
}: UseLaunchProfileModelsCacheArgs) {
  const { t } = useI18n();
  const [modelsState, setModelsState] = useState<ProjectModelsCacheState>(
    () => ({ projectId, byProfileId: {} }),
  );
  const modelsCacheRef = useRef<ProjectModelsCacheState>({
    projectId,
    byProfileId: {},
  });
  const modelsFetchInFlightRef = useRef(new Set<string>());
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
    for (const key of modelsFetchInFlightRef.current) {
      if (!key.startsWith(`${projectId}:`)) {
        modelsFetchInFlightRef.current.delete(key);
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
      if (
        existingEntry &&
        !existingEntry.isLoading &&
        existingEntry.error === null
      ) {
        return;
      }
      modelsFetchInFlightRef.current.add(requestKey);
      writeEntry(requestProjectId, agentProfileId, {
        isLoading: true,
        isReadOnly: false,
        models: [],
        error: null,
      });
      void listProfileModels({ projectId: requestProjectId, agentProfileId })
        .then((result) => {
          if (
            !mountedRef.current ||
            activeProjectIdRef.current !== requestProjectId
          ) {
            return;
          }
          writeEntry(requestProjectId, agentProfileId, {
            isLoading: false,
            isReadOnly: result.isReadOnly === true,
            models: result.models,
            error: null,
          });
        })
        .catch((error: unknown) => {
          if (
            !mountedRef.current ||
            activeProjectIdRef.current !== requestProjectId
          ) {
            return;
          }
          writeEntry(requestProjectId, agentProfileId, {
            isLoading: false,
            isReadOnly: false,
            models: [],
            error: getCommandErrorMessage(error, t),
          });
        })
        .finally(() => {
          modelsFetchInFlightRef.current.delete(requestKey);
        });
    },
    [listProfileModels, projectId, t, writeEntry],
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
