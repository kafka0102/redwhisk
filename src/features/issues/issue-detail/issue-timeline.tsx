import { useCallback, useEffect, useRef, useState } from "react";

import { AgentMarkdown } from "../../agents/message-stream/agent-markdown";
import { USER_PROFILE_CHANGED_EVENT } from "../../../shared/commands/user-profile-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { formatRelativeTime } from "../../../shared/time/relative-time";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import { getIssueTimeline, type IssueTimelineEntry } from "../issue-commands";
import {
  ISSUE_TIMELINE_CHANGED_EVENT,
  type IssueTimelineChangedEvent,
} from "../issue-timeline-commands";
import { IssueCommentComposer } from "./issue-comment-composer";
import { IssueTimelineAvatar } from "./issue-timeline-avatar";

interface IssueTimelineProps {
  projectId: number;
  issueId: number;
}

export function IssueTimeline({ projectId, issueId }: IssueTimelineProps) {
  const { messages, t } = useI18n();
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
        // 时间轴读取失败时保持评论输入与详情页可用，安全降级为空列表。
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

  // 评论自动发表、本地手动评论或远程时间轴同步后后端广播 issue-timeline-changed，
  // 据此刷新当前 Issue 的时间轴（payload 为空或未带 issueId 时也刷新，作为兜底）。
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

  const visibleEntries = timeline.key === timelineKey ? timeline.entries : [];
  const sectionTitle = t("issues.timelineCommentsTitle");

  return (
    <section aria-label={sectionTitle} className="issue-timeline">
      <div className="issue-detail__divider" />
      <div className="issue-timeline__header">
        <h2 className="issue-timeline__title">
          {`${sectionTitle} (${visibleEntries.length})`}
        </h2>
        <span className="issue-timeline__hint">
          {t("issues.timelineChronologicalHint")}
        </span>
      </div>
      {visibleEntries.length === 0 ? (
        <p className="issue-timeline__empty">{t("issues.timelineEmpty")}</p>
      ) : (
        <ol className="issue-timeline__entries">
          {visibleEntries.map((entry, index) => (
            <IssueTimelineEntryRow
              key={`${entry.actionType}-${entry.createdAt}-${index}`}
              entry={entry}
              messages={messages}
              t={t}
            />
          ))}
        </ol>
      )}
      <IssueCommentComposer
        key={timelineKey}
        issueId={issueId}
        projectId={projectId}
        onSubmitted={reload}
      />
    </section>
  );
}

function IssueTimelineEntryRow({
  entry,
  messages,
  t,
}: {
  entry: IssueTimelineEntry;
  messages: ReturnType<typeof useI18n>["messages"];
  t: ReturnType<typeof useI18n>["t"];
}) {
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

  const isProgressKind =
    entry.commentKind === "progress" || entry.commentKind === "delivery";
  const isComment =
    (entry.actionType === "issue_comment_added" ||
      entry.actionType === "remote_comment" ||
      isProgressKind) &&
    Boolean(entry.commentBody);
  const isProgress =
    isProgressKind ||
    entry.actionType === "agent_session_started" ||
    entry.actionType === "issue_status_changed" ||
    entry.actionType === "issue_review_marked" ||
    entry.actionType === "issue_completed";
  const sourceLabel = resolveTimelineSourceLabel(entry, messages.issues, t);

  const entryClassName = [
    "issue-timeline__entry",
    isComment ? "issue-timeline__entry--comment" : "",
    isProgress ? "issue-timeline__entry--progress" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li className={entryClassName}>
      <div className="issue-timeline__aside">
        <IssueTimelineAvatar actor={entry.actor} />
      </div>
      <div className="issue-timeline__main">
        <div className="issue-timeline__meta">
          <span className="issue-timeline__actor">{entry.actor.name}</span>
          {!isComment ? (
            <span className="issue-timeline__action">
              {actionText[entry.actionType]}
              {entry.actionType === "remote_origin" && entry.commentBody
                ? ` ${entry.commentBody}`
                : ""}
            </span>
          ) : null}
          <span className="issue-timeline__source">{sourceLabel}</span>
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
        </div>
        {isComment && entry.commentBody ? (
          <div className="issue-timeline__comment">
            <AgentMarkdown>{entry.commentBody}</AgentMarkdown>
          </div>
        ) : null}
      </div>
    </li>
  );
}

function resolveTimelineSourceLabel(
  entry: IssueTimelineEntry,
  issuesMessages: ReturnType<typeof useI18n>["messages"]["issues"],
  t: ReturnType<typeof useI18n>["t"],
): string {
  const rawLabel = entry.sourceLabel?.trim();
  if (rawLabel) {
    switch (rawLabel) {
      case "progress":
        return t("issues.timelineSourceProgress");
      case "delivery":
        return t("issues.timelineSourceDelivery");
      case "local":
        return issuesMessages.timelineSourceLocal;
      default:
        return rawLabel;
    }
  }
  return entry.source === "remote"
    ? issuesMessages.timelineSourceRemote
    : issuesMessages.timelineSourceLocal;
}

function isObjectPayload(payload: unknown): payload is Record<string, unknown> {
  return (
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
  );
}
