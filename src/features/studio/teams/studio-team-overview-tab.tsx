import type { ReactElement } from "react";

import {
  Checkbox,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioMarkdownEditor } from "../components/studio-markdown-editor";
import type { TeamDraft } from "./team-draft-utils";

const UNASSIGNED_LEADER_VALUE = "__none__";

interface StudioTeamOverviewTabProps {
  draft: TeamDraft;
  boundWorkflows: readonly WorkflowDefinitionRecord[];
  onChangeName: (name: string) => void;
  onChangeDescription: (description: string) => void;
  onToggleEnableLeader: (enabled: boolean) => void;
  onChangeLeaderMember: (leaderClientKey: string | null) => void;
  onChangeMaxDispatchRounds: (rounds: number) => void;
  onOpenWorkflow: (workflowId: number) => void;
}

export function StudioTeamOverviewTab({
  draft,
  boundWorkflows,
  onChangeName,
  onChangeDescription,
  onToggleEnableLeader,
  onChangeLeaderMember,
  onChangeMaxDispatchRounds,
  onOpenWorkflow,
}: StudioTeamOverviewTabProps): ReactElement {
  const { t } = useI18n();

  const selectedLeaderMember = draft.leaderClientKey
    ? draft.members.find((m) => m.clientKey === draft.leaderClientKey)
    : undefined;

  const selectedLeaderValue = selectedLeaderMember
    ? selectedLeaderMember.clientKey
    : UNASSIGNED_LEADER_VALUE;

  const selectedLeaderName = selectedLeaderMember
    ? selectedLeaderMember.name || t("studio.teams.untitledMember")
    : t("studio.teams.leaderUnassigned");

  return (
    <div className="grid gap-3.5">
      <div className="studio-card">
        <div className="studio-card__head">
          <span>{t("studio.teams.overviewBasicTitle")}</span>
        </div>
        <div className="studio-card__body">
          <div className="grid max-w-sm gap-1.5">
            <Label htmlFor="studio-team-name-input">
              {t("studio.teams.teamNameLabel")}
            </Label>
            <Input
              id="studio-team-name-input"
              value={draft.name}
              onChange={(event) => onChangeName(event.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label>{t("studio.teams.teamDescLabel")}</Label>
            <StudioMarkdownEditor
              ariaLabel={t("studio.teams.teamDescLabel")}
              placeholder={t("studio.teams.teamDescPlaceholder")}
              value={draft.description}
              rows={9}
              onChange={onChangeDescription}
            />
          </div>
        </div>
      </div>

      <div className="studio-card">
        <div className="studio-card__head">
          <span>{t("studio.teams.overviewDispatchTitle")}</span>
        </div>
        <div className="studio-card__body">
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <Checkbox
              checked={draft.enableLeader}
              onCheckedChange={(checked) =>
                onToggleEnableLeader(checked === true)
              }
            />
            <span>{t("studio.teams.enableLeaderLabel")}</span>
          </label>

          {draft.enableLeader ? (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_180px]">
              <div className="grid gap-1.5">
                <Label htmlFor="studio-team-leader-select">
                  {t("studio.teams.leaderMemberLabel")}
                </Label>
                <Select
                  value={selectedLeaderValue}
                  onValueChange={(nextValue) =>
                    onChangeLeaderMember(
                      nextValue === UNASSIGNED_LEADER_VALUE ? null : nextValue,
                    )
                  }
                >
                  <SelectTrigger
                    id="studio-team-leader-select"
                    aria-label={t("studio.teams.leaderMemberLabel")}
                    className="w-full"
                  >
                    <SelectValue>{selectedLeaderName}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={UNASSIGNED_LEADER_VALUE}>
                      {t("studio.teams.leaderUnassigned")}
                    </SelectItem>
                    {draft.members.map((member) => (
                      <SelectItem
                        key={member.clientKey}
                        value={member.clientKey}
                      >
                        {member.name || t("studio.teams.untitledMember")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="studio-team-rounds-input">
                  {t("studio.teams.maxDispatchRoundsLabel")}
                </Label>
                <Input
                  id="studio-team-rounds-input"
                  type="number"
                  min={1}
                  className="font-mono"
                  value={
                    draft.maxDispatchRounds > 0
                      ? String(draft.maxDispatchRounds)
                      : ""
                  }
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    onChangeMaxDispatchRounds(
                      Number.isNaN(parsed) ? 0 : parsed,
                    );
                  }}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="studio-card">
        <div className="studio-card__head">
          <span>
            {t("studio.teams.boundWorkflowsTitle", {
              count: boundWorkflows.length,
            })}
          </span>
        </div>
        <div className="studio-card__body">
          {boundWorkflows.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.teams.noBoundWorkflows")}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {boundWorkflows.map((workflow) => (
                <button
                  key={workflow.id}
                  type="button"
                  className="studio-team-chip"
                  onClick={() => onOpenWorkflow(workflow.id)}
                >
                  {`${workflow.name} →`}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
