import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { deriveDefaultModelId } from "../agent-model-utils";
import {
  deleteAgentSession,
  listAgentProfileModels,
  sendAgentMessage,
  startStandaloneAgentSession,
  type StartStandaloneAgentSessionInput,
  type WorkspaceMode,
} from "../agent-session-commands";
import type { AgentModel } from "../agent-stream-types";
import type { AgentModelPickerAgentOption } from "../composer/agent-model-picker-types";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
  type LaunchGitBranchListResult,
} from "../session-create/standalone-session-commands";
import {
  getStandaloneCreatePreferences,
  saveStandaloneCreatePreferences,
} from "../session-create/standalone-session-preferences";

export interface SingleWindowDraftProject {
  id: number;
  name: string;
  path: string;
  worktreeSetupCommand?: string;
}

interface AgentModelsEntry {
  models: AgentModel[];
  isReadOnly: boolean;
  isLoading: boolean;
  error: string | null;
  loaded: boolean;
}

const EMPTY_MODELS_ENTRY: AgentModelsEntry = {
  models: [],
  isReadOnly: false,
  isLoading: false,
  error: null,
  loaded: false,
};

function isMainlineBranch(branch: string): boolean {
  const normalized = branch.trim();
  return normalized === "main" || normalized === "master";
}

function resolveInitialWorkspaceMode(
  currentBranch: string,
  remembered?: WorkspaceMode,
): WorkspaceMode {
  if (isMainlineBranch(currentBranch)) {
    return "worktree";
  }
  return remembered === "worktree" ? "worktree" : "current_branch";
}

function resolveInitialProfileId(
  profiles: readonly LaunchAgentProfile[],
  rememberedId?: number,
): number | null {
  if (
    rememberedId != null &&
    profiles.some((profile) => profile.id === rememberedId)
  ) {
    return rememberedId;
  }
  return profiles[0]?.id ?? null;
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
    Record<number, AgentModelsEntry>
  >({});
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [isModelTouched, setIsModelTouched] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const isSubmittingRef = useRef(false);
  const modelRequestSeqRef = useRef<Record<number, number>>({});
  const activeProjectIdRef = useRef(project.id);
  const selectedProfileIdRef = useRef<number | null>(selectedProfileId);
  const isModelTouchedRef = useRef(isModelTouched);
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
  }, [onSubmitError]);

  useEffect(() => {
    activeProjectIdRef.current = project.id;
  }, [project.id]);

  useEffect(() => {
    selectedProfileIdRef.current = selectedProfileId;
  }, [selectedProfileId]);

  useEffect(() => {
    isModelTouchedRef.current = isModelTouched;
  }, [isModelTouched]);

  const loadModelsForAgent = useCallback(
    async (agentProfileId: number, forceRefresh: boolean) => {
      const requestProjectId = project.id;
      const nextSeq = (modelRequestSeqRef.current[agentProfileId] ?? 0) + 1;
      modelRequestSeqRef.current[agentProfileId] = nextSeq;

      setModelsByAgentId((current) => ({
        ...current,
        [agentProfileId]: {
          ...(current[agentProfileId] ?? EMPTY_MODELS_ENTRY),
          isLoading: true,
          error: null,
        },
      }));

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
        setModelsByAgentId((current) => ({
          ...current,
          [agentProfileId]: {
            models: result.models,
            isReadOnly: result.isReadOnly === true,
            isLoading: false,
            error: null,
            loaded: true,
          },
        }));
        if (
          selectedProfileIdRef.current === agentProfileId &&
          !isModelTouchedRef.current
        ) {
          setSelectedModelId(deriveDefaultModelId(result.models));
        }
      } catch (error) {
        if (
          activeProjectIdRef.current !== requestProjectId ||
          modelRequestSeqRef.current[agentProfileId] !== nextSeq
        ) {
          return;
        }
        setModelsByAgentId((current) => ({
          ...current,
          [agentProfileId]: {
            ...(current[agentProfileId] ?? EMPTY_MODELS_ENTRY),
            isLoading: false,
            error: getCommandErrorMessage(error, t),
            loaded: true,
          },
        }));
      }
    },
    [project.id, t],
  );

  useEffect(() => {
    let cancelled = false;
    const remembered = getStandaloneCreatePreferences(project.id);
    modelRequestSeqRef.current = {};

    setLoadError(null);
    setSubmitError(null);
    setModelsByAgentId({});
    setSelectedModelId(null);
    isModelTouchedRef.current = false;
    setIsModelTouched(false);
    setIsLoadingBranches(true);
    setIsLoadingProfiles(initialProfiles == null);

    async function loadDraftContext() {
      try {
        const [resolvedProfiles, branches] = await Promise.all([
          initialProfiles != null
            ? Promise.resolve(initialProfiles)
            : listVisibleEnabledAgentProfiles(project.id),
          getLaunchProjectGitBranches(project.id),
        ]);
        if (cancelled) {
          return;
        }
        const initialProfileId = resolveInitialProfileId(
          resolvedProfiles,
          remembered?.agentProfileId,
        );
        selectedProfileIdRef.current = initialProfileId;
        isModelTouchedRef.current = false;
        setProfiles(resolvedProfiles);
        setSelectedProfileId(initialProfileId);
        setBrowsingAgentId(initialProfileId);
        setBranchState(branches);
        setWorkspaceMode(
          resolveInitialWorkspaceMode(
            branches.currentBranch,
            remembered?.workspaceMode,
          ),
        );
        setTargetBranch(
          branches.currentBranch.trim() || branches.localBranches[0] || "",
        );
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
      ? (modelsByAgentId[effectiveBrowsingAgentId] ?? EMPTY_MODELS_ENTRY)
      : EMPTY_MODELS_ENTRY;

  const effectiveTargetBranch =
    targetBranch ||
    branchState.currentBranch.trim() ||
    branchState.localBranches[0] ||
    "";

  const hasNoEnabledProfiles =
    !isLoadingProfiles && loadError === null && profiles.length === 0;

  const canSend =
    draftText.trim().length > 0 &&
    !isSubmitting &&
    !isLoadingProfiles &&
    selectedProfileId !== null;

  const handleActiveAgentChange = useCallback(
    (agentProfileId: number) => {
      selectedProfileIdRef.current = agentProfileId;
      isModelTouchedRef.current = false;
      setSelectedProfileId(agentProfileId);
      setBrowsingAgentId(agentProfileId);
      setIsModelTouched(false);

      const existing = modelsByAgentId[agentProfileId];
      if (existing?.loaded) {
        setSelectedModelId(deriveDefaultModelId(existing.models));
        return;
      }
      setSelectedModelId(null);
      if (!existing?.isLoading) {
        void loadModelsForAgent(agentProfileId, false);
      }
    },
    [loadModelsForAgent, modelsByAgentId],
  );

  const handleSelectAgentAndModel = useCallback(
    (agentProfileId: number, modelId: string) => {
      selectedProfileIdRef.current = agentProfileId;
      isModelTouchedRef.current = true;
      setSelectedProfileId(agentProfileId);
      setBrowsingAgentId(agentProfileId);
      setSelectedModelId(modelId);
      setIsModelTouched(true);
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
    if (isSubmittingRef.current) {
      return;
    }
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

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    const trimmedSetup = project.worktreeSetupCommand?.trim() ?? "";
    const baseInput: StartStandaloneAgentSessionInput = {
      projectId: project.id,
      agentProfileId: selectedProfile.id,
      workspaceMode,
      ...(workspaceMode === "worktree" && effectiveTargetBranch
        ? { targetBranch: effectiveTargetBranch }
        : {}),
      ...(workspaceMode === "worktree" && trimmedSetup.length > 0
        ? { worktreeSetupCommand: trimmedSetup }
        : {}),
      ...(isModelTouched && selectedModelId?.trim()
        ? { model: selectedModelId.trim() }
        : {}),
    };

    try {
      let createdSessionId: number;

      if (selectedProfile.displayMode === "tui") {
        const result = await startStandaloneAgentSession({
          ...baseInput,
          initialPrompt: trimmed,
        });
        createdSessionId = result.sessionId;
      } else {
        const result = await startStandaloneAgentSession(baseInput);
        createdSessionId = result.sessionId;
        try {
          await sendAgentMessage({
            projectId: project.id,
            sessionId: createdSessionId,
            message: trimmed,
          });
        } catch (sendError) {
          // 清理已建出的孤儿会话，避免首条消息失败在列表残留空会话。
          await deleteAgentSession({
            projectId: project.id,
            sessionId: createdSessionId,
            deleteWorktree: workspaceMode === "worktree",
          }).catch(() => undefined);
          throw sendError;
        }
      }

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
      isSubmittingRef.current = false;
      if (isMountedRef.current) {
        setIsSubmitting(false);
      }
    }
  }, [
    draftText,
    effectiveTargetBranch,
    isModelTouched,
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
    isSubmitting,
    loadError,
    submitError,
    hasNoEnabledProfiles,
    canSend,
    handleActiveAgentChange,
    handleSelectAgentAndModel,
    handleRefreshModels,
    handlePickerOpenChange,
    handleSubmit,
  };
}
