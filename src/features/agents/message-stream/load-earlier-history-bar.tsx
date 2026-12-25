// 结构化消息流顶部的「加载更早消息」轻量操作条。

import { ArrowUp, LoaderCircle } from "lucide-react";

import { useI18n } from "../../../shared/i18n/i18n";

interface LoadEarlierHistoryBarProps {
  isLoading: boolean;
  error?: string | null;
  onLoadEarlier: () => void;
}

export function LoadEarlierHistoryBar({
  isLoading,
  error,
  onLoadEarlier,
}: LoadEarlierHistoryBarProps) {
  const { t } = useI18n();
  return (
    <div className="agents-message-stream__load-earlier">
      <button
        type="button"
        className="agents-message-stream__load-earlier-btn"
        disabled={isLoading}
        onClick={onLoadEarlier}
      >
        {isLoading ? (
          <LoaderCircle
            aria-hidden="true"
            size={12}
            strokeWidth={2}
            className="agents-message__spinner"
          />
        ) : (
          <ArrowUp aria-hidden="true" size={12} strokeWidth={2} />
        )}
        <span>
          {isLoading
            ? t("agentsFeature.loadingEarlierMessages")
            : t("agentsFeature.loadEarlierMessages")}
        </span>
      </button>
      {error ? (
        <p className="agents-message-stream__load-earlier-error" role="status">
          {error}
        </p>
      ) : null}
    </div>
  );
}
