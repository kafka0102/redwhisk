import { Clock } from "lucide-react";
import { Fragment, type ReactElement } from "react";

import { useI18n } from "../../../shared/i18n/i18n";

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
  memberName?: string | null;
  status: TeamMemberCardStatus;
  sessionId: number | null;
  startedAtLabel?: string | null;
  durationLabel?: string | null;
  summary?: string | null;
}

export interface SessionTeamMembersPanelProps {
  teamMembers: readonly TeamMemberCardItem[];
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

/**
 * 右侧边栏小队成员分层面板：
 * 按「正在运行」「待处理 / 失败」「已完成」「未开始 / 已跳过」四段分层展示成员状态与耗时，
 * 已关联 Session 的成员支持点击在中区打开或聚焦对应 Tab。
 */
export function SessionTeamMembersPanel({
  teamMembers,
  activeMemberSessionId = null,
  onOpenMemberTab,
}: SessionTeamMembersPanelProps): ReactElement {
  const { t } = useI18n();

  if (teamMembers.length === 0) {
    return (
      <div className="session-subagent-panel">
        <div className="session-subagent-panel__empty">
          {t("agentsFeature.drawerMembersEmpty")}
        </div>
      </div>
    );
  }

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

  const groups = [
    {
      key: "running",
      titleKey: "agentsFeature.drawerGroupRunning",
      members: activeMembers,
    },
    {
      key: "failed",
      titleKey: "agentsFeature.drawerGroupFailed",
      members: failedMembers,
    },
    {
      key: "completed",
      titleKey: "agentsFeature.drawerGroupCompleted",
      members: completedMembers,
    },
    {
      key: "pendingOrSkipped",
      titleKey: "agentsFeature.drawerGroupPendingOrSkipped",
      members: pendingOrSkippedMembers,
    },
  ].filter((group) => group.members.length > 0);

  const renderMemberCard = (member: TeamMemberCardItem) => {
    const isClickable = member.sessionId != null;
    const isActive =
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
            <span className="session-subagent-panel__name">{member.name}</span>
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
      {groups.map((group) => (
        <Fragment key={group.key}>
          <div className="drawer-sec-title">
            {t(group.titleKey, { count: group.members.length })}
          </div>
          <div className="session-subagent-panel__list">
            {group.members.map(renderMemberCard)}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
