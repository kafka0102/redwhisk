import { useCallback, useEffect, useRef, useState } from "react";

import {
  deriveDefaultModelId,
  resolveInitialAgentModelSelection,
  resolveRememberedInitialProfileId,
} from "../../../shared/agents/agent-launch-preference";
import {
  getLastUsedAgentLaunch,
  type LastUsedAgentLaunchPreference,
} from "../../../shared/commands/agent-launch-preference-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  listAgentProfileModels,
  startStandaloneAgentSession,
  type StartStandaloneAgentSessionInput,
  type WorkspaceMode,
} from "../agent-session-commands";
import type { AgentModel } from "../agent-stream-types";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
  type LaunchGitBranchListResult,
} from "./standalone-session-commands";
import {
  getStandaloneCreatePreferences,
  resolveStandaloneInitialWorkspaceMode,
  saveStandaloneCreatePreferences,
} from "./standalone-session-preferences";

interface UseStandaloneSessionLaunchArgs {
  open: boolean;
  projectId: number;
  initialProfiles?: LaunchAgentProfile[];
  worktreeSetupCommand?: string;
  onClose: () => void;
  onCreated: (sessionId: number) => void | Promise<void>;
}

export function useStandaloneSessionLaunch({
  open,
  projectId,
  initialProfiles,
  worktreeSetupCommand = "",
  onClose,
  onCreated,
}: UseStandaloneSessionLaunchArgs) {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<LaunchAgentProfile[]>(
    initialProfiles ?? [],
  );
  const [isLoadingProfiles, setIsLoadingProfiles] = useState(false);
  const [selectedProfileId, setSelectedProfileId] = useState<number | null>(
    null,
  );
  const [branchState, setBranchState] = useState<LaunchGitBranchListResult>({
    currentBranch: "",
    localBranches: [],
  });
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [workspaceMode, setWorkspaceMode] =
    useState<WorkspaceMode>("current_branch");
  const [targetBranch, setTargetBranch] = useState("");
  const [models, setModels] = useState<AgentModel[]>([]);
  const [isModelReadOnly, setIsModelReadOnly] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [isModelTouched, setIsModelTouched] = useState(false);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const modelRequestSeqRef = useRef(0);
  const isSubmittingRef = useRef(false);
  const selectedModelIdRef = useRef<string | null>(null);
  const rememberedLaunchRef = useRef<LastUsedAgentLaunchPreference | null>(
    null,
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    const remembered = getStandaloneCreatePreferences(projectId);

    async function loadDialogContext() {
      rememberedLaunchRef.current = null;
      setSelectedProfileId(null);
      setStatusMessage(null);
      setIsLoadingBranches(true);
      setIsLoadingProfiles(initialProfiles == null);

      try {
        const [resolvedProfiles, branches, globalLaunchPreference] =
          await Promise.all([
            initialProfiles != null
              ? Promise.resolve(initialProfiles)
              : listVisibleEnabledAgentProfiles(projectId),
            getLaunchProjectGitBranches(projectId),
            getLastUsedAgentLaunch().catch(() => null),
          ]);
        if (cancelled) {
          return;
        }
        rememberedLaunchRef.current = globalLaunchPreference;
        const initialProfileId = resolveRememberedInitialProfileId(
          resolvedProfiles,
          globalLaunchPreference?.agentProfileId,
          remembered?.agentProfileId,
        );
        setProfiles(resolvedProfiles);
        setSelectedProfileId(initialProfileId);
        setBranchState(branches);
        setWorkspaceMode(
          resolveStandaloneInitialWorkspaceMode(
            branches.currentBranch,
            remembered?.workspaceMode,
          ),
        );
        setTargetBranch(
          branches.currentBranch.trim() || branches.localBranches[0] || "",
        );
      } catch (error) {
        if (!cancelled) {
          setStatusMessage(getCommandErrorMessage(error, t));
        }
      } finally {
        if (!cancelled) {
          setIsLoadingProfiles(false);
          setIsLoadingBranches(false);
        }
      }
    }

    void loadDialogContext();
    return () => {
      cancelled = true;
    };
  }, [initialProfiles, open, projectId, t]);

  useEffect(() => {
    const profileId = selectedProfileId;
    const requestSeq = modelRequestSeqRef.current + 1;
    modelRequestSeqRef.current = requestSeq;

    async function loadInitialModels() {
      selectedModelIdRef.current = null;
      setModels([]);
      setIsModelReadOnly(false);
      setSelectedModelId(null);
      setIsModelTouched(false);
      setModelError(null);

      if (!open || profileId === null) {
        setIsLoadingModels(false);
        return;
      }

      setIsLoadingModels(true);
      try {
        const result = await listAgentProfileModels({
          projectId,
          agentProfileId: profileId,
        });
        if (modelRequestSeqRef.current !== requestSeq) {
          return;
        }
        const selection = resolveInitialAgentModelSelection({
          agentProfileId: profileId,
          models: result.models,
          remembered: rememberedLaunchRef.current,
        });
        rememberedLaunchRef.current = null;
        selectedModelIdRef.current = selection.selectedModelId;
        setModels(result.models);
        setIsModelReadOnly(result.isReadOnly === true);
        setSelectedModelId(selection.selectedModelId);
        setIsModelTouched(selection.isRememberedHit);
        setModelError(null);
      } catch (error) {
        if (modelRequestSeqRef.current !== requestSeq) {
          return;
        }
        setModelError(getCommandErrorMessage(error, t));
      } finally {
        if (modelRequestSeqRef.current === requestSeq) {
          setIsLoadingModels(false);
        }
      }
    }

    void loadInitialModels();
    return () => {
      modelRequestSeqRef.current += 1;
    };
  }, [open, projectId, selectedProfileId, t]);

  const handleSelectProfileId = useCallback((nextProfileId: number) => {
    rememberedLaunchRef.current = null;
    setSelectedProfileId(nextProfileId);
  }, []);

  const selectModel = useCallback((modelId: string) => {
    rememberedLaunchRef.current = null;
    selectedModelIdRef.current = modelId;
    setSelectedModelId(modelId);
    setIsModelTouched(true);
  }, []);

  const refreshModels = useCallback(() => {
    if (!open || selectedProfileId === null) {
      return;
    }
    const profileId = selectedProfileId;
    const requestSeq = modelRequestSeqRef.current + 1;
    modelRequestSeqRef.current = requestSeq;

    async function runRefresh() {
      setModelError(null);
      setIsLoadingModels(true);
      try {
        const result = await listAgentProfileModels({
          projectId,
          agentProfileId: profileId,
          forceRefresh: true,
        });
        if (modelRequestSeqRef.current !== requestSeq) {
          return;
        }
        setModels(result.models);
        setIsModelReadOnly(result.isReadOnly === true);
        const currentSelected = selectedModelIdRef.current;
        if (
          currentSelected &&
          result.models.some((model) => model.modelId === currentSelected)
        ) {
          setSelectedModelId(currentSelected);
        } else {
          const fallbackId = deriveDefaultModelId(result.models);
          selectedModelIdRef.current = fallbackId;
          setSelectedModelId(fallbackId);
          setIsModelTouched(false);
        }
        setModelError(null);
      } catch (error) {
        if (modelRequestSeqRef.current !== requestSeq) {
          return;
        }
        setModelError(getCommandErrorMessage(error, t));
      } finally {
        if (modelRequestSeqRef.current === requestSeq) {
          setIsLoadingModels(false);
        }
      }
    }

    void runRefresh();
  }, [open, projectId, selectedProfileId, t]);

  const effectiveTargetBranch =
    targetBranch ||
    branchState.currentBranch.trim() ||
    branchState.localBranches[0] ||
    "";

  const handleSubmit = useCallback(async () => {
    if (selectedProfileId == null || isSubmittingRef.current) {
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setStatusMessage(null);

    const trimmedSetup = worktreeSetupCommand.trim();
    const input: StartStandaloneAgentSessionInput = {
      projectId,
      agentProfileId: selectedProfileId,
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
      const result = await startStandaloneAgentSession(input);
      saveStandaloneCreatePreferences(projectId, {
        agentProfileId: selectedProfileId,
        workspaceMode,
      });
      onClose();
      await onCreated(result.sessionId);
    } catch (error) {
      setStatusMessage(getCommandErrorMessage(error, t));
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [
    effectiveTargetBranch,
    isModelTouched,
    onClose,
    onCreated,
    projectId,
    selectedModelId,
    selectedProfileId,
    t,
    workspaceMode,
    worktreeSetupCommand,
  ]);

  return {
    profiles,
    isLoadingProfiles,
    selectedProfileId,
    setSelectedProfileId: handleSelectProfileId,
    branchState,
    isLoadingBranches,
    workspaceMode,
    setWorkspaceMode,
    effectiveTargetBranch,
    setTargetBranch,
    models,
    isModelReadOnly,
    selectedModelId,
    isLoadingModels,
    modelError,
    selectModel,
    refreshModels,
    isSubmitting,
    statusMessage,
    handleSubmit,
  };
}
