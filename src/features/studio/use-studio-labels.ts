import { useCallback, useEffect, useState } from "react";

import {
  listSavedAgentSkills,
  type SavedAgentSkillRecord,
} from "../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  listProjectLabels,
  type ProjectLabelRecord,
} from "../../shared/commands/label-commands";
import {
  listWorkflowDefinitions,
  type WorkflowDefinitionRecord,
} from "../../shared/commands/workflow-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";

function compareLabelsByName(
  left: ProjectLabelRecord,
  right: ProjectLabelRecord,
): number {
  return left.name.localeCompare(right.name);
}

function removeLabel(
  currentLabels: ProjectLabelRecord[],
  labelId: number,
): ProjectLabelRecord[] {
  return currentLabels.filter((label) => label.id !== labelId);
}

function mergeLabel(
  currentLabels: ProjectLabelRecord[],
  savedLabel: ProjectLabelRecord,
): ProjectLabelRecord[] {
  const remaining = removeLabel(currentLabels, savedLabel.id);
  return [...remaining, savedLabel].sort(compareLabelsByName);
}

export function useStudioLabels() {
  const { messages, t } = useI18n();
  const [labels, setLabels] = useState<ProjectLabelRecord[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDefinitionRecord[]>([]);
  const [skills, setSkills] = useState<SavedAgentSkillRecord[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [addLabelOpen, setAddLabelOpen] = useState(false);
  const [editingLabel, setEditingLabel] = useState<ProjectLabelRecord | null>(
    null,
  );

  useEffect(() => {
    let isMounted = true;

    void Promise.all([
      listProjectLabels(),
      listWorkflowDefinitions().catch(() => ({
        workflows: [] as WorkflowDefinitionRecord[],
      })),
      listSavedAgentSkills({ scope: "global", projectId: null }).catch(() => ({
        skills: [] as SavedAgentSkillRecord[],
      })),
    ])
      .then(([labelResponse, workflowResponse, skillResponse]) => {
        if (!isMounted) return;
        setLabels([...labelResponse.labels].sort(compareLabelsByName));
        setWorkflows(workflowResponse.workflows);
        setSkills(skillResponse.skills);
        setErrorMessage(null);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (!isMounted) return;
        setLabels([]);
        setWorkflows([]);
        setSkills([]);
        setErrorMessage(getCommandErrorMessage(error, t));
        setLoadState("error");
      });

    return () => {
      isMounted = false;
    };
  }, [t]);

  const handleLabelSaved = useCallback((savedLabel: ProjectLabelRecord) => {
    setLabels((current) => mergeLabel(current, savedLabel));
    setAddLabelOpen(false);
    setEditingLabel(null);
  }, []);

  const handleLabelDeleted = useCallback(
    (labelId: number) => {
      setLabels((current) => removeLabel(current, labelId));
      setEditingLabel((current) => (current?.id === labelId ? null : current));
      toast.success(messages.toast.deleteSuccess);
    },
    [messages.toast.deleteSuccess],
  );

  return {
    labels,
    workflows,
    skills,
    labelsLoadState: loadState,
    labelsErrorMessage: errorMessage,
    addLabelOpen,
    editingLabel,
    setAddLabelOpen,
    setEditingLabel,
    handleLabelSaved,
    handleLabelDeleted,
  };
}
