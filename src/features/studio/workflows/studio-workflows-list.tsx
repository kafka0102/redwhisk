import { Plus } from "lucide-react";
import type { ReactElement } from "react";

import {
  Badge,
  Button,
  Empty,
  EmptyTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { buildWorkflowChainSummary } from "./workflow-draft-utils";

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

  return (
    <>
      <div className="studio-section__header">
        <h3>{t("studio.workflows.title")}</h3>
        <Button type="button" onClick={onOpenCreate}>
          <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
          {t("studio.workflows.newWorkflow")}
        </Button>
      </div>

      <div className="studio-section__body">
        {workflows.length === 0 ? (
          <Empty className="min-h-40 border border-border">
            <EmptyTitle>{t("studio.workflows.emptyTitle")}</EmptyTitle>
          </Empty>
        ) : (
          <div className="min-w-0 overflow-x-auto rounded-[var(--radius-card)] border border-border bg-card">
            <Table
              aria-label={t("studio.workflows.tableLabel")}
              className="min-w-[780px]"
            >
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>{t("studio.workflows.colName")}</TableHead>
                  <TableHead className="w-40">
                    {t("studio.workflows.colDefaultTeam")}
                  </TableHead>
                  <TableHead>
                    {t("studio.workflows.colPipelineNodes")}
                  </TableHead>
                  <TableHead className="w-44">
                    {t("studio.workflows.colBoundProjects")}
                  </TableHead>
                  <TableHead className="w-32">
                    {t("studio.workflows.colActions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {workflows.map((workflow) => {
                  const team = teams.find(
                    (item) => item.id === workflow.defaultTeamId,
                  );
                  const chainSummary = buildWorkflowChainSummary(
                    workflow.nodes,
                  );
                  return (
                    <TableRow key={workflow.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-auto px-0 font-semibold hover:bg-transparent"
                            onClick={() => onOpenDetail(workflow.id)}
                          >
                            {workflow.name}
                          </Button>
                          {workflow.isDefault ? (
                            <Badge variant="secondary">
                              {t("studio.workflows.defaultBadge")}
                            </Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        {team ? team.name : t("studio.workflows.unknownTeam")}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {chainSummary || t("studio.workflows.emptyNodesChain")}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {workflow.boundProjectNames.length > 0
                          ? workflow.boundProjectNames.join(", ")
                          : t("studio.workflows.unboundProject")}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <Button
                            type="button"
                            variant="link"
                            aria-label={t("studio.workflows.arrangeAria", {
                              name: workflow.name,
                            })}
                            className="h-auto p-0 font-semibold hover:no-underline"
                            onClick={() => onOpenDetail(workflow.id)}
                          >
                            {t("studio.workflows.arrange")}
                          </Button>
                          <Button
                            type="button"
                            variant="link"
                            aria-label={t("studio.workflows.deleteAria", {
                              name: workflow.name,
                            })}
                            className="h-auto p-0 font-semibold text-destructive hover:no-underline"
                            onClick={() => onRequestDelete(workflow)}
                          >
                            {t("studio.workflows.delete")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </>
  );
}
