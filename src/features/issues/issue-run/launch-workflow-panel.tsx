import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type { AgentModel } from "../../../shared/commands/standalone-agent-session-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import {
  getAgentModelDisplayLabel,
  getAgentModelIdTooltip,
} from "../../../shared/agent-models/agent-model-label";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  isAiWorkflowNode,
  type WorkflowNodeOverride,
} from "./smart-launch-model";

function resolveStepConfigContext({
  node,
  selectedTeam,
  overrides,
  profiles,
}: {
  node: WorkflowNodeConfig;
  selectedTeam: AgentTeamRecord | null;
  overrides: Record<string, WorkflowNodeOverride>;
  profiles: readonly AgentProfileRecord[];
}) {
  const override = overrides[node.id];
  const member =
    node.teamMemberId != null
      ? selectedTeam?.members.find((item) => item.id === node.teamMemberId)
      : undefined;
  const hasValidOverride =
    override != null &&
    profiles.some((profile) => profile.id === override.agentProfileId);
  const hasValidMemberProfile =
    member?.agentProfileId != null &&
    profiles.some((profile) => profile.id === member.agentProfileId);
  const effectiveAgentId = hasValidOverride
    ? override.agentProfileId
    : hasValidMemberProfile
      ? member.agentProfileId!
      : (profiles[0]?.id ?? null);

  return {
    override,
    member,
    hasValidOverride,
    effectiveAgentId,
  };
}

function resolveStepDisplayConfig({
  node,
  selectedTeam,
  overrides,
  profiles,
  modelsByProfileId,
}: {
  node: WorkflowNodeConfig;
  selectedTeam: AgentTeamRecord | null;
  overrides: Record<string, WorkflowNodeOverride>;
  profiles: readonly AgentProfileRecord[];
  modelsByProfileId: Record<number, LaunchProfileModelsEntry>;
}) {
  const { override, member, hasValidOverride, effectiveAgentId } =
    resolveStepConfigContext({
      node,
      selectedTeam,
      overrides,
      profiles,
    });

  const modelsEntry =
    effectiveAgentId != null ? modelsByProfileId[effectiveAgentId] : undefined;
  const catalogModels = modelsEntry?.models ?? [];
  const canSelectModel = catalogModels.length >= 2 && !modelsEntry?.isReadOnly;
  const defaultCatalogModel =
    (catalogModels.find((item) => item.isDefault) ?? catalogModels[0])
      ?.modelId ?? null;
  const rawEffectiveModel = hasValidOverride
    ? (override.model ?? defaultCatalogModel)
    : node.modelOverride?.trim() ||
      member?.defaultModel?.trim() ||
      defaultCatalogModel;
  const effectiveModel =
    rawEffectiveModel &&
    catalogModels.some((item) => item.modelId === rawEffectiveModel)
      ? rawEffectiveModel
      : defaultCatalogModel;

  return {
    effectiveAgentId,
    catalogModels,
    canSelectModel,
    effectiveModel,
  };
}

export interface LaunchProfileModelsEntry {
  isLoading: boolean;
  isReadOnly: boolean;
  models: AgentModel[];
  error: string | null;
}

interface LaunchWorkflowPanelProps {
  workflows: readonly WorkflowDefinitionRecord[];
  recommendedWorkflowIds: readonly number[];
  teams: readonly AgentTeamRecord[];
  profiles: readonly AgentProfileRecord[];
  selectedWorkflowId: number | null;
  selectedTeamId: number | null;
  overrides: Record<string, WorkflowNodeOverride>;
  modelsByProfileId: Record<number, LaunchProfileModelsEntry>;
  isLoading: boolean;
  disabled: boolean;
  workflowError: string | null;
  onSelectWorkflow: (workflowId: number) => void;
  onSelectTeam: (teamId: number) => void;
  onUpdateNodeOverride: (
    nodeId: string,
    override: WorkflowNodeOverride,
  ) => void;
  onResetOverrides: () => void;
  onEnsureProfileModels: (agentProfileId: number) => void;
}

export function LaunchWorkflowPanel({
  workflows,
  recommendedWorkflowIds,
  teams,
  profiles,
  selectedWorkflowId,
  selectedTeamId,
  overrides,
  modelsByProfileId,
  isLoading,
  disabled,
  workflowError,
  onSelectWorkflow,
  onSelectTeam,
  onUpdateNodeOverride,
  onResetOverrides,
  onEnsureProfileModels,
}: LaunchWorkflowPanelProps) {
  const { t } = useI18n();
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);

  const recommendedSet = useMemo(
    () => new Set(recommendedWorkflowIds),
    [recommendedWorkflowIds],
  );
  const selectedWorkflow = useMemo(
    () =>
      workflows.find((workflow) => workflow.id === selectedWorkflowId) ?? null,
    [selectedWorkflowId, workflows],
  );
  const selectedTeam = useMemo(
    () => teams.find((team) => team.id === selectedTeamId) ?? null,
    [selectedTeamId, teams],
  );
  const enabledNodes = useMemo(
    () => selectedWorkflow?.nodes.filter((node) => node.enabled) ?? [],
    [selectedWorkflow],
  );
  const aiNodes = useMemo(
    () => enabledNodes.filter((node) => isAiWorkflowNode(node)),
    [enabledNodes],
  );

  const overrideCount = Object.keys(overrides).length;

  useEffect(() => {
    if (!isAdvancedOpen) {
      return;
    }
    for (const node of aiNodes) {
      const { effectiveAgentId } = resolveStepConfigContext({
        node,
        selectedTeam,
        overrides,
        profiles,
      });
      if (effectiveAgentId != null) {
        onEnsureProfileModels(effectiveAgentId);
      }
    }
  }, [
    aiNodes,
    isAdvancedOpen,
    onEnsureProfileModels,
    overrides,
    profiles,
    selectedTeam,
  ]);

  if (workflowError) {
    return (
      <p
        className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
        role="alert"
      >
        {workflowError}
      </p>
    );
  }

  if (!isLoading && (workflows.length === 0 || teams.length === 0)) {
    return (
      <p className="rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
        {t("issues.launchWorkflowEmptyError")}
      </p>
    );
  }

  const workflowItems = workflows.map((workflow) => ({
    value: String(workflow.id),
    label: workflow.name,
  }));
  const teamItems = teams.map((team) => ({
    value: String(team.id),
    label: team.name,
  }));
  const profileItems = profiles.map((profile) => ({
    value: String(profile.id),
    label: profile.name,
  }));

  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid grid-cols-2 gap-2.5">
        <div className="grid min-w-0 gap-1.5">
          <Label
            htmlFor="run-launch-workflow"
            className="gap-0 text-xs text-muted-foreground"
          >
            <span className="truncate">
              {recommendedWorkflowIds.length > 0
                ? t("issues.launchWorkflowRecommendedLabel")
                : t("issues.launchWorkflowLabel")}
            </span>
          </Label>
          <Select
            items={workflowItems}
            value={selectedWorkflowId != null ? String(selectedWorkflowId) : ""}
            onValueChange={(value) => {
              onSelectWorkflow(Number(value));
            }}
          >
            <SelectTrigger
              id="run-launch-workflow"
              aria-label={t("issues.launchWorkflowLabel")}
              className="w-full"
              disabled={isLoading || disabled || workflows.length === 0}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {workflows.map((workflow) => (
                <SelectItem key={workflow.id} value={String(workflow.id)}>
                  <span className="truncate">{workflow.name}</span>
                  {recommendedSet.has(workflow.id) ? (
                    <Badge
                      variant="secondary"
                      className="ml-auto shrink-0 text-[10px]"
                    >
                      {t("issues.launchTagRecommended")}
                    </Badge>
                  ) : null}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid min-w-0 gap-1.5">
          <Label
            htmlFor="run-launch-team"
            className="text-xs text-muted-foreground"
          >
            {t("issues.launchTeamLabel")}
          </Label>
          <Select
            items={teamItems}
            value={selectedTeamId != null ? String(selectedTeamId) : ""}
            onValueChange={(value) => {
              onSelectTeam(Number(value));
            }}
          >
            <SelectTrigger
              id="run-launch-team"
              aria-label={t("issues.launchTeamLabel")}
              className="w-full"
              disabled={isLoading || disabled || teams.length === 0}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {teams.map((team) => (
                <SelectItem key={team.id} value={String(team.id)}>
                  <span className="truncate">{team.name}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="launch-flow-preview">
        <span className="shrink-0">{t("issues.launchFlowPreviewLabel")}</span>
        <span className="truncate">
          {enabledNodes.length > 0
            ? enabledNodes.map((node) => node.name).join(" → ")
            : t("issues.launchFlowEmpty")}
        </span>
      </div>

      {aiNodes.length > 0 ? (
        <div className="launch-adv-wrap">
          <button
            aria-expanded={isAdvancedOpen}
            className="launch-adv-toggle"
            disabled={disabled}
            type="button"
            onClick={() => setIsAdvancedOpen((open) => !open)}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              {isAdvancedOpen ? (
                <ChevronDown aria-hidden="true" size={14} />
              ) : (
                <ChevronRight aria-hidden="true" size={14} />
              )}
              <span className="truncate">
                {t("issues.launchAdvancedTitle")}
              </span>
            </span>
            <span className="shrink-0">
              {overrideCount > 0
                ? t("issues.launchAdvancedCustomized", {
                    count: overrideCount,
                  })
                : t("issues.launchAdvancedDefault")}
            </span>
          </button>

          {isAdvancedOpen ? (
            <div className="launch-adv-box">
              {overrideCount > 0 ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t("issues.launchAdvancedResetHint")}
                  </span>
                  <Button
                    disabled={disabled}
                    size="xs"
                    type="button"
                    variant="outline"
                    onClick={onResetOverrides}
                  >
                    {t("issues.launchAdvancedReset")}
                  </Button>
                </div>
              ) : null}

              {aiNodes.map((node) => {
                const {
                  effectiveAgentId,
                  catalogModels,
                  canSelectModel,
                  effectiveModel,
                } = resolveStepDisplayConfig({
                  node,
                  selectedTeam,
                  overrides,
                  profiles,
                  modelsByProfileId,
                });
                const selectedCatalogModel = catalogModels.find(
                  (item) => item.modelId === effectiveModel,
                );

                return (
                  <div key={node.id} className="launch-adv-row">
                    <strong className="min-w-0 truncate font-medium">
                      {node.name}
                    </strong>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Select
                        items={profileItems}
                        value={
                          effectiveAgentId != null
                            ? String(effectiveAgentId)
                            : ""
                        }
                        onValueChange={(nextValue) => {
                          const nextProfileId = Number(nextValue);
                          onEnsureProfileModels(nextProfileId);
                          onUpdateNodeOverride(node.id, {
                            agentProfileId: nextProfileId,
                            model: null,
                          });
                        }}
                      >
                        <SelectTrigger
                          aria-label={t("issues.launchStepAgentAria", {
                            stepName: node.name,
                          })}
                          className="min-w-[120px]"
                          disabled={disabled || profiles.length === 0}
                          size="sm"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {profiles.map((profile) => (
                            <SelectItem
                              key={profile.id}
                              value={String(profile.id)}
                            >
                              {profile.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>

                      {canSelectModel ? (
                        <Select
                          items={catalogModels.map((item) => ({
                            value: item.modelId,
                            label: getAgentModelDisplayLabel(item),
                          }))}
                          value={effectiveModel!}
                          onValueChange={(nextModel) => {
                            onUpdateNodeOverride(node.id, {
                              agentProfileId: effectiveAgentId!,
                              model: nextModel,
                            });
                          }}
                        >
                          <SelectTrigger
                            aria-label={t("issues.launchStepModelAria", {
                              stepName: node.name,
                            })}
                            className="min-w-[130px]"
                            disabled={disabled}
                            size="sm"
                            title={getAgentModelIdTooltip(
                              selectedCatalogModel,
                              effectiveModel,
                            )}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {catalogModels.map((item) => (
                              <SelectItem
                                key={item.modelId}
                                value={item.modelId}
                                title={getAgentModelIdTooltip(item)}
                              >
                                {getAgentModelDisplayLabel(item)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
