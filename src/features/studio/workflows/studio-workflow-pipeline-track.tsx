import { ArrowDown, ArrowUp, GripVertical, Plus } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactElement } from "react";

import { Badge, Button, Checkbox } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { getWorkflowNodeTypeLabel } from "./workflow-draft-utils";

interface StudioWorkflowPipelineTrackProps {
  nodes: readonly WorkflowNodeConfig[];
  selectedNodeId: string | null;
  selectedTeam: AgentTeamRecord | null;
  visibleProfiles: readonly AgentProfileRecord[];
  availableWorkflows?: readonly WorkflowDefinitionRecord[];
  onSelectNode: (nodeId: string) => void;
  onToggleNodeEnabled: (nodeId: string, enabled: boolean) => void;
  onReorderNodes: (fromIndex: number, toIndex: number) => void;
  onAppendNode: () => void;
}

export function StudioWorkflowPipelineTrack({
  nodes,
  selectedNodeId,
  selectedTeam,
  visibleProfiles,
  availableWorkflows = [],
  onSelectNode,
  onToggleNodeEnabled,
  onReorderNodes,
  onAppendNode,
}: StudioWorkflowPipelineTrackProps): ReactElement {
  const { t } = useI18n();
  const dragSourceIndexRef = useRef<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  function resolveNodeSummary(node: WorkflowNodeConfig): string {
    if (node.nodeType === "script") {
      return `$ ${node.command || t("studio.workflows.unconfiguredCommand")}`;
    }
    if (node.nodeType === "approval") {
      return `⏸ ${t("studio.workflows.approvalSummary")}`;
    }
    if (node.nodeType === "sub_workflow") {
      const target = availableWorkflows.find(
        (wf) => wf.id === node.subWorkflowId,
      );
      return target
        ? t("studio.workflows.subWorkflowSelectedSummary", {
            name: target.name,
          })
        : t("studio.workflows.unconfiguredSubWorkflow");
    }
    if (node.nodeType === "child_issues") {
      return t("studio.workflows.childIssuesSummary");
    }
    const member = selectedTeam?.members.find(
      (m) => m.id === node.teamMemberId,
    );
    if (!member) {
      return t("studio.workflows.unassignedMember");
    }
    const profile = visibleProfiles.find((p) => p.id === member.agentProfileId);
    const effectiveModel = node.modelOverride || member.defaultModel;
    return [member.name, profile?.name, effectiveModel]
      .filter((part): part is string => Boolean(part))
      .join(" · ");
  }

  function handleDragStart(index: number) {
    dragSourceIndexRef.current = index;
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>, index: number) {
    event.preventDefault();
    setDragOverIndex(index);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>, targetIndex: number) {
    event.preventDefault();
    setDragOverIndex(null);
    const fromIndex = dragSourceIndexRef.current;
    dragSourceIndexRef.current = null;
    if (fromIndex === null || fromIndex === targetIndex) {
      return;
    }
    onReorderNodes(fromIndex, targetIndex);
  }

  function handleDragEnd() {
    dragSourceIndexRef.current = null;
    setDragOverIndex(null);
  }

  return (
    <div
      className="studio-wf-rail"
      aria-label={t("studio.workflows.pipelineRailAria")}
    >
      <div className="studio-wf-anchor">
        <span>{t("studio.workflows.entryAnchor")}</span>
        <span className="text-[11px] text-muted-foreground">
          {t("studio.workflows.fixedAnchor")}
        </span>
      </div>

      {nodes.map((node, index) => {
        const isSelected = node.id === selectedNodeId;
        const rejectTarget = node.rejectToNodeId
          ? nodes.find((item) => item.id === node.rejectToNodeId)
          : undefined;
        const showConfirmAfter =
          (node.nodeType === "agent" ||
            node.nodeType === "sub_workflow" ||
            node.nodeType === "child_issues") &&
          node.requireConfirmAfter;
        const displayName = node.name || t("studio.workflows.untitledNode");

        return (
          <div
            key={node.id}
            draggable
            data-node-id={node.id}
            data-node-index={index}
            onDragStart={() => handleDragStart(index)}
            onDragOver={(event) => handleDragOver(event, index)}
            onDragLeave={() => setDragOverIndex(null)}
            onDrop={(event) => handleDrop(event, index)}
            onDragEnd={handleDragEnd}
            className={cn(
              "studio-wf-node",
              !node.enabled && "studio-wf-node--off",
              isSelected && "studio-wf-node--selected",
              dragOverIndex === index && "studio-wf-node--drag-over",
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                aria-current={isSelected ? "true" : "false"}
                aria-label={t("studio.workflows.selectNodeAria", {
                  name: displayName,
                })}
                onClick={() => onSelectNode(node.id)}
                className="studio-wf-node__select"
              >
                <span className="flex items-center gap-1.5">
                  <GripVertical
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="studio-wf-idx">{index + 1}</span>
                  <Badge variant="outline" className="shrink-0 text-[10.5px]">
                    {getWorkflowNodeTypeLabel(t, node.nodeType)}
                  </Badge>
                  <strong className="truncate text-[12.5px]">
                    {displayName}
                  </strong>
                </span>
                <span
                  className={cn(
                    "truncate text-[11.5px] text-muted-foreground",
                    node.nodeType === "script" && "font-mono",
                  )}
                >
                  {resolveNodeSummary(node)}
                </span>
              </button>

              <div className="flex shrink-0 items-center gap-1">
                {node.optional ? (
                  <label className="flex cursor-pointer items-center gap-1 pr-1 text-[11px] text-muted-foreground">
                    <Checkbox
                      checked={node.enabled}
                      onCheckedChange={(checked) =>
                        onToggleNodeEnabled(node.id, checked === true)
                      }
                    />
                    <span aria-hidden="true">
                      {t("studio.workflows.nodeEnabledLabel")}
                    </span>
                    <span className="sr-only">
                      {t("studio.workflows.nodeEnabledAria", {
                        name: displayName,
                      })}
                    </span>
                  </label>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("studio.workflows.moveNodeUp", {
                    name: displayName,
                  })}
                  disabled={index === 0}
                  onClick={() => onReorderNodes(index, index - 1)}
                >
                  <ArrowUp className="size-3" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("studio.workflows.moveNodeDown", {
                    name: displayName,
                  })}
                  disabled={index === nodes.length - 1}
                  onClick={() => onReorderNodes(index, index + 1)}
                >
                  <ArrowDown className="size-3" aria-hidden="true" />
                </Button>
              </div>
            </div>

            {node.nodeType === "interactive" ||
            showConfirmAfter ||
            rejectTarget ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {node.nodeType === "interactive" ? (
                  <Badge variant="secondary" className="text-[10.5px]">
                    {t("studio.workflows.interactivePauseMarker")}
                  </Badge>
                ) : showConfirmAfter ? (
                  <Badge variant="secondary" className="text-[10.5px]">
                    {t("studio.workflows.confirmAfterMarker")}
                  </Badge>
                ) : null}
                {rejectTarget ? (
                  <Badge variant="outline" className="text-[10.5px]">
                    {t("studio.workflows.rejectToMarker", {
                      name: rejectTarget.name,
                      max: node.maxReworks,
                    })}
                  </Badge>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full"
        onClick={onAppendNode}
      >
        <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
        {t("studio.workflows.appendNode")}
      </Button>

      <div className="studio-wf-anchor">
        <span>{t("studio.workflows.exitAnchor")}</span>
        <span className="text-[11px] text-muted-foreground">
          {t("studio.workflows.fixedAnchor")}
        </span>
      </div>
    </div>
  );
}
