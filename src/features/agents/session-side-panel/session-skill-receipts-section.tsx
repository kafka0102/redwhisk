import { useEffect, useState, type ReactElement } from "react";

import type { SkillDeliveryReceiptRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { fetchSessionSkillReceiptsCached } from "./session-skill-receipts-cache";

export interface SessionSkillReceiptsSectionProps {
  sessionId: number | null;
  projectId?: number | null;
}

interface SkillReceiptsRequestState {
  sessionId: number;
  receipts: SkillDeliveryReceiptRecord[];
  errorMessage: string | null;
}

/**
 * 展示当前会话在工作区物化并校验的技能交付回执；无 `sessionId` 不发请求，
 * 并在切换 `sessionId` 或卸载时拦截过期响应。
 */
export function SessionSkillReceiptsSection({
  sessionId,
  projectId,
}: SessionSkillReceiptsSectionProps): ReactElement {
  const { t } = useI18n();
  const [requestState, setRequestState] =
    useState<SkillReceiptsRequestState | null>(null);

  const hasValidSessionId = sessionId !== null && sessionId > 0;

  useEffect(() => {
    if (sessionId === null || sessionId <= 0) {
      return;
    }

    let isActive = true;
    const targetSessionId = sessionId;

    void fetchSessionSkillReceiptsCached(
      targetSessionId,
      projectId != null ? { projectId } : undefined,
    )
      .then((response) => {
        if (!isActive) {
          return;
        }
        setRequestState({
          sessionId: targetSessionId,
          receipts: response.receipts,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (!isActive) {
          return;
        }
        setRequestState({
          sessionId: targetSessionId,
          receipts: [],
          errorMessage: getCommandErrorMessage(error, t),
        });
      });

    return () => {
      isActive = false;
    };
  }, [projectId, sessionId, t]);

  const isLoading = hasValidSessionId && requestState?.sessionId !== sessionId;
  const receipts =
    hasValidSessionId && requestState?.sessionId === sessionId
      ? requestState.receipts
      : [];
  const errorMessage =
    hasValidSessionId && requestState?.sessionId === sessionId
      ? requestState.errorMessage
      : null;

  return (
    <section
      aria-label={t("agentsFeature.skillReceiptsTitle")}
      className="session-issue-panel__card"
    >
      <h3 className="issue-detail__title">
        {t("agentsFeature.skillReceiptsTitle")}
      </h3>
      <div className="issue-detail__divider" aria-hidden="true" />
      {isLoading ? (
        <p
          className="session-skill-receipts__status"
          data-testid="session-skill-receipts-loading"
          role="status"
        >
          {t("agentsFeature.skillReceiptsLoading")}
        </p>
      ) : errorMessage ? (
        <p
          className="session-skill-receipts__error"
          data-testid="session-skill-receipts-error"
          role="status"
        >
          {`${t("agentsFeature.skillReceiptsLoadFailed")}: ${errorMessage}`}
        </p>
      ) : receipts.length === 0 ? (
        <p
          className="session-skill-receipts__empty"
          data-testid="session-skill-receipts-empty"
        >
          {t("agentsFeature.skillReceiptsEmpty")}
        </p>
      ) : (
        <ul className="session-skill-receipts__list">
          {receipts.map((receipt) => (
            <li className="session-skill-receipts__item" key={receipt.id}>
              <div className="session-skill-receipts__row">
                <span className="session-skill-receipts__name">
                  {receipt.skillName}
                </span>
                <span
                  className={`session-skill-receipts__badge${
                    receipt.verified ? " is-verified" : " is-unverified"
                  }`}
                  data-testid={`skill-receipt-verified-${receipt.id}`}
                  data-verified={receipt.verified ? "true" : "false"}
                >
                  {receipt.verified
                    ? t("agentsFeature.skillReceiptVerified")
                    : t("agentsFeature.skillReceiptUnverified")}
                </span>
              </div>
              <code className="session-skill-receipts__mode">
                {receipt.deliveryMode}
              </code>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
