// 主消息流中的 Subagent 活动分组卡片。
//
// 将主消息流中连续的 `collab_agent` / `sub_agent` 工具调用聚合成紧凑分组块，
// 结合花名册状态用 `sortSubagents` 排序（运行中置顶），支持点击打开独立 Tab。

import { ArrowUpRight } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import { useConditionalPolling } from "../../../shared/workspace/use-conditional-polling";
import { useMessageStreamActive } from "./message-stream-active-context";
import type { MessageStreamEntry } from "./message-stream-types";
import { buildSubagentActivityRows } from "./subagent-activity-rows";
import {
  SUBAGENT_STATUS_I18N_KEY,
  formatSubagentElapsed,
  getSubagentStatusDotClass,
  type SubagentDisplayItem,
} from "./subagent-roster";

export interface SubagentActivityGroupCardProps {
  entries: readonly MessageStreamEntry[];
  subagents?: readonly SubagentDisplayItem[];
  agentLabel?: string | null;
  activeSubagentId?: string | null;
  isActive?: boolean;
  onOpenSubagentTab?: (subagentId: string) => void;
}

const EMPTY_SUBAGENTS: readonly SubagentDisplayItem[] = [];

function areArrayItemsSameRef<T>(
  left: readonly T[],
  right: readonly T[],
): boolean {
  if (left === right) {
    return true;
  }
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function areSubagentGroupPropsEqual(
  prev: SubagentActivityGroupCardProps,
  next: SubagentActivityGroupCardProps,
): boolean {
  return (
    (prev.agentLabel ?? null) === (next.agentLabel ?? null) &&
    (prev.activeSubagentId ?? null) === (next.activeSubagentId ?? null) &&
    prev.isActive === next.isActive &&
    prev.onOpenSubagentTab === next.onOpenSubagentTab &&
    areArrayItemsSameRef(prev.entries, next.entries) &&
    areArrayItemsSameRef(
      prev.subagents ?? EMPTY_SUBAGENTS,
      next.subagents ?? EMPTY_SUBAGENTS,
    )
  );
}

/** 渲染主消息流中的 Subagent 分组卡片。 */
export const SubagentActivityGroupCard = memo(
  function SubagentActivityGroupCard({
    entries,
    subagents = EMPTY_SUBAGENTS,
    agentLabel = null,
    activeSubagentId = null,
    isActive,
    onOpenSubagentTab,
  }: SubagentActivityGroupCardProps) {
    const { t } = useI18n();
    const isWindowFocused = useWindowFocus();
    const contextIsActive = useMessageStreamActive();
    const resolvedIsActive = isActive ?? contextIsActive;
    const rows = useMemo(
      () => buildSubagentActivityRows(entries, subagents),
      [entries, subagents],
    );
    const [nowMs, setNowMs] = useState(() => Date.now());
    const hasRunningTimer = rows.some(
      (row) => row.status === "running" && row.startedAtMs != null,
    );
    const refreshNow = useCallback(() => {
      setNowMs(Date.now());
    }, []);

    useConditionalPolling({
      refresh: refreshNow,
      intervalMs: 1_000,
      isActive: hasRunningTimer && resolvedIsActive && isWindowFocused,
    });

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
                activeSubagentId != null &&
                row.clickableId === activeSubagentId;
              const rowClassName = `agents-subagent-row${
                isSelected ? " agents-subagent-row--selected" : ""
              }${!canOpen ? " agents-subagent-row--readonly" : ""}`;

              const content = (
                <>
                  <div className="agents-subagent-row__left">
                    <span
                      className={getSubagentStatusDotClass(row.status)}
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
                          {t(SUBAGENT_STATUS_I18N_KEY[row.status])}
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
  },
  areSubagentGroupPropsEqual,
);
