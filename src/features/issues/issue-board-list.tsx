import { Bot, GitPullRequest, Play } from "lucide-react";
import { useState, type JSX, type ReactNode } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import { CenteredLoading } from "@/components/ui/centered-loading";
import { getIssueStageLabel } from "../../shared/issues/issue-stages";
import { IssueAssigneeAvatar } from "./issue-assignee-avatar";
import {
  issueBoardNumberLabel,
  issueExecutionBadgeLabel,
  readIssueMirrorView,
  type IssueListBucket,
} from "./issue-board-list-model";
import type { IssueRecord } from "./issue-commands";
import { IssueLabelRow } from "./issue-label-row";
import { formatIssueAge, linkedRequestLabel } from "./issue-mirror-fields";
import { IssueSourceMark } from "./issue-source-mark";

export function IssueBoardList({
  issues,
  isLoading,
  bucket,
  selectedIssueId,
  toDescriptionExcerpt,
  onOpenIssue,
  onRunIssue,
  renderRowProject,
}: {
  issues: IssueRecord[];
  isLoading: boolean;
  bucket: IssueListBucket;
  selectedIssueId: number | null;
  toDescriptionExcerpt: (markdown: string) => string;
  onOpenIssue: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  onRunIssue?: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  renderRowProject?: (issue: IssueRecord) => ReactNode;
}): JSX.Element {
  const { t } = useI18n();
  const [now] = useState(() => Date.now());
  const emptyLabel =
    bucket === "open" ? t("issues.emptyOpenList") : t("issues.emptyClosedList");
  return (
    <section aria-label={t("issues.issueList")} className="issue-board-list">
      {isLoading ? (
        <CenteredLoading label={t("issues.loadingIssues")} variant="overlay" />
      ) : null}
      {!isLoading && issues.length === 0 ? (
        <p className="issue-board-list__empty">{emptyLabel}</p>
      ) : null}
      {issues.map((issue) => (
        <IssueListRow
          isSelected={issue.id === selectedIssueId}
          issue={issue}
          key={issue.id}
          now={now}
          renderRowProject={renderRowProject}
          toDescriptionExcerpt={toDescriptionExcerpt}
          onOpenIssue={onOpenIssue}
          onRunIssue={onRunIssue}
        />
      ))}
    </section>
  );
}

function IssueListRow({
  issue,
  now,
  isSelected,
  toDescriptionExcerpt,
  onOpenIssue,
  onRunIssue,
  renderRowProject,
}: {
  issue: IssueRecord;
  now: number;
  isSelected: boolean;
  toDescriptionExcerpt: (markdown: string) => string;
  onOpenIssue: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  onRunIssue?: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  renderRowProject?: (issue: IssueRecord) => ReactNode;
}): JSX.Element {
  const { messages, t } = useI18n();
  const mirror = readIssueMirrorView(issue);
  const requestLabel = linkedRequestLabel(mirror);
  const execLabel = issueExecutionBadgeLabel(issue, t);
  const projectBadge = renderRowProject?.(issue) ?? null;
  const showLaunch =
    issue.status === "backlog" &&
    issue.linkedSessionId == null &&
    onRunIssue != null;
  const excerpt = issue.description
    ? toDescriptionExcerpt(issue.description)
    : "";
  return (
    <article className="issue-list-row">
      <button
        aria-label={issue.title}
        aria-pressed={isSelected}
        className="issue-list-row__hit"
        type="button"
        onClick={(event) => onOpenIssue(issue, event.currentTarget)}
      />
      <div className="issue-list-row__top">
        <span className="issue-list-row__title">
          <span
            aria-hidden="true"
            className={`issue-list-row__stage-dot issue-list-row__stage-dot--${issue.status}`}
          />
          <IssueSourceMark mirror={mirror} />
          <span className="issue-list-row__id">
            {issueBoardNumberLabel(issue.number, mirror)}
          </span>
          <span className="issue-list-row__name">{issue.title}</span>
          {projectBadge}
        </span>
        <span className="issue-list-row__aside">
          {requestLabel ? (
            <span className="issue-list-row__badge">
              <GitPullRequest aria-hidden="true" size={11} strokeWidth={2} />
              <span>{requestLabel}</span>
            </span>
          ) : null}
          {execLabel ? (
            <span
              className="issue-list-row__badge"
              data-exec-status={issue.linkedSessionStatus ?? undefined}
            >
              <Bot aria-hidden="true" size={11} strokeWidth={2} />
              <span>{execLabel}</span>
            </span>
          ) : null}
          <span
            className={`issue-list-row__stage-badge issue-list-row__stage-badge--${issue.status}`}
          >
            <span
              aria-hidden="true"
              className={`issue-list-row__stage-dot issue-list-row__stage-dot--${issue.status}`}
            />
            <span>{getIssueStageLabel(issue.status, t)}</span>
          </span>
          <span>
            {formatIssueAge(issue.updatedAt, now, {
              justNow: t("issues.timelineJustNow"),
              minutesAgo: (minutes) =>
                t("issues.timelineMinutesAgo", { minutes }),
              hoursAgo: (hours) => t("issues.timelineHoursAgo", { hours }),
              daysAgo: (days) => t("issues.timelineDaysAgo", { days }),
              monthsAgo: (months) => t("issues.timelineMonthsAgo", { months }),
              yearsAgo: (years) => t("issues.timelineYearsAgo", { years }),
            })}
          </span>
          <IssueAssigneeAvatar issue={issue} />
          {showLaunch ? (
            <button
              aria-label={`${messages.issues.run} ${issue.title}`}
              className="issue-list-row__run"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRunIssue(issue, event.currentTarget);
              }}
            >
              <Play
                aria-hidden="true"
                fill="none"
                size={11}
                stroke="currentColor"
                strokeWidth={2}
              />
              <span>{t("issues.launch")}</span>
            </button>
          ) : null}
        </span>
      </div>
      {excerpt ? (
        <span className="issue-list-row__summary">{excerpt}</span>
      ) : null}
      <IssueLabelRow id={`issue-list-labels-${issue.id}`} issue={issue} />
    </article>
  );
}
