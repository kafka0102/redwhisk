import { useEffect, useMemo, useState } from "react";

import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { mergeSkill, removeSkill } from "./project-settings-list-helpers";
import {
  deleteSavedAgentSkill,
  listSavedAgentSkills,
  reconcileSavedAgentSkills,
  refreshAgentSkills,
  type SavedAgentSkillRecord,
} from "./settings-commands";
import type { SettingsScopeFilter } from "./unified-settings-types";

export interface UnifiedConfirmFn {
  (options: {
    message: string;
    confirmVariant?: "default" | "destructive";
  }): Promise<boolean>;
}

export function useUnifiedSkills({
  selectedProjectId,
  activeSection,
  effectiveScopeFilter,
  confirm,
}: {
  selectedProjectId: number | null;
  activeSection: string;
  effectiveScopeFilter: SettingsScopeFilter;
  confirm: UnifiedConfirmFn;
}) {
  const { messages, t } = useI18n();
  const [projectSkills, setProjectSkills] = useState<SavedAgentSkillRecord[]>(
    [],
  );
  const [globalSkills, setGlobalSkills] = useState<SavedAgentSkillRecord[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadedProjectId, setLoadedProjectId] = useState<number | null>(
    selectedProjectId,
  );
  const [addSkillForm, setAddSkillForm] = useState<{
    projectId: number | null;
  } | null>(null);
  const [editingSkill, setEditingSkill] = useState<{
    contextProjectId: number | null;
    skill: SavedAgentSkillRecord;
  } | null>(null);
  const [deletingSkillId, setDeletingSkillId] = useState<number | null>(null);
  const [isRefreshingSkills, setIsRefreshingSkills] = useState(false);

  useEffect(() => {
    let isMounted = true;
    const projectRequest =
      selectedProjectId === null
        ? Promise.resolve({ skills: [] as SavedAgentSkillRecord[] })
        : listSavedAgentSkills({
            scope: "project",
            projectId: selectedProjectId,
          });

    void Promise.all([
      projectRequest,
      listSavedAgentSkills({ scope: "global", projectId: null }),
    ])
      .then(([projectResponse, globalResponse]) => {
        if (!isMounted) return;
        setProjectSkills(projectResponse.skills);
        setGlobalSkills(globalResponse.skills);
        setErrorMessage(null);
        setLoadedProjectId(selectedProjectId);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (!isMounted) return;
        setProjectSkills([]);
        setGlobalSkills([]);
        setErrorMessage(getCommandErrorMessage(error, t));
        setLoadedProjectId(selectedProjectId);
        setLoadState("error");
      });

    return () => {
      isMounted = false;
    };
  }, [selectedProjectId, t]);

  // 进入技能页：静默对账已添加技能后重拉列表，不弹 toast。
  useEffect(() => {
    if (activeSection !== "skills") {
      return;
    }

    let isMounted = true;

    async function reconcileAndReload() {
      try {
        const reconcileTasks =
          selectedProjectId === null
            ? [reconcileSavedAgentSkills({ scope: "global", projectId: null })]
            : [
                reconcileSavedAgentSkills({
                  scope: "project",
                  projectId: selectedProjectId,
                }),
                reconcileSavedAgentSkills({ scope: "global", projectId: null }),
              ];
        await Promise.all(reconcileTasks);
        if (!isMounted) return;

        const [projectResponse, globalResponse] = await Promise.all([
          selectedProjectId === null
            ? Promise.resolve({ skills: [] as SavedAgentSkillRecord[] })
            : listSavedAgentSkills({
                scope: "project",
                projectId: selectedProjectId,
              }),
          listSavedAgentSkills({ scope: "global", projectId: null }),
        ]);
        if (!isMounted) return;

        setProjectSkills(projectResponse.skills);
        setGlobalSkills(globalResponse.skills);
        setErrorMessage(null);
        setLoadedProjectId(selectedProjectId);
        setLoadState("ready");
      } catch {
        // 静默对账失败不打断页面；保留已加载列表，用户可手动刷新。
      }
    }

    void reconcileAndReload();

    return () => {
      isMounted = false;
    };
  }, [activeSection, selectedProjectId]);

  const isCurrent = loadedProjectId === selectedProjectId;
  const currentProjectSkills = useMemo(
    () => (isCurrent ? projectSkills : []),
    [isCurrent, projectSkills],
  );
  const currentGlobalSkills = useMemo(
    () => (isCurrent ? globalSkills : []),
    [isCurrent, globalSkills],
  );
  const filteredSkills = useMemo(() => {
    const merged = [...currentProjectSkills, ...currentGlobalSkills].sort(
      (left, right) => left.id - right.id,
    );
    return effectiveScopeFilter === "all"
      ? merged
      : merged.filter((item) => item.scope === effectiveScopeFilter);
  }, [currentProjectSkills, currentGlobalSkills, effectiveScopeFilter]);

  function handleSkillSaved(savedSkill: SavedAgentSkillRecord) {
    setProjectSkills((current) => {
      const remaining = removeSkill(current, savedSkill.id);
      if (savedSkill.scope !== "project") return remaining;
      return mergeSkill(remaining, savedSkill);
    });
    setGlobalSkills((current) => {
      const remaining = removeSkill(current, savedSkill.id);
      if (savedSkill.scope !== "global") return remaining;
      return mergeSkill(remaining, savedSkill);
    });
    setAddSkillForm(null);
    setEditingSkill(null);
  }

  async function handleRefreshSkills() {
    if (isRefreshingSkills) return;
    setIsRefreshingSkills(true);
    try {
      const result = await refreshAgentSkills({ projectId: selectedProjectId });
      const [projectResponse, globalResponse] = await Promise.all([
        selectedProjectId === null
          ? Promise.resolve({ skills: [] as SavedAgentSkillRecord[] })
          : listSavedAgentSkills({
              scope: "project",
              projectId: selectedProjectId,
            }),
        listSavedAgentSkills({ scope: "global", projectId: null }),
      ]);
      setProjectSkills(projectResponse.skills);
      setGlobalSkills(globalResponse.skills);
      setErrorMessage(null);
      setLoadedProjectId(selectedProjectId);
      setLoadState("ready");

      if (result.changedCount >= 1) {
        toast.success(
          messages.settings.skillsRefreshedWithChanges(result.changedCount),
        );
      } else {
        toast.success(messages.settings.skillsRefreshed);
      }
    } catch (error: unknown) {
      toast.error(getCommandErrorMessage(error, t));
    } finally {
      setIsRefreshingSkills(false);
    }
  }

  async function handleDeleteSkill(skill: SavedAgentSkillRecord) {
    const isConfirmed = await confirm({
      message: messages.settings.deleteConfirm(skill.name),
      confirmVariant: "destructive",
    });
    if (!isConfirmed) return;

    setErrorMessage(null);
    setDeletingSkillId(skill.id);
    try {
      await deleteSavedAgentSkill({ id: skill.id });
      setProjectSkills((current) => removeSkill(current, skill.id));
      setGlobalSkills((current) => removeSkill(current, skill.id));
      setEditingSkill((current) =>
        current?.skill.id === skill.id ? null : current,
      );
      toast.success(messages.toast.deleteSuccess);
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setDeletingSkillId(null);
    }
  }

  return {
    filteredSkills,
    skillsLoadState: isCurrent ? loadState : "loading",
    skillsErrorMessage: isCurrent ? errorMessage : null,
    currentAddSkillForm:
      addSkillForm?.projectId === selectedProjectId ? addSkillForm : null,
    currentEditingSkill:
      editingSkill?.contextProjectId === selectedProjectId
        ? editingSkill
        : null,
    deletingSkillId,
    isRefreshingSkills,
    setAddSkillForm,
    setEditingSkill,
    handleSkillSaved,
    handleDeleteSkill,
    handleRefreshSkills,
  };
}
