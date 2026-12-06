import { Code, GitBranch, SquareTerminal, type LucideIcon } from "lucide-react";
import type { ReactElement } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import type { SingleWindowWorkspaceTab } from "./single-window-types";

export interface SingleWindowQuickJumpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: readonly ProjectSummary[];
  onSelectProjectTab: (
    projectId: number,
    tab: SingleWindowWorkspaceTab,
  ) => void;
}

/**
 * 单窗口快速跳转弹窗：展示全部项目及其代码 / 分支 / 终端直达入口，不带搜索框。
 */
export function SingleWindowQuickJumpDialog({
  open,
  onOpenChange,
  projects,
  onSelectProjectTab,
}: SingleWindowQuickJumpDialogProps): ReactElement {
  const { t } = useI18n();

  const quickJumpTabs: ReadonlyArray<{
    key: SingleWindowWorkspaceTab;
    label: string;
    Icon: LucideIcon;
  }> = [
    {
      key: "code",
      label: t("singleWindow.workspaceTabCode"),
      Icon: Code,
    },
    {
      key: "changes",
      label: t("singleWindow.workspaceTabBranches"),
      Icon: GitBranch,
    },
    {
      key: "terminals",
      label: t("singleWindow.workspaceTabTerminals"),
      Icon: SquareTerminal,
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sw-quick-jump-dialog">
        <DialogHeader>
          <DialogTitle>{t("singleWindow.quickJumpTitle")}</DialogTitle>
        </DialogHeader>

        {projects.length === 0 ? (
          <p className="sw-quick-jump-empty">
            {t("singleWindow.quickJumpEmpty")}
          </p>
        ) : (
          <div
            className="sw-quick-jump-list"
            role="list"
            aria-label={t("singleWindow.quickJumpProjectListAriaLabel")}
          >
            {projects.map((project) => (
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
}
