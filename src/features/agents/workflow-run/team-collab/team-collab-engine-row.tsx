import type { ReactElement } from "react";

import { useI18n } from "../../../../shared/i18n/i18n";
import { WORKFLOW_REASON_I18N_KEY } from "../workflow-run-node-labels";
import { TeamCollabBlockingList } from "./team-collab-blocking-list";
import type { TeamCollabEngineHandoffItem } from "./team-collab-types";

export interface TeamCollabEngineRowProps {
  item: TeamCollabEngineHandoffItem;
}

function formatHandoffAction(
  item: TeamCollabEngineHandoffItem,
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (item.action) {
    case "approve":
      return t("agentsFeature.workflowRun.handoffActionApprove");
    case "rerun":
      return t("agentsFeature.workflowRun.handoffActionRerun");
    case "reject_to":
      return t("agentsFeature.workflowRun.handoffActionRejectTo", {
        target: item.targetNodeName ?? item.targetNodeId ?? "",
      });
    default:
      return item.action ?? "";
  }
}

/**
 * 1 行引擎交接分隔条：展示跳过、打回重跑或人工门禁决策说明与时间。
 */
export function TeamCollabEngineRow({
  item,
}: TeamCollabEngineRowProps): ReactElement {
  const { locale, t } = useI18n();
  const nodeName = item.nodeName ?? item.nodeId ?? "";
  const targetName = item.targetNodeName ?? item.targetNodeId ?? "";
  const reasonText = item.reason
    ? t(WORKFLOW_REASON_I18N_KEY[item.reason] ?? item.reason)
    : null;

  let summary: string;
  if (item.eventType === "node_skipped") {
    summary = t("agentsFeature.workflowRun.handoffSkipped", { name: nodeName });
  } else if (item.eventType === "rework") {
    summary = t("agentsFeature.workflowRun.handoffRework", {
      name: nodeName,
      target: targetName,
    });
  } else {
    summary = t("agentsFeature.workflowRun.handoffGateDecided", {
      name: nodeName,
      action: formatHandoffAction(item, t),
    });
  }

  const timeText =
    item.timestamp > 0
      ? new Date(item.timestamp).toLocaleTimeString(
          locale === "zh" ? "zh-CN" : "en-US",
          { hour12: false },
        )
      : null;

  const line = [summary, reasonText, timeText].filter(Boolean).join(" · ");
  const hasBlockingDetails =
    item.eventType === "rework" &&
    ((item.blocking?.length ?? 0) > 0 ||
      Object.keys(item.blockingCategoryCounts ?? {}).length > 0);

  return (
    <>
      <div className="tf-engine-row" data-handoff-type={item.eventType}>
        <span className="tf-engine-row__line" />
        <span className="tf-engine-row__text">{line}</span>
        <span className="tf-engine-row__line" />
      </div>
      {hasBlockingDetails ? (
        <TeamCollabBlockingList
          categoryCounts={item.blockingCategoryCounts}
          compact
          items={item.blocking}
        />
      ) : null}
    </>
  );
}
