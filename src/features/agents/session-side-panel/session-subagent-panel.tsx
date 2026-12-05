import { useEffect, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import {
  SUBAGENT_STATUS_I18N_KEY,
  formatSubagentElapsed,
  getSubagentStatusDotClass,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";

interface SessionSubagentPanelProps {
  subagents: readonly SubagentDisplayItem[];
  activeSubagentId?: string | null;
  onOpenSubagentTab?: (subagentId: string) => void;
}

/**
 * 右侧边栏 Subagent 列表面板：展示已排序的 Subagent 列表（运行中置顶、
 * 等待次之、已结束沉底），点击任意条目在中区新开或聚焦独立 Tab。
 */
export function SessionSubagentPanel({
  subagents,
  activeSubagentId = null,
  onOpenSubagentTab,
}: SessionSubagentPanelProps) {
  const { t } = useI18n();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasRunningTimer = subagents.some(
    (item) => item.status === "running" && item.startedAtMs != null,
  );

  useEffect(() => {
    if (!hasRunningTimer) {
      return;
    }
    const timerId = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timerId);
  }, [hasRunningTimer]);

  return (
    <div className="session-subagent-panel">
      <p className="session-subagent-panel__hint">
        {t("agentsFeature.subagentOpenHint")}
      </p>
      {subagents.length === 0 ? (
        <div className="session-subagent-panel__empty">
          {t("agentsFeature.subagentEmpty")}
        </div>
      ) : (
        <div className="session-subagent-panel__list">
          {subagents.map((item) => {
            const isActive =
              activeSubagentId != null && item.subagentId === activeSubagentId;
            const elapsed = formatSubagentElapsed(
              item.startedAtMs,
              item.endedAtMs,
              nowMs,
            );
            return (
              <button
                key={item.subagentId}
                aria-pressed={isActive}
                className={`session-subagent-panel__item${
                  isActive ? " is-active" : ""
                }`}
                type="button"
                onClick={() => onOpenSubagentTab?.(item.subagentId)}
              >
                <div className="session-subagent-panel__head">
                  <span className="session-subagent-panel__title-wrap">
                    <span
                      aria-hidden="true"
                      className={getSubagentStatusDotClass(item.status)}
                    />
                    <span className="session-subagent-panel__name">
                      {item.title}
                    </span>
                  </span>
                  <span className="session-subagent-panel__meta">
                    <span className="session-subagent-panel__status">
                      {t(SUBAGENT_STATUS_I18N_KEY[item.status])}
                    </span>
                    {elapsed ? (
                      <span className="session-subagent-panel__elapsed">
                        {elapsed}
                      </span>
                    ) : null}
                  </span>
                </div>
                {item.latestSummary ? (
                  <div className="session-subagent-panel__summary">
                    {item.latestSummary}
                  </div>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
