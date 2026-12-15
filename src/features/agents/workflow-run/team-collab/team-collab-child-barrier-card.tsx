import { GitFork, Layers } from "lucide-react";
import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  ChildIssueRecord,
  ChildIssueStatus,
} from "../../../../shared/commands/workflow-directive-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { getIssueStageLabel } from "../../../../shared/issues/issue-stages";
import {
  WORKFLOW_NODE_STATUS_I18N_KEY,
  WORKFLOW_RUN_STATUS_I18N_KEY,
  getWorkflowStatusBadgeVariant,
} from "../workflow-run-node-labels";
import type { TeamCollabChildBarrierItem } from "./team-collab-types";

export interface TeamCollabChildBarrierCardProps {
  item: TeamCollabChildBarrierItem;
  onOpenChildRun?: (childRunId: number) => void;
  onOpenChildIssue?: (issueId: number) => void;
}

function classifyChildStatus(
  status: ChildIssueStatus,
): "completed" | "running" | "blocked" {
  if (status === "completed" || status === "cancelled") return "completed";
  if (status === "running" || status === "review") return "running";
  return "blocked";
}

function groupIssuesByStage(issues: readonly ChildIssueRecord[]): Array<{
  stage: number;
  issues: ChildIssueRecord[];
  runningCount: number;
  blockedCount: number;
  completedCount: number;
}> {
  const map = new Map<number, ChildIssueRecord[]>();
  for (const issue of issues) {
    const bucket = map.get(issue.stage) ?? [];
    bucket.push(issue);
    map.set(issue.stage, bucket);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a - b)
    .map(([stage, list]) => {
      const sorted = [...list].sort((a, b) => a.number - b.number);
      let runningCount = 0;
      let blockedCount = 0;
      let completedCount = 0;
      for (const issue of sorted) {
        const bucket = classifyChildStatus(issue.status);
        if (bucket === "completed") completedCount += 1;
        else if (bucket === "running") runningCount += 1;
        else blockedCount += 1;
      }
      return {
        stage,
        issues: sorted,
        runningCount,
        blockedCount,
        completedCount,
      };
    });
}

function resolveRunStatusLabel(
  status: string | null,
  t: ReturnType<typeof useI18n>["t"],
): string | null {
  if (!status) return null;
  if (status in WORKFLOW_RUN_STATUS_I18N_KEY) {
    return t(
      WORKFLOW_RUN_STATUS_I18N_KEY[
        status as keyof typeof WORKFLOW_RUN_STATUS_I18N_KEY
      ],
    );
  }
  return status;
}

/**
 * 渲染 `sub_workflow` 子工作流摘要与 `child_issues` 按 `stage` 分组的并行/阻塞进度条卡片。
 */
export function TeamCollabChildBarrierCard({
  item,
  onOpenChildRun,
  onOpenChildIssue,
}: TeamCollabChildBarrierCardProps): ReactElement {
  const { t } = useI18n();
  const nodeName = item.node?.name ?? "";

  if (item.barrierKind === "sub_workflow") {
    const nodeStatus = item.node?.status ?? "running";
    const childRunStatusLabel = resolveRunStatusLabel(item.childRunStatus, t);
    const childRunId = item.childRunId;

    return (
      <article
        className="tf-barrier-card"
        data-barrier-kind="sub_workflow"
        data-node-id={item.node?.nodeId ?? ""}
      >
        <div className="tf-directive-card__head">
          <div className="tf-head__left">
            <GitFork
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
            <strong className="tf-author">
              {t("agentsFeature.workflowRun.subworkflowBarrierTitle", {
                name: nodeName,
              })}
            </strong>
            <Badge variant={getWorkflowStatusBadgeVariant(nodeStatus)}>
              {t(WORKFLOW_NODE_STATUS_I18N_KEY[nodeStatus])}
            </Badge>
            {childRunId != null ? (
              <Badge variant="outline">
                {t("agentsFeature.workflowRun.subworkflowChildRunBadge", {
                  id: childRunId,
                })}
              </Badge>
            ) : null}
            {item.nestingDepth != null ? (
              <span className="tf-time">
                {t("agentsFeature.workflowRun.subworkflowDepthMeta", {
                  depth: item.nestingDepth,
                })}
              </span>
            ) : null}
            {childRunStatusLabel ? (
              <Badge variant="secondary">{childRunStatusLabel}</Badge>
            ) : null}
          </div>
          {onOpenChildRun && childRunId != null ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onOpenChildRun(childRunId)}
            >
              {t("agentsFeature.workflowRun.subworkflowOpenChildRun")}
            </Button>
          ) : null}
        </div>
        {item.summary ? (
          <p className="tf-barrier-card__summary">{item.summary}</p>
        ) : null}
      </article>
    );
  }

  const stageGroups = groupIssuesByStage(item.childIssues);
  const nodeStatus = item.node?.status ?? "waiting_children";

  return (
    <article
      className="tf-barrier-card"
      data-barrier-kind="child_issues"
      data-node-id={item.node?.nodeId ?? ""}
    >
      <div className="tf-directive-card__head">
        <div className="tf-head__left">
          <Layers
            aria-hidden="true"
            className="size-3.5 text-muted-foreground"
          />
          <strong className="tf-author">
            {t("agentsFeature.workflowRun.childBarrierTitle", {
              name: nodeName,
            })}
          </strong>
          <Badge variant={getWorkflowStatusBadgeVariant(nodeStatus)}>
            {t(WORKFLOW_NODE_STATUS_I18N_KEY[nodeStatus])}
          </Badge>
        </div>
      </div>

      {stageGroups.length === 0 ? (
        <p className="tf-time">
          {t("agentsFeature.workflowRun.childBarrierEmpty")}
        </p>
      ) : (
        <div className="tf-barrier-stages">
          {stageGroups.map((group) => {
            const total = group.issues.length;
            const allDone = group.completedCount === total;
            const isActive =
              !allDone &&
              (item.activeStage === group.stage || group.runningCount > 0);
            const stageBadgeKey = allDone
              ? "agentsFeature.workflowRun.childBarrierStageDone"
              : isActive
                ? "agentsFeature.workflowRun.childBarrierStageActive"
                : "agentsFeature.workflowRun.childBarrierStageBlocked";
            const pct = Math.round((group.completedCount / total) * 100);

            return (
              <div
                key={group.stage}
                className="tf-stage-group"
                data-testid={`child-barrier-stage-${group.stage}`}
              >
                <div className="tf-stage-group__head">
                  <div className="tf-head__left">
                    <span className="font-mono text-xs font-semibold">
                      {t("agentsFeature.workflowRun.childBarrierStageLabel", {
                        stage: group.stage,
                      })}
                    </span>
                    <Badge
                      variant={
                        allDone ? "secondary" : isActive ? "default" : "outline"
                      }
                    >
                      {t(stageBadgeKey)}
                    </Badge>
                  </div>
                  <div className="tf-stage-group__counts">
                    <span>
                      {t("agentsFeature.workflowRun.childBarrierCountRunning", {
                        count: group.runningCount,
                      })}
                    </span>
                    <span>
                      {t("agentsFeature.workflowRun.childBarrierCountBlocked", {
                        count: group.blockedCount,
                      })}
                    </span>
                    <span>
                      {t(
                        "agentsFeature.workflowRun.childBarrierCountCompleted",
                        { count: group.completedCount },
                      )}
                    </span>
                  </div>
                </div>

                <div className="tf-stage-progress" aria-hidden="true">
                  <div
                    className="tf-stage-progress__fill"
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <ul className="tf-stage-issues">
                  {group.issues.map((child) => (
                    <li key={child.id} className="tf-stage-issue">
                      {onOpenChildIssue ? (
                        <button
                          type="button"
                          className="tf-stage-issue__link"
                          onClick={() => onOpenChildIssue(child.id)}
                        >
                          #{child.number} {child.title}
                        </button>
                      ) : (
                        <span>
                          #{child.number} {child.title}
                        </span>
                      )}
                      <Badge variant="outline" className="text-[10px]">
                        {getIssueStageLabel(child.status, t)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}
