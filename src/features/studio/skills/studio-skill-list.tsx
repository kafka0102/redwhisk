import type { ReactElement } from "react";

import { Badge } from "@/components/ui";
import { groupSupportedAgents } from "../../../shared/agent-skills/saved-agent-skill-display";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { formatAgentTypeLabel } from "../../../shared/agents/agent-visuals";
import { useI18n } from "../../../shared/i18n/i18n";
import type { SkillOriginFilter } from "./use-studio-skills";

interface StudioSkillListProps {
  skills: readonly SavedAgentSkillRecord[];
  selectedSkillId: number | null;
  originFilter: SkillOriginFilter;
  onOriginFilterChange: (nextFilter: SkillOriginFilter) => void;
  onSelect: (skillId: number) => void;
}

export function StudioSkillList({
  skills,
  selectedSkillId,
  originFilter,
  onOriginFilterChange,
  onSelect,
}: StudioSkillListProps): ReactElement {
  const { t } = useI18n();

  const filterTabs: Array<{ value: SkillOriginFilter; label: string }> = [
    { value: "all", label: t("studio.skills.filterAll") },
    { value: "managed", label: t("studio.skills.filterManaged") },
    { value: "local", label: t("studio.skills.filterLocal") },
  ];

  return (
    <div className="studio-master-col">
      <div className="studio-seg-ctrl self-start">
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

      <div className="studio-master-list">
        {skills.length === 0 ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">
            {t("studio.skills.emptyFiltered")}
          </div>
        ) : (
          skills.map((skill) => {
            const isManaged = skill.sourceKind === "managed";
            const agentSubtitle = isManaged
              ? t("studio.skills.allAgentTypes")
              : formatLocalAgentSubtitle(
                  skill,
                  t("studio.skills.noAgentsDetected"),
                );

            return (
              <button
                key={skill.id}
                type="button"
                className="studio-skill-row"
                aria-current={selectedSkillId === skill.id ? "true" : "false"}
                onClick={() => onSelect(skill.id)}
              >
                <div className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-semibold">
                    {skill.name}
                  </span>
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
                <span className="w-full truncate text-[11.5px] text-muted-foreground">
                  {agentSubtitle}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function formatLocalAgentSubtitle(
  skill: SavedAgentSkillRecord,
  fallback: string,
): string {
  const groups = groupSupportedAgents(skill.skillPaths);
  if (groups.length === 0) {
    return fallback;
  }
  return groups
    .map((group) => formatAgentTypeLabel(group.agentType))
    .join(" · ");
}
