import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getAgentModelDisplayLabel } from "../../../shared/agent-models/agent-model-label";
import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import type { WorkspaceMode } from "../agent-session-commands";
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
  buildStandaloneSessionStartContext,
  launchStandaloneDraftSession,
} from "./single-window-draft-session";
import { useSingleWindowDraftAttachments } from "./use-single-window-draft-attachments";
import { useSingleWindowDraftModels } from "./use-single-window-draft-models";

export interface SingleWindowDraftProject {
  id: number;
  name: string;
  path: string;
  worktreeSetupCommand?: string;
}

interface UseSingleWindowDraftArgs {
  project: SingleWindowDraftProject;
  initialProfiles?: LaunchAgentProfile[];
  isVisible?: boolean;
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
  isVisible = true,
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
  const [branchState, setBranchState] = useState<LaunchGitBranchListResult>({
    currentBranch: "",
    localBranches: [],
  });
  const [isLoadingBranches, setIsLoadingBranches] = useState(true);
  const [workspaceMode, setWorkspaceMode] =
    useState<WorkspaceMode>("current_branch");
  const [targetBranch, setTargetBranch] = useState("");
  const [draftText, setDraftText] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    selectedProfileId,
    effectiveBrowsingAgentId,
    browsingModelsEntry,
    selectedModelId,
    shouldIncludeModel,
    resetForProject,
    applyInitialProfile,
    handleActiveAgentChange,
    handleSelectAgentAndModel,
    handleRefreshModels,
    handlePickerOpenChange,
  } = useSingleWindowDraftModels({ projectId: project.id });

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

  const isMountedRef = useRef(true);
  const onSubmitErrorRef = useRef(onSubmitError);
  const prevVisibleRef = useRef(isVisible);
  const isReloadingRef = useRef(false);
  const isLoadingProfilesRef = useRef(isLoadingProfiles);
  const profilesLengthRef = useRef(profiles.length);
  const branchStateRef = useRef(branchState);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onSubmitErrorRef.current = onSubmitError;
  }, [onSubmitError]);

  useEffect(() => {
    isLoadingProfilesRef.current = isLoadingProfiles;
    profilesLengthRef.current = profiles.length;
    branchStateRef.current = branchState;
  }, [branchState, isLoadingProfiles, profiles.length]);

  useEffect(() => {
    let cancelled = false;
    const remembered = getStandaloneCreatePreferences(project.id);

    async function loadDraftContext() {
      isReloadingRef.current = false;
      resetForProject();
      setLoadError(null);
      setSubmitError(null);
      setIsLoadingBranches(true);
      setIsLoadingProfiles(initialProfiles == null);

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
        const initialContext = resolveStandaloneDraftInitialContext({
          profiles: resolvedProfiles,
          branches,
          rememberedAgentProfileId: globalLaunchPreference?.agentProfileId,
          projectPreference: remembered,
        });
        setProfiles(resolvedProfiles);
        applyInitialProfile(
          initialContext.initialProfileId,
          globalLaunchPreference,
        );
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
  }, [applyInitialProfile, initialProfiles, project.id, resetForProject, t]);

  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = isVisible;
    if (!isVisible) {
      return;
    }
    if (
      wasVisible ||
      initialProfiles != null ||
      isLoadingProfilesRef.current ||
      profilesLengthRef.current > 0
    ) {
      return;
    }

    let cancelled = false;
    isReloadingRef.current = true;
    const remembered = getStandaloneCreatePreferences(project.id);

    async function reloadEmptyProfiles() {
      setIsLoadingProfiles(true);
      try {
        const [resolvedProfiles, globalLaunchPreference] = await Promise.all([
          listVisibleEnabledAgentProfiles(project.id),
          getLastUsedAgentLaunch().catch(() => null),
        ]);
        if (cancelled) {
          return;
        }
        const initialContext = resolveStandaloneDraftInitialContext({
          profiles: resolvedProfiles,
          branches: branchStateRef.current,
          rememberedAgentProfileId: globalLaunchPreference?.agentProfileId,
          projectPreference: remembered,
        });
        setProfiles(resolvedProfiles);
        applyInitialProfile(
          initialContext.initialProfileId,
          globalLaunchPreference,
        );
        setLoadError(null);
      } catch (error) {
        if (!cancelled) {
          setLoadError(getCommandErrorMessage(error, t));
        }
      } finally {
        if (!cancelled) {
          isReloadingRef.current = false;
          setIsLoadingProfiles(false);
        }
      }
    }

    void reloadEmptyProfiles();
    return () => {
      cancelled = true;
      if (isReloadingRef.current) {
        isReloadingRef.current = false;
        if (isMountedRef.current) {
          setIsLoadingProfiles(false);
        }
      }
    };
  }, [applyInitialProfile, initialProfiles, isVisible, project.id, t]);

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

  const effectiveTargetBranch = resolveStandaloneTargetBranch(
    branchState,
    targetBranch,
  );

  const hasNoEnabledProfiles =
    !isLoadingProfiles && loadError === null && profiles.length === 0;

  const hasAttachments = draftAttachments.attachments.length > 0;
  const canSend =
    (draftText.trim().length > 0 || hasAttachments) &&
    !isSubmitting &&
    !isLoadingProfiles &&
    selectedProfileId !== null;

  const handleSubmit = useCallback(async () => {
    const trimmed = draftText.trim();
    if ((!trimmed && !hasAttachments) || selectedProfileId == null) {
      return;
    }
    const selectedProfile = profiles.find(
      (profile) => profile.id === selectedProfileId,
    );
    if (!selectedProfile) {
      return;
    }
    const selectedModel = browsingModelsEntry.models.find(
      (model) => model.modelId === selectedModelId,
    );
    const startModelLabel = getAgentModelDisplayLabel(
      selectedModel,
      selectedModelId,
    );
    const startContext = buildStandaloneSessionStartContext({
      workspaceMode,
      targetBranch: effectiveTargetBranch,
      hasWorktreeInclude: branchState.hasWorktreeInclude,
      worktreeSetupCommand: project.worktreeSetupCommand,
      displayMode: selectedProfile.displayMode,
      agentName: selectedProfile.name,
      modelId: startModelLabel,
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
      shouldIncludeModel,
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
    browsingModelsEntry.models,
    draftAttachments.initialAttachments,
    draftText,
    effectiveTargetBranch,
    finishStart,
    hasAttachments,
    markSendingInitialMessage,
    onSessionCreated,
    profiles,
    project.id,
    project.worktreeSetupCommand,
    selectedModelId,
    selectedProfileId,
    shouldIncludeModel,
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
