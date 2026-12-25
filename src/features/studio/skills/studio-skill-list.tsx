import type { ReactElement } from "react";

import { Badge, Button } from "@/components/ui";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { groupSupportedAgents } from "../../../shared/agent-skills/saved-agent-skill-display";
import { formatAgentTypeLabel } from "../../../shared/agents/agent-visuals";
import { useI18n } from "../../../shared/i18n/i18n";
import type { SkillOriginCounts, SkillOriginFilter } from "./use-studio-skills";

const MAX_VISIBLE_AGENT_BADGES = 3;

interface StudioSkillListProps {
  totalCount: number;
  skills: readonly SavedAgentSkillRecord[];
  originFilter: SkillOriginFilter;
  originCounts: SkillOriginCounts;
  onOriginFilterChange: (nextFilter: SkillOriginFilter) => void;
  onOpen: (skillId: number) => void;
  onRequestDelete: (skill: SavedAgentSkillRecord) => void;
}

export function StudioSkillList({
  totalCount,
  skills,
  originFilter,
  originCounts,
  onOriginFilterChange,
  onOpen,
  onRequestDelete,
}: StudioSkillListProps): ReactElement {
  const { t } = useI18n();

  const filterTabs: Array<{ value: SkillOriginFilter; label: string }> = [
    {
      value: "all",
      label: t("studio.skills.filterAll", { count: originCounts.all }),
    },
    {
      value: "managed",
      label: t("studio.skills.filterManaged", { count: originCounts.managed }),
    },
    {
      value: "local",
      label: t("studio.skills.filterLocal", { count: originCounts.local }),
    },
  ];

  return (
    <>
      <div className="studio-toolbar">
        <div className="studio-seg-ctrl">
          {filterTabs.map((tab) => (
            <button
              key={tab.value}
              type="button"
              className="studio-seg-ctrl__btn"
              aria-pressed={originFilter === tab.value}
              onClick={() => onOriginFilterChange(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="studio-card-grid-container">
        {totalCount === 0 ? (
          <div className="studio-card">
            <div className="studio-card__body text-xs text-muted-foreground">
              {t("studio.skills.emptyHint")}
            </div>
          </div>
        ) : skills.length === 0 ? (
          <div className="studio-card">
            <div className="studio-card__body text-xs text-muted-foreground">
              {t("studio.skills.emptyFiltered")}
            </div>
          </div>
        ) : (
          <div className="studio-card-grid">
            {skills.map((skill) => {
              const isManaged = skill.sourceKind === "managed";
              const trimmedSummary = skill.summary.trim();
              const agentGroups = isManaged
                ? []
                : groupSupportedAgents(skill.skillPaths);
              const visibleAgents = agentGroups.slice(
                0,
                MAX_VISIBLE_AGENT_BADGES,
              );
              const extraAgents = Math.max(
                0,
                agentGroups.length - MAX_VISIBLE_AGENT_BADGES,
              );
              const refCount = skill.refCount ?? 0;

              return (
                <article key={skill.id} className="studio-entity-card">
                  <div
                    role="button"
                    tabIndex={0}
                    className="studio-entity-card__main"
                    aria-label={t("studio.skills.openSkillAria", {
                      name: skill.name,
                    })}
                    onClick={() => onOpen(skill.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onOpen(skill.id);
                      }
                    }}
                  >
                    <div className="studio-entity-card__head">
                      <div className="studio-entity-card__title-wrap">
                        <span
                          className="studio-entity-card__title"
                          title={skill.name}
                        >
                          {skill.name}
                        </span>
                      </div>
                      <Badge
                        variant="outline"
                        className={
                          isManaged
                            ? "shrink-0 border-[var(--color-border-strong)] bg-[var(--color-accent-muted)] text-[var(--color-text)]"
                            : "shrink-0 text-muted-foreground"
                        }
                      >
                        {isManaged
                          ? t("studio.skills.originManaged")
                          : t("studio.skills.originLocal")}
                      </Badge>
                    </div>

                    <div className="studio-entity-card__body">
                      <p
                        className={
                          trimmedSummary
                            ? "studio-entity-card__desc"
                            : "studio-entity-card__desc studio-entity-card__desc--empty"
                        }
                      >
                        {trimmedSummary || t("studio.skills.noSummary")}
                      </p>

                      <div className="studio-entity-card__tags">
                        {isManaged ? (
                          <Badge
                            variant="outline"
                            className="border-[var(--color-border-strong)] bg-[var(--color-accent-muted)] text-[var(--color-text)]"
                          >
                            {t("studio.skills.allAgentTypes")}
                          </Badge>
                        ) : agentGroups.length === 0 ? (
                          <span className="text-[11.5px] text-muted-foreground">
                            {t("studio.skills.noAgentsDetected")}
                          </span>
                        ) : (
                          <>
                            {visibleAgents.map((group) => (
                              <Badge key={group.agentType} variant="outline">
                                {formatAgentTypeLabel(group.agentType)}
                              </Badge>
                            ))}
                            {extraAgents > 0 ? (
                              <Badge
                                variant="outline"
                                className="font-mono text-[11px]"
                              >
                                {t("studio.skills.moreAgents", {
                                  count: extraAgents,
                                })}
                              </Badge>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="studio-entity-card__footer">
                    <span
                      className={
                        refCount > 0 ? undefined : "text-muted-foreground"
                      }
                    >
                      {refCount > 0
                        ? t("studio.skills.refCount", { count: refCount })
                        : t("studio.skills.refCountZero")}
                    </span>
                    <div className="studio-entity-card__actions">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        aria-label={t("studio.skills.deleteSkillAria", {
                          name: skill.name,
                        })}
                        onClick={(event) => {
                          event.stopPropagation();
                          onRequestDelete(skill);
                        }}
                      >
                        {t("studio.skills.delete")}
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
