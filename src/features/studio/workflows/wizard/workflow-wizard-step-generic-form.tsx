import type { ReactElement } from "react";

import {
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import type { WorkflowTemplateDescriptor } from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";

export interface WorkflowWizardStepGenericFormProps {
  templates: readonly WorkflowTemplateDescriptor[];
  teams: readonly AgentTeamRecord[];
  genericTemplateKey: string;
  genericWorkflowName: string;
  genericTeamId: number | null;
  genericError: string | null;
  isSubmittingGeneric: boolean;
  onSelectGenericTemplate: (templateKey: string) => void;
  onChangeGenericWorkflowName: (workflowName: string) => void;
  onChangeGenericTeamId: (teamId: number | null) => void;
}

export function WorkflowWizardStepGenericForm({
  templates,
  teams,
  genericTemplateKey,
  genericWorkflowName,
  genericTeamId,
  genericError,
  isSubmittingGeneric,
  onSelectGenericTemplate,
  onChangeGenericWorkflowName,
  onChangeGenericTeamId,
}: WorkflowWizardStepGenericFormProps): ReactElement {
  const { t } = useI18n();

  const templateOptions =
    templates.length > 0
      ? templates.map((tpl) => ({
          key: tpl.key,
          name: tpl.name,
          description: tpl.description,
        }))
      : [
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

  const selectedTeam = teams.find((team) => team.id === genericTeamId) ?? null;

  return (
    <section className="grid gap-4 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
      <div className="grid gap-1.5">
        <Label id="wizard-generic-tpl-label">
          {t("studio.workflows.createTemplateLabel")}
        </Label>
        <div
          role="radiogroup"
          aria-labelledby="wizard-generic-tpl-label"
          className="studio-wf-tpl-grid"
        >
          {templateOptions.map((tpl) => {
            const isSelected = tpl.key === genericTemplateKey;
            return (
              <button
                key={tpl.key}
                type="button"
                role="radio"
                aria-checked={isSelected}
                disabled={isSubmittingGeneric}
                onClick={() => onSelectGenericTemplate(tpl.key)}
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

      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="wizard-generic-wf-name">
            {t("studio.workflows.createNameLabel")}
          </Label>
          <Input
            id="wizard-generic-wf-name"
            value={genericWorkflowName}
            placeholder={t("studio.workflows.createNamePlaceholder")}
            disabled={isSubmittingGeneric}
            onChange={(event) =>
              onChangeGenericWorkflowName(event.target.value)
            }
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="wizard-generic-team">
            {t("studio.workflows.createTeamLabel")}
          </Label>
          <Select
            value={genericTeamId === null ? "" : String(genericTeamId)}
            disabled={isSubmittingGeneric || teams.length === 0}
            onValueChange={(nextValue) =>
              onChangeGenericTeamId(Number(nextValue))
            }
          >
            <SelectTrigger
              id="wizard-generic-team"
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
          {teams.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.workflows.wizard.genericNoTeamsHint")}
            </p>
          ) : null}
        </div>
      </div>

      {genericError ? (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {genericError}
        </p>
      ) : null}
    </section>
  );
}
