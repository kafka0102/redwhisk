import { Plus } from "lucide-react";
import { useState, type FormEvent, type ReactElement } from "react";

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyTitle,
  Input,
  Label,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioMarkdownEditor } from "../components/studio-markdown-editor";
import { resolveSafeAvatarColor } from "./team-draft-utils";

interface StudioTeamsListProps {
  teams: readonly AgentTeamRecord[];
  workflows: readonly WorkflowDefinitionRecord[];
  onOpenDetail: (teamId: number) => void;
  onRequestDelete: (team: AgentTeamRecord) => void;
  onCreateTeam: (name: string, description: string) => Promise<unknown>;
}

export function StudioTeamsList({
  teams,
  workflows,
  onOpenDetail,
  onRequestDelete,
  onCreateTeam,
}: StudioTeamsListProps): ReactElement {
  const { t } = useI18n();
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  function handleOpenCreate() {
    setNewName("");
    setNewDescription("");
    setCreateError(null);
    setCreateOpen(true);
  }

  async function handleSubmitCreate(event: FormEvent) {
    event.preventDefault();
    if (!newName.trim()) {
      setCreateError(t("studio.teams.createNameRequired"));
      return;
    }
    setIsCreating(true);
    setCreateError(null);
    try {
      await onCreateTeam(newName.trim(), newDescription);
      setCreateOpen(false);
    } catch (error: unknown) {
      setCreateError(getCommandErrorMessage(error, t));
    } finally {
      setIsCreating(false);
    }
  }

  return (
    <>
      <div className="studio-section__header">
        <h3>{t("studio.teams.title")}</h3>
        <Button type="button" onClick={handleOpenCreate}>
          <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
          {t("studio.teams.newTeam")}
        </Button>
      </div>

      <div className="studio-section__body">
        {teams.length === 0 ? (
          <Empty className="min-h-40 border border-border">
            <EmptyTitle>{t("studio.teams.emptyTitle")}</EmptyTitle>
          </Empty>
        ) : (
          <div className="min-w-0 overflow-x-auto rounded-[var(--radius-card)] border border-border bg-card">
            <Table
              aria-label={t("studio.teams.tableLabel")}
              className="min-w-[760px]"
            >
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>{t("studio.teams.colName")}</TableHead>
                  <TableHead className="w-24">
                    {t("studio.teams.colMemberCount")}
                  </TableHead>
                  <TableHead>{t("studio.teams.colRoster")}</TableHead>
                  <TableHead className="w-24">
                    {t("studio.teams.colLeader")}
                  </TableHead>
                  <TableHead className="w-28">
                    {t("studio.teams.colWorkflows")}
                  </TableHead>
                  <TableHead className="w-32">
                    {t("studio.teams.colActions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {teams.map((team) => {
                  const boundWorkflowCount = workflows.filter(
                    (wf) => wf.defaultTeamId === team.id,
                  ).length;
                  const visibleMembers = team.members.slice(0, 4);
                  const extraMembersCount = Math.max(
                    0,
                    team.members.length - 4,
                  );

                  return (
                    <TableRow key={team.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-auto px-0 font-semibold hover:bg-transparent"
                            onClick={() => onOpenDetail(team.id)}
                          >
                            {team.name}
                          </Button>
                          {team.isDefault ? (
                            <Badge variant="secondary">
                              {t("studio.teams.defaultBadge")}
                            </Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        {t("studio.teams.memberCount", {
                          count: team.members.length,
                        })}
                      </TableCell>
                      <TableCell>
                        {team.members.length === 0 ? (
                          <span className="text-xs text-muted-foreground">
                            {t("studio.teams.emptyRoster")}
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {visibleMembers.map((member) => (
                              <Badge
                                key={member.id}
                                variant="outline"
                                className="gap-1.5"
                              >
                                <span
                                  aria-hidden="true"
                                  className="inline-block size-2 rounded-full"
                                  style={{
                                    backgroundColor: resolveSafeAvatarColor(
                                      member.avatarColor,
                                    ),
                                  }}
                                />
                                {member.name}
                              </Badge>
                            ))}
                            {extraMembersCount > 0 ? (
                              <span className="text-xs text-muted-foreground">
                                {t("studio.teams.moreMembers", {
                                  count: extraMembersCount,
                                })}
                              </span>
                            ) : null}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {team.enableLeader ? (
                          <Badge variant="secondary">
                            {t("studio.teams.leaderEnabled")}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t("studio.teams.leaderDisabled")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {boundWorkflowCount > 0
                          ? t("studio.teams.workflowCount", {
                              count: boundWorkflowCount,
                            })
                          : t("studio.teams.noWorkflowsCount")}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <Button
                            type="button"
                            variant="link"
                            aria-label={t("studio.teams.editTeamAria", {
                              name: team.name,
                            })}
                            className="h-auto p-0 font-semibold hover:no-underline"
                            onClick={() => onOpenDetail(team.id)}
                          >
                            {t("studio.teams.edit")}
                          </Button>
                          <Button
                            type="button"
                            variant="link"
                            aria-label={t("studio.teams.deleteTeamAria", {
                              name: team.name,
                            })}
                            className="h-auto p-0 font-semibold text-destructive hover:no-underline"
                            onClick={() => onRequestDelete(team)}
                          >
                            {t("studio.teams.delete")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isCreating) {
            setCreateOpen(false);
          }
        }}
      >
        <DialogContent
          aria-label={t("studio.teams.createDialogTitle")}
          className="sm:max-w-lg"
        >
          <DialogHeader>
            <DialogTitle>{t("studio.teams.createDialogTitle")}</DialogTitle>
          </DialogHeader>

          <form
            onSubmit={(event) => void handleSubmitCreate(event)}
            className="grid gap-3"
          >
            <div className="grid gap-1.5">
              <Label htmlFor="studio-team-create-name">
                {t("studio.teams.createNameLabel")}
              </Label>
              <Input
                id="studio-team-create-name"
                value={newName}
                placeholder={t("studio.teams.createNamePlaceholder")}
                disabled={isCreating}
                onChange={(event) => {
                  setNewName(event.target.value);
                  if (createError) setCreateError(null);
                }}
              />
            </div>

            <div className="grid gap-1.5">
              <Label>{t("studio.teams.createDescLabel")}</Label>
              <StudioMarkdownEditor
                ariaLabel={t("studio.teams.createDescLabel")}
                placeholder={t("studio.teams.createDescPlaceholder")}
                value={newDescription}
                disabled={isCreating}
                rows={5}
                onChange={setNewDescription}
              />
            </div>

            {createError ? (
              <p role="alert" className="text-xs text-destructive">
                {createError}
              </p>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={isCreating}
                onClick={() => setCreateOpen(false)}
              >
                {t("studio.teams.createCancel")}
              </Button>
              <Button type="submit" disabled={isCreating}>
                {isCreating
                  ? t("studio.teams.creating")
                  : t("studio.teams.createSubmit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
