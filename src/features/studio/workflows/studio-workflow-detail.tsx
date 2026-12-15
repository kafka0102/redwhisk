import { Copy, History } from "lucide-react";
import { useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { BackButton } from "../../../shared/layout/back-button";
import type { ProfileModelsCacheEntry } from "../../../shared/agent-models/use-agent-profile-models-cache";
import { RetroReportDialog } from "../../../shared/workflow-eval/retro-report-dialog";
import { StudioWorkflowNodeInspector } from "./studio-workflow-node-inspector";
import { StudioWorkflowPipelineTrack } from "./studio-workflow-pipeline-track";
import type { WorkflowDraft } from "./workflow-draft-utils";

interface StudioWorkflowDetailProps {
  draft: WorkflowDraft;
  selectedTeam: AgentTeamRecord | null;
  selectedNode: WorkflowNodeConfig | null;
  selectedNodeIndex: number;
  teams: readonly AgentTeamRecord[];
  workflows?: readonly WorkflowDefinitionRecord[];
  visibleProfiles: readonly AgentProfileRecord[];
  modelsByProfileId: Record<number, ProfileModelsCacheEntry>;
  isDirty: boolean;
  isSaving: boolean;
  isMutating: boolean;
  actionErrorMessage: string | null;
  activeProjectId?: number | null;
  onBack: () => void;
  onChangeName: (name: string) => void;
  onChangeDefaultTeam: (teamId: number) => void;
  onSetDefault: () => void;
  onDuplicate: () => void;
  onRequestDelete: () => void;
  onSave: () => void;
  onSelectNode: (nodeId: string) => void;
  onUpdateNode: (nodeId: string, patch: Partial<WorkflowNodeConfig>) => void;
  onAppendNode: () => void;
  onReorderNodes: (fromIndex: number, toIndex: number) => void;
  onRequestRemoveNode: (node: WorkflowNodeConfig) => void;
  onRefreshModels: (profileId: number) => void;
}

export function StudioWorkflowDetail({
  draft,
  selectedTeam,
  selectedNode,
  selectedNodeIndex,
  teams,
  workflows = [],
  visibleProfiles,
  modelsByProfileId,
  isDirty,
  isSaving,
  isMutating,
  actionErrorMessage,
  activeProjectId = null,
  onBack,
  onChangeName,
  onChangeDefaultTeam,
  onSetDefault,
  onDuplicate,
  onRequestDelete,
  onSave,
  onSelectNode,
  onUpdateNode,
  onAppendNode,
  onReorderNodes,
  onRequestRemoveNode,
  onRefreshModels,
}: StudioWorkflowDetailProps): ReactElement {
  const { t } = useI18n();
  const [retroOpen, setRetroOpen] = useState(false);

  const selectedMember =
    selectedTeam?.members.find(
      (member) => member.id === selectedNode?.teamMemberId,
    ) ?? null;
  const modelsEntry =
    selectedMember?.agentProfileId != null
      ? modelsByProfileId[selectedMember.agentProfileId]
      : undefined;

  return (
    <>
      <div className="studio-section__header">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton onClick={onBack} />
          <Input
            aria-label={t("studio.workflows.workflowNameAria")}
            value={draft.name}
            placeholder={t("studio.workflows.untitled")}
            className="h-8 w-56 font-semibold"
            onChange={(event) => onChangeName(event.target.value)}
          />
          {draft.isDefault ? (
            <Badge variant="secondary">
              {t("studio.workflows.defaultBadge")}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">
              {t("studio.workflows.defaultTeamLabel")}
            </span>
            <Select
              value={String(draft.defaultTeamId)}
              onValueChange={(nextValue) =>
                onChangeDefaultTeam(Number(nextValue))
              }
            >
              <SelectTrigger
                aria-label={t("studio.workflows.defaultTeamLabel")}
                className="h-8 w-44"
              >
                <SelectValue>
                  {selectedTeam
                    ? selectedTeam.name
                    : t("studio.workflows.unknownTeam")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {teams.map((team) => (
                  <SelectItem key={team.id} value={String(team.id)}>
                    {team.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRetroOpen(true)}
          >
            <History className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.workflows.openAggregateRetro")}
          </Button>
          {!draft.isDefault ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving || isMutating}
              onClick={onSetDefault}
            >
              {t("studio.workflows.setDefault")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isSaving || isMutating}
            onClick={onDuplicate}
          >
            <Copy className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.workflows.duplicate")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={isSaving || isMutating}
            onClick={onRequestDelete}
          >
            {t("studio.workflows.delete")}
          </Button>
          <Button
            type="button"
            size="sm"
            data-dirty={isDirty ? "true" : "false"}
            disabled={isSaving || isMutating}
            onClick={onSave}
          >
            {isSaving
              ? t("studio.workflows.saving")
              : t("studio.workflows.save")}
          </Button>
        </div>
      </div>

      <div className="studio-section__body">
        {actionErrorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {actionErrorMessage}
          </p>
        ) : null}

        <div className="studio-wf-designer">
          <StudioWorkflowPipelineTrack
            nodes={draft.nodes}
            selectedNodeId={selectedNode?.id ?? null}
            selectedTeam={selectedTeam}
            visibleProfiles={visibleProfiles}
            availableWorkflows={workflows}
            onSelectNode={onSelectNode}
            onToggleNodeEnabled={(nodeId, enabled) =>
              onUpdateNode(nodeId, { enabled })
            }
            onReorderNodes={onReorderNodes}
            onAppendNode={onAppendNode}
          />

          {selectedNode ? (
            <StudioWorkflowNodeInspector
              key={selectedNode.id}
              node={selectedNode}
              nodes={draft.nodes}
              selectedIndex={selectedNodeIndex}
              teamMembers={selectedTeam?.members ?? []}
              modelsEntry={modelsEntry}
              currentWorkflowId={draft.id}
              availableWorkflows={workflows}
              canRemoveNode={draft.nodes.length > 1}
              onUpdateNode={(patch) => onUpdateNode(selectedNode.id, patch)}
              onRequestRemoveNode={() => onRequestRemoveNode(selectedNode)}
              onRefreshModels={onRefreshModels}
            />
          ) : null}
        </div>
      </div>
      <RetroReportDialog
        open={retroOpen}
        onOpenChange={setRetroOpen}
        scope="workflow_aggregate"
        projectId={activeProjectId}
        workflowDefinitionId={draft.id}
        workflowName={draft.name}
      />
    </>
  );
}
