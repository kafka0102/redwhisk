import type { ReactElement } from "react";

import { useI18n } from "../../../../shared/i18n/i18n";
import { WORKFLOW_NODE_STATUS_I18N_KEY } from "../workflow-run-node-labels";
import type { TeamCollabMemberSlotItem } from "./team-collab-types";

export interface TeamCollabStageDividerProps {
  slot: TeamCollabMemberSlotItem;
  timeText: string;
}

/** 阶段通栏分隔线：独立于引擎交接行，展示节点名、相位状态与可选时间。 */
export function TeamCollabStageDivider({
  slot,
  timeText,
}: TeamCollabStageDividerProps): ReactElement {
  const { t } = useI18n();
  const statusLabel =
    slot.phase === "streaming"
      ? t("agentsFeature.workflowRun.runStatusRunning")
      : slot.phase === "gate"
        ? t(WORKFLOW_NODE_STATUS_I18N_KEY[slot.node.status])
        : t("agentsFeature.workflowRun.runStatusCompleted");
  const label = [slot.node.name, statusLabel, timeText]
    .filter(Boolean)
    .join(" · ");
  const dividerCls = [
    "tf-stage-divider",
    slot.phase === "streaming" ? "tf-stage-divider--streaming" : "",
    slot.phase === "gate" ? "tf-stage-divider--gate" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={dividerCls}
      data-stage-node-id={slot.nodeId}
      data-stage-phase={slot.phase}
    >
      <span aria-hidden="true" className="tf-stage-divider__line" />
      <span className="tf-stage-divider__text">{label}</span>
      <span aria-hidden="true" className="tf-stage-divider__line" />
    </div>
  );
}
