import { useCallback, useEffect, useRef, useState } from "react";

import {
  readCachedProfileModels,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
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
  const modelsByAgentIdRef = useRef<
    Record<number, SingleWindowDraftModelsEntry>
  >({});
  const attemptedInProjectRef = useRef<Set<number>>(new Set());
  const mountedRef = useRef(true);
  const activeProjectIdRef = useRef(projectId);
  const selectedProfileIdRef = useRef<number | null>(selectedProfileId);
  const selectedModelIdRef = useRef<string | null>(selectedModelId);
  const isModelTouchedRef = useRef(isModelTouched);
  const isTouchedFromCatalogRef = useRef(false);
  const isRememberedModelHitRef = useRef(isRememberedModelHit);
  const rememberedLaunchRef = useRef<LastUsedAgentLaunchPreference | null>(
    null,
  );

  const updateModelsByAgentId = useCallback(
    (
      updater: (
        current: Record<number, SingleWindowDraftModelsEntry>,
      ) => Record<number, SingleWindowDraftModelsEntry>,
    ) => {
      const next = updater(modelsByAgentIdRef.current);
      modelsByAgentIdRef.current = next;
      setModelsByAgentId(next);
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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
      attemptedInProjectRef.current.add(agentProfileId);

      const existing = modelsByAgentIdRef.current[agentProfileId];
      const persisted = existing
        ? null
        : readCachedProfileModels(agentProfileId);
      const hasCached =
        persisted !== null || (existing?.models.length ?? 0) > 0;
      const shouldShowLoading = forceRefresh || !hasCached;

      updateModelsByAgentId((current) =>
        patchDraftModelsEntry(current, agentProfileId, {
          ...(persisted !== null
            ? {
                models: persisted.models,
                isReadOnly: persisted.isReadOnly === true,
              }
            : {}),
          isLoading: shouldShowLoading,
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
          !mountedRef.current ||
          activeProjectIdRef.current !== requestProjectId ||
          modelRequestSeqRef.current[agentProfileId] !== nextSeq
        ) {
          return;
        }
        const { effectiveResult } = writeCachedProfileModels(
          agentProfileId,
          result,
        );
        updateModelsByAgentId((current) =>
          patchDraftModelsEntry(current, agentProfileId, {
            models: effectiveResult.models,
            isReadOnly: effectiveResult.isReadOnly === true,
            isLoading: false,
            error: null,
            loaded: true,
          }),
        );
        if (selectedProfileIdRef.current === agentProfileId) {
          const currentSelected = selectedModelIdRef.current;
          // 仅对从当前已知目录中选出的模型执行“被新列表移除时回落默认”，
          // 保留用户异步加载期间输入的自定义模型 ID（既有 AC-1 契约）。
          const keepTouchedSelection =
            isModelTouchedRef.current &&
            currentSelected !== null &&
            (!isTouchedFromCatalogRef.current ||
              effectiveResult.models.some(
                (model) => model.modelId === currentSelected,
              ));
          if (!keepTouchedSelection) {
            const selection = resolveAgentModelCatalogSelection({
              agentProfileId,
              models: effectiveResult.models,
              forceRefresh,
              currentModelId: currentSelected,
              isRememberedHit: isRememberedModelHitRef.current,
              remembered: rememberedLaunchRef.current,
            });
            rememberedLaunchRef.current = null;
            selectedModelIdRef.current = selection.selectedModelId;
            isModelTouchedRef.current = false;
            isTouchedFromCatalogRef.current = false;
            isRememberedModelHitRef.current = selection.isRememberedHit;
            setSelectedModelId(selection.selectedModelId);
            setIsModelTouched(false);
            setIsRememberedModelHit(selection.isRememberedHit);
          }
        }
      } catch (error) {
        if (
          !mountedRef.current ||
          activeProjectIdRef.current !== requestProjectId ||
          modelRequestSeqRef.current[agentProfileId] !== nextSeq
        ) {
          return;
        }
        updateModelsByAgentId((current) =>
          patchDraftModelsEntry(current, agentProfileId, {
            isLoading: false,
            error: forceRefresh ? getCommandErrorMessage(error, t) : null,
            loaded: true,
          }),
        );
      }
    },
    [projectId, t, updateModelsByAgentId],
  );

  useEffect(() => {
    if (
      selectedProfileId == null ||
      attemptedInProjectRef.current.has(selectedProfileId)
    ) {
      return;
    }
    void loadModelsForAgent(selectedProfileId, false);
  }, [loadModelsForAgent, selectedProfileId]);

  const resetForProject = useCallback(() => {
    modelRequestSeqRef.current = {};
    attemptedInProjectRef.current.clear();
    selectedProfileIdRef.current = null;
    selectedModelIdRef.current = null;
    isModelTouchedRef.current = false;
    isTouchedFromCatalogRef.current = false;
    isRememberedModelHitRef.current = false;
    rememberedLaunchRef.current = null;

    setSelectedProfileId(null);
    setBrowsingAgentId(null);
    updateModelsByAgentId(() => ({}));
    setSelectedModelId(null);
    setIsModelTouched(false);
    setIsRememberedModelHit(false);
  }, [updateModelsByAgentId]);

  const applyInitialProfile = useCallback(
    (
      initialProfileId: number | null,
      rememberedLaunch: LastUsedAgentLaunchPreference | null,
    ) => {
      rememberedLaunchRef.current = rememberedLaunch;
      selectedProfileIdRef.current = initialProfileId;
      isModelTouchedRef.current = false;
      isTouchedFromCatalogRef.current = false;
      isRememberedModelHitRef.current = false;
      setSelectedProfileId(initialProfileId);
      setBrowsingAgentId(initialProfileId);
      setIsModelTouched(false);
      setIsRememberedModelHit(false);

      if (initialProfileId == null) {
        selectedModelIdRef.current = null;
        setSelectedModelId(null);
        return;
      }

      const existing = modelsByAgentIdRef.current[initialProfileId];
      const persisted = existing
        ? null
        : readCachedProfileModels(initialProfileId);
      if (persisted !== null) {
        updateModelsByAgentId((current) =>
          patchDraftModelsEntry(current, initialProfileId, {
            models: persisted.models,
            isReadOnly: persisted.isReadOnly === true,
            isLoading: false,
            error: null,
            loaded: false,
          }),
        );
      }

      const cachedModels = existing?.models ?? persisted?.models ?? null;
      if (cachedModels !== null) {
        const selection = resolveAgentModelCatalogSelection({
          agentProfileId: initialProfileId,
          models: cachedModels,
          forceRefresh: false,
          currentModelId: null,
          isRememberedHit: false,
          remembered: rememberedLaunch,
        });
        selectedModelIdRef.current = selection.selectedModelId;
        isRememberedModelHitRef.current = selection.isRememberedHit;
        setSelectedModelId(selection.selectedModelId);
        setIsRememberedModelHit(selection.isRememberedHit);
      } else {
        selectedModelIdRef.current = null;
        setSelectedModelId(null);
      }
    },
    [updateModelsByAgentId],
  );

  const handleActiveAgentChange = useCallback(
    (agentProfileId: number) => {
      rememberedLaunchRef.current = null;
      selectedProfileIdRef.current = agentProfileId;
      isModelTouchedRef.current = false;
      isTouchedFromCatalogRef.current = false;
      isRememberedModelHitRef.current = false;
      setSelectedProfileId(agentProfileId);
      setBrowsingAgentId(agentProfileId);
      setIsModelTouched(false);
      setIsRememberedModelHit(false);

      const existing = modelsByAgentIdRef.current[agentProfileId];
      if (existing?.loaded) {
        const nextDefaultModelId = deriveDefaultModelId(existing.models);
        selectedModelIdRef.current = nextDefaultModelId;
        setSelectedModelId(nextDefaultModelId);
        return;
      }

      const persisted = existing
        ? null
        : readCachedProfileModels(agentProfileId);
      if (persisted !== null) {
        updateModelsByAgentId((current) =>
          patchDraftModelsEntry(current, agentProfileId, {
            models: persisted.models,
            isReadOnly: persisted.isReadOnly === true,
            isLoading: false,
            error: null,
            loaded: false,
          }),
        );
      }

      const cachedModels = existing?.models ?? persisted?.models ?? null;
      if (cachedModels !== null) {
        const nextDefaultModelId = deriveDefaultModelId(cachedModels);
        selectedModelIdRef.current = nextDefaultModelId;
        setSelectedModelId(nextDefaultModelId);
      } else {
        selectedModelIdRef.current = null;
        setSelectedModelId(null);
      }

      if (!attemptedInProjectRef.current.has(agentProfileId)) {
        void loadModelsForAgent(agentProfileId, false);
      }
    },
    [loadModelsForAgent, updateModelsByAgentId],
  );

  const handleSelectAgentAndModel = useCallback(
    (agentProfileId: number, modelId: string) => {
      rememberedLaunchRef.current = null;
      selectedProfileIdRef.current = agentProfileId;
      selectedModelIdRef.current = modelId;
      isModelTouchedRef.current = true;
      isTouchedFromCatalogRef.current =
        modelsByAgentIdRef.current[agentProfileId]?.models.some(
          (model) => model.modelId === modelId,
        ) ?? false;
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
