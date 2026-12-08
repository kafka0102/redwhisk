import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

import defaultUserProfile from "@/assets/images/default_user_profile.png";

import { AgentMarkdown } from "../../agents/message-stream/agent-markdown";
import { getAgentLogoSrc } from "../../agents/agent-visuals";
import { USER_PROFILE_CHANGED_EVENT } from "../../../shared/commands/user-profile-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { formatRelativeTime } from "../../../shared/time/relative-time";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import {
  getIssueTimeline,
  type IssueTimelineActor,
  type IssueTimelineEntry,
} from "../issue-commands";
import {
  ISSUE_TIMELINE_CHANGED_EVENT,
  type IssueTimelineChangedEvent,
} from "../issue-timeline-commands";

interface IssueTimelineProps {
  projectId: number;
  issueId: number;
}

export function IssueTimeline({ projectId, issueId }: IssueTimelineProps) {
  const { messages } = useI18n();
  const timelineKey = `${projectId}:${issueId}`;
  const [timeline, setTimeline] = useState({
    key: timelineKey,
    entries: [] as IssueTimelineEntry[],
  });
  const requestIdRef = useRef(0);
  const isMountedRef = useRef(true);

  const reload = useCallback(() => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;

    void getIssueTimeline({ projectId, issueId })
      .then((response) => {
        if (isMountedRef.current && requestId === requestIdRef.current) {
          setTimeline({ key: timelineKey, entries: response.entries });
        }
      })
      .catch(() => {
        // 时间轴读取失败时保持详情可用，并安全降级为不显示模块。
      });
  }, [issueId, projectId, timelineKey]);

  useEffect(() => {
    isMountedRef.current = true;
    reload();

    return () => {
      isMountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, [reload]);

  // 评论自动发表或远程时间轴同步后后端广播 issue-timeline-changed，据此刷新当前 Issue 的时间轴
  //（payload 为空或未带 issueId 时也刷新，作为兜底）。
  useTauriEvent<IssueTimelineChangedEvent | null | undefined>(
    ISSUE_TIMELINE_CHANGED_EVENT,
    (payload) => {
      const changedIssueId = isObjectPayload(payload) ? payload.issueId : null;
      if (changedIssueId == null || changedIssueId === issueId) {
        reload();
      }
    },
  );

  // 设置页更新用户档案头像后，重新拉取时间轴以刷新本地用户条目的 avatarPath。
  useTauriEvent<unknown>(USER_PROFILE_CHANGED_EVENT, (payload) => {
    if (!isObjectPayload(payload)) {
      return;
    }
    reload();
  });

  if (timeline.key !== timelineKey || timeline.entries.length === 0) {
    return null;
  }

  return (
    <section
      aria-label={messages.issues.timelineTitle}
      className="issue-timeline"
    >
      <div className="issue-detail__divider" />
      <h2 className="issue-timeline__title">{messages.issues.timelineTitle}</h2>
      <ol className="issue-timeline__entries">
        {timeline.entries.map((entry, index) => (
          <IssueTimelineEntryRow
            key={`${entry.actionType}-${entry.createdAt}-${index}`}
            entry={entry}
          />
        ))}
      </ol>
    </section>
  );
}

function IssueTimelineEntryRow({ entry }: { entry: IssueTimelineEntry }) {
  const { messages } = useI18n();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const avatarSrc = resolveActorAvatar(entry.actor, failedSrc);
  const actionText: Record<IssueTimelineEntry["actionType"], string> = {
    issue_created: messages.issues.timelineCreated,
    agent_session_started: messages.issues.timelineAgentSessionStarted,
    issue_review_marked: messages.issues.timelineReviewMarked,
    issue_status_changed: messages.issues.timelineStatusChanged,
    issue_completed: messages.issues.timelineCompleted,
    issue_comment_added: messages.issues.timelineCommentAdded,
    remote_comment: messages.issues.timelineSourceRemote,
    remote_event: messages.issues.timelineRemoteEvent,
    remote_origin: messages.issues.timelineRemoteOrigin,
  };

  const isComment =
    (entry.actionType === "issue_comment_added" ||
      entry.actionType === "remote_comment") &&
    Boolean(entry.commentBody);
  const sourceLabel =
    entry.source === "remote"
      ? messages.issues.timelineSourceRemote
      : messages.issues.timelineSourceLocal;

  return (
    <li
      className={
        isComment
          ? "issue-timeline__entry issue-timeline__entry--comment"
          : "issue-timeline__entry"
      }
    >
      <span aria-hidden="true" className="issue-timeline__node" />
      <div className="issue-timeline__meta">
        <img
          alt=""
          className="issue-timeline__avatar"
          src={avatarSrc}
          onError={() => {
            if (avatarSrc !== defaultUserProfile) {
              setFailedSrc(avatarSrc);
            }
          }}
        />
        <span className="issue-timeline__actor">{entry.actor.name}</span>
        {!isComment ? (
          <span className="issue-timeline__action">
            {actionText[entry.actionType]}
            {entry.actionType === "remote_origin" && entry.commentBody
              ? ` ${entry.commentBody}`
              : ""}
          </span>
        ) : null}
        <time
          className="issue-timeline__time"
          dateTime={new Date(entry.createdAt).toISOString()}
        >
          {formatRelativeTime(entry.createdAt, {
            justNow: messages.issues.timelineJustNow,
            minutesAgo: messages.issues.timelineMinutesAgo,
            hoursAgo: messages.issues.timelineHoursAgo,
            daysAgo: messages.issues.timelineDaysAgo,
            monthsAgo: messages.issues.timelineMonthsAgo,
            yearsAgo: messages.issues.timelineYearsAgo,
          })}
        </time>
        <span className="issue-timeline__source">{sourceLabel}</span>
      </div>
      {isComment && entry.commentBody ? (
        <div className="issue-timeline__comment">
          <AgentMarkdown>{entry.commentBody}</AgentMarkdown>
        </div>
      ) : null}
    </li>
  );
}

function isObjectPayload(payload: unknown): payload is Record<string, unknown> {
  return (
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
  );
}

function resolveActorAvatar(
  actor: IssueTimelineActor,
  failedSrc: string | null,
): string {
  if (actor.actorKind === "agent") {
    return getAgentLogoSrc(actor.agentType ?? "codex");
  }
  const candidate = resolveCandidateAvatarSrc(actor);
  if (candidate !== null && failedSrc !== candidate) {
    return candidate;
  }
  return defaultUserProfile;
}

function resolveCandidateAvatarSrc(actor: IssueTimelineActor): string | null {
  if (actor.actorKind === "remote") {
    const url = actor.avatarUrl?.trim();
    return url ? url : null;
  }
  const path = actor.avatarPath?.trim();
  return path ? convertFileSrc(path) : null;
}
