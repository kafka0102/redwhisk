import type { ReactElement } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type {
  StudioPlaceholderSection,
  StudioTeamTarget,
  StudioWorkflowTarget,
} from "./studio-types";

export interface StudioPlaceholderPanelProps {
  // `"teams"` 仅保留至工作流接通时整体移除占位面板。
  section: StudioPlaceholderSection | "teams";
  pendingTeamTarget?: StudioTeamTarget | null;
  pendingWorkflowTarget?: StudioWorkflowTarget | null;
}

/** 工作室占位面板：为小队、工作流以及过渡期的智能体/技能提供清晰骨架提示。 */
export function StudioPlaceholderPanel({
  section,
  pendingTeamTarget = null,
  pendingWorkflowTarget = null,
}: StudioPlaceholderPanelProps): ReactElement {
  const { t } = useI18n();
  const title = t(`studio.placeholders.${section}.title`);
  const description = t(`studio.placeholders.${section}.description`);
  const teamTarget = section === "teams" ? pendingTeamTarget : null;
  const workflowTarget = section === "workflows" ? pendingWorkflowTarget : null;

  return (
    <section
      className={`studio-section studio-section--${section}`}
      aria-label={title}
      data-pending-team-id={teamTarget?.teamId}
      data-pending-team-member-id={teamTarget?.memberId}
      data-pending-workflow-id={workflowTarget?.workflowId}
    >
      <div className="studio-section__header">
        <h3>{title}</h3>
      </div>
      <div className="studio-section__body">
        <div className="studio-placeholder-card">
          <span className="studio-placeholder-card__badge">
            {t("studio.placeholders.comingSoon")}
          </span>
          <p className="studio-placeholder-card__description">{description}</p>
        </div>
      </div>
    </section>
  );
}
