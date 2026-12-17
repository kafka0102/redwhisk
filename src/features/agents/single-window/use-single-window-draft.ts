import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  deriveDefaultModelId,
  resolveAgentModelCatalogSelection,
} from "../../../shared/agents/agent-launch-preference";
import {
  getLastUsedAgentLaunch,
  type LastUsedAgentLaunchPreference,
} from "../../../shared/commands/agent-launch-preference-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  listAgentProfileModels,
  type WorkspaceMode,
} from "../agent-session-commands";
import type { AgentModelPickerAgentOption } from "../composer/agent-model-picker-types";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
  type LaunchGitBranchListResult,
} from "../session-create/standalone-session-commands";
import {
  buildStartStandaloneAgentSessionInput,
  getStandaloneCreatePreferences,
  resolveStandaloneDraftInitialContext,
  resolveStandaloneTargetBranch,
  saveStandaloneCreatePreferences,
} from "../session-create/standalone-session-preferences";
import { useStandaloneSessionStartProgress } from "../session-create/use-standalone-session-start-progress";
import {
  EMPTY_DRAFT_MODELS_ENTRY,
  buildStandaloneSessionStartContext,
  launchStandaloneDraftSession,
  patchDraftModelsEntry,
  type SingleWindowDraftModelsEntry,
} from "./single-window-draft-session";
import { useSingleWindowDraftAttachments } from "./use-single-window-draft-attachments";

export interface SingleWindowDraftProject {
  id: number;
  name: string;
  path: string;
  worktreeSetupCommand?: string;
}

interface UseSingleWindowDraftArgs {
  project: SingleWindowDraftProject;
  initialProfiles?: LaunchAgentProfile[];
  onSessionCreated: (
    sessionId: number,
    projectId: number,
  ) => void | Promise<void>;
  onSubmitError?: (message: string) => void;
}

/**
 * 单窗口本地 Draft 状态机：管理内存态配置、按 Agent 缓存的模型目录、
 * JSON / TUI 双路径首条消息发送与失败恢复。
 */
export function useSingleWindowDraft({
  project,
  initialProfiles,
  onSessionCreated,
  onSubmitError,
}: UseSingleWindowDraftArgs) {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<LaunchAgentProfile[]>(
    initialProfiles ?? [],
  );
  const [isLoadingProfiles, setIsLoadingProfiles] = useState(
    initialProfiles == null,
  );
  const [selectedProfileId, setSelectedProfileId] = useState<number | null>(
    null,
  );
  const [browsingAgentId, setBrowsingAgentId] = useState<number | null>(null);
  const [branchState, setBranchState] = useState<LaunchGitBranchListResult>({
    currentBranch: "",
    localBranches: [],
  });
  const [isLoadingBranches, setIsLoadingBranches] = useState(true);
  const [workspaceMode, setWorkspaceMode] =
    useState<WorkspaceMode>("current_branch");
  const [targetBranch, setTargetBranch] = useState("");
  const [modelsByAgentId, setModelsByAgentId] = useState<
    Record<number, SingleWindowDraftModelsEntry>
  >({});
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [isModelTouched, setIsModelTouched] = useState(false);
  const [isRememberedModelHit, setIsRememberedModelHit] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const {
    isStarting: isSubmitting,
    startProgress,
    beginStart,
    markSendingInitialMessage,
    finishStart,
  } = useStandaloneSessionStartProgress(project.id);
  const draftAttachments = useSingleWindowDraftAttachments(
    project.id,
    isSubmitting,
  );

  const modelRequestSeqRef = useRef<Record<number, number>>({});
  const activeProjectIdRef = useRef(project.id);
  const selectedProfileIdRef = useRef<number | null>(selectedProfileId);
  const selectedModelIdRef = useRef<string | null>(selectedModelId);
  const isModelTouchedRef = useRef(isModelTouched);
  const isRememberedModelHitRef = useRef(isRememberedModelHit);
  const rememberedLaunchRef = useRef<LastUsedAgentLaunchPreference | null>(
    null,
  );
  const isMountedRef = useRef(true);
  const onSubmitErrorRef = useRef(onSubmitError);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onSubmitErrorRef.current = onSubmitError;
    activeProjectIdRef.current = project.id;
    selectedProfileIdRef.current = selectedProfileId;
    selectedModelIdRef.current = selectedModelId;
    isModelTouchedRef.current = isModelTouched;
    isRememberedModelHitRef.current = isRememberedModelHit;
  }, [
    isModelTouched,
    isRememberedModelHit,
    onSubmitError,
    project.id,
    selectedModelId,
    selectedProfileId,
  ]);

  const loadModelsForAgent = useCallback(
    async (agentProfileId: number, forceRefresh: boolean) => {
      const requestProjectId = project.id;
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
    [project.id, t],
  );

  useEffect(() => {
    let cancelled = false;
    const remembered = getStandaloneCreatePreferences(project.id);
    modelRequestSeqRef.current = {};

    selectedProfileIdRef.current = null;
    selectedModelIdRef.current = null;
    isModelTouchedRef.current = false;
    isRememberedModelHitRef.current = false;
    rememberedLaunchRef.current = null;

    setLoadError(null);
    setSubmitError(null);
    setSelectedProfileId(null);
    setBrowsingAgentId(null);
    setModelsByAgentId({});
    setSelectedModelId(null);
    setIsModelTouched(false);
    setIsRememberedModelHit(false);
    setIsLoadingBranches(true);
    setIsLoadingProfiles(initialProfiles == null);

    async function loadDraftContext() {
      try {
        const [resolvedProfiles, branches, globalLaunchPreference] =
          await Promise.all([
            initialProfiles != null
              ? Promise.resolve(initialProfiles)
              : listVisibleEnabledAgentProfiles(project.id),
            getLaunchProjectGitBranches(project.id),
            getLastUsedAgentLaunch().catch(() => null),
          ]);
        if (cancelled) {
          return;
        }
        rememberedLaunchRef.current = globalLaunchPreference;
        const initialContext = resolveStandaloneDraftInitialContext({
          profiles: resolvedProfiles,
          branches,
          rememberedAgentProfileId: globalLaunchPreference?.agentProfileId,
          projectPreference: remembered,
        });
        selectedProfileIdRef.current = initialContext.initialProfileId;
        isModelTouchedRef.current = false;
        isRememberedModelHitRef.current = false;
        setProfiles(resolvedProfiles);
        setSelectedProfileId(initialContext.initialProfileId);
        setBrowsingAgentId(initialContext.initialProfileId);
        setIsModelTouched(false);
        setIsRememberedModelHit(false);
        setBranchState(branches);
        setWorkspaceMode(initialContext.workspaceMode);
        setTargetBranch(initialContext.targetBranch);
      } catch (error) {
        if (!cancelled) {
          setLoadError(getCommandErrorMessage(error, t));
        }
      } finally {
        if (!cancelled) {
          setIsLoadingProfiles(false);
          setIsLoadingBranches(false);
        }
      }
    }

    void loadDraftContext();
    return () => {
      cancelled = true;
    };
  }, [initialProfiles, project.id, t]);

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

  const pickerAgents = useMemo<AgentModelPickerAgentOption[]>(
    () =>
      profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        agentType: profile.agentType,
        displayOrder: profile.displayOrder,
      })),
    [profiles],
  );

  const effectiveBrowsingAgentId = browsingAgentId ?? selectedProfileId;
  const browsingModelsEntry =
    effectiveBrowsingAgentId != null
      ? (modelsByAgentId[effectiveBrowsingAgentId] ?? EMPTY_DRAFT_MODELS_ENTRY)
      : EMPTY_DRAFT_MODELS_ENTRY;

  const effectiveTargetBranch = resolveStandaloneTargetBranch(
    branchState,
    targetBranch,
  );

  const hasNoEnabledProfiles =
    !isLoadingProfiles && loadError === null && profiles.length === 0;

  const canSend =
    draftText.trim().length > 0 &&
    !isSubmitting &&
    !isLoadingProfiles &&
    selectedProfileId !== null;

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

  const handleSubmit = useCallback(async () => {
    const trimmed = draftText.trim();
    if (!trimmed || selectedProfileId == null) {
      return;
    }
    const selectedProfile = profiles.find(
      (profile) => profile.id === selectedProfileId,
    );
    if (!selectedProfile) {
      return;
    }
    const startContext = buildStandaloneSessionStartContext({
      workspaceMode,
      targetBranch: effectiveTargetBranch,
      hasWorktreeInclude: branchState.hasWorktreeInclude,
      worktreeSetupCommand: project.worktreeSetupCommand,
      displayMode: selectedProfile.displayMode,
      agentName: selectedProfile.name,
      modelId: selectedModelId,
      initialMessage: trimmed,
    });
    const requestId = beginStart(startContext);
    if (!requestId) {
      return;
    }
    setSubmitError(null);

    const baseInput = buildStartStandaloneAgentSessionInput({
      projectId: project.id,
      agentProfileId: selectedProfile.id,
      workspaceMode,
      targetBranch: effectiveTargetBranch,
      worktreeSetupCommand: project.worktreeSetupCommand,
      modelId: selectedModelId,
      shouldIncludeModel: isModelTouched || isRememberedModelHit,
      ...(selectedProfile.displayMode === "tui"
        ? { initialAttachments: draftAttachments.initialAttachments }
        : {}),
      requestId,
    });

    try {
      const createdSessionId = await launchStandaloneDraftSession({
        projectId: project.id,
        displayMode: selectedProfile.displayMode,
        baseInput,
        initialMessage: trimmed,
        attachments: draftAttachments.initialAttachments,
        onSendingInitialMessage: markSendingInitialMessage,
      });

      saveStandaloneCreatePreferences(project.id, {
        agentProfileId: selectedProfile.id,
        workspaceMode,
      });
      await onSessionCreated(createdSessionId, project.id);
    } catch (error) {
      const message = getCommandErrorMessage(error, t);
      if (isMountedRef.current) {
        setSubmitError(message);
      } else {
        onSubmitErrorRef.current?.(message);
      }
    } finally {
      finishStart();
    }
  }, [
    beginStart,
    branchState.hasWorktreeInclude,
    draftAttachments.initialAttachments,
    draftText,
    effectiveTargetBranch,
    finishStart,
    isModelTouched,
    isRememberedModelHit,
    markSendingInitialMessage,
    onSessionCreated,
    profiles,
    project.id,
    project.worktreeSetupCommand,
    selectedModelId,
    selectedProfileId,
    t,
    workspaceMode,
  ]);

  return {
    profiles,
    pickerAgents,
    isLoadingProfiles,
    selectedProfileId,
    effectiveBrowsingAgentId,
    browsingModelsEntry,
    selectedModelId,
    branchState,
    isLoadingBranches,
    workspaceMode,
    setWorkspaceMode,
    effectiveTargetBranch,
    setTargetBranch,
    draftText,
    setDraftText,
    attachments: draftAttachments.attachments,
    isSubmitting,
    startProgress,
    loadError,
    submitError,
    hasNoEnabledProfiles,
    canSend,
    handleActiveAgentChange,
    handleSelectAgentAndModel,
    handleRefreshModels,
    handlePickerOpenChange,
    handleAddAttachment: draftAttachments.handleAddAttachment,
    handleRemoveAttachment: draftAttachments.handleRemoveAttachment,
    handleSubmit,
  };
}
