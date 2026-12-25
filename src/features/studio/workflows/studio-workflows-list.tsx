import { Plus, Search } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";

import { Badge, Button, Empty, EmptyTitle, Input } from "@/components/ui";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeType,
} from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { buildWorkflowChainSummary } from "./workflow-draft-utils";

const MAX_VISIBLE_NODES = 4;
const MAX_VISIBLE_PROJECTS = 2;

const NODE_TYPE_SHORT_KEYS: Record<WorkflowNodeType, string> = {
  interactive: "studio.workflows.nodeKindInteractive",
  agent: "studio.workflows.nodeKindAgent",
  script: "studio.workflows.nodeKindScript",
  approval: "studio.workflows.nodeKindApproval",
  sub_workflow: "studio.workflows.nodeKindSubWorkflow",
  child_issues: "studio.workflows.nodeKindChildIssues",
};

interface StudioWorkflowsListProps {
  workflows: readonly WorkflowDefinitionRecord[];
  teams: readonly AgentTeamRecord[];
  onOpenDetail: (workflowId: number) => void;
  onRequestDelete: (workflow: WorkflowDefinitionRecord) => void;
  onOpenCreate: () => void;
}

export function StudioWorkflowsList({
  workflows,
  teams,
  onOpenDetail,
  onRequestDelete,
  onOpenCreate,
}: StudioWorkflowsListProps): ReactElement {
  const { t } = useI18n();
  const [searchQuery, setSearchQuery] = useState("");

  const teamNameById = useMemo(
    () => new Map(teams.map((item) => [item.id, item.name])),
    [teams],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredWorkflows = useMemo(() => {
    if (!normalizedQuery) {
      return workflows;
    }
    return workflows.filter((workflow) => {
      if (workflow.name.toLowerCase().includes(normalizedQuery)) {
        return true;
      }
      const teamName = teamNameById.get(workflow.defaultTeamId);
      if (teamName && teamName.toLowerCase().includes(normalizedQuery)) {
        return true;
      }
      return workflow.boundProjectNames.some((projectName) =>
        projectName.toLowerCase().includes(normalizedQuery),
      );
    });
  }, [workflows, teamNameById, normalizedQuery]);

  return (
    <>
      <div className="studio-section__header">
        <div className="studio-section__header-left">
          <h3>{t("studio.workflows.title")}</h3>
          <Badge variant="outline" className="font-mono text-[11px]">
            {workflows.length}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="studio-search-mini">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <Input
              type="search"
              className="studio-search-mini__input h-auto border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:ring-0"
              aria-label={t("studio.workflows.searchPlaceholder")}
              placeholder={t("studio.workflows.searchPlaceholder")}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          <Button type="button" onClick={onOpenCreate}>
            <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.workflows.newWorkflow")}
          </Button>
        </div>
      </div>

      <div className="studio-section__body">
        <div className="studio-card-grid-container">
          {workflows.length === 0 ? (
            <Empty className="min-h-40 border border-border">
              <EmptyTitle>{t("studio.workflows.emptyTitle")}</EmptyTitle>
            </Empty>
          ) : filteredWorkflows.length === 0 ? (
            <Empty className="min-h-40 border border-border">
              <EmptyTitle>{t("studio.workflows.emptyFiltered")}</EmptyTitle>
            </Empty>
          ) : (
            <div className="studio-card-grid">
              {filteredWorkflows.map((workflow) => {
                const teamName = teamNameById.get(workflow.defaultTeamId);
                const enabledNodes = workflow.nodes.filter(
                  (node) => node.enabled,
                );
                const visibleNodes = enabledNodes.slice(0, MAX_VISIBLE_NODES);
                const extraNodesCount = enabledNodes.length - MAX_VISIBLE_NODES;
                const chainSummary = buildWorkflowChainSummary(workflow.nodes);
                const visibleProjects = workflow.boundProjectNames.slice(
                  0,
                  MAX_VISIBLE_PROJECTS,
                );
                const extraProjectsCount =
                  workflow.boundProjectNames.length - MAX_VISIBLE_PROJECTS;
                const runTotal = workflow.runStats?.runTotal ?? 0;
                const runActive = workflow.runStats?.runActive ?? 0;
                const successRate = workflow.runStats?.successRate;
                const avgScore = workflow.runStats?.avgScore;

                return (
                  <article key={workflow.id} className="studio-entity-card">
                    <div
                      role="button"
                      tabIndex={0}
                      className="studio-entity-card__main"
                      aria-label={t("studio.workflows.openWorkflowAria", {
                        name: workflow.name,
                      })}
                      onClick={() => onOpenDetail(workflow.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onOpenDetail(workflow.id);
                        }
                      }}
                    >
                      <div className="studio-entity-card__head">
                        <div className="studio-entity-card__title-wrap">
                          <span
                            className="studio-entity-card__title"
                            title={workflow.name}
                          >
                            {workflow.name}
                          </span>
                          {workflow.isDefault ? (
                            <Badge variant="secondary" className="shrink-0">
                              {t("studio.workflows.defaultBadge")}
                            </Badge>
                          ) : null}
                        </div>
                        <Badge
                          variant="outline"
                          title={teamName}
                          className={
                            teamName
                              ? "max-w-[140px] shrink-0 truncate text-muted-foreground"
                              : "shrink-0 text-muted-foreground"
                          }
                        >
                          {teamName ?? t("studio.workflows.unknownTeam")}
                        </Badge>
                      </div>

                      <div className="studio-entity-card__body">
                        <div
                          className="studio-pipeline-preview"
                          title={chainSummary || undefined}
                        >
                          {enabledNodes.length === 0 ? (
                            <span className="text-[11.5px] text-muted-foreground">
                              {t("studio.workflows.emptyNodesChain")}
                            </span>
                          ) : (
                            <>
                              {visibleNodes.map((node, index) => (
                                <span
                                  key={node.id}
                                  className="inline-flex items-center gap-[3px]"
                                >
                                  {index > 0 ? (
                                    <span
                                      className="studio-node-arrow"
                                      aria-hidden="true"
                                    >
                                      →
                                    </span>
                                  ) : null}
                                  <span
                                    className={
                                      node.optional
                                        ? "studio-node-pill studio-node-pill--opt"
                                        : "studio-node-pill"
                                    }
                                  >
                                    <span className="studio-node-pill__kind">
                                      {t(NODE_TYPE_SHORT_KEYS[node.nodeType])}
                                    </span>
                                    <span>
                                      {node.name}
                                      {node.optional ? "?" : ""}
                                      {node.rejectToNodeId ? "↺" : ""}
                                    </span>
                                  </span>
                                </span>
                              ))}
                              {extraNodesCount > 0 ? (
                                <>
                                  <span
                                    className="studio-node-arrow"
                                    aria-hidden="true"
                                  >
                                    →
                                  </span>
                                  <Badge
                                    variant="outline"
                                    className="font-mono text-[11px]"
                                  >
                                    {t("studio.workflows.moreNodes", {
                                      count: extraNodesCount,
                                    })}
                                  </Badge>
                                </>
                              ) : null}
                            </>
                          )}
                        </div>

                        <div className="studio-card-meta-row">
                          <span className="studio-card-meta-row__label">
                            {t("studio.workflows.boundProjectsLabel")}
                          </span>
                          <div className="studio-card-meta-row__chips">
                            {workflow.boundProjectNames.length === 0 ? (
                              <span className="text-[11.5px] text-muted-foreground">
                                {t("studio.workflows.unboundProject")}
                              </span>
                            ) : (
                              <>
                                {visibleProjects.map((projectName) => (
                                  <Badge
                                    key={projectName}
                                    variant="outline"
                                    className="font-normal"
                                  >
                                    {projectName}
                                  </Badge>
                                ))}
                                {extraProjectsCount > 0 ? (
                                  <Badge
                                    variant="outline"
                                    className="font-mono text-[11px]"
                                  >
                                    {t("studio.workflows.moreProjects", {
                                      count: extraProjectsCount,
                                    })}
                                  </Badge>
                                ) : null}
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="studio-stat-strip studio-stat-strip--4">
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.workflows.statNodes")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {enabledNodes.length}
                          </span>
                        </div>
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.workflows.statRuns")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {runTotal}
                            {runActive > 0 ? (
                              <span className="studio-stat-cell__sub">
                                <span
                                  className="studio-status-dot studio-status-dot--running"
                                  aria-hidden="true"
                                />
                                {runActive}
                              </span>
                            ) : null}
                          </span>
                        </div>
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.workflows.statSuccessRate")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {successRate != null ? `${successRate}%` : "—"}
                          </span>
                        </div>
                        <div className="studio-stat-cell">
                          <span className="studio-stat-cell__label">
                            {t("studio.workflows.statAvgScore")}
                          </span>
                          <span className="studio-stat-cell__val">
                            {avgScore != null ? String(avgScore) : "—"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="studio-card-foot-bar">
                      {runActive > 0 ? (
                        <span className="inline-flex items-center gap-1.5 text-[var(--color-lane-running-marker)]">
                          <span
                            className="studio-status-dot studio-status-dot--running"
                            aria-hidden="true"
                          />
                          {t("studio.workflows.statusRunning", {
                            count: runActive,
                          })}
                        </span>
                      ) : runTotal > 0 ? (
                        <span>{t("studio.workflows.statusIdle")}</span>
                      ) : (
                        <span>{t("studio.workflows.statusNeverRun")}</span>
                      )}
                      <div className="studio-entity-card__actions">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label={t("studio.workflows.arrangeAria", {
                            name: workflow.name,
                          })}
                          onClick={() => onOpenDetail(workflow.id)}
                        >
                          {t("studio.workflows.arrange")}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          aria-label={t("studio.workflows.deleteAria", {
                            name: workflow.name,
                          })}
                          onClick={(event) => {
                            event.stopPropagation();
                            onRequestDelete(workflow);
                          }}
                        >
                          {t("studio.workflows.delete")}
                        </Button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
