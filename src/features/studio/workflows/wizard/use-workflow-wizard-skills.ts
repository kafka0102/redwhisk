import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useState, type RefObject } from "react";

import {
  listAgentSkills,
  refreshAgentSkills,
} from "../../../../shared/agent-skills/agent-skill-commands";
import {
  installSkillFromGit,
  installSkillFromZip,
  listSavedAgentSkills,
  saveSavedAgentSkill,
  type InstallSkillResult,
  type SavedAgentSkillPath,
  type SavedAgentSkillRecord,
} from "../../../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import { useI18n } from "../../../../shared/i18n/i18n";
import { upsertWizardRecordById } from "./use-workflow-wizard-agents";
import {
  buildLocalCandidatesForSkill,
  type WizardLocalCandidate,
  type WizardSkillEvaluation,
} from "./workflow-wizard-utils";

const SKILL_ARCHIVE_FILTERS = [
  { name: "Skill Archive", extensions: ["zip", "skill"] },
];

export function omitWizardStringKey(
  record: Readonly<Record<string, string>>,
  key: string,
): Record<string, string> {
  const next = { ...record };
  delete next[key];
  return next;
}

interface UseWorkflowWizardSkillsOptions {
  disposedRef: RefObject<boolean>;
  skillItemsRef: RefObject<WizardSkillEvaluation["items"]>;
}

export function useWorkflowWizardSkills({
  disposedRef,
  skillItemsRef,
}: UseWorkflowWizardSkillsOptions) {
  const { t } = useI18n();
  const [savedSkills, setSavedSkills] = useState<SavedAgentSkillRecord[]>([]);
  const [skillUi, setSkillUi] = useState({
    errors: {} as Record<string, string>,
    busy: {} as Record<string, boolean>,
    isBatchImporting: false,
  });

  const resetSkillErrors = useCallback(() => {
    setSkillUi((curr) => ({ ...curr, errors: {} }));
  }, []);

  const runSkillAction = useCallback(
    async <T>(
      skillName: string,
      fallback: T,
      action: (skillKey: string) => Promise<T>,
    ): Promise<T> => {
      const skillKey = skillName.trim().toLowerCase();
      setSkillUi((curr) => ({
        ...curr,
        busy: { ...curr.busy, [skillKey]: true },
      }));
      try {
        return await action(skillKey);
      } catch (error: unknown) {
        if (!disposedRef.current) {
          setSkillUi((curr) => ({
            ...curr,
            errors: {
              ...curr.errors,
              [skillKey]: getCommandErrorMessage(error, t),
            },
          }));
        }
        return fallback;
      } finally {
        if (!disposedRef.current) {
          setSkillUi((curr) => ({
            ...curr,
            busy: { ...curr.busy, [skillKey]: false },
          }));
        }
      }
    },
    [disposedRef, t],
  );

  const applyInstalledResult = useCallback(
    (skillKey: string, result: InstallSkillResult): boolean => {
      if (result.skill) {
        const installed = result.skill;
        setSavedSkills((curr) => upsertWizardRecordById(curr, installed));
        setSkillUi((curr) => ({
          ...curr,
          errors: omitWizardStringKey(curr.errors, skillKey),
        }));
        return true;
      }
      setSkillUi((curr) => ({
        ...curr,
        errors: {
          ...curr.errors,
          [skillKey]:
            result.message ?? t("studio.workflows.wizard.skillInstallNoRecord"),
        },
      }));
      return false;
    },
    [t],
  );

  const importSkillFromGit = useCallback(
    (skillName: string, sourceUrl: string) =>
      runSkillAction(skillName, false, async (skillKey) => {
        const result = await installSkillFromGit({
          sourceUrl,
          conflictPolicy: "overwrite",
        });
        return disposedRef.current
          ? false
          : applyInstalledResult(skillKey, result);
      }),
    [applyInstalledResult, disposedRef, runSkillAction],
  );

  const importAllUnreadySkillsFromGit = useCallback(async () => {
    const targets = skillItemsRef.current.filter(
      (item) => item.status !== "ready" && item.gitUrl.trim().length > 0,
    );
    setSkillUi((curr) => ({ ...curr, isBatchImporting: true }));
    let allOk = true;
    try {
      for (const item of targets) {
        if (!(await importSkillFromGit(item.skillName, item.gitUrl))) {
          allOk = false;
        }
      }
      return allOk;
    } finally {
      if (!disposedRef.current) {
        setSkillUi((curr) => ({ ...curr, isBatchImporting: false }));
      }
    }
  }, [disposedRef, importSkillFromGit, skillItemsRef]);

  const importSkillFromZip = useCallback(
    async (skillName: string): Promise<boolean> => {
      const selected = await open({
        multiple: false,
        filters: SKILL_ARCHIVE_FILTERS,
      });
      if (disposedRef.current) return false;
      if (typeof selected !== "string") return false;
      return runSkillAction(skillName, false, async (skillKey) => {
        const result = await installSkillFromZip({
          zipPath: selected,
          conflictPolicy: "overwrite",
        });
        return disposedRef.current
          ? false
          : applyInstalledResult(skillKey, result);
      });
    },
    [applyInstalledResult, disposedRef, runSkillAction],
  );

  const scanLocalSkillsForPrompt = useCallback(
    (skillName: string) =>
      runSkillAction<WizardLocalCandidate | null>(
        skillName,
        null,
        async (skillKey) => {
          await refreshAgentSkills({});
          const response = await listAgentSkills({});
          if (disposedRef.current) return null;
          setSkillUi((curr) => ({
            ...curr,
            errors: omitWizardStringKey(curr.errors, skillKey),
          }));
          return buildLocalCandidatesForSkill(skillName, response.skills);
        },
      ),
    [disposedRef, runSkillAction],
  );

  const importLocalSkillRef = useCallback(
    (skillName: string, skillPaths: SavedAgentSkillPath[]) =>
      runSkillAction(skillName, false, async (skillKey) => {
        await saveSavedAgentSkill({
          name: skillName,
          scope: "global",
          projectId: null,
          skillPaths,
        });
        const refreshed = await listSavedAgentSkills({
          scope: "global",
          projectId: null,
        });
        if (disposedRef.current) return false;
        setSavedSkills(refreshed.skills);
        setSkillUi((curr) => ({
          ...curr,
          errors: omitWizardStringKey(curr.errors, skillKey),
        }));
        return true;
      }),
    [disposedRef, runSkillAction],
  );

  return {
    savedSkills,
    setSavedSkills,
    skillErrors: skillUi.errors,
    busySkillKeys: skillUi.busy,
    isBatchImportingSkills: skillUi.isBatchImporting,
    resetSkillErrors,
    importSkillFromGit,
    importAllUnreadySkillsFromGit,
    importSkillFromZip,
    scanLocalSkillsForPrompt,
    importLocalSkillRef,
  };
}
