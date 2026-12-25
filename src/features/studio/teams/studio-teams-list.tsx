import { Plus, Search } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactElement } from "react";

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
} from "@/components/ui";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioMarkdownEditor } from "../components/studio-markdown-editor";
import {
  countUniqueTeamSkillIds,
  deriveMemberAbbr,
  resolveSafeAvatarColor,
  stripMarkdownToPlainText,
} from "./team-draft-utils";

const MAX_VISIBLE_MEMBERS = 4;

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
  const [searchQuery, setSearchQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredTeams = useMemo(() => {
    if (!normalizedQuery) {
      return teams;
    }
    return teams.filter((team) => {
      if (team.name.toLowerCase().includes(normalizedQuery)) {
        return true;
      }
      if (
        stripMarkdownToPlainText(team.description)
          .toLowerCase()
          .includes(normalizedQuery)
      ) {
        return true;
      }
      return team.members.some((member) =>
        member.name.toLowerCase().includes(normalizedQuery),
      );
    });
  }, [teams, normalizedQuery]);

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
        <div className="studio-section__header-left">
          <h3>{t("studio.teams.title")}</h3>
          <Badge variant="outline" className="font-mono text-[11px]">
            {teams.length}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="studio-search-mini">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <Input
              type="search"
              className="studio-search-mini__input h-auto border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:ring-0"
              aria-label={t("studio.teams.searchPlaceholder")}
              placeholder={t("studio.teams.searchPlaceholder")}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          <Button type="button" onClick={handleOpenCreate}>
            <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.teams.newTeam")}
          </Button>
        </div>
      </div>

      <div className="studio-section__body">
        <div className="studio-card-grid-container">
          {teams.length === 0 ? (
            <Empty className="min-h-40 border border-border">
              <EmptyTitle>{t("studio.teams.emptyTitle")}</EmptyTitle>
            </Empty>
          ) : filteredTeams.length === 0 ? (
            <Empty className="min-h-40 border border-border">
              <EmptyTitle>{t("studio.teams.emptyFiltered")}</EmptyTitle>
            </Empty>
          ) : (
            <div className="studio-card-grid">
              {filteredTeams.map((team) => {
                const boundWorkflowCount = workflows.filter(
                  (wf) => wf.defaultTeamId === team.id,
                ).length;
                const uniqueSkillCount = countUniqueTeamSkillIds(team.members);
                const plainDescription = stripMarkdownToPlainText(
                  team.description,
                );
                const leaderMember = team.enableLeader
                  ? team.members.find(
                      (member) => member.id === team.leaderMemberId,
                    )
                  : undefined;
                const leaderLabel = leaderMember
                  ? t("studio.teams.leaderNamed", { name: leaderMember.name })
                  : team.enableLeader
                    ? t("studio.teams.leaderUnassignedBadge")
                    : t("studio.teams.noLeaderBadge");
                const visibleMembers = team.members.slice(
                  0,
                  MAX_VISIBLE_MEMBERS,
                );
                const extraMembersCount = Math.max(
                  0,
                  team.members.length - MAX_VISIBLE_MEMBERS,
                );

                return (
                  <article key={team.id} className="studio-entity-card">
                    <div
                      role="button"
                      tabIndex={0}
                      className="studio-entity-card__main"
                      aria-label={t("studio.teams.openTeamAria", {
                        name: team.name,
                      })}
                      onClick={() => onOpenDetail(team.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onOpenDetail(team.id);
                        }
                      }}
                    >
                      <div className="studio-entity-card__head">
                        <div className="studio-entity-card__title-wrap">
                          <span
                            className="studio-entity-card__title"
                            title={team.name}
                          >
                            {team.name}
                          </span>
                          {team.isDefault ? (
                            <Badge variant="secondary" className="shrink-0">
                              {t("studio.teams.defaultBadge")}
                            </Badge>
                          ) : null}
                        </div>
                        <Badge
                          variant={leaderMember ? "secondary" : "outline"}
                          title={leaderMember ? leaderLabel : undefined}
                          className={
                            leaderMember
                              ? "max-w-[140px] shrink-0 truncate"
                              : "shrink-0 text-muted-foreground"
                          }
                        >
                          {leaderLabel}
                        </Badge>
                      </div>

                      <div className="studio-entity-card__body">
                        <p
                          className={
                            plainDescription
                              ? "studio-entity-card__desc"
                              : "studio-entity-card__desc studio-entity-card__desc--empty"
                          }
                        >
                          {plainDescription || t("studio.teams.noDescription")}
                        </p>

                        <div className="studio-entity-card__tags">
                          {team.members.length === 0 ? (
                            <span className="text-[11.5px] text-muted-foreground">
                              {t("studio.teams.emptyRoster")}
                            </span>
                          ) : (
                            <>
                              {visibleMembers.map((member) => {
                                const isUnboundAgent =
                                  member.agentProfileId === null;
                                const abbr =
                                  member.abbr.trim() ||
                                  deriveMemberAbbr(member.name) ||
                                  "?";

                                return (
                                  <span
                                    key={member.id}
                                    title={member.summary || undefined}
                                    className={
                                      isUnboundAgent
                                        ? "inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-[var(--color-warning)] bg-[var(--color-warning-muted)] px-1.5 py-0.5 text-[11px] text-[var(--color-warning)]"
                                        : "inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-[var(--color-surface-panel)] px-1.5 py-0.5 text-[11px] text-foreground"
                                    }
                                  >
                                    <span
                                      aria-hidden="true"
                                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[10px] font-bold text-white"
                                      style={{
                                        backgroundColor: resolveSafeAvatarColor(
                                          member.avatarColor,
                                        ),
                                      }}
                                    >
                                      {abbr}
                                    </span>
                                    {member.name}
                                    {isUnboundAgent ? (
                                      <span
                                        aria-label={t(
                                          "studio.teams.unassignedAgentShort",
                                        )}
                                        className="font-bold"
                                      >
                                        !
                                      </span>
                                    ) : null}
                                  </span>
                                );
                              })}
                              {extraMembersCount > 0 ? (
                                <Badge
                                  variant="outline"
                                  className="font-mono text-[11px]"
                                >
                                  {t("studio.teams.moreMembers", {
                                    count: extraMembersCount,
                                  })}
                                </Badge>
                              ) : null}
                            </>
                          )}
                        </div>
                      </div>

                      <div className="studio-stat-strip studio-stat-strip--4">
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.teams.statMembers")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {team.members.length}
                          </span>
                        </div>
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.teams.statSkills")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {uniqueSkillCount}
                          </span>
                        </div>
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.teams.statWorkflows")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {boundWorkflowCount}
                          </span>
                        </div>
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.teams.statRuns")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {team.runCount ?? 0}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="studio-card-foot-bar">
                      <span>
                        {team.enableLeader
                          ? t("studio.teams.dispatchLimit", {
                              count: team.maxDispatchRounds,
                            })
                          : t("studio.teams.directDispatch")}
                      </span>
                      <div className="studio-entity-card__actions">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label={t("studio.teams.editTeamAria", {
                            name: team.name,
                          })}
                          onClick={() => onOpenDetail(team.id)}
                        >
                          {t("studio.teams.edit")}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          aria-label={t("studio.teams.deleteTeamAria", {
                            name: team.name,
                          })}
                          onClick={(event) => {
                            event.stopPropagation();
                            onRequestDelete(team);
                          }}
                        >
                          {t("studio.teams.delete")}
                        </Button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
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
