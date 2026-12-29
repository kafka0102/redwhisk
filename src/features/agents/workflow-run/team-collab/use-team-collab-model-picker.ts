import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { findAgentModelByIdOrAlias } from "../../../../shared/agent-models/agent-model-label";
import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import { useI18n } from "../../../../shared/i18n/i18n";
import { deriveDefaultModelId } from "../../agent-model-utils";
import { listAgentProfileModels } from "../../agent-session-commands";
import type {
  AgentModel,
  AgentUiCapabilities,
  ListAgentModelsResult,
} from "../../agent-stream-types";
import { buildSessionPickerAgents } from "../../composer/agent-model-picker-types";
import type { ComposerEffort } from "../../composer/composer-types";
import {
  reconcileEffortOverrideForModel,
  resolveDefaultReasoningEffort,
  resolveModelEffortSupport,
} from "../../composer/effort-level-meta";
import { SAFE_DEFAULT_CAPABILITIES } from "../../composer/use-agent-models";
import type { TeamCollabDirectiveMember } from "./team-collab-types";

const DEFAULT_THINK_OPTIONS = ["low", "medium", "high", "xhigh"];

export interface UseTeamCollabModelPickerOptions {
  projectId: number;
  runId: number;
  pickerMember: TeamCollabDirectiveMember | null;
  activeSessionEffort?: ComposerEffort;
}

interface PickerOverrideState {
  scopeKey: string;
  model: string | null;
  effort: ComposerEffort;
}

const EMPTY_OVERRIDE: PickerOverrideState = {
  scopeKey: "",
  model: null,
  effort: null,
};

/** 为小队协作 Composer 管理 Leader/成员的模型目录、默认模型与推理强度覆写。 */
export function useTeamCollabModelPicker({
  projectId,
  runId,
  pickerMember,
  activeSessionEffort = null,
}: UseTeamCollabModelPickerOptions) {
  const { t } = useI18n();
  const [models, setModels] = useState<AgentModel[]>([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [isModelReadOnly, setIsModelReadOnly] = useState(false);
  const [capabilities, setCapabilities] = useState<AgentUiCapabilities>(
    SAFE_DEFAULT_CAPABILITIES,
  );
  const [override, setOverride] = useState<PickerOverrideState>(EMPTY_OVERRIDE);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  const pickerMemberId = pickerMember?.id ?? null;
  const pickerProfileId = pickerMember?.agentProfileId ?? null;
  const scopeKey = `${projectId}:${runId}:${pickerMemberId ?? "none"}:${pickerProfileId ?? "none"}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyCatalogResult = useCallback((result: ListAgentModelsResult) => {
    setModels(result.models);
    setIsModelReadOnly(result.isReadOnly === true);
    setCapabilities(result.capabilities ?? SAFE_DEFAULT_CAPABILITIES);
  }, []);

  useEffect(() => {
    let isDisposed = false;
    const seq = ++requestSeqRef.current;

    async function loadModels(): Promise<void> {
      if (pickerProfileId == null) {
        setModels([]);
        setModelsError(null);
        setIsLoadingModels(false);
        setIsModelReadOnly(false);
        setCapabilities(SAFE_DEFAULT_CAPABILITIES);
        return;
      }
      setModels([]);
      setIsLoadingModels(true);
      setModelsError(null);
      setIsModelReadOnly(false);
      setCapabilities(SAFE_DEFAULT_CAPABILITIES);
      try {
        const result = await listAgentProfileModels({
          projectId,
          agentProfileId: pickerProfileId,
        });
        if (isDisposed || !mountedRef.current || requestSeqRef.current !== seq)
          return;
        applyCatalogResult(result);
      } catch (loadError: unknown) {
        if (isDisposed || !mountedRef.current || requestSeqRef.current !== seq)
          return;
        setModels([]);
        setIsModelReadOnly(false);
        setModelsError(getCommandErrorMessage(loadError, t));
        setCapabilities(SAFE_DEFAULT_CAPABILITIES);
      } finally {
        if (!isDisposed && mountedRef.current && requestSeqRef.current === seq)
          setIsLoadingModels(false);
      }
    }

    void loadModels();
    return () => {
      isDisposed = true;
    };
  }, [applyCatalogResult, pickerProfileId, projectId, runId, t]);

  const modelOverride = override.scopeKey === scopeKey ? override.model : null;
  const effortOverride =
    override.scopeKey === scopeKey ? override.effort : null;
  const rawSelectedModelId =
    modelOverride ??
    (pickerMember?.defaultModel?.trim() || deriveDefaultModelId(models));
  const currentModel = useMemo(
    () => findAgentModelByIdOrAlias(models, rawSelectedModelId),
    [models, rawSelectedModelId],
  );
  const selectedModelId = currentModel?.modelId ?? rawSelectedModelId;
  const { showThinkSelect, thinkOptions } = useMemo(
    () =>
      resolveModelEffortSupport(
        currentModel,
        capabilities.supportsReasoningEffort,
        DEFAULT_THINK_OPTIONS,
      ),
    [capabilities.supportsReasoningEffort, currentModel],
  );
  const validatedEffortOverride = useMemo(
    () =>
      reconcileEffortOverrideForModel(
        effortOverride,
        currentModel,
        capabilities.supportsReasoningEffort,
        DEFAULT_THINK_OPTIONS,
      ),
    [capabilities.supportsReasoningEffort, currentModel, effortOverride],
  );
  const trimmedLiveEffort =
    modelOverride === null ? activeSessionEffort?.trim() || null : null;
  const liveEffort = reconcileEffortOverrideForModel(
    trimmedLiveEffort,
    currentModel,
    capabilities.supportsReasoningEffort,
    DEFAULT_THINK_OPTIONS,
  );
  const directiveEffort: ComposerEffort = showThinkSelect
    ? (validatedEffortOverride ??
      liveEffort ??
      (currentModel?.defaultReasoningEffort?.trim() || null))
    : null;
  const selectedEffort: ComposerEffort = showThinkSelect
    ? (directiveEffort ?? resolveDefaultReasoningEffort(null, thinkOptions))
    : null;

  const { agents: pickerAgents, currentAgentId } = useMemo(
    () =>
      buildSessionPickerAgents({
        agentProfileId: pickerProfileId,
        agentProfileName:
          pickerMember?.agentProfileName ?? pickerMember?.name ?? null,
        agentType: pickerMember?.agentType ?? null,
        fallbackLabel: capabilities.modelTypeLabel || null,
      }),
    [
      capabilities.modelTypeLabel,
      pickerMember?.agentProfileName,
      pickerMember?.agentType,
      pickerMember?.name,
      pickerProfileId,
    ],
  );

  const selectModel = useCallback(
    (modelId: string) =>
      setOverride((prev) => {
        const prevEffort = prev.scopeKey === scopeKey ? prev.effort : null;
        const nextModel = findAgentModelByIdOrAlias(models, modelId);
        return {
          scopeKey,
          model: modelId,
          effort: reconcileEffortOverrideForModel(
            prevEffort,
            nextModel,
            capabilities.supportsReasoningEffort,
            DEFAULT_THINK_OPTIONS,
          ),
        };
      }),
    [capabilities.supportsReasoningEffort, models, scopeKey],
  );

  const selectEffort = useCallback(
    (effort: ComposerEffort) =>
      setOverride((prev) => ({
        scopeKey,
        model: prev.scopeKey === scopeKey ? prev.model : null,
        effort,
      })),
    [scopeKey],
  );

  const refreshModels = useCallback(async (): Promise<void> => {
    if (pickerProfileId == null) return;
    const seq = ++requestSeqRef.current;
    setIsLoadingModels(true);
    setModelsError(null);
    try {
      const result = await listAgentProfileModels({
        projectId,
        agentProfileId: pickerProfileId,
        forceRefresh: true,
      });
      if (!mountedRef.current || requestSeqRef.current !== seq) return;
      applyCatalogResult(result);
    } catch (refreshError: unknown) {
      if (!mountedRef.current || requestSeqRef.current !== seq) return;
      setModelsError(getCommandErrorMessage(refreshError, t));
    } finally {
      if (mountedRef.current && requestSeqRef.current === seq)
        setIsLoadingModels(false);
    }
  }, [applyCatalogResult, pickerProfileId, projectId, t]);

  return {
    pickerAgents,
    currentAgentId,
    models,
    selectedModelId,
    directiveEffort,
    selectedEffort,
    thinkOptions,
    showThinkSelect,
    capabilities,
    isModelReadOnly,
    isLoadingModels,
    modelsError,
    selectModel,
    selectEffort,
    refreshModels,
  };
}
