import type { ReactElement } from "react";

import {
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
import { AgentModelCombobox } from "../../../shared/agent-models/agent-model-combobox";
import type { TeamMemberRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowGateEvidenceMode,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { ProfileModelsCacheEntry } from "../../../shared/agent-models/use-agent-profile-models-cache";
import { getWorkflowGateEvidenceModeLabel } from "./workflow-draft-utils";

const UNASSIGNED_VALUE = "__none__";
const GATE_EVIDENCE_MODES: readonly WorkflowGateEvidenceMode[] = [
  "auto",
  "required",
  "disabled",
];

interface StudioWorkflowNodePrimitiveFieldsProps {
  node: WorkflowNodeConfig;
  teamMembers: readonly TeamMemberRecord[];
  modelsEntry: ProfileModelsCacheEntry | undefined;
  currentWorkflowId?: number;
  availableWorkflows?: readonly WorkflowDefinitionRecord[];
  onUpdateNode: (patch: Partial<WorkflowNodeConfig>) => void;
  onRefreshModels: (profileId: number) => void;
}

export function StudioWorkflowNodePrimitiveFields({
  node,
  teamMembers,
  modelsEntry,
  currentWorkflowId,
  availableWorkflows = [],
  onUpdateNode,
  onRefreshModels,
}: StudioWorkflowNodePrimitiveFieldsProps): ReactElement {
  const { t } = useI18n();

  if (node.nodeType === "script") {
    return (
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="studio-wf-node-command">
            {t("studio.workflows.scriptCommandLabel")}
          </Label>
          <Input
            id="studio-wf-node-command"
            className="font-mono"
            value={node.command}
            placeholder={t("studio.workflows.scriptCommandPlaceholder")}
            onChange={(event) => onUpdateNode({ command: event.target.value })}
          />
        </div>

        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="studio-wf-node-timeout">
            {t("studio.workflows.timeoutSecLabel")}
          </Label>
          <Input
            id="studio-wf-node-timeout"
            type="number"
            min={1}
            className="font-mono"
            value={node.timeoutSec > 0 ? String(node.timeoutSec) : ""}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              onUpdateNode({ timeoutSec: Number.isNaN(parsed) ? 0 : parsed });
            }}
          />
        </div>
      </div>
    );
  }

  if (node.nodeType === "approval") {
    return (
      <div className="grid gap-1.5">
        <Label htmlFor="studio-wf-node-checklist">
          {t("studio.workflows.approvalChecklistLabel")}
        </Label>
        <Input
          id="studio-wf-node-checklist"
          value={node.approvalChecklist}
          placeholder={t("studio.workflows.approvalChecklistPlaceholder")}
          onChange={(event) =>
            onUpdateNode({ approvalChecklist: event.target.value })
          }
        />
      </div>
    );
  }

  if (node.nodeType === "sub_workflow") {
    const selectableWorkflows = availableWorkflows.filter(
      (wf) => wf.id !== currentWorkflowId,
    );
    const selectedTarget = selectableWorkflows.find(
      (wf) => wf.id === node.subWorkflowId,
    );
    const selectedValue = selectedTarget
      ? String(selectedTarget.id)
      : UNASSIGNED_VALUE;
    const selectedLabel = selectedTarget
      ? selectedTarget.name
      : t("studio.workflows.subWorkflowPlaceholder");

    return (
      <div className="grid gap-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="studio-wf-node-subworkflow">
            {t("studio.workflows.subWorkflowTargetLabel")}
          </Label>
          <Select
            value={selectedValue}
            onValueChange={(nextValue) =>
              onUpdateNode({
                subWorkflowId:
                  nextValue === UNASSIGNED_VALUE ? null : Number(nextValue),
              })
            }
          >
            <SelectTrigger
              id="studio-wf-node-subworkflow"
              aria-label={t("studio.workflows.subWorkflowTargetLabel")}
              className="w-full"
            >
              <SelectValue>{selectedLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNASSIGNED_VALUE}>
                {t("studio.workflows.subWorkflowPlaceholder")}
              </SelectItem>
              {selectableWorkflows.map((wf) => (
                <SelectItem key={wf.id} value={String(wf.id)}>
                  {wf.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-[13px]">
          <Checkbox
            checked={node.requireConfirmAfter}
            onCheckedChange={(checked) =>
              onUpdateNode({ requireConfirmAfter: checked === true })
            }
          />
          <span>{t("studio.workflows.requireConfirmAfterLabel")}</span>
        </label>
      </div>
    );
  }

  if (node.nodeType === "child_issues") {
    return (
      <div className="grid gap-3">
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t("studio.workflows.childIssuesBarrierHint")}
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-[13px]">
          <Checkbox
            checked={node.requireConfirmAfter}
            onCheckedChange={(checked) =>
              onUpdateNode({ requireConfirmAfter: checked === true })
            }
          />
          <span>{t("studio.workflows.requireConfirmAfterLabel")}</span>
        </label>
      </div>
    );
  }

  const selectedMember =
    teamMembers.find((member) => member.id === node.teamMemberId) ?? null;
  const selectedMemberValue = selectedMember
    ? String(selectedMember.id)
    : UNASSIGNED_VALUE;
  const selectedMemberLabel = selectedMember
    ? selectedMember.name
    : t("studio.workflows.unassignedMember");
  const isModelReadOnly =
    Boolean(modelsEntry?.result?.isReadOnly) ||
    modelsEntry?.result?.capabilities?.supportsModelSwitching === false;
  const memberDefaultModelLabel = selectedMember?.defaultModel
    ? t("studio.workflows.followMemberModelNamed", {
        model: selectedMember.defaultModel,
      })
    : t("studio.workflows.followMemberDefault");

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="studio-wf-node-member">
            {t("studio.workflows.teamMemberLabel")}
          </Label>
          <Select
            value={selectedMemberValue}
            onValueChange={(nextValue) => {
              const nextMemberId =
                nextValue === UNASSIGNED_VALUE ? null : Number(nextValue);
              onUpdateNode({
                teamMemberId: nextMemberId,
                modelOverride: null,
              });
            }}
          >
            <SelectTrigger
              id="studio-wf-node-member"
              aria-label={t("studio.workflows.teamMemberLabel")}
              className="w-full"
            >
              <SelectValue>{selectedMemberLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNASSIGNED_VALUE}>
                {t("studio.workflows.unassignedMember")}
              </SelectItem>
              {teamMembers.map((member) => (
                <SelectItem key={member.id} value={String(member.id)}>
                  {member.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid min-w-0 gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="studio-wf-node-model">
              {t("studio.workflows.modelOverrideLabel")}
            </Label>
            {node.modelOverride ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto p-0 text-[11px]"
                onClick={() => onUpdateNode({ modelOverride: null })}
              >
                {t("studio.workflows.clearModelOverride")}
              </Button>
            ) : null}
          </div>
          {selectedMember?.agentProfileId != null ? (
            <AgentModelCombobox
              id="studio-wf-node-model"
              ariaLabel={t("studio.workflows.modelOverrideLabel")}
              models={modelsEntry?.result?.models ?? []}
              value={node.modelOverride}
              onChange={(modelId) => onUpdateNode({ modelOverride: modelId })}
              loading={modelsEntry?.status === "loading"}
              error={modelsEntry?.errorMessage ?? null}
              isReadOnly={isModelReadOnly}
              allowCustomInput={!isModelReadOnly}
              placeholder={memberDefaultModelLabel}
              onRefresh={() => onRefreshModels(selectedMember.agentProfileId!)}
            />
          ) : (
            <Input
              id="studio-wf-node-model"
              aria-label={t("studio.workflows.modelOverrideLabel")}
              value={memberDefaultModelLabel}
              disabled
            />
          )}
        </div>
      </div>

      {node.nodeType === "agent" ? (
        <div className="grid gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <Checkbox
              checked={node.requireConfirmAfter}
              onCheckedChange={(checked) =>
                onUpdateNode({ requireConfirmAfter: checked === true })
              }
            />
            <span>{t("studio.workflows.requireConfirmAfterLabel")}</span>
          </label>

          <div className="grid gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="studio-wf-node-gate-evidence-mode">
                {t("studio.workflows.gateEvidenceModeLabel")}
              </Label>
              <Select
                value={node.gateEvidenceMode ?? "auto"}
                onValueChange={(nextValue) =>
                  onUpdateNode({
                    gateEvidenceMode: nextValue as WorkflowGateEvidenceMode,
                  })
                }
              >
                <SelectTrigger
                  id="studio-wf-node-gate-evidence-mode"
                  aria-label={t("studio.workflows.gateEvidenceModeLabel")}
                  className="w-full"
                >
                  <SelectValue>
                    {getWorkflowGateEvidenceModeLabel(
                      t,
                      node.gateEvidenceMode ?? "auto",
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {GATE_EVIDENCE_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {getWorkflowGateEvidenceModeLabel(t, mode)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="studio-wf-node-pre-submit-check">
                {t("studio.workflows.preSubmitCheckCommandLabel")}
              </Label>
              <Input
                id="studio-wf-node-pre-submit-check"
                className="font-mono"
                value={node.preSubmitCheckCommand ?? ""}
                placeholder={t(
                  "studio.workflows.preSubmitCheckCommandPlaceholder",
                )}
                onChange={(event) =>
                  onUpdateNode({
                    preSubmitCheckCommand:
                      event.target.value.length > 0 ? event.target.value : null,
                  })
                }
              />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
