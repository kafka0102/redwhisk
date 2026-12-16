import { Clock } from "lucide-react";
import { useCallback, useState, type ReactElement } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import { useConditionalPolling } from "../../../shared/workspace/use-conditional-polling";
import {
  SUBAGENT_STATUS_I18N_KEY,
  formatSubagentElapsed,
  getSubagentStatusDotClass,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";

export type TeamMemberCardStatus =
  | "running"
  | "waiting_approval"
  | "failed"
  | "succeeded"
  | "pending"
  | "skipped"
  | "stale";

export interface TeamMemberCardItem {
  nodeId: string;
  name: string;
  status: TeamMemberCardStatus;
  sessionId: number | null;
  startedAtLabel?: string | null;
  durationLabel?: string | null;
  summary?: string | null;
}

interface SessionSubagentPanelProps {
  subagents: readonly SubagentDisplayItem[];
  activeSubagentId?: string | null;
  isActive?: boolean;
  onOpenSubagentTab?: (subagentId: string) => void;
  teamMembers?: readonly TeamMemberCardItem[];
  activeMemberSessionId?: number | null;
  onOpenMemberTab?: (member: TeamMemberCardItem) => void;
}

function getTeamMemberStatusDotClass(status: TeamMemberCardStatus): string {
  if (status === "waiting_approval" || status === "failed") {
    return "exec-dot exec-dot--confirm";
  }
  if (status === "running") {
    return "exec-dot exec-dot--running";
  }
  if (status === "succeeded") {
    return "exec-dot exec-dot--done";
  }
  return "exec-dot exec-dot--stopped";
}

function getTeamMemberStatusKey(status: TeamMemberCardStatus): string {
  switch (status) {
    case "waiting_approval":
      return "agentsFeature.teamMemberStatusWaitingApproval";
    case "failed":
      return "agentsFeature.teamMemberStatusFailed";
    case "running":
      return "agentsFeature.teamMemberStatusRunning";
    case "succeeded":
      return "agentsFeature.teamMemberStatusSucceeded";
    case "skipped":
      return "agentsFeature.teamMemberStatusSkipped";
    case "stale":
      return "agentsFeature.teamMemberStatusStale";
    case "pending":
      return "agentsFeature.teamMemberStatusPending";
  }
}

function formatSubagentStartedAt(
  startedAtMs: number | null | undefined,
  locale: string,
): string | null {
  if (
    startedAtMs == null ||
    !Number.isFinite(startedAtMs) ||
    startedAtMs <= 0
  ) {
    return null;
  }
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(startedAtMs);
}

/**
 * 右侧边栏小队成员 / Subagent 分层面板：
 * - 小队模式（传入 `teamMembers`）按「正在运行」「已完成」「未开始 / 已跳过」三段分层；
 * - Subagent 模式按「正在运行」「已完成」两段分层，展示开始时间、运行时长与摘要，
 *   点击条目在中区打开或聚焦对应实时 Tab。
 */
export function SessionSubagentPanel({
  subagents,
  activeSubagentId = null,
  isActive = true,
  onOpenSubagentTab,
  teamMembers,
  activeMemberSessionId = null,
  onOpenMemberTab,
}: SessionSubagentPanelProps): ReactElement {
  const { locale, t } = useI18n();
  const isWindowFocused = useWindowFocus();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasRunningTimer =
    teamMembers === undefined &&
    subagents.some(
      (item) => item.status === "running" && item.startedAtMs != null,
    );
  const refreshNow = useCallback(() => {
    setNowMs(Date.now());
  }, []);

  useConditionalPolling({
    refresh: refreshNow,
    intervalMs: 1_000,
    isActive: hasRunningTimer && isActive && isWindowFocused,
  });

  if (teamMembers !== undefined) {
    const activeMembers = teamMembers.filter(
      (member) =>
        member.status === "running" || member.status === "waiting_approval",
    );
    const failedMembers = teamMembers.filter(
      (member) => member.status === "failed",
    );
    const completedMembers = teamMembers.filter(
      (member) => member.status === "succeeded",
    );
    const pendingOrSkippedMembers = teamMembers.filter(
      (member) =>
        member.status !== "running" &&
        member.status !== "waiting_approval" &&
        member.status !== "failed" &&
        member.status !== "succeeded",
    );

    const renderMemberCard = (member: TeamMemberCardItem) => {
      const isClickable = member.sessionId != null;
      const isActive =
        isClickable &&
        activeMemberSessionId != null &&
        member.sessionId === activeMemberSessionId;

      return (
        <button
          key={member.nodeId}
          aria-pressed={isActive}
          className={`session-subagent-panel__item${
            isActive ? " is-active" : ""
          }${isClickable ? "" : " sub-card--dim"}`}
          disabled={!isClickable}
          type="button"
          onClick={() => {
            if (isClickable) {
              onOpenMemberTab?.(member);
            }
          }}
        >
          <div className="session-subagent-panel__head">
            <span className="session-subagent-panel__title-wrap">
              <span
                aria-hidden="true"
                className={getTeamMemberStatusDotClass(member.status)}
              />
              <span className="session-subagent-panel__name">
                {member.name}
              </span>
            </span>
            <span className="session-subagent-panel__status">
              {t(getTeamMemberStatusKey(member.status))}
            </span>
          </div>
          {member.startedAtLabel || member.durationLabel ? (
            <div className="session-subagent-panel__meta-row">
              <span>
                {member.startedAtLabel
                  ? t("agentsFeature.drawerStartedAtLabel", {
                      time: member.startedAtLabel,
                    })
                  : ""}
              </span>
              {member.durationLabel ? (
                <span className="session-subagent-panel__elapsed">
                  <Clock aria-hidden="true" size={11} strokeWidth={1.8} />
                  {member.durationLabel}
                </span>
              ) : null}
            </div>
          ) : null}
          {member.summary ? (
            <div className="session-subagent-panel__summary">
              {member.summary}
            </div>
          ) : null}
        </button>
      );
    };

    return (
      <div className="session-subagent-panel">
        <div className="drawer-sec-title">
          {t("agentsFeature.drawerGroupRunning", {
            count: activeMembers.length,
          })}
        </div>
        {activeMembers.length === 0 ? (
          <div className="session-subagent-panel__group-empty">
            {t("agentsFeature.drawerMembersRunningEmpty")}
          </div>
        ) : (
          <div className="session-subagent-panel__list">
            {activeMembers.map(renderMemberCard)}
          </div>
        )}

        {failedMembers.length > 0 ? (
          <>
            <div className="drawer-sec-title">
              {t("agentsFeature.drawerGroupFailed", {
                count: failedMembers.length,
              })}
            </div>
            <div className="session-subagent-panel__list">
              {failedMembers.map(renderMemberCard)}
            </div>
          </>
        ) : null}

        <div className="drawer-sec-title">
          {t("agentsFeature.drawerGroupCompleted", {
            count: completedMembers.length,
          })}
        </div>
        {completedMembers.length === 0 ? (
          <div className="session-subagent-panel__group-empty">
            {t("agentsFeature.drawerMembersCompletedEmpty")}
          </div>
        ) : (
          <div className="session-subagent-panel__list">
            {completedMembers.map(renderMemberCard)}
          </div>
        )}

        {pendingOrSkippedMembers.length > 0 ? (
          <>
            <div className="drawer-sec-title">
              {t("agentsFeature.drawerGroupPendingOrSkipped", {
                count: pendingOrSkippedMembers.length,
              })}
            </div>
            <div className="session-subagent-panel__list">
              {pendingOrSkippedMembers.map(renderMemberCard)}
            </div>
          </>
        ) : null}
      </div>
    );
  }

  if (subagents.length === 0) {
    return (
      <div className="session-subagent-panel">
        <div className="session-subagent-panel__empty">
          {t("agentsFeature.subagentEmpty")}
        </div>
      </div>
    );
  }

  const runningSubagents = subagents.filter(
    (item) => item.status === "running",
  );
  const completedSubagents = subagents.filter(
    (item) => item.status !== "running",
  );

  const renderSubagentCard = (item: SubagentDisplayItem) => {
    const isActive =
      activeSubagentId != null && item.subagentId === activeSubagentId;
    const elapsed = formatSubagentElapsed(
      item.startedAtMs,
      item.endedAtMs,
      nowMs,
    );
    const startedAtLabel = formatSubagentStartedAt(item.startedAtMs, locale);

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
            <span className="session-subagent-panel__name">{item.title}</span>
          </span>
          <span className="session-subagent-panel__status">
            {t(SUBAGENT_STATUS_I18N_KEY[item.status])}
          </span>
        </div>
        {startedAtLabel ? (
          <div className="session-subagent-panel__meta-row">
            <span>
              {t("agentsFeature.drawerStartedAtLabel", {
                time: startedAtLabel,
              })}
            </span>
            {elapsed ? (
              <span className="session-subagent-panel__elapsed">
                <Clock aria-hidden="true" size={11} strokeWidth={1.8} />
                {elapsed}
              </span>
            ) : null}
          </div>
        ) : null}
        {item.latestSummary ? (
          <div className="session-subagent-panel__summary">
            {item.latestSummary}
          </div>
        ) : null}
      </button>
    );
  };

  return (
    <div className="session-subagent-panel">
      <div className="drawer-sec-title">
        {t("agentsFeature.drawerGroupRunning", {
          count: runningSubagents.length,
        })}
      </div>
      {runningSubagents.length === 0 ? (
        <div className="session-subagent-panel__group-empty">
          {t("agentsFeature.drawerSubagentsRunningEmpty")}
        </div>
      ) : (
        <div className="session-subagent-panel__list">
          {runningSubagents.map(renderSubagentCard)}
        </div>
      )}

      <div className="drawer-sec-title">
        {t("agentsFeature.drawerGroupCompleted", {
          count: completedSubagents.length,
        })}
      </div>
      {completedSubagents.length === 0 ? (
        <div className="session-subagent-panel__group-empty">
          {t("agentsFeature.drawerSubagentsCompletedEmpty")}
        </div>
      ) : (
        <div className="session-subagent-panel__list">
          {completedSubagents.map(renderSubagentCard)}
        </div>
      )}
    </div>
  );
}
