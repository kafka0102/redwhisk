import { useEffect, useMemo, useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { Label } from "../../components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  listWorkflowDefinitions,
  type WorkflowDefinitionRecord,
} from "../../shared/commands/workflow-commands";
import {
  type ProjectWorktreeLocation,
  type UpdateProjectSettingsInput,
  updateProjectSettings,
  validateProjectRepoPath,
} from "../project/project-commands";
import { ProjectDetailsForm } from "../project/project-details-form";
import {
  detectWorktreeSetupCommand,
  initialWorktreeSetupCommand,
} from "../project/worktree-setup-command";
import type { ProjectSummary } from "../../app/app";
import { useI18n } from "../../shared/i18n/i18n";
import type { I18nMessages } from "../../shared/i18n/messages";

interface GeneralSettingsPanelProps {
  projectId: number;
  projectName: string;
  projectPath: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  defaultWorkflowId?: number | null;
  onProjectUpdated?: (project: ProjectSummary) => void;
}

interface GeneralSettingsFormProps {
  messages: I18nMessages;
  onSave: (input: GeneralSettingsSaveInput) => Promise<void>;
  projectName: string;
  projectPath: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  defaultWorkflowId: number | null;
  workflows: WorkflowDefinitionRecord[];
}

type GeneralSettingsSaveInput = Pick<
  UpdateProjectSettingsInput,
  | "name"
  | "repoPath"
  | "worktreeLocation"
  | "worktreeSetupCommand"
  | "defaultWorkflowId"
>;

const UNBOUND_WORKFLOW_VALUE = "__unbound__";

export function GeneralSettingsPanel({
  projectId,
  projectName,
  projectPath,
  worktreeLocation,
  worktreeSetupCommand,
  defaultWorkflowId = null,
  onProjectUpdated,
}: GeneralSettingsPanelProps) {
  const { messages } = useI18n();
  const [workflows, setWorkflows] = useState<WorkflowDefinitionRecord[]>([]);

  useEffect(() => {
    let cancelled = false;
    void listWorkflowDefinitions()
      .then((response) => {
        if (!cancelled) {
          setWorkflows(response?.workflows ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWorkflows([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function handleGeneralSettingsSave(input: GeneralSettingsSaveInput) {
    const updatedProject = await updateProjectSettings({
      projectId,
      name: input.name,
      repoPath: input.repoPath,
      worktreeLocation: input.worktreeLocation,
      worktreeSetupCommand: input.worktreeSetupCommand,
      defaultWorkflowId: input.defaultWorkflowId,
    });
    onProjectUpdated?.({
      id: updatedProject.id,
      name: updatedProject.name,
      path: updatedProject.repoPath,
      worktreeLocation: updatedProject.worktreeLocation ?? "repo_sibling",
      worktreeSetupCommand: updatedProject.worktreeSetupCommand ?? "",
      recentOpenedAt: `Opened ${new Date(updatedProject.lastOpenedAt).toLocaleString()}`,
      status: "available",
      hiddenInAll: updatedProject.hiddenInAll,
      pinnedAt: updatedProject.pinnedAt,
      lastIssueActivityAt: updatedProject.lastIssueActivityAt,
      defaultWorkflowId: updatedProject.defaultWorkflowId ?? null,
      createdAt: updatedProject.createdAt,
    });
  }

  return (
    <GeneralSettingsForm
      key={`${projectId}:${projectName}:${projectPath}:${worktreeLocation}:${worktreeSetupCommand}:${defaultWorkflowId ?? "none"}`}
      messages={messages}
      onSave={handleGeneralSettingsSave}
      projectName={projectName}
      projectPath={projectPath}
      worktreeLocation={worktreeLocation}
      worktreeSetupCommand={worktreeSetupCommand}
      defaultWorkflowId={defaultWorkflowId ?? null}
      workflows={workflows}
    />
  );
}

function GeneralSettingsForm({
  messages,
  onSave,
  projectName,
  projectPath,
  worktreeLocation,
  worktreeSetupCommand,
  defaultWorkflowId,
  workflows,
}: GeneralSettingsFormProps) {
  const { t } = useI18n();
  const [projectNameValue, setProjectNameValue] = useState(projectName);
  const [projectPathValue, setProjectPathValue] = useState(projectPath);
  const [worktreeLocationValue, setWorktreeLocationValue] =
    useState<ProjectWorktreeLocation>(worktreeLocation);
  const [worktreeSetupCommandValue, setWorktreeSetupCommandValue] = useState(
    () => initialWorktreeSetupCommand(worktreeSetupCommand, projectPath),
  );
  const [defaultWorkflowIdValue, setDefaultWorkflowIdValue] = useState<
    number | null
  >(defaultWorkflowId);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isChoosingRepoPath, setIsChoosingRepoPath] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const trimmedProjectName = projectNameValue.trim();
  const trimmedProjectPath = projectPathValue.trim();
  const workflowOptions = useMemo(
    () => [
      {
        value: UNBOUND_WORKFLOW_VALUE,
        label: t("settings.defaultWorkflowUnbound"),
      },
      ...workflows.map((workflow) => ({
        value: String(workflow.id),
        label: workflow.name,
      })),
    ],
    [t, workflows],
  );
  const isDirty =
    trimmedProjectName !== projectName ||
    trimmedProjectPath !== projectPath ||
    worktreeLocationValue !== worktreeLocation ||
    worktreeSetupCommandValue !== worktreeSetupCommand ||
    defaultWorkflowIdValue !== defaultWorkflowId;
  const isSaveDisabled =
    isSaving ||
    isChoosingRepoPath ||
    trimmedProjectName.length === 0 ||
    trimmedProjectPath.length === 0 ||
    !isDirty;

  async function handleChooseRepoPath() {
    setErrorMessage(null);
    setIsChoosingRepoPath(true);

    try {
      const selectedPath = await open({
        directory: true,
        multiple: false,
        title: messages.projectHome.selectGitRepository,
      });

      if (typeof selectedPath !== "string") {
        return;
      }

      const validatedPath = await validateProjectRepoPath({
        repoPath: selectedPath,
      });
      const currentDetectedCommand =
        detectWorktreeSetupCommand(projectPathValue);
      const nextDetectedCommand = detectWorktreeSetupCommand(
        validatedPath.repoPath,
      );
      setProjectPathValue(validatedPath.repoPath);
      if (
        worktreeSetupCommandValue.trim().length === 0 ||
        worktreeSetupCommandValue === currentDetectedCommand
      ) {
        setWorktreeSetupCommandValue(nextDetectedCommand ?? "");
      }
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsChoosingRepoPath(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaveDisabled) {
      return;
    }

    setErrorMessage(null);
    setIsSaving(true);

    try {
      await onSave({
        name: trimmedProjectName,
        repoPath: trimmedProjectPath,
        worktreeLocation: worktreeLocationValue,
        worktreeSetupCommand: worktreeSetupCommandValue.trim(),
        defaultWorkflowId: defaultWorkflowIdValue,
      });
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <ProjectDetailsForm
      ariaStatusLabel={`${messages.settings.general} ${messages.settings.status}`}
      chooseFolderLabel={messages.projectHome.chooseFolder}
      className="settings-card settings-general-card"
      errorMessage={errorMessage}
      isChoosingRepoPath={isChoosingRepoPath}
      isSubmitting={isSaving}
      onChooseRepoPath={handleChooseRepoPath}
      onNameChange={setProjectNameValue}
      onSubmit={handleSubmit}
      onWorktreeLocationChange={setWorktreeLocationValue}
      onWorktreeSetupCommandChange={setWorktreeSetupCommandValue}
      projectName={projectNameValue}
      projectNameLabel={messages.settings.projectName}
      repoPath={projectPathValue}
      repoPathLabel={messages.settings.repositoryPath}
      submitDisabled={isSaveDisabled}
      submitLabel={messages.settings.save}
      submittingLabel={messages.settings.saving}
      worktreeLocation={worktreeLocationValue}
      worktreeLocationLabel={messages.settings.worktreePath}
      afterWorktreeLocation={
        <div className="grid gap-1.5">
          <Label
            htmlFor="project-default-workflow"
            className="text-xs text-muted-foreground"
          >
            {t("settings.defaultWorkflow")}
          </Label>
          <Select
            items={workflowOptions}
            value={
              defaultWorkflowIdValue === null
                ? UNBOUND_WORKFLOW_VALUE
                : String(defaultWorkflowIdValue)
            }
            onValueChange={(value) =>
              setDefaultWorkflowIdValue(
                value === UNBOUND_WORKFLOW_VALUE ? null : Number(value),
              )
            }
          >
            <SelectTrigger
              id="project-default-workflow"
              aria-label={t("settings.defaultWorkflow")}
              className="w-full"
              disabled={isSaving || isChoosingRepoPath}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {workflowOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      }
      worktreeSetupCommand={worktreeSetupCommandValue}
      worktreeSetupCommandHint={t("settings.worktreeSetupWorktreeIncludeHint")}
      worktreeSetupCommandHintLabel={t("settings.worktreeSetupHelpLabel")}
      worktreeSetupCommandLabel={messages.settings.worktreeSetupAfterCreation}
      worktreeSetupCommandPlaceholder={
        messages.createProject.worktreeSetupPlaceholder
      }
    />
  );
}
