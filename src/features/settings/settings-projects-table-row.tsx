import { Pin } from "lucide-react";

import { Badge, Button, Switch, TableCell, TableRow } from "@/components/ui";
import type { ProjectSummary } from "../../app/app";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { formatRelativeTime } from "../../shared/time/relative-time";

export interface SettingsProjectsTableRowProps {
  project: ProjectSummary;
  isDividerRow: boolean;
  isRowPending: boolean;
  onToggleVisibility: (
    project: ProjectSummary,
    nextHiddenInAll: boolean,
  ) => void;
  onTogglePinned: (project: ProjectSummary) => void;
  onOpenProjectGeneral: (projectId: number) => void;
  onRequestRemove: (project: ProjectSummary) => void;
}

function formatIssueActivityTime(
  timestampMs: number | null | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (
    typeof timestampMs !== "number" ||
    !Number.isFinite(timestampMs) ||
    timestampMs <= 0
  ) {
    return t("settings.projects.noIssueActivity");
  }
  return formatRelativeTime(timestampMs, {
    justNow: t("singleWindow.timeJustNow"),
    minutesAgo: (count) => t("singleWindow.timeMinutes", { count }),
    hoursAgo: (count) => t("singleWindow.timeHours", { count }),
    daysAgo: (count) => t("singleWindow.timeDays", { count }),
    monthsAgo: (count) => t("singleWindow.timeMonths", { count }),
    yearsAgo: (count) => t("singleWindow.timeYears", { count }),
  });
}

export function SettingsProjectsTableRow({
  project,
  isDividerRow,
  isRowPending,
  onToggleVisibility,
  onTogglePinned,
  onOpenProjectGeneral,
  onRequestRemove,
}: SettingsProjectsTableRowProps) {
  const { t } = useI18n();
  const isHidden = Boolean(project.hiddenInAll);
  const isPinned = project.pinnedAt != null;
  const rowClassName =
    [
      isHidden ? "settings-projects-table__row--hidden" : "",
      isDividerRow ? "settings-projects-table__row--hidden-divider" : "",
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <TableRow className={rowClassName}>
      <TableCell>
        <div className="settings-projects-table__project">
          <span
            aria-hidden="true"
            className="settings-projects-table__dot"
            style={{
              backgroundColor: getProjectIconColor(project),
            }}
          />
          <div className="settings-projects-table__meta">
            <div className="settings-projects-table__title-row">
              <span className="settings-projects-table__name">
                {project.name}
              </span>
              {isPinned ? (
                <Badge variant="secondary">
                  <Pin aria-hidden="true" />
                  {t("settings.projects.pinnedBadge")}
                </Badge>
              ) : null}
              {isHidden ? (
                <Badge variant="outline">
                  {t("settings.projects.hiddenBadge")}
                </Badge>
              ) : null}
              {project.status === "missing" ? (
                <Badge variant="destructive">
                  {t("settings.projects.pathMissingBadge")}
                </Badge>
              ) : null}
            </div>
            <span
              className="settings-projects-table__path"
              title={project.path}
            >
              {project.path}
            </span>
          </div>
        </div>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        {formatIssueActivityTime(project.lastIssueActivityAt, t)}
      </TableCell>
      <TableCell>
        <div className="settings-projects-table__visibility">
          <Switch
            checked={!isHidden}
            disabled={isRowPending}
            aria-label={t("settings.projects.toggleVisibilityAriaLabel", {
              projectName: project.name,
            })}
            onCheckedChange={(checked) => onToggleVisibility(project, !checked)}
          />
          <span className="settings-projects-table__visibility-label">
            {isHidden
              ? t("settings.projects.visibilityHidden")
              : t("settings.projects.visibilityShown")}
          </span>
        </div>
      </TableCell>
      <TableCell>
        <Button
          type="button"
          size="sm"
          variant={isPinned ? "secondary" : "outline"}
          disabled={isRowPending}
          aria-pressed={isPinned}
          onClick={() => onTogglePinned(project)}
        >
          <Pin aria-hidden="true" />
          <span>
            {isPinned
              ? t("settings.projects.unpinAction")
              : t("settings.projects.pinAction")}
          </span>
        </Button>
      </TableCell>
      <TableCell>
        <div className="settings-projects-table__actions">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => onOpenProjectGeneral(project.id)}
          >
            {t("settings.projects.openGeneralAction")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={project.hasOpenWindow || isRowPending}
            title={
              project.hasOpenWindow
                ? t("settings.projects.removeDisabledOpenWindow")
                : undefined
            }
            onClick={() => onRequestRemove(project)}
          >
            {t("settings.projects.removeAction")}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}
