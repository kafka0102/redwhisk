// 主消息流中的 Subagent 活动分组卡片。
//
// 将主消息流中连续的 `collab_agent` / `sub_agent` 工具调用聚合成紧凑分组块，
// 结合花名册状态用 `sortSubagents` 排序（运行中置顶），支持点击打开独立 Tab。

import { ArrowUpRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type {
  MessageStreamEntry,
  SubagentStatus,
} from "./message-stream-types";
import { buildSubagentActivityRows } from "./subagent-activity-rows";
import {
  formatSubagentElapsed,
  type SubagentDisplayItem,
} from "./subagent-roster";

export interface SubagentActivityGroupCardProps {
  entries: readonly MessageStreamEntry[];
  subagents?: readonly SubagentDisplayItem[];
  agentLabel?: string | null;
  activeSubagentId?: string | null;
  onOpenSubagentTab?: (subagentId: string) => void;
}

const STATUS_KEY: Record<SubagentStatus, string> = {
  running: "agentsFeature.subagentStatusRunning",
  waiting: "agentsFeature.subagentStatusWaiting",
  queued: "agentsFeature.subagentStatusQueued",
  completed: "agentsFeature.subagentStatusCompleted",
  failed: "agentsFeature.subagentStatusFailed",
  stopped: "agentsFeature.subagentStatusStopped",
  ended: "agentsFeature.subagentStatusEnded",
};

function statusDotClass(status: SubagentStatus): string {
  if (status === "running")
    return "agents-subagent-dot agents-subagent-dot--running";
  if (status === "waiting" || status === "queued")
    return "agents-subagent-dot agents-subagent-dot--waiting";
  if (status === "failed" || status === "stopped")
    return "agents-subagent-dot agents-subagent-dot--failed";
  return "agents-subagent-dot agents-subagent-dot--completed";
}

/** 渲染主消息流中的 Subagent 分组卡片。 */
export function SubagentActivityGroupCard({
  entries,
  subagents = [],
  agentLabel = null,
  activeSubagentId = null,
  onOpenSubagentTab,
}: SubagentActivityGroupCardProps) {
  const { t } = useI18n();
  const rows = useMemo(
    () => buildSubagentActivityRows(entries, subagents),
    [entries, subagents],
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasRunningTimer = rows.some(
    (row) => row.status === "running" && row.startedAtMs != null,
  );

  useEffect(() => {
    if (!hasRunningTimer) return;
    const timerId = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timerId);
  }, [hasRunningTimer]);

  if (rows.length === 0) return null;
  const runningCount = rows.filter((row) => row.status === "running").length;

  return (
    <article className="agents-message__entry agents-message__entry--subagent">
      <div className="agents-subagent-group">
        <div className="agents-subagent-group__head">
          <span>
            {t("agentsFeature.subagentGroupHeader", {
              running: runningCount,
              total: rows.length,
            })}
          </span>
        </div>
        <div className="agents-subagent-group__list">
          {rows.map((row) => {
            const elapsed = formatSubagentElapsed(
              row.startedAtMs,
              row.endedAtMs,
              nowMs,
            );
            const canOpen =
              row.clickableId !== null && onOpenSubagentTab !== undefined;
            const isSelected =
              activeSubagentId != null && row.clickableId === activeSubagentId;
            const rowClassName = `agents-subagent-row${
              isSelected ? " agents-subagent-row--selected" : ""
            }${!canOpen ? " agents-subagent-row--readonly" : ""}`;

            const content = (
              <>
                <div className="agents-subagent-row__left">
                  <span
                    className={statusDotClass(row.status)}
                    aria-hidden="true"
                  />
                  <div className="agents-subagent-row__body">
                    <div className="agents-subagent-row__title-line">
                      <span className="agents-subagent-row__name">
                        {row.title}
                      </span>
                      {agentLabel ? (
                        <span className="agents-subagent-row__agent">
                          {agentLabel}
                        </span>
                      ) : null}
                      <span className="agents-subagent-row__status">
                        {t(STATUS_KEY[row.status])}
                      </span>
                    </div>
                    {row.latestSummary ? (
                      <div className="agents-subagent-row__summary">
                        {row.latestSummary}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="agents-subagent-row__meta">
                  {elapsed ? (
                    <span className="agents-subagent-row__elapsed">
                      {elapsed}
                    </span>
                  ) : null}
                  {canOpen ? (
                    <ArrowUpRight
                      aria-hidden="true"
                      size={13}
                      strokeWidth={1.8}
                      className="agents-subagent-row__open-icon"
                    />
                  ) : null}
                </div>
              </>
            );

            if (canOpen && row.clickableId) {
              const targetId = row.clickableId;
              return (
                <button
                  key={row.rowKey}
                  type="button"
                  className={rowClassName}
                  aria-label={t("agentsFeature.openSubagentTab", {
                    name: row.title,
                  })}
                  onClick={() => onOpenSubagentTab(targetId)}
                >
                  {content}
                </button>
              );
            }
            return (
              <div key={row.rowKey} className={rowClassName}>
                {content}
              </div>
            );
          })}
        </div>
      </div>
    </article>
  );
}
