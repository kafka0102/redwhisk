// 按「项目 + Agent Profile」加载启动期模型候选的 hook。
//
// Run Dialog 选定 Agent 后用它取该 Agent 的本机模型目录候选（ADR-0036 第 9 条）：
// 加载中清空旧候选（不展示过期数据），失败只报错不阻断启动；命中全局记住启动
// 配置且模型仍在目录时默认选中并置 `shouldSubmitModel=true`，否则回退后端标默认
// 条目（无默认标记取首条）。「用户是否主动改过」由 `isTouched` 表达。

import { useCallback, useEffect, useRef, useState } from "react";

import { listAgentProfileModels } from "../../agents/agent-session-commands";
import type { AgentModel } from "../../agents/agent-stream-types";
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

export function useRunAgentModel({
  projectId,
  agentProfileId,
  rememberedLaunch = null,
}: UseRunAgentModelArgs): UseRunAgentModelResult {
  const { t } = useI18n();
  const [models, setModels] = useState<AgentModel[]>([]);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [isTouched, setIsTouched] = useState(false);
  const [isRememberedHit, setIsRememberedHit] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const selectedModelIdRef = useRef<string | null>(null);

  const rememberedProfileId = rememberedLaunch?.agentProfileId ?? null;
  const rememberedModelId = rememberedLaunch?.modelId ?? null;

  useEffect(() => {
    const profileId = agentProfileId;
    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;

    async function loadInitialModels() {
      // Profile 切换：先清空旧候选与选择，避免残留上一个 Agent 的模型。
      selectedModelIdRef.current = null;
      setModels([]);
      setIsReadOnly(false);
      setSelectedModelId(null);
      setIsTouched(false);
      setIsRememberedHit(false);
      setError(null);
      if (profileId === null) {
        setIsLoading(false);
        return;
      }
      setIsLoading(true);
      try {
        const result = await listAgentProfileModels({
          projectId,
          agentProfileId: profileId,
        });
        if (requestSeqRef.current !== requestSeq) {
          return;
        }
        const selection = resolveInitialAgentModelSelection({
          agentProfileId: profileId,
          models: result.models,
          remembered: {
            agentProfileId: rememberedProfileId,
            modelId: rememberedModelId,
          },
        });
        selectedModelIdRef.current = selection.selectedModelId;
        setModels(result.models);
        setIsReadOnly(result.isReadOnly === true);
        setSelectedModelId(selection.selectedModelId);
        setIsRememberedHit(selection.isRememberedHit);
        setError(null);
      } catch (loadError) {
        if (requestSeqRef.current !== requestSeq) {
          return;
        }
        setError(getCommandErrorMessage(loadError, t));
      } finally {
        if (requestSeqRef.current === requestSeq) {
          setIsLoading(false);
        }
      }
    }

    void loadInitialModels();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [agentProfileId, projectId, rememberedModelId, rememberedProfileId, t]);

  const selectModel = useCallback((modelId: string) => {
    selectedModelIdRef.current = modelId;
    setSelectedModelId(modelId);
    setIsTouched(true);
  }, []);

  const refreshModels = useCallback(async () => {
    if (agentProfileId === null) {
      return;
    }
    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;
    setError(null);
    setIsLoading(true);
    try {
      const result = await listAgentProfileModels({
        projectId,
        agentProfileId,
        forceRefresh: true,
      });
      if (requestSeqRef.current !== requestSeq) {
        return;
      }
      setModels(result.models);
      setIsReadOnly(result.isReadOnly === true);
      const currentSelected = selectedModelIdRef.current;
      if (
        currentSelected &&
        result.models.some((model) => model.modelId === currentSelected)
      ) {
        setSelectedModelId(currentSelected);
      } else {
        const fallback = resolveInitialAgentModelSelection({
          agentProfileId,
          models: result.models,
          remembered: {
            agentProfileId: rememberedProfileId,
            modelId: rememberedModelId,
          },
        });
        selectedModelIdRef.current = fallback.selectedModelId;
        setSelectedModelId(fallback.selectedModelId);
        setIsRememberedHit(fallback.isRememberedHit);
        setIsTouched(false);
      }
      setError(null);
    } catch (loadError) {
      if (requestSeqRef.current !== requestSeq) {
        return;
      }
      setError(getCommandErrorMessage(loadError, t));
    } finally {
      if (requestSeqRef.current === requestSeq) {
        setIsLoading(false);
      }
    }
  }, [agentProfileId, projectId, rememberedModelId, rememberedProfileId, t]);

  return {
    models,
    isReadOnly,
    selectedModelId,
    isTouched,
    shouldSubmitModel: isTouched || isRememberedHit,
    isLoading,
    error,
    selectModel,
    refreshModels: () => {
      void refreshModels();
    },
  };
}
