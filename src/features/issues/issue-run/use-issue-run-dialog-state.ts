import { useEffect, useMemo, useRef, useState } from "react";

import type {
  IssueRecord,
  ProjectGitBranchListResult,
  WorkspaceMode,
} from "../issue-commands";
import type { IssueBoardRecord } from "../issue-mirror-commands";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import type { LastUsedAgentLaunchPreference } from "../../../shared/commands/agent-launch-preference-commands";
import {
  getCommandErrorMessage,
  toCommandError,
  type CommandError,
} from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  getExistingSessionId,
  type IssueSessionHistoryCandidate,
} from "./issue-run-defaults";
import { loadIssueRunContext } from "./issue-run-context-loader";
import {
  buildIssueStartAttemptContext,
  submitIssueRunLaunch,
  type IssueRunLaunchResult,
  type IssueStartAttemptContext,
} from "./issue-run-submit";
import { useLaunchProfileModelsCache } from "./use-launch-profile-models-cache";
import { buildRunPromptPreview } from "./run-prompt-builder";
import {
  hasLabelWorkflowLink,
  isAiWorkflowNode,
  rankSkillsByLabels,
  rankWorkflowsByLabels,
  resolveWorkflowDefaultTeamId,
  resolveWorkflowTransitionLaunch,
  type LaunchMode,
  type WorkflowNodeOverride,
} from "./smart-launch-model";
import { useRemoteIssueUrl } from "./use-remote-issue-url";
import { useRunAgentModel } from "./use-run-agent-model";

export type IssueRunDialogIssue = Pick<
  IssueRecord,
  | "id"
  | "number"
  | "title"
  | "description"
  | "attachments"
  | "labels"
  | "status"
  | "linkedSessionId"
  | "linkedSessionAgentProfileId"
> &
  Partial<Pick<IssueBoardRecord, "source" | "provider" | "externalNumber">>;

export interface IssueRunDialogAgentDeps {
  filterProfiles: (
    profiles: readonly AgentProfileRecord[],
  ) => AgentProfileRecord[];
  pickDefaultProfile: (
    profiles: readonly AgentProfileRecord[],
  ) => AgentProfileRecord | null;
  listSessions: (
    projectId: number,
  ) => Promise<{ sessions: IssueSessionHistoryCandidate[] }>;
  listProfileModels: (input: {
    projectId?: number | null;
    agentProfileId: number;
    forceRefresh?: boolean;
  }) => Promise<ListAgentModelsResult>;
  resumeSession: (input: {
    projectId: number;
    sessionId: number;
    reopenCompleted?: boolean;
    workspaceBranch?: string | null;
  }) => Promise<unknown>;
}

interface UseIssueRunDialogStateArgs {
  issue: IssueRunDialogIssue;
  projectId: number;
  projectDefaultWorkflowId: number | null;
  worktreeSetupCommand: string;
  deps: IssueRunDialogAgentDeps;
  onStartAttempt?: (context: IssueStartAttemptContext) => void;
  onStartError?: (error: CommandError) => void;
  onStarted: (result: IssueRunLaunchResult) => void | Promise<void>;
}

export function useIssueRunDialogState({
  issue,
  projectId,
  projectDefaultWorkflowId,
  worktreeSetupCommand,
  deps,
  onStartAttempt,
  onStartError,
  onStarted,
}: UseIssueRunDialogStateArgs) {
  const { messages, t } = useI18n();
  const isReopen =
    issue.status === "completed" && issue.linkedSessionId != null;
  const lockedProfileId = isReopen
    ? (issue.linkedSessionAgentProfileId ?? null)
    : null;

  const syncInitialMode: LaunchMode =
    !isReopen && hasLabelWorkflowLink(issue.labels) ? "workflow" : "direct";
  const [launchModeState, setLaunchModeState] = useState<{
    issueId: number;
    mode: LaunchMode;
    userSelected: boolean;
  }>(() => ({
    issueId: issue.id,
    mode: syncInitialMode,
    userSelected: false,
  }));
  const launchMode =
    launchModeState.issueId === issue.id
      ? launchModeState.mode
      : syncInitialMode;
  const setLaunchMode = (nextMode: LaunchMode) => {
    setLaunchModeState({
      issueId: issue.id,
      mode: nextMode,
      userSelected: true,
    });
  };
  const [profiles, setProfiles] = useState<AgentProfileRecord[]>([]);
  const [isLoadingProfiles, setIsLoadingProfiles] = useState(true);
  const [selectedProfileState, setSelectedProfileState] = useState<{
    projectId: number;
    value: number | null;
  }>(() => ({ projectId, value: null }));
  const [selectedSkillId, setSelectedSkillId] = useState<number | null>(null);
  const [savedSkills, setSavedSkills] = useState<SavedAgentSkillRecord[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDefinitionRecord[]>([]);
  const [teams, setTeams] = useState<AgentTeamRecord[]>([]);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<number | null>(
    null,
  );
  const [selectedTeamId, setSelectedTeamId] = useState<number | null>(null);
  const [overridesState, setOverridesState] = useState<{
    projectId: number;
    value: Record<string, WorkflowNodeOverride>;
  }>(() => ({ projectId, value: {} }));
  const { modelsByProfileId, ensureProfileModels } =
    useLaunchProfileModelsCache({
      projectId,
      listProfileModels: deps.listProfileModels,
    });

  const [workspaceMode, setWorkspaceMode] =
    useState<WorkspaceMode>("current_branch");
  const [targetBranch, setTargetBranch] = useState("");
  const [branchState, setBranchState] = useState<ProjectGitBranchListResult>({
    currentBranch: "",
    localBranches: [],
  });
  const [isLoadingBranches, setIsLoadingBranches] = useState(true);
  const [rememberedLaunchState, setRememberedLaunchState] = useState<{
    projectId: number;
    value: LastUsedAgentLaunchPreference | null;
  }>(() => ({ projectId, value: null }));
  const [isStarting, setIsStarting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const isStartingRef = useRef(false);

  const selectedProfileId =
    selectedProfileState.projectId === projectId
      ? selectedProfileState.value
      : null;
  const overrides = useMemo(
    () => (overridesState.projectId === projectId ? overridesState.value : {}),
    [overridesState, projectId],
  );
  const rememberedLaunch =
    rememberedLaunchState.projectId === projectId
      ? rememberedLaunchState.value
      : null;

  useEffect(() => {
    let isMounted = true;

    async function load() {
      setIsLoadingProfiles(true);
      setIsLoadingBranches(true);
      setStatusMessage(null);
      setWorkflowError(null);

      try {
        const context = await loadIssueRunContext({
          projectId,
          issue,
          isReopen,
          projectDefaultWorkflowId,
          filterProfiles: deps.filterProfiles,
          pickDefaultProfile: deps.pickDefaultProfile,
          listSessions: deps.listSessions,
          t,
        });
        if (!isMounted) {
          return;
        }
        setLaunchModeState((prev) =>
          prev.issueId === issue.id && prev.userSelected
            ? prev
            : {
                issueId: issue.id,
                mode: context.initialLaunchMode,
                userSelected: false,
              },
        );
        setProfiles(context.profiles);
        setSavedSkills(context.savedSkills);
        setRememberedLaunchState({
          projectId,
          value: context.rememberedLaunch,
        });
        setSelectedProfileState({
          projectId,
          value: context.initialProfileId,
        });
        setSelectedSkillId(context.initialSkillId);
        setWorkflows(context.workflows);
        setTeams(context.teams);
        setSelectedWorkflowId(context.initialWorkflowId);
        setSelectedTeamId(context.initialTeamId);
        setOverridesState({ projectId, value: {} });
        setWorkflowError(context.workflowError);
        setWorkspaceMode(context.workspaceMode);
        setTargetBranch(context.targetBranch);
        setBranchState(context.branchState);
        if (context.profiles.length === 0) {
          setStatusMessage(messages.agentsFeature.noProfilesForAgentType);
        }
      } catch (error) {
        if (!isMounted) {
          return;
        }
        setStatusMessage(getCommandErrorMessage(error, t));
      } finally {
        if (isMounted) {
          setIsLoadingProfiles(false);
          setIsLoadingBranches(false);
        }
      }
    }

    void load();

    return () => {
      isMounted = false;
    };
  }, [
    deps,
    isReopen,
    issue,
    messages.agentsFeature.noProfilesForAgentType,
    projectDefaultWorkflowId,
    projectId,
    t,
  ]);

  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId],
  );
  const runAgentModel = useRunAgentModel({
    projectId,
    agentProfileId: selectedProfile?.id ?? null,
    rememberedLaunch,
  });

  const rankedWorkflows = useMemo(
    () => rankWorkflowsByLabels(workflows, issue.labels),
    [issue.labels, workflows],
  );
  const rankedSkills = useMemo(
    () => rankSkillsByLabels(savedSkills, issue.labels),
    [issue.labels, savedSkills],
  );
  const selectedSkill = useMemo(
    () =>
      selectedSkillId != null
        ? savedSkills.find((skill) => skill.id === selectedSkillId)
        : undefined,
    [savedSkills, selectedSkillId],
  );
  const selectedWorkflow = useMemo(
    () =>
      workflows.find((workflow) => workflow.id === selectedWorkflowId) ?? null,
    [selectedWorkflowId, workflows],
  );
  const selectedTeam = useMemo(
    () => teams.find((team) => team.id === selectedTeamId) ?? null,
    [selectedTeamId, teams],
  );

  const workflowLaunchResolution = useMemo(
    () =>
      resolveWorkflowTransitionLaunch({
        workflow: selectedWorkflow,
        team: selectedTeam,
        overrides,
        profiles,
        skills: savedSkills,
      }),
    [overrides, profiles, savedSkills, selectedTeam, selectedWorkflow],
  );

  const remoteIssueUrl = useRemoteIssueUrl(projectId, issue.id);
  const directPreview = useMemo(() => {
    if (!selectedProfile) {
      return null;
    }
    return buildRunPromptPreview({
      issue,
      profile: selectedProfile,
      selectedWorkflowSkill: selectedSkill?.name ?? null,
      remoteIssueUrl,
    });
  }, [issue, remoteIssueUrl, selectedProfile, selectedSkill]);

  const effectiveTargetBranch =
    workspaceMode === "current_branch"
      ? branchState.currentBranch
      : targetBranch.trim();

  const hasEnabledAiNode =
    selectedWorkflow?.nodes.some((node) => isAiWorkflowNode(node)) ?? false;

  const isWorkflowReady =
    launchMode === "workflow" &&
    !workflowError &&
    selectedWorkflow != null &&
    selectedTeam != null &&
    (!hasEnabledAiNode || workflowLaunchResolution != null);

  const isDirectReady =
    launchMode === "direct" &&
    selectedProfile !== null &&
    (isReopen ||
      (directPreview !== null && directPreview.finalPrompt.trim().length > 0));

  const isStartDisabled =
    isLoadingProfiles ||
    isLoadingBranches ||
    isStarting ||
    effectiveTargetBranch.length === 0 ||
    !(isWorkflowReady || isDirectReady);

  async function handleStart() {
    if (isStartingRef.current) {
      return;
    }

    isStartingRef.current = true;
    setIsStarting(true);
    setStatusMessage(null);
    onStartAttempt?.(
      buildIssueStartAttemptContext({
        workspaceMode,
        targetBranch: effectiveTargetBranch,
        hasWorktreeInclude: branchState.hasWorktreeInclude,
        worktreeSetupCommand,
        isReopen,
        launchMode,
        selectedProfile,
        selectedModelId: runAgentModel.selectedModelId,
        selectedWorkflow,
        workflowLaunchResolution,
        profiles,
      }),
    );

    try {
      const result = await submitIssueRunLaunch({
        projectId,
        issue,
        isReopen,
        linkedSessionId: issue.linkedSessionId,
        launchMode,
        workspaceMode,
        effectiveTargetBranch,
        worktreeSetupCommand,
        worktreeOccupiedMessage: messages.issues.worktreeOccupiedMessage,
        selectedWorkflowId,
        selectedTeamId,
        overrides,
        selectedProfile,
        selectedSkill: selectedSkill ?? null,
        selectedSkillId,
        directPromptSnapshot:
          launchMode === "direct" ? directPreview!.finalPrompt : "",
        selectedModelId: runAgentModel.selectedModelId,
        shouldSubmitModel: runAgentModel.shouldSubmitModel,
        resumeSession: deps.resumeSession,
      });
      await onStarted(result);
    } catch (error) {
      const commandError = toCommandError(error);
      if (commandError.code === "AGENT_SESSION_ALREADY_EXISTS") {
        await onStarted({
          issueId: issue.id,
          sessionId: getExistingSessionId(commandError.details),
        });
        return;
      }

      setStatusMessage(getCommandErrorMessage(error, t));
      onStartError?.(commandError);
    } finally {
      isStartingRef.current = false;
      setIsStarting(false);
    }
  }

  return {
    isReopen,
    lockedProfileId,
    launchMode,
    setLaunchMode,
    profiles,
    isLoadingProfiles,
    selectedProfileId,
    selectProfile: (nextProfileId: number) => {
      if (nextProfileId !== selectedProfileId) {
        setRememberedLaunchState({ projectId, value: null });
      }
      setSelectedProfileState({ projectId, value: nextProfileId });
    },
    selectedSkillId,
    setSelectedSkillId,
    workflows,
    rankedWorkflows,
    rankedSkills,
    teams,
    workflowError,
    selectedWorkflowId,
    selectWorkflow: (nextWorkflowId: number) => {
      const nextWorkflow = workflows.find(
        (workflow) => workflow.id === nextWorkflowId,
      )!;
      setSelectedWorkflowId(nextWorkflowId);
      setSelectedTeamId(
        resolveWorkflowDefaultTeamId({
          workflow: nextWorkflow,
          teams,
          currentTeamId: selectedTeamId,
        }),
      );
      setOverridesState({ projectId, value: {} });
    },
    selectedTeamId,
    selectTeam: (nextTeamId: number) => {
      setSelectedTeamId(nextTeamId);
      setOverridesState({ projectId, value: {} });
    },
    overrides,
    updateNodeOverride: (nodeId: string, override: WorkflowNodeOverride) => {
      setOverridesState({
        projectId,
        value: {
          ...overrides,
          [nodeId]: override,
        },
      });
    },
    resetOverrides: () => setOverridesState({ projectId, value: {} }),
    modelsByProfileId,
    ensureProfileModels,
    runAgentModel,
    workspaceMode,
    setWorkspaceMode,
    effectiveTargetBranch,
    localBranches: branchState.localBranches,
    setTargetBranch,
    isLoadingBranches,
    isStarting,
    isStartDisabled,
    statusMessage,
    handleStart,
  };
}
