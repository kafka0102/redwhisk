import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { listAgentSkills } from "../../../../shared/agent-skills/agent-skill-commands";
import { listSavedAgentSkills } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import { discoverLocalAgentClis } from "../../../../shared/commands/studio-agent-commands";
import {
  createWorkflowFromWizard,
  listWorkflowTemplateSuites,
  type CreateWorkflowFromWizardResult,
  type WorkflowDefinitionRecord,
  type WorkflowTemplateDescriptor,
  type WorkflowTemplateSuiteDescriptor,
} from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import {
  buildRecommendedAssignments,
  buildWizardProbeMap,
  useWorkflowWizardAgents,
} from "./use-workflow-wizard-agents";
import { useWorkflowWizardDraft } from "./use-workflow-wizard-draft";
import { useWorkflowWizardSkills } from "./use-workflow-wizard-skills";
import {
  buildCreateWorkflowFromWizardInput,
  evaluateWizardAgentStep,
  evaluateWizardSkillRequirements,
  type WizardSkillEvaluation,
  type WizardStepNumber,
  type WizardSuiteKey,
} from "./workflow-wizard-utils";

export interface UseWorkflowTemplateWizardOptions {
  initialTeams: readonly AgentTeamRecord[];
  initialProfiles: readonly AgentProfileRecord[];
  templates: readonly WorkflowTemplateDescriptor[];
  onCreated: (result: CreateWorkflowFromWizardResult) => void;
  onGenericCreated: (workflow: WorkflowDefinitionRecord) => void;
}

export function useWorkflowTemplateWizard({
  initialTeams,
  initialProfiles,
  templates,
  onCreated,
  onGenericCreated,
}: UseWorkflowTemplateWizardOptions) {
  const { t } = useI18n();
  const [load, setLoad] = useState<{
    state: "loading" | "ready" | "error";
    error: string | null;
  }>({ state: "loading", error: null });
  const [suites, setSuites] = useState<WorkflowTemplateSuiteDescriptor[]>([]);

  const loadEpochRef = useRef(0);
  const disposedRef = useRef(false);
  const draftInitializedRef = useRef(false);
  const teamsRef = useRef(initialTeams);
  teamsRef.current = initialTeams;
  const skillItemsRef = useRef<WizardSkillEvaluation["items"]>([]);

  const skills = useWorkflowWizardSkills({ disposedRef, skillItemsRef });
  const draftState = useWorkflowWizardDraft({
    suites,
    templates,
    initialTeams,
    teamsRef,
    disposedRef,
    resetSkillErrors: skills.resetSkillErrors,
    onGenericCreated,
  });

  const { setDraft } = draftState;
  const handleProfileAdded = useCallback(
    (
      _nextProfiles: readonly AgentProfileRecord[],
      updater: (
        current: Readonly<Record<string, number | undefined>>,
      ) => Record<string, number | undefined>,
    ) => {
      setDraft((curr) => ({ ...curr, assignments: updater(curr.assignments) }));
    },
    [setDraft],
  );

  const agents = useWorkflowWizardAgents({
    initialProfiles,
    enabledNodes: draftState.enabledNodes,
    disposedRef,
    onProfileAdded: handleProfileAdded,
  });

  const agentEvaluation = useMemo(
    () =>
      evaluateWizardAgentStep(
        draftState.enabledNodes,
        draftState.draft.assignments,
        agents.profiles,
      ),
    [draftState.enabledNodes, draftState.draft.assignments, agents.profiles],
  );
  const skillEvaluation = useMemo(
    () =>
      evaluateWizardSkillRequirements(
        draftState.enabledNodes,
        draftState.draft.assignments,
        agents.profiles,
        draftState.activeSuite?.skills ?? [],
        skills.savedSkills,
      ),
    [
      draftState.enabledNodes,
      draftState.draft.assignments,
      agents.profiles,
      draftState.activeSuite,
      skills.savedSkills,
    ],
  );
  skillItemsRef.current = skillEvaluation.items;

  const { applyDraftForWorkflow, setSelectedSuiteKey } = draftState;
  const { applyDiscovery, profilesRef } = agents;
  const { setSavedSkills } = skills;

  const reload = useCallback(async () => {
    const epoch = ++loadEpochRef.current;
    const isCurrent = () =>
      !disposedRef.current && loadEpochRef.current === epoch;
    setLoad({ state: "loading", error: null });
    try {
      const [suitesRes, discoveryRes, savedSkillsRes] = await Promise.all([
        listWorkflowTemplateSuites(),
        discoverLocalAgentClis(),
        listSavedAgentSkills({ scope: "global", projectId: null }),
        listAgentSkills({}),
      ]);
      if (!isCurrent()) return;
      const nextProbeMap = buildWizardProbeMap(discoveryRes.profileStatuses);
      setSuites(suitesRes.suites);
      applyDiscovery(
        discoveryRes.profileStatuses,
        discoveryRes.unconfiguredClis,
      );
      setSavedSkills(savedSkillsRes.skills);
      if (!draftInitializedRef.current && suitesRes.suites.length > 0) {
        const firstSuite = suitesRes.suites[0];
        const firstWorkflow = firstSuite.workflows[0];
        if (firstWorkflow) {
          draftInitializedRef.current = true;
          setSelectedSuiteKey(firstSuite.key as WizardSuiteKey);
          applyDraftForWorkflow(
            firstSuite,
            firstWorkflow,
            profilesRef.current,
            nextProbeMap,
          );
        }
      }
      setLoad({ state: "ready", error: null });
    } catch (error: unknown) {
      if (isCurrent()) {
        setLoad({ state: "error", error: getCommandErrorMessage(error, t) });
      }
    }
  }, [
    applyDiscovery,
    applyDraftForWorkflow,
    profilesRef,
    setSavedSkills,
    setSelectedSuiteKey,
    t,
  ]);

  useEffect(() => {
    disposedRef.current = false;
    void reload();
    return () => {
      disposedRef.current = true;
    };
  }, [reload]);

  const selectSuite = useCallback(
    (suiteKey: WizardSuiteKey) => {
      draftState.setSelectedSuiteKey(suiteKey);
      draftState.setStep(1);
      draftState.setUnlockedStep(1);
      if (suiteKey === "generic") return;
      const target = suites.find((s) => s.key === suiteKey);
      if (!target) return;
      const firstWorkflow = target.workflows[0];
      if (!firstWorkflow) return;
      applyDraftForWorkflow(
        target,
        firstWorkflow,
        agents.profiles,
        agents.probeByProfileId,
      );
    },
    [
      applyDraftForWorkflow,
      agents.probeByProfileId,
      agents.profiles,
      draftState,
      suites,
    ],
  );

  const selectWorkflowType = useCallback(
    (workflowTypeKey: string) => {
      const suite = draftState.activeSuite;
      if (!suite) return;
      const target = suite.workflows.find((w) => w.key === workflowTypeKey);
      if (!target) return;
      applyDraftForWorkflow(
        suite,
        target,
        agents.profiles,
        agents.probeByProfileId,
      );
    },
    [
      applyDraftForWorkflow,
      agents.probeByProfileId,
      agents.profiles,
      draftState.activeSuite,
    ],
  );

  const canAdvanceFromStep = useCallback(
    (target: WizardStepNumber): boolean => {
      if (target === 1) {
        return draftState.enabledNodes.length > 0;
      }
      if (target === 2) return agentEvaluation.ok;
      if (target === 3) return skillEvaluation.allReady;
      return (
        draftState.enabledNodes.length > 0 &&
        draftState.draft.workflowName.trim().length > 0 &&
        draftState.draft.teamName.trim().length > 0 &&
        agentEvaluation.ok &&
        skillEvaluation.allReady
      );
    },
    [
      agentEvaluation.ok,
      draftState.draft.teamName,
      draftState.draft.workflowName,
      draftState.enabledNodes.length,
      skillEvaluation.allReady,
    ],
  );

  const goNext = useCallback(() => {
    if (draftState.step >= 4 || !canAdvanceFromStep(draftState.step)) {
      return false;
    }
    draftState.advanceToStep((draftState.step + 1) as WizardStepNumber);
    return true;
  }, [canAdvanceFromStep, draftState]);

  const submitWizard = useCallback(async () => {
    if (
      !draftState.activeSuite ||
      !draftState.activeWorkflow ||
      !canAdvanceFromStep(4)
    ) {
      return null;
    }
    setDraft((curr) => ({ ...curr, isSubmitting: true, submitError: null }));
    try {
      const result = await createWorkflowFromWizard(
        buildCreateWorkflowFromWizardInput({
          suiteKey: draftState.activeSuite.key,
          workflowTypeKey: draftState.activeWorkflow.key,
          workflowName: draftState.draft.workflowName,
          teamName: draftState.draft.teamName,
          enabledNodes: draftState.enabledNodes,
          assignments: draftState.draft.assignments,
          savedSkills: skills.savedSkills,
          instructionOverrides: draftState.draft.instructionOverrides,
          commandOverrides: draftState.draft.commandOverrides,
        }),
      );
      if (disposedRef.current) return null;
      onCreated(result);
      return result;
    } catch (error: unknown) {
      if (!disposedRef.current) {
        setDraft((curr) => ({
          ...curr,
          submitError: getCommandErrorMessage(error, t),
        }));
      }
      return null;
    } finally {
      if (!disposedRef.current) {
        setDraft((curr) => ({ ...curr, isSubmitting: false }));
      }
    }
  }, [
    canAdvanceFromStep,
    draftState,
    onCreated,
    setDraft,
    skills.savedSkills,
    t,
  ]);

  return {
    loadState: load.state,
    loadError: load.error,
    suites,
    profiles: agents.profiles,
    probeByProfileId: agents.probeByProfileId,
    unconfiguredClis: agents.unconfiguredClis,
    isRecheckingClis: agents.isRecheckingClis,
    savedSkills: skills.savedSkills,
    step: draftState.step,
    unlockedStep: draftState.unlockedStep,
    selectedSuiteKey: draftState.selectedSuiteKey,
    selectedWorkflowTypeKey: draftState.draft.workflowTypeKey,
    activeSuite: draftState.activeSuite,
    activeWorkflow: draftState.activeWorkflow,
    enabledNodeIds: draftState.draft.enabledNodeIds,
    enabledNodes: draftState.enabledNodes,
    assignments: draftState.draft.assignments,
    agentEvaluation,
    skillEvaluation,
    skillErrors: skills.skillErrors,
    busySkillKeys: skills.busySkillKeys,
    isBatchImportingSkills: skills.isBatchImportingSkills,
    manualTestResult: agents.manualTestResult,
    manualTestError: agents.manualTestError,
    manualAgentError: agents.manualAgentError,
    workflowName: draftState.draft.workflowName,
    teamName: draftState.draft.teamName,
    selectedReviewNodeId: draftState.selectedReviewNodeId,
    instructionOverrides: draftState.draft.instructionOverrides,
    commandOverrides: draftState.draft.commandOverrides,
    isSubmitting: draftState.draft.isSubmitting,
    submitError: draftState.draft.submitError,
    genericTemplateKey: draftState.generic.templateKey,
    genericWorkflowName: draftState.generic.workflowName,
    genericTeamId: draftState.generic.teamId,
    genericError: draftState.generic.error,
    isSubmittingGeneric: draftState.generic.isSubmitting,
    reload,
    selectSuite,
    selectWorkflowType,
    toggleOptionalNode: draftState.toggleOptionalNode,
    selectGenericTemplate: (templateKey: string) =>
      draftState.setGeneric((curr) => ({ ...curr, templateKey })),
    setGenericWorkflowName: (workflowName: string) =>
      draftState.setGeneric((curr) => ({ ...curr, workflowName })),
    setGenericTeamId: (teamId: number | null) =>
      draftState.setGeneric((curr) => ({ ...curr, teamId })),
    submitGenericWorkflow: draftState.submitGenericWorkflow,
    recheckLocalClis: agents.recheckLocalClis,
    addDiscoveredCli: agents.addDiscoveredCli,
    testManualAgentCommand: agents.testManualAgentCommand,
    createManualAgent: agents.createManualAgent,
    assignNodeAgent: (nodeId: string, profileId: number) =>
      setDraft((curr) => ({
        ...curr,
        assignments: { ...curr.assignments, [nodeId]: profileId },
      })),
    applyAgentToAllNodes: (profileId: number) =>
      setDraft((curr) => ({
        ...curr,
        assignments: Object.fromEntries(
          draftState.enabledNodes
            .filter((n) => n.nodeType !== "script")
            .map((n) => [n.id, profileId]),
        ),
      })),
    restoreRecommendedAgents: () =>
      setDraft((curr) => ({
        ...curr,
        assignments: buildRecommendedAssignments(
          draftState.enabledNodes,
          agents.profiles,
          agents.probeByProfileId,
        ),
      })),
    importSkillFromGit: skills.importSkillFromGit,
    importAllUnreadySkillsFromGit: skills.importAllUnreadySkillsFromGit,
    importSkillFromZip: skills.importSkillFromZip,
    scanLocalSkillsForPrompt: skills.scanLocalSkillsForPrompt,
    importLocalSkillRef: skills.importLocalSkillRef,
    trimNodeAndJumpToStep1: (nodeId: string) => {
      draftState.toggleOptionalNode(nodeId, false);
      draftState.setStep(1);
    },
    setWorkflowName: (workflowName: string) =>
      setDraft((curr) => ({ ...curr, workflowName })),
    setTeamName: (teamName: string) =>
      setDraft((curr) => ({ ...curr, teamName })),
    setSelectedReviewNodeId: (nodeId: string | null) =>
      setDraft((curr) => ({ ...curr, selectedReviewNodeId: nodeId })),
    updateNodePrompt: draftState.updateNodePrompt,
    resetNodePrompt: draftState.resetNodePrompt,
    goToStep: draftState.goToStep,
    goNext,
    goPrev: draftState.goPrev,
    submitWizard,
  };
}
