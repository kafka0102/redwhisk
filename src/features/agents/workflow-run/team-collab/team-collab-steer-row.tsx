import { AlertCircle, Check, Clock, CornerDownRight } from "lucide-react";
import type { ReactElement } from "react";

import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import type { TeamCollabUserSteerItem } from "./team-collab-types";

export interface TeamCollabSteerRowProps {
  item: TeamCollabUserSteerItem;
}

/**
 * 小队协作流中的用户插话行：展示头像、目标成员标签、正文与送达/已读取/失败回执。
 */
export function TeamCollabSteerRow({
  item,
}: TeamCollabSteerRowProps): ReactElement {
  const { locale, t } = useI18n();
  const author = t("agentsFeature.workflowRun.steerAuthorSelf");
  const abbr = t("agentsFeature.workflowRun.steerAuthorAbbr");
  const timeText =
    item.timestamp > 0
      ? new Date(item.timestamp).toLocaleTimeString(
          locale === "zh" ? "zh-CN" : "en-US",
          { hour12: false },
        )
      : t("agentsFeature.workflowRun.justNow");

  return (
    <article
      className="tf-row tf-row--user"
      data-steer-status={item.receiptStatus}
    >
      <div className="tf-row__aside">
        <div className="tf-avatar tf-avatar--user" title={author}>
          <span>{abbr}</span>
        </div>
      </div>
      <div className="tf-row__main">
        <div className="tf-head">
          <div className="tf-head__left">
            <strong className="tf-author">{author}</strong>
            <span className="tf-time">{timeText}</span>
            {item.targetMemberName ? (
              <span className="tf-steer-tag">
                <CornerDownRight aria-hidden="true" size={11} strokeWidth={2} />
                <span>
                  {t("agentsFeature.workflowRun.steerTagTarget", {
                    target: item.targetMemberName,
                  })}
                </span>
              </span>
            ) : null}
          </div>
        </div>
        <div className="tf-user-body">
          <AgentMarkdown>{item.message}</AgentMarkdown>
        </div>
        {item.receiptStatus === "delivering" ? (
          <div className="tf-receipt tf-receipt--delivering" role="status">
            <Clock aria-hidden="true" size={12} strokeWidth={2} />
            <span>
              {t("agentsFeature.workflowRun.steerDelivering", {
                target: item.targetMemberName,
              })}
            </span>
          </div>
        ) : item.receiptStatus === "delivered" ? (
          <div className="tf-receipt tf-receipt--delivered">
            <Check aria-hidden="true" size={12} strokeWidth={2} />
            <span>
              {t("agentsFeature.workflowRun.steerDelivered", {
                target: item.targetMemberName,
              })}
            </span>
          </div>
        ) : (
          <div className="tf-receipt tf-receipt--failed" role="alert">
            <AlertCircle aria-hidden="true" size={12} strokeWidth={2} />
            <span>
              {item.errorMessage ||
                t("agentsFeature.workflowRun.steerFailedDefault")}
            </span>
          </div>
        )}
      </div>
    </article>
  );
}
