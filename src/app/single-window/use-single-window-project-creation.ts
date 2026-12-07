import { open } from "@tauri-apps/plugin-dialog";
import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type { CreateProjectDialogDraft } from "../../features/project/create-project-dialog";
import {
  createProject,
  validateProjectRepoPath,
  type CreateProjectInput,
} from "../../features/project/project-commands";
import { initialWorktreeSetupCommand } from "../../features/project/worktree-setup-command";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import type { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import {
  mergeSingleWindowProject,
  toSingleWindowProjectSummary,
} from "./single-window-types";

type Translate = ReturnType<typeof useI18n>["t"];

export interface UseSingleWindowProjectCreationOptions {
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  setAnchoredProjectId: Dispatch<SetStateAction<number | null>>;
  setNoticeError: Dispatch<SetStateAction<string | null>>;
  t: Translate;
}

/** 管理单窗口工作台的目录选择校验、建项草稿弹窗与确认创建流程。 */
export function useSingleWindowProjectCreation({
  setProjects,
  setAnchoredProjectId,
  setNoticeError,
  t,
}: UseSingleWindowProjectCreationOptions) {
  const isCreatingProjectRef = useRef(false);
  const [createProjectDraft, setCreateProjectDraft] =
    useState<CreateProjectDialogDraft | null>(null);

  const handleRequestAddProject = useCallback(async () => {
    if (isCreatingProjectRef.current) {
      return;
    }

    setNoticeError(null);
    isCreatingProjectRef.current = true;
    try {
      const selectedPath = await open({
        directory: true,
        multiple: false,
        title: t("projectHome.selectGitRepository"),
      });

      if (typeof selectedPath !== "string") {
        return;
      }

      const validated = await validateProjectRepoPath({
        repoPath: selectedPath,
      });
      setCreateProjectDraft({
        name: validated.suggestedName,
        repoPath: validated.repoPath,
        suggestedName: validated.suggestedName,
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: initialWorktreeSetupCommand(
          "",
          validated.repoPath,
        ),
        host:
          validated.host === "github" || validated.host === "gitlab"
            ? validated.host
            : "none",
        completionAction: validated.completionAction,
        confirmCompletionAction: validated.confirmCompletionAction,
        existingProject: validated.existingProject ?? null,
        repoDefaultBranch: validated.repoDefaultBranch ?? null,
      });
    } catch (error: unknown) {
      setNoticeError(getCommandErrorMessage(error, t));
    } finally {
      isCreatingProjectRef.current = false;
    }
  }, [setNoticeError, t]);

  const handleCreateProjectConfirmed = useCallback(
    async (input: CreateProjectInput) => {
      const created = await createProject(input);
      const summary = toSingleWindowProjectSummary(created);
      setProjects((current) => mergeSingleWindowProject(current, summary));
      setAnchoredProjectId(summary.id);
      setCreateProjectDraft(null);
    },
    [setAnchoredProjectId, setProjects],
  );

  return {
    createProjectDraft,
    setCreateProjectDraft,
    handleRequestAddProject,
    handleCreateProjectConfirmed,
  };
}
