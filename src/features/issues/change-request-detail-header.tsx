import type { JSX, ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useI18n } from "../../shared/i18n/i18n";
import { hostLabel, isMerged } from "./change-request-detail-model";
import { IssueSurfaceHeader } from "./issue-surface-header";

export function ChangeRequestDetailHeader({
  number,
  title,
  url,
  provider,
  state,
  showActions,
  pending,
  readySupported,
  reviewSupported,
  dragRegion = false,
  onBack,
  onMarkReady,
  onRequestReview,
  onClose,
}: {
  number?: number;
  title?: string;
  url?: string;
  provider?: string;
  state: string;
  showActions: boolean;
  pending?: boolean;
  readySupported?: boolean;
  reviewSupported?: boolean;
  dragRegion?: boolean;
  onBack: () => void;
  onMarkReady?: () => void;
  onRequestReview?: () => void;
  onClose?: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const host = hostLabel(provider ?? "github");
  const readyDisabled =
    pending === true || state !== "draft" || readySupported !== true;
  const reviewDisabled = pending === true || reviewSupported !== true;
  const closeDisabled = pending === true || state !== "open";
  const actionsVisible = showActions && !isMerged(state);
  let actions: ReactNode;
  if (url == null && !actionsVisible) {
    actions = undefined;
  } else {
    actions = (
      <>
        {url == null ? null : (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void openUrl(url);
            }}
          >
            {t("issues.changeRequests.openOnHost", { host })}
          </Button>
        )}
        {actionsVisible ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={readyDisabled}
              onClick={() => {
                if (!readyDisabled) {
                  onMarkReady?.();
                }
              }}
            >
              {t("issues.changeRequests.markReady")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={reviewDisabled}
              onClick={() => {
                if (!reviewDisabled) {
                  onRequestReview?.();
                }
              }}
            >
              {t("issues.changeRequests.requestReview")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={closeDisabled}
              onClick={() => {
                if (!closeDisabled) {
                  onClose?.();
                }
              }}
            >
              {t("issues.changeRequests.close")}
            </Button>
          </>
        ) : null}
      </>
    );
  }
  return (
    <IssueSurfaceHeader
      actions={actions}
      dragRegion={dragRegion}
      title={
        <div className="issue-detail-heading change-request-detail__heading">
          <Button
            type="button"
            variant="secondary"
            className="issues-button"
            aria-label={t("issues.changeRequests.back")}
            onClick={onBack}
          >
            <ArrowLeft aria-hidden="true" size={16} strokeWidth={1.9} />
          </Button>
          {number == null || title == null ? null : (
            <h2 className="issue-surface-header__title">{`#${number} · ${title}`}</h2>
          )}
        </div>
      }
      titleAsChild
      variant="fullscreen"
    />
  );
}
