import { useEffect, useMemo, useState } from "react";

import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  compareLabelsByScopeAndRecency,
  mergeLabel,
  removeLabel,
} from "./project-settings-list-helpers";
import {
  deleteProjectLabel,
  listProjectLabels,
  type ProjectLabelRecord,
} from "./settings-commands";
import type { SettingsScopeFilter } from "./unified-settings-types";
import type { UnifiedConfirmFn } from "./use-unified-agent-profiles";

export function useUnifiedLabels({
  selectedProjectId,
  effectiveScopeFilter,
  confirm,
}: {
  selectedProjectId: number | null;
  effectiveScopeFilter: SettingsScopeFilter;
  confirm: UnifiedConfirmFn;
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
    const merged = [...currentProjectLabels, ...currentGlobalLabels].sort(
      compareLabelsByScopeAndRecency,
    );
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
