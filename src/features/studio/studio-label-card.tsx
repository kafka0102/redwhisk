import type { ReactElement } from "react";

import { Badge } from "@/components/ui";
import type { ProjectLabelRecord } from "../../shared/commands/label-commands";
import { useI18n } from "../../shared/i18n/i18n";

const MAX_VISIBLE_LINKS = 2;
const PRIMARY_WORKFLOW_BADGE_CLASS =
  "border-[var(--color-lane-running-marker)]/35 bg-[var(--color-lane-running)] text-[var(--color-lane-running-marker)]";
const PRIMARY_SKILL_BADGE_CLASS =
  "border-[var(--color-lane-review-marker)]/35 bg-[var(--color-lane-review)] text-[var(--color-lane-review-marker)]";
const DEFAULT_ISSUE_STATS = { total: 0, open: 0, running: 0 };

export interface ResolvedLabelLink {
  id: number;
  name: string;
}

export interface StudioLabelCardProps {
  label: ProjectLabelRecord;
  resolvedWorkflows: readonly ResolvedLabelLink[];
  resolvedSkills: readonly ResolvedLabelLink[];
  onEdit: (label: ProjectLabelRecord) => void;
}

interface OrderedBadgeListProps {
  items: readonly ResolvedLabelLink[];
  primaryClassName: string;
}

function OrderedBadgeList({
  items,
  primaryClassName,
}: OrderedBadgeListProps): ReactElement {
  const { t } = useI18n();

  if (items.length === 0) {
    return (
      <span className="text-[11.5px] text-muted-foreground">
        {t("studio.labels.unbound")}
      </span>
    );
  }

  const visibleItems = items.slice(0, MAX_VISIBLE_LINKS);
  const hiddenItems = items.slice(MAX_VISIBLE_LINKS);

  return (
    <>
      {visibleItems.map((item, index) => (
        <Badge
          key={item.id}
          variant={index === 0 ? "outline" : "secondary"}
          className={index === 0 ? primaryClassName : undefined}
        >
          {items.length > 1 ? `${index + 1}. ${item.name}` : item.name}
        </Badge>
      ))}
      {hiddenItems.length > 0 ? (
        <Badge
          variant="outline"
          className="font-mono text-[11px]"
          title={hiddenItems.map((item) => item.name).join("、")}
        >
          {t("studio.labels.moreLinks", { count: hiddenItems.length })}
        </Badge>
      ) : null}
    </>
  );
}

export function StudioLabelCard({
  label,
  resolvedWorkflows,
  resolvedSkills,
  onEdit,
}: StudioLabelCardProps): ReactElement {
  const { t } = useI18n();
  const stats = label.issueStats ?? DEFAULT_ISSUE_STATS;

  return (
    <article className="studio-entity-card">
      <div
        role="button"
        tabIndex={0}
        className="studio-entity-card__main studio-entity-card__main--full"
        aria-label={t("studio.labels.editLabelAria", { name: label.name })}
        onClick={() => onEdit(label)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onEdit(label);
          }
        }}
      >
        <div className="studio-entity-card__head">
          <div className="studio-entity-card__title-wrap">
            <span
              className="inline-block size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: label.color }}
              aria-hidden="true"
            />
            <span className="studio-entity-card__title" title={label.name}>
              {label.name}
            </span>
          </div>
          <Badge
            variant="outline"
            className="shrink-0 font-mono text-[11px] text-muted-foreground"
          >
            {label.color.toUpperCase()}
          </Badge>
        </div>

        <div className="studio-entity-card__body">
          <div className="studio-card-meta-row">
            <span className="studio-card-meta-row__label">
              {t("studio.labels.metaWorkflows")}
            </span>
            <div className="studio-card-meta-row__chips">
              <OrderedBadgeList
                items={resolvedWorkflows}
                primaryClassName={PRIMARY_WORKFLOW_BADGE_CLASS}
              />
            </div>
          </div>
          <div className="studio-card-meta-row">
            <span className="studio-card-meta-row__label">
              {t("studio.labels.metaSkills")}
            </span>
            <div className="studio-card-meta-row__chips">
              <OrderedBadgeList
                items={resolvedSkills}
                primaryClassName={PRIMARY_SKILL_BADGE_CLASS}
              />
            </div>
          </div>
        </div>

        <div className="studio-stat-strip">
          <div className="studio-stat-cell">
            <span className="studio-stat-cell__label">
              {t("studio.labels.statIssues")}
            </span>
            <span className="studio-stat-cell__val">
              {stats.total}
              {stats.running > 0 ? (
                <span className="studio-stat-cell__sub">
                  <span
                    className="studio-status-dot studio-status-dot--running"
                    aria-hidden="true"
                  />
                  {stats.running}
                </span>
              ) : null}
            </span>
          </div>
          <div className="studio-stat-cell">
            <span className="studio-stat-cell__label">
              {t("studio.labels.statWorkflows")}
            </span>
            <span className="studio-stat-cell__val">
              {resolvedWorkflows.length}
            </span>
          </div>
          <div className="studio-stat-cell">
            <span className="studio-stat-cell__label">
              {t("studio.labels.statSkills")}
            </span>
            <span className="studio-stat-cell__val">
              {resolvedSkills.length}
            </span>
          </div>
        </div>

        <div className="studio-card-foot-bar">
          {stats.total === 0 ? (
            <span>{t("studio.labels.footNoIssues")}</span>
          ) : stats.running > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-[var(--color-lane-running-marker)]">
              <span
                className="studio-status-dot studio-status-dot--running"
                aria-hidden="true"
              />
              {t("studio.labels.footRunningIssues", {
                running: stats.running,
                open: stats.open,
              })}
            </span>
          ) : stats.open > 0 ? (
            <span>
              {t("studio.labels.footOpenIssues", { open: stats.open })}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[var(--color-success)]">
              <span
                className="studio-status-dot studio-status-dot--done"
                aria-hidden="true"
              />
              {t("studio.labels.footAllDone")}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
