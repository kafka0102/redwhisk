import { Trash2 } from "lucide-react";
import type { ReactElement } from "react";

import {
  Badge,
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { TeamMemberRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
  WorkflowNodeType,
  WorkflowReportMode,
} from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioMarkdownEditor } from "../components/studio-markdown-editor";
import type { ProfileModelsCacheEntry } from "../../../shared/agent-models/use-agent-profile-models-cache";
import { StudioWorkflowNodePrimitiveFields } from "./studio-workflow-node-primitive-fields";
import {
  getWorkflowNodeTypeLabel,
  getWorkflowReportModeLabel,
} from "./workflow-draft-utils";

const UNASSIGNED_VALUE = "__none__";

const NODE_TYPES: readonly WorkflowNodeType[] = [
  "interactive",
  "agent",
  "script",
  "approval",
  "sub_workflow",
  "child_issues",
];

const REPORT_MODES: readonly WorkflowReportMode[] = ["card", "comment", "none"];

interface StudioWorkflowNodeInspectorProps {
  node: WorkflowNodeConfig;
  nodes: readonly WorkflowNodeConfig[];
  selectedIndex: number;
  teamMembers: readonly TeamMemberRecord[];
  modelsEntry: ProfileModelsCacheEntry | undefined;
  currentWorkflowId?: number;
  availableWorkflows?: readonly WorkflowDefinitionRecord[];
  canRemoveNode: boolean;
  onUpdateNode: (patch: Partial<WorkflowNodeConfig>) => void;
  onRequestRemoveNode: () => void;
  onRefreshModels: (profileId: number) => void;
}

export function StudioWorkflowNodeInspector({
  node,
  nodes,
  selectedIndex,
  teamMembers,
  modelsEntry,
  currentWorkflowId,
  availableWorkflows,
  canRemoveNode,
  onUpdateNode,
  onRequestRemoveNode,
  onRefreshModels,
}: StudioWorkflowNodeInspectorProps): ReactElement {
  const { t } = useI18n();
  const displayName = node.name || t("studio.workflows.untitledNode");
  const upstreamNodes = nodes.slice(0, Math.max(0, selectedIndex));

  const rejectTargetNode = node.rejectToNodeId
    ? upstreamNodes.find((item) => item.id === node.rejectToNodeId)
    : undefined;
  const rejectValue = rejectTargetNode ? rejectTargetNode.id : UNASSIGNED_VALUE;
  const rejectLabel = rejectTargetNode
    ? t("studio.workflows.rejectToOption", { name: rejectTargetNode.name })
    : t("studio.workflows.rejectNoneOption");

  return (
    <div
      className="studio-card"
      aria-label={t("studio.workflows.inspectorAria")}
    >
      <div className="studio-card__head">
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="outline">
            {getWorkflowNodeTypeLabel(t, node.nodeType)}
          </Badge>
          <strong className="truncate">{displayName}</strong>
        </div>

        {canRemoveNode ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("studio.workflows.removeNodeAria", {
              name: displayName,
            })}
            className="text-destructive hover:text-destructive"
            onClick={onRequestRemoveNode}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <div className="studio-card__body">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px]">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="studio-wf-node-name">
              {t("studio.workflows.nodeNameLabel")}
            </Label>
            <Input
              id="studio-wf-node-name"
              value={node.name}
              onChange={(event) => onUpdateNode({ name: event.target.value })}
            />
          </div>

          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="studio-wf-node-type">
              {t("studio.workflows.nodeTypeLabel")}
            </Label>
            <Select
              value={node.nodeType}
              onValueChange={(nextValue) =>
                onUpdateNode({ nodeType: nextValue as WorkflowNodeType })
              }
            >
              <SelectTrigger
                id="studio-wf-node-type"
                aria-label={t("studio.workflows.nodeTypeLabel")}
                className="w-full"
              >
                <SelectValue>
                  {getWorkflowNodeTypeLabel(t, node.nodeType)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {NODE_TYPES.map((typeKey) => (
                  <SelectItem key={typeKey} value={typeKey}>
                    {getWorkflowNodeTypeLabel(t, typeKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-[13px]">
          <Checkbox
            checked={node.optional}
            onCheckedChange={(checked) => {
              const nextOptional = checked === true;
              onUpdateNode(
                nextOptional
                  ? { optional: true }
                  : { optional: false, enabled: true },
              );
            }}
          />
          <span>{t("studio.workflows.nodeOptionalLabel")}</span>
        </label>

        <StudioWorkflowNodePrimitiveFields
          node={node}
          teamMembers={teamMembers}
          modelsEntry={modelsEntry}
          currentWorkflowId={currentWorkflowId}
          availableWorkflows={availableWorkflows}
          onUpdateNode={onUpdateNode}
          onRefreshModels={onRefreshModels}
        />

        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_100px_140px]">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="studio-wf-node-reject">
              {t("studio.workflows.rejectToLabel")}
            </Label>
            <Select
              value={rejectValue}
              onValueChange={(nextValue) =>
                onUpdateNode({
                  rejectToNodeId:
                    nextValue === UNASSIGNED_VALUE ? null : nextValue,
                })
              }
            >
              <SelectTrigger
                id="studio-wf-node-reject"
                aria-label={t("studio.workflows.rejectToLabel")}
                className="w-full min-w-0"
              >
                <SelectValue className="truncate">{rejectLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={UNASSIGNED_VALUE}>
                  {t("studio.workflows.rejectNoneOption")}
                </SelectItem>
                {upstreamNodes.map((upstream) => (
                  <SelectItem key={upstream.id} value={upstream.id}>
                    {t("studio.workflows.rejectToOption", {
                      name: upstream.name,
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="studio-wf-node-reworks">
              {t("studio.workflows.maxReworksLabel")}
            </Label>
            <Input
              id="studio-wf-node-reworks"
              type="number"
              min={0}
              className="font-mono"
              value={String(node.maxReworks)}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10);
                onUpdateNode({
                  maxReworks: Number.isNaN(parsed) ? 0 : parsed,
                });
              }}
            />
          </div>

          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="studio-wf-node-report">
              {t("studio.workflows.reportModeLabel")}
            </Label>
            <Select
              value={node.reportMode}
              onValueChange={(nextValue) =>
                onUpdateNode({ reportMode: nextValue as WorkflowReportMode })
              }
            >
              <SelectTrigger
                id="studio-wf-node-report"
                aria-label={t("studio.workflows.reportModeLabel")}
                className="w-full"
              >
                <SelectValue>
                  {getWorkflowReportModeLabel(t, node.reportMode)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {REPORT_MODES.map((modeKey) => (
                  <SelectItem key={modeKey} value={modeKey}>
                    {getWorkflowReportModeLabel(t, modeKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label>{t("studio.workflows.instructionLabel")}</Label>
          <StudioMarkdownEditor
            ariaLabel={t("studio.workflows.instructionLabel")}
            placeholder={t("studio.workflows.instructionPlaceholder")}
            value={node.instruction}
            rows={6}
            onChange={(instruction) => onUpdateNode({ instruction })}
          />
        </div>
      </div>
    </div>
  );
}
