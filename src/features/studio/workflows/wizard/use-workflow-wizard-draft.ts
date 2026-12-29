import { useCallback, useMemo, useState, type RefObject } from "react";

import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import type { AgentProfileProbeStatus } from "../../../../shared/commands/studio-agent-commands";
import {
  createWorkflowFromTemplate,
  type WorkflowDefinitionRecord,
  type WorkflowTemplateDescriptor,
  type WorkflowTemplateSuiteDescriptor,
  type WorkflowTemplateSuiteWorkflow,
} from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { buildRecommendedAssignments } from "./use-workflow-wizard-agents";
import { omitWizardStringKey } from "./use-workflow-wizard-skills";
import {
  getWizardEnabledNodes,
  suggestUniqueTeamName,
  type WizardStepNumber,
  type WizardSuiteKey,
} from "./workflow-wizard-utils";

export interface WizardDraftState {
  workflowTypeKey: string;
  enabledNodeIds: Record<string, boolean>;
  assignments: Record<string, number | undefined>;
  workflowName: string;
  teamName: string;
  selectedReviewNodeId: string | null;
  instructionOverrides: Record<string, string>;
  commandOverrides: Record<string, string>;
  isSubmitting: boolean;
  submitError: string | null;
}

interface UseWorkflowWizardDraftOptions {
  suites: readonly WorkflowTemplateSuiteDescriptor[];
  templates: readonly WorkflowTemplateDescriptor[];
  initialTeams: readonly AgentTeamRecord[];
  teamsRef: RefObject<readonly AgentTeamRecord[]>;
  disposedRef: RefObject<boolean>;
  resetSkillErrors: () => void;
  onGenericCreated: (workflow: WorkflowDefinitionRecord) => void;
}

export function useWorkflowWizardDraft({
  suites,
  templates,
  initialTeams,
  teamsRef,
  disposedRef,
  resetSkillErrors,
  onGenericCreated,
}: UseWorkflowWizardDraftOptions) {
  const { t } = useI18n();
  const [step, setStep] = useState<WizardStepNumber>(1);
  const [unlockedStep, setUnlockedStep] = useState<WizardStepNumber>(1);
  const [selectedSuiteKey, setSelectedSuiteKey] =
    useState<WizardSuiteKey>("matt");
  const [draft, setDraft] = useState<WizardDraftState>({
    workflowTypeKey: "",
    enabledNodeIds: {},
    assignments: {},
    workflowName: "",
    teamName: "",
    selectedReviewNodeId: null,
    instructionOverrides: {},
    commandOverrides: {},
    isSubmitting: false,
    submitError: null,
  });
  const [generic, setGeneric] = useState({
    templateKey: templates[0]?.key ?? "",
    workflowName: "",
    teamId: (initialTeams[0]?.id ?? null) as number | null,
    error: null as string | null,
    isSubmitting: false,
  });

  const activeSuite = useMemo(
    () =>
      selectedSuiteKey === "generic"
        ? null
        : (suites.find((s) => s.key === selectedSuiteKey) ?? null),
    [selectedSuiteKey, suites],
  );
  const activeWorkflow = useMemo(
    () =>
      activeSuite?.workflows.find((w) => w.key === draft.workflowTypeKey) ??
      null,
    [activeSuite, draft.workflowTypeKey],
  );
  const enabledNodes = useMemo(
    () =>
      activeWorkflow
        ? getWizardEnabledNodes(activeWorkflow, draft.enabledNodeIds)
        : [],
    [activeWorkflow, draft.enabledNodeIds],
  );
  const selectedReviewNodeId = useMemo(
    () =>
      enabledNodes.some((n) => n.id === draft.selectedReviewNodeId)
        ? draft.selectedReviewNodeId
        : (enabledNodes[0]?.id ?? null),
    [enabledNodes, draft.selectedReviewNodeId],
  );

  const applyDraftForWorkflow = useCallback(
    (
      suite: WorkflowTemplateSuiteDescriptor,
      workflow: WorkflowTemplateSuiteWorkflow,
      currentProfiles: readonly AgentProfileRecord[],
      currentProbes: ReadonlyMap<number, AgentProfileProbeStatus>,
    ) => {
      setDraft({
        workflowTypeKey: workflow.key,
        enabledNodeIds: {},
        assignments: buildRecommendedAssignments(
          workflow.nodes,
          currentProfiles,
          currentProbes,
        ),
        workflowName: workflow.defaultWorkflowName,
        teamName: suggestUniqueTeamName(
          suite.defaultTeamName,
          teamsRef.current,
        ),
        selectedReviewNodeId: workflow.nodes[0]?.id ?? null,
        instructionOverrides: {},
        commandOverrides: {},
        isSubmitting: false,
        submitError: null,
      });
      resetSkillErrors();
      setUnlockedStep(1);
    },
    [resetSkillErrors, teamsRef],
  );

  const toggleOptionalNode = useCallback(
    (nodeId: string, enabled: boolean) => {
      if (!activeWorkflow?.nodes.find((n) => n.id === nodeId)?.optional) return;
      setDraft((curr) => ({
        ...curr,
        enabledNodeIds: { ...curr.enabledNodeIds, [nodeId]: enabled },
      }));
    },
    [activeWorkflow],
  );

  const updateNodePrompt = useCallback(
    (nodeId: string, value: string) => {
      const isScript =
        activeWorkflow?.nodes.find((n) => n.id === nodeId)?.nodeType ===
        "script";
      setDraft((curr) =>
        isScript
          ? {
              ...curr,
              commandOverrides: { ...curr.commandOverrides, [nodeId]: value },
            }
          : {
              ...curr,
              instructionOverrides: {
                ...curr.instructionOverrides,
                [nodeId]: value,
              },
            },
      );
    },
    [activeWorkflow],
  );

  const resetNodePrompt = useCallback(
    (nodeId: string) => {
      const isScript =
        activeWorkflow?.nodes.find((n) => n.id === nodeId)?.nodeType ===
        "script";
      setDraft((curr) =>
        isScript
          ? {
              ...curr,
              commandOverrides: omitWizardStringKey(
                curr.commandOverrides,
                nodeId,
              ),
            }
          : {
              ...curr,
              instructionOverrides: omitWizardStringKey(
                curr.instructionOverrides,
                nodeId,
              ),
            },
      );
    },
    [activeWorkflow],
  );

  const submitGenericWorkflow = useCallback(async (): Promise<boolean> => {
    if (!generic.templateKey || generic.teamId === null) return false;
    setGeneric((curr) => ({ ...curr, isSubmitting: true, error: null }));
    try {
      const created = await createWorkflowFromTemplate({
        templateKey: generic.templateKey,
        name: generic.workflowName.trim() || null,
        defaultTeamId: generic.teamId,
      });
      if (disposedRef.current) return false;
      onGenericCreated(created);
      return true;
    } catch (error: unknown) {
      if (!disposedRef.current) {
        setGeneric((curr) => ({
          ...curr,
          error: getCommandErrorMessage(error, t),
        }));
      }
      return false;
    } finally {
      if (!disposedRef.current) {
        setGeneric((curr) => ({ ...curr, isSubmitting: false }));
      }
    }
  }, [
    disposedRef,
    generic.teamId,
    generic.templateKey,
    generic.workflowName,
    onGenericCreated,
    t,
  ]);

  const goToStep = useCallback(
    (target: WizardStepNumber) => {
      if (target <= unlockedStep) setStep(target);
    },
    [unlockedStep],
  );

  const advanceToStep = useCallback((nextStep: WizardStepNumber) => {
    setStep(nextStep);
    setUnlockedStep((curr) => (nextStep > curr ? nextStep : curr));
  }, []);

  const goPrev = useCallback(() => {
    setStep((curr) => (curr > 1 ? ((curr - 1) as WizardStepNumber) : 1));
  }, []);

  return {
    step,
    setStep,
    unlockedStep,
    setUnlockedStep,
    selectedSuiteKey,
    setSelectedSuiteKey,
    draft,
    setDraft,
    generic,
    setGeneric,
    activeSuite,
    activeWorkflow,
    enabledNodes,
    selectedReviewNodeId,
    applyDraftForWorkflow,
    toggleOptionalNode,
    updateNodePrompt,
    resetNodePrompt,
    submitGenericWorkflow,
    goToStep,
    advanceToStep,
    goPrev,
  };
}
