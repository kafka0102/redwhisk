import { memo, useMemo, type ReactElement } from "react";

import appLogo from "../../assets/images/app-logo.png";
import { UpdatePromptBadge } from "../../features/app-update/update-prompt-badge";
import { useUpdateStatus } from "../../features/app-update/use-update-status";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { ProjectScopePopover } from "./single-window-sidebar-popovers";
import type { SingleWindowProjectScope } from "./single-window-types";

export interface SingleWindowHeaderProps {
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  onSelectProjectScope: (scope: SingleWindowProjectScope) => void;
  onRequestAddProject: () => void;
}

/** 单窗口 40px 通栏顶栏：红绿灯安全区、应用标识、无框自适应项目选择器与右侧更新徽标。 */
export const SingleWindowHeader = memo(function SingleWindowHeader({
  projects,
  projectScope,
  onSelectProjectScope,
  onRequestAddProject,
}: SingleWindowHeaderProps): ReactElement {
  const { t } = useI18n();
  const { status: updateStatus, dismiss: dismissUpdatePrompt } =
    useUpdateStatus();

  const currentProject = useMemo(
    () =>
      projectScope === "all"
        ? null
        : (projects.find((project) => project.id === projectScope) ?? null),
    [projectScope, projects],
  );
  const productName = t("globalSettings.productName");

  return (
    <header
      className="workbench__header sw-header"
      data-tauri-drag-region="deep"
    >
      <div className="sw-header-brand" title={productName}>
        <img
          className="sw-header-brand__logo"
          src={appLogo}
          alt={productName}
          width={20}
          height={20}
          draggable={false}
        />
      </div>
      <ProjectScopePopover
        projects={projects}
        projectScope={projectScope}
        currentProject={currentProject}
        variant="header"
        onSelectProjectScope={onSelectProjectScope}
        onRequestAddProject={onRequestAddProject}
      />
      {updateStatus ? (
        <UpdatePromptBadge
          status={updateStatus}
          onDismiss={dismissUpdatePrompt}
        />
      ) : null}
    </header>
  );
});
