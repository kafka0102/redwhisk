// 结构化消息流底部的「加载更新记录 / 跳到最新」轻量操作条。

import { ArrowDown, ChevronsDown, LoaderCircle } from "lucide-react";

import { useI18n } from "../../../shared/i18n/i18n";

export interface LoadLaterHistoryBarProps {
  isLoading: boolean;
  error?: string | null;
  onLoadLater: () => void;
  onJumpToLatest?: () => void;
}

export function LoadLaterHistoryBar({
  isLoading,
  error,
  onLoadLater,
  onJumpToLatest,
}: LoadLaterHistoryBarProps) {
  const { t } = useI18n();
  const label = isLoading
    ? t("agentsFeature.loadingLaterMessages")
    : error
      ? t("agentsFeature.loadLaterMessagesFailed")
      : t("agentsFeature.loadLaterMessages");

  return (
    <div className="agents-message-stream__load-earlier">
      <div className="flex items-center justify-center gap-2">
        <button
          type="button"
          className="agents-message-stream__load-earlier-btn"
          disabled={isLoading}
          onClick={onLoadLater}
        >
          {isLoading ? (
            <LoaderCircle
              aria-hidden="true"
              size={12}
              strokeWidth={2}
              className="agents-message__spinner"
            />
          ) : (
            <ArrowDown aria-hidden="true" size={12} strokeWidth={2} />
          )}
          <span>{label}</span>
        </button>
        {onJumpToLatest ? (
          <button
            type="button"
            className="agents-message-stream__load-earlier-btn"
            disabled={isLoading}
            onClick={onJumpToLatest}
          >
            <ChevronsDown aria-hidden="true" size={12} strokeWidth={2} />
            <span>{t("agentsFeature.jumpToLatestMessages")}</span>
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="agents-message-stream__load-earlier-error" role="status">
          {error}
        </p>
      ) : null}
    </div>
  );
}
