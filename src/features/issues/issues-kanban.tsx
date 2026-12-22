import { Bot, GitPullRequest, LoaderCircle, Play } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import type { IssueRecord, IssueStatus } from "./issue-commands";
import {
  formatIssueAge,
  linkedRequestLabel,
  readIssueMirror,
  toBoardRecord,
} from "./issue-mirror-fields";
import { IssueAssigneeAvatar } from "./issue-assignee-avatar";
import {
  issueBoardNumberLabel,
  issueExecutionBadgeLabel,
} from "./issue-board-list-model";
import { issueHasVisibleLabels } from "./issue-label-partition";
import { IssueCardLabelRow } from "./issue-card-label-row";
import { IssueSourceMark } from "./issue-source-mark";
import { useI18n } from "../../shared/i18n/i18n";
import { CenteredLoading } from "@/components/ui/centered-loading";

/** 滚动到距底部多少像素时触发加载下一页。 */
const ISSUE_LANE_LOAD_MORE_THRESHOLD = 80;

interface IssueLane {
  status: IssueStatus;
  label: string;
  issues: IssueRecord[];
  /** 该甬道（状态）下的 Issue 总数，由后端按状态分组统计返回。 */
  total: number;
}

/** 看板只关心每个甬道是否还有更多、是否正在加载更多。 */
interface LaneLoadStateView {
  hasMore: boolean;
  isLoadingMore: boolean;
}

interface IssuesKanbanProps {
  isLoading: boolean;
  lanes: IssueLane[];
  selectedIssueId: number | null;
  cardRefs: React.RefObject<Map<number, HTMLButtonElement>>;
  laneLoadState: Record<IssueStatus, LaneLoadStateView>;
  onOpenIssue: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  onRunIssue: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  canRunIssue: (
    issue: Pick<IssueRecord, "status" | "linkedSessionId">,
  ) => boolean;
  toDescriptionExcerpt: (markdown: string) => string;
  onLoadMore: (status: IssueStatus) => void;
  onMoveIssueStatus?: (issue: IssueRecord, targetStatus: IssueStatus) => void;
  sourceMode?: "local" | "remote" | "mixed" | null;
  renderIssueProjectBadge?: (issue: IssueRecord) => ReactNode;
}

export function IssuesKanban({
  isLoading,
  lanes,
  selectedIssueId,
  cardRefs,
  laneLoadState,
  onOpenIssue,
  onRunIssue,
  canRunIssue,
  toDescriptionExcerpt,
  onLoadMore,
  onMoveIssueStatus,
  sourceMode = null,
  renderIssueProjectBadge,
}: IssuesKanbanProps) {
  const { messages } = useI18n();
  const [draggingIssueId, setDraggingIssueId] = useState<number | null>(null);
  const allIssues = lanes.flatMap((lane) => lane.issues);

  return (
    <section
      className="issues-kanban"
      aria-label={messages.issues.issuesKanban}
      data-lane-count={lanes.length}
      style={{ "--issue-lane-count": lanes.length } as CSSProperties}
    >
      {isLoading ? (
        <CenteredLoading
          label={messages.issues.loadingIssues}
          variant="overlay"
        />
      ) : null}
      {lanes.map((lane) => {
        const laneView = laneLoadState[lane.status];
        return (
          <section
            key={lane.status}
            aria-label={lane.label}
            className={`issue-lane issue-lane--${lane.status}`}
            onDragOver={
              onMoveIssueStatus
                ? (event) => {
                    event.preventDefault();
                    if (event.dataTransfer) {
                      event.dataTransfer.dropEffect = "move";
                    }
                  }
                : undefined
            }
            onDrop={
              onMoveIssueStatus
                ? (event) => {
                    event.preventDefault();
                    const rawId =
                      event.dataTransfer?.getData("text/plain")?.trim() ?? "";
                    const parsedId = rawId.length > 0 ? Number(rawId) : NaN;
                    const targetId = Number.isFinite(parsedId)
                      ? parsedId
                      : draggingIssueId;
                    setDraggingIssueId(null);
                    if (targetId == null) {
                      return;
                    }
                    const draggedIssue = allIssues.find(
                      (item) => item.id === targetId,
                    );
                    if (!draggedIssue || draggedIssue.status === lane.status) {
                      return;
                    }
                    onMoveIssueStatus(draggedIssue, lane.status);
                  }
                : undefined
            }
          >
            <div className="issue-lane__header">
              <div className="issue-lane__title-row">
                <span className="issue-lane__status-dot" aria-hidden="true" />
                <h3>{lane.label}</h3>
                <span className="issue-lane__count">{lane.total}</span>
              </div>
            </div>
            <div
              className="issue-lane__cards"
              role="list"
              onScroll={(event) => {
                if (isLoading) {
                  return;
                }
                if (!laneView || !laneView.hasMore || laneView.isLoadingMore) {
                  return;
                }
                const target = event.currentTarget;
                if (target.scrollHeight === 0) {
                  return;
                }
                if (
                  target.scrollHeight - target.clientHeight - target.scrollTop <
                  ISSUE_LANE_LOAD_MORE_THRESHOLD
                ) {
                  onLoadMore(lane.status);
                }
              }}
            >
              {lane.issues.map((issue) => (
                <IssueCard
                  key={issue.id}
                  issue={issue}
                  isSelected={issue.id === selectedIssueId}
                  cardRefs={cardRefs}
                  canRunIssue={canRunIssue}
                  draggable={Boolean(onMoveIssueStatus)}
                  toDescriptionExcerpt={toDescriptionExcerpt}
                  sourceMode={sourceMode}
                  onDragStartIssue={() => setDraggingIssueId(issue.id)}
                  onDragEndIssue={() => setDraggingIssueId(null)}
                  onOpenIssue={onOpenIssue}
                  onRunIssue={onRunIssue}
                  renderIssueProjectBadge={renderIssueProjectBadge}
                />
              ))}
              {!isLoading && lane.issues.length === 0 ? (
                <p className="issue-lane__empty">{messages.issues.emptyLane}</p>
              ) : null}
              {laneView?.isLoadingMore ? (
                <div className="issue-lane__load-more" role="status">
                  <LoaderCircle
                    aria-hidden="true"
                    className="issue-lane__load-more-spinner"
                    size={13}
                    strokeWidth={2}
                  />
                  <span>{messages.issues.loadingMore}</span>
                </div>
              ) : null}
            </div>
          </section>
        );
      })}
    </section>
  );
}

function IssueCard({
  issue,
  isSelected,
  cardRefs,
  canRunIssue,
  draggable,
  toDescriptionExcerpt,
  sourceMode,
  onDragStartIssue,
  onDragEndIssue,
  onOpenIssue,
  onRunIssue,
  renderIssueProjectBadge,
}: {
  issue: IssueRecord;
  isSelected: boolean;
  cardRefs: React.RefObject<Map<number, HTMLButtonElement>>;
  canRunIssue: (
    issue: Pick<IssueRecord, "status" | "linkedSessionId">,
  ) => boolean;
  draggable: boolean;
  toDescriptionExcerpt: (markdown: string) => string;
  sourceMode: "local" | "remote" | "mixed" | null;
  onDragStartIssue: () => void;
  onDragEndIssue: () => void;
  onOpenIssue: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  onRunIssue: (issue: IssueRecord, trigger: HTMLElement | null) => void;
  renderIssueProjectBadge?: (issue: IssueRecord) => ReactNode;
}) {
  const { messages, t } = useI18n();
  const [now] = useState(() => Date.now());
  const mirror = readIssueMirror(toBoardRecord(issue));
  const metaId = `issue-card-meta-${issue.id}`;
  const titleIdentityId = `issue-card-identity-${issue.id}`;
  const descriptionId = `issue-card-description-${issue.id}`;
  const labelsId = `issue-card-labels-${issue.id}`;
  const hasLabels = issueHasVisibleLabels(issue);
  const isRunnable = canRunIssue(issue);
  const projectBadge = renderIssueProjectBadge?.(issue) ?? null;
  const hasProjectBadge = projectBadge !== null;
  const tone =
    mirror.syncStatus === "error"
      ? "error"
      : sourceMode === "mixed" && mirror.source === "remote"
        ? "info"
        : undefined;
  const issueNumber = issueBoardNumberLabel(issue.number, mirror);
  const requestLabel = linkedRequestLabel(mirror);
  const execLabel = issueExecutionBadgeLabel(issue, t);
  const showLaunch = issue.status === "backlog" && isRunnable;
  const hasRightFoot = showLaunch || execLabel != null || requestLabel != null;
  const hasFoot = hasLabels || hasRightFoot;
  const issueIdentity = (
    <>
      <IssueSourceMark mirror={mirror} />
      <span className="issue-card__id">{issueNumber}</span>
    </>
  );
  const describedBy = [
    metaId,
    hasProjectBadge ? titleIdentityId : null,
    issue.description ? descriptionId : null,
    hasLabels ? labelsId : null,
  ]
    .filter((value): value is string => value != null)
    .join(" ");

  return (
    <div role="listitem">
      <div
        className="issue-card__shell"
        data-tone={tone}
        draggable={draggable}
        onDragStart={
          draggable
            ? (event) => {
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", String(issue.id));
                }
                onDragStartIssue();
              }
            : undefined
        }
        onDragEnd={draggable ? onDragEndIssue : undefined}
      >
        <button
          ref={(element) => {
            if (element) {
              cardRefs.current.set(issue.id, element);
            } else {
              cardRefs.current.delete(issue.id);
            }
          }}
          aria-describedby={describedBy}
          aria-label={issue.title}
          aria-pressed={isSelected}
          className="issue-card issue-card__hit"
          type="button"
          onClick={(event) => onOpenIssue(issue, event.currentTarget)}
        />
        <span className="issue-card__meta-row" id={metaId}>
          <span className="issue-card__id-line">
            {hasProjectBadge ? projectBadge : issueIdentity}
          </span>
          <span className="issue-card__meta-aside">
            <span className="issue-card__updated">
              {formatIssueAge(issue.updatedAt, now, {
                justNow: t("issues.timelineJustNow"),
                minutesAgo: (minutes) =>
                  t("issues.timelineMinutesAgo", { minutes }),
                hoursAgo: (hours) => t("issues.timelineHoursAgo", { hours }),
                daysAgo: (days) => t("issues.timelineDaysAgo", { days }),
                monthsAgo: (months) =>
                  t("issues.timelineMonthsAgo", { months }),
                yearsAgo: (years) => t("issues.timelineYearsAgo", { years }),
              })}
            </span>
            <IssueAssigneeAvatar issue={issue} />
          </span>
        </span>
        <div className="issue-card__body-row">
          <div className="issue-card__body">
            {hasProjectBadge ? (
              <span className="issue-card__title-row">
                <span
                  className="issue-card__title-identity"
                  id={titleIdentityId}
                >
                  {issueIdentity}
                </span>
                <span className="issue-card__title">{issue.title}</span>
              </span>
            ) : (
              <span className="issue-card__title">{issue.title}</span>
            )}
            {mirror.remoteClosedWhileRunning ? (
              <span className="issue-card__remote-note">
                {t("issues.remoteClosed")}
              </span>
            ) : null}
            {mirror.remoteReopened ? (
              <span className="issue-card__remote-note">
                {t("issues.remoteReopened")}
              </span>
            ) : null}
            {mirror.syncStatus === "error" ? (
              <span className="issue-card__remote-note">
                {t("issues.syncFailed")}
              </span>
            ) : null}
            {issue.description ? (
              <span className="issue-card__description" id={descriptionId}>
                {toDescriptionExcerpt(issue.description)}
              </span>
            ) : null}
          </div>
        </div>
        {hasFoot ? (
          <div className="issue-card__foot">
            {hasLabels ? (
              <IssueCardLabelRow id={labelsId} issue={issue} />
            ) : null}
            {hasRightFoot ? (
              <span className="issue-card__foot-right">
                {requestLabel ? (
                  <span className="issue-card__foot-badge">
                    <GitPullRequest
                      aria-hidden="true"
                      size={11}
                      strokeWidth={2}
                    />
                    <span>{requestLabel}</span>
                  </span>
                ) : null}
                {execLabel ? (
                  <span
                    className="issue-card__foot-badge"
                    data-exec-status={issue.linkedSessionStatus ?? undefined}
                  >
                    <Bot aria-hidden="true" size={11} strokeWidth={2} />
                    <span>{execLabel}</span>
                  </span>
                ) : null}
                {showLaunch ? (
                  <button
                    aria-label={`${messages.issues.run} ${issue.title}`}
                    className="issue-card__run"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRunIssue(issue, event.currentTarget);
                    }}
                  >
                    <Play
                      aria-hidden="true"
                      fill="none"
                      size={12}
                      stroke="currentColor"
                      strokeWidth={2}
                    />
                    <span>{t("issues.launch")}</span>
                  </button>
                ) : null}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
