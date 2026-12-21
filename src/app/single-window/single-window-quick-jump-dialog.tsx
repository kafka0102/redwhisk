import { Code, GitBranch, SquareTerminal, type LucideIcon } from "lucide-react";
import { memo, useMemo, type ReactElement } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { orderProjectsForAllScope } from "../../shared/project/project-order";
import type { ProjectSummary } from "../app";
import type { SingleWindowQuickJumpTarget } from "./single-window-types";

export interface SingleWindowQuickJumpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: readonly ProjectSummary[];
  onSelectProjectTab: (
    projectId: number,
    tab: SingleWindowQuickJumpTarget,
  ) => void;
}

/**
 * 单窗口快速跳转弹窗：展示全部项目及其代码 / 变更 / 终端直达入口，不带搜索框。
 */
export const SingleWindowQuickJumpDialog = memo(
  function SingleWindowQuickJumpDialog({
    open,
    onOpenChange,
    projects,
    onSelectProjectTab,
  }: SingleWindowQuickJumpDialogProps): ReactElement | null {
    const { t } = useI18n();
    const orderedProjects = useMemo(
      () => (open ? orderProjectsForAllScope(projects) : []),
      [open, projects],
    );
    if (!open) {
      return null;
    }

    const quickJumpTabs: ReadonlyArray<{
      key: SingleWindowQuickJumpTarget;
      label: string;
      Icon: LucideIcon;
    }> = [
      {
        key: "code",
        label: t("agentsFeature.codeTab"),
        Icon: Code,
      },
      {
        key: "changes",
        label: t("app.changes"),
        Icon: GitBranch,
      },
      {
        key: "terminals",
        label: t("app.terminals"),
        Icon: SquareTerminal,
      },
    ];

    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sw-quick-jump-dialog">
          <DialogHeader>
            <DialogTitle>{t("singleWindow.quickJumpTitle")}</DialogTitle>
          </DialogHeader>

          {orderedProjects.length === 0 ? (
            <p className="sw-quick-jump-empty">
              {t("singleWindow.quickJumpEmpty")}
            </p>
          ) : (
            <div
              className="sw-quick-jump-list"
              role="list"
              aria-label={t("singleWindow.quickJumpProjectListAriaLabel")}
            >
              {orderedProjects.map((project) => (
                <div
                  key={project.id}
                  role="listitem"
                  aria-label={project.name}
                  className="sw-quick-jump-row"
                >
                  <span className="sw-quick-jump-project">
                    <span
                      aria-hidden="true"
                      className="sw-project-dot"
                      style={{ backgroundColor: getProjectIconColor(project) }}
                    />
                    <span className="sw-quick-jump-project__name">
                      {project.name}
                    </span>
                  </span>
                  <div className="sw-quick-jump-actions">
                    {quickJumpTabs.map(({ key, label, Icon }) => (
                      <Button
                        key={key}
                        type="button"
                        variant="outline"
                        size="xs"
                        aria-label={t("singleWindow.quickJumpActionAriaLabel", {
                          projectName: project.name,
                          tab: label,
                        })}
                        onClick={() => onSelectProjectTab(project.id, key)}
                      >
                        <Icon aria-hidden="true" size={13} strokeWidth={1.8} />
                        <span>{label}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    );
  },
);
