import { useMemo, useState, type FormEvent, type ReactElement } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import type { WorkflowTemplateDescriptor } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";

interface StudioWorkflowCreateDialogProps {
  open: boolean;
  templates: readonly WorkflowTemplateDescriptor[];
  teams: readonly AgentTeamRecord[];
  onClose: () => void;
  onCreate: (input: {
    templateKey: string;
    name: string;
    defaultTeamId: number;
  }) => Promise<unknown>;
}

export function StudioWorkflowCreateDialog({
  open,
  templates,
  teams,
  onClose,
  onCreate,
}: StudioWorkflowCreateDialogProps): ReactElement {
  const { t } = useI18n();
  const [isCreating, setIsCreating] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isCreating) {
          onClose();
        }
      }}
    >
      <DialogContent
        aria-label={t("studio.workflows.createDialogTitle")}
        className="sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.workflows.createDialogTitle")}</DialogTitle>
        </DialogHeader>

        {open ? (
          <StudioWorkflowCreateForm
            templates={templates}
            teams={teams}
            isCreating={isCreating}
            setIsCreating={setIsCreating}
            onClose={onClose}
            onCreate={onCreate}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

interface StudioWorkflowCreateFormProps {
  templates: readonly WorkflowTemplateDescriptor[];
  teams: readonly AgentTeamRecord[];
  isCreating: boolean;
  setIsCreating: (creating: boolean) => void;
  onClose: () => void;
  onCreate: (input: {
    templateKey: string;
    name: string;
    defaultTeamId: number;
  }) => Promise<unknown>;
}

function StudioWorkflowCreateForm({
  templates,
  teams,
  isCreating,
  setIsCreating,
  onClose,
  onCreate,
}: StudioWorkflowCreateFormProps): ReactElement {
  const { t } = useI18n();
  const templateOptions = useMemo(() => {
    if (templates.length > 0) {
      return templates.map((tpl) => ({
        key: tpl.key,
        name: tpl.name,
        description: tpl.description,
      }));
    }
    return [
      {
        key: "fullstack",
        name: t("studio.workflows.templateFullstackName"),
        description: t("studio.workflows.templateFullstackDesc"),
      },
      {
        key: "bugfix",
        name: t("studio.workflows.templateBugfixName"),
        description: t("studio.workflows.templateBugfixDesc"),
      },
      {
        key: "single",
        name: t("studio.workflows.templateSingleName"),
        description: t("studio.workflows.templateSingleDesc"),
      },
      {
        key: "blank",
        name: t("studio.workflows.templateBlankName"),
        description: t("studio.workflows.templateBlankDesc"),
      },
    ];
  }, [t, templates]);

  const defaultTeam = teams.find((team) => team.isDefault) ?? teams[0] ?? null;

  const [templateKey, setTemplateKey] = useState<string>(
    templateOptions[0].key,
  );
  const [name, setName] = useState("");
  const [teamId, setTeamId] = useState<string | null>(
    defaultTeam ? String(defaultTeam.id) : null,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectedTeam = teams.find((team) => String(team.id) === teamId) ?? null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selectedTeam || isCreating) {
      return;
    }
    setIsCreating(true);
    setErrorMessage(null);
    try {
      await onCreate({
        templateKey,
        name: name.trim(),
        defaultTeamId: selectedTeam.id,
      });
      onClose();
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsCreating(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="grid gap-3.5"
    >
      <div className="grid gap-1.5">
        <Label id="studio-wf-create-tpl-label">
          {t("studio.workflows.createTemplateLabel")}
        </Label>
        <div
          role="radiogroup"
          aria-labelledby="studio-wf-create-tpl-label"
          className="studio-wf-tpl-grid"
        >
          {templateOptions.map((tpl) => {
            const isSelected = tpl.key === templateKey;
            return (
              <button
                key={tpl.key}
                type="button"
                role="radio"
                aria-checked={isSelected}
                disabled={isCreating}
                onClick={() => setTemplateKey(tpl.key)}
                className={cn(
                  "studio-wf-tpl-card",
                  isSelected && "studio-wf-tpl-card--selected",
                )}
              >
                <span className="text-[13px] font-semibold">{tpl.name}</span>
                <span className="line-clamp-2 text-[11.5px] text-muted-foreground">
                  {tpl.description}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="studio-wf-create-name">
          {t("studio.workflows.createNameLabel")}
        </Label>
        <Input
          id="studio-wf-create-name"
          value={name}
          placeholder={t("studio.workflows.createNamePlaceholder")}
          disabled={isCreating}
          onChange={(event) => {
            setName(event.target.value);
            setErrorMessage(null);
          }}
        />
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="studio-wf-create-team">
          {t("studio.workflows.createTeamLabel")}
        </Label>
        <Select
          value={teamId ?? ""}
          disabled={isCreating || teams.length === 0}
          onValueChange={(nextValue) => {
            setTeamId(nextValue);
            setErrorMessage(null);
          }}
        >
          <SelectTrigger
            id="studio-wf-create-team"
            aria-label={t("studio.workflows.createTeamLabel")}
            className="w-full"
          >
            <SelectValue>
              {selectedTeam
                ? selectedTeam.name
                : t("studio.workflows.noAvailableTeams")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {teams.map((team) => (
              <SelectItem key={team.id} value={String(team.id)}>
                {team.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={isCreating}
          onClick={onClose}
        >
          {t("studio.workflows.createCancel")}
        </Button>
        <Button type="submit" disabled={isCreating || !selectedTeam}>
          {isCreating
            ? t("studio.workflows.creating")
            : t("studio.workflows.createSubmit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
