import { useCallback, useEffect, useRef, useState } from "react";

import {
  deriveDefaultModelId,
  resolveAgentModelCatalogSelection,
} from "../../../shared/agents/agent-launch-preference";
import type { LastUsedAgentLaunchPreference } from "../../../shared/commands/agent-launch-preference-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { listAgentProfileModels } from "../agent-session-commands";
import {
  EMPTY_DRAFT_MODELS_ENTRY,
  patchDraftModelsEntry,
  type SingleWindowDraftModelsEntry,
} from "./single-window-draft-session";

interface UseSingleWindowDraftModelsArgs {
  projectId: number;
}

/**
 * 管理单窗口 Draft 的 Agent 选择、模型目录按 Agent 缓存与记住模型自动命中回退逻辑。
 */
export function useSingleWindowDraftModels({
  projectId,
}: UseSingleWindowDraftModelsArgs) {
  const { t } = useI18n();
  const [selectedProfileId, setSelectedProfileId] = useState<number | null>(
    null,
  );
  const [browsingAgentId, setBrowsingAgentId] = useState<number | null>(null);
  const [modelsByAgentId, setModelsByAgentId] = useState<
    Record<number, SingleWindowDraftModelsEntry>
  >({});
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [isModelTouched, setIsModelTouched] = useState(false);
  const [isRememberedModelHit, setIsRememberedModelHit] = useState(false);

  const modelRequestSeqRef = useRef<Record<number, number>>({});
  const activeProjectIdRef = useRef(projectId);
  const selectedProfileIdRef = useRef<number | null>(selectedProfileId);
  const selectedModelIdRef = useRef<string | null>(selectedModelId);
  const isModelTouchedRef = useRef(isModelTouched);
  const isRememberedModelHitRef = useRef(isRememberedModelHit);
  const rememberedLaunchRef = useRef<LastUsedAgentLaunchPreference | null>(
    null,
  );

  useEffect(() => {
    activeProjectIdRef.current = projectId;
    selectedProfileIdRef.current = selectedProfileId;
    selectedModelIdRef.current = selectedModelId;
    isModelTouchedRef.current = isModelTouched;
    isRememberedModelHitRef.current = isRememberedModelHit;
  }, [
    isModelTouched,
    isRememberedModelHit,
    projectId,
    selectedModelId,
    selectedProfileId,
  ]);

  const loadModelsForAgent = useCallback(
    async (agentProfileId: number, forceRefresh: boolean) => {
      const requestProjectId = projectId;
      const nextSeq = (modelRequestSeqRef.current[agentProfileId] ?? 0) + 1;
      modelRequestSeqRef.current[agentProfileId] = nextSeq;

      setModelsByAgentId((current) =>
        patchDraftModelsEntry(current, agentProfileId, {
          isLoading: true,
          error: null,
        }),
      );

      try {
        const result = await listAgentProfileModels({
          projectId: requestProjectId,
          agentProfileId,
          ...(forceRefresh ? { forceRefresh: true } : {}),
        });
        if (
          activeProjectIdRef.current !== requestProjectId ||
          modelRequestSeqRef.current[agentProfileId] !== nextSeq
        ) {
          return;
        }
        setModelsByAgentId((current) =>
          patchDraftModelsEntry(current, agentProfileId, {
            models: result.models,
            isReadOnly: result.isReadOnly === true,
            isLoading: false,
            error: null,
            loaded: true,
          }),
        );
        if (
          selectedProfileIdRef.current === agentProfileId &&
          !isModelTouchedRef.current
        ) {
          const selection = resolveAgentModelCatalogSelection({
            agentProfileId,
            models: result.models,
            forceRefresh,
            currentModelId: selectedModelIdRef.current,
            isRememberedHit: isRememberedModelHitRef.current,
            remembered: rememberedLaunchRef.current,
          });
          rememberedLaunchRef.current = null;
          selectedModelIdRef.current = selection.selectedModelId;
          isRememberedModelHitRef.current = selection.isRememberedHit;
          setSelectedModelId(selection.selectedModelId);
          setIsRememberedModelHit(selection.isRememberedHit);
        }
      } catch (error) {
        if (
          activeProjectIdRef.current !== requestProjectId ||
          modelRequestSeqRef.current[agentProfileId] !== nextSeq
        ) {
          return;
        }
        setModelsByAgentId((current) =>
          patchDraftModelsEntry(current, agentProfileId, {
            isLoading: false,
            error: getCommandErrorMessage(error, t),
            loaded: true,
          }),
        );
      }
    },
    [projectId, t],
  );

  useEffect(() => {
    if (selectedProfileId == null) {
      return;
    }
    const existing = modelsByAgentId[selectedProfileId];
    if (existing?.loaded || existing?.isLoading) {
      return;
    }
    void loadModelsForAgent(selectedProfileId, false);
  }, [loadModelsForAgent, modelsByAgentId, selectedProfileId]);

  const resetForProject = useCallback(() => {
    modelRequestSeqRef.current = {};
    selectedProfileIdRef.current = null;
    selectedModelIdRef.current = null;
    isModelTouchedRef.current = false;
    isRememberedModelHitRef.current = false;
    rememberedLaunchRef.current = null;

    setSelectedProfileId(null);
    setBrowsingAgentId(null);
    setModelsByAgentId({});
    setSelectedModelId(null);
    setIsModelTouched(false);
    setIsRememberedModelHit(false);
  }, []);

  const applyInitialProfile = useCallback(
    (
      initialProfileId: number | null,
      rememberedLaunch: LastUsedAgentLaunchPreference | null,
    ) => {
      rememberedLaunchRef.current = rememberedLaunch;
      selectedProfileIdRef.current = initialProfileId;
      isModelTouchedRef.current = false;
      isRememberedModelHitRef.current = false;
      setSelectedProfileId(initialProfileId);
      setBrowsingAgentId(initialProfileId);
      setIsModelTouched(false);
      setIsRememberedModelHit(false);
    },
    [],
  );

  const handleActiveAgentChange = useCallback(
    (agentProfileId: number) => {
      rememberedLaunchRef.current = null;
      selectedProfileIdRef.current = agentProfileId;
      isModelTouchedRef.current = false;
      isRememberedModelHitRef.current = false;
      setSelectedProfileId(agentProfileId);
      setBrowsingAgentId(agentProfileId);
      setIsModelTouched(false);
      setIsRememberedModelHit(false);

      const existing = modelsByAgentId[agentProfileId];
      if (existing?.loaded) {
        const nextDefaultModelId = deriveDefaultModelId(existing.models);
        selectedModelIdRef.current = nextDefaultModelId;
        setSelectedModelId(nextDefaultModelId);
        return;
      }
      selectedModelIdRef.current = null;
      setSelectedModelId(null);
      if (!existing?.isLoading) {
        void loadModelsForAgent(agentProfileId, false);
      }
    },
    [loadModelsForAgent, modelsByAgentId],
  );

  const handleSelectAgentAndModel = useCallback(
    (agentProfileId: number, modelId: string) => {
      rememberedLaunchRef.current = null;
      selectedProfileIdRef.current = agentProfileId;
      selectedModelIdRef.current = modelId;
      isModelTouchedRef.current = true;
      isRememberedModelHitRef.current = false;
      setSelectedProfileId(agentProfileId);
      setBrowsingAgentId(agentProfileId);
      setSelectedModelId(modelId);
      setIsModelTouched(true);
      setIsRememberedModelHit(false);
    },
    [],
  );

  const handleRefreshModels = useCallback(
    (agentProfileId: number) => {
      void loadModelsForAgent(agentProfileId, true);
    },
    [loadModelsForAgent],
  );

  const handlePickerOpenChange = useCallback((_open: boolean) => {
    if (selectedProfileIdRef.current !== null) {
      setBrowsingAgentId(selectedProfileIdRef.current);
    }
  }, []);

  const effectiveBrowsingAgentId = browsingAgentId ?? selectedProfileId;
  const browsingModelsEntry =
    effectiveBrowsingAgentId != null
      ? (modelsByAgentId[effectiveBrowsingAgentId] ?? EMPTY_DRAFT_MODELS_ENTRY)
      : EMPTY_DRAFT_MODELS_ENTRY;

  return {
    selectedProfileId,
    effectiveBrowsingAgentId,
    browsingModelsEntry,
    selectedModelId,
    shouldIncludeModel: isModelTouched || isRememberedModelHit,
    resetForProject,
    applyInitialProfile,
    handleActiveAgentChange,
    handleSelectAgentAndModel,
    handleRefreshModels,
    handlePickerOpenChange,
  };
}
