// 按「项目 + Agent Profile」加载启动期模型候选的 hook。
//
// 接入全局共享持久化模型目录缓存（SWR）：
// - 挂载或切换 Agent 时若命中缓存，同步首帧即输出缓存列表与默认/记住选中项，
//   并在后台静默发起常规刷新（forceRefresh: false）；
// - 后台刷新回来时，若用户期间已手动选择且新列表仍含该模型则保留选择；
// - 自动加载与后台刷新失败静默不报错；仅手动刷新失败保留旧列表并透出 error。

import { useCallback, useEffect, useRef, useState } from "react";

import { listAgentProfileModels } from "../../agents/agent-session-commands";
import type { AgentModel } from "../../agents/agent-stream-types";
import {
  readCachedProfileModels,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import { resolveInitialAgentModelSelection } from "../../../shared/agents/agent-launch-preference";
import type { LastUsedAgentLaunchPreference } from "../../../shared/commands/agent-launch-preference-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";

export interface UseRunAgentModelArgs {
  projectId: number;
  /** 当前选中的 Agent Profile id；为 null 时不加载。 */
  agentProfileId: number | null;
  /** 全局最近一次成功启动记录；省略或为 null 时仅按默认模型逻辑初始化。 */
  rememberedLaunch?: LastUsedAgentLaunchPreference | null;
}

export interface UseRunAgentModelResult {
  models: AgentModel[];
  isReadOnly: boolean;
  /** 默认选中项：命中记住偏好时取记住模型，否则后端标默认的条目，无默认标记取首条。 */
  selectedModelId: string | null;
  /** 用户是否主动改过选择。 */
  isTouched: boolean;
  /** 启动请求是否应携带 model 字段（用户手动选择或命中全局记住模型）。 */
  shouldSubmitModel: boolean;
  isLoading: boolean;
  error: string | null;
  selectModel: (modelId: string) => void;
  refreshModels: () => void;
}

interface RememberedSelectionRef {
  agentProfileId: number | null;
  modelId: string | null;
}

interface RunAgentModelState {
  projectId: number;
  agentProfileId: number | null;
  models: AgentModel[];
  isReadOnly: boolean;
  selectedModelId: string | null;
  isTouched: boolean;
  isRememberedHit: boolean;
  isLoading: boolean;
  error: string | null;
}

function readHydratedState(
  projectId: number,
  agentProfileId: number | null,
  remembered: RememberedSelectionRef,
): RunAgentModelState {
  if (agentProfileId === null) {
    return {
      projectId,
      agentProfileId: null,
      models: [],
      isReadOnly: false,
      selectedModelId: null,
      isTouched: false,
      isRememberedHit: false,
      isLoading: false,
      error: null,
    };
  }
  const cached = readCachedProfileModels(agentProfileId);
  if (cached !== null) {
    const selection = resolveInitialAgentModelSelection({
      agentProfileId,
      models: cached.models,
      remembered,
    });
    return {
      projectId,
      agentProfileId,
      models: cached.models,
      isReadOnly: cached.isReadOnly === true,
      selectedModelId: selection.selectedModelId,
      isTouched: false,
      isRememberedHit: selection.isRememberedHit,
      isLoading: false,
      error: null,
    };
  }
  return {
    projectId,
    agentProfileId,
    models: [],
    isReadOnly: false,
    selectedModelId: null,
    isTouched: false,
    isRememberedHit: false,
    isLoading: true,
    error: null,
  };
}

export function useRunAgentModel({
  projectId,
  agentProfileId,
  rememberedLaunch = null,
}: UseRunAgentModelArgs): UseRunAgentModelResult {
  const { t } = useI18n();
  const rememberedProfileId = rememberedLaunch?.agentProfileId ?? null;
  const rememberedModelId = rememberedLaunch?.modelId ?? null;

  const [state, setState] = useState<RunAgentModelState>(() =>
    readHydratedState(projectId, agentProfileId, {
      agentProfileId: rememberedProfileId,
      modelId: rememberedModelId,
    }),
  );
  const requestSeqRef = useRef(0);
  const selectedModelIdRef = useRef<string | null>(state.selectedModelId);
  const isTouchedRef = useRef(false);
  const rememberedRef = useRef<RememberedSelectionRef>({
    agentProfileId: rememberedProfileId,
    modelId: rememberedModelId,
  });

  const isScopeMatched =
    state.projectId === projectId && state.agentProfileId === agentProfileId;
  const effectiveState = isScopeMatched
    ? state
    : readHydratedState(projectId, agentProfileId, {
        agentProfileId: rememberedProfileId,
        modelId: rememberedModelId,
      });

  const applyFetchedModels = useCallback(
    (
      targetProjectId: number,
      targetProfileId: number,
      models: AgentModel[],
      isReadOnly: boolean,
      preserveExistingSelection: boolean,
    ) => {
      const currentSelected = selectedModelIdRef.current;
      const keepCurrentSelection =
        preserveExistingSelection &&
        currentSelected !== null &&
        models.some((model) => model.modelId === currentSelected);

      if (keepCurrentSelection) {
        setState((prev) => ({
          ...prev,
          projectId: targetProjectId,
          agentProfileId: targetProfileId,
          models,
          isReadOnly,
          selectedModelId: currentSelected,
          isTouched: isTouchedRef.current,
          isLoading: false,
          error: null,
        }));
        return;
      }

      const selection = resolveInitialAgentModelSelection({
        agentProfileId: targetProfileId,
        models,
        remembered: rememberedRef.current,
      });
      selectedModelIdRef.current = selection.selectedModelId;
      isTouchedRef.current = false;
      setState({
        projectId: targetProjectId,
        agentProfileId: targetProfileId,
        models,
        isReadOnly,
        selectedModelId: selection.selectedModelId,
        isTouched: false,
        isRememberedHit: selection.isRememberedHit,
        isLoading: false,
        error: null,
      });
    },
    [],
  );

  useEffect(() => {
    const profileId = agentProfileId;
    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;

    const hydrated = readHydratedState(
      projectId,
      profileId,
      rememberedRef.current,
    );
    selectedModelIdRef.current = hydrated.selectedModelId;
    isTouchedRef.current = false;
    setState((prev) =>
      prev.projectId === projectId && prev.agentProfileId === profileId
        ? prev
        : hydrated,
    );

    if (profileId === null) {
      return () => {
        requestSeqRef.current += 1;
      };
    }

    async function refreshInBackground(targetProfileId: number) {
      try {
        const result = await listAgentProfileModels({
          projectId,
          agentProfileId: targetProfileId,
        });
        if (requestSeqRef.current !== requestSeq) {
          return;
        }
        const { effectiveResult } = writeCachedProfileModels(
          targetProfileId,
          result,
        );
        applyFetchedModels(
          projectId,
          targetProfileId,
          effectiveResult.models,
          effectiveResult.isReadOnly === true,
          isTouchedRef.current,
        );
      } catch {
        if (requestSeqRef.current !== requestSeq) {
          return;
        }
        // 自动加载与后台刷新失败静默不报错，有缓存保留缓存，无缓存保留空列表。
        setState((prev) => ({ ...prev, isLoading: false, error: null }));
      }
    }

    void refreshInBackground(profileId);
    return () => {
      requestSeqRef.current += 1;
    };
  }, [agentProfileId, applyFetchedModels, projectId]);

  useEffect(() => {
    rememberedRef.current = {
      agentProfileId: rememberedProfileId,
      modelId: rememberedModelId,
    };
    setState((prev) => {
      if (
        prev.agentProfileId === null ||
        isTouchedRef.current ||
        prev.models.length === 0
      ) {
        return prev;
      }
      const selection = resolveInitialAgentModelSelection({
        agentProfileId: prev.agentProfileId,
        models: prev.models,
        remembered: rememberedRef.current,
      });
      if (
        selection.selectedModelId === prev.selectedModelId &&
        selection.isRememberedHit === prev.isRememberedHit
      ) {
        return prev;
      }
      selectedModelIdRef.current = selection.selectedModelId;
      return {
        ...prev,
        selectedModelId: selection.selectedModelId,
        isRememberedHit: selection.isRememberedHit,
      };
    });
  }, [rememberedModelId, rememberedProfileId]);

  const selectModel = useCallback((modelId: string) => {
    selectedModelIdRef.current = modelId;
    isTouchedRef.current = true;
    setState((prev) => ({
      ...prev,
      selectedModelId: modelId,
      isTouched: true,
    }));
  }, []);

  const refreshModels = useCallback(async () => {
    if (agentProfileId === null) {
      return;
    }
    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;
    setState((prev) => ({ ...prev, isLoading: true, error: null }));
    try {
      const result = await listAgentProfileModels({
        projectId,
        agentProfileId,
        forceRefresh: true,
      });
      if (requestSeqRef.current !== requestSeq) {
        return;
      }
      const { effectiveResult } = writeCachedProfileModels(
        agentProfileId,
        result,
      );
      applyFetchedModels(
        projectId,
        agentProfileId,
        effectiveResult.models,
        effectiveResult.isReadOnly === true,
        true,
      );
    } catch (loadError) {
      if (requestSeqRef.current !== requestSeq) {
        return;
      }
      setState((prev) => ({
        ...prev,
        isLoading: false,
        error: getCommandErrorMessage(loadError, t),
      }));
    }
  }, [agentProfileId, applyFetchedModels, projectId, t]);

  return {
    models: effectiveState.models,
    isReadOnly: effectiveState.isReadOnly,
    selectedModelId: effectiveState.selectedModelId,
    isTouched: effectiveState.isTouched,
    shouldSubmitModel:
      effectiveState.isTouched || effectiveState.isRememberedHit,
    isLoading: effectiveState.isLoading,
    error: effectiveState.error,
    selectModel,
    refreshModels: () => {
      void refreshModels();
    },
  };
}
