import { useEffect, useMemo, useState } from "react";

import type { ConfirmDialogOptions } from "@/components/ui/confirm-dialog";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  deleteProjectLabel,
  listProjectLabels,
  type ProjectLabelRecord,
} from "../../shared/commands/label-commands";
import { useI18n } from "../../shared/i18n/i18n";
import type { ScopeFilterValue } from "../../shared/layout/scope-filter-bar";
import { toast } from "../../shared/toast";

function compareLabelsByRecency(
  left: ProjectLabelRecord,
  right: ProjectLabelRecord,
): number {
  return right.id - left.id;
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
  return [...remaining, savedLabel].sort(compareLabelsByRecency);
}

export function useStudioLabels({
  selectedProjectId,
  effectiveScopeFilter,
  confirm,
}: {
  selectedProjectId: number | null;
  effectiveScopeFilter: ScopeFilterValue;
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
}) {
  const { messages, t } = useI18n();
  const [projectLabels, setProjectLabels] = useState<ProjectLabelRecord[]>([]);
  const [globalLabels, setGlobalLabels] = useState<ProjectLabelRecord[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadedProjectId, setLoadedProjectId] = useState<number | null>(
    selectedProjectId,
  );
  const [addLabelForm, setAddLabelForm] = useState<{
    projectId: number | null;
  } | null>(null);
  const [editingLabel, setEditingLabel] = useState<{
    contextProjectId: number | null;
    label: ProjectLabelRecord;
  } | null>(null);
  const [deletingLabelId, setDeletingLabelId] = useState<number | null>(null);

  useEffect(() => {
    let isMounted = true;
    const projectRequest =
      selectedProjectId === null
        ? Promise.resolve({ labels: [] as ProjectLabelRecord[] })
        : listProjectLabels({ scope: "project", projectId: selectedProjectId });

    void Promise.all([
      projectRequest,
      listProjectLabels({ scope: "global", projectId: null }),
    ])
      .then(([projectResponse, globalResponse]) => {
        if (!isMounted) return;
        setProjectLabels(projectResponse.labels);
        setGlobalLabels(globalResponse.labels);
        setErrorMessage(null);
        setLoadedProjectId(selectedProjectId);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (!isMounted) return;
        setProjectLabels([]);
        setGlobalLabels([]);
        setErrorMessage(getCommandErrorMessage(error, t));
        setLoadedProjectId(selectedProjectId);
        setLoadState("error");
      });

    return () => {
      isMounted = false;
    };
  }, [selectedProjectId, t]);

  const isCurrent = loadedProjectId === selectedProjectId;
  const currentProjectLabels = useMemo(
    () => (isCurrent ? projectLabels : []),
    [isCurrent, projectLabels],
  );
  const currentGlobalLabels = useMemo(
    () => (isCurrent ? globalLabels : []),
    [isCurrent, globalLabels],
  );
  const filteredLabels = useMemo(() => {
    const merged = [
      ...[...currentProjectLabels].sort(compareLabelsByRecency),
      ...[...currentGlobalLabels].sort(compareLabelsByRecency),
    ];
    return effectiveScopeFilter === "all"
      ? merged
      : merged.filter((item) => item.scope === effectiveScopeFilter);
  }, [currentProjectLabels, currentGlobalLabels, effectiveScopeFilter]);

  function handleLabelSaved(savedLabel: ProjectLabelRecord) {
    setProjectLabels((current) => {
      const remaining = removeLabel(current, savedLabel.id);
      if (savedLabel.scope !== "project") return remaining;
      return mergeLabel(remaining, savedLabel);
    });
    setGlobalLabels((current) => {
      const remaining = removeLabel(current, savedLabel.id);
      if (savedLabel.scope !== "global") return remaining;
      return mergeLabel(remaining, savedLabel);
    });
    setAddLabelForm(null);
    setEditingLabel(null);
  }

  async function handleDeleteLabel(label: ProjectLabelRecord) {
    const isConfirmed = await confirm({
      message: messages.settings.deleteConfirm(label.name),
      confirmVariant: "destructive",
    });
    if (!isConfirmed) return;

    setErrorMessage(null);
    setDeletingLabelId(label.id);
    try {
      await deleteProjectLabel({ id: label.id });
      setProjectLabels((current) => removeLabel(current, label.id));
      setGlobalLabels((current) => removeLabel(current, label.id));
      setEditingLabel((current) =>
        current?.label.id === label.id ? null : current,
      );
      toast.success(messages.toast.deleteSuccess);
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setDeletingLabelId(null);
    }
  }

  return {
    filteredLabels,
    currentProjectLabels,
    labelsLoadState: isCurrent ? loadState : "loading",
    labelsErrorMessage: isCurrent ? errorMessage : null,
    currentAddLabelForm:
      addLabelForm?.projectId === selectedProjectId ? addLabelForm : null,
    currentEditingLabel:
      editingLabel?.contextProjectId === selectedProjectId
        ? editingLabel
        : null,
    deletingLabelId,
    setAddLabelForm,
    setEditingLabel,
    handleLabelSaved,
    handleDeleteLabel,
  };
}
